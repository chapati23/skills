// Tests for the Gate (assets/ci/gate.mjs). A fake `mise` placed first on PATH logs each call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GATE_MAP } from './lib/constants.mjs';
import { taskList } from '../assets/ci/gate.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ASSETS = join(HERE, '..', 'assets', 'ci');

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
};

const FAKE_MISE = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(process.env.FAKE_MISE_LOG, JSON.stringify(args) + '\\n');
if (args[0] === 'run') fs.appendFileSync(process.env.FAKE_MISE_LOG + '.env', JSON.stringify([args[1], process.env.SCAN_BASE ?? null]) + '\\n');
// mise exec -- CMD...: with FAKE_MISE_EXEC=1 run CMD from PATH (the real gitleaks), else pass.
// FAKE_MISE_EXEC_FAIL=staged or unstaged fails that scan of the Gate with exit 1.
if (args[0] === 'exec' && process.env.FAKE_MISE_EXEC === '1') {
  const r = require('node:child_process').spawnSync(args[2], args.slice(3), { stdio: 'inherit' });
  process.exit(r.status === null ? 1 : r.status);
}
if (args[0] === 'exec' && process.env.FAKE_MISE_EXEC_FAIL === (args.includes('--staged') ? 'staged' : 'unstaged')) process.exit(1);
const fail = (process.env.FAKE_MISE_FAIL || '').split(',').filter(Boolean);
const kill = (process.env.FAKE_MISE_KILL || '').split(',').filter(Boolean);
if (args[0] === 'run' && kill.includes(args[1])) process.kill(process.pid, 'SIGKILL');
process.exit(args[0] === 'run' && fail.includes(args[1]) ? 3 : 0);
`;

function setup(t, shape = 'typescript', files = ['package.json', 'pnpm-lock.yaml', 'playwright.config.ts', 'README.md', 'src/a.ts']) {
  const dir = mkdtempSync(join(tmpdir(), 'gate-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const root = join(dir, 'repo');
  const bin = join(dir, 'bin');
  mkdirSync(join(root, '.github', 'ci'), { recursive: true });
  mkdirSync(bin);
  for (const f of ['classify.mjs', 'gate.mjs']) copyFileSync(join(ASSETS, f), join(root, '.github', 'ci', f));
  copyFileSync(join(ASSETS, 'config', shape, 'classify.json'), join(root, '.github', 'ci', 'classify.json'));
  for (const f of files) {
    mkdirSync(dirname(join(root, f)), { recursive: true });
    writeFileSync(join(root, f), 'x\n');
  }
  writeFileSync(join(bin, 'mise'), FAKE_MISE);
  chmodSync(join(bin, 'mise'), 0o755);
  const env = { ...process.env, ...GIT_ENV, PATH: `${bin}${delimiter}${process.env.PATH}`, FAKE_MISE_LOG: join(dir, 'mise.log') };
  const git = (...args) => execFileSync('git', args, { cwd: root, env, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('add', '-A');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'work');
  const change = (rel) => {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), `changed ${rel}\n`);
  };
  const gate = (args, extraEnv = {}) => {
    const r = spawnSync(process.execPath, [join(root, '.github', 'ci', 'gate.mjs'), ...args],
      { cwd: root, env: { ...env, ...extraEnv }, encoding: 'utf8' });
    const read = (f) => (existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
    const log = read(env.FAKE_MISE_LOG);
    const scanBase = Object.fromEntries(read(`${env.FAKE_MISE_LOG}.env`));
    rmSync(env.FAKE_MISE_LOG, { force: true });
    rmSync(`${env.FAKE_MISE_LOG}.env`, { force: true });
    const runs = log.filter((a) => a[0] === 'run');
    return { ...r, calls: log, runs, tasks: runs.map((a) => a[1]), execs: log.filter((a) => a[0] === 'exec'), scanBase };
  };
  // Replace the Classifier next to gate.mjs with a stub script.
  const stubClassifier = (body) => writeFileSync(join(root, '.github', 'ci', 'classify.mjs'), body);
  return { root, dir, env, git, change, gate, stubClassifier };
}

const ALL_TS = ['secrets', 'lint-docs', 'lint-workflows', 'install', 'lint', 'typecheck', 'test',
  'test-integration', 'test-baseline', 'build', 'audit', 'e2e'];

test('taskList: always first, flag order, no duplicates', () => {
  const { run, skipped } = taskList(GATE_MAP.typescript, { code: false, e2e: true });
  assert.deepEqual(run, ['secrets', 'lint-docs', 'install', 'e2e']);
  assert.ok(skipped.includes('lint') && !skipped.includes('install'));
  assert.deepEqual(taskList(GATE_MAP.typescript, {}, { all: true }).run, ALL_TS);
});

test('README-only change runs only the always tasks', (t) => {
  const s = setup(t);
  s.change('README.md');
  const r = s.gate(['--base-ref', 'main']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.tasks, ['secrets', 'lint-docs']);
  assert.ok(r.runs.every((a) => a.length === 2), 'each task call is `mise run <task>`');
  // After the secrets task, the Gate scans the staged and the unstaged changes through mise exec.
  assert.deepEqual(r.execs.map((a) => a.slice(0, 5).join(' ')), ['exec -- gitleaks git --pre-commit', 'exec -- gitleaks git --pre-commit']);
  assert.deepEqual(r.execs.map((a) => a.includes('--staged')), [true, false]);
  assert.match(r.stderr, /all 2 tasks passed/);
});

test('src change runs the code and e2e tasks', (t) => {
  const s = setup(t);
  s.change('src/a.ts');
  const r = s.gate(['--base-ref', 'main']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.tasks, ['secrets', 'lint-docs', 'install', 'lint', 'typecheck', 'test',
    'test-integration', 'test-baseline', 'build', 'e2e']);
});

test('--all runs every task once', (t) => {
  const s = setup(t);
  s.change('README.md');
  const r = s.gate(['--all', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.tasks, ALL_TS);
  assert.equal(r.execs.length, 2, 'the scans of the staged and the unstaged changes');
  assert.deepEqual(JSON.parse(r.stdout).results.map((x) => x.task), ALL_TS);
  assert.equal(new Set(r.tasks).size, r.tasks.length, 'no task runs twice');
});

test('a failing task does not stop the others; exit 1', (t) => {
  const s = setup(t);
  s.change('assets/logo.png');
  const r = s.gate(['--base-ref', 'main'], { FAKE_MISE_FAIL: 'lint,secrets' });
  assert.equal(r.status, 1);
  assert.deepEqual(r.tasks, ALL_TS);
  assert.match(r.stderr, /FAIL lint .*exit 3/);
  assert.match(r.stderr, /FAIL secrets/);
  assert.match(r.stderr, /2 of 12 tasks failed/);
});

test('an unknown path runs everything', (t) => {
  const s = setup(t);
  s.change('assets/logo.png');
  const r = s.gate(['--base-ref', 'main', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.tasks, ALL_TS);
  const out = JSON.parse(r.stdout);
  assert.equal(out.results.length, ALL_TS.length);
});

test('a missing base ref runs everything', (t) => {
  const s = setup(t);
  s.change('README.md');
  const r = s.gate(['--base-ref', 'origin/does-not-exist']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.tasks, ALL_TS);
  assert.equal(r.execs.length, 2);
});

test('--dry-run --json prints the list and runs nothing', (t) => {
  const s = setup(t);
  s.change('docs/x.md');
  const r = s.gate(['--base-ref', 'main', '--dry-run', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.tasks, []);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.run, ['secrets', 'lint-docs']);
  assert.deepEqual(out.worktree_scan, ['staged', 'unstaged']);
  assert.equal(out.flags.docs, true);
});

test('docs-repo shape: a shell change runs lint-shell and lint-skills', (t) => {
  const s = setup(t, 'docs-repo', ['README.md', 'skills/demo/SKILL.md', 'bin/run.sh']);
  s.change('bin/run.sh');
  const r = s.gate(['--base-ref', 'main']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.tasks, ['secrets', 'lint-docs', 'lint-shell', 'lint-skills']);
});

// A token that gitleaks' default github-pat rule detects. It is built at run time, so this file
// holds no secret-looking literal (the same helper as in render.test.mjs).
function fakeGithubToken() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let body = '';
  for (let i = 0; i < 36; i++) body += alphabet[Math.floor(Math.random() * alphabet.length)];
  return ['gh', 'p_', body].join('');
}

// The Gate's scans with the real gitleaks (mise exec runs it). Nothing is committed on the
// branch, so the range scan of the secrets task has no commit to read.
function gitleaksSetup(t) {
  if (spawnSync('gitleaks', ['version']).status !== 0) { t.skip('gitleaks is not on PATH'); return null; }
  const s = setup(t);
  writeFileSync(join(s.root, '.gitignore'), 'ignored/\n');
  writeFileSync(join(s.root, '.gitleaks.toml'),
    "[extend]\nuseDefault = true\n\n[[rules]]\nid = 'owner-rule'\nregex = '''OWNER-KEY-[0-9]{12}'''\n\n[allowlist]\npaths = ['''^fixtures/''']\n");
  mkdirSync(join(s.root, 'fixtures'));
  mkdirSync(join(s.root, 'lib'));
  for (const f of ['fixtures/token.txt', 'lib/conf.txt', 'notes.txt']) writeFileSync(join(s.root, f), 'placeholder\n');
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'config');
  s.git('branch', '-q', '-f', 'main');
  const run = (args = ['--base-ref', 'main']) => s.gate([...args, '--json'], { FAKE_MISE_EXEC: '1' });
  const secrets = (r) => JSON.parse(r.stdout).results.find((x) => x.task === 'secrets');
  return { ...s, run, secrets };
}

test('secret scan: a staged token fails the Gate, also when the working tree no longer holds it (skips without gitleaks)', (t) => {
  const s = gitleaksSetup(t);
  if (!s) return;
  writeFileSync(join(s.root, 'notes.txt'), `token = "${fakeGithubToken()}"\n`);
  s.git('add', 'notes.txt');
  writeFileSync(join(s.root, 'notes.txt'), 'placeholder\n');
  const r = s.run();
  assert.equal(r.status, 1, r.stderr);
  assert.ok(r.tasks.includes('secrets'), 'the range scan still runs');
  assert.match(r.stderr, /the secret scan of the staged changes failed \(exit 1\)/);
  assert.doesNotMatch(r.stderr, /unstaged changes of tracked files failed/);
  assert.deepEqual([s.secrets(r).status, s.secrets(r).worktree], ['failed', 'failed']);
});

test('secret scan: an unstaged token in a tracked file fails the Gate; an untracked or ignored one does not until it is staged (skips without gitleaks)', (t) => {
  const s = gitleaksSetup(t);
  if (!s) return;
  mkdirSync(join(s.root, 'ignored'));
  writeFileSync(join(s.root, 'ignored', 'token.txt'), `token = "${fakeGithubToken()}"\n`);
  writeFileSync(join(s.root, 'untracked.txt'), `token = "${fakeGithubToken()}"\n`);
  const clean = s.run();
  assert.equal(clean.status, 0, clean.stderr);
  assert.equal(s.secrets(clean).worktree, 'ok');
  s.git('add', 'untracked.txt');
  const staged = s.run();
  assert.equal(staged.status, 1, staged.stderr);
  assert.match(staged.stderr, /the secret scan of the staged changes failed/);
  s.git('rm', '-q', '--cached', 'untracked.txt');
  writeFileSync(join(s.root, 'notes.txt'), `token = "${fakeGithubToken()}"\n`);
  const r = s.run();
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /the secret scan of the unstaged changes of tracked files failed \(exit 1\)/);
  assert.doesNotMatch(r.stderr, /the secret scan of the staged changes failed/);
});

test('secret scan: the repo .gitleaks.toml applies, the scan runs at the top of the checkout, and a symlinked directory is not followed (skips without gitleaks)', (t) => {
  const s = gitleaksSetup(t);
  if (!s) return;
  // A path allowlist of the repo covers fixtures/.
  writeFileSync(join(s.root, 'fixtures', 'token.txt'), `token = "${fakeGithubToken()}"\n`);
  s.git('add', '-A');
  // lib/ replaced by a symlink to a directory outside the checkout that holds a token.
  const outside = join(s.dir, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'conf.txt'), `token = "${fakeGithubToken()}"\n`);
  rmSync(join(s.root, 'lib'), { recursive: true });
  symlinkSync(outside, join(s.root, 'lib'));
  const clean = s.run();
  assert.equal(clean.status, 0, clean.stderr);
  // A rule that the owner added: the default rules do not match this key. The Gate runs from a
  // subdirectory and still scans the whole checkout.
  writeFileSync(join(s.root, 'notes.txt'), `note ${['OWNER', 'KEY', '123456789012'].join('-')}\n`);
  s.git('add', 'notes.txt');
  const r = spawnSync(process.execPath, [join(s.root, '.github', 'ci', 'gate.mjs'), '--base-ref', 'main'],
    { cwd: join(s.root, '.github'), env: { ...s.env, FAKE_MISE_EXEC: '1' }, encoding: 'utf8' });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /the secret scan of the staged changes failed/);
});

test('secret scan: on a branch with no commit the Gate scans the staged files and still runs the secrets task (skips without gitleaks)', (t) => {
  const s = gitleaksSetup(t);
  if (!s) return;
  s.git('checkout', '-q', '--orphan', 'fresh');
  const clean = s.run();
  assert.equal(clean.status, 0, clean.stderr);
  assert.ok(clean.tasks.includes('secrets'), 'the secrets task runs without a base');
  assert.equal(JSON.parse(clean.stdout).base, '');
  writeFileSync(join(s.root, 'new.txt'), `token = "${fakeGithubToken()}"\n`);
  s.git('add', 'new.txt');
  const r = s.run();
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /the secret scan of the staged changes failed/);
});

test('secret scan: a git config that sets color to always does not hide a staged token; the override of the Gate wins over a caller entry (skips without gitleaks)', (t) => {
  const s = gitleaksSetup(t);
  if (!s) return;
  writeFileSync(join(s.root, 'notes.txt'), `token = "${fakeGithubToken()}"\n`);
  s.git('add', 'notes.txt');
  s.git('config', 'color.ui', 'always');
  const r = s.run();
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /the secret scan of the staged changes failed \(exit 1\)/);
  s.git('config', '--unset', 'color.ui');
  const caller = s.gate(['--base-ref', 'main', '--json'],
    { FAKE_MISE_EXEC: '1', GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'color.diff', GIT_CONFIG_VALUE_0: 'always' });
  assert.equal(caller.status, 1, caller.stderr);
  assert.match(caller.stderr, /the secret scan of the staged changes failed \(exit 1\)/);
});

test('secret scan: a failed scan fails the secrets result with a note that names it; the other tasks run', (t) => {
  const s = setup(t);
  s.change('README.md');
  for (const [which, what] of [['staged', 'staged changes'], ['unstaged', 'unstaged changes of tracked files']]) {
    const r = s.gate(['--base-ref', 'main', '--json'], { FAKE_MISE_EXEC_FAIL: which });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, new RegExp(`the secret scan of the ${what} failed \\(exit 1\\)`));
    assert.equal(r.execs.length, 2, 'the other scan still runs');
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out.results.map((x) => [x.task, x.status, x.worktree]),
      [['secrets', 'failed', 'failed'], ['lint-docs', 'ok', undefined]]);
  }
});

test('mise missing from PATH exits 2', (t) => {
  const s = setup(t);
  const empty = join(s.dir, 'empty');
  mkdirSync(empty);
  const r = s.gate(['--all'], { PATH: empty });
  assert.equal(r.status, 2);
  assert.match(r.stderr, /mise is not on PATH/);
});

test('bad usage exits 2', (t) => {
  const s = setup(t);
  assert.equal(s.gate(['--nope']).status, 2);
});

test('SCAN_BASE: the local Gate passes the merge-base to the tasks; an inherited value is replaced', (t) => {
  const s = setup(t);
  const mb = s.git('rev-parse', 'main').trim();
  s.change('README.md');
  const r = s.gate(['--base-ref', 'main'], { SCAN_BASE: 'stale' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.scanBase, { secrets: mb, 'lint-docs': mb });
});

test('SCAN_BASE: unset when there is no base (--all, missing ref); the secrets task still runs', (t) => {
  const s = setup(t);
  s.change('README.md');
  const all = s.gate(['--all'], { SCAN_BASE: 'stale' });
  assert.equal(all.status, 0, all.stderr);
  assert.equal(all.scanBase.secrets, null);
  const missing = s.gate(['--base-ref', 'origin/does-not-exist'], { SCAN_BASE: 'stale' });
  assert.equal(missing.scanBase.secrets, null);
});

test('--all applies requires: no Playwright config, no e2e task', (t) => {
  const s = setup(t, 'typescript', ['package.json', 'pnpm-lock.yaml', 'README.md', 'src/a.ts']);
  const r = s.gate(['--all']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.tasks, ALL_TS.filter((x) => x !== 'e2e'));
  assert.match(r.stderr, /skipped by flags: e2e/);
});

test('fail open: a classifier that exits 1 runs every task and notes it', (t) => {
  const s = setup(t);
  s.change('README.md');
  s.stubClassifier("process.stderr.write('boom\\n'); process.exit(1);\n");
  const r = s.gate(['--base-ref', 'main']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.tasks, ALL_TS);
  assert.match(r.stderr, /gate: classifier exited 1; every flag true/);
  assert.match(r.stderr, /boom/);
  assert.equal(r.scanBase.secrets, null);
});

test('fail open: a classifier that prints invalid output runs every task and notes it', (t) => {
  const s = setup(t);
  s.change('README.md');
  const outputs = ['not-json', '{}', 'code=true\n', 'code=yes\ne2e=true\ndocs=true\nworkflows=true\ndeps=true\n'];
  for (const out of outputs) {
    s.stubClassifier(`process.stdout.write(${JSON.stringify(out)});\n`);
    const r = s.gate(['--base-ref', 'main']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.tasks, ALL_TS, out);
    assert.match(r.stderr, /gate: classifier printed no valid flags; every flag true/);
  }
});

test('a task killed by a signal counts as failed; exit 1', (t) => {
  const s = setup(t);
  s.change('README.md');
  const r = s.gate(['--base-ref', 'main'], { FAKE_MISE_KILL: 'lint-docs' });
  assert.equal(r.status, 1);
  assert.deepEqual(r.tasks, ['secrets', 'lint-docs']);
  assert.match(r.stderr, /FAIL lint-docs .*signal SIGKILL/);
  assert.match(r.stderr, /1 of 2 tasks failed/);
});
