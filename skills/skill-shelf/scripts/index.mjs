// Turn SKILL.md files into shelf entries, and rank entries against a task.

// Read `name` and `description` from SKILL.md frontmatter. Handles plain,
// quoted and block (| or >) scalars; other keys are ignored.
export function parseFrontmatter(text) {
	const lines = String(text).replace(/^\uFEFF/, "").split(/\r?\n/);
	if (lines[0]?.trim() !== "---") return {};
	const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
	if (end < 0) return {};
	const out = {};
	for (let i = 1; i < end; i++) {
		const m = lines[i].match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
		if (!m) continue;
		const [, key, rest] = m;
		const cont = [];
		let j = i + 1;
		while (j < end && (/^\s+\S/.test(lines[j]) || lines[j].trim() === "")) cont.push(lines[j++]);
		i = j - 1;
		let value;
		if (/^[|>][+-]?\d?\s*$/.test(rest)) {
			const kept = cont.map((l) => l.trim());
			value = rest.startsWith("|") ? kept.join("\n") : kept.filter(Boolean).join(" ");
		} else {
			value = [rest, ...cont.map((l) => l.trim())].filter(Boolean).join(" ");
			const q = value.match(/^(["'])([\s\S]*)\1$/);
			if (q) value = q[1] === '"' ? q[2].replace(/\\(["\\])/g, "$1").replace(/\\n/g, "\n") : q[2].replace(/''/g, "'");
		}
		out[key] = value.trim();
	}
	return out;
}

const STOP = new Set(
	"a an and are as at be by can do for from has how i in into is it its me my of on or our so that the this to use used uses using when with without you your via any all one two not no only own add make build create".split(
		" ",
	),
);

// Light stemmer: enough to match "backgrounds" with "background" and
// "animating" with "animate"; not a linguistic stemmer.
export function stem(word) {
	let w = word.toLowerCase();
	if (w.length > 7 && w.endsWith("ation")) w = w.slice(0, -3);
	else if (w.length > 5 && w.endsWith("ing")) w = w.slice(0, -3);
	else if (w.length > 4 && w.endsWith("ies")) w = `${w.slice(0, -3)}y`;
	else if (w.length > 4 && /(ses|xes|ches|shes)$/.test(w)) w = w.slice(0, -2);
	else if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) w = w.slice(0, -1);
	else if (w.length > 4 && w.endsWith("ed")) w = w.slice(0, -2);
	if (w.length > 4 && w.endsWith("e")) w = w.slice(0, -1);
	return w;
}

// Words that name the same thing in skill descriptions and task requests.
// Written as plain words; stemmed once below so keys match stemmed tokens.
const ALIAS_WORDS = {
	three: ["threejs", "webgl", "3d"],
	threejs: ["three", "webgl", "3d"],
	webgl: ["threejs", "3d", "shader"],
	"3d": ["threejs", "webgl"],
	bg: ["background"],
	hero: ["landing"],
	landing: ["hero"],
	animate: ["motion"],
	motion: ["animate"],
	video: ["film"],
	film: ["video"],
};
const ALIASES = Object.fromEntries(
	Object.entries(ALIAS_WORDS).map(([k, v]) => [stem(k), v.map(stem)]),
);

// Own keys only: a task word such as "constructor" must not reach
// Object.prototype.
const aliasesOf = (t) => (Object.hasOwn(ALIASES, t) ? ALIASES[t] : []);

export function tokens(text) {
	return (String(text ?? "").toLowerCase().match(/[a-z0-9]+(?:\.[a-z0-9]+)?/g) ?? [])
		.map((t) => t.replace(/\./g, ""))
		.filter((t) => t.length > 1 && !STOP.has(t))
		.map(stem);
}

// Libraries, formats and techniques worth a tag when a description names
// them, so a search for "gsap" or "shader" finds skills whose names do not.
const TECH = [
	["threejs", /three\.?js|\bthree\b/],
	["webgl", /\bwebgl\b/],
	["webgpu", /\bwebgpu\b/],
	["shader", /\bshaders?\b|\bglsl\b/],
	["canvas", /\bcanvas\b/],
	["svg", /\bsvg\b/],
	["css", /\bcss\b/],
	["tailwind", /\btailwind/],
	["react", /\breact\b/],
	["nextjs", /next\.?js/],
	["gsap", /\bgsap\b|scrolltrigger/],
	["lenis", /\blenis\b/],
	["scroll", /\bscroll/],
	["particles", /\bparticles?\b/],
	["blender", /\bblender\b/],
	["video", /\bvideos?\b|\bfilms?\b|\breels?\b/],
	["audio", /\baudio\b|\bsound\b|\bfoley\b|\btts\b/],
	["image-generation", /image generation|generate[sd]? images?|gpt[- ]image|text-to-image/],
	["landing-page", /landing pages?|\bhero\b/],
	["game", /\bgames?\b|\bgameplay\b/],
	["ui", /\bui\b|\binterface\b|\bhud\b/],
	["typography", /\btypograph|\bfonts?\b|\blettering\b|\bheadings?\b/],
	["lighting", /\blight(ing)?\b|\bsunlight\b/],
	["materials", /\bmaterials?\b|\bpbr\b|\btextures?\b/],
	["camera", /\bcamera\b|\blens(es)?\b/],
	["performance", /\bperformance\b|\bfps\b|\boptimi[sz]/],
	["accessibility", /accessib|reduced motion/],
];

function sentences(text) {
	return String(text ?? "")
		.replace(/\s+/g, " ")
		.split(/(?<=[.!?])\s+(?=[A-Z])/)
		.map((s) => s.trim())
		.filter(Boolean);
}

// Upstream text reaches terminals and agent context: drop control
// characters (ANSI escapes included) and invisible format characters.
export function clean(text) {
	return String(text ?? "")
		.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
		.replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, "")
		.trim();
}

// A skill name is used in ids and in the install command that promote
// prints, so it must be a plain slug; anything else falls back to the folder
// name, and a folder name that is not a slug either is made into one.
const SLUG = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
export function safeName(name, folder) {
	if (SLUG.test(name ?? "")) return name;
	if (SLUG.test(folder ?? "")) return folder;
	const slug = String(folder || name || "skill").toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^[^a-z0-9]+/, "").slice(0, 64);
	return slug || "skill";
}

function clip(text, max) {
	return text.length <= max ? text : `${text.slice(0, max - 1).replace(/\s+\S*$/, "")}…`;
}

// Build one shelf entry from a SKILL.md: its folder path, the blob SHA of the
// SKILL.md, a one-line purpose, the "use when" clause, and tags drawn from
// the folder path and the skill name.
export function entryFromSkill({ path, sha, text }) {
	const fm = parseFrontmatter(text);
	const dir = path.replace(/\/?SKILL\.md$/, "");
	const folder = dir.split("/").pop() || "";
	const name = safeName(fm.name, folder);
	const all = sentences(clean(fm.description));
	const isTrigger = (s) => /^(use (it )?(when|for|to|this|after|before|whenever)|trigger|invoke)/i.test(s);
	const purposeParts = all.filter((s) => !isTrigger(s));
	const triggerParts = all.filter(isTrigger);
	// The purpose is every sentence that is not a trigger clause, so a short
	// first sentence ("Build or improve fishing.") keeps the detail after it.
	// A remainder that only lists contents ("Covers X, Y.") says nothing
	// without the trigger sentence it follows, so keep the whole description.
	const listsOnly = /^(covers|includes|helpful|also|it )/i.test(purposeParts[0] ?? "");
	let purpose = (purposeParts.length && !listsOnly ? purposeParts : all).join(" ");
	if (!purpose) {
		const heading = String(text).match(/^#\s+(.+)$/m);
		purpose = heading ? clean(heading[1]) : name;
	}
	const groups = dir.split("/").slice(0, -1).filter((p) => !/^(skills?|agent-skills|\.agents|\.claude)$/i.test(p));
	const lower = ` ${String(fm.description ?? "").toLowerCase()} `;
	const tech = TECH.filter(([, re]) => re.test(lower)).map(([tag]) => tag);
	const tagWords = [...groups, ...name.split(/[-_]/), ...tech]
		.map((t) => t.toLowerCase())
		.filter((t) => t.length > 1 && !STOP.has(t));
	return {
		name,
		// The frontmatter name was missing or not a plain slug; promote then
		// names the folder instead of `--skill <name>`.
		...(name !== fm.name ? { name_from_folder: true } : {}),
		path: dir,
		blob: sha,
		purpose: clip(purpose, 240),
		use_when: clip(triggerParts.join(" "), 300),
		tags: [...new Set(tagWords)],
	};
}

// Score each skill against a free-text task. Field weights favour the name
// and tags, then the use-when clause, then the purpose. Rare words count more
// than common ones (inverse document frequency over the shelf).
export function rank(skills, query, { limit = 8 } = {}) {
	const q = [...new Set(tokens(query))];
	if (!q.length) return [];
	const expanded = new Map(q.map((t) => [t, 1]));
	for (const t of q) for (const a of aliasesOf(t)) if (!expanded.has(a)) expanded.set(a, 0.5);

	const docs = skills.map((s) => ({
		s,
		fields: [
			[new Set(tokens(s.name)), 3],
			[new Set((s.tags ?? []).flatMap(tokens)), 2.5],
			[new Set(tokens(s.use_when)), 1.5],
			[new Set(tokens(s.purpose)), 1.5],
			[new Set(tokens(s.notes)), 1],
		],
	}));
	const df = new Map();
	for (const d of docs) {
		const seen = new Set();
		for (const [set] of d.fields) for (const t of set) seen.add(t);
		for (const t of seen) df.set(t, (df.get(t) ?? 0) + 1);
	}
	const n = docs.length;
	const idf = (t) => Math.log(1 + n / (1 + (df.get(t) ?? 0)));

	const scored = docs.map(({ s, fields }) => {
		let score = 0;
		const hits = new Set();
		for (const [t, w] of expanded) {
			let best = 0;
			for (const [set, fw] of fields) if (set.has(t)) best = Math.max(best, fw);
			if (best) {
				score += best * w * idf(t) ** 2;
				hits.add(t);
			}
		}
		// Reward covering more of the request, not one word many times.
		const coverage = q.filter((t) => hits.has(t) || aliasesOf(t).some((a) => hits.has(a))).length / q.length;
		return { skill: s, score: +(score * (0.5 + coverage)).toFixed(2), coverage: +coverage.toFixed(2), hits: [...hits] };
	});
	return scored
		.filter((r) => r.score > 0)
		.sort((a, b) => b.score - a.score || a.skill.name.localeCompare(b.skill.name))
		.slice(0, limit);
}
