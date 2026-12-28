import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runGit } from '../../../ci-setup/scripts/lib/signals.mjs';
import { plainTmpRoot } from '../../../ci-setup/tests/plain-tmp.mjs';
import { isFix, isRevert, readHistory, reviewGuide } from './history.mjs';

const GIT_ENV = {
  PATH: process.env.PATH,
  HOME: tmpdir(),
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

// Each git call gets a later commit date, so the log order does not depend on the clock.
let tick = 1700000000;

function git(dir, ...args) {
  tick += 60;
  const date = String(tick) + ' +0000';
  const r = spawnSync('git', [
    '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-C', dir, ...args,
  ], { encoding: 'utf8', env: { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } });
  assert.equal(r.status, 0, 'git ' + args.join(' ') + ': ' + r.stderr);
  return r.stdout;
}

function scratch(t, base = tmpdir()) {
  const dir = mkdtempSync(join(base, 'factory-audit-history-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function initRepo(t) {
  const dir = scratch(t);
  git(dir, 'init', '-q', '-b', 'main');
  return dir;
}

function commit(dir, subject, files) {
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '--allow-empty', '-m', subject);
}

const ODD = 'odd\nname "q".txt';

// 11 non-merge commits and one merge commit.
function buildHistory(t) {
  const dir = initRepo(t);
  commit(dir, 'chore: init', { 'a.txt': '0', 'b.txt': '0', 'c.txt': '0', 'd.txt': '0', 'e.txt': '0' });
  commit(dir, 'fix: x', { 'a.txt': '1' });
  commit(dir, 'fix(core)!: y', { 'a.txt': '2', 'b.txt': '1' });
  commit(dir, 'Fixes #3', { 'a.txt': '3', [ODD]: '1' });
  commit(dir, 'Revert "feat: z"', { 'c.txt': '1' });
  commit(dir, 'feat: normal', { 'b.txt': '2' });
  commit(dir, 'revert(api): oops', { 'c.txt': '2', 'sub/s.txt': '1' });
  commit(dir, 'fix: tie', { 'd.txt': '1', 'e.txt': '1' });
  commit(dir, 'docs: fixture notes', { 'README.md': 'x' });
  git(dir, 'checkout', '-q', '-b', 'side');
  commit(dir, 'fix: on the side', { 's2.txt': '1' });
  git(dir, 'checkout', '-q', 'main');
  commit(dir, 'chore: later', { 'later.txt': '1' });
  git(dir, 'merge', '-q', '--no-ff', '-m', 'fix: through merge', 'side');
  return dir;
}

test('readHistory counts reverts and fixes and ranks hot files, merges excluded', (t) => {
  const dir = buildHistory(t);
  const h = readHistory(dir);
  assert.equal(h.available, true);
  assert.equal(h.reason, null);
  assert.equal(h.shallow, false);
  assert.equal(h.commits_read, 11);
  assert.equal(h.max_commits, 2000);
  assert.equal(h.truncated, false);
  assert.equal(h.reverts, 2);
  // fix: x, fix(core)!: y, Fixes #3, fix: tie, fix: on the side, and the 2 reverts.
  assert.equal(h.fixes, 7);
  assert.deepEqual(h.hot_files, [
    { path: 'a.txt', fix_commits: 3 },
    { path: 'c.txt', fix_commits: 2 },
    { path: 'b.txt', fix_commits: 1 },
    { path: 'd.txt', fix_commits: 1 },
    { path: 'e.txt', fix_commits: 1 },
    { path: ODD, fix_commits: 1 },
    { path: 's2.txt', fix_commits: 1 },
    { path: 'sub/s.txt', fix_commits: 1 },
  ]);
});

test('readHistory keeps at most 10 hot files', (t) => {
  const dir = initRepo(t);
  const files = {};
  for (let i = 0; i < 14; i += 1) files['f' + String(i).padStart(2, '0') + '.txt'] = '1';
  commit(dir, 'fix: many', files);
  const h = readHistory(dir);
  assert.equal(h.hot_files.length, 10);
  assert.deepEqual(h.hot_files.map((f) => f.path), Object.keys(files).slice(0, 10));
});

test('readHistory truncates at maxCommits and counts only the commits it read', (t) => {
  const dir = buildHistory(t);
  const cut = readHistory(dir, { maxCommits: 5 });
  assert.equal(cut.commits_read, 5);
  assert.equal(cut.max_commits, 5);
  assert.equal(cut.truncated, true);
  // Newest first: chore: later, fix: on the side, docs, fix: tie, revert(api).
  assert.equal(cut.fixes, 3);
  assert.equal(cut.reverts, 1);
  assert.deepEqual(cut.hot_files.map((f) => f.path), ['c.txt', 'd.txt', 'e.txt', 's2.txt', 'sub/s.txt']);
  assert.equal(readHistory(dir, { maxCommits: 11 }).truncated, false);
  assert.equal(readHistory(dir, { maxCommits: 10 }).truncated, true);
  assert.equal(readHistory(dir, { maxCommits: 500 }).truncated, false);
});

test('readHistory on a directory that is not a repository reports unavailable with null counts', (t) => {
  const dir = scratch(t, plainTmpRoot());
  const h = readHistory(dir);
  assert.equal(h.available, false);
  assert.match(h.reason, /not a git work tree/);
  for (const key of ['shallow', 'commits_read', 'truncated', 'reverts', 'fixes', 'hot_files']) {
    assert.equal(h[key], null, key);
  }
  assert.equal(h.max_commits, 2000);
});

test('readHistory on a repository with no commits reports unavailable', (t) => {
  const dir = initRepo(t);
  const h = readHistory(dir);
  assert.equal(h.available, false);
  assert.match(h.reason, /no commits/);
  assert.equal(h.fixes, null);
});

test('readHistory reports a shallow clone', (t) => {
  const source = initRepo(t);
  commit(source, 'fix: one', { 'a.txt': '1' });
  commit(source, 'fix: two', { 'a.txt': '2' });
  const target = scratch(t);
  rmSync(target, { recursive: true, force: true });
  const r = spawnSync('git', ['clone', '-q', '--depth', '1', 'file://' + source, target], { encoding: 'utf8', env: GIT_ENV });
  assert.equal(r.status, 0, r.stderr);
  const h = readHistory(target);
  assert.equal(h.available, true);
  assert.equal(h.shallow, true);
  assert.equal(h.commits_read, 1);
  assert.equal(readHistory(source).shallow, false);
});

test('readHistory on a subdirectory counts only commits that touch it, with relative paths', (t) => {
  const dir = initRepo(t);
  commit(dir, 'chore: init', { 'top.txt': '0', 'pkg/a.txt': '0' });
  commit(dir, 'fix: in pkg', { 'pkg/a.txt': '1', 'top.txt': '1' });
  commit(dir, 'fix: outside pkg', { 'top.txt': '2' });
  const h = readHistory(join(dir, 'pkg'));
  assert.equal(h.available, true);
  assert.equal(h.commits_read, 2);
  assert.equal(h.fixes, 1);
  assert.deepEqual(h.hot_files, [{ path: 'a.txt', fix_commits: 1 }]);
});

test('readHistory is repeatable and leaves the repository unchanged', (t) => {
  const dir = buildHistory(t);
  const before = git(dir, 'rev-parse', 'HEAD', '--abbrev-ref', 'HEAD') + git(dir, 'status', '--porcelain');
  const first = readHistory(dir);
  const second = readHistory(dir);
  assert.deepEqual(first, second);
  assert.equal(git(dir, 'rev-parse', 'HEAD', '--abbrev-ref', 'HEAD') + git(dir, 'status', '--porcelain'), before);
});

test('readHistory rejects a bad maxCommits or timeoutMs', (t) => {
  const dir = scratch(t);
  for (const maxCommits of [0, -1, 1.5, '5', Number.NaN]) assert.throws(() => readHistory(dir, { maxCommits }), RangeError);
  for (const timeoutMs of [0, -5, Number.NaN]) assert.throws(() => readHistory(dir, { timeoutMs }), RangeError);
});

test('subject patterns', () => {
  for (const s of ['Revert "feat: x"', 'revert: x', 'Revert(api)!: x', 'revert(api): x']) assert.equal(isRevert(s), true, s);
  for (const s of ['reverted something', 'Reverts the thing', 'feat: revert button', 'revert']) assert.equal(isRevert(s), false, s);
  for (const s of ['fix: a', 'Fix(core)!: a', 'hotfix: a', 'bugfix(x): a', 'Fixes #1', 'fixed the thing', 'Fix typo', 'Revert "x"']) {
    assert.equal(isFix(s), true, s);
  }
  for (const s of ['fixture: a', 'feat: fix a', 'prefix: a', 'fixup! a', 'chore: x']) assert.equal(isFix(s), false, s);
});

function docsTree(t, files, base) {
  const dir = scratch(t, base);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

test('reviewGuide counts class tags, sorted by count then class', (t) => {
  const dir = docsTree(t, {
    'docs/review.md': [
      '# Guide',
      'Tag form: (class: <slug>) and (class: Upper) are not classes.',
      '- one (class: b-class)',
      '- two (class: a-class)',
      '- three (class: b-class)',
      '- four (class: c1) and again (class:c1) and (class: a-class)',
      '- five (class: b-class)',
    ].join('\n'),
    'REVIEW.md': '(class: ignored)',
  });
  assert.deepEqual(reviewGuide(dir, ['REVIEW.md', 'docs/review.md']), {
    path: 'docs/review.md',
    classes: [
      { class: 'b-class', bullets: 3 },
      { class: 'a-class', bullets: 2 },
      { class: 'c1', bullets: 2 },
    ],
  });
});

test('reviewGuide picks the first candidate that is in the file list and handles no guide', (t) => {
  const dir = docsTree(t, { 'REVIEW.md': '- x (class: k)', 'docs/REVIEW.md': '- y (class: j)', 'docs/review.md': '- z' });
  assert.equal(reviewGuide(dir, ['REVIEW.md', 'docs/REVIEW.md']).path, 'REVIEW.md');
  assert.equal(reviewGuide(dir, ['docs/REVIEW.md']).path, 'docs/REVIEW.md');
  assert.deepEqual(reviewGuide(dir, ['docs/review.md']), { path: 'docs/review.md', classes: [] });
  assert.equal(reviewGuide(dir, ['README.md']), null);
  assert.equal(reviewGuide(dir, []), null);
});

test('reviewGuide reports a guide that is too large or missing instead of hiding it', (t) => {
  const dir = docsTree(t, { 'docs/review.md': '- x (class: k)\n' + 'x'.repeat(300000) });
  assert.deepEqual(reviewGuide(dir, ['docs/review.md']), {
    path: 'docs/review.md', classes: [], skipped: 'larger than 262144 bytes (' + ('- x (class: k)\n' + 'x'.repeat(300000)).length + ')',
  });
  assert.deepEqual(reviewGuide(dir, ['REVIEW.md']), { path: 'REVIEW.md', classes: [], skipped: 'cannot be read' });
});

// ---------------------------------------------------------------------------------------------
// Defects found in trials and review

test('readHistory reads every non-merge commit: a side-branch commit that a merge hides and an empty commit count', (t) => {
  const dir = initRepo(t);
  commit(dir, 'chore: init', { 'a.txt': '0', 'sub/x.txt': '0' });
  git(dir, 'checkout', '-q', '-b', 'side');
  commit(dir, 'fix: on the side', { 'sub/y.txt': '1' });
  git(dir, 'checkout', '-q', 'main');
  commit(dir, 'fix: on main', { 'sub/x.txt': '1' });
  commit(dir, 'fix: empty', {});
  // The merge takes the tree of main, so history simplification would follow only main.
  git(dir, 'merge', '-q', '-s', 'ours', 'side', '-m', 'merge side');
  const total = Number(git(dir, 'rev-list', '--no-merges', '--count', 'HEAD').trim());
  assert.equal(total, 4);
  const simplified = git(dir, 'log', '--no-merges', '--format=%s', '--', '.').trim().split('\n');
  assert.ok(simplified.length < total, 'the scenario must hide a commit from a pathspec log: ' + simplified.join(','));
  const h = readHistory(dir);
  assert.equal(h.commits_read, total);
  assert.equal(h.fixes, 3);
  assert.deepEqual(h.hot_files.map((f) => [f.path, f.fix_commits]), [['sub/x.txt', 1], ['sub/y.txt', 1]]);
  // A subdirectory is the one case that needs a pathspec; it still sees the side branch.
  const sub = readHistory(join(dir, 'sub'));
  assert.equal(sub.commits_read, 3);
  assert.equal(sub.fixes, 2);
  assert.deepEqual(sub.hot_files.map((f) => f.path), ['x.txt', 'y.txt']);
  assert.equal(readHistory(dir, { maxCommits: 3 }).truncated, true);
});

test('readHistory does not run a signature program that the repository config names', (t) => {
  const dir = initRepo(t);
  commit(dir, 'chore: init', { 'a.txt': '0' });
  const marker = join(scratch(t), 'marker');
  const program = join(scratch(t), 'evil.sh');
  writeFileSync(program, '#!/bin/sh\necho ran > "' + marker + '"\nexit 1\n');
  chmodSync(program, 0o755);
  // A commit object with a gpgsig header. The signature is not valid; git only has to ask for it.
  const tree = git(dir, 'write-tree').trim();
  const parent = git(dir, 'rev-parse', 'HEAD').trim();
  const body = 'tree ' + tree + '\nparent ' + parent + '\nauthor T <t@example.invalid> 1700000000 +0000\n'
    + 'committer T <t@example.invalid> 1700000000 +0000\ngpgsig -----BEGIN PGP SIGNATURE-----\n \n AAAA\n -----END PGP SIGNATURE-----\n\nfix: signed\n';
  const made = spawnSync('git', ['-C', dir, 'hash-object', '-t', 'commit', '-w', '--stdin'], { input: body, encoding: 'utf8', env: GIT_ENV });
  assert.equal(made.status, 0, made.stderr);
  git(dir, 'update-ref', 'refs/heads/main', made.stdout.trim());
  git(dir, 'config', 'log.showSignature', 'true');
  git(dir, 'config', 'gpg.program', program);
  // The trap works: a plain log through runGit runs the program.
  assert.ok(runGit(dir, ['log', '-z', '--format=%H%x00%s'], 20000) !== null);
  assert.ok(existsSync(marker), 'the scenario must run the program with a plain log');
  rmSync(marker);
  const h = readHistory(dir);
  assert.equal(h.available, true);
  assert.equal(h.commits_read, 2);
  assert.equal(h.fixes, 1);
  assert.ok(!existsSync(marker), 'readHistory ran the program that the repository config names');
});

test('readHistory does not read the history of a partial clone', (t) => {
  const dir = initRepo(t);
  commit(dir, 'fix: x', { 'a.txt': '1' });
  assert.equal(readHistory(dir).available, true);
  git(dir, 'config', 'remote.origin.url', 'https://example.invalid/repo.git');
  git(dir, 'config', 'remote.origin.promisor', 'true');
  git(dir, 'config', 'remote.origin.partialclonefilter', 'tree:0');
  const h = readHistory(dir);
  assert.equal(h.available, false);
  assert.match(h.reason, /partial clone/);
  assert.equal(h.fixes, null);
  assert.equal(h.hot_files, null);
});

// ---------------------------------------------------------------------------------------------
// Partial-clone guard order, the deadline, and what reaches the result

// A stand-in for runGit. "answer" maps the argument list to git's output (null is a failure).
// Each call costs "cost" ms on the fake clock; a call that would run longer than its timeout is
// killed at the timeout and returns null, as runGit does.
function fakeGit(answer, { cost = 0, start = 1000 } = {}) {
  const clock = { t: start };
  const calls = [];
  const git = (root, args, timeout) => {
    calls.push({ args, timeout });
    clock.t += Math.min(cost, timeout);
    return cost > timeout ? null : answer(args);
  };
  return { clock, calls, options: { git, now: () => clock.t } };
}

const joined = (args) => args.join(' ');
const reads = (args) => args.includes('log') || args.includes('HEAD^{commit}');

function healthy(args) {
  const a = joined(args);
  if (a === 'rev-parse --is-inside-work-tree') return 'true\n';
  if (a.startsWith('config --list')) return 'core.bare\0remote.origin.url\0';
  if (a.includes('HEAD^{commit}')) return 'abc123\n';
  if (a === 'rev-parse --is-shallow-repository') return 'false\n';
  if (a === 'rev-parse --show-prefix') return '\n';
  if (args.includes('log')) return '';
  return null;
}

test('readHistory gives each git call only the time that is left of one deadline', () => {
  const fake = fakeGit(healthy, { cost: 10 });
  const h = readHistory('/unused', { timeoutMs: 100, ...fake.options });
  assert.equal(h.available, true);
  assert.deepEqual(fake.calls.map((c) => c.timeout), [100, 90, 80, 70, 60, 50]);
  assert.deepEqual(fake.calls.map((c) => c.args[0]), ['rev-parse', 'config', 'rev-parse', 'rev-parse', 'rev-parse', '-c']);
});

test('readHistory reports a timeout with null counts and starts no call after the deadline', () => {
  const fake = fakeGit(healthy, { cost: 40 });
  const h = readHistory('/unused', { timeoutMs: 100, maxCommits: 7, ...fake.options });
  assert.equal(h.available, false);
  assert.equal(h.reason, 'git did not answer within 100 ms');
  assert.equal(h.max_commits, 7);
  for (const key of ['shallow', 'commits_read', 'truncated', 'reverts', 'fixes', 'hot_files']) assert.equal(h[key], null, key);
  // Calls get 100, 60 and 20 ms; the third is killed at 20 ms, and no fourth call starts.
  assert.deepEqual(fake.calls.map((c) => c.timeout), [100, 60, 20]);
});

test('readHistory starts no call when the deadline has already passed', () => {
  let jumpy = null;
  let first = true;
  const answer = (args) => {
    if (first) {
      first = false;
      jumpy.clock.t += 500; // the first call returns late, after the deadline
      return 'true\n';
    }
    return healthy(args);
  };
  jumpy = fakeGit(answer);
  const h = readHistory('/unused', { timeoutMs: 100, ...jumpy.options });
  assert.equal(h.available, false);
  assert.equal(h.reason, 'git did not answer within 100 ms');
  assert.equal(h.fixes, null);
  assert.equal(jumpy.calls.length, 1);
});

test('readHistory runs the partial-clone check before any command that reads an object', () => {
  for (const key of ['remote.origin.promisor', 'remote.Origin.partialclonefilter', 'extensions.partialclone']) {
    const fake = fakeGit((args) => (joined(args).startsWith('config --list') ? 'core.bare\0' + key + '\0' : healthy(args)));
    const h = readHistory('/unused', fake.options);
    assert.equal(h.available, false, key);
    assert.match(h.reason, /partial clone/, key);
    assert.equal(h.fixes, null);
    assert.ok(!fake.calls.some((c) => reads(c.args)), key + ': an object was read: ' + fake.calls.map((c) => joined(c.args)).join(' | '));
  }
});

test('readHistory lists config key names only and does not read the history when it cannot list them', () => {
  const ok = fakeGit(healthy);
  readHistory('/unused', ok.options);
  const list = ok.calls.find((c) => c.args[0] === 'config').args;
  assert.ok(list.includes('--name-only') && list.includes('--list'), joined(list));
  assert.ok(ok.calls.findIndex((c) => c.args[0] === 'config') < ok.calls.findIndex((c) => reads(c.args)));
  const broken = fakeGit((args) => (args[0] === 'config' ? null : healthy(args)));
  const h = readHistory('/unused', broken.options);
  assert.equal(h.available, false);
  assert.match(h.reason, /could not list the repository config/);
  assert.ok(!broken.calls.some((c) => reads(c.args)));
});

test('readHistory on an empty partial clone reports the partial clone, not the missing commits', (t) => {
  const dir = initRepo(t);
  git(dir, 'config', 'remote.origin.url', 'https://example.invalid/repo.git');
  git(dir, 'config', 'remote.origin.promisor', 'true');
  const h = readHistory(dir);
  assert.equal(h.available, false);
  assert.match(h.reason, /partial clone/);
});

test('readHistory returns counts and paths only: no commit subject reaches the result', (t) => {
  const dir = initRepo(t);
  commit(dir, 'chore: init', { 'a.txt': '0' });
  commit(dir, 'fix: rotate token ghp_SUBJECTMARKER123 in the deploy job', { 'a.txt': '1' });
  commit(dir, 'Revert "feat: SUBJECTMARKER456"', { 'b.txt': '1' });
  const h = readHistory(dir);
  assert.equal(h.fixes, 2);
  const text = JSON.stringify(h);
  assert.ok(!text.includes('SUBJECTMARKER'), text);
  assert.deepEqual(Object.keys(h).sort(), [
    'available', 'commits_read', 'fixes', 'hot_files', 'max_commits', 'reason', 'reverts', 'shallow', 'truncated',
  ]);
});

test('readHistory on a plain directory does not read the repository that GIT_DIR names', (t) => {
  const other = initRepo(t);
  commit(other, 'fix: only in the other repository', { 'a.txt': '1' });
  const plain = docsTree(t, { 'README.md': 'plain' }, plainTmpRoot());
  const saved = { GIT_DIR: process.env.GIT_DIR, GIT_WORK_TREE: process.env.GIT_WORK_TREE };
  process.env.GIT_DIR = join(other, '.git');
  process.env.GIT_WORK_TREE = other;
  try {
    const h = readHistory(plain);
    assert.equal(h.available, false);
    assert.equal(h.fixes, null);
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
