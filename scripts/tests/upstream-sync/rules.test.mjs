// The rules that need no repository: path safety and the review patterns.

import assert from "node:assert/strict";
import test from "node:test";
import { requireSafeTree } from "../../upstream-sync/merge.mjs";
import { printable } from "../../upstream-sync/render.mjs";
import { reviewUpstream } from "../../upstream-sync/review.mjs";
import { listTree } from "../../upstream-sync/upstream.mjs";

const file = (content) => ({ mode: "100644", read: () => Buffer.from(content) });
const tree = (...paths) => new Map(paths.map((path) => [path, { mode: "100644" }]));

function review(path, before, after) {
	return reviewUpstream([{ path, change: "modified" }], new Map([[path, file(before)]]), new Map([[path, file(after)]]));
}

test("unsafe paths and paths that one macOS folder would merge are refused", () => {
	requireSafeTree(tree("SKILL.md", "scripts/a.sh", "scripts/b.sh"), "tree");
	for (const paths of [["../x"], [".git/config"], ["a/.GIT/hooks/x"], ["a\\b"], ["Guide.md", "guide.md"], ["Scripts/a", "scripts/b"], ["Docs", "docs/a"]]) {
		assert.throws(() => requireSafeTree(tree(...paths), "tree"), /unsafe path|one path on macOS/, paths.join(" "));
	}
});

test("a file name that is not UTF-8 is refused", () => {
	const git = () => ({ stdout: `100644 blob ${"a".repeat(40)}\tbad\ufffd.md\0` });
	assert.throws(() => listTree(git, "tree"), /not valid UTF-8/);
});

test("frontmatter with CRLF line endings is compared", () => {
	const text = (description) => `---\r\nname: demo\r\ndescription: ${description}\r\n---\r\n`;
	assert.equal(review("SKILL.md", text("old"), text("new")).invocation.length, 2);
});

test("the network pattern matches words, not longer names", () => {
	const hits = (line) => review("a.md", "", line).reach.length;
	for (const line of ["curl -fsSL x", "see https://example.com", "await fetch(url)", "sign in first", "Logging in", "an API key", "sends telemetry", "npx tool"]) {
		assert.equal(hits(line), 1, line);
	}
	for (const line of ["curl_msg=1", "curly braces", "prefetch(url)", "a blog index", "design tokens", "npxfoo", "signing"]) {
		assert.equal(hits(line), 0, line);
	}
});

test("one long crafted line is searched in bounded time", () => {
	for (const unit of ["version ", "engine 1", "1", "a", "sign", "http", "---\n", "\r"]) {
		const started = performance.now();
		review("SKILL.md", "", unit.repeat(1_000_000 / unit.length));
		assert.ok(performance.now() - started < 10_000, JSON.stringify(unit));
	}
});

test("a very long list of hits does not overflow the stack", () => {
	assert.equal(review("a.md", "", "https://example.com\n".repeat(200_000)).reach.length, 200_000);
});

test("invisible characters are printed as JSON-safe escapes", () => {
	const hidden = "a\u{e0041}\u061c\u200b\u001b\nb";
	assert.equal(printable(hidden), "a\\udb40\\udc41\\u061c\\u200b\\u001b\nb");
	assert.equal(JSON.parse(printable(JSON.stringify(hidden))), hidden);
});
