import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS, DEP_ECOSYSTEMS, GROUPS, IGNORED_DIRS, LANGUAGES, isIgnoredPath, matchTextLines } from './catalogue.mjs';

const GROUP_ORDER = ['codebase-shape', 'static-analysis', 'testing', 'formal-methods', 'runtime', 'feedback-loop', 'agent-judgment'];
const DETECTORS = ['deps', 'files', 'pairs', 'commands', 'text', 'probe', 'trunk'];

test('GROUPS are the seven groups in order', () => {
  assert.deepEqual(GROUPS.map((g) => g.id), GROUP_ORDER);
  for (const g of GROUPS) assert.ok(g.title && typeof g.title === 'string');
});

test('check ids are unique and every check belongs to a known group', () => {
  const ids = CHECKS.map((c) => c.id);
  assert.equal(new Set(ids).size, ids.length);
  const groups = new Set(GROUPS.map((g) => g.id));
  for (const c of CHECKS) assert.ok(groups.has(c.group), c.id + ': unknown group ' + c.group);
});

test('checks of one group are contiguous and follow the group order', () => {
  const seen = CHECKS.map((c) => GROUP_ORDER.indexOf(c.group));
  assert.deepEqual(seen, [...seen].sort((a, b) => a - b));
  for (const g of GROUPS) assert.ok(CHECKS.some((c) => c.group === g.id), g.id + ' has no check');
});

test('every check has a title, a one-sentence "catches", a valid tier and kind and languages', () => {
  for (const c of CHECKS) {
    assert.ok(c.title && c.title.length > 0, c.id + ': title');
    assert.match(c.catches, /^[A-Z].*\.$/, c.id + ': catches is one sentence');
    assert.ok(!/\.\s+[A-Z]/.test(c.catches), c.id + ': catches has two sentences');
    assert.ok(['baseline', 'advanced'].includes(c.tier), c.id + ': tier');
    assert.ok(['tool', 'property'].includes(c.kind), c.id + ': kind');
    assert.ok(Array.isArray(c.languages) && c.languages.length > 0, c.id + ': languages');
    for (const l of c.languages) assert.ok(l === 'any' || LANGUAGES.includes(l), c.id + ': language ' + l);
    if (c.languages.includes('any')) assert.deepEqual(c.languages, ['any'], c.id + ': any stands alone');
  }
});

test('every check has a variant with a detector, and variants use known languages', () => {
  for (const c of CHECKS) {
    assert.ok(c.variants.length > 0, c.id + ': no variants');
    for (const v of c.variants) {
      assert.ok(v.label, c.id + ': variant label');
      assert.ok(v.language === 'any' || LANGUAGES.includes(v.language), c.id + ': variant language ' + v.language);
      if (!c.languages.includes('any') && v.language !== 'any') {
        assert.ok(c.languages.includes(v.language), c.id + ': variant language ' + v.language + ' is not a language of the check');
      }
      assert.ok(DETECTORS.some((d) => v[d] !== undefined), c.id + ' / ' + v.label + ': no detector');
    }
  }
});

test("'tool' checks have at least one commands pattern", () => {
  for (const c of CHECKS.filter((x) => x.kind === 'tool')) {
    assert.ok(c.variants.some((v) => Array.isArray(v.commands) && v.commands.length > 0), c.id + ': no commands');
  }
});

test('detector fields have the right types, and the patterns have no g or y flag', () => {
  const patterns = [];
  for (const c of CHECKS) {
    for (const v of c.variants) {
      for (const d of v.deps ?? []) assert.equal(typeof d, 'string');
      for (const re of [...(v.files ?? []), ...(v.commands ?? [])]) {
        assert.ok(re instanceof RegExp, c.id + ': pattern is a RegExp');
        patterns.push(re);
      }
      for (const t of v.text ?? []) {
        assert.ok(t.file instanceof RegExp && t.match instanceof RegExp, c.id + ': text detector');
        patterns.push(t.file, t.match);
        if (t.section !== undefined) {
          assert.ok(t.section instanceof RegExp, c.id + ': section');
          patterns.push(t.section);
        }
      }
      for (const pair of v.pairs ?? []) {
        assert.ok(pair.file instanceof RegExp && pair.with instanceof RegExp, c.id + ': pairs detector');
        patterns.push(pair.file, pair.with);
      }
      if (v.probe !== undefined) assert.ok(['pinned-actions', 'claude-hooks', 'codeowners-guard', 'claude-deny'].includes(v.probe), c.id + ': probe');
    }
  }
  for (const re of patterns) assert.ok(!re.global && !re.sticky, String(re) + ' has a g or y flag');
});

test('a star in a dependency name is only a trailing prefix mark', () => {
  for (const c of CHECKS) {
    for (const v of c.variants) {
      for (const d of v.deps ?? []) assert.ok(!d.slice(0, -1).includes('*'), c.id + ': ' + d);
    }
  }
});

test('python dependency names are in normalised form, so that a match is exact', () => {
  for (const c of CHECKS) {
    for (const v of c.variants.filter((x) => x.language === 'python')) {
      for (const d of v.deps ?? []) assert.equal(d, d.toLowerCase().replace(/[-_.]+/g, '-'), c.id + ': ' + d);
    }
  }
});

test('the catalogue covers the checks that the contract names', () => {
  const ids = new Set(CHECKS.map((c) => c.id));
  for (const id of [
    'strict-types', 'codemods', 'typecheck', 'lint', 'format', 'custom-lint-rules', 'import-boundaries', 'unused-code',
    'tests', 'e2e', 'snapshot', 'property-based', 'fuzz', 'contract', 'mutation', 'coverage-threshold',
    'model-checking', 'proofs', 'smt', 'contracts', 'runtime-validation', 'simulation', 'record-replay',
    'observability', 'feature-flags', 'ci', 'gate-command', 'lockfile', 'pinned-toolchain', 'pinned-actions',
    'dev-environment', 'pre-commit', 'check-integrity', 'evals', 'agent-rules', 'agent-hooks', 'agent-skills', 'agent-verify',
    'review-guide',
  ]) assert.ok(ids.has(id), id);
  assert.equal(CHECKS.length, 39);
});

test('baseline checks are the ones named by the contract', () => {
  const baseline = CHECKS.filter((c) => c.tier === 'baseline').map((c) => c.id);
  assert.deepEqual(baseline, [
    'strict-types', 'typecheck', 'lint', 'format', 'tests', 'ci', 'gate-command', 'lockfile', 'pinned-toolchain',
  ]);
});

test('IGNORED_DIRS holds the directory names that the contract lists', () => {
  for (const d of ['fixtures', 'testdata', '__fixtures__', 'vendor', 'node_modules']) assert.ok(IGNORED_DIRS.includes(d), d);
});

test('command patterns match the forms that the contract lists and not look-alikes', () => {
  const lint = CHECKS.find((c) => c.id === 'lint');
  const ts = lint.variants.find((v) => v.language === 'typescript').commands;
  const hit = (cmds, text) => cmds.some((re) => re.test(text));
  assert.ok(hit(ts, 'run: pnpm eslint .'));
  assert.ok(hit(ts, 'lint: npx biome ci'));
  assert.ok(!hit(ts, 'dependencies: eslint-plugin-react'));
  assert.ok(!hit(ts, 'name: Run eslintrc check'));
  const tests = CHECKS.find((c) => c.id === 'tests').variants.find((v) => v.language === 'typescript').commands;
  assert.ok(hit(tests, 'test: node --test factory-audit/'));
  assert.ok(hit(tests, 'node --experimental-vm-modules --test x'));
  assert.ok(!hit(tests, 'import "@testing-library/jest-dom"'));
  const gate = CHECKS.find((c) => c.id === 'gate-command').variants[0].commands;
  for (const t of ['run: pnpm check', 'run: npm run ci', 'run: yarn verify', 'run: mise run check', 'run: make check', 'run: just ci', 'run: scripts/check.sh --local']) {
    assert.ok(hit(gate, t), t);
  }
  assert.ok(!hit(gate, 'run: pnpm check:types'));
  assert.ok(!hit(gate, 'run: make checkout'));
});

test('a deps detector needs a language that reads a manifest, or it can never fire', () => {
  for (const c of CHECKS) {
    for (const v of c.variants.filter((x) => x.deps !== undefined)) {
      assert.ok((DEP_ECOSYSTEMS[v.language] ?? []).length > 0, c.id + ' / ' + v.label + ': language ' + v.language + ' reads no manifest');
    }
  }
});

test('a trunk detector names linters and command patterns', () => {
  const trunk = CHECKS.flatMap((c) => c.variants.filter((v) => v.trunk !== undefined).map((v) => [c.id, v]));
  assert.ok(trunk.length >= 8);
  for (const [id, v] of trunk) {
    assert.ok(v.trunk.linters.length > 0 && v.trunk.linters.every((n) => n === n.toLowerCase()), id);
    assert.ok(v.trunk.commands.length > 0 && v.trunk.commands.every((re) => re instanceof RegExp && !re.global), id);
  }
});

test('ignored paths: directories, eval cases and keys, and asset templates; not a file with an ignored name', () => {
  for (const p of [
    'fixture/a.py', 'x/fixtures/b.ts', 'node_modules/p/package.json', 'evals/alpha/cases/C2/files/package.json',
    'evals/beta/keys/k/package.json', 'ci-setup/assets/templates/files/biome.json',
  ]) assert.ok(isIgnoredPath(p), p);
  for (const p of ['fixtures.py', 'src/cases/a.ts', 'evals/alpha/run.py', 'docs/templates/a.md', 'keys/a.json']) assert.ok(!isIgnoredPath(p), p);
});

test('command patterns do not match a config file name, and match a command that ends a sentence', () => {
  const lint = CHECKS.find((c) => c.id === 'lint').variants.find((v) => v.language === 'typescript').commands;
  const tests = CHECKS.find((c) => c.id === 'tests').variants.find((v) => v.language === 'typescript').commands;
  const types = CHECKS.find((c) => c.id === 'typecheck').variants.find((v) => v.language === 'python').commands;
  const hit = (cmds, text) => cmds.some((re) => re.test(text));
  assert.ok(!hit(lint, 'paths: [eslint.config.js]'));
  assert.ok(!hit(tests, '- vitest.config.ts'));
  assert.ok(!hit(types, 'files: mypy.ini'));
  assert.ok(hit(lint, 'Run eslint. Then commit.'));
  assert.ok(hit(lint, 'run: npx eslint src'));
});

test('shell and Python test files and runners match the forms that repositories use', () => {
  const shell = CHECKS.find((c) => c.id === 'tests').variants.find((v) => v.language === 'shell');
  const py = CHECKS.find((c) => c.id === 'tests').variants.find((v) => v.language === 'python');
  const hit = (cmds, text) => cmds.some((re) => re.test(text));
  for (const t of ['run: bash scripts/a.test.sh', './scripts/a.test.sh']) assert.ok(hit(shell.commands, t), t);
  assert.ok(!hit(shell.commands, 'run: shellcheck a.test.sh'));
  assert.ok(shell.files.some((re) => re.test('scripts/b.test.sh')));
  assert.ok(hit(py.commands, 'python -m unittest discover'));
  assert.ok(py.files.some((re) => re.test('skills/x/test_a.py')) && py.files.some((re) => re.test('a/b_test.py')));
});

test('Python lint and format match the ruff pre-commit hook ids, and e2e ignores "playwright install"', () => {
  const lint = CHECKS.find((c) => c.id === 'lint').variants.find((v) => v.label === 'Ruff, flake8 or pylint').commands;
  const format = CHECKS.find((c) => c.id === 'format').variants.find((v) => v.language === 'python').commands;
  const hit = (cmds, text) => cmds.some((re) => re.test(text));
  assert.ok(hit(lint, '- id: ruff'));
  assert.ok(!hit(lint, '- id: ruff-format'));
  assert.ok(hit(format, '- id: ruff-format'));
  assert.ok(hit(lint, 'uses: astral-sh/ruff-action@v3'));
  const e2e = CHECKS.find((c) => c.id === 'e2e').variants.find((v) => v.language === 'python');
  assert.equal(e2e.commands, undefined);
});

// ---------------------------------------------------------------------------------------------
// Pattern samples: each changed pattern has accepted and rejected lines. Most come from the review
// findings of the first version. The command patterns are tested directly, not through the matcher.

const variant = (id, pick) => CHECKS.find((c) => c.id === id).variants.find(pick);
const byLang = (id, language) => variant(id, (v) => v.language === language);
const matches = (patterns, line) => patterns.some((re) => re.test(line));

function accepts(patterns, lines) {
  for (const line of lines) assert.ok(matches(patterns, line), 'should match: ' + line);
}
function rejects(patterns, lines) {
  for (const line of lines) assert.ok(!matches(patterns, line), 'should not match: ' + line);
}

// Does the text detector of a variant fire on these lines of a file called "file"?
function textHits(v, file, lines) {
  return v.text.filter((d) => d.file.test(file)).flatMap((d) => matchTextLines(d, lines));
}

test('Python tests: a python call counts only for a test file or a tests/ or test/ directory', () => {
  const py = byLang('tests', 'python').commands;
  accepts(py, [
    'pytest -q', 'python -m pytest tests/', 'python3 -m unittest discover', 'python -m unittest', 'tox -e py312', 'nox -s tests',
    'python test_a.py', 'python3 -u scripts/run_test.py', 'python tests/run_all.py', 'python3 "$ROOT/test/run.py" --fast',
    'python3 "$HERE/tests/run-unittest.py" "$file"', 'python src/pkg/test_models.py',
  ]);
  rejects(py, [
    'python scripts/fetch_latest.py', 'python3 tools/update_latest_release.py', 'python scripts/attestation.py',
    'python3 scripts/contest_results.py', 'python3 -m venv .venv', 'python3 src/mytests/run.py', 'python scripts/testdata_loader.py',
    'python3 "$HERE/lib/test-skills/run-unittest.py" "$file"',
  ]);
  assert.ok(byLang('tests', 'python').files.some((re) => re.test('skills/x/test_a.py')));
});

test('Python lockfile: a requirements file counts only with --hash lines', () => {
  const v = byLang('lockfile', 'python');
  const pinned = ['PyYAML==6.0.3 \\', '    --hash=sha256:0123abcd \\', '    --hash=sha256:4567ef01'];
  assert.deepEqual(textHits(v, 'scripts/ci/requirements.txt', pinned), [2, 3]);
  assert.deepEqual(textHits(v, 'requirements-dev.txt', ['six==1.16.0 --hash=sha256:0123abcd']), [1]);
  assert.deepEqual(textHits(v, 'requirements/base.txt', ['--hash=sha256:0123abcd']), [1]);
  // no hash, a comment, a longer option name, or another file name
  assert.deepEqual(textHits(v, 'requirements.txt', ['PyYAML==6.0.3', 'requests>=2', '# pip install --require-hashes --hash=sha256:00', '--hashes=x:y']), []);
  assert.deepEqual(textHits(v, 'notes.txt', pinned), []);
  assert.deepEqual(textHits(v, 'docs/requirements.md', pinned), []);
});

test('shell tests: bats, or an invocation of a *.test.sh file; not a command that only names one', () => {
  const sh = byLang('tests', 'shell').commands;
  accepts(sh, [
    'bats test/', 'npx bats --recursive tests', 'bash scripts/a.test.sh', 'sh -e ./scripts/a.test.sh', 'zsh a.test.sh',
    'bash "$ROOT/scripts/a.test.sh"', './scripts/a.test.sh', 'cd x && ./scripts/a.test.sh', '@./scripts/a.test.sh', 'run: ./a.test.sh',
    'for f in a b; do ./t/a.test.sh; done',
  ]);
  rejects(sh, [
    'shellcheck scripts/*.test.sh', 'shellcheck ./scripts/a.test.sh', 'shellcheck a.test.sh', 'shfmt -d x.test.sh', 'shfmt -d ./tests/run.test.sh',
    'chmod +x ./scripts/*.test.sh', 'git add ./scripts/a.test.sh', "files=$(collect_files '*.test.sh')", 'echo ./a.test.sh', 'cat scripts/a.test.sh',
    'bash scripts/a.test.sh.bak', 'bash scripts/a.sh',
  ]);
});

test('node --test: any flags before it, with or without a separate value', () => {
  const js = byLang('tests', 'typescript').commands;
  accepts(js, [
    'node --test', 'node --test src/', 'node --experimental-vm-modules --test x', 'node --import tsx --test src/**/*.test.ts',
    'node --require ts-node/register --test', 'node -r ts-node/register --test', 'node --loader ts-node/esm --test',
    'node --import=tsx --test', 'node --no-warnings --import tsx --test --test-reporter=spec', 'node --env-file .env --test',
  ]);
  rejects(js, [
    'node --test-name-pattern x', 'node --inspect server.js --test', 'node script.js --test', 'nodemon --test', 'node --import tsx script.js',
    'import "@testing-library/jest-dom"',
  ]);
});

test('every cargo pattern accepts a +toolchain word', () => {
  const cases = [
    ['typecheck', 'rust', ['cargo check', 'cargo +stable build', 'cargo +nightly check --all', 'cargo +1.80.0 test']],
    ['lint', 'rust', ['cargo clippy', 'cargo +nightly clippy -- -D warnings']],
    ['format', 'rust', ['cargo fmt --all -- --check', 'cargo +nightly fmt --all -- --check']],
    ['tests', 'rust', ['cargo test', 'cargo +nightly test', 'cargo +1.80.0 nextest run']],
    ['unused-code', 'rust', ['cargo machete', 'cargo-machete', 'cargo +nightly udeps', 'cargo-udeps']],
    ['mutation', 'rust', ['cargo mutants', 'cargo +nightly mutants --in-place']],
    ['coverage-threshold', 'rust', ['cargo llvm-cov --fail-under-lines 80', 'cargo +nightly llvm-cov --workspace --fail-under-functions 70']],
  ];
  for (const [id, language, lines] of cases) accepts(byLang(id, language).commands, lines);
  for (const [id, language] of cases) {
    rejects(byLang(id, language).commands, ['cargo install cargo-nextest', 'cargo +nightly', 'cargo-deny check', 'cargo +nightly doc', 'cargo+nightly test']);
  }
});

test('gate-command: every runner form, "npm ci" and a look-alike are not gates', () => {
  const gate = CHECKS.find((c) => c.id === 'gate-command').variants[0].commands;
  accepts(gate, [
    'mise run check', 'mise run ci', 'mise check', 'mise ci', 'mise tasks run check', 'mise tasks run ci',
    'npm run check', 'npm run-script check', 'npm run ci', 'npm run verify', 'npm run --silent validate', 'bun run check', 'bun check', 'bun run ci',
    'pnpm check', 'pnpm run check', 'pnpm -r check', 'pnpm run ci', 'yarn verify', 'yarn run validate', 'turbo run check',
    'make check', 'make ci', 'make -j4 check', 'make -j 4 ci', 'make -j$(nproc) check', 'just check', 'just ci',
    'scripts/check.sh', './scripts/check.sh --local', 'bash scripts/check.sh', 'sh -x scripts/check.sh', 'bash "scripts/check.sh"',
    'bash "$GITHUB_WORKSPACE/scripts/check.sh" --jobs 4', 'cd x && scripts/check.sh', 'run: scripts/check.sh',
  ]);
  rejects(gate, [
    'npm ci', 'bun ci', 'npm install', 'pnpm install --frozen-lockfile', 'pnpm check:types', 'make checkout', 'mise run check:types', 'mise tasks ls',
    'just check-all', 'npm run cipher', 'yarn civ', 'pnpm run lint', 'mise run lint', 'mise install', 'scripts/check.shx', 'scripts/check.sh.bak',
    'noscripts/check.sh', 'turbo run build',
  ]);
});

test('coverage-threshold: --fail-under counts after coverage or cargo llvm-cov, not after pylint or interrogate', () => {
  const py = byLang('coverage-threshold', 'python');
  const rust = byLang('coverage-threshold', 'rust');
  accepts(py.commands, [
    'pytest --cov=src --cov-fail-under=90', 'coverage report --fail-under=85', 'python -m coverage report -m --fail-under 90',
    'coverage report --skip-covered --fail-under=80',
  ]);
  rejects(py.commands, [
    'pylint --fail-under=9 src', 'interrogate --fail-under 80 pkg', 'diff-cover coverage.xml --fail-under=80', 'coverage report', 'coverage html --fail-under=80',
    'pytest --cov-report=term', 'cargo llvm-cov --fail-under-lines 80',
  ]);
  rejects(rust.commands, ['pylint --fail-under=9 src', 'interrogate --fail-under 80', 'coverage report --fail-under=85', 'cargo llvm-cov --html', 'cargo test --fail-under 3']);
  assert.deepEqual(textHits(py, 'pyproject.toml', ['[tool.coverage.report]', 'fail_under = 90']), [2]);
  assert.deepEqual(textHits(py, '.coveragerc', ['[report]', 'fail_under=80']), [2]);
  assert.deepEqual(textHits(py, 'setup.cfg', ['[coverage:report]', 'fail_under: 80']), [2]);
  assert.deepEqual(textHits(py, 'pyproject.toml', ['# fail_under = 90', 'fail_under_total = 1', 'show_missing = true']), []);
  const js = byLang('coverage-threshold', 'typescript');
  assert.deepEqual(textHits(js, 'vitest.config.ts', ['coverage: { thresholds: { lines: 80 } }']), [1]);
  assert.deepEqual(textHits(js, 'package.json', ['"jest": { "coverageThreshold": { "global": {} } }']), [1]);
  assert.deepEqual(textHits(js, 'tsconfig.json', ['"thresholds": 1']), []);
});

test('TypeScript strict: "strict": true outside a comment, or an extends of @tsconfig/strictest', () => {
  const ts = byLang('strict-types', 'typescript');
  const fires = (line, file = 'tsconfig.json') => textHits(ts, file, [line]).length > 0;
  for (const line of [
    '    "strict": true,', '{"compilerOptions":{"strict": true}}', '  "extends": "@tsconfig/strictest/tsconfig.json",',
    '  "extends": ["@tsconfig/node20/tsconfig.json", "@tsconfig/strictest/tsconfig.json"],', '    "@tsconfig/strictest/tsconfig.json",',
    '  "extends": "@tsconfig/strictest",', '    "strict": true // keep',
  ]) assert.ok(fires(line), 'should fire: ' + line);
  for (const line of [
    '    // "strict": true,', '  /* "strict": true */', '    "strict": false,', '    "strictNullChecks": true,',
    '  "extends": "@tsconfig/recommended/tsconfig.json"', '  "extends": "@tsconfig/node20/tsconfig.json"', '  // "extends": "@tsconfig/strictest/tsconfig.json"',
    '  "types": ["strictest"]',
  ]) assert.ok(!fires(line), 'should not fire: ' + line);
  assert.ok(fires('"strict": true', 'packages/a/tsconfig.build.json'));
  assert.ok(!fires('"strict": true', 'package.json'));
  assert.ok(!fires('"strict": true', 'tsconfig.json.bak'));
});

test('mypy strict: only inside [tool.mypy] of pyproject.toml, or [mypy] of mypy.ini and setup.cfg', () => {
  const mypy = variant('strict-types', (v) => v.label === 'mypy strict');
  assert.deepEqual(textHits(mypy, 'pyproject.toml', ['[tool.mypy]', 'python_version = "3.12"', 'strict = true']), [3]);
  assert.deepEqual(textHits(mypy, 'pyproject.toml', ['[tool.mypy]', 'strict = true # all checks']), [2]);
  assert.deepEqual(textHits(mypy, 'mypy.ini', ['[mypy]', 'strict = True']), [2]);
  assert.deepEqual(textHits(mypy, 'setup.cfg', ['[tool:pytest]', 'strict = true', '[mypy]', 'strict = yes']), [4]);
  // pytest's own "strict" option and other sections are not mypy
  assert.deepEqual(textHits(mypy, 'pyproject.toml', ['[tool.pytest.ini_options]', 'strict = true']), []);
  assert.deepEqual(textHits(mypy, 'pyproject.toml', ['[tool.mypy]', 'python_version = "3.12"', '', '[tool.pytest.ini_options]', 'strict = true']), []);
  assert.deepEqual(textHits(mypy, 'pyproject.toml', ['[[tool.mypy.overrides]]', 'module = "x"', 'strict = true']), []);
  assert.deepEqual(textHits(mypy, 'mypy.ini', ['[mypy]', '[mypy-numpy.*]', 'strict = True']), []);
  assert.deepEqual(textHits(mypy, 'setup.cfg', ['strict = true']), []);
  assert.deepEqual(textHits(mypy, 'pyproject.toml', ['[tool.mypy]', 'strict = false']), []);
  // each file type has its own section name
  assert.deepEqual(textHits(mypy, 'pyproject.toml', ['[mypy]', 'strict = true']), []);
  assert.deepEqual(textHits(mypy, 'mypy.ini', ['[tool.mypy]', 'strict = true']), []);
});

test('matchTextLines: no section means every line, a section means its own lines', () => {
  const plain = { file: /x/, match: /^a = 1$/ };
  assert.deepEqual(matchTextLines(plain, ['a = 1', 'b', 'a = 1']), [1, 3]);
  const sectioned = { file: /x/, section: /^\[s\]\s*(?:#.*)?$/, match: /^a = 1$/ };
  assert.deepEqual(matchTextLines(sectioned, ['a = 1', '[s]', 'a = 1', '[t]', 'a = 1', '[s] # again', 'a = 1']), [3, 7]);
  // an array element that holds a comma is not a header
  assert.deepEqual(matchTextLines(sectioned, ['[s]', 'xs = [', '  ["a", "b"],', '  "c"', ']', 'a = 1']), [6]);
  assert.deepEqual(matchTextLines(sectioned, []), []);
});

test('pinned toolchain: pins per language; a range, packageManager and a tasks-only mise.toml pin nothing', () => {
  const node = variant('pinned-toolchain', (v) => v.language === 'typescript');
  const python = variant('pinned-toolchain', (v) => v.language === 'python');
  const rust = variant('pinned-toolchain', (v) => v.language === 'rust');
  for (const v of CHECKS.find((c) => c.id === 'pinned-toolchain').variants) {
    assert.notEqual(v.language, 'any', v.label + ': a pin is per language');
    assert.ok(!v.files?.some((re) => re.test('mise.toml') || re.test('.tool-versions')), v.label + ': a mise.toml file alone is not a pin');
  }
  const fileHit = (v, p) => v.files.some((re) => re.test(p));
  for (const p of ['.nvmrc', '.node-version', 'apps/web/.nvmrc']) assert.ok(fileHit(node, p), p);
  assert.ok(fileHit(python, '.python-version') && !fileHit(python, '.nvmrc'));
  for (const p of ['rust-toolchain', 'rust-toolchain.toml']) assert.ok(fileHit(rust, p), p);
  assert.ok(!fileHit(rust, 'rust-toolchain.toml.bak'));
  // .tool-versions
  assert.deepEqual(textHits(node, '.tool-versions', ['nodejs 20.11.0', 'python 3.12']), [1]);
  assert.deepEqual(textHits(node, '.tool-versions', ['node 20']), [1]);
  assert.deepEqual(textHits(node, '.tool-versions', ['# node 20', 'nodemon 1']), []);
  assert.deepEqual(textHits(python, '.tool-versions', ['node 20', 'python 3.12.1']), [2]);
  assert.deepEqual(textHits(rust, '.tool-versions', ['rust 1.80.0']), [1]);
  // mise [tools]
  assert.deepEqual(textHits(node, 'mise.toml', ['[tools]', 'node = "20"']), [2]);
  assert.deepEqual(textHits(node, '.mise.toml', ['[tools]', '"node" = "lts"']), [2]);
  assert.deepEqual(textHits(python, 'mise.toml', ['[tools]', 'node = "20"', 'python = { version = "3.12" }']), [3]);
  assert.deepEqual(textHits(rust, 'mise.toml', ['[tools]', 'rust = "1.80"']), [2]);
  assert.deepEqual(textHits(node, 'mise.toml', ['[tools]', 'python = "3.12"']), []);
  assert.deepEqual(textHits(node, 'mise.toml', ['[tasks.check]', 'run = "node --test"', '[tasks.node]', 'node = "x"']), []);
  assert.deepEqual(textHits(node, 'mise.toml', ['[env]', 'node = "20"']), []);
  // package.json: volta pins, engines and packageManager do not
  assert.deepEqual(textHits(node, 'package.json', ['  "volta": { "node": "20.11.0" }']), [1]);
  assert.deepEqual(textHits(node, 'package.json', ['  "engines": { "node": ">=18" }', '  "packageManager": "pnpm@9.1.0"']), []);
  assert.deepEqual(textHits(python, 'pyproject.toml', ['requires-python = ">=3.9"']), []);
  assert.equal(python.text.some((d) => d.file.test('pyproject.toml')), false);
});

test('the TypeScript smt variant is labelled with what it detects', () => {
  const v = variant('smt', (x) => x.language === 'typescript');
  assert.deepEqual(v.deps, ['z3-solver']);
  assert.ok(!/cvc5/i.test(v.label), v.label);
});

test('a format command without a check flag still matches: the audit reports where a tool is named', () => {
  const fmt = (language) => byLang('format', language).commands;
  accepts(fmt('typescript'), ['prettier --write .', 'prettier --check .', 'npx biome format src']);
  accepts(fmt('rust'), ['cargo fmt', 'cargo fmt --all -- --check', 'cargo +nightly fmt']);
  accepts(fmt('python'), ['black .', 'ruff format .']);
  rejects(fmt('typescript'), ['name: Run prettierrc check', 'dependencies: prettier-plugin-x']);
});

test('no command pattern backtracks for long on a long run of flags after a tool name', () => {
  const tools = ['node', 'python', 'python3', 'bash', 'sh', 'npm run', 'npm', 'pnpm', 'pnpm run', 'yarn', 'yarn run', 'bun run',
    'turbo run', 'make', 'just', 'cargo', 'cargo +nightly', 'mise run', 'mise', 'coverage report', 'cargo llvm-cov', 'trunk', 'uses:'];
  const tails = [' --a', ' -a', ' -a 1', ' --a=b', ' a/', ' --import -x', ' -r -x', ' "a"', ' --trace-warnings'].map((t) => t.repeat(40));
  const started = process.hrtime.bigint();
  for (const check of CHECKS) {
    for (const variant of check.variants) {
      for (const re of variant.commands ?? []) {
        for (const tool of tools) for (const tail of tails) re.test(tool + tail + ' zzz');
      }
    }
  }
  const ms = Number(process.hrtime.bigint() - started) / 1e6;
  // Linear patterns need a few milliseconds for all of this. One pattern that backtracks
  // exponentially on 40 flags does not finish in a lifetime, so the bound is far from both.
  assert.ok(ms < 5000, 'command patterns took ' + Math.round(ms) + ' ms');
});

test('the node --test pattern reads flags with and without a value', () => {
  const re = CHECKS.find((c) => c.id === 'tests').variants.find((v) => v.language === 'typescript').commands.find((r) => String(r).includes('--test'));
  for (const ok of ['node --test', 'node --import tsx --test src/a.test.ts', 'node -r ts-node/register --test', 'node --enable-source-maps --experimental-vm-modules --test', 'node --import=tsx --test']) {
    assert.ok(re.test(ok), ok);
  }
  for (const no of ['node index.mjs --test', 'node --trace-warnings index.mjs', 'node --testing', 'node a.js && foo --test', 'node --import --test']) {
    assert.ok(!re.test(no), no);
  }
});

test('tsconfig detectors ignore comments with state across lines, and keep comment marks inside strings', () => {
  const ts = CHECKS.find((c) => c.id === 'strict-types').variants.find((v) => v.language === 'typescript');
  const hits = (lines) => ts.text.flatMap((d) => matchTextLines(d, lines));
  assert.deepEqual(hits(['{', '  /*', '    "strict": true,', '  */', '  "compilerOptions": { "strict": false }', '}']), []);
  assert.deepEqual(hits(['{ /* off', '  "extends": "@tsconfig/strictest/tsconfig.json",', '  */ "compilerOptions": {} }']), []);
  assert.deepEqual(hits(['{', '  /* note */ "compilerOptions": { "strict": true }', '}']), [2]);
  assert.deepEqual(hits(['{ "x": "http://a//b /* c", "compilerOptions": { "strict": true } }']), [1]);
  assert.deepEqual(hits(['{ "x": "a\\"//b", "compilerOptions": { "strict": true } }']), [1]);
});

test('formal methods: checker runs match, and a download or a file name alone does not', () => {
  const cmds = (id) => CHECKS.find((c) => c.id === id).variants.flatMap((v) => v.commands ?? []);
  const hit = (id, text) => cmds(id).some((re) => re.test(text));
  for (const t of ['tlc specs/A.tla', 'run: tlc -workers 4 A', 'cd specs && tlc A', '"model": "tlc A"', './bin/tlc A', 'java -cp tla2tools.jar tlc2.TLC A', 'java -XX:+UseParallelGC -jar lib/tla2tools.jar A.tla', 'apalache-mc check A.tla', 'quint verify a.qnt', 'npx quint run a.qnt', 'quint test a.qnt']) {
    assert.ok(hit('model-checking', t), t);
  }
  for (const t of ['curl -LO https://example.com/tla2tools.jar', 'java -cp tla2tools.jar tlc2.SANY A.tla', 'make tlc', 'quint typecheck a.qnt', 'cat specs/tlc.cfg', 'name: tlc-check']) {
    assert.ok(!hit('model-checking', t), t);
  }
  for (const t of ['@tlc A.tla', '-@java -jar tla2tools.jar A']) assert.ok(hit('model-checking', t), t);
  assert.ok(!hit('proofs', 'npm i @lake/build'));
  for (const t of ['lake build', '@lake build', '@coqc A.v', '+dafny verify a.dfy', 'cd proofs && lake exe check', 'uses: leanprover/lean-action@v1', 'lean Cap.lean', 'coqc A.v', 'dafny verify a.dfy']) {
    assert.ok(hit('proofs', t), t);
  }
  for (const t of ['lake update', 'lake exe cache get', 'uses: leanprover/lean-action-fork@v1', 'cat Cap.lean', 'dafny format a.dfy', 'elan install leanprover/lean4']) assert.ok(!hit('proofs', t), t);
});

test('formal methods: P, Kani, CBMC, Rocq, Isabelle and Verus runs match; a path or another subcommand does not', () => {
  const cmds = (id) => CHECKS.find((c) => c.id === id).variants.flatMap((v) => v.commands ?? []);
  const hit = (id, text) => cmds(id).some((re) => re.test(text));
  for (const t of ['p check', 'run: p check -tc tcSingleClient', 'cd model && p check', 'cargo kani', 'cargo +nightly kani --harness h', 'kani src/lib.rs', 'uses: model-checking/kani-github-action@v1', 'cbmc main.c --bounds-check', 'cd proofs && cbmc harness.c']) {
    assert.ok(hit('model-checking', t), t);
  }
  for (const t of ['p compile', 'cd proofs/cbmc', 'cat cbmc.log', 'make cbmc', 'rm -rf p check', 'kani-version', 'echo kani']) {
    assert.ok(!hit('model-checking', t), t);
  }
  for (const t of ['rocq compile A.v', 'rocq c A.v', 'isabelle build -D .', 'cargo verus verify', 'verus src/main.rs']) assert.ok(hit('proofs', t), t);
  for (const t of ['rocq makefile -f _RocqProject', 'isabelle jedit', 'verus --version', 'cat ROOT']) assert.ok(!hit('proofs', t), t);
});

test('formal methods: a Kani table or cfg in Cargo.toml counts; a .p, ROOT or .thy file alone has no file detector', () => {
  const kani = CHECKS.find((c) => c.id === 'model-checking').variants.find((v) => v.label === 'Kani');
  const hits = (lines) => kani.text.flatMap((d) => matchTextLines(d, lines));
  assert.deepEqual(hits(['[package]', 'name = "x"', '[package.metadata.kani]', 'flags = {}']), [3]);
  assert.deepEqual(hits(['[lints.rust]', "unexpected_cfgs = { level = 'warn', check-cfg = ['cfg(kani)'] }"]), [2]);
  assert.deepEqual(hits(['[dependencies]', 'kanidm = "1"']), []);
  const files = CHECKS.filter((c) => c.group === 'formal-methods').flatMap((c) => c.variants.flatMap((v) => v.files ?? []));
  for (const path of ['src/main.p', 'ROOT', 'thy/A.thy', 'docs/ROOT']) assert.ok(!files.some((re) => re.test(path)), path);
  for (const path of ['_RocqProject', 'theories/_CoqProject']) assert.ok(files.some((re) => re.test(path)), path);
});

test('formal methods: a Make recipe prefix before a new formal tool still counts', () => {
  const cmds = (id) => CHECKS.find((c) => c.id === id).variants.flatMap((v) => v.commands ?? []);
  const hit = (id, text) => cmds(id).some((re) => re.test(text));
  for (const t of ['@p check', '-cbmc main.c', '@kani src/lib.rs']) assert.ok(hit('model-checking', t), t);
  for (const t of ['@rocq compile A.v', '@isabelle build -D .', '@verus src/main.rs']) assert.ok(hit('proofs', t), t);
  assert.ok(!hit('proofs', 'npx @x.y@rocq compile'), 'a word before "@"');
});
