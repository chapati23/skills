import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { checkInvariants } from './invariants.mjs';
import { CI_PATH, NIGHTLY_PATH, renderWorkflows } from './render-workflows.mjs';
import { renderRepoFiles } from './render-files.mjs';

const SHA = (c) => c.repeat(40);
const VERSIONS = {
  entries: {
    'action:actions/checkout': { version: 'v7.0.1', sha: SHA('a') },
    'action:actions/cache': { version: 'v5.0.3', sha: SHA('b') },
    'action:jdx/mise-action': { version: 'v5.2.7', sha: SHA('c') },
    'action:actions/upload-artifact': { version: 'v7.0.2', sha: SHA('d') },
    'mise:mise': { version: '2026.11.6' },
  },
};

function discovery(shape = 'typescript', layout = 'public-parallel') {
  return {
    repo: { full_name: 'o/r', default_branch: 'main' }, layout, shape, supported: true,
    facts: { e2e: 'playwright' }, declared_stack: [],
  };
}

function setup({ shape, layout, pinning = 'lockfile' } = {}) {
  const d = discovery(shape, layout);
  const { files } = renderWorkflows({ discovery: d, versions: VERSIONS, options: { pinning } });
  return { d, files, pinning };
}

// Apply a text edit to one file and return the rules that fail.
function rulesAfter(edit, { file = CI_PATH, ...opts } = {}) {
  const { d, files, pinning } = setup(opts);
  const text = files.get(file);
  const changed = edit(text);
  assert.notEqual(changed, text, 'the edit must change the file');
  files.set(file, changed);
  return checkInvariants({ files, discovery: d, options: { pinning } }).errors.map((e) => e.rule);
}

function replaceOnce(from, to) {
  return (t) => {
    assert.ok(t.includes(from), `text contains ${JSON.stringify(from)}`);
    return t.replace(from, to);
  };
}

test('a clean render has no errors in every shape, layout and pinning mode', () => {
  for (const shape of ['typescript', 'docs-repo', 'python', 'rust']) {
    for (const layout of ['public-parallel', 'private-compact']) {
      for (const pinning of ['lockfile', 'sha']) {
        const { d, files } = setup({ shape, layout, pinning });
        assert.deepEqual(checkInvariants({ files, discovery: d, options: { pinning } }).errors, [], `${shape} ${layout} ${pinning}`);
      }
    }
  }
});

const MUTATIONS = [
  ['managed-header', replaceOnce('# Managed by ci-setup', '# Edited')],
  ['parse', replaceOnce('name: ci\n', 'name: &a ci\n')],
  ['placeholder', replaceOnce('name: ci\n', 'name: __LEFT__\n')],
  ['triggers', replaceOnce('  workflow_dispatch: {}\n', '  workflow_dispatch: {}\n  pull_request_target: {}\n')],
  ['triggers', replaceOnce('  workflow_dispatch: {}\n', '  workflow_dispatch: {}\n  merge_group: {}\n')],
  ['triggers', replaceOnce('    types: [opened, synchronize, reopened, ready_for_review, edited]\n', '    types: [opened]\n    branches: [main]\n')],
  // Without edited, a base change starts no run and the PR keeps the ci-ok of its old base.
  ['triggers', replaceOnce('ready_for_review, edited]', 'ready_for_review]')],
  // A bare key gets GitHub's default types (no edited); a missing block gives no PR run at all.
  ['triggers', replaceOnce('  pull_request:\n    types: [opened, synchronize, reopened, ready_for_review, edited]\n', '  pull_request:\n')],
  ['triggers', replaceOnce('  pull_request:\n    types: [opened, synchronize, reopened, ready_for_review, edited]\n', '')],
  ['triggers', replaceOnce('[opened, synchronize, reopened, ready_for_review, edited]', '[opened, reopened, ready_for_review, edited]')],
  ['triggers', replaceOnce('    branches: [main]\n', '    branches: [main, dev]\n')],
  ['schedule', replaceOnce('  workflow_dispatch: {}\n', '  workflow_dispatch: {}\n  schedule:\n    - cron: \'17 3 * * *\'\n')],
  ['permissions', replaceOnce('permissions: {}\ndefaults', 'permissions:\n  contents: read\ndefaults')],
  ['permissions', replaceOnce('    timeout-minutes: 20\n    permissions:\n      contents: read\n', '    timeout-minutes: 20\n')],
  ['untrusted-context', replaceOnce('run: mise run secrets', 'run: echo "${{ github.event.pull_request.title }}"')],
  ['untrusted-context', replaceOnce('run: mise run secrets', 'run: echo "${{ github.head_ref }}"')],
  ['timeout', replaceOnce('    timeout-minutes: 20\n', '')],
  ['timeout', replaceOnce('    timeout-minutes: 5\n    permissions:\n      contents: read\n    outputs', '    timeout-minutes: 20\n    permissions:\n      contents: read\n    outputs')],
  ['checkout', (t) => t.replace(/persist-credentials: false/g, 'persist-credentials: true')],
  ['pinning', replaceOnce('actions/checkout@v7.0.1', 'actions/checkout@v7')],
  ['pinning', replaceOnce('actions/checkout@v7.0.1', `actions/checkout@${SHA('a')}`)],
  ['concurrency', replaceOnce("format('pr-{0}', github.event.pull_request.number) || github.run_id", 'github.ref')],
  ['concurrency', replaceOnce("  cancel-in-progress: ${{ github.event_name == 'pull_request' }}", '  cancel-in-progress: true')],
  // The edit special case that the live run of 2026-12-14 proved wrong: an edit run in its own
  // group that cancels nothing (references/general.md, "Title and body edits").
  ['concurrency', replaceOnce("  cancel-in-progress: ${{ github.event_name == 'pull_request' }}", "  cancel-in-progress: ${{ github.event_name == 'pull_request' && !(github.event.action == 'edited' && !github.event.changes.base) }}")],
  ['concurrency', replaceOnce("pull_request' && format(", "pull_request' && !(github.event.action == 'edited' && !github.event.changes.base) && format(")],
  ['cache', replaceOnce("        if: github.event_name == 'push' && github.ref", "        if: github.ref")],
  ['cache', replaceOnce('          cache: false\n      - name: install\n        run: mise run install\n      - name: unit', '          cache: true\n      - name: install\n        run: mise run install\n      - name: unit')],
  ['mise', replaceOnce('          version: 2026.11.6\n          install: true\n          cache: false\n      - name: install\n        run: mise run install\n      - name: unit',
    '          install: true\n          cache: false\n      - name: install\n        run: mise run install\n      - name: unit')],
  ['install-guard', replaceOnce("      - name: install\n        if: ${{ !cancelled() && needs.classify.outputs.code == 'true' }}\n", '      - name: install\n')],
  ['artifact', replaceOnce('retention-days: 3', 'retention-days: 30')],
  ['runner', replaceOnce('runs-on: ubuntu-24.04', 'runs-on: ubuntu-22.04')],
  ['runner', replaceOnce('runs-on: ubuntu-24.04', 'runs-on: ubuntu-latest')],
  ['runner', replaceOnce('runs-on: ubuntu-24.04', 'runs-on: macos-15')],
  ['ci-ok', replaceOnce('    name: ci-ok\n', '    name: ${{ github.job }}\n')],
  // An edit run whose suite holds no check run named ci-ok blocks a green PR until the next push.
  ['ci-ok', replaceOnce('    name: ci-ok\n', "    name: ${{ (github.event.action == 'edited' && !github.event.changes.base) && 'no CI run (title or body edit)' || 'ci-ok' }}\n")],
  // A skipped flags job skips every job, and the edit run then evaluates nothing.
  ['ci-ok', replaceOnce('    name: classify\n', "    name: classify\n    if: ${{ !(github.event.action == 'edited' && !github.event.changes.base) }}\n")],
  ['ci-ok', replaceOnce('      - name: Evaluate needed jobs\n', "      - name: Evaluate needed jobs\n        if: ${{ !(github.event.action == 'edited' && !github.event.changes.base) }}\n")],
  // A skipped ci-ok counts as passed, so an edit would make a failing PR mergeable (variant V3).
  ['ci-ok', replaceOnce('    if: always()\n', "    if: always() && !(github.event.action == 'edited' && !github.event.changes.base)\n")],
  ['event-action', replaceOnce('    name: lint\n', "    name: lint\n    if: github.event.action != 'edited'\n")],
  ['event-action', replaceOnce('      - name: unit\n', "      - name: unit\n        if: github.event.action != 'edited'\n")],
  ['event-action', replaceOnce('    name: lint\n', "    name: lint\n    if: github.event['action'] != 'edited'\n")],
  ['ci-ok', replaceOnce('    if: always()\n', '')],
  ['ci-ok', replaceOnce('needs: [classify, lint, test, e2e, workflows]', 'needs: [classify, lint, test, e2e]')],
  ['ci-ok', (t) => t.replace(/(    needs: \[classify, lint, test, e2e, workflows\]\n    runs-on: )ubuntu-latest/, '$1ubuntu-24.04')],
  ['ci-ok', replaceOnce('      - name: Require a trusted author for fork PRs', '      - name: Something else')],
  ['ci-ok', replaceOnce("        if: github.event_name == 'pull_request'\n        env:\n          HEAD_REPO", "        if: github.event_name == 'never'\n        env:\n          HEAD_REPO")],
  ['ci-ok', replaceOnce("        if: github.event_name == 'pull_request'\n        env:\n          HEAD_REPO", '        env:\n          HEAD_REPO')],
  ['ci-ok', replaceOnce('      - name: Require a trusted author for fork PRs\n', '      - name: Require a trusted author for fork PRs\n        continue-on-error: true\n')],
  ['ci-ok', replaceOnce('      - name: Evaluate needed jobs\n', '      - name: Evaluate needed jobs\n        continue-on-error: true\n')],
  ['ci-ok', replaceOnce('      - name: Evaluate needed jobs\n', "      - name: Evaluate needed jobs\n        if: github.event_name == 'never'\n")],
  ['ci-ok', replaceOnce('    if: always()\n', '    if: always()\n    continue-on-error: true\n')],
  ['ci-ok', replaceOnce('{"test": "code", "e2e": "e2e", "workflows": "workflows"}', '{"test": "code", "e2e": "e2e", "workflows": "workflows", "lint": "code"}')],
  ['ci-ok', replaceOnce('{"test": "code", "e2e": "e2e", "workflows": "workflows"}', '{"test": "code", "e2e": "e2e"}')],
  ['lock-extension', replaceOnce('--pin v0.4.1', '--pin v0.5.1')],
  ['lock-extension', (t) => t.replace(/      - name: verify gh-actions-lock\n        run: [^\n]*\n/, '')],
  ['lock-extension', (t) => t.replace(/39deb2fe[0-9a-f]+/, 'f'.repeat(64))],
  ['pnpm-exec', replaceOnce('run: pnpm exec playwright install', 'run: npm exec -- playwright install')],
  ['pnpm-exec', replaceOnce('run: pnpm exec playwright install', 'run: npm exec --no -- playwright install')],
  ['gate-map-parity', replaceOnce('      - name: test baseline\n        if: ${{ !cancelled() }}\n        run: mise run test-baseline\n', '')],
  ['secrets', replaceOnce('      GH_TOKEN: ${{ github.token }}', '      ALL: ${{ toJSON(secrets) }}')],
  // A push scans the pushed range: the flags step passes github.event.before and checks it first.
  ['secret-scan', (t) => t.replace(/ *PUSH_BEFORE: \$\{\{ github\.event\.before \}\}\n/, '')],
  ['secret-scan', replaceOnce('push_base="$PUSH_BEFORE"', 'push_base=""')],
  ['secret-scan', replaceOnce('git cat-file -e "$PUSH_BEFORE^{commit}"', 'true')],
  ['secret-scan', replaceOnce('echo "push_base=$push_base"', 'true')],
  // The push base as SCAN_BASE: a secrets task that an earlier ci-setup wrote then scans only the range.
  ['secret-scan', replaceOnce('push_base="$PUSH_BEFORE"', 'base="$PUSH_BEFORE"')],
  ['secret-scan', replaceOnce('push_base="$PUSH_BEFORE"', 'push_base="$PUSH_BEFORE"; base="$PUSH_BEFORE"')],
  ['secret-scan', replaceOnce('SCAN_BASE: ${{ needs.classify.outputs.base }}', 'SCAN_BASE: ${{ github.event.before }}')],
  ['secret-scan', replaceOnce('SCAN_BASE: ${{ needs.classify.outputs.base }}', 'SCAN_BASE: ${{ needs.classify.outputs.push_base }}')],
  ['secret-scan', (t) => t.replace(/ *env:\n *SCAN_BASE: \$\{\{ needs\.classify\.outputs\.base \}\}\n *SCAN_PUSH_BASE: [^\n]*\n/, '')],
  ['secret-scan', replaceOnce('SCAN_PUSH_BASE: ${{ needs.classify.outputs.push_base }}', 'SCAN_PUSH_BASE: ${{ needs.classify.outputs.base }}')],
  ['secret-scan', (t) => t.replace(/ *SCAN_PUSH_BASE: \$\{\{ needs\.classify\.outputs\.push_base \}\}\n/, '')],
  ['secret-scan', (t) => t.replace(/ *push_base: \$\{\{ steps\.flags\.outputs\.push_base \}\}\n/, '')],
];

for (const [rule, edit] of MUTATIONS) {
  test(`rule ${rule} fires: ${edit.toString().slice(0, 90).replace(/\s+/g, ' ')}`, () => {
    assert.ok(rulesAfter(edit).includes(rule));
  });
}

test('private layout: the check job scans with the base of its own flags step', () => {
  for (const shape of ['python', 'rust']) {
    const opts = { shape, layout: 'private-compact' };
    assert.deepEqual(rulesAfter(replaceOnce('SCAN_BASE: ${{ steps.flags.outputs.base }}', 'SCAN_BASE: ""'), opts), ['secret-scan'], shape);
    assert.deepEqual(rulesAfter(replaceOnce('push_base="$PUSH_BEFORE"', 'push_base=""'), opts), ['secret-scan'], shape);
    // The old wiring: no push_base, and the push base as SCAN_BASE.
    assert.deepEqual(rulesAfter(replaceOnce('push_base="$PUSH_BEFORE"', 'base="$PUSH_BEFORE"'), opts), ['secret-scan', 'secret-scan'], shape);
    assert.deepEqual(rulesAfter(replaceOnce('SCAN_PUSH_BASE: ${{ steps.flags.outputs.push_base }}', 'SCAN_PUSH_BASE: ${{ needs.classify.outputs.push_base }}'), opts), ['secret-scan'], shape);
    // The check job has no classify job to read: needs.classify resolves to an empty value.
    assert.deepEqual(rulesAfter(replaceOnce('SCAN_BASE: ${{ steps.flags.outputs.base }}', 'SCAN_BASE: ${{ needs.classify.outputs.base }}'), opts), ['secret-scan'], shape);
  }
});

// The Rust job templates were written before every pull_request event ran the whole workflow.
test('rust, both layouts: ci-ok keeps its literal name and if: always(), and no job or step condition reads the event action', () => {
  const edit = "(github.event.action == 'edited' && !github.event.changes.base)";
  for (const layout of ['public-parallel', 'private-compact']) {
    const opts = { shape: 'rust', layout };
    const flagsJob = layout === 'private-compact' ? 'check' : 'classify';
    const rules = (e) => [...new Set(rulesAfter(e, opts))].sort();
    assert.deepEqual(rules(replaceOnce('    name: ci-ok\n', '    name: ${{ github.job }}\n')), ['ci-ok'], layout);
    assert.deepEqual(rules(replaceOnce('    name: ci-ok\n', `    name: \${{ ${edit} && 'no CI run (title or body edit)' || 'ci-ok' }}\n`)), ['ci-ok'], layout);
    assert.deepEqual(rules(replaceOnce('    if: always()\n', `    if: always() && !${edit}\n`)), ['ci-ok', 'event-action'], layout);
    // The guard that the Rust check job had: a skipped flags job evaluates nothing on an edit.
    assert.deepEqual(rules(replaceOnce(`    name: ${flagsJob}\n`, `    name: ${flagsJob}\n    if: \${{ !${edit} }}\n`)), ['ci-ok', 'event-action'], layout);
    assert.deepEqual(rules(replaceOnce('      - name: dependency audit\n        if: ${{ ', "      - name: dependency audit\n        if: ${{ github.event.action != 'edited' && ")), ['event-action'], layout);
  }
});

test('every shape: the secrets task scans the range from SCAN_BASE or SCAN_PUSH_BASE, stops when it fails, and scans the whole tree without SCAN_BASE', () => {
  for (const shape of ['typescript', 'python', 'docs-repo', 'rust']) {
    const mise = readFileSync(new URL(`../../assets/templates/files/mise.${shape}.toml`, import.meta.url), 'utf8');
    const rules = (text) => checkInvariants({ files: new Map([['mise.toml', text]]), discovery: discovery(shape) }).errors
      .filter((e) => e.rule === 'secret-scan').map((e) => e.file);
    assert.deepEqual(rules(mise), [], shape);
    // A push that scans only its range misses a secret that already sits in an unchanged file.
    assert.deepEqual(rules(replaceOnce('if [ -z "${SCAN_BASE:-}" ]; then gitleaks dir', 'if false; then gitleaks dir')(mise)), ['mise.toml'], shape);
    // A task that ignores SCAN_PUSH_BASE drops the scan of the pushed range.
    assert.deepEqual(rules(replaceOnce('from="${SCAN_BASE:-${SCAN_PUSH_BASE:-}}";', 'from="${SCAN_BASE:-}";')(mise)), ['mise.toml'], shape);
    // Without the stop, a failed probe of the range falls through to a passing task.
    assert.deepEqual(rules(replaceOnce(' || exit; fi;', '; fi;')(mise)), ['mise.toml'], shape);
  }
});

test('public layout: the lint job scans with the base output of the classify job', () => {
  // The lint job has no flags step: steps.flags resolves to an empty value.
  for (const shape of ['typescript', 'python', 'docs-repo', 'rust']) {
    assert.deepEqual(rulesAfter(replaceOnce('SCAN_BASE: ${{ needs.classify.outputs.base }}', 'SCAN_BASE: ${{ steps.flags.outputs.base }}'), { shape }), ['secret-scan'], shape);
  }
});

test('python: the uv cache prune follows the cache-save rules', () => {
  const opts = { shape: 'python' };
  const pushIf = "github.event_name == 'push' && github.ref == format('refs/heads/{0}', github.event.repository.default_branch)";
  assert.deepEqual(rulesAfter(replaceOnce(`        if: ${pushIf}\n        run: mise exec -- uv cache prune --ci`, '        run: mise exec -- uv cache prune --ci'), opts), ['cache']);
  // A prune step in the test job, which never saves the cache.
  const moved = (t) => t.replace('      - name: unit\n', `      - name: prune\n        if: ${pushIf}\n        run: mise exec -- uv cache prune --ci\n      - name: unit\n`);
  assert.deepEqual(rulesAfter(moved, opts), ['cache']);
});

test('python: every Python tool in mise.toml runs through uv run --locked with the install selection, and uv sync passes --locked', () => {
  const d = { ...discovery('python'), facts: {} };
  const errorsFor = (mise) => checkInvariants({ files: new Map([['mise.toml', mise]]), discovery: d }).errors
    .filter((e) => e.rule === 'uv-locked').map((e) => e.message);
  const good = [
    'run = "uv sync --locked --all-extras --all-groups"',
    'run = ["uv run --locked --all-extras --all-groups ruff format --check", "uv run --locked --all-groups --all-extras ruff check"]',
    'run = \'uv run --locked --all-extras --all-groups pytest -m "not integration" || [ $? -eq 5 ]\'',
    'description = "pytest and mypy are named here, outside a run line"',
  ].join('\n');
  assert.deepEqual(errorsFor(good), []);
  assert.equal(errorsFor('run = "ruff check"').length, 1);
  assert.equal(errorsFor('run = "uv run mypy ."').length, 1);
  assert.equal(errorsFor('run = ["uv run --locked ruff format --check", "uv run --frozen ruff check"]').length, 1);
  assert.equal(errorsFor('run = "uv sync --all-extras"').length, 1);
  assert.equal(errorsFor('run = "uv sync --locked && pytest"').length, 1);
  // uv run alone syncs only the default groups: a tool in another group or a workspace member is
  // missing until install runs. Each uv run passes the flags of the install task's uv sync.
  const install = 'run = "uv sync --locked --all-extras --all-groups --all-packages"';
  assert.equal(errorsFor(`${install}\nrun = "uv run --locked pytest"`).length, 1);
  assert.equal(errorsFor(`${install}\nrun = "uv run --locked --all-extras --all-groups mypy ."`).length, 1);
  assert.deepEqual(errorsFor(`${install}\nrun = "uv run --locked --all-packages --all-extras --all-groups mypy ."`), []);
  // uvx and uv tool run fetch a tool at run time, outside uv.lock.
  assert.equal(errorsFor('run = \'f=x; uvx pip-audit@2.10.1 --requirement "$f"\'').length, 1);
  assert.equal(errorsFor('run = "uvx ruff@0.17.5 check"').length, 1);
  assert.equal(errorsFor('run = "uv tool run --from foo bar"').length, 1);
  assert.equal(errorsFor('run = "uv  tool  run ty check"').length, 2);
  assert.deepEqual(errorsFor('run = \'uv export --frozen --quiet && uv run --locked pip-audit --requirement "$f"\''), []);
  for (const tool of ['basedpyright', 'ty check', 'pip-audit -r x']) assert.equal(errorsFor(`run = "${tool}"`).length, 1, tool);
  // The rule applies to the python stack only.
  const ts = checkInvariants({ files: new Map([['mise.toml', 'run = "ruff check"']]), discovery: discovery('typescript') });
  assert.deepEqual(ts.errors.filter((e) => e.rule === 'uv-locked'), []);
});

// The seeded Rust mise.toml, rendered from the fixture versions.
const FIXTURE_VERSIONS = JSON.parse(readFileSync(new URL('../../tests/fixtures/versions.json', import.meta.url), 'utf8'));
function rustMise(rust = {}) {
  const facts = { lint: 'clippy', tests: 'nextest', rust: { members: [{ path: '.', name: 'demo', lib: true, features: false }], toolchain: { kind: 'none' }, ...rust } };
  const d = { repo: { owner: 'o', name: 'r', full_name: 'o/r', visibility: 'public', default_branch: 'main' }, layout: 'public-parallel', shape: 'rust', supported: true, facts, declared_stack: [] };
  return { d, mise: renderRepoFiles({ discovery: d, versions: FIXTURE_VERSIONS, options: { now: '2026-11-25T00:00:00Z', cargo_toml: '' } }).files.get('mise.toml') };
}
// The rendered workflows with the given mise.toml.
function rustFiles(d, mise) {
  const files = renderWorkflows({ discovery: d, versions: VERSIONS, options: { pinning: 'lockfile' } }).files;
  files.set('mise.toml', mise);
  return files;
}
const rustRules = (d, mise) => [...new Set(checkInvariants({ files: rustFiles(d, mise), discovery: d }).errors.map((e) => e.rule))];

test('rust: the seeded mise.toml passes every rule, with a pinned toolchain and with a kept rust-toolchain.toml', () => {
  for (const rust of [{}, { toolchain: { kind: 'exact', channel: '1.90.0', file: 'rust-toolchain.toml' } }]) {
    const { d, mise } = rustMise(rust);
    assert.deepEqual(checkInvariants({ files: rustFiles(d, mise), discovery: d }).errors, [], JSON.stringify(rust));
  }
  // A command named in a description or a comment is not a task command.
  const { d, mise } = rustMise();
  assert.deepEqual(rustRules(d, mise.replace('[tasks.install]\n', '[tasks.install]\n# cargo update rewrites Cargo.lock\n').replace('description = "Download', 'description = "Not cargo install: download')), []);
});

const RUST_MUTATIONS = [
  ['cargo-locked', 'cargo clippy --locked', 'cargo clippy'],
  ['cargo-locked', 'cargo fetch --locked', 'cargo fetch'],
  ['cargo-locked', 'cargo deny --locked', 'cargo deny'],
  ['cargo-locked', 'cargo test --doc --locked', 'cargo test --doc'],
  ['cargo-locked', 'cargo-unaudited.mjs --locked', 'cargo-unaudited.mjs'],
  ['cargo-selection', 'cargo clippy --locked --workspace --all-features', 'cargo clippy --locked --all-features'],
  ['cargo-selection', 'cargo clippy --locked --workspace --all-features --all-targets', 'cargo clippy --locked --workspace --all-features'],
  ['cargo-selection', "--profile ci-setup --no-fail-fast --no-tests=pass -E 'kind(test)'", "--profile ci-setup --no-fail-fast --no-tests=pass -p demo -E 'kind(test)'"],
  ['cargo-selection', 'cargo deny --locked --workspace --all-features', 'cargo deny --locked --workspace --features=x'],
  ['cargo-selection', 'cargo test --doc --locked --workspace --all-features', 'cargo test --doc --locked --workspace --all-features --no-default-features'],
  ['cargo-selection', 'cargo-unaudited.mjs --locked --all-features', 'cargo-unaudited.mjs --locked'],
  ['cargo-clippy-deny', '-- -D warnings', '-- -W warnings'],
  ['cargo-clippy-deny', ' -- -D warnings"', '"'],
  ['cargo-refused', 'run = "cargo fetch --locked"', 'run = "cargo install --locked cargo-nextest"'],
  ['cargo-refused', 'run = "cargo fetch --locked"', 'run = "cargo update && cargo fetch --locked"'],
  ['cargo-refused', 'run = "cargo fetch --locked"', 'run = "cargo generate-lockfile; cargo fetch --locked"'],
  ['cargo-refused', '"cargo clippy --locked', '"cargo +nightly clippy --locked'],
  ['cargo-refused', 'run = "cargo fetch --locked"', 'run = "rustup component add clippy && cargo fetch --locked"'],
  ['cargo-refused', 'run = "cargo fetch --locked"', 'run = "RUSTUP_TOOLCHAIN=stable cargo fetch --locked"'],
  ['nextest-report', " --config-file .github/ci/nextest.toml --profile ci-setup --no-fail-fast --no-tests=pass -E 'kind(test)'", " --profile ci-setup --no-fail-fast --no-tests=pass -E 'kind(test)'"],
  ['nextest-report', "--profile ci-setup --no-fail-fast --no-tests=pass -E 'kind(test)'", "--profile default --no-fail-fast --no-tests=pass -E 'kind(test)'"],
  ['nextest-report', "--no-tests=pass -E 'kind(test)'", "-E 'kind(test)'"],
  ['nextest-report', 'r=reports/junit-integration.xml; rm -f "$j" "$r";', 'r=reports/junit-integration.xml; rm -f "$j";'],
  ['nextest-report', "-E 'kind(test)' || s=$?;", "-E 'kind(test)' || true;"],
  ['nextest-report', 's=1; }; fi; exit "$s"', 's=1; }; fi'],
  ['rust-toolchain-source', /^rust = .*$/m, 'rust = "1.99.1"'],
  ['rust-toolchain-source', 'version = "1.99.1", profile', 'version = "stable", profile'],
  ['rust-toolchain-source', 'profile = "minimal"', 'profile = "default"'],
  ['rust-toolchain-source', 'components = ["clippy", "rustfmt"]', 'components = ["clippy"]'],
  ['rust-toolchain-source', 'lockfile = true\n', 'lockfile = true\nidiomatic_version_file_enable_tools = ["rust"]\n'],
  ['rust-toolchain-source', /^rust = .*$/m, ''],
  ['rust-tool-backends', '"aqua:nextest-rs/nextest/cargo-nextest" = "0.9.151"', '"cargo:cargo-nextest" = "0.9.151"'],
  ['rust-tool-backends', '"aqua:EmbarkStudios/cargo-deny" = "0.20.2"', '"aqua:EmbarkStudios/cargo-deny" = "0.20.2"\n"ubi:EmbarkStudios/cargo-deny" = "0.20.2"'],
  ['rust-tool-backends', '"aqua:nextest-rs/nextest/cargo-nextest" = "0.9.151"', '"aqua:nextest-rs/nextest/cargo-nextest" = "latest"'],
  ['rust-tool-backends', '"aqua:nextest-rs/nextest/cargo-nextest" = "0.9.151"', '"aqua:nextest-rs/nextest/cargo-nextest" = "0.9.142"'],
  ['mise-toml', '[tasks.install]', '[tasks.install'],
];

for (const [rule, from, to] of RUST_MUTATIONS) {
  test(`rust rule ${rule} refuses: ${String(to).slice(0, 80)}`, () => {
    const { d, mise } = rustMise();
    const changed = mise.replace(from, to);
    assert.notEqual(changed, mise, `the seeded mise.toml contains ${from}`);
    assert.deepEqual(rustRules(d, changed), [rule]);
  });
}

test('rust rules apply to the rust stack only', () => {
  const { mise } = rustMise();
  const bad = mise.replace('cargo fetch --locked', 'cargo install cargo-nextest');
  for (const shape of ['typescript', 'python']) {
    const errs = checkInvariants({ files: new Map([['mise.toml', bad]]), discovery: { ...discovery(shape), facts: {} } }).errors;
    assert.deepEqual(errs.filter((e) => e.rule.startsWith('cargo') || e.rule.startsWith('rust') || e.rule.startsWith('nextest')), [], shape);
  }
});

test('trusted-author step must come before the evaluate step', () => {
  const rules = rulesAfter((t) => {
    const start = t.indexOf('      - name: Require a trusted author');
    const mid = t.indexOf('      - name: Evaluate needed jobs');
    return t.slice(0, start) + t.slice(mid) + t.slice(start, mid);
  });
  assert.ok(rules.includes('ci-ok'));
});

test('nightly rules: schedule minute 0, missing dispatch, concurrency', () => {
  assert.ok(rulesAfter(replaceOnce("'17 3 * * *'", "'0 3 * * *'"), { file: NIGHTLY_PATH }).includes('schedule'));
  assert.ok(rulesAfter(replaceOnce('  workflow_dispatch: {}\n', ''), { file: NIGHTLY_PATH }).includes('schedule'));
  assert.ok(rulesAfter(replaceOnce('  cancel-in-progress: false', '  cancel-in-progress: true'), { file: NIGHTLY_PATH }).includes('concurrency'));
  assert.ok(rulesAfter(replaceOnce('  lint-workflows:\n', '  ci-ok:\n'), { file: NIGHTLY_PATH }).includes('ci-ok-unique'));
});

test('private layout: only check may save the cache, at most 3 jobs, lock extension in check', () => {
  const opts = { layout: 'private-compact' };
  const extra = '\n  extra:\n    name: extra\n    runs-on: ubuntu-24.04\n    timeout-minutes: 5\n    permissions: {}\n    steps:\n      - run: echo\n';
  assert.ok(rulesAfter((t) => t.replace('\n  ci-ok:\n', `${extra}\n  ci-ok:\n`), opts).includes('job-count'));
  assert.ok(rulesAfter(replaceOnce('      - name: install gh-actions-lock\n        run: gh extension install github/gh-actions-lock --pin v0.4.1\n', ''), opts).includes('lock-extension'));
  assert.ok(rulesAfter(replaceOnce('mise run check:stack', 'mise run lint'), opts).includes('gate-map-parity'));
  assert.ok(rulesAfter(replaceOnce('    name: check\n', "    name: check\n    if: ${{ !(github.event.action == 'edited' && !github.event.changes.base) }}\n"), opts).includes('ci-ok'));
});

test('sha mode rejects semver tags and any gh-actions-lock use', () => {
  const opts = { pinning: 'sha' };
  assert.ok(rulesAfter((t) => t.replace(new RegExp(`@${SHA('a')} # v7.0.1`), '@v7.0.1'), opts).includes('pinning'));
  assert.ok(rulesAfter((t) => t.replace(new RegExp(`@${SHA('a')} # v7.0.1`), `@${SHA('a')}`), opts).includes('pinning'));
  assert.ok(rulesAfter(replaceOnce('      - name: workflow lint\n', '      - run: gh actions-lock --verify\n      - name: workflow lint\n'), opts).includes('lock-extension'));
});

test('docker images and reusable workflows need digests and shas', () => {
  const svc = "    services:\n      db:\n        image: postgres:17\n";
  assert.ok(rulesAfter(replaceOnce('    timeout-minutes: 20\n', `    timeout-minutes: 20\n${svc}`)).includes('pinning'));
  assert.ok(rulesAfter(replaceOnce('run: mise run secrets', 'uses: docker://alpine:3')).includes('pinning'));
});

test('local composite action that calls a remote action is refused', () => {
  const { d, files } = setup();
  files.set(CI_PATH, files.get(CI_PATH).replace('        run: mise run secrets', '        uses: ./.github/actions/setup'));
  files.set('.github/actions/setup/action.yml', "runs:\n  using: composite\n  steps:\n    - uses: actions/cache@v5.0.3\n");
  const rules = checkInvariants({ files, discovery: d, options: {} }).errors.map((e) => e.rule);
  assert.ok(rules.includes('composite'));
});

test('mise.toml: every Node tool runs through pnpm exec', () => {
  const { d, files } = setup();
  files.set('mise.toml', '[tasks.lint]\nrun = "pnpm exec biome ci --error-on-warnings ."\n[tasks.typecheck]\nrun = "pnpm exec tsc --noEmit"\n');
  assert.deepEqual(checkInvariants({ files, discovery: d, options: {} }).errors, []);
  files.set('mise.toml', '[tasks.typecheck]\nrun = "tsc --noEmit"\n[tasks.e2e]\nrun = ["vitest run"]\n');
  const errs = checkInvariants({ files, discovery: d, options: {} }).errors.filter((e) => e.rule === 'pnpm-exec');
  assert.equal(errs.length, 2);
});

test('mise.toml: an npm repo runs Node tools through npm exec --no --', () => {
  const { d } = setup();
  const npm = { ...d, facts: { ...d.facts, package_manager: 'npm' } };
  const { files } = renderWorkflows({ discovery: npm, versions: VERSIONS, options: { pinning: 'lockfile' } });
  files.set('mise.toml', '[tasks.lint]\nrun = "npm exec --no -- biome ci ."\n');
  assert.deepEqual(checkInvariants({ files, discovery: npm, options: {} }).errors, []);
  for (const bad of ['pnpm exec biome ci .', 'npm exec -- biome ci .']) {
    files.set('mise.toml', `[tasks.lint]\nrun = "${bad}"\n`);
    const errs = checkInvariants({ files, discovery: npm, options: {} }).errors.filter((e) => e.rule === 'pnpm-exec');
    assert.equal(errs.length, 1, bad);
  }
  files.delete('mise.toml');
  const ci = files.get(CI_PATH);
  files.set(CI_PATH, ci.replace('run: npm exec --no -- playwright install', 'run: npm exec -- playwright install'));
  assert.notEqual(files.get(CI_PATH), ci);
  assert.ok(checkInvariants({ files, discovery: npm, options: {} }).errors.some((e) => e.rule === 'pnpm-exec'));
});

test('a missing ci.yml and a bad discovery are reported, not thrown', () => {
  const { d, files } = setup();
  files.delete(CI_PATH);
  assert.ok(checkInvariants({ files, discovery: d, options: {} }).errors.some((e) => e.rule === 'files'));
  const bad = checkInvariants({ files: new Map(), discovery: { shape: 'empty', layout: 'public-parallel' }, options: {} });
  assert.ok(bad.errors.some((e) => e.rule === 'discovery'));
});
