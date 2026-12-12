import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { collectDeps, normalisePythonName, requirementName } from './deps.mjs';

function tree(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'factory-audit-deps-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [rel, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), text);
  }
  return dir;
}

const run = (t, files) => collectDeps(tree(t, files), Object.keys(files).sort());
const keys = (map) => [...map.keys()].sort();

test('js: reads the four dependency fields of every package.json, first path wins', (t) => {
  const out = run(t, {
    'package.json': JSON.stringify({
      dependencies: { react: '1' },
      devDependencies: { vitest: '1', eslint: '1' },
      peerDependencies: { typescript: '5' },
      optionalDependencies: { fsevents: '2' },
      scripts: { test: 'vitest' },
      name: 'root',
    }),
    'apps/web/package.json': JSON.stringify({ dependencies: { react: '2', zod: '3' } }),
  });
  assert.deepEqual(keys(out.js), ['eslint', 'fsevents', 'react', 'typescript', 'vitest', 'zod']);
  assert.equal(out.js.get('react'), 'apps/web/package.json');
  assert.equal(out.js.get('zod'), 'apps/web/package.json');
  assert.equal(out.js.get('vitest'), 'package.json');
  assert.deepEqual(out.warnings, []);
  assert.equal(out.python.size + out.rust.size, 0);
});

test('js: broken JSON, a non-object and a wrong field type add warnings and never throw', (t) => {
  const out = run(t, {
    'a/package.json': '{ "dependencies": { "x": ',
    'b/package.json': '[1, 2]',
    'c/package.json': JSON.stringify({ dependencies: ['x'], devDependencies: null, peerDependencies: { ok: '1' } }),
  });
  assert.deepEqual(out.warnings, ['a/package.json: not valid JSON', 'b/package.json: the top level is not an object']);
  assert.deepEqual(keys(out.js), ['ok']);
});

test('js: a parse error message from the repository is not copied into a warning', (t) => {
  const out = run(t, { 'package.json': '{ "secret-looking-token-12345": ' });
  assert.deepEqual(out.warnings, ['package.json: not valid JSON']);
});

test('paths under fixtures, testdata, __fixtures__, vendor and node_modules are not read', (t) => {
  const pkg = JSON.stringify({ dependencies: { ignored: '1' } });
  const out = run(t, {
    'tests/fixtures/a/package.json': pkg,
    'testdata/package.json': pkg,
    'x/__fixtures__/package.json': pkg,
    'vendor/p/package.json': pkg,
    'node_modules/p/package.json': pkg,
    'fixtures-not-a-dir/package.json': JSON.stringify({ dependencies: { kept: '1' } }),
  });
  assert.deepEqual(keys(out.js), ['kept']);
});

test('a file that is too large, missing, or not a regular file adds a warning', (t) => {
  const dir = tree(t, {
    'big/package.json': JSON.stringify({ dependencies: { pad: 'x'.repeat(300000) } }),
    'real/package.json': JSON.stringify({ dependencies: { real: '1' } }),
  });
  symlinkSync(join(dir, 'real/package.json'), join(dir, 'link-package.json'));
  mkdirSync(join(dir, 'dir/package.json'), { recursive: true });
  const files = ['big/package.json', 'dir/package.json', 'gone/package.json', 'real/package.json'];
  const out = collectDeps(dir, files);
  assert.deepEqual(out.warnings, [
    'big/package.json: not read (larger than 262144 bytes (' + (JSON.stringify({ dependencies: { pad: 'x'.repeat(300000) } }).length) + '))',
    'dir/package.json: not read (symlink or not a regular file)',
    'gone/package.json: not read (cannot be read)',
  ]);
  assert.deepEqual(keys(out.js), ['real']);
  const viaLink = collectDeps(dir, ['link-package.json']);
  assert.equal(viaLink.js.size, 0);
});

test('python: pyproject.toml reads every listed construct', (t) => {
  const out = run(t, {
    'pyproject.toml': [
      '[project]',
      'name = "demo"',
      'requires-python = ">=3.11"',
      'dependencies = [',
      '  "Requests>=2.31",   # inline comment',
      '  "pydantic[email]>=2 ; python_version >= \'3.9\'",',
      '  # "commented-out"',
      '  "My_Lib.Core @ https://example.com/x.whl",',
      ']',
      '',
      '[project.optional-dependencies]',
      'test = ["pytest>=7", "hypothesis"]',
      'docs = [',
      '  "sphinx",',
      ']',
      '',
      '[dependency-groups]',
      'dev = ["ruff", "mypy", {include-group = "test"}]',
      'test = ["pytest-cov"]',
      '',
      '[tool.poetry.dependencies]',
      'python = "^3.11"',
      'flask = "^3"',
      'celery = { version = "^5", extras = ["redis"] }',
      '"zope.interface" = "*"',
      '',
      '[tool.poetry.dev-dependencies]',
      'black = "*"',
      '',
      '[tool.poetry.group.lint.dependencies]',
      'flake8 = "*"',
      '',
      '[tool.poetry.group.docs.dependencies.mkdocs]',
      'version = "*"',
      '',
      '[tool.poetry.dependencies.httpx]',
      'version = "*"',
      '',
      '[tool.uv]',
      'dev-dependencies = ["pyright", "ty"]',
      'override-dependencies = ["not-a-dependency"]',
      '',
      '[tool.mypy]',
      'strict = true',
    ].join('\n'),
  });
  assert.deepEqual(keys(out.python), [
    'black', 'celery', 'flake8', 'flask', 'httpx', 'hypothesis', 'mkdocs', 'my-lib-core', 'mypy',
    'pydantic', 'pyright', 'pytest', 'pytest-cov', 'requests', 'ruff', 'sphinx', 'ty', 'zope-interface',
  ]);
  assert.equal(out.python.get('requests'), 'pyproject.toml');
  assert.deepEqual(out.warnings, []);
});

test('python: constructs the reader does not handle are not read, and nothing throws', (t) => {
  const out = run(t, {
    'pyproject.toml': [
      '[project]',
      'optional-dependencies = { dev = ["inline-table-dep"] }',
      'project.dependencies = ["dotted-key-dep"]',
      '',
      '[tool.pdm.dev-dependencies]',
      'test = ["pdm-dep"]',
    ].join('\n'),
  });
  assert.equal(out.python.size, 0);
});

test('python: requirements files, any depth, skip options, URLs and paths', (t) => {
  const out = run(t, {
    'requirements.txt': [
      '# a comment',
      '',
      'Django>=4,<5  # pinned range',
      'celery[redis]==5.3 \\',
      '    --hash=sha256:abc',
      '-r other.txt',
      '--index-url https://example.com/simple',
      '-e git+https://example.com/x.git#egg=editable',
      'git+https://example.com/y.git',
      'https://example.com/z.whl',
      './local/path',
      'pkg @ https://example.com/pkg.zip',
      "uvloop; sys_platform != 'win32'",
    ].join('\n'),
    'sub/requirements-dev.txt': 'pytest\nPyYAML==6\n',
    'requirements.lock': 'not-read\n',
  });
  assert.deepEqual(keys(out.python), ['celery', 'django', 'pkg', 'pytest', 'pyyaml', 'uvloop']);
  assert.equal(out.python.get('pytest'), 'sub/requirements-dev.txt');
});

test('python: setup.cfg reads install_requires only', (t) => {
  const out = run(t, {
    'setup.cfg': [
      '[metadata]',
      'name = demo',
      '',
      '[options]',
      'install_requires =',
      '    requests>=2',
      '    # a comment',
      '    attrs',
      'tests_require = pytest',
      'python_requires = >=3.9',
      '',
      '[options.extras_require]',
      'dev = black',
      '',
      '[other]',
      'install_requires = single-line-dep>=1',
    ].join('\n'),
  });
  assert.deepEqual(keys(out.python), ['attrs', 'requests', 'single-line-dep']);
});

test('python: name normalisation and requirementName', () => {
  assert.equal(normalisePythonName('Foo__Bar.baz-Qux'), 'foo-bar-baz-qux');
  assert.equal(requirementName('Flask[async] >= 2'), 'flask');
  assert.equal(requirementName('foo'), 'foo');
  assert.equal(requirementName('foo==1'), 'foo');
  assert.equal(requirementName('git+https://x/y.git'), null);
  assert.equal(requirementName('https://x/y.whl'), null);
  assert.equal(requirementName('-r x.txt'), null);
  assert.equal(requirementName('./path'), null);
});

test('rust: reads every listed table and header form', (t) => {
  const out = run(t, {
    'Cargo.toml': [
      '[package]',
      'name = "demo"',
      'version = "0.1.0"',
      '',
      '[dependencies]',
      'serde = { version = "1", features = ["derive"] }',
      'tokio = "1"  # comment',
      'tracing.workspace = true',
      '"quoted-crate" = "1"',
      'multi = {',
      '  version = "1",',
      '  features = ["x"],',
      '}',
      '',
      '[dev-dependencies]',
      'proptest = "1"',
      '',
      '[build-dependencies]',
      'cc = "1"',
      '',
      '[workspace.dependencies]',
      'insta = "1"',
      '',
      "[target.'cfg(unix)'.dependencies]",
      'libc = "0.2"',
      '',
      '[target.x86_64-pc-windows-gnu.dev-dependencies]',
      'winapi = "0.3"',
      '',
      "[target.'cfg(target_os = \"linux\")'.build-dependencies]",
      'pkg-config = "0.3"',
      '',
      '[dependencies.sentry]',
      'version = "0.34"',
      'default-features = false',
      '',
      '[dev-dependencies.loom]',
      'version = "0.7"',
      '',
      '[build-dependencies.prost-build]',
      'version = "0.12"',
      '',
      '[workspace.dependencies.libfuzzer-sys]',
      'version = "0.4"',
      '',
      "[target.'cfg(unix)'.dependencies.nix]",
      'version = "0.27"',
      '',
      '[features]',
      'default = ["serde"]',
      '',
      '[patch.crates-io]',
      'patched = { path = "../patched" }',
    ].join('\n'),
    'crates/inner/Cargo.toml': '[dependencies]\nserde = "1"\nanyhow = "1"\n',
  });
  assert.deepEqual(keys(out.rust), [
    'anyhow', 'cc', 'insta', 'libc', 'libfuzzer-sys', 'loom', 'multi', 'nix', 'pkg-config',
    'proptest', 'prost-build', 'quoted-crate', 'sentry', 'serde', 'tokio', 'tracing', 'winapi',
  ]);
  assert.equal(out.rust.get('serde'), 'Cargo.toml');
  assert.equal(out.rust.get('anyhow'), 'crates/inner/Cargo.toml');
  assert.deepEqual(out.warnings, []);
});

test('toml: comments and strings do not make dependencies, and an unclosed array warns', (t) => {
  const out = run(t, {
    'Cargo.toml': [
      '[dependencies]',
      '# commented = "1"',
      'real = "1"',
      'text = """',
      '[dependencies]',
      'inside-string = "1"',
      '"""',
      'after = "1"',
    ].join('\n'),
    'pyproject.toml': '[project]\ndependencies = [\n  "never-closed"\n',
  });
  assert.deepEqual(keys(out.rust), ['after', 'real', 'text']);
  assert.deepEqual(out.warnings, ['pyproject.toml: a value that starts at line 2 never closes']);
  assert.deepEqual(keys(out.python), ['never-closed']);
});

test('toml: CRLF line endings and a byte order mark are accepted', (t) => {
  const out = run(t, {
    'Cargo.toml': '﻿[dependencies]\r\nserde = "1"\r\n',
    'pyproject.toml': '[project]\r\ndependencies = [\r\n  "attrs",\r\n]\r\n',
  });
  assert.deepEqual(keys(out.rust), ['serde']);
  assert.deepEqual(keys(out.python), ['attrs']);
});

test('an empty file list gives empty maps', () => {
  const out = collectDeps('/nonexistent-root', []);
  assert.equal(out.js.size + out.python.size + out.rust.size, 0);
  assert.deepEqual(out.warnings, []);
});

test('a manifest that cannot be read goes to unread, and eval cases and asset templates are not read', (t) => {
  const out = run(t, {
    'package.json': JSON.stringify({ dependencies: { react: '1' }, pad: 'x'.repeat(300000) }),
    'pyproject.toml': '[project]\ndependencies = ["requests"]\n',
    'evals/p/cases/c1/package.json': JSON.stringify({ dependencies: { lodash: '1' } }),
    'evals/p/keys/k1/requirements.txt': 'flask\n',
    'ci-setup/assets/templates/files/Cargo.toml': '[dependencies]\nserde = "1"\n',
  });
  assert.deepEqual(out.unread, ['package.json']);
  assert.deepEqual(keys(out.js), []);
  assert.deepEqual(keys(out.python), ['requests']);
  assert.deepEqual(keys(out.rust), []);
  assert.equal(run(t, { 'package.json': '{}' }).unread.length, 0);
});
