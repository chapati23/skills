#!/usr/bin/env node
// skill-shelf: keep third-party skills on a shelf instead of in the catalog,
// and pull one in, at a pinned commit, only when a task needs it.
//
//   node shelf.mjs <command> [args]      (run with no command for help)
//
// The shelf is one JSON file: $SKILL_SHELF_FILE, else ~/.skill-shelf/shelf.json.
// Fetched files go to $SKILL_SHELF_CACHE, else <os tmpdir>/skill-shelf.
// Node 18+ standard library only.

import { realpathSync } from "node:fs";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, posix } from "node:path";
import { fileURLToPath } from "node:url";
import { ShelfError, createTransport, listTree, parseRepo, readVerified, resolveCommit } from "./github.mjs";
import { entryFromSkill, rank } from "./index.mjs";
import { isExecutable, isText, vet } from "./vet.mjs";

export const PROMOTE_AFTER = 3;
const MAX_FILE_BYTES = 1024 * 1024;

export function shelfPath(env = process.env) {
	return env.SKILL_SHELF_FILE || join(homedir(), ".skill-shelf", "shelf.json");
}

export function cacheDir(env = process.env) {
	return env.SKILL_SHELF_CACHE || join(tmpdir(), "skill-shelf");
}

export async function loadShelf(file) {
	let text;
	try {
		text = await readFile(file, "utf8");
	} catch (err) {
		if (err.code === "ENOENT") return { version: 1, repos: [] };
		throw err;
	}
	let shelf;
	try {
		shelf = JSON.parse(text);
	} catch (err) {
		throw new ShelfError(`${file} is not valid JSON: ${err.message}`);
	}
	if (!Array.isArray(shelf.repos)) throw new ShelfError(`${file} has no "repos" list`);
	return shelf;
}

// Write through a temporary file, so an interrupted write leaves the old shelf.
export async function saveShelf(file, shelf) {
	await mkdir(dirname(file), { recursive: true });
	const tmp = `${file}.${process.pid}.tmp`;
	await writeFile(tmp, `${JSON.stringify(shelf, null, 2)}\n`);
	await rename(tmp, file);
}

const repoId = (r) => `${r.owner}/${r.repo}`;
const skillId = (r, s) => `${repoId(r)}:${s.name}`;
const short = (sha) => sha.slice(0, 7);

function findRepo(shelf, id) {
	const want = String(id).toLowerCase();
	const repo = shelf.repos.find(
		(r) => repoId(r).toLowerCase() === want || r.url.toLowerCase().replace(/\/$/, "") === want.replace(/\/$/, ""),
	);
	if (!repo) throw new ShelfError(`no shelved repository ${id}; run "list" to see the shelf`);
	return repo;
}

// Accept "owner/repo:name" or a bare name that is unique on the shelf.
export function findSkill(shelf, id) {
	const text = String(id ?? "");
	const [rid, name] = text.includes(":") ? text.split(/:(.*)/s) : [null, text];
	const hits = [];
	for (const r of shelf.repos) {
		if (rid && repoId(r).toLowerCase() !== rid.toLowerCase()) continue;
		for (const s of r.skills) if (s.name.toLowerCase() === name.toLowerCase()) hits.push({ repo: r, skill: s });
	}
	if (hits.length === 1) return hits[0];
	if (!hits.length) throw new ShelfError(`no shelved skill ${text}; run "search <words>" to find one`);
	throw new ShelfError(`${text} is ambiguous: ${hits.map((h) => skillId(h.repo, h.skill)).join(", ")}`);
}

async function mapLimit(items, limit, fn) {
	const out = new Array(items.length);
	let next = 0;
	const worker = async () => {
		while (next < items.length) {
			const i = next++;
			out[i] = await fn(items[i], i);
		}
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
	return out;
}

function skillFiles(tree, only) {
	const prefix = only ? `${only.replace(/^\/+|\/+$/g, "")}/` : "";
	return tree.filter((e) => /(^|\/)SKILL\.md$/.test(e.path) && (`${e.path}`.startsWith(prefix) || !prefix));
}

async function indexSkills(transport, gh, commit, entries) {
	return mapLimit(entries, 8, async (entry) => {
		const text = (await readVerified(transport, gh, commit, entry)).toString("utf8");
		return { ...entryFromSkill({ path: entry.path, sha: entry.sha, text }), uses: 0 };
	});
}

const today = (now) => (now ?? new Date()).toISOString().slice(0, 10);

// shelve: pin a repository at a commit and index every SKILL.md in it.
export async function shelve(transport, shelf, input, { why = "", only = "", now } = {}) {
	const gh = parseRepo(input);
	const existing = shelf.repos.find((r) => repoId(r).toLowerCase() === `${gh.owner}/${gh.repo}`.toLowerCase());
	if (existing) {
		throw new ShelfError(`${repoId(existing)} is already shelved at ${short(existing.commit)}; use "refresh ${repoId(existing)}"`);
	}
	const head = await resolveCommit(transport, gh);
	const tree = await listTree(transport, gh, head.commit);
	const found = skillFiles(tree, only);
	if (!found.length) throw new ShelfError(`no SKILL.md files in ${gh.owner}/${gh.repo}${only ? ` under ${only}` : ""}`);
	const skills = await indexSkills(transport, gh, head.commit, found);
	skills.sort((a, b) => a.path.localeCompare(b.path));
	const repo = {
		owner: gh.owner,
		repo: gh.repo,
		url: `https://github.com/${gh.owner}/${gh.repo}`,
		ref: head.track,
		commit: head.commit,
		commit_date: head.date,
		only: only || undefined,
		shelved_on: today(now),
		pinned_on: today(now),
		why,
		skills,
	};
	shelf.repos.push(repo);
	return repo;
}

// refresh: compare the pinned commit with the tip of the tracked ref. With
// apply, re-pin and re-index; notes and tags the user set by hand survive.
export async function refresh(transport, shelf, id, { apply = false, now } = {}) {
	const repos = id ? [findRepo(shelf, id)] : shelf.repos;
	const reports = [];
	for (const repo of repos) {
		const gh = { owner: repo.owner, repo: repo.repo, ref: repo.ref };
		const head = await resolveCommit(transport, gh);
		const report = { repo: repoId(repo), from: repo.commit, to: head.commit, added: [], removed: [], changed: [], applied: false };
		reports.push(report);
		if (head.commit === repo.commit) continue;
		report.compare = `${repo.url}/compare/${short(repo.commit)}...${short(head.commit)}`;
		const tree = await listTree(transport, gh, head.commit);
		const found = skillFiles(tree, repo.only);
		const byDir = new Map(repo.skills.map((s) => [s.path, s]));
		const nextDirs = new Set();
		const toIndex = [];
		for (const e of found) {
			const dir = e.path.replace(/\/?SKILL\.md$/, "");
			nextDirs.add(dir);
			const old = byDir.get(dir);
			if (!old) {
				report.added.push(dir);
				toIndex.push(e);
			} else if (old.blob !== e.sha) {
				report.changed.push(dir);
				toIndex.push(e);
			}
		}
		for (const dir of byDir.keys()) if (!nextDirs.has(dir)) report.removed.push(dir);
		if (!apply) continue;
		const fresh = new Map((await indexSkills(transport, gh, head.commit, toIndex)).map((s) => [s.path, s]));
		repo.skills = [...nextDirs]
			.map((dir) => {
				const old = byDir.get(dir);
				const neu = fresh.get(dir);
				if (!neu) return old;
				if (!old) return neu;
				const keep = old.curated ? { purpose: old.purpose, use_when: old.use_when, tags: old.tags, notes: old.notes, curated: true } : {};
				return { ...neu, ...keep, uses: old.uses ?? 0, last_used: old.last_used };
			})
			.sort((a, b) => a.path.localeCompare(b.path));
		repo.commit = head.commit;
		repo.commit_date = head.date;
		repo.pinned_on = today(now);
		report.applied = true;
	}
	return reports;
}

// Normalise a file path given relative to the skill folder; refuse anything
// that leaves the repository.
export function resolveInRepo(skillDir, file) {
	if (posix.isAbsolute(file) || /^[a-zA-Z]:/.test(file)) throw new ShelfError(`not a relative path: ${file}`);
	const full = posix.normalize(posix.join(skillDir, file));
	if (full === ".." || full.startsWith("../")) throw new ShelfError(`path leaves the repository: ${file}`);
	return full;
}

// fetch: copy SKILL.md (and any --file) at the pinned commit into the cache,
// verify each against the pinned tree, and vet it.
export async function fetchSkill(transport, shelf, id, { files = [], cache, now, peek = false } = {}) {
	const { repo, skill } = findSkill(shelf, id);
	const gh = { owner: repo.owner, repo: repo.repo };
	const root = join(cache, `${repo.owner}-${repo.repo}@${repo.commit.slice(0, 12)}`);
	const wanted = [{ path: posix.join(skill.path, "SKILL.md"), sha: skill.blob }];
	let tree = null;
	let treeError = null;
	try {
		tree = await listTree(transport, gh, repo.commit);
	} catch (err) {
		treeError = err.message;
	}
	for (const f of files) {
		const full = resolveInRepo(skill.path, f);
		if (!tree) throw new ShelfError(`cannot list ${repoId(repo)} to fetch ${f}: ${treeError}`);
		const entry = tree.find((e) => e.path === full);
		if (!entry) throw new ShelfError(`${full} is not in ${repoId(repo)} at ${short(repo.commit)}`);
		if (!isText(full)) throw new ShelfError(`${full} is not a text file; open it on GitHub instead`);
		if (entry.size > MAX_FILE_BYTES) throw new ShelfError(`${full} is ${entry.size} bytes; the limit is ${MAX_FILE_BYTES}`);
		if (!wanted.some((w) => w.path === full)) wanted.push(entry);
	}
	const fetched = [];
	for (const entry of wanted) {
		const buf = await readVerified(transport, gh, repo.commit, entry);
		const out = join(root, ...entry.path.split("/"));
		await mkdir(dirname(out), { recursive: true });
		await writeFile(out, buf);
		const text = buf.toString("utf8");
		fetched.push({ path: entry.path, local: out, bytes: buf.length, findings: vet(text, { path: entry.path }) });
	}
	const siblings = tree
		? tree
				.filter((e) => e.path.startsWith(`${skill.path}/`) && e.path !== `${skill.path}/SKILL.md`)
				.map((e) => ({ path: e.path.slice(skill.path.length + 1), size: e.size, executable: isExecutable(e.path) }))
		: null;
	if (!peek) {
		skill.uses = (skill.uses ?? 0) + 1;
		skill.last_used = today(now);
	}
	return { repo, skill, fetched, siblings, treeError };
}

export function installCommand(repo, skill) {
	return `npx skills add ${repoId(repo)}@${repo.commit} --skill ${skill.name}`;
}

// describe: a description line for the installed skill that names the
// domains on this shelf, so the runtime triggers it on those tasks.
export function suggestDescription(shelf) {
	const counts = new Map();
	for (const r of shelf.repos)
		for (const s of r.skills) {
			const group = s.path.split("/").slice(0, -1).filter((p) => !/^(skills?|agent-skills|\.agents|\.claude)$/i.test(p)).pop();
			if (group) counts.set(group, (counts.get(group) ?? 0) + 1);
		}
	const top = [...counts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([g]) => g.replace(/-/g, " "));
	const domains = top.length ? top.join(", ") : "your shelved domains";
	return `Check the user's skill shelf of bookmarked, uninstalled third-party skills before specialist work in ${domains}, and pull the one matching skill at its pinned commit. Also shelve, search, refresh or promote shelved skill repositories on request.`;
}

// ---------- CLI ----------

const HELP = `skill-shelf: bookmark skill repos without installing them; pull one in when a task needs it.

usage: node shelf.mjs <command> [args]

  shelve <owner/repo | github url> [--why TEXT] [--only SUBDIR]
                          pin the repo at its current commit and index every SKILL.md
  search <task words...> [--limit N] [--json]
                          rank shelved skills against a task
  fetch <skill> [--file PATH]... [--peek]
                          copy SKILL.md (and named files) at the pinned commit into the
                          cache, verify them against the pinned tree, and vet them;
                          --peek reads without counting a use
  show <skill> [--json]   one shelved skill in full
  list [owner/repo] [--json]
                          repositories, or the skills of one repository
  tag <skill> [--purpose T] [--use-when T] [--tags a,b] [--notes T]
                          correct an entry by hand; refresh keeps these edits
  refresh [owner/repo] [--apply]
                          compare the pin with upstream; --apply re-pins
  promote <skill>         print the command that installs the skill for real
  unshelve <owner/repo>   remove a repository from the shelf
  describe                suggest a description line that names your shelf's domains
  path                    print the shelf file and cache locations

<skill> is owner/repo:name, or a bare name when it is unique.
shelf: $SKILL_SHELF_FILE or ~/.skill-shelf/shelf.json   cache: $SKILL_SHELF_CACHE or <tmp>/skill-shelf`;

export function parseArgs(argv) {
	const pos = [];
	const opts = { file: [] };
	for (let i = 0; i < argv.length; i++) {
		const a = argv[i];
		if (!a.startsWith("--")) {
			pos.push(a);
			continue;
		}
		const [k, inline] = a.slice(2).split(/=(.*)/s);
		if (["json", "apply", "help", "peek"].includes(k)) {
			opts[k] = true;
			continue;
		}
		const v = inline ?? argv[++i];
		if (v === undefined) throw new ShelfError(`--${k} needs a value`);
		if (k === "file") opts.file.push(v);
		else opts[k.replace(/-(\w)/g, (_, c) => c.toUpperCase())] = v;
	}
	return { pos, opts };
}

function fmtSize(n) {
	return n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`;
}

export async function main(argv, { env = process.env, transport = createTransport({ env }), out = console.log, now } = {}) {
	const { pos, opts } = parseArgs(argv);
	const [cmd, ...rest] = pos;
	if (!cmd || opts.help || cmd === "help") {
		out(HELP);
		return 0;
	}
	const file = shelfPath(env);
	const shelf = await loadShelf(file);
	const json = (v) => out(JSON.stringify(v, null, 2));

	switch (cmd) {
		case "path":
			out(`shelf ${file}\ncache ${cacheDir(env)}`);
			return 0;

		case "shelve": {
			if (!rest[0]) throw new ShelfError("shelve needs a repository: owner/repo or a GitHub URL");
			const repo = await shelve(transport, shelf, rest[0], { why: opts.why ?? "", only: opts.only ?? "", now });
			await saveShelf(file, shelf);
			const groups = new Map();
			for (const s of repo.skills) {
				const g = s.path.split("/").slice(-2, -1)[0] || "(root)";
				groups.set(g, (groups.get(g) ?? 0) + 1);
			}
			out(`shelved ${repoId(repo)} at ${short(repo.commit)} (tracking ${repo.ref}): ${repo.skills.length} skills, none installed`);
			out(`  ${[...groups].map(([g, n]) => `${g} ${n}`).join(" · ")}`);
			out(`  shelf: ${file}`);
			return 0;
		}

		case "search": {
			const query = rest.join(" ");
			if (!query) throw new ShelfError("search needs task words");
			const all = shelf.repos.flatMap((r) => r.skills.map((s) => ({ ...s, _repo: r })));
			const hits = rank(all, query, { limit: Number(opts.limit) || 8 });
			if (opts.json) {
				json(hits.map((h) => ({ id: skillId(h.skill._repo, h.skill), score: h.score, coverage: h.coverage, purpose: h.skill.purpose, use_when: h.skill.use_when })));
				return 0;
			}
			if (!hits.length) {
				out(`no shelved skill matches "${query}" (${all.length} on the shelf)`);
				return 0;
			}
			out(`${hits.length} of ${all.length} shelved skills for "${query}":`);
			for (const h of hits) {
				const weak = h.coverage < 0.5 ? `  (weak: matches ${Math.round(h.coverage * 100)}% of the task words)` : "";
				out(`  ${h.score.toFixed(1).padStart(6)}  ${skillId(h.skill._repo, h.skill)}${weak}`);
				out(`          ${h.skill.purpose}`);
			}
			return 0;
		}

		case "show": {
			const { repo, skill } = findSkill(shelf, rest[0]);
			if (opts.json) return json({ id: skillId(repo, skill), repo: repoId(repo), commit: repo.commit, ...skill }), 0;
			out(`${skillId(repo, skill)}`);
			out(`  purpose   ${skill.purpose}`);
			if (skill.use_when) out(`  use when  ${skill.use_when}`);
			out(`  tags      ${(skill.tags ?? []).join(", ")}`);
			if (skill.notes) out(`  notes     ${skill.notes}`);
			out(`  source    ${repo.url}/tree/${repo.commit}/${skill.path}`);
			out(`  used      ${skill.uses ?? 0}×${skill.last_used ? `, last ${skill.last_used}` : ""}`);
			return 0;
		}

		case "list": {
			if (rest[0]) {
				const repo = findRepo(shelf, rest[0]);
				if (opts.json) return json(repo), 0;
				out(`${repoId(repo)} @ ${short(repo.commit)} · ${repo.skills.length} skills`);
				for (const s of repo.skills) out(`  ${s.name.padEnd(36)} ${s.purpose.slice(0, 90)}`);
				return 0;
			}
			if (opts.json) return json(shelf.repos.map((r) => ({ id: repoId(r), commit: r.commit, skills: r.skills.length, why: r.why, shelved_on: r.shelved_on }))), 0;
			if (!shelf.repos.length) {
				out(`the shelf is empty (${file}); add a repository with: shelve owner/repo --why "..."`);
				return 0;
			}
			for (const r of shelf.repos) {
				out(`${repoId(r)} @ ${short(r.commit)} · ${r.skills.length} skills · shelved ${r.shelved_on}${r.why ? ` · ${r.why}` : ""}`);
			}
			return 0;
		}

		case "tag": {
			const { repo, skill } = findSkill(shelf, rest[0]);
			if (opts.purpose !== undefined) skill.purpose = opts.purpose;
			if (opts.useWhen !== undefined) skill.use_when = opts.useWhen;
			if (opts.notes !== undefined) skill.notes = opts.notes;
			if (opts.tags !== undefined) skill.tags = opts.tags.split(",").map((t) => t.trim()).filter(Boolean);
			skill.curated = true;
			await saveShelf(file, shelf);
			out(`updated ${skillId(repo, skill)}`);
			return 0;
		}

		case "refresh": {
			const reports = await refresh(transport, shelf, rest[0], { apply: opts.apply, now });
			if (opts.apply) await saveShelf(file, shelf);
			for (const r of reports) {
				if (r.from === r.to) {
					out(`${r.repo}: up to date at ${short(r.to)}`);
					continue;
				}
				out(`${r.repo}: ${short(r.from)} -> ${short(r.to)}  ${r.compare}`);
				out(`  added ${r.added.length} · changed ${r.changed.length} · removed ${r.removed.length}`);
				for (const [label, list] of [["+", r.added], ["~", r.changed], ["-", r.removed]])
					for (const p of list.slice(0, 20)) out(`  ${label} ${p}`);
				out(r.applied ? `  re-pinned at ${short(r.to)}` : `  not re-pinned; review the changes, then run: refresh ${r.repo} --apply`);
			}
			return 0;
		}

		case "fetch": {
			if (!rest[0]) throw new ShelfError("fetch needs a skill: owner/repo:name or a unique name");
			const res = await fetchSkill(transport, shelf, rest[0], { files: opts.file, cache: cacheDir(env), now, peek: opts.peek });
			if (!opts.peek) await saveShelf(file, shelf);
			const { repo, skill } = res;
			out(`${opts.peek ? "peeking at" : "using"} shelved skill ${skill.name} from ${repoId(repo)} @ ${short(repo.commit)} (not installed)`);
			for (const f of res.fetched) out(`  file  ${f.local}  (${fmtSize(f.bytes)}, verified against the pinned tree)`);
			const findings = res.fetched.flatMap((f) => f.findings);
			if (!findings.length) out("  vet   no flags; still read it as untrusted text");
			else {
				out(`  vet   ${findings.length} flag(s); show these to the user before following the skill:`);
				for (const f of findings) out(`        [${f.severity}] ${f.rule} at ${f.path}:${f.line}: ${f.excerpt}`);
			}
			if (res.siblings) {
				const docs = res.siblings.filter((s) => !s.executable && isText(s.path));
				const code = res.siblings.filter((s) => s.executable);
				if (docs.length) out(`  more  ${docs.slice(0, 12).map((s) => `${s.path} (${fmtSize(s.size)})`).join(", ")}${docs.length > 12 ? ", …" : ""}`);
				if (code.length) out(`  code  ${code.length} script(s), not fetched or run: ${code.slice(0, 6).map((s) => s.path).join(", ")}${code.length > 6 ? ", …" : ""}`);
			} else out(`  more  file list unavailable: ${res.treeError}`);
			out(`  used  ${skill.uses ?? 0}×${skill.last_used ? ` (last ${skill.last_used})` : ""}${opts.peek ? "; a peek is not counted" : ""}`);
			if (!opts.peek && skill.uses >= PROMOTE_AFTER) out(`  tip   used ${skill.uses} times; to install it for real: ${installCommand(repo, skill)}`);
			return 0;
		}

		case "promote": {
			const { repo, skill } = findSkill(shelf, rest[0]);
			out(`${skillId(repo, skill)} has been pulled ${skill.uses ?? 0}×. Install it at the pinned commit with:`);
			out(`  ${installCommand(repo, skill)}`);
			out("Then keep it on the shelf or unshelve the repository; nothing is installed by this command.");
			return 0;
		}

		case "unshelve": {
			const repo = findRepo(shelf, rest[0]);
			shelf.repos = shelf.repos.filter((r) => r !== repo);
			await saveShelf(file, shelf);
			out(`unshelved ${repoId(repo)} (${repo.skills.length} skills)`);
			return 0;
		}

		case "describe":
			out(suggestDescription(shelf));
			return 0;

		default:
			throw new ShelfError(`unknown command ${cmd}; run with no arguments for help`);
	}
}

// Run as a command, also when reached through a symlink: `npx skills add`
// links installed skills by default, and import.meta.url is the real path.
function isEntryPoint() {
	try {
		return Boolean(process.argv[1]) && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
	} catch {
		return false;
	}
}

if (isEntryPoint()) {
	main(process.argv.slice(2)).then(
		(code) => process.exit(code),
		(err) => {
			console.error(`skill-shelf: ${err instanceof ShelfError ? err.message : err.stack}`);
			process.exit(1);
		},
	);
}
