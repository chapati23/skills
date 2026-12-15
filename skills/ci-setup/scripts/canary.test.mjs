import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JOBS, LAYOUTS } from './lib/constants.mjs';
import { GhError, makeGh } from './lib/gh.mjs';
import { buildCase, caseIds, caseIdsFor, checkCrateDir, compareBuckets, compareSteps, OUT_OF_SLICE, rustCaseCrate } from './lib/canary-cases.mjs';
import {
  assertCase, caseRuns, checksFromRenderReport, cleanup, CANARY_TITLE, BODY_FILE, DEFAULT_TIMEOUT_SEC, makeGit, NO_RUN_TIMEOUT_SEC,
  PreconditionError, READ_FAILURE_LIMIT_SEC, saveState, loadState, startCase, waitCase,
} from './canary.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.join(HERE, 'canary.mjs');
const REPO = 'o/r';

function tmp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'canary-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Fake gh for CLI tests. Rules match on an argument prefix; `seq` answers in turn and then
// repeats its last answer. Every call is logged as one JSON line.
const FAKE_GH = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_GH_LOG, JSON.stringify(args) + '\\n');
const { rules } = JSON.parse(fs.readFileSync(process.env.FAKE_GH_SCENARIO, 'utf8'));
const i = rules.findIndex((r) => r.match.every((m, k) => args[k] === m));
if (i === -1) { process.stderr.write('fake gh: no rule for ' + args.join(' ')); process.exit(97); }
const rule = rules[i];
let resp = rule;
if (rule.seq) {
  const counter = process.env.FAKE_GH_SCENARIO + '.n' + i;
  const n = fs.existsSync(counter) ? Number(fs.readFileSync(counter, 'utf8')) : 0;
  fs.writeFileSync(counter, String(n + 1));
  resp = rule.seq[Math.min(n, rule.seq.length - 1)];
}
process.stdout.write(resp.stdout || '');
process.stderr.write(resp.stderr || '');
process.exit(resp.code || 0);
`;

function fakeGhSetup(dir, rules) {
  const bin = path.join(dir, 'fake-gh.cjs');
  fs.writeFileSync(bin, FAKE_GH.replace('#!/usr/bin/env node', '#!' + process.execPath));
  fs.chmodSync(bin, 0o755);
  const scenario = path.join(dir, 'scenario.json');
  const log = path.join(dir, 'gh.log');
  fs.writeFileSync(log, '');
  const setRules = (r) => {
    for (const f of fs.readdirSync(dir)) if (f.startsWith('scenario.json.n')) fs.rmSync(path.join(dir, f));
    fs.writeFileSync(scenario, JSON.stringify({ rules: r }));
  };
  setRules(rules);
  const calls = () => fs.readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
  return { env: { CI_SETUP_GH: bin, FAKE_GH_SCENARIO: scenario, FAKE_GH_LOG: log }, setRules, calls };
}

function gitEnv(dir) {
  return {
    ...process.env, HOME: dir, TMPDIR: dir, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid',
    GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid',
  };
}

function git(env, cwd, args) {
  const r = spawnSync('git', args, { cwd, env, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
}

// A bare origin and a clone whose main branch has README and ci.yml. A pre-push hook copies
// the state file, so a test can see what the state held when the push started.
function makeRepos(dir) {
  const env = gitEnv(dir);
  const origin = path.join(dir, 'origin.git');
  const work = path.join(dir, 'work');
  git(env, dir, ['init', '-q', '--bare', '-b', 'main', origin]);
  git(env, dir, ['init', '-q', '-b', 'main', work]);
  fs.writeFileSync(path.join(work, 'README.md'), '# r\n');
  fs.mkdirSync(path.join(work, '.github/workflows'), { recursive: true });
  fs.writeFileSync(path.join(work, '.github/workflows/ci.yml'), 'name: CI\n');
  git(env, work, ['add', '.']);
  git(env, work, ['commit', '-q', '-m', 'init']);
  git(env, work, ['remote', 'add', 'origin', origin]);
  git(env, work, ['push', '-q', 'origin', 'main']);
  const hook = path.join(work, '.git/hooks/pre-push');
  fs.writeFileSync(hook, '#!/bin/sh\ncp "$CANARY_STATE_FOR_HOOK" "$CANARY_HOOK_MARK"\n');
  fs.chmodSync(hook, 0o755);
  return { env, origin, work };
}

function cli(args, env) {
  const r = spawnSync(process.execPath, [CLI, ...args, '--json'], { env, encoding: 'utf8' });
  let out = null;
  try { out = JSON.parse(r.stdout); } catch { /* keep null */ }
  return { code: r.status, out, stderr: r.stderr };
}

// A render report as render.mjs writes it; only the `jobs` keys that canary.mjs reads.
function renderReport(dir, { forced = [], unproven = [], shape = 'typescript', layout = LAYOUTS.PUBLIC } = {}) {
  const flagOf = { test: 'code', e2e: 'e2e', workflows: 'workflows' };
  const list = JOBS[shape][layout].map((id) => ({ id, flag: flagOf[id] ?? null }));
  const file = path.join(dir, `render-report-${forced.join('-') || 'none'}-${unproven.join('-')}.json`);
  fs.writeFileSync(file, JSON.stringify({ schema: 1, jobs: { layout, shape, list, unproven, forced_off_flags: forced } }));
  return file;
}

const included = (status, body = '') => ({ stdout: `HTTP/2.0 ${status} X\n\n${body}` });
const runsJson = (sha, status, conclusion = null) => ({
  stdout: JSON.stringify([{ databaseId: 501, status, conclusion, event: 'pull_request', workflowName: 'CI', headSha: sha }]),
});

test('start writes the state before the first push, pushes, and opens the PR', (t) => {
  const dir = tmp(t);
  const { env, origin, work } = makeRepos(dir);
  const fake = fakeGhSetup(dir, [
    { match: ['pr', 'create'], stdout: 'https://github.com/o/r/pull/7\n' },
    { match: ['pr', 'view'], stdout: '{"mergeable":"MERGEABLE","mergeStateStatus":"CLEAN"}' },
  ]);
  const state = path.join(dir, 'state', 'canary.json');
  const mark = path.join(dir, 'hook-saw-state.json');
  const e = { ...env, ...fake.env, CANARY_STATE_FOR_HOOK: state, CANARY_HOOK_MARK: mark };
  const base = ['start', '--repo', REPO, '--base', 'main', '--state', state, '--repo-dir', work,
    '--shape', 'typescript', '--layout', LAYOUTS.PUBLIC];

  const noReport = cli([...base, '--case', 'a'], e);
  assert.equal(noReport.code, 2, 'the first case needs the render report');
  assert.match(noReport.out.error, /--render-report/);
  base.push('--render-report', renderReport(dir));

  const r = cli([...base, '--case', 'a'], e);
  assert.equal(r.code, 0, r.stderr + JSON.stringify(r.out));
  assert.equal(r.out.pr, 7);
  const sha = r.out.sha;
  assert.match(sha, /^[0-9a-f]{40}$/);

  const seen = JSON.parse(fs.readFileSync(mark, 'utf8'));
  assert.equal(seen.canaries[0].branch, 'ci-setup/canary');
  assert.equal(seen.canaries[0].cases[0].sha, sha);
  assert.equal(seen.canaries[0].cases[0].state, 'pushing');

  assert.equal(git(env, dir, ['--git-dir', origin, 'rev-parse', 'refs/heads/ci-setup/canary']), sha);
  assert.equal(git(env, dir, ['--git-dir', origin, 'show', `${sha}:src/ci-setup-canary.ts`]), 'export const ciSetupCanary = true;');
  assert.equal(git(env, work, ['status', '--porcelain']), '', 'the caller checkout stays unchanged');

  const saved = loadState(state);
  assert.equal(saved.canaries[0].pr, 7);
  assert.equal(saved.canaries[0].cases[0].state, 'pushed');
  const create = fake.calls().find((c) => c[0] === 'pr' && c[1] === 'create');
  assert.equal(create[create.indexOf('--title') + 1], CANARY_TITLE);
  assert.equal(create[create.indexOf('--body-file') + 1], BODY_FILE);
  assert.equal(create[create.indexOf('--head') + 1], 'ci-setup/canary');

  // The next case waits for the run of the last one.
  const early = cli([...base, '--case', 'e'], e);
  assert.equal(early.code, 3);
  assert.match(early.out.error, /run wait/);

  const noJobs = { match: ['run', 'view'], stdout: JSON.stringify({ jobs: [] }) };
  fake.setRules([{ match: ['run', 'list'], ...runsJson(sha, 'completed', 'success') }, noJobs]);
  const w = cli(['wait', '--state', state, '--timeout', '0'], e);
  assert.equal(w.code, 0, JSON.stringify(w.out));
  assert.equal(loadState(state).canaries[0].cases[0].run_id, 501);

  const r2 = cli([...base, '--case', 'e'], e);
  assert.equal(r2.code, 0, JSON.stringify(r2.out));
  assert.equal(r2.out.pr, 7);
  const sha2 = r2.out.sha;
  assert.equal(git(env, dir, ['--git-dir', origin, 'rev-parse', `${sha2}^`]), sha);
  const files = git(env, dir, ['--git-dir', origin, 'ls-tree', '-r', '--name-only', sha2]).split('\n');
  assert.ok(files.includes('docs/ci-setup-canary.md'));
  assert.ok(!files.includes('src/ci-setup-canary.ts'), 'the earlier fault is reverted');
  assert.equal(fake.calls().filter((c) => c[0] === 'pr' && c[1] === 'create').length, 1);

  // Case f is owner-only, then appends a line to ci.yml.
  fake.setRules([{ match: ['run', 'list'], ...runsJson(sha2, 'completed', 'success') }, noJobs]);
  assert.equal(cli(['wait', '--state', state, '--timeout', '0'], e).code, 0);
  const noOwner = cli([...base, '--case', 'f'], e);
  assert.equal(noOwner.code, 3);
  assert.match(noOwner.out.error, /owner session/);
  const r3 = cli([...base, '--case', 'f', '--owner-session'], e);
  assert.equal(r3.code, 0, JSON.stringify(r3.out));
  assert.equal(git(env, dir, ['--git-dir', origin, 'show', `${r3.out.sha}:.github/workflows/ci.yml`]),
    'name: CI\n# ci-setup canary: workflow touch');
  const files3 = git(env, dir, ['--git-dir', origin, 'ls-tree', '-r', '--name-only', r3.out.sha]).split('\n');
  assert.ok(!files3.includes('docs/ci-setup-canary.md'));
});

test('start retries after a failed push and after a failed gh pr create', (t) => {
  const dir = tmp(t);
  const { env, origin, work } = makeRepos(dir);
  // The pre-push hook fails while FAIL_PUSH is set.
  fs.writeFileSync(path.join(work, '.git/hooks/pre-push'), '#!/bin/sh\n[ -z "$FAIL_PUSH" ]\n');
  const fake = fakeGhSetup(dir, [{ match: ['pr', 'create'], code: 1, stderr: 'a pull request already exists' }]);
  const state = path.join(dir, 'state', 'canary.json');
  const base = ['start', '--repo', REPO, '--base', 'main', '--state', state, '--repo-dir', work,
    '--shape', 'typescript', '--layout', LAYOUTS.PUBLIC, '--render-report', renderReport(dir)];
  const e = { ...env, ...fake.env };

  const failedPush = cli([...base, '--case', 'a'], { ...e, FAIL_PUSH: '1' });
  assert.equal(failedPush.code, 1, failedPush.stderr);
  assert.deepEqual(loadState(state).canaries, [], 'the failed case and its empty canary are gone');

  const failedPr = cli([...base, '--case', 'a'], e);
  assert.equal(failedPr.code, 1);
  assert.match(failedPr.out.error, /gh pr create failed.*start --case a again/);
  const pushed = loadState(state).canaries[0];
  assert.equal(pushed.pr, null);
  assert.equal(pushed.cases.at(-1).state, 'pushed');
  const sha = pushed.cases.at(-1).sha;
  assert.equal(git(env, dir, ['--git-dir', origin, 'rev-parse', 'refs/heads/ci-setup/canary']), sha);

  const other = cli([...base, '--case', 'e'], e);
  assert.equal(other.code, 3);
  assert.match(other.out.error, /run start --case a again/);

  fake.setRules([
    { match: ['pr', 'create'], stdout: 'https://github.com/o/r/pull/7\n' },
    { match: ['pr', 'view'], stdout: '{"mergeable":"MERGEABLE","mergeStateStatus":"CLEAN"}' },
  ]);
  const retry = cli([...base, '--case', 'a'], e);
  assert.equal(retry.code, 0, retry.stderr + JSON.stringify(retry.out));
  assert.equal(retry.out.pr, 7);
  assert.equal(retry.out.sha, sha, 'the retry opens the PR for the pushed head, with no new push');
  assert.equal(git(env, dir, ['--git-dir', origin, 'rev-parse', 'refs/heads/ci-setup/canary']), sha);
  const saved = loadState(state).canaries;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].pr, 7);
  assert.equal(saved[0].cases.length, 1);
});

test('start drops a push-failed case from an older state file', (t) => {
  const dir = tmp(t);
  const { env, work } = makeRepos(dir);
  fs.writeFileSync(path.join(work, '.git/hooks/pre-push'), '#!/bin/sh\nexit 0\n');
  const fake = fakeGhSetup(dir, [
    { match: ['pr', 'create'], stdout: 'https://github.com/o/r/pull/8\n' },
    { match: ['pr', 'view'], stdout: '{}' },
  ]);
  const state = path.join(dir, 'state', 'canary.json');
  saveState(state, { schema: 1, repo: REPO, base: 'main', canaries: [{ pr: null, branch: 'ci-setup/canary', base_sha: null,
    shape: 'typescript', layout: LAYOUTS.PUBLIC, jobs: JOBS.typescript[LAYOUTS.PUBLIC], state: 'open',
    cases: [{ id: 'a', sha: 'c'.repeat(40), run_id: null, run_ids: [], paths: [], state: 'push-failed' }] }] });
  const r = cli(['start', '--repo', REPO, '--base', 'main', '--state', state, '--repo-dir', work, '--case', 'a',
    '--render-report', renderReport(dir)], { ...env, ...fake.env });
  assert.equal(r.code, 0, r.stderr + JSON.stringify(r.out));
  assert.equal(r.out.pr, 8);
  assert.equal(loadState(state).canaries[0].cases.length, 1);
});

test('start recovers a case that a stopped start left in the pushing state', (t) => {
  const dir = tmp(t);
  const { env, origin, work } = makeRepos(dir);
  fs.writeFileSync(path.join(work, '.git/hooks/pre-push'), '#!/bin/sh\nexit 0\n');
  const fake = fakeGhSetup(dir, [{ match: ['pr', 'create'], code: 1, stderr: 'HTTP 502' }]);
  const state = path.join(dir, 'state', 'canary.json');
  const base = ['start', '--repo', REPO, '--base', 'main', '--state', state, '--repo-dir', work,
    '--shape', 'typescript', '--layout', LAYOUTS.PUBLIC, '--render-report', renderReport(dir), '--case', 'a'];
  const e = { ...env, ...fake.env };
  assert.equal(cli(base, e).code, 1);
  const pushedSha = loadState(state).canaries[0].cases[0].sha;

  // The push reached the remote, then the process stopped before it saved `pushed`.
  const s = loadState(state);
  s.canaries[0].cases[0].state = 'pushing';
  saveState(state, s);
  fake.setRules([
    { match: ['pr', 'create'], stdout: 'https://github.com/o/r/pull/7\n' },
    { match: ['pr', 'view'], stdout: '{}' },
  ]);
  const r = cli(base, e);
  assert.equal(r.code, 0, r.stderr + JSON.stringify(r.out));
  assert.equal(r.out.sha, pushedSha, 'the PR opens for the pushed head');
  assert.equal(loadState(state).canaries[0].cases[0].state, 'pushed');

  // The push never reached the remote: the case is dropped and pushed again.
  const s2 = loadState(state);
  s2.canaries[0].pr = null;
  s2.canaries[0].cases[0] = { ...s2.canaries[0].cases[0], sha: 'c'.repeat(40), state: 'pushing' };
  saveState(state, s2);
  git(env, dir, ['--git-dir', origin, 'update-ref', '-d', 'refs/heads/ci-setup/canary']);
  const r2 = cli(base, e);
  assert.equal(r2.code, 0, r2.stderr + JSON.stringify(r2.out));
  const after = loadState(state).canaries;
  assert.equal(after.length, 1);
  assert.equal(after[0].cases.length, 1);
  assert.equal(after[0].cases[0].state, 'pushed');
  assert.equal(git(env, dir, ['--git-dir', origin, 'rev-parse', 'refs/heads/ci-setup/canary']), r2.out.sha);
});

test('start records a push that timed out after it updated the remote, and opens the PR', (t) => {
  const dir = tmp(t);
  const { env, origin, work } = makeRepos(dir);
  fs.writeFileSync(path.join(work, '.git/hooks/pre-push'), '#!/bin/sh\nexit 0\n');
  // Fake git: runs the real git, then hangs after a successful push until makeGit kills it.
  const bin = path.join(dir, 'fake-git.cjs');
  fs.writeFileSync(bin, `#!${process.execPath}
const { spawnSync } = require('node:child_process');
const args = process.argv.slice(2);
const r = spawnSync('git', args, { stdio: 'inherit' });
if (args[0] === 'push' && r.status === 0) setTimeout(() => process.exit(0), 60000);
else process.exit(r.status ?? 1);
`);
  fs.chmodSync(bin, 0o755);
  const gitRun = makeGit({ cwd: work, env, bin, timeoutMs: 3000 });
  const calls = [];
  const gh = makeGh({ run: (args) => {
    calls.push(args);
    const s = args.slice(0, 2).join(' ');
    if (s === 'pr create') return { status: 0, stdout: 'https://github.com/o/r/pull/7\n', stderr: '' };
    if (s === 'pr view') return { status: 0, stdout: '{}', stderr: '' };
    throw new Error('unexpected ' + args.join(' '));
  } });
  const statePath = path.join(dir, 'state', 'canary.json');
  const checks = checksFromRenderReport(JSON.parse(fs.readFileSync(renderReport(dir), 'utf8')));
  const opts = { gh, statePath, repo: REPO, base: 'main', caseId: 'a', shape: 'typescript', layout: LAYOUTS.PUBLIC,
    testRunner: 'vitest', checks };
  const r = startCase({ ...opts, git: gitRun });
  assert.equal(r.pr, 7);
  assert.equal(git(env, dir, ['--git-dir', origin, 'rev-parse', 'refs/heads/ci-setup/canary']), r.sha);
  const kase = loadState(statePath).canaries[0].cases[0];
  assert.equal(kase.sha, r.sha);
  assert.equal(kase.state, 'pushed');
  assert.equal(calls.filter((c) => c[1] === 'create').length, 1);

  // A failed push whose remote ref cannot be read keeps the case `pushing` for the next start.
  const statePath2 = path.join(dir, 'state', 'canary-2.json');
  const real = makeGit({ cwd: work, env });
  const broken = (args, o) => {
    if (args[0] === 'push' || args[0] === 'ls-remote') throw new Error(`git ${args[0]} timed out after 3000 ms`);
    return real(args, o);
  };
  assert.throws(() => startCase({ ...opts, statePath: statePath2, branch: 'ci-setup/canary-2', git: broken }),
    /could not be read.*stays pushing/);
  assert.equal(loadState(statePath2).canaries[0].cases[0].state, 'pushing');
});

test('the git runner sets GIT_TERMINAL_PROMPT=0 and stops at its deadline', (t) => {
  const dir = tmp(t);
  const bin = path.join(dir, 'fake-git.cjs');
  fs.writeFileSync(bin, `#!${process.execPath}\nif (process.argv[2] === 'sleep') setTimeout(() => {}, 10000);\nelse process.stdout.write(String(process.env.GIT_TERMINAL_PROMPT));\n`);
  fs.chmodSync(bin, 0o755);
  const g = makeGit({ cwd: dir, env: { PATH: process.env.PATH }, bin, timeoutMs: 300 });
  assert.equal(g(['env']), '0');
  const t0 = Date.now();
  assert.throws(() => g(['sleep']), /timed out after 300 ms/);
  assert.ok(Date.now() - t0 < 5000);
});

test('the CLI rejects an unknown option with a usage error', (t) => {
  const dir = tmp(t);
  const fake = fakeGhSetup(dir, []);
  for (const args of [['wait', '--prr', '7'], ['cleanup', '--all', '--yes'], ['assert', '--case', 'a', '--pr', '7', '--branch', 'x']]) {
    const r = cli([...args, '--state', path.join(dir, 's.json')], { ...gitEnv(dir), ...fake.env });
    assert.equal(r.code, 2, args.join(' '));
    assert.match(r.out.error, /unknown option/);
  }
  assert.equal(fake.calls().length, 0);
});

test('start skips the code cases b and d while code is forced off and expects forced-off jobs to skip', (t) => {
  const dir = tmp(t);
  const { env, origin, work } = makeRepos(dir);
  fs.writeFileSync(path.join(work, '.git/hooks/pre-push'), '#!/bin/sh\nexit 0\n');
  const fake = fakeGhSetup(dir, [
    { match: ['pr', 'create'], stdout: 'https://github.com/o/r/pull/7\n' },
    { match: ['pr', 'view'], stdout: '{}' },
  ]);
  const state = path.join(dir, 'state', 'canary.json');
  const base = ['start', '--repo', REPO, '--base', 'main', '--state', state, '--repo-dir', work,
    '--shape', 'typescript', '--layout', LAYOUTS.PUBLIC, '--tests', 'vitest',
    '--render-report', renderReport(dir, { forced: ['code', 'deps', 'e2e'], unproven: ['test', 'e2e'] })];
  const e = { ...env, ...fake.env };
  for (const id of ['b', 'd']) {
    const r = cli([...base, '--case', id, '--owner-session'], e);
    assert.equal(r.code, 0, JSON.stringify(r.out));
    assert.equal(r.out.not_run, true);
    assert.match(r.out.reason, /code flag off/);
  }
  assert.equal(fake.calls().length, 0, 'a case that is not run pushes nothing and opens no PR');
  assert.equal(spawnSync('git', ['--git-dir', origin, 'rev-parse', '--verify', '-q', 'refs/heads/ci-setup/canary'], { env }).status, 1);
  const a = cli([...base, '--case', 'a'], e);
  assert.equal(a.code, 0, JSON.stringify(a.out));
  assert.equal(a.out.expect.test, 'skipping');
  assert.equal(a.out.expect.e2e, 'skipping');
  assert.deepEqual(loadState(state).canaries[0].checks.forced_off_flags, ['code', 'deps', 'e2e']);
});

test('start plants a Jest-globals test for a Jest repo found by discovery', (t) => {
  const dir = tmp(t);
  const { env, origin, work } = makeRepos(dir);
  fs.writeFileSync(path.join(work, '.git/hooks/pre-push'), '#!/bin/sh\nexit 0\n');
  const fake = fakeGhSetup(dir, [
    { match: ['pr', 'create'], stdout: 'https://github.com/o/r/pull/7\n' },
    { match: ['pr', 'view'], stdout: '{}' },
  ]);
  const discovery = path.join(dir, 'discovery.json');
  fs.writeFileSync(discovery, JSON.stringify({ shape: 'typescript', layout: LAYOUTS.PUBLIC, facts: { tests: 'jest' } }));
  const r = cli(['start', '--repo', REPO, '--base', 'main', '--state', path.join(dir, 's.json'), '--repo-dir', work,
    '--discovery', discovery, '--render-report', renderReport(dir), '--case', 'd'], { ...env, ...fake.env });
  assert.equal(r.code, 0, r.stderr + JSON.stringify(r.out));
  const text = git(env, dir, ['--git-dir', origin, 'show', `${r.out.sha}:src/ci-setup-canary.test.ts`]);
  assert.ok(!text.includes('vitest'), text);
  assert.match(text, /^test\("ci-setup canary fails on purpose"/);
});

test('start plants a pytest test for a Python repo found by discovery, with no --tests', (t) => {
  const dir = tmp(t);
  const { env, origin, work } = makeRepos(dir);
  fs.writeFileSync(path.join(work, '.git/hooks/pre-push'), '#!/bin/sh\nexit 0\n');
  const fake = fakeGhSetup(dir, [
    { match: ['pr', 'create'], stdout: 'https://github.com/o/r/pull/7\n' },
    { match: ['pr', 'view'], stdout: '{}' },
  ]);
  const discovery = path.join(dir, 'discovery.json');
  fs.writeFileSync(discovery, JSON.stringify({ shape: 'empty', declared_stack: ['python'], layout: LAYOUTS.PUBLIC, facts: { tests: 'pytest' } }));
  const r = cli(['start', '--repo', REPO, '--base', 'main', '--state', path.join(dir, 's.json'), '--repo-dir', work,
    '--discovery', discovery, '--render-report', renderReport(dir, { shape: 'python' }), '--case', 'd'], { ...env, ...fake.env });
  assert.equal(r.code, 0, r.stderr + JSON.stringify(r.out));
  assert.equal(r.out.not_run ?? false, false, JSON.stringify(r.out));
  const text = git(env, dir, ['--git-dir', origin, 'show', `${r.out.sha}:tests/test_ci_setup_canary.py`]);
  assert.match(text, /^    pytest\.fail\("ci-setup canary: this test fails on purpose"\)$/m);
});

test('start plants the rust case files in the first crate with autotests on, found by discovery', (t) => {
  const dir = tmp(t);
  const { env, origin, work } = makeRepos(dir);
  fs.writeFileSync(path.join(work, '.git/hooks/pre-push'), '#!/bin/sh\nexit 0\n');
  const fake = fakeGhSetup(dir, [
    { match: ['pr', 'create'], stdout: 'https://github.com/o/r/pull/7\n' },
    { match: ['pr', 'view'], stdout: '{}' },
  ]);
  // A virtual workspace: the root has no package, and the first member turns autotests off.
  const members = [{ path: 'crates/gen', autotests: false }, { path: 'crates/core', autotests: true }];
  const discovery = path.join(dir, 'discovery.json');
  fs.writeFileSync(discovery, JSON.stringify({ shape: 'rust', layout: LAYOUTS.PUBLIC, facts: { tests: 'nextest', rust: { root_manifest: 'virtual', members } } }));
  const state = path.join(dir, 's.json');
  const report = renderReport(dir, { shape: 'rust' });
  const r = cli(['start', '--repo', REPO, '--base', 'main', '--state', state, '--repo-dir', work,
    '--discovery', discovery, '--render-report', report, '--case', 'd'], { ...env, ...fake.env });
  assert.equal(r.code, 0, r.stderr + JSON.stringify(r.out));
  assert.equal(r.out.not_run ?? false, false, JSON.stringify(r.out));
  const text = git(env, dir, ['--git-dir', origin, 'show', `${r.out.sha}:crates/core/tests/ci_setup_canary_fails.rs`]);
  assert.match(text, /^        Err\(String::from\("ci-setup canary: this test fails on purpose"\)\)$/m);
  const canary = loadState(state).canaries[0];
  assert.equal(canary.tests, 'nextest');
  assert.equal(canary.crate, 'crates/core');
  // The next case reads the crate from the state file.
  const e = cli(['start', '--repo', REPO, '--base', 'main', '--state', state, '--repo-dir', work, '--case', 'e'], { ...env, ...fake.env });
  assert.equal(e.code, 3, 'case d still waits for its runs');
  assert.match(e.out.error, /run wait/);

  // No member with autotests on: cargo would build no case file, so a, b and d are not run.
  const none = path.join(dir, 'none.json');
  fs.writeFileSync(none, JSON.stringify({ shape: 'rust', layout: LAYOUTS.PUBLIC, facts: { rust: { root_manifest: 'virtual', members: [members[0]] } } }));
  for (const id of ['a', 'b', 'd']) {
    const n = cli(['start', '--repo', REPO, '--base', 'main', '--state', path.join(dir, 'n.json'), '--repo-dir', work,
      '--discovery', none, '--render-report', report, '--case', id], { ...env, ...fake.env });
    assert.equal(n.code, 0, JSON.stringify(n.out));
    assert.equal(n.out.not_run, true);
    assert.match(n.out.reason, /autotests/);
  }
  // --shape rust without --discovery or --crate is a usage error; --crate rejects a path outside the repo.
  const bare = ['start', '--repo', REPO, '--base', 'main', '--state', path.join(dir, 'b.json'), '--repo-dir', work,
    '--shape', 'rust', '--layout', LAYOUTS.PUBLIC, '--render-report', report, '--case', 'a'];
  const u = cli(bare, { ...env, ...fake.env });
  assert.equal(u.code, 2);
  assert.match(u.out.error, /--discovery or --crate/);
  assert.equal(cli([...bare, '--crate', '../x'], { ...env, ...fake.env }).code, 2);
});

// Case a must not add the first counted test while the base branch's baseline has min_tests 0:
// test-baseline then fails although CI works. Above 0 (or with no baseline), case a keeps its test.
test('start plants rust case a without a test while the base baseline has min_tests 0', (t) => {
  const dir = tmp(t);
  const { env, origin, work } = makeRepos(dir);
  fs.writeFileSync(path.join(work, '.git/hooks/pre-push'), '#!/bin/sh\nexit 0\n');
  const fake = fakeGhSetup(dir, [
    { match: ['pr', 'create'], stdout: 'https://github.com/o/r/pull/7\n' },
    { match: ['pr', 'view'], stdout: '{}' },
  ]);
  const report = renderReport(dir, { shape: 'rust' });
  const plant = (branch, minTests) => {
    git(env, work, ['checkout', '-q', '-b', branch, 'main']);
    fs.mkdirSync(path.join(work, '.github/ci'), { recursive: true });
    fs.writeFileSync(path.join(work, '.github/ci/test-baseline.json'), JSON.stringify({ schema: 1, min_tests: minTests, max_skipped: 0 }));
    git(env, work, ['add', '.']);
    git(env, work, ['commit', '-q', '-m', 'baseline']);
    git(env, work, ['push', '-q', 'origin', branch]);
    const r = cli(['start', '--repo', REPO, '--base', branch, '--state', path.join(dir, `${branch}.json`), '--repo-dir', work,
      '--shape', 'rust', '--layout', LAYOUTS.PUBLIC, '--crate', '.', '--render-report', report, '--case', 'a',
      '--branch', `ci-setup/canary-${branch}`], { ...env, ...fake.env });
    assert.equal(r.code, 0, r.stderr + JSON.stringify(r.out));
    return git(env, dir, ['--git-dir', origin, 'show', `${r.out.sha}:tests/ci_setup_canary.rs`]);
  };
  const zero = plant('zero', 0);
  assert.doesNotMatch(zero, /#\[test\]/);
  assert.match(zero, /^\/\/! ci-setup canary: /);
  assert.match(plant('above', 2), /#\[test\]/);
});

// The rust case files under the lint task's clippy and rustfmt commands, and case d under the
// nextest filters of the test tasks. Skips without cargo clippy (and the nextest part without
// cargo-nextest). The crate has no dependency, so cargo needs no network.
test('the Rust case files that must pass lint pass clippy (pedantic and nursery too) and rustfmt; case b fails both; case d fails only the integration filter', (t) => {
  const probe = spawnSync('cargo', ['clippy', '--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) { t.skip('cargo clippy not on PATH'); return; }
  const dir = tmp(t);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.writeFileSync(path.join(dir, 'Cargo.toml'), '[package]\nname = "canary_probe"\nversion = "0.1.0"\nedition = "2021"\n');
  fs.writeFileSync(path.join(dir, 'src/lib.rs'), '//! Probe.\n\n#[cfg(test)]\nmod tests {\n    #[test]\n    fn unit() {}\n}\n');
  const plant = (id) => {
    for (const ch of buildCase(id, { shape: 'rust', layout: LAYOUTS.PUBLIC, testRunner: 'nextest' }).changes) {
      fs.mkdirSync(path.dirname(path.join(dir, ch.path)), { recursive: true });
      fs.writeFileSync(path.join(dir, ch.path), ch.content);
    }
  };
  const cargo = (...args) => spawnSync('cargo', [...args], {
    cwd: dir, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: path.join(dir, 'target') },
  });
  const sel = ['--offline', '--workspace', '--all-features'];
  const clippy = (...extra) => cargo('clippy', ...sel, '--all-targets', '--', '-D', 'warnings', ...extra);
  plant('a');
  plant('d');
  const strict = clippy('-D', 'clippy::pedantic', '-D', 'clippy::nursery', '-D', 'clippy::tests_outside_test_module', '-D', 'clippy::panic');
  assert.equal(strict.status, 0, strict.stderr);
  const fmt = cargo('fmt', '--all', '--', '--check');
  assert.equal(fmt.status, 0, fmt.stdout);
  const nextest = spawnSync('cargo', ['nextest', '--version'], { encoding: 'utf8' });
  if (!nextest.error && nextest.status === 0) {
    const run = (filter) => cargo('nextest', 'run', ...sel, '--no-fail-fast', '--no-tests=pass', '-E', filter);
    assert.equal(run('not kind(test)').status, 0, 'case d leaves the unit step green');
    const integ = run('kind(test)');
    assert.equal(integ.status, 100, integ.stderr);
    assert.match(integ.stderr, /FAIL .*ci_setup_canary_fails/);
    assert.match(integ.stderr, /PASS .*ci_setup_canary_runs/);
  }
  plant('b');
  const lint = clippy();
  assert.notEqual(lint.status, 0, 'case b must fail clippy');
  assert.match(lint.stderr, /unused import: `std::collections::HashMap`/);
  assert.notEqual(cargo('fmt', '--all', '--', '--check').status, 0, 'case b must fail rustfmt');
});

// Case a for a zero baseline in a crate without tests, through the test tasks' nextest
// command and test-baseline.mjs with min_tests 0: the clean case passes, and the case a file of
// a baseline above 0 fails test-baseline. Skips without cargo clippy or cargo-nextest.
test('rust case a for a zero baseline passes lint, the integration step and test-baseline; the test variant fails test-baseline', (t) => {
  for (const tool of ['clippy', 'nextest']) {
    const probe = spawnSync('cargo', [tool, '--version'], { encoding: 'utf8' });
    if (probe.error || probe.status !== 0) { t.skip(`cargo ${tool} not on PATH`); return; }
  }
  const dir = tmp(t);
  fs.mkdirSync(path.join(dir, 'src'));
  fs.mkdirSync(path.join(dir, '.github/ci'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'Cargo.toml'), '[package]\nname = "canary_probe"\nversion = "0.1.0"\nedition = "2021"\n');
  fs.writeFileSync(path.join(dir, 'src/lib.rs'), '//! Probe without tests.\n');
  fs.copyFileSync(path.join(HERE, '../assets/templates/files/nextest.toml'), path.join(dir, '.github/ci/nextest.toml'));
  fs.writeFileSync(path.join(dir, '.github/ci/test-baseline.json'), JSON.stringify({ schema: 1, min_tests: 0, max_skipped: 0 }));
  const cargo = (...args) => spawnSync('cargo', args, {
    cwd: dir, encoding: 'utf8', env: { ...process.env, CARGO_TARGET_DIR: path.join(dir, 'target') },
  });
  const sel = ['--offline', '--workspace', '--all-features'];
  const baseline = (minTests) => {
    const [ch] = buildCase('a', { shape: 'rust', layout: LAYOUTS.PUBLIC, testRunner: 'nextest', minTests }).changes;
    fs.mkdirSync(path.join(dir, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(dir, ch.path), ch.content);
    const run = cargo('nextest', 'run', ...sel, '--config-file', '.github/ci/nextest.toml', '--profile', 'ci-setup',
      '--no-fail-fast', '--no-tests=pass', '-E', 'kind(test)');
    assert.equal(run.status, 0, run.stderr);
    fs.mkdirSync(path.join(dir, 'reports'), { recursive: true });
    fs.copyFileSync(path.join(dir, 'target/nextest/ci-setup/junit.xml'), path.join(dir, 'reports/junit-integration.xml'));
    return spawnSync(process.execPath, [path.join(HERE, '../assets/ci/test-baseline.mjs'), 'reports/'], { cwd: dir, encoding: 'utf8' });
  };
  const clean = baseline(0);
  assert.equal(clean.status, 0, clean.stderr);
  assert.match(clean.stderr, /^test-baseline: 0 executed, 0 skipped in 1 report files/m);
  const lintAfter = cargo('clippy', ...sel, '--all-targets', '--', '-D', 'warnings', '-D', 'clippy::pedantic', '-D', 'clippy::nursery');
  assert.equal(lintAfter.status, 0, lintAfter.stderr);
  assert.equal(cargo('fmt', '--all', '--', '--check').status, 0);
  const withTest = baseline(1);
  assert.equal(withTest.status, 1, withTest.stderr);
  assert.match(withTest.stderr, /1 tests executed, but the baseline has min_tests 0/);
});

test('the Python case files that must pass lint pass ruff with every rule; case b fails it (skips without ruff)', (t) => {
  const probe = spawnSync('ruff', ['--version'], { encoding: 'utf8' });
  if (probe.error || probe.status !== 0) { t.skip('ruff not on PATH'); return; }
  const dir = tmp(t);
  const files = {};
  for (const id of ['a', 'b', 'd']) {
    for (const ch of buildCase(id, { shape: 'python', layout: LAYOUTS.PUBLIC, testRunner: 'pytest' }).changes) {
      fs.mkdirSync(path.dirname(path.join(dir, ch.path)), { recursive: true });
      fs.writeFileSync(path.join(dir, ch.path), ch.content);
      files[id] = ch.path;
    }
  }
  fs.writeFileSync(path.join(dir, 'pyproject.toml'), '[project]\nname = "canary"\nversion = "0.1.0"\nrequires-python = ">=3.12"\n');
  const ruff = (...args) => spawnSync('ruff', [...args, '--no-cache'], { cwd: dir, encoding: 'utf8' });
  // D203/D213 conflict with D211/D212; CPY001 asks for a copyright header.
  const strict = ['--select', 'ALL', '--ignore', 'D203,D213,CPY001'];
  for (const id of ['a', 'd']) {
    const lint = ruff('check', ...strict, files[id]);
    assert.equal(lint.status, 0, `${id}: ${lint.stdout}`);
    assert.equal(ruff('format', '--check', files[id]).status, 0, id);
  }
  assert.notEqual(ruff('check', files.b).status, 0, 'case b must fail lint');
});

test('start refuses a branch without a canary prefix', (t) => {
  const dir = tmp(t);
  const fake = fakeGhSetup(dir, []);
  const r = cli(['start', '--repo', REPO, '--base', 'main', '--case', 'a', '--branch', 'feature/x',
    '--shape', 'typescript', '--layout', LAYOUTS.PUBLIC, '--state', path.join(dir, 's.json')],
  { ...gitEnv(dir), ...fake.env });
  assert.equal(r.code, 2);
  assert.equal(fake.calls().length, 0);
});

const NO_CHECKS = { forced_off_flags: [], unproven: [], off_jobs: [] };

function writeState(dir, { shape = 'typescript', layout = LAYOUTS.PUBLIC, caseId = 'a', sha = 'a'.repeat(40), caseState = 'pushed',
  checks = NO_CHECKS, tests = 'vitest', pr = 7, extra = [] } = {}) {
  const file = path.join(dir, 'canary.json');
  saveState(file, {
    schema: 1, repo: REPO, base: 'main',
    canaries: [{ pr, branch: 'ci-setup/canary', base_sha: 'b'.repeat(40), shape, layout, jobs: JOBS[shape][layout], checks, tests,
      state: 'open', cases: [{ id: caseId, sha, run_id: null, run_ids: [], paths: [], state: caseState }] }, ...extra],
  });
  return file;
}

test('wait exits 3 while a run runs, and 0 when every run finished', (t) => {
  const dir = tmp(t);
  const fake = fakeGhSetup(dir, [{ match: ['run', 'list'], ...runsJson('a'.repeat(40), 'in_progress') }]);
  const state = writeState(dir);
  const e = { ...gitEnv(dir), ...fake.env };
  assert.equal(cli(['wait', '--state', state, '--timeout', '0'], e).code, 3);
  assert.equal(loadState(state).canaries[0].cases[0].state, 'running');
  fake.setRules([
    { match: ['run', 'list'], seq: [runsJson('a'.repeat(40), 'queued'), runsJson('a'.repeat(40), 'completed', 'failure')] },
    { match: ['run', 'view'], stdout: JSON.stringify({ jobs: [{ name: 'ci-ok', conclusion: 'failure', steps: [] }] }) },
  ]);
  const r = cli(['wait', '--state', state, '--timeout', '30', '--interval', '0'], e);
  assert.equal(r.code, 0, JSON.stringify(r.out));
  const kase = loadState(state).canaries[0].cases[0];
  assert.equal(kase.state, 'completed');
  assert.deepEqual(kase.run_ids, [501]);
});

test('waitCase stops at the deadline', (t) => {
  const dir = tmp(t);
  const state = writeState(dir);
  let now = 0;
  let polls = 0;
  const gh = makeGh({ run: () => { polls++; return { status: 0, ...runsJson('a'.repeat(40), 'in_progress'), stderr: '' }; } });
  const r = waitCase({ gh, statePath: state, timeoutSec: 60, intervalSec: 15, clock: () => now, sleep: (ms) => { now += ms; } });
  assert.equal(r.code, 3);
  // Reads at 0, 15, 30 and 45 s; the sleep from 45 s ends at the deadline, so no read starts there.
  assert.equal(polls, 4);
  assert.equal(now, 60_000);
});

test('waitCase never runs past --timeout: each read gets the time left, and none starts after the deadline', (t) => {
  // gh hangs until its timeout on every read (a GitHub outage). Before this rule, a read that
  // started with little time left still got 60 s, and a call with --timeout 100 ended at 135 s.
  const dir = tmp(t);
  const state = writeState(dir);
  let now = 5_000;
  const reads = [];
  const gh = makeGh({ run: (args, input, { timeoutMs }) => {
    reads.push({ at: now, timeoutMs });
    now += timeoutMs;
    throw new GhError(`gh ${args.slice(0, 2).join(' ')} timed out after ${timeoutMs} ms`, { args, timedOut: true });
  } });
  const r = waitCase({ gh, statePath: state, timeoutSec: 100, intervalSec: 15, clock: () => now, sleep: (ms) => { now += ms; } });
  assert.equal(r.code, 3, JSON.stringify(r));
  assert.match(r.read_error, /timed out/);
  assert.ok(now <= 105_000, `wait ended at ${now - 5_000} ms, after its 100 s timeout`);
  assert.deepEqual(reads, [{ at: 5_000, timeoutMs: 60_000 }, { at: 80_000, timeoutMs: 25_000 }]);
  // --timeout 0 reads once, with the normal gh timeout.
  reads.length = 0;
  const once = waitCase({ gh, statePath: state, timeoutSec: 0, intervalSec: 15, clock: () => now, sleep: () => { throw new Error('no sleep'); } });
  assert.equal(once.code, 3);
  assert.deepEqual(reads.map((x) => x.timeoutMs), [60_000]);
});

test('wait exits 1 with no_run when no pull_request run can start or none came by the deadline', (t) => {
  const sha = 'a'.repeat(40);
  const view = (v) => JSON.stringify({ mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', headRefOid: sha, ...v });
  // The branch ref agrees with a moved PR head: the head really moved.
  const ghFor = (prView, branchSha = 'f'.repeat(40)) => makeGh({ run: (args) => {
    const s = args.slice(0, 2).join(' ');
    if (s === 'run list') return { status: 0, stdout: '[]', stderr: '' };
    if (s === 'pr view') return { status: 0, stdout: prView, stderr: '' };
    if (s === 'api -X' && args[2] === 'GET') {
      return { status: 0, stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify({ object: { sha: branchSha } })}`, stderr: '' };
    }
    throw new Error('unexpected ' + args.join(' '));
  } });
  for (const [prView, reason] of [
    [view({ mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }), /merge conflict/],
    [view({ headRefOid: 'f'.repeat(40) }), /head moved/],
  ]) {
    const dir = tmp(t);
    const state = writeState(dir, { sha });
    const r = waitCase({ gh: ghFor(prView), statePath: state, timeoutSec: 600, intervalSec: 15, clock: () => 0, sleep: () => { throw new Error('no sleep'); } });
    assert.equal(r.code, 1);
    assert.match(r.no_run, reason);
    assert.equal(loadState(state).canaries[0].cases[0].state, 'no-run');
  }

  // No run at all, in the documented flow (540 s calls): the first call exits 3, and the
  // second ends with no_run 600 s after the first wait.
  const dir = tmp(t);
  const state = writeState(dir, { sha });
  let now = 0;
  const gh = ghFor(view({}));
  const step = { clock: () => now, sleep: (ms) => { now += ms; } };
  const first = waitCase({ gh, statePath: state, timeoutSec: DEFAULT_TIMEOUT_SEC, intervalSec: 15, ...step });
  assert.equal(first.code, 3);
  assert.equal(now, DEFAULT_TIMEOUT_SEC * 1000);
  const second = waitCase({ gh, statePath: state, timeoutSec: DEFAULT_TIMEOUT_SEC, intervalSec: 15, ...step });
  assert.equal(second.code, 1);
  assert.match(second.no_run, /no run within 600 s/);
  assert.equal(now, NO_RUN_TIMEOUT_SEC * 1000);
  assert.equal(loadState(state).canaries[0].cases[0].first_wait_ms, 0);

  const fake = fakeGhSetup(dir, [{ match: ['run', 'list'], stdout: '[]' }, { match: ['pr', 'view'], stdout: view({}) }]);
  const c = cli(['wait', '--state', state, '--timeout', '0'], { ...gitEnv(dir), ...fake.env });
  assert.equal(c.code, 1);
  assert.match(c.out.no_run, /no run/);
});

test('wait keeps waiting while the PR head lags behind a branch that holds the case commit', (t) => {
  // Live run 2026-11-26: right after each push, gh pr view still showed the previous case's
  // commit, and wait ended every case after the first with "the PR head moved".
  // A ref read that proves nothing (a 404, an answer without a SHA) also keeps the wait going.
  const sha = 'a'.repeat(40);
  const refAnswers = {
    'branch holds the case commit': { status: 0, stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify({ object: { sha } })}`, stderr: '' },
    'ref 404': { status: 1, stdout: 'HTTP/2.0 404 X\n\n{"message":"Not Found"}', stderr: '' },
    'answer without a SHA': { status: 0, stdout: 'HTTP/2.0 200 OK\n\n{}', stderr: '' },
  };
  for (const [label, refAnswer] of Object.entries(refAnswers)) {
    const dir = tmp(t);
    const state = writeState(dir, { sha });
    let polls = 0;
    const refReads = [];
    const gh = makeGh({ run: (args) => {
      const s = args.slice(0, 2).join(' ');
      if (s === 'run list') {
        polls++;
        return polls < 3 ? { status: 0, stdout: '[]', stderr: '' } : { status: 0, ...runsJson(sha, 'completed', 'success'), stderr: '' };
      }
      if (s === 'pr view') {
        return { status: 0, stdout: JSON.stringify({ mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', headRefOid: 'e'.repeat(40) }), stderr: '' };
      }
      if (s === 'run view') return { status: 0, stdout: JSON.stringify({ jobs: [] }), stderr: '' };
      if (s === 'api -X' && args[2] === 'GET') {
        refReads.push(args[3]);
        return refAnswer;
      }
      throw new Error('unexpected ' + args.join(' '));
    } });
    let now = 0;
    const r = waitCase({ gh, statePath: state, timeoutSec: 600, intervalSec: 15, clock: () => now, sleep: (ms) => { now += ms; } });
    // Asserted here, not in the mock: noRunCause catches a throw from the read and keeps waiting.
    assert.deepEqual(refReads, Array(2).fill(`/repos/${REPO}/git/ref/heads/ci-setup/canary`), label);
    assert.equal(r.code, 0, `${label}: ${JSON.stringify(r)}`);
    assert.equal(r.no_run, undefined, label);
    assert.equal(loadState(state).canaries[0].cases[0].state, 'completed', label);
  }
});

test('wait --timeout 0 on a fresh case returns no_run only 600 s after the first wait', (t) => {
  const sha = 'a'.repeat(40);
  const dir = tmp(t);
  const state = writeState(dir, { sha });
  const gh = makeGh({ run: (args) => {
    const s = args.slice(0, 2).join(' ');
    if (s === 'run list') return { status: 0, stdout: '[]', stderr: '' };
    if (s === 'pr view') return { status: 0, stdout: JSON.stringify({ mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', headRefOid: sha }), stderr: '' };
    throw new Error('unexpected ' + args.join(' '));
  } });
  let now = 1000;
  const call = () => waitCase({ gh, statePath: state, timeoutSec: 0, intervalSec: 15, clock: () => now, sleep: () => { throw new Error('no sleep'); } });
  const first = call();
  assert.equal(first.code, 3, JSON.stringify(first));
  assert.equal(loadState(state).canaries[0].cases[0].first_wait_ms, 1000);
  now += 1000;
  assert.equal(call().code, 3, 'a second short call is still before the no-run deadline');
  now = 1000 + NO_RUN_TIMEOUT_SEC * 1000 - 1;
  assert.equal(call().code, 3);
  now += 1;
  const late = call();
  assert.equal(late.code, 1);
  assert.match(late.no_run, /no run within 600 s of the first wait/);
});

test('a failed read of the runs is not no_run: wait reads again, returns 3, and ends with 1 after 600 s of failed reads', (t) => {
  const sha = 'a'.repeat(40);
  const dir = tmp(t);
  const state = writeState(dir, { sha });
  let failing = 2;
  const gh = makeGh({ run: (args) => {
    const s = args.slice(0, 2).join(' ');
    if (s === 'run list') {
      if (failing > 0) { failing--; return { status: 1, stdout: '', stderr: 'proxyconnect tcp: i/o timeout' }; }
      return { status: 0, ...runsJson(sha, 'completed', 'success'), stderr: '' };
    }
    if (s === 'run view') return { status: 0, stdout: JSON.stringify({ jobs: [] }), stderr: '' };
    throw new Error('unexpected ' + args.join(' '));
  } });
  let now = 0;
  const step = { clock: () => now, sleep: (ms) => { now += ms; } };
  // Two failed reads inside one call: the call reads again and ends with the finished run.
  const ok = waitCase({ gh, statePath: state, timeoutSec: 60, intervalSec: 15, ...step });
  assert.equal(ok.code, 0, JSON.stringify(ok));
  assert.equal(loadState(state).canaries[0].cases[0].read_failing_since_ms, undefined);

  // Reads that keep failing: each call returns 3 (call again), never no_run, until 600 s of failed reads.
  const dir2 = tmp(t);
  const state2 = writeState(dir2, { sha });
  const down = makeGh({ run: () => ({ status: 1, stdout: '', stderr: 'proxyconnect tcp: i/o timeout' }) });
  now = 0;
  const first = waitCase({ gh: down, statePath: state2, timeoutSec: DEFAULT_TIMEOUT_SEC, intervalSec: 15, ...step });
  assert.equal(first.code, 3, JSON.stringify(first));
  assert.match(first.read_error, /gh run list failed: proxyconnect/);
  assert.equal(first.no_run, undefined);
  assert.notEqual(loadState(state2).canaries[0].cases[0].state, 'no-run');
  const second = waitCase({ gh: down, statePath: state2, timeoutSec: DEFAULT_TIMEOUT_SEC, intervalSec: 15, ...step });
  assert.equal(second.code, 1, JSON.stringify(second));
  assert.match(second.read_error, /failed for 600 s/);
  assert.equal(now, READ_FAILURE_LIMIT_SEC * 1000);
  assert.equal(second.no_run, undefined);

  // The CLI: a failed gh run list exits 3, not 1.
  const fake = fakeGhSetup(dir, [{ match: ['run', 'list'], code: 1, stderr: 'gh: connection reset' }]);
  const c = cli(['wait', '--state', writeState(tmp(t), { sha }), '--timeout', '0'], { ...gitEnv(dir), ...fake.env });
  assert.equal(c.code, 3, JSON.stringify(c));
  assert.match(c.out.read_error, /connection reset/);
});

test('a failed read that uses the whole --timeout counts: the 600 s limit fires', (t) => {
  const sha = 'a'.repeat(40);
  const state = writeState(tmp(t), { sha });
  let now = 0;
  // Each read waits until its deadline, then fails (a GitHub timeout).
  const slow = makeGh({ run: (args, input, { timeoutMs }) => { now += timeoutMs; return { status: 1, stdout: '', stderr: 'proxyconnect tcp: i/o timeout' }; } });
  const step = { clock: () => now, sleep: (ms) => { now += ms; } };
  const codes = [];
  for (let i = 0; i < 12 && codes.at(-1) !== 1; i++) {
    const r = waitCase({ gh: slow, statePath: state, timeoutSec: 60, intervalSec: 15, ...step });
    codes.push(r.code);
    if (r.code === 1) assert.match(r.read_error, /failed for 600 s/);
  }
  assert.deepEqual(codes, [...Array(9).fill(3), 1]);
  assert.equal(now, READ_FAILURE_LIMIT_SEC * 1000);
});

test('failed reads count only inside wait calls: a stamp from an earlier call and the time between calls do not end the run', (t) => {
  const sha = 'a'.repeat(40);
  const down = makeGh({ run: () => ({ status: 1, stdout: '', stderr: 'proxyconnect tcp: i/o timeout' }) });
  let now = 0;
  const step = { clock: () => now, sleep: (ms) => { now += ms; } };
  // An older state file: a stamp that an earlier call left an hour ago. One failed read now is
  // not 600 s of failed reads.
  const dir = tmp(t);
  const state = writeState(dir, { sha });
  const s = loadState(state);
  s.canaries[0].cases[0].read_failing_since_ms = 0;
  saveState(state, s);
  now = 3_600_000;
  const one = waitCase({ gh: down, statePath: state, timeoutSec: 0, intervalSec: 15, ...step });
  assert.equal(one.code, 3, JSON.stringify(one));
  assert.equal(loadState(state).canaries[0].cases[0].read_failing_since_ms, undefined);

  // A call that failed for 540 s, an hour without a call, then one failed read: 540 s counted.
  const state2 = writeState(tmp(t), { sha });
  now = 0;
  assert.equal(waitCase({ gh: down, statePath: state2, timeoutSec: DEFAULT_TIMEOUT_SEC, intervalSec: 15, ...step }).code, 3);
  assert.equal(loadState(state2).canaries[0].cases[0].read_failing_ms, DEFAULT_TIMEOUT_SEC * 1000);
  now += 3_600_000;
  assert.equal(waitCase({ gh: down, statePath: state2, timeoutSec: 0, intervalSec: 15, ...step }).code, 3);
  // The next call reaches 600 s of failed reads inside calls and ends the run.
  const start = now;
  const end = waitCase({ gh: down, statePath: state2, timeoutSec: DEFAULT_TIMEOUT_SEC, intervalSec: 15, ...step });
  assert.equal(end.code, 1, JSON.stringify(end));
  assert.match(end.read_error, /failed for 600 s/);
  assert.equal(now - start, (READ_FAILURE_LIMIT_SEC - DEFAULT_TIMEOUT_SEC) * 1000);
});

test('a gh pr view that throws while no run exists is not a failure: wait returns 3, then no_run at the deadline', (t) => {
  const sha = 'a'.repeat(40);
  const dir = tmp(t);
  const state = writeState(dir, { sha });
  const gh = makeGh({ run: (args) => {
    const s = args.slice(0, 2).join(' ');
    if (s === 'run list') return { status: 0, stdout: '[]', stderr: '' };
    if (s === 'pr view') throw new GhError('gh pr view 7 --repo o/r timed out after 60000 ms', { args, timedOut: true });
    throw new Error('unexpected ' + args.join(' '));
  } });
  let now = 0;
  const step = { clock: () => now, sleep: (ms) => { now += ms; } };
  const first = waitCase({ gh, statePath: state, timeoutSec: DEFAULT_TIMEOUT_SEC, intervalSec: 15, ...step });
  assert.equal(first.code, 3, JSON.stringify(first));
  assert.equal(first.no_run, undefined);
  const second = waitCase({ gh, statePath: state, timeoutSec: DEFAULT_TIMEOUT_SEC, intervalSec: 15, ...step });
  assert.equal(second.code, 1);
  assert.match(second.no_run, /no run within 600 s/);
});

// A fake gh that answers pr view, run list and pr checks for an assert call.
// `jobs` answers `gh run view`; by default every expected step has its expected conclusion.
function jobsFor(built, override = {}) {
  const byJob = {};
  for (const s of built.expectSteps) {
    byJob[s.job] ??= { name: s.job, conclusion: 'success', steps: [] };
    const full = s.step === 'biome' ? 'biome (format and lint)' : s.step === 'check:stack' ? 'check:stack (install, lint)' : s.step;
    byJob[s.job].steps.push({ name: full, conclusion: override[`${s.job}/${s.step}`] ?? s.conclusion });
  }
  return Object.values(byJob);
}

function assertGh({ sha, checks, runs, headSha = sha, jobs = [], jobsOf = () => jobs }) {
  const run = (args) => {
    const s = args.slice(0, 2).join(' ');
    if (s === 'pr view') return { status: 0, stdout: JSON.stringify({ headRefOid: headSha, headRefName: 'ci-setup/canary', state: 'OPEN' }), stderr: '' };
    if (s === 'run list') return { status: 0, stdout: JSON.stringify(runs), stderr: '' };
    if (s === 'run view') return { status: 0, stdout: JSON.stringify({ jobs: jobsOf(Number(args[2])) }), stderr: '' };
    if (s === 'pr checks') {
      const failed = checks.some((c) => c.bucket === 'fail');
      return { status: failed ? 1 : 0, stdout: JSON.stringify(checks), stderr: '' };
    }
    throw new Error('unexpected gh call: ' + args.join(' '));
  };
  return makeGh({ run });
}

const okRuns = (sha) => [{ databaseId: 9, status: 'completed', conclusion: 'success', event: 'pull_request', workflowName: 'CI', headSha: sha }];
const checksFrom = (buckets) => [
  ...Object.entries(buckets).map(([name, bucket]) => ({ name, bucket, state: bucket.toUpperCase(), workflow: 'CI' })),
  { name: 'Analyze (actions)', bucket: 'fail', state: 'FAILURE', workflow: 'CodeQL' },
];

const RUNNER = { typescript: 'vitest', 'docs-repo': 'vitest', python: 'pytest', rust: 'nextest' };
for (const shape of ['typescript', 'docs-repo', 'python', 'rust']) {
  const testRunner = RUNNER[shape];
  for (const layout of [LAYOUTS.PUBLIC, LAYOUTS.PRIVATE]) {
    for (const id of caseIdsFor(shape)) {
      test(`assert case ${id} on ${shape} ${layout}`, (t) => {
        const dir = tmp(t);
        const sha = 'c'.repeat(40);
        const built = buildCase(id, { shape, layout, testRunner });
        const ciOkFails = built.expect['ci-ok'] === 'fail';
        const jobs = jobsFor(built);

        const state = writeState(dir, { shape, layout, caseId: id, sha, tests: testRunner });
        const good = assertCase({ gh: assertGh({ sha, checks: checksFrom(built.expect), runs: okRuns(sha), jobs }), statePath: state, caseId: id, pr: 7 });
        assert.equal(good.code, 0, JSON.stringify(good));
        assert.equal(loadState(state).canaries[0].cases[0].state, 'asserted');

        const flipped = { ...built.expect, 'ci-ok': ciOkFails ? 'pass' : 'fail' };
        const bad = assertCase({ gh: assertGh({ sha, checks: checksFrom(flipped), runs: okRuns(sha), jobs }), statePath: state, caseId: id, pr: 7 });
        assert.equal(bad.code, 1);
        assert.deepEqual(bad.results.filter((x) => !x.ok).map((x) => x.job), ['ci-ok']);

        const startup = [...okRuns(sha), { databaseId: 10, status: 'completed', conclusion: 'startup_failure', event: 'pull_request', workflowName: 'Nightly', headSha: sha }];
        const sf = assertCase({ gh: assertGh({ sha, checks: checksFrom(built.expect), runs: startup, jobs }), statePath: state, caseId: id, pr: 7 });
        assert.equal(sf.code, 1);
        assert.match(sf.problems.join(), /startup_failure/);

        // A negative case passes only when the planted fault is the step that failed.
        if (['b', 'd'].includes(id)) {
          assert.ok(built.expectSteps.some((s) => s.conclusion === 'failure'));
          const first = built.expectSteps[0];
          const broken = jobsFor(built, { [`${first.job}/${first.step}`]: 'failure' });
          const r = assertCase({ gh: assertGh({ sha, checks: checksFrom(built.expect), runs: okRuns(sha), jobs: broken }), statePath: state, caseId: id, pr: 7 });
          assert.equal(r.code, 1, `${id}: a failed ${first.step} step is not the planted fault`);
          assert.match(r.problems.join(), new RegExp(`expected success, got failure`));
        }
      });
    }
  }
}

test('assert accepts no skip where the case expects pass', (t) => {
  const dir = tmp(t);
  const sha = 'd'.repeat(40);
  const clean = buildCase('a', { shape: 'typescript', layout: LAYOUTS.PUBLIC });
  const s1 = writeState(dir, { caseId: 'a', sha });
  const assertA = (buckets) => assertCase({ gh: assertGh({ sha, checks: checksFrom(buckets), runs: okRuns(sha) }), statePath: s1, caseId: 'a', pr: 7 });
  // A source change sets no workflows flag: the Classifier skips the workflows job.
  assert.equal(clean.expect.workflows, 'skipping');
  assert.equal(assertA(clean.expect).code, 0);
  const e2eSkipped = assertA({ ...clean.expect, e2e: 'skipping' });
  assert.equal(e2eSkipped.code, 1);
  assert.deepEqual(e2eSkipped.results.filter((x) => !x.ok).map((x) => x.job), ['e2e']);
  assert.equal(assertA({ ...clean.expect, workflows: 'pass' }).code, 1, 'a workflows run on a source change is a Classifier fault');
  assert.equal(assertA({ ...clean.expect, lint: 'skipping' }).code, 1);

  const touch = buildCase('f', { shape: 'typescript', layout: LAYOUTS.PUBLIC });
  const s2 = writeState(dir, { caseId: 'f', sha });
  const wfSkipped = { ...touch.expect, workflows: 'skipping' };
  const r = assertCase({ gh: assertGh({ sha, checks: checksFrom(wfSkipped), runs: okRuns(sha), jobs: jobsFor(touch) }), statePath: s2, caseId: 'f', pr: 7 });
  assert.equal(r.code, 1);
  assert.deepEqual(r.results.filter((x) => !x.ok).map((x) => x.job), ['workflows']);
});

test('assert reads the enabled checks from the render report', (t) => {
  const dir = tmp(t);
  const sha = 'd'.repeat(40);
  const report = JSON.parse(fs.readFileSync(renderReport(dir, { forced: ['e2e'], unproven: ['e2e'] }), 'utf8'));
  const checks = checksFromRenderReport(report);
  assert.deepEqual(checks, { forced_off_flags: ['e2e'], unproven: ['e2e'], off_jobs: ['e2e'] });
  assert.throws(() => checksFromRenderReport({ jobs: { unproven: [] } }), /forced_off_flags/);
  assert.throws(() => checksFromRenderReport({ jobs: { forced_off_flags: ['nope'] } }), /forced_off_flags/);

  // Case f with e2e forced off: e2e must skip, and it leaves mustRun.
  const touch = buildCase('f', { shape: 'typescript', layout: LAYOUTS.PUBLIC, offJobs: checks.off_jobs, forcedOffFlags: checks.forced_off_flags });
  assert.equal(touch.expect.e2e, 'skipping');
  assert.ok(!touch.mustRun.includes('e2e'));
  const state = writeState(dir, { caseId: 'f', sha, checks });
  const gh = (buckets) => assertGh({ sha, checks: checksFrom(buckets), runs: okRuns(sha), jobs: jobsFor(touch) });
  assert.equal(assertCase({ gh: gh(touch.expect), statePath: state, caseId: 'f', pr: 7 }).code, 0);
  assert.equal(assertCase({ gh: gh({ ...touch.expect, e2e: 'pass' }), statePath: state, caseId: 'f', pr: 7 }).code, 1,
    'a job whose flag is forced off cannot pass');
  // The flag overrides the state: with code forced off, case d is not run.
  const off = checksFromRenderReport(JSON.parse(fs.readFileSync(renderReport(dir, { forced: ['code', 'e2e'] }), 'utf8')));
  const nr = assertCase({ gh: gh(touch.expect), statePath: writeState(dir, { caseId: 'd', sha }), caseId: 'd', pr: 7, checks: off });
  assert.equal(nr.code, 0);
  assert.equal(nr.not_run, true);
});

test('assert reports a missing check, a pending check and a moved head', (t) => {
  const dir = tmp(t);
  const sha = 'e'.repeat(40);
  const built = buildCase('b', { shape: 'typescript', layout: LAYOUTS.PUBLIC });
  const state = writeState(dir, { caseId: 'b', sha });
  const missing = { ...built.expect };
  delete missing.lint;
  const r = assertCase({ gh: assertGh({ sha, checks: checksFrom(missing), runs: okRuns(sha) }), statePath: state, caseId: 'b', pr: 7 });
  assert.equal(r.code, 1);
  assert.equal(r.results.find((x) => x.job === 'lint').actual, 'missing');
  assert.throws(() => assertCase({ gh: assertGh({ sha, checks: checksFrom({ ...built.expect, test: 'pending' }), runs: okRuns(sha) }), statePath: state, caseId: 'b', pr: 7 }), PreconditionError);
  assert.throws(() => assertCase({ gh: assertGh({ sha, headSha: 'f'.repeat(40), checks: checksFrom(built.expect), runs: okRuns(sha) }), statePath: state, caseId: 'b', pr: 7 }), PreconditionError);
  const running = [{ ...okRuns(sha)[0], status: 'in_progress', conclusion: null }];
  assert.throws(() => assertCase({ gh: assertGh({ sha, checks: checksFrom(built.expect), runs: running }), statePath: state, caseId: 'b', pr: 7 }), PreconditionError);
});

// A title or body edit of the Canary PR during the case run: the edit starts a full run (12) on
// the same head, which cancels the case run (9). The cancelled run's ci-ok (if: always())
// reports a failure, and gh pr checks can still show that row.
function editedCase(id) {
  const sha = 'c'.repeat(40);
  const built = buildCase(id, { shape: 'typescript', layout: LAYOUTS.PUBLIC, testRunner: 'vitest' });
  const conclusion = { pass: 'success', fail: 'failure', skipping: 'skipped' };
  const verdict = built.expect['ci-ok'] === 'pass' ? 'success' : 'failure';
  const cancelled = { databaseId: 9, status: 'completed', conclusion: 'cancelled', event: 'pull_request', workflowName: 'CI', headSha: sha };
  const full = { ...cancelled, databaseId: 12, conclusion: verdict };
  const steps = jobsFor(built);
  const fullJobs = built.jobs.map((name) => ({ name, conclusion: conclusion[built.expect[name]], steps: steps.find((j) => j.name === name)?.steps ?? [] }));
  const cancelledJobs = fullJobs.map((j) => ({ ...j, conclusion: j.name === 'ci-ok' ? 'failure' : 'cancelled', steps: [] }));
  const link = (run) => `https://github.com/o/r/actions/runs/${run}/job/1`;
  const checks = [
    ...built.jobs.filter((j) => j !== 'ci-ok').map((name) => ({ name, bucket: built.expect[name], state: 'X', workflow: 'CI', link: link(12) })),
    { name: 'ci-ok', bucket: 'fail', state: 'FAILURE', workflow: 'CI', link: link(9) },
  ];
  // gh run list answers newest first, so the full run comes first.
  return { sha, built, runs: [full, cancelled], checks, fullJobs, cancelledJobs, jobsOf: (run) => (run === 12 ? fullJobs : cancelledJobs) };
}

test('wait and assert take no cancelled run as evidence when a full run of the head ended', (t) => {
  const dir = tmp(t);
  const e = editedCase('a');
  const state = writeState(dir, { caseId: 'a', sha: e.sha });
  const w = waitCase({ gh: assertGh(e), statePath: state, timeoutSec: 0, sleep: () => { throw new Error('no sleep'); } });
  assert.equal(w.code, 0, JSON.stringify(w));
  assert.deepEqual(loadState(state).canaries[0].cases[0].run_ids, [12]);
  // The failed ci-ok row of the cancelled run does not decide: the full run's ci-ok passed.
  const r = assertCase({ gh: assertGh(e), statePath: state, caseId: 'a', pr: 7 });
  assert.equal(r.code, 0, JSON.stringify(r));
  assert.deepEqual(r.run_ids, [12]);
  // The full run still decides: a ci-ok that failed there fails the assertion.
  const failed = e.fullJobs.map((j) => (j.name === 'ci-ok' ? { ...j, conclusion: 'failure' } : j));
  const bad = assertCase({ gh: assertGh({ ...e, jobsOf: (run) => (run === 12 ? failed : e.cancelledJobs) }), statePath: state, caseId: 'a', pr: 7 });
  assert.equal(bad.code, 1, JSON.stringify(bad));
  assert.deepEqual(bad.results.filter((x) => !x.ok).map((x) => x.job), ['ci-ok']);
});

test('assert reads the planted step from the full run after an edit cancelled the case run', (t) => {
  const dir = tmp(t);
  const e = editedCase('b');
  assert.ok(e.built.expectSteps.length > 0);
  const state = writeState(dir, { caseId: 'b', sha: e.sha });
  const r = assertCase({ gh: assertGh(e), statePath: state, caseId: 'b', pr: 7 });
  assert.equal(r.code, 0, JSON.stringify(r));
  assert.deepEqual(r.run_ids, [12]);
});

// The newest run decides. Here a case run passed (12) and a later run on the same head (15) was
// cancelled with no newer run after it: the older pass must not stand in for it.
test('a cancelled run decides when it is the newest run of its workflow: wait returns it, assert fails the case', (t) => {
  const dir = tmp(t);
  const e = editedCase('a');
  const [full] = e.runs;
  const cancelled = { ...full, databaseId: 15, conclusion: 'cancelled' };
  const link = (run) => `https://github.com/o/r/actions/runs/${run}/job/1`;
  const checks = e.checks.map((x) => (x.name === 'ci-ok' ? { ...x, link: link(15) } : x));
  const g = { ...e, runs: [cancelled, full], checks, jobsOf: (run) => (run === 12 ? e.fullJobs : e.cancelledJobs) };
  const state = writeState(dir, { caseId: 'a', sha: e.sha });
  const w = waitCase({ gh: assertGh(g), statePath: state, timeoutSec: 0, sleep: () => { throw new Error('no sleep'); } });
  assert.equal(w.code, 0, JSON.stringify(w));
  assert.deepEqual(loadState(state).canaries[0].cases[0].run_ids, [15]);
  const r = assertCase({ gh: assertGh(g), statePath: state, caseId: 'a', pr: 7 });
  assert.equal(r.code, 1, JSON.stringify(r));
  assert.deepEqual(r.run_ids, [15]);
  assert.ok(r.results.some((x) => x.job === 'ci-ok' && !x.ok), JSON.stringify(r.results));
});

test('caseRuns: only the newest run of each workflow is evidence, a cancelled one too, in any list order', () => {
  const run = (id, conclusion, workflowName = 'CI') => ({ databaseId: id, status: 'completed', conclusion, event: 'pull_request', workflowName });
  const ids = (runs) => caseRuns(runs).map((r) => r.databaseId).sort((a, b) => a - b);
  for (const order of [(x) => x, (x) => [...x].reverse()]) {
    assert.deepEqual(ids(order([run(9, 'cancelled'), run(12, 'success')])), [12]);
    assert.deepEqual(ids(order([run(12, 'success'), run(15, 'cancelled')])), [15]);
    assert.deepEqual(ids(order([run(9, 'cancelled'), run(12, 'failure'), run(15, 'cancelled')])), [15]);
    // Each workflow has its own newest run.
    assert.deepEqual(ids(order([run(12, 'success'), run(15, 'cancelled'), run(13, 'success', 'Other')])), [13, 15]);
    assert.deepEqual(ids(order([run(9, 'cancelled')])), [9]);
    // Only the newest run decides: an older failed run does not fail a case whose newest run passed.
    assert.deepEqual(ids(order([run(9, 'startup_failure'), run(12, 'success')])), [12]);
    assert.deepEqual(ids(order([run(9, 'failure'), run(10, 'cancelled'), run(12, 'success'), run(11, 'failure', 'Other')])), [11, 12]);
  }
});

test('assert CLI exits 1 on a mismatch', (t) => {
  const dir = tmp(t);
  const sha = 'a'.repeat(40);
  const state = writeState(dir, { caseId: 'e', sha });
  const built = buildCase('e', { shape: 'typescript', layout: LAYOUTS.PUBLIC });
  const fake = fakeGhSetup(dir, [
    { match: ['pr', 'view'], stdout: JSON.stringify({ headRefOid: sha, headRefName: 'ci-setup/canary', state: 'OPEN' }) },
    { match: ['run', 'list'], stdout: JSON.stringify(okRuns(sha)) },
    { match: ['run', 'view'], stdout: JSON.stringify({ jobs: [] }) },
    { match: ['pr', 'checks'], stdout: JSON.stringify(checksFrom({ ...built.expect, test: 'pass' })) },
  ]);
  const r = cli(['assert', '--case', 'e', '--pr', '7', '--state', state], { ...gitEnv(dir), ...fake.env });
  assert.equal(r.code, 1, JSON.stringify(r.out));
  assert.deepEqual(r.out.results.filter((x) => !x.ok).map((x) => x.job), ['test']);
});

function cleanupRules(view, liveHead = 'a'.repeat(40)) {
  return [
    { match: ['pr', 'view'], stdout: JSON.stringify(view) },
    { match: ['api', '-X', 'GET'], stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify({ object: { sha: liveHead } })}` },
    { match: ['pr', 'close'], stdout: '' },
    { match: ['api', '-X', 'DELETE'], seq: [included(204), included(422, '{"message":"Reference does not exist"}')] },
    { match: ['cache', 'delete'], stdout: '' },
    { match: ['pr', 'list'], stdout: '[]' },
  ];
}

test('cleanup refuses a PR whose head branch is not a canary branch', (t) => {
  const dir = tmp(t);
  const state = writeState(dir);
  for (const view of [
    { number: 7, state: 'OPEN', headRefName: 'feature/x', isCrossRepository: false },
    { number: 7, state: 'OPEN', headRefName: 'ci-setup/canary', isCrossRepository: true },
  ]) {
    const fake = fakeGhSetup(dir, cleanupRules(view));
    const r = cli(['cleanup', '--canary', '7', '--state', state], { ...gitEnv(dir), ...fake.env });
    assert.equal(r.code, 1);
    assert.match(r.out.results[0].error, /refused/);
    const verbs = fake.calls().map((c) => c.slice(0, 2).join(' '));
    assert.deepEqual(verbs, ['pr view'], 'no close, delete or cache call');
  }
  assert.equal(loadState(state).canaries[0].state, 'open');
});

test('cleanup refuses to close or delete a reused branch whose live head is not recorded', (t) => {
  for (const view of [
    { number: 7, state: 'OPEN', headRefName: 'ci-setup/canary', isCrossRepository: false },
    { number: 7, state: 'CLOSED', headRefName: 'ci-setup/canary', isCrossRepository: false },
  ]) {
    const dir = tmp(t);
    const state = writeState(dir);
    // A later session pushed its own commit to the reused branch.
    const fake = fakeGhSetup(dir, cleanupRules(view, 'c'.repeat(40)));
    const r = cli(['cleanup', '--canary', '7', '--state', state], { ...gitEnv(dir), ...fake.env });
    assert.equal(r.code, 1);
    assert.match(r.out.results[0].error, /not a commit the state file records/);
    const verbs = fake.calls().map((c) => c.slice(0, 2).join(' '));
    assert.ok(!verbs.includes('pr close'), 'no close with --delete-branch');
    assert.ok(!fake.calls().some((c) => c[0] === 'api' && c[2] === 'DELETE'), 'no branch delete');
    assert.ok(!fake.calls().some((c) => c[0] === 'cache'), 'no cache delete');
  }
});

test('cleanup is idempotent', (t) => {
  const dir = tmp(t);
  const state = writeState(dir);
  const view = { number: 7, state: 'OPEN', headRefName: 'ci-setup/canary', isCrossRepository: false };
  const fake = fakeGhSetup(dir, cleanupRules(view));
  const e = { ...gitEnv(dir), ...fake.env };
  const first = cli(['cleanup', '--canary', '7', '--state', state], e);
  assert.equal(first.code, 0, JSON.stringify(first.out));
  assert.deepEqual(first.out.results[0].steps, ['closed', 'branch deleted', 'merge-ref caches deleted']);
  const cache = fake.calls().find((c) => c[0] === 'cache');
  assert.deepEqual(cache, ['cache', 'delete', '--all', '--ref', 'refs/pull/7/merge', '--repo', REPO, '--succeed-on-no-caches']);
  assert.ok(fake.calls().some((c) => c[3] === '/repos/o/r/git/refs/heads/ci-setup/canary'));
  assert.equal(loadState(state).canaries[0].state, 'closed');

  fake.setRules(cleanupRules({ ...view, state: 'CLOSED' }).map((r) => (r.seq ? { match: r.match, ...included(422, '{}') } : r)));
  const before = fake.calls().length;
  const second = cli(['cleanup', '--canary', '7', '--state', state], e);
  assert.equal(second.code, 0, JSON.stringify(second.out));
  assert.deepEqual(second.out.results[0].steps, ['already closed', 'branch already gone', 'merge-ref caches deleted']);
  assert.ok(!fake.calls().slice(before).some((c) => c[1] === 'close'));
});

test('cleanup --all adopts only open PRs and branches whose head the state file records', (t) => {
  const dir = tmp(t);
  const ours = '1'.repeat(40);
  const journaled = '2'.repeat(40);
  const moved = '3'.repeat(40);
  const noPr = (branch, sha) => ({ pr: null, branch, base_sha: 'b'.repeat(40), shape: 'typescript', layout: LAYOUTS.PUBLIC,
    jobs: [], state: 'open', cases: [{ id: 'a', sha, run_id: null, run_ids: [], paths: [], state: 'pushed' }] });
  const state = writeState(dir, { sha: 'a'.repeat(40), pr: 5, extra: [
    // No PR number in the state: the PR list finds PR 9 by its recorded head.
    noPr('ci-setup/canary-x', ours),
    noPr('ci-setup/canary-2', journaled),
    noPr('ci-setup/canary-3', journaled),
    noPr('ci-setup/canary-4', journaled),
  ] });
  const heads = { 'ci-setup/canary-2': journaled, 'ci-setup/canary-3': moved };
  const calls = [];
  const run = (args) => {
    calls.push(args);
    const s = args.slice(0, 2).join(' ');
    if (s === 'pr list') {
      return { status: 0, stdout: JSON.stringify([
        { number: 9, headRefName: 'ci-setup/canary-x', headRefOid: ours },
        { number: 11, headRefName: 'ci-setup/canary', headRefOid: 'e'.repeat(40) },
        { number: 3, headRefName: 'feat/y', headRefOid: ours },
      ]), stderr: '' };
    }
    if (s === 'pr view') {
      const n = Number(args[2]);
      return { status: 0, stdout: JSON.stringify({ number: n, state: n === 5 ? 'CLOSED' : 'OPEN', headRefName: n === 5 ? 'ci-setup/canary' : 'ci-setup/canary-x', isCrossRepository: false }), stderr: '' };
    }
    if (s === 'pr close' || s === 'cache delete') return { status: 0, stdout: '', stderr: '' };
    if (args[0] === 'api' && args[2] === 'GET') {
      const branch = args[3].replace('/repos/o/r/git/ref/heads/', '');
      if (!heads[branch]) return { status: 1, stdout: 'HTTP/2.0 404 X\n\n{"message":"Not Found"}', stderr: '' };
      return { status: 0, stdout: `HTTP/2.0 200 OK\n\n${JSON.stringify({ object: { sha: heads[branch] } })}`, stderr: '' };
    }
    if (args[0] === 'api' && args[2] === 'DELETE') return { status: 0, stdout: 'HTTP/2.0 204 X\n\n', stderr: '' };
    throw new Error('unexpected ' + args.join(' '));
  };
  const r = cleanup({ gh: makeGh({ run }), statePath: state, all: true });
  assert.deepEqual(calls.filter((c) => c[1] === 'close').map((c) => c[2]), ['9'], 'PR 11 has an unrecorded head and stays open');
  assert.ok(r.results.some((x) => x.pr === 11 && /left open/.test(x.steps[0])));
  const deletes = calls.filter((c) => c[2] === 'DELETE').map((c) => c[3]);
  assert.ok(deletes.includes('/repos/o/r/git/refs/heads/ci-setup/canary-2'), 'a journaled branch at its recorded head is deleted');
  assert.ok(!deletes.includes('/repos/o/r/git/refs/heads/ci-setup/canary-3'), 'a branch that moved is kept');
  assert.ok(!deletes.some((p) => p.includes('agent-probe')), 'agent-probe is never deleted unless recorded');
  assert.equal(r.code, 1, 'the refused branch fails the cleanup');
  assert.match(r.results.find((x) => x.branch === 'ci-setup/canary-3').error, /not a commit the state file records/);
  const after = loadState(state).canaries;
  assert.deepEqual(after.map((c) => c.state), ['closed', 'closed', 'closed', 'open', 'closed']);
});

test('cases: slice-1 ids, shapes and expectations per layout', () => {
  assert.deepEqual(caseIds(), ['a', 'b', 'd', 'e', 'f']);
  assert.deepEqual(caseIdsFor('typescript'), ['a', 'b', 'd', 'e', 'f']);
  assert.deepEqual(caseIdsFor('docs-repo'), ['a', 'b', 'e']);
  assert.deepEqual(caseIdsFor('python'), ['a', 'b', 'd', 'e', 'f']);
  assert.deepEqual(caseIdsFor('rust'), ['a', 'b', 'd', 'e', 'f']);
  for (const id of OUT_OF_SLICE) assert.throws(() => buildCase(id, { shape: 'typescript', layout: LAYOUTS.PUBLIC }), /out of slice 1/);
  assert.throws(() => buildCase('d', { shape: 'docs-repo', layout: LAYOUTS.PUBLIC }), /does not apply/);
  for (const shape of ['typescript', 'docs-repo', 'python', 'rust']) {
    for (const layout of [LAYOUTS.PUBLIC, LAYOUTS.PRIVATE]) {
      for (const id of caseIdsFor(shape)) {
        const b = buildCase(id, { shape, layout, testRunner: RUNNER[shape] });
        assert.deepEqual(Object.keys(b.expect), JOBS[shape][layout]);
        assert.ok(b.changes.length > 0);
      }
    }
  }
  // Case d plants a test for the repo's runner, and is not run for an unknown one.
  const vitestD = buildCase('d', { shape: 'typescript', layout: LAYOUTS.PUBLIC, testRunner: 'vitest' });
  assert.match(vitestD.changes[0].content, /from "vitest"/);
  const jestD = buildCase('d', { shape: 'typescript', layout: LAYOUTS.PUBLIC, testRunner: 'jest' });
  assert.ok(!jestD.changes[0].content.includes('vitest'));
  assert.equal(jestD.notRun, null);
  const pytestD = buildCase('d', { shape: 'python', layout: LAYOUTS.PUBLIC, testRunner: 'pytest' });
  assert.equal(pytestD.changes[0].path, 'tests/test_ci_setup_canary.py');
  assert.match(pytestD.changes[0].content, /^def test_ci_setup_canary_fails_on_purpose\(\) -> None:$/m);
  // Strict rule sets: no comparison of constants or magic value (PLR0133, PLR2004), and a PEP 723
  // block, which ruff's INP001 skips, in each Python file that must pass lint.
  assert.doesNotMatch(pytestD.changes[0].content, /\bassert\b/);
  for (const id of ['a', 'd']) {
    const b = buildCase(id, { shape: 'python', layout: LAYOUTS.PUBLIC, testRunner: 'pytest' });
    assert.match(b.changes[0].content, /^# \/\/\/ script\n# dependencies = \[\]\n# \/\/\/\n"""/, id);
  }
  assert.deepEqual(pytestD.expectSteps.map((s) => `${s.job}/${s.step}/${s.conclusion}`), ['test/install/success', 'test/unit/failure']);
  // A runner that the shape has no test for: the case is not run, never pushed with no content.
  assert.match(buildCase('d', { shape: 'python', layout: LAYOUTS.PUBLIC, testRunner: 'vitest' }).notRun, /plants no vitest test in a python repo/);
  assert.match(buildCase('d', { shape: 'typescript', layout: LAYOUTS.PUBLIC, testRunner: 'pytest' }).notRun, /plants no pytest test in a typescript repo/);
  const pyLint = buildCase('b', { shape: 'python', layout: LAYOUTS.PUBLIC });
  assert.deepEqual(pyLint.expectSteps.map((s) => `${s.job}/${s.step}/${s.conclusion}`), ['lint/install/success', 'lint/ruff/failure']);
  const unknownD = buildCase('d', { shape: 'typescript', layout: LAYOUTS.PUBLIC });
  assert.match(unknownD.notRun, /no known test runner/);
  assert.deepEqual(unknownD.changes, []);
  for (const id of ['b', 'd']) {
    assert.match(buildCase(id, { shape: 'typescript', layout: LAYOUTS.PRIVATE, testRunner: 'vitest', forcedOffFlags: ['code'] }).notRun, /code flag off/);
  }
  // Case a: a source change skips the workflows job in every shape.
  for (const shape of ['typescript', 'docs-repo', 'python', 'rust']) assert.equal(buildCase('a', { shape, layout: LAYOUTS.PUBLIC }).expect.workflows, 'skipping', shape);
  // Case f proves the workflows job in a dormant stack too: the code jobs skip, and the step
  // that needs the code flag must conclude skipped.
  const steps = (b) => b.expectSteps.map((s) => `${s.job}/${s.step}/${s.conclusion}`);
  const dormant = { forcedOffFlags: ['code', 'e2e', 'deps'] };
  const fPub = buildCase('f', { shape: 'python', layout: LAYOUTS.PUBLIC, ...dormant });
  assert.equal(fPub.notRun, null);
  assert.deepEqual(fPub.expect, { classify: 'pass', lint: 'pass', test: 'skipping', workflows: 'pass', 'ci-ok': 'pass' });
  assert.deepEqual(steps(fPub), ['workflows/workflow lint/success']);
  const fPriv = buildCase('f', { shape: 'typescript', layout: LAYOUTS.PRIVATE, ...dormant });
  assert.equal(fPriv.notRun, null);
  assert.deepEqual(fPriv.expect, { check: 'pass', e2e: 'skipping', 'ci-ok': 'pass' });
  assert.deepEqual(steps(fPriv), ['check/check:base/success', 'check/check:stack/skipped']);
  // A code guard that regressed: check:stack ran and passed, and the case fails.
  const ran = [{ name: 'check', steps: [{ name: 'check:base (secrets)', conclusion: 'success' }, { name: 'check:stack (install, lint)', conclusion: 'success' }] }];
  assert.deepEqual(compareSteps(fPriv, ran), ['step "check:stack (install, lint)" of job check: expected skipped, got success']);
  assert.deepEqual(compareSteps(fPriv, [{ ...ran[0], steps: [ran[0].steps[0], { ...ran[0].steps[1], conclusion: 'skipped' }] }]), []);
  assert.deepEqual(steps(buildCase('f', { shape: 'typescript', layout: LAYOUTS.PRIVATE })), ['check/check:base/success', 'check/check:stack/success']);
  // A dormant Rust stack: the same expectations in both layouts.
  const rf = (layout, opts = {}) => buildCase('f', { shape: 'rust', layout, testRunner: 'nextest', ...opts });
  assert.equal(rf(LAYOUTS.PUBLIC, dormant).notRun, null);
  assert.deepEqual(rf(LAYOUTS.PUBLIC, dormant).expect, { classify: 'pass', lint: 'pass', test: 'skipping', workflows: 'pass', 'ci-ok': 'pass' });
  assert.deepEqual(steps(rf(LAYOUTS.PUBLIC, dormant)), ['workflows/workflow lint/success']);
  assert.deepEqual(steps(rf(LAYOUTS.PRIVATE, dormant)), ['check/check:base/success', 'check/check:stack/skipped']);
  assert.deepEqual(steps(rf(LAYOUTS.PRIVATE)), ['check/check:base/success', 'check/check:stack/success']);
  assert.equal(buildCase('b', { shape: 'docs-repo', layout: LAYOUTS.PUBLIC, forcedOffFlags: ['code'] }).notRun !== null, true);
  const noE2e = buildCase('f', { shape: 'typescript', layout: LAYOUTS.PUBLIC, jobs: ['classify', 'lint', 'test', 'workflows', 'ci-ok'] });
  assert.ok(!('e2e' in noE2e.expect));
  assert.deepEqual(noE2e.mustRun, ['test', 'workflows']);
  assert.equal(buildCase('b', { shape: 'docs-repo', layout: LAYOUTS.PRIVATE }).expect.check, 'fail');
  assert.equal(buildCase('e', { shape: 'typescript', layout: LAYOUTS.PRIVATE }).expect.e2e, 'skipping');
  assert.equal(compareBuckets(buildCase('a', { shape: 'docs-repo', layout: LAYOUTS.PUBLIC }), {}).ok, false);
});

test('cases: rust files, crate placement and step expectations', () => {
  const rs = (id, opts = {}) => buildCase(id, { shape: 'rust', layout: LAYOUTS.PUBLIC, testRunner: 'nextest', ...opts });
  // Each case file is its own integration test target under tests/, so cases never share a path.
  assert.deepEqual(['a', 'b', 'd'].map((id) => rs(id).changes[0].path),
    ['tests/ci_setup_canary.rs', 'tests/ci_setup_canary_lint.rs', 'tests/ci_setup_canary_fails.rs']);
  assert.deepEqual(['a', 'b', 'd'].map((id) => rs(id, { crate: 'crates/core' }).changes[0].path),
    ['crates/core/tests/ci_setup_canary.rs', 'crates/core/tests/ci_setup_canary_lint.rs', 'crates/core/tests/ci_setup_canary_fails.rs']);
  assert.equal(rs('d', { crate: './crates/core' }).changes[0].path, 'crates/core/tests/ci_setup_canary_fails.rs');
  // Docs and workflow files stay at the repo root.
  assert.equal(rs('e', { crate: 'crates/core' }).changes[0].path, 'docs/ci-setup-canary.md');
  assert.equal(rs('f', { crate: 'crates/core' }).changes[0].path, '.github/workflows/ci.yml');
  // The files that must pass lint keep their tests in a #[cfg(test)] module, and case d fails
  // through Err, not a panic or an assertion.
  for (const id of ['a', 'd']) assert.match(rs(id).changes[0].content, /^\/\/! ci-setup canary: [^\n]+\.\n\n#\[cfg\(test\)\]\nmod ci_setup_canary \{\n/, id);
  assert.doesNotMatch(rs('d').changes[0].content, /panic!|assert/);
  assert.match(rs('b').changes[0].content, /^use std::collections::HashMap;$/m);
  // No crate takes the case files: a, b and d are not run and push nothing; e and f still run.
  for (const id of ['a', 'b', 'd']) {
    assert.match(rs(id, { crate: null }).notRun, /autotests/, id);
    assert.deepEqual(rs(id, { crate: null }).changes, []);
  }
  for (const id of ['e', 'f']) assert.equal(rs(id, { crate: null }).notRun, null, id);
  assert.match(rs('d', { testRunner: 'pytest' }).notRun, /plants no pytest test in a rust repo/);
  // Steps: lint fails in clippy and rustfmt; case d passes the unit step and fails integration.
  const steps = (b) => b.expectSteps.map((s) => `${s.job}/${s.step}/${s.conclusion}`);
  assert.deepEqual(steps(rs('b')), ['lint/install/success', 'lint/clippy and rustfmt/failure']);
  assert.deepEqual(steps(rs('d')), ['test/install/success', 'test/unit/success', 'test/integration/failure']);
  assert.deepEqual(steps(rs('d', { layout: LAYOUTS.PRIVATE })), ['check/check:base/success', 'check/check:stack/failure']);
  assert.deepEqual(Object.keys(rs('a').expect), JOBS.rust[LAYOUTS.PUBLIC]);
  assert.equal(rs('d').expect.test, 'fail');
  assert.match(rs('b', { forcedOffFlags: ['code'] }).notRun, /code flag off/);
  // A zero test baseline: case a plants a target without a test; above 0 or unknown, a test.
  assert.doesNotMatch(rs('a', { minTests: 0 }).changes[0].content, /#\[test\]/);
  for (const minTests of [1, null]) assert.match(rs('a', { minTests }).changes[0].content, /#\[test\]/);
  assert.equal(rs('d', { minTests: 0 }).changes[0].content, rs('d').changes[0].content);
});

test('rustCaseCrate picks the root package or the first member with autotests on', () => {
  const m = (p, autotests = true) => ({ path: p, autotests });
  assert.equal(rustCaseCrate({ root_manifest: 'package', members: [m('.'), m('crates/a')] }), '.');
  assert.equal(rustCaseCrate({ root_manifest: 'package-workspace', members: [m('.', false), m('crates/a', false), m('crates/b')] }), 'crates/b');
  assert.equal(rustCaseCrate({ root_manifest: 'virtual', members: [m('crates/a', false)] }), null);
  assert.equal(rustCaseCrate({ root_manifest: 'virtual', members: [] }), null);
  // No Cargo.toml yet (a Declared rust stack): the root, while the code flag stays off.
  assert.equal(rustCaseCrate(null), '.');
  // What discover records for such a repo (discover.test.mjs checks the real output).
  assert.equal(rustCaseCrate({ root_manifest: null, members: [] }), '.');
  for (const bad of ['', '/abs', '../x', 'a/../b', 'a/', 'a\\b']) assert.throws(() => checkCrateDir(bad), /bad crate directory/, bad);
  assert.equal(checkCrateDir('./crates/core'), 'crates/core');
});

test('the Canary PR body has the ship-pr shape and at most 250 words', () => {
  const body = fs.readFileSync(BODY_FILE, 'utf8');
  const headings = body.split('\n').filter((l) => l.startsWith('## '));
  assert.deepEqual(headings, ['## tl;dr', '## The Problem', '## The Solution', '## Risk', '## Validation', '## Deferrals']);
  assert.ok(body.startsWith('## tl;dr\n'));
  const words = body.split(/\s+/).filter(Boolean).length;
  assert.ok(words <= 250, `${words} words`);
  assert.match(body, /Do not merge/);
});
