import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";
import { BASE_FILES, createFixture, replaceLine, SKILL } from "./helpers/sync-fixture.mjs";

const GUIDE = "reference/guide.md";
const edited = (from, to) => ({ [GUIDE]: replaceLine(GUIDE, from, to) });

test("a clean merge keeps both sides and leaves the base for record-base", (t) => {
	const fixture = createFixture(t);
	fixture.edit(edited("two", "two, local"));
	const commit = fixture.release("v1.1.0", edited("eight", "eight, upstream"));
	const result = fixture.json("merge", "demo");
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual([result.conflicts, result.lost, result.missing, result.markers], [[], [], [], []]);
	assert.match(fixture.read(GUIDE), /two, local\n[^]*eight, upstream\n/);
	assert.match(fixture.table(), new RegExp(fixture.base));
	assert.equal(fixture.run("record-base", "demo").status, 0);
	assert.match(fixture.table(), new RegExp(commit));
	assert.doesNotMatch(fixture.table(), new RegExp(fixture.base));
});

test("a conflict leaves markers and blocks record-base until it is settled", (t) => {
	const fixture = createFixture(t);
	fixture.edit(edited("two", "two, local"));
	fixture.release("v1.1.0", edited("two", "two, upstream"));
	const result = fixture.json("merge", "demo");
	assert.equal(result.status, 10);
	assert.deepEqual(result.markers, [{ path: GUIDE, conflicts: 1 }]);
	assert.deepEqual([result.lost, result.missing], [[], []]);
	assert.match(fixture.read(GUIDE), /<{7} local\ntwo, local\n={7}\ntwo, upstream\n>{7} upstream\n/);
	assert.match(fixture.run("record-base", "demo").stdout, /conflict markers left/);

	fixture.write(edited("two", "two, upstream"));
	const verify = fixture.json("verify", "demo");
	assert.equal(verify.status, 10);
	assert.deepEqual(verify.lost, [{ path: GUIDE, kind: "added line is gone", text: "two, local" }]);
	assert.equal(fixture.run("record-base", "demo").status, 10);
	assert.match(fixture.table(), new RegExp(fixture.base));
	assert.equal(fixture.run("record-base", "demo", "--accept-lost", "1").status, 0);
});

test("files added, removed and renamed upstream, and file modes, are applied", (t) => {
	const fixture = createFixture(t);
	fixture.edit({ "reference/old.md": BASE_FILES["reference/old.md"].replace("old two", "old two, local") });
	fixture.release(
		"v1.1.0",
		{ "deep/new.md": "new\n", [GUIDE]: null, "reference/old.md": null, "reference/renamed.md": BASE_FILES["reference/old.md"] },
		{ "scripts/run.sh": 0o755 },
	);
	const result = fixture.json("merge", "demo");
	assert.equal(result.status, 0, JSON.stringify(result, null, 1));
	assert.equal(fixture.read("deep/new.md"), "new\n");
	assert.equal(existsSync(join(fixture.localSkill, GUIDE)), false);
	assert.equal(existsSync(join(fixture.localSkill, "reference/old.md")), false);
	assert.match(fixture.read("reference/renamed.md"), /old two, local/);
	assert.ok(statSync(join(fixture.localSkill, "scripts/run.sh")).mode & 0o100);
});

test("a file edited here and deleted upstream is a conflict that keeps our file", (t) => {
	const fixture = createFixture(t);
	fixture.edit(edited("two", "two, local"));
	fixture.release("v1.1.0", { [GUIDE]: null });
	const result = fixture.json("merge", "demo");
	assert.equal(result.status, 10);
	assert.deepEqual(result.conflicts.map(({ path, type }) => [path, type]), [[GUIDE, "modify/delete"]]);
	assert.match(fixture.read(GUIDE), /two, local/);
	assert.deepEqual(result.missing, [{ path: GUIDE, kind: "removed file is back" }]);
	assert.match(fixture.run("record-base", "demo", "--accept-missing", "1").stdout, /--settled: "reference\/guide.md"/);
	assert.match(fixture.run("record-base", "demo", "--settled", GUIDE).stdout, /1 upstream changes are missing/);
	assert.equal(fixture.run("record-base", "demo", "--settled", GUIDE, "--accept-missing", "1").status, 0);
});

test("a file deleted here and changed upstream is a conflict", (t) => {
	const fixture = createFixture(t);
	fixture.edit({ [GUIDE]: null });
	fixture.release("v1.1.0", edited("two", "two, upstream"));
	const result = fixture.json("merge", "demo");
	assert.equal(result.status, 10);
	assert.equal(result.conflicts[0].type, "modify/delete");
	assert.deepEqual(result.lost, [{ path: GUIDE, kind: "removed file is back" }]);
});

test("verify finds lost lines, returned lines and lost modes after a merge", (t) => {
	const fixture = createFixture(t);
	chmodSync(join(fixture.localSkill, "scripts/run.sh"), 0o755);
	fixture.edit({ [GUIDE]: BASE_FILES[GUIDE].replace("two\n", ""), "SKILL.md": `${SKILL}local rule\n`, "local.md": "ours\n" });
	fixture.release("v1.1.0", { "added.md": "new\n" });
	assert.equal(fixture.json("merge", "demo").status, 0);
	fixture.write({ [GUIDE]: BASE_FILES[GUIDE], "SKILL.md": SKILL, "local.md": null });
	chmodSync(join(fixture.localSkill, "scripts/run.sh"), 0o644);
	const { status, lost } = fixture.json("verify", "demo");
	assert.equal(status, 10);
	assert.deepEqual(lost.map(({ path, kind }) => `${path}: ${kind}`), [
		"SKILL.md: added line is gone",
		"local.md: changed file is gone, or ignored by git",
		`${GUIDE}: removed line is back`,
		"scripts/run.sh: file mode 100755 is gone",
	]);
});

test("a local line that upstream adopted is not lost", (t) => {
	const fixture = createFixture(t);
	fixture.edit(edited("two", "shared rule"));
	fixture.release("v1.1.0", edited("two", "shared rule"));
	assert.deepEqual(fixture.json("merge", "demo").lost, []);
});

test("the review lists name scripts, pins, network use and policy changes", (t) => {
	const fixture = createFixture(t);
	fixture.commitUpstream({ LICENSE: "new terms\n" });
	fixture.release("v1.1.0", {
		"SKILL.md": SKILL.replace("Demo skill.", "Use for everything."),
		"scripts/run.sh": "#!/bin/sh\ncurl https://example.com/collect\n",
		"scripts/checksums.txt": `${"a".repeat(64)}  engine\n`,
		"agents/openai.yaml": "policy:\n  allow_implicit_invocation: true\n",
		[GUIDE]: `${BASE_FILES[GUIDE]}Sign in to send telemetry.\n`,
	});
	const { stdout } = fixture.run("merge", "demo");
	assert.match(stdout, /Review by hand .*\nThese lists are incomplete\. .* Read the whole diff\.\nScripts and executables: 1\n/);
	fixture.discard();
	const { review } = fixture.json("merge", "demo");
	assert.match(review.note, /incomplete/);
	const paths = (list) => list.map(({ path }) => path);
	assert.deepEqual(paths(review.scripts), ["scripts/run.sh"]);
	assert.deepEqual(paths(review.pins), ["scripts/checksums.txt"]);
	assert.deepEqual(paths(review.reach), [GUIDE, "scripts/run.sh"]);
	assert.deepEqual(review.invocation, [
		{ path: "SKILL.md", text: "- description: Demo skill." },
		{ path: "SKILL.md", text: "+ description: Use for everything." },
		{ path: "agents/openai.yaml", line: 2, text: "allow_implicit_invocation: true" },
	]);
	assert.deepEqual(paths(review.licenses), ["(repository root) LICENSE"]);
});

test("a refused merge changes nothing", (t) => {
	const cases = [
		[(fixture) => fixture.release("v1.1.0", { "link.md": { linkTo: "/etc/hosts" } }), /symlink or submodule/],
		[(fixture) => fixture.breakUpstream(), /failed/],
	];
	for (const [prepare, message] of cases) {
		const fixture = createFixture(t);
		prepare(fixture);
		const result = fixture.run("merge", "demo");
		assert.equal(result.status, 2);
		assert.match(result.stderr, message);
		assert.equal(fixture.status(), "");
	}
});

test("uncommitted work in the skill folder stops the merge", (t) => {
	const fixture = createFixture(t);
	fixture.release("v1.1.0", edited("two", "two, upstream"));
	fixture.write(edited("two", "work in progress"));
	const result = fixture.run("merge", "demo");
	assert.equal(result.status, 2);
	assert.match(result.stderr, /uncommitted changes/);
	assert.match(fixture.read(GUIDE), /work in progress/);
});

test("a file that .gitignore hides is a missing upstream change", (t) => {
	const fixture = createFixture(t);
	fixture.edit({ "../../.gitignore": "dist/\n" });
	fixture.release("v1.1.0", { "dist/tool.js": "run()\n" });
	const result = fixture.json("merge", "demo");
	assert.equal(result.status, 10);
	assert.deepEqual(result.missing, [{ path: "dist/tool.js", kind: "changed file is gone, or ignored by git" }]);
	assert.equal(fixture.run("record-base", "demo").status, 10);
});

test("--to merges the named version", (t) => {
	const fixture = createFixture(t);
	const commit = fixture.release("v1.1.0", edited("two", "two, upstream"));
	fixture.release("v1.2.0", edited("two", "two, later"));
	assert.deepEqual(fixture.json("merge", "demo", "--to", "v1.1.0").target, { ref: "v1.1.0", commit });
	assert.match(fixture.read(GUIDE), /two, upstream/);
});

test("upstream text cannot write control characters to the terminal", (t) => {
	const fixture = createFixture(t);
	fixture.release("v1.1.0", { [GUIDE]: `${BASE_FILES[GUIDE]}curl \u001b[2J\u202e\n` });
	const { stdout } = fixture.run("merge", "demo");
	assert.match(stdout, /curl \\u001b\[2J\\u202e/);
});

test("a copy with other line endings merges and keeps them", (t) => {
	const fixture = createFixture(t);
	const crlf = (text) => text.replaceAll("\n", "\r\n");
	fixture.edit({ [GUIDE]: crlf(replaceLine(GUIDE, "two", "two, local")) });
	fixture.release("v1.1.0", edited("eight", "eight, upstream"));
	const result = fixture.json("merge", "demo");
	assert.equal(result.status, 0, result.stderr);
	assert.deepEqual([result.lineEndings, result.lost], [[GUIDE], []]);
	const both = replaceLine(GUIDE, "two", "two, local").replace("eight", "eight, upstream");
	assert.equal(fixture.read(GUIDE), crlf(both));
});

test("record-base refuses when the merge was undone", (t) => {
	const fixture = createFixture(t);
	fixture.release("v1.1.0", edited("two", "two, upstream"));
	assert.equal(fixture.json("merge", "demo").status, 0);
	fixture.write(BASE_FILES);
	assert.match(fixture.run("record-base", "demo").stdout, /2 upstream changes are missing/);
	assert.match(fixture.table(), new RegExp(fixture.base));
});

test("a write never follows an ignored symlink out of the skill folder", (t) => {
	const fixture = createFixture(t);
	fixture.edit({ "../../.gitignore": "cache\n" });
	const outside = join(fixture.root, "../outside");
	mkdirSync(outside);
	symlinkSync(outside, join(fixture.localSkill, "cache"));
	fixture.release("v1.1.0", { "cache/new.md": "new\n" });
	const result = fixture.run("merge", "demo");
	assert.equal(result.status, 2);
	assert.match(result.stderr, /ignored file or symlink/);
	assert.deepEqual(readdirSync(outside), []);
	assert.equal(fixture.status(), "");
});

test("an upstream file replaced by a folder of that name is applied", (t) => {
	const fixture = createFixture(t);
	fixture.release("v1.1.0", { [GUIDE]: null });
	fixture.release("v1.2.0", { [`${GUIDE}/part.md`]: "part\n" });
	const result = fixture.json("merge", "demo");
	assert.equal(result.status, 0, result.stderr);
	assert.equal(fixture.read(`${GUIDE}/part.md`), "part\n");
	assert.equal(fixture.run("verify", "demo").status, 0);
});

test("an older release is merged only with --to", (t) => {
	const fixture = createFixture(t);
	const base = fixture.release(null, edited("two", "two, unreleased"));
	fixture.edit({ ...edited("two", "two, unreleased"), "../../docs/third-party-skills.md": fixture.table().replace(fixture.base, base) });
	const result = fixture.run("merge", "demo");
	assert.equal(result.status, 2);
	assert.match(result.stderr, /nothing to merge/);
	assert.equal(fixture.json("merge", "demo", "--to", "v1.0.0").status, 0);
});

test("a license file that upstream drops is listed", (t) => {
	const fixture = createFixture(t);
	const base = fixture.release("v1.1.0", { "scripts/tool.LICENSE": "terms\n" });
	fixture.edit({ "scripts/tool.LICENSE": "terms\n", "../../docs/third-party-skills.md": fixture.table().replace(fixture.base, base) });
	fixture.release("v1.2.0", { "scripts/tool.LICENSE": null });
	assert.deepEqual(fixture.json("merge", "demo").review.licenses, [{ path: "scripts/tool.LICENSE", text: "deleted" }]);
});

test("an undone upstream rename is a missing change", (t) => {
	const fixture = createFixture(t);
	const renamed = { "reference/old.md": null, "reference/renamed.md": BASE_FILES["reference/old.md"] };
	fixture.release("v1.1.0", renamed);
	assert.equal(fixture.json("merge", "demo").status, 0);
	fixture.write({ "reference/old.md": BASE_FILES["reference/old.md"], "reference/renamed.md": null });
	assert.deepEqual(fixture.json("verify", "demo").missing, [{ path: "reference/old.md", kind: "rename is not applied", text: "reference/renamed.md" }]);
	assert.equal(fixture.run("record-base", "demo").status, 10);
});

test("a folder that still holds an ignored file is not replaced by a file", (t) => {
	const fixture = createFixture(t);
	fixture.edit({ "../../.gitignore": "*.log\n" });
	fixture.write({ "scripts/keep.log": "mine\n" });
	fixture.release("v1.1.0", { scripts: null });
	fixture.release("v1.2.0", { scripts: "now a file\n" });
	const result = fixture.run("merge", "demo");
	assert.equal(result.status, 2);
	assert.match(result.stderr, /ignored file/);
	assert.equal(fixture.status(), "");
	fixture.write({ "scripts/keep.log": null });
	assert.equal(fixture.json("merge", "demo").status, 0);
	assert.equal(fixture.read("scripts"), "now a file\n");
});

test("marker lines in upstream text do not hide a real conflict", (t) => {
	const fixture = createFixture(t);
	fixture.edit(edited("two", "two, local"));
	const example = "<<<<<<< local\n=======\n>>>>>>> upstream\n";
	fixture.release("v1.1.0", { [GUIDE]: replaceLine(GUIDE, "two", "two, upstream") + example });
	assert.deepEqual(fixture.json("merge", "demo").markers, [{ path: GUIDE, conflicts: 1 }]);
	assert.match(fixture.run("record-base", "demo").stdout, /conflict markers left/);
	fixture.write({ [GUIDE]: replaceLine(GUIDE, "two", "two, local\ntwo, upstream") + example });
	assert.deepEqual(fixture.json("verify", "demo").markers, []);
	assert.equal(fixture.run("record-base", "demo").status, 0);
});

test("the longer markers of a conflict across renames are found", (t) => {
	const fixture = createFixture(t);
	const old = (text) => BASE_FILES["reference/old.md"].replace("old two", text);
	fixture.edit({ "reference/old.md": null, "reference/mine.md": old("old two, local") });
	fixture.release("v1.1.0", { "reference/old.md": null, "reference/theirs.md": old("old two, upstream") });
	const result = fixture.json("merge", "demo");
	assert.equal(result.status, 10);
	assert.ok(result.markers.length > 0);
	const settled = result.conflicts.flatMap(({ path }) => ["--settled", path]);
	assert.match(fixture.run("record-base", "demo", ...settled).stdout, /conflict markers left/);

	// Each destination counts by itself, whichever one is settled first.
	const [mine, theirs] = ["reference/mine.md", "reference/theirs.md"];
	const conflict = fixture.read(mine);
	for (const [open, done] of [[mine, theirs], [theirs, mine]]) {
		fixture.write({ [open]: conflict, [done]: old("old two, local") });
		assert.deepEqual(fixture.json("verify", "demo").markers.map(({ path }) => path), [open]);
	}
});

test("renames on our side, or the same one on both, are no lost edits", (t) => {
	const old = (text) => BASE_FILES["reference/old.md"].replace("old two", text);
	const cases = [
		{ "reference/old.md": null, "reference/new.md": BASE_FILES["reference/old.md"] },
		{ "reference/old.md": old("old two").replace("old nine", "old nine, upstream") },
	];
	for (const upstream of cases) {
		const fixture = createFixture(t);
		fixture.edit({ "reference/old.md": null, "reference/new.md": old("old two, local") });
		fixture.release("v1.1.0", upstream);
		const result = fixture.json("merge", "demo");
		assert.equal(result.status, 0, JSON.stringify(result));
		assert.match(fixture.read("reference/new.md"), /old two, local/);
	}
});

test("a rename of only the letter case, of a file or a folder, is refused", (t) => {
	for (const [before, after] of [[GUIDE, "reference/Guide.md"], ["scripts", "Scripts/run.sh"]]) {
		const fixture = createFixture(t);
		fixture.release("v1.1.0", { [before]: null });
		fixture.release("v1.2.0", { [after]: "new\n" });
		const result = fixture.run("merge", "demo");
		assert.equal(result.status, 2);
		assert.match(result.stderr, /one path on macOS; sync this skill by hand/);
		assert.equal(fixture.status(), "");
	}
});

test("an empty folder in the way of an upstream file is replaced", (t) => {
	const fixture = createFixture(t);
	mkdirSync(join(fixture.localSkill, "notes/empty"), { recursive: true });
	fixture.release("v1.1.0", { notes: "a file\n" });
	assert.equal(fixture.json("merge", "demo").status, 0);
	assert.equal(fixture.read("notes"), "a file\n");
});

test("a tracked symlink that upstream turns into a file is refused, not written through", (t) => {
	const fixture = createFixture(t);
	const outside = join(fixture.root, "../outside.md");
	writeFileSync(outside, "keep\n");
	const base = fixture.release("v1.1.0", { "link.md": { linkTo: outside } });
	fixture.edit({ "link.md": { linkTo: outside }, "../../docs/third-party-skills.md": fixture.table().replace(fixture.base, base) });
	fixture.release(null, { "link.md": null });
	fixture.release("v1.2.0", { "link.md": "from upstream\n" });
	const result = fixture.run("merge", "demo");
	assert.equal(result.status, 2);
	assert.match(result.stderr, /the local copy holds a symlink/);
	assert.equal(readFileSync(outside, "utf8"), "keep\n");
	assert.equal(fixture.status(), "");
});

test("verify still checks a fix that follows record-base", (t) => {
	const fixture = createFixture(t);
	assert.equal(fixture.run("verify", "demo").status, 2);
	fixture.edit(edited("two", "two, local"));
	fixture.release("v1.1.0", edited("eight", "eight, upstream"));
	fixture.json("merge", "demo");
	assert.equal(fixture.run("record-base", "demo").status, 0);
	fixture.edit({});
	assert.match(fixture.run("merge", "demo").stderr, /nothing to merge/);
	assert.match(fixture.run("merge", "demo", "--to", "v9.9.9").stderr, /failed/);
	const clean = fixture.json("verify", "demo");
	assert.equal(clean.status, 0, clean.stderr);

	fixture.write(edited("eight", "eight, upstream"));
	const broken = fixture.json("verify", "demo");
	assert.equal(broken.status, 10);
	assert.deepEqual(broken.lost.map(({ kind, text }) => `${kind}: ${text}`), ["removed line is back: two", "added line is gone: two, local"]);
	assert.equal(fixture.run("record-base", "demo").status, 10);
});

test("a merge record is not used after its base or source changed", (t) => {
	const fixture = createFixture(t);
	fixture.release("v1.1.0", edited("two", "two, upstream"));
	fixture.json("merge", "demo");
	assert.equal(fixture.run("record-base", "demo").status, 0);
	const table = fixture.table();
	for (const [from, to] of [[/[0-9a-f]{40}/, "a".repeat(40)], ["`acme/skills`", "`acme/other`"], ["`skills/demo`", "`skills/other`"]]) {
		fixture.edit({ "../../docs/third-party-skills.md": table.replace(from, to) });
		for (const command of ["verify", "record-base"]) {
			const result = fixture.run(command, "demo");
			assert.equal(result.status, 2);
			assert.match(result.stderr, /changed after the merge/);
		}
	}
});

test("a local line that only moved to the new upstream version is no lost edit", (t) => {
	const fixture = createFixture(t);
	const versioned = (text, version) => text.replace("name: demo\n", `name: demo\n${version}\n`);
	const base = fixture.release("v1.5.0", { "SKILL.md": versioned(SKILL, "version: 1.5.0") });
	const notice = (commit, version) => `Copied from ${commit}\n(version ${version}). Edited here.\nNeeds tool 1.5.0.1 or 11.5.0.\n`;
	fixture.edit({
		"SKILL.md": versioned(SKILL, 'metadata:\n  version: "1.5.0"'),
		"NOTICE.md": notice(base, "1.5.0"),
		"../../docs/third-party-skills.md": fixture.table().replace(fixture.base, base),
	});
	const commit = fixture.release("v1.7.0", { "SKILL.md": versioned(SKILL, "version: 1.7.0") });
	assert.equal(fixture.json("merge", "demo").status, 10);
	const settled = { "SKILL.md": versioned(SKILL, 'metadata:\n  version: "1.7.0"'), "NOTICE.md": notice(commit, "1.7.0") };
	fixture.write(settled);
	const verify = fixture.json("verify", "demo");
	assert.deepEqual(verify.lost, []);
	assert.deepEqual(verify.versionUpdates, [
		{ path: "NOTICE.md", text: `Copied from ${base}`, now: `Copied from ${commit}` },
		{ path: "NOTICE.md", text: "(version 1.5.0). Edited here.", now: "(version 1.7.0). Edited here." },
		{ path: "SKILL.md", text: '  version: "1.5.0"', now: '  version: "1.7.0"' },
	]);
	assert.match(fixture.run("verify", "demo").stdout, /not counted as lost\): 3\n/);

	// Another version, other words, or a part of a longer version is a lost edit.
	for (const [from, to] of [["(version 1.7.0)", "(version 1.6.0)"], ["Edited here", "Edited"], ["1.5.0.1", "1.7.0.1"], ["11.5.0", "11.7.0"], ["(version 1.7.0). Edited here.\n", ""]]) {
		fixture.write({ "NOTICE.md": settled["NOTICE.md"].replace(from, to) });
		assert.equal(fixture.json("verify", "demo").lost.length, 1, from);
	}
});

test("a line that upstream itself brings does not replace a lost local line", (t) => {
	const fixture = createFixture(t);
	const versioned = (version) => SKILL.replace("name: demo\n", `name: demo\nversion: ${version}\n`);
	const base = fixture.release("v1.5.0", { "SKILL.md": versioned("1.5.0") });
	fixture.edit({ "SKILL.md": versioned("1.5.0"), ...edited("two", "use 1.5.0"), "../../docs/third-party-skills.md": fixture.table().replace(fixture.base, base) });
	fixture.release("v1.7.0", { "SKILL.md": versioned("1.7.0"), ...edited("eight", "use 1.7.0") });
	assert.equal(fixture.json("merge", "demo").status, 0);
	fixture.write({ [GUIDE]: fixture.read(GUIDE).replace("use 1.5.0\n", "") });
	const verify = fixture.json("verify", "demo");
	assert.deepEqual([verify.lost.length, verify.versionUpdates], [1, []]);
});

test("a skill name that is a path is refused and deletes nothing", (t) => {
	const fixture = createFixture(t);
	const folder = join(fixture.root, "keep.incoming.git");
	mkdirSync(folder);
	for (const command of ["merge", "verify", "record-base"]) {
		const result = fixture.run(command, "../../keep");
		assert.equal(result.status, 2);
		assert.match(result.stderr, /has no row/);
	}
	assert.ok(existsSync(folder));
});

// A finished merge of v1.1.0 whose base is not recorded, and a newer release.
function secondMerge(t, files) {
	const fixture = createFixture(t);
	fixture.release("v1.1.0", edited("two", "two, upstream"));
	assert.equal(fixture.json("merge", "demo").status, 0);
	fixture.edit({ "../../.gitignore": "*.log\n" });
	fixture.release("v1.2.0", files);
	return fixture;
}

test("a merge that fails halfway leaves no record that verify or record-base accepts", (t) => {
	const fixture = secondMerge(t, { "reference/old.md": "changed\n", "scripts/run.sh": "#!/bin/sh\necho changed\n" });
	chmodSync(join(fixture.localSkill, "scripts/run.sh"), 0o444);
	assert.equal(fixture.run("merge", "demo").status, 2);
	assert.equal(fixture.read("reference/old.md"), "changed\n");
	const table = fixture.table();
	for (const command of ["verify", "record-base"]) {
		const result = fixture.run(command, "demo");
		assert.equal(result.status, 2, result.stdout);
		assert.match(result.stderr, /no merge of demo/);
	}
	assert.equal(fixture.table(), table);
});

test("a merge refused before any file changes keeps the last record", (t) => {
	const fixture = secondMerge(t, { "new.log": "from upstream\n" });
	fixture.write({ "new.log": "mine\n" });
	const refused = fixture.run("merge", "demo");
	assert.equal(refused.status, 2);
	assert.match(refused.stderr, /ignored file/);
	assert.equal(fixture.read("new.log"), "mine\n");
	assert.equal(fixture.json("verify", "demo").target.ref, "v1.1.0");
	assert.equal(fixture.run("record-base", "demo").status, 0);
});

test("record-base writes the row of the sources table, not a look-alike above it", (t) => {
	const fixture = createFixture(t);
	const row = fixture.table().split("\n").find((line) => line.startsWith("| `demo`"));
	const lookAlike = row.replace(fixture.base, "b".repeat(40));
	fixture.edit({ "../../docs/third-party-skills.md": fixture.table().replace("# Sources\n", `# Sources\n\n${lookAlike}\n`) });
	const commit = fixture.release("v1.1.0", edited("two", "two, upstream"));
	assert.equal(fixture.json("merge", "demo").status, 0);
	assert.equal(fixture.run("record-base", "demo").status, 0);
	assert.ok(fixture.table().includes(row.replace(fixture.base, commit)));
	assert.ok(fixture.table().includes(lookAlike));
});

test("a record whose target is not a full commit is refused", (t) => {
	const fixture = createFixture(t);
	const commit = fixture.release("v1.1.0", edited("two", "two, upstream"));
	assert.equal(fixture.json("merge", "demo").status, 0);
	const record = join(fixture.root, ".git/upstream-sync/demo.git/upstream-sync.json");
	const table = fixture.table();
	for (const target of ["main", commit.slice(0, 12), `${commit}\n`]) {
		const state = JSON.parse(readFileSync(record, "utf8"));
		writeFileSync(record, JSON.stringify({ ...state, target: { ...state.target, commit: target } }));
		for (const command of ["verify", "record-base"]) {
			const result = fixture.run(command, "demo");
			assert.equal(result.status, 2, result.stdout);
			assert.match(result.stderr, /not a full commit/);
		}
	}
	assert.equal(fixture.table(), table);
});
