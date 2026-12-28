import assert from "node:assert/strict";
import test from "node:test";
import { createFixture, replaceLine } from "./helpers/sync-fixture.mjs";

const CHANGED = { "reference/guide.md": replaceLine("reference/guide.md", "two", "TWO") };

test("a skill at the newest release is up to date, also with later unreleased work", (t) => {
	const fixture = createFixture(t);
	fixture.release(null, CHANGED);
	const result = fixture.json("check");
	assert.equal(result.status, 0);
	assert.equal(result.skills[0].status, "up-to-date");
	assert.equal(result.skills[0].target.ref, "v1.0.0");
});

test("the newest release is chosen by number, without pre-releases", (t) => {
	const fixture = createFixture(t);
	const commit = fixture.release("v1.10.0", { ...CHANGED, "added.md": "new\n", "reference/old.md": null });
	fixture.release("v1.9.0", {});
	fixture.release("v2.0.0-rc.1", {});
	const result = fixture.json("check");
	assert.equal(result.status, 10);
	assert.equal(result.skills[0].status, "behind");
	assert.deepEqual(result.skills[0].target, { ref: "v1.10.0", commit });
	assert.deepEqual(
		result.skills[0].files.map(({ path, change }) => `${change} ${path}`),
		["added added.md", "modified reference/guide.md", "deleted reference/old.md"],
	);
});

test("a release that leaves the skill folder alone is up to date", (t) => {
	const fixture = createFixture(t);
	fixture.commitUpstream({ "README.md": "elsewhere\n" });
	fixture.release("v1.1.0", {});
	assert.equal(fixture.json("check").skills[0].status, "up-to-date");
});

test("a base newer than the newest release is not reported as behind", (t) => {
	const fixture = createFixture(t);
	const base = fixture.release(null, CHANGED);
	fixture.edit({ "../../docs/third-party-skills.md": fixture.table().replace(fixture.base, base) });
	const result = fixture.json("check");
	assert.equal(result.status, 0);
	assert.match(result.skills[0].note, /newer than the newest release/);
});

test("without tags the target is the last default-branch commit on the folder", (t) => {
	const fixture = createFixture(t, { tags: "none" });
	const commit = fixture.release(null, CHANGED);
	fixture.commitUpstream({ "README.md": "elsewhere\n" });
	const result = fixture.json("check");
	assert.equal(result.status, 10);
	assert.deepEqual(result.skills[0].target, { ref: "default branch", commit });
});

test("an unreachable upstream is an error, not up to date", (t) => {
	const fixture = createFixture(t);
	fixture.breakUpstream();
	const result = fixture.json("check");
	assert.equal(result.status, 2);
	assert.equal(result.skills[0].status, "error");
	assert.match(fixture.run("check").stdout, /could not check/);
});

test("a folder that moved upstream is an error", (t) => {
	for (const tags of ["none", "`v*`"]) {
		const fixture = createFixture(t, { tags });
		fixture.moveSkillUpstream();
		fixture.release("v1.1.0", {});
		const result = fixture.json("check");
		assert.equal(result.status, 2);
		assert.match(result.skills[0].error, /may have moved/);
	}
});

test("no matching release tag is an error", (t) => {
	const fixture = createFixture(t, { tags: "`release-*`" });
	const result = fixture.json("check");
	assert.equal(result.status, 2);
	assert.match(result.skills[0].error, /no release tag/);
});

test("a manual skill is compared but refused by merge", (t) => {
	const fixture = createFixture(t, { sync: "manual: a rewrite" });
	fixture.release("v1.1.0", CHANGED);
	assert.equal(fixture.json("check").status, 10);
	const merge = fixture.run("merge", "demo");
	assert.equal(merge.status, 2);
	assert.match(merge.stderr, /synced by hand: a rewrite/);
	assert.equal(fixture.status(), "");
});

test("an unknown base is reported as unknown", (t) => {
	const fixture = createFixture(t, { sync: "manual: no record", base: "unknown" });
	const result = fixture.json("check");
	assert.equal(result.status, 0);
	assert.equal(result.skills[0].status, "unknown-base");
});

test("a row the parser cannot read stops the run", (t) => {
	for (const options of [{ base: "`abc123`" }, { base: "unknown" }, { sync: "manual" }, { sync: "auto" }, { tags: "`v1`" }]) {
		const fixture = createFixture(t, options);
		const result = fixture.run("check");
		assert.equal(result.status, 2, JSON.stringify(options));
		assert.equal(result.stdout, "");
	}
});

test("a skill without a row stops the run", (t) => {
	const result = createFixture(t).run("check", "missing");
	assert.equal(result.status, 2);
	assert.match(result.stderr, /no row for missing/);
});

test("an indented row is read, not taken as the end of the table", (t) => {
	const fixture = createFixture(t);
	const row = fixture.table().split("\n").find((line) => line.startsWith("| `demo`"));
	const table = fixture.table().replace(row, `${row}\n ${row.replace("`demo`", "`other`")}`);
	fixture.edit({ "../../docs/third-party-skills.md": table });
	assert.deepEqual(fixture.json("check").skills.map(({ skill }) => skill), ["demo", "other"]);
});

test("a row below a broken table line stops the run", (t) => {
	const fixture = createFixture(t);
	const row = fixture.table().split("\n").find((line) => line.startsWith("| `demo`"));
	const other = row.replace("`demo`", "`other`");
	fixture.edit({ "../../docs/third-party-skills.md": fixture.table().replace(row, `${row}\na note\n${other}`) });
	const result = fixture.run("check");
	assert.equal(result.status, 2);
	assert.match(result.stderr, /outside the sources table/);
});

test("a patch release that does not contain the base is diverged, and merge refuses it", (t) => {
	const fixture = createFixture(t);
	const base = fixture.release(null, CHANGED);
	fixture.edit({ ...CHANGED, "../../docs/third-party-skills.md": fixture.table().replace(fixture.base, base) });
	fixture.releaseFrom("v1.0.0", "v1.0.1", { "reference/old.md": "patched\n" });
	const result = fixture.json("check");
	assert.equal(result.status, 10);
	assert.equal(result.skills[0].status, "diverged");
	const merge = fixture.run("merge", "demo");
	assert.equal(merge.status, 2);
	assert.match(merge.stderr, /does not contain its base/);
	assert.equal(fixture.status(), "");
});

test("an upstream path that is not one plain folder stops the run", (t) => {
	for (const path of [".", "skills/demo/", "./skills/demo", "skills//demo"]) {
		const fixture = createFixture(t);
		fixture.edit({ "../../docs/third-party-skills.md": fixture.table().replace("`skills/demo`", `\`${path}\``) });
		assert.equal(fixture.run("check").status, 2, path);
	}
});

test("--help and -h print the usage and run no command", (t) => {
	const fixture = createFixture(t);
	fixture.release("v1.1.0", CHANGED);
	for (const args of [["--help"], ["-h"], ["merge", "demo", "--help"]]) {
		const result = fixture.run(...args);
		assert.equal(result.status, 0, result.stderr);
		assert.match(result.stdout, /^usage: .*\n +check .*\n +merge .*\n +verify .*\n +record-base /);
	}
	assert.equal(fixture.status(), "");
	assert.equal(fixture.run().status, 2);
});
