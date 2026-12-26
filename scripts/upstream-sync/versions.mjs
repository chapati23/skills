// The upstream version numbers of a merge. A local copy can state them in its
// own place or wording, for example in NOTICE.md. Such a line changes with
// every sync, so it is no lost edit.

import { frontmatter } from "./review.mjs";

function skillVersion(files) {
	const content = files.get("SKILL.md")?.read() ?? "";
	return /^\s*version:\s*["']?(\d+(?:\.\d+)+)["']?\s*$/m.exec(frontmatter(content))?.[1];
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
	// Not a part of a longer version, such as 11.5.0, 1.5.0.2 or 1.5.0-beta.
	const version = new RegExp(`(?<![\\w.])(v?)${before.replaceAll(".", "\\.")}(?![\\w+-]|\\.\\w)`, "g");
	return (line) => updateCommits(line).replace(version, (_, prefix) => `${prefix}${after}`);
}
