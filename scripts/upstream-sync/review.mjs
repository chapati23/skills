// The upstream changes that a reviewer reads line by line before a sync.
// The patterns point to places to look. An empty list proves nothing, so every
// result carries NOTE.

const NOTE =
	"These lists are incomplete. They come from text patterns, which miss risky changes, and an empty list proves nothing. Read the whole diff.";

const SCRIPT_NAME = /\.(sh|bash|zsh|fish|[cm]?[jt]sx?|py|rb|pl|php|lua|ps1|cmd|bat|exe|dll|so|dylib|jar|wasm|html?|svg)$|(^|\/)(hooks?[^/]*\.json|Makefile|package\.json|\.gitattributes)$/i;
const PIN_NAME = /(checksum|sha256|\.lock$|lock\.json$|(^|\/)[^/]*version[^/]*$)/i;
const PIN_LINE = /\b[0-9a-f]{40,}\b|\bversion\b.{0,20}\d+\.\d+|\b(engine|launcher)\b.{0,40}\d+\.\d+/i;
const REACH_LINE =
	/https?:\/\/|\bfetch\(|\b(curl|wget|XMLHttpRequest|WebSocket|sendBeacon|EventSource|urllib|npx|npm (i|install)|pip3? install|brew (install|upgrade|reinstall)|install(er|ation)?[- ]scripts?|sudo|telemetry|analytics|usage data|phones? home|opt[- ]?out|sign(ed|s|ing)?[- ]?(in|up)|log(ged|s|ging)?[- ]?in|oauth|api[ _-]?keys?|(access|auth|bearer)[ _-]?tokens?|credentials?|cookies?|upload(s|ed|ing)?|webhooks?|(share|shared|shareable|sharing|public)[- ]links?|e-?mail(s|ed|ing)?|credits?)\b/i;
const CONSENT_LINE = /\bconfirm(s|ed|ing|ations?)?\b|(?<![\w-])(--yes|-y)(?![\w-])/i;
const POLICY_LINE = /implicit[_-]invocation|disable-model-invocation|user-invocable|allowed-tools|argument-hint|short_description|default_prompt/i;
const CONTEXT = 70;

function linesOf(content) {
	return content.toString("utf8").split("\n");
}

function addedLines(before, after) {
	const left = new Map();
	for (const line of linesOf(before)) {
		left.set(line, (left.get(line) ?? 0) + 1);
	}
	const added = [];
	for (const [index, text] of linesOf(after).entries()) {
		if ((left.get(text) ?? 0) > 0) {
			left.set(text, left.get(text) - 1);
		} else {
			added.push({ line: index + 1, text });
		}
	}
	return added;
}

function matches(pattern, lines) {
	return lines.flatMap(({ line, text }) => {
		const match = pattern.exec(text);
		if (!match) {
			return [];
		}
		const start = Math.max(0, match.index - CONTEXT);
		return [{ line, text: text.slice(start, match.index + match[0].length + CONTEXT).trim() }];
	});
}

export function frontmatter(content) {
	return /^---\r?\n(.*?)\r?\n---(\r?\n|$)/s.exec(content.toString("utf8"))?.[1] ?? "";
}

function frontmatterChanges(before, after) {
	const [old, now] = [before, after].map((content) => Buffer.from(frontmatter(content)));
	const label = (sign) => ({ text }) => ({ text: `${sign} ${text}` });
	return [...addedLines(now, old).map(label("-")), ...addedLines(old, now).map(label("+"))];
}

// For a rule that protects something, losing a line matters as much as a new one.
function signedMatches(pattern, removed, added) {
	const label = (sign) => (hit) => ({ ...hit, text: `${sign} ${hit.text}` });
	return [...matches(pattern, removed).map(label("-")), ...matches(pattern, added).map(label("+"))];
}

// One push per hit: a spread of a very long list overflows the call stack.
function append(list, path, hits) {
	for (const hit of hits) {
		list.push({ path, ...hit });
	}
}

function reviewFile(review, { path, change }, before, after, mode) {
	const script = mode === "100755" || SCRIPT_NAME.test(path) || after.includes(0) || after.subarray(0, 2).toString() === "#!";
	if (script) {
		review.scripts.push({ path, text: change });
	}
	// Content of a removed file is no new behavior, but its pins and its
	// confirmation steps are gone.
	const added = addedLines(before, after);
	const removed = addedLines(after, before);
	if (PIN_NAME.test(path)) {
		review.pins.push({ path, text: `${change}, ${removed.length} lines out, ${added.length} lines in` });
	} else {
		append(review.pins, path, signedMatches(PIN_LINE, removed, added));
	}
	append(review.reach, path, matches(REACH_LINE, added));
	append(review.consent, path, signedMatches(CONSENT_LINE, removed, added));
	if (path === "SKILL.md") {
		append(review.invocation, path, frontmatterChanges(before, after));
	} else {
		append(review.invocation, path, matches(POLICY_LINE, [...added, ...removed]));
	}
}

export function reviewUpstream(changes, base, upstream) {
	const review = { note: NOTE, scripts: [], pins: [], reach: [], consent: [], invocation: [] };
	for (const entry of changes) {
		const content = (files) => files.get(entry.path)?.read() ?? Buffer.alloc(0);
		reviewFile(review, entry, content(base), content(upstream), upstream.get(entry.path)?.mode);
	}
	return review;
}
