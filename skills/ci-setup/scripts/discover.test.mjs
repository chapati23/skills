import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { collectFacts, discover, parseDeclared, sha256 } from './discover.mjs';
import { makeGh } from './lib/gh.mjs';
import { ownedHash } from './lib/owned-hash.mjs';
import { MANAGED_HEADER } from './lib/constants.mjs';
import { compareRust, expandMembers } from './lib/rust-facts.mjs';
import { rustCaseCrate } from './lib/canary-cases.mjs';
import { fixtureRepo, removeFixtureCopies } from '../tests/fixture-repos.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPOS = join(HERE, '..', 'tests', 'fixtures', 'repos');
const FACTS = join(HERE, '..', 'tests', 'fixtures', 'facts');
const SCRIPT = join(HERE, 'discover.mjs');
const NOW = '2026-11-25T00:00:00Z';
after(removeFixtureCopies);

const facts = (name) => JSON.parse(readFileSync(join(FACTS, `${name}.json`), 'utf8'));
const run = (repo, factName = 'public-free', declared = []) =>
  discover({ repoDir: fixtureRepo(repo), facts: facts(factName), declared, now: NOW });

function tempDir(t) {
  const dir = mkdtempSync(join(tmpdir(), 'ci-setup-discover-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function tree(t, files) {
  const dir = tempDir(t);
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

// ---------------------------------------------------------------- shapes

test('shape: every fixture repo', () => {
  const expected = {
    'ts-pnpm-app': ['typescript', true],
    'ts-npm-lib': ['typescript', true],
    'docs-repo': ['docs-repo', true],
    'empty-readme': ['empty', true],
    'empty-repo': ['empty', true],
    'python-uv': ['python', true],
    'rust-cli': ['rust', true],
    'rust-workspace': ['rust', true],
    'rust-no-lock': ['rust', false],
    'polyglot-ts-python': ['polyglot', false],
    'existing-ci': ['typescript', true],
    'owned-clean': ['empty', true],
    'owned-edited': ['empty', true],
  };
  for (const [repo, [shape, supported]] of Object.entries(expected)) {
    const d = run(repo);
    assert.equal(d.shape, shape, repo);
    assert.equal(d.supported, supported, repo);
    assert.equal(d.schema, 1);
  }
});

test('typescript app facts: pnpm, biome, vitest, playwright, react UI', () => {
  const f = run('ts-pnpm-app').facts;
  assert.equal(f.package_manager, 'pnpm');
  assert.equal(f.lockfile, 'pnpm-lock.yaml');
  assert.equal(f.lint, 'biome');
  assert.equal(f.tests, 'vitest');
  assert.equal(f.e2e, 'playwright');
  assert.equal(f.ui, true);
  assert.deepEqual(f.frameworks, ['react', 'vite']);
  assert.equal(f.node_version, '24');
  assert.deepEqual(f.scripts, ['build', 'e2e', 'test']);
  assert.deepEqual(f.languages, ['markdown', 'typescript']);
  assert.equal(f.has_shell, false);
  assert.equal(f.llm, false);
  assert.ok(run('ts-pnpm-app').signals.includes('pnpm-lock.yaml'));
});

test('typescript library facts: npm lockfile kept, no UI, engines range ignored', () => {
  const f = run('ts-npm-lib').facts;
  assert.equal(f.package_manager, 'npm');
  assert.equal(f.lockfile, 'package-lock.json');
  assert.equal(f.ui, false);
  assert.equal(f.e2e, null);
  assert.equal(f.lint, null);
  assert.equal(f.tests, 'vitest');
  // engines.node is ">=22": a range, so render uses its default Node version.
  assert.equal(f.node_version, null);
});

test('node version: only a numeric version is copied; aliases and ranges are ignored', (t) => {
  const cases = [
    [{ '.nvmrc': 'lts/*\n' }, null],
    [{ '.nvmrc': 'lts/iron\n' }, null],
    [{ '.nvmrc': 'v22.11.0\n' }, '22.11.0'],
    [{ '.node-version': '24\n' }, '24'],
    [{ '.nvmrc': 'lts/*\n', '.node-version': '22\n' }, '22'],
    [{ 'package.json': '{"engines":{"node":">=18"}}' }, null],
    [{ 'package.json': '{"engines":{"node":"^20 || ^22"}}' }, null],
    [{ 'package.json': '{"engines":{"node":"22"}}' }, '22'],
    [{ 'mise.toml': '[tools]\nnode = "lts"\n' }, null],
  ];
  for (const [files, want] of cases) {
    const dir = tree(t, { 'package.json': '{}', ...files });
    assert.equal(discover({ repoDir: dir, facts: facts('public-free'), now: NOW }).facts.node_version, want, JSON.stringify(files));
  }
});

test('e2e: a Playwright dependency without a root playwright.config.* is not an e2e tool', (t) => {
  const dir = tree(t, { 'package.json': '{"devDependencies":{"@playwright/test":"1.50.0"}}', 'e2e/a.spec.ts': '' });
  assert.equal(discover({ repoDir: dir, facts: facts('public-free'), now: NOW }).facts.e2e, null);
  const nested = tree(t, { 'package.json': '{"devDependencies":{"@playwright/test":"1.50.0"}}', 'web/playwright.config.ts': '' });
  assert.equal(discover({ repoDir: nested, facts: facts('public-free'), now: NOW }).facts.e2e, null);
  const withConfig = tree(t, { 'package.json': '{}', 'playwright.config.ts': '' });
  assert.equal(discover({ repoDir: withConfig, facts: facts('public-free'), now: NOW }).facts.e2e, 'playwright');
});

test('typescript without a root package.json is unsupported', (t) => {
  for (const files of [{ 'src/a.ts': '' }, { 'tsconfig.json': '{}', 'src/a.ts': '' }, { 'web/package.json': '{}', 'web/a.ts': '' }]) {
    const dir = tree(t, files);
    const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
    assert.equal(d.shape, 'typescript', JSON.stringify(files));
    assert.equal(d.supported, false, JSON.stringify(files));
    assert.equal(d.stop.code, 'unsupported');
    assert.match(d.unsupported_reason, /root package\.json/);
  }
});

test('typescript with yarn or bun is unsupported; pnpm and npm are supported', (t) => {
  const cases = [
    [{ 'package.json': '{"packageManager":"yarn@4.5.0"}' }, false],
    [{ 'package.json': '{}', 'yarn.lock': '' }, false],
    [{ 'package.json': '{}', 'bun.lockb': '' }, false],
    [{ 'package.json': '{}', 'bun.lock': '' }, false],
    [{ 'package.json': '{"packageManager":"npm@11.0.0"}' }, true],
    [{ 'package.json': '{}' }, true],
  ];
  for (const [files, supported] of cases) {
    const d = discover({ repoDir: tree(t, files), facts: facts('public-free'), now: NOW });
    assert.equal(d.supported, supported, JSON.stringify(files));
    if (!supported) {
      assert.equal(d.stop.code, 'unsupported');
      assert.match(d.unsupported_reason, /(yarn|bun) package manager/);
    }
  }
});

test('docs repo facts: shell and skill files', () => {
  const d = run('docs-repo');
  assert.equal(d.facts.has_shell, true);
  assert.deepEqual(d.facts.skills, ['skills/example-skill/SKILL.md']);
  assert.deepEqual(d.facts.languages, ['markdown', 'shell']);
  assert.equal(d.facts.package_manager, null);
});

test('shell or markdown files do not turn a typescript repo into a docs repo', (t) => {
  const dir = tree(t, { 'package.json': '{}', 'README.md': '', 'scripts/a.sh': '', 'docs/x.md': '' });
  assert.equal(discover({ repoDir: dir, facts: facts('public-free'), now: NOW }).shape, 'typescript');
});

test('a stray source file beside another manifest is a weak language, not polyglot', (t) => {
  const dir = tree(t, { 'package.json': '{}', 'src/a.ts': '', 'tools/gen.py': '' });
  const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
  assert.equal(d.shape, 'typescript');
  assert.deepEqual(d.facts.weak_languages, ['python']);
});

test('source files alone decide the shape when no manifest exists', (t) => {
  const dir = tree(t, { 'main.py': '' });
  assert.equal(discover({ repoDir: dir, facts: facts('public-free'), now: NOW }).shape, 'python');
});

test('a repo with no covered stack is shape other and unsupported', (t) => {
  const dir = tree(t, { 'go.mod': 'module x\n', 'main.go': '' });
  const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
  assert.equal(d.shape, 'other');
  assert.equal(d.stop.code, 'unsupported');
});

const HAS_GIT = spawnSync('git', ['--version'], { encoding: 'utf8' }).status === 0;

test('a gitignored tree is not a signal in a git work tree', { skip: !HAS_GIT && 'git not on PATH' }, (t) => {
  const dir = tree(t, { '.gitignore': 'venv/\n', 'package.json': '{}', 'src/a.ts': '', 'venv/pkg/pyproject.toml': '' });
  const r = spawnSync('git', ['-C', dir, 'init', '-q'], { encoding: 'utf8', timeout: 30000, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } });
  assert.equal(r.status, 0, r.stderr);
  const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
  assert.equal(d.shape, 'typescript');
  assert.equal(d.supported, true);
});

test('two lockfiles produce a warning and keep the first by precedence', (t) => {
  const dir = tree(t, { 'package.json': '{}', 'pnpm-lock.yaml': '', 'package-lock.json': '{}' });
  const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
  assert.equal(d.facts.package_manager, 'pnpm');
  assert.ok(d.warnings.some((w) => /several lockfiles/.test(w)));
});

test('a typescript repo with no lockfile defaults to pnpm', (t) => {
  const dir = tree(t, { 'package.json': '{"dependencies":{"@anthropic-ai/sdk":"1.0.0"}}' });
  const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
  assert.equal(d.facts.package_manager, 'pnpm');
  assert.equal(d.facts.lockfile, null);
  assert.equal(d.facts.llm, true);
});

// ---------------------------------------------------------------- stop codes

test('stop: none for a clean supported repo', () => {
  assert.equal(run('ts-pnpm-app').stop, null);
  assert.equal(run('docs-repo').stop, null);
});

test('stop: existing-ci for an unowned workflow', () => {
  const d = run('existing-ci');
  assert.equal(d.stop.code, 'existing-ci');
  assert.deepEqual(d.stop.details, ['.github/workflows/test.yml']);
  assert.deepEqual(d.workflows.unowned, ['.github/workflows/test.yml']);
});

test('stop: existing-ci for an owned path whose first line is not the header', (t) => {
  const dir = tree(t, { 'README.md': '', '.github/workflows/ci.yml': 'name: ci\n' });
  const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
  assert.equal(d.stop.code, 'existing-ci');
  assert.deepEqual(d.workflows.owned, []);
});

test('stop: existing-ci for a header file outside OWNED_WORKFLOWS', (t) => {
  const dir = tree(t, { '.github/workflows/live.yaml': `${MANAGED_HEADER}\n` });
  assert.equal(discover({ repoDir: dir, facts: facts('public-free'), now: NOW }).stop.code, 'existing-ci');
});

test('stop: existing-ci for another CI system', (t) => {
  const dir = tree(t, { 'package.json': '{}', '.gitlab-ci.yml': '', '.circleci/config.yml': '' });
  const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
  assert.equal(d.stop.code, 'existing-ci');
  assert.deepEqual(d.stop.details, ['.circleci/', '.gitlab-ci.yml']);
});

test('stop: edited-owned-file when the hash differs from the manifest', () => {
  const d = run('owned-edited');
  assert.equal(d.stop.code, 'edited-owned-file');
  assert.deepEqual(d.workflows.edited_owned, ['.github/workflows/ci.yml']);
  assert.deepEqual(d.workflows.owned, ['.github/workflows/ci.yml']);
});

test('stop: none when the owned workflow hash matches', () => {
  const d = run('owned-clean');
  assert.equal(d.stop, null);
  assert.deepEqual(d.workflows.owned, ['.github/workflows/ci.yml']);
  assert.deepEqual(d.workflows.edited_owned, []);
  assert.deepEqual(d.workflows.unowned, []);
});

test('stop: unsupported for rust and polyglot', () => {
  for (const repo of ['rust-no-lock', 'polyglot-ts-python']) {
    const d = run(repo);
    assert.equal(d.stop.code, 'unsupported', repo);
    assert.ok(d.unsupported_reason, repo);
  }
});

test('python: a uv repo is supported, and its facts name uv, ruff, pytest and no configured type checker', () => {
  const d = run('python-uv');
  assert.equal(d.shape, 'python');
  assert.equal(d.supported, true);
  assert.equal(d.stop, null);
  assert.equal(d.facts.python_manager, 'uv');
  assert.equal(d.facts.python_lockfile, 'uv.lock');
  assert.equal(d.facts.lint, 'ruff');
  assert.equal(d.facts.tests, 'pytest');
  assert.equal(d.facts.typecheck, null);
  assert.equal(d.facts.package_manager, null);
  assert.equal(d.facts.workspace, false);
  assert.deepEqual(d.facts.languages, ['markdown', 'python']);
});

test('python: stops without a root pyproject.toml, without uv.lock, or on another manager', (t) => {
  const cases = [
    [{ 'tools/gen.py': '', 'README.md': '# x\n' }, /root pyproject\.toml/],
    [{ 'requirements.txt': 'requests\n', 'app.py': '' }, /root pyproject\.toml/],
    [{ 'pyproject.toml': '[project]\nname = "x"\n', 'app.py': '' }, /committed uv\.lock/],
    [{ 'pyproject.toml': '[tool.poetry]\nname = "x"\n', 'poetry.lock': '', 'app.py': '' }, /poetry package manager/],
    [{ 'pyproject.toml': '[project]\nname = "x"\n', 'Pipfile.lock': '{}', 'app.py': '' }, /pipenv package manager/],
  ];
  for (const [files, reason] of cases) {
    const d = discover({ repoDir: tree(t, files), facts: facts('public-free'), now: NOW });
    assert.equal(d.shape, 'python', JSON.stringify(files));
    assert.equal(d.stop?.code, 'unsupported', JSON.stringify(files));
    assert.match(d.unsupported_reason, reason);
    assert.equal(d.docs_fallback, true);
  }
});

test('python: integration_tests is true when a test file applies the pytest marker integration', (t) => {
  const base = { 'pyproject.toml': '[project]\nname = "x"\n[tool.pytest.ini_options]\nmarkers = ["integration: slow tests"]\n',
    'uv.lock': '', 'src/x/__init__.py': '' };
  const integration = (extra) => discover({ repoDir: tree(t, { ...base, ...extra }), facts: facts('public-free'), now: NOW }).facts.integration_tests;
  assert.equal(integration({ 'tests/test_core.py': 'def test_a():\n    assert True\n' }), false, 'the config registers the marker, no test uses it');
  assert.equal(integration({ 'tests/test_files.py': '@pytest.mark.integration\ndef test_b():\n    pass\n' }), true);
  assert.equal(integration({ 'tests/files_test.py': 'from pytest import mark\n\npytestmark = mark.integration\n' }), true);
  assert.equal(integration({ 'tests/conftest.py': 'import pytest\n\ndef pytest_collection_modifyitems(items):\n    for i in items:\n        i.add_marker(pytest.mark.integration)\n' }), true);
  assert.equal(integration({ 'tests/test_y.py': 'from pytest import mark\n\nclass TestY:\n    @mark.integration\n    def test_e(self):\n        pass\n' }), true);
  assert.equal(integration({ 'tests/test_z.py': 'import pytest\n\npytestmark = [\n    pytest.mark.slow,\n    pytest.mark.integration,\n]\n' }), true);
  assert.equal(integration({ 'tests/conftest.py': 'def pytest_collection_modifyitems(items):\n    for i in items:\n        i.add_marker("integration")\n' }), true);
  // A mention in a comment, a registration help text or a docstring applies no marker.
  assert.equal(integration({ 'tests/conftest.py': [
    '"""Fixtures. Slow tests use @pytest.mark.integration."""',
    '# Mark slow tests with @pytest.mark.integration',
    '#   pytestmark = pytest.mark.integration',
    'def pytest_configure(config):',
    '    config.addinivalue_line("markers", "integration: mark a test with pytest.mark.integration")',
    "    config.addinivalue_line('markers', 'slow: add_marker(pytest.mark.integration) is not used here')",
    'pytestmark = []  # pytest.mark.integration later',
    '',
  ].join('\n') }), false);
  // Another marker name does not count, and a module that is not a test file is not read.
  assert.equal(integration({ 'tests/test_x.py': '@pytest.mark.integration_slow\ndef test_d():\n    pass\n',
    'src/x/helpers.py': 'pytest.mark.integration\n' }), false);
});

test('python: a configured type checker is kept, mypy first when several are configured', (t) => {
  const base = { 'pyproject.toml': '[project]\nname = "x"\n', 'uv.lock': '', 'app.py': '' };
  const run1 = (extra) => discover({ repoDir: tree(t, { ...base, ...extra }), facts: facts('public-free'), now: NOW });
  assert.equal(run1({}).facts.typecheck, null);
  assert.equal(run1({ 'pyrightconfig.json': '{}' }).facts.typecheck, 'pyright');
  assert.equal(run1({ 'pyproject.toml': '[project]\nname = "x"\n\n[tool.pyrefly]\n' }).facts.typecheck, 'pyrefly');
  assert.equal(run1({ 'setup.cfg': '[mypy]\nstrict = True\n' }).facts.typecheck, 'mypy');
  assert.equal(run1({ 'pyproject.toml': '[project]\nname = "x"\n\n[[tool.mypy.overrides]]\nmodule = "a"\n' }).facts.typecheck, 'mypy');
  // A dependency whose name starts with mypy is not a mypy config.
  assert.equal(run1({ 'pyproject.toml': '[project]\nname = "x"\ndependencies = ["mypy-extensions"]\n' }).facts.typecheck, null);
  const both = run1({ 'mypy.ini': '[mypy]\n', 'pyrightconfig.json': '{}' });
  assert.equal(both.facts.typecheck, 'mypy');
  assert.ok(both.warnings.some((w) => /several type checkers are configured: mypy, pyright/.test(w)));
});

test('python: basedpyright and ty configs are kept as the type checker, not replaced by mypy', (t) => {
  const base = { 'pyproject.toml': '[project]\nname = "x"\n', 'uv.lock': '', 'app.py': '' };
  const run1 = (extra) => discover({ repoDir: tree(t, { ...base, ...extra }), facts: facts('public-free'), now: NOW });
  assert.equal(run1({ 'pyproject.toml': '[project]\nname = "x"\n\n[tool.basedpyright]\ntypeCheckingMode = "strict"\n' }).facts.typecheck, 'basedpyright');
  // basedpyright reads a pyright config too; uv.lock tells which of the two the repo installs.
  const lockWith = (name) => `version = 1\n\n[[package]]\nname = "${name}"\nversion = "1.0.0"\n`;
  assert.equal(run1({ 'pyrightconfig.json': '{}', 'uv.lock': lockWith('basedpyright') }).facts.typecheck, 'basedpyright');
  assert.equal(run1({ 'pyrightconfig.json': '{}', 'uv.lock': lockWith('pyright') }).facts.typecheck, 'pyright');
  assert.equal(run1({ 'pyrightconfig.json': '{}' }).facts.typecheck, 'pyright');
  assert.equal(run1({ 'ty.toml': '[rules]\n' }).facts.typecheck, 'ty');
  assert.equal(run1({ 'pyproject.toml': '[project]\nname = "x"\n\n[tool.ty.rules]\n' }).facts.typecheck, 'ty');
});

test('python: [tool.uv] conflicts stops as unsupported and says why', (t) => {
  const pyproject = '[project]\nname = "x"\n\n[project.optional-dependencies]\ncpu = ["a"]\ngpu = ["b"]\n\n[tool.uv]\nconflicts = [\n  [{ extra = "cpu" }, { extra = "gpu" }],\n]\n';
  const d = discover({ repoDir: tree(t, { 'pyproject.toml': pyproject, 'uv.lock': '', 'app.py': '' }), facts: facts('public-free'), now: NOW });
  assert.equal(d.stop?.code, 'unsupported');
  assert.match(d.unsupported_reason, /\[tool\.uv\] conflicts.*--all-extras --all-groups.*does not support/);
  // A workspace member's declaration: uv.lock records it as a top-level conflicts key.
  const lock = 'version = 1\nrevision = 5\nrequires-python = ">=3.12"\nconflicts = [[\n    { package = "m", extra = "a" },\n    { package = "m", extra = "b" },\n]]\n\n[manifest]\nmembers = ["m", "root"]\n';
  const member = discover({ repoDir: tree(t, { 'pyproject.toml': '[project]\nname = "root"\n\n[tool.uv.workspace]\nmembers = ["packages/*"]\n', 'uv.lock': lock, 'app.py': '' }), facts: facts('public-free'), now: NOW });
  assert.equal(member.stop?.code, 'unsupported');
  assert.equal(member.facts.uv_conflicts, true);
  // A conflicts key inside a table of uv.lock is not the declaration.
  const inTable = discover({ repoDir: tree(t, { 'pyproject.toml': '[project]\nname = "x"\n', 'uv.lock': 'version = 1\n\n[[package]]\nname = "x"\nconflicts = []\n', 'app.py': '' }), facts: facts('public-free'), now: NOW });
  assert.equal(inTable.stop, null);
  // A conflicts key in another table is not the uv declaration.
  const other = discover({ repoDir: tree(t, { 'pyproject.toml': '[project]\nname = "x"\n\n[tool.other]\nconflicts = []\n', 'uv.lock': '', 'app.py': '' }), facts: facts('public-free'), now: NOW });
  assert.equal(other.stop, null);
});

test('python: linter configs that ruff does not read are listed in facts.other_linters', (t) => {
  const files = {
    'pyproject.toml': '[project]\nname = "x"\n\n[tool.black]\nline-length = 100\n\n[tool.isort]\nprofile = "black"\n',
    'uv.lock': '', 'app.py': '', '.flake8': '[flake8]\nmax-line-length = 100\n',
    'setup.cfg': '[metadata]\nname = x\n\n[pylint.messages control]\ndisable = C0114\n',
    'tox.ini': '[tox]\nenvlist = py312\n',
  };
  const d = discover({ repoDir: tree(t, files), facts: facts('public-free'), now: NOW });
  assert.deepEqual(d.facts.other_linters, [
    { tool: 'flake8', config: '.flake8' },
    { tool: 'black', config: '[tool.black] in pyproject.toml' },
    { tool: 'isort', config: '[tool.isort] in pyproject.toml' },
    { tool: 'pylint', config: '[pylint.messages control] in setup.cfg' },
  ]);
  // A description that names a linter is not a config.
  const quiet = discover({ repoDir: tree(t, { 'pyproject.toml': '[project]\nname = "x"\ndescription = "flake8 black isort pylint"\n', 'uv.lock': '', 'app.py': '' }), facts: facts('public-free'), now: NOW });
  assert.deepEqual(quiet.facts.other_linters, []);
});

test('python: a -m in pytest addopts is found in every config that pytest reads', (t) => {
  const base = { 'pyproject.toml': '[project]\nname = "x"\n', 'uv.lock': '', 'app.py': '' };
  const run1 = (extra) => discover({ repoDir: tree(t, { ...base, ...extra }), facts: facts('public-free'), now: NOW }).facts.pytest_addopts_marker;
  assert.deepEqual(run1({}), []);
  assert.deepEqual(run1({ 'pyproject.toml': '[project]\nname = "x"\n\n[tool.pytest.ini_options]\naddopts = "-ra -m \'not slow\'"\n' }), ['[tool.pytest.ini_options] in pyproject.toml']);
  assert.deepEqual(run1({ 'pyproject.toml': '[project]\nname = "x"\n\n[tool.pytest]\naddopts = [\n  "-ra",\n  "-m",\n  "not network",\n]\n' }), ['[tool.pytest] in pyproject.toml']);
  assert.deepEqual(run1({ 'pytest.ini': '[pytest]\naddopts =\n    --strict-markers\n    -m "not gpu"\nmarkers =\n    gpu: needs a GPU\n' }), ['[pytest] in pytest.ini']);
  assert.deepEqual(run1({ 'setup.cfg': '[tool:pytest]\naddopts = -m slow\n' }), ['[tool:pytest] in setup.cfg']);
  assert.deepEqual(run1({ 'tox.ini': '[pytest]\naddopts = -m=fast\n' }), ['[pytest] in tox.ini']);
  // -m in another key, another section, or as part of a longer option is not a marker expression.
  assert.deepEqual(run1({ 'pytest.ini': '[pytest]\naddopts = -ra --maxfail=2\nmarkers =\n    m: x -m y\n', 'tox.ini': '[testenv]\ncommands = pytest -m slow\n' }), []);
});

test('python: a uv workspace sets facts.workspace', (t) => {
  const dir = tree(t, { 'pyproject.toml': '[project]\nname = "x"\n\n[tool.uv.workspace]\nmembers = ["packages/*"]\n', 'uv.lock': '', 'app.py': '' });
  assert.equal(discover({ repoDir: dir, facts: facts('public-free'), now: NOW }).facts.workspace, true);
});

// ---------------------------------------------------------------- rust

test('rust: a single package is supported; its facts name clippy, nextest, the lockfile and no toolchain file', () => {
  const d = run('rust-cli');
  assert.equal(d.shape, 'rust');
  assert.equal(d.supported, true);
  assert.equal(d.stop, null);
  assert.equal(d.facts.lint, 'clippy');
  assert.equal(d.facts.tests, 'nextest');
  assert.equal(d.facts.workspace, false);
  assert.equal(d.facts.package_manager, null);
  const r = d.facts.rust;
  assert.equal(r.root_manifest, 'package');
  assert.deepEqual(r.members, [{ path: '.', name: 'rust-cli', lib: false, autotests: true, features: false, custom_harness: [], edition: '2024', rust_version: null }]);
  // A fixture directory is not a git work tree: only the presence of Cargo.lock counts.
  assert.deepEqual(r.lockfile, { present: true, tracked: null, ignored: null });
  assert.equal(r.edition, '2024');
  assert.equal(r.floor, '1.85.0');
  assert.deepEqual(r.toolchain, { file: null, legacy: false, channel: null, kind: 'none', path: null, profile: null, components: [], targets: [] });
  assert.equal(r.cargo_config, null);
});

test('rust: a virtual workspace: members from globs minus exclude, libs, inherited edition and rust-version, lints', () => {
  const d = run('rust-workspace');
  assert.equal(d.shape, 'rust');
  assert.equal(d.stop, null);
  assert.equal(d.facts.workspace, true);
  const r = d.facts.rust;
  assert.equal(r.root_manifest, 'virtual');
  assert.deepEqual(r.members.map((m) => [m.path, m.name, m.lib, m.features]), [
    ['crates/app', 'wsapp', false, false], ['crates/core', 'wscore', true, true], ['crates/tool', 'wstool', false, false],
  ]);
  assert.deepEqual(r.members.map((m) => [m.edition, m.rust_version]), [['2024', null], ['2024', '1.85'], ['2021', null]]);
  assert.equal(r.edition, '2024');
  assert.equal(r.rust_version, '1.85');
  assert.equal(compareRust(r.floor, '1.85.0'), 0);
  assert.deepEqual(r.lints, ['[workspace.lints] in Cargo.toml', '[lints] in crates/core/Cargo.toml']);
  assert.deepEqual(r.path_outside, []);
});

test('rust: workspace members: * stays in one path component; an exclude covers its subtree', (t) => {
  const pkg = (name) => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n`;
  const files = ['crates/a', 'crates/nested/b', 'crates/skip', 'crates/skip/inner', 'tools/c'];
  assert.deepEqual(expandMembers(files.map((f) => `${f}/Cargo.toml`), ['crates/*', './tools/c/'], ['crates/skip']), ['crates/a', 'tools/c']);
  assert.deepEqual(expandMembers(['crates/a/Cargo.toml', 'crates/x/y/Cargo.toml'], ['crates/**']), ['crates/a', 'crates/x/y']);
  const dir = tree(t, {
    'Cargo.toml': '[workspace]\nmembers = ["crates/*"]\n', 'Cargo.lock': 'version = 4\n',
    'crates/a/Cargo.toml': pkg('a'), 'crates/a/src/lib.rs': '', 'crates/nested/b/Cargo.toml': pkg('b'),
  });
  const r = discover({ repoDir: dir, facts: facts('public-free'), now: NOW }).facts.rust;
  assert.deepEqual(r.members.map((m) => m.path), ['crates/a']);
});

test('rust: each repo that CI cannot build stops as unsupported and says why', () => {
  const cases = {
    'rust-no-lock': /needs a committed Cargo\.lock.*cargo generate-lockfile/,
    'rust-toolchain-nightly': /selects the channel nightly-2026-11-01\. This version builds CI on a pinned stable Rust only/,
    'rust-toolchain-path': /sets path = "\/opt\/rust\/custom".*CI cannot install it/,
    'rust-toolchain-legacy': /legacy rust-toolchain file\. Rename it to rust-toolchain\.toml/,
    'rust-cargo-target': /\.cargo\/config\.toml sets build\.target to wasm32-unknown-unknown\. CI builds and tests on x86_64-unknown-linux-gnu only/,
    'rust-private-registry': /registry other than crates\.io \(\[registries\.company\] in \.cargo\/config\.toml; the dependency internal in Cargo\.toml; the source sparse\+https:\/\/registry\.example\.com\/index\/ in Cargo\.lock\)/,
    'rust-vendored': /replaces sources \(\[source\.crates-io\], \[source\.vendored-sources\]\).*does not support source replacement or vendored sources/,
    'rust-path-outside': /path dependency points outside the repository: shared in Cargo\.toml \(path = "\.\.\/shared"\)/,
  };
  for (const [repo, reason] of Object.entries(cases)) {
    const d = run(repo);
    assert.equal(d.shape, 'rust', repo);
    assert.equal(d.supported, false, repo);
    assert.equal(d.stop?.code, 'unsupported', repo);
    assert.match(d.unsupported_reason, reason, repo);
    assert.equal(d.docs_fallback, true, repo);
  }
});

test('rust: a git dependency is supported; Cargo.lock names it', () => {
  const d = run('rust-git-dep');
  assert.equal(d.stop, null);
  assert.deepEqual(d.facts.rust.lock_sources, { git: ['helper'], git_ssh: [], registries: [], sys: [] });
});

test('rust: a git dependency over SSH stops: the runner has no SSH key', (t) => {
  const lock = (source) => `version = 4\n\n[[package]]\nname = "priv"\nversion = "0.1.0"\nsource = "${source}"\n`;
  const reasonOf = (source) => discover({
    repoDir: tree(t, { 'Cargo.toml': '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\n', 'Cargo.lock': lock(source), 'src/main.rs': '' }),
    facts: facts('public-free'), now: NOW,
  }).unsupported_reason;
  assert.match(reasonOf('git+ssh://git@github.com/acme/priv.git#0123456'), /^Cargo\.lock fetches git dependencies over SSH \(priv\)\. The CI runner has no SSH key/);
  assert.match(reasonOf('git+git@github.com:acme/priv.git#0123456'), /over SSH \(priv\)/);
  assert.equal(reasonOf('git+https://github.com/acme/pub.git#0123456'), null);
});

test('rust: toolchain files: an exact or X.Y channel is kept, stable is pinned by mise, the floor and components are checked', (t) => {
  const exact = run('rust-toolchain-exact');
  assert.equal(exact.stop, null);
  assert.deepEqual(exact.facts.rust.toolchain, {
    file: 'rust-toolchain.toml', legacy: false, channel: '1.90.0', kind: 'exact', path: null, profile: 'minimal',
    components: ['clippy', 'rustfmt'], targets: [],
  });
  assert.equal(exact.facts.rust.floor, '1.80');
  const stable = run('rust-toolchain-stable');
  assert.equal(stable.stop, null);
  assert.equal(stable.facts.rust.toolchain.kind, 'stable');
  const base = { 'Cargo.toml': '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2024"\n', 'Cargo.lock': 'version = 4\n', 'src/lib.rs': '' };
  const reasonOf = (toolchain) => discover({ repoDir: tree(t, { ...base, 'rust-toolchain.toml': toolchain }), facts: facts('public-free'), now: NOW }).unsupported_reason;
  const withParts = '\ncomponents = ["rustfmt", "clippy"]\n';
  // Edition 2024 needs Rust 1.85. An X.Y channel resolves to the newest X.Y.Z.
  assert.match(reasonOf(`[toolchain]\nchannel = "1.84.1"${withParts}`), /pins Rust 1\.84\.1, below 1\.85\.0/);
  assert.match(reasonOf(`[toolchain]\nchannel = "1.84"${withParts}`), /pins Rust 1\.84, below 1\.85\.0/);
  assert.equal(reasonOf(`[toolchain]\nchannel = "1.85"${withParts}`), null);
  // rust-version 1.85.1: the X.Y channel 1.85 still fits, because it resolves to the newest 1.85.Z.
  const patchFloor = { ...base, 'Cargo.toml': '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\nrust-version = "1.85.1"\n' };
  const floorReason = (channel) => discover({ repoDir: tree(t, { ...patchFloor, 'rust-toolchain.toml': `[toolchain]\nchannel = "${channel}"${withParts}` }), facts: facts('public-free'), now: NOW }).unsupported_reason;
  assert.equal(floorReason('1.85'), null);
  assert.match(floorReason('1.85.0'), /pins Rust 1\.85\.0, below 1\.85\.1/);
  assert.match(reasonOf('[toolchain]\nchannel = "1.90.0"\ncomponents = ["clippy"]\n'), /no clippy or no rustfmt.*Add "clippy" and "rustfmt" to components/);
  assert.match(reasonOf('[toolchain]\nchannel = "1.90.0"\nprofile = "minimal"\n'), /no clippy or no rustfmt/);
  assert.equal(reasonOf('[toolchain]\nchannel = "1.90.0"\nprofile = "default"\n'), null);
  assert.match(reasonOf('[toolchain]\nchannel = "beta"\n'), /selects the channel beta\. This version builds CI on a pinned stable Rust only/);
  assert.match(reasonOf('[toolchain]\nchannel = "stable-2026-01-01"\n'), /channel stable-2026-01-01, which this version cannot pin/);
  // A legacy rust-toolchain file beside rust-toolchain.toml stops too.
  const both = discover({ repoDir: tree(t, { ...base, 'rust-toolchain': '1.90.0\n', 'rust-toolchain.toml': '[toolchain]\nchannel = "stable"\n' }), facts: facts('public-free'), now: NOW });
  assert.match(both.unsupported_reason, /legacy rust-toolchain file/);
});

test('rust: the root .cargo config: the extensionless file wins, the host target passes, other facts are recorded', (t) => {
  const base = { 'Cargo.toml': '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\n', 'Cargo.lock': 'version = 4\n', 'src/main.rs': '' };
  const run1 = (extra) => discover({ repoDir: tree(t, { ...base, ...extra }), facts: facts('public-free'), now: NOW });
  const host = run1({ '.cargo/config.toml': '[build]\ntarget = "x86_64-unknown-linux-gnu"\ntarget-dir = "out"\nwarnings = "allow"\n\n[target.x86_64-unknown-linux-gnu]\nrustflags = ["-C", "target-cpu=native"]\n' });
  assert.equal(host.stop, null);
  assert.deepEqual(host.facts.rust.cargo_config, {
    file: '.cargo/config.toml', build_target: 'x86_64-unknown-linux-gnu', target_dir: 'out', rustflags: true, warnings: 'allow',
    sources: [], registries: [], default_registry: null,
  });
  const extensionless = run1({ '.cargo/config': '[build]\ntarget = ["x86_64-unknown-linux-gnu", "aarch64-unknown-linux-gnu"]\n', '.cargo/config.toml': '' });
  assert.match(extensionless.unsupported_reason, /^\.cargo\/config sets build\.target to x86_64-unknown-linux-gnu, aarch64-unknown-linux-gnu\./);
  assert.match(run1({ '.cargo/config.toml': '[registry]\ndefault = "company"\n' }).unsupported_reason, /registry\.default = company in \.cargo\/config\.toml/);
  // crates-io names crates.io itself: the sparse-protocol setting of Cargo 1.68, the default
  // registry, and a dependency that names it.
  const cratesIo = run1({
    '.cargo/config.toml': '[registries.crates-io]\nprotocol = "sparse"\n\n[registry]\ndefault = "crates-io"\n',
    'Cargo.toml': '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\n\n[dependencies]\nserde = { version = "1", registry = "crates-io" }\n',
  });
  assert.equal(cratesIo.unsupported_reason, null);
  assert.deepEqual([cratesIo.facts.rust.cargo_config.registries, cratesIo.facts.rust.cargo_config.default_registry, cratesIo.facts.rust.dependency_registries], [[], null, []]);
});

test('rust: a path override or a [patch] path of the root .cargo config outside the repo stops', (t) => {
  // Cargo resolves both against the parent of .cargo (runs of cargo 1.100.1).
  const base = { 'Cargo.toml': '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\n', 'Cargo.lock': 'version = 4\n', 'src/main.rs': '' };
  const reasonOf = (config) => discover({ repoDir: tree(t, { ...base, '.cargo/config.toml': config }), facts: facts('public-free'), now: NOW }).unsupported_reason;
  assert.match(reasonOf('paths = ["vendor/a", "../shared/b"]\n'), /outside the repository: paths\[1\] in \.cargo\/config\.toml \(path = "\.\.\/shared\/b"\)/);
  assert.match(reasonOf('[patch.crates-io]\nserde = { path = "/opt/serde" }\n'), /serde in \.cargo\/config\.toml \(path = "\/opt\/serde"\)/);
  assert.equal(reasonOf('paths = ["vendor/a"]\n\n[patch.crates-io]\nserde = { path = "vendor/serde" }\n'), null);
});

test('rust: a path dependency outside the repo is found in members, workspace dependencies and patches', (t) => {
  const base = { 'Cargo.lock': 'version = 4\n', 'crates/a/src/lib.rs': '' };
  const reasonOf = (files) => discover({ repoDir: tree(t, { ...base, ...files }), facts: facts('public-free'), now: NOW }).unsupported_reason;
  const member = '[package]\nname = "a"\nversion = "0.1.0"\nedition = "2021"\n';
  assert.match(reasonOf({ 'Cargo.toml': '[workspace]\nmembers = ["crates/a"]\n', 'crates/a/Cargo.toml': `${member}\n[dev-dependencies]\nx = { path = "../../../x" }\n` }),
    /x in crates\/a\/Cargo\.toml \(path = "\.\.\/\.\.\/\.\.\/x"\)/);
  assert.match(reasonOf({ 'Cargo.toml': '[workspace]\nmembers = ["crates/a"]\n\n[workspace.dependencies]\ny = { path = "/srv/y" }\n', 'crates/a/Cargo.toml': member }), /y in Cargo\.toml \(path = "\/srv\/y"\)/);
  assert.match(reasonOf({ 'Cargo.toml': '[workspace]\nmembers = ["crates/a"]\n\n[patch.crates-io]\nz = { path = "../z" }\n', 'crates/a/Cargo.toml': member }), /z in Cargo\.toml/);
  assert.match(reasonOf({ 'Cargo.toml': '[workspace]\nmembers = ["crates/a"]\n', 'crates/a/Cargo.toml': `${member}\n[target.'cfg(unix)'.build-dependencies]\nw = { path = "../../../w" }\n` }), /w in crates\/a\/Cargo\.toml/);
  // A path inside the repo is fine.
  assert.equal(reasonOf({ 'Cargo.toml': '[workspace]\nmembers = ["crates/a"]\n', 'crates/a/Cargo.toml': `${member}\n[dependencies]\nb = { path = "../b" }\n` }), null);
});

test('rust: path dependencies inside the repo are workspace members unless excluded, and their own path dependencies count', (t) => {
  // Runs of cargo metadata (cargo 1.100.1): app's path dependency libs/core is a member (also
  // through a dev-dependency, a target-specific table or [workspace.dependencies]); libs/skip is excluded, so its path
  // dependency libs/util is not a member.
  const pkg = (name, deps = '') => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${deps}`;
  const files = {
    'Cargo.toml': '[workspace]\nmembers = ["app"]\nexclude = ["libs/skip"]\n\n[workspace.dependencies]\nhelper = { path = "libs/helper" }\n',
    'Cargo.lock': 'version = 4\n',
    'app/Cargo.toml': pkg('app', '\n[dependencies]\ncore = { path = "../libs/core", package = "corelib" }\nskip = { path = "../libs/skip" }\nhelper = { workspace = true }\n'),
    'app/src/main.rs': '',
    'libs/core/Cargo.toml': pkg('corelib', '\n[dev-dependencies]\nfixture = { path = "../fixture" }\n\n[target.\'cfg(unix)\'.dependencies]\nplat = { path = "../plat" }\n'),
    'libs/core/src/lib.rs': '',
    'libs/fixture/Cargo.toml': pkg('fixture'), 'libs/fixture/src/lib.rs': '',
    'libs/plat/Cargo.toml': pkg('plat'), 'libs/plat/src/lib.rs': '',
    'libs/helper/Cargo.toml': pkg('helper'), 'libs/helper/src/main.rs': '',
    'libs/skip/Cargo.toml': pkg('skip', '\n[dependencies]\nutil = { path = "../util" }\n'), 'libs/skip/src/lib.rs': '',
    'libs/util/Cargo.toml': pkg('util'), 'libs/util/src/lib.rs': '',
  };
  const d = discover({ repoDir: tree(t, files), facts: facts('public-free'), now: NOW });
  assert.equal(d.stop, null, JSON.stringify(d.stop));
  // The lib of the implicit member libs/core keeps the doc tests (render adds cargo test --doc).
  assert.deepEqual(d.facts.rust.members.map((m) => [m.path, m.lib]), [['app', false], ['libs/core', true], ['libs/fixture', true], ['libs/helper', false], ['libs/plat', true]]);
  // A path dependency outside the repo of an implicit member, or of an excluded crate, stops.
  const outside = '\n[dependencies]\next = { path = "../../../ext" }\n';
  for (const [crate, name] of [['libs/core', 'corelib'], ['libs/util', 'util']]) {
    const r = discover({ repoDir: tree(t, { ...files, [`${crate}/Cargo.toml`]: pkg(name, outside) }), facts: facts('public-free'), now: NOW });
    assert.match(r.unsupported_reason, new RegExp(`ext in ${crate}/Cargo\\.toml \\(path = "\\.\\./\\.\\./\\.\\./ext"\\)`), crate);
  }
  // A single package has no workspace: its path dependency is no member.
  const single = discover({
    repoDir: tree(t, { 'Cargo.toml': pkg('x', '\n[dependencies]\nlocal = { path = "local" }\n'), 'Cargo.lock': 'version = 4\n', 'src/main.rs': '', 'local/Cargo.toml': pkg('local'), 'local/src/lib.rs': '' }),
    facts: facts('public-free'), now: NOW,
  });
  assert.deepEqual(single.facts.rust.members.map((m) => m.path), ['.']);
});

test('rust: workspace member patterns: [...] classes as cargo reads them; a pattern cargo rejects stops', (t) => {
  // Runs of cargo 1.100.1: [ab] and [a-b] select a and b, [!a] all but a; ^ is literal.
  const manifests = ['a', 'b', 'c', '^'].map((x) => `crates/${x}/Cargo.toml`);
  assert.deepEqual(expandMembers(manifests, ['crates/[ab]']), ['crates/a', 'crates/b']);
  assert.deepEqual(expandMembers(manifests, ['crates/[a-b]']), ['crates/a', 'crates/b']);
  assert.deepEqual(expandMembers(manifests, ['crates/[!a]']), ['crates/^', 'crates/b', 'crates/c']);
  assert.deepEqual(expandMembers(manifests, ['crates/[^a]']), ['crates/^', 'crates/a']);
  const d = discover({ repoDir: tree(t, { 'Cargo.toml': '[workspace]\nmembers = ["crates/[ab"]\n', 'Cargo.lock': 'version = 4\n', 'crates/a/Cargo.toml': '[package]\nname = "a"\n', 'crates/a/src/lib.rs': '' }), facts: facts('public-free'), now: NOW });
  assert.equal(d.stop?.code, 'unsupported');
  assert.match(d.unsupported_reason, /the workspace member pattern "crates\/\[ab" has a \[ without a closing \]/);
});

test('rust: workspace member patterns: ** is one whole path component and also matches zero directories', () => {
  // Runs of cargo metadata (cargo 1.100.1): crates/**/foo selects crates/foo, crates/g/foo and
  // crates/g/h/foo; **/foo also foo and x/crates/foo; crates/** every directory below crates, not
  // crates itself. crates/g**, crates/**foo and crates/***/foo stop cargo.
  const manifests = ['crates', 'crates/foo', 'crates/g/foo', 'crates/g/h/foo', 'crates/bar', 'foo', 'x/crates/foo', 'a/b/c', 'a/x/b/y/c']
    .map((d) => `${d}/Cargo.toml`);
  assert.deepEqual(expandMembers(manifests, ['crates/**/foo']), ['crates/foo', 'crates/g/foo', 'crates/g/h/foo']);
  assert.deepEqual(expandMembers(manifests, ['**/foo']), ['crates/foo', 'crates/g/foo', 'crates/g/h/foo', 'foo', 'x/crates/foo']);
  assert.deepEqual(expandMembers(manifests, ['crates/**']), ['crates/bar', 'crates/foo', 'crates/g/foo', 'crates/g/h/foo']);
  assert.deepEqual(expandMembers(manifests, ['a/**/b/**/c']), ['a/b/c', 'a/x/b/y/c']);
  for (const p of ['crates/g**', 'crates/**foo', 'crates/***/foo']) {
    assert.throws(() => expandMembers(manifests, [p]), /has a \*\* that is not a whole path component/, p);
  }
});

test('rust: the floor comes from the members: an unused [workspace.package] rust-version or edition does not count', (t) => {
  // cargo metadata (cargo 1.100.1) reports rust_version null for a member that does not inherit
  // [workspace.package].rust-version.
  const files = {
    'Cargo.toml': '[workspace]\nmembers = ["a", "b"]\n\n[workspace.package]\nrust-version = "1.99"\nedition = "2024"\n',
    'Cargo.lock': 'version = 4\n',
    'a/Cargo.toml': '[package]\nname = "a"\nversion = "0.1.0"\nedition = "2021"\nrust-version = "1.70"\n', 'a/src/lib.rs': '',
    'b/Cargo.toml': '[package]\nname = "b"\nversion = "0.1.0"\nedition = "2021"\n', 'b/src/lib.rs': '',
    'rust-toolchain.toml': '[toolchain]\nchannel = "1.80.0"\ncomponents = ["clippy", "rustfmt"]\n',
  };
  const d = discover({ repoDir: tree(t, files), facts: facts('public-free'), now: NOW });
  assert.equal(d.stop, null, JSON.stringify(d.stop));
  assert.equal(d.facts.rust.rust_version, '1.70');
  assert.equal(compareRust(d.facts.rust.floor, '1.70'), 0);
  // A member that inherits the edition raises the floor to 1.85.
  const inherits = discover({ repoDir: tree(t, { ...files, 'b/Cargo.toml': '[package]\nname = "b"\nversion = "0.1.0"\nedition.workspace = true\n' }), facts: facts('public-free'), now: NOW });
  assert.equal(compareRust(inherits.facts.rust.floor, '1.85.0'), 0);
  assert.match(inherits.unsupported_reason, /pins Rust 1\.80\.0, below 1\.85\.0/);
});

test('rust: [patch] and [replace] targets inside the repo are read as far as Cargo reads them, and are no members', (t) => {
  // Runs of cargo 1.100.1 (generate-lockfile; fetch --locked without the outside directory): a
  // [patch] target's manifest is parsed also when the patch is unused, so an undefined registry
  // name fails there; a used patch resolves its dependencies and build-dependencies (not its
  // dev-dependencies), so a path outside the repo fails, also through a path dependency inside
  // the repo. An unused [replace] target is not read.
  const pkg = (name, deps = '') => `[package]\nname = "${name}"\nversion = "1.0.0"\nedition = "2021"\n${deps}`;
  const lock = (extra = '') => `version = 4\n\n[[package]]\nname = "root"\nversion = "1.0.0"\n${extra}`;
  const UNUSED = '\n[[patch.unused]]\nname = "foo"\nversion = "1.0.0"\n';
  const outside = '\n[dependencies]\nouter = { path = "../../../outside" }\n';
  const check = (over) => discover({
    repoDir: tree(t, { 'Cargo.toml': pkg('root', '\n[patch.crates-io]\nfoo = { path = "vendor/foo" }\n'), 'Cargo.lock': lock(), 'src/lib.rs': '', 'vendor/foo/src/lib.rs': '', ...over }),
    facts: facts('public-free'), now: NOW,
  });
  const used = check({ 'vendor/foo/Cargo.toml': pkg('foo', outside) });
  assert.match(used.unsupported_reason, /outer in vendor\/foo\/Cargo\.toml \(path = "\.\.\/\.\.\/\.\.\/outside"\)/);
  assert.deepEqual(used.facts.rust.members.map((m) => m.path), ['.']);
  assert.equal(check({ 'vendor/foo/Cargo.toml': pkg('foo', outside), 'Cargo.lock': lock(UNUSED) }).unsupported_reason, null);
  assert.equal(check({ 'vendor/foo/Cargo.toml': pkg('foo', outside.replace('[dependencies]', '[dev-dependencies]')) }).unsupported_reason, null);
  assert.match(check({ 'vendor/foo/Cargo.toml': pkg('foo', outside.replace('[dependencies]', '[build-dependencies]')) }).unsupported_reason, /outer in vendor\/foo\/Cargo\.toml/);
  const chained = check({ 'vendor/foo/Cargo.toml': pkg('foo', '\n[dependencies]\nmid = { path = "../mid" }\n'), 'vendor/mid/Cargo.toml': pkg('mid', outside), 'vendor/mid/src/lib.rs': '' });
  assert.match(chained.unsupported_reason, /outer in vendor\/mid\/Cargo\.toml/);
  const registry = pkg('foo', '\n[dev-dependencies]\nbar = { version = "1", registry = "other" }\n');
  assert.match(check({ 'vendor/foo/Cargo.toml': registry, 'Cargo.lock': lock(UNUSED) }).unsupported_reason, /registry other than crates\.io \(the dependency bar in vendor\/foo\/Cargo\.toml\)/);
  assert.equal(check({ 'vendor/foo/Cargo.toml': pkg('foo', '\n[dependencies]\nbar = { version = "1", registry-index = "https://example.invalid/index" }\n'), 'Cargo.lock': lock(UNUSED) }).unsupported_reason, null);
  // The same patch in .cargo/config.toml.
  const config = check({ 'Cargo.toml': pkg('root'), '.cargo/config.toml': '[patch.crates-io]\nfoo = { path = "vendor/foo" }\n', 'vendor/foo/Cargo.toml': pkg('foo', outside) });
  assert.match(config.unsupported_reason, /outer in vendor\/foo\/Cargo\.toml/);
  // [replace]: read only when Cargo.lock records the replacement.
  const replace = { 'Cargo.toml': pkg('root', '\n[replace]\n"foo:1.0.0" = { path = "vendor/foo" }\n'), 'vendor/foo/Cargo.toml': pkg('foo', outside) };
  assert.equal(check(replace).unsupported_reason, null);
  const replaced = lock('\n[[package]]\nname = "foo"\nversion = "1.0.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\nreplace = "foo 1.0.0"\n');
  assert.match(check({ ...replace, 'Cargo.lock': replaced }).unsupported_reason, /outer in vendor\/foo\/Cargo\.toml/);
});

test('rust: an unused patch matches by name and version: another version of the crate under another key stays used', (t) => {
  // A run of cargo 1.100.1: two [patch.crates-io] keys patched itoa 1.0.99 and 0.4.99, and
  // Cargo.lock listed only 0.4.99 under [[patch.unused]] (name and version, no source).
  const pkg = (version, deps = '') => `[package]\nname = "foo"\nversion = "${version}"\nedition = "2021"\n${deps}`;
  const outside = '\n[dependencies]\nouter = { path = "../../../outside" }\n';
  const check = (v1Deps, v2Deps, unusedVersion) => discover({
    repoDir: tree(t, {
      'Cargo.toml': '[package]\nname = "root"\nversion = "1.0.0"\nedition = "2021"\n\n[dependencies]\nfoo = "1"\n\n[patch.crates-io]\nfoo1 = { path = "vendor/foo1", package = "foo" }\nfoo2 = { path = "vendor/foo2", package = "foo" }\n',
      'Cargo.lock': `version = 4\n\n[[package]]\nname = "root"\nversion = "1.0.0"\n\n[[patch.unused]]\nname = "foo"\nversion = "${unusedVersion}"\n`,
      'src/lib.rs': '', 'vendor/foo1/Cargo.toml': pkg('1.0.0', v1Deps), 'vendor/foo1/src/lib.rs': '',
      'vendor/foo2/Cargo.toml': pkg('2.0.0', v2Deps), 'vendor/foo2/src/lib.rs': '',
    }),
    facts: facts('public-free'), now: NOW,
  }).unsupported_reason;
  assert.match(check(outside, '', '2.0.0'), /outer in vendor\/foo1\/Cargo\.toml/);
  assert.equal(check('', outside, '2.0.0'), null);
  assert.match(check('', outside, '1.0.0'), /outer in vendor\/foo2\/Cargo\.toml/);
});

test('rust: the legacy table names dev_dependencies and build_dependencies count as the hyphenated ones', (t) => {
  // Runs of cargo metadata (cargo 1.100.1): editions 2015 to 2021 read both names, also under
  // [target.<cfg>]; with both spellings in one table, Cargo reads only the hyphenated one.
  const pkg = (name, deps = '') => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${deps}`;
  const crate = (name, deps) => ({ [`${name}/Cargo.toml`]: pkg(name, deps), [`${name}/src/lib.rs`]: '' });
  const run = (rootDeps, more = {}) => discover({
    repoDir: tree(t, { 'Cargo.toml': pkg('root', `\n[workspace]\n${rootDeps}`), 'Cargo.lock': 'version = 4\n', 'src/lib.rs': '', ...crate('a'), ...crate('b'), ...more }),
    facts: facts('public-free'), now: NOW,
  });
  const members = (d) => d.facts.rust.members.map((m) => m.path);
  assert.deepEqual(members(run('\n[dev_dependencies]\na = { path = "a" }\n')), ['.', 'a']);
  assert.deepEqual(members(run('\n[target.\'cfg(unix)\'.build_dependencies]\nb = { path = "b" }\n')), ['.', 'b']);
  assert.deepEqual(members(run('\n[dev-dependencies]\na = { path = "a" }\n\n[dev_dependencies]\nb = { path = "b" }\n')), ['.', 'a']);
  const outside = '\n[build_dependencies]\nouter = { path = "../../outside" }\n';
  assert.match(run('\n[dependencies]\nc = { path = "c" }\n', crate('c', outside)).unsupported_reason, /outer in c\/Cargo\.toml/);
  assert.match(run('\n[target.\'cfg(unix)\'.dev_dependencies]\nr = { version = "1", registry = "other" }\n').unsupported_reason,
    /registry other than crates\.io \(the dependency r in Cargo\.toml\)/);
  // A used [patch] target resolves its build_dependencies too.
  const patched = run('\n[patch.crates-io]\nfoo = { path = "vendor/foo" }\n', {
    'vendor/foo/Cargo.toml': pkg('foo', outside.replace('../../outside', '../../../outside')), 'vendor/foo/src/lib.rs': '',
  });
  assert.match(patched.unsupported_reason, /outer in vendor\/foo\/Cargo\.toml/);
});

test('rust: a path dependency below a directory that the tree scan skips is read from disk', (t) => {
  // Runs of cargo 1.100.1: in a workspace, cargo metadata lists the path dependency vendor/local
  // as a member; in a single package it is no member, cargo metadata --no-deps passes, and
  // cargo generate-lockfile fails on its path dependency outside the repo.
  const pkg = (name, deps = '') => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${deps}`;
  const files = (ws, localDeps = '') => ({
    'Cargo.toml': pkg('root', `${ws}\n[dependencies]\nlocal = { path = "vendor/local" }\n`), 'Cargo.lock': 'version = 4\n', 'src/lib.rs': '',
    'vendor/local/Cargo.toml': pkg('local', localDeps), 'vendor/local/src/lib.rs': '',
  });
  const run = (f) => discover({ repoDir: tree(t, f), facts: facts('public-free'), now: NOW });
  const ws = run(files('\n[workspace]\n'));
  assert.equal(ws.stop, null, JSON.stringify(ws.stop));
  assert.deepEqual(ws.facts.rust.members.map((m) => [m.path, m.lib]), [['.', true], ['vendor/local', true]]);
  const single = run(files('', '\n[dependencies]\nouter = { path = "../../../outside" }\n'));
  assert.deepEqual(single.facts.rust.members.map((m) => m.path), ['.']);
  assert.match(single.unsupported_reason, /outer in vendor\/local\/Cargo\.toml \(path = "\.\.\/\.\.\/\.\.\/outside"\)/);
});

test('rust: source facts: tests behind a platform cfg, crate-level feature attributes, Markdown that rustdoc compiles', (t) => {
  const pkg = (name) => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n`;
  const files = {
    'Cargo.toml': `${pkg('x')}\n[workspace]\nmembers = ["crates/core"]\n`, 'Cargo.lock': 'version = 4\n',
    // A // inside a string on the same line (a URL) does not hide the include.
    'src/lib.rs': '#![doc(html_root_url = "https://example.com/x")] #![doc = include_str!("../README.md")]\n#![cfg_attr(docsrs, feature(doc_cfg))]\n#[cfg(test)]\nmod t { #[test] fn a() {} }\n',
    'README.md': '# x\n', 'CHANGELOG.md': '# c\n', 'docs/unused.md': '# u\n',
    'tests/mac.rs': '#[cfg(target_os = "macos")]\n#[test]\nfn only_mac() {}\n',
    'tests/unix.rs': '#![cfg(all(unix, not(target_os = "linux")))]\n#[tokio::test]\nasync fn t() {}\n',
    'tests/plain.rs': '#[test]\nfn any() {}\n// #[cfg(windows)] in a comment\n',
    'benches/b.rs': '#![feature(test)]\nextern crate test;\n',
    'crates/core/Cargo.toml': `${pkg('core')}\n[features]\nnightly = []\n`,
    'crates/core/src/lib.rs': '#![cfg_attr(feature = "nightly", feature(test))]\n#![doc = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/GUIDE.md"))]\n#[doc = include_str!(r"../../../CHANGELOG.md")]\npub fn f() {}\n',
    'crates/core/GUIDE.md': '# g\n', 'crates/core/src/notes.md': '# n\n',
  };
  const d = discover({ repoDir: tree(t, files), facts: facts('public-free'), now: NOW });
  assert.equal(d.stop, null, JSON.stringify(d.stop));
  const r = d.facts.rust;
  assert.deepEqual(r.platform_tests, ['tests/mac.rs', 'tests/unix.rs']);
  // cfg_attr(docsrs, ...) needs a cfg that CI does not set; cfg_attr(feature = ...) is on with --all-features.
  assert.deepEqual(r.nightly_features, ['benches/b.rs', 'crates/core/src/lib.rs']);
  assert.deepEqual(r.doc_markdown, ['CHANGELOG.md', 'README.md', 'crates/core/GUIDE.md', 'crates/core/src/notes.md']);
});

// The include forms of a run of Rust 1.100.1 (cargo test --doc ran each file's doc test): a
// trailing comma in include_str!, concat! and env!, and calls that rustfmt spreads over lines.
test('rust: Markdown that rustdoc compiles through include calls with trailing commas or over several lines', (t) => {
  const files = {
    'Cargo.toml': '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\n', 'Cargo.lock': 'version = 4\n',
    'src/lib.rs': [
      '#![doc = include_str!(concat!(env!("CARGO_MANIFEST_DIR"), "/README.md",))]',
      '#[doc = include_str!("../docs/a.md",)]',
      'pub mod a {}',
      '#[doc = include_str!(',
      '    concat!(',
      '        env!("CARGO_MANIFEST_DIR"),',
      '        "/docs/b.md",',
      '    ),',
      ')]',
      'pub mod b {}',
      '#[doc = include_str!(',
      '    "../docs/c.md",',
      ')]',
      'pub mod c {}',
      '#[doc = include_str!(concat!(env!("CARGO_MANIFEST_DIR",), "/docs/d.md"))]',
      'pub mod d {}',
      '',
    ].join('\n'),
    'README.md': '# x\n', 'docs/a.md': '# a\n', 'docs/b.md': '# b\n', 'docs/c.md': '# c\n', 'docs/d.md': '# d\n', 'docs/e.md': '# e\n',
  };
  const d = discover({ repoDir: tree(t, files), facts: facts('public-free'), now: NOW });
  assert.equal(d.stop, null, JSON.stringify(d.stop));
  assert.deepEqual(d.facts.rust.doc_markdown, ['README.md', 'docs/a.md', 'docs/b.md', 'docs/c.md', 'docs/d.md']);
});

test('rust: on a re-run the deny.toml that the first run seeded is not the repo\'s own config', (t) => {
  const files = { 'Cargo.toml': '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\n', 'Cargo.lock': 'version = 4\n', 'src/main.rs': '', 'deny.toml': '[advisories]\nignore = []\n' };
  const manifest = { shape: 'rust', stack: 'rust', declared_stack: [], seeded_files: ['deny.toml', 'mise.toml'] };
  const rerun = discover({ repoDir: tree(t, { ...files, '.github/ci-setup.json': JSON.stringify(manifest) }), facts: facts('public-free'), now: NOW });
  assert.deepEqual(rerun.facts.rust.deny_configs, []);
  const own = discover({ repoDir: tree(t, { ...files, '.deny.toml': '[bans]\n', '.github/ci-setup.json': JSON.stringify(manifest) }), facts: facts('public-free'), now: NOW });
  assert.deepEqual(own.facts.rust.deny_configs.map((x) => x.path), ['.deny.toml']);
  assert.deepEqual(discover({ repoDir: tree(t, files), facts: facts('public-free'), now: NOW }).facts.rust.deny_configs.map((x) => x.path), ['deny.toml']);
});

test('rust: autotests follows Cargo target discovery, also the 2015 rule for a [[test]] table', (t) => {
  const lib = { 'Cargo.lock': 'version = 4\n', 'src/lib.rs': '', 'tests/x.rs': '' };
  const autotests = (pkg, extra = '') => discover({
    repoDir: tree(t, { ...lib, 'Cargo.toml': `[package]\nname = "x"\nversion = "0.1.0"\n${pkg}${extra}` }), facts: facts('public-free'), now: NOW,
  }).facts.rust.members[0].autotests;
  const test = '\n[[test]]\nname = "x"\npath = "tests/x.rs"\n';
  assert.equal(autotests('edition = "2021"\n', test), true);
  // A run of cargo 1.100.1: with a [[test]] table, a 2015 package (or one without an edition)
  // builds no other tests/*.rs file.
  assert.equal(autotests('edition = "2015"\n', test), false);
  assert.equal(autotests('', test), false);
  assert.equal(autotests('', ''), true);
  assert.equal(autotests('autotests = true\n', test), true);
  assert.equal(autotests('edition = "2021"\nautotests = false\n'), false);
});

test('rust: lib counts only a lib target that cargo test --doc can test', (t) => {
  // Runs of cargo 1.100.1: cargo test --doc exits 101 ("no library targets found") when every
  // lib target has only the crate types cdylib, staticlib or dylib.
  const libOf = (lib, extra = {}) => discover({
    repoDir: tree(t, { 'Cargo.lock': 'version = 4\n', 'Cargo.toml': `[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\n${lib}`, ...extra }),
    facts: facts('public-free'), now: NOW,
  }).facts.rust.members[0].lib;
  const src = { 'src/lib.rs': '' };
  assert.equal(libOf('', src), true);
  assert.equal(libOf('', { 'src/main.rs': '' }), false);
  // A [lib] table names its own path; src/lib.rs need not exist.
  assert.equal(libOf('\n[lib]\npath = "src/core.rs"\n', { 'src/core.rs': '' }), true);
  assert.equal(libOf('autolib = false\n', src), false);
  for (const types of ['["cdylib"]', '["staticlib"]', '["dylib"]', '["dylib", "staticlib"]']) {
    assert.equal(libOf(`\n[lib]\ncrate-type = ${types}\n`, src), false, types);
  }
  assert.equal(libOf('\n[lib]\ncrate_type = ["cdylib"]\n', src), false);
  for (const lib of ['crate-type = ["cdylib", "rlib"]', 'crate-type = ["lib"]', 'crate-type = ["proc-macro"]', 'proc-macro = true', 'doctest = false']) {
    assert.equal(libOf(`\n[lib]\n${lib}\n`, src), true, lib);
  }
  // A workspace with a cdylib member and a plain lib member keeps the doc tests.
  const member = (name, lib) => `[package]\nname = "${name}"\nversion = "0.1.0"\nedition = "2021"\n${lib}`;
  const ws = discover({
    repoDir: tree(t, {
      'Cargo.toml': '[workspace]\nmembers = ["a", "b"]\n', 'Cargo.lock': 'version = 4\n',
      'a/Cargo.toml': member('a', '\n[lib]\ncrate-type = ["cdylib"]\n'), 'a/src/lib.rs': '', 'b/Cargo.toml': member('b', ''), 'b/src/lib.rs': '',
    }),
    facts: facts('public-free'), now: NOW,
  }).facts.rust;
  assert.deepEqual(ws.members.map((m) => [m.name, m.lib]), [['a', false], ['b', true]]);
});

test('rust: the facts behind the needs_review decisions', (t) => {
  const files = {
    'Cargo.toml': '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\nrust-version = "1.70"\n\n[features]\ndefault = []\nextra = []\n\n[[test]]\nname = "custom"\nharness = false\n\n[lints.clippy]\npedantic = "warn"\n',
    'Cargo.lock': 'version = 4\n\n[[package]]\nname = "openssl-sys"\nversion = "0.9.0"\nsource = "registry+https://github.com/rust-lang/crates.io-index"\n\n[[package]]\nname = "x"\nversion = "0.1.0"\n',
    'src/lib.rs': '', 'deny.toml': '[advisories]\nignore = [{ id = "RUSTSEC-2021-0003", reason = "r" }]\n\n[licenses]\nallow = ["MIT"]\n',
    '.config/deny.toml': 'not = [valid\n', '.cargo/audit.toml': '', 'supply-chain/config.toml': '', '.config/nextest.toml': '',
    'clippy.toml': '', 'sub/.rustfmt.toml': '', 'Makefile.toml': '',
  };
  const d = discover({ repoDir: tree(t, files), facts: facts('public-free'), now: NOW });
  assert.equal(d.stop, null, JSON.stringify(d.stop));
  const r = d.facts.rust;
  assert.deepEqual(r.members[0], { path: '.', name: 'x', lib: true, autotests: true, features: true, custom_harness: ['custom'], edition: '2021', rust_version: '1.70' });
  assert.deepEqual(r.lock_sources, { git: [], git_ssh: [], registries: [], sys: ['openssl-sys'] });
  assert.deepEqual(r.deny_configs, [{ path: 'deny.toml', sections: ['advisories', 'licenses'], ignore: 1 }, { path: '.config/deny.toml', sections: [], ignore: 0 }]);
  assert.ok(d.warnings.some((w) => /^cannot read \.config\/deny\.toml: \.config\/deny\.toml:1: toml-lite: /.test(w)), JSON.stringify(d.warnings));
  assert.deepEqual(r.audit_configs, ['.cargo/audit.toml']);
  assert.equal(r.supply_chain, true);
  assert.equal(r.nextest_config, true);
  assert.deepEqual(r.clippy_configs, ['clippy.toml']);
  assert.deepEqual(r.rustfmt_configs, ['sub/.rustfmt.toml']);
  assert.equal(r.makefile_toml, true);
  assert.deepEqual(r.lints, ['[lints] in Cargo.toml']);
  assert.equal(r.floor, '1.70');
});

test('rust: a Cargo.toml that the reader cannot parse stops and names the file', (t) => {
  const d = discover({ repoDir: tree(t, { 'Cargo.toml': '[package\nname = "x"\n', 'Cargo.lock': 'version = 4\n', 'src/main.rs': '' }), facts: facts('public-free'), now: NOW });
  assert.equal(d.stop?.code, 'unsupported');
  assert.match(d.unsupported_reason, /^discover cannot read Cargo\.toml:1: toml-lite: /);
  const noTable = discover({ repoDir: tree(t, { 'Cargo.toml': 'name = "x"\n', 'Cargo.lock': 'version = 4\n', 'src/main.rs': '' }), facts: facts('public-free'), now: NOW });
  assert.match(noTable.unsupported_reason, /needs a root Cargo\.toml with a \[package\] or a \[workspace\] table/);
  // Crates only in subdirectories: no root manifest.
  const nested = discover({ repoDir: tree(t, { 'crates/a/Cargo.toml': '[package]\nname = "a"\n', 'crates/a/src/lib.rs': '' }), facts: facts('public-free'), now: NOW });
  assert.equal(nested.shape, 'rust');
  assert.match(nested.unsupported_reason, /needs a root Cargo\.toml/);
});

test('rust: in a git work tree Cargo.lock must be tracked and not ignored', { skip: !HAS_GIT && 'git not on PATH' }, (t) => {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  const gitIn = (dir, ...args) => {
    const r = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8', timeout: 30000, env });
    assert.equal(r.status, 0, r.stderr);
  };
  const files = { 'Cargo.toml': '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\n', 'Cargo.lock': 'version = 4\n', 'src/main.rs': '' };
  const reasonOf = (extra, add) => {
    const dir = tree(t, { ...files, ...extra });
    gitIn(dir, 'init', '-q');
    for (const f of add) gitIn(dir, 'add', '-f', '--', f);
    const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
    return [d.unsupported_reason, d.facts.rust.lockfile];
  };
  assert.deepEqual(reasonOf({}, ['Cargo.toml', 'Cargo.lock']), [null, { present: true, tracked: true, ignored: false }]);
  const [untracked] = reasonOf({}, ['Cargo.toml']);
  assert.match(untracked, /^Cargo\.lock is not committed\./);
  // A library crate's old cargo new template ignored Cargo.lock.
  const [ignored, lock] = reasonOf({ '.gitignore': '/target\nCargo.lock\n' }, ['Cargo.toml']);
  assert.match(ignored, /^Cargo\.lock is ignored by \.gitignore\. .*Remove the rule, commit Cargo\.lock/);
  assert.deepEqual(lock, { present: true, tracked: false, ignored: true });
  // A tracked Cargo.lock is checked out in CI, also when an ignore rule matches it.
  const [trackedButIgnored, trackedLock] = reasonOf({ '.gitignore': 'Cargo.lock\n' }, ['Cargo.toml', 'Cargo.lock']);
  assert.equal(trackedButIgnored, null);
  assert.deepEqual(trackedLock, { present: true, tracked: true, ignored: true });
});

test('rust: with typescript or python it is polyglot, detected or Declared', (t) => {
  const d = discover({ repoDir: tree(t, { 'Cargo.toml': '[package]\nname = "x"\n', 'Cargo.lock': '', 'package.json': '{}' }), facts: facts('public-free'), now: NOW });
  assert.equal(d.shape, 'polyglot');
  assert.equal(d.stop?.code, 'unsupported');
  assert.match(d.unsupported_reason, /several code stacks \(typescript, rust\)/);
  for (const [lang, named] of [['typescript,rust', 'typescript and rust'], ['python,rust', 'python and rust'], ['rust,python,docs', 'python and rust']]) {
    const e = run('empty-repo', 'no-commits', lang);
    assert.equal(e.stop?.code, 'unsupported', lang);
    assert.equal(e.unsupported_reason, `The Declared stack holds ${named}. This version does not build polyglot CI. Declare one of them.`, lang);
  }
});

test('rust: a Declared stack of rust on an empty repo is a dormant Rust stack', () => {
  const d = run('empty-repo', 'no-commits', 'rust');
  assert.equal(d.shape, 'empty');
  assert.equal(d.supported, true);
  assert.equal(d.stop, null);
  assert.deepEqual(d.declared_stack, ['rust']);
  assert.equal(d.facts.lint, 'clippy');
  assert.equal(d.facts.tests, 'nextest');
  assert.equal(d.facts.rust.root_manifest, null);
  assert.equal(d.facts.rust.lockfile.present, false);
  // Canary case a goes to the root while no Cargo.toml exists.
  assert.equal(rustCaseCrate(d.facts.rust), '.');
});

test('rust: re-runs keep the recorded stack', (t) => {
  const rust = { 'Cargo.toml': '[package]\nname = "x"\nversion = "0.1.0"\nedition = "2021"\n', 'Cargo.lock': 'version = 4\n', 'src/main.rs': '' };
  const withManifest = (files, manifest) => tree(t, { ...files, '.github/ci-setup.json': JSON.stringify(manifest) });
  // A recorded python stack whose code is now Rust stops; --declared rust does not switch it.
  const py = withManifest(rust, { shape: 'python', stack: 'python', declared_stack: [] });
  for (const declared of [[], 'rust']) {
    const d = discover({ repoDir: py, facts: facts('public-free'), declared, now: NOW });
    assert.equal(d.stop?.code, 'unsupported');
    assert.match(d.unsupported_reason, /records the stack python, and the repo now has the shape rust/);
    assert.equal(d.docs_fallback, false);
  }
  // A recorded docs-repo stack is kept, with stack_migration.
  const docs = discover({ repoDir: withManifest(rust, { shape: 'docs-repo', stack: 'docs-repo', declared_stack: ['docs'] }), facts: facts('public-free'), now: NOW });
  assert.equal(docs.shape, 'docs-repo');
  assert.deepEqual(docs.stack_migration, { recorded: 'docs-repo', detected: 'rust' });
  assert.deepEqual(docs.facts.weak_languages, ['rust']);
  // A recorded rust stack whose Rust code is gone stops.
  const gone = discover({ repoDir: withManifest({ 'README.md': '# x\n', 'docs/a.md': '# A\n' }, { shape: 'rust', stack: 'rust', declared_stack: [] }), facts: facts('public-free'), now: NOW });
  assert.equal(gone.stop?.code, 'unsupported');
  assert.match(gone.unsupported_reason, /records the stack rust, and the repo now has the shape docs-repo and no rust code/);
  // A recorded rust stack whose root Cargo.toml moved into a subdirectory stops, with no docs offer.
  const moved = discover({ repoDir: withManifest({ 'crates/a/Cargo.toml': '[package]\nname = "a"\n', 'crates/a/src/lib.rs': '' }, { shape: 'rust', stack: 'rust', declared_stack: [] }), facts: facts('public-free'), now: NOW });
  assert.equal(moved.stop?.code, 'unsupported');
  assert.match(moved.unsupported_reason, /needs a root Cargo\.toml/);
  assert.equal(moved.docs_fallback, false);
});

test('rust: an empty repo with a recorded rust stack ignores another Declared stack', (t) => {
  const yml = `${MANAGED_HEADER}\nname: ci\n`;
  const manifest = { shape: 'empty', stack: 'rust', declared_stack: ['rust'], owned_files: { '.github/workflows/ci.yml': sha256(yml) }, seeded_files: ['mise.toml'] };
  const dir = tree(t, { 'README.md': '', '.github/workflows/ci.yml': yml, '.github/ci-setup.json': JSON.stringify(manifest), 'mise.toml': 'seeded\n' });
  const d = discover({ repoDir: dir, facts: facts('public-free'), declared: ['python'], now: NOW });
  assert.deepEqual(d.declared_stack, ['rust']);
  assert.equal(d.stop, null);
  assert.ok(d.warnings.some((w) => /--declared python is ignored: .*records the stack rust/.test(w)), JSON.stringify(d.warnings));
});

test('declared stack: python on an empty repo is supported; docs is ignored on a python repo', () => {
  const d = run('empty-repo', 'no-commits', 'python');
  assert.equal(d.shape, 'empty');
  assert.equal(d.supported, true);
  assert.equal(d.stop, null);
  assert.deepEqual(d.declared_stack, ['python']);
  assert.equal(d.facts.python_manager, 'uv');
  assert.equal(d.facts.python_lockfile, null);
  const py = run('python-uv', 'public-free', 'docs');
  assert.equal(py.shape, 'python');
  assert.deepEqual(py.declared_stack, []);
  assert.equal(py.stop, null);
  assert.ok(py.warnings.some((w) => /--declared is ignored/.test(w)));
});

test('stop: archived wins over every other stop', () => {
  assert.equal(run('ts-pnpm-app', 'archived').stop.code, 'archived');
  assert.equal(run('existing-ci', 'archived').stop.code, 'archived');
});

test('no-admin is not a stop', () => {
  const d = run('ts-pnpm-app', 'no-admin');
  assert.equal(d.stop, null);
  assert.equal(d.repo.admin, false);
});

// ---------------------------------------------------------------- owned-file hash rule

test('hash rule: map, prefixed map and list manifests all match; missing manifest does not', (t) => {
  const yml = `${MANAGED_HEADER}\nname: ci\n`;
  const h = sha256(yml);
  const manifests = [
    { owned_files: { '.github/workflows/ci.yml': h } },
    { owned_files: { '.github/workflows/ci.yml': `sha256:${h}` } },
    { owned_files: [{ path: '.github/workflows/ci.yml', sha256: h }] },
  ];
  for (const m of manifests) {
    const dir = tree(t, { '.github/workflows/ci.yml': yml, '.github/ci-setup.json': JSON.stringify(m) });
    assert.equal(discover({ repoDir: dir, facts: facts('public-free'), now: NOW }).stop, null, JSON.stringify(m));
  }
  const bare = tree(t, { '.github/workflows/ci.yml': yml });
  assert.equal(discover({ repoDir: bare, facts: facts('public-free'), now: NOW }).stop.code, 'edited-owned-file');
});

test('hash rule: a Dependabot action bump keeps the ownedHash; a hand edit does not', (t) => {
  const yml = `${MANAGED_HEADER}\nname: ci\njobs:\n  a:\n    steps:\n      - uses: actions/checkout@${'0'.repeat(40)} # v5.0.0\n      - run: mise run check\n`;
  const manifest = JSON.stringify({ owned_files: { '.github/workflows/ci.yml': `sha256:${ownedHash(yml)}` } });
  const bumped = yml.replace(`${'0'.repeat(40)} # v5.0.0`, `${'1'.repeat(40)} # v5.1.0`);
  const clean = tree(t, { '.github/workflows/ci.yml': bumped, '.github/ci-setup.json': manifest });
  assert.equal(discover({ repoDir: clean, facts: facts('public-free'), now: NOW }).stop, null);
  const edited = tree(t, { '.github/workflows/ci.yml': bumped.replace('mise run check', 'true'), '.github/ci-setup.json': manifest });
  assert.equal(discover({ repoDir: edited, facts: facts('public-free'), now: NOW }).stop.code, 'edited-owned-file');
});

test('hash rule: seeded files never stop a re-run', (t) => {
  const yml = `${MANAGED_HEADER}\nname: ci\n`;
  const manifest = {
    owned_files: { '.github/workflows/ci.yml': sha256(yml) },
    seeded_files: ['mise.toml', 'AGENTS.md'],
    declared_stack: ['typescript'],
  };
  const dir = tree(t, {
    'README.md': '', '.github/workflows/ci.yml': yml, '.github/ci-setup.json': JSON.stringify(manifest),
    'mise.toml': 'edited\n', 'AGENTS.md': 'edited\n',
  });
  const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
  assert.equal(d.stop, null);
  // Seeded files do not change the shape, and the manifest supplies the Declared stack.
  assert.equal(d.shape, 'empty');
  assert.deepEqual(d.declared_stack, ['typescript']);
  assert.equal(d.needs_question, false);
});

test('re-run: an empty repo with a recorded stack ignores another Declared stack', (t) => {
  const yml = `${MANAGED_HEADER}\nname: ci\n`;
  const manifest = {
    shape: 'empty', stack: 'typescript', declared_stack: ['typescript'],
    owned_files: { '.github/workflows/ci.yml': sha256(yml) }, seeded_files: ['mise.toml'],
  };
  const files = { 'README.md': '', '.github/workflows/ci.yml': yml, '.github/ci-setup.json': JSON.stringify(manifest), 'mise.toml': 'seeded\n' };
  const d = discover({ repoDir: tree(t, files), facts: facts('public-free'), declared: ['python'], now: NOW });
  assert.deepEqual(d.declared_stack, ['typescript']);
  assert.equal(d.recorded_stack, 'typescript');
  assert.ok(d.warnings.some((w) => /--declared python is ignored: .*records the stack typescript/.test(w)), JSON.stringify(d.warnings));
  // The same Declared stack is no conflict and draws no such warning.
  const same = discover({ repoDir: tree(t, files), facts: facts('public-free'), declared: ['typescript'], now: NOW });
  assert.deepEqual(same.declared_stack, ['typescript']);
  assert.ok(!same.warnings.some((w) => /is ignored/.test(w)), JSON.stringify(same.warnings));
});

test('setup lockfiles from an earlier run do not make a declared repo non-empty', (t) => {
  const dir = tree(t, {
    'README.md': '', 'mise.lock': 'lock\n', '.github/workflows/actions.lock': 'lock\n',
    '.github/ci/test-baseline.json': '{}\n',
    // mise lock writes these sidecars for an npm tool; the package.json must not read as a stack.
    '.mise/locks/npm-markdownlint-cli2/0.24.1/package.json': '{"dependencies":{"markdownlint-cli2":"0.24.1"}}\n',
    '.mise/locks/npm-markdownlint-cli2/0.24.1/aube-lock.yaml': "lockfileVersion: '9.0'\n",
  });
  const d = discover({ repoDir: dir, facts: facts('public-free'), declared: ['typescript'], now: NOW });
  assert.equal(d.stop, null, JSON.stringify(d.stop));
  assert.equal(d.shape, 'empty');
  assert.equal(d.supported, true);
  assert.deepEqual(d.declared_stack, ['typescript']);
});

// ---------------------------------------------------------------- layout

test('layout follows visibility', () => {
  assert.equal(run('ts-pnpm-app', 'public-free').layout, 'public-parallel');
  assert.equal(run('ts-pnpm-app', 'private-free').layout, 'private-compact');
  const internal = facts('public-free');
  internal.repo.visibility = 'internal';
  assert.equal(discover({ repoDir: join(REPOS, 'ts-pnpm-app'), facts: internal, now: NOW }).layout, 'private-compact');
});

test('repo carries plan and empty from the facts', () => {
  const d = run('empty-repo', 'no-commits');
  assert.equal(d.repo.empty, true);
  assert.equal(d.repo.plan, 'free');
  assert.equal(d.repo.full_name, 'octo/demo');
});

// ---------------------------------------------------------------- one question, Declared stack

test('one question: an empty repo without --declared needs the question', () => {
  for (const repo of ['empty-readme', 'empty-repo']) {
    const d = run(repo);
    assert.equal(d.needs_question, true, repo);
    assert.deepEqual(d.declared_stack, []);
    assert.equal(d.stop, null);
  }
  assert.equal(run('ts-pnpm-app').needs_question, false);
  assert.equal(run('docs-repo').needs_question, false);
});

test('declared stack: typescript,docs keeps shape empty and supported', () => {
  const d = run('empty-readme', 'public-free', 'typescript,docs');
  assert.equal(d.shape, 'empty');
  assert.equal(d.supported, true);
  assert.equal(d.needs_question, false);
  assert.deepEqual(d.declared_stack, ['typescript', 'docs']);
  assert.equal(d.facts.package_manager, 'pnpm');
});

test('declared stack: two code stacks make the repo unsupported', () => {
  for (const lang of ['typescript,rust', 'typescript,python', 'python,rust']) {
    const d = run('empty-repo', 'no-commits', lang);
    assert.equal(d.supported, false, lang);
    assert.equal(d.stop.code, 'unsupported', lang);
    assert.equal(d.needs_question, false);
  }
});

test('declared stack: ignored with a warning on a non-empty repo', () => {
  const d = run('ts-pnpm-app', 'public-free', 'docs');
  assert.deepEqual(d.declared_stack, []);
  assert.ok(d.warnings.some((w) => /--declared is ignored/.test(w)));
});

const CODE_NO_MANIFEST = { 'tsconfig.json': '{}', 'hooks/a.ts': '', 'tools/x.py': '', 'docs/x.md': '' };

test('declared docs: a repo with code and no supported manifest stops and names the docs option', (t) => {
  const d = discover({ repoDir: tree(t, CODE_NO_MANIFEST), facts: facts('public-free'), now: NOW });
  assert.equal(d.shape, 'typescript');
  assert.equal(d.detected_shape, 'typescript');
  assert.equal(d.supported, false);
  assert.equal(d.stop.code, 'unsupported');
  assert.equal(d.docs_fallback, true);
  assert.match(d.stop.details.join('\n'), /--declared docs/);
});

test('declared docs: builds that repo as docs-repo and reports its code as weak languages', (t) => {
  const d = discover({ repoDir: tree(t, CODE_NO_MANIFEST), facts: facts('public-free'), declared: 'docs', now: NOW });
  assert.equal(d.shape, 'docs-repo');
  assert.equal(d.detected_shape, 'typescript');
  assert.equal(d.supported, true);
  assert.equal(d.stop, null);
  assert.equal(d.docs_fallback, false);
  assert.equal(d.needs_question, false);
  assert.deepEqual(d.declared_stack, ['docs']);
  assert.deepEqual(d.facts.weak_languages, ['python', 'typescript']);
  assert.deepEqual(d.facts.languages, ['markdown']);
  assert.equal(d.facts.package_manager, null);
  assert.ok(d.warnings.some((w) => /No job lints, type-checks or tests the python, typescript code/.test(w)));
  assert.ok(!d.warnings.some((w) => /--declared is ignored/.test(w)));
});

test('declared docs: the manifest of an earlier run keeps the docs-repo stack', (t) => {
  const built = JSON.stringify({ shape: 'docs-repo', stack: 'docs-repo', declared_stack: ['docs'] });
  const dir = tree(t, { ...CODE_NO_MANIFEST, '.github/ci-setup.json': built });
  const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
  assert.equal(d.shape, 'docs-repo');
  assert.equal(d.detected_shape, 'typescript');
  assert.deepEqual(d.declared_stack, ['docs']);
  assert.equal(d.stop, null);
  assert.equal(d.stack_migration, null);
  // A root package.json makes the TypeScript stack supported. The re-run still keeps the
  // recorded stack, because render keeps the docs-repo mise.toml and Classifier config.
  const withPkg = tree(t, { ...CODE_NO_MANIFEST, 'package.json': '{}', '.github/ci-setup.json': built });
  const kept = discover({ repoDir: withPkg, facts: facts('public-free'), now: NOW });
  assert.equal(kept.shape, 'docs-repo');
  assert.equal(kept.stop, null);
  assert.deepEqual(kept.declared_stack, ['docs']);
  assert.deepEqual(kept.stack_migration, { recorded: 'docs-repo', detected: 'typescript' });
  assert.equal(kept.recorded_stack, 'docs-repo');
  assert.ok(kept.warnings.some((w) => /does not switch an existing setup to another stack \(issue 14/.test(w)));
  // Declaring the detected stack does not switch: --declared is ignored, as on every repo that is not empty.
  for (const declared of ['typescript', 'docs']) {
    const ts = discover({ repoDir: withPkg, facts: facts('public-free'), declared, now: NOW });
    assert.equal(ts.shape, 'docs-repo', declared);
    assert.equal(ts.stop, null, declared);
    assert.deepEqual(ts.stack_migration, { recorded: 'docs-repo', detected: 'typescript' }, declared);
    assert.ok(ts.warnings.some((w) => /^--declared is ignored: the repo is not empty \(shape typescript\)/.test(w)), declared);
  }
});

test('declared docs: a python repo set up earlier as docs-repo keeps that stack on a re-run', (t) => {
  for (const shape of ['docs-repo', 'empty']) {
    const manifest = JSON.stringify({ shape, stack: 'docs-repo', declared_stack: ['docs'] });
    const dir = tree(t, { 'pyproject.toml': '[project]\nname = "x"\n', 'uv.lock': 'version = 1\n', 'src/x/__init__.py': '', '.github/ci-setup.json': manifest });
    const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
    assert.equal(d.shape, 'docs-repo', shape);
    assert.equal(d.detected_shape, 'python', shape);
    assert.deepEqual(d.stack_migration, { recorded: 'docs-repo', detected: 'python' }, shape);
    assert.deepEqual(d.facts.weak_languages, ['python'], shape);
    assert.equal(discover({ repoDir: dir, facts: facts('public-free'), declared: 'python', now: NOW }).shape, 'docs-repo', shape);
  }
});

test('re-run: a docs-repo repo that gains only docs and shell files is no migration', (t) => {
  for (const shape of ['empty', 'docs-repo']) {
    const manifest = JSON.stringify({ shape, stack: 'docs-repo', declared_stack: ['docs'] });
    const dir = tree(t, { 'README.md': '# x\n', 'docs/guide.md': '# Guide\n', 'scripts/run.sh': '#!/bin/sh\n', '.github/ci-setup.json': manifest });
    const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
    assert.equal(d.shape, 'docs-repo', shape);
    assert.equal(d.stop, null, shape);
    assert.equal(d.stack_migration, null, shape);
    assert.ok(!d.warnings.some((w) => /stack_migration|now holds/.test(w)), shape);
  }
});

test('re-run: a repo built as docs-repo by detection keeps that stack when it gains python', (t) => {
  const manifest = JSON.stringify({ shape: 'docs-repo', stack: 'docs-repo', declared_stack: [] });
  const dir = tree(t, { 'README.md': '# x\n', 'pyproject.toml': '[project]\nname = "x"\n', 'uv.lock': 'version = 1\n', 'src/x/__init__.py': '', '.github/ci-setup.json': manifest });
  const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
  assert.equal(d.shape, 'docs-repo');
  assert.equal(d.detected_shape, 'python');
  assert.deepEqual(d.stack_migration, { recorded: 'docs-repo', detected: 'python' });
  assert.ok(d.warnings.some((w) => /built as docs-repo, because \.github\/ci-setup\.json records that stack/.test(w)));
  assert.equal(discover({ repoDir: dir, facts: facts('public-free'), declared: 'python', now: NOW }).shape, 'docs-repo');
});

test('re-run: a recorded typescript or python stack whose code is gone stops, and --declared does not switch it', (t) => {
  const py = { 'pyproject.toml': '[project]\nname = "x"\n', 'uv.lock': 'version = 1\n', 'src/x/__init__.py': '' };
  const cases = [
    ['typescript', py, 'python', 'python'],
    ['python', { 'README.md': '# x\n', 'docs/guide.md': '# Guide\n' }, 'docs-repo', 'docs'],
  ];
  for (const [recorded, files, detected, declared] of cases) {
    const manifest = JSON.stringify({ shape: recorded, stack: recorded, declared_stack: [] });
    const dir = tree(t, { ...files, '.github/ci-setup.json': manifest });
    const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
    assert.equal(d.shape, detected, recorded);
    assert.equal(d.supported, false, recorded);
    assert.equal(d.stop?.code, 'unsupported', recorded);
    assert.equal(d.docs_fallback, false, recorded);
    assert.match(d.unsupported_reason, new RegExp(`records the stack ${recorded}`), recorded);
    assert.match(d.unsupported_reason, /does not switch an existing setup to another stack \(issue 14/, recorded);
    assert.doesNotMatch(d.unsupported_reason, /delete|--declared/, recorded);
    // Declaring the detected stack does not switch: the stop stands.
    const sw = discover({ repoDir: dir, facts: facts('public-free'), declared, now: NOW });
    assert.equal(sw.shape, detected, recorded);
    assert.equal(sw.stop?.code, 'unsupported', recorded);
    assert.ok(sw.warnings.some((w) => /^--declared is ignored: the repo is not empty/.test(w)), recorded);
  }
});

test('declared docs: a Declared stack of docs from the empty-repo question does not cover code added later', (t) => {
  const manifest = JSON.stringify({ shape: 'empty', stack: 'docs-repo', declared_stack: ['docs'] });
  const dir = tree(t, { 'tools/gen.py': '', 'notes.md': '', '.github/ci-setup.json': manifest });
  const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
  assert.equal(d.shape, 'python');
  assert.equal(d.stop.code, 'unsupported');
  assert.equal(d.docs_fallback, true);
  assert.deepEqual(d.declared_stack, []);
  // The owner can still choose it.
  assert.equal(discover({ repoDir: dir, facts: facts('public-free'), declared: 'docs', now: NOW }).shape, 'docs-repo');
});

test('declared docs: applies to a rust repo that stops, and no other value does', () => {
  const d = run('rust-no-lock', 'public-free', 'docs');
  assert.equal(d.shape, 'docs-repo');
  assert.equal(d.detected_shape, 'rust');
  assert.deepEqual(d.facts.weak_languages, ['rust']);
  for (const declared of ['typescript', 'typescript,docs']) {
    const kept = run('rust-no-lock', 'public-free', declared);
    assert.equal(kept.shape, 'rust');
    assert.equal(kept.stop.code, 'unsupported');
    assert.equal(kept.docs_fallback, true);
    assert.deepEqual(kept.declared_stack, []);
    assert.ok(kept.warnings.some((w) => /only --declared docs applies/.test(w)));
  }
});

test('declared docs: never replaces a supported stack or an earlier stop rule', (t) => {
  const ts = run('ts-pnpm-app', 'public-free', 'docs');
  assert.equal(ts.shape, 'typescript');
  assert.equal(ts.docs_fallback, false);
  const dir = tree(t, { ...CODE_NO_MANIFEST, '.github/workflows/deploy.yml': 'name: deploy\n' });
  const d = discover({ repoDir: dir, facts: facts('public-free'), declared: 'docs', now: NOW });
  assert.equal(d.stop.code, 'existing-ci');
  // Without the flag, the stop that --declared docs cannot clear does not offer it.
  const plain = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
  assert.equal(plain.stop.code, 'existing-ci');
  assert.equal(plain.docs_fallback, false);
});

test('declared docs: not offered and not applied after an earlier run built another stack', (t) => {
  const manifest = JSON.stringify({ stack: 'typescript', declared_stack: [] });
  const dir = tree(t, { ...CODE_NO_MANIFEST, '.github/ci-setup.json': manifest });
  for (const declared of [[], 'docs']) {
    const d = discover({ repoDir: dir, facts: facts('public-free'), declared, now: NOW });
    assert.equal(d.shape, 'typescript');
    assert.equal(d.stop.code, 'unsupported');
    assert.equal(d.docs_fallback, false);
    assert.deepEqual(d.stop.details, []);
  }
});

test('declared docs: a repo with files of no known stack reports no language names', (t) => {
  const dir = tree(t, { 'go.mod': 'module x\n', 'main.go': '' });
  const d = discover({ repoDir: dir, facts: facts('public-free'), declared: 'docs', now: NOW });
  assert.equal(d.shape, 'docs-repo');
  assert.equal(d.detected_shape, 'other');
  assert.deepEqual(d.facts.weak_languages, []);
  assert.ok(d.warnings.some((w) => /tests the files outside the docs checks/.test(w)));
});

test('declared stack: unknown values are a usage error', () => {
  assert.throws(() => parseDeclared('typescript,cobol'), (e) => e.usage === true);
  assert.deepEqual(parseDeclared(' TypeScript , docs,docs'), ['typescript', 'docs']);
  assert.deepEqual(parseDeclared(undefined), []);
});

// ---------------------------------------------------------------- Agent account

test('agent account: zero, one and two candidates', () => {
  const zero = run('ts-pnpm-app', 'public-free').agent_account;
  assert.deepEqual(zero, { login: null, candidates: [], pending: [] });

  const one = run('ts-pnpm-app', 'with-agent').agent_account;
  assert.equal(one.login, 'octo-agent');
  assert.deepEqual(one.candidates, ['octo-agent']);

  const two = facts('with-agent');
  two.collaborators.push({ login: 'bot-b', permission: 'write' }, { login: 'OCTO', permission: 'write' }, { login: 'maint', permission: 'maintain' });
  const d = discover({ repoDir: join(REPOS, 'ts-pnpm-app'), facts: two, now: NOW }).agent_account;
  assert.equal(d.login, null);
  assert.deepEqual(d.candidates, ['bot-b', 'octo-agent']);
});

test('agent account: pending invitations are listed but are not candidates', () => {
  const f = facts('public-free');
  f.invitations = [{ login: 'new-agent', permission: 'write' }];
  const a = discover({ repoDir: join(REPOS, 'ts-pnpm-app'), facts: f, now: NOW }).agent_account;
  assert.deepEqual(a.candidates, []);
  assert.deepEqual(a.pending, [{ login: 'new-agent', permission: 'write' }]);
});

// ---------------------------------------------------------------- truncated scan

function gitInit(dir) {
  const r = spawnSync('git', ['-C', dir, 'init', '-q'], {
    encoding: 'utf8', timeout: 30000, env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  assert.equal(r.status, 0, r.stderr);
}

// Sorted, the docs/ files come before package.json and src/: a capped list holds docs only.
function docsFirstTsRepo(t, docs = 10) {
  const files = { 'package.json': '{"name":"x","devDependencies":{"typescript":"5.9.3"}}', 'src/index.ts': 'export {};\n', 'tsconfig.json': '{}' };
  for (let i = 0; i < docs; i += 1) files[`docs/a${String(i).padStart(5, '0')}.md`] = '';
  return tree(t, files);
}

test('a truncated git file list stops with scan-truncated, not a docs-repo', { skip: !HAS_GIT && 'git not on PATH' }, (t) => {
  const dir = docsFirstTsRepo(t);
  gitInit(dir);
  const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW, scan: { maxGitFiles: 5 } });
  assert.equal(d.stop?.code, 'scan-truncated');
  assert.match(d.stop.message, /more files than the scan reads \(5 from the git file list/);
  assert.notEqual(d.shape, 'docs-repo');
  assert.equal(d.shape, 'unknown');
  assert.equal(d.supported, false);
  assert.equal(d.needs_question, false);
  // Under the cap the same repo is a TypeScript repo with no stop.
  const full = discover({ repoDir: dir, facts: facts('public-free'), now: NOW });
  assert.equal(full.stop, null);
  assert.equal(full.shape, 'typescript');
  assert.equal(full.supported, true);
});

test('the walk fallback stops at MAX_FILES (20000) with scan-truncated', (t) => {
  const dir = docsFirstTsRepo(t, 20001);
  const d = discover({ repoDir: dir, facts: facts('public-free'), now: NOW, scan: { git: false } });
  assert.equal(d.stop?.code, 'scan-truncated');
  assert.match(d.stop.message, /\(20000 from the file-system walk\)/);
  assert.equal(d.supported, false);
  const small = discover({ repoDir: dir, facts: facts('public-free'), now: NOW, scan: { git: false, maxFiles: 5 } });
  assert.equal(small.stop?.code, 'scan-truncated');
  // The CLI exits 3 on this stop, like on the other stops.
  const r = cli(['--repo-dir', dir, '--facts', join(FACTS, 'public-free.json'), '--json']);
  assert.equal(r.status, 3, r.stderr);
  assert.equal(JSON.parse(r.stdout).stop.code, 'scan-truncated');
  assert.match(r.stderr, /scan-truncated/);
});

// ---------------------------------------------------------------- collectFacts

const included = (status, body) => ({ status: status < 400 ? 0 : 1, stdout: `HTTP/2.0 ${status} X\ncontent-type: application/json\n\n${JSON.stringify(body)}`, stderr: '' });
const pages = (...p) => ({ status: 0, stdout: JSON.stringify(p), stderr: '' });

function fakeGh(routes) {
  const calls = [];
  const run = (args) => {
    const path = args[3];
    calls.push(path);
    const route = routes[path];
    if (!route) throw new Error(`unexpected gh call: ${args.join(' ')}`);
    return typeof route === 'function' ? route(args) : route;
  };
  return { gh: makeGh({ run }), calls };
}

const repoBody = (over = {}) => ({
  name: 'demo', full_name: 'octo/demo', visibility: 'public', private: false, default_branch: 'main',
  owner: { login: 'octo', type: 'User' }, permissions: { admin: true }, fork: false, archived: false, ...over,
});

function routes(over = {}) {
  return {
    '/repos/octo/demo': included(200, repoBody()),
    '/user': included(200, { login: 'octo', plan: { name: 'free' } }),
    '/repos/octo/demo/commits?per_page=1': included(200, [{ sha: 'a' }]),
    '/repos/octo/demo/collaborators?per_page=100': pages(
      [{ login: 'octo', role_name: 'admin' }],
      [{ login: 'octo-agent', permissions: { admin: false, maintain: false, push: true, triage: true, pull: true } }],
    ),
    '/repos/octo/demo/invitations?per_page=100': pages([{ invitee: { login: 'later' }, permissions: 'write' }]),
    '/repos/octo/demo/rulesets?per_page=100': pages([{ id: 5, name: 'main', target: 'branch', enforcement: 'disabled', extra: 1 }]),
    ...over,
  };
}

test('collectFacts reads repo, plan, commits, collaborators, invitations and rulesets', () => {
  const { gh } = fakeGh(routes());
  const f = collectFacts({ gh, repo: 'octo/demo' });
  assert.deepEqual(f.repo, {
    owner: 'octo', name: 'demo', full_name: 'octo/demo', visibility: 'public', owner_type: 'User',
    default_branch: 'main', admin: true, fork: false, archived: false,
  });
  assert.equal(f.schema, 1);
  assert.equal(f.plan, 'free');
  assert.equal(f.empty, false);
  assert.deepEqual(f.collaborators, [{ login: 'octo', permission: 'admin' }, { login: 'octo-agent', permission: 'write' }]);
  assert.deepEqual(f.invitations, [{ login: 'later', permission: 'write' }]);
  assert.deepEqual(f.rulesets, [{ id: 5, name: 'main', target: 'branch', enforcement: 'disabled' }]);
  assert.equal(f.warnings, undefined);
});

test('collectFacts: plan is unknown when the token user is not the owner', () => {
  const { gh } = fakeGh(routes({ '/user': included(200, { login: 'someone', plan: { name: 'pro' } }) }));
  assert.equal(collectFacts({ gh, repo: 'octo/demo' }).plan, 'unknown');
  const { gh: gh2 } = fakeGh(routes({ '/user': included(200, { login: 'Octo', plan: { name: 'Pro' } }) }));
  assert.equal(collectFacts({ gh: gh2, repo: 'octo/demo' }).plan, 'pro');
});

const orgRoutes = (orgResponse) => routes({
  '/repos/octo/demo': included(200, repoBody({ visibility: 'private', private: true, owner: { login: 'octo', type: 'Organization' } })),
  '/user': included(200, { login: 'someone', plan: { name: 'free' } }),
  '/orgs/octo': orgResponse,
});

test('collectFacts: an organization repo reads the plan from /orgs/{org}', () => {
  const { gh, calls } = fakeGh(orgRoutes(included(200, { login: 'octo', plan: { name: 'Team' } })));
  const f = collectFacts({ gh, repo: 'octo/demo' });
  assert.equal(f.repo.owner_type, 'Organization');
  assert.equal(f.plan, 'team');
  assert.ok(calls.includes('/orgs/octo'));
  assert.ok(!calls.includes('/user'), 'the token user is not the organization');
  assert.equal(f.warnings, undefined);
});

test('collectFacts: a 403 or 404 on /orgs/{org}, or no plan object, gives plan unknown and a warning', () => {
  for (const [response, pattern] of [
    [included(403, { message: 'Forbidden' }), /GET \/orgs\/octo returned 403/],
    [included(404, { message: 'Not Found' }), /GET \/orgs\/octo returned 404/],
    [included(200, { login: 'octo' }), /returned no plan/],
  ]) {
    const f = collectFacts({ gh: fakeGh(orgRoutes(response)).gh, repo: 'octo/demo' });
    assert.equal(f.plan, 'unknown');
    assert.equal(f.warnings.length, 1);
    assert.match(f.warnings[0], pattern);
    assert.match(f.warnings[0], /--plan-name/);
  }
});

test('collectFacts: a 409 on commits means an empty repo', () => {
  const { gh } = fakeGh(routes({ '/repos/octo/demo/commits?per_page=1': included(409, { message: 'Git Repository is empty.' }) }));
  assert.equal(collectFacts({ gh, repo: 'octo/demo' }).empty, true);
});

test('collectFacts: without admin it skips invitations and records list failures as warnings', () => {
  const { gh, calls } = fakeGh(routes({
    '/repos/octo/demo': included(200, repoBody({ permissions: { admin: false }, visibility: undefined, private: true })),
    '/repos/octo/demo/collaborators?per_page=100': { status: 1, stdout: '', stderr: 'HTTP 403: Must have push access' },
  }));
  const f = collectFacts({ gh, repo: 'octo/demo' });
  assert.equal(f.repo.admin, false);
  assert.equal(f.repo.visibility, 'private');
  assert.deepEqual(f.collaborators, []);
  assert.deepEqual(f.invitations, []);
  assert.ok(!calls.includes('/repos/octo/demo/invitations?per_page=100'));
  assert.equal(f.warnings.length, 1);
});

test('collectFacts: a repo 404 throws', () => {
  const { gh } = fakeGh(routes({ '/repos/octo/demo': included(404, { message: 'Not Found' }) }));
  assert.throws(() => collectFacts({ gh, repo: 'octo/demo' }), /404/);
  assert.throws(() => collectFacts({ gh, repo: 'nope' }), /owner\/name/);
});

// ---------------------------------------------------------------- CLI

function cli(args, env = {}) {
  return spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8', env: { ...process.env, ...env } });
}

test('CLI: offline run writes discovery.json and exits 0, creating the output directory', (t) => {
  const out = join(tempDir(t), '.ci-setup', 'run', 'd.json');
  const r = cli(['--repo-dir', join(REPOS, 'ts-pnpm-app'), '--facts', join(FACTS, 'public-free.json'), '--now', NOW, '--out', out]);
  assert.equal(r.status, 0, r.stderr);
  const d = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(d.shape, 'typescript');
  assert.equal(d.discovered_at, NOW);
});

test('CLI: a stop exits 3 and still writes the output', (t) => {
  const out = join(tempDir(t), 'd.json');
  const r = cli(['--repo-dir', join(REPOS, 'existing-ci'), '--facts', join(FACTS, 'public-free.json'), '--out', out]);
  assert.equal(r.status, 3);
  assert.equal(JSON.parse(readFileSync(out, 'utf8')).stop.code, 'existing-ci');
  assert.match(r.stderr, /existing-ci/);
});

test('CLI: --json prints to stdout; bad usage exits 2', () => {
  const r = cli(['--repo-dir', join(REPOS, 'empty-readme'), '--facts', join(FACTS, 'public-free.json'), '--declared', 'docs', '--json']);
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout).declared_stack, ['docs']);
  assert.equal(cli(['--repo-dir', '.']).status, 2);
  assert.equal(cli(['--facts', 'x', '--online', '--repo', 'o/r', '--json']).status, 2);
  assert.equal(cli(['--facts', 'x', '--json', '--declared', 'cobol']).status, 2);
  assert.equal(cli(['--bogus']).status, 2);
  assert.equal(cli(['--help']).status, 0);
});

test('CLI: --online reads facts through CI_SETUP_GH and writes --facts-out', (t) => {
  const dir = tempDir(t);
  const responses = {};
  for (const [path, r] of Object.entries(routes())) responses[path] = r;
  const fake = join(dir, 'gh');
  writeFileSync(fake, `#!/usr/bin/env node
const responses = ${JSON.stringify(responses)};
const r = responses[process.argv[5]];
if (!r) { process.stderr.write('no route ' + process.argv[5]); process.exit(1); }
process.stdout.write(r.stdout); process.stderr.write(r.stderr); process.exit(r.status);
`);
  chmodSync(fake, 0o755);
  cpSync(fixtureRepo('docs-repo'), join(dir, 'repo'), { recursive: true });
  const factsOut = join(dir, '.ci-setup', 'facts.json');
  const r = cli(['--repo-dir', join(dir, 'repo'), '--online', '--repo', 'octo/demo', '--facts-out', factsOut, '--json'], { CI_SETUP_GH: fake });
  assert.equal(r.status, 0, r.stderr);
  const d = JSON.parse(r.stdout);
  assert.equal(d.shape, 'docs-repo');
  assert.equal(d.agent_account.login, 'octo-agent');
  assert.equal(JSON.parse(readFileSync(factsOut, 'utf8')).plan, 'free');
});
