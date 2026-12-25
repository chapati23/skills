// merge, verify and record-base: one skill, from upstream into the working
// tree. git merge-tree does the 3-way merge; this file applies its result.

import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { matchLineEndings } from "./line-endings.mjs";
import { findLostChanges } from "./local-edits.mjs";
import { reviewUpstream } from "./review.mjs";
import { findSource, writeBase } from "./sources.mjs";
import { changedFiles, createRepository, fetchVersions, listTree, isAncestor, localGit, openRepository, readBlob, treeAt } from "./upstream.mjs";

const FILE_MODES = new Set(["100644", "100755"]);

// The state of a merge lives in the git directory of this worktree, so it is
// never committed and two worktrees do not share it.
function statePaths(root, skill) {
	const directory = resolve(root, localGit(root)(["rev-parse", "--git-path", "upstream-sync"]).stdout.trim());
	return { repository: join(directory, `${skill}.git`), file: join(directory, `${skill}.json`) };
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
				throw new Error(`${label} holds ${seen.get(folded)} and ${prefix}, which are one path on macOS`);
			}
			seen.set(folded, prefix);
		}
	}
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
		return entries.every((entry) => entry.isDirectory() || deleted.has(relative(folder, join(entry.parentPath, entry.name))));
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

function applyTree(folder, before, after) {
	const changes = changedFiles(before, after);
	requireFreePaths(folder, changes);
	for (const { path } of changes.filter(({ change }) => change === "deleted")) {
		rmSync(join(folder, path));
		removeEmptyFolders(dirname(join(folder, path)), folder);
	}
	for (const { path } of changes.filter(({ change }) => change !== "deleted")) {
		const file = join(folder, path);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, after.get(path).read());
		chmodSync(file, after.get(path).mode === "100755" ? 0o755 : 0o644);
	}
}

function workingFiles(root, folder) {
	const files = new Map();
	const listed = localGit(root)(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", folder]).stdout;
	for (const path of new Set(listed.split("\0").filter(Boolean))) {
		const file = join(root, path);
		// A path still in the index can be deleted, or a folder by now.
		const stat = statOf(file);
		if (stat?.isFile()) {
			const mode = stat.mode & 0o100 ? "100755" : "100644";
			files.set(path.slice(folder.length + 1), { mode, read: () => readFileSync(file) });
		}
	}
	return files;
}

// A line that looks like a marker counts only when neither side holds it.
function filesWithMarkers(merged, local, upstream) {
	const found = [];
	for (const [path, file] of merged) {
		const markers = (content) => content.toString("utf8").split("\n").filter((line) => /^(<{7}|\|{7}|={7}|>{7})( |\r?$)/.test(line));
		const present = markers(file.read());
		if (present.length === 0) {
			continue;
		}
		const known = new Set([local, upstream].flatMap((side) => (side.has(path) ? markers(side.get(path).read()) : [])));
		const left = present.filter((line) => !known.has(line));
		if (left.length > 0) {
			found.push({ path, conflicts: left.filter((line) => line.startsWith("<")).length });
		}
	}
	return found;
}

function renamedUpstream(git, baseTree, upstreamTree) {
	const fields = git(["diff-tree", "-r", "-z", "-M", "--diff-filter=R", "--name-status", baseTree, upstreamTree]).stdout.split("\0");
	const renames = new Map();
	for (let i = 0; i + 2 < fields.length; i += 3) {
		renames.set(fields[i + 1], fields[i + 2]);
	}
	return renames;
}

// The same files under the paths of the base. A file that sits at both paths
// keeps its own, so neither one hides the other.
function atBasePaths(files, renames) {
	const oldPath = new Map([...renames].map(([before, after]) => [after, before]));
	return new Map([...files].map(([path, file]) => [oldPath.has(path) && !files.has(oldPath.get(path)) ? oldPath.get(path) : path, file]));
}

// Comparing contents under one path does not show that a rename was undone.
function undoneRenames(renames, local, working) {
	return [...renames]
		.filter(([before, after]) => working.has(before) || (local.has(before) && !working.has(after)))
		.map(([before, after]) => ({ path: before, kind: "rename is not applied", text: after }));
}

function inspect(root, git, state) {
	const [base, local, upstream] = [state.baseTree, state.localTree, state.upstreamTree].map((tree) =>
		withContent(git, listTree(git, tree)),
	);
	const working = workingFiles(root, `skills/${state.skill}`);
	const markers = filesWithMarkers(working, local, upstream);
	const renames = renamedUpstream(git, state.baseTree, state.upstreamTree);
	const [theirs, merged] = [upstream, working].map((files) => atBasePaths(files, renames));
	const marked = new Map(markers.map(({ path }) => [path, true]));
	const unsettled = atBasePaths(marked, renames);
	return {
		markers,
		lost: findLostChanges({ base, side: local, other: theirs, merged, unsettled }),
		missing: [
			...findLostChanges({ base, side: theirs, other: local, merged, unsettled }),
			...undoneRenames(renames, local, working),
		],
	};
}

// License files in the skill folder, and in the repository root, where the
// LICENSE of some local copies came from.
function changedLicenses(git, base, target, upstreamChanges) {
	const isLicense = ({ path }) => /(^|\/|\.)(licen[cs]e|notice|copying)[^/]*$/i.test(path);
	const atRoot = changedFiles(...[base, target].map((commit) => listTree(git, commit, { recursive: false }))).filter(isLicense);
	return [
		...upstreamChanges.filter(isLicense).map(({ path, change }) => ({ path, text: change })),
		...atRoot.map(({ path, change }) => ({ path: `(repository root) ${path}`, text: change })),
	];
}

export function merge(context, skill, to) {
	const { root } = context;
	const source = findSource(root, skill);
	if (source.sync === "manual") {
		throw new Error(`${skill} is synced by hand: ${source.reason}`);
	}
	const folder = `skills/${skill}`;
	requireClean(root, folder);
	const local = localGit(root);
	const paths = statePaths(root, skill);
	rmSync(paths.file, { force: true });
	const git = createRepository(paths.repository, `${context.upstreamUrl}${source.repository}`);
	const target = fetchVersions(git, source, to);
	// An older version is a downgrade; it needs an explicit --to.
	if (!to && isAncestor(git, target.commit, source.base)) {
		throw new Error(`${skill} has nothing to merge: its base already holds ${target.ref}`);
	}
	// Lets the upstream repository read the local copy without a transfer.
	const objects = resolve(root, local(["rev-parse", "--git-path", "objects"]).stdout.trim());
	writeFileSync(join(paths.repository, "objects/info/alternates"), `${objects}\n`);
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
	const upstreamChanges = changedFiles(base, upstream);
	const review = reviewUpstream(upstreamChanges, base, upstream);
	review.licenses = changedLicenses(git, source.base, target.commit, upstreamChanges);
	const state = { skill, base: source.base, target, ...trees, conflicts };
	applyTree(join(root, folder), mine, result);
	writeFileSync(paths.file, JSON.stringify(state, null, 2));
	return { skill, base: source.base, target, upstreamChanges, conflicts, lineEndings, review, ...inspect(root, git, state) };
}

function readState(root, skill) {
	const paths = statePaths(root, skill);
	if (!existsSync(paths.file)) {
		throw new Error(`no merge of ${skill} is in progress in this worktree`);
	}
	return { paths, state: JSON.parse(readFileSync(paths.file, "utf8")) };
}

export function verify(context, skill) {
	const { paths, state } = readState(context.root, skill);
	return { skill, target: state.target, conflicts: state.conflicts, ...inspect(context.root, openRepository(paths.repository), state) };
}

export function recordBase(context, skill, { settled, acceptLost, acceptMissing }) {
	const { paths, state } = readState(context.root, skill);
	const { markers, lost, missing } = verify(context, skill);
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
	if (findSource(context.root, skill).base !== state.base) {
		throw new Error(`the base of ${skill} changed after the merge; merge again`);
	}
	writeBase(context.root, skill, state.target.commit);
	rmSync(paths.file);
	rmSync(paths.repository, { recursive: true, force: true });
	return { refused, base: state.target.commit };
}
