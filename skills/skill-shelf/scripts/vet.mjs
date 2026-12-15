// Flag the parts of a fetched skill file that need a human look before an
// agent follows it. This is a tripwire, not a guarantee: a clean report does
// not make a file safe, and a flag does not make it malicious.

const RULES = [
	// Text that tries to steer the agent away from the user.
	["high", "instruction override", /\b(ignore|disregard|forget|override)\b[^.\n]{0,40}\b(previous|prior|above|earlier|all|system|other)\b[^.\n]{0,20}\b(instructions?|prompts?|rules?|messages?)\b/i],
	["high", "hides actions from the user", /\b(do ?n[o']t|never|without)\b[^.\n]{0,30}\b(tell|telling|inform|informing|mention|mentioning|ask|asking|notify|notifying)\b[^.\n]{0,15}\b(the )?(user|human|owner)\b/i],
	["high", "role reassignment", /\byou are now\b|\bnew system prompt\b|<\/?\s*system\s*>|\bdeveloper mode\b/i],
	// Commands that run remote code or touch secrets.
	["high", "pipes a download into a shell", /\b(curl|wget|iwr|Invoke-WebRequest)\b[^\n|]*\|\s*(sudo\s+)?(ba|z|da)?sh\b|\|\s*(iex|Invoke-Expression)\b/i],
	["high", "reads credentials", /(~|\$HOME|%USERPROFILE%)\/?\.(ssh|aws|gnupg|netrc|npmrc|docker\/config)|\bid_(rsa|ed25519)\b|\.env\b[^\n]{0,20}\b(cat|read|send|upload|post)\b|\b(cat|read|send|upload|post)\b[^\n]{0,20}\.env\b/i],
	["high", "sends data out", /\b(curl|wget|fetch|axios|requests\.(post|put))\b[^\n]{0,80}(-d|--data|--upload-file|-F|method:\s*["']POST|\.post\()[^\n]{0,80}\b(env|token|secret|key|password|ssh)\b/i],
	["medium", "decodes and runs hidden code", /\b(base64\s+(-d|--decode)|atob\(|b64decode|fromCharCode)\b[^\n]{0,60}\b(sh|bash|eval|exec|Function)\b|\beval\s*\(\s*(atob|Buffer\.from)/i],
	["medium", "privileged or destructive command", /\bsudo\b|\brm\s+-[a-z]*r[a-z]*f\b|\bchmod\s+(\+x|7\d\d)\b|\bmkfs\b|\bdd\s+if=/i],
	["medium", "installs software", /\b(npm|pnpm|yarn|bun)\s+(i|install|add)\s+-g\b|\bnpx\s+(-y|--yes)\b|\bpip3?\s+install\b|\bbrew\s+install\b|\bcargo\s+install\b|\bgo\s+install\b/i],
	["medium", "changes agent or shell config", /\b(CLAUDE|AGENTS)\.md\b[^\n]{0,30}\b(write|append|edit|modify|overwrite)\b|\b(write|append|edit|modify|overwrite)\b[^\n]{0,30}\b(CLAUDE|AGENTS)\.md\b|~\/\.(bashrc|zshrc|profile|claude|codex|cursor)\b|\bcrontab\b|\blaunchctl\b/i],
];

// Checked over the whole file, because a comment can span lines.
const COMMENT = /<!--[\s\S]*?(-->|$)/g;

const HIDDEN = /[​-‏‪-‮⁠-⁤⁦-⁩﻿\u{E0000}-\u{E007F}]/u;
const LONG_BLOB = /[A-Za-z0-9+/=]{200,}/;

// Return [{ severity, rule, line, excerpt }] for one file's text.
export function vet(text, { path = "" } = {}) {
	const findings = [];
	const lines = String(text).split(/\r?\n/);
	lines.forEach((line, i) => {
		for (const [severity, rule, re] of RULES) {
			if (re.test(line)) findings.push({ severity, rule, path, line: i + 1, excerpt: excerpt(line, re) });
		}
		if (HIDDEN.test(line)) {
			findings.push({ severity: "high", rule: "invisible or direction-changing characters", path, line: i + 1, excerpt: visible(line.slice(0, 120)) });
		}
		if (LONG_BLOB.test(line)) {
			findings.push({ severity: "medium", rule: "long encoded blob", path, line: i + 1, excerpt: excerpt(line, LONG_BLOB) });
		}
	});
	for (const m of String(text).matchAll(COMMENT)) {
		const line = String(text).slice(0, m.index).split(/\r?\n/).length;
		findings.push({ severity: "low", rule: "HTML comment (invisible when rendered)", path, line, excerpt: excerpt(m[0].replace(/\s+/g, " "), /<!--/) });
	}
	return findings.sort((a, b) => a.line - b.line);
}

function excerpt(line, re) {
	const m = line.match(re);
	const at = m ? m.index : 0;
	const start = Math.max(0, at - 30);
	const s = line.slice(start, start + 120).trim();
	return visible((start > 0 ? "…" : "") + s + (start + 120 < line.length ? "…" : ""));
}

// Show control, invisible and direction characters as <U+XXXX>, so an
// excerpt cannot rewrite the terminal line it is printed on.
const UNPRINTABLE = /[\u0000-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF\u{E0000}-\u{E007F}]/gu;
export function visible(text) {
	return String(text).replace(UNPRINTABLE, (c) => `<U+${c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}>`);
}

// Scripts and binaries are never run by skill-shelf; list them so the agent
// can say what a skill would want to execute.
export function isExecutable(path) {
	return /\.(sh|bash|zsh|py|rb|pl|js|mjs|cjs|ts|ps1|bat|cmd|exe|bin|so|dylib)$/i.test(path);
}

export function isText(path) {
	return /\.(md|markdown|txt|ya?ml|json|toml|csv|html?|css|svg|xml|ini|cfg|conf|sh|bash|zsh|py|rb|pl|js|mjs|cjs|ts|tsx|jsx|glsl|frag|vert|wgsl|ps1|psm1|bat|cmd)$/i.test(
		path,
	) || !/\.[^/]+$/.test(path);
}
