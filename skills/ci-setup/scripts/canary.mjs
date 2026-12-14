#!/usr/bin/env node
// Canary PR driver (report sections "9. Validation protocol", stages 8, 9 and 17, and
// "10.3 Deterministic scripts versus agent judgment").
//
//   canary.mjs start   --repo o/r --base BRANCH --case ID [--state FILE] [--repo-dir DIR]
//                      [--discovery FILE | --shape S --layout L]
//                      [--tests vitest|jest|pytest|nextest] [--crate DIR]
//                      [--render-report FILE] [--jobs a,b] [--branch NAME] [--remote NAME]
//                      [--owner-session]
//   canary.mjs wait    [--timeout 540] [--interval 15] [--pr N] [--state FILE]
//   canary.mjs assert  --case ID --pr N [--render-report FILE] [--state FILE]
//   canary.mjs cleanup --canary N | --all [--repo o/r] [--state FILE]
//
// `start` writes one fault commit with git plumbing (a temporary index, so the caller's
// checkout does not change), records it in the state file, pushes it, and opens the Canary PR
// on the first case. The first case of a canary needs --render-report: the enabled checks come
// from its `jobs.forced_off_flags` and `jobs.unproven`. A case that cannot prove anything
// there (b and d while the `code` flag is forced off; d without a Vitest, Jest, pytest or
// nextest runner; a, b and d in a Rust repo where no package has autotests on) pushes nothing
// and returns `not_run` with the reason. In a Rust repo the case files of a, b and d go under
// tests/ of one crate: --crate DIR, or else the crate that --discovery names (the root package,
// or the first workspace member with autotests on). A start that was stopped during its
// push, or whose push failed or stopped at its deadline, reads the remote branch: a branch at
// the case head marks the case pushed, any other head drops the case.
// `wait` returns 0 when every pull_request run of the case head finished and 3 when a run
// still runs or none started yet; the caller calls it again. The newest run of each workflow on
// the case head decides, and the older runs of that workflow are no evidence: a title or body
// edit of the Canary PR starts a full run that cancels the running one, and an older run that
// failed (a startup_failure) does not fail a case whose newest run passed. When the newest run
// is the cancelled one, it decides: `wait` returns 0, and `assert` finds the case not as
// expected (the cancelled run's ci-ok fails). `wait` returns 1
// with `no_run` when no pull_request run started: the PR has a merge conflict, its head moved, or no run
// appeared within 600 seconds (NO_RUN_TIMEOUT_SEC) of the first wait of the case, whatever
// --timeout each call has. A failed read of the runs (gh run list or gh run view) is not
// "no run": `wait` reads again every --interval seconds, and at its --timeout returns 3 with
// `read_error`. No read starts after --timeout, and each read gets the time left, at most the
// normal gh timeout (60 seconds); with --timeout 0, wait reads once with the normal gh timeout.
// Reads that keep failing for READ_FAILURE_LIMIT_SEC (600 seconds) return 1 with `read_error`.
// Only the time inside `wait` calls counts: each call starts its own count when its first
// failed read starts (the time inside that read counts too) and adds the failed time of earlier
// calls (read_failing_ms in the state file); the time between calls does not count. A
// successful read clears the count.
// `assert` compares `gh pr checks`, `gh run list` and the
// step conclusions of `gh run view` with the case expectation. `cleanup` closes canary PRs,
// deletes their branches and merge-ref caches, and refuses a PR whose head branch is not a
// canary branch. `cleanup --all` adopts only open PRs and branches whose head is a commit that
// the state file records.
//
// The driver never merges, never enables auto-merge and never force-pushes.
// Exit codes: 0 ok, 1 failed, 2 incomplete (bad usage), 3 precondition not met.

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { CANARY_BRANCH_PREFIXES, EXIT, FLAGS, LAYOUTS } from './lib/constants.mjs';
import { DEFAULT_TIMEOUT_MS as GH_TIMEOUT_MS, makeGh } from './lib/gh.mjs';
import { buildCase, checkCrateDir, compareBuckets, compareSteps, rustCaseCrate, TEST_RUNNERS } from './lib/canary-cases.mjs';

export const CANARY_TITLE = 'ci-setup canary: do not merge';
export const DEFAULT_BRANCH = 'ci-setup/canary';
export const DEFAULT_TIMEOUT_SEC = 540;
// `wait` returns no_run when no pull_request run started this many seconds after the first
// wait of the case, whatever --timeout each call has.
export const NO_RUN_TIMEOUT_SEC = 600;
// `wait` returns 1 with read_error when every read of the runs failed for this many seconds.
export const READ_FAILURE_LIMIT_SEC = 600;
export const GIT_TIMEOUT_MS = 120000;
export const BODY_FILE = fileURLToPath(new URL('../assets/canary-pr-body.md', import.meta.url));
const STATE_SCHEMA = 1;
const RUN_FIELDS = 'databaseId,status,conclusion,event,workflowName,headSha';
const DONE_STATES = ['completed', 'asserted', 'assert-failed'];
export const BASELINE_FILE = '.github/ci/test-baseline.json';

export class UsageError extends Error {}
export class PreconditionError extends Error {}

export function isCanaryBranch(name) {
  return typeof name === 'string' && CANARY_BRANCH_PREFIXES.some((p) => name.startsWith(p));
}

export function defaultStatePath(env = process.env) {
  return path.join(env.TMPDIR || os.tmpdir(), 'ci-setup', 'canary.json');
}

export function loadState(file) {
  if (!fs.existsSync(file)) return null;
  const state = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (state.schema !== STATE_SCHEMA) throw new PreconditionError(`${file}: unknown schema ${state.schema}`);
  return state;
}

export function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

// git runner: argument arrays only, never a shell string. Every call runs under a deadline,
// and GIT_TERMINAL_PROMPT=0 makes a missing credential fail instead of waiting for input.
export function makeGit({ cwd, env = process.env, bin = 'git', timeoutMs = GIT_TIMEOUT_MS } = {}) {
  return (args, { input, extraEnv } = {}) => {
    const r = spawnSync(bin, args, {
      cwd, input, encoding: 'utf8', env: { ...env, GIT_TERMINAL_PROMPT: '0', ...extraEnv },
      stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024, timeout: timeoutMs, killSignal: 'SIGKILL',
    });
    if (r.error?.code === 'ETIMEDOUT') throw new Error(`git ${args.slice(0, 3).join(' ')} timed out after ${timeoutMs} ms`);
    if (r.error) throw new Error(`cannot run git: ${r.error.message}`);
    if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
    return r.stdout;
  };
}

function shapeFromDiscovery(d) {
  if (d.shape !== 'empty') return d.shape;
  const stack = d.declared_stack || [];
  if (stack.includes('typescript')) return 'typescript';
  if (stack.includes('python')) return 'python';
  if (stack.includes('rust')) return 'rust';
  if (stack.includes('docs')) return 'docs-repo';
  throw new PreconditionError('empty repo without a supported Declared stack: no Canary PR');
}

// The enabled checks of a render report (.ci-setup-render-report.json): the Change flags the
// Classifier forces off, the unproven jobs, and every job that therefore always skips.
export function checksFromRenderReport(report, file = 'render report') {
  const jobs = report?.jobs;
  if (!jobs || typeof jobs !== 'object') throw new PreconditionError(`${file}: no jobs object`);
  const flags = jobs.forced_off_flags;
  if (!Array.isArray(flags) || flags.some((f) => !FLAGS.includes(f))) {
    throw new PreconditionError(`${file}: jobs.forced_off_flags must be an array of Change flags (${FLAGS.join(', ')})`);
  }
  const unproven = jobs.unproven ?? [];
  if (!Array.isArray(unproven) || unproven.some((j) => typeof j !== 'string')) {
    throw new PreconditionError(`${file}: jobs.unproven must be an array of job ids`);
  }
  const off = new Set(unproven);
  for (const j of Array.isArray(jobs.list) ? jobs.list : []) {
    if (j && typeof j.id === 'string' && flags.includes(j.flag)) off.add(j.id);
  }
  return { forced_off_flags: [...new Set(flags)].sort(), unproven: [...unproven].sort(), off_jobs: [...off].sort() };
}

function readRenderReport(file) {
  let report;
  try { report = JSON.parse(fs.readFileSync(file, 'utf8')); } catch (e) {
    throw new PreconditionError(`cannot read the render report ${file}: ${e.message}`);
  }
  return checksFromRenderReport(report, file);
}

const NO_CHECKS = { forced_off_flags: [], unproven: [], off_jobs: [] };

function caseOptions(canaryLike, checks, testRunner) {
  return {
    shape: canaryLike.shape, layout: canaryLike.layout, jobs: canaryLike.jobs,
    offJobs: checks.off_jobs, forcedOffFlags: checks.forced_off_flags, testRunner, crate: canaryLike.crate,
  };
}

function lsTree(git, rev, file) {
  const out = git(['ls-tree', rev, '--', file]).trim();
  if (!out) return null;
  const [meta, name] = out.split('\t');
  const [mode, type, sha] = meta.split(' ');
  return type === 'blob' && name === file ? { mode, sha } : null;
}

// Builds the case commit on `parent`. Paths of earlier cases go back to their base content,
// so the PR diff (base...head) holds only this case's fault.
export function buildCommit({ git, baseSha, parent, revertPaths, changes, message }) {
  const indexFile = path.join(os.tmpdir(), `ci-setup-canary-index-${process.pid}-${Date.now()}`);
  const extraEnv = { GIT_INDEX_FILE: indexFile };
  try {
    git(['read-tree', parent], { extraEnv });
    for (const p of revertPaths) {
      const entry = lsTree(git, baseSha, p);
      if (entry) git(['update-index', '--add', '--cacheinfo', `${entry.mode},${entry.sha},${p}`], { extraEnv });
      else git(['update-index', '--force-remove', '--', p], { extraEnv });
    }
    for (const ch of changes) {
      let content = ch.content;
      let mode = '100644';
      if (ch.append !== undefined) {
        const entry = lsTree(git, baseSha, ch.path);
        if (!entry) throw new PreconditionError(`case appends to ${ch.path}, which the base branch does not have`);
        const old = git(['cat-file', 'blob', entry.sha]);
        content = (old.endsWith('\n') || old === '' ? old : old + '\n') + ch.append;
        mode = entry.mode;
      }
      const blob = git(['hash-object', '-w', '--stdin'], { input: content }).trim();
      git(['update-index', '--add', '--cacheinfo', `${mode},${blob},${ch.path}`], { extraEnv });
    }
    const tree = git(['write-tree'], { extraEnv }).trim();
    return git(['commit-tree', tree, '-p', parent, '-m', message]).trim();
  } finally {
    fs.rmSync(indexFile, { force: true });
  }
}

// min_tests of the test baseline at rev, or null when the file is absent or not a baseline.
export function baselineMinTests(git, rev) {
  const entry = lsTree(git, rev, BASELINE_FILE);
  if (!entry) return null;
  try {
    const n = JSON.parse(git(['cat-file', 'blob', entry.sha])).min_tests;
    return Number.isInteger(n) && n >= 0 ? n : null;
  } catch {
    return null;
  }
}

function prNumberFromUrl(text) {
  const m = /\/pull\/(\d+)/.exec(text);
  return m ? Number(m[1]) : null;
}

// A start stopped between "pushing" and "pushed" left the case in either place. The remote
// branch decides: at the case head, the push happened; anywhere else, it did not.
// The head of the remote branch, or null when the branch is absent. makeGit runs it under
// its deadline.
function remoteHead(git, remote, branch) {
  const out = git(['ls-remote', remote, `refs/heads/${branch}`]).trim();
  return out ? out.split(/\s+/)[0] : null;
}

function recoverPushing({ git, remote, branch, state, statePath, canary }) {
  const kase = canary.cases.at(-1);
  if (remoteHead(git, remote, branch) === kase.sha) kase.state = 'pushed';
  else dropLastCase(state, canary);
  saveState(statePath, state);
}

export function startCase(o) {
  const { gh, git, statePath, repo, base, caseId, branch = DEFAULT_BRANCH, remote = 'origin',
    ownerSession = false, bodyFile = BODY_FILE } = o;
  if (!repo || !base || !caseId) throw new UsageError('start needs --repo, --base and --case');
  if (!isCanaryBranch(branch)) throw new UsageError(`branch ${branch} does not start with ${CANARY_BRANCH_PREFIXES.join(' or ')}`);
  const state = loadState(statePath) || { schema: STATE_SCHEMA, repo, base, canaries: [] };
  if (state.repo !== repo) throw new PreconditionError(`state file ${statePath} belongs to ${state.repo}; pass another --state`);
  let canary = state.canaries.find((c) => c.branch === branch && c.state === 'open');
  const shape = o.shape || canary?.shape;
  const layout = o.layout || canary?.layout;
  if (!shape || !layout) throw new UsageError('start needs --discovery or --shape and --layout');
  const checks = o.checks || canary?.checks;
  if (!checks) throw new UsageError('start needs --render-report on the first case: the enabled checks come from it');
  const testRunner = o.testRunner ?? canary?.tests ?? null;
  const crate = o.crate !== undefined ? o.crate : canary?.crate;
  // Without a crate the case files could land where cargo builds nothing.
  if (shape === 'rust' && crate === undefined) throw new UsageError('a rust Canary PR needs --discovery or --crate DIR');
  const built = buildCase(caseId, caseOptions({ shape, layout, jobs: o.jobs || canary?.jobs, crate }, checks, testRunner));
  if (built.notRun) {
    return { repo, pr: canary?.pr ?? null, branch, case: caseId, not_run: true, reason: built.notRun, expect: built.expect };
  }
  if (built.ownerOnly && !ownerSession) {
    throw new PreconditionError(`case ${caseId} (${built.name}) needs an owner session: pass --owner-session from the owner's login`);
  }
  if (canary?.cases.at(-1)?.state === 'pushing') {
    recoverPushing({ git, remote, branch, state, statePath, canary });
    if (!state.canaries.includes(canary)) canary = undefined;
  }
  let prior = canary?.cases.at(-1);
  // A push that failed left nothing on the remote (an older state file may still hold it):
  // drop the case so this start retries it.
  if (prior?.state === 'push-failed') {
    dropLastCase(state, canary);
    if (!state.canaries.includes(canary)) canary = undefined;
    prior = canary?.cases.at(-1);
    saveState(statePath, state);
  }
  // The case was pushed, but `gh pr create` failed: open the PR for the pushed head.
  if (prior?.state === 'pushed' && !canary.pr) {
    if (prior.id !== caseId) {
      throw new PreconditionError(`case ${prior.id} was pushed but has no PR yet; run start --case ${prior.id} again to open it`);
    }
    openPr({ gh, repo, base, branch, bodyFile, canary, state, statePath });
    return { repo, pr: canary.pr, branch, case: caseId, sha: prior.sha, expect: built.expect };
  }
  if (prior?.state === 'no-run') {
    throw new PreconditionError(`case ${prior.id} got no pull_request run (${prior.no_run}); run cleanup --all, fix the cause and start again`);
  }
  if (prior && !DONE_STATES.includes(prior.state)) {
    throw new PreconditionError(`case ${prior.id} has state ${prior.state}; run wait until it exits 0 before the next push`);
  }
  let baseSha = canary?.base_sha;
  if (!baseSha) {
    git(['fetch', remote, `refs/heads/${base}`]);
    baseSha = git(['rev-parse', 'FETCH_HEAD^{commit}']).trim();
  }
  const revertPaths = [...new Set((canary?.cases || []).flatMap((c) => c.paths || []))];
  // The case runs against the baseline of the base branch: with min_tests 0, case a plants no
  // counted test (canary-cases.mjs).
  const { changes } = buildCase(caseId, {
    ...caseOptions({ shape, layout, jobs: o.jobs || canary?.jobs, crate }, checks, testRunner),
    minTests: baselineMinTests(git, baseSha),
  });
  const sha = buildCommit({
    git, baseSha, parent: prior ? prior.sha : baseSha, revertPaths, changes,
    message: `ci-setup canary: case ${caseId} (${built.name})\n\nDo not merge. The ci-setup skill closes this PR.`,
  });
  if (!canary) {
    canary = { pr: null, branch, base, base_sha: baseSha, shape, layout, jobs: built.jobs, checks, tests: testRunner, crate, state: 'open', cases: [] };
    state.canaries.push(canary);
  } else {
    canary.checks = checks;
    canary.tests = testRunner;
    canary.crate = crate;
  }
  const kase = { id: caseId, sha, run_id: null, run_ids: [], paths: changes.map((c) => c.path), state: 'pushing' };
  canary.cases.push(kase);
  saveState(statePath, state); // before the first push, so cleanup can find the branch
  try {
    git(['push', remote, `${sha}:refs/heads/${branch}`]);
  } catch (e) {
    // A push stopped at its deadline can still have updated the remote: read the remote ref.
    // At the case head, the push happened, and the PR opens below. Absent or at another head,
    // drop the case, and the canary when it has nothing else, so the next start retries
    // without a hand edit of the state file. When the ref cannot be read, the case stays
    // `pushing`: the next start reads the ref again, and cleanup --all still finds the sha.
    let remoteSha;
    try {
      remoteSha = remoteHead(git, remote, branch);
    } catch (lsErr) {
      throw new Error(`${e.message}; the remote branch could not be read (${lsErr.message}), ` +
        `so case ${caseId} stays pushing: run start --case ${caseId} again`);
    }
    if (remoteSha !== sha) {
      dropLastCase(state, canary);
      saveState(statePath, state);
      throw e;
    }
  }
  kase.state = 'pushed';
  saveState(statePath, state);
  if (!canary.pr) openPr({ gh, repo, base, branch, bodyFile, canary, state, statePath });
  return { repo, pr: canary.pr, branch, case: caseId, sha, expect: built.expect };
}

function dropLastCase(state, canary) {
  canary.cases.pop();
  if (canary.cases.length === 0 && !canary.pr) state.canaries = state.canaries.filter((c) => c !== canary);
}

// Opens the Canary PR. A failure leaves the case `pushed` with no PR; the next start of the
// same case calls this again.
function openPr({ gh, repo, base, branch, bodyFile, canary, state, statePath }) {
  const r = gh.cli(['pr', 'create', '--repo', repo, '--base', base, '--head', branch,
    '--title', CANARY_TITLE, '--body-file', bodyFile]);
  const n = r.code === 0 ? prNumberFromUrl(r.stdout) : null;
  if (!n) {
    throw new Error(`gh pr create failed: ${(r.stderr || r.stdout).trim()}. ` +
      `Fix the cause (for example close a leftover canary PR with cleanup --all), then run start --case ${canary.cases.at(-1)?.id} again`);
  }
  canary.pr = n;
  saveState(statePath, state);
  const v = gh.cli(['pr', 'view', String(n), '--repo', repo, '--json', 'mergeable,mergeStateStatus']);
  if (v.code === 0) {
    try { Object.assign(canary, { merge_state: JSON.parse(v.stdout) }); } catch { /* informational */ }
    saveState(statePath, state);
  }
}

function selectCanary(state, pr) {
  if (!state) throw new PreconditionError('no canary state: run start first');
  const list = state.canaries.filter((c) => (pr ? c.pr === Number(pr) : c.state === 'open'));
  const canary = list.at(-1);
  if (!canary) throw new PreconditionError(pr ? `no canary PR #${pr} in the state file` : 'no open canary in the state file');
  return canary;
}

function listRuns(gh, repo, sha, readMs = () => undefined) {
  const r = gh.cli(['run', 'list', '--repo', repo, '--commit', sha, '--json', RUN_FIELDS, '--limit', '100'], { timeoutMs: readMs() });
  if (r.code !== 0) throw new Error(`gh run list failed: ${r.stderr.trim()}`);
  return JSON.parse(r.stdout || '[]');
}

function sleepSync(ms) {
  if (ms > 0) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

// Why GitHub will start no pull_request run for the case head, or null when one can still
// come. GitHub starts no pull_request workflow for a PR with a merge conflict.
function noRunCause(gh, repo, canary, kase, readMs = () => undefined) {
  if (!canary.pr) return null;
  let v;
  try {
    v = gh.cli(['pr', 'view', String(canary.pr), '--repo', repo, '--json', 'mergeable,mergeStateStatus,headRefOid'], { timeoutMs: readMs() });
  } catch {
    return null; // a gh timeout or start failure proves nothing; keep waiting
  }
  if (v.code !== 0) return null;
  const view = parseJson(v.stdout, null);
  if (!view) return null;
  if (view.headRefOid && view.headRefOid !== kase.sha) {
    // GitHub updates the PR head a few seconds after a push. Only a branch that itself points
    // elsewhere proves a moved head; while the branch still holds the case commit, keep waiting
    // (the no-run deadline still ends the wait). Seen on 4 of 4 live cases, 2026-11-26.
    if (canary.branch) {
      let live = null;
      try {
        live = gh.api('GET', refReadPath(repo, canary.branch), { allow: [404], timeoutMs: readMs() });
      } catch {
        return null; // an unread ref proves nothing; like an unread PR view above, keep waiting
      }
      // A 404 or an answer without a SHA proves nothing either.
      const liveSha = live.data?.object?.sha;
      if (!liveSha || liveSha === kase.sha) return null;
      return `the PR head moved to ${liveSha}`;
    }
    return `the PR head moved to ${view.headRefOid}`;
  }
  if (view.mergeable === 'CONFLICTING' || view.mergeStateStatus === 'DIRTY') {
    return 'the PR has a merge conflict, and GitHub starts no pull_request run for it';
  }
  return null;
}

export function waitCase({ gh, statePath, pr, timeoutSec = DEFAULT_TIMEOUT_SEC, intervalSec = 15,
  clock = Date.now, sleep = sleepSync }) {
  const state = loadState(statePath);
  const canary = selectCanary(state, pr);
  const kase = canary.cases.at(-1);
  if (!kase) throw new PreconditionError('the canary has no case yet');
  // The no-run deadline is a fixed time from the first wait of the case, so repeated calls
  // end too, and a short --timeout does not end it early.
  if (typeof kase.first_wait_ms !== 'number') {
    kase.first_wait_ms = clock();
    saveState(statePath, state);
  }
  const noRunDeadline = kase.first_wait_ms + NO_RUN_TIMEOUT_SEC * 1000;
  // Failed reads count only inside wait calls: this call counts from the start of its own first
  // failed read, so a read that uses the whole --timeout counts too, and adds the failed time of
  // earlier calls. An older state file holds a stamp from an earlier
  // call (read_failing_since_ms); the time since then is not read time, so it is dropped.
  if (Object.hasOwn(kase, 'read_failing_since_ms')) {
    delete kase.read_failing_since_ms;
    saveState(statePath, state);
  }
  let failedEarlierMs = typeof kase.read_failing_ms === 'number' ? kase.read_failing_ms : 0;
  let failingSince = null;
  const deadline = clock() + timeoutSec * 1000;
  // Each read gets the time left before --timeout, at most the normal gh timeout. A call with
  // --timeout 0 reads once, with the normal gh timeout.
  const readDeadline = timeoutSec > 0 ? deadline : clock() + GH_TIMEOUT_MS;
  const readMs = () => Math.max(1, Math.min(GH_TIMEOUT_MS, readDeadline - clock()));
  const noRun = (reason) => {
    kase.state = 'no-run';
    kase.no_run = reason;
    saveState(statePath, state);
    return { code: EXIT.FAIL, pr: canary.pr, case: kase.id, sha: kase.sha, runs: [], no_run: reason };
  };
  // The result when the deadline passes during a sleep: no read starts after the deadline.
  let timeUp = null;
  for (;;) {
    if (timeUp && deadline - clock() <= 0) return timeUp();
    let runs;
    let finished = false;
    const readStarted = clock();
    try {
      runs = listRuns(gh, state.repo, kase.sha, readMs).filter((r) => r.event === 'pull_request');
      if (runs.length > 0 && runs.every((r) => r.status === 'completed')) {
        // The newest run of each workflow is the evidence for the case.
        runs = caseRuns(runs);
        finished = true;
      }
    } catch (e) {
      // A failed read says nothing about the runs: read again, and never report no_run for it.
      if (failingSince === null) failingSince = readStarted;
      kase.read_failing_ms = failedEarlierMs + (clock() - failingSince);
      saveState(statePath, state);
      const base = { pr: canary.pr, case: kase.id, sha: kase.sha, runs: [] };
      if (kase.read_failing_ms >= READ_FAILURE_LIMIT_SEC * 1000) {
        return { code: EXIT.FAIL, ...base, read_error: `${e.message} (every read of the runs failed for ${READ_FAILURE_LIMIT_SEC} s)` };
      }
      timeUp = () => {
        // The time from the last failed read to the end of this call failed too.
        kase.read_failing_ms = failedEarlierMs + (clock() - failingSince);
        saveState(statePath, state);
        return { code: EXIT.PRECONDITION, ...base, read_error: e.message };
      };
      const left = deadline - clock();
      if (left <= 0) return timeUp();
      sleep(Math.min(intervalSec * 1000, left));
      continue;
    }
    failingSince = null;
    failedEarlierMs = 0;
    if (Object.hasOwn(kase, 'read_failing_ms')) {
      delete kase.read_failing_ms;
      saveState(statePath, state);
    }
    if (finished && runs.length > 0) {
      kase.run_ids = runs.map((r) => r.databaseId);
      kase.run_id = kase.run_ids[0] ?? null;
      kase.state = 'completed';
      delete kase.no_run;
      saveState(statePath, state);
      return { code: EXIT.OK, pr: canary.pr, case: kase.id, sha: kase.sha, runs };
    }
    if (runs.length === 0) {
      const cause = noRunCause(gh, state.repo, canary, kase, readMs);
      if (cause) return noRun(cause);
      if (clock() >= noRunDeadline) return noRun(`no run within ${NO_RUN_TIMEOUT_SEC} s of the first wait`);
    }
    timeUp = () => {
      kase.state = 'running';
      saveState(statePath, state);
      return { code: EXIT.PRECONDITION, pr: canary.pr, case: kase.id, sha: kase.sha, runs };
    };
    const left = deadline - clock();
    if (left <= 0) return timeUp();
    sleep(Math.min(intervalSec * 1000, left));
  }
}

function parseJson(text, fallback) {
  try { return JSON.parse(text); } catch { return fallback; }
}

// The jobs (with steps) of each run, from `gh run view --json jobs`, by run id.
function jobsByRun(gh, repo, runs, readMs = () => undefined) {
  const byRun = new Map();
  for (const r of runs) {
    const v = gh.cli(['run', 'view', String(r.databaseId), '--repo', repo, '--json', 'jobs'], { timeoutMs: readMs() });
    if (v.code !== 0) throw new Error(`gh run view ${r.databaseId} failed: ${v.stderr.trim()}`);
    const data = parseJson(v.stdout, null);
    if (!data || !Array.isArray(data.jobs)) throw new Error(`gh run view ${r.databaseId} returned no jobs list`);
    byRun.set(r.databaseId, data.jobs);
  }
  return byRun;
}

// The runs that are evidence for a case: the newest run of each workflow, and no other
// (references/general.md, "Title and body edits"); run ids grow with time. Each pull_request
// event of the Canary PR, a title or body edit included, starts a full run on the same head and
// cancels the running one, whose ci-ok still reports a failure. An older run is no evidence:
// neither a cancelled one, nor one that failed (a startup_failure) before a later run passed.
// When the newest run of a workflow is cancelled, it is the only evidence of that workflow: an
// older run that passed does not stand in for it.
export function caseRuns(runs) {
  const newest = new Map();
  for (const r of runs) {
    if (!newest.has(r.workflowName) || r.databaseId > newest.get(r.workflowName).databaseId) newest.set(r.workflowName, r);
  }
  return runs.filter((r) => newest.get(r.workflowName) === r);
}

// The gh pr checks bucket of a job conclusion from `gh run view`.
function bucketOf(conclusion) {
  if (conclusion === 'success' || conclusion === 'neutral') return 'pass';
  if (conclusion === 'skipped') return 'skipping';
  if (conclusion === 'cancelled') return 'cancel';
  return conclusion ? 'fail' : 'pending';
}

// The run id in a check link (.../actions/runs/<id>/job/<id>), or null.
function runIdOfLink(link) {
  const m = /\/actions\/runs\/(\d+)\//.exec(String(link ?? ''));
  return m ? Number(m[1]) : null;
}

export function assertCase({ gh, statePath, caseId, pr, checks: given }) {
  if (!caseId || !pr) throw new UsageError('assert needs --case and --pr');
  const state = loadState(statePath);
  const canary = selectCanary(state, pr);
  const checks = given || canary.checks || NO_CHECKS;
  const built = buildCase(caseId, caseOptions(canary, checks, canary.tests ?? null));
  if (built.notRun) {
    return { code: EXIT.OK, pr: Number(pr), case: caseId, not_run: true, reason: built.notRun, ok: null, results: [], problems: [] };
  }
  const kase = canary.cases.filter((c) => c.id === caseId).at(-1);
  if (!kase) throw new PreconditionError(`case ${caseId} was not started on PR #${pr}`);
  const v = gh.cli(['pr', 'view', String(pr), '--repo', state.repo, '--json', 'headRefOid,headRefName,state']);
  if (v.code !== 0) throw new Error(`gh pr view failed: ${v.stderr.trim()}`);
  const view = JSON.parse(v.stdout);
  if (view.headRefOid !== kase.sha) {
    throw new PreconditionError(`PR #${pr} head is ${view.headRefOid}, not the case head ${kase.sha}`);
  }
  const allRuns = listRuns(gh, state.repo, kase.sha).filter((r) => r.event === 'pull_request');
  if (allRuns.some((r) => r.status !== 'completed')) throw new PreconditionError('a run still runs: call wait first');
  const runs = caseRuns(allRuns);
  const byRun = jobsByRun(gh, state.repo, runs);
  // The runs that are no evidence: every run of a workflow but its newest.
  const ignoredRuns = new Set(allRuns.filter((r) => !runs.includes(r)).map((r) => r.databaseId));
  const problems = [];
  if (runs.length === 0) problems.push(`no pull_request run for ${kase.sha}`);
  for (const r of runs) {
    // A startup_failure run has no jobs and no PR checks, so only the run list shows it.
    if (r.conclusion === 'startup_failure') problems.push(`run ${r.databaseId} (${r.workflowName}) ended in startup_failure`);
  }
  // gh pr checks exits 1 when a check failed and 8 when one is pending; the JSON is still valid.
  const c = gh.cli(['pr', 'checks', String(pr), '--repo', state.repo, '--json', 'name,bucket,state,workflow,link']);
  const list0 = parseJson(c.stdout, null);
  if (!Array.isArray(list0)) {
    if (!/no checks reported/i.test(c.stderr)) throw new Error(`gh pr checks failed: ${c.stderr.trim()}`);
  }
  const list = Array.isArray(list0) ? list0 : [];
  const ciWorkflow = list.find((x) => x.name === 'ci-ok')?.workflow;
  // The jobs of the case runs, newest run first (gh run list order).
  const jobs = runs.filter((r) => ciWorkflow === undefined || r.workflowName === ciWorkflow)
    .flatMap((r) => byRun.get(r.databaseId) || []);
  const actual = {};
  for (const x of list) {
    if (ciWorkflow !== undefined && x.workflow !== ciWorkflow) continue;
    // A check of a run that is no evidence (a replaced cancelled run's ci-ok fails) does not
    // decide: take the job's result from the case run instead.
    if (ignoredRuns.has(runIdOfLink(x.link))) {
      const job = jobs.find((j) => j.name === x.name);
      if (job) actual[x.name] = bucketOf(job.conclusion);
      continue;
    }
    actual[x.name] = x.bucket;
  }
  if (Object.values(actual).includes('pending')) throw new PreconditionError('a check is pending: call wait first');
  const cmp = compareBuckets(built, actual);
  // A red job alone proves nothing: the planted fault must be the step that failed (an
  // install failure also turns the job red).
  if (built.expectSteps.length > 0 && runs.length > 0) {
    problems.push(...compareSteps(built, jobs));
  }
  const ok = cmp.ok && problems.length === 0;
  kase.state = ok ? 'asserted' : 'assert-failed';
  kase.assert = { ok, results: cmp.results, problems };
  saveState(statePath, state);
  return { code: ok ? EXIT.OK : EXIT.FAIL, pr: Number(pr), case: caseId, sha: kase.sha, ok,
    results: cmp.results, problems, run_ids: runs.map((r) => r.databaseId) };
}

function encodeBranch(branch) {
  return branch.split('/').map(encodeURIComponent).join('/');
}

function refPath(repo, branch) {
  return `/repos/${repo}/git/refs/heads/${encodeBranch(branch)}`;
}

// GET on the singular `git/ref` endpoint matches the exact ref only (the plural one also
// answers a prefix with a list).
function refReadPath(repo, branch) {
  return `/repos/${repo}/git/ref/heads/${encodeBranch(branch)}`;
}

function cleanupOne(gh, repo, n, shas) {
  const v = gh.cli(['pr', 'view', String(n), '--repo', repo, '--json', 'number,state,headRefName,isCrossRepository']);
  if (v.code !== 0) return { pr: n, ok: false, error: `gh pr view failed: ${v.stderr.trim()}` };
  const view = JSON.parse(v.stdout);
  // The branch name comes from GitHub, never from the caller.
  if (!isCanaryBranch(view.headRefName) || view.isCrossRepository) {
    return { pr: n, ok: false, refused: true,
      error: `refused: PR #${n} head ${view.headRefName} is not a canary branch in ${repo}` };
  }
  // Check the live branch before any close or delete, on both paths. A later session can reuse
  // the branch name after this PR closed; closing with --delete-branch would then remove its work.
  const live = gh.api('GET', refReadPath(repo, view.headRefName), { allow: [404] });
  const liveHead = live.data?.object?.sha;
  if (live.status !== 404 && !shas.has(liveHead)) {
    return { pr: n, ok: false, refused: true,
      error: `refused: ${view.headRefName} head ${liveHead} is not a commit the state file records for PR #${n}` };
  }
  const steps = [];
  if (view.state === 'OPEN') {
    const r = gh.cli(['pr', 'close', String(n), '--repo', repo, '--delete-branch']);
    if (r.code !== 0) return { pr: n, ok: false, error: `gh pr close failed: ${r.stderr.trim()}` };
    steps.push('closed');
  } else {
    steps.push(`already ${view.state.toLowerCase()}`);
  }
  // 404 or 422: the branch is already gone. That keeps cleanup idempotent.
  const d = gh.api('DELETE', refPath(repo, view.headRefName), { allow: [404, 422] });
  steps.push(d.status === 204 ? 'branch deleted' : 'branch already gone');
  const cache = gh.cli(['cache', 'delete', '--all', '--ref', `refs/pull/${n}/merge`, '--repo', repo, '--succeed-on-no-caches']);
  if (cache.code !== 0) return { pr: n, ok: false, steps, error: `gh cache delete failed: ${cache.stderr.trim()}` };
  steps.push('merge-ref caches deleted');
  return { pr: n, ok: true, branch: view.headRefName, state: view.state, steps };
}

// A journaled canary with no PR (gh pr create failed, or start stopped mid-push). Its branch
// is deleted only when its head is a commit this canary recorded.
function cleanupBranch(gh, repo, canary) {
  const branch = canary.branch;
  if (!isCanaryBranch(branch)) return { branch, ok: false, refused: true, error: `refused: ${branch} is not a canary branch` };
  const shas = new Set(canary.cases.map((k) => k.sha));
  const g = gh.api('GET', refReadPath(repo, branch), { allow: [404] });
  if (g.status === 404) return { branch, ok: true, steps: ['branch already gone'] };
  const head = g.data?.object?.sha;
  if (!shas.has(head)) {
    return { branch, ok: false, refused: true, error: `refused: ${branch} head ${head} is not a commit the state file records` };
  }
  const d = gh.api('DELETE', refPath(repo, branch), { allow: [404, 422] });
  return { branch, ok: true, steps: [d.status === 204 ? 'branch deleted' : 'branch already gone'] };
}

export function cleanup({ gh, statePath, repo, canary, all = false }) {
  if (!canary && !all) throw new UsageError('cleanup needs --canary N or --all');
  const state = loadState(statePath);
  const target = repo || state?.repo;
  if (!target) throw new UsageError('cleanup needs --repo when no state file exists');
  const mine = state?.repo === target ? state.canaries : [];
  const recorded = new Set(mine.flatMap((c) => c.cases.map((k) => k.sha)));
  const prs = new Set();
  const notAdopted = [];
  if (canary) prs.add(Number(canary));
  if (all) {
    for (const c of mine) if (c.pr) prs.add(c.pr);
    const r = gh.cli(['pr', 'list', '--repo', target, '--state', 'open', '--json', 'number,headRefName,headRefOid', '--limit', '100']);
    if (r.code !== 0) throw new Error(`gh pr list failed: ${r.stderr.trim()}`);
    for (const p of JSON.parse(r.stdout || '[]')) {
      if (!isCanaryBranch(p.headRefName) || prs.has(p.number)) continue;
      // Another run or a maintainer may hold a canary-named branch: adopt only our commits.
      if (recorded.has(p.headRefOid)) prs.add(p.number);
      else notAdopted.push({ pr: p.number, ok: true, steps: [`left open: head ${p.headRefOid} of ${p.headRefName} is not in the state file`] });
    }
  }
  // A PR's own canaries record its commits. An adopted PR (no PR number in the state) matched
  // the recorded heads above, so the set of all recorded commits applies to it.
  const shasOf = (n) => {
    const own = new Set(mine.filter((c) => c.pr === n).flatMap((c) => c.cases.map((k) => k.sha)));
    return own.size > 0 ? own : recorded;
  };
  const results = [...prs].sort((a, b) => a - b).map((n) => cleanupOne(gh, target, n, shasOf(n)));
  for (const r of results) {
    const c = mine.find((x) => x.pr === r.pr);
    if (c && r.ok) c.state = 'closed';
  }
  if (all) {
    for (const c of mine.filter((x) => !x.pr && x.state === 'open')) {
      const r = cleanupBranch(gh, target, c);
      if (r.ok) c.state = 'closed';
      results.push(r);
    }
  }
  results.push(...notAdopted);
  if (state && state.repo === target) saveState(statePath, state);
  const ok = results.every((r) => r.ok);
  return { code: ok ? EXIT.OK : EXIT.FAIL, repo: target, ok, results };
}

const BOOLEAN_FLAGS = new Set(['--json', '--all', '--owner-session', '--help']);
const COMMON_OPTIONS = ['--json', '--help', '--state'];
export const COMMAND_OPTIONS = {
  start: ['--repo', '--base', '--case', '--repo-dir', '--discovery', '--shape', '--layout', '--tests', '--crate',
    '--render-report', '--jobs', '--branch', '--remote', '--owner-session'],
  wait: ['--timeout', '--interval', '--pr'],
  assert: ['--case', '--pr', '--render-report'],
  cleanup: ['--canary', '--all', '--repo'],
};

export function parseArgs(argv) {
  const [command, ...rest] = argv;
  const known = new Set([...COMMON_OPTIONS, ...(COMMAND_OPTIONS[command] || [])]);
  const opts = {};
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (!a.startsWith('--')) throw new UsageError(`unexpected argument: ${a}`);
    if (COMMAND_OPTIONS[command] && !known.has(a)) throw new UsageError(`unknown option for ${command}: ${a}`);
    if (BOOLEAN_FLAGS.has(a)) { opts[a.slice(2)] = true; continue; }
    const v = rest[i + 1];
    if (v === undefined || v.startsWith('--')) throw new UsageError(`${a} needs a value`);
    opts[a.slice(2)] = v;
    i++;
  }
  return { command, opts };
}

function seconds(v, name, dflt) {
  if (v === undefined) return dflt;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new UsageError(`${name} needs a number of seconds`);
  return n;
}

const USAGE = fs.readFileSync(fileURLToPath(import.meta.url), 'utf8')
  .split('\n').filter((l) => l.startsWith('//   canary.mjs') || l.startsWith('//                      '))
  .map((l) => l.slice(3)).join('\n');

function startOptions(opts) {
  let { shape, layout } = opts;
  let testRunner = opts.tests;
  if (testRunner !== undefined && !TEST_RUNNERS.includes(testRunner)) {
    throw new UsageError(`--tests must be ${TEST_RUNNERS.join(' or ')}`);
  }
  let crate;
  if (opts.crate !== undefined) {
    try { crate = checkCrateDir(opts.crate); } catch (e) { throw new UsageError(`--crate: ${e.message}`); }
  }
  let discovery = null;
  if (opts.discovery) {
    discovery = JSON.parse(fs.readFileSync(opts.discovery, 'utf8'));
    shape = shape || shapeFromDiscovery(discovery);
    layout = layout || discovery.layout;
    // render seeds Vitest when discovery found no runner; a Python repo always runs pytest, and
    // a Rust repo always runs nextest.
    if (testRunner === undefined && shape === 'typescript') testRunner = discovery.facts?.tests ?? 'vitest';
    if (testRunner === undefined && shape === 'python') testRunner = 'pytest';
  }
  if (shape === 'rust') {
    if (testRunner === undefined) testRunner = 'nextest';
    if (crate === undefined && discovery) crate = rustCaseCrate(discovery.facts?.rust);
  }
  if (layout && !Object.values(LAYOUTS).includes(layout)) throw new UsageError(`unknown layout: ${layout}`);
  return { shape, layout, testRunner, crate };
}

export function run(argv, { gh = makeGh(), env = process.env } = {}) {
  const { command, opts } = parseArgs(argv);
  if (!command || opts.help || command === '--help') return { code: EXIT.OK, usage: USAGE };
  const statePath = opts.state || defaultStatePath(env);
  const checks = opts['render-report'] ? readRenderReport(opts['render-report']) : undefined;
  if (command === 'start') {
    const { shape, layout, testRunner, crate } = startOptions(opts);
    const git = makeGit({ cwd: path.resolve(opts['repo-dir'] || '.'), env });
    return { code: EXIT.OK, ...startCase({
      gh, git, statePath, repo: opts.repo, base: opts.base, caseId: opts.case, shape, layout, testRunner, crate, checks,
      jobs: opts.jobs ? opts.jobs.split(',') : undefined, branch: opts.branch, remote: opts.remote,
      ownerSession: Boolean(opts['owner-session']),
    }) };
  }
  if (command === 'wait') {
    return waitCase({ gh, statePath, pr: opts.pr,
      timeoutSec: seconds(opts.timeout, '--timeout', DEFAULT_TIMEOUT_SEC),
      intervalSec: seconds(opts.interval, '--interval', 15) });
  }
  if (command === 'assert') return assertCase({ gh, statePath, caseId: opts.case, pr: opts.pr, checks });
  if (command === 'cleanup') {
    return cleanup({ gh, statePath, repo: opts.repo, canary: opts.canary, all: Boolean(opts.all) });
  }
  throw new UsageError(`unknown command: ${command}`);
}

function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes('--json');
  let result;
  try {
    result = run(argv);
  } catch (e) {
    const code = e instanceof UsageError ? EXIT.INCOMPLETE : e instanceof PreconditionError ? EXIT.PRECONDITION : EXIT.FAIL;
    result = { code, error: e.message };
    if (code === EXIT.INCOMPLETE) result.usage = USAGE;
  }
  if (json) process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  else if (result.usage && !result.error) process.stderr.write(result.usage + '\n');
  else process.stderr.write(prose(result) + '\n');
  process.exitCode = result.code;
}

function prose(r) {
  if (r.error) return `canary: ${r.error}`;
  const lines = [];
  if (r.not_run) {
    lines.push(`case ${r.case}: not run (unproven): ${r.reason}`);
  } else if (r.no_run) {
    lines.push(`case ${r.case}: no pull_request run started: ${r.no_run}`);
  } else if (r.read_error) {
    lines.push(r.code === EXIT.PRECONDITION
      ? `case ${r.case}: cannot read the runs (${r.read_error}); call wait again`
      : `case ${r.case}: cannot read the runs: ${r.read_error}`);
  } else if (r.results && r.case) {
    lines.push(`case ${r.case} on PR #${r.pr}: ${r.ok ? 'as expected' : 'NOT as expected'}`);
    for (const x of r.results) lines.push(`  ${x.ok ? 'ok  ' : 'FAIL'} ${x.job}: expected ${x.expected}, got ${x.actual}`);
    for (const p of r.problems || []) lines.push(`  FAIL ${p}`);
  } else if (r.results) {
    for (const x of r.results) lines.push(`${x.ok ? 'ok  ' : 'FAIL'} ${x.pr ? `PR #${x.pr}` : x.branch}: ${x.error || x.steps.join(', ')}`);
  } else if (r.runs) {
    lines.push(r.code === EXIT.OK ? `case ${r.case}: every run finished` : `case ${r.case}: a run still runs; call wait again`);
  } else if (r.sha) {
    lines.push(`case ${r.case} pushed as ${r.sha} on ${r.branch}, PR #${r.pr}`);
  }
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main();
