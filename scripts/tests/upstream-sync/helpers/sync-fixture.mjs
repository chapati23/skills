// Two repositories on disk: an upstream with tagged releases, and a skills
// repository that holds an edited copy. No test uses a network.

import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = join(dirname(fileURLToPath(import.meta.url)), "../../../upstream-sync.mjs");
const LINES = ["one", "two", "three", "four", "five", "six", "seven", "eight", "nine"];

export const SKILL = `---\nname: demo\ndescription: Demo skill.\n---\n${LINES.join("\n")}\n`;

export const BASE_FILES = {
	"SKILL.md": SKILL,
	"reference/guide.md": `${LINES.join("\n")}\n`,
	"reference/old.md": `${LINES.map((line) => `old ${line}`).join("\n")}\n`,
	"scripts/run.sh": "#!/bin/sh\necho base\n",
};

function git(cwd, ...args) {
	const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
	const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", "-c", "core.hooksPath=/dev/null"];
	const result = spawnSync("git", [...identity, ...args], { cwd, env, encoding: "utf8" });
	if (result.status !== 0) {
		throw new Error(`git ${args.join(" ")}: ${result.stderr}`);
	}
	return result.stdout.trim();
}

// A null value deletes the file or folder; { linkTo } makes a symlink.
function writeFiles(folder, files) {
	for (const [path, content] of Object.entries(files)) {
		const file = join(folder, path);
		if (content === null) {
			rmSync(file, { recursive: true });
			continue;
		}
		mkdirSync(dirname(file), { recursive: true });
		if (content.linkTo) {
			symlinkSync(content.linkTo, file);
		} else {
			writeFileSync(file, content);
		}
	}
}

function commitAll(repository) {
	git(repository, "add", "--all");
	git(repository, "commit", "--quiet", "--allow-empty", "-m", "change");
	return git(repository, "rev-parse", "HEAD");
}

export function createFixture(t, { tags = "`v*`", sync = "merge", base } = {}) {
	const directory = mkdtempSync(join(tmpdir(), "upstream-sync-test-"));
	t.after(() => rmSync(directory, { recursive: true, force: true }));
	const upstream = join(directory, "upstream/acme/skills");
	const root = join(directory, "root");
	for (const repository of [upstream, root]) {
		mkdirSync(repository, { recursive: true });
		git(repository, "init", "--quiet", "--initial-branch=main");
	}
	git(upstream, "config", "uploadpack.allowFilter", "true");
	git(upstream, "config", "uploadpack.allowAnySHA1InWant", "true");
	const upstreamSkill = join(upstream, "skills/demo");
	const localSkill = join(root, "skills/demo");
	const fixture = {
		root,
		localSkill,
		release(tag, files, mode = {}) {
			writeFiles(upstreamSkill, files);
			for (const [path, bits] of Object.entries(mode)) {
				chmodSync(join(upstreamSkill, path), bits);
			}
			const commit = commitAll(upstream);
			if (tag) {
				git(upstream, "tag", "-a", tag, "-m", tag);
			}
			return commit;
		},
		releaseFrom(start, tag, files) {
			git(upstream, "checkout", "--quiet", "-b", tag.replace("v", "patch-"), start);
			fixture.release(tag, files);
			git(upstream, "checkout", "--quiet", "main");
		},
		moveSkillUpstream: () => git(upstream, "mv", "skills/demo", "skills/other"),
		commitUpstream: (files) => {
			writeFiles(upstream, files);
			return commitAll(upstream);
		},
		edit(files) {
			writeFiles(localSkill, files);
			commitAll(root);
		},
		write: (files) => writeFiles(localSkill, files),
		read: (path) => readFileSync(join(localSkill, path), "utf8"),
		table: () => readFileSync(join(root, "docs/third-party-skills.md"), "utf8"),
		discard() {
			git(root, "checkout", "--quiet", "--", ".");
			git(root, "clean", "--quiet", "-fd");
		},
		status: () => git(root, "status", "--porcelain"),
		run(...args) {
			const url = `file://${join(directory, "upstream")}/`;
			const result = spawnSync(process.execPath, [SCRIPT, ...args, "--root", root, "--upstream-url", url], { encoding: "utf8" });
			return { status: result.status, stdout: result.stdout, stderr: result.stderr };
		},
		json(...args) {
			const result = fixture.run(...args, "--json");
			return { status: result.status, stderr: result.stderr, ...(result.stdout ? JSON.parse(result.stdout) : {}) };
		},
		breakUpstream: () => rmSync(join(directory, "upstream"), { recursive: true }),
	};
	fixture.base = fixture.release("v1.0.0", BASE_FILES);
	writeFiles(localSkill, BASE_FILES);
	writeFiles(root, {
		"docs/third-party-skills.md": `# Sources

| Skill | Upstream repository | Upstream path | License | Base | Release tags | Sync |
|---|---|---|---|---|---|---|
| \`demo\` | \`acme/skills\` | \`skills/demo\` | MIT | ${base ?? `\`${fixture.base}\``} | ${tags} | ${sync} |
`,
	});
	commitAll(root);
	return fixture;
}

export const replaceLine = (path, from, to) => BASE_FILES[path].replace(`\n${from}\n`, `\n${to}\n`);
