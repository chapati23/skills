// Plain-text output. Names and lines come from upstream, so control
// characters and invisible ones, which can carry hidden text, are printed as
// escapes. The escapes are valid inside JSON strings.

const UNPRINTABLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\ufe00-\ufe0f\u{e0100}-\u{e01ef}]/gu;

function escapeUnits(text) {
	return text.split("").map((unit) => `\\u${unit.charCodeAt(0).toString(16).padStart(4, "0")}`).join("");
}

export function printable(text) {
	return text.replace(UNPRINTABLE, (char) => (char === "\n" ? char : escapeUnits(char)));
}

function countChanges(files) {
	const count = (change) => files.filter((file) => file.change === change).length;
	return `${files.length} files (${count("modified")} modified, ${count("added")} added, ${count("deleted")} deleted)`;
}

function describeCheck(result) {
	if (result.status === "error") {
		return `could not check: ${result.error}`;
	}
	const target = `${result.target.ref} ${result.target.commit.slice(0, 12)}`;
	const base = result.base?.slice(0, 12) ?? "unknown";
	const detail = result.files ? `, upstream changed ${countChanges(result.files)}` : "";
	const manual = result.sync === "manual" ? `\n  manual: ${result.reason}` : "";
	return `${result.status}: base ${base}, newest ${target}${detail}${result.note ? ` (${result.note})` : ""}${manual}`;
}

export function renderCheck({ skills }) {
	return skills.map((result) => printable(`${result.skill}: ${describeCheck(result)}`)).join("\n");
}

function section(title, items, format) {
	const lines = items.map((item) => `  ${printable(format(item)).replaceAll("\n", " ")}`);
	return [`${title}: ${items.length || "none"}`, ...lines].join("\n");
}

const located = ({ path, line, text }) => `${path}${line ? `:${line}` : ""}: ${text}`;

const change = ({ path, kind, text }) => `${path}: ${kind}${text ? `: ${text}` : ""}`;

function renderState({ markers, lost, versionUpdates, missing }) {
	return [
		section("Files with conflict markers", markers, ({ path, conflicts }) => `${path}: ${conflicts}`),
		section("Local edits lost", lost, change),
		section("Local lines with only the upstream version updated (not counted as lost)", versionUpdates, ({ path, text, now }) => `${path}: ${text.trim()} -> ${now.trim()}`),
		section("Upstream changes missing", missing, change),
	];
}

export function renderMerge(result) {
	const { skill, base, target, upstreamChanges, review } = result;
	return [
		`${skill}: merged ${base.slice(0, 12)} -> ${printable(target.ref)} ${target.commit.slice(0, 12)}; the recorded base is unchanged`,
		`Upstream changed ${countChanges(upstreamChanges)}:`,
		...upstreamChanges.map(({ path, change: kind }) => `  ${kind} ${printable(path).replaceAll("\n", "\\n")}`),
		section("Conflicts", result.conflicts, ({ type, message }) => `${type}: ${message}`),
		...renderState(result),
		section("Files kept in our line endings", result.lineEndings, (path) => path),
		"Review by hand (upstream changes, untrusted text):",
		review.note,
		section("Scripts and executables", review.scripts, located),
		section("Version pins and checksums", review.pins, located),
		section("Network, sign-in, data sharing, telemetry, installs, credits", review.reach, located),
		section("Confirmation steps", review.consent, located),
		section("Description and invocation policy", review.invocation, located),
		section("License files", review.licenses, located),
	].join("\n");
}

export function renderVerify(result) {
	return [`${result.skill}: merge of ${printable(result.target.ref)} ${result.target.commit.slice(0, 12)}`, ...renderState(result)].join("\n");
}
