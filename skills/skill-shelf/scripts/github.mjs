// GitHub access for skill-shelf: resolve a ref to a commit, list a tree,
// and read a file at a pinned commit. Node 18+ standard library only.
//
// Transport order, per request kind:
//   file bytes: raw.githubusercontent.com, then the API blob endpoint
//   API calls:  api.github.com (with GITHUB_TOKEN or GH_TOKEN when set),
//               then the GitHub CLI (`gh api`) when it is installed
// A transport that fails once is skipped for the rest of the run, so a
// blocked host costs one timeout, not one per file.
//
// Every file read is checked against the git blob SHA that the pinned tree
// lists for it. Content that does not hash to that SHA is refused, whichever
// transport delivered it.

import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { isPlainRepo, label, nameError } from "./names.mjs";

const TIMEOUT_MS = 20_000;

export class ShelfError extends Error {}

// Parse "owner/repo", "owner/repo@ref", or a GitHub URL (with an optional
// .git suffix, or a /tree/... or /blob/... path) into
// { owner, repo, ref, treePath }. treePath holds the segments after /tree/:
// a ref may itself contain slashes ("feature/design"), so the split between
// ref and folder is left to resolveTreePath, which asks GitHub.
export function parseRepo(input) {
	const gh = splitRepo(input);
	if (!isPlainRepo(gh)) throw new ShelfError(nameError("the repository name"));
	return gh;
}

function splitRepo(input) {
	const text = String(input ?? "").trim();
	let m = text.match(/^([\w.-]+)\/([\w.-]+?)(?:@([\w./-]+))?$/);
	if (m && !text.includes("://")) {
		return { owner: m[1], repo: m[2].replace(/\.git$/, ""), ref: m[3] ?? null, treePath: null };
	}
	m = text.match(
		/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/(?:tree|blob)\/([^?#]+?))?\/?(?:[?#].*)?$/,
	);
	if (m) {
		let segs = null;
		try {
			segs = m[3] ? m[3].split("/").filter(Boolean).map(decodeURIComponent) : null;
		} catch {
			throw new ShelfError("not a valid GitHub URL: it holds a malformed % escape");
		}
		// A /blob/ link names a file; the skill is the folder that holds it.
		if (segs && /\/blob\//.test(text)) segs = segs.slice(0, -1);
		return { owner: m[1], repo: m[2], ref: null, treePath: segs?.length ? segs : null };
	}
	throw new ShelfError("not a GitHub repository: use owner/repo or https://github.com/owner/repo");
}

// The SHA-1 that git gives a blob with these bytes.
export function gitBlobSha(buffer) {
	const header = Buffer.from(`blob ${buffer.length}\0`);
	return createHash("sha1").update(header).update(buffer).digest("hex");
}

function runGh(args) {
	return new Promise((resolve, reject) => {
		execFile("gh", args, { maxBuffer: 64 * 1024 * 1024 }, (err, stdout, stderr) => {
			if (err) reject(new ShelfError(`gh ${args.join(" ")}: ${String(stderr || err.message).trim()}`));
			else resolve(stdout);
		});
	});
}

// The default transport. Tests pass their own object with the same three
// methods: api(path) -> JSON, raw(owner, repo, commit, path) -> Buffer.
export function createTransport({ fetchImpl = globalThis.fetch, env = process.env, gh = runGh } = {}) {
	const token = env.GITHUB_TOKEN || env.GH_TOKEN || "";
	const down = new Set();
	const used = new Set();

	async function viaFetch(url, headers) {
		const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
		if (!res.ok) {
			const err = new ShelfError(`${res.status} from ${new URL(url).host}`);
			err.status = res.status;
			throw err;
		}
		return Buffer.from(await res.arrayBuffer());
	}

	const notFound = (path) => new ShelfError(`not found on GitHub (or private without credentials): ${path}`);

	async function viaGh(path) {
		const out = await gh(["api", path]);
		used.add("gh api");
		return JSON.parse(out);
	}

	async function api(path) {
		// For messages: percent-encoding keeps a few characters outside the name rule.
		const said = path.replace(/[^\w./%?=-]/g, "_");
		let apiSaid404 = false;
		if (!down.has("api")) {
			try {
				const headers = { Accept: "application/vnd.github+json", "User-Agent": "skill-shelf" };
				if (token) headers.Authorization = `Bearer ${token}`;
				const body = await viaFetch(`https://api.github.com/${path}`, headers);
				used.add("api.github.com");
				return JSON.parse(body.toString("utf8"));
			} catch (err) {
				// GitHub answers 404 for a private resource asked for without
				// credentials, so a 404 without a token still tries gh, which
				// carries its own login. With a token, a 404 is an answer.
				// 422 is GitHub's answer for an unknown commit-ish.
				if (err.status === 422 || (err.status === 404 && token)) throw notFound(said);
				if (err.status === 404) apiSaid404 = true;
				else down.add("api");
			}
		}
		if (!down.has("gh")) {
			try {
				return await viaGh(path);
			} catch (err) {
				if (/HTTP (404|422)|Not Found|No commit found/.test(err.message)) throw notFound(said);
				down.add("gh");
			}
		}
		// gh is missing or logged out: the API's own 404 is the answer.
		if (apiSaid404) throw notFound(said);
		throw new ShelfError(
			`cannot reach the GitHub API for ${said}; set GITHUB_TOKEN or install and log in to the GitHub CLI (gh)`,
		);
	}

	async function raw(owner, repo, commit, path, blobSha) {
		if (!down.has("raw")) {
			try {
				const url = `https://raw.githubusercontent.com/${owner}/${repo}/${commit}/${path
					.split("/")
					.map(encodeURIComponent)
					.join("/")}`;
				const buf = await viaFetch(url, { "User-Agent": "skill-shelf" });
				used.add("raw.githubusercontent.com");
				return buf;
			} catch (err) {
				// raw answers 404 for private repositories; the blob API below
				// can still read them with credentials. Other errors mean the
				// host is unusable for this run.
				if (err.status !== 404) down.add("raw");
			}
		}
		const blob = await api(`repos/${owner}/${repo}/git/blobs/${blobSha}`);
		return Buffer.from(blob.content, blob.encoding === "base64" ? "base64" : "utf8");
	}

	return { api, raw, used };
}

// A full or abbreviated commit SHA. A branch named like hex is treated as a
// SHA too; pin such a branch by its URL instead.
export const isSha = (ref) => /^[0-9a-f]{7,40}$/i.test(String(ref ?? ""));

// A pin is a full SHA: it is printed in commands, and a shorter one can name
// something else later.
export const isFullSha = (sha) => typeof sha === "string" && /^[0-9a-f]{40}$/.test(sha);
export function assertFullSha(sha) {
	if (!isFullSha(sha)) throw new ShelfError("not a full commit SHA; refusing it");
}

// Check that a commit is part of the tracked branch's history. GitHub serves
// commits from any fork in a repository's network under the parent's name,
// so a SHA alone does not prove the content is upstream's.
export async function assertReachable(transport, { owner, repo }, commit, track) {
	const cmp = await transport.api(`repos/${owner}/${repo}/compare/${commit}...${encodeURIComponent(track)}`);
	if (cmp.status !== "ahead" && cmp.status !== "identical") {
		throw new ShelfError(
			`commit ${commit.slice(0, 7)} is not in the history of ${owner}/${repo} ${label(track)} (compare status: ${cmp.status}); refusing to pin it`,
		);
	}
}

// Resolve a branch, tag or SHA (default: the default branch) to a commit SHA.
// `track` is the ref that refresh follows later: the given branch or tag, or
// the default branch when the input was a bare commit SHA or no ref at all.
export async function resolveCommit(transport, { owner, repo, ref }) {
	let track = ref && !isSha(ref) ? ref : null;
	if (!track) track = (await transport.api(`repos/${owner}/${repo}`)).default_branch;
	const commit = await transport.api(`repos/${owner}/${repo}/commits/${encodeURIComponent(ref || track)}`);
	assertFullSha(commit.sha);
	return { commit: commit.sha, track, date: commit.commit?.committer?.date ?? null };
}

// List every blob under `only` (a folder path, or "" for the whole tree) at
// a commit: [{ path, sha, size }], paths from the repository root. One
// recursive listing of the commit usually covers it. When GitHub truncates
// that listing, the folder is reached by walking one tree level per path
// segment, so a very large repository can still be shelved by folder.
export async function listTree(transport, { owner, repo }, commit, only = "") {
	const segs = String(only ?? "").split("/").filter(Boolean);
	const prefix = segs.length ? `${segs.join("/")}/` : "";
	const blobs = (tree, base) =>
		tree.filter((e) => e.type === "blob").map((e) => ({ path: base + e.path, sha: e.sha, size: e.size }));
	const whole = await transport.api(`repos/${owner}/${repo}/git/trees/${commit}?recursive=1`);
	if (!whole.truncated) return blobs(whole.tree, "").filter((e) => e.path.startsWith(prefix));
	if (!segs.length) {
		throw new ShelfError(`the tree of ${owner}/${repo} is too large for one GitHub API call; shelve one folder with --only`);
	}
	let sha = commit;
	for (let i = 0; i < segs.length; i++) {
		const level = await transport.api(`repos/${owner}/${repo}/git/trees/${sha}`);
		const hit = level.tree.find((e) => e.path === segs[i] && e.type === "tree");
		if (!hit) throw new ShelfError(`no folder ${segs.slice(0, i + 1).join("/")} in ${owner}/${repo} at ${commit.slice(0, 7)}`);
		sha = hit.sha;
	}
	const sub = await transport.api(`repos/${owner}/${repo}/git/trees/${sha}?recursive=1`);
	if (sub.truncated) {
		throw new ShelfError(`the folder ${segs.join("/")} of ${owner}/${repo} is too large for one GitHub API call; pick a smaller folder`);
	}
	return blobs(sub.tree, prefix);
}

// Split /tree/<segments> into a ref and a folder by asking GitHub for the
// longest leading run of segments that names a commit-ish.
export async function resolveTreePath(transport, { owner, repo }, segs) {
	for (let n = segs.length; n >= 1; n--) {
		const ref = segs.slice(0, n).join("/");
		try {
			await transport.api(`repos/${owner}/${repo}/commits/${encodeURIComponent(ref)}`);
			return { ref, only: segs.slice(n).join("/") };
		} catch (err) {
			if (!(err instanceof ShelfError) || !/not found/.test(err.message)) throw err;
		}
	}
	throw new ShelfError(`no branch, tag or commit in ${owner}/${repo} matches ${label(segs.join("/"))}`);
}

// Read one file at a commit and refuse it unless it hashes to blobSha.
export async function readVerified(transport, { owner, repo }, commit, entry) {
	const buf = await transport.raw(owner, repo, commit, entry.path, entry.sha);
	const actual = gitBlobSha(buf);
	if (actual !== entry.sha) {
		throw new ShelfError(
			`content of ${entry.path} does not match the pinned tree (expected blob ${entry.sha.slice(0, 12)}, got ${actual.slice(0, 12)}); refusing it`,
		);
	}
	return buf;
}
