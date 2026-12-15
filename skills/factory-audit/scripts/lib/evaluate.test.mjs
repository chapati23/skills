import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { CHECKS } from './catalogue.mjs';
import { MAX_EVIDENCE, STATUSES, baselineGaps, cleanText, evaluate, guardPattern } from './evaluate.mjs';

const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

// A directory under os.tmpdir() with the given files; returns { root, files }.
function tree(spec = {}) {
  const root = mkdtempSync(join(tmpdir(), 'factory-audit-evaluate-'));
  roots.push(root);
  for (const [rel, content] of Object.entries(spec)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  return { root, files: Object.keys(spec).sort() };
}

const WF = '.github/workflows/ci.yml';
const wl = (n, text, kind = 'run', path = WF) => ({ path, line: n, text, kind });
const tl = (path, n, text) => ({ path, line: n, text, kind: 'task' });
const sourcesOf = ({ workflows = [], other_ci = [], workflow_lines = [], task_lines = [], unread = [] } = {}) => ({
  workflows, other_ci, workflow_lines, task_lines, unread, warnings: [],
});
// A repository with one workflow that runs the given lines, and the given task lines.
const wfSources = (workflow_lines, task_lines = []) => sourcesOf({ workflows: [{ path: WF, events: ['pull_request', 'push'] }], workflow_lines, task_lines });
const depsOf = ({ js = [], python = [], rust = [] } = {}) => ({
  js: new Map(js.map((n) => [n, 'package.json'])),
  python: new Map(python.map((n) => [n, 'pyproject.toml'])),
  rust: new Map(rust.map((n) => [n, 'Cargo.toml'])),
  warnings: [],
  unread: [],
});

// Runs evaluate() on a tree and returns { checks, by, warnings, unread }.
function run({ spec = {}, languages = ['typescript'], sources = sourcesOf(), deps = depsOf(), truncated = false, files } = {}) {
  const t = tree(spec);
  const warnings = [];
  const unread = [];
  const checks = evaluate({ root: t.root, files: files ?? t.files, languages, sources, deps, truncated, warnings, unread });
  return { checks, warnings, unread, by: (id) => checks.find((c) => c.id === id) };
}

test('evaluate returns every check in catalogue order', () => {
  const { checks } = run();
  assert.deepEqual(checks.map((c) => c.id), CHECKS.map((c) => c.id));
  for (const c of checks) {
    for (const k of ['id', 'group', 'tier', 'kind', 'title', 'catches', 'applies', 'status', 'evidence']) assert.ok(k in c, c.id + ': ' + k);
  }
});

test('a tool check is in-workflow, in-task, configured or absent, in that order of strength', () => {
  const workflow = wl(9, 'pnpm eslint .');
  const script = tl('package.json', 6, 'eslint .');
  assert.equal(run({ sources: wfSources([workflow]) }).by('lint').status, 'in-workflow');
  assert.equal(run({ sources: wfSources([], [script]) }).by('lint').status, 'in-task');
  assert.equal(run({ deps: depsOf({ js: ['eslint'] }) }).by('lint').status, 'configured');
  assert.equal(run().by('lint').status, 'absent');
  const all = run({ sources: wfSources([workflow], [script]), deps: depsOf({ js: ['eslint'] }) });
  assert.equal(all.by('lint').status, 'in-workflow');
});

test('a command is evidence with a path, a line and where, and no text', () => {
  const lint = run({ sources: wfSources([wl(9, 'pnpm eslint .')], [tl('package.json', 6, 'eslint .')]) }).by('lint');
  assert.deepEqual(lint.evidence, [
    { kind: 'command', label: 'ESLint, Biome or Oxlint', path: WF, line: 9, where: 'workflow' },
    { kind: 'command', label: 'ESLint, Biome or Oxlint', path: 'package.json', line: 6, where: 'task' },
  ]);
});

test('no evidence item has a text field, and no line of the repository reaches the result', () => {
  const secret = 'TOKEN-abc123-do-not-print';
  const r = run({
    languages: ['typescript', 'python'],
    spec: { 'tsconfig.json': '{\n"compilerOptions": {"strict": true},\n"x": "' + secret + '"\n}', 'AGENTS.md': 'a\n' + secret + '\n' },
    sources: wfSources([wl(4, 'eslint --token ' + secret + ' .')], [tl('package.json', 3, 'tsc --noEmit ' + secret)]),
    deps: depsOf({ js: ['eslint', secret, 'vitest'] }),
  });
  const walk = (value) => {
    if (Array.isArray(value)) value.forEach(walk);
    else if (value && typeof value === 'object') {
      assert.ok(!('text' in value), JSON.stringify(value));
      Object.values(value).forEach(walk);
    }
  };
  walk(r.checks);
  assert.ok(!JSON.stringify(r.checks).includes(secret));
});

test('with only a file of another CI system, a tool with no local evidence is absent', () => {
  const r = run({ sources: sourcesOf({ other_ci: ['.gitlab-ci.yml'] }), deps: depsOf({ js: ['vitest'] }) });
  assert.equal(r.by('tests').status, 'configured');
  assert.equal(r.by('lint').status, 'absent');
});

test('a property check is present or absent', () => {
  assert.equal(run({ deps: depsOf({ js: ['fast-check'] }) }).by('property-based').status, 'present');
  assert.equal(run().by('property-based').status, 'absent');
});

test('a property check counts a command match as present', () => {
  const r = run({ languages: ['python'], sources: wfSources([wl(12, 'pytest --cov --cov-fail-under=90')]) });
  assert.equal(r.by('coverage-threshold').status, 'present');
  assert.equal(r.by('coverage-threshold').evidence[0].kind, 'command');
  const bare = run({ languages: ['python'], sources: wfSources([wl(12, 'pylint --fail-under=9 src')]) });
  assert.equal(bare.by('coverage-threshold').status, 'absent');
});

test('a check whose languages are all missing is not-applicable; language-free checks still apply', () => {
  const r = run({ languages: [] });
  assert.equal(r.by('typecheck').status, 'not-applicable');
  assert.equal(r.by('typecheck').applies, false);
  assert.deepEqual(r.by('typecheck').evidence, []);
  assert.equal(r.by('ci').applies, true);
  assert.equal(r.by('ci').status, 'absent');
  assert.equal(run({ languages: ['rust'] }).by('strict-types').status, 'not-applicable');
});

test('a check for any language with only language-specific variants is not-applicable when none is detected', () => {
  const ids = CHECKS.filter((c) => c.languages.includes('any') && c.variants.every((v) => v.language !== 'any')).map((c) => c.id);
  assert.ok(ids.length >= 4, ids.join(','));
  const none = run({ languages: [] });
  for (const id of ids) {
    assert.equal(none.by(id).status, 'not-applicable', id);
    assert.equal(none.by(id).applies, false, id);
  }
  const truncated = run({ languages: [], truncated: true });
  for (const id of ids) assert.equal(truncated.by(id).status, 'unknown', id);
  assert.equal(run({ languages: ['typescript'] }).by('observability').status, 'absent');
  assert.ok(!baselineGaps(none.checks).some((g) => ids.includes(g.id)));
});

test('variants of a language that is not detected are ignored', () => {
  const r = run({ languages: ['typescript'], deps: depsOf({ python: ['hypothesis'], rust: ['proptest'] }) });
  assert.equal(r.by('property-based').status, 'absent');
  const py = run({ languages: ['python'], deps: depsOf({ python: ['hypothesis'] }) });
  assert.equal(py.by('property-based').status, 'present');
});

test('a truncated scan turns absent into unknown and leaves the other statuses alone', () => {
  const r = run({ truncated: true, deps: depsOf({ js: ['eslint'] }) });
  assert.equal(r.by('lint').status, 'configured');
  assert.equal(r.by('typecheck').status, 'unknown');
  assert.equal(r.by('property-based').status, 'unknown');
  assert.equal(r.by('pinned-actions').status, 'not-applicable');
  assert.ok(!r.checks.some((c) => c.status === 'absent'));
});

test('a truncated scan reports a check of a language that it did not detect as unknown, not not-applicable', () => {
  const r = run({ languages: [], truncated: true });
  assert.equal(r.by('lockfile').status, 'unknown');
  assert.equal(r.by('lockfile').applies, false);
  assert.ok(!baselineGaps(r.checks).some((g) => g.id === 'lockfile'));
  assert.equal(run({ languages: [] }).by('lockfile').status, 'not-applicable');
});

test('unread sources: every tool status below in-workflow becomes unknown, and in-workflow stays', () => {
  const sources = { ...wfSources([wl(9, 'tsc --noEmit')], [tl('package.json', 3, 'eslint .')]), unread: ['.github/workflows/big.yml'] };
  const r = run({ sources, deps: depsOf({ js: ['vitest'] }) });
  assert.equal(r.by('typecheck').status, 'in-workflow');
  assert.equal(r.by('lint').status, 'unknown');
  assert.equal(r.by('tests').status, 'unknown');
  assert.equal(r.by('e2e').status, 'unknown');
  assert.equal(r.by('lockfile').status, 'absent');
  assert.equal(r.by('property-based').status, 'absent');
  // A property check with command patterns can be satisfied by a line of a workflow that was not read.
  assert.equal(run({ sources, languages: ['python'] }).by('coverage-threshold').status, 'unknown');
  assert.deepEqual(r.unread, ['.github/workflows/big.yml']);
  assert.equal(baselineGaps(r.checks).find((g) => g.id === 'lint').status, 'unknown');
});

test('a file that a property check reads and that was skipped makes only that check unknown', () => {
  const big = '{"compilerOptions":{"strict":true}}' + ' '.repeat(300000);
  const r = run({ spec: { 'tsconfig.json': big } });
  assert.equal(r.by('strict-types').status, 'unknown');
  assert.equal(r.by('lint').status, 'absent');
  assert.deepEqual(r.unread, ['tsconfig.json']);
  assert.deepEqual(r.warnings, ['tsconfig.json: not read (larger than 262144 bytes (' + big.length + '))']);
  const missing = run({ spec: {}, files: ['tsconfig.json'] });
  assert.match(missing.warnings[0], /^tsconfig\.json: not read/);
});

test('an unread manifest makes a check with a dependency detector unknown', () => {
  const deps = { ...depsOf(), unread: ['pyproject.toml'] };
  const r = run({ languages: ['python'], deps });
  assert.equal(r.by('property-based').status, 'unknown');
  assert.equal(r.by('lint').status, 'unknown');
  assert.equal(r.by('lockfile').status, 'absent');
  assert.deepEqual(r.unread, ['pyproject.toml']);
});

test('per_language shows which language lacks the check, and the best status is the check status', () => {
  const r = run({ languages: ['typescript', 'python'], sources: wfSources([wl(9, 'pnpm eslint .')]) });
  const lint = r.by('lint');
  assert.equal(lint.status, 'in-workflow');
  assert.deepEqual(lint.per_language, [{ language: 'typescript', status: 'in-workflow' }, { language: 'python', status: 'absent' }]);
  assert.deepEqual(lint.languages, ['typescript', 'python']);
  assert.equal(run({ languages: ['typescript'], sources: wfSources([wl(9, 'pnpm eslint .')]) }).by('lint').per_language, undefined);
  assert.equal(r.by('ci').per_language, undefined);
});

test('baselineGaps lists a baseline check that any detected language lacks, with the status of the check', () => {
  const r = run({
    languages: ['typescript', 'python', 'rust'],
    sources: wfSources([wl(9, 'pnpm eslint .'), wl(10, 'vitest run')], [tl('Makefile', 3, 'ruff check .')]),
  });
  const gaps = baselineGaps(r.checks);
  const lint = gaps.find((g) => g.id === 'lint');
  assert.equal(lint.tier, 'baseline');
  assert.deepEqual(lint.languages, ['python', 'rust']);
  // One id has one status: the gap carries the status of the check, and per_language carries the
  // languages that are below the bar.
  assert.equal(r.by('lint').status, 'in-workflow');
  assert.equal(lint.status, r.by('lint').status);
  assert.deepEqual(lint.per_language, [{ language: 'python', status: 'in-task' }, { language: 'rust', status: 'absent' }]);
  for (const g of gaps) assert.equal(g.status, r.by(g.id).status, g.id);
  assert.equal(lint.catches, r.by('lint').catches);
  assert.ok(gaps.every((g) => r.by(g.id).tier === 'baseline'));
  const ids = gaps.map((g) => g.id);
  assert.deepEqual(ids, CHECKS.map((c) => c.id).filter((id) => ids.includes(id)));
});

test('baselineGaps treats a tool that is in-task or configured as a gap, and one in a workflow as none', () => {
  const wired = run({ sources: wfSources([wl(9, 'tsc --noEmit')]) });
  assert.ok(!baselineGaps(wired.checks).some((g) => g.id === 'typecheck'));
  const task = run({ sources: wfSources([], [tl('package.json', 5, 'tsc --noEmit')]) });
  assert.equal(baselineGaps(task.checks).find((g) => g.id === 'typecheck').status, 'in-task');
  const none = run({ languages: [] });
  assert.ok(!baselineGaps(none.checks).some((g) => g.id === 'lint'));
  assert.deepEqual(baselineGaps(none.checks).find((g) => g.id === 'ci').languages, ['any']);
});

test('STATUSES lists every status that evaluate can return, and no other', () => {
  const seen = new Set();
  const cases = [
    run({ sources: wfSources([wl(9, 'eslint .')]), deps: depsOf({ js: ['knip'] }) }),
    run({ sources: wfSources([], [tl('package.json', 5, 'eslint .')]) }),
    run({ truncated: true }),
    run({ languages: [], deps: depsOf({ js: ['fast-check'] }) }),
    run({ deps: depsOf({ js: ['fast-check'] }) }),
  ];
  for (const c of cases) for (const check of c.checks) seen.add(check.status);
  assert.deepEqual([...seen].sort(), [...STATUSES].sort());
  assert.equal(new Set(STATUSES).size, STATUSES.length);
  assert.deepEqual(STATUSES, ['in-workflow', 'in-task', 'configured', 'present', 'absent', 'unknown', 'not-applicable']);
});

test('dependency detectors match exact names and trailing-star prefixes; the note is the catalogue name', () => {
  const ts = run({ deps: depsOf({ js: ['@sentry/node', '@sentry/react', 'sentry-fake'] }) });
  assert.deepEqual(ts.by('observability').evidence.map((e) => [e.kind, e.note, e.path]), [['dep', '@sentry/*', 'package.json']]);
  const py = run({ languages: ['python'], deps: depsOf({ python: ['Structlog', 'unrelated'] }) });
  assert.equal(py.by('observability').status, 'present');
  assert.deepEqual(py.by('observability').evidence.map((e) => e.note), ['structlog']);
  const rs = run({ languages: ['rust'], deps: depsOf({ rust: ['Antithesis_SDK'] }) });
  assert.equal(rs.by('simulation').status, 'present');
  assert.equal(run({ deps: depsOf({ js: ['eslint-plugin-react'] }) }).by('lint').status, 'absent');
});

test('evidence holds at most 5 items per check, workflow commands first, and counts the rest', () => {
  const many = Array.from({ length: 8 }, (_, i) => tl('pkg' + i + '/package.json', 3, 'eslint .'));
  const lint = run({ sources: wfSources([wl(7, 'eslint src')], many), deps: depsOf({ js: ['eslint'] }) }).by('lint');
  assert.equal(lint.evidence.length, MAX_EVIDENCE);
  assert.deepEqual(lint.evidence[0], { kind: 'command', label: 'ESLint, Biome or Oxlint', path: WF, line: 7, where: 'workflow' });
  assert.deepEqual(lint.evidence.slice(1).map((e) => e.path), ['pkg0/package.json', 'pkg1/package.json', 'pkg2/package.json', 'pkg3/package.json']);
  assert.equal(lint.evidence_omitted, 5);
  const few = run({ deps: depsOf({ js: ['@sentry/node'] }) }).by('observability');
  assert.equal(few.evidence_omitted, undefined);
});

test('evidence order: workflow commands, task commands, text, file, dependency; then path and line', () => {
  const r = run({
    spec: { 'tsconfig.json': '{"compilerOptions": {"strict": true}}' },
    sources: wfSources([wl(3, 'tsc --noEmit'), wl(1, 'tsc -p b')], [tl('package.json', 2, 'tsc'), tl('a/package.json', 9, 'tsc')]),
    deps: depsOf({ js: ['typescript'] }),
  });
  assert.deepEqual(r.by('typecheck').evidence.map((e) => [e.kind, e.where, e.path, e.line]), [
    ['command', 'workflow', WF, 1], ['command', 'workflow', WF, 3],
    ['command', 'task', 'a/package.json', 9], ['command', 'task', 'package.json', 2],
    ['dep', undefined, 'package.json', undefined],
  ]);
});

test('cleanText removes ANSI sequences, every control character including a lone ESC, and format characters', () => {
  assert.equal(cleanText('\x1bc'), 'c');
  assert.equal(cleanText('a\x1bb'), 'ab');
  assert.equal(cleanText('\x1b(0x'), '(0x');
  assert.equal(cleanText('\x1bPq\x1b\\z'), 'Pq\\z');
  assert.equal(cleanText('a\x1b[31mred\x1b[0m\x07 bell\x00 nul\tTab'), 'ared bell nulTab');
  assert.equal(cleanText('a\x1b]0;title\x07b'), 'ab');
  assert.equal(cleanText('\x9bq\x85'), 'q');
  assert.equal(cleanText('  padded  '), 'padded');
  assert.equal(cleanText('a\u{202e}b\u{2066}c\u{200b}d\u{feff}e'), 'abcde');
  assert.equal(cleanText('x'.repeat(600)).length, 500);
  assert.equal(cleanText('x'.repeat(600), 20).length, 20);
});

test('a path with control characters, an ANSI escape and a bidi override is cleaned in the evidence', () => {
  const r = run({ spec: { 'a\nb/\x1b[31mc\u{202e}/snap.snap': 'x' } });
  assert.equal(r.by('snapshot').evidence[0].path, 'ab/c/snap.snap');
});

test('a text detector reports the file and the line, and not the text', () => {
  const r = run({ spec: { 'tsconfig.json': '{\n  "compilerOptions": {\n    "strict": true\n  }\n}\n', 'packages/a/tsconfig.base.json': '{"compilerOptions":{"strict":false}}' } });
  const strict = r.by('strict-types');
  assert.equal(strict.status, 'present');
  assert.deepEqual(strict.evidence, [{ kind: 'text', label: 'tsconfig strict', path: 'tsconfig.json', line: 3 }]);
  const off = run({ spec: { 'tsconfig.json': '{"compilerOptions":{"strict":false}}' } });
  assert.equal(off.by('strict-types').status, 'absent');
});

test('a Python strict mode and a pyright strict mode count; pytest strict does not', () => {
  const mypy = run({ languages: ['python'], spec: { 'pyproject.toml': '[tool.mypy]\nstrict = true\n' } });
  assert.equal(mypy.by('strict-types').status, 'present');
  const pyright = run({ languages: ['python'], spec: { 'pyrightconfig.json': '{ "typeCheckingMode": "strict" }' } });
  assert.equal(pyright.by('strict-types').status, 'present');
  const loose = run({ languages: ['python'], spec: { 'pyproject.toml': '[tool.mypy]\nstrict = false\n' } });
  assert.equal(loose.by('strict-types').status, 'absent');
  const pytest = run({ languages: ['python'], spec: { 'pyproject.toml': '[tool.pytest.ini_options]\nstrict = true\n' } });
  assert.equal(pytest.by('strict-types').status, 'absent');
});

test('gate-command: a defined script is configured, a workflow line that runs it is in-workflow, a package named check is not a script', () => {
  const defined = run({ spec: { 'package.json': '{"scripts":{"check":"pnpm lint && pnpm test"}}' } });
  assert.equal(defined.by('gate-command').status, 'configured');
  const dep = run({ spec: { 'package.json': '{"dependencies":{"validate":"^1.2.3","check":"workspace:*"}}' } });
  assert.equal(dep.by('gate-command').status, 'absent');
  const wired = run({ sources: wfSources([wl(9, 'pnpm check')]), spec: { 'package.json': '{"scripts":{"check":"x y"}}' } });
  assert.equal(wired.by('gate-command').status, 'in-workflow');
  assert.equal(run({ spec: { 'scripts/check.sh': 'echo hi\n' } }).by('gate-command').status, 'configured');
  assert.equal(run({ spec: { Makefile: 'check: lint test\n\ttrue\n' } }).by('gate-command').status, 'configured');
  const ci = run({ sources: wfSources([wl(9, 'mise run ci')]) });
  assert.equal(ci.by('gate-command').status, 'in-workflow');
  const task = run({ sources: wfSources([], [tl('Makefile', 4, 'make check')]) });
  assert.equal(task.by('gate-command').status, 'in-task');
});

test('pinned-actions: all pinned is present; one tag is absent with the unpinned lines as evidence', () => {
  const sha = 'a'.repeat(40);
  const pinned = [
    wl(5, 'actions/checkout@' + sha, 'uses'),
    wl(6, 'actions/setup-node@' + sha, 'uses'),
    wl(7, './.github/actions/local', 'uses'),
    wl(8, 'docker://alpine@sha256:' + 'b'.repeat(64), 'uses'),
  ];
  const ok = run({ sources: wfSources(pinned) }).by('pinned-actions');
  assert.equal(ok.status, 'present');
  assert.deepEqual(ok.evidence.map((e) => e.note), ['3 third-party uses: lines, all pinned (ci.yml 3)']);
  const mixed = run({
    sources: wfSources([...pinned, wl(9, 'actions/cache@v4', 'uses'), wl(10, 'docker://alpine:3.20', 'uses'), wl(11, 'org/x@' + 'c'.repeat(39), 'uses')]),
  }).by('pinned-actions');
  assert.equal(mixed.status, 'absent');
  assert.deepEqual(mixed.evidence.map((e) => [e.kind, e.path, e.line, e.note]), [
    ['text', WF, 9, 'not pinned to a commit'], ['text', WF, 10, 'not pinned to a commit'], ['text', WF, 11, 'not pinned to a commit'],
  ]);
});

test('pinned-actions is not-applicable with no workflow or with only local actions', () => {
  assert.equal(run().by('pinned-actions').status, 'not-applicable');
  assert.equal(run().by('pinned-actions').applies, false);
  assert.equal(run({ sources: wfSources([wl(5, './.github/actions/x', 'uses')]) }).by('pinned-actions').status, 'not-applicable');
  assert.equal(run({ truncated: true }).by('pinned-actions').status, 'not-applicable');
});

test('pinned-actions reads local action files, a job-level reusable workflow and every workflow file', () => {
  const SCHED = '.github/workflows/nightly.yml';
  const sha = 'd'.repeat(40);
  const sources = sourcesOf({
    workflows: [{ path: WF, events: ['push'] }, { path: SCHED, events: ['schedule'] }],
    workflow_lines: [wl(6, 'actions/checkout@' + sha, 'uses'), wl(6, 'actions/checkout@' + sha, 'uses', SCHED), wl(7, 'org/shared/.github/workflows/x.yml@v1', 'uses', SCHED)],
    task_lines: [{ path: '.github/actions/setup/action.yml', line: 4, text: 'actions/cache@v4', kind: 'uses' }, tl('package.json', 2, 'actions/other@v1')],
  });
  const check = run({ sources }).by('pinned-actions');
  assert.equal(check.status, 'absent');
  assert.deepEqual(check.evidence.map((e) => [e.path, e.line]), [['.github/actions/setup/action.yml', 4], [SCHED, 7]]);
});

test('pinned-actions: lists up to 10 unpinned lines, and a value that is neither local nor remote is a warning without the value', () => {
  const many = Array.from({ length: 12 }, (_, i) => wl(5 + i, 'org/a' + i + '@v1', 'uses'));
  const expression = '$' + '{{ matrix.action }}';
  const r = run({ sources: wfSources([...many, wl(20, '$/.github/actions/x', 'uses'), wl(21, expression, 'uses')]) });
  const check = r.by('pinned-actions');
  assert.equal(check.status, 'absent');
  assert.equal(check.evidence.length, 10);
  assert.equal(check.evidence_omitted, 2);
  assert.deepEqual(r.warnings, ['.github/workflows/ci.yml: 2 uses: lines neither a local path nor a remote action, not counted (first at line 20)']);
  const onlyOdd = run({ sources: wfSources([wl(20, '$/.github/actions/x', 'uses')]) });
  assert.equal(onlyOdd.by('pinned-actions').status, 'not-applicable');
  assert.equal(onlyOdd.warnings.length, 1);
});

test('pinned-actions with an unread workflow: absent when an unpinned line is visible, otherwise unknown', () => {
  const sha = 'a'.repeat(40);
  const unread = ['.github/workflows/big.yml'];
  const onePinned = { ...wfSources([wl(5, 'actions/checkout@' + sha, 'uses')]), unread };
  assert.equal(run({ sources: onePinned }).by('pinned-actions').status, 'unknown');
  const onlyUnread = { ...sourcesOf({ workflows: [{ path: unread[0], events: null }] }), unread };
  assert.equal(run({ sources: onlyUnread }).by('pinned-actions').status, 'unknown');
  const loose = { ...wfSources([wl(5, 'actions/checkout@v4', 'uses')]), unread };
  assert.equal(run({ sources: loose }).by('pinned-actions').status, 'absent');
  const taskUnread = { ...wfSources([wl(5, 'actions/checkout@' + sha, 'uses')]), unread: ['Makefile'] };
  assert.equal(run({ sources: taskUnread }).by('pinned-actions').status, 'present');
});

test('ci: one evidence item per workflow with its events, one per file of another system with "not read"', () => {
  const sources = sourcesOf({
    workflows: [
      { path: '.github/workflows/a.yml', events: ['pull_request', 'push'] },
      { path: '.github/workflows/b.yml', events: null },
      { path: '.github/workflows/c.yml', events: [] },
    ],
    other_ci: ['.gitlab-ci.yml'],
  });
  const ci = run({ sources, files: ['.github/workflows/a.yml', '.github/workflows/b.yml', '.github/workflows/c.yml', '.gitlab-ci.yml'] }).by('ci');
  assert.equal(ci.status, 'present');
  assert.deepEqual(ci.evidence.map((e) => [e.kind, e.path, e.note]), [
    ['file', '.github/workflows/a.yml', 'events: pull_request, push'],
    ['file', '.github/workflows/b.yml', 'events: not understood'],
    ['file', '.github/workflows/c.yml', 'events: none'],
    ['file', '.gitlab-ci.yml', 'not read'],
  ]);
  const unreadFile = sourcesOf({ workflows: [{ path: '.github/workflows/a.yml', events: null }], unread: ['.github/workflows/a.yml'] });
  assert.equal(run({ sources: unreadFile, files: ['.github/workflows/a.yml'] }).by('ci').evidence[0].note, 'not read');
});

test('agent-hooks reports event names and counts, never the value of another key', () => {
  const settings = JSON.stringify({
    env: { SECRET_TOKEN: 'do-not-print-me' },
    permissions: { allow: ['Bash(rm:*)'] },
    hooks: { Stop: [{ hooks: [{ type: 'command', command: 'echo do-not-print-me-either' }] }], PreToolUse: [{}, {}], PostToolUse: [] },
  });
  const hooks = run({ spec: { '.claude/settings.json': settings } }).by('agent-hooks');
  assert.equal(hooks.status, 'present');
  assert.deepEqual(hooks.evidence, [{ kind: 'text', label: 'Claude Code hooks', path: '.claude/settings.json', note: 'hooks: PreToolUse (2), Stop (1)' }]);
  assert.doesNotMatch(JSON.stringify(hooks), /do-not-print-me|SECRET|Bash\(rm/);
  const odd = run({ spec: { '.claude/settings.json': JSON.stringify({ hooks: { 'Evil\x1b[31m name': [{}], Stop: [{}] } }) } }).by('agent-hooks');
  assert.equal(odd.evidence[0].note, 'hooks: Stop (1), and 1 more');
  assert.equal(run({ spec: { '.codex/hooks.json': '{}' } }).by('agent-hooks').status, 'present');
});

test('agent-hooks: empty arrays, an empty object and disableAllHooks are absent; invalid JSON is unknown and unread', () => {
  const status = (settings) => run({ spec: { '.claude/settings.json': settings } }).by('agent-hooks').status;
  assert.equal(status('{"hooks":{}}'), 'absent');
  assert.equal(status('{"hooks":{"PreToolUse":[],"Stop":[]}}'), 'absent');
  assert.equal(status('{"disableAllHooks":true,"hooks":{"Stop":[{}]}}'), 'absent');
  assert.equal(status('{"hooks":{"Stop":[{}]}}'), 'present');
  const bad = run({ spec: { '.claude/settings.json': '{not json' } });
  assert.equal(bad.by('agent-hooks').status, 'unknown');
  assert.deepEqual(bad.unread, ['.claude/settings.json']);
  assert.deepEqual(bad.warnings, ['.claude/settings.json: not valid JSON']);
  assert.equal(bad.by('lint').status, 'absent');
  assert.equal(status('\u{feff}{"hooks":{"Stop":[{}]}}'), 'present');
});

test('agent-rules carries the line count of each rules file in the note', () => {
  const rules = run({ spec: { 'AGENTS.md': 'a\nb\nc\n', 'CLAUDE.md': 'one', 'pkg/AGENTS.md': '' } }).by('agent-rules');
  assert.equal(rules.status, 'present');
  assert.deepEqual(rules.evidence.map((e) => [e.path, e.note]), [['AGENTS.md', '3 lines'], ['CLAUDE.md', '1 line'], ['pkg/AGENTS.md', '0 lines']]);
});

test('agent-rules lists up to ten rules files, root files first, and counts the rest', () => {
  // '0pkg01/AGENTS.md' sorts before 'AGENTS.md' by code unit, and the collector keeps 50 files:
  // without the depth order, the root files would not reach the evidence.
  const spec = { 'AGENTS.md': 'a\n', 'CLAUDE.md': 'b\n' };
  for (let i = 1; i <= 60; i += 1) spec['0pkg' + String(i).padStart(2, '0') + '/AGENTS.md'] = 'c\n';
  const rules = run({ spec }).by('agent-rules');
  assert.equal(rules.evidence.length, 10);
  assert.deepEqual(rules.evidence.slice(0, 3).map((e) => e.path), ['AGENTS.md', 'CLAUDE.md', '0pkg01/AGENTS.md']);
  assert.equal(rules.evidence_omitted, 52);
});

test('agent-rules counts a file once when two patterns match it, and detects the other rule-file formats', () => {
  const twice = run({ spec: { '.cursor/rules/AGENTS.md': 'a\n' } }).by('agent-rules');
  assert.deepEqual(twice.evidence.map((e) => e.path), ['.cursor/rules/AGENTS.md']);
  assert.equal(twice.evidence_omitted, undefined);
  const spec = { 'pkg/AGENTS.override.md': 'a\n', '.claude/rules/style.md': 'b\n', '.github/instructions/api.instructions.md': 'c\n' };
  assert.deepEqual(run({ spec }).by('agent-rules').evidence.map((e) => e.path).sort(), Object.keys(spec).sort());
});

test('feedback-loop file checks: lockfile, toolchain, hooks, dev environment, evals', () => {
  const r = run({
    spec: { 'pnpm-lock.yaml': '', '.nvmrc': '20\n', '.husky/pre-commit': 'x', '.devcontainer/devcontainer.json': '{}', 'evals/a/case.json': '{}' },
  });
  for (const id of ['lockfile', 'pinned-toolchain', 'pre-commit', 'dev-environment', 'evals']) assert.equal(r.by(id).status, 'present', id);
  const prepare = run({ spec: { 'package.json': '{\n"scripts": {\n"prepare": "husky"\n}\n}\n' } });
  assert.equal(prepare.by('pre-commit').status, 'present');
  const hashed = run({ languages: ['python'], spec: { 'scripts/ci/requirements.txt': 'PyYAML==6.0.3 \\\n    --hash=sha256:0123abcd\n' } }).by('lockfile');
  assert.equal(hashed.status, 'present');
  assert.deepEqual(hashed.evidence.map((e) => [e.kind, e.path, e.line]), [['text', 'scripts/ci/requirements.txt', 2]]);
  assert.equal(run({ languages: ['python'], spec: { 'requirements.txt': 'PyYAML==6.0.3\n' } }).by('lockfile').status, 'absent');
  const engines = run({ spec: { 'package.json': '{"engines":{"node":">=20"},"packageManager":"pnpm@9"}' } });
  assert.equal(engines.by('pinned-toolchain').status, 'absent');
});

// ---------------------------------------------------------------------------------------------
// What counts as a command

test('a line that names a tool without running it is not a command: install, echo, command -v', () => {
  const lines = [
    wl(3, 'pip install mypy black pytest'),
    wl(4, 'brew install shellcheck shfmt'),
    wl(5, 'npm i -D eslint prettier vitest'),
    wl(6, 'cargo install cargo-machete'),
    wl(7, 'sudo apt-get install -y shellcheck'),
    wl(8, 'uv tool install ruff'),
    wl(9, 'echo "== shellcheck ==" && echo mypy'),
    wl(10, 'if ! command -v shellcheck >/dev/null; then exit 1; fi'),
    wl(11, 'sudo apt-get install -y shellcheck jq shfmt pytest mypy'),
  ];
  const r = run({ languages: ['typescript', 'python', 'rust', 'shell'], sources: wfSources(lines) });
  for (const id of ['typecheck', 'lint', 'format', 'tests', 'unused-code']) assert.equal(r.by(id).status, 'absent', id);
  const real = run({ languages: ['python'], sources: wfSources([...lines, wl(13, 'pip install mypy && mypy src')]) });
  assert.equal(real.by('typecheck').status, 'in-workflow');
  assert.deepEqual(real.by('typecheck').evidence.filter((e) => e.kind === 'command').map((e) => e.line), [13]);
});

test('a task line counts when it names the tool as a command, and an echo does not', () => {
  const r = run({ languages: ['python'], sources: wfSources([], [tl('Makefile', 5, 'uv run ruff check .'), tl('Makefile', 6, '@echo ruff mypy pytest')]) });
  assert.equal(r.by('lint').status, 'in-task');
  assert.deepEqual(r.by('lint').evidence.map((e) => e.line), [5]);
  assert.equal(r.by('typecheck').status, 'absent');
  assert.equal(r.by('tests').status, 'absent');
});

test('a config file name is not a command: eslint.config.js, vitest.config.ts, mypy.ini', () => {
  const lines = [wl(4, 'cat eslint.config.js vitest.config.ts mypy.ini'), wl(6, 'npm run build')];
  const r = run({ languages: ['typescript', 'python'], sources: wfSources(lines), deps: depsOf({ js: ['eslint', 'vitest'] }) });
  assert.equal(r.by('lint').status, 'configured');
  assert.equal(r.by('tests').status, 'configured');
  assert.equal(r.by('typecheck').status, 'absent');
});

test('a "uses:" line matches as "uses: <value>": the Ruff and ShellCheck actions count as lint', () => {
  const r = run({ languages: ['python', 'shell'], sources: wfSources([wl(5, 'astral-sh/ruff-action@v3', 'uses'), wl(6, 'ludeeus/action-shellcheck@2.0.0', 'uses')]) });
  assert.deepEqual(r.by('lint').per_language, [{ language: 'python', status: 'in-workflow' }, { language: 'shell', status: 'in-workflow' }]);
});

test('a line of a local action file is a task line, and its where is task', () => {
  const sources = wfSources([], [{ path: '.github/actions/lint/action.yml', line: 8, text: 'eslint .', kind: 'run' }]);
  const lint = run({ sources }).by('lint');
  assert.equal(lint.status, 'in-task');
  assert.deepEqual(lint.evidence.map((e) => [e.path, e.line, e.where]), [['.github/actions/lint/action.yml', 8, 'task']]);
});

test('ruff hooks that "pre-commit run" runs count as lint and format in a task source', () => {
  const hooks = [tl('.pre-commit-config.yaml', 4, '- id: ruff'), tl('.pre-commit-config.yaml', 5, '- id: ruff-format')];
  const r = run({ languages: ['python'], sources: wfSources([], hooks) });
  assert.equal(r.by('lint').status, 'in-task');
  assert.equal(r.by('format').status, 'in-task');
});

test('python tests: a script whose name only contains "test" is not a test run', () => {
  const r = run({ languages: ['python'], sources: wfSources([wl(5, 'python scripts/fetch_latest.py'), wl(6, 'python3 scripts/contest_results.py')]) });
  assert.equal(r.by('tests').status, 'absent');
  const real = run({ languages: ['python'], sources: wfSources([wl(5, 'python -m pytest -q')]) });
  assert.equal(real.by('tests').status, 'in-workflow');
  assert.equal(run({ languages: ['python'], files: ['skills/x/test_a.py'] }).by('tests').status, 'configured');
});

test('shell tests: *.test.sh files and a run of one; a shellcheck of one is not a run', () => {
  const shell = run({ languages: ['shell'], files: ['a.test.sh'], sources: wfSources([wl(5, 'bash a.test.sh')]) });
  assert.equal(shell.by('tests').status, 'in-workflow');
  assert.equal(run({ languages: ['shell'], files: ['a.test.sh'] }).by('tests').status, 'configured');
  const lint = run({ languages: ['shell'], files: ['a.test.sh'], sources: wfSources([wl(5, 'shellcheck scripts/*.test.sh')]) });
  assert.equal(lint.by('tests').status, 'configured');
});

test('rust: a cargo command with a toolchain word counts', () => {
  const r = run({ languages: ['rust'], sources: wfSources([wl(5, 'cargo +nightly fmt --all -- --check'), wl(6, 'cargo +nightly clippy -- -D warnings'), wl(7, 'cargo +stable test')]) });
  for (const id of ['format', 'lint', 'tests']) assert.equal(r.by(id).status, 'in-workflow', id);
});

test('e2e: a Python project that installs Playwright browsers does not run end-to-end tests', () => {
  const r = run({ languages: ['python'], deps: depsOf({ python: ['pytest-playwright'] }), sources: wfSources([wl(5, 'playwright install --with-deps')]) });
  assert.equal(r.by('e2e').status, 'configured');
});

test('a Bats dependency counts for shell, and a ty dependency alone is not strict typing', () => {
  const bats = run({ languages: ['shell'], deps: depsOf({ js: ['bats'] }) });
  assert.equal(bats.by('tests').status, 'configured');
  const ty = run({ languages: ['python'], deps: depsOf({ python: ['ty'] }) });
  assert.equal(ty.by('strict-types').status, 'absent');
  const config = run({ languages: ['python'], spec: { 'pyproject.toml': '[tool.ty.rules]\nx = 1\n' } });
  assert.equal(config.by('strict-types').status, 'present');
});

test('skills in skills/NAME/SKILL.md and evals in docs/evals count', () => {
  const r = run({ files: ['skills/review/SKILL.md', 'docs/evals/a.json', 'examples/promptfooconfig.cjs'] });
  assert.equal(r.by('agent-skills').status, 'present');
  assert.equal(r.by('evals').status, 'present');
  assert.equal(run({ files: ['examples/promptfooconfig.cjs'] }).by('evals').status, 'present');
  assert.equal(run({ files: ['docs/evals.md'] }).by('evals').status, 'absent');
});

// ---------------------------------------------------------------------------------------------
// Trunk

const TRUNK_YAML = 'version: 0.1\ncli:\n  version: 1.22.0\nlint:\n  enabled:\n    - prettier@3.7.4\n    - shfmt@3.6.0\n    - shellcheck@0.11.0\n    - actionlint@1.7.4\n  disabled:\n    - eslint\nactions:\n  enabled:\n    - trunk-fmt-pre-commit\n    - commitlint\n';
const perLanguage = (check, language) => check.per_language.find((p) => p.language === language).status;

test('Trunk: enabled linters are configured; a Trunk run on a workflow line makes them in-workflow', () => {
  const spec = { '.trunk/trunk.yaml': TRUNK_YAML };
  const languages = ['typescript', 'shell'];
  const configured = run({ spec, languages });
  assert.equal(configured.by('format').status, 'configured');
  assert.equal(perLanguage(configured.by('lint'), 'shell'), 'configured');
  assert.equal(perLanguage(configured.by('lint'), 'typescript'), 'absent');
  assert.equal(configured.by('pre-commit').status, 'present');
  const action = run({ spec, languages, sources: wfSources([wl(5, 'trunk-io/trunk-action@' + 'e'.repeat(40), 'uses')]) });
  assert.equal(action.by('format').status, 'in-workflow');
  assert.equal(perLanguage(action.by('lint'), 'shell'), 'in-workflow');
  assert.equal(perLanguage(action.by('lint'), 'typescript'), 'absent');
  assert.deepEqual(action.by('lint').evidence.map((e) => [e.kind, e.path, e.line, e.where]), [
    ['command', WF, 5, 'workflow'], ['text', '.trunk/trunk.yaml', 8, undefined],
  ]);
  const cli = run({ spec, languages, sources: wfSources([wl(5, './tools/trunk check --ci --all')]) });
  assert.equal(perLanguage(cli.by('lint'), 'shell'), 'in-workflow');
  const fmtOnly = run({ spec, languages, sources: wfSources([wl(5, 'trunk fmt --ci')]) });
  assert.equal(fmtOnly.by('format').status, 'in-workflow');
  assert.equal(perLanguage(fmtOnly.by('lint'), 'shell'), 'configured');
  const task = run({ spec, languages, sources: wfSources([], [tl('package.json', 4, 'trunk fmt')]) });
  assert.equal(task.by('format').status, 'in-task');
});

test('Trunk: a disabled linter, no linter of the language, or a nested package list counts for nothing', () => {
  const noLint = run({ spec: { '.trunk/trunk.yaml': 'lint:\n  disabled:\n    - prettier\n' }, sources: wfSources([wl(5, 'trunk check')]) });
  assert.equal(noLint.by('format').status, 'absent');
  assert.equal(run({ sources: wfSources([wl(5, 'trunk check')]) }).by('lint').status, 'absent');
  const nested = 'lint:\n  enabled:\n    - eslint@8.57.0:\n        packages:\n          - prettier@3.0.0\n';
  const r = run({ spec: { '.trunk/trunk.yaml': nested }, sources: wfSources([wl(5, 'trunk check')]) });
  assert.equal(r.by('lint').status, 'in-workflow');
  assert.equal(r.by('format').status, 'absent');
});

test('model-checking and proofs: a model or proof file alone is configured; a line that runs the checker is in-task or in-workflow', () => {
  const lone = run({ spec: { 'specs/A.tla': '', 'Cap.lean': '' }, languages: [] });
  assert.equal(lone.by('model-checking').status, 'configured');
  assert.equal(lone.by('proofs').status, 'configured');
  const ran = run({
    spec: { 'specs/A.tla': '', 'lakefile.toml': '' }, languages: [],
    sources: wfSources([wl(5, 'java -cp tla2tools.jar tlc2.TLC specs/A.tla')], [tl('Makefile', 2, 'lake build')]),
  });
  assert.equal(ran.by('model-checking').status, 'in-workflow');
  assert.equal(ran.by('proofs').status, 'in-task');
  assert.equal(run({ languages: [] }).by('model-checking').status, 'absent');
});

test('pairs: a P project or an Isabelle ROOT counts only with its .p or .thy file in the same directory or below', () => {
  const p = run({ spec: { 'model/Main.pproj': '', 'model/PSrc/Main.p': '' }, languages: [] });
  assert.equal(p.by('model-checking').status, 'configured');
  assert.deepEqual(p.by('model-checking').evidence.map((e) => [e.kind, e.path, e.label]), [['file', 'model/Main.pproj', 'P models']]);
  assert.equal(run({ spec: { 'model/Main.pproj': '', 'other/Main.p': '' }, languages: [] }).by('model-checking').status, 'absent');
  assert.equal(run({ spec: { 'src/main.p': '' }, languages: [] }).by('model-checking').status, 'absent');
  const isa = run({ spec: { 'thy/ROOT': '', 'thy/Cap/Cap.thy': '' }, languages: [] });
  assert.equal(isa.by('proofs').status, 'configured');
  assert.equal(run({ spec: { ROOT: '' }, languages: [] }).by('proofs').status, 'absent');
  assert.equal(run({ spec: { 'a/ROOT': '', 'b/A.thy': '' }, languages: [] }).by('proofs').status, 'absent');
  const ran = run({ spec: { 'thy/ROOT': '', 'thy/A.thy': '' }, languages: [], sources: wfSources([wl(5, 'isabelle build -D thy')]) });
  assert.equal(ran.by('proofs').status, 'in-workflow');
});

test('guardPattern follows the CODEOWNERS pattern rules', () => {
  const cases = [
    ['*', ['a.js', 'x/y/z.md'], []],
    ['*.js', ['a.js', 'x/b.js'], ['a.ts']],
    ['/docs/', ['docs/a.md', 'docs/x/b.md'], ['x/docs/a.md', 'docs']],
    ['docs/*', ['docs/a.md'], ['docs/x/b.md']],
    ['apps/', ['apps/a', 'x/apps/b'], ['apps']],
    ['/.github/workflows/**', ['.github/workflows/ci.yml'], ['.github/CODEOWNERS']],
    ['**/tests', ['tests/a.py', 'x/tests/b.py'], ['tests.py']],
    ['/src/**/test_*.py', ['src/test_a.py', 'src/x/y/test_b.py'], ['src/a.py']],
    ['tests', ['tests', 'tests/a', 'x/tests/b'], ['tests2/a']],
    ['a?.md', ['ab.md'], ['abc.md', 'a/.md']],
  ];
  for (const [pattern, yes, no] of cases) {
    const re = guardPattern(pattern);
    for (const p of yes) assert.ok(re.test(p), pattern + ' should match ' + p);
    for (const p of no) assert.ok(!re.test(p), pattern + ' should not match ' + p);
  }
  assert.equal(guardPattern('/'), null);
  // "**/" names directories only: no file at the root matches.
  assert.ok(!guardPattern('**/').test('Makefile') && guardPattern('**/').test('a/b'));
  assert.ok(guardPattern('logs/**').test('logs/a') && !guardPattern('logs/**').test('logs'), 'logs/** is the inside of logs');
  assert.ok(guardPattern('/a/b/**').test('a/b/c') && !guardPattern('/a/b/**').test('x/a/b/c'));
  assert.ok(!guardPattern('docs/*').test('docs/x/b.md') && guardPattern('docs/*', { dirContents: true }).test('docs/x/b.md'));
  assert.ok(guardPattern('foo**bar').test('x/fooZbar'), 'a ** inside a segment is a *');
  assert.ok(!guardPattern('foo**bar').test('foo/bar'));
  // CODEOWNERS reads "[" as a literal; deny rules read a class.
  assert.ok(guardPattern('/a[b].md').test('a[b].md') && !guardPattern('/a[b].md').test('ab.md'));
  assert.ok(guardPattern('/a[b-d].md', { classes: true }).test('ac.md') && !guardPattern('/a[!b-d].md', { classes: true }).test('ac.md'));
  assert.ok(guardPattern('/a[b.md', { classes: true }).test('a[b.md'), 'an unclosed class is a literal');
  assert.ok(guardPattern('a\\*b').test('a*b') && !guardPattern('a\\*b').test('axb'), 'an escaped * is a literal');
});

test('guardPattern takes bounded time on a pattern built to make a backtracking matcher stall', () => {
  const pattern = '/' + Array(30).fill('**/a*a*a*a*a*').join('/') + 'b';
  const paths = Array.from({ length: 200 }, (_, i) => Array(40).fill('a'.repeat(60)).join('/') + i);
  const started = performance.now();
  const re = guardPattern(pattern);
  for (const p of paths) assert.equal(re.test(p), false);
  assert.ok(performance.now() - started < 5000, 'took ' + (performance.now() - started) + ' ms');
});

test('check-integrity: CODEOWNERS counts guarded files per class, the last entry wins, and no pattern or owner is printed', () => {
  const spec = {
    '.github/workflows/ci.yml': '', 'tests/a.test.ts': '', 'src/b.spec.ts': '', 'tsconfig.json': '{}',
    'CODEOWNERS': '# x\n*  @octo/all\n/* @octo/root\n*.ts\n/.github/ @octo/ci # inline\n/tests/ not-an-owner\n',
  };
  const c = run({ spec }).by('check-integrity');
  assert.equal(c.status, 'present');
  assert.deepEqual(c.evidence, [{
    kind: 'text', label: 'CODEOWNERS', path: 'CODEOWNERS',
    note: 'owners for workflows 1 of 1, tests 0 of 2, gate config 2 of 2; a catch-all entry at line 2',
  }]);
  assert.doesNotMatch(JSON.stringify(c), /octo/);
  // .github/CODEOWNERS comes before the root file, as on GitHub.
  const first = run({ spec: { ...spec, '.github/CODEOWNERS': '/tests/ @octo/t\n' } }).by('check-integrity');
  assert.equal(first.evidence[0].path, '.github/CODEOWNERS');
  assert.match(first.evidence[0].note, /^owners for workflows 0 of 1, tests 1 of 2, gate config 0 of 3$/);
  const emu = run({ spec: { '.github/workflows/ci.yml': '', 'CODEOWNERS': '/.github/ @alice_acme\n' } }).by('check-integrity');
  assert.equal(emu.status, 'present', 'an Enterprise Managed User owner is valid');
  const root = run({ spec: { '.github/workflows/ci.yml': '', 'CODEOWNERS': '/* @octo/all\n' } }).by('check-integrity');
  // /* owns root files only (here the CODEOWNERS file itself), and the note calls it no catch-all.
  assert.equal(root.evidence[0].note, 'owners for workflows 0 of 1, gate config 1 of 1');
  const none = run({ spec: { '.github/workflows/ci.yml': '', 'CODEOWNERS': '/docs/ @octo/docs\n' } }).by('check-integrity');
  assert.equal(none.status, 'absent');
  assert.deepEqual(none.evidence, []);
  assert.equal(run({ spec: { 'tests/a.test.ts': '' } }).by('check-integrity').status, 'absent');
});

test('check-integrity: Claude Code deny rules that stop an edit count, read as Claude Code reads them', () => {
  const spec = { '.github/workflows/ci.yml': '', 'tests/a.test.ts': '', 'pkg/tests/b.test.ts': '', 'pkg/tests/sample.test.ts': '' };
  const deny = (rules) => run({ spec: { ...spec, '.claude/settings.json': JSON.stringify({ permissions: { deny: rules, allow: ['Edit'] } }) } }).by('check-integrity');
  const note = (rules) => deny(rules).evidence[0]?.note ?? 'none';
  // "dir/**" with one name matches that directory at any depth; "/dir/**" only at the root.
  assert.equal(note(['Edit(tests/**)']), 'edits denied for workflows 0 of 1, tests 3 of 3, gate config 0 of 1');
  assert.equal(note(['Edit(/tests/**)']), 'edits denied for workflows 0 of 1, tests 1 of 3, gate config 0 of 1');
  // A Read deny rule also blocks Edit and Write.
  assert.equal(note(['Read(./tests/**)']), 'edits denied for workflows 0 of 1, tests 3 of 3, gate config 0 of 1');
  // A bare name matches at any depth; a wildcard segment covers the files below the directories it matches.
  assert.equal(note(['Edit(*.test.ts)']), 'edits denied for workflows 0 of 1, tests 3 of 3, gate config 0 of 1');
  assert.equal(note(['Edit(/.github/*)']), 'edits denied for workflows 1 of 1, tests 0 of 3, gate config 0 of 1');
  // A "!" rule carves its paths out of the path and ./path rules before it, not out of "/" rules,
  // and not out of a rule that blocks a directory as a whole.
  assert.equal(note(['Edit(*.test.ts)', 'Edit(!sample.test.ts)']), 'edits denied for workflows 0 of 1, tests 2 of 3, gate config 0 of 1');
  assert.equal(note(['Edit(tests/**)', 'Edit(!pkg/tests/sample.test.ts)']), 'edits denied for workflows 0 of 1, tests 3 of 3, gate config 0 of 1');
  assert.equal(note(['Edit(/tests/**)', 'Edit(!a.test.ts)']), 'edits denied for workflows 0 of 1, tests 1 of 3, gate config 0 of 1');
  // A carve-out stays within its tool: an Edit carve-out leaves a Read rule whole.
  assert.equal(note(['Read(*.test.ts)', 'Edit(!*.test.ts)']), 'edits denied for workflows 0 of 1, tests 3 of 3, gate config 0 of 1');
  // Deny paths read gitignore character classes.
  assert.equal(note(['Edit(/tests/*.[jt]s)']), 'edits denied for workflows 0 of 1, tests 1 of 3, gate config 0 of 1');
  assert.equal(note(['Edit(*.test.[!j]s)']), 'edits denied for workflows 0 of 1, tests 3 of 3, gate config 0 of 1');
  assert.equal(note(['Edit(/pkg/[st]ests/**)']), 'edits denied for workflows 0 of 1, tests 2 of 3, gate config 0 of 1');
  // A bare Edit denies every edit; Write, MultiEdit and NotebookEdit guard nothing, bare or with a path.
  assert.equal(note(['Edit']), 'edits denied for workflows 1 of 1, tests 3 of 3, gate config 1 of 1');
  assert.equal(deny(['Write', 'Write(*)', 'MultiEdit', 'NotebookEdit', 'Write(/.github/workflows/*.yml)', 'MultiEdit(tests/**)']).status, 'absent');
  assert.equal(deny(['Bash(rm:*)', 'Grep(tests/**)', 'Edit(//etc/**)', 'Edit(~/x/**)', 'Edit(!tests/**)', 42]).status, 'absent');
  assert.equal(deny([]).status, 'absent');
});

test('an invalid .claude/settings.json makes agent-hooks and check-integrity unknown, with one warning', () => {
  const bad = run({ spec: { '.claude/settings.json': '{not json', '.github/workflows/ci.yml': '' } });
  assert.equal(bad.by('agent-hooks').status, 'unknown');
  assert.equal(bad.by('check-integrity').status, 'unknown');
  assert.deepEqual(bad.warnings, ['.claude/settings.json: not valid JSON']);
  assert.deepEqual(bad.unread, ['.claude/settings.json']);
});

test('agent-verify: a verify skill or command', () => {
  assert.equal(run({ spec: { '.claude/commands/verify.md': '' } }).by('agent-verify').status, 'present');
  assert.equal(run({ spec: { '.claude/commands/qa/verify-ui.md': '' } }).by('agent-verify').status, 'present');
  assert.equal(run({ spec: { '.claude/skills/verify-app/SKILL.md': '' } }).by('agent-verify').status, 'present');
  assert.equal(run({ spec: { '.agents/skills/verify/SKILL.md': '' } }).by('agent-verify').status, 'present');
  assert.equal(run({ spec: { '.claude/commands/deploy.md': '' } }).by('agent-verify').status, 'absent');
  for (const path of ['.claude/commands/unverified.md', '.claude/skills/verifying-signatures/SKILL.md']) {
    assert.equal(run({ spec: { [path]: '' } }).by('agent-verify').status, 'absent', path);
  }
});
