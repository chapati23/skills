// merge, verify and record-base: one skill, from upstream into the working
// tree. git merge-tree does the 3-way merge; this file applies its result.

import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { matchLineEndings } from "./line-endings.mjs";
import { findLostChanges, VERSION_UPDATED } from "./local-edits.mjs";
import { reviewUpstream } from "./review.mjs";
import { COMMIT, findSource, writeBase } from "./sources.mjs";
import { changedFiles, compareHistory, createRepository, fetchVersions, listTree, localGit, openRepository, readBlob, treeAt } from "./upstream.mjs";
import { versionUpdate } from "./versions.mjs";

const FILE_MODES = new Set(["100644", "100755"]);

// The record of a merge, inside its repository so that one rename replaces both.
const RECORD = "upstream-sync.json";

// The state of a merge lives in the git directory of this worktree, so it is
// never committed and two worktrees do not share it.
function statePaths(root, skill) {
	const directory = resolve(root, localGit(root)(["rev-parse", "--git-path", "upstream-sync"]).stdout.trim());
	return { repository: join(directory, `${skill}.git`), incoming: join(directory, `${skill}.incoming.git`) };
}

function requireClean(root, folder) {
	const changes = localGit(root)(["status", "--porcelain", "--untracked-files=all", "--", folder]).stdout;
	if (changes) {
		throw new Error(`${folder} has uncommitted changes; commit them first`);
	}
}

// Upstream chooses these paths, so check each one before it is written.
export function requireSafeTree(files, label) {
	const seen = new Map();
	for (const [path, { mode }] of files) {
		if (!FILE_MODES.has(mode)) {
			throw new Error(`${label} holds a symlink or submodule at ${path}; sync this skill by hand`);
		}
		if (path.split("/").some((part) => ["", ".", ".."].includes(part) || /^\.git$/i.test(part)) || path.includes("\\")) {
			throw new Error(`${label} holds the unsafe path ${path}`);
		}
		// Folders too: Scripts/a and scripts/b land in one folder on macOS.
		const parts = path.split("/");
		for (const prefix of parts.map((_, index) => parts.slice(0, index + 1).join("/"))) {
			const folded = prefix.normalize("NFC").toLowerCase();
			if ((seen.get(folded) ?? prefix) !== prefix) {
				throw new Error(`${label} holds ${seen.get(folded)} and ${prefix}, which are one path on macOS; sync this skill by hand`);
			}
			seen.set(folded, prefix);
		}
	}
}

// The path of a directory entry in the form that git prints.
function slashPath(top, entry) {
	return relative(top, join(entry.parentPath, entry.name)).split(sep).join("/");
}

// Undefined when nothing is there, also when a parent is a file.
function statOf(file) {
	try {
		return lstatSync(file);
	} catch (error) {
		if (error.code === "ENOENT" || error.code === "ENOTDIR") {
			return undefined;
		}
		throw error;
	}
}

// git status does not list an ignored file or symlink. A write through a
// symlinked folder would land outside the skill.
function requireFreePaths(folder, changes) {
	const deleted = new Set(changes.filter(({ change }) => change === "deleted").map(({ path }) => path));
	// A folder makes room for a file only when the merge deletes all it holds.
	const makesRoom = (path) => {
		const entries = readdirSync(join(folder, path), { recursive: true, withFileTypes: true });
		return entries.every((entry) => entry.isDirectory() || deleted.has(slashPath(folder, entry)));
	};
	if (statOf(folder).isSymbolicLink()) {
		throw new Error(`${folder} is a symlink`);
	}
	for (const { path, change } of changes) {
		const parts = path.split("/");
		for (const parent of parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join("/"))) {
			const stat = statOf(join(folder, parent));
			if (stat && !stat.isDirectory() && !deleted.has(parent)) {
				throw new Error(`${parent} is an ignored file or symlink where ${path} needs a folder; move it away first`);
			}
		}
		const stat = change === "added" ? statOf(join(folder, path)) : undefined;
		if (stat && !(stat.isDirectory() && makesRoom(path))) {
			throw new Error(`${path} exists as, or holds, an ignored file; move it away first`);
		}
	}
}

function withContent(git, files) {
	return new Map([...files].map(([path, file]) => [path, { ...file, read: () => readBlob(git, file.oid) }]));
}

// Output of merge-tree -z: the tree, the conflicted index entries, an empty
// field, then messages of <path count> <path>... <type> <text>.
function parseMergeTree(stdout) {
	const fields = stdout.split("\0");
	const tree = fields[0];
	const conflicts = [];
	let i = fields.indexOf("", 1) + 1;
	while (i > 0 && /^\d+$/.test(fields[i] ?? "")) {
		const count = Number(fields[i]);
		const paths = fields.slice(i + 1, i + 1 + count);
		const [type, message] = fields.slice(i + 1 + count, i + 3 + count);
		if (type.startsWith("CONFLICT")) {
			conflicts.push({ path: paths[0], paths, type: type.replace(/^CONFLICT \((.*)\)$/, "$1"), message: message.trim() });
		}
		i += count + 3;
	}
	return { tree, conflicts };
}

function mergeTrees(git, { baseTree, localTree, upstreamTree }) {
	const commit = (tree, parents) =>
		git(["commit-tree", tree, "-m", "sync", ...parents.flatMap((parent) => ["-p", parent])]).stdout.trim();
	const base = commit(baseTree, []);
	// The branch names become the labels of the conflict markers.
	git(["update-ref", "refs/heads/local", commit(localTree, [base])]);
	git(["update-ref", "refs/heads/upstream", commit(upstreamTree, [base])]);
	const { status, stdout } = git(["merge-tree", "--write-tree", "-z", "--messages", "local", "upstream"], { allow: [0, 1] });
	const result = parseMergeTree(stdout);
	if ((status === 1) !== result.conflicts.length > 0) {
		throw new Error("git merge-tree reported a conflict this script cannot read");
	}
	return result;
}

function removeEmptyFolders(folder, stop) {
	for (let current = folder; current !== stop; current = dirname(current)) {
		try {
			rmdirSync(current);
		} catch {
			return;
		}
	}
}

// The caller has run requireFreePaths on these changes.
function applyChanges(folder, changes, after) {
	for (const { path } of changes.filter(({ change }) => change === "deleted")) {
		rmSync(join(folder, path));
		removeEmptyFolders(dirname(join(folder, path)), folder);
	}
	for (const { path } of changes.filter(({ change }) => change !== "deleted")) {
		const file = join(folder, path);
		mkdirSync(dirname(file), { recursive: true });
		if (statOf(file)?.isDirectory()) {
			// requireFreePaths found no file in it, so only empty folders go.
			rmSync(file, { recursive: true });
		}
		writeFileSync(file, after.get(path).read());
		chmodSync(file, after.get(path).mode === "100755" ? 0o755 : 0o644);
	}
}

// The files on disk that a commit can hold.
function workingFiles(root, folder) {
	const top = join(root, folder);
	const paths = readdirSync(top, { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => slashPath(top, entry));
	const input = paths.map((path) => `${folder}/${path}\0`).join("");
	const ignored = new Set(localGit(root)(["check-ignore", "-z", "--stdin"], { input, allow: [0, 1] }).stdout.split("\0"));
	const files = new Map();
	for (const path of paths.filter((name) => !ignored.has(`${folder}/${name}`)).sort()) {
		const file = join(top, path);
		files.set(path, { place: path, mode: statOf(file).mode & 0o100 ? "100755" : "100644", read: () => readFileSync(file) });
	}
	return files;
}

// Git writes longer markers for nested conflicts and across renames.
const MARKER = /^(<{7,}|\|{7,}|={7,}|>{7,})( |\r?$)/;

function countMarkers(file) {
	const counts = new Map();
	for (const line of file ? file.read().toString("utf8").split("\n") : []) {
		if (MARKER.test(line)) {
			counts.set(line, (counts.get(line) ?? 0) + 1);
		}
	}
	return counts;
}

// A file can hold lines that look like markers. Only copies beyond what the
// two sides bring are markers of this merge, so upstream text cannot excuse a
// real one.
function filesWithMarkers({ base, local, theirs, working, basePath }) {
	const found = [];
	// Every file on disk: a conflicting rename leaves two files with one base.
	for (const [place, file] of working) {
		const path = basePath.get(place) ?? place;
		const present = countMarkers(file);
		if (present.size === 0) {
			continue;
		}
		const [inBase, inLocal, inTheirs] = [base, local, theirs].map((side) => countMarkers(side.get(path)));
		const extra = (line) => {
			const [before, mine, upstream] = [inBase, inLocal, inTheirs].map((counts) => counts.get(line) ?? 0);
			return present.get(line) - Math.max(mine, upstream, mine + upstream - before);
		};
		const left = [...present.keys()].filter((line) => extra(line) > 0);
		if (left.length > 0) {
			const conflicts = left.filter((line) => line.startsWith("<")).reduce((sum, line) => sum + extra(line), 0);
			found.push({ path, place, conflicts });
		}
	}
	return found;
}

function renamedFiles(git, before, after) {
	const fields = git(["diff-tree", "-r", "-z", "-M", "--diff-filter=R", "--name-status", before, after]).stdout.split("\0");
	const renames = new Map();
	for (let i = 0; i + 2 < fields.length; i += 3) {
		renames.set(fields[i + 1], fields[i + 2]);
	}
	return renames;
}

function basePaths(...renameMaps) {
	return new Map(renameMaps.flatMap((renames) => [...renames].map(([before, after]) => [after, before])));
}

// The same files under the paths of the base. A file that sits at both paths
// keeps its own, so neither one hides the other.
function atBasePaths(files, ...renameMaps) {
	const oldPath = basePaths(...renameMaps);
	return new Map([...files].map(([path, file]) => [oldPath.has(path) && !files.has(oldPath.get(path)) ? oldPath.get(path) : path, file]));
}

// Comparing contents under one path does not show that a rename was undone.
function undoneRenames(renames, otherSide, working) {
	return [...renames]
		.filter(([before, after]) => working.has(before) || (otherSide.has(before) && !working.has(after)))
		.map(([before, after]) => ({ path: before, kind: "rename is not applied", text: after }));
}

function inspect(root, git, state) {
	const [base, local, upstream] = [state.baseTree, state.localTree, state.upstreamTree].map((tree) =>
		withContent(git, listTree(git, tree)),
	);
	const working = workingFiles(root, `skills/${state.skill}`);
	const [ourRenames, theirRenames] = [state.localTree, state.upstreamTree].map((tree) => renamedFiles(git, state.baseTree, tree));
	const ours = atBasePaths(local, ourRenames);
	const theirs = atBasePaths(upstream, theirRenames);
	const merged = atBasePaths(working, ourRenames, theirRenames);
	const markers = filesWithMarkers({ base, local: ours, theirs, working, basePath: basePaths(ourRenames, theirRenames) });
	const unsettled = new Set(markers.map(({ path }) => path));
	const updateVersion = versionUpdate(state, base, upstream);
	const lostHere = findLostChanges({ base, side: ours, other: theirs, merged, unsettled, updateVersion });
	return {
		markers: markers.map(({ place, conflicts }) => ({ path: place, conflicts })),
		lost: [
			...lostHere.filter(({ kind }) => kind !== VERSION_UPDATED),
			...undoneRenames(ourRenames, upstream, working),
		],
		versionUpdates: lostHere.filter(({ kind }) => kind === VERSION_UPDATED).map(({ path, text, now }) => ({ path, text, now })),
		missing: [
			...findLostChanges({ base, side: theirs, other: ours, merged, unsettled }),
			...undoneRenames(theirRenames, local, working),
		],
	};
}

// License files in the skill folder, and in the repository root, where the
// LICENSE of some local copies came from.
function changedLicenses(git, base, target, upstreamChanges) {
	const isLicense = ({ path }) => /licen[cs]e|notice|copying|copyright/i.test(path);
	const atRoot = changedFiles(...[base, target].map((commit) => listTree(git, commit, { recursive: false }))).filter(isLicense);
	return [
		...upstreamChanges.filter(isLicense).map(({ path, change }) => ({ path, text: change })),
		...atRoot.map(({ path, change }) => ({ path: `(repository root) ${path}`, text: change })),
	];
}

// A merge works in its own repository. A refused merge changes nothing, so the
// one of the last merge stays: verify can still need it.
export function merge(context, skill, to) {
	const source = findSource(context.root, skill);
	const paths = statePaths(context.root, skill);
	try {
		return mergeInto(paths, context, source, to);
	} finally {
		rmSync(paths.incoming, { recursive: true, force: true });
	}
}

function mergeInto(paths, context, source, to) {
	const { root } = context;
	const { skill } = source;
	if (source.sync === "manual") {
		throw new Error(`${skill} is synced by hand: ${source.reason}`);
	}
	const folder = `skills/${skill}`;
	requireClean(root, folder);
	const local = localGit(root);
	const git = createRepository(paths.incoming, `${context.upstreamUrl}${source.repository}`);
	const target = fetchVersions(git, source, to);
	// Without --to, only a version that contains the base is merged: any other
	// one would take upstream changes back out.
	const history = compareHistory(git, source.base, target.commit);
	if (!to && history !== "newer") {
		const reason = { older: `its base already holds ${target.ref}`, diverged: `${target.ref} does not contain its base; compare them, then pass --to` };
		throw new Error(`${skill} has nothing to merge: ${reason[history]}`);
	}
	// Lets the upstream repository read the local copy without a transfer.
	const objects = resolve(root, local(["rev-parse", "--git-path", "objects"]).stdout.trim());
	writeFileSync(join(paths.incoming, "objects/info/alternates"), `${objects}\n`);
	const original = {
		baseTree: treeAt(git, source.base, source.path),
		localTree: treeAt(local, "HEAD", folder),
		upstreamTree: treeAt(git, target.commit, source.path),
	};
	// Each diff makes git fetch the contents it needs in one request.
	git(["diff-tree", "-r", "--numstat", original.baseTree, original.upstreamTree]);
	git(["diff-tree", "-r", "--numstat", original.baseTree, original.localTree]);
	const { lineEndings, ...trees } = matchLineEndings(git, original);
	const { tree, conflicts } = mergeTrees(git, trees);
	const [base, mine, upstream, result] = [original.baseTree, original.localTree, original.upstreamTree, tree].map((oid) =>
		withContent(git, listTree(git, oid)),
	);
	requireSafeTree(mine, "the local copy");
	requireSafeTree(result, "the merge result");
	// Together, so that a rename of only the letter case is refused too.
	requireSafeTree(new Map([...mine, ...result]), "the merge");
	const upstreamChanges = changedFiles(base, upstream);
	const review = reviewUpstream(upstreamChanges, base, upstream);
	review.licenses = changedLicenses(git, source.base, target.commit, upstreamChanges);
	const state = { skill, repository: source.repository, path: source.path, base: source.base, target, ...trees, conflicts };
	writeFileSync(join(paths.incoming, RECORD), JSON.stringify(state, null, 2));
	const changes = changedFiles(mine, result);
	requireFreePaths(join(root, folder), changes);
	// Every refusal is above this line. From here on files change, so the last
	// record must not vouch for them, also when a write fails halfway.
	rmSync(join(paths.repository, RECORD), { force: true });
	applyChanges(join(root, folder), changes, result);
	rmSync(paths.repository, { recursive: true, force: true });
	renameSync(paths.incoming, paths.repository);
	return { skill, base: source.base, target, upstreamChanges, conflicts, lineEndings, review, ...inspect(root, openRepository(paths.repository), state) };
}

function readState(root, skill) {
	const source = findSource(root, skill);
	const paths = statePaths(root, skill);
	const record = join(paths.repository, RECORD);
	if (!existsSync(record)) {
		throw new Error(`no merge of ${skill} is recorded in this worktree`);
	}
	const state = JSON.parse(readFileSync(record, "utf8"));
	if (!COMMIT.test(state.target.commit)) {
		throw new Error(`the merge record of ${skill} names "${state.target.commit}", not a full commit; merge again`);
	}
	// The record outlives record-base, so the table holds the old or the new
	// base. Any other one means that a later sync replaced this merge.
	const sameSource = source.repository === state.repository && source.path === state.path;
	if (!sameSource || ![state.base, state.target.commit].includes(source.base)) {
		throw new Error(`the source or base of ${skill} changed after the merge; merge again`);
	}
	return { paths, state };
}

export function verify(context, skill) {
	const { paths, state } = readState(context.root, skill);
	return { skill, target: state.target, conflicts: state.conflicts, ...inspect(context.root, openRepository(paths.repository), state) };
}

export function recordBase(context, skill, { settled, acceptLost, acceptMissing }) {
	const { paths, state } = readState(context.root, skill);
	const { markers, lost, missing } = inspect(context.root, openRepository(paths.repository), state);
	const refused = markers.map(({ path }) => `conflict markers left in ${path}`);
	const unmarked = state.conflicts.filter(({ type, path }) => type !== "contents" && !settled.includes(path));
	refused.push(...unmarked.map(({ path, type }) => `settle the ${type} conflict and name its path with --settled: ${JSON.stringify(path)}`));
	if (lost.length !== acceptLost) {
		refused.push(`${lost.length} local edits are lost, --accept-lost says ${acceptLost}; run verify for the list`);
	}
	if (missing.length !== acceptMissing) {
		refused.push(`${missing.length} upstream changes are missing, --accept-missing says ${acceptMissing}; run verify for the list`);
	}
	if (refused.length > 0) {
		return { refused };
	}
	// Again, because the table and the record can change while files are compared.
	if (!isDeepStrictEqual(readState(context.root, skill).state, state)) {
		throw new Error(`another merge of ${skill} ran meanwhile; run verify again`);
	}
	// The merge record stays, so that verify can check a later fix. The next
	// merge replaces it.
	writeBase(context.root, skill, state.target.commit);
	return { refused, base: state.target.commit };
}
