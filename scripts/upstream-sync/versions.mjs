// The upstream version numbers of a merge. A local copy can state them in its
// own place or wording, for example in NOTICE.md. Such a line changes with
// every sync, so it is no lost edit.

import { frontmatter } from "./review.mjs";

// The top-level version field, or the one directly under metadata. Undefined
// when it cannot be read for certain, or when the text "version:" is there
// more than once, in any YAML form; then no version counts as updated.
function skillVersion(files) {
	const text = frontmatter(files.get("SKILL.md")?.read() ?? "");
	if (text.match(/(?<![\w-])version["']?\s*:/gi)?.length !== 1) {
		return undefined;
	}
	let parent;
	let childIndent;
	for (const line of text.split("\n")) {
		if (/^\s*(#|$)/.test(line)) {
			continue;
		}
		const [, indent, , key, value] = /^( *)(["']?)([\w-]+)\2 *:(.*)$/.exec(line.trimEnd()) ?? [];
		const depth = line.search(/\S/);
		if (depth === 0) {
			// Text after the key makes it a scalar, not a block of fields.
			parent = /^\s*(#.*)?$/.test(value ?? "") ? key : undefined;
			childIndent = undefined;
		} else {
			childIndent ??= depth;
		}
		if (key === "version" && (depth === 0 || (parent === "metadata" && indent.length === childIndent))) {
			return /^(["']?)v?(\d{1,9}(?:\.\d{1,9}){1,5})\1(?:\s+#.*)?$/.exec(value.trim())?.[2];
		}
	}
	return undefined;
}

// Returns a function that moves a line from the old upstream version to the
// new one: the version in the frontmatter of upstream's SKILL.md, and the
// commit, in full or shortened. Only the exact old value is replaced.
export function versionUpdate({ base, target }, baseFiles, upstreamFiles) {
	const [before, after] = [baseFiles, upstreamFiles].map(skillVersion);
	const updateCommits = (line) => line.replace(/\b[0-9a-f]{7,40}\b/g, (hex) => (base.startsWith(hex) ? target.commit.slice(0, hex.length) : hex));
	if (!before || !after) {
		return updateCommits;
	}
	// Not a part of a longer version, such as 11.5.0, 1.5.0.2 or 1.5.0-beta, and
	// not a pin of another tool, such as tool@1.5.0, tool:1.5.0 or tool-1.5.0.
	const version = new RegExp(`(?<![\\w.@/:=-])(v?)${before.replaceAll(".", "\\.")}(?![\\w+-]|\\.\\w)`, "g");
	return (line) => updateCommits(line).replace(version, (_, prefix) => `${prefix}${after}`);
}
