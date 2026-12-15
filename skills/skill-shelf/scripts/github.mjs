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

const TIMEOUT_MS = 20_000;

export class ShelfError extends Error {}

// Parse "owner/repo", "owner/repo@ref", or a GitHub URL (with an optional
// .git suffix or /tree/<ref>/... path) into { owner, repo, ref }.
export function parseRepo(input) {
	const text = String(input ?? "").trim();
	let m = text.match(/^([\w.-]+)\/([\w.-]+?)(?:@([\w./-]+))?$/);
	if (m && !text.includes("://")) {
		return { owner: m[1], repo: m[2].replace(/\.git$/, ""), ref: m[3] ?? null };
	}
	m = text.match(
		/^(?:https?:\/\/)?(?:www\.)?github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:\/tree\/([^?#]+?))?\/?(?:[?#].*)?$/,
	);
	if (m) return { owner: m[1], repo: m[2], ref: m[3] ? m[3].split("/")[0] : null };
	throw new ShelfError(
		`not a GitHub repository: ${text} (use owner/repo or https://github.com/owner/repo)`,
	);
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

	async function api(path) {
		if (!down.has("api")) {
			try {
				const headers = { Accept: "application/vnd.github+json", "User-Agent": "skill-shelf" };
				if (token) headers.Authorization = `Bearer ${token}`;
				const body = await viaFetch(`https://api.github.com/${path}`, headers);
				used.add("api.github.com");
				return JSON.parse(body.toString("utf8"));
			} catch (err) {
				// A 404 is an answer, not a transport failure.
				if (err.status === 404) throw new ShelfError(`not found on GitHub: ${path}`);
				down.add("api");
			}
		}
		if (!down.has("gh")) {
			try {
				const out = await gh(["api", path]);
				used.add("gh api");
				return JSON.parse(out);
			} catch (err) {
				if (/HTTP 404|Not Found/.test(err.message)) throw new ShelfError(`not found on GitHub: ${path}`);
				down.add("gh");
			}
		}
		throw new ShelfError(
			`cannot reach the GitHub API for ${path}; set GITHUB_TOKEN or install and log in to the GitHub CLI (gh)`,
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
				if (err.status === 404) throw new ShelfError(`not found at ${commit.slice(0, 7)}: ${path}`);
				down.add("raw");
			}
		}
		const blob = await api(`repos/${owner}/${repo}/git/blobs/${blobSha}`);
		return Buffer.from(blob.content, blob.encoding === "base64" ? "base64" : "utf8");
	}

	return { api, raw, used };
}

// Resolve a branch, tag or SHA (default: the default branch) to a commit SHA.
// `track` is the ref that refresh follows later: the given branch or tag, or
// the default branch when the input was a bare commit SHA or no ref at all.
export async function resolveCommit(transport, { owner, repo, ref }) {
	let track = ref && !/^[0-9a-f]{40}$/i.test(ref) ? ref : null;
	if (!track) track = (await transport.api(`repos/${owner}/${repo}`)).default_branch;
	const commit = await transport.api(`repos/${owner}/${repo}/commits/${encodeURIComponent(ref || track)}`);
	return { commit: commit.sha, track, date: commit.commit?.committer?.date ?? null };
}

// List every blob of the tree at a commit: [{ path, sha, size }].
export async function listTree(transport, { owner, repo }, commit) {
	const tree = await transport.api(`repos/${owner}/${repo}/git/trees/${commit}?recursive=1`);
	if (tree.truncated) {
		throw new ShelfError(
			`the tree of ${owner}/${repo} is too large for one GitHub API call; shelve a subfolder with --only`,
		);
	}
	return tree.tree.filter((e) => e.type === "blob").map((e) => ({ path: e.path, sha: e.sha, size: e.size }));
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
