import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KINDS, countSuppressions, countText, isSuppressionSource } from './suppressions.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, '..', '..', 'tests', 'fixtures', 'suppressions');
const FIXTURE_FILES = ['AGENTS.md', 'README.md', 'app/x.py', 'package.json', 'scripts/run.sh', 'src/a.ts', 'src/b.js', 'src/lib.rs'];
// Built from parts, so that this test file holds no suppression comment of its own.
const SL = '/' + '/';

const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function tree(spec) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-audit-supp-'));
  roots.push(dir);
  for (const [rel, content] of Object.entries(spec)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}

test('the fixture: every kind counts once per line, in a file of its language only', () => {
  const r = countSuppressions(FIXTURE, FIXTURE_FILES);
  assert.equal(r.complete, true);
  assert.equal(r.files_scanned, 5);
  assert.equal(r.files_with_suppressions, 5);
  assert.equal(r.total, 15);
  assert.deepEqual(r.by_category, { lint: 10, types: 5 });
  assert.deepEqual(r.by_kind.map((k) => [k.kind, k.count]), [
    ['eslint-disable', 2], ['biome-ignore', 1], ['oxlint-disable', 1], ['ts-ignore', 1], ['ts-expect-error', 1], ['ts-nocheck', 1],
    ['noqa', 2], ['type-ignore', 1], ['pyright-ignore', 1], ['rust-allow', 2], ['shellcheck-disable', 2],
  ]);
  assert.deepEqual(r.top_files.map((f) => [f.path, f.total]), [['src/a.ts', 6], ['app/x.py', 4], ['scripts/run.sh', 2], ['src/lib.rs', 2], ['src/b.js', 1]]);
  assert.deepEqual(r.top_files[0].kinds, { 'eslint-disable': 2, 'biome-ignore': 1, 'oxlint-disable': 1, 'ts-ignore': 1, 'ts-expect-error': 1 });
  assert.equal(r.hot_overlap, null);
  assert.deepEqual(r.not_scanned, { too_large: 0, unreadable: 0, over_limit: 0, after_deadline: 0 });
});

test('every kind of KINDS has a fixture line, and the result holds no text of a file', () => {
  const r = countSuppressions(FIXTURE, FIXTURE_FILES, { hotFiles: [] });
  assert.deepEqual(r.by_kind.map((k) => k.kind), KINDS.map((k) => k.kind));
  const json = JSON.stringify(r);
  for (const leak of ['no-console', 'F401', 'SC2086', 'dead_code', 'reportUnknown', 'useConst']) assert.ok(!json.includes(leak), leak);
});

test('a comment marker is needed, and a longer word is not a kind', () => {
  assert.deepEqual(countText('const a = "eslint-disable";\n' + SL + ' eslint-disabled\n' + SL + ' @ts-ignored\n', 'a.ts'), {});
  assert.deepEqual(countText(SL + '   eslint-disable-line\n/** @ts-expect-error */\n{/* biome-ignore-all lint: x */}\n', 'a.tsx'), {
    'eslint-disable': 1, 'ts-expect-error': 1, 'biome-ignore': 1,
  });
  assert.deepEqual(countText(SL + ' biome-ignore-end\n', 'a.ts'), {});
  assert.deepEqual(countText('x = 1  # NOQA\ny = 2  # flake8: noqa\nz = "noqa"\n', 'a.py'), { noqa: 2 });
  assert.deepEqual(countText('#[cfg_attr(test, allow(x))]\n# [allow(x)]\n', 'a.rs'), { 'rust-allow': 1 });
  assert.deepEqual(countText('# shellcheck shell=bash\n#shellcheck disable=SC1\n', 'a.bash'), { 'shellcheck-disable': 1 });
  // a kind counts in a file of its language only
  assert.deepEqual(countText('# noqa\n' + SL + ' eslint-disable\n', 'a.rs'), {});
  assert.deepEqual(countText(SL + ' eslint-disable\n', 'a.md'), {});
});

test('only source files of the languages are read', () => {
  for (const p of ['a.ts', 'b/c.mjs', 'x.vue', 'y.py', 'z.pyi', 'w.rs', 's.sh', 't.zsh']) assert.ok(isSuppressionSource(p), p);
  for (const p of ['README.md', 'a.json', '.eslintrc', 'Makefile', 'x.ts.snap']) assert.ok(!isSuppressionSource(p), p);
});

test('hot files: the overlap lists the hot files with a suppression, in the order of the history', () => {
  const hot = [{ path: 'src/lib.rs', fix_commits: 5 }, { path: 'README.md', fix_commits: 4 }, { path: 'src/a.ts', fix_commits: 2 }, { path: 'gone.ts', fix_commits: 1 }];
  const r = countSuppressions(FIXTURE, FIXTURE_FILES, { hotFiles: hot });
  assert.deepEqual(r.hot_overlap, [{ path: 'src/lib.rs', fix_commits: 5, suppressions: 2 }, { path: 'src/a.ts', fix_commits: 2, suppressions: 6 }]);
});

test('limits: a large file, the file limit, the deadline and a truncated scan make the count incomplete', () => {
  const root = tree({ 'a.ts': SL + ' @ts-ignore\n', 'big.ts': SL + ' @ts-ignore\n' + 'x'.repeat(300000), 'c.ts': SL + ' @ts-ignore\n' });
  const files = ['a.ts', 'big.ts', 'c.ts', 'missing.ts'];
  const r = countSuppressions(root, files);
  assert.equal(r.complete, false);
  assert.equal(r.total, 2);
  assert.deepEqual(r.not_scanned, { too_large: 1, unreadable: 1, over_limit: 0, after_deadline: 0 });
  const limited = countSuppressions(root, ['a.ts', 'c.ts'], { maxFiles: 1 });
  assert.deepEqual([limited.total, limited.not_scanned.over_limit, limited.complete], [1, 1, false]);
  let t = 0;
  const late = countSuppressions(root, ['a.ts', 'c.ts'], { timeoutMs: 10, now: () => (t += 6) });
  assert.deepEqual([late.files_scanned, late.not_scanned.after_deadline, late.complete], [1, 1, false]);
  assert.equal(countSuppressions(root, ['a.ts'], { truncated: true }).complete, false);
});

test('a file with no suppression and a repository with no source give zero counts', () => {
  const root = tree({ 'a.ts': 'export const a = 1;\n' });
  const r = countSuppressions(root, ['a.ts']);
  assert.deepEqual([r.complete, r.files_scanned, r.total, r.top_files.length], [true, 1, 0, 0]);
  assert.deepEqual(r.by_category, { lint: 0, types: 0 });
  assert.deepEqual(countSuppressions(root, []).files_scanned, 0);
});
