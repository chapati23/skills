#!/usr/bin/env node
// upstream-sync.mjs - bring upstream changes into the third-party skills.
//
//   node scripts/upstream-sync.mjs check [skill...] [--json]
//   node scripts/upstream-sync.mjs merge <skill> [--to <tag or commit>] [--json]
//   node scripts/upstream-sync.mjs verify <skill> [--json]
//   node scripts/upstream-sync.mjs record-base <skill> [--settled <path>]...
//        [--accept-lost <count>] [--accept-missing <count>]
//   node scripts/upstream-sync.mjs --help
//
// The sources come from the table in docs/third-party-skills.md, which also
// holds the procedure. No command runs a file from upstream.
//
// check        compares the recorded base with the newest upstream version.
// merge        merges upstream into skills/<skill> in the working tree. It
//              does not stage, commit, or change the recorded base.
// verify       after conflicts were settled, lists the local edits that were
//              lost and the upstream changes that are missing. It works until
//              the next merge of the skill, also after record-base.
// record-base  writes the merged commit into the table. It refuses while a
//              conflict marker is left, while a conflict that has no markers
//              is not named with --settled, and while the number of lost local
//              edits or missing upstream changes differs from --accept-lost or
//              --accept-missing (default 0).
//
// Exit status: 0 up to date, or done with nothing left to settle. 10 a skill
// is behind or diverged, or conflicts, lost local edits or missing upstream changes are left. 2 no verdict: bad
// usage, a failed lookup, or a refused merge. When one skill is behind and
// another could not be checked, check exits 2 and still prints both.
//
// Tests use --root <repository> and --upstream-url <prefix> (default
// https://github.com/) to work on local fixtures without a network.

import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { check, checkExitCode } from "./upstream-sync/check.mjs";
import { merge, recordBase, verify } from "./upstream-sync/merge.mjs";
import { printable, renderCheck, renderMerge, renderVerify } from "./upstream-sync/render.mjs";

const OK = 0;
const NO_VERDICT = 2;
const WORK_LEFT = 10;
const USAGE = `usage: upstream-sync.mjs <command>
  check [skill...] [--json]
  merge <skill> [--to <tag or commit>] [--json]
  verify <skill> [--json]
  record-base <skill> [--settled <path>]... [--accept-lost <count>] [--accept-missing <count>]
The procedure is in docs/third-party-skills.md.`;

const OPTIONS = {
	help: { type: "boolean", short: "h", default: false },
	json: { type: "boolean", default: false },
	to: { type: "string" },
	settled: { type: "string", multiple: true, default: [] },
	"accept-lost": { type: "string", default: "0" },
	"accept-missing": { type: "string", default: "0" },
	root: { type: "string" },
	"upstream-url": { type: "string", default: "https://github.com/" },
};

function print(result, json, render) {
	console.log(json ? printable(JSON.stringify(result, null, 2)) : render(result));
}

function runCheck(context, skills, options) {
	const results = check(context, skills);
	print({ skills: results }, options.json, renderCheck);
	return checkExitCode(results, { OK, WORK_LEFT, NO_VERDICT });
}

function runMerge(context, skill, options) {
	const result = merge(context, skill, options.to);
	print(result, options.json, renderMerge);
	return result.conflicts.length + result.lost.length + result.missing.length > 0 ? WORK_LEFT : OK;
}

function runVerify(context, skill, options) {
	const result = verify(context, skill);
	print(result, options.json, renderVerify);
	return result.markers.length + result.lost.length + result.missing.length > 0 ? WORK_LEFT : OK;
}

function runRecordBase(context, skill, options) {
	const [acceptLost, acceptMissing] = ["accept-lost", "accept-missing"].map((name) => {
		if (!/^\d+$/.test(options[name])) {
			throw new Error(`--${name} needs a number`);
		}
		return Number(options[name]);
	});
	const result = recordBase(context, skill, { settled: options.settled, acceptLost, acceptMissing });
	if (result.refused.length > 0) {
		console.log(printable(`${skill}: base not recorded\n  ${result.refused.join("\n  ")}`));
		return WORK_LEFT;
	}
	console.log(`${skill}: base is now ${result.base}`);
	return OK;
}

function main() {
	const { values, positionals } = parseArgs({ options: OPTIONS, allowPositionals: true });
	if (values.help) {
		console.log(USAGE);
		return OK;
	}
	const [command, ...skills] = positionals;
	const context = {
		root: resolve(values.root ?? resolve(dirname(fileURLToPath(import.meta.url)), "..")),
		upstreamUrl: values["upstream-url"],
	};
	if (command === "check") {
		return runCheck(context, skills, values);
	}
	const single = { merge: runMerge, verify: runVerify, "record-base": runRecordBase };
	if (!Object.hasOwn(single, command ?? "") || skills.length !== 1) {
		throw new Error(USAGE);
	}
	return single[command](context, skills[0], values);
}

try {
	process.exitCode = main();
} catch (error) {
	console.error(printable(`upstream-sync: ${error.message}`));
	process.exitCode = NO_VERDICT;
}
