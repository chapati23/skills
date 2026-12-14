// Unit tests for render.mjs and lib/render-files.mjs. The workflow renderer and the invariant
// checker are replaced through `deps`, so these tests isolate the repo-file logic.
// pipeline.test.mjs covers the real renderers end to end.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, matchesGlob } from 'node:path';
import { after, describe, test } from 'node:test';
import { classifyPaths, codeownersMatcher, runFixtures } from '../assets/ci/classify.mjs';
import { GATE_MAP, LAYOUTS, MANAGED_HEADER, MANIFEST_SCHEMA, MIN_AGE_DAYS, PROTECTED_PATHS } from './lib/constants.mjs';
import { ownedHash } from './lib/owned-hash.mjs';
import {
  AGENTS_END, AGENTS_START, biomeJson, fill, findTokens, mergeAgentsMd, mergeClaudeMd,
  renderRepoFiles, requiredKeys, TOOL_KEYS,
} from './lib/render-files.mjs';
import { isPrompt } from './discover.mjs';
import { REPORT_FILES } from '../assets/ci/test-baseline.mjs';
import { actionsUsed, GITIGNORE_ENTRIES, gitignoreEntries, main, missingGitignoreEntries, missingMiseTasks, REPORT_PATH } from './render.mjs';

const roots = [];
after(() => { for (const r of roots) rmSync(r, { recursive: true, force: true }); });

function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'ci-setup-render-'));
  roots.push(dir);
  return dir;
}

const NOW = '2026-11-25T00:00:00Z';

const VERSIONS = {
  schema: 1, now: NOW, min_age_days: 14,
  entries: {
    'mise:mise': { version: '2026.11.6', published: '2026-11-10T00:00:00Z' },
    'npm:pnpm': { version: '10.20.0', published: '2026-10-01T00:00:00Z' },
    'ghrelease:gitleaks/gitleaks': { version: 'v8.30.1', published: '2026-10-01T00:00:00Z' },
    'npm:markdownlint-cli2': { version: '0.24.1', published: '2026-10-01T00:00:00Z' },
    'ghrelease:rhysd/actionlint': { version: 'v1.7.12', published: '2026-03-30T00:00:00Z' },
    'ghrelease:zizmorcore/zizmor': { version: 'v1.32.0', published: '2026-11-02T00:00:00Z' },
    'ghrelease:koalaman/shellcheck': { version: 'v0.11.0', published: '2026-01-01T00:00:00Z' },
    'ghrelease:mvdan/sh': { version: 'v3.12.0', published: '2026-01-01T00:00:00Z' },
    'npm:@biomejs/biome': { version: '2.6.7', published: '2026-11-11T00:00:00Z' },
    'npm:typescript': { version: '6.0.3', published: '2026-10-14T00:00:00Z' },
    'npm:vitest': { version: '4.2.0', published: '2026-10-30T00:00:00Z' },
    'npm:jest-junit': { version: '16.0.0', published: '2026-06-01T00:00:00Z' },
    'ghrelease:astral-sh/uv': { version: '0.13.9', published: '2026-11-01T00:00:00Z' },
    // python_candidates: the newest old-enough release per requires-python value (versions.mjs).
    'pypi:pip-audit': { version: '2.10.1', published: '2026-06-10T00:00:00Z', python_candidates: [{ version: '2.10.1', requires_python: '>=3.9' }] },
    'pypi:ruff': { version: '0.17.5', published: '2026-11-05T00:00:00Z', python_candidates: [{ version: '0.17.5', requires_python: '>=3.7' }] },
    'pypi:mypy': { version: '2.4.1', published: '2026-10-28T00:00:00Z', python_candidates: [{ version: '2.4.1', requires_python: '>=3.10' }, { version: '1.19.1', requires_python: '>=3.9' }] },
    'pypi:pyright': { version: '1.1.414', published: '2026-09-10T00:00:00Z', python_candidates: [{ version: '1.1.414', requires_python: '>=3.7' }] },
    'pypi:basedpyright': { version: '1.40.0', published: '2026-10-01T00:00:00Z', python_candidates: [{ version: '1.40.0', requires_python: '>=3.9' }] },
    'pypi:pyrefly': { version: '1.5.0', published: '2026-11-01T00:00:00Z', python_candidates: [{ version: '1.5.0', requires_python: '>=3.9' }] },
    'pypi:ty': { version: '0.2.0', published: '2026-10-20T00:00:00Z', python_candidates: [{ version: '0.2.0', requires_python: '>=3.8' }] },
    'pypi:pytest': { version: '9.2.0', published: '2026-10-27T00:00:00Z', python_candidates: [{ version: '9.2.0', requires_python: '>=3.10' }, { version: '8.4.2', requires_python: '>=3.9' }] },
    'ghrelease:rust-lang/rust': { version: '1.99.1', published: '2026-10-16T00:00:00Z' },
    'ghrelease:nextest-rs/nextest?tag_prefix=cargo-nextest-': { version: '0.9.151', published: '2026-11-03T00:00:00Z' },
    'ghrelease:EmbarkStudios/cargo-deny': { version: '0.20.2', published: '2026-07-09T00:00:00Z' },
  },
  too_new: { 'ghext:github/gh-actions-lock': { latest: 'v0.5.1', published: '2026-11-20T00:00:00Z' } },
  unresolved: [],
};

function discovery({ shape = 'typescript', visibility = 'public', facts = {}, declared = [], agent = 'agent-bot', signals, repo = {} } = {}) {
  const tsFacts = {
    package_manager: 'pnpm', lockfile: 'pnpm-lock.yaml', lint: 'biome', tests: 'vitest',
    e2e: 'playwright', ui: true, languages: ['typescript'], llm: false, scripts: ['build', 'test'],
    node_version: '24', frameworks: ['react'], has_shell: false,
  };
  const pyFacts = {
    package_manager: null, lockfile: null, python_manager: 'uv', python_lockfile: 'uv.lock', typecheck: null,
    lint: 'ruff', tests: 'pytest', e2e: null, ui: false, languages: ['markdown', 'python'], llm: false, workspace: false,
  };
  const rsFacts = {
    package_manager: null, lockfile: null, lint: 'clippy', tests: 'nextest', e2e: null, ui: false, languages: ['rust'], llm: false,
    workspace: false, rust: rustFacts(),
  };
  const base = shape === 'typescript' ? tsFacts : shape === 'python' ? pyFacts : shape === 'rust' ? rsFacts
    : { languages: ['markdown'], has_shell: shape === 'docs-repo' };
  return {
    schema: 1,
    repo: {
      owner: 'octo', name: 'demo', full_name: 'octo/demo', visibility, owner_type: 'User',
      default_branch: 'main', admin: true, fork: false, archived: false, plan: 'free', empty: false,
      ...repo,
    },
    layout: visibility === 'public' ? LAYOUTS.PUBLIC : LAYOUTS.PRIVATE,
    workflows: { existing: [], owned: [], unowned: [], edited_owned: [] },
    stop: null,
    signals: signals ?? (shape === 'typescript' ? ['package.json', 'pnpm-lock.yaml'] : shape === 'python' ? ['pyproject.toml', 'uv.lock']
      : shape === 'rust' ? ['Cargo.lock', 'Cargo.toml'] : []),
    facts: { ...base, ...facts },
    shape,
    supported: true,
    unsupported_reason: null,
    declared_stack: declared,
    needs_question: shape === 'empty' && declared.length === 0,
    agent_account: { login: agent, candidates: agent ? [agent] : [] },
  };
}

// discovery.facts.rust as discover writes it for one binary package; `over` replaces keys.
function rustFacts(over = {}) {
  return {
    root_manifest: 'package', workspace: false,
    members: [{ path: '.', name: 'demo', lib: false, autotests: true, features: false, custom_harness: [], edition: '2024', rust_version: null }],
    lockfile: { present: true, tracked: true, ignored: false }, edition: '2024', rust_version: null, floor: '1.85.0',
    toolchain: { file: null, legacy: false, channel: null, kind: 'none', path: null, profile: null, components: [], targets: [] },
    cargo_config: null, lock_sources: { git: [], git_ssh: [], registries: [], sys: [] }, dependency_registries: [], path_outside: [],
    member_errors: [], platform_tests: [], nightly_features: [], doc_markdown: [],
    lints: [], deny_configs: [], audit_configs: [], supply_chain: false, nextest_config: false, clippy_configs: [],
    rustfmt_configs: [], makefile_toml: false, unreadable: [],
    ...over,
  };
}

function fakeAssets() {
  const dir = tempDir();
  for (const f of ['classify.mjs', 'gate.mjs', 'test-baseline.mjs', 'lint-skills.mjs', 'cargo-unaudited.mjs']) {
    writeFileSync(join(dir, f), `// fake ${f}\nconst __dirname_like = '__NOT_A_TOKEN_IN_COPIED_ASSET__';\n`);
  }
  for (const shape of ['typescript', 'docs-repo', 'python', 'rust']) {
    mkdirSync(join(dir, 'config', shape), { recursive: true });
    writeFileSync(join(dir, 'config', shape, 'classify.json'), JSON.stringify({ shape, gate: GATE_MAP[shape] }));
    writeFileSync(join(dir, 'config', shape, 'classify.fixtures.json'), JSON.stringify({ shape, rows: [] }));
  }
  return dir;
}

const CI_YML = `${MANAGED_HEADER}
name: ci
jobs:
  lint:
    steps:
      - uses: actions/checkout@v7.0.1
      - uses: actions/cache/restore@v5.0.0
      - uses: jdx/mise-action@v5.2.7
      - uses: "actions/checkout@v7.0.1"
      - uses: ./local-action
`;
const NIGHTLY_YML = `${MANAGED_HEADER}\nname: nightly\njobs:\n  e2e:\n    steps:\n      - uses: actions/upload-artifact@v7.0.2\n`;

function stubDeps({ invariantErrors = [], calls = [] } = {}) {
  return {
    assetsDir: fakeAssets(),
    workflowKeys: () => ['action:actions/checkout', 'action:jdx/mise-action'],
    renderWorkflows: ({ discovery: d, options }) => {
      calls.push({ fn: 'renderWorkflows', options });
      return {
        files: new Map([['.github/workflows/ci.yml', CI_YML], ['.github/workflows/nightly.yml', NIGHTLY_YML]]),
        jobs: {
          layout: d.layout, shape: d.shape, list: [{ id: 'ci-ok', workflow: 'ci.yml', needs: [], flag: null, skippable: false }],
          per_event: { docs_only: 3, source: 5, push: 6, nightly: 2 },
          unproven: d.shape === 'empty' ? ['test'] : [],
        },
      };
    },
    checkInvariants: ({ files }) => {
      calls.push({ fn: 'checkInvariants', paths: [...files.keys()] });
      return { errors: invariantErrors, warnings: [] };
    },
  };
}

async function run(disc, extra = [], { repoFiles = {}, deps = stubDeps(), work = tempDir(), versions = VERSIONS } = {}) {
  const repoDir = join(work, 'repo');
  const outDir = join(work, 'out');
  mkdirSync(repoDir, { recursive: true });
  for (const [p, c] of Object.entries(repoFiles)) {
    mkdirSync(join(repoDir, p, '..'), { recursive: true });
    writeFileSync(join(repoDir, p), c);
  }
  writeFileSync(join(work, 'd.json'), JSON.stringify(disc));
  writeFileSync(join(work, 'v.json'), JSON.stringify(versions));
  const stdout = [];
  const stderr = [];
  const code = await main(['render', '--discovery', join(work, 'd.json'), '--versions', join(work, 'v.json'),
    '--out', outDir, '--repo-dir', repoDir, '--now', NOW, '--skill-version', '0.1.0', ...extra],
  { deps, out: (s) => stdout.push(s), err: (s) => stderr.push(s) });
  const read = (p) => (existsSync(join(outDir, p)) ? readFileSync(join(outDir, p), 'utf8') : null);
  const report = read(REPORT_PATH) ? JSON.parse(read(REPORT_PATH)) : null;
  const manifest = read('.github/ci-setup.json') ? JSON.parse(read('.github/ci-setup.json')) : null;
  return { code, outDir, read, report, manifest, stdout, stderr: stderr.join('\n') };
}

function listFiles(dir, prefix = '') {
  const out = [];
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) out.push(...listFiles(p, `${prefix}${name}/`));
    else out.push(`${prefix}${name}`);
  }
  return out;
}

function assertNoTokens(outDir) {
  for (const rel of listFiles(outDir)) {
    if (/^\.github\/ci\/(classify|gate|test-baseline|lint-skills|cargo-unaudited)\.mjs$/.test(rel)) continue;
    const tokens = findTokens(readFileSync(join(outDir, rel), 'utf8'));
    assert.deepEqual(tokens, [], `${rel} has unreplaced tokens`);
  }
}

describe('render: typescript, public layout, lockfile mode', async () => {
  const r = await run(discovery());
  test('exits 0 and writes no unreplaced token', () => {
    assert.equal(r.code, 0, r.stderr);
    assertNoTokens(r.outDir);
  });
  test('mise.toml pins tools and defines every GATE_MAP task and the aggregates', () => {
    const mise = r.read('mise.toml');
    assert.match(mise, /^min_version = "2026\.11\.6"$/m);
    assert.match(mise, /^node = "24"$/m);
    assert.match(mise, /^pnpm = "10\.20\.0"$/m);
    assert.match(mise, /^gitleaks = "8\.30\.1"$/m);
    assert.match(mise, /^actionlint = "1\.7\.12"$/m);
    assert.match(mise, /^zizmor = "1\.32\.0"$/m);
    const tasks = new Set(Object.values(GATE_MAP.typescript).flat());
    assert.deepEqual(missingMiseTasks(mise, [...tasks, 'check:base', 'check:stack', 'check:fast', 'check']), []);
    assert.match(mise, /\[tasks\.check\]\ndescription = "[^"]+"\nrun = "node \.github\/ci\/gate\.mjs"/);
    assert.match(mise, /\[tasks\."check:base"\][^[]*run = \["mise run secrets", "mise run lint-docs", "mise run lint-workflows"\]/);
    assert.match(mise, /\[tasks\."check:stack"\][^[]*run = \["mise run install", "mise run lint", "mise run typecheck", "mise run test", "mise run test-integration", "mise run test-baseline", "mise run build"\]/);
    assert.match(mise, /run = \["actionlint", "zizmor --offline \.github\/workflows", "gh actions-lock --verify"\]/);
    assert.match(mise, /vitest run --project unit --passWithNoTests --reporter=default --reporter=github-actions --reporter=junit --outputFile\.junit=reports\/junit-unit\.xml/);
  });
  test('every Node tool in a mise task runs through pnpm exec', () => {
    const runs = r.read('mise.toml').split('\n').filter((l) => l.startsWith('run ='));
    for (const tool of ['biome', 'tsc', 'vitest', 'playwright']) {
      const lines = runs.filter((l) => new RegExp(`\\b${tool}\\b`).test(l));
      assert.ok(lines.length > 0, `${tool} task present`);
      for (const l of lines) assert.match(l, new RegExp(`pnpm exec ${tool}\\b`), l);
    }
  });
  test('biome.json: vcs settings and domains from facts', () => {
    const biome = JSON.parse(r.read('biome.json'));
    assert.deepEqual(biome.vcs, { enabled: true, clientKind: 'git', useIgnoreFile: true });
    assert.equal(biome.$schema, 'https://biomejs.dev/schemas/2.6.7/schema.json');
    assert.deepEqual(biome.linter.domains, { react: 'recommended', test: 'recommended', playwright: 'recommended' });
    // Biome 2.6 warns on `rules.recommended` and on a `dir/**` ignore, and the lint task fails on
    // warnings; `.mise/locks/` holds the committed mise lock sidecars, which Biome must not format
    // (`.mise/tasks/` stays linted).
    assert.deepEqual(biome.linter.rules, { preset: 'recommended' });
    assert.deepEqual(biome.files.includes, ['**', '!.github', '!.mise/locks']);
    assert.match(r.read('biome.json'), /^\t"vcs": \{$/m);
  });
  test('vitest.config.ts defines projects unit and integration', () => {
    const v = r.read('vitest.config.ts');
    assert.match(v, /name: "unit"/);
    assert.match(v, /name: "integration"/);
    // The test tasks pass the reporters; the config sets none (X4).
    assert.doesNotMatch(v, /reporters:/);
  });
  test('vitest.config.ts matches *.test.* only: Playwright specs (*.spec.ts) are not Vitest tests', () => {
    const v = r.read('vitest.config.ts');
    const includes = [...v.matchAll(/include: \[([\s\S]*?)\]/g)].map((m) => m[1]).join('\n');
    assert.match(includes, /\.test\./);
    assert.doesNotMatch(includes, /spec/);
    // Playwright's default scaffold is tests/example.spec.ts; it must stay out of both projects.
    assert.doesNotMatch(v, /\{test,spec\}|\{spec,test\}/);
  });
  test('dependabot.yml: github-actions and npm, each with the 14-day cooldown of versions.mjs, no reviewers', () => {
    const d = r.read('.github/dependabot.yml');
    assert.match(d, /package-ecosystem: github-actions/);
    assert.match(d, /package-ecosystem: npm/);
    // A shorter cooldown lets Dependabot propose a release that versions.mjs holds back as too new.
    assert.equal(MIN_AGE_DAYS, 14);
    assert.equal(d.match(/^ {6}default-days: 14$/gm).length, d.match(/package-ecosystem:/g).length);
    assert.doesNotMatch(d, /-days: (?!14$)\d+/m);
    assert.doesNotMatch(d, /reviewers/);
    assert.match(d, /groups:/);
  });
  test('CODEOWNERS lists protected paths for the owner and never the Agent account', () => {
    const c = r.read('.github/CODEOWNERS');
    assert.match(c, /^\/\.github\/\s+@octo$/m);
    assert.match(c, /^biome\.json\*\s+@octo$/m);
    assert.match(c, /^vitest\.config\.\*\s+@octo$/m);
    assert.doesNotMatch(c, /ruff\.toml/);
    assert.doesNotMatch(c, /agent-bot/);
  });
  test('SECURITY.md exists on a public repo', () => {
    assert.match(r.read('SECURITY.md'), /github\.com\/octo\/demo\/security\/advisories\/new/);
  });
  test('AGENTS.md section, CLAUDE.md and seeds', () => {
    const a = r.read('AGENTS.md');
    assert.ok(a.includes(AGENTS_START) && a.includes(AGENTS_END));
    assert.match(a, /## Build and test commands/);
    assert.match(a, /`mise run check`/);
    assert.match(a, /Never run `gh actions-lock`/);
    assert.match(a, /`\[skip ci\]`/);
    assert.match(a, /gh run rerun <id>/);
    // Every pull_request event runs the whole workflow; the newest suite decides the required check.
    assert.match(a, /A title or body edit, or a change of the PR's base branch, also starts a full CI run and cancels the running one/);
    assert.doesNotMatch(a, /`no CI run \(title or body edit\)`/);
    // --all skips a task whose flag the Classifier forces off; CODEOWNERS may live at the root
    // or in docs/ when render kept an existing file.
    assert.match(a, /`node \.github\/ci\/gate\.mjs --all`\. It skips a task whose Change flag the Classifier forces off/);
    assert.match(a, /protected path in the repository CODEOWNERS file/);
    assert.doesNotMatch(a, /`\.github\/CODEOWNERS`/);
    assert.doesNotMatch(a, /runs every task/);
    assert.equal(r.read('CLAUDE.md'), '@AGENTS.md\n');
    assert.match(r.read('.gitleaks.toml'), /\[extend\]\nuseDefault = true/);
    assert.equal(JSON.parse(r.read('.github/ci/test-baseline.json')).schema, 1);
    assert.deepEqual(JSON.parse(r.read('.github/ci/quarantine.json')).tests, []);
  });
  test('classifier assets copied for the stack', () => {
    assert.equal(JSON.parse(r.read('.github/ci/classify.json')).shape, 'typescript');
    assert.ok(r.read('.github/ci/classify.fixtures.json'));
    for (const f of ['classify.mjs', 'gate.mjs', 'test-baseline.mjs']) assert.ok(r.read(`.github/ci/${f}`), f);
    assert.equal(r.read('.github/ci/lint-skills.mjs'), null);
  });
  test('manifest: schema 3, owned hashes of workflows only, seeded list', () => {
    const m = r.manifest;
    assert.equal(m.schema, MANIFEST_SCHEMA);
    assert.equal(m.skill_version, '0.1.0');
    assert.equal(m.generated_at, NOW);
    assert.equal(m.layout, LAYOUTS.PUBLIC);
    assert.deepEqual(m.required_contexts, [{ context: 'ci-ok', integration_id: 15368 }]);
    assert.deepEqual(m.pinning, { mode: 'lockfile', gh_actions_lock: 'v0.4.1', lock_schema: 'v0.0.3', lock_path: '.github/workflows/actions.lock' });
    const sha = `sha256:${ownedHash(CI_YML)}`;
    assert.deepEqual(Object.keys(m.owned_files).sort(), ['.github/workflows/ci.yml', '.github/workflows/nightly.yml']);
    assert.equal(m.owned_files['.github/workflows/ci.yml'], sha);
    assert.ok(m.seeded_files.includes('mise.toml'));
    assert.ok(!m.seeded_files.includes('.github/workflows/ci.yml'));
    assert.deepEqual(m.unavailable, []);
    assert.deepEqual(Object.keys(m.timeouts), ['classify', 'lint', 'test', 'e2e', 'workflows', 'ci-ok']);
    assert.equal(m.agent_account.login, 'agent-bot');
  });
  test('render report: jobs, actions_used, too_new, skipped_existing', () => {
    assert.deepEqual(r.report.actions_used, ['actions/cache', 'actions/checkout', 'actions/upload-artifact', 'jdx/mise-action']);
    assert.ok(r.report.too_new['ghext:github/gh-actions-lock']);
    assert.deepEqual(r.report.skipped_existing, []);
    assert.equal(r.report.per_event.source, 5);
    assert.deepEqual(r.report.unavailable, []);
    assert.ok(Array.isArray(r.report.decisions));
  });
});

describe('render: typescript, private layout, sha mode', async () => {
  const r = await run(discovery({ visibility: 'private' }), ['--pinning', 'sha']);
  test('no SECURITY.md, no gh actions-lock, unavailable list', () => {
    assert.equal(r.code, 0, r.stderr);
    assertNoTokens(r.outDir);
    assert.equal(r.read('SECURITY.md'), null);
    assert.doesNotMatch(r.read('mise.toml'), /gh actions-lock/);
    assert.doesNotMatch(r.read('AGENTS.md'), /gh actions-lock/);
    assert.match(r.read('AGENTS.md'), /full commit SHA/);
    assert.equal(r.manifest.pinning.mode, 'sha');
    assert.ok(r.manifest.unavailable.includes('rulesets'));
    assert.ok(r.report.unavailable.includes('code scanning'));
    assert.deepEqual(Object.keys(r.manifest.timeouts), ['check', 'e2e', 'ci-ok']);
  });
});

describe('render: docs-repo shape', async () => {
  for (const visibility of ['public', 'private']) {
    const r = await run(discovery({ shape: 'docs-repo', visibility }));
    test(`${visibility}: docs tasks, no TypeScript files`, () => {
      assert.equal(r.code, 0, r.stderr);
      assertNoTokens(r.outDir);
      const mise = r.read('mise.toml');
      assert.deepEqual(missingMiseTasks(mise, [...Object.values(GATE_MAP['docs-repo']).flat(), 'check:base', 'check:stack', 'check:fast', 'check']), []);
      assert.deepEqual(missingMiseTasks(mise, ['install', 'typecheck']), ['install', 'typecheck']);
      assert.match(mise, /^shellcheck = "0\.11\.0"$/m);
      assert.match(mise, /^shfmt = "3\.12\.0"$/m);
      assert.match(mise, /\[tasks\."check:stack"\][^[]*run = \["mise run lint-shell", "mise run lint-skills"\]/);
      assert.equal(r.read('biome.json'), null);
      assert.equal(r.read('vitest.config.ts'), null);
      assert.doesNotMatch(r.read('.github/dependabot.yml'), /npm/);
      assert.doesNotMatch(r.read('.github/CODEOWNERS'), /biome/);
      assert.ok(r.read('.github/ci/lint-skills.mjs'));
      assert.equal(JSON.parse(r.read('.github/ci/classify.json')).shape, 'docs-repo');
      assert.equal(r.read('SECURITY.md') !== null, visibility === 'public');
      assert.ok(!r.report.decisions.some((d) => d.key === 'unchecked_code'));
    });
  }

  test('a Declared docs stack on a repo that holds code adds the needs_review decision unchecked_code', async () => {
    const disc = discovery({ shape: 'docs-repo', declared: ['docs'], facts: { weak_languages: ['python', 'typescript'] } });
    const r = await run({ ...disc, detected_shape: 'typescript' });
    assert.equal(r.code, 0, r.stderr);
    const d = r.report.decisions.find((x) => x.key === 'unchecked_code');
    assert.ok(d && d.needs_review, 'no unchecked_code decision');
    assert.match(d.value, /python, typescript/);
    assert.deepEqual(r.manifest.declared_stack, ['docs']);
    assert.deepEqual(r.manifest.acknowledged_languages, ['python', 'typescript']);
    assert.match(d.value, /does not warn about python, typescript$/);
    // No known language (detected shape "other"): the decision makes no claim about the Classifier.
    const other = await run({ ...discovery({ shape: 'docs-repo', declared: ['docs'] }), detected_shape: 'other' });
    const o = other.report.decisions.find((x) => x.key === 'unchecked_code');
    assert.ok(o && o.needs_review, 'no unchecked_code decision for shape other');
    assert.doesNotMatch(o.value, /Classifier/);
  });
});

describe('render: empty repo', async () => {
  test('without a Declared stack exits 3 and writes nothing', async () => {
    const r = await run(discovery({ shape: 'empty', signals: [] }));
    assert.equal(r.code, 3);
    assert.equal(r.report, null);
  });
  const r = await run(discovery({ shape: 'empty', signals: ['README.md'] }), ['--declared', 'typescript,docs']);
  test('--declared typescript,docs builds the TypeScript stack', () => {
    assert.equal(r.code, 0, r.stderr);
    assertNoTokens(r.outDir);
    assert.match(r.read('mise.toml'), /pnpm install --frozen-lockfile/);
    assert.match(r.read('mise.toml'), /pnpm run --if-present build/);
    assert.ok(r.read('biome.json'));
    assert.ok(r.read('vitest.config.ts'));
    // A dormant stack: no npm entry until package.json exists.
    assert.equal(r.report.dormant_stack, true);
    assert.doesNotMatch(r.read('.github/dependabot.yml'), /package-ecosystem: npm/);
    assert.deepEqual(r.manifest.declared_stack, ['typescript', 'docs']);
    assert.equal(r.manifest.stack, 'typescript');
    assert.deepEqual(r.manifest.unproven_jobs, ['test']);
    assert.deepEqual(r.report.unproven, ['test']);
  });
  test('a Declared stack with two code stacks is polyglot: a precondition failure', async () => {
    for (const declared of ['typescript,python', 'rust,typescript', 'python,rust,docs']) {
      const p = await run(discovery({ shape: 'empty' }), ['--declared', declared]);
      assert.equal(p.code, 3, declared);
    }
  });
  test('--declared python with no pyproject.toml is a dormant Python stack', async () => {
    const p = await run(discovery({ shape: 'empty', signals: ['README.md'] }), ['--declared', 'python']);
    assert.equal(p.code, 0, p.stderr);
    assert.equal(p.manifest.stack, 'python');
    assert.equal(p.report.dormant_stack, true);
    assert.deepEqual(p.report.dev_dependencies, []);
    assert.ok(p.report.decisions.some((x) => x.key === 'dormant_stack' && /no root pyproject\.toml/.test(x.value)));
    // No project yet: the dormant_stack decision says to pin the Python version later, with no needs_review flag.
    assert.ok(!p.report.decisions.some((x) => x.key === 'python_version'));
    assert.match(p.report.decisions.find((x) => x.key === 'dormant_stack').value, /uv python pin/);
    assert.ok(!p.report.decisions.find((x) => x.key === 'dormant_stack').needs_review);
    assert.match(p.read('mise.toml'), /uv sync --locked/);
    // The report names the dev tools that the user adds with the first manifest, from versions.json.
    assert.deepEqual(p.report.dormant_dev_tools.map((x) => x.name), ['ruff', 'mypy', 'pytest', 'pip-audit']);
    assert.equal(p.report.dormant_dev_tools[0].version, '0.17.5');
    assert.match(p.report.decisions.find((x) => x.key === 'dormant_stack').value, /dormant_dev_tools: ruff 0\.17\.5, mypy /);
    // No uv entry while no manifest exists: each Dependabot run of it would fail.
    const dependabot = p.read('.github/dependabot.yml');
    assert.match(dependabot, /package-ecosystem: github-actions/);
    assert.doesNotMatch(dependabot, /package-ecosystem: uv/);
    const dd = p.report.decisions.find((x) => x.key === 'dependabot_dormant');
    assert.ok(dd && dd.needs_review, JSON.stringify(dd));
    assert.match(dd.value, /no uv entry .*add this entry by hand/);
    assert.doesNotMatch(dd.value, /delete/);
  });
  // The decision gives the entry that a render with the manifest writes, so the owner adds it to
  // the existing file and replaces nothing.
  test('dependabot_dormant gives the exact entry of a non-dormant render, for each stack', async () => {
    const stacks = {
      python: [['--declared', 'python'], discovery({ shape: 'python' }), { 'pyproject.toml': '[project]\nname = "demo"\nrequires-python = ">=3.12"\n', 'uv.lock': uvLock('demo') }],
      typescript: [['--declared', 'typescript'], discovery(), { 'package.json': JSON.stringify({ devDependencies: { typescript: '6.0.3' } }) }],
      rust: [['--declared', 'rust'], discovery({ shape: 'rust', facts: { rust: rustFacts() } }), { 'Cargo.toml': '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2024"\n', 'Cargo.lock': 'version = 4\n' }],
    };
    // A dormant Rust stack has Rust facts with no root manifest, as discover writes them.
    const dormantFacts = { rust: { facts: { rust: rustFacts({ root_manifest: null, members: [], floor: null, lockfile: { present: false, tracked: false, ignored: null } }) } } };
    for (const [stack, [declared, active, repoFiles]] of Object.entries(stacks)) {
      const dormant = await run(discovery({ shape: 'empty', signals: ['README.md'], ...dormantFacts[stack] }), declared);
      assert.equal(dormant.code, 0, dormant.stderr);
      const live = await run(active, [], { repoFiles });
      assert.equal(live.code, 0, live.stderr);
      const value = dormant.report.decisions.find((x) => x.key === 'dependabot_dormant').value;
      const entry = value.slice(value.indexOf(':\n') + 2);
      const seeded = dormant.read('.github/dependabot.yml');
      assert.ok(entry.startsWith('  - package-ecosystem: '), `${stack}: ${entry}`);
      assert.equal(seeded + entry, live.read('.github/dependabot.yml'), stack);
    }
  });
});

// A uv.lock text with one [[package]] entry per name, as uv writes it.
const uvLock = (...names) => `version = 1\nrevision = 3\nrequires-python = ">=3.12"\n${names.map((n) => `\n[[package]]\nname = "${n}"\nversion = "1.0.0"\nsource = { registry = "https://pypi.org/simple" }\n`).join('')}`;

describe('render: python', async () => {
  const pyproject = '[project]\nname = "demo"\nversion = "0.1.0"\nrequires-python = ">=3.12"\n\n[dependency-groups]\ndev = ["pytest>=9"]\n';
  const r = await run(discovery({ shape: 'python' }), [], { repoFiles: { 'pyproject.toml': pyproject, 'uv.lock': uvLock('demo', 'pytest') } });
  test('mise.toml installs with uv sync --locked and runs every Python tool through uv run --locked', () => {
    assert.equal(r.code, 0, r.stderr);
    assertNoTokens(r.outDir);
    const mise = r.read('mise.toml');
    assert.match(mise, /^uv = "0\.13\.9"$/m);
    assert.match(mise, /run = "uv sync --locked --all-extras --all-groups"/);
    assert.match(mise, /^\[env\]\n(#.*\n)*UV_PYTHON_PREFERENCE = "only-managed"$/m);
    assert.match(mise, /"uv run --locked --all-extras --all-groups ruff format --check", "uv run --locked --all-extras --all-groups ruff check"/);
    assert.match(mise, /run = "uv run --locked --all-extras --all-groups mypy \."/);
    assert.match(mise, /uv run --locked --all-extras --all-groups pytest -m "not integration" --junitxml=reports\/junit-unit\.xml \|\| \[ \$\? -eq 5 \]/);
    assert.match(mise, /uv run --locked --all-extras --all-groups pytest -m integration --junitxml=reports\/junit-integration\.xml \|\| \[ \$\? -eq 5 \]/);
    assert.match(mise, /uv run --locked --all-extras --all-groups pip-audit --requirement "\$f" --require-hashes --disable-pip --progress-spinner off'''/);
    assert.match(mise, /uv export --frozen --format requirements\.txt --no-default-groups --all-extras --no-emit-workspace --no-emit-local/);
    assert.doesNotMatch(mise, /^run = .*(uvx|--strict|--no-dev)/m);
    assert.doesNotMatch(mise, /pnpm|npm exec|biome|vitest/);
    assert.deepEqual(missingMiseTasks(mise, [...new Set(Object.values(GATE_MAP.python).flat())]), []);
  });
  test('the dev tools that uv.lock lacks are listed with exact versions, pip-audit among them', () => {
    assert.deepEqual(r.report.dev_dependencies.map((x) => `${x.name}==${x.version}`), ['ruff==0.17.5', 'mypy==2.4.1', 'pip-audit==2.10.1']);
    assert.equal(r.report.dormant_stack, false);
    assert.ok(!r.report.decisions.some((x) => x.key === 'dev_dependency_python'));
  });
  test('ruff.toml, the uv Dependabot entry and the Python protected paths are seeded', () => {
    assert.match(r.read('ruff.toml'), /select = \["E", "F", "I", "B", "UP", "ASYNC", "S", "RUF"\]/);
    const dependabot = r.read('.github/dependabot.yml');
    assert.match(dependabot, /package-ecosystem: uv/);
    // Dependabot takes dependency-type in a group for some ecosystems only, and uv is not one.
    const uvEntry = dependabot.slice(dependabot.indexOf('package-ecosystem: uv')).split('  - package-ecosystem:')[0];
    assert.match(uvEntry, /groups:\n\s+uv:\n\s+patterns:\n\s+- "\*"/);
    assert.doesNotMatch(uvEntry, /dependency-type/);
    assert.doesNotMatch(dependabot, /package-ecosystem: npm/);
    for (const p of ['ruff.toml', '.ruff.toml', 'mypy.ini', '.mypy.ini', 'pytest.toml', 'pyrightconfig.json', 'ty.toml', 'setup.cfg', 'tox.ini']) {
      assert.ok(r.manifest.protected_paths.includes(p), p);
    }
    assert.ok(!r.manifest.protected_paths.includes('biome.json*'));
    assert.ok(!r.manifest.protected_paths.some((p) => /pyproject|uv\.lock/.test(p)));
    assert.equal(r.read('biome.json'), null);
    assert.equal(r.read('vitest.config.ts'), null);
  });
  test('a dev tool in a dependency group other than dev is not listed, and every task syncs every group', async () => {
    // A tool that devDependencies skips is installed only when the task syncs its group. Phase 6
    // runs the test tasks before install, and the nightly audit never runs install, so each
    // uv run passes the same selection as the install task's uv sync (workspace: every member).
    const grouped = '[project]\nname = "demo"\nversion = "0.1.0"\nrequires-python = ">=3.12"\n\n[dependency-groups]\ndev = ["ruff"]\ntest = ["pytest>=9"]\ntypes = ["mypy"]\naudit = ["pip-audit"]\n';
    for (const workspace of [false, true]) {
      const p = await run(discovery({ shape: 'python', facts: { workspace } }), [], { repoFiles: { 'pyproject.toml': grouped, 'uv.lock': uvLock('demo', 'ruff', 'pytest', 'mypy', 'pip-audit') } });
      assert.equal(p.code, 0, p.stderr);
      assert.deepEqual(p.report.dev_dependencies, []);
      const mise = p.read('mise.toml');
      const install = /^uv sync --locked (.*)$/.exec(miseTaskRun(mise, 'install')[0])?.[1];
      assert.equal(install, `--all-extras --all-groups${workspace ? ' --all-packages' : ''}`);
      const runs = ['lint', 'typecheck', 'test', 'test-integration', 'audit'].flatMap((t) => miseTaskRun(mise, t))
        .flatMap((line) => [...line.matchAll(/uv run --locked ((?:--[a-z-]+ )*)(\S+)/g)]);
      assert.deepEqual(runs.map((m) => m[2]), ['ruff', 'ruff', 'mypy', 'pytest', 'pytest', 'pip-audit']);
      for (const m of runs) assert.equal(m[1].trim(), install, `${m[2]} (workspace ${workspace})`);
    }
  });
  test('no .python-version is a needs_review decision; a committed one is not', async () => {
    assert.ok(r.report.decisions.some((x) => x.key === 'python_version' && x.needs_review && /uv python pin/.test(x.value)));
    const p = await run(discovery({ shape: 'python' }), [], { repoFiles: { 'pyproject.toml': pyproject, '.python-version': '3.13\n' } });
    assert.equal(p.code, 0, p.stderr);
    assert.ok(!p.report.decisions.some((x) => x.key === 'python_version'));
  });
  test('[tool.ruff] in pyproject.toml keeps the repo rules: no ruff.toml', async () => {
    const p = await run(discovery({ shape: 'python' }), [], { repoFiles: { 'pyproject.toml': `${pyproject}\n[tool.ruff.lint]\nselect = ["F"]\n` } });
    assert.equal(p.code, 0, p.stderr);
    assert.equal(p.read('ruff.toml'), null);
    assert.ok(p.report.decisions.some((x) => x.key === 'ruff_config' && x.needs_review && /kept \[tool\.ruff\]/.test(x.value)));
  });
  test('an existing .ruff.toml is kept: ruff.toml is not written', async () => {
    const p = await run(discovery({ shape: 'python' }), [], { repoFiles: { 'pyproject.toml': pyproject, '.ruff.toml': '[lint]\n' } });
    assert.equal(p.code, 0, p.stderr);
    assert.equal(p.read('ruff.toml'), null);
    assert.ok(p.report.skipped_existing.includes('ruff.toml'));
  });
  test('a configured pyright is kept; a uv workspace syncs every member; LLM code needs review', async () => {
    const p = await run(discovery({ shape: 'python', facts: { typecheck: 'pyright', workspace: true, llm: true } }), [], { repoFiles: { 'pyproject.toml': pyproject } });
    assert.equal(p.code, 0, p.stderr);
    const mise = p.read('mise.toml');
    assert.match(mise, /run = "uv run --locked --all-extras --all-groups --all-packages pyright"/);
    assert.doesNotMatch(mise, /mypy/);
    assert.match(mise, /run = "uv sync --locked --all-extras --all-groups --all-packages"/);
    // The audit exports every member's dependencies, as install syncs every member.
    assert.match(mise, /uv export --frozen --format requirements\.txt --no-default-groups --all-extras --all-packages --no-emit-workspace/);
    assert.deepEqual(p.report.dev_dependencies.map((x) => x.name), ['ruff', 'pyright', 'pytest', 'pip-audit']);
    assert.ok(p.report.decisions.some((x) => x.key === 'llm_code' && x.needs_review));
    // The PyPI pyright package downloads the checker at run time, outside uv.lock.
    const dl = p.report.decisions.find((x) => x.key === 'pyright_download');
    assert.ok(dl?.needs_review && /npm package/.test(dl.value) && /not in uv\.lock/.test(dl.value), JSON.stringify(dl));
    assert.ok(!r.report.decisions.some((x) => x.key === 'pyright_download'), 'mypy needs no such decision');
    assert.doesNotMatch(r.read('mise.toml'), /--all-packages/, 'no workspace, no --all-packages');
  });
  test('the default mypy decision says that unannotated function bodies are not checked', () => {
    const d = r.report.decisions.find((x) => x.key === 'typecheck');
    assert.equal(d.source, 'default');
    assert.match(d.value, /mypy does not check the bodies of functions that have no annotations/);
    assert.match(d.value, /check_untyped_defs/);
  });
  test('basedpyright and ty are kept with their documented commands; mypy is not added', async () => {
    for (const [tool, cmd] of [['basedpyright', 'uv run --locked --all-extras --all-groups basedpyright'], ['ty', 'uv run --locked --all-extras --all-groups ty check']]) {
      const p = await run(discovery({ shape: 'python', facts: { typecheck: tool } }), [], { repoFiles: { 'pyproject.toml': pyproject, 'uv.lock': uvLock('demo', 'pytest') } });
      assert.equal(p.code, 0, p.stderr);
      const mise = p.read('mise.toml');
      assert.ok(miseTaskRun(mise, 'typecheck').includes(cmd), tool);
      assert.doesNotMatch(mise, /mypy/, tool);
      assert.deepEqual(p.report.dev_dependencies.map((x) => x.name), ['ruff', tool, 'pip-audit']);
    }
  });
  test('linter configs that ruff does not read and a -m in pytest addopts need review', async () => {
    const facts = {
      other_linters: [{ tool: 'flake8', config: '.flake8' }, { tool: 'black', config: '[tool.black] in pyproject.toml' }],
      pytest_addopts_marker: ['[tool.pytest.ini_options] in pyproject.toml'],
    };
    const p = await run(discovery({ shape: 'python', facts }), [], { repoFiles: { 'pyproject.toml': pyproject, 'uv.lock': uvLock('demo', 'pytest') } });
    assert.equal(p.code, 0, p.stderr);
    const lint = p.report.decisions.find((x) => x.key === 'other_linters');
    assert.ok(lint?.needs_review);
    assert.match(lint.value, /flake8 \(\.flake8\), black \(\[tool\.black\] in pyproject\.toml\)/);
    const addopts = p.report.decisions.find((x) => x.key === 'pytest_addopts');
    assert.ok(addopts?.needs_review);
    assert.match(addopts.value, /\[tool\.pytest\.ini_options\] in pyproject\.toml passes -m/);
    assert.ok(!r.report.decisions.some((x) => ['other_linters', 'pytest_addopts'].includes(x.key)));
  });
});

test('requiresPythonFloor reads [project] below a blank line, another table and CRLF line ends', async () => {
  const { requiresPythonFloor } = await import('./lib/render-files.mjs');
  const body = 'name = "demo"\nrequires-python = ">=3.9"\n';
  assert.deepEqual(requiresPythonFloor(`[project]\n${body}`), [3, 9]);
  assert.deepEqual(requiresPythonFloor(`[build-system]\nrequires = ["hatchling"]\n\n[project]\n${body}`), [3, 9]);
  assert.deepEqual(requiresPythonFloor(`\n\n  [project]  # the package\n${body}`), [3, 9]);
  assert.deepEqual(requiresPythonFloor(`[build-system]\r\nrequires = []\r\n\r\n[project]\r\n${body.replaceAll('\n', '\r\n')}`), [3, 9]);
  // A requires-python of another table does not count.
  assert.equal(requiresPythonFloor('[project]\nname = "demo"\n\n[tool.x]\nrequires-python = ">=3.9"\n'), null);
});

describe('render: python dev tools come from uv.lock and fit requires-python', async () => {
  const project = (rp) => `[project]\nname = "demo"\nversion = "0.1.0"\n${rp === undefined ? '' : `requires-python = "${rp}"\n`}description = "uses pytest, ruff and mypy"\n# pip-audit runs in CI\n`;
  const render = (rp, lock = uvLock('demo')) => run(discovery({ shape: 'python' }), [], { repoFiles: { 'pyproject.toml': project(rp), 'uv.lock': lock } });
  test('a tool named only in a description or a comment is listed; a tool in uv.lock is not', async () => {
    const p = await render('>=3.12');
    assert.deepEqual(p.report.dev_dependencies.map((x) => x.name), ['ruff', 'mypy', 'pytest', 'pip-audit']);
    // uv.lock names are normalized (PEP 503), so Pip_Audit is pip-audit.
    const locked = await render('>=3.12', uvLock('demo', 'ruff', 'Pip_Audit'));
    assert.deepEqual(locked.report.dev_dependencies.map((x) => x.name), ['mypy', 'pytest']);
  });
  test('each tool gets the newest release whose requires-python admits the lower bound', async () => {
    for (const rp of ['>=3.9', '>=3.9,<4', '~=3.9', '==3.9.*']) {
      const p = await render(rp);
      assert.equal(p.code, 0, p.stderr);
      assert.deepEqual(p.report.dev_dependencies.map((x) => `${x.name}==${x.version}`), ['ruff==0.17.5', 'mypy==1.19.1', 'pytest==8.4.2', 'pip-audit==2.10.1'], rp);
      assert.ok(!p.report.decisions.some((x) => x.key === 'dev_dependency_python'), rp);
    }
    const newer = await render('~=3.10');
    assert.deepEqual(newer.report.dev_dependencies.map((x) => x.version), ['0.17.5', '2.4.1', '9.2.0', '2.10.1']);
  });
  test('an unreadable bound, or a bound that no release admits, needs review and names the tools', async () => {
    for (const rp of [undefined, '>=3.9,!=3.9.1', '>3.9', '>=3']) {
      const p = await render(rp);
      const d = p.report.decisions.find((x) => x.key === 'dev_dependency_python');
      assert.ok(d?.needs_review, String(rp));
      assert.match(d.value, /^ruff, mypy, pytest, pip-audit: pyproject\.toml has no \[project\] requires-python/, String(rp));
      assert.equal(p.report.dev_dependencies.find((x) => x.name === 'pytest').version, '9.2.0', String(rp));
    }
    const old = await render('>=3.8');
    const d = old.report.decisions.find((x) => x.key === 'dev_dependency_python');
    assert.ok(d?.needs_review);
    assert.match(d.value, /^mypy, pytest, pip-audit: no release that the age rule admits supports Python 3\.8/);
    assert.equal(old.report.dev_dependencies.find((x) => x.name === 'ruff').version, '0.17.5');
  });
});

describe('render: rust', async () => {
  const cargo = '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2024"\n';
  const repoFiles = { 'Cargo.toml': cargo, 'Cargo.lock': 'version = 4\n' };
  const rust = (over = {}, extra = [], opts = {}) => run(discovery({ shape: 'rust', facts: { rust: rustFacts(over) } }), extra, { repoFiles, ...opts });
  const r = await rust();
  const lib = await rust({ members: [{ path: '.', name: 'demo', lib: true, autotests: true, features: false, custom_harness: [] }] });

  test('mise.toml pins Rust, cargo-nextest and cargo-deny, and every cargo command passes --locked and one selection', () => {
    assert.equal(r.code, 0, r.stderr);
    assertNoTokens(r.outDir);
    const mise = r.read('mise.toml');
    assert.match(mise, /^rust = \{ version = "1\.99\.1", profile = "minimal", components = \["clippy", "rustfmt"\] \}$/m);
    assert.match(mise, /^"aqua:nextest-rs\/nextest\/cargo-nextest" = "0\.9\.151"$/m);
    assert.match(mise, /^"aqua:EmbarkStudios\/cargo-deny" = "0\.20\.2"$/m);
    assert.doesNotMatch(mise, /idiomatic_version_file_enable_tools/);
    assert.deepEqual(miseTaskRun(mise, 'install'), ['cargo fetch --locked']);
    // clippy runs first: it fails on a stale Cargo.lock, and cargo fmt takes no --locked.
    assert.deepEqual(miseTaskRun(mise, 'lint'), ['cargo clippy --locked --workspace --all-features --all-targets -- -D warnings', 'cargo fmt --all -- --check']);
    assert.deepEqual(miseTaskRun(mise, 'audit'), ['node .github/ci/cargo-unaudited.mjs --locked --all-features', 'cargo deny --locked --workspace --all-features --exclude-dev check advisories']);
    const [unit] = miseTaskRun(mise, 'test');
    assert.match(unit, /cargo nextest run --locked --workspace --all-features --config-file \.github\/ci\/nextest\.toml --profile ci-setup --no-fail-fast --no-tests=pass -E 'not kind\(test\)' \|\| s=\$\?;/);
    assert.match(miseTaskRun(mise, 'test-integration')[0], / -E 'kind\(test\)' \|\| s=\$\?; .*cp "\$j" "\$r" \|\| \{ .* \}; fi; exit "\$s"$/);
    assert.doesNotMatch(mise, /uv |pnpm|npm exec|biome|vitest|typecheck/);
    assert.deepEqual(missingMiseTasks(mise, [...new Set(Object.values(GATE_MAP.rust).flat())]), []);
    assert.deepEqual(r.report.dev_dependencies, []);
    assert.equal(r.report.dormant_stack, false);
  });
  test('only a lib target adds the doc tests, to the unit task alone', () => {
    // cargo test --doc fails with "no library targets found" in a package without a lib.
    assert.doesNotMatch(r.read('mise.toml'), /cargo test --doc/);
    assert.match(r.report.decisions.find((x) => x.key === 'doc_tests').value, /^no lib target/);
    const mise = lib.read('mise.toml');
    assert.match(miseTaskRun(mise, 'test')[0], /; cargo test --doc --locked --workspace --all-features \|\| s=1; exit "\$s"$/);
    assert.doesNotMatch(miseTaskRun(mise, 'test-integration')[0], /--doc/);
    assert.match(lib.report.decisions.find((x) => x.key === 'doc_tests').value, /doc tests of demo .*test-baseline does not count them/);
  });
  test('the nextest config, the advisories-only deny.toml, the cargo Dependabot entry and the audit script are seeded', () => {
    const nextest = r.read('.github/ci/nextest.toml');
    assert.match(nextest, /^\[store\]\n(#.*\n)*dir = "target\/nextest"$/m);
    assert.match(nextest, /^\[profile\.ci-setup\]\nfail-fast = false$/m);
    assert.match(nextest, /^\[profile\.ci-setup\.junit\]\n(#.*\n)*path = "junit\.xml"\n(#.*\n)*report-skipped = "ignored"$/m);
    const deny = r.read('deny.toml');
    assert.match(deny, /^\[advisories\]\n(#.*\n)*ignore = \[\]\n$/m);
    assert.deepEqual(deny.split('\n').filter((l) => /^\[/.test(l)), ['[advisories]'], 'no bans, licenses, sources or graph table');
    const dependabot = r.read('.github/dependabot.yml');
    const entry = dependabot.slice(dependabot.indexOf('  - package-ecosystem: cargo'));
    // The cargo entry waits the same MIN_AGE_DAYS as every other entry (GitHub's Dependabot options
    // reference lists cargo as supporting cooldown default-days).
    assert.match(entry, new RegExp(`^ {2}- package-ecosystem: cargo\\n {4}directory: /\\n {4}schedule:\\n {6}interval: weekly\\n {4}cooldown:\\n {6}default-days: ${MIN_AGE_DAYS}\\n {4}groups:\\n {6}cargo:\\n {8}patterns:\\n {10}- "\\*"\\n$`));
    assert.doesNotMatch(dependabot, /dependency-type|insecure-external-code-execution|package-ecosystem: (npm|uv)/);
    assert.ok(r.read('.github/ci/cargo-unaudited.mjs'));
    assert.ok(r.manifest.seeded_files.includes('.github/ci/nextest.toml'));
    for (const p of ['clippy.toml', '.clippy.toml', 'rustfmt.toml', 'deny.toml', '.deny.toml', 'rust-toolchain.toml', '/rust-toolchain', '/.cargo/', '/.config/deny.toml']) {
      assert.ok(r.manifest.protected_paths.includes(p), p);
    }
    assert.ok(!r.manifest.protected_paths.some((p) => /Cargo\.(toml|lock)/.test(p)));
  });
  test('a rust-toolchain.toml with an exact channel is the toolchain: mise reads it and pins no rust', async () => {
    const p = await rust({ toolchain: { file: 'rust-toolchain.toml', legacy: false, channel: '1.90', kind: 'exact', path: null, profile: 'minimal', components: ['clippy', 'rustfmt'], targets: [] } });
    assert.equal(p.code, 0, p.stderr);
    const mise = p.read('mise.toml');
    assert.match(mise, /^\[settings\]\n(#.*\n)*lockfile = true\n(#.*\n)*idiomatic_version_file_enable_tools = \["rust"\]$/m);
    assert.doesNotMatch(mise, /^rust = /m);
    assert.match(p.report.decisions.find((x) => x.key === 'toolchain').value, /kept rust-toolchain\.toml with the channel 1\.90/);
    const keys = requiredKeys({ discovery: discovery({ shape: 'rust', facts: { rust: rustFacts({ toolchain: { kind: 'exact', channel: '1.90' } }) } }) });
    assert.ok(!keys.includes(TOOL_KEYS.rust));
  });
  test('a rust-toolchain.toml with channel stable, or with no channel, keeps the pin and needs review', async () => {
    for (const channel of ['stable', null]) {
      const p = await rust({ toolchain: { file: 'rust-toolchain.toml', legacy: false, channel, kind: channel ? 'stable' : 'none', path: null, profile: null, components: [], targets: [] } });
      assert.equal(p.code, 0, p.stderr);
      assert.match(p.read('mise.toml'), /^rust = \{ version = "1\.99\.1"/m);
      const d = p.report.decisions.find((x) => x.key === 'toolchain_file');
      assert.ok(d?.needs_review, String(channel));
      assert.match(d.value, /RUSTUP_TOOLCHAIN, which rustup ranks above the file/);
      assert.match(d.value, /set channel = "1\.99\.1" in rust-toolchain\.toml$/);
    }
    assert.ok(!r.report.decisions.some((x) => x.key === 'toolchain_file'));
    assert.equal(r.report.decisions.find((x) => x.key === 'toolchain').source, 'default');
  });
  test('a pinned Rust below the floor of rust-version or the edition is a precondition of the repo: exit 3', async () => {
    const p = await rust({ floor: '1.100.0', rust_version: '1.100' });
    assert.equal(p.code, 3);
    assert.match(p.stderr, /^render: precondition not met: Rust 1\.99\.1, the newest release that the 14-day rule admits, is older than 1\.100\.0/);
    assert.equal((await rust({ floor: '1.99.1' })).code, 0, 'the floor itself is enough');
  });
  test('a cargo-nextest older than 0.9.143 fails the render: the seeded junit.report-skipped needs it', async () => {
    const versions = structuredClone(VERSIONS);
    versions.entries['ghrelease:nextest-rs/nextest?tag_prefix=cargo-nextest-'].version = '0.9.142';
    const p = await rust({}, [], { versions });
    assert.equal(p.code, 1);
    assert.match(p.stderr, /cargo-nextest 0\.9\.142 is older than 0\.9\.143/);
  });
  test('a mise older than 2026.10.13 fails the render: after a cache restore it does not check the rustup toolchain', async () => {
    const versions = structuredClone(VERSIONS);
    versions.entries['mise:mise'].version = '2026.10.12';
    const p = await rust({}, [], { versions });
    assert.equal(p.code, 1);
    assert.match(p.stderr, /mise 2026\.10\.12 is older than 2026\.10\.13/);
    versions.entries['mise:mise'].version = '2026.10.13';
    assert.equal((await rust({}, [], { versions })).code, 0);
  });
  test('Markdown that rustdoc compiles is code in the seeded classify.json, and the seeded fixtures still pass', async () => {
    const realAssets = { ...stubDeps(), assetsDir: undefined };
    const plain = await rust({}, [], { deps: realAssets });
    assert.equal(plain.code, 0, plain.stderr);
    const config = (p) => JSON.parse(p.read('.github/ci/classify.json'));
    assert.equal(classifyPaths(['README.md'], config(plain), null).flags.code, false);
    assert.ok(!plain.report.decisions.some((x) => x.key === 'doc_markdown'));
    for (const docs of [['README.md', 'crates/core/src/notes.md'], ['CHANGELOG.md', 'docs/guide.md']]) {
      const p = await rust({ doc_markdown: docs }, [], { deps: { ...stubDeps(), assetsDir: undefined } });
      assert.equal(p.code, 0, p.stderr);
      for (const f of docs) assert.deepEqual(classifyPaths([f], config(p), null).flags, { code: true, e2e: false, docs: true, workflows: false, deps: false }, f);
      assert.equal(classifyPaths(['docs/other.md'], config(p), null).flags.code, false);
      // The second list collides with the docs-only fixture row; render drops that row.
      const results = runFixtures(config(p), JSON.parse(p.read('.github/ci/classify.fixtures.json')));
      assert.deepEqual(results.filter((x) => !x.ok), [], docs.join());
      assert.match(p.report.decisions.find((x) => x.key === 'doc_markdown').value, new RegExp(docs.join(', ').replace(/\./g, '\\.')));
    }
  });
  test('a kept classify.json is not changed; the decision names each Markdown file that rustdoc compiles and the kept file does not flag as code', async () => {
    const realAssets = () => ({ ...stubDeps(), assetsDir: undefined });
    const first = await rust({ doc_markdown: ['README.md'] }, [], { deps: realAssets() });
    assert.equal(first.code, 0, first.stderr);
    const kept = JSON.parse(first.read('.github/ci/classify.json'));
    // The owner added a glob of their own; the Classifier's matcher reads it, not a string compare.
    kept.flags.code.push('docs/*.md');
    const keptText = `${JSON.stringify(kept, null, 2)}\n`;
    const docs = ['README.md', 'crates/core/src/notes.md', 'docs/guide.md'];
    const again = (text) => rust({ doc_markdown: docs }, [], { deps: realAssets(), repoFiles: { ...repoFiles, '.github/ci/classify.json': text } });
    const p = await again(keptText);
    assert.equal(p.code, 0, p.stderr);
    assert.ok(p.report.skipped_existing.includes('.github/ci/classify.json'));
    assert.equal(p.read('.github/ci/classify.json'), null);
    const d = p.report.decisions.filter((x) => x.key === 'doc_markdown');
    assert.equal(d.length, 1);
    assert.equal(d[0].needs_review, true);
    assert.match(d[0].value, /does not set the code flag for crates\/core\/src\/notes\.md: .*by hand: "crates\/core\/src\/notes\.md"$/);
    // The pattern that the decision names makes the Classifier flag the file as code.
    kept.flags.code.push('crates/core/src/notes.md');
    assert.equal(classifyPaths(['crates/core/src/notes.md'], kept, null).flags.code, true);
    const fixed = await again(JSON.stringify(kept));
    const ok = fixed.report.decisions.find((x) => x.key === 'doc_markdown');
    assert.equal(ok.needs_review, undefined);
    assert.match(ok.value, /kept the existing \.github\/ci\/classify\.json.*sets the code flag for each of them/);
    // A kept file that the Classifier cannot read is named too.
    const bad = (await again('{ "flags": ')).report.decisions.find((x) => x.key === 'doc_markdown');
    assert.equal(bad.needs_review, true);
    assert.match(bad.value, /cannot read it .*"README\.md", "crates\/core\/src\/notes\.md", "docs\/guide\.md"$/);
  });
  test('a cargo-deny config of the repo is kept: no deny.toml, and the decision says what the audit skips', async () => {
    const p = await rust({ deny_configs: [{ path: '.config/deny.toml', sections: ['advisories', 'licenses'], ignore: 1 }] }, [], { repoFiles: { ...repoFiles, '.config/deny.toml': '[advisories]\n' } });
    assert.equal(p.code, 0, p.stderr);
    assert.equal(p.read('deny.toml'), null);
    const d = p.report.decisions.find((x) => x.key === 'deny_config');
    assert.ok(d?.needs_review);
    assert.match(d.value, /kept the cargo-deny config \.config\/deny\.toml.*bans, licenses and sources sections are not checked.*--exclude-dev/);
    // Without the fact, the file on disk still keeps the seed out (an alternative name).
    for (const alt of ['.deny.toml', '.cargo/deny.toml', '.config/deny.toml']) {
      const q = await rust({}, [], { repoFiles: { ...repoFiles, [alt]: '[advisories]\n' } });
      assert.equal(q.read('deny.toml'), null, alt);
      assert.ok(q.report.skipped_existing.includes('deny.toml'), alt);
      assert.ok(q.report.decisions.some((x) => x.key === 'deny.toml' && x.needs_review && x.value.includes(alt)), alt);
    }
  });
  test('each repo fact that CI does not honour gets its needs_review decision', async () => {
    const keys = ['rust_version', 'all_features', 'other_audit_configs', 'nextest_config', 'cargo_config', 'lints_table', 'custom_harness', 'native_deps', 'other_task_runners',
      'git_dependencies', 'platform_tests', 'nightly_features'];
    for (const k of keys) assert.ok(!r.report.decisions.some((x) => x.key === k), `no ${k} without its fact`);
    const p = await rust({
      rust_version: '1.85',
      members: [{ path: '.', name: 'demo', lib: false, autotests: true, features: true, custom_harness: ['bench-like'] }],
      audit_configs: ['.cargo/audit.toml'], supply_chain: true, nextest_config: true,
      cargo_config: { file: '.cargo/config.toml', build_target: null, target_dir: 'out', rustflags: true, warnings: 'allow', sources: [], registries: [], default_registry: null },
      lints: ['[lints] in Cargo.toml'], lock_sources: { git: ['helper'], git_ssh: [], registries: [], sys: ['openssl-sys'] }, makefile_toml: true,
      platform_tests: ['tests/mac.rs'], nightly_features: ['benches/b.rs'],
    });
    assert.equal(p.code, 0, p.stderr);
    const got = Object.fromEntries(p.report.decisions.filter((x) => keys.includes(x.key)).map((x) => [x.key, x]));
    assert.deepEqual(Object.keys(got).sort(), [...keys].sort());
    for (const d of Object.values(got)) assert.equal(d.needs_review, true, d.key);
    assert.match(got.custom_harness.value, /bench-like in demo.*exit 104/);
    assert.match(got.other_audit_configs.value, /\.cargo\/audit\.toml, supply-chain\//);
    assert.match(got.native_deps.value, /openssl-sys/);
    assert.match(got.cargo_config.value, /does not weaken clippy's -D warnings/);
    assert.match(got.git_dependencies.value, /helper.*without credentials/);
    assert.match(got.platform_tests.value, /tests\/mac\.rs .*Seed the baseline on Linux, or set min_tests and max_skipped .* by hand/);
    assert.match(got.nightly_features.value, /benches\/b\.rs .*E0554/);
  });
  test('an existing .gitignore that lacks target/ needs review; /target counts', async () => {
    // No e2e job in the Rust shape: no Playwright output entries.
    assert.deepEqual(gitignoreEntries('rust'), ['reports/', '.claude/worktrees/', 'target/']);
    const lacking = await rust({}, [], { repoFiles: { ...repoFiles, '.gitignore': `${GITIGNORE_ENTRIES.join('\n')}\n` } });
    assert.match(lacking.report.decisions.find((x) => x.key === '.gitignore')?.value ?? '', /lacks target\//);
    const cargoNew = await rust({}, [], { repoFiles: { ...repoFiles, '.gitignore': `/target\n${GITIGNORE_ENTRIES.join('\n')}\n` } });
    assert.equal(cargoNew.report.decisions.some((x) => x.key === '.gitignore'), false);
  });
  test('an empty repo with a Declared rust stack is dormant: no Cargo.toml, a pinned toolchain, no doc tests', async () => {
    const d = discovery({ shape: 'empty', signals: ['README.md'], facts: { rust: rustFacts({ root_manifest: null, members: [], floor: null, lockfile: { present: false, tracked: false, ignored: null } }) } });
    const p = await run(d, ['--declared', 'rust,docs']);
    assert.equal(p.code, 0, p.stderr);
    assert.equal(p.manifest.stack, 'rust');
    assert.equal(p.report.dormant_stack, true);
    assert.deepEqual(p.report.dev_dependencies, []);
    assert.match(p.report.decisions.find((x) => x.key === 'dormant_stack').value, /no root Cargo\.toml.*commits Cargo\.lock/);
    assert.match(p.read('mise.toml'), /^rust = \{ version = "1\.99\.1"/m);
    assert.doesNotMatch(p.read('mise.toml'), /cargo test --doc/);
    // The dev tools come from mise.toml, which pins Rust, cargo-nextest and cargo-deny: the user
    // adds none with Cargo.toml.
    assert.deepEqual(p.report.dormant_dev_tools, []);
    assert.match(p.report.decisions.find((x) => x.key === 'dormant_stack').value, /dormant_dev_tools is empty: mise\.toml pins Rust, cargo-nextest and cargo-deny/);
    assert.match(p.report.decisions.find((x) => x.key === 'dormant_stack').value, /the first tests need a seeded test baseline in the same pull request/);
    // No cargo entry while no manifest exists: each Dependabot run of it would fail.
    assert.doesNotMatch(p.read('.github/dependabot.yml'), /package-ecosystem: cargo/);
    const dd = p.report.decisions.find((x) => x.key === 'dependabot_dormant');
    assert.ok(dd && dd.needs_review, JSON.stringify(dd));
    assert.match(dd.value, /no cargo entry .*Cargo\.toml and Cargo\.lock.*add this entry by hand/s);
  });
});

// The rendered Rust test tasks, run with a fake cargo: `cargo nextest run` writes the JUnit
// report unless NO_JUNIT is set and exits NEXTEST_EXIT; `cargo test --doc` exits DOC_EXIT.
describe('render: the Rust test tasks keep the nextest exit status and never leave an old report', async () => {
  const r = await run(discovery({ shape: 'rust', facts: { rust: rustFacts({ members: [{ path: '.', name: 'demo', lib: true, autotests: true, features: false, custom_harness: [] }] }) } }), [],
    { repoFiles: { 'Cargo.toml': '[package]\nname = "demo"\n', 'Cargo.lock': 'version = 4\n' } });
  const fakeCargo = [
    '#!/bin/sh',
    'if [ "$1" = nextest ]; then',
    '  if [ -z "$NO_JUNIT" ]; then mkdir -p target/nextest/ci-setup && echo "<testsuites name=\"$*\"/>" > target/nextest/ci-setup/junit.xml; fi',
    '  exit "${NEXTEST_EXIT:-0}"',
    'fi',
    'if [ "$1" = test ]; then exit "${DOC_EXIT:-0}"; fi',
    'exit 9',
    '',
  ].join('\n');
  const setup = () => {
    const dir = tempDir();
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin', 'cargo'), fakeCargo, { mode: 0o755 });
    return { dir, env: { PATH: `${join(dir, 'bin')}:/usr/bin:/bin` } };
  };
  const report = (dir, name) => (existsSync(join(dir, 'reports', name)) ? readFileSync(join(dir, 'reports', name), 'utf8') : null);
  for (const [task, name] of [['test', 'junit-unit.xml'], ['test-integration', 'junit-integration.xml']]) {
    test(`${task}: the report is copied, and nextest's exit code is the task's`, () => {
      const { dir, env } = setup();
      const commands = miseTaskRun(r.read('mise.toml'), task);
      assert.equal(runTask(commands, dir, env).status, 0);
      assert.match(report(dir, name), /--profile ci-setup/);
      const failed = runTask(commands, dir, { ...env, NEXTEST_EXIT: '100' });
      assert.equal(failed.status, 100, failed.output);
      assert.match(report(dir, name), /--profile ci-setup/, 'a failing run still writes its report');
    });
    test(`${task}: a report that cannot be copied fails the task; a failing run keeps its own status`, (t) => {
      if (process.getuid?.() === 0) { t.skip('root ignores the directory mode'); return; }
      const { dir, env } = setup();
      // A read-only repo root: nextest writes its report below target/, and mkdir -p reports fails.
      mkdirSync(join(dir, 'target', 'nextest', 'ci-setup'), { recursive: true });
      chmodSync(dir, 0o555);
      try {
        const commands = miseTaskRun(r.read('mise.toml'), task);
        const passed = runTask(commands, dir, env);
        assert.equal(passed.status, 1, passed.output);
        assert.match(passed.output, /cannot copy target\/nextest\/ci-setup\/junit\.xml/);
        assert.equal(runTask(commands, dir, { ...env, NEXTEST_EXIT: '100' }).status, 100);
      } finally {
        chmodSync(dir, 0o755);
      }
    });
    test(`${task}: a run that writes no report removes the old one and fails`, () => {
      const { dir, env } = setup();
      mkdirSync(join(dir, 'reports'));
      writeFileSync(join(dir, 'reports', name), '<testsuites><testcase name="old"/></testsuites>');
      mkdirSync(join(dir, 'target', 'nextest', 'ci-setup'), { recursive: true });
      writeFileSync(join(dir, 'target', 'nextest', 'ci-setup', 'junit.xml'), '<testsuites name="stale"/>');
      // A build or test-listing failure: nextest exits 101 or 104 and writes no report.
      const res = runTask(miseTaskRun(r.read('mise.toml'), task), dir, { ...env, NO_JUNIT: '1', NEXTEST_EXIT: '104' });
      assert.equal(res.status, 104, res.output);
      assert.equal(report(dir, name), null, 'test-baseline must not read the old report');
    });
  }
  test('test: a failing doc test fails the task after nextest passes; integration runs no doc tests', () => {
    const { dir, env } = setup();
    assert.equal(runTask(miseTaskRun(r.read('mise.toml'), 'test'), dir, { ...env, DOC_EXIT: '101' }).status, 1);
    assert.equal(runTask(miseTaskRun(r.read('mise.toml'), 'test-integration'), dir, { ...env, DOC_EXIT: '101' }).status, 0);
  });
});

describe('render: existing files in the repo', async () => {
  const agents = '# Project rules\n\nKeep it short.\n';
  const r = await run(discovery(), [], {
    repoFiles: { 'AGENTS.md': agents, 'CLAUDE.md': '# Claude\n', 'mise.toml': '[tools]\nnode = "24"\n\n[tasks.lint]\nrun = "x"\n\n[tasks."check:base"]\nrun = "y"\n', 'biome.json': '{}\n', 'vitest.config.mts': 'export default {}\n' },
  });
  test('seeded files are never overwritten', () => {
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.read('mise.toml'), null);
    assert.equal(r.read('biome.json'), null);
    assert.equal(r.read('vitest.config.ts'), null);
    assert.deepEqual(r.report.skipped_existing, ['biome.json', 'mise.toml']);
    const d = r.report.decisions.find((x) => x.key === 'mise.toml');
    assert.match(d.value, /lacks the tasks secrets, lint-docs, lint-workflows, install, typecheck/);
    assert.doesNotMatch(d.value, / lint,|check:base/);
    assert.equal(d.needs_review, true);
    assert.ok(r.report.decisions.find((x) => x.key === 'vitest_config' && /kept vitest\.config\.mts/.test(x.value)));
    assert.ok(r.manifest.seeded_files.includes('mise.toml'));
  });
  test('AGENTS.md gets the section appended; CLAUDE.md gets @AGENTS.md', () => {
    const a = r.read('AGENTS.md');
    assert.ok(a.startsWith(agents));
    assert.ok(a.includes(AGENTS_START));
    assert.equal(r.read('CLAUDE.md'), '# Claude\n@AGENTS.md\n');
    assert.deepEqual(r.report.merged_existing, ['AGENTS.md', 'CLAUDE.md']);
  });
  test('a second run replaces the section between its markers and skips CLAUDE.md', async () => {
    const first = r.read('AGENTS.md').replace('## Build and test commands', '## Old heading');
    const again = await run(discovery(), ['--pinning', 'sha'], {
      repoFiles: { 'AGENTS.md': `${first}\n## After\n\nTail text.\n`, 'CLAUDE.md': '# Claude\n@AGENTS.md\n' },
    });
    assert.equal(again.code, 0, again.stderr);
    const a = again.read('AGENTS.md');
    assert.equal(a.split(AGENTS_START).length, 2);
    assert.doesNotMatch(a, /Old heading/);
    assert.match(a, /full commit SHA/);
    assert.match(a, /## After\n\nTail text\.\n$/);
    assert.ok(a.startsWith(agents));
    assert.equal(again.read('CLAUDE.md'), null);
    assert.ok(again.report.skipped_existing.includes('CLAUDE.md'));
  });
});

describe('render: ESLint present', async () => {
  const d = discovery({ facts: { lint: 'eslint' } });
  const r = await run(d);
  test('keeps ESLint, writes no biome.json, records the decision', () => {
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.read('biome.json'), null);
    assert.match(r.read('mise.toml'), /run = "pnpm exec eslint --max-warnings 0 \."/);
    assert.doesNotMatch(r.read('mise.toml'), /biome/);
    assert.ok(r.report.decisions.some((x) => x.key === 'lint' && /eslint kept/.test(x.value)));
    assert.ok(!requiredKeys({ discovery: d }).includes(TOOL_KEYS.biome));
  });
});

describe('render: failures', async () => {
  test('an invariant error exits 1, lists every error and writes no repo file', async () => {
    const deps = stubDeps({ invariantErrors: [{ rule: 'r1', file: 'a', message: 'm1' }, { rule: 'r2', file: 'b', message: 'm2' }] });
    const r = await run(discovery(), [], { deps });
    assert.equal(r.code, 1);
    assert.match(r.stderr, /r1: a: m1/);
    assert.match(r.stderr, /r2: b: m2/);
    assert.equal(r.read('mise.toml'), null);
    assert.equal(r.report.errors.length, 2);
  });
  test('invariants see the rendered workflows, repo files and the manifest', async () => {
    const calls = [];
    await run(discovery(), [], { deps: stubDeps({ calls }) });
    const inv = calls.find((c) => c.fn === 'checkInvariants');
    for (const p of ['.github/workflows/ci.yml', 'mise.toml', '.github/ci-setup.json']) assert.ok(inv.paths.includes(p), p);
    const wf = calls.find((c) => c.fn === 'renderWorkflows');
    assert.equal(wf.options.pinning, 'lockfile');
    assert.equal(wf.options.owner_login, 'octo');
    assert.equal(wf.options.agent_login, 'agent-bot');
  });
  test('the Agent account as owner is refused', async () => {
    const r = await run(discovery(), ['--owner', 'agent-bot']);
    assert.equal(r.code, 1);
    assert.match(r.stderr, /must not be the code owner/);
  });
  test('a discovery stop exits 3', async () => {
    const r = await run({ ...discovery(), stop: { code: 'existing-ci', message: 'has CI', details: [] } });
    assert.equal(r.code, 3);
  });
  test('bad usage exits 2', async () => {
    const err = [];
    assert.equal(await main(['render'], { deps: stubDeps(), out: () => {}, err: (s) => err.push(s) }), 2);
    assert.equal(await main(['bogus'], { deps: stubDeps(), out: () => {}, err: () => {} }), 2);
    assert.equal(await main(['render', '--nope', 'x'], { deps: stubDeps(), out: () => {}, err: () => {} }), 2);
  });
  test('a missing version entry fails with the key', () => {
    const v = { ...VERSIONS, entries: { ...VERSIONS.entries } };
    delete v.entries['npm:pnpm'];
    assert.throws(() => renderRepoFiles({ discovery: discovery(), versions: v, options: { now: NOW, assets_dir: fakeAssets() } }), /npm:pnpm/);
  });
});

describe('render spec', () => {
  test('prints the union of workflow and file keys', async () => {
    const work = tempDir();
    writeFileSync(join(work, 'd.json'), JSON.stringify(discovery()));
    const out = [];
    const code = await main(['spec', '--discovery', join(work, 'd.json')], { deps: stubDeps(), out: (s) => out.push(s), err: () => {} });
    assert.equal(code, 0);
    const spec = JSON.parse(out.join(''));
    assert.ok(spec.keys.includes('action:actions/checkout'));
    assert.ok(spec.keys.includes('npm:@biomejs/biome'));
    assert.ok(spec.keys.includes('mise:mise'));
    assert.deepEqual(spec.keys, [...spec.keys].sort());
  });
  test('python keys include uv, pip-audit and the Python dev tools, not pnpm or shellcheck', () => {
    const keys = requiredKeys({ discovery: discovery({ shape: 'python' }) });
    for (const k of [TOOL_KEYS.uv, TOOL_KEYS.pipAudit, 'pypi:ruff', 'pypi:mypy', 'pypi:pytest']) assert.ok(keys.includes(k), k);
    for (const k of [TOOL_KEYS.pnpm, TOOL_KEYS.shellcheck, TOOL_KEYS.biome, 'pypi:pyright']) assert.ok(!keys.includes(k), k);
  });
  test('rust keys include Rust, cargo-nextest by its tag prefix and cargo-deny, and no Python or Node dev tool', () => {
    const keys = requiredKeys({ discovery: discovery({ shape: 'rust' }) });
    for (const k of [TOOL_KEYS.rust, 'ghrelease:nextest-rs/nextest?tag_prefix=cargo-nextest-', 'ghrelease:EmbarkStudios/cargo-deny']) assert.ok(keys.includes(k), k);
    for (const k of [TOOL_KEYS.pnpm, TOOL_KEYS.uv, TOOL_KEYS.shellcheck, TOOL_KEYS.biome, 'pypi:pytest']) assert.ok(!keys.includes(k), k);
  });
  test('docs-repo keys include shellcheck and shfmt, not pnpm', () => {
    const keys = requiredKeys({ discovery: discovery({ shape: 'docs-repo' }) });
    assert.ok(keys.includes(TOOL_KEYS.shellcheck) && keys.includes(TOOL_KEYS.shfmt));
    assert.ok(!keys.includes(TOOL_KEYS.pnpm));
  });
});

describe('render-files helpers', () => {
  test('fill throws on an unknown or unreplaced placeholder', () => {
    assert.equal(fill('a __X__ b', { X: 1 }), 'a 1 b');
    assert.throws(() => fill('a __Y__', { X: 1 }), /no value for placeholder __Y__/);
    assert.throws(() => fill('a __X__', { X: '__Z__' }), /unreplaced placeholder __Z__/);
  });
  test('every template token is filled for both stacks and both pinning modes', () => {
    for (const shape of ['typescript', 'docs-repo', 'python', 'rust']) {
      for (const pinning of ['lockfile', 'sha']) {
        const { files } = renderRepoFiles({ discovery: discovery({ shape }), versions: VERSIONS, options: { now: NOW, pinning, assets_dir: fakeAssets() } });
        for (const [p, text] of files) {
          if (p.startsWith('.github/ci/') && p.endsWith('.mjs')) continue;
          assert.deepEqual(findTokens(text), [], `${shape}/${pinning}: ${p}`);
        }
      }
    }
  });
  test('mergeAgentsMd rejects a broken marker pair', () => {
    assert.throws(() => mergeAgentsMd(`x\n${AGENTS_START}\nno end\n`, 'S'), /broken/);
  });
  test('mergeClaudeMd adds the import only when missing', () => {
    assert.equal(mergeClaudeMd(null), '@AGENTS.md\n');
    assert.equal(mergeClaudeMd('a'), 'a\n@AGENTS.md\n');
    assert.equal(mergeClaudeMd('x\n@AGENTS.md\n'), null);
  });
  test('biomeJson keeps primitive arrays inline and expands objects', () => {
    assert.equal(biomeJson({ a: [1, 'b'], c: { d: true } }), '{\n\t"a": [1, "b"],\n\t"c": {\n\t\t"d": true\n\t}\n}');
  });
  test('actionsUsed skips local and docker refs', () => {
    assert.deepEqual(actionsUsed(new Map([['x', CI_YML]])), ['actions/cache', 'actions/checkout', 'jdx/mise-action']);
  });
  test('npm repos use npm commands and no pnpm tool', () => {
    const { files } = renderRepoFiles({ discovery: discovery({ facts: { package_manager: 'npm' } }), versions: VERSIONS, options: { now: NOW, assets_dir: fakeAssets() } });
    const mise = files.get('mise.toml');
    assert.match(mise, /run = "npm ci"/);
    assert.match(mise, /npm exec --no -- tsc --noEmit/);
    assert.doesNotMatch(mise, /npm exec -- /);
    assert.doesNotMatch(mise, /^pnpm = /m);
  });
  test('next implies the next and react Biome domains', () => {
    const { files } = renderRepoFiles({ discovery: discovery({ facts: { frameworks: ['next'], e2e: null } }), versions: VERSIONS, options: { now: NOW, assets_dir: fakeAssets() } });
    assert.deepEqual(JSON.parse(files.get('biome.json')).linter.domains, { next: 'recommended', react: 'recommended', test: 'recommended' });
  });
});

// ---------------------------------------------------------------------------------------------
// Review fixes (render agent)

// markdownlint-cli2 from PATH, or null. The test that needs it skips without it. `--help`
// exits 2 and prints its version banner; a shim that cannot start the tool prints no banner.
// MISE_OFFLINE keeps a mise shim from downloading a tool: the tests use no network.
const MD_ENV = { ...process.env, MISE_OFFLINE: '1' };
function markdownlintBin() {
  const r = spawnSync('markdownlint-cli2', ['--help'], { encoding: 'utf8', env: MD_ENV, timeout: 30_000, killSignal: 'SIGKILL' });
  return r.error || !/^markdownlint-cli2 v\d/m.test(r.stdout ?? '') ? null : 'markdownlint-cli2';
}

describe('render: seeded markdownlint config (F2, F46)', async () => {
  const r = await run(discovery());
  test('.markdownlint-cli2.yaml reads .gitignore and turns off MD013 and MD041; it is protected', () => {
    assert.equal(r.code, 0, r.stderr);
    const cfg = r.read('.markdownlint-cli2.yaml');
    assert.match(cfg, /^gitignore: true$/m);
    assert.match(cfg, /^ {2}MD013: false$/m);
    assert.match(cfg, /^ {2}MD041: false$/m);
    assert.ok(r.manifest.seeded_files.includes('.markdownlint-cli2.yaml'));
    assert.ok(r.manifest.protected_paths.some((p) => codeownersMatcher(p)('.markdownlint-cli2.yaml')));
    assert.match(r.read('.github/CODEOWNERS'), /^\.markdownlint-cli2\.\*\s+@octo$/m);
  });
  const promptFilter = (cfg) => [...(/^ {2}- filter:\n((?: {6}- ".*"\n)+)/m.exec(cfg)?.[1] ?? '').matchAll(/"(.*)"/g)].map((m) => m[1]);
  test('MD033 and MD040 are off for the prompt files only, and the config has no ignores key', () => {
    const cfg = r.read('.markdownlint-cli2.yaml');
    assert.deepEqual(promptFilter(cfg), ['prompts/**', '**/*.prompt.*']);
    assert.match(cfg, /^ {4}config:\n {6}MD033: false\n {6}MD040: false\n {4}combine: merge$/m);
    assert.equal(cfg.match(/^ {2}MD033:/gm), null, 'MD033 stays on outside the override');
    assert.doesNotMatch(cfg, /^ignores:/m);
  });
  test('the prompt filter matches the files that discover treats as prompts', () => {
    const globs = promptFilter(r.read('.markdownlint-cli2.yaml'));
    const samples = ['prompts/a.md', 'prompts/sub/a.md', 'docs/triage.prompt.md', 'docs/triage.prompt.en.md', 'a.prompt.md',
      'x/y.prompt.v2.md', 'docs/prompts/a.md', 'docs/prompt.md', 'docs/promptly.md', 'docs/my.prompts.md', 'docs/a.md', 'README.md'];
    for (const s of samples) {
      assert.equal(globs.some((g) => matchesGlob(s, g)), isPrompt(s), `${s}: the filter and discover disagree`);
    }
  });
  test('render refuses a markdownlint-cli2 older than 0.23.0: it ignores overrides', async () => {
    const pin = (version) => ({ ...VERSIONS, entries: { ...VERSIONS.entries, 'npm:markdownlint-cli2': { version, published: '2026-10-01T00:00:00Z' } } });
    const old = await run(discovery(), [], { versions: pin('0.22.9') });
    assert.notEqual(old.code, 0);
    assert.match(old.stderr, /markdownlint-cli2 0\.22\.9 is older than 0\.23\.0/);
    assert.equal((await run(discovery(), [], { versions: pin('0.23.0') })).code, 0);
    assert.equal((await run(discovery(), [], { versions: pin('0.100.0') })).code, 0, 'versions compare as numbers');
  });
  test('the rendered Markdown passes markdownlint-cli2 (skips when it is not on PATH)', (t) => {
    const bin = markdownlintBin();
    if (!bin) { t.skip('markdownlint-cli2 is not on PATH'); return; }
    const lint = spawnSync(bin, ['**/*.md', '#**/node_modules'], { cwd: r.outDir, encoding: 'utf8', env: MD_ENV, timeout: 60_000, killSignal: 'SIGKILL' });
    assert.equal(lint.status, 0, `${lint.stdout}\n${lint.stderr}`);
  });
});

describe('render: the output directory (F3)', async () => {
  test('a rerun removes files of the earlier run and `written` lists every file on disk', async () => {
    const work = tempDir();
    const first = await run(discovery(), [], { work });
    assert.equal(first.code, 0, first.stderr);
    assert.ok(first.read('biome.json'));
    const second = await run(discovery(), [], { work, repoFiles: { 'biome.json': '{}\n' } });
    assert.equal(second.code, 0, second.stderr);
    assert.equal(second.read('biome.json'), null, 'the stale staged biome.json is gone');
    assert.ok(second.report.skipped_existing.includes('biome.json'));
    const onDisk = listFiles(second.outDir).filter((p) => p !== REPORT_PATH).sort();
    assert.deepEqual(second.report.written, onDisk);
  });
  test('an --out that contains --repo-dir is refused with exit 2', async () => {
    const work = tempDir();
    mkdirSync(join(work, 'repo'), { recursive: true });
    writeFileSync(join(work, 'repo', 'keep.txt'), 'keep\n');
    writeFileSync(join(work, 'd.json'), JSON.stringify(discovery()));
    writeFileSync(join(work, 'v.json'), JSON.stringify(VERSIONS));
    const err = [];
    const code = await main(['render', '--discovery', join(work, 'd.json'), '--versions', join(work, 'v.json'),
      '--out', work, '--repo-dir', join(work, 'repo'), '--now', NOW],
    { deps: stubDeps(), out: () => {}, err: (s) => err.push(s) });
    assert.equal(code, 2);
    assert.match(err.join('\n'), /equals or contains --repo-dir/);
    assert.ok(existsSync(join(work, 'repo', 'keep.txt')));
  });
  test('a non-empty --out without a render report is refused with exit 2', async () => {
    const work = tempDir();
    mkdirSync(join(work, 'out'), { recursive: true });
    writeFileSync(join(work, 'out', 'notes.txt'), 'mine\n');
    const r = await run(discovery(), [], { work });
    assert.equal(r.code, 2);
    assert.match(r.stderr, /holds files but no/);
    assert.ok(existsSync(join(work, 'out', 'notes.txt')));
  });
});

describe('render: dev_dependencies (F6, F15)', async () => {
  test('lists every tool the tasks call that package.json lacks, with its version', async () => {
    const pkg = JSON.stringify({ devDependencies: { typescript: '6.0.3' } });
    const r = await run(discovery(), [], { repoFiles: { 'package.json': pkg } });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.report.dev_dependencies.map((d) => [d.name, d.version]), [['@biomejs/biome', '2.6.7'], ['vitest', '4.2.0']]);
    for (const d of r.report.dev_dependencies) assert.ok(d.reason);
  });
  test('an empty repo with a Declared typescript stack is dormant: no dev_dependencies (X1)', async () => {
    const r = await run(discovery({ shape: 'empty', signals: ['README.md'] }), ['--declared', 'typescript'], { repoFiles: { 'README.md': '# demo\n' } });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.report.dev_dependencies, []);
    assert.equal(r.report.dormant_stack, true);
    assert.ok(r.report.decisions.some((d) => d.key === 'dormant_stack'));
    assert.deepEqual(r.report.dormant_dev_tools.map((d) => d.name), ['@biomejs/biome', 'typescript', 'vitest']);
    assert.doesNotMatch(r.read('.github/dependabot.yml'), /package-ecosystem: npm/);
    assert.ok(r.report.decisions.some((d) => d.key === 'dependabot_dormant' && d.needs_review));
  });
  test('a repo with a package.json that lacks Biome lists it and is not dormant (X1)', async () => {
    const pkg = JSON.stringify({ devDependencies: { typescript: '6.0.3', vitest: '4.2.0' } });
    const r = await run(discovery(), [], { repoFiles: { 'package.json': pkg } });
    assert.equal(r.code, 0, r.stderr);
    assert.deepEqual(r.report.dev_dependencies.map((d) => d.name), ['@biomejs/biome']);
    assert.equal(r.report.dormant_stack, false);
    assert.ok(!r.report.decisions.some((d) => d.key === 'dormant_stack'));
  });
  test('an empty-shape repo that already has a root package.json is not dormant', async () => {
    const r = await run(discovery({ shape: 'empty', signals: [] }), ['--declared', 'typescript'], { repoFiles: { 'package.json': '{}' } });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.report.dormant_stack, false);
    assert.deepEqual(r.report.dev_dependencies.map((d) => d.name), ['@biomejs/biome', 'typescript', 'vitest']);
    assert.deepEqual(r.report.dormant_dev_tools, []);
    assert.match(r.read('.github/dependabot.yml'), /package-ecosystem: npm/);
  });
  test('a repo that has every tool needs none; docs-repo needs none', async () => {
    const pkg = JSON.stringify({ devDependencies: { '@biomejs/biome': '2.6.7', typescript: '6.0.3', vitest: '4.2.0' } });
    const r = await run(discovery(), [], { repoFiles: { 'package.json': pkg } });
    assert.deepEqual(r.report.dev_dependencies, []);
    const d = await run(discovery({ shape: 'docs-repo' }));
    assert.deepEqual(d.report.dev_dependencies, []);
  });
  test('spec asks for the dev tool versions', () => {
    const keys = requiredKeys({ discovery: discovery() });
    assert.ok(keys.includes('npm:typescript') && keys.includes('npm:vitest'));
    assert.ok(requiredKeys({ discovery: discovery({ facts: { tests: 'jest' } }) }).includes('npm:jest-junit'));
  });
  test('Jest tasks write JUnit XML to reports/ and jest-junit is listed', async () => {
    const pkg = JSON.stringify({ devDependencies: { jest: '^30.0.0', typescript: '6.0.3', '@biomejs/biome': '2.6.7' } });
    const r = await run(discovery({ facts: { tests: 'jest' } }), [], { repoFiles: { 'package.json': pkg } });
    assert.equal(r.code, 0, r.stderr);
    const mise = r.read('mise.toml');
    assert.match(mise, /run = "JEST_JUNIT_OUTPUT_DIR=reports JEST_JUNIT_OUTPUT_NAME=junit-unit\.xml pnpm exec jest --ci --reporters=default --reporters=jest-junit --passWithNoTests --testPathIgnorePatterns integration"/);
    assert.match(mise, /JEST_JUNIT_OUTPUT_NAME=junit-integration\.xml pnpm exec jest --ci --reporters=default --reporters=jest-junit --passWithNoTests --testPathPatterns integration"/);
    assert.deepEqual(r.report.dev_dependencies.map((d) => [d.name, d.version]), [['jest-junit', '16.0.0']]);
  });
  // test-baseline counts only REPORT_FILES: each shape's test tasks must write exactly those.
  test('the test tasks of every runner write the report files that test-baseline counts', async () => {
    const pkg = JSON.stringify({ devDependencies: { jest: '^30.0.0', typescript: '6.0.3', '@biomejs/biome': '2.6.7' } });
    const renders = {
      vitest: await run(discovery()),
      jest: await run(discovery({ facts: { tests: 'jest' } }), [], { repoFiles: { 'package.json': pkg } }),
      pytest: await run(discovery({ shape: 'python' }), [], { repoFiles: { 'pyproject.toml': '[project]\nname = "demo"\nrequires-python = ">=3.12"\n', 'uv.lock': uvLock('demo') } }),
    };
    for (const [runner, r] of Object.entries(renders)) {
      assert.equal(r.code, 0, r.stderr);
      const mise = r.read('mise.toml');
      const written = ['test', 'test-integration'].map((task) => miseTaskRun(mise, task).join(' ').match(/(?:reports\/|JEST_JUNIT_OUTPUT_DIR=reports JEST_JUNIT_OUTPUT_NAME=)(junit-[a-z]+\.xml)/)?.[1]);
      assert.deepEqual(written, REPORT_FILES, runner);
      assert.deepEqual(miseTaskRun(mise, 'test-baseline'), ['node .github/ci/test-baseline.mjs reports/'], runner);
    }
  });
  // X4, X1: each test command enables its JUnit reporter and passes with no tests, for both
  // package managers and both runners.
  for (const pm of ['pnpm', 'npm']) {
    const exec = pm === 'npm' ? 'npm exec --no --' : 'pnpm exec';
    test(`${pm} + Vitest: both test tasks set the reporters and --passWithNoTests`, () => {
      const { files } = renderRepoFiles({ discovery: discovery({ facts: { package_manager: pm } }), versions: VERSIONS, options: { now: NOW, assets_dir: fakeAssets() } });
      const runs = files.get('mise.toml').split('\n').filter((l) => /\bvitest run\b/.test(l));
      assert.equal(runs.length, 2);
      for (const [project, report] of [['unit', 'junit-unit'], ['integration', 'junit-integration']]) {
        assert.ok(runs.includes(`run = "${exec} vitest run --project ${project} --passWithNoTests --reporter=default --reporter=github-actions --reporter=junit --outputFile.junit=reports/${report}.xml"`), runs.join('\n'));
      }
    });
    test(`${pm} + Jest: both test tasks set the reporters and --passWithNoTests`, () => {
      const { files } = renderRepoFiles({ discovery: discovery({ facts: { package_manager: pm, tests: 'jest' } }), versions: VERSIONS, options: { now: NOW, assets_dir: fakeAssets(), package_json: { devDependencies: { jest: '30.0.0' } } } });
      const runs = files.get('mise.toml').split('\n').filter((l) => /\bjest --ci\b/.test(l));
      assert.equal(runs.length, 2);
      for (const l of runs) {
        assert.ok(l.includes(`${exec} jest --ci --reporters=default --reporters=jest-junit --passWithNoTests `), l);
      }
    });
  }
  test('a kept Vitest config needs no reporter; the decision says the tasks set it (X4)', async () => {
    const r = await run(discovery(), [], { repoFiles: { 'vitest.config.ts': 'export default {}\n' } });
    const d = r.report.decisions.find((x) => x.key === 'vitest_config');
    assert.match(d.value, /kept vitest\.config\.ts; it must define the projects unit and integration \(the test tasks set the reporters/);
  });
  test('the seeded test baseline expects no reports yet', async () => {
    const r = await run(discovery());
    assert.equal(JSON.parse(r.read('.github/ci/test-baseline.json')).reports_expected, false);
  });
});

describe('render: Jest version picks the path flag (F49)', async () => {
  const jestRun = (range) => run(discovery({ facts: { tests: 'jest' } }), [], {
    repoFiles: range ? { 'package.json': JSON.stringify({ devDependencies: { jest: range } }) } : {},
  });
  test('Jest 29 uses --testPathPattern', async () => {
    const r = await jestRun('^29.7.0');
    assert.match(r.read('mise.toml'), /--testPathPattern integration"/);
    assert.ok(!r.report.decisions.some((d) => d.key === 'jest_version'));
  });
  test('Jest 30 uses --testPathPatterns', async () => {
    assert.match((await jestRun('30.2.0')).read('mise.toml'), /--testPathPatterns integration"/);
  });
  test('an unknown version uses the Jest 30 name and needs review', async () => {
    const r = await jestRun(null);
    assert.match(r.read('mise.toml'), /--testPathPatterns integration"/);
    assert.ok(r.report.decisions.some((d) => d.key === 'jest_version' && d.needs_review));
  });
});

describe('render: Renovate (F32)', async () => {
  test('a Renovate config means no dependabot.yml and a needs_review decision', async () => {
    const r = await run(discovery({ facts: { renovate: true } }));
    assert.equal(r.code, 0, r.stderr);
    assert.equal(r.read('.github/dependabot.yml'), null);
    assert.ok(!r.manifest.seeded_files.includes('.github/dependabot.yml'));
    assert.ok(r.report.decisions.some((d) => d.key === 'dependabot' && d.needs_review && /Renovate/.test(d.value)));
  });
});

describe('render: tool configs are protected (F44)', async () => {
  const codeownersPaths = (text) => text.split('\n').filter((l) => l && !l.startsWith('#')).map((l) => l.split(/\s+/)[0]);
  const covered = (paths, file) => paths.some((p) => codeownersMatcher(p)(file));
  test('typescript CODEOWNERS covers the ESLint, Jest, Vite, markdownlint and editorconfig files', async () => {
    const r = await run(discovery());
    const paths = codeownersPaths(r.read('.github/CODEOWNERS'));
    for (const f of ['eslint.config.js', 'packages/a/eslint.config.mjs', '.eslintrc.json', 'jest.config.ts',
      'vite.config.ts', '.markdownlint.json', 'docs/.markdownlint.yaml', '.markdownlint-cli2.yaml', '.editorconfig']) {
      assert.ok(covered(paths, f), `${f} is not protected`);
    }
    assert.ok(!covered(paths, 'src/index.ts'));
  });
  test('docs-repo CODEOWNERS covers markdownlint, shellcheck and editorconfig files', async () => {
    const r = await run(discovery({ shape: 'docs-repo' }));
    const paths = codeownersPaths(r.read('.github/CODEOWNERS'));
    for (const f of ['.markdownlint-cli2.yaml', '.markdownlint.jsonc', '.shellcheckrc', '.editorconfig']) {
      assert.ok(covered(paths, f), `${f} is not protected`);
    }
    assert.ok(!covered(paths, 'biome.json'));
  });
  test('PROTECTED_PATHS lists the new patterns', () => {
    for (const p of ['eslint.config.*', '.eslintrc*', 'jest.config.*', 'vite.config.*', '.markdownlint*', '.markdownlint-cli2.*', '.shellcheckrc', '.editorconfig']) {
      assert.ok(PROTECTED_PATHS.includes(p), p);
    }
  });
});

describe('render: seeded Vitest config skips agent worktrees (F47)', async () => {
  test('both projects exclude .claude and .git', async () => {
    const v = (await run(discovery())).read('vitest.config.ts');
    assert.equal(v.match(/"\*\*\/\.claude\/\*\*"/g)?.length, 2);
    assert.equal(v.match(/"\*\*\/\.git\/\*\*"/g)?.length, 2);
  });
});

describe('render: a kept mise.toml keeps its own markdownlint-cli2 and lint-docs task', async () => {
  const mise = '[tools]\nnode = "24"\n';
  const key = 'mise.toml lint-docs';
  test('a kept mise.toml with the seeded markdownlint config gets a needs_review decision', async () => {
    const r = await run(discovery(), [], { repoFiles: { 'mise.toml': mise } });
    assert.equal(r.code, 0, r.stderr);
    assert.ok(r.read('.markdownlint-cli2.yaml'));
    const d = r.report.decisions.find((x) => x.key === key);
    assert.ok(d?.needs_review, 'decision present and flagged');
    assert.match(d.value, /0\.23\.0/);
  });
  test('no such decision without a kept mise.toml, or when the markdownlint config is not seeded', async () => {
    const fresh = await run(discovery());
    assert.ok(!fresh.report.decisions.some((x) => x.key === key));
    const other = await run(discovery(), [], { repoFiles: { 'mise.toml': mise, '.markdownlint.yaml': 'default: true\n' } });
    assert.ok(!other.report.decisions.some((x) => x.key === key));
  });
});

describe('render: alternative config names count as existing (F50)', async () => {
  const r = await run(discovery(), [], {
    repoFiles: { 'biome.jsonc': '{}\n', CODEOWNERS: '* @octo\n', '.github/dependabot.yaml': 'version: 2\n', '.markdownlint.yaml': 'default: true\n' },
  });
  test('the seeded file is skipped and a needs_review decision names the existing one', () => {
    assert.equal(r.code, 0, r.stderr);
    for (const [seeded, alt] of [['biome.json', 'biome.jsonc'], ['.github/dependabot.yml', '.github/dependabot.yaml'], ['.markdownlint-cli2.yaml', '.markdownlint.yaml']]) {
      assert.equal(r.read(seeded), null, seeded);
      assert.ok(r.report.skipped_existing.includes(seeded), seeded);
      assert.ok(r.report.decisions.some((d) => d.key === seeded && d.needs_review && d.value.includes(alt)), seeded);
    }
  });
  test('a root CODEOWNERS gets the ci-setup block and no .github/CODEOWNERS is written (Z1)', () => {
    assert.equal(r.read('.github/CODEOWNERS'), null);
    assert.ok(r.read('CODEOWNERS').startsWith('* @octo\n'));
    assert.match(r.read('CODEOWNERS'), /^# ci-setup:start$/m);
    assert.ok(!r.report.skipped_existing.some((p) => p.endsWith('CODEOWNERS')));
    assert.ok(r.report.merged_existing.includes('CODEOWNERS'));
    assert.ok(r.report.written.includes('CODEOWNERS'));
    assert.ok(!r.report.written.includes('.github/CODEOWNERS'));
    assert.ok(r.manifest.seeded_files.includes('CODEOWNERS'));
    assert.ok(!r.manifest.seeded_files.includes('.github/CODEOWNERS'));
    const d = r.report.decisions.find((x) => x.key === 'CODEOWNERS');
    assert.ok(d?.needs_review);
    assert.match(d.value, /line 1 `\* @octo`/);
  });
  test('docs/CODEOWNERS counts too: the block goes there (Z1)', async () => {
    const d = await run(discovery(), [], { repoFiles: { 'docs/CODEOWNERS': '* @octo\n' } });
    assert.equal(d.code, 0, d.stderr);
    assert.equal(d.read('.github/CODEOWNERS'), null);
    assert.match(d.read('docs/CODEOWNERS'), /^\* @octo\n\n# ci-setup:start\n/);
    assert.ok(d.report.written.includes('docs/CODEOWNERS'));
  });
});

describe('render: an existing CODEOWNERS gets the protected paths merged in (Z1)', async () => {
  const work = tempDir();
  const existing = '# team rules\n/src/ @someone\n';
  const first = await run(discovery(), [], { repoFiles: { '.github/CODEOWNERS': existing }, work });
  const text = first.read('.github/CODEOWNERS');
  // CODEOWNERS is last-match-wins.
  const ownerOf = (file) => {
    let owner = null;
    for (const raw of text.split('\n')) {
      const t = raw.trim();
      if (!t || t.startsWith('#')) continue;
      const [pattern, ...owners] = t.split(/\s+/);
      if (codeownersMatcher(pattern)(file)) owner = owners.join(' ');
    }
    return owner;
  };
  test('the existing text stays byte-identical and the block ends the file', () => {
    assert.equal(first.code, 0, first.stderr);
    assert.ok(text.startsWith(existing));
    assert.ok(text.endsWith('# ci-setup:end\n'));
    const block = text.slice(text.indexOf('# ci-setup:start'));
    for (const p of first.manifest.protected_paths) {
      assert.match(block, new RegExp(`^${p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+@octo$`, 'm'), p);
    }
  });
  test('last match wins: the owner owns the protected paths and @someone keeps src/', () => {
    for (const f of ['mise.toml', '.github/ci/classify.mjs', 'biome.json', 'AGENTS.md']) assert.equal(ownerOf(f), '@octo', f);
    assert.equal(ownerOf('src/x.ts'), '@someone');
  });
  test('the report merges it, writes it, seeds it and asks for review', () => {
    assert.ok(!first.report.skipped_existing.includes('.github/CODEOWNERS'));
    assert.ok(first.report.merged_existing.includes('.github/CODEOWNERS'));
    assert.ok(first.report.written.includes('.github/CODEOWNERS'));
    assert.ok(first.manifest.seeded_files.includes('.github/CODEOWNERS'));
    const d = first.report.decisions.find((x) => x.key === '.github/CODEOWNERS');
    assert.ok(d?.needs_review);
    assert.match(d.value, /appended the ci-setup block/);
    assert.match(d.value, /no earlier rule matches a protected path/);
  });
  test('a re-run on the merged file leaves one block and the same text', async () => {
    const again = await run(discovery(), [], { repoFiles: { '.github/CODEOWNERS': text } });
    const t2 = again.read('.github/CODEOWNERS');
    assert.equal(t2.match(/^# ci-setup:start$/gm).length, 1);
    assert.equal(t2.match(/^# ci-setup:end$/gm).length, 1);
    assert.equal(t2, text);
  });
  test('a rule after an earlier block moves above the new block', async () => {
    const again = await run(discovery(), [], { repoFiles: { '.github/CODEOWNERS': `${text}/.github/ @someone\n` } });
    const t2 = again.read('.github/CODEOWNERS');
    assert.equal(t2.match(/^# ci-setup:start$/gm).length, 1);
    assert.ok(t2.indexOf('/.github/ @someone') < t2.indexOf('# ci-setup:start'));
    assert.match(again.report.decisions.find((x) => x.key === '.github/CODEOWNERS').value, /overrides these earlier rules.*`\/\.github\/ @someone`/);
  });
  test('a broken marker pair fails the render', async () => {
    const broken = await run(discovery(), [], { repoFiles: { '.github/CODEOWNERS': '# ci-setup:start\n/src/ @someone\n' } });
    assert.equal(broken.code, 1);
    assert.match(broken.stderr, /broken # ci-setup:start/);
  });
  test('.github/CODEOWNERS wins over a root CODEOWNERS', async () => {
    const both = await run(discovery(), [], { repoFiles: { '.github/CODEOWNERS': existing, CODEOWNERS: '* @x\n' } });
    assert.equal(both.read('CODEOWNERS'), null);
    assert.ok(both.read('.github/CODEOWNERS').startsWith(existing));
  });
  test('a symlinked CODEOWNERS is not written through and needs review', async () => {
    const w = tempDir();
    mkdirSync(join(w, 'repo', '.github'), { recursive: true });
    writeFileSync(join(w, 'target'), '* @x\n');
    symlinkSync(join(w, 'target'), join(w, 'repo', '.github', 'CODEOWNERS'));
    const s = await run(discovery(), [], { work: w });
    assert.equal(s.code, 0, s.stderr);
    assert.equal(s.read('.github/CODEOWNERS'), null);
    assert.ok(!s.report.written.includes('.github/CODEOWNERS'));
    assert.equal(readFileSync(join(w, 'target'), 'utf8'), '* @x\n');
    assert.ok(s.report.decisions.some((x) => x.key === '.github/CODEOWNERS' && x.needs_review && /symlink/.test(x.value)));
  });
  test('without an existing CODEOWNERS the output is the plain seeded file', async () => {
    const plain = await run(discovery());
    const c = plain.read('.github/CODEOWNERS');
    assert.ok(c.startsWith('# Seeded by ci-setup'));
    assert.doesNotMatch(c, /ci-setup:start/);
    assert.ok(!plain.report.decisions.some((x) => x.key.endsWith('CODEOWNERS')));
  });
});

describe('render: AGENTS.md and gh actions-lock --verify (F53)', async () => {
  test('lockfile mode says --verify is read-only, part of the Gate, and what to do without the extension', async () => {
    const a = (await run(discovery())).read('AGENTS.md');
    assert.match(a, /Never run `gh actions-lock` without `--verify`/);
    assert.match(a, /`gh actions-lock --verify` is read-only and part of the Gate/);
    assert.match(a, /hand the check to the owner/);
  });
});

describe('render: organization-owned repos (F56)', async () => {
  const org = { repo: { owner: 'acme', full_name: 'acme/demo', owner_type: 'Organization' } };
  test('without --owner, render exits 2 and names the problem', async () => {
    const r = await run(discovery(org));
    assert.equal(r.code, 2);
    assert.match(r.stderr, /organization acme; pass --owner/);
    assert.equal(r.report, null);
  });
  test('with --owner, CODEOWNERS names that person', async () => {
    const r = await run(discovery(org), ['--owner', 'alice']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(r.read('.github/CODEOWNERS'), /^\/\.github\/\s+@alice$/m);
    assert.doesNotMatch(r.read('.github/CODEOWNERS'), /@acme/);
  });
});

describe('render: owned hashes ignore uses: refs (contract 1)', async () => {
  test('the manifest hash equals ownedHash, so a ref bump keeps it', async () => {
    const r = await run(discovery());
    const bumped = CI_YML.replace('actions/checkout@v7.0.1', 'actions/checkout@0123456789abcdef0123456789abcdef01234567 # v7.0.2');
    assert.equal(r.manifest.owned_files['.github/workflows/ci.yml'], `sha256:${ownedHash(bumped)}`);
  });
  test('jobs.forced_off_flags passes through to the report', async () => {
    const deps = stubDeps();
    const inner = deps.renderWorkflows;
    deps.renderWorkflows = (a) => { const w = inner(a); w.jobs.forced_off_flags = ['code', 'e2e']; return w; };
    const r = await run(discovery(), [], { deps });
    assert.deepEqual(r.report.jobs.forced_off_flags, ['code', 'e2e']);
  });
});

describe('render: an existing .gitignore that lacks the test-output entries (F43)', async () => {
  test('a needs_review decision names each missing entry', async () => {
    const r = await run(discovery(), [], { repoFiles: { '.gitignore': 'node_modules/\n/reports\ntest-results/**\n' } });
    assert.equal(r.code, 0, r.stderr);
    const d = r.report.decisions.find((x) => x.key === '.gitignore');
    assert.equal(d?.needs_review, true);
    assert.match(d.value, /lacks playwright-report\/, \.claude\/worktrees\//);
    assert.doesNotMatch(d.value, /reports\/,|test-results/);
  });
  test('no decision when the .gitignore lists every entry, or when the repo has none', async () => {
    const full = await run(discovery(), [], { repoFiles: { '.gitignore': `${GITIGNORE_ENTRIES.join('\n')}\n` } });
    assert.equal(full.report.decisions.some((x) => x.key === '.gitignore'), false);
    const none = await run(discovery());
    assert.equal(none.report.decisions.some((x) => x.key === '.gitignore'), false);
  });
  test('the bootstrap .gitignore lists every entry, the Python ones too', () => {
    const boot = JSON.parse(readFileSync(new URL('../assets/api/bootstrap.json', import.meta.url), 'utf8'));
    assert.deepEqual(missingGitignoreEntries(boot.files['.gitignore'], gitignoreEntries('python')), []);
  });
  test('python: bytecode, egg-info and coverage data are asked for; *.py[cod] covers *.pyc', async () => {
    const files = { 'pyproject.toml': '[project]\nname = "demo"\nrequires-python = ">=3.12"\n', 'uv.lock': uvLock('demo') };
    const lacking = await run(discovery({ shape: 'python' }), [], { repoFiles: { ...files, '.gitignore': `${GITIGNORE_ENTRIES.join('\n')}\n` } });
    const d = lacking.report.decisions.find((x) => x.key === '.gitignore');
    assert.equal(d?.needs_review, true);
    assert.match(d.value, /lacks __pycache__\/, \*\.pyc, \*\.egg-info\/, \.coverage, htmlcov\//);
    const github = ['__pycache__/', '*.py[cod]', '*.egg-info/', '.coverage', 'htmlcov/'];
    const full = await run(discovery({ shape: 'python' }), [], { repoFiles: { ...files, '.gitignore': `${[...GITIGNORE_ENTRIES, ...github].join('\n')}\n` } });
    assert.equal(full.report.decisions.some((x) => x.key === '.gitignore'), false);
    // The TypeScript shape does not ask for them.
    assert.deepEqual(gitignoreEntries('typescript'), GITIGNORE_ENTRIES);
  });
  test('only a shape with an e2e job asks for the Playwright outputs', async () => {
    const files = { 'pyproject.toml': '[project]\nname = "demo"\nrequires-python = ">=3.12"\n', 'uv.lock': uvLock('demo') };
    const ask = async (disc, repoFiles = {}) => (await run(disc, [], { repoFiles: { ...repoFiles, '.gitignore': 'node_modules/\n' } }))
      .report.decisions.find((x) => x.key === '.gitignore')?.value ?? '';
    for (const [shape, value] of [['python', await ask(discovery({ shape: 'python' }), files)], ['docs-repo', await ask(discovery({ shape: 'docs-repo' }))]]) {
      assert.match(value, /lacks reports\/, \.claude\/worktrees\//, shape);
      assert.doesNotMatch(value, /test-results|playwright-report/, shape);
    }
    assert.match(await ask(discovery()), /test-results\/, playwright-report\//, 'typescript has the e2e job');
  });
});

describe('render: a re-run on a repo whose recorded stack differs (stack_migration)', async () => {
  const pyFiles = { 'pyproject.toml': '[project]\nname = "demo"\nrequires-python = ">=3.12"\n', 'uv.lock': uvLock('demo') };
  test('discover kept docs-repo for python code: the decision says that no job checks it and that nothing switches', async () => {
    const disc = { ...discovery({ shape: 'docs-repo', declared: ['docs'], facts: { weak_languages: ['python'] } }), detected_shape: 'python',
      recorded_stack: 'docs-repo', stack_migration: { recorded: 'docs-repo', detected: 'python' } };
    const p = await run(disc, [], { repoFiles: pyFiles });
    assert.equal(p.code, 0, p.stderr);
    assert.equal(p.manifest.stack, 'docs-repo');
    assert.doesNotMatch(p.read('.github/workflows/ci.yml'), /\n {2}test:/);
    assert.ok(p.report.decisions.some((x) => x.key === 'unchecked_code' && x.needs_review && /python/.test(x.value)));
    const d = p.report.decisions.find((x) => x.key === 'stack_migration');
    assert.ok(d?.needs_review);
    assert.match(d.value, /records the stack docs-repo, and the repo now holds python code; no job checks that code/);
    assert.match(d.value, /does not switch an existing setup to another stack \(issue 14/);
    assert.doesNotMatch(d.value, /delete|--declared/i);
  });
});

// The run commands of one task in a rendered mise.toml, in order. It reads the TOML string forms
// that the templates use: basic ("..."), literal ('...') and multi-line literal ('''...''').
function miseTaskRun(mise, task) {
  const header = `[tasks.${/^[\w-]+$/.test(task) ? task : `"${task}"`}]`;
  const start = mise.indexOf(`\n${header}\n`);
  assert.ok(start >= 0, `mise.toml has no ${header}`);
  const body = mise.slice(start + header.length + 2).split(/\n\[/)[0];
  const value = body.slice(body.search(/^run = /m) + 'run = '.length);
  const re = /'''([\s\S]*?)'''|"((?:[^"\\\n]|\\.)*)"|'([^'\n]*)'/g;
  const first = value.trimStart()[0];
  const out = [];
  for (const m of value.matchAll(re)) {
    out.push(m[1] ?? (m[2] !== undefined ? JSON.parse(`"${m[2]}"`) : m[3]));
    if (first !== '[') break;
  }
  return out;
}

// A tool from PATH that answers `args` with exit 0, or null. A mise shim can fail to start.
function toolOnPath(bin, args) {
  const r = spawnSync(bin, args, { encoding: 'utf8', env: MD_ENV, timeout: 30_000, killSignal: 'SIGKILL' });
  return r.error || r.status !== 0 ? null : bin;
}

const TASK_GIT_ENV = {
  ...MD_ENV,
  // The secrets task reads SCAN_BASE and SCAN_PUSH_BASE; an inherited value changes what it scans.
  SCAN_BASE: '', SCAN_PUSH_BASE: '',
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'ci-setup test', GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'ci-setup test', GIT_COMMITTER_EMAIL: 'test@example.invalid',
};

function taskRepo() {
  const dir = tempDir();
  const git = (...args) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8', env: TASK_GIT_ENV });
    if (r.status !== 0 && args[0] !== 'merge') throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  git('init', '-q', '-b', 'main');
  const put = (p, text) => { mkdirSync(join(dir, p, '..'), { recursive: true }); writeFileSync(join(dir, p), text); };
  return { dir, git, put };
}

// Runs the commands of a task as mise does: in order, each with `sh -c -e`, stopping at the first
// failure. Returns the exit status and the combined output.
function runTask(commands, cwd, env = {}) {
  let output = '';
  for (const cmd of commands) {
    const r = spawnSync('sh', ['-c', '-e', cmd], { cwd, encoding: 'utf8', env: { ...TASK_GIT_ENV, ...env }, timeout: 60_000, killSignal: 'SIGKILL' });
    output += `${r.stdout}${r.stderr}`;
    if (r.status !== 0) return { status: r.status ?? 1, output };
  }
  return { status: 0, output };
}

describe('render: lint-shell checks only the shell files that git does not ignore', async () => {
  const r = await run(discovery({ shape: 'docs-repo' }));
  const commands = miseTaskRun(r.read('mise.toml') ?? '', 'lint-shell');
  const shfmtCommands = commands.slice(1);
  const GOOD = '#!/bin/sh\necho ok\n';
  const BAD = '#!/bin/sh\nif true;  then\necho  bad\nfi\n';

  test('the task lists shellcheck, two probes, then shfmt over the paths that git does not ignore', () => {
    assert.equal(commands.length, 4);
    assert.equal(commands[0], "git ls-files -z '*.sh' '*.bash' | xargs -0 -r shellcheck");
    assert.equal(commands[1], 'shfmt -f . >/dev/null');
    assert.equal(commands[2], 'git rev-parse --is-inside-work-tree >/dev/null');
    assert.match(commands[3], /^\{ git ls-files -z --cached --others --exclude-standard; printf '\\0'; shfmt -f=0 \.; \} \| /);
    assert.match(commands[3], /\| xargs -0 -r shfmt -d --$/);
    assert.doesNotMatch(commands.join('\n'), /shfmt -d \./);
  });

  // These two cases need no real shfmt: a stub stands in for it, so they never skip.
  const stubShfmt = (script) => {
    const bin = tempDir();
    writeFileSync(join(bin, 'shfmt'), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    return { PATH: `${bin}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin` };
  };

  test('a shfmt that cannot list files fails the task; it does not pass as an empty file list', () => {
    const repo = taskRepo();
    repo.put('run.sh', BAD);
    repo.git('add', 'run.sh');
    const broken = runTask(shfmtCommands, repo.dir, stubShfmt('exit 3'));
    assert.notEqual(broken.status, 0, broken.output);
  });

  test('outside a git work tree the task fails; inside one it passes', () => {
    // The stub lists run.sh for -f and -f=0 and accepts every file for -d.
    const env = stubShfmt('case "$1" in -f) echo run.sh ;; -f=0) printf "run.sh\\0" ;; esac; exit 0');
    const outside = tempDir();
    writeFileSync(join(outside, 'run.sh'), GOOD);
    const noRepo = runTask(shfmtCommands, outside, { ...env, GIT_CEILING_DIRECTORIES: join(outside, '..') });
    assert.notEqual(noRepo.status, 0, noRepo.output);
    const repo = taskRepo();
    repo.put('run.sh', GOOD);
    repo.git('add', 'run.sh');
    const ok = runTask(shfmtCommands, repo.dir, env);
    assert.equal(ok.status, 0, ok.output);
  });

  test('a badly formatted tracked script fails it; one in a gitignored directory does not (skips without shfmt or shellcheck)', (t) => {
    if (!toolOnPath('shfmt', ['--version']) || !toolOnPath('shellcheck', ['--version'])) {
      t.skip('shfmt or shellcheck is not on PATH'); return;
    }
    const repo = taskRepo();
    repo.put('.gitignore', '.claude/worktrees/\n');
    repo.put('bin/good.sh', GOOD);
    repo.put('bin/tool', `#!/usr/bin/env bash\n${BAD.split('\n').slice(1).join('\n')}`);
    repo.put('.claude/worktrees/other/scripts/bad.sh', BAD);
    repo.git('add', '.gitignore', 'bin');
    const failing = runTask(commands, repo.dir);
    assert.notEqual(failing.status, 0, failing.output);
    assert.match(failing.output, /bin\/tool/);
    assert.doesNotMatch(failing.output, /worktrees/);
    repo.put('bin/tool', '#!/usr/bin/env bash\nif true; then\n\techo bad\nfi\n');
    const passing = runTask(commands, repo.dir);
    assert.equal(passing.status, 0, passing.output);
  });

  test('it passes with no shell file, and fails a tracked script in a repo that ignores nothing (skips without shfmt)', (t) => {
    if (!toolOnPath('shfmt', ['--version'])) { t.skip('shfmt is not on PATH'); return; }
    const repo = taskRepo();
    repo.put('README.md', '# demo\n');
    repo.git('add', 'README.md');
    const empty = runTask(shfmtCommands, repo.dir);
    assert.equal(empty.status, 0, empty.output);
    repo.put('run.sh', BAD);
    repo.git('add', 'run.sh');
    const bad = runTask(shfmtCommands, repo.dir);
    assert.notEqual(bad.status, 0, bad.output);
    assert.match(bad.output, /run\.sh/);
  });

  test('file names keep their bytes: non-ASCII, spaces, a leading dash, and a path that a "!" rule re-includes (skips without shfmt)', (t) => {
    if (!toolOnPath('shfmt', ['--version'])) { t.skip('shfmt is not on PATH'); return; }
    const repo = taskRepo();
    repo.put('.gitignore', 'build/*\n!build/kept.sh\n');
    repo.put('hooks/café.sh', GOOD);
    repo.put('sp ace/a b.sh', GOOD);
    repo.put('-helper', GOOD);
    repo.put('build/ignored.sh', BAD);
    repo.put('build/kept.sh', GOOD);
    repo.git('add', '.gitignore', 'hooks');
    const good = runTask(shfmtCommands, repo.dir);
    assert.equal(good.status, 0, good.output);
    for (const p of ['hooks/café.sh', 'sp ace/a b.sh', '-helper', 'build/kept.sh']) {
      repo.put(p, BAD);
      const bad = runTask(shfmtCommands, repo.dir);
      assert.notEqual(bad.status, 0, `${p}: ${bad.output}`);
      assert.ok(bad.output.includes(p), `${p}: ${bad.output}`);
      repo.put(p, GOOD);
    }
  });
});

// A token that gitleaks' default github-pat rule detects. It is built at run time, so this file
// holds no secret-looking literal.
function fakeGithubToken() {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let body = '';
  for (let i = 0; i < 36; i++) body += alphabet[Math.floor(Math.random() * alphabet.length)];
  return ['gh', 'p_', body].join('');
}

describe('render: lint-shell leaves a submodule out, as CI does', async () => {
  const r = await run(discovery({ shape: 'docs-repo' }));
  const shfmtCommands = miseTaskRun(r.read('mise.toml') ?? '', 'lint-shell').slice(1);
  const GOOD = '#!/bin/sh\necho ok\n';
  const BAD = '#!/bin/sh\nif true;  then\necho  bad\nfi\n';

  // git check-ignore --stdin stops with "Pathspec ... is in submodule" at the first such path
  // and drops every later path, so a selection built on it passed a bad z.sh.
  test('a bad script inside a submodule does not fail it; a bad tracked script after it does (skips without shfmt)', (t) => {
    if (!toolOnPath('shfmt', ['--version'])) { t.skip('shfmt is not on PATH'); return; }
    const inner = taskRepo();
    inner.put('s.sh', BAD);
    inner.git('add', 's.sh');
    inner.git('commit', '-q', '-m', 'inner');
    const repo = taskRepo();
    repo.put('a.sh', GOOD);
    repo.put('z.sh', BAD);
    repo.git('add', 'a.sh', 'z.sh');
    repo.git('-c', 'protocol.file.allow=always', 'submodule', '--quiet', 'add', inner.dir, 'mod');
    const bad = runTask(shfmtCommands, repo.dir);
    assert.notEqual(bad.status, 0, bad.output);
    assert.match(bad.output, /z\.sh/);
    assert.doesNotMatch(bad.output, /mod\/s\.sh/);
    repo.put('z.sh', GOOD);
    const good = runTask(shfmtCommands, repo.dir);
    assert.equal(good.status, 0, good.output);
  });
});

describe('render: the Python audit task leaves out requirements that pip-audit cannot check by hash', async () => {
  const p = await run(discovery({ shape: 'python' }), [], { repoFiles: { 'pyproject.toml': '[project]\nname = "demo"\nrequires-python = ">=3.12"\n', 'uv.lock': uvLock('demo') } });
  // A uv export with a registry package, a git source, a direct URL, a marker and a hash-less pin.
  const exported = [
    '# This file was autogenerated by uv via the following command:',
    '#    uv export --frozen --format requirements.txt',
    'anyio==4.4.0 \\',
    '    --hash=sha256:aaa \\',
    '    --hash=sha256:bbb',
    '    # via demo',
    'six @ git+https://github.com/example/six@0123456789abcdef0123456789abcdef01234567',
    '    # via demo',
    'bar @ https://example.invalid/bar-1.0.tar.gz \\',
    '    --hash=sha256:ccc',
    "tomli==2.0.1 ; python_full_version < '3.11' \\",
    '    --hash=sha256:ddd',
    'plain==1.0',
    '',
  ].join('\n');
  // A fake uv: `uv export` writes the text above; `uv run` prints its arguments and the
  // requirements file that pip-audit would read.
  const fakeUv = [
    '#!/bin/sh',
    'if [ "$1" = export ]; then',
    '  while [ $# -gt 0 ]; do [ "$1" = --output-file ] && out=$2; shift; done',
    '  cat "$EXPORT_TEXT" > "$out"; exit 0',
    'fi',
    'echo "ARGS: $*"; prev=""',
    'for a in "$@"; do [ "$prev" = --requirement ] && sed "s/^/AUDITED: /" "$a"; prev=$a; done',
    'exit "${PIP_AUDIT_EXIT:-0}"',
    '',
  ].join('\n');
  test('hashed == pins reach pip-audit; each other requirement is printed as not audited; the exit status is pip-audit\'s', () => {
    assert.equal(p.code, 0, p.stderr);
    const dir = tempDir();
    mkdirSync(join(dir, 'bin'));
    writeFileSync(join(dir, 'bin', 'uv'), fakeUv, { mode: 0o755 });
    writeFileSync(join(dir, 'export.txt'), exported);
    const env = { PATH: `${join(dir, 'bin')}:${process.env.PATH}`, EXPORT_TEXT: join(dir, 'export.txt'), TMPDIR: dir };
    const r = runTask(miseTaskRun(p.read('mise.toml'), 'audit'), dir, env);
    assert.equal(r.status, 0, r.output);
    const audited = r.output.split('\n').filter((l) => l.startsWith('AUDITED: ')).map((l) => l.slice(9).split(' ')[0]);
    assert.deepEqual(audited, ['anyio==4.4.0', 'tomli==2.0.1']);
    for (const name of ['six', 'bar', 'plain']) {
      assert.match(r.output, new RegExp(`^::warning title=audit::not audited: ${name} has no hash or no == pin`, 'm'), name);
    }
    const args = r.output.split('\n').find((l) => l.startsWith('ARGS: '));
    assert.match(args, /^ARGS: run --locked --all-extras --all-groups pip-audit --requirement \S+ --require-hashes --disable-pip --progress-spinner off$/);
    // A vulnerability still fails the task.
    assert.equal(runTask(miseTaskRun(p.read('mise.toml'), 'audit'), dir, { ...env, PIP_AUDIT_EXIT: '1' }).status, 1);
  });
});

describe('render: the secrets task scans what a merge commit adds', async () => {
  const shapes = {
    typescript: await run(discovery()),
    'docs-repo': await run(discovery({ shape: 'docs-repo' })),
    python: await run(discovery({ shape: 'python' }), [], { repoFiles: { 'pyproject.toml': '[project]\nname = "demo"\nrequires-python = ">=3.12"\n', 'uv.lock': uvLock('demo') } }),
    rust: await run(discovery({ shape: 'rust', facts: { rust: rustFacts() } }), [], { repoFiles: { 'Cargo.toml': '[package]\nname = "demo"\nversion = "0.1.0"\nedition = "2024"\n', 'Cargo.lock': 'version = 4\n' } }),
  };

  test('both shapes pass --remerge-diff to git log', () => {
    for (const [shape, r] of Object.entries(shapes)) {
      const [cmd] = miseTaskRun(r.read('mise.toml') ?? '', 'secrets');
      assert.match(cmd, /gitleaks git --redact --exit-code 1 --log-opts="--remerge-diff \$\{from\}\.\.HEAD"/, shape);
    }
  });

  test('a range that git log cannot read fails the task before gitleaks runs (gitleaks would exit 0; skips on a git older than 2.36)', (t) => {
    const probe = taskRepo();
    probe.put('a.txt', 'one\n');
    probe.git('add', 'a.txt');
    probe.git('commit', '-q', '-m', 'one');
    if (spawnSync('git', ['log', '-n', '0', '--remerge-diff', 'HEAD'], { cwd: probe.dir, env: TASK_GIT_ENV }).status !== 0) {
      t.skip('this git has no --remerge-diff (older than 2.36)'); return;
    }
    for (const [shape, r] of Object.entries(shapes)) {
      const commands = miseTaskRun(r.read('mise.toml') ?? '', 'secrets');
      assert.match(commands[0], /then git log -n 0 --remerge-diff "\$\{from\}\.\.HEAD" >\/dev\/null && gitleaks git /, shape);
      const repo = taskRepo();
      repo.put('a.txt', 'one\n');
      repo.git('add', 'a.txt');
      repo.git('commit', '-q', '-m', 'one');
      // A stub gitleaks that always passes: the probe alone must fail the task.
      const bin = tempDir();
      writeFileSync(join(bin, 'gitleaks'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
      const env = { PATH: `${bin}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin` };
      const missing = runTask(commands, repo.dir, { ...env, SCAN_BASE: '0000000000000000000000000000000000000001' });
      assert.notEqual(missing.status, 0, `${shape}: ${missing.output}`);
      const good = runTask(commands, repo.dir, { ...env, SCAN_BASE: repo.git('rev-parse', 'HEAD') });
      assert.equal(good.status, 0, `${shape}: ${good.output}`);
    }
  });

  // Branches a and b change the same line; the merge resolves the conflict by hand and adds the
  // token. Without --remerge-diff, git log prints no patch for the merge and gitleaks misses it.
  function evilMergeRepo() {
    const repo = taskRepo();
    repo.put('conf.txt', 'value = base\n');
    repo.git('add', 'conf.txt');
    repo.git('commit', '-q', '-m', 'base');
    const base = repo.git('rev-parse', 'HEAD');
    for (const side of ['a', 'b']) {
      repo.git('checkout', '-q', '-b', side, base);
      repo.put('conf.txt', `value = from-${side}\n`);
      repo.git('commit', '-q', '-a', '-m', side);
    }
    repo.git('merge', '-q', 'a');
    repo.put('conf.txt', `value = merged\ntoken = "${fakeGithubToken()}"\n`);
    repo.git('add', 'conf.txt');
    repo.git('commit', '-q', '--no-edit', '-m', 'merge a into b');
    return { ...repo, base };
  }

  test('a token that only a conflict resolution adds fails the scan; a clean range passes (skips without gitleaks)', (t) => {
    if (!toolOnPath('gitleaks', ['version'])) { t.skip('gitleaks is not on PATH'); return; }
    for (const [shape, r] of Object.entries(shapes)) {
      const commands = miseTaskRun(r.read('mise.toml') ?? '', 'secrets');
      const repo = evilMergeRepo();
      assert.equal(repo.git('rev-list', '--merges', '--count', 'HEAD'), '1');
      const scan = runTask(commands, repo.dir, { SCAN_BASE: repo.base });
      assert.equal(scan.status, 1, `${shape}: ${scan.output}`);
      assert.match(scan.output, /leaks found: 1/, shape);
      const clean = runTask(commands, repo.dir, { SCAN_BASE: repo.git('rev-parse', 'HEAD') });
      assert.equal(clean.status, 0, `${shape}: ${clean.output}`);
    }
  });

  test('a token in an ordinary commit still fails the scan (skips without gitleaks)', (t) => {
    if (!toolOnPath('gitleaks', ['version'])) { t.skip('gitleaks is not on PATH'); return; }
    const commands = miseTaskRun(shapes.typescript.read('mise.toml') ?? '', 'secrets');
    const repo = taskRepo();
    repo.put('a.txt', 'one\n');
    repo.git('add', 'a.txt');
    repo.git('commit', '-q', '-m', 'one');
    const base = repo.git('rev-parse', 'HEAD');
    repo.put('a.txt', `one\ntoken = "${fakeGithubToken()}"\n`);
    repo.git('commit', '-q', '-a', '-m', 'two');
    const scan = runTask(commands, repo.dir, { SCAN_BASE: base });
    assert.equal(scan.status, 1, scan.output);
    assert.match(scan.output, /leaks found: 1/);
  });

  // A push passes its previous head as SCAN_PUSH_BASE and an empty SCAN_BASE (the classify step):
  // the task scans the pushed range, then the whole tree. A pull request passes SCAN_BASE and
  // scans its range only.
  test('a token added and removed inside the pushed range fails a push; the tree scan alone does not see it (skips without gitleaks)', (t) => {
    if (!toolOnPath('gitleaks', ['version'])) { t.skip('gitleaks is not on PATH'); return; }
    const commands = miseTaskRun(shapes.typescript.read('mise.toml') ?? '', 'secrets');
    const repo = taskRepo();
    repo.put('a.txt', 'one\n');
    repo.git('add', 'a.txt');
    repo.git('commit', '-q', '-m', 'one');
    const before = repo.git('rev-parse', 'HEAD');
    repo.put('a.txt', `one\ntoken = "${fakeGithubToken()}"\n`);
    repo.git('commit', '-q', '-a', '-m', 'add');
    repo.put('a.txt', 'one\n');
    repo.git('commit', '-q', '-a', '-m', 'remove');
    const range = runTask(commands, repo.dir, { SCAN_PUSH_BASE: before });
    assert.equal(range.status, 1, range.output);
    assert.match(range.output, /leaks found: 1/);
    const tree = runTask(commands, repo.dir, {});
    assert.equal(tree.status, 0, tree.output);
  });

  test('a token in a file that the pushed range does not change fails a push, not a pull request (skips without gitleaks)', (t) => {
    if (!toolOnPath('gitleaks', ['version'])) { t.skip('gitleaks is not on PATH'); return; }
    const commands = miseTaskRun(shapes.typescript.read('mise.toml') ?? '', 'secrets');
    const repo = taskRepo();
    repo.put('old.txt', `token = "${fakeGithubToken()}"\n`);
    repo.git('add', 'old.txt');
    repo.git('commit', '-q', '-m', 'old');
    const before = repo.git('rev-parse', 'HEAD');
    repo.put('b.txt', 'two\n');
    repo.git('add', 'b.txt');
    repo.git('commit', '-q', '-m', 'two');
    const push = runTask(commands, repo.dir, { SCAN_PUSH_BASE: before });
    assert.equal(push.status, 1, push.output);
    assert.match(push.output, /leaks found: 1/);
    const pr = runTask(commands, repo.dir, { SCAN_BASE: before });
    assert.equal(pr.status, 0, pr.output);
  });

  // A stub gitleaks records each scan, so this runs without gitleaks.
  test('every shape: a push base runs the range scan and the tree scan; a pull request base the range scan; no base the tree scan; a failed range stops the task', () => {
    for (const [shape, r] of Object.entries(shapes)) {
      const commands = miseTaskRun(r.read('mise.toml') ?? '', 'secrets');
      const repo = taskRepo();
      repo.put('a.txt', 'one\n');
      repo.git('add', 'a.txt');
      repo.git('commit', '-q', '-m', 'one');
      const head = repo.git('rev-parse', 'HEAD');
      const bin = tempDir();
      const log = join(bin, 'calls.log');
      writeFileSync(join(bin, 'gitleaks'), '#!/bin/sh\necho "$1" >> "' + log + '"\n[ "$1" != git ] || exit "${RANGE_EXIT:-0}"\n', { mode: 0o755 });
      const scans = (env) => {
        rmSync(log, { force: true });
        const out = runTask(commands, repo.dir, { PATH: `${bin}:/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin`, ...env });
        return { status: out.status, calls: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] };
      };
      assert.deepEqual(scans({ SCAN_PUSH_BASE: head }), { status: 0, calls: ['git', 'dir'] }, shape);
      assert.deepEqual(scans({ SCAN_BASE: head }), { status: 0, calls: ['git'] }, shape);
      // SCAN_BASE wins: the pull request range only.
      assert.deepEqual(scans({ SCAN_BASE: head, SCAN_PUSH_BASE: head }), { status: 0, calls: ['git'] }, shape);
      assert.deepEqual(scans({}), { status: 0, calls: ['dir'] }, shape);
      assert.deepEqual(scans({ SCAN_PUSH_BASE: head, RANGE_EXIT: '1' }), { status: 1, calls: ['git'] }, shape);
      assert.deepEqual(scans({ SCAN_BASE: head, RANGE_EXIT: '1' }), { status: 1, calls: ['git'] }, shape);
    }
  });
});

describe('render: the AGENTS.md workflow-edit rule names a reason that holds', async () => {
  const sectionOf = (r) => r.read('AGENTS.md').split('### Workflow edits')[1];
  test('with an Agent account: GitHub refuses the push because the token has no workflow scope', async () => {
    const r = await run(discovery());
    assert.equal(r.code, 0, r.stderr);
    const s = sectionOf(r);
    assert.match(s, /^- Never edit `\.github\/workflows\/\*\*`\. The Agent account token has no `workflow` scope, so GitHub refuses the push\.$/m);
    assert.doesNotMatch(s, /no Agent account/);
  });
  test('without an Agent account: the rule and the hand-off stay, and the reason says GitHub does not refuse the push', async () => {
    for (const pinning of ['lockfile', 'sha']) {
      const r = await run(discovery({ agent: null }), ['--pinning', pinning]);
      assert.equal(r.code, 0, r.stderr);
      const s = sectionOf(r);
      assert.match(s, /^- Never edit `\.github\/workflows\/\*\*`\. This repo has no Agent account yet, so GitHub does not refuse the push: the rule depends on you\.$/m, pinning);
      assert.match(s, /^- Hand workflow (and `actions\.lock` )?changes to the owner as a patch\./m, pinning);
      assert.doesNotMatch(s, /token has no `workflow` scope|GitHub refuses/, pinning);
    }
  });
  test('--agent names an Agent account that discovery did not find', async () => {
    const r = await run(discovery({ agent: null }), ['--agent', 'agent-bot']);
    assert.equal(r.code, 0, r.stderr);
    assert.match(sectionOf(r), /The Agent account token has no `workflow` scope/);
  });
});

describe('render: lint-docs lints the Markdown files that git lists, each once', async () => {
  const r = await run(discovery({ shape: 'docs-repo' }));
  const commands = miseTaskRun(r.read('mise.toml') ?? '', 'lint-docs');
  const ts = await run(discovery());
  const py = await run(discovery({ shape: 'python' }), [], { repoFiles: { 'pyproject.toml': '[project]\nname = "demo"\nversion = "0.1.0"\n', 'uv.lock': 'version = 1\n' } });
  const config = r.read('.markdownlint-cli2.yaml');
  const BAD = '# Bad\n\n#Bad heading\n';
  const tool = markdownlintBin();
  const toolVersion = () => {
    const m = /^markdownlint-cli2 v(\d+)\.(\d+)/m.exec(spawnSync(tool, ['--help'], { encoding: 'utf8', env: MD_ENV, timeout: 30_000, killSignal: 'SIGKILL' }).stdout ?? '');
    return m ? [Number(m[1]), Number(m[2])] : null;
  };
  const skipNoTool = tool ? false : 'markdownlint-cli2 is not on PATH';
  const version = tool ? toolVersion() : null;
  const skipOld = skipNoTool || (!version ? 'the markdownlint-cli2 version cannot be read' : version[0] === 0 && version[1] < 23 ? 'markdownlint-cli2 is older than 0.23.0' : false);
  // The paths of one rule's findings, one entry per finding.
  const where = (text, rule) => text.split('\n').filter((l) => l.includes(` ${rule}/`)).map((l) => l.split(':')[0]).sort();
  const lintRepo = () => {
    const repo = taskRepo();
    repo.put('.markdownlint-cli2.yaml', config);
    return repo;
  };

  test('the task is one command over git\'s own list; it uses no glob and no symlink', () => {
    assert.equal(commands.length, 1);
    assert.match(commands[0], /^git rev-parse --is-inside-work-tree >\/dev\/null && git ls-files -z --cached --others --exclude-standard -- '\*\.md' \| xargs -0 -r sh -c /);
    assert.doesNotMatch(commands[0], /\*\*\/\*\.md/);
    assert.deepEqual(miseTaskRun(ts.read('mise.toml') ?? '', 'lint-docs'), commands, 'both stacks run the same task');
    assert.deepEqual(miseTaskRun(py.read('mise.toml') ?? '', 'lint-docs'), commands, 'the Python stack runs the same task');
  });

  test('no Markdown file left, or only a symlink, passes without running the tool', () => {
    const repo = taskRepo();
    repo.put('notes.txt', 'x\n');
    repo.put('real/a.md', BAD);
    symlinkSync('real', join(repo.dir, 'link'), 'dir');
    repo.put('node_modules/p/b.md', BAD);
    repo.git('add', '.');
    rmSync(join(repo.dir, 'real'), { recursive: true });
    const empty = runTask(commands, repo.dir, { PATH: '/usr/bin:/bin' });
    assert.equal(empty.status, 0, empty.output);
    assert.equal(empty.output, '');
  });

  test('outside a git work tree the task fails', () => {
    const outside = tempDir();
    const res = runTask(commands, outside, { GIT_CEILING_DIRECTORIES: join(outside, '..') });
    assert.notEqual(res.status, 0);
  });

  test('a finding in a linked directory is reported once; a real directory in its place reports both', { skip: skipNoTool }, () => {
    const repo = lintRepo();
    repo.put('.agents/skills/demo/bad.md', BAD);
    repo.put('AGENTS.md', '# Agents\n');
    mkdirSync(join(repo.dir, '.claude/skills'), { recursive: true });
    symlinkSync('../../.agents/skills/demo', join(repo.dir, '.claude/skills/demo'), 'dir');
    symlinkSync('AGENTS.md', join(repo.dir, 'CLAUDE.md'));
    repo.git('add', '.');
    const linked = runTask(commands, repo.dir);
    assert.notEqual(linked.status, 0, linked.output);
    assert.deepEqual(where(linked.output, 'MD018'), ['.agents/skills/demo/bad.md']);
    // The same config, unchanged: a real directory replaces the link.
    rmSync(join(repo.dir, '.claude/skills/demo'));
    repo.put('.claude/skills/demo/bad.md', BAD);
    repo.git('add', '.');
    const real = runTask(commands, repo.dir);
    assert.notEqual(real.status, 0, real.output);
    assert.deepEqual(where(real.output, 'MD018'), ['.agents/skills/demo/bad.md', '.claude/skills/demo/bad.md']);
  });

  test('a symlinked single file is linted once, through its real path', { skip: skipNoTool }, () => {
    const repo = lintRepo();
    repo.put('AGENTS.md', BAD);
    symlinkSync('AGENTS.md', join(repo.dir, 'CLAUDE.md'));
    repo.git('add', '.');
    assert.deepEqual(where(runTask(commands, repo.dir).output, 'MD018'), ['AGENTS.md']);
  });

  test('an untracked file is linted, an ignored file and a nested node_modules are not', { skip: skipNoTool }, () => {
    const repo = lintRepo();
    repo.put('.gitignore', 'ignored.md\n');
    repo.put('ok.md', '# Ok\n');
    repo.git('add', '.');
    repo.put('untracked.md', BAD);
    repo.put('ignored.md', BAD);
    repo.put('sub/node_modules/p/dep.md', BAD);
    repo.git('add', '-f', 'sub/node_modules/p/dep.md');
    const res = runTask(commands, repo.dir);
    assert.notEqual(res.status, 0, res.output);
    assert.deepEqual(where(res.output, 'MD018'), ['untracked.md']);
  });

  test('a path with a glob or option character is read as a literal path', { skip: skipNoTool }, () => {
    const repo = lintRepo();
    const names = ['odd[1].md', '-dash.md', '#hash.md', '!bang.md', 'a b.md'];
    for (const n of names) repo.put(n, BAD);
    repo.put('odd1.md', '# Fine\n');
    repo.git('add', '.');
    assert.deepEqual(where(runTask(commands, repo.dir).output, 'MD018'), [...names].sort());
  });

  test('prompt files lose only MD033 and MD040, also with an extra suffix before .md', { skip: skipOld }, () => {
    const repo = lintRepo();
    const loose = '# Loose\n\n<b>tag</b>\n\n```\nbare\n```\n\n#Bad heading\n';
    for (const p of ['prompts/review.md', 'docs/triage.prompt.md', 'docs/triage.prompt.en.md', 'docs/plain.md']) repo.put(p, loose);
    repo.git('add', '.');
    const res = runTask(commands, repo.dir);
    assert.notEqual(res.status, 0, res.output);
    assert.deepEqual(where(res.output, 'MD033'), ['docs/plain.md']);
    assert.deepEqual(where(res.output, 'MD040'), ['docs/plain.md']);
    assert.deepEqual(where(res.output, 'MD018'), ['docs/plain.md', 'docs/triage.prompt.en.md', 'docs/triage.prompt.md', 'prompts/review.md']);
  });
});
