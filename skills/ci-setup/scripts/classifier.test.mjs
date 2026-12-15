// Tests for the Classifier (assets/ci/classify.mjs), its per-shape configs and fixtures,
// and the skill lint (assets/ci/lint-skills.mjs).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FLAGS, GATE_MAP, PROTECTED_PATHS } from './lib/constants.mjs';
import {
  FLAGS as CLASSIFY_FLAGS, classifyPaths, codeownersMatcher, escapeData, escapeProperty,
  globMatch, globToRegExp, languageWarnings, protectedNotices, runFixtures, splitPaths,
  validateConfig, workflowCommand,
} from '../assets/ci/classify.mjs';
import { lintSkill, main as lintMain, parseFrontmatter } from '../assets/ci/lint-skills.mjs';
import { adaptClassifierConfig, protectedPaths } from './lib/render-files.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const ASSETS = join(HERE, '..', 'assets', 'ci');
const CLASSIFY = join(ASSETS, 'classify.mjs');
const SHAPES = ['typescript', 'docs-repo', 'python', 'rust'];
const cfgPath = (shape) => join(ASSETS, 'config', shape, 'classify.json');
const fixPath = (shape) => join(ASSETS, 'config', shape, 'classify.fixtures.json');
const readJson = (p) => JSON.parse(readFileSync(p, 'utf8'));

function tempDir(t) {
  const d = mkdtempSync(join(tmpdir(), 'classifier-test-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid',
  GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid',
};
function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}
function write(root, rel, text = 'x\n') {
  mkdirSync(dirname(join(root, rel)), { recursive: true });
  writeFileSync(join(root, rel), text);
}
function runClassify(args, { cwd, input, env } = {}) {
  return spawnSync(process.execPath, [CLASSIFY, ...args], {
    cwd, input: input ?? '', encoding: 'utf8', env: { ...GIT_ENV, GITHUB_STEP_SUMMARY: '', ...env },
  });
}
function initRepo(t, files) {
  const root = tempDir(t);
  git(root, 'init', '-q', '-b', 'main');
  for (const f of files) write(root, f);
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'base');
  return root;
}

// ---------- glob matcher ----------

test('glob: ** matches zero or more directories and is anchored', () => {
  assert.ok(globMatch('**/*.ts', 'a.ts'));
  assert.ok(globMatch('**/*.ts', 'a/b/c.ts'));
  assert.ok(globMatch('src/**', 'src/a/b.ts'));
  assert.ok(!globMatch('src/**', 'lib/src/a.ts'));
  assert.ok(globMatch('a/**/z', 'a/z'));
  assert.ok(globMatch('a/**/z', 'a/b/c/z'));
  assert.ok(!globMatch('package.json', 'sub/package.json'));
  assert.ok(!globMatch('src/*.ts', 'src/a/b.ts'));
});

test('glob: *, ?, braces, dotfiles, case and literal characters', () => {
  assert.ok(globMatch('tsconfig*.json', 'tsconfig.build.json'));
  assert.ok(globMatch('?.md', 'a.md'));
  assert.ok(!globMatch('?.md', 'ab.md'));
  assert.ok(globMatch('**/*.{ts,tsx}', 'x/y.tsx'));
  assert.ok(globMatch('{src,lib/{a,b}}/**', 'lib/b/c.js'));
  assert.ok(globMatch('**/*.ts', '.hidden/.x.ts'), 'dotfiles match');
  assert.ok(!globMatch('README.md', 'readme.md'), 'case-sensitive');
  assert.ok(globMatch('a+b(c)[d].md', 'a+b(c)[d].md'), 'regex characters are literal');
  assert.ok(!globMatch('a.md', 'aXmd'));
  assert.ok(globMatch('**/*.md', 'x\ny.md'), 'a newline in a name does not escape the anchor');
  assert.ok(!globMatch('*.md', 'evil\n/x.md'));
  assert.throws(() => globToRegExp('{a,b'), /unbalanced/);
  assert.throws(() => globToRegExp('a}'), /unbalanced/);
  assert.throws(() => globToRegExp(''), /invalid glob/);
});

test('codeowners patterns: anchored dirs, files at any depth, globs', () => {
  assert.ok(codeownersMatcher('/.github/')('.github/workflows/ci.yml'));
  assert.ok(!codeownersMatcher('/.github/')('docs/.github/x'));
  assert.ok(codeownersMatcher('/AGENTS.md')('AGENTS.md'));
  assert.ok(!codeownersMatcher('/AGENTS.md')('sub/AGENTS.md'));
  assert.ok(codeownersMatcher('biome.json*')('packages/a/biome.jsonc'));
  assert.ok(codeownersMatcher('tsconfig*.json')('tsconfig.json'));
  assert.ok(!codeownersMatcher('/mise.toml')('src/mise.toml.bak'));
});

test('splitPaths reads NUL-separated input when it holds a NUL, else lines', () => {
  assert.deepEqual(splitPaths('a\0b\nc\0'), ['a', 'b\nc']);
  assert.deepEqual(splitPaths('a\nb\n'), ['a', 'b']);
  assert.deepEqual(splitPaths(''), []);
});

// ---------- escaping ----------

test('escapeData and escapeProperty encode workflow-command control characters', () => {
  assert.equal(escapeData('a%b\r\nc'), 'a%25b%0D%0Ac');
  assert.equal(escapeProperty('a:b,c%\n'), 'a%3Ab%2Cc%25%0A');
  assert.equal(workflowCommand('notice', { title: 't:x' }, 'm\n::error::x'), '::notice title=t%3Ax::m%0A::error::x');
});

test('hostile file names cannot inject workflow commands', () => {
  const hostile = ['AGENTS.md\n::error::pwned', '.github/a\r::error::b', '.github/%0A::error::c', '.github/x,y:z'];
  const lines = protectedNotices(hostile, PROTECTED_PATHS);
  assert.equal(lines.length, 3, 'AGENTS.md\\n... is not AGENTS.md; the three .github paths match');
  for (const l of lines) {
    assert.ok(!/[\r\n]/.test(l), `no raw CR or LF: ${JSON.stringify(l)}`);
    assert.ok(l.startsWith('::notice title=ci-setup::protected path changed: '));
  }
  assert.ok(lines.some((l) => l.includes('%250A::error::c')), 'a literal %0A is re-escaped');
  const config = readJson(cfgPath('typescript'));
  const evil = { ...config, warn_languages: { 'x\n::error::y': ['**/*.py'] } };
  const w = languageWarnings(['a.py'], evil);
  assert.equal(w.length, 1);
  assert.ok(!/[\r\n]/.test(w[0].line));
});

test('CLI --protected: hostile names on NUL-separated stdin print escaped notices only', (t) => {
  const dir = tempDir(t);
  const manifest = join(dir, 'ci-setup.json');
  writeFileSync(manifest, JSON.stringify({ protected_paths: PROTECTED_PATHS }));
  const input = ['AGENTS.md', '.github/x\n::error file=a::pwned', 'src/a.ts'].join('\0');
  const r = runClassify(['--config', cfgPath('typescript'), '--protected', '--manifest', manifest], { cwd: dir, input });
  assert.equal(r.status, 0, r.stderr);
  const lines = r.stdout.split('\n').filter(Boolean);
  assert.deepEqual(lines, [
    '::notice title=ci-setup::protected path changed: AGENTS.md',
    '::notice title=ci-setup::protected path changed: .github/x%0A::error file=a::pwned',
  ]);
  assert.ok(!/^::error/m.test(r.stdout) && !/^::error/m.test(r.stderr));
});

// ---------- configs ----------

for (const shape of SHAPES) {
  test(`config ${shape}: keys, flags and gate map match constants`, () => {
    const c = readJson(cfgPath(shape));
    for (const k of ['flags', 'always_all', 'requires', 'ignore', 'warn_languages', 'gate']) assert.ok(k in c, `missing ${k}`);
    for (const f of Object.keys(c.flags)) assert.ok(FLAGS.includes(f), f);
    assert.deepEqual(c.gate, GATE_MAP[shape]);
    for (const f of Object.keys(c.gate)) if (f !== 'always') assert.ok(f in c.flags, `gate flag ${f} has patterns`);
    for (const p of ['.github/**', 'mise.toml', 'mise.lock']) assert.ok(c.always_all.includes(p), p);
  });

  test(`fixtures ${shape}: every row passes`, () => {
    const results = runFixtures(readJson(cfgPath(shape)), readJson(fixPath(shape)));
    const failed = results.filter((r) => !r.ok);
    assert.deepEqual(failed, []);
    // The fixtures list paths of PROTECTED_PATHS in its order: every path that the shape's
    // manifest protects, and no anchored path that only another stack gets.
    const listed = readJson(fixPath(shape)).protected_paths;
    assert.deepEqual(listed, PROTECTED_PATHS.filter((p) => listed.includes(p)));
    const own = protectedPaths(shape);
    for (const p of own) assert.ok(listed.includes(p), `${p} is protected but not in the fixtures`);
    for (const p of PROTECTED_PATHS.filter((x) => x.startsWith('/') && !own.includes(x))) {
      assert.ok(!listed.includes(p), `${p} is protected only in another stack`);
    }
  });

  test(`fixtures ${shape}: every config file that a CI tool reads is a protected path`, () => {
    // mise merges these over mise.toml or reads tasks and tools from them; gitleaks reads its
    // config and ignore file; Biome reads .gitignore (vcs.useIgnoreFile).
    const toolConfigs = [
      'mise.toml', 'mise.lock', 'mise.local.toml', 'mise.ci.toml', 'mise.local.lock', '.mise.toml',
      '.mise.local.toml', '.mise/config.toml', 'mise/config.toml', '.config/mise.toml',
      '.config/mise.local.toml', '.config/mise/config.toml', '.config/mise/conf.d/x.toml',
      'mise-tasks/test', '.mise-tasks/lint', '.mise/tasks/test', '.tool-versions',
      '.gitleaks.toml', '.gitleaksignore', '.gitignore',
    ];
    const paths = readJson(fixPath(shape)).protected_paths;
    for (const file of toolConfigs) {
      assert.ok(paths.some((p) => codeownersMatcher(p)(file)), `${file} is not protected`);
    }
    assert.ok(!paths.some((p) => codeownersMatcher(p)('src/mise.local.toml')), 'patterns stay anchored at the root');
  });

  test(`fixtures ${shape}: CLI --test exits 0`, () => {
    const r = runClassify(['--config', cfgPath(shape), '--test']);
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(r.stdout).failed, 0);
  });
}

test('python stack: each config that ruff, mypy, pytest, pyright, pyrefly or ty reads before pyproject.toml is protected', () => {
  const paths = protectedPaths('python');
  // setup.cfg ([mypy], [tool:pytest]) and tox.ini ([pytest]) hold mypy and pytest settings.
  const configs = ['ruff.toml', '.ruff.toml', 'src/pkg/ruff.toml', 'mypy.ini', '.mypy.ini', 'pytest.toml', '.pytest.toml',
    'pytest.ini', '.pytest.ini', 'pyrightconfig.json', 'pyrefly.toml', 'ty.toml', 'setup.cfg', 'tox.ini',
    '.markdownlint-cli2.yaml', 'mise.toml'];
  for (const file of configs) assert.ok(paths.some((p) => codeownersMatcher(p)(file)), `${file} is not protected`);
  // Dependency manifests and lockfiles stay unprotected (security.md), and so do other stacks' configs.
  for (const file of ['pyproject.toml', 'uv.lock', 'biome.json', 'tsconfig.json', '.shellcheckrc']) {
    assert.ok(!paths.some((p) => codeownersMatcher(p)(file)), `${file} is protected`);
  }
  for (const stack of ['typescript', 'docs-repo']) {
    for (const file of ['setup.cfg', 'tox.ini']) assert.ok(!protectedPaths(stack).some((p) => codeownersMatcher(p)(file)), `${stack}: ${file}`);
  }
});

test('rust stack: each config that cargo, rustup, clippy, rustfmt or cargo-deny reads is protected; other stacks do not get the anchored Rust paths', () => {
  const paths = protectedPaths('rust');
  const configs = ['clippy.toml', '.clippy.toml', 'crates/a/.clippy.toml', 'rustfmt.toml', 'crates/a/.rustfmt.toml', 'deny.toml',
    '.deny.toml', '.cargo/deny.toml', '.cargo/config', '.cargo/config.toml', '.cargo/audit.toml', '.config/deny.toml',
    'rust-toolchain', 'rust-toolchain.toml', '.markdownlint-cli2.yaml', 'mise.toml'];
  for (const file of configs) assert.ok(paths.some((p) => codeownersMatcher(p)(file)), `${file} is not protected`);
  // Dependency manifests and lockfiles stay unprotected (security.md), and so do other stacks' configs.
  for (const file of ['Cargo.toml', 'Cargo.lock', 'crates/a/Cargo.toml', 'ruff.toml', 'biome.json', '.shellcheckrc']) {
    assert.ok(!paths.some((p) => codeownersMatcher(p)(file)), `${file} is protected`);
  }
  for (const stack of ['typescript', 'docs-repo', 'python']) {
    for (const file of ['.cargo/config.toml', 'rust-toolchain', '.config/deny.toml', '.clippy.toml']) {
      assert.ok(!protectedPaths(stack).some((p) => codeownersMatcher(p)(file)), `${stack}: ${file}`);
    }
    assert.ok(protectedPaths(stack).includes('/.github/'), stack);
  }
});

test('npm config: package-lock.json drives deps, and the adapted fixtures pass', () => {
  const cfgText = readFileSync(cfgPath('typescript'), 'utf8');
  const cfg = JSON.parse(adaptClassifierConfig(cfgText, 'npm'));
  assert.equal(adaptClassifierConfig(cfgText, 'pnpm'), cfgText);
  assert.doesNotMatch(JSON.stringify(cfg), /pnpm/);
  assert.ok(cfg.flags.deps.includes('package-lock.json'));
  assert.ok(cfg.always_all.includes('package-lock.json'));
  assert.deepEqual(cfg.requires.deps, ['package-lock.json']);
  const tracked = ['package.json', 'package-lock.json', 'src/index.ts'];
  assert.equal(classifyPaths([], cfg, tracked, { all: true }).flags.deps, true);
  assert.equal(classifyPaths(['package-lock.json'], cfg, tracked).flags.deps, true);
  const fixtures = JSON.parse(adaptClassifierConfig(readFileSync(fixPath('typescript'), 'utf8'), 'npm'));
  assert.deepEqual(runFixtures(cfg, fixtures).filter((r) => !r.ok), []);
});

test('classify FLAGS equals constants FLAGS', () => {
  assert.deepEqual(CLASSIFY_FLAGS, FLAGS);
});

test('fixtures cover the required rows', () => {
  const ids = (shape) => new Set(readJson(fixPath(shape)).rows.map((r) => r.id));
  const common = ['empty-diff', 'docs-only', 'workflow-only', 'lockfile-only', 'mixed', 'rename', 'deep-path',
    'dotfile', 'unknown-path', 'declared-no-files', 'drift-acknowledged', 'protected-agents-md',
    'protected-biome', 'base-push', 'base-pr', 'ignored-test-output'];
  for (const shape of SHAPES) for (const id of common) assert.ok(ids(shape).has(id), `${shape}: ${id}`);
  for (const [shape, id] of [['typescript', 'removed-package-json'], ['typescript', 'dormant-on-base'],
    ['python', 'removed-pyproject'], ['python', 'dormant-on-base'], ['typescript', 'drift-cargo'],
    ['docs-repo', 'drift-cargo'], ['python', 'drift-cargo'], ['rust', 'drift-python'], ['rust', 'removed-cargo-toml'],
    ['rust', 'removed-lockfile'], ['rust', 'dormant-on-base'], ['rust', 'target-artefact'],
    ['rust', 'protected-rust-configs'], ['rust', 'member-test-markdown'], ['rust', 'member-src-markdown'],
    ['rust', 'member-bench-example-data']]) assert.ok(ids(shape).has(id), `${shape}: ${id}`);
  for (const id of ['2.6-readme', '2.6-src', '2.6-workflow', '2.6-lockfile', '2.6-integration', '2.6-e2e',
    '2.6-draft-src', '2.6-empty-declared', '2.6-python-appears', 'e2e-app-router', 'e2e-ui-assets',
    'e2e-public-only']) assert.ok(ids('typescript').has(id), id);
});

test('typescript config: the e2e set covers UI paths beyond src/ (section 4.1)', () => {
  const config = readJson(cfgPath('typescript'));
  const tracked = readJson(fixPath('typescript')).tracked;
  for (const p of ['app/page.tsx', 'pages/index.tsx', 'components/Button.tsx', 'lib/util.ts', 'public/logo.png',
    'index.html', 'package.json', 'next.config.mjs', 'vite.config.ts', 'astro.config.mjs', 'tailwind.config.js']) {
    assert.equal(classifyPaths([p], config, tracked).flags.e2e, true, p);
  }
  for (const p of ['tests/integration/db.test.ts', 'config/.eslintrc.cjs', 'README.md']) {
    assert.equal(classifyPaths([p], config, tracked).flags.e2e, false, p);
  }
});

test('ignore: generated test and coverage output sets no flag in every shape', () => {
  for (const shape of SHAPES) {
    const config = readJson(cfgPath(shape));
    for (const g of ['test-results/**', 'playwright-report/**', 'coverage/**']) assert.ok(config.ignore.includes(g), `${shape}: ${g}`);
    const { flags, reason } = classifyPaths(['test-results/run/trace.zip', 'coverage/lcov.info'], config, readJson(fixPath(shape)).tracked);
    assert.equal(reason, null, shape);
    assert.ok(Object.values(flags).every((v) => v === false), shape);
  }
});

// test-baseline counts the JUnit reports under reports/. A change that commits a file there
// must not skip the test job: the path is unknown, so the Classifier fails open, test-baseline
// runs, and it fails on the tracked file.
test('a committed file under reports/ fails open in every shape', () => {
  for (const shape of SHAPES) {
    const config = readJson(cfgPath(shape));
    assert.ok(!config.ignore.some((g) => g.startsWith('reports')), shape);
    const { flags, reason } = classifyPaths(['reports/junit-unit.xml'], config, readJson(fixPath(shape)).tracked);
    assert.equal(reason, 'unknown path: reports/junit-unit.xml', shape);
    assert.equal(flags.code, true, shape);
  }
});

test('runFixtures reports a wrong expectation', () => {
  const config = readJson(cfgPath('typescript'));
  const [r] = runFixtures(config, { rows: [{ id: 'x', paths: ['README.md'], expect: { code: true } }] });
  assert.equal(r.ok, false);
  assert.match(r.problems.join(), /code: got false, want true/);
});

test('drift warning text: v1 language and Appendix A language', () => {
  const config = readJson(cfgPath('typescript'));
  const w = languageWarnings(['Cargo.toml', 'go.mod'], config).map((x) => x.line);
  assert.deepEqual(w, [
    '::warning title=ci-setup::rust files found, but CI has no rust job. Run /ci-setup again to add one.',
    '::warning title=ci-setup::go files found, but CI has no go job. not supported by ci-setup v1.',
  ]);
});

test('requires_base: only the listed flags stay on when the base has their files', () => {
  const config = readJson(cfgPath('typescript'));
  const tracked = ['README.md', 'src/a.ts'];
  const base = [...tracked, 'package.json', 'pnpm-lock.yaml', 'playwright.config.ts'];
  const all = classifyPaths(['package.json', 'pnpm-lock.yaml', 'playwright.config.ts'], config, tracked, { baseTracked: base });
  assert.deepEqual(all.kept.map((k) => k.flag).sort(), ['code', 'deps']);
  assert.equal(all.flags.e2e, false);
  // Without the key no flag stays on: requires reads the head only.
  const { requires_base: _drop, ...noKeep } = config;
  const off = classifyPaths(['package.json'], noKeep, tracked, { baseTracked: base });
  assert.deepEqual(off.kept, []);
  assert.equal(off.flags.code, false);
  // The key names flags that requires lists.
  assert.throws(() => validateConfig({ ...config, requires_base: ['docs'] }), /requires_base/);
  assert.throws(() => validateConfig({ ...config, requires_base: 'code' }), /requires_base/);
});

test('requires is skipped when the tracked list is unknown (fail open)', () => {
  const config = readJson(cfgPath('typescript'));
  assert.equal(classifyPaths(['src/a.ts'], config, null).flags.code, true);
  assert.equal(classifyPaths(['src/a.ts'], config, ['README.md']).flags.code, false);
});

// ---------- CLI against a real git repo ----------

test('CLI diff mode: NUL paths, rename as delete plus add, github-output with base', (t) => {
  const root = initRepo(t, ['package.json', 'pnpm-lock.yaml', 'playwright.config.ts', 'README.md', 'src/old.ts']);
  const base = git(root, 'rev-parse', 'HEAD');
  // With rename detection, only lib/renamed.ts would show and e2e would stay false.
  mkdirSync(join(root, 'lib'));
  git(root, 'mv', 'src/old.ts', 'lib/renamed.ts');
  write(root, 'docs/we\nird.md');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'change');
  const head = git(root, 'rev-parse', 'HEAD');
  const r = runClassify(['--config', cfgPath('typescript'), '--base', base, '--head', head, '--format', 'github-output'], { cwd: root });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, `code=true\ne2e=true\ndocs=true\nworkflows=false\ndeps=false\nbase=${base}\n`);
});

test('CLI diff mode: docs-only change keeps code false', (t) => {
  const root = initRepo(t, ['package.json', 'pnpm-lock.yaml', 'README.md', 'src/a.ts']);
  const base = git(root, 'rev-parse', 'HEAD');
  write(root, 'README.md', 'changed\n');
  git(root, 'commit', '-q', '-am', 'docs');
  const head = git(root, 'rev-parse', 'HEAD');
  const r = runClassify(['--config', cfgPath('typescript'), '--base', base, '--head', head], { cwd: root });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { code: false, e2e: false, docs: true, workflows: false, deps: false });
});

test('CLI diff mode: a missing base fails open with an empty base', (t) => {
  const root = initRepo(t, ['package.json', 'pnpm-lock.yaml', 'playwright.config.ts', 'README.md']);
  const head = git(root, 'rev-parse', 'HEAD');
  const missing = 'f'.repeat(40);
  const r = runClassify(['--config', cfgPath('typescript'), '--base', missing, '--head', head, '--format', 'github-output'], { cwd: root });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^code=true$/m);
  assert.match(r.stdout, /^deps=true$/m);
  assert.match(r.stdout, /^base=$/m);
  assert.match(r.stderr, /fail open/);
});

test('CLI diff mode: an empty diff fails open', (t) => {
  const root = initRepo(t, ['package.json', 'pnpm-lock.yaml', 'playwright.config.ts', 'README.md']);
  const head = git(root, 'rev-parse', 'HEAD');
  const r = runClassify(['--config', cfgPath('typescript'), '--base', head, '--head', head], { cwd: root });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { code: true, e2e: true, docs: true, workflows: true, deps: true });
});

test('CLI --all applies requires from git ls-files (Declared stack with no files)', (t) => {
  const root = initRepo(t, ['README.md', '.gitignore']);
  const r = runClassify(['--config', cfgPath('typescript'), '--all', '--format', 'github-output'], { cwd: root });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, 'code=false\ne2e=false\ndocs=true\nworkflows=true\ndeps=false\nbase=\n');
});

test('CLI --local: a missing ref behaves like --all; a real ref diffs the working tree', (t) => {
  const root = initRepo(t, ['package.json', 'pnpm-lock.yaml', 'playwright.config.ts', 'README.md', 'src/a.ts']);
  const missing = runClassify(['--config', cfgPath('typescript'), '--local', '--base-ref', 'origin/nope'], { cwd: root });
  assert.equal(missing.status, 0, missing.stderr);
  assert.equal(JSON.parse(missing.stdout).deps, true);
  git(root, 'checkout', '-q', '-b', 'work');
  write(root, 'notes.md', 'untracked\n');
  const r = runClassify(['--config', cfgPath('typescript'), '--local', '--base-ref', 'main'], { cwd: root });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { code: false, e2e: false, docs: true, workflows: false, deps: false });
  const out = runClassify(['--config', cfgPath('typescript'), '--local', '--base-ref', 'main', '--format', 'github-output'], { cwd: root });
  assert.match(out.stdout, new RegExp(`^base=${git(root, 'rev-parse', 'main')}$`, 'm'), 'github-output prints the merge-base');
  const gone = runClassify(['--config', cfgPath('typescript'), '--local', '--base-ref', 'origin/nope', '--format', 'github-output'], { cwd: root });
  assert.match(gone.stdout, /^base=$/m, 'no base when the ref is missing');
});

test('CLI CI mode (--stdin --base): removing pyproject.toml of an active stack keeps code and deps on and warns', (t) => {
  const root = initRepo(t, ['pyproject.toml', 'uv.lock', 'README.md', 'src/demo/__init__.py', 'tests/test_demo.py']);
  const base = git(root, 'rev-parse', 'HEAD');
  git(root, 'rm', '-q', 'pyproject.toml', 'uv.lock');
  git(root, 'commit', '-q', '-m', 'drop the manifest');
  const input = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', `${base}...HEAD`], { cwd: root, env: GIT_ENV, encoding: 'utf8' });
  const r = runClassify(['--config', cfgPath('python'), '--stdin', '--base', base], { cwd: root, input });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { code: true, e2e: false, docs: true, workflows: true, deps: true });
  assert.match(r.stderr, /^::warning title=ci-setup::the code flag stays on: pyproject\.toml exists on the base but not at the head/m);
  assert.match(r.stderr, /^::warning title=ci-setup::the deps flag stays on: uv\.lock exists on the base/m);
  // Without a base the Classifier cannot tell a removed stack from a dormant one: today's rule.
  const noBase = runClassify(['--config', cfgPath('python'), '--stdin'], { cwd: root, input });
  assert.deepEqual(JSON.parse(noBase.stdout), { code: false, e2e: false, docs: true, workflows: true, deps: false });
  assert.doesNotMatch(noBase.stderr, /::warning/);
});

test('CLI CI mode (--stdin --base): removing Cargo.toml or Cargo.lock of an active Rust stack keeps its flags on and warns', (t) => {
  const root = initRepo(t, ['Cargo.toml', 'Cargo.lock', 'README.md', 'src/main.rs', 'tests/cli.rs']);
  const base = git(root, 'rev-parse', 'HEAD');
  git(root, 'rm', '-q', 'Cargo.lock');
  git(root, 'commit', '-q', '-m', 'drop the lockfile');
  const lockOnly = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', `${base}...HEAD`], { cwd: root, env: GIT_ENV, encoding: 'utf8' });
  const r = runClassify(['--config', cfgPath('rust'), '--stdin', '--base', base], { cwd: root, input: lockOnly });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { code: true, e2e: false, docs: true, workflows: true, deps: true });
  assert.match(r.stderr, /^::warning title=ci-setup::the deps flag stays on: Cargo\.lock exists on the base/m);
  assert.doesNotMatch(r.stderr, /the code flag stays on/);
  git(root, 'rm', '-q', 'Cargo.toml');
  git(root, 'commit', '-q', '-m', 'drop the manifest');
  const both = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', `${base}...HEAD`], { cwd: root, env: GIT_ENV, encoding: 'utf8' });
  const r2 = runClassify(['--config', cfgPath('rust'), '--stdin', '--base', base], { cwd: root, input: both });
  assert.match(r2.stderr, /^::warning title=ci-setup::the code flag stays on: Cargo\.toml exists on the base/m);
  assert.equal(JSON.parse(r2.stdout).code, true);
  // Without a base only the head counts: the flags go off.
  const noBase = runClassify(['--config', cfgPath('rust'), '--stdin'], { cwd: root, input: both });
  assert.deepEqual(JSON.parse(noBase.stdout), { code: false, e2e: false, docs: true, workflows: true, deps: false });
});

test('CLI CI mode (--stdin --base): a branch name works like its SHA', (t) => {
  // A local run with a branch name printed "cannot compute the merge base", because only a SHA
  // passed the check; requires then lost the base and forced code and deps off.
  const root = initRepo(t, ['pyproject.toml', 'uv.lock', 'README.md', 'src/demo/__init__.py', 'tests/test_demo.py']);
  const base = git(root, 'rev-parse', 'HEAD');
  git(root, 'branch', 'stack-base');
  git(root, 'rm', '-q', 'pyproject.toml', 'uv.lock');
  git(root, 'commit', '-q', '-m', 'drop the manifest');
  const input = execFileSync('git', ['diff', '--name-only', '-z', '--no-renames', `${base}...HEAD`], { cwd: root, env: GIT_ENV, encoding: 'utf8' });
  const bySha = runClassify(['--config', cfgPath('python'), '--stdin', '--base', base, '--format', 'github-output'], { cwd: root, input });
  for (const ref of ['stack-base', 'refs/heads/stack-base']) {
    const byName = runClassify(['--config', cfgPath('python'), '--stdin', '--base', ref, '--format', 'github-output'], { cwd: root, input });
    assert.equal(byName.status, 0, byName.stderr);
    assert.doesNotMatch(byName.stderr, /cannot compute the merge base|cannot list the files/, ref);
    assert.equal(byName.stdout, bySha.stdout, ref);
    assert.match(byName.stdout, new RegExp(`^code=true$[\\s\\S]*^base=${base}$`, 'm'), ref);
  }
  // The diff mode takes names too.
  const diff = runClassify(['--config', cfgPath('python'), '--base', 'stack-base', '--head', 'HEAD'], { cwd: root });
  assert.equal(JSON.parse(diff.stdout).code, true, diff.stderr);
  assert.doesNotMatch(diff.stderr, /invalid (base|head) SHA/);
  assert.match(diff.stderr, /the code flag stays on: pyproject\.toml exists on the base/);
  // A name that is no commit keeps the old path: a note, and requires reads the head only.
  const bad = runClassify(['--config', cfgPath('python'), '--stdin', '--base', 'no-such-branch'], { cwd: root, input });
  assert.equal(bad.status, 0, bad.stderr);
  assert.match(bad.stderr, /cannot compute the merge base of no-such-branch and HEAD/);
});

test('CLI CI mode (--stdin --base): a stack that is dormant on the base too stays off, with no warning', (t) => {
  const root = initRepo(t, ['README.md', '.gitignore', 'mise.toml']);
  const base = git(root, 'rev-parse', 'HEAD');
  write(root, 'README.md', 'changed\n');
  write(root, '.github/workflows/ci.yml', 'on: push\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'workflow');
  const r = runClassify(['--config', cfgPath('python'), '--stdin', '--base', base], { cwd: root, input: 'README.md\n.github/workflows/ci.yml\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(JSON.parse(r.stdout), { code: false, e2e: false, docs: true, workflows: true, deps: false });
  assert.doesNotMatch(r.stderr, /::warning/);
});

test('CLI diff modes: requires reads the files of the merge base, not of the base tip', (t) => {
  // The branch splits before main adopts the Python stack. Its change of a source file is
  // classified against the merge base, where the stack is dormant: no flag stays on.
  const root = initRepo(t, ['README.md', 'src/demo/__init__.py']);
  git(root, 'checkout', '-q', '-b', 'work');
  write(root, 'src/demo/__init__.py', 'X = 1\n');
  git(root, 'commit', '-q', '-am', 'change a source file');
  const head = git(root, 'rev-parse', 'HEAD');
  git(root, 'checkout', '-q', 'main');
  write(root, 'pyproject.toml', '[project]\nname = "demo"\n');
  write(root, 'uv.lock', 'version = 1\n');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'adopt the stack');
  const tip = git(root, 'rev-parse', 'HEAD');
  git(root, 'checkout', '-q', 'work');
  const off = { code: false, e2e: false, docs: false, workflows: false, deps: false };
  const diff = runClassify(['--config', cfgPath('python'), '--base', tip, '--head', head], { cwd: root });
  assert.equal(diff.status, 0, diff.stderr);
  assert.deepEqual(JSON.parse(diff.stdout), off);
  assert.equal(diff.stderr, '');
  const stdin = runClassify(['--config', cfgPath('python'), '--stdin', '--base', tip], { cwd: root, input: 'src/demo/__init__.py\n' });
  assert.deepEqual(JSON.parse(stdin.stdout), off);
  assert.equal(stdin.stderr, '');
  // A branch that splits after the adoption and removes pyproject.toml keeps the flag.
  git(root, 'checkout', '-q', '-b', 'drop', tip);
  git(root, 'rm', '-q', 'pyproject.toml');
  git(root, 'commit', '-q', '-m', 'drop the manifest');
  const dropped = runClassify(['--config', cfgPath('python'), '--base', tip, '--head', git(root, 'rev-parse', 'HEAD')], { cwd: root });
  assert.equal(JSON.parse(dropped.stdout).code, true);
  assert.match(dropped.stderr, /^::warning title=ci-setup::the code flag stays on: pyproject\.toml exists on the base/m);
});

test('CLI CI mode (--stdin --base): with no merge base, requires reads the files of the base tip and says so', (t) => {
  // An unrelated base (a shallow clone gives the same) has no merge base with HEAD.
  const root = initRepo(t, ['pyproject.toml', 'uv.lock', 'src/demo/__init__.py']);
  const base = git(root, 'rev-parse', 'HEAD');
  git(root, 'checkout', '-q', '--orphan', 'work');
  git(root, 'rm', '-q', '--cached', 'pyproject.toml', 'uv.lock');
  rmSync(join(root, 'pyproject.toml'));
  rmSync(join(root, 'uv.lock'));
  git(root, 'commit', '-q', '-m', 'unrelated history');
  const r = runClassify(['--config', cfgPath('python'), '--stdin', '--base', base], { cwd: root, input: 'src/demo/__init__.py\n' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(JSON.parse(r.stdout).code, true);
  assert.match(r.stderr, new RegExp(`^classify: cannot compute the merge base of ${base} and HEAD; requires reads the files of base ${base}$`, 'm'));
  assert.match(r.stderr, /^::warning title=ci-setup::the code flag stays on: pyproject\.toml exists on the base/m);
  assert.doesNotMatch(r.stderr, /cannot list the files/);
});

test('CLI --local: removing package.json in the working tree keeps code on; stdout stays key=value', (t) => {
  const root = initRepo(t, ['package.json', 'pnpm-lock.yaml', 'README.md', 'src/a.ts']);
  git(root, 'checkout', '-q', '-b', 'work');
  git(root, 'rm', '-q', 'package.json');
  const r = runClassify(['--config', cfgPath('typescript'), '--local', '--base-ref', 'main', '--format', 'github-output'], { cwd: root });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^code=true$/m);
  assert.ok(r.stdout.trim().split('\n').every((l) => /^[a-z0-9_]+=/.test(l)), 'a warning on stdout would break the Gate and GITHUB_OUTPUT');
  assert.match(r.stderr, /^::warning title=ci-setup::the code flag stays on: package\.json exists on the base/m);
});

test('CLI --languages: Cargo.toml warns, exit 0, writes the step summary; acknowledged stays quiet', (t) => {
  const root = initRepo(t, ['package.json', 'src/a.ts', 'Cargo.toml']);
  const summary = join(root, '..', `${root.split('/').pop()}-summary.md`);
  t.after(() => rmSync(summary, { force: true }));
  const r = runClassify(['--config', cfgPath('typescript'), '--languages', '--manifest', join(root, 'none.json')],
    { cwd: root, env: { GITHUB_STEP_SUMMARY: summary } });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout, '::warning title=ci-setup::rust files found, but CI has no rust job. Run /ci-setup again to add one.\n');
  assert.equal(readFileSync(summary, 'utf8'), r.stdout);
  const m = join(root, 'm.json');
  writeFileSync(m, JSON.stringify({ acknowledged_languages: ['rust'] }));
  const quiet = runClassify(['--config', cfgPath('typescript'), '--languages', '--manifest', m], { cwd: root });
  assert.equal(quiet.status, 0);
  assert.equal(quiet.stdout, '');
});

test('CLI --protected with a changed AGENTS.md prints one notice and exits 0', (t) => {
  const dir = tempDir(t);
  const manifest = join(dir, 'm.json');
  writeFileSync(manifest, JSON.stringify({ protected_paths: PROTECTED_PATHS }));
  const r = runClassify(['--config', cfgPath('docs-repo'), '--protected', '--manifest', manifest], { cwd: dir, input: 'AGENTS.md\nREADME.md\n' });
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '::notice title=ci-setup::protected path changed: AGENTS.md\n');
});

test('CLI: bad usage and an invalid config exit 2', (t) => {
  assert.equal(runClassify(['--bogus']).status, 2);
  const dir = tempDir(t);
  const bad = join(dir, 'c.json');
  writeFileSync(bad, JSON.stringify({ flags: { code: ['{a'] } }));
  assert.equal(runClassify(['--config', bad, '--all']).status, 2);
  writeFileSync(bad, JSON.stringify({ flags: { nope: ['a'] } }));
  assert.equal(runClassify(['--config', bad, '--all']).status, 2);
});

// ---------- lint-skills ----------

function skill(root, dir, front, body = '') {
  write(root, join(dir, 'SKILL.md'), `---\n${front}\n---\n${body}`);
}

function lintRun(root, env = {}) {
  const out = []; const err = [];
  const code = lintMain([root], { stdout: { write: (s) => out.push(s) }, stderr: { write: (s) => err.push(s) } }, env);
  return { code, stdout: out.join(''), stderr: err.join('') };
}

test('lint-skills: a valid skill passes', (t) => {
  const root = tempDir(t);
  skill(root, 'skills/good-one', 'name: good-one\ndescription: >-\n  Does one thing.\n  Use it when needed.',
    'See [the guide](references/guide.md), [web](https://example.com), [anchor](#x) and `[code](missing.md)`.\n```\n[fenced](missing.md)\n```\n');
  write(root, 'skills/good-one/references/guide.md');
  const r = lintRun(root);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /1 SKILL.md files, 0 problems/);
});

test('lint-skills: in a git work tree it skips gitignored trees and lints untracked skills (F31)', (t) => {
  const root = initRepo(t, ['README.md']);
  write(root, '.gitignore', 'dist/\n.claude/worktrees/\n');
  skill(root, 'skills/tracked', 'name: tracked\ndescription: x');
  git(root, 'add', '-A');
  git(root, 'commit', '-q', '-m', 'skill');
  skill(root, 'skills/untracked', 'name: untracked\ndescription: x');
  // Copies that are not part of the repo: broken on purpose, and ignored by .gitignore.
  skill(root, 'dist/skills/copy', 'name: Not-Valid\ndescription: x');
  skill(root, '.claude/worktrees/other/skills/copy', 'name: wrong\ndescription: x');
  const r = lintRun(root);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stderr, /2 SKILL.md files, 0 problems/);
  // Outside a work tree the walk still finds every SKILL.md.
  rmSync(join(root, '.git'), { recursive: true, force: true });
  assert.equal(lintRun(root).code, 1);
});

test('lint-skills: name differs from directory', (t) => {
  const root = tempDir(t);
  skill(root, 'skills/alpha', 'name: beta\ndescription: x');
  const r = lintRun(root);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /name \\"beta\\" differs from its directory \\"alpha\\"/);
});

test('lint-skills: a SKILL.md at the root skips the directory-name check, nested ones keep it', (t) => {
  const parent = tempDir(t);
  for (const checkout of ['repo-name', 'local-clone']) {
    const root = join(parent, checkout);
    skill(root, '.', 'name: my-skill\ndescription: x');
    const r = lintRun(root);
    assert.equal(r.code, 0, `${checkout}: ${r.stderr}`);
  }
  const root = join(parent, 'repo-name');
  skill(root, 'nested/other', 'name: my-skill\ndescription: x');
  const r = lintRun(root);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /name \\"my-skill\\" differs from its directory \\"other\\"/);
  assert.deepEqual(lintSkill(join(root, 'SKILL.md'), root), []);
});

test('lint-skills: invalid name pattern and length', (t) => {
  const root = tempDir(t);
  skill(root, 'Bad_Name', 'name: Bad_Name\ndescription: x');
  const long = 'a'.repeat(65);
  skill(root, long, `name: ${long}\ndescription: x`);
  const r = lintRun(root);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /does not match/);
  assert.match(r.stderr, /65 characters; the limit is 64/);
});

test('lint-skills: missing description and missing delimiters', (t) => {
  const root = tempDir(t);
  skill(root, 'skills/nodesc', 'name: nodesc');
  write(root, 'skills/nofront/SKILL.md', '# no frontmatter\n');
  write(root, 'skills/open/SKILL.md', '---\nname: open\n');
  const r = lintRun(root);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /no description/);
  assert.match(r.stderr, /missing opening frontmatter delimiter/);
  assert.match(r.stderr, /missing closing frontmatter delimiter/);
});

test('lint-skills: broken relative link, escaped ::error in GitHub Actions', (t) => {
  const root = tempDir(t);
  skill(root, 'skills/linky', 'name: linky\ndescription: "quoted: value"', 'Read [this](references/missing.md#part).\n');
  const r = lintRun(root, { GITHUB_ACTIONS: 'true' });
  assert.equal(r.code, 1);
  assert.match(r.stderr, /broken relative link: references\/missing.md/);
  assert.equal(r.stdout, '::error file=skills/linky/SKILL.md,title=lint-skills::broken relative link: references/missing.md\n');
});

test('lint-skills: hostile directory names are escaped in ::error properties', (t) => {
  const root = tempDir(t);
  skill(root, 'a,b:c\n::error::pwn', 'name: other\ndescription: x');
  const r = lintRun(root, { GITHUB_ACTIONS: 'true' });
  assert.equal(r.code, 1);
  const lines = r.stdout.split('\n').filter(Boolean);
  assert.ok(lines.length >= 1);
  for (const l of lines) assert.ok(l.startsWith('::error file=a%2Cb%3Ac%0A%3A%3Aerror%3A%3Apwn/SKILL.md,title=lint-skills::'), l);
  assert.ok(!/^::error::/m.test(r.stdout) && !/^::/m.test(r.stderr));
});

test('lint-skills: frontmatter reader handles quotes, block scalars and continuations', () => {
  const fm = parseFrontmatter('---\nname: "x"\ndescription: |\n  a\n  b\nother: plain\n  more\n---\nbody');
  assert.deepEqual(fm.fields, { name: 'x', description: 'a\nb', other: 'plain more' });
});

test('lint-skills: a description over 1024 characters fails', (t) => {
  const root = tempDir(t);
  skill(root, 'big', `name: big\ndescription: ${'d'.repeat(1025)}`);
  assert.deepEqual(lintSkill(join(root, 'big', 'SKILL.md'), root), ['description has 1025 characters; the limit is 1024']);
});
