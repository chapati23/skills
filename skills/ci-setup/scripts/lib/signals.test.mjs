import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { gitEnv, linkedMarkdownDirs, listFiles, MAX_FILES, MAX_GIT_FILES, readText, runGit, scanTree } from './signals.mjs';

function tree(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-setup-signals-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

test('scanTree returns a sorted file list and the parsed package.json', (t) => {
  const dir = tree(t, { 'b.md': '', 'a/z.ts': '', 'a/b.ts': '', 'package.json': '{"name":"x"}', '.github/workflows/ci.yml': '' });
  const out = scanTree(dir);
  assert.deepEqual(out.files, ['.github/workflows/ci.yml', 'a/b.ts', 'a/z.ts', 'b.md', 'package.json']);
  assert.deepEqual(out.packageJson, { name: 'x' });
  assert.equal(out.truncated, false);
  assert.equal(out.packageJsonError, null);
});

test('scanTree skips .git, node_modules, vendor, .venv and target at any depth', (t) => {
  const dir = tree(t, {
    'keep.ts': '', '.git/HEAD': '', 'node_modules/x/package.json': '{}', 'pkg/node_modules/y/index.js': '',
    'vendor/lib.go': '', '.venv/bin/python': '', 'target/debug/app': '',
  });
  assert.deepEqual(scanTree(dir).files, ['keep.ts']);
});

test('scanTree skips symlinked files and directories', (t) => {
  const dir = tree(t, { 'real/a.ts': '', 'top.md': '' });
  const outside = tree(t, { 'secret.ts': '' });
  symlinkSync(join(dir, 'top.md'), join(dir, 'link.md'));
  symlinkSync(outside, join(dir, 'linked-dir'));
  assert.deepEqual(scanTree(dir).files, ['real/a.ts', 'top.md']);
  assert.equal(readText(dir, 'link.md'), null);
});

test('linkedMarkdownDirs keeps a directory link only when its target inside the repo holds linted Markdown', (t) => {
  const outside = tree(t, { 'x.md': '# X\n' });
  const dir = tree(t, {
    'real/a.md': '# A\n', 'code/a.ts': '', 'doc.md': '# Doc\n', 'empty/.keep': '',
  });
  const link = (name, target) => symlinkSync(target, join(dir, name));
  link('good', join(dir, 'real'));
  link('relative', 'real');
  link('no-markdown', join(dir, 'code'));
  link('outside', outside);
  link('file', join(dir, 'doc.md'));
  link('dangling', join(dir, 'missing'));
  link('up', '.');
  const tr = scanTree(dir, { git: false });
  assert.deepEqual(linkedMarkdownDirs(dir, tr.symlinks, tr.files), ['good', 'relative', 'up']);
  // A target whose Markdown is not in the list (ignored by git, say) is not linted: keep the link.
  assert.deepEqual(linkedMarkdownDirs(dir, ['good'], ['code/a.ts']), []);
});

test('scanTree stops at maxFiles and reports truncation', (t) => {
  const files = {};
  for (let i = 0; i < 12; i += 1) files[`f${String(i).padStart(2, '0')}.txt`] = '';
  const dir = tree(t, files);
  const out = listFiles(dir, { maxFiles: 5 });
  assert.equal(out.files.length, 5);
  assert.equal(out.truncated, true);
  assert.equal(scanTree(dir).truncated, false);
});

test('scanTree reports an unreadable package.json without throwing', (t) => {
  const dir = tree(t, { 'package.json': '{ not json' });
  const out = scanTree(dir);
  assert.equal(out.packageJson, null);
  assert.ok(out.packageJsonError);
});

test('scanTree reads only the root package.json', (t) => {
  const dir = tree(t, { 'pkg/package.json': '{"name":"inner"}' });
  assert.equal(scanTree(dir).packageJson, null);
});

// ---------------------------------------------------------------- git file list

const HAS_GIT = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;
const NO_GIT = !HAS_GIT && 'git not on PATH';
function git(dir, ...args) {
  const r = spawnSync('git', ['-C', dir, ...args], {
    encoding: 'utf8', timeout: 30000,
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  assert.equal(r.status, 0, r.stderr);
}

test('scanTree uses the git file list: tracked and untracked files, not gitignored ones', { skip: NO_GIT }, (t) => {
  const dir = tree(t, {
    '.gitignore': 'dist/\nvenv/\n', 'package.json': '{}', 'src/a.ts': '', 'new.md': '',
    'dist/out.js': '', 'venv/lib/x.py': '',
  });
  git(dir, 'init', '-q');
  git(dir, 'add', '.gitignore', 'package.json', 'src/a.ts');
  const out = scanTree(dir);
  assert.equal(out.source, 'git');
  assert.deepEqual(out.files, ['.gitignore', 'new.md', 'package.json', 'src/a.ts']);
  // The walk fallback still sees the ignored trees.
  const walked = scanTree(dir, { git: false });
  assert.equal(walked.source, 'walk');
  assert.ok(walked.files.includes('venv/lib/x.py'));
});

test('scanTree lists each symlink in symlinks, not in files, for the walk and for git', { skip: NO_GIT }, (t) => {
  const dir = tree(t, { 'real/a.md': '# A\n', 'node_modules/x/y.md': '' });
  symlinkSync(join(dir, 'real'), join(dir, 'link-dir'));
  symlinkSync(join(dir, 'real', 'a.md'), join(dir, 'link.md'));
  symlinkSync(join(dir, 'real'), join(dir, 'node_modules', 'skipped'));
  assert.deepEqual(scanTree(dir, { git: false }).symlinks, ['link-dir', 'link.md']);
  git(dir, 'init', '-q');
  const out = scanTree(dir);
  assert.equal(out.source, 'git');
  assert.deepEqual(out.symlinks, ['link-dir', 'link.md']);
  assert.deepEqual(out.files, ['real/a.md']);
});

test('scanTree walks a directory that is not the top level of a work tree', { skip: NO_GIT }, (t) => {
  const dir = tree(t, { 'sub/a.ts': '', 'sub/ignored.js': '', '.gitignore': 'ignored.js\n' });
  git(dir, 'init', '-q');
  const out = scanTree(join(dir, 'sub'));
  assert.equal(out.source, 'walk');
  assert.deepEqual(out.files, ['a.ts', 'ignored.js']);
});

test('listFiles always includes .github/workflows files, even when the walk is truncated', (t) => {
  const files = { '.github/workflows/old.yml': 'name: x\n' };
  for (let i = 0; i < 12; i += 1) files[`a/f${String(i).padStart(2, '0')}.txt`] = '';
  const dir = tree(t, files);
  const out = listFiles(dir, { maxFiles: 5 });
  assert.equal(out.truncated, true);
  assert.ok(out.files.includes('.github/workflows/old.yml'), out.files.join(','));
});

test('listFiles adds a gitignored workflow file to the git list', { skip: NO_GIT }, (t) => {
  const dir = tree(t, { '.gitignore': '.github/\n', 'a.md': '', '.github/workflows/ci.yml': 'name: x\n' });
  git(dir, 'init', '-q');
  const out = listFiles(dir);
  assert.equal(out.source, 'git');
  assert.ok(out.files.includes('.github/workflows/ci.yml'));
});

test('the git file list has its own, higher limit; the walk keeps MAX_FILES', { skip: NO_GIT }, (t) => {
  assert.equal(MAX_FILES, 20000);
  assert.equal(MAX_GIT_FILES, 200000);
  const files = {};
  for (let i = 0; i < 12; i += 1) files[`f${String(i).padStart(2, '0')}.txt`] = '';
  const dir = tree(t, files);
  git(dir, 'init', '-q');
  // maxFiles is the walk limit: a git list of 12 files under maxGitFiles is not truncated.
  const fromGit = listFiles(dir, { maxFiles: 5 });
  assert.equal(fromGit.source, 'git');
  assert.equal(fromGit.truncated, false);
  assert.equal(fromGit.files.length, 12);
  assert.equal(fromGit.limit, MAX_GIT_FILES);
  const capped = scanTree(dir, { maxGitFiles: 5 });
  assert.equal(capped.truncated, true);
  assert.equal(capped.limit, 5);
  const walked = scanTree(dir, { git: false, maxFiles: 5 });
  assert.equal(walked.truncated, true);
  assert.equal(walked.limit, 5);
  assert.equal(listFiles(dir, { git: false }).limit, MAX_FILES);
});

test('listFiles skips a symlinked .github/workflows directory', (t) => {
  const dir = tree(t, { 'a.md': '' });
  const outside = tree(t, { 'ci.yml': 'name: x\n' });
  mkdirSync(join(dir, '.github'));
  symlinkSync(outside, join(dir, '.github', 'workflows'));
  assert.deepEqual(listFiles(dir).files, ['a.md']);
});

// ---------------------------------------------------------------- runGit environment

// Runs fn with the given variables set in process.env, then restores them.
function withEnv(vars, fn) {
  const saved = {};
  for (const key of Object.keys(vars)) saved[key] = process.env[key];
  Object.assign(process.env, vars);
  try {
    return fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

const REDIRECT = [
  'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR', 'GIT_OBJECT_DIRECTORY',
  'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_NAMESPACE', 'GIT_CEILING_DIRECTORIES',
  'GIT_CONFIG_PARAMETERS', 'GIT_CONFIG_COUNT', 'GIT_CONFIG_KEY_0', 'GIT_CONFIG_VALUE_0', 'GIT_CONFIG_KEY_12', 'GIT_CONFIG_VALUE_12',
];

test('gitEnv drops every variable that redirects git or injects config, and keeps the others', () => {
  const base = { PATH: '/bin', HOME: '/h', LANG: 'C', GIT_AUTHOR_NAME: 'x', GIT_CONFIG_GLOBAL: '/etc/mine', GIT_NO_LAZY_FETCH: '0' };
  for (const key of REDIRECT) base[key] = 'x';
  const env = gitEnv(base);
  for (const key of REDIRECT) assert.ok(!(key in env), key + ' reached git');
  assert.equal(env.PATH, '/bin');
  assert.equal(env.HOME, '/h');
  assert.equal(env.LANG, 'C');
  assert.equal(env.GIT_AUTHOR_NAME, 'x');
  // The fixed settings win over the caller's.
  assert.equal(env.GIT_CONFIG_GLOBAL, '/dev/null');
  assert.equal(env.GIT_CONFIG_NOSYSTEM, '1');
  assert.equal(env.GIT_OPTIONAL_LOCKS, '0');
  assert.equal(env.GIT_NO_LAZY_FETCH, '1');
  // A name that only looks like a config pair stays.
  const odd = gitEnv({ GIT_CONFIG_KEY_X: 'a', GIT_CONFIG_KEY_: 'b', XGIT_CONFIG_KEY_1: 'c' });
  assert.deepEqual(Object.keys(odd).filter((k) => /CONFIG_KEY/.test(k)).sort(), ['GIT_CONFIG_KEY_', 'GIT_CONFIG_KEY_X', 'XGIT_CONFIG_KEY_1']);
});

test('gitEnv does not change process.env', () => {
  withEnv({ GIT_DIR: '/nowhere' }, () => {
    gitEnv();
    assert.equal(process.env.GIT_DIR, '/nowhere');
  });
});

test('runGit on a plain directory does not read the repository that GIT_DIR names', { skip: NO_GIT }, (t) => {
  const other = tree(t, { 'a.txt': 'x' });
  git(other, 'init', '-q');
  git(other, 'add', 'a.txt');
  const made = spawnSync('git', ['-C', other, '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'only in the other repository'], {
    encoding: 'utf8',
    env: {
      ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid',
    },
  });
  assert.equal(made.status, 0, made.stderr);
  const plain = tree(t, { 'README.md': 'plain' });
  withEnv({ GIT_DIR: join(other, '.git'), GIT_WORK_TREE: other }, () => {
    // The trap works: with the variable, a bare git call reads the other repository.
    const bare = spawnSync('git', ['-C', plain, 'log', '-1', '--format=%s'], { encoding: 'utf8', env: process.env });
    assert.equal(bare.stdout.trim(), 'only in the other repository');
    assert.equal(runGit(plain, ['log', '-1', '--format=%s'], 20000), null);
    assert.notEqual(runGit(plain, ['rev-parse', '--git-dir'], 20000), join(other, '.git') + '\n');
  });
});

test('runGit ignores config that the environment injects', { skip: NO_GIT }, (t) => {
  const dir = tree(t, { 'a.txt': 'x' });
  git(dir, 'init', '-q');
  const vars = {
    GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'factory.audit', GIT_CONFIG_VALUE_0: 'injected',
    GIT_CONFIG_PARAMETERS: "'factory.params'='injected'",
  };
  withEnv(vars, () => {
    const bare = spawnSync('git', ['-C', dir, 'config', '--get', 'factory.audit'], { encoding: 'utf8', env: process.env });
    assert.equal(bare.stdout.trim(), 'injected');
    assert.equal(runGit(dir, ['config', '--get', 'factory.audit'], 20000), null);
    assert.equal(runGit(dir, ['config', '--get', 'factory.params'], 20000), null);
  });
});
