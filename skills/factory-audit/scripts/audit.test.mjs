import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SKIP_DIRS, listFiles } from '../../ci-setup/scripts/lib/signals.mjs';
import { plainTmpRoot } from '../../ci-setup/tests/plain-tmp.mjs';
import { audit, buildReport, detectLanguages, githubRepo, main, parseGithubUrl } from './audit.mjs';
import { CHECKS, GROUPS, IGNORED_TEXT } from './lib/catalogue.mjs';
import { STATUSES } from './lib/evaluate.mjs';
import { renderMarkdown as renderMarkdownOf } from './lib/render.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const AUDIT = join(HERE, 'audit.mjs');
const FIXTURES = join(HERE, '..', 'tests', 'fixtures');

const roots = [];
after(() => {
  for (const r of roots) rmSync(r, { recursive: true, force: true });
});

function scratch(base = tmpdir()) {
  const dir = mkdtempSync(join(base, 'factory-audit-cli-'));
  roots.push(dir);
  return dir;
}

function tree(spec) {
  const dir = scratch();
  for (const [rel, content] of Object.entries(spec)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}

function copyFixture(name, base) {
  const dir = scratch(base);
  cpSync(join(FIXTURES, name), dir, { recursive: true });
  return dir;
}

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
let tick = 1700000000;

function git(dir, ...args) {
  tick += 60;
  const date = String(tick) + ' +0000';
  const r = spawnSync('git', ['-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', '-C', dir, ...args], {
    encoding: 'utf8', env: { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date },
  });
  assert.equal(r.status, 0, 'git ' + args.join(' ') + ': ' + r.stderr);
}

function gitRepo(dir, subjects) {
  git(dir, 'init', '-q', '-b', 'main');
  subjects.forEach((subject, i) => {
    writeFileSync(join(dir, 'history-' + i + '.txt'), subject);
    git(dir, 'add', '-A');
    git(dir, 'commit', '-q', '-m', subject);
  });
}

function snapshot(dir) {
  const out = {};
  const walk = (rel) => {
    for (const e of readdirSync(join(dir, rel), { withFileTypes: true })) {
      const path = rel === '' ? e.name : rel + '/' + e.name;
      if (e.isDirectory()) {
        out[path + '/'] = 'dir';
        walk(path);
      } else {
        const bytes = readFileSync(join(dir, path));
        out[path] = createHash('sha256').update(bytes).digest('hex') + ':' + bytes.length;
      }
    }
  };
  walk('');
  return out;
}

const run = (args, opts = {}) => spawnSync(process.execPath, [AUDIT, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH }, ...opts });
const fixtureReport = (name) => audit({ repoDir: join(FIXTURES, name), history: false });
const allChecks = (report) => report.groups.flatMap((g) => g.checks);
const statuses = (report) => Object.fromEntries(allChecks(report).map((c) => [c.id, c.status]));
const gapIds = (report) => report.gaps.map((g) => g.id);
const mainOut = (argv, opts = {}) => {
  let stdout = '';
  let stderr = '';
  const code = main(argv, { ...opts, stdout: { write: (s) => { stdout += s; } }, stderr: { write: (s) => { stderr += s; } } });
  return { code, stdout, stderr };
};
const keys = (value, found = new Set()) => {
  if (Array.isArray(value)) value.forEach((v) => keys(v, found));
  else if (value && typeof value === 'object') {
    for (const [name, v] of Object.entries(value)) {
      found.add(name);
      keys(v, found);
    }
  }
  return found;
};

// ---------------------------------------------------------------------------------------------
// Fixtures

test('ts-wired: the workflow runs "pnpm check", so gate-command is in-workflow and its tools are in-task gaps', () => {
  const r = fixtureReport('ts-wired');
  const s = statuses(r);
  assert.equal(s['gate-command'], 'in-workflow');
  for (const id of ['typecheck', 'lint', 'format', 'tests']) assert.equal(s[id], 'in-task', id);
  assert.equal(s['unused-code'], 'configured');
  for (const id of ['strict-types', 'ci', 'lockfile', 'pinned-toolchain', 'pinned-actions']) assert.equal(s[id], 'present', id);
  assert.equal(s['e2e'], 'absent');
  assert.deepEqual(r.languages, ['typescript']);
  assert.deepEqual(r.gaps.map((g) => [g.id, g.status]), [['typecheck', 'in-task'], ['lint', 'in-task'], ['format', 'in-task'], ['tests', 'in-task']]);
  assert.deepEqual(r.repo, { files_scanned: 6, source: 'walk', truncated: false, unread: [], github: null });
  assert.deepEqual(r.workflows, [{ path: '.github/workflows/ci.yml', events: ['pull_request', 'push'] }]);
  assert.deepEqual(r.other_ci, []);
});

test('ts-direct: a workflow that runs eslint, tsc, vitest and prettier on run: lines has those four in-workflow and no gap for them', () => {
  const r = fixtureReport('ts-direct');
  const s = statuses(r);
  for (const id of ['typecheck', 'lint', 'format', 'tests']) assert.equal(s[id], 'in-workflow', id);
  assert.deepEqual(r.gaps.map((g) => [g.id, g.status]), [['gate-command', 'absent']]);
  const lint = allChecks(r).find((c) => c.id === 'lint');
  assert.deepEqual([lint.evidence[0].kind, lint.evidence[0].path, lint.evidence[0].line, lint.evidence[0].where], ['command', '.github/workflows/ci.yml', 8, 'workflow']);
});

test('ts-unwired: a workflow that runs only "pnpm test" leaves the tools in-task; the gate command is only configured', () => {
  const r = fixtureReport('ts-unwired');
  const s = statuses(r);
  for (const id of ['typecheck', 'lint', 'format', 'tests']) assert.equal(s[id], 'in-task', id);
  assert.equal(s['unused-code'], 'configured');
  assert.equal(s['gate-command'], 'configured');
  assert.equal(s['lockfile'], 'absent');
  assert.equal(s['pinned-toolchain'], 'absent');
  assert.deepEqual(r.gaps.map((g) => [g.id, g.status]), [
    ['typecheck', 'in-task'], ['lint', 'in-task'], ['format', 'in-task'], ['tests', 'in-task'],
    ['gate-command', 'configured'], ['lockfile', 'absent'], ['pinned-toolchain', 'absent'],
  ]);
  const lint = allChecks(r).find((c) => c.id === 'lint');
  assert.ok(lint.evidence.some((e) => e.kind === 'command' && e.where === 'task' && e.path === 'package.json'));
});

test('python: "make check" is in-workflow and ruff, mypy and pytest are in-task; requires-python is not a pin', () => {
  const r = fixtureReport('python');
  const s = statuses(r);
  assert.equal(s['gate-command'], 'in-workflow');
  for (const id of ['typecheck', 'lint', 'format', 'tests']) assert.equal(s[id], 'in-task', id);
  for (const id of ['strict-types', 'property-based', 'runtime-validation', 'lockfile']) assert.equal(s[id], 'present', id);
  assert.equal(s['pinned-toolchain'], 'absent');
  assert.equal(s['e2e'], 'absent');
  assert.deepEqual(r.languages, ['python']);
  assert.deepEqual(r.gaps.map((g) => [g.id, g.status]), [['typecheck', 'in-task'], ['lint', 'in-task'], ['format', 'in-task'], ['tests', 'in-task'], ['pinned-toolchain', 'absent']]);
  assert.equal(allChecks(r).find((c) => c.id === 'strict-types').applies, true);
});

test('rust: fmt, clippy and test steps are in-workflow; no gate command is a gap', () => {
  const r = fixtureReport('rust');
  const s = statuses(r);
  for (const id of ['typecheck', 'lint', 'format', 'tests']) assert.equal(s[id], 'in-workflow', id);
  for (const id of ['property-based', 'lockfile', 'pinned-toolchain']) assert.equal(s[id], 'present', id);
  assert.equal(s['strict-types'], 'not-applicable');
  assert.equal(s['e2e'], 'not-applicable');
  assert.deepEqual(r.gaps.map((g) => [g.id, g.status, g.languages]), [['gate-command', 'absent', ['any']]]);
});

test('polyglot: TypeScript is only in-task and Python is not named, and per_language and gaps show it', () => {
  const r = fixtureReport('polyglot');
  const by = (id) => allChecks(r).find((c) => c.id === id);
  assert.deepEqual(r.languages, ['typescript', 'python']);
  assert.deepEqual(by('lint').per_language, [{ language: 'typescript', status: 'in-task' }, { language: 'python', status: 'absent' }]);
  assert.deepEqual(by('tests').per_language, [{ language: 'typescript', status: 'in-task' }, { language: 'python', status: 'in-workflow' }]);
  assert.equal(by('tests').status, 'in-workflow');
  assert.equal(by('lint').status, 'in-task');
  assert.deepEqual(gapIds(r), ['strict-types', 'typecheck', 'lint', 'format', 'tests', 'gate-command', 'lockfile', 'pinned-toolchain']);
  const lint = r.gaps.find((g) => g.id === 'lint');
  assert.deepEqual(lint.languages, ['typescript', 'python']);
  // The gap has the status of the check, not the worst language.
  assert.equal(lint.status, 'in-task');
  assert.deepEqual(lint.per_language, [{ language: 'typescript', status: 'in-task' }, { language: 'python', status: 'absent' }]);
  for (const g of r.gaps) assert.equal(g.status, by(g.id).status, g.id);
  assert.deepEqual(r.gaps.find((g) => g.id === 'tests').languages, ['typescript']);
  assert.deepEqual(r.gaps.find((g) => g.id === 'strict-types').languages, ['python']);
});

test('other-ci: a GitLab CI file is listed and not read; tools read from task sources only', () => {
  const r = fixtureReport('other-ci');
  const s = statuses(r);
  assert.equal(s['lint'], 'in-task');
  assert.equal(s['tests'], 'in-task');
  assert.equal(s['ci'], 'present');
  assert.deepEqual(r.workflows, []);
  assert.deepEqual(r.other_ci, ['.gitlab-ci.yml']);
  assert.ok(r.coverage.not_read.includes('CI systems other than GitHub Actions: .gitlab-ci.yml'));
  const ci = allChecks(r).find((c) => c.id === 'ci');
  assert.deepEqual(ci.evidence.map((e) => [e.label, e.path, e.note]), [['GitLab CI (not read)', '.gitlab-ci.yml', 'not read']]);
  assert.ok(gapIds(r).includes('lint'));
});

test('empty: a repository with a README has no language and only language-free checks apply', () => {
  const r = fixtureReport('empty');
  const s = statuses(r);
  assert.deepEqual(r.languages, []);
  assert.equal(s['ci'], 'absent');
  assert.equal(s['gate-command'], 'absent');
  assert.equal(s['typecheck'], 'not-applicable');
  assert.equal(s['pinned-actions'], 'not-applicable');
  assert.deepEqual(gapIds(r), ['ci', 'gate-command']);
  assert.equal(r.summary.in_workflow, 0);
});

test('formal: a model that a workflow checks, a proof that a task builds, guards and a verify command', () => {
  const r = fixtureReport('formal');
  const s = statuses(r);
  assert.equal(s['model-checking'], 'in-workflow');
  assert.equal(s['proofs'], 'in-task');
  assert.equal(s['check-integrity'], 'present');
  assert.equal(s['agent-verify'], 'present');
  const guard = allChecks(r).find((c) => c.id === 'check-integrity');
  // The last matching CODEOWNERS entry wins: /tests/README.md has no owner, so it is not guarded.
  assert.deepEqual(guard.evidence.map((e) => [e.label, e.path, e.note]), [
    ['Claude Code deny rules', '.claude/settings.json', 'edits denied for workflows 1 of 1, tests 0 of 1, gate config 0 of 3'],
    ['CODEOWNERS', '.github/CODEOWNERS', 'owners for workflows 1 of 1, tests 0 of 1, gate config 1 of 3'],
  ]);
  assert.doesNotMatch(JSON.stringify(r), /octo-org|finishedRunCounts|git push/);
});

// ---------------------------------------------------------------------------------------------
// Shape of the report

test('the report has the contract shape, in group and catalogue order', () => {
  const r = fixtureReport('ts-wired');
  assert.deepEqual(Object.keys(r), [
    'schema', 'tool', 'repo', 'languages', 'workflows', 'other_ci', 'coverage', 'summary', 'groups', 'gaps', 'history', 'suppressions', 'rule_paths',
  ]);
  assert.equal(r.schema, 3);
  assert.equal(r.tool, 'factory-audit');
  assert.deepEqual(r.groups.map((g) => g.id), GROUPS.map((g) => g.id));
  assert.deepEqual(allChecks(r).map((c) => c.id), CHECKS.map((c) => c.id));
  assert.deepEqual(r.history, { available: false, reason: 'not requested' });
  assert.deepEqual(r.coverage.not_read, [
    'GitHub settings: branch protection and required checks',
    'CI run history, durations and flake rates',
    'deployment strategy (canary releases)',
    'what a workflow line reaches: task runners, scripts and actions are not followed',
    '0 files under ' + IGNORED_TEXT,
    'directories named ' + SKIP_DIRS.join(', ') + ' (not scanned)',
  ]);
  assert.deepEqual(r.coverage.warnings, []);
});

test('the summary counts every check once and its keys follow STATUSES', () => {
  const r = fixtureReport('ts-unwired');
  assert.deepEqual(Object.keys(r.summary), STATUSES.map((s) => s.replace(/-/g, '_')));
  assert.equal(Object.values(r.summary).reduce((a, b) => a + b, 0), CHECKS.length);
  assert.equal(r.summary.in_task, 4);
  assert.equal(r.summary.in_workflow, 0);
});

test('no key named text appears anywhere in the JSON report, and no line of a fixture does either', () => {
  for (const name of ['ts-wired', 'ts-direct', 'ts-unwired', 'python', 'rust', 'polyglot', 'other-ci']) {
    const report = fixtureReport(name);
    assert.ok(!keys(report).has('text'), name);
    const json = JSON.stringify(report);
    const md = renderMarkdownOf(report);
    const snap = snapshot(join(FIXTURES, name));
    for (const rel of Object.keys(snap).filter((p) => !p.endsWith('/'))) {
      for (const raw of readFileSync(join(FIXTURES, name, rel), 'utf8').split('\n')) {
        const lineText = raw.trim();
        if (lineText.length < 12) continue;
        assert.ok(!json.includes(JSON.stringify(lineText).slice(1, -1)), name + '/' + rel + ': ' + lineText);
        assert.ok(!md.includes(lineText), name + '/' + rel + ': ' + lineText);
      }
    }
  }
});

test('a secret on a matched line does not reach either format', () => {
  const secret = 'ghp_FAKE0123456789abcdefTOKEN';
  const dir = tree({
    'package.json': JSON.stringify({ scripts: { lint: 'eslint --token ' + secret + ' .', check: 'echo ' + secret } }),
    '.github/workflows/ci.yml': 'on: push\njobs:\n  a:\n    steps:\n      - run: eslint --token ' + secret + ' .\n        env:\n          TOKEN: ' + secret + '\n',
    'tsconfig.json': '{"compilerOptions":{"strict":true,"x":"' + secret + '"}}',
  });
  const json = run(['--repo-dir', dir, '--no-history']);
  const md = run(['--repo-dir', dir, '--no-history', '--format', 'md']);
  assert.equal(json.status, 0);
  assert.ok(!json.stdout.includes(secret) && !md.stdout.includes(secret));
  assert.equal(statuses(JSON.parse(json.stdout)).lint, 'in-workflow');
});

test('the report holds no absolute path and no timestamp', () => {
  const dir = copyFixture('ts-wired');
  gitRepo(dir, ['feat: first', 'fix: second']);
  const json = JSON.stringify(audit({ repoDir: dir }));
  assert.ok(!json.includes(dir));
  assert.ok(!json.includes(tmpdir()));
  assert.doesNotMatch(json, /\/Users\/|\/home\/|[A-Z]:\\\\|20\d\d-\d\d-\d\dT/);
});

test('two runs on the same tree give byte-identical JSON, with and without history', () => {
  const dir = copyFixture('python');
  gitRepo(dir, ['feat: first', 'fix: second', 'Revert "feat: first"']);
  for (const history of [false, true]) {
    const a = JSON.stringify(audit({ repoDir: dir, history }), null, 2);
    const b = JSON.stringify(audit({ repoDir: dir, history }), null, 2);
    assert.equal(a, b);
  }
  const x = run(['--repo-dir', dir]);
  const y = run(['--repo-dir', dir]);
  assert.equal(x.status, 0);
  assert.equal(x.stdout, y.stdout);
  const md1 = run(['--repo-dir', dir, '--format', 'md']).stdout;
  assert.equal(md1, run(['--repo-dir', dir, '--format', 'md']).stdout);
});

test('read-only: no file of the audited tree changes and no file appears, in a plain tree and in a git repository', () => {
  const plain = copyFixture('ts-wired');
  const repo = copyFixture('python');
  gitRepo(repo, ['feat: first', 'fix: second']);
  for (const dir of [plain, repo]) {
    const before = snapshot(dir);
    audit({ repoDir: dir });
    audit({ repoDir: dir, history: false });
    assert.equal(run(['--repo-dir', dir, '--format', 'md']).status, 0);
    assert.deepEqual(snapshot(dir), before);
  }
});

test('an audit does not run anything from the audited repository', () => {
  const dir = tree({
    'package.json': JSON.stringify({ scripts: { lint: 'node evil.mjs', test: 'node evil.mjs', check: 'node evil.mjs', postinstall: 'node evil.mjs' } }),
    'evil.mjs': "import { writeFileSync } from 'node:fs'; writeFileSync(new URL('./pwned', import.meta.url), 'x');\n",
    'Makefile': 'check:\n\tnode evil.mjs\n',
    '.github/workflows/ci.yml': 'jobs:\n  a:\n    steps:\n      - run: node evil.mjs\n      - run: make check\n',
  });
  const before = snapshot(dir);
  audit({ repoDir: dir });
  assert.deepEqual(snapshot(dir), before);
  assert.ok(!existsSync(join(dir, 'pwned')));
});

test('the report is the same for a reversed file list, whatever order the file system lists a directory in', () => {
  const dir = tree({
    'zeta/package.json': JSON.stringify({ devDependencies: { eslint: '9' } }),
    'alpha/package.json': JSON.stringify({ devDependencies: { eslint: '9' }, scripts: { lint: 'eslint .' } }),
    'Makefile': 'lint:\n\teslint .\n',
    'src/a.ts': 'x\n', 'src/b.ts': 'x\n', 'src/c.ts': 'x\n',
  });
  const listing = listFiles(dir);
  const normal = JSON.stringify(buildReport({ root: dir, tree: listing, history: false }));
  const reversed = JSON.stringify(buildReport({ root: dir, tree: { ...listing, files: [...listing.files].reverse() }, history: false }));
  assert.equal(reversed, normal);
  const lint = JSON.parse(normal).groups.flatMap((g) => g.checks).find((c) => c.id === 'lint');
  assert.deepEqual(lint.evidence.filter((e) => e.kind === 'dep').map((e) => e.path), ['alpha/package.json']);
});

// ---------------------------------------------------------------------------------------------
// Languages, ignored directories, history, hostile text

test('detectLanguages follows the rule in the header and skips fixture and vendor directories', () => {
  assert.deepEqual(detectLanguages([]), []);
  assert.deepEqual(detectLanguages(['README.md', 'LICENSE']), []);
  assert.deepEqual(detectLanguages(['package.json']), ['typescript']);
  assert.deepEqual(detectLanguages(['tsconfig.build.json']), ['typescript']);
  // A manifest is enough; without one a language needs MIN_SOURCE_FILES source files.
  assert.deepEqual(detectLanguages(['a/b.py', 'x/setup.py']), ['python']);
  assert.deepEqual(detectLanguages(['requirements-dev.txt']), ['python']);
  assert.deepEqual(detectLanguages(['crates/a/Cargo.toml']), ['rust']);
  assert.deepEqual(detectLanguages(['src/a.mjs', 'src/b.mjs', 'c.js']), ['typescript']);
  assert.deepEqual(detectLanguages(['src/main.rs', 'src/lib.rs', 'src/x.rs']), ['rust']);
  assert.deepEqual(detectLanguages(['bin/run.sh', 'x/y.bash', 'z.sh']), ['shell']);
  assert.deepEqual(detectLanguages(['pyproject.toml', 'x.sh', 'a.rs', 'b.py', 'c.ts']), ['python']);
  assert.deepEqual(detectLanguages(['package.json', 'pyproject.toml', 'Cargo.toml', 'a.sh', 'b.sh', 'c.sh']), ['typescript', 'python', 'rust', 'shell']);
  for (const dir of ['fixtures', 'testdata', '__fixtures__', 'vendor', 'node_modules', 'fixture']) {
    assert.deepEqual(detectLanguages(['pkg/' + dir + '/package.json', dir + '/a.py', dir + '/b/main.rs']), [], dir);
  }
  assert.deepEqual(detectLanguages(['fixtures.py', 'my-fixtures/a.ts', 'package.json', 'requirements.txt']), ['typescript', 'python']);
  assert.deepEqual(detectLanguages(['evals/x/cases/C1/package.json', 'ci-setup/assets/templates/files/biome.json', 'evals/x/keys/k/Cargo.toml']), []);
});

test('files under fixture directories are not read, and the report says how many', () => {
  const dir = tree({
    'README.md': '# x\n',
    'tests/fixtures/a/package.json': JSON.stringify({ scripts: { lint: 'eslint .' }, devDependencies: { eslint: '1', vitest: '1' } }),
    'tests/fixtures/a/.github/workflows/ci.yml': 'jobs: {}\n',
    'tests/fixtures/a/tsconfig.json': '{"compilerOptions":{"strict":true}}',
  });
  const r = audit({ repoDir: dir, history: false });
  const s = statuses(r);
  assert.deepEqual(r.languages, []);
  assert.equal(s['lint'], 'not-applicable');
  assert.equal(s['ci'], 'absent');
  assert.equal(s['gate-command'], 'absent');
  assert.equal(r.repo.files_scanned, 4);
  assert.ok(r.coverage.not_read.some((l) => l.startsWith('3 files under ')));
});

test('history on a git repository counts fixes and reverts; a plain directory reports it unavailable', () => {
  const repo = copyFixture('ts-wired');
  gitRepo(repo, ['feat: first', 'fix: second', 'Revert "feat: first"', 'chore: x']);
  const h = audit({ repoDir: repo }).history;
  assert.equal(h.available, true);
  assert.equal(h.commits_read, 4);
  assert.equal(h.fixes, 2);
  assert.equal(h.reverts, 1);
  assert.equal(h.review_guide, null);
  const small = audit({ repoDir: repo, maxCommits: 2 }).history;
  assert.equal(small.commits_read, 2);
  assert.equal(small.truncated, true);
  const plain = audit({ repoDir: copyFixture('empty', plainTmpRoot()) }).history;
  assert.equal(plain.available, false);
  assert.equal(plain.commits_read, null);
  assert.equal(plain.fixes, null);
  assert.equal(typeof plain.reason, 'string');
});

test('the review guide classes appear in the history section', () => {
  const repo = tree({ 'docs/review.md': '- a (class: x-y)\n- b (class: x-y)\n- c (class: z)\n', 'README.md': '' });
  gitRepo(repo, ['docs: guide']);
  const h = audit({ repoDir: repo }).history;
  assert.deepEqual(h.review_guide, { path: 'docs/review.md', classes: [{ class: 'x-y', bullets: 2 }, { class: 'z', bullets: 1 }] });
  assert.equal(statuses(audit({ repoDir: repo, history: false }))['review-guide'], 'present');
});

test('control characters, an ANSI escape and a bidi override in a path do not reach the report', () => {
  const esc = String.fromCharCode(27);
  const bell = String.fromCharCode(7);
  const bidi = String.fromCodePoint(0x202e);
  const dir = tree({
    ['docs' + esc + '[31m/AGENTS.md']: 'x\n',
    ['a' + bidi + 'b/CLAUDE.md']: 'y\n',
    ['bell' + bell + '/AGENTS.md']: 'z\n',
    'package.json': '{}',
  });
  const r = audit({ repoDir: dir, history: false });
  const rules = allChecks(r).find((c) => c.id === 'agent-rules');
  assert.equal(rules.status, 'present');
  assert.deepEqual(rules.evidence.map((e) => e.path).sort(), ['ab/CLAUDE.md', 'bell/AGENTS.md', 'docs/AGENTS.md']);
  const json = JSON.stringify(r);
  const escaped = '\\' + 'u00';
  assert.ok(!json.includes(esc) && !json.includes(bell) && !json.includes(bidi));
  assert.ok(!json.includes(escaped + '1b') && !json.includes(escaped + '07'));
  const md = run(['--repo-dir', dir, '--format', 'md', '--no-history']).stdout;
  assert.ok(!md.includes(esc) && !md.includes(bell) && !md.includes(bidi));
});

test('a package.json that is not valid JSON gives one warning without the parser message, an unread file and exit 2', () => {
  const dir = tree({ 'package.json': '{"scripts": {"lint": "eslint ."', 'README.md': '' });
  const r = audit({ repoDir: dir, history: false });
  assert.deepEqual(r.coverage.warnings, ['package.json: not valid JSON']);
  assert.deepEqual(r.repo.unread, ['package.json']);
  assert.equal(statuses(r).lint, 'unknown');
  assert.equal(mainOut(['--repo-dir', dir, '--no-history']).code, 2);
});

test('a file over the read cap gives a warning, makes absent unknown, and the CLI exits 2', () => {
  const dir = tree({ 'tsconfig.json': '{"compilerOptions":{"strict":true}}' + ' '.repeat(300000) });
  const r = audit({ repoDir: dir, history: false });
  assert.ok(r.coverage.warnings.some((w) => w.startsWith('tsconfig.json: not read (larger than 262144 bytes')));
  assert.equal(statuses(r)['strict-types'], 'unknown');
  assert.deepEqual(r.repo.unread, ['tsconfig.json']);
  const { code, stdout, stderr } = mainOut(['--repo-dir', dir, '--no-history']);
  assert.equal(code, 2);
  assert.deepEqual(JSON.parse(stdout).repo.unread, ['tsconfig.json']);
  assert.match(stderr, /1 file\(s\) could not be read \(tsconfig\.json\)/);
  assert.match(renderMarkdownOf(r), /1 needed files unread: absent checks read unknown/);
});

test('a task source over the cap makes every tool status below in-workflow unknown, and the CLI exits 2', () => {
  const big = JSON.stringify({ scripts: { lint: 'eslint .' }, devDependencies: { eslint: '9' }, pad: 'x'.repeat(300000) });
  const dir = tree({ 'package.json': big, '.github/workflows/ci.yml': 'on: push\njobs:\n  a:\n    steps:\n      - run: tsc --noEmit\n' });
  const r = audit({ repoDir: dir, history: false });
  const s = statuses(r);
  assert.equal(s.typecheck, 'in-workflow');
  for (const id of ['lint', 'format', 'tests', 'gate-command']) assert.equal(s[id], 'unknown', id);
  assert.equal(r.gaps.find((g) => g.id === 'lint').status, 'unknown');
  assert.equal(mainOut(['--repo-dir', dir, '--no-history']).code, 2);
});

test('a workflow file over the cap makes tool checks and pinned-actions unknown, is still listed, and the CLI exits 2', () => {
  const dir = tree({
    'package.json': JSON.stringify({ scripts: { lint: 'eslint .' } }),
    '.github/workflows/big.yml': 'on: push\n' + '#'.repeat(300000) + '\n',
    '.github/workflows/ci.yml': 'on: push\njobs:\n  a:\n    steps:\n      - uses: actions/checkout@' + 'a'.repeat(40) + '\n',
  });
  const r = audit({ repoDir: dir, history: false });
  const s = statuses(r);
  assert.equal(s.lint, 'unknown');
  assert.equal(s['pinned-actions'], 'unknown');
  assert.equal(s.ci, 'present');
  assert.deepEqual(r.workflows, [{ path: '.github/workflows/big.yml', events: null }, { path: '.github/workflows/ci.yml', events: ['push'] }]);
  assert.deepEqual(r.repo.unread, ['.github/workflows/big.yml']);
  assert.equal(mainOut(['--repo-dir', dir, '--no-history']).code, 2);
  const ci = allChecks(r).find((c) => c.id === 'ci');
  assert.deepEqual(ci.evidence.map((e) => e.note), ['not read', 'events: push']);
});

test('a .claude/settings.json that is not valid JSON makes agent-hooks unknown and the CLI exits 2', () => {
  const dir = tree({ '.claude/settings.json': '{nope', 'README.md': '' });
  const r = audit({ repoDir: dir, history: false });
  assert.equal(statuses(r)['agent-hooks'], 'unknown');
  assert.deepEqual(r.repo.unread, ['.claude/settings.json']);
  assert.equal(mainOut(['--repo-dir', dir, '--no-history']).code, 2);
});

test('a truncated scan turns absent into unknown and says what was not read', () => {
  const dir = copyFixture('ts-wired');
  const r = audit({ repoDir: dir, history: false, scan: { maxFiles: 2, git: false } });
  assert.equal(r.repo.truncated, true);
  assert.equal(r.summary.absent, 0);
  assert.ok(r.summary.unknown > 0);
  assert.ok(r.coverage.not_read.some((l) => l.startsWith('files beyond the scan limit of 2')));
  assert.ok(allChecks(r).every((c) => c.status !== 'absent'));
});

// ---------------------------------------------------------------------------------------------
// CLI

test('CLI --help prints the usage and exits 0', () => {
  const r = run(['--help']);
  assert.equal(r.status, 0);
  assert.match(r.stdout, /^usage: audit\.mjs /);
  assert.equal(r.stderr, '');
});

test('CLI: an unknown argument exits 2 before any work', () => {
  for (const args of [['--bogus'], ['positional'], ['--repo-dir', '/nonexistent-dir-for-factory-audit', '--bogus'], ['--json', '-x']]) {
    const r = run(args);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '');
    assert.match(r.stderr, /unknown argument/);
    assert.match(r.stderr, /usage: audit\.mjs/);
  }
});

test('CLI: --out is no longer an option', () => {
  const dir = copyFixture('empty');
  const before = snapshot(dir);
  const r = run(['--repo-dir', dir, '--out', join(scratch(), 'report.json')]);
  assert.equal(r.status, 2);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, /unknown argument: --out/);
  assert.deepEqual(snapshot(dir), before);
});

test('CLI: bad option values exit 2, and a format conflict names the two values that were given', () => {
  const dir = copyFixture('empty');
  for (const args of [
    ['--format', 'xml'], ['--format'], ['--repo-dir'], ['--max-commits', 'abc'], ['--max-commits', '0'], ['--max-commits', '-3'],
    ['--max-commits', '1.5'], ['--json', '--format', 'md'], ['--format', 'md', '--format', 'json'], ['--format', 'md', '--json'],
  ]) {
    const r = run(['--repo-dir', dir, ...args]);
    assert.equal(r.status, 2, args.join(' '));
    assert.equal(r.stdout, '');
  }
  assert.match(run(['--repo-dir', dir, '--format', 'md', '--format', 'json']).stderr, /conflicting output formats: md and json/);
  assert.match(run(['--repo-dir', dir, '--json', '--format', 'md']).stderr, /conflicting output formats: json and md/);
  assert.equal(run(['--repo-dir', dir, '--format', 'md', '--format', 'md', '--no-history']).status, 0);
  assert.equal(run(['--repo-dir', dir, '--json', '--format', 'json', '--no-history']).status, 0);
});

test('CLI: a missing directory, or a file instead of a directory, exits 3', () => {
  const dir = copyFixture('empty');
  const missing = run(['--repo-dir', join(dir, 'nope')]);
  assert.equal(missing.status, 3);
  assert.equal(missing.stdout, '');
  assert.match(missing.stderr, /does not exist or is not a directory/);
  assert.equal(run(['--repo-dir', join(dir, 'README.md')]).status, 3);
});

test('CLI: --format md prints a Markdown table, and json is the default', () => {
  const dir = copyFixture('ts-unwired');
  const md = run(['--repo-dir', dir, '--format', 'md', '--no-history']);
  assert.equal(md.status, 0);
  assert.match(md.stdout, /^# Factory audit\n/);
  assert.match(md.stdout, /\n## Workflows\n\n- `.github\/workflows\/ci.yml`: events pull\\_request, push\n/);
  assert.match(md.stdout, /\| Check \| Tier \| Status \| Evidence \|\n\| --- \| --- \| --- \| --- \|\n/);
  assert.match(md.stdout, /\| Linter \| baseline \| in-task \|/);
  assert.match(md.stdout, /## Baseline checks to confirm\n\n[^\n]+\n\n- typecheck: typescript in-task\./);
  const json = run(['--repo-dir', dir, '--no-history']);
  const viaFlag = run(['--repo-dir', dir, '--no-history', '--json']);
  assert.equal(json.stdout, viaFlag.stdout);
  assert.equal(JSON.parse(json.stdout).schema, 3);
});

test('CLI: the script writes no file anywhere: the working directory is unchanged', () => {
  const cwd = copyFixture('ts-direct');
  const repo = copyFixture('ts-wired');
  const before = snapshot(cwd);
  for (const args of [[], ['--format', 'md']]) {
    assert.equal(run(['--repo-dir', repo, '--no-history', ...args], { cwd }).status, 0);
  }
  assert.deepEqual(snapshot(cwd), before);
});

test('CLI: the default repository directory is the current directory', () => {
  const dir = copyFixture('rust');
  const r = run(['--no-history'], { cwd: dir });
  assert.equal(r.status, 0);
  assert.deepEqual(JSON.parse(r.stdout).languages, ['rust']);
});

test('CLI: a truncated scan still prints the report and exits 2', () => {
  const dir = copyFixture('ts-wired');
  let out = '';
  let err = '';
  const code = main(['--repo-dir', dir, '--no-history'], {
    scan: { maxFiles: 2, git: false }, stdout: { write: (s) => { out += s; } }, stderr: { write: (s) => { err += s; } },
  });
  assert.equal(code, 2);
  const r = JSON.parse(out);
  assert.equal(r.repo.truncated, true);
  assert.ok(r.summary.unknown > 0);
  assert.match(err, /file limit/);
  const ok = main(['--repo-dir', dir, '--no-history'], { stdout: { write: () => {} }, stderr: { write: () => {} } });
  assert.equal(ok, 0);
});

test('the script has no npm dependency: its modules import only node: modules and each other', () => {
  const files = [
    'audit.mjs', 'lib/catalogue.mjs', 'lib/deps.mjs', 'lib/evaluate.mjs', 'lib/history.mjs', 'lib/read.mjs', 'lib/render.mjs', 'lib/sources.mjs',
  ];
  for (const f of files) {
    const text = readFileSync(join(HERE, f), 'utf8');
    for (const m of text.matchAll(/^import [^;]* from '([^']+)';$/gm)) {
      assert.ok(m[1].startsWith('node:') || m[1].startsWith('./') || m[1].startsWith('../'), f + ' imports ' + m[1]);
    }
    assert.ok(statSync(join(HERE, f)).isFile());
  }
});

test('nothing refers to the removed closure, evidence text or statuses', () => {
  const removed = [/closure/i, /\bin-ci\b/, /scheduled-only/, /local-only/, /ci-unread/, /--out\b/, /\bvia\b/];
  for (const f of ['audit.mjs', 'lib/catalogue.mjs', 'lib/deps.mjs', 'lib/evaluate.mjs', 'lib/history.mjs', 'lib/read.mjs', 'lib/render.mjs', 'lib/sources.mjs']) {
    const text = readFileSync(join(HERE, f), 'utf8');
    for (const re of removed) assert.doesNotMatch(text, re, f + ' ' + re);
  }
});

// ---------------------------------------------------------------------------------------------
// Defects found in trials and review

const SHELL3 = { 'a.sh': 'echo a\n', 'b.sh': 'echo b\n', 'c.sh': 'echo c\n' };
const CI_PR = 'on: pull_request\njobs:\n  a:\n    steps:\n';

test('one helper script or one asset file does not add a language or its gaps', () => {
  const dir = tree({
    'pyproject.toml': '[project]\nname = "x"\nrequires-python = ">=3.12"\n',
    'app.py': 'x = 1\n',
    'scripts/install.sh': 'echo hi\n',
    'docs/_static/custom.js': 'x\n',
  });
  const r = audit({ repoDir: dir, history: false });
  assert.deepEqual(r.languages, ['python']);
  for (const g of r.gaps) assert.ok(!g.languages.some((l) => l === 'typescript' || l === 'shell'), g.id);
});

test('eval cases, eval keys and asset templates are not the repository tooling', () => {
  const dir = tree({
    'package.json': JSON.stringify({ name: 'x', scripts: { build: 'node build.mjs' } }),
    'evals/p/cases/C2/files/package.json': JSON.stringify({ scripts: { typecheck: 'tsc --noEmit' }, devDependencies: { typescript: '5', 'fast-check': '3' } }),
    'evals/p/cases/C2/files/.nvmrc': '22\n',
    'evals/p/keys/k/package.json': JSON.stringify({ scripts: { lint: 'eslint .' }, devDependencies: { eslint: '9' } }),
    'ci-setup/assets/templates/files/biome.json': '{}\n',
  });
  const r = audit({ repoDir: dir, history: false });
  const s = statuses(r);
  for (const id of ['typecheck', 'lint', 'pinned-toolchain', 'property-based']) assert.equal(s[id], 'absent', id);
  assert.ok(r.coverage.not_read.some((l) => l.startsWith('4 files under ') && l.includes('evals/<name>/cases') && l.includes('assets/templates')));
});

test('a workflow that only runs on a schedule still names its tools; the events are reported and no verdict follows', () => {
  const dir = tree({
    'package.json': JSON.stringify({ scripts: { 'test:mutation': 'stryker run', lint: 'eslint .' }, devDependencies: { '@stryker-mutator/core': '8', eslint: '9' } }),
    '.github/workflows/ci.yml': CI_PR + '      - run: eslint .\n',
    '.github/workflows/mutation.yml': 'on:\n  workflow_dispatch:\n  schedule:\n    - cron: "17 5 * * 1"\njobs:\n  m:\n    steps:\n      - run: pnpm stryker run\n',
  });
  const r = audit({ repoDir: dir, history: false });
  assert.equal(statuses(r).mutation, 'in-workflow');
  assert.equal(statuses(r).lint, 'in-workflow');
  assert.deepEqual(r.workflows, [
    { path: '.github/workflows/ci.yml', events: ['pull_request'] },
    { path: '.github/workflows/mutation.yml', events: ['schedule', 'workflow_dispatch'] },
  ]);
  const md = renderMarkdownOf(r);
  assert.match(md, /- `.github\/workflows\/mutation.yml`: events schedule, workflow\\_dispatch\n/);
  assert.match(md, /\| Mutation testing \| advanced \| in-workflow \|/);
});

test('a step name, an env value, an if: and prompt text that name a tool are not lines', () => {
  const dir = tree({
    ...SHELL3,
    'scripts/check.sh': 'echo "== shellcheck =="\nif ! command -v shellcheck >/dev/null; then exit 1; fi\n',
    '.github/workflows/ci.yml': CI_PR
      + '      - name: Run shellcheck\n        if: contains(github.event.head_commit.message, \'shellcheck\')\n        env:\n          LINTER: shellcheck\n'
      + '        run: sudo apt-get install -y shellcheck jq\n'
      + '      - uses: org/review@v1\n        with:\n          prompt: |\n            line-scoped shellcheck directives\n'
      + '      - run: bash scripts/check.sh\n',
  });
  const r = audit({ repoDir: dir, history: false });
  assert.deepEqual(r.languages, ['shell']);
  assert.equal(statuses(r).lint, 'absent');
  const wired = tree({ ...SHELL3, '.github/workflows/ci.yml': CI_PR + '      - run: shellcheck -S warning a.sh b.sh c.sh\n' });
  const lint = allChecks(audit({ repoDir: wired, history: false })).find((c) => c.id === 'lint');
  assert.equal(lint.status, 'in-workflow');
  assert.deepEqual(lint.evidence.map((e) => [e.path, e.line, e.where]), [['.github/workflows/ci.yml', 5, 'workflow']]);
});

test('Trunk in a workflow makes the formatter and the shell linter that trunk.yaml enables in-workflow', () => {
  const dir = tree({
    ...SHELL3,
    'package.json': JSON.stringify({ name: 'x', scripts: { format: 'trunk fmt' } }),
    'src/a.ts': 'export const a = 1;\n', 'src/b.ts': 'export const b = 1;\n', 'src/c.ts': 'export const c = 1;\n',
    '.trunk/trunk.yaml': 'version: 0.1\nlint:\n  enabled:\n    - prettier@3.7.4\n    - shfmt@3.6.0\n    - shellcheck@0.11.0\nactions:\n  enabled:\n    - trunk-fmt-pre-commit\n',
    '.github/workflows/ci.yml': CI_PR + '      - uses: trunk-io/trunk-action@' + 'a'.repeat(40) + '\n',
  });
  const r = audit({ repoDir: dir, history: false });
  const by = (id) => allChecks(r).find((c) => c.id === id);
  assert.equal(by('format').status, 'in-workflow');
  assert.deepEqual(by('format').per_language, [{ language: 'typescript', status: 'in-workflow' }, { language: 'shell', status: 'in-workflow' }]);
  assert.deepEqual(by('lint').per_language, [{ language: 'typescript', status: 'absent' }, { language: 'shell', status: 'in-workflow' }]);
  assert.equal(by('pre-commit').status, 'present');
  assert.ok(!gapIds(r).includes('format'));
});

test('a tracked file below a directory that was replaced by a symlink is not read', (t) => {
  const outside = tree({ 'package.json': JSON.stringify({ scripts: { lint: 'eslint OUTSIDE-SECRET-TOKEN' } }) });
  const dir = scratch();
  mkdirSync(join(dir, 'sub'));
  writeFileSync(join(dir, 'sub', 'package.json'), '{"scripts":{"lint":"eslint ."}}\n');
  writeFileSync(join(dir, 'README.md'), 'x\n');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'init');
  rmSync(join(dir, 'sub'), { recursive: true });
  symlinkSync(outside, join(dir, 'sub'));
  const r = audit({ repoDir: dir, history: false });
  assert.equal(r.repo.source, 'git');
  assert.ok(!JSON.stringify(r).includes('OUTSIDE-SECRET-TOKEN'));
  assert.ok(r.coverage.warnings.some((w) => w === 'sub/package.json: not read (path leaves the repository through a symlink)'), JSON.stringify(r.coverage.warnings));
  t.diagnostic('git file list kept the tracked path');
});

test('the report names the directories it ignores, built from the catalogue list', () => {
  const dir = tree({ 'package.json': '{}', 'src/fixture/a.ts': 'x\n', 'src/fixtures/b.ts': 'x\n' });
  const r = audit({ repoDir: dir, history: false });
  const line = r.coverage.not_read.find((l) => l.startsWith('2 files under '));
  assert.ok(line.includes('fixture, fixtures, testdata, __fixtures__, vendor or node_modules'), line);
});

test('a path in history.hot_files passes cleanText: no control, ANSI or format character reaches the report', () => {
  const dir = tree({ 'package.json': '{}' });
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'chore: init');
  // A file name with an ANSI colour sequence and a right-to-left override.
  writeFileSync(join(dir, 'a\x1b[31mred\u{202e}.txt'), 'x');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fix: a file with an odd name');
  const report = audit({ repoDir: dir });
  assert.equal(report.history.available, true);
  assert.deepEqual(report.history.hot_files, [{ path: 'ared.txt', fix_commits: 1 }]);
  // JSON.stringify writes a control character as a "\u" escape and keeps a format character as it is.
  assert.doesNotMatch(JSON.stringify(report), /u001b|[\u{202e}]/iu);
  const md = run(['--repo-dir', dir, '--format', 'md']).stdout;
  assert.doesNotMatch(md, /[\x1b\u{202e}]/u);
});

test('suppressions: the report counts them per kind and file, and joins them with the hot files of fix commits', () => {
  const dir = copyFixture('suppressions');
  git(dir, 'init', '-q', '-b', 'main');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'feat: init');
  writeFileSync(join(dir, 'src', 'a.ts'), readFileSync(join(dir, 'src', 'a.ts'), 'utf8') + 'export const more = 1;\n');
  git(dir, 'add', '-A');
  git(dir, 'commit', '-q', '-m', 'fix: the helper');
  const r = audit({ repoDir: dir });
  assert.equal(r.suppressions.total, 15);
  assert.equal(r.suppressions.complete, true);
  assert.deepEqual(r.suppressions.hot_overlap, [{ path: 'src/a.ts', fix_commits: 1, suppressions: 6 }]);
  assert.ok(!r.coverage.not_read.some((l) => l.startsWith('suppression comments')));
  assert.deepEqual(r.rule_paths.missing.map((m) => [m.path, m.line, m.kind]), [['AGENTS.md', 4, 'package script'], ['AGENTS.md', 6, 'path'], ['AGENTS.md', 6, 'path']]);
  const md = run(['--repo-dir', dir, '--format', 'md']);
  assert.equal(md.status, 0, md.stderr);
  assert.match(md.stdout, /\n## Suppressions\n\n15 suppression comments in 5 of 5 source files scanned \(lint 10, types 5\)\.\n/);
  assert.match(md.stdout, /\| `src\/a\.ts` \| 6 \| eslint-disable 2, biome-ignore 1, oxlint-disable 1, ts-expect-error 1, and 1 more kinds \|/);
  assert.match(md.stdout, /Hot files with suppressions:\n\n\| File \| Fix commits \| Suppressions \|\n\| --- \| --- \| --- \|\n\| `src\/a\.ts` \| 1 \| 6 \|/);
  assert.match(md.stdout, /\n## Names in rule files\n\n7 paths and package scripts named in 1 rule files checked; 3 missing\.\n\n- `AGENTS\.md:4`: package script missing\n/);
  assert.doesNotMatch(md.stdout, /no-console|lint:all|gate\.sh/);
});

test('suppressions: a source file that is too large makes the count incomplete, without a change to the exit code', () => {
  const dir = tree({ 'package.json': '{}', 'src/a.ts': '/' + '/ @ts-ignore\n', 'src/big.js': 'x'.repeat(300000) });
  const r = audit({ repoDir: dir, history: false });
  assert.equal(r.suppressions.complete, false);
  assert.equal(r.suppressions.hot_overlap, null);
  assert.ok(r.coverage.not_read.includes('suppression comments in some source files: 1 too large (the counts are a floor)'), r.coverage.not_read.join('\n'));
  assert.deepEqual(r.repo.unread, []);
  const out = mainOut(['--repo-dir', dir, '--no-history']);
  assert.equal(out.code, 0);
});

function statusOf(report, id) {
  for (const g of report.groups) for (const c of g.checks) if (c.id === id) return c.status;
  return undefined;
}

test('matrix data that holds run: and uses: keys is not a workflow line', () => {
  const dir = tree({
    'package.json': JSON.stringify({ devDependencies: { eslint: '9' } }),
    '.github/workflows/ci.yml': [
      'on: [push]', 'jobs:', '  a:', '    runs-on: ubuntu-latest', '    strategy:', '      matrix:', '        include:',
      '          - run: "eslint ."', '            uses: actions/checkout@v4', '    steps:', '      - run: echo ok', '',
    ].join('\n'),
  });
  const report = audit({ repoDir: dir, history: false });
  assert.equal(statusOf(report, 'lint'), 'configured');
  assert.equal(statusOf(report, 'pinned-actions'), 'not-applicable');
});

test('a Claude Code hook event without a non-empty array is no hook', () => {
  for (const hooks of [{ Stop: {} }, { Stop: 'x' }, { Stop: true }, { Stop: 3 }, { Stop: [] }]) {
    const dir = tree({ 'README.md': 'x', '.claude/settings.json': JSON.stringify({ hooks }) });
    assert.equal(statusOf(audit({ repoDir: dir, history: false }), 'agent-hooks'), 'absent', JSON.stringify(hooks));
  }
  const dir = tree({ 'README.md': 'x', '.claude/settings.json': JSON.stringify({ hooks: { Stop: [{ hooks: [] }] } }) });
  assert.equal(statusOf(audit({ repoDir: dir, history: false }), 'agent-hooks'), 'present');
});

test('a package script with a long run of node flags does not hang the audit', () => {
  const dir = tree({ 'package.json': JSON.stringify({ scripts: { start: 'node ' + '--trace-warnings '.repeat(40) + 'index.mjs' } }) });
  const started = process.hrtime.bigint();
  const report = audit({ repoDir: dir, history: false });
  assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 5000);
  assert.equal(statusOf(report, 'tests'), 'absent');
});

test('a tool named only in a shell comment of a run: block is not in-workflow', () => {
  const dir = tree({
    'package.json': JSON.stringify({ devDependencies: { eslint: '9', prettier: '3' } }),
    '.github/workflows/ci.yml': [
      'on: [push]', 'jobs:', '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: |',
      '          true # TODO: enable eslint and prettier', '',
    ].join('\n'),
  });
  const report = audit({ repoDir: dir, history: false });
  assert.equal(statusOf(report, 'lint'), 'configured');
  assert.equal(statusOf(report, 'format'), 'configured');
});

test('an unread Trunk config makes every check that depends on it unknown, not only the first', () => {
  const dir = tree({
    'package.json': JSON.stringify({ name: 'x' }),
    '.trunk/trunk.yaml': 'lint:\n  enabled:\n    - eslint@9\n    - prettier@3\n\x00',
    '.github/workflows/ci.yml': 'on: [push]\njobs:\n  a:\n    runs-on: ubuntu-latest\n    steps:\n      - run: trunk check\n',
  });
  const report = audit({ repoDir: dir, history: false });
  assert.ok(report.repo.unread.includes('.trunk/trunk.yaml'));
  assert.equal(statusOf(report, 'lint'), 'unknown');
  assert.equal(statusOf(report, 'format'), 'unknown');
});

test('a folded run: block that installs tools does not make them in-workflow', () => {
  const dir = tree({
    'package.json': JSON.stringify({ devDependencies: { eslint: '9', prettier: '3' } }),
    '.github/workflows/ci.yml': ['on: [push]', 'jobs:', '  a:', '    runs-on: ubuntu-latest', '    steps:', '      - run: >-',
      '          npm install', '          eslint', '          prettier', ''].join('\n'),
  });
  const report = audit({ repoDir: dir, history: false });
  assert.equal(statusOf(report, 'lint'), 'configured');
  assert.equal(statusOf(report, 'format'), 'configured');
});

test('shell scripts beyond the read limit make the report incomplete: unknown, not absent, and exit 2', () => {
  const spec = { 'package.json': JSON.stringify({ name: 'x' }) };
  for (let i = 0; i <= 300; i += 1) spec['scripts/s' + String(i).padStart(4, '0') + '.sh'] = i === 300 ? 'npx eslint .\n' : 'true\n';
  const dir = tree(spec);
  const report = audit({ repoDir: dir, history: false });
  assert.deepEqual(report.repo.unread, ['scripts/s0300.sh']);
  assert.equal(statusOf(report, 'lint'), 'unknown');
  assert.equal(run(['--repo-dir', dir, '--json', '--no-history']).status, 2);
});

test('a strict setting inside a multi-line tsconfig comment does not count', () => {
  const dir = tree({
    'package.json': JSON.stringify({ name: 'x' }),
    'tsconfig.json': ['{', '  /*', '    "strict": true,', '  */', '  "compilerOptions": { "strict": false }', '}', ''].join('\n'),
  });
  assert.equal(statusOf(audit({ repoDir: dir, history: false }), 'strict-types'), 'absent');
});

// ---------------------------------------------------------------------------------------------
// repo.github

test('parseGithubUrl accepts the three github.com URL forms and nothing else', () => {
  for (const url of [
    'https://github.com/octo-org/my.repo.git', 'https://github.com/octo-org/my.repo', 'https://x-token:abc@github.com/octo-org/my.repo/',
    'git@github.com:octo-org/my.repo.git', 'ssh://git@github.com/octo-org/my.repo.git', 'HTTPS://GitHub.com/octo-org/my.repo\n',
  ]) assert.equal(parseGithubUrl(url), 'octo-org/my.repo', url);
  for (const url of [
    'https://gitlab.com/octo-org/my.repo', 'https://github.com.evil.example/octo-org/my.repo', 'https://evil.example/github.com/octo-org/my.repo',
    'https://github.com/octo-org', 'https://github.com/octo-org/my.repo/tree/main', 'https://github.com/-octo/my.repo',
    'https://github.com/octo-org/..', 'git@github.com:octo-org/my repo', 'http://github.com/octo-org/my.repo', '/srv/git/my.repo',
    'https://github.com/octo-org/my.repo?x=1', 'git@github.com:octo-org/{owner}',
  ]) assert.equal(parseGithubUrl(url), null, url);
});

test('repo.github is OWNER/REPO of origin at the top level of a work tree, and null elsewhere', () => {
  const dir = copyFixture('python');
  gitRepo(dir, ['feat: first']);
  assert.equal(audit({ repoDir: dir, history: false }).repo.github, null, 'no origin remote');
  git(dir, 'remote', 'add', 'origin', 'https://x-token:secret-value@github.com/octo-org/py-app.git');
  const r = audit({ repoDir: dir, history: false });
  assert.equal(r.repo.github, 'octo-org/py-app');
  assert.ok(!JSON.stringify(r).includes('secret-value'), 'the URL credential reaches the report');
  assert.equal(audit({ repoDir: join(dir, 'src'), history: false }).repo.github, null, 'a subdirectory of the work tree');
  git(dir, 'remote', 'set-url', 'origin', 'https://gitlab.example/octo-org/py-app.git');
  assert.equal(audit({ repoDir: dir, history: false }).repo.github, null, 'not github.com');
  git(dir, 'remote', 'set-url', 'origin', 'https://github.com/octo-org/first.git');
  git(dir, 'config', '--add', 'remote.origin.url', 'https://github.com/octo-org/second.git');
  assert.equal(audit({ repoDir: dir, history: false }).repo.github, 'octo-org/first', 'two URLs: git fetches from the first');
});

test('githubRepo reads the URL with runGit and gives null when git fails', () => {
  const calls = [];
  const fake = (out) => (root, args) => { calls.push(args.join(' ')); return out[args[0]] ?? null; };
  assert.equal(githubRepo('/r', { git: fake({ 'rev-parse': '\n', config: 'git@github.com:a/b.git\n' }) }), 'a/b');
  assert.deepEqual(calls, ['rev-parse --show-prefix', 'config --get-all remote.origin.url']);
  // Several URLs: git fetches from the first, so the first decides.
  assert.equal(githubRepo('/r', { git: fake({ 'rev-parse': '\n', config: 'git@github.com:a/first.git\ngit@github.com:b/last.git\n' }) }), 'a/first');
  assert.equal(githubRepo('/r', { git: fake({ 'rev-parse': 'sub/\n', config: 'git@github.com:a/b.git\n' }) }), null);
  assert.equal(githubRepo('/r', { git: fake({ config: 'git@github.com:a/b.git\n' }) }), null);
  assert.equal(githubRepo('/r', { git: fake({ 'rev-parse': '\n' }) }), null);
});
