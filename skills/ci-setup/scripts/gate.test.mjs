// Tests for the Gate (assets/ci/gate.mjs). A fake `mise` placed first on PATH logs each call.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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
if (args[0] === 'exec' && process.env.FAKE_MISE_EXEC === '1') {
  const r = require('node:child_process').spawnSync(args[2], args.slice(3), { stdio: 'inherit' });
  process.exit(r.status === null ? 1 : r.status);
}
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
  const env = { ...process.env, ...GIT_ENV, PATH: `${bin}${delimiter}${process.env.PATH}`, FAKE_MISE_LOG: join(dir, 'mise.log'), FAKE_GITLEAKS_LOG: join(dir, 'gitleaks.log') };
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
  // Put a fake gitleaks first on PATH (with FAKE_MISE_EXEC=1, mise exec runs it). Each call of
  // seen() returns the sorted file lists of the scans since the last call.
  const fakeScanner = () => {
    writeFileSync(join(bin, 'gitleaks'), FAKE_GITLEAKS);
    chmodSync(join(bin, 'gitleaks'), 0o755);
  };
  const seen = () => {
    const f = env.FAKE_GITLEAKS_LOG;
    const scans = existsSync(f) ? readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    rmSync(f, { force: true });
    return scans;
  };
  return { root, dir, env, git, change, gate, stubClassifier, fakeScanner, seen };
}

// A fake gitleaks: `gitleaks dir` logs the files below its working directory and fails when one
// holds the marker FAKE-CREDENTIAL. Only the Gate's own scan calls it (through mise exec).
const FAKE_GITLEAKS = `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const files = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push(path.relative('.', p)); } };
walk('.');
files.sort();
fs.appendFileSync(process.env.FAKE_GITLEAKS_LOG, JSON.stringify(files) + '\\n');
process.exit(files.some((f) => fs.readFileSync(f, 'utf8').includes('FAKE-CREDENTIAL')) ? 1 : 0);
`;

const ALL_TS = ['secrets', 'lint-docs', 'lint-workflows', 'install', 'lint', 'typecheck', 'test',
  'test-integration', 'test-baseline', 'build', 'audit', 'e2e'];
// Without a base the Gate does not call `mise run secrets`: its own scan of the files that git
// lists stands in for the task.
const NO_BASE_TS = ALL_TS.filter((x) => x !== 'secrets');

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
  // The secrets task scans commits; the Gate then scans the files that are not committed once, through mise exec.
  assert.equal(r.execs.length, 1);
  assert.deepEqual(r.execs[0].slice(0, 4), ['exec', '--', 'sh', '-c']);
  assert.match(r.execs[0][4], /gitleaks dir --redact --exit-code 1 \.$/);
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
  assert.deepEqual(r.tasks, NO_BASE_TS);
  assert.equal(r.execs.length, 1, 'the scan of the files that git lists');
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
  assert.deepEqual(r.tasks, NO_BASE_TS);
  assert.equal(r.execs.length, 1);
});

test('--dry-run --json prints the list and runs nothing', (t) => {
  const s = setup(t);
  s.change('docs/x.md');
  const r = s.gate(['--base-ref', 'main', '--dry-run', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.tasks, []);
  const out = JSON.parse(r.stdout);
  assert.deepEqual(out.run, ['secrets', 'lint-docs']);
  assert.equal(out.worktree_scan, 'uncommitted');
  assert.equal(JSON.parse(s.gate(['--all', '--dry-run', '--json']).stdout).worktree_scan, 'all');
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

test('the Gate fails on a token in an untracked file before the first commit; an ignored file is not scanned (skips without gitleaks)', (t) => {
  if (spawnSync('gitleaks', ['version']).status !== 0) { t.skip('gitleaks is not on PATH'); return; }
  const s = setup(t);
  // Nothing is committed on the branch, so the range scan of the secrets task has no commit to read.
  writeFileSync(join(s.root, '.gitignore'), 'ignored/\n');
  mkdirSync(join(s.root, 'ignored'));
  writeFileSync(join(s.root, 'ignored', 'token.txt'), `token = "${fakeGithubToken()}"\n`);
  const clean = s.gate(['--base-ref', 'main'], { FAKE_MISE_EXEC: '1' });
  assert.equal(clean.status, 0, clean.stderr);
  writeFileSync(join(s.root, 'notes.txt'), `token = "${fakeGithubToken()}"\n`);
  const r = s.gate(['--base-ref', 'main', '--json'], { FAKE_MISE_EXEC: '1' });
  assert.equal(r.status, 1, r.stderr);
  assert.ok(r.tasks.includes('secrets'), 'the range scan still runs');
  assert.match(r.stderr, /the secret scan of the files that are not committed failed \(exit 1\)/);
  const secrets = JSON.parse(r.stdout).results.find((x) => x.task === 'secrets');
  assert.deepEqual([secrets.status, secrets.worktree], ['failed', 'failed']);
});

// The Gate's own secret scan: no scan reads an ignored file, and with a base no scan reads a
// committed file again (the secrets task scanned the commits of the range).
test('secret scan: an ignored credential never fails the Gate; an untracked one fails it, with and without a base', (t) => {
  const s = setup(t);
  s.fakeScanner();
  writeFileSync(join(s.root, '.gitignore'), 'ignored/\n.env\n');
  s.git('add', '.gitignore');
  s.git('commit', '-q', '-m', 'ignore');
  mkdirSync(join(s.root, 'ignored'));
  writeFileSync(join(s.root, 'ignored', 'token.txt'), 'FAKE-CREDENTIAL\n');
  writeFileSync(join(s.root, '.env'), 'FAKE-CREDENTIAL\n');
  for (const args of [['--base-ref', 'main'], ['--all']]) {
    const clean = s.gate([...args, '--json'], { FAKE_MISE_EXEC: '1' });
    assert.equal(clean.status, 0, `${args}: ${clean.stderr}`);
    const [scan] = s.seen();
    assert.ok(!scan.some((f) => f.startsWith('ignored') || f === '.env'), `${args}: ${scan}`);
  }
  writeFileSync(join(s.root, 'notes.txt'), 'FAKE-CREDENTIAL\n');
  for (const args of [['--base-ref', 'main'], ['--all']]) {
    const r = s.gate([...args, '--json'], { FAKE_MISE_EXEC: '1' });
    assert.equal(r.status, 1, `${args}: ${r.stderr}`);
    const secrets = JSON.parse(r.stdout).results.find((x) => x.task === 'secrets');
    assert.deepEqual([secrets.status, secrets.worktree], ['failed', 'failed'], String(args));
    assert.ok(s.seen()[0].includes('notes.txt'), String(args));
  }
});

test('secret scan: with a base the Gate scans only the files that are not committed; without one, every file that git lists', (t) => {
  const s = setup(t);
  s.fakeScanner();
  // On the branch: one committed change, one staged file, one change in the working tree, one
  // untracked file. src/a.ts and the committed change are not scanned again with a base.
  s.change('docs/committed.md');
  // A committed gitleaks config and ignore file: the scan copies them so their rules apply.
  writeFileSync(join(s.root, '.gitleaks.toml'), '[extend]\nuseDefault = true\n');
  writeFileSync(join(s.root, '.gitleaksignore'), '\n');
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'committed');
  s.change('staged.txt');
  s.git('add', 'staged.txt');
  s.change('README.md');
  s.change('untracked.txt');
  const based = s.gate(['--base-ref', 'main'], { FAKE_MISE_EXEC: '1' });
  assert.equal(based.status, 0, based.stderr);
  assert.ok(based.tasks.includes('secrets'), 'the secrets task scans the commits of the range');
  assert.deepEqual(s.seen(), [['.gitleaks.toml', '.gitleaksignore', 'README.md', 'staged.txt', 'untracked.txt']]);
  const all = s.gate(['--all'], { FAKE_MISE_EXEC: '1' });
  assert.equal(all.status, 0, all.stderr);
  assert.ok(!all.tasks.includes('secrets'), 'no secrets task without a base');
  const [scan] = s.seen();
  for (const f of ['README.md', 'docs/committed.md', 'src/a.ts', 'staged.txt', 'untracked.txt', 'package.json']) assert.ok(scan.includes(f), f);
});

test('secret scan: with a base the committed .gitleaks.toml applies to the files that are not committed (skips without gitleaks)', (t) => {
  if (spawnSync('gitleaks', ['version']).status !== 0) { t.skip('gitleaks is not on PATH'); return; }
  const s = setup(t);
  writeFileSync(join(s.root, '.gitleaks.toml'), "[extend]\nuseDefault = true\n\n[allowlist]\npaths = ['''^fixtures/''']\n");
  mkdirSync(join(s.root, 'fixtures'));
  writeFileSync(join(s.root, 'fixtures', 'token.txt'), 'placeholder\n');
  s.git('add', '-A');
  s.git('commit', '-q', '-m', 'config');
  writeFileSync(join(s.root, 'fixtures', 'token.txt'), `token = "${fakeGithubToken()}"\n`);
  const allowed = s.gate(['--base-ref', 'main'], { FAKE_MISE_EXEC: '1' });
  assert.equal(allowed.status, 0, allowed.stderr);
  writeFileSync(join(s.root, 'notes.txt'), `token = "${fakeGithubToken()}"\n`);
  const r = s.gate(['--base-ref', 'main'], { FAKE_MISE_EXEC: '1' });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stderr, /the secret scan of the files that are not committed failed \(exit 1\)/);
});

test('secret scan: a copy that cannot be made fails the secrets result with a note; the other tasks run and --json prints a result', (t) => {
  const s = setup(t);
  s.change('README.md');
  const cases = [['--base-ref', 'main'], ['--all']].map((args) => [args, { TMPDIR: join(s.dir, 'no-such-dir') }]);
  for (const [args, extraEnv] of cases) {
    const r = s.gate([...args, '--json'], extraEnv);
    assert.equal(r.status, 1, `${args}: ${r.stderr}`);
    assert.match(r.stderr, /gate: cannot copy the files for the secret scan: /, String(args));
    const out = JSON.parse(r.stdout);
    assert.deepEqual(out.results.find((x) => x.task === 'secrets').status, 'failed', String(args));
    assert.ok(out.results.find((x) => x.task === 'lint-docs').status === 'ok', String(args));
    assert.equal(r.execs.length, 0, 'no scan without the copy');
  }
  // An untracked file that cannot be read.
  if (process.getuid?.() !== 0) {
    writeFileSync(join(s.root, 'locked.txt'), 'x\n');
    chmodSync(join(s.root, 'locked.txt'), 0o000);
    const r = s.gate(['--base-ref', 'main', '--json']);
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /cannot copy the files for the secret scan: .*locked\.txt/);
    // locked.txt is an unknown path, so every task runs; only secrets fails.
    const results = JSON.parse(r.stdout).results;
    assert.deepEqual(results.filter((x) => x.status !== 'ok').map((x) => x.task), ['secrets']);
    assert.deepEqual(results.map((x) => x.task), ALL_TS);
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

test('SCAN_BASE: unset when there is no base (--all, missing ref), and the secrets task does not run', (t) => {
  const s = setup(t);
  s.change('README.md');
  const all = s.gate(['--all'], { SCAN_BASE: 'stale' });
  assert.equal(all.status, 0, all.stderr);
  assert.equal(all.scanBase['lint-docs'], null);
  assert.ok(!all.tasks.includes('secrets'));
  const missing = s.gate(['--base-ref', 'origin/does-not-exist'], { SCAN_BASE: 'stale' });
  assert.equal(missing.scanBase['lint-docs'], null);
  assert.ok(!missing.tasks.includes('secrets'));
});

test('--all applies requires: no Playwright config, no e2e task', (t) => {
  const s = setup(t, 'typescript', ['package.json', 'pnpm-lock.yaml', 'README.md', 'src/a.ts']);
  const r = s.gate(['--all']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.tasks, NO_BASE_TS.filter((x) => x !== 'e2e'));
  assert.match(r.stderr, /skipped by flags: e2e/);
});

test('fail open: a classifier that exits 1 runs every task and notes it', (t) => {
  const s = setup(t);
  s.change('README.md');
  s.stubClassifier("process.stderr.write('boom\\n'); process.exit(1);\n");
  const r = s.gate(['--base-ref', 'main']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(r.tasks, NO_BASE_TS);
  assert.match(r.stderr, /gate: classifier exited 1; every flag true/);
  assert.match(r.stderr, /boom/);
  assert.equal(r.scanBase['lint-docs'], null);
});

test('fail open: a classifier that prints invalid output runs every task and notes it', (t) => {
  const s = setup(t);
  s.change('README.md');
  const outputs = ['not-json', '{}', 'code=true\n', 'code=yes\ne2e=true\ndocs=true\nworkflows=true\ndeps=true\n'];
  for (const out of outputs) {
    s.stubClassifier(`process.stdout.write(${JSON.stringify(out)});\n`);
    const r = s.gate(['--base-ref', 'main']);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(r.tasks, NO_BASE_TS, out);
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
