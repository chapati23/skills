// merge, verify and record-base: one skill, from upstream into the working
// tree. git merge-tree does the 3-way merge; this file applies its result.

import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { matchLineEndings } from "./line-endings.mjs";
import { findLostEdits } from "./local-edits.mjs";
import { reviewUpstream } from "./review.mjs";
import { findSource, writeBase } from "./sources.mjs";
import { changedFiles, createRepository, fetchVersions, listTree, localGit, openRepository, readBlob, treeAt } from "./upstream.mjs";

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
function requireSafeTree(files, label) {
	const seen = new Map();
	for (const [path, { mode }] of files) {
		if (!FILE_MODES.has(mode)) {
			throw new Error(`${label} holds a symlink or submodule at ${path}; sync this skill by hand`);
		}
		if (path.split("/").some((part) => ["", ".", ".."].includes(part) || /^\.git$/i.test(part)) || path.includes("\\")) {
			throw new Error(`${label} holds the unsafe path ${path}`);
		}
		const folded = path.normalize("NFC").toLowerCase();
		if (seen.has(folded)) {
			throw new Error(`${label} holds ${seen.get(folded)} and ${path}, which are one file on macOS`);
		}
		seen.set(folded, path);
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
	for (const { path, change } of changes) {
		if (change === "added" && existsSync(join(folder, path))) {
			throw new Error(`${path} exists as an ignored file; move it away first`);
		}
	}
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
	return changes;
}

function workingFiles(root, folder) {
	const files = new Map();
	const listed = localGit(root)(["ls-files", "-z", "--cached", "--others", "--exclude-standard", "--", folder]).stdout;
	for (const path of new Set(listed.split("\0").filter(Boolean))) {
		const file = join(root, path);
		if (existsSync(file)) {
			const mode = lstatSync(file).mode & 0o100 ? "100755" : "100644";
			files.set(path.slice(folder.length + 1), { mode, read: () => readFileSync(file) });
		}
	}
	return files;
}

function ignoredFiles(root, folder, changes) {
	const added = changes.filter(({ change }) => change === "added").map(({ path }) => `${folder}/${path}`);
	if (added.length === 0) {
		return [];
	}
	const input = `${added.join("\0")}\0`;
	return localGit(root)(["check-ignore", "-z", "--stdin"], { input, allow: [0, 1] }).stdout.split("\0").filter(Boolean);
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

function inspect(root, git, state) {
	const [base, local, upstream] = [state.baseTree, state.localTree, state.upstreamTree].map((tree) =>
		withContent(git, listTree(git, tree)),
	);
	const merged = workingFiles(root, `skills/${state.skill}`);
	const markers = filesWithMarkers(merged, local, upstream);
	const renames = renamedUpstream(git, state.baseTree, state.upstreamTree);
	const unsettled = new Set(markers.map(({ path }) => path));
	return { markers, lost: findLostEdits({ base, local, upstream, merged, renames, unsettled }) };
}

// Files beside the skill folder that a copied LICENSE or NOTICE came from.
function changedLicenses(git, base, target) {
	const licenses = (commit) => new Map([...listRoot(git, commit)].filter(([path]) => /^(licen[cs]e|notice|copying)/i.test(path)));
	return changedFiles(licenses(base), licenses(target)).map(({ path, change }) => ({ path: `(repository root) ${path}`, text: change }));
}

function listRoot(git, commit) {
	const entries = git(["ls-tree", "-z", commit]).stdout.split("\0").filter(Boolean);
	return entries.map((entry) => {
		const [, mode, oid, path] = /^(\d+) \w+ ([0-9a-f]+)\t(.*)$/s.exec(entry);
		return [path, { mode, oid }];
	});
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
	const git = createRepository(paths.repository, `${context.upstreamUrl}${source.repository}`);
	const target = fetchVersions(git, source, to);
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
	review.licenses = changedLicenses(git, source.base, target.commit);
	const state = { skill, base: source.base, target, ...trees, conflicts };
	const changes = applyTree(join(root, folder), mine, result);
	writeFileSync(paths.file, JSON.stringify(state, null, 2));
	const ignored = ignoredFiles(root, folder, changes);
	return { skill, base: source.base, target, upstreamChanges, changes, conflicts, lineEndings, ignored, review, ...inspect(root, git, state) };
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

export function recordBase(context, skill, { settled, acceptLost }) {
	const { paths, state } = readState(context.root, skill);
	const { markers, lost } = verify(context, skill);
	const refused = markers.map(({ path }) => `conflict markers left in ${path}`);
	const unmarked = state.conflicts.filter(({ type, path }) => type !== "contents" && !settled.includes(path));
	refused.push(...unmarked.map(({ path, type }) => `settle the ${type} conflict, then pass --settled ${path}`));
	if (lost.length !== acceptLost) {
		refused.push(`${lost.length} local edits are lost, --accept-lost says ${acceptLost}; run verify for the list`);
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
