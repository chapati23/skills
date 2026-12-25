// Git access to an upstream repository, and the choice of the version to
// compare with. Upstream objects go into a separate bare repository: nothing
// is checked out, so no upstream hook, filter or attribute takes effect.

import { spawnSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";

const TIMEOUT_MS = 180_000;
const MAX_OUTPUT = 512 * 1024 * 1024;

// Variables such as GIT_DIR, set when this runs from a git hook, would point
// every call at another repository. Git names them itself. Others stay: a host
// can need GIT_SSL_CAINFO to reach GitHub.
const REPOSITORY_VARIABLES = new Set(
	spawnSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8" }).stdout?.split("\n") ?? [],
);

function cleanEnvironment(extra) {
	const kept = Object.entries(process.env).filter(([name]) => !REPOSITORY_VARIABLES.has(name));
	return { ...Object.fromEntries(kept), GIT_TERMINAL_PROMPT: "0", LC_ALL: "C", ...extra };
}

function run(args, { env = {}, input, allow = [0], encoding = "utf8" } = {}) {
	const result = spawnSync("git", args, {
		env: cleanEnvironment(env),
		input,
		encoding,
		maxBuffer: MAX_OUTPUT,
		timeout: TIMEOUT_MS,
	});
	if (result.error || !allow.includes(result.status)) {
		const reason = result.error?.message ?? String(result.stderr).trim().split("\n").slice(-3).join("; ");
		throw new Error(`git ${args.filter((arg) => arg !== "-c" && !arg.startsWith("core.")).slice(2, 5).join(" ")} failed: ${reason || `exit ${result.status}`}`);
	}
	return { status: result.status, stdout: result.stdout };
}

export function localGit(root) {
	return (args, options) => run(["-C", root, ...args], options);
}

// The user's own git configuration does not apply to upstream content.
const ISOLATED = {
	GIT_CONFIG_GLOBAL: "/dev/null",
	GIT_CONFIG_NOSYSTEM: "1",
	GIT_ATTR_NOSYSTEM: "1",
	GIT_AUTHOR_NAME: "upstream-sync",
	GIT_AUTHOR_EMAIL: "upstream-sync@localhost",
	GIT_COMMITTER_NAME: "upstream-sync",
	GIT_COMMITTER_EMAIL: "upstream-sync@localhost",
};

export function openRepository(directory) {
	return (args, options = {}) => run(["-C", directory, "-c", "core.attributesFile=/dev/null", ...args], { ...options, env: ISOLATED });
}

export function createRepository(directory, url) {
	rmSync(directory, { recursive: true, force: true });
	mkdirSync(directory, { recursive: true });
	const git = openRepository(directory);
	git(["init", "--quiet", "--bare"]);
	git(["remote", "add", "origin", url]);
	return git;
}

function compareVersions(a, b) {
	for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
		if ((a[i] ?? 0) !== (b[i] ?? 0)) {
			return (a[i] ?? 0) - (b[i] ?? 0);
		}
	}
	return 0;
}

// The highest <prefix><number>[.<number>...] tag. Pre-releases do not match.
function newestTag(git, prefix) {
	const names = git(["ls-remote", "--tags", "--refs", "origin"])
		.stdout.split("\n")
		.map((line) => line.split("\t")[1]?.replace("refs/tags/", ""))
		.filter((name) => name?.startsWith(prefix) && /^\d+(\.\d+)*$/.test(name.slice(prefix.length)));
	if (names.length === 0) {
		throw new Error(`upstream has no release tag that matches ${prefix}*`);
	}
	const version = (name) => name.slice(prefix.length).split(".").map(Number);
	return names.sort((a, b) => compareVersions(version(a), version(b))).at(-1);
}

function commitOf(git, ref) {
	return git(["rev-parse", "--verify", "--end-of-options", `${ref}^{commit}`]).stdout.trim();
}

export function treeAt(git, commit, path) {
	const entry = git(["ls-tree", "-z", commit, "--", path]).stdout.split("\0")[0];
	const [, type, oid, name] = /^\d+ (\w+) ([0-9a-f]+)\t(.*)$/s.exec(entry) ?? [];
	if (type !== "tree" || name !== path) {
		throw new Error(`upstream has no folder ${path} at ${commit}; it may have moved`);
	}
	return oid;
}

// Fetch the recorded base and the target. The filters leave file contents
// out; git fetches the ones a later command reads.
export function fetchVersions(git, source, to) {
	const base = source.base ? [source.base] : [];
	const tag = to ?? (source.tagPrefix ? newestTag(git, source.tagPrefix) : null);
	if (tag === null) {
		git(["fetch", "--quiet", "--no-tags", "--filter=blob:none", "origin", "+HEAD:refs/sync/target", ...base]);
		const commit = git(["log", "-1", "--format=%H", "refs/sync/target", "--", source.path]).stdout.trim();
		if (!commit) {
			throw new Error(`no upstream commit touches ${source.path}`);
		}
		treeAt(git, "refs/sync/target", source.path);
		return { ref: "default branch", commit };
	}
	if (!/^[\w][\w./+-]*$/.test(tag)) {
		throw new Error(`cannot use "${tag}" as a tag or commit`);
	}
	const wanted = /^[0-9a-f]{40}$/.test(tag) ? tag : `refs/tags/${tag}`;
	git(["fetch", "--quiet", "--no-tags", "--filter=tree:0", "origin", `+${wanted}:refs/sync/target`, ...base]);
	return { ref: tag, commit: commitOf(git, "refs/sync/target") };
}

// Is the target newer than the base, older (or the same), or on another line
// of history, such as a patch release cut from an old branch?
export function compareHistory(git, base, target) {
	const contains = (newer, older) => git(["merge-base", "--is-ancestor", older, newer], { allow: [0, 1] }).status === 0;
	if (contains(base, target)) {
		return "older";
	}
	return contains(target, base) ? "newer" : "diverged";
}

export function listTree(git, tree, { recursive = true } = {}) {
	const files = new Map();
	const { stdout } = git(["ls-tree", ...(recursive ? ["-r"] : []), "-z", tree]);
	// Decoding replaced a byte: the name on disk would be another one.
	if (stdout.includes("\ufffd")) {
		throw new Error("a file name upstream is not valid UTF-8; sync this skill by hand");
	}
	for (const entry of stdout.split("\0").filter(Boolean)) {
		const [, mode, oid, path] = /^(\d+) \w+ ([0-9a-f]+)\t(.*)$/s.exec(entry);
		files.set(path, { mode, oid });
	}
	return files;
}

export function readBlob(git, oid) {
	return git(["cat-file", "blob", oid], { encoding: "buffer" }).stdout;
}

export function changedFiles(before, after) {
	const changes = [];
	for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
		const [old, now] = [before.get(path), after.get(path)];
		if (!old || !now) {
			changes.push({ path, change: old ? "deleted" : "added" });
		} else if (old.oid !== now.oid || old.mode !== now.mode) {
			changes.push({ path, change: "modified" });
		}
	}
	return changes;
}
