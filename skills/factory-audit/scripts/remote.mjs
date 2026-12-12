#!/usr/bin/env node
// factory-audit remote: a read-only report of GitHub facts about one repository: its settings,
// the rules and protection of one branch, and the newest CI runs of its pull requests. It sends
// only GET requests, through "gh api", and changes nothing on GitHub. It writes no file: the
// report goes to stdout. It reads no file of the audited repository; scripts/audit.mjs does that.
//
//   node remote.mjs --repo OWNER/REPO [--branch NAME] [--runs N] [--format json|md|both] [--json]
//                   [--help]
//
//   --repo OWNER/REPO  the GitHub repository (required)
//   --branch NAME      the branch whose rules are read (default: the default branch of the repository)
//   --runs N           how many of the newest completed pull_request runs to read, 1 to 100 (default 50)
//   --format json|md|both
//                      json (default); md, the Markdown section "GitHub settings and CI runs"; or
//                      both, from one read: the JSON, then a line "=== markdown ===", then the Markdown
//   --json             the same as --format json
//
// Calls, each "gh api --hostname github.com --include <path>" with an argument array (no shell)
// and a timeout of 20 s, in this order:
//   repos/OWNER/REPO                              default branch, visibility, archived, fork, merge settings
//   repos/OWNER/REPO/branches/BRANCH              classic protection: on or off (protection.enabled),
//                                                 required checks with their app constraint
//   repos/OWNER/REPO/rules/branches/BRANCH?per_page=100
//                                                 the active ruleset rules of the branch; one page,
//                                                 "truncated" when the Link header names a next page
//   repos/OWNER/REPO/branches/BRANCH/protection   classic protection details; only when
//                                                 protection.enabled is true
//   repos/OWNER/REPO/actions/runs?event=pull_request&status=completed&per_page=N
//                                                 one page, no pagination
// When gh is missing or not logged in, the calls after the first are not made, and every fact
// reads unknown with that reason.
//
// The script reports facts and decides nothing that needs interpretation. It does not match a
// required check name to a workflow job: it prints both, and the agent decides (SKILL.md). Every
// fact is a value or { unknown: <reason> }; lib/github.mjs defines the reasons. The message text of
// an API error never reaches the report.
//
// Exit codes: 0 ok, every fact was read. 2 bad usage (no report), or the report is incomplete
// because at least one fact reads "unknown" (the report is still printed). 1 any other failure.

import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { branchPath, buildFacts, parseResponse, renderFacts, validBranch } from './lib/github.mjs';

export const EXIT = { OK: 0, FAIL: 1, USAGE: 2 };
export const DEFAULT_RUNS = 50;
export const MAX_RUNS = 100;
export const CALL_TIMEOUT_MS = 20000;
export const RULES_PAGE = 100;

const HELP = [
  'usage: remote.mjs --repo OWNER/REPO [--branch NAME] [--runs N] [--format json|md|both] [--json]',
  '                  [--help]',
].join('\n');

// GitHub owner names: letters, digits and single hyphens, at most 39 characters. Repository
// names: letters, digits, ".", "_" and "-", at most 100 characters, not "." or "..".
const REPO_PATTERN = /^([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))\/([A-Za-z0-9._-]{1,100})$/;

export function validRepo(value) {
  const m = REPO_PATTERN.exec(value);
  return m !== null && m[2] !== '.' && m[2] !== '..';
}

// The environment of gh: no pager, no prompt, no colour, no update check. CLICOLOR_FORCE and
// GH_FORCE_TTY of the caller are dropped: they would colour the JSON into a bad response.
function ghEnv(base = process.env) {
  const { CLICOLOR_FORCE: _c, GH_FORCE_TTY: _t, ...rest } = base;
  return { ...rest, GH_PAGER: '', PAGER: 'cat', GH_PROMPT_DISABLED: '1', NO_COLOR: '1', CLICOLOR: '0', GH_NO_UPDATE_NOTIFIER: '1' };
}

// The real runner. It passes only GET paths: gh api sends GET when no field flag is given.
export function runGh(path, timeoutMs = CALL_TIMEOUT_MS) {
  return spawnSync('gh', ['api', '--hostname', 'github.com', '--include', path], {
    encoding: 'utf8',
    timeout: timeoutMs,
    killSignal: 'SIGKILL',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: ghEnv(),
  });
}

const STOP = ['gh-missing', 'unauthenticated-401'];

// Reads the facts. runner(path, timeoutMs) returns { status, stdout, error, signal }.
export function readFacts({ repo, branch = null, runs = DEFAULT_RUNS, runner = runGh }) {
  if (!validRepo(repo)) throw new RangeError('repo must be OWNER/REPO');
  if (branch !== null && !validBranch(branch)) throw new RangeError('not a usable branch name');
  if (!Number.isInteger(runs) || runs < 1 || runs > MAX_RUNS) throw new RangeError('runs must be 1 to ' + MAX_RUNS);
  const base = 'repos/' + repo;
  const responses = {};
  let stopped = null;
  const call = (key, path) => {
    if (stopped) {
      responses[key] = { ok: false, reason: stopped };
      return responses[key];
    }
    responses[key] = parseResponse(runner(path, CALL_TIMEOUT_MS));
    if (!responses[key].ok && STOP.includes(responses[key].reason)) stopped = responses[key].reason;
    return responses[key];
  };
  const repoRes = call('repository', base);
  let target;
  if (branch !== null) target = { name: branch, source: 'flag' };
  else if (repoRes.ok && typeof repoRes.body?.default_branch === 'string' && validBranch(repoRes.body.default_branch)) {
    target = { name: repoRes.body.default_branch, source: 'default' };
  } else target = { name: null, reason: repoRes.ok ? 'bad-response' : STOP.includes(repoRes.reason) ? repoRes.reason : 'no-branch' };
  if (target.name !== null) {
    const encoded = branchPath(target.name);
    const branchRes = call('branch', base + '/branches/' + encoded);
    call('rules', base + '/rules/branches/' + encoded + '?per_page=' + RULES_PAGE);
    if (branchRes.ok && branchRes.body?.protection?.enabled === true) call('protection', base + '/branches/' + encoded + '/protection');
  }
  call('runs', base + '/actions/runs?event=pull_request&status=completed&per_page=' + runs);
  return buildFacts(responses, { repo, branch: target, runs });
}

// ---------------------------------------------------------------------------------------------
// CLI

function usageError(message) {
  return Object.assign(new Error(message), { usage: true });
}

const FORMATS = ['json', 'md', 'both'];
export const MD_SEPARATOR = '=== markdown ===';
const TAKES_VALUE = ['--repo', '--branch', '--runs', '--format'];
const FLAGS = ['--json', '--help'];

export function parseArgs(argv) {
  const opts = { repo: null, branch: null, runs: DEFAULT_RUNS, format: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (TAKES_VALUE.includes(arg)) {
      i += 1;
      if (i >= argv.length) throw usageError(arg + ' needs a value');
      const value = argv[i];
      if (arg === '--repo') {
        if (!validRepo(value)) throw usageError('--repo needs OWNER/REPO');
        opts.repo = value;
      } else if (arg === '--branch') {
        if (!validBranch(value)) throw usageError('--branch needs a branch name without control characters or ".." parts');
        opts.branch = value;
      } else if (arg === '--runs') {
        if (!/^[1-9][0-9]{0,2}$/.test(value) || Number(value) > MAX_RUNS) throw usageError('--runs needs an integer from 1 to ' + MAX_RUNS);
        opts.runs = Number(value);
      } else opts.format = setFormat(opts.format, value);
    } else if (FLAGS.includes(arg)) {
      if (arg === '--json') opts.format = setFormat(opts.format, 'json');
      else opts.help = true;
    } else {
      throw usageError('unknown argument: ' + arg);
    }
  }
  if (!opts.help && opts.repo === null) throw usageError('--repo is required');
  return { ...opts, format: opts.format ?? 'json' };
}

function setFormat(current, value) {
  if (!FORMATS.includes(value)) throw usageError('--format must be json, md or both');
  if (current !== null && current !== value) throw usageError('conflicting output formats: ' + current + ' and ' + value);
  return value;
}

export function main(argv, { runner = runGh, stdout = process.stdout, stderr = process.stderr } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (err) {
    stderr.write('factory-audit remote: ' + err.message + '\n' + HELP + '\n');
    return EXIT.USAGE;
  }
  if (opts.help) {
    stdout.write(HELP + '\n');
    return EXIT.OK;
  }
  try {
    const report = readFacts({ repo: opts.repo, branch: opts.branch, runs: opts.runs, runner });
    const json = JSON.stringify(report, null, 2) + '\n';
    if (opts.format === 'md') stdout.write(renderFacts(report));
    else if (opts.format === 'both') stdout.write(json + MD_SEPARATOR + '\n' + renderFacts(report));
    else stdout.write(json);
    if (report.unknown.length > 0) {
      stderr.write('factory-audit remote: ' + report.unknown.length + ' fact(s) read "unknown"; the report lists each reason\n');
      return EXIT.USAGE;
    }
    return EXIT.OK;
  } catch (err) {
    stderr.write('factory-audit remote: ' + err.message + '\n');
    return EXIT.FAIL;
  }
}

// Compare real paths: a skill runs through a symlinked directory.
function isMain() {
  try { return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (process.argv[1] && isMain()) {
  process.exitCode = main(process.argv.slice(2));
}
