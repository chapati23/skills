// Which local lines count as a plain update of the upstream version.

import assert from "node:assert/strict";
import test from "node:test";
import { findLostChanges, VERSION_UPDATED } from "../../upstream-sync/local-edits.mjs";
import { versionUpdate } from "../../upstream-sync/versions.mjs";

const COMMITS = { base: `abcdef1${"0".repeat(33)}`, target: { commit: "1234567".padEnd(40, "8") } };
const skill = (frontmatter) => new Map([["SKILL.md", { read: () => Buffer.from(`---\n${frontmatter}\n---\nversion: 9.9\n`) }]]);
const update = (before, after) => versionUpdate(COMMITS, skill(before), skill(after));
const fromTo = update("version: 1.5.0", "version: 1.7.0");

test("only the whole old version and commit are replaced", () => {
	assert.equal(fromTo("v1.5.0, (1.5.0) at abcdef1 and abcdef10."), "v1.7.0, (1.7.0) at 1234567 and 12345678.");
	for (const line of ["11.5.0", "1.5.0.1", "1.5.0-beta", "1.5.01", "1x5.0", "dev1.5.0", "tool@1.5.0", "tool:1.5.0", "tool-1.5.0", "tool/v1.5.0", "tool==1.5.0", "abcdef", "abcdef2", "1.6.0"]) {
		assert.equal(fromTo(line), line);
	}
});

test("the version comes from the version field, not from other text", () => {
	const description = (version) => `description: |\n  Example:\n  version: ${version}\nmetadata:\n  version: "2.0"\n  more:\n    version: ${version}`;
	assert.equal(update(description("1.5.0"), description("1.7.0"))("1.5.0"), "1.5.0");
	const notes = (version) => `metadata: # about\n    # a comment\n  notes: |\n    version: ${version}`;
	assert.equal(update(notes("1.5.0"), notes("1.7.0"))("1.5.0"), "1.5.0");
	assert.equal(update('metadata:\n  version: "1.5.0"', "metadata:\r\n    version: 1.7.0\r")("1.5.0"), "1.7.0");
	assert.equal(update('version: "v1.5.0"', "version: 1.7.0 # stable")("1.5.0"), "1.7.0");
	const cli = (version) => `metadata:\n  version: "${version}"\n  cli_version: "0.1"`;
	assert.equal(update(cli("1.5.0"), cli("1.7.0"))("1.5.0"), "1.7.0");
	for (const unclear of ["name: demo", "version: next", "version: 1.7.0\nmetadata:\n  version: 1.8.0", '"version": 1.7.0\nmetadata:\n  version: 1.7.0', 'metadata: { version: "1.7.0" }', "version: 1.7.0\nmetadata: { version: 2.0.0 }", 'version": 1.7.0', "version: 1.7.0\\nmetadata :\\n  version: 2.0.0", "version: 1.7.0\\nmetadata\\t:\\n  version: 2.0.0", "metadata: |\\n  version: 1.7.0", `version: 1.${"7".repeat(1000)}`]) {
		assert.equal(update("version: 1.5.0", unclear)("1.5.0 abcdef1"), "1.5.0 1234567");
	}
});

test("long crafted frontmatter is read in bounded time", () => {
	for (const unit of ["\n", " ", " \n", "version", "a:", "version ", "version:"]) {
		const started = performance.now();
		update(unit.repeat(1_000_000 / unit.length), "version: 1.7.0");
		assert.ok(performance.now() - started < 10_000, JSON.stringify(unit));
	}
});

test("one updated line replaces only one lost line", () => {
	const files = (content, oid) => new Map([["a.md", { mode: "100644", oid, read: () => Buffer.from(content) }]]);
	const lost = (merged) =>
		findLostChanges({
			base: files("same\n", "1"),
			side: files("same\nclient 1.5.0, server 1.7.0\nclient 1.7.0, server 1.5.0\n", "2"),
			other: files("same\n", "1"),
			merged: files(merged),
			unsettled: new Set(),
			updateVersion: fromTo,
		}).map(({ kind }) => kind === VERSION_UPDATED);
	const updated = "client 1.7.0, server 1.7.0\n";
	assert.deepEqual(lost(`same\n${updated}`), [true, false]);
	assert.deepEqual(lost(`same\n${updated}${updated}`), [true, true]);
});
