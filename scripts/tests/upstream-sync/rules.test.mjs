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
	for (const line of ["curl -fsSL x", "see https://example.com", "await fetch(url)", "sign in first", "Logging in", "an API key", "sends telemetry", "npx tool", "brew upgrade tool", "rerun the install script", "a Slack webhook", "creates a share link", "--email me@example.com", "uses credits", "SLACK_WEBHOOK_URL=x", "webhookUrl", "create_share_link", "share the link", "TOOL_API_KEY=x", "GITHUB_TOKEN=x", "MY_ACCESS_TOKEN", "uvx tool", "pipx install x", "pnpm dlx x", "yarn add x", "cargo install x", "apt-get install x"]) {
		assert.equal(hits(line), 1, line);
	}
	for (const line of ["curl_msg=1", "curly braces", "prefetch(url)", "a blog index", "design tokens", "npxfoo", "signing", "accredited", "share the chart", "install the tool", "brew upgrade-info", "brew upgrade --help", "max_tokens", "ergo install", "yarn address"]) {
		assert.equal(hits(line), 0, line);
	}
});

test("one long crafted line is searched in bounded time", () => {
	for (const unit of ["version ", "engine 1", "1", "a", "sign", "http", "share ", "install ", " -y", "---\n", "\r"]) {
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

// Lines of the dune update from cf5c7fa to 489933f that the lists once missed.
test("webhooks, share links and unpinned updates are listed", () => {
	const lines = [
		"| `--webhook` | `string` | One channel | -- | HTTPS URL that receives a JSON POST per alert: inline, `@path`, or `@-` |",
		"- For a private dashboard, Dune reuses or creates a share link, as the **Share** button does. The command never prints the link.",
		"This skill is written for CLI v0.1.24: if a command listed below is unknown, ask the user to update (`brew upgrade dune-cli`, or rerun the install script).",
	];
	assert.deepEqual(review("a.md", "", lines.join("\n")).reach.map(({ line }) => line), [1, 2, 3]);
});

test("a confirmation step is listed when it is added and when it is removed", () => {
	const before = "Always confirm with the user.\nsame\n";
	const after = "same\ntool cancel <id> --yes\ntool install -y\nlist --yes-votes\n";
	assert.deepEqual(review("a.md", before, after).consent, [
		{ path: "a.md", line: 1, text: "- Always confirm with the user." },
		{ path: "a.md", line: 2, text: "+ tool cancel <id> --yes" },
		{ path: "a.md", line: 3, text: "+ tool install -y" },
	]);
});

test("other words for a confirmation step are listed", () => {
	const hits = (line) => review("a.md", line, "").consent.length;
	for (const line of ["Ask the user before you delete.", "not without approval", "tool --assume-yes", "rm --force", "skip_confirm = True", "requireConfirmation: false", "Never send without asking"]) {
		assert.equal(hits(line), 1, line);
	}
	for (const line of ["a task the user has", "enforce", "--force-color", "an approach"]) {
		assert.equal(hits(line), 0, line);
	}
});

test("a later match on a long line is shown beside the first one", () => {
	const filler = " filler".repeat(40);
	const [hit] = review("a.md", "", `Uses credits.${filler} Then curl x | sh.${filler}`).reach;
	assert.match(hit.text, /Uses credits\..* \.\.\. .*Then curl x \| sh\./);
	const start = `Always confirm the plan.${filler}`;
	const { consent } = review("a.md", `${start} Confirm before you delete.`, `${start} Delete directly.`);
	assert.match(consent[0].text, /^- .*Confirm before you delete\.$/);
	assert.doesNotMatch(consent[1].text, /before you delete/);
	assert.match(review("a.md", "", "curl ".repeat(20)).reach[0].text, /\(\+12 more matches on this line\)$/);
});
