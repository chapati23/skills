import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MAX_MISSING, checkRulePaths, namesOnLine, pathCandidate } from './rule-paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(HERE, '..', '..', 'tests', 'fixtures', 'suppressions');

const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function tree(spec) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-audit-rules-'));
  roots.push(dir);
  for (const [rel, content] of Object.entries(spec)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}

test('the fixture: a missing package script and missing paths are cited by line, and nothing else', () => {
  const r = checkRulePaths(FIXTURE, ['AGENTS.md']);
  assert.equal(r.files_checked, 1);
  assert.deepEqual(r.missing, [
    { path: 'AGENTS.md', line: 4, kind: 'package script' },
    { path: 'AGENTS.md', line: 6, kind: 'path' },
    { path: 'AGENTS.md', line: 6, kind: 'path' },
  ]);
  assert.equal(r.missing_omitted, 0);
  assert.deepEqual(r.not_read, []);
  // check, lint:all, src/a.ts, app/x.py, scripts/gate.sh, docs/guide.md, and the host-name path
  assert.equal(r.names_checked, 7);
  const json = JSON.stringify(r);
  for (const leak of ['gate', 'guide', 'lint:all']) assert.ok(!json.includes(leak), leak);
});

test('a path candidate needs a "/", path characters and an extension or a trailing "/"', () => {
  for (const [word, want] of [
    ['src/a.ts', 'src/a.ts'], ['./scripts/x.sh', 'scripts/x.sh'], ['docs/', 'docs/'], ['(src/a.ts),', 'src/a.ts'], ['src/a.ts.', 'src/a.ts'],
  ]) assert.equal(pathCandidate(word), want, word);
  for (const word of ['README.md', 'src/main', '/etc/hosts', '~/code/x.md', '@scope/pkg', 'src/*.ts', 'skills/<name>/SKILL.md', '$HOME/x.sh',
    'a/../b.md', 'node_modules/x/index.js', 'owner/repo#12', 'https://example.com/a.md', 'a//b.md']) {
    assert.equal(pathCandidate(word), null, word);
  }
});

test('names come from code spans and link targets; a workspace flag skips the package script', () => {
  assert.deepEqual(namesOnLine('Run `pnpm run test:unit` and `bun run lint`.'), [{ kind: 'package script', value: 'test:unit' }, { kind: 'package script', value: 'lint' }]);
  assert.deepEqual(namesOnLine('Run `npm run build --workspace web` or `pnpm --filter web run x`.'), []);
  assert.deepEqual(namesOnLine('See [x](docs/a.md#top) and [y](<docs/b c.md>) and [z](mailto:a@b.c).'), [{ kind: 'path', value: 'docs/a.md' }]);
  assert.deepEqual(namesOnLine('Plain text src/a.ts is not read.'), []);
  assert.deepEqual(namesOnLine('`npm run a && npm run b`').map((n) => n.value), ['a', 'b']);
  assert.deepEqual(namesOnLine('`npm run --silent build` and `npm run -s lint`'), [{ kind: 'package script', value: 'build' }, { kind: 'package script', value: 'lint' }]);
  assert.deepEqual(namesOnLine('`pnpm run -r build` and `pnpm -r run x` and `npm run --workspaces test`'), []);
  assert.deepEqual(namesOnLine('Then `npm run check.` and `npm run x:`'), [{ kind: 'package script', value: 'check' }, { kind: 'package script', value: 'x' }]);
  assert.deepEqual(namesOnLine('``a `b` src/x.md``'), [{ kind: 'path', value: 'src/x.md' }]);
});

test('a path from the directory of the rule file exists; a host name is skipped', () => {
  const root = tree({ 'pkg/AGENTS.md': 'Use `lib/x.ts` and `pkg/lib/x.ts` and `docs.example.org/a.md`.\n', 'pkg/lib/x.ts': '' });
  const r = checkRulePaths(root, ['pkg/AGENTS.md']);
  assert.deepEqual(r.missing, []);
  assert.equal(r.names_checked, 3);
});

test('fences hide names; no root package.json checks no package script; an unreadable rule file is listed', () => {
  const root = tree({ 'AGENTS.md': '~~~\n`gone/a.md`\n~~~\n`npm run nope`\n````\n```\n`gone/b.md`\n````\n' });
  const r = checkRulePaths(root, ['AGENTS.md', 'CLAUDE.md']);
  assert.deepEqual(r.missing, []);
  assert.equal(r.names_checked, 0);
  assert.deepEqual(r.not_read, [{ path: 'CLAUDE.md', reason: 'cannot be read' }]);
  const bad = tree({ 'package.json': '{ not json', 'AGENTS.md': '`npm run x`\n' });
  assert.deepEqual(checkRulePaths(bad, ['AGENTS.md']).missing, []);
});

test('the missing list stops at MAX_MISSING and counts the rest', () => {
  const lines = Array.from({ length: MAX_MISSING + 3 }, (_, i) => '`gone/f' + i + '.md`').join('\n');
  const r = checkRulePaths(tree({ 'AGENTS.md': lines }), ['AGENTS.md']);
  assert.equal(r.missing.length, MAX_MISSING);
  assert.equal(r.missing_omitted, 3);
});

test('a path that a .gitignore ignores is not missing, from the root or a directory above the rule file', () => {
  const root = tree({
    '.gitignore': '# build\n.cache/\n!keep.md\n',
    'pkg/.gitignore': 'dist/\n',
    'pkg/AGENTS.md': 'Never edit `dist/` or `dist/index.js`; previews go to `.cache/docs/`; read `pkg/missing.md`.\n',
    'AGENTS.md': 'Do not edit `dist/`.\n',
  });
  assert.deepEqual(checkRulePaths(root, ['pkg/AGENTS.md']).missing, [{ path: 'pkg/AGENTS.md', line: 1, kind: 'path' }]);
  // pkg/.gitignore does not reach a rule file at the root
  assert.deepEqual(checkRulePaths(root, ['AGENTS.md']).missing, [{ path: 'AGENTS.md', line: 1, kind: 'path' }]);
});

test('a dotted name with an unknown extension is not a path', () => {
  for (const word of ['roles/logging.logWriter', 'roles/artifactregistry.reader', 'v1/foo.bar']) assert.equal(pathCandidate(word), null, word);
  for (const word of ['docs/a.mdx', 'src/A.p', 'proofs/x.thy']) assert.ok(pathCandidate(word), word);
});

test('a nested rule file checks package scripts against the package.json nearest above it', () => {
  const root = tree({
    'package.json': '{ "scripts": { "check": "x" } }',
    'packages/web/package.json': '{ "scripts": { "dev": "x" } }',
    'packages/web/AGENTS.md': 'Run `npm run dev`, not `npm run check`.\n',
    'packages/api/AGENTS.md': 'Run `npm run check` and `npm run dev`.\n',
  });
  const files = ['package.json', 'packages/web/package.json', 'packages/web/AGENTS.md', 'packages/api/AGENTS.md'];
  assert.deepEqual(checkRulePaths(root, ['packages/web/AGENTS.md'], files).missing, [{ path: 'packages/web/AGENTS.md', line: 1, kind: 'package script' }]);
  assert.deepEqual(checkRulePaths(root, ['packages/api/AGENTS.md'], files).missing, [{ path: 'packages/api/AGENTS.md', line: 1, kind: 'package script' }]);
});

test('a long line of unclosed link openers takes linear time', () => {
  const line = '[a]('.repeat(60000);
  const start = Date.now();
  assert.deepEqual(namesOnLine(line), []);
  assert.ok(Date.now() - start < 2000, 'took ' + (Date.now() - start) + ' ms');
});

test('a fence line with an info string opens a block but does not close one', () => {
  const root = tree({ 'AGENTS.md': '```md\n```js\n`gone/a.md`\n```\n`gone/b.md`\n' });
  assert.deepEqual(checkRulePaths(root, ['AGENTS.md']).missing, [{ path: 'AGENTS.md', line: 5, kind: 'path' }]);
});

test('the time limit stops the check, marks it incomplete and names where it stopped', () => {
  const root = tree({ 'AGENTS.md': '`gone/a.md`\n`gone/b.md`\n`gone/c.md`\n', 'CLAUDE.md': '`gone/d.md`\n' });
  let t = 0;
  const r = checkRulePaths(root, ['AGENTS.md', 'CLAUDE.md'], [], { timeoutMs: 10, now: () => (t += 4) });
  assert.equal(r.complete, false);
  assert.deepEqual(r.missing.map((m) => m.line), [1]);
  assert.deepEqual(r.not_read, [{ path: 'AGENTS.md', reason: 'in part: after the time limit at line 2' }, { path: 'CLAUDE.md', reason: 'after the time limit' }]);
  assert.equal(checkRulePaths(root, ['AGENTS.md']).complete, true);
});
