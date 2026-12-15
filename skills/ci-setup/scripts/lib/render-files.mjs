// Renders the seeded repo files (everything except the hash-owned workflows) for a target repo.
// Terms follow ci-setup/CONTEXT.md. Contract: build contract section 4.4.
//
// Every file here is seeded once and then belongs to the repo. `render.mjs` decides what to do
// with a file that already exists; this module only builds content.

import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CI_OK_JOB, GATE_MAP, GITHUB_ACTIONS_APP_ID, JOBS, LAYOUTS, LOCK_EXTENSION, LOCK_PATH,
  MANIFEST_SCHEMA, MIN_AGE_DAYS, OWNED_WORKFLOWS, PROTECTED_PATHS, TIMEOUTS,
} from './constants.mjs';
// One exec prefix per package manager for mise.toml, the workflows and the invariants.
import { PM_EXEC } from './render-workflows.mjs';
import { compareVersions } from '../versions.mjs';
import { compareRust } from './rust-facts.mjs';
import { classifyPaths, compileGlobs, validateConfig } from '../../assets/ci/classify.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const SKILL_ROOT = join(HERE, '..', '..');
export const TEMPLATES_DIR = join(SKILL_ROOT, 'assets', 'templates', 'files');
export const CI_ASSETS_DIR = join(SKILL_ROOT, 'assets', 'ci');

// Constants local to this module (not in constants.mjs).
export const AGENTS_START = '<!-- ci-setup:start -->';
export const AGENTS_END = '<!-- ci-setup:end -->';
export const LOCK_SCHEMA = 'v0.0.3';
export const DEFAULT_NODE_VERSION = '24';
export const TOKEN_RE = /__[A-Z][A-Z0-9_]*__/g;

// Features that GitHub Free does not offer on a private repo (report section 6.2, checked
// 2026-11-25). The manifest and the render report list them.
export const PRIVATE_FREE_UNAVAILABLE = [
  'rulesets', 'required status checks', 'code-owner review', 'environment required reviewers',
  'secret scanning', 'code scanning',
];

// Version keys (contract section 4.3) for the tools that mise.toml pins.
export const TOOL_KEYS = {
  mise: 'mise:mise',
  pnpm: 'npm:pnpm',
  gitleaks: 'ghrelease:gitleaks/gitleaks',
  markdownlint: 'npm:markdownlint-cli2',
  actionlint: 'ghrelease:rhysd/actionlint',
  zizmor: 'ghrelease:zizmorcore/zizmor',
  shellcheck: 'ghrelease:koalaman/shellcheck',
  shfmt: 'ghrelease:mvdan/sh',
  biome: 'npm:@biomejs/biome',
  uv: 'ghrelease:astral-sh/uv',
  pipAudit: 'pypi:pip-audit',
  rust: 'ghrelease:rust-lang/rust',
  // nextest-rs/nextest also tags the releases of its library crates (nextest-runner-*,
  // nextest-filtering-*); only the cargo-nextest-* tags are releases of the tool.
  nextest: 'ghrelease:nextest-rs/nextest?tag_prefix=cargo-nextest-',
  cargoDeny: 'ghrelease:EmbarkStudios/cargo-deny',
};

// The package and feature selection of every cargo command that takes one (the invariant
// cargo-selection compares it). cargo fetch takes neither flag.
export const RUST_SELECTION = '--workspace --all-features';
// nextest writes skipped tests to the JUnit report (junit.report-skipped) from 0.9.143 on.
export const NEXTEST_MIN_VERSION = '0.9.143';
// The Rust cache restores ~/.local/share/mise but not the rustup toolchains (references/rust.md,
// "Cache"). From 2026.10.13 on, mise install treats Rust as installed only when rustup lists
// the toolchain with every requested component and the components of its profile
// (is_install_satisfied of the core rust plugin, read in the mise source); else it installs it.
export const MISE_RUST_MIN_VERSION = '2026.10.13';

// A condition of the repository that blocks the render, such as a Rust floor above every
// admitted release. render.mjs exits 3 (precondition not met) on it.
export class PreconditionError extends Error {}

// Package managers the TypeScript stack supports. pnpm is the default for new repos (Q14);
// an existing repo keeps its detected manager (report section 4.1).
const PACKAGE_MANAGERS = {
  pnpm: {
    install: 'pnpm install --frozen-lockfile',
    exec: PM_EXEC.pnpm,
    audit: 'pnpm audit --prod --audit-level high',
    build: (hasScript) => (hasScript ? 'pnpm run build' : 'pnpm run --if-present build'),
    toolKey: TOOL_KEYS.pnpm,
  },
  npm: {
    install: 'npm ci',
    // --no: a tool that is not a local dependency fails instead of being fetched unpinned.
    exec: PM_EXEC.npm,
    audit: 'npm audit --omit=dev --audit-level=high',
    build: (hasScript) => (hasScript ? 'npm run build' : 'npm run build --if-present'),
    toolKey: null,
  },
};

// Biome linter domains from detected frameworks and tools (report section 4.1, Q14).
const BIOME_DOMAINS = [
  ['next', (f) => f.frameworks.includes('next')],
  ['react', (f) => f.frameworks.includes('react') || f.frameworks.includes('next')],
  ['test', (f) => ['vitest', 'jest'].includes(f.tests)],
  ['playwright', (f) => f.e2e === 'playwright'],
];

// Tool-config CODEOWNERS patterns per stack (report section 6.4: only the lines for the stack).
const MARKDOWN_CONFIG_PATHS = ['.markdownlint*', '.markdownlint-cli2.*'];
const TOOL_CONFIG_PATHS = {
  typescript: ['biome.json*', 'tsconfig*.json', 'vitest.config.*', 'playwright.config.*',
    'eslint.config.*', '.eslintrc*', 'jest.config.*', 'vite.config.*', ...MARKDOWN_CONFIG_PATHS,
    '.editorconfig'],
  'docs-repo': [...MARKDOWN_CONFIG_PATHS, '.shellcheckrc', '.editorconfig'],
  python: ['ruff.toml', '.ruff.toml', 'mypy.ini', '.mypy.ini', 'pytest.ini', '.pytest.ini', 'pytest.toml',
    '.pytest.toml', 'pyrightconfig.json', 'pyrefly.toml', 'ty.toml', 'setup.cfg', 'tox.ini', ...MARKDOWN_CONFIG_PATHS],
  // The anchored Rust paths are listed here too: only a Rust repo gets them.
  rust: ['clippy.toml', '.clippy.toml', 'rustfmt.toml', '.rustfmt.toml', 'deny.toml', '.deny.toml',
    'rust-toolchain.toml', '/rust-toolchain', '/.cargo/', '/.config/deny.toml', ...MARKDOWN_CONFIG_PATHS],
};
// An anchored path that a stack lists here belongs to that stack only.
const STACK_ANCHORED_PATHS = new Set(Object.values(TOOL_CONFIG_PATHS).flat().filter((p) => p.startsWith('/')));

// Packages that the generated TypeScript tasks call. `devDependencies(ctx)` lists the ones the
// repo's package.json lacks; phase 4 adds them as exact devDependencies before the install.
const DEV_TOOLS = {
  biome: { name: '@biomejs/biome', key: TOOL_KEYS.biome, reason: 'mise task lint runs biome ci' },
  typescript: { name: 'typescript', key: 'npm:typescript', reason: 'mise task typecheck runs tsc' },
  vitest: { name: 'vitest', key: 'npm:vitest', reason: 'mise tasks test and test-integration run vitest' },
  jestJunit: { name: 'jest-junit', key: 'npm:jest-junit', reason: 'the Jest test tasks write JUnit XML for test-baseline' },
};

// Python tools that the generated tasks run with `uv run --locked`, so each one must be in the
// project environment. `devDependencies(ctx)` lists the ones uv.lock does not hold; phase 4
// adds them to the dev dependency group with `uv add --dev`, which also updates uv.lock.
const PY_DEV_TOOLS = {
  ruff: { name: 'ruff', key: 'pypi:ruff', reason: 'mise task lint runs ruff format --check and ruff check' },
  mypy: { name: 'mypy', key: 'pypi:mypy', reason: 'mise task typecheck runs mypy' },
  pyright: { name: 'pyright', key: 'pypi:pyright', reason: 'mise task typecheck runs pyright' },
  basedpyright: { name: 'basedpyright', key: 'pypi:basedpyright', reason: 'mise task typecheck runs basedpyright' },
  pyrefly: { name: 'pyrefly', key: 'pypi:pyrefly', reason: 'mise task typecheck runs pyrefly check' },
  ty: { name: 'ty', key: 'pypi:ty', reason: 'mise task typecheck runs ty check' },
  pytest: { name: 'pytest', key: 'pypi:pytest', reason: 'mise tasks test and test-integration run pytest' },
  pipAudit: { name: 'pip-audit', key: TOOL_KEYS.pipAudit, reason: 'mise task audit runs pip-audit' },
};

// The one blocking type checker per Python repo: mypy by default, or the checker that the repo
// configures (discover sets facts.typecheck). The basedpyright and ty commands are the ones that
// their documentation gives.
const PY_TYPECHECK = {
  mypy: { cmd: 'mypy .', description: 'Type check (mypy)' },
  pyright: { cmd: 'pyright', description: 'Type check (pyright)' },
  basedpyright: { cmd: 'basedpyright', description: 'Type check (basedpyright)' },
  pyrefly: { cmd: 'pyrefly check', description: 'Type check (pyrefly)' },
  ty: { cmd: 'ty check', description: 'Type check (ty)' },
};

// The extras, dependency groups and workspace members that the install task syncs. Every
// `uv run` in mise.toml passes the same flags: `uv run` alone syncs only the default groups, so
// a task that runs before `install` (the phase 6 test tasks, the nightly audit) would miss
// a tool that a non-default group or a workspace member holds. devDependencies counts such a
// tool as present, because uv.lock lists it.
function uvSelection(facts) {
  return `--all-extras --all-groups${facts.workspace ? ' --all-packages' : ''}`;
}

// PEP 503 name normalization: lower case, every run of "-", "_" and "." becomes "-".
const normalizePyName = (name) => String(name).toLowerCase().replace(/[-_.]+/g, '-');

// The package names of a uv.lock text. The tool reads uv.lock, not pyproject.toml: uv writes
// uv.lock (one [[package]] entry with a name line each), while a regex over pyproject.toml also
// matches a description, a comment or a [tool.*] table. A package in uv.lock is installed by
// each task that runs a Python tool: each one syncs every extra and group (uvSelection).
export function uvLockPackages(text) {
  const names = new Set();
  for (const m of String(text ?? '').matchAll(/^\[\[package\]\]\r?\nname = "([^"]+)"/gm)) names.add(normalizePyName(m[1]));
  return names;
}

// The lower bound of [project] requires-python as [major, minor, ...], or null when the value is
// missing or has a form that this reader does not take. It takes one lower clause (>=X.Y,
// ~=X.Y or ==X.Y.*), optionally with upper clauses (<V or <=V).
export function requiresPythonFloor(pyproject) {
  const text = String(pyproject ?? '');
  // Horizontal space only before the header: \s would also take the blank line above it, and
  // the header would then stay in the body and end the table at once.
  const start = text.search(/^[ \t]*\[project\][ \t]*(#.*)?\r?$/m);
  if (start < 0) return null;
  const body = text.slice(start).split(/\r?\n/).slice(1);
  const end = body.findIndex((l) => /^\s*\[/.test(l));
  const table = (end < 0 ? body : body.slice(0, end)).join('\n');
  const m = /^\s*requires-python\s*=\s*(["'])([^"'\n]*)\1/m.exec(table);
  if (!m) return null;
  let floor = null;
  for (const raw of m[2].split(',')) {
    const clause = raw.trim();
    const lower = /^(?:>=|~=)\s*(\d+(?:\.\d+)+)$/.exec(clause) ?? /^==\s*(\d+(?:\.\d+)*)\.\*$/.exec(clause);
    if (lower) {
      if (floor) return null;
      floor = lower[1].split('.').map(Number);
    } else if (!/^<=?\s*\d+(?:\.\d+)*$/.test(clause)) {
      return null;
    }
  }
  return floor;
}

function cmpParts(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i += 1) {
    const d = (a[i] ?? 0) - (b[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

// True when a PEP 440 specifier set (a release's requires-python) admits the version, false
// when it does not, null when a clause has a form that this reader does not take.
export function specifierAdmits(spec, version) {
  if (spec == null || String(spec).trim() === '') return true;
  for (const raw of String(spec).split(',')) {
    const m = /^(~=|==|!=|<=|>=|<|>)\s*(\d+(?:\.\d+)*)(\.\*)?$/.exec(raw.trim());
    if (!m) return null;
    const [, op, v, star] = m;
    const want = v.split('.').map(Number);
    const prefix = cmpParts(version.slice(0, want.length), want) === 0;
    const c = cmpParts(version, want);
    let ok;
    if (star) {
      if (op !== '==' && op !== '!=') return null;
      ok = op === '==' ? prefix : !prefix;
    } else if (op === '~=') {
      if (want.length < 2) return null;
      ok = c >= 0 && cmpParts(version.slice(0, want.length - 1), want.slice(0, -1)) === 0;
    } else {
      ok = { '==': c === 0, '!=': c !== 0, '<=': c <= 0, '>=': c >= 0, '<': c < 0, '>': c > 0 }[op];
    }
    if (!ok) return false;
  }
  return true;
}

const VITEST_CONFIG_RE = /^vitest\.(config|workspace)\.[cm]?[jt]s$/;
const VITE_CONFIG_RE = /^vite\.config\.[cm]?[jt]s$/;

// ---------------------------------------------------------------------------------------------
// Template helpers

export function readTemplate(name, dir = TEMPLATES_DIR) {
  return readFileSync(join(dir, name), 'utf8');
}

// Replaces every __UPPER_SNAKE__ token. An unknown token or a token left in the output throws.
export function fill(template, values, name = 'template') {
  const out = template.replace(TOKEN_RE, (token) => {
    const key = token.slice(2, -2);
    if (!Object.hasOwn(values, key)) throw new Error(`${name}: no value for placeholder ${token}`);
    return String(values[key]);
  });
  const left = out.match(TOKEN_RE);
  if (left) throw new Error(`${name}: unreplaced placeholder ${left[0]}`);
  return out;
}

export function findTokens(text) {
  return [...new Set(text.match(TOKEN_RE) ?? [])];
}

function tomlArray(items) {
  return `[${items.map((s) => JSON.stringify(s)).join(', ')}]`;
}

// JSON in the shape Biome's formatter keeps: tab indent, objects expanded, primitive arrays inline.
export function biomeJson(value, depth = 0) {
  const pad = '\t'.repeat(depth + 1);
  const end = '\t'.repeat(depth);
  if (Array.isArray(value)) {
    if (value.every((v) => v === null || typeof v !== 'object')) {
      return `[${value.map((v) => JSON.stringify(v)).join(', ')}]`;
    }
    return `[\n${value.map((v) => pad + biomeJson(v, depth + 1)).join(',\n')}\n${end}]`;
  }
  if (value && typeof value === 'object') {
    const entries = Object.entries(value);
    if (entries.length === 0) return '{}';
    const body = entries.map(([k, v]) => `${pad}${JSON.stringify(k)}: ${biomeJson(v, depth + 1)}`);
    return `{\n${body.join(',\n')}\n${end}}`;
  }
  return JSON.stringify(value);
}

// ---------------------------------------------------------------------------------------------
// Context

// The stack the renderer builds for: the shape, or for an empty repo its Declared stack.
export function resolveStack(discovery, declared = discovery.declared_stack ?? []) {
  const shape = discovery.shape;
  if (['typescript', 'docs-repo', 'python', 'rust'].includes(shape)) return shape;
  if (shape === 'empty') {
    const code = ['typescript', 'python', 'rust'].filter((s) => declared.includes(s));
    if (code.length > 1) {
      throw new Error(`Declared stack ${declared.join(',')} is not supported in this version (polyglot)`);
    }
    if (code.length === 1) return code[0];
    if (declared.includes('docs') || declared.includes('docs-repo')) return 'docs-repo';
    throw new Error('empty repo without a Declared stack: ask "What is this repo for, and which languages will it use?"');
  }
  throw new Error(`shape ${shape} is not supported in this version`);
}

function normFacts(discovery) {
  const f = discovery.facts ?? {};
  return {
    package_manager: f.package_manager ?? null,
    lint: f.lint ?? null,
    tests: f.tests ?? null,
    e2e: f.e2e ?? null,
    scripts: f.scripts ?? [],
    node_version: f.node_version ?? null,
    frameworks: f.frameworks ?? [],
    renovate: f.renovate === true,
    typecheck: f.typecheck ?? null,
    workspace: f.workspace === true,
    rust: f.rust ?? null,
  };
}

function context({ discovery, versions, options = {} }) {
  const declared = options.declared_stack ?? discovery.declared_stack ?? [];
  const stack = resolveStack(discovery, declared);
  const facts = normFacts(discovery);
  const pinning = options.pinning ?? 'lockfile';
  if (!['lockfile', 'sha'].includes(pinning)) throw new Error(`unknown pinning mode ${pinning}`);
  const decisions = [];
  // discover built a repo that holds code as docs-repo, from a Declared stack of docs.
  if (stack === 'docs-repo' && discovery.detected_shape
    && !['docs-repo', 'empty', 'unknown'].includes(discovery.detected_shape)) {
    // The Classifier stays silent only about the languages in acknowledged_languages
    // (facts.weak_languages). It still warns about any other language it knows, such as Go.
    const langs = (discovery.facts?.weak_languages ?? []).join(', ');
    const value = langs
      ? `Declared stack docs on a repo that holds ${langs} code: no job lints, type-checks or tests that code, and the Classifier does not warn about ${langs}`
      : 'Declared stack docs on a repo with files of no stack that this version builds: no job lints, type-checks or tests them';
    decisions.push({ key: 'unchecked_code', value, source: 'declared', needs_review: true });
  }
  // discover kept the recorded docs-repo stack of a repo whose code this version can now check.
  const migration = discovery.stack_migration;
  if (stack === 'docs-repo' && migration?.detected) {
    const to = migration.detected;
    decisions.push({ key: 'stack_migration', value: `.github/ci-setup.json records the stack docs-repo, and the repo now holds ${to} code; no job checks that code, and this version does not switch an existing setup to another stack (issue 14 in chapati23/skills)`, source: 'detected', needs_review: true });
  }
  let pmName = 'pnpm';
  let lint = null;
  let tests = null;
  let typecheck = null;
  if (stack === 'python') {
    lint = 'ruff';
    tests = 'pytest';
    typecheck = PY_TYPECHECK[facts.typecheck] ? facts.typecheck : 'mypy';
    decisions.push({ key: 'package_manager', value: 'uv (uv sync --locked)', source: 'settled' });
    decisions.push({ key: 'lint', value: 'ruff (format check and lint)', source: 'settled' });
    decisions.push(facts.typecheck && PY_TYPECHECK[facts.typecheck]
      ? { key: 'typecheck', value: `${typecheck} kept: the repo configures it${typecheck === 'ty' ? ' (ty is in beta)' : ''}`, source: 'detected' }
      : { key: 'typecheck', value: 'mypy . (the default blocking type checker); without a mypy config, mypy does not check the bodies of functions that have no annotations (set check_untyped_defs = true in a [tool.mypy] table to check them)', source: 'default' });
    if (typecheck === 'pyright') {
      decisions.push({ key: 'pyright_download', value: 'the PyPI package pyright is a wrapper: when it runs, it installs the pyright npm package (and Node when none is on PATH) at run time. uv.lock pins the wrapper only; the checker that runs is not in uv.lock or mise.lock and does not follow the 14-day rule, and the typecheck task fails when the npm registry is unreachable', source: 'detected', needs_review: true });
    }
    const linters = discovery.facts?.other_linters ?? [];
    if (linters.length) {
      decisions.push({ key: 'other_linters', value: `the lint task runs ruff, which does not read these configs: ${linters.map((l) => `${l.tool} (${l.config})`).join(', ')}. Move the settings that the repo needs to the ruff config, or the first Gate can fail on rules that the owner did not choose`, source: 'detected', needs_review: true });
    }
    const addopts = discovery.facts?.pytest_addopts_marker ?? [];
    if (addopts.length) {
      decisions.push({ key: 'pytest_addopts', value: `addopts in ${addopts.join(', ')} passes -m. The test tasks pass -m "not integration" and -m integration on the command line, and the last -m wins, so CI and the Gate replace the repo's marker expression and run the tests that it deselects. Edit the test tasks in mise.toml if those tests must stay out`, source: 'detected', needs_review: true });
    }
    if (discovery.facts?.llm === true) {
      decisions.push({ key: 'llm_code', value: 'the repo uses an LLM or agent SDK; this version builds the core Python CI only: no network-blocked tests with dummy keys, no recorded-response checks, no live or eval workflow (references/python.md)', source: 'detected', needs_review: true });
    }
  }
  if (stack === 'rust') {
    lint = 'clippy';
    tests = 'nextest';
    decisions.push(...rustDecisions(facts.rust));
  }
  if (stack === 'typescript') {
    pmName = facts.package_manager ?? 'pnpm';
    if (!PACKAGE_MANAGERS[pmName]) {
      throw new Error(`package manager ${pmName} is not supported in this version (pnpm, npm)`);
    }
    decisions.push({ key: 'package_manager', value: pmName,
      source: facts.package_manager ? 'detected' : 'default' });
    lint = facts.lint === 'eslint' ? 'eslint' : 'biome';
    decisions.push(lint === 'eslint'
      ? { key: 'lint', value: 'eslint kept: the repo already uses ESLint; no biome.json written', source: 'detected' }
      : { key: 'lint', value: 'biome (format and lint)', source: facts.lint === 'biome' ? 'detected' : 'settled' });
    tests = facts.tests ?? 'vitest';
    if (!['vitest', 'jest'].includes(tests)) {
      decisions.push({ key: 'tests', value: `test runner ${tests} has no task mapping; the test tasks run Vitest; edit mise.toml`, source: 'detected', needs_review: true });
      tests = 'vitest';
    }
  }
  const existing = new Set(options.existing_paths ?? discovery.signals ?? []);
  return {
    discovery, versions, options, stack, facts, pinning, decisions, existing, lint, tests, typecheck,
    pmName, pm: PACKAGE_MANAGERS[pmName] ?? PACKAGE_MANAGERS.pnpm,
    layout: discovery.layout ?? LAYOUTS.PUBLIC,
    date: (options.now ?? new Date().toISOString()).slice(0, 10),
    skillVersion: options.skill_version ?? '0.0.0',
  };
}

function toolKeyList(ctx) {
  const keys = [TOOL_KEYS.mise, TOOL_KEYS.gitleaks, TOOL_KEYS.markdownlint, TOOL_KEYS.actionlint,
    TOOL_KEYS.zizmor];
  if (ctx.stack === 'typescript') {
    if (ctx.pm.toolKey) keys.push(ctx.pm.toolKey);
    if (ctx.lint === 'biome') keys.push(TOOL_KEYS.biome);
  } else if (ctx.stack === 'python') {
    // pip-audit is a dev tool of the project (devToolList), so uv.lock pins it.
    keys.push(TOOL_KEYS.uv);
  } else if (ctx.stack === 'rust') {
    // A kept rust-toolchain.toml with an exact channel selects the Rust version itself.
    if (rustToolchainMode(ctx.facts) === 'pin') keys.push(TOOL_KEYS.rust);
    keys.push(TOOL_KEYS.nextest, TOOL_KEYS.cargoDeny);
  } else {
    keys.push(TOOL_KEYS.shellcheck, TOOL_KEYS.shfmt);
  }
  return keys;
}

// The dev tools the stack's tasks call (DEV_TOOLS entries), whether or not the repo has them.
function devToolList(ctx) {
  if (ctx.stack === 'python') return [PY_DEV_TOOLS.ruff, PY_DEV_TOOLS[ctx.typecheck], PY_DEV_TOOLS.pytest, PY_DEV_TOOLS.pipAudit];
  if (ctx.stack !== 'typescript') return [];
  const list = [];
  if (ctx.lint === 'biome') list.push(DEV_TOOLS.biome);
  list.push(DEV_TOOLS.typescript);
  list.push(ctx.tests === 'jest' ? DEV_TOOLS.jestJunit : DEV_TOOLS.vitest);
  return list;
}

export function requiredKeys({ discovery, options = {} }) {
  const ctx = context({ discovery, versions: null, options });
  return [...new Set([...toolKeyList(ctx), ...devToolList(ctx).map((t) => t.key)])].sort();
}

function packageDeps(pkg) {
  if (!pkg || typeof pkg !== 'object') return {};
  return { ...pkg.peerDependencies, ...pkg.optionalDependencies, ...pkg.devDependencies, ...pkg.dependencies };
}

// A dormant stack: an empty repo with a Declared TypeScript stack and no root package.json.
// Its code and deps jobs stay forced off until the user adds package.json, so setup must not
// create one (an install of the dev tools would write package.json and a lockfile, which turn
// those flags on in the Setup PR).
export function isDormantStack(ctx) {
  if (ctx.discovery.shape !== 'empty') return false;
  if (ctx.stack === 'python') return ctx.options.pyproject_toml == null;
  if (ctx.stack === 'rust') return ctx.options.cargo_toml == null;
  return ctx.stack === 'typescript' && ctx.options.package_json == null;
}

// [{name, version, reason}] for every dev tool that the tasks call and package.json lacks.
// A dormant stack lists none: the user adds package.json and the tools later.
export function devDependencies(ctx) {
  if (isDormantStack(ctx)) return [];
  if (ctx.stack === 'python') {
    const locked = uvLockPackages(ctx.options.uv_lock);
    const missing = devToolList(ctx).filter((t) => !locked.has(normalizePyName(t.name)));
    return pythonDevVersions(ctx, missing);
  }
  const deps = packageDeps(ctx.options.package_json);
  return devToolList(ctx).filter((t) => !Object.hasOwn(deps, t.name))
    .map((t) => ({ name: t.name, version: versionOf(ctx, t.key), reason: t.reason }));
}

// [{name, version, reason}] for every dev tool that the tasks call, for a dormant stack only: the
// user adds them with the first manifest. A Rust stack lists none: mise.toml pins its tools. The
// versions come from versions.json, as for
// devDependencies; for Python, the newest release that the age rule admits, because the
// requires-python bound that pythonDevVersions reads does not exist yet.
export function dormantDevTools(ctx) {
  if (!isDormantStack(ctx)) return [];
  return devToolList(ctx).map((t) => ({ name: t.name, version: versionOf(ctx, t.key), reason: t.reason }));
}

// The version of each missing Python dev tool. uv locks for the whole requires-python range of
// the project, so a release whose own requires-python excludes the project's lower bound cannot
// be added. versions.json lists, per pypi key, the newest release that the age rule admits for
// each distinct requires-python value (python_candidates); this picks the newest one that admits
// the lower bound. When the bound is unreadable, or no release fits, the tool keeps the newest
// version and a needs_review decision names it.
function pythonDevVersions(ctx, tools) {
  if (tools.length === 0) return [];
  const floor = requiresPythonFloor(ctx.options.pyproject_toml);
  const unchecked = [];
  const out = tools.map((t) => {
    const newest = versionOf(ctx, t.key);
    const candidates = ctx.versions?.entries?.[t.key]?.python_candidates;
    if (!floor || !Array.isArray(candidates)) { unchecked.push(t.name); return { name: t.name, version: newest, reason: t.reason }; }
    const fit = candidates.filter((c) => specifierAdmits(c.requires_python, floor) === true)
      .map((c) => String(c.version))
      .sort((a, b) => cmpParts(b.split('.').map(Number), a.split('.').map(Number)))[0];
    if (!fit) { unchecked.push(t.name); return { name: t.name, version: newest, reason: t.reason }; }
    return { name: t.name, version: fit, reason: t.reason };
  });
  if (unchecked.length) {
    const why = !floor
      ? 'pyproject.toml has no [project] requires-python of a form that render reads (>=X.Y, ~=X.Y or ==X.Y.*, with optional <V clauses)'
      : `no release that the age rule admits supports Python ${floor.join('.')}, the lower bound of requires-python, or versions.json lists no requires-python per release`;
    ctx.decisions.push({ key: 'dev_dependency_python', value: `${unchecked.join(', ')}: ${why}; dev_dependencies lists the newest version, which uv add --dev may fail to lock for every Python that the project supports. Check each one before phase 4`, source: 'detected', needs_review: true });
  }
  return out;
}

// The Jest major version from the package.json range, or null when it is not readable.
function jestMajor(ctx) {
  const range = packageDeps(ctx.options.package_json).jest;
  const m = /(\d+)/.exec(String(range ?? ''));
  return m ? Number(m[1]) : null;
}

function versionOf(ctx, key) {
  const entry = ctx.versions?.entries?.[key];
  if (!entry?.version) throw new Error(`versions.json has no entry for ${key}`);
  return String(entry.version).replace(/^v/, '');
}

// markdownlint-cli2 before 0.23.0 ignores the `overrides` key of the seeded config without a
// message, so the prompt files would fail MD033 and MD040 on the first Gate.
export const MARKDOWNLINT_MIN_VERSION = '0.23.0';

function checkVersions(ctx) {
  const missing = toolKeyList(ctx).filter((k) => !ctx.versions?.entries?.[k]?.version);
  if (missing.length) throw new Error(`versions.json has no entry for: ${missing.join(', ')}`);
  const md = versionOf(ctx, TOOL_KEYS.markdownlint);
  if (compareVersions(md, MARKDOWNLINT_MIN_VERSION) < 0) {
    throw new Error(`markdownlint-cli2 ${md} is older than ${MARKDOWNLINT_MIN_VERSION}: it ignores the "overrides" key of the seeded .markdownlint-cli2.yaml, so prompt files would fail MD033 and MD040. Pin ${MARKDOWNLINT_MIN_VERSION} or later`);
  }
  if (ctx.stack === 'rust') {
    const mise = versionOf(ctx, TOOL_KEYS.mise);
    if (compareVersions(mise, MISE_RUST_MIN_VERSION) < 0) {
      throw new Error(`mise ${mise} is older than ${MISE_RUST_MIN_VERSION}: after a cache restore it can treat Rust as installed while rustup lacks the toolchain or clippy and rustfmt. Pin ${MISE_RUST_MIN_VERSION} or later`);
    }
    const nextest = versionOf(ctx, TOOL_KEYS.nextest);
    if (compareVersions(nextest, NEXTEST_MIN_VERSION) < 0) {
      throw new Error(`cargo-nextest ${nextest} is older than ${NEXTEST_MIN_VERSION}: it has no junit.report-skipped setting, so the seeded .github/ci/nextest.toml fails. Pin ${NEXTEST_MIN_VERSION} or later`);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// File builders

function lintWorkflowsRun(ctx) {
  const steps = ['actionlint', 'zizmor --offline .github/workflows'];
  if (ctx.pinning === 'lockfile') steps.push('gh actions-lock --verify');
  return steps;
}

function checkBaseTasks(stack) {
  const map = GATE_MAP[stack];
  return [...new Set([...map.always, ...map.workflows])];
}

function checkStackTasks(stack) {
  return [...new Set(GATE_MAP[stack].code)];
}

// Every task the mise.toml of the stack defines, aggregates last.
export function stackTasks(stack) {
  const map = GATE_MAP[stack];
  const tasks = new Set();
  for (const list of Object.values(map)) for (const t of list) tasks.add(t);
  return [...tasks, 'check:base', 'check:stack', 'check:fast', 'check'];
}

function testCommands(ctx) {
  const x = ctx.pm.exec;
  if (ctx.tests === 'jest') {
    ctx.decisions.push({ key: 'tests', value: 'jest kept; the test tasks add the jest-junit reporter, so test-baseline reads reports/junit-unit.xml and reports/junit-integration.xml', source: 'detected' });
    // Jest 30 renamed --testPathPattern to --testPathPatterns; each version rejects the other.
    const major = jestMajor(ctx);
    const pattern = major !== null && major <= 29 ? '--testPathPattern' : '--testPathPatterns';
    if (major === null) {
      ctx.decisions.push({ key: 'jest_version', value: 'no readable jest version in package.json; test-integration uses the Jest 30 flag --testPathPatterns (Jest 29 calls it --testPathPattern)', source: 'default', needs_review: true });
    }
    const junit = (name) => `JEST_JUNIT_OUTPUT_DIR=reports JEST_JUNIT_OUTPUT_NAME=${name}`;
    const reporters = '--reporters=default --reporters=jest-junit';
    ctx.decisions.push({ ...NO_TESTS_DECISION });
    return {
      test: `${junit('junit-unit.xml')} ${x} jest --ci ${reporters} --passWithNoTests --testPathIgnorePatterns integration`,
      integration: `${junit('junit-integration.xml')} ${x} jest --ci ${reporters} --passWithNoTests ${pattern} integration`,
    };
  }
  ctx.decisions.push({ ...NO_TESTS_DECISION });
  // The tasks name every reporter, so a kept Vitest config that sets no junit reporter still
  // writes the report that test-baseline reads. A CLI --reporter replaces the config's list.
  const reporters = VITEST_REPORTERS.map((r) => `--reporter=${r}`).join(' ');
  return {
    test: `${x} vitest run --project unit --passWithNoTests ${reporters} --outputFile.junit=reports/junit-unit.xml`,
    integration: `${x} vitest run --project integration --passWithNoTests ${reporters} --outputFile.junit=reports/junit-integration.xml`,
  };
}

// Vitest reporters the test tasks pass: github-actions keeps the failure annotations that the
// default reporter gives on GitHub Actions only while no reporter is configured.
export const VITEST_REPORTERS = ['default', 'github-actions', 'junit'];

const NO_TESTS_DECISION = { key: 'tests_empty', value: 'both test tasks pass --passWithNoTests: a repo with no tests yet passes the Gate; while min_tests is 0, the first tests fail test-baseline until the pull request that adds them seeds the baseline; once seeded, test-baseline min_tests fails when tests are deleted', source: 'judgment' };

function renderMise(ctx) {
  const common = {
    SKILL_VERSION: ctx.skillVersion,
    GENERATED_DATE: ctx.date,
    MISE_VERSION: versionOf(ctx, TOOL_KEYS.mise),
    NODE_VERSION: ctx.facts.node_version ?? DEFAULT_NODE_VERSION,
    GITLEAKS_VERSION: versionOf(ctx, TOOL_KEYS.gitleaks),
    MARKDOWNLINT_VERSION: versionOf(ctx, TOOL_KEYS.markdownlint),
    ACTIONLINT_VERSION: versionOf(ctx, TOOL_KEYS.actionlint),
    ZIZMOR_VERSION: versionOf(ctx, TOOL_KEYS.zizmor),
    LOCK_VERIFY_DESCRIPTION: ctx.pinning === 'lockfile' ? ', then gh actions-lock --verify' : '',
    LINT_WORKFLOWS_RUN: tomlArray(lintWorkflowsRun(ctx)),
    CHECK_BASE_RUN: tomlArray(checkBaseTasks(ctx.stack).map((t) => `mise run ${t}`)),
    CHECK_STACK_RUN: tomlArray(checkStackTasks(ctx.stack).map((t) => `mise run ${t}`)),
  };
  if (!ctx.facts.node_version) {
    ctx.decisions.push({ key: 'node', value: `node ${DEFAULT_NODE_VERSION} (LTS line); mise.lock pins the exact release`, source: 'default' });
  }
  if (ctx.stack === 'python') return renderPythonMise(ctx, common);
  if (ctx.stack === 'rust') return renderRustMise(ctx, common);
  if (ctx.stack === 'docs-repo') {
    return fill(readTemplate('mise.docs-repo.toml'), {
      ...common,
      SHELLCHECK_VERSION: versionOf(ctx, TOOL_KEYS.shellcheck),
      SHFMT_VERSION: versionOf(ctx, TOOL_KEYS.shfmt),
    }, 'mise.toml');
  }
  const x = ctx.pm.exec;
  const tests = testCommands(ctx);
  const lint = ctx.lint === 'eslint'
    ? { LINT: `${x} eslint --max-warnings 0 .`, LINT_DESCRIPTION: 'ESLint (warnings fail)' }
    : { LINT: `${x} biome ci --error-on-warnings .`, LINT_DESCRIPTION: 'Biome: format, lint and import order (warnings fail)' };
  return fill(readTemplate('mise.typescript.toml'), {
    ...common,
    ...lint,
    PM_TOOLS: ctx.pm.toolKey ? `pnpm = "${versionOf(ctx, TOOL_KEYS.pnpm)}"` : '# npm comes with node',
    INSTALL: ctx.pm.install,
    EXEC: x,
    TEST: tests.test,
    TEST_INTEGRATION: tests.integration,
    BUILD: ctx.pm.build(ctx.facts.scripts.includes('build')),
    AUDIT: ctx.pm.audit,
  }, 'mise.toml');
}

function renderPythonMise(ctx, common) {
  const check = PY_TYPECHECK[ctx.typecheck];
  const select = uvSelection(ctx.facts);
  const uvRun = `uv run --locked ${select}`;
  ctx.decisions.push({ key: 'tests_empty', value: 'both test tasks pass when pytest collects no test (exit code 5): a repo with no tests yet passes the Gate; while min_tests is 0, the first tests fail test-baseline until the pull request that adds them seeds the baseline; once seeded, test-baseline min_tests fails when tests are deleted', source: 'judgment' });
  ctx.decisions.push({ key: 'integration_marker', value: 'test-integration runs the tests marked integration (pytest -m integration) and test runs the rest; register the marker in the pytest config (markers = ["integration: ..."]) so that a strict-markers run accepts it', source: 'settled' });
  // A dormant stack has no project yet: the dormant_stack decision says to pin the version later.
  if (!ctx.existing.has('.python-version') && !isDormantStack(ctx)) {
    ctx.decisions.push({ key: 'python_version', value: 'the repo has no .python-version: uv picks the newest managed Python that requires-python allows, so the Gate and CI can run different versions; commit one with uv python pin <version>', source: 'detected', needs_review: true });
  }
  if (ctx.facts.workspace) {
    ctx.decisions.push({ key: 'uv_workspace', value: 'pyproject.toml declares a uv workspace: the install task and each uv run in the tasks sync every member (--all-packages)', source: 'detected' });
  }
  return fill(readTemplate('mise.python.toml'), {
    ...common,
    UV_VERSION: versionOf(ctx, TOOL_KEYS.uv),
    // A workspace member that is not a dependency of the root project is still installed
    // (install passes --all-packages), so the audit exports every member's dependencies too.
    AUDIT_ALL_PACKAGES: ctx.facts.workspace ? ' --all-packages' : '',
    // --all-groups: devDependencies counts a tool that any dependency group names, so install
    // must sync every group, not only the default dev group.
    INSTALL: `uv sync --locked ${select}`,
    UV_RUN: uvRun,
    TYPECHECK: `${uvRun} ${check.cmd}`,
    TYPECHECK_DESCRIPTION: check.description,
  }, 'mise.toml');
}

// ruff.toml, unless the repo already configures ruff in pyproject.toml: ruff reads ruff.toml
// first, so a seeded file would replace the repo's [tool.ruff] settings.
function ruffConfigDecision(ctx) {
  if (/^\s*\[tool\.ruff[\].]/m.test(ctx.options.pyproject_toml ?? '')) {
    ctx.decisions.push({ key: 'ruff_config', value: 'kept [tool.ruff] in pyproject.toml; no ruff.toml written. pyproject.toml is not a protected path, so a PR can change those rules without the owner', source: 'detected', needs_review: true });
    return false;
  }
  ctx.decisions.push({ key: 'ruff_config', value: 'ruff.toml with the rule sets E, F, I, B, UP, ASYNC, S and RUF (E501 off; S101 off in tests)', source: 'settled' });
  return true;
}

// How mise gets the Rust toolchain. 'file': a kept rust-toolchain.toml with an exact X.Y or X.Y.Z
// channel; mise reads the file (idiomatic_version_file_enable_tools). 'pin': no such file, or
// one with the channel stable or no channel; mise.toml pins the newest stable release that the
// 14-day rule admits, and mise sets RUSTUP_TOOLCHAIN, which rustup ranks above the file.
// discover stops on every other toolchain file.
export function rustToolchainMode(facts) {
  return facts.rust?.toolchain?.kind === 'exact' ? 'file' : 'pin';
}

const listNames = (list) => list.join(', ');

// The decisions that the Rust facts of discover give. The toolchain decisions need the
// resolved Rust version, so renderRustMise adds them.
function rustDecisions(r) {
  const rust = r ?? {};
  const members = rust.members ?? [];
  const out = [
    { key: 'package_manager', value: `cargo: every cargo command passes --locked and the selection ${RUST_SELECTION}`, source: 'settled' },
    { key: 'lint', value: 'clippy --all-targets with -D warnings, then cargo fmt --check', source: 'settled' },
    { key: 'tests', value: 'cargo-nextest with the config file .github/ci/nextest.toml; test-integration runs the test targets (kind(test)) and test runs every other test', source: 'settled' },
    { key: 'tests_empty', value: 'both test tasks pass --no-tests=pass: a repo with no tests yet passes the Gate; once seeded, test-baseline min_tests fails when tests are deleted', source: 'judgment' },
  ];
  const libs = members.filter((m) => m.lib).map((m) => m.name ?? m.path);
  out.push(libs.length
    ? { key: 'doc_tests', value: `the test task also runs the doc tests of ${listNames(libs)} (cargo test --doc); they write no JUnit report, so test-baseline does not count them and does not notice when they are deleted`, source: 'detected', needs_review: true }
    : { key: 'doc_tests', value: `no lib target with the crate type lib, rlib or proc-macro: the test task runs no doc tests, because cargo test --doc fails without such a target (a cdylib, staticlib or dylib alone is not enough). After you add one, add "cargo test --doc --locked ${RUST_SELECTION} || s=1;" before the exit of the test task in mise.toml`, source: 'detected', needs_review: true });
  if (rust.rust_version) {
    out.push({ key: 'rust_version', value: `rust-version ${rust.rust_version} (the MSRV) is only checked as a lower bound of the pinned toolchain; CI and the Gate build with the pinned toolchain only, so code that needs a newer Rust than ${rust.rust_version} passes`, source: 'detected', needs_review: true });
  }
  const featured = members.filter((m) => m.features).map((m) => m.name ?? m.path);
  if (featured.length) {
    out.push({ key: 'all_features', value: `these packages define [features]: ${listNames(featured)}. Every cargo command passes --all-features: features that cannot be enabled together fail every task, and a build with the default features only, or with one feature, is not checked`, source: 'detected', needs_review: true });
  }
  const deny = rust.deny_configs ?? [];
  if (deny.length) {
    out.push({ key: 'deny_config', value: `kept the cargo-deny config ${listNames(deny.map((d) => d.path))}; no deny.toml seeded. The audit task runs only cargo deny check advisories, so the bans, licenses and sources sections are not checked. The command line passes --exclude-dev, which leaves out dev-dependencies whatever [graph] exclude-dev says. Other [graph] keys (targets, exclude) can narrow the audit (not tested)`, source: 'detected', needs_review: true });
  } else {
    out.push({ key: 'deny_config', value: 'deny.toml with an empty [advisories] ignore list; only the advisories check runs', source: 'settled' });
  }
  const audit = [...(rust.audit_configs ?? []), ...(rust.supply_chain ? ['supply-chain/'] : [])];
  if (audit.length) {
    out.push({ key: 'other_audit_configs', value: `${listNames(audit)} configure cargo-audit or cargo vet, which no task runs; the audit task runs cargo deny and does not read them`, source: 'detected', needs_review: true });
  }
  if (rust.nextest_config) {
    out.push({ key: 'nextest_config', value: 'the test tasks pass --config-file .github/ci/nextest.toml, so CI and the Gate do not read .config/nextest.toml: its setup scripts, test groups, timeouts, retries and profiles do not apply', source: 'detected', needs_review: true });
  }
  if (rust.cargo_config) {
    out.push({ key: 'cargo_config', value: `${rust.cargo_config.file} applies to every cargo command of the tasks: its rustflags, aliases, target-dir and other settings change what CI and the Gate build. A build.warnings = "allow" there does not weaken clippy's -D warnings`, source: 'detected', needs_review: true });
  }
  if (rust.lints?.length) {
    out.push({ key: 'lints_table', value: `${listNames(rust.lints)} set lint levels. A lint that such a table allows passes clippy, also under -D warnings, and Cargo.toml is not a protected path, so a PR can change these levels without the owner`, source: 'detected', needs_review: true });
  }
  const harness = members.flatMap((m) => (m.custom_harness ?? []).map((t) => `${t} in ${m.name ?? m.path}`));
  if (harness.length) {
    out.push({ key: 'custom_harness', value: `[[test]] targets with harness = false: ${listNames(harness)}. nextest lists the tests of each test binary with libtest's --list --format terse; a binary that does not answer it fails test-integration with exit 104 ("creating test list failed"). A harness that implements the list protocol, such as libtest-mimic, can work (not tested)`, source: 'detected', needs_review: true });
  }
  const git = rust.lock_sources?.git ?? [];
  if (git.length) {
    out.push({ key: 'git_dependencies', value: `Cargo.lock holds the git dependencies ${listNames(git)}. CI fetches them without credentials: a private repository fails at the install task (cargo fetch --locked). The audit prints each one as not audited`, source: 'detected', needs_review: true });
  }
  const platform = rust.platform_tests ?? [];
  if (platform.length) {
    out.push({ key: 'platform_tests', value: `${listNames(platform)} hold tests and a cfg attribute that names a platform (target_os, target_family, target_arch, unix or windows). CI runs on x86_64-unknown-linux-gnu only. Phase 6 seeds min_tests and max_skipped from a run on this machine; on another platform it can count tests that CI does not build, or run tests that CI skips (cfg_attr(..., ignore)), and the Setup PR then fails test-baseline. Seed the baseline on Linux, or set min_tests and max_skipped in .github/ci/test-baseline.json by hand to the executed and skipped counts of a Linux run`, source: 'detected', needs_review: true });
  }
  const nightly = rust.nightly_features ?? [];
  if (nightly.length) {
    out.push({ key: 'nightly_features', value: `${listNames(nightly)} have a crate-level feature attribute (#![feature(...)], or a cfg_attr that a Cargo feature turns on, which --all-features does). The pinned stable Rust rejects it (E0554), so lint and the test tasks fail. Remove it (for benches, use a harness that builds on stable), or gate it behind a cfg that CI does not set`, source: 'detected', needs_review: true });
  }
  const docMd = rust.doc_markdown ?? [];
  if (docMd.length) {
    out.push({ key: 'doc_markdown', value: `rustdoc compiles ${listNames(docMd)} (a doc = include_str!(...) target, or Markdown under src/ of a member); their code blocks are doc tests. .github/ci/classify.json lists them as code, so a change to one of them runs the code jobs. A file that a crate includes later is docs only until you add its path to the code patterns of .github/ci/classify.json by hand: a re-run keeps that file and only names each such path with the pattern to add`, source: 'detected' });
  }
  const sys = rust.lock_sources?.sys ?? [];
  if (sys.length) {
    out.push({ key: 'native_deps', value: `Cargo.lock holds the -sys crates ${listNames(sys)}; they build or link native libraries, which the runner image may lack`, source: 'detected', needs_review: true });
  }
  if (rust.makefile_toml) {
    out.push({ key: 'other_task_runners', value: 'Makefile.toml (cargo-make) defines tasks that CI and the Gate do not run; move the checks that the repo needs to mise.toml', source: 'detected', needs_review: true });
  }
  return out;
}

function renderRustMise(ctx, common) {
  const rust = ctx.facts.rust ?? {};
  const lib = (rust.members ?? []).some((m) => m.lib);
  const tc = rust.toolchain ?? {};
  let settings = '';
  let rustTool;
  if (rustToolchainMode(ctx.facts) === 'file') {
    settings = '\n# mise reads the Rust toolchain from rust-toolchain.toml: its channel, profile and components.\nidiomatic_version_file_enable_tools = ["rust"]';
    rustTool = '# Rust: mise reads rust-toolchain.toml ([settings] above).';
    ctx.decisions.push({ key: 'toolchain', value: `kept rust-toolchain.toml with the channel ${tc.channel}: mise reads it and installs that toolchain with its profile and components; mise.lock records the version only, with no checksum`, source: 'detected' });
  } else {
    const version = versionOf(ctx, TOOL_KEYS.rust);
    if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`Rust version ${version} is not X.Y.Z`);
    if (rust.floor && compareRust(version, rust.floor) < 0) {
      throw new PreconditionError(`Rust ${version}, the newest release that the 14-day rule admits, is older than ${rust.floor}, the lowest version that the rust-version and the edition of the crates allow; run ci-setup again when a newer Rust release is 14 days old`);
    }
    rustTool = `# rustup installs this release with the minimal profile plus clippy and rustfmt.\nrust = { version = "${version}", profile = "minimal", components = ["clippy", "rustfmt"] }`;
    ctx.decisions.push(tc.file === 'rust-toolchain.toml'
      ? { key: 'toolchain_file', value: `rust-toolchain.toml selects ${tc.channel ? `the channel ${tc.channel}` : 'no channel'}. mise.toml pins Rust ${version}, and mise sets RUSTUP_TOOLCHAIN, which rustup ranks above the file, so CI and the Gate use ${version}. A cargo command outside mise uses another toolchain: set channel = "${version}" in rust-toolchain.toml`, source: 'detected', needs_review: true }
      : { key: 'toolchain', value: `Rust ${version} (the newest stable release that the 14-day rule admits) with the minimal profile, clippy and rustfmt; mise.lock records the version only, with no checksum`, source: 'default' });
  }
  return fill(readTemplate('mise.rust.toml'), {
    ...common,
    RUST_SETTINGS: settings,
    RUST_TOOL: rustTool,
    NEXTEST_VERSION: versionOf(ctx, TOOL_KEYS.nextest),
    CARGO_DENY_VERSION: versionOf(ctx, TOOL_KEYS.cargoDeny),
    RUST_SELECTION,
    TEST_DESCRIPTION: lib
      ? 'Unit tests: every test outside the test targets (nextest), then the doc tests'
      : 'Unit tests: every test outside the test targets (nextest)',
    // cargo test --doc fails when no package has a lib target of a doc-tested crate type.
    DOCTEST: lib ? `cargo test --doc --locked ${RUST_SELECTION} || s=1; ` : '',
  }, 'mise.toml');
}

// deny.toml, unless the repo has a cargo-deny config: cargo-deny finds deny.toml, .deny.toml,
// .cargo/deny.toml and .config/deny.toml by itself, so a seeded file would replace the repo's.
// rustDecisions adds the decision.
function denyConfigDecision(ctx) {
  return (ctx.facts.rust?.deny_configs ?? []).length === 0;
}

function renderBiome(ctx) {
  const version = versionOf(ctx, TOOL_KEYS.biome);
  const config = JSON.parse(fill(readTemplate('biome.json'), { BIOME_VERSION: version }, 'biome.json'));
  const domains = {};
  for (const [name, test] of BIOME_DOMAINS) if (test(ctx.facts)) domains[name] = 'recommended';
  if (Object.keys(domains).length) config.linter.domains = domains;
  ctx.decisions.push({ key: 'biome', value: `add @biomejs/biome ${version} as an exact devDependency (no caret)`, source: 'settled' });
  ctx.decisions.push({ key: 'biome_domains', value: Object.keys(domains).join(',') || 'none', source: 'detected' });
  return `${biomeJson(config)}\n`;
}

function vitestConfigDecision(ctx) {
  const paths = [...ctx.existing];
  const vitest = paths.find((p) => VITEST_CONFIG_RE.test(p));
  if (vitest) {
    ctx.decisions.push({ key: 'vitest_config', value: `kept ${vitest}; it must define the projects unit and integration (the test tasks set the reporters and the JUnit output path themselves)`, source: 'detected', needs_review: true });
    return false;
  }
  const vite = paths.find((p) => VITE_CONFIG_RE.test(p));
  if (vite) {
    ctx.decisions.push({ key: 'vitest_config', value: `no vitest.config written: ${vite} exists and a vitest.config would replace it; add test.projects unit and integration there (the test tasks set the reporters and the JUnit output path themselves)`, source: 'detected', needs_review: true });
    return false;
  }
  ctx.decisions.push({ key: 'vitest_config', value: 'vitest.config.ts with test.projects unit and integration (Vitest 3.2 or later; workspace files are not used)', source: 'default' });
  return true;
}

export function protectedPaths(stack) {
  const tool = new Set(TOOL_CONFIG_PATHS[stack]);
  return PROTECTED_PATHS.filter((p) => (p.startsWith('/') && !STACK_ANCHORED_PATHS.has(p)) || tool.has(p));
}

function ownerLogin(ctx) {
  const repo = ctx.discovery.repo ?? {};
  // An organization handle is not a person: review requests would reach no one.
  const fallback = repo.owner_type === 'Organization' ? null : repo.owner;
  const owner = ctx.options.owner_login ?? fallback;
  if (!owner) throw new Error('no owner login: pass --owner');
  const agent = ctx.options.agent_login ?? ctx.discovery.agent_account?.login ?? null;
  if (agent && agent.toLowerCase() === owner.toLowerCase()) {
    throw new Error(`the Agent account (${agent}) must not be the code owner`);
  }
  return owner;
}

function renderCodeowners(ctx) {
  const owner = ownerLogin(ctx);
  const paths = protectedPaths(ctx.stack);
  const width = Math.max(...paths.map((p) => p.length)) + 2;
  const lines = paths.map((p) => `${p.padEnd(width)}@${owner}`);
  return fill(readTemplate('CODEOWNERS'), {
    SKILL_VERSION: ctx.skillVersion, GENERATED_DATE: ctx.date, CODEOWNERS_LINES: lines.join('\n'),
  }, 'CODEOWNERS');
}

// Every entry waits MIN_AGE_DAYS after a release (cooldown `default-days`, which every ecosystem
// here takes), so Dependabot proposes no version that versions.mjs holds back as too new.
// A dormant stack gets no entry for its ecosystem: with no manifest, each Dependabot run of that
// entry fails (dependency_file_not_found). The dependabot_dormant decision holds the entry that a
// non-dormant render writes, for the owner to add by hand: a re-run keeps the existing file.
function renderDependabot(ctx) {
  const values = { SKILL_VERSION: ctx.skillVersion, GENERATED_DATE: ctx.date, COOLDOWN_DAYS: String(MIN_AGE_DAYS) };
  let out = fill(readTemplate('dependabot.yml'), values, 'dependabot.yml');
  const stackEntry = { typescript: ['dependabot-npm.yml', 'npm', 'package.json'], python: ['dependabot-uv.yml', 'uv', 'pyproject.toml and uv.lock'], rust: ['dependabot-cargo.yml', 'cargo', 'Cargo.toml and Cargo.lock'] }[ctx.stack];
  if (!stackEntry) return out;
  const [template, ecosystem, manifest] = stackEntry;
  const entry = fill(readTemplate(template), values, 'dependabot.yml');
  if (!isDormantStack(ctx)) return out + entry;
  ctx.decisions.push({ key: 'dependabot_dormant', value: `.github/dependabot.yml has no ${ecosystem} entry while the stack is dormant: with no ${manifest}, every Dependabot run of that entry fails (dependency_file_not_found). After the default branch holds ${manifest}, add this entry by hand at the end of the updates list in .github/dependabot.yml, and keep the rest of the file:\n${entry}`, source: 'detected', needs_review: true });
  return out;
}

function workflowEditRules(ctx) {
  const agent = ctx.options.agent_login ?? ctx.discovery.agent_account?.login ?? null;
  // Without an Agent account no token lacks the `workflow` scope, so the rule rests on the agent.
  const rules = [agent
    ? '- Never edit `.github/workflows/**`. The Agent account token has no `workflow` scope, so GitHub refuses the push.'
    : '- Never edit `.github/workflows/**`. This repo has no Agent account yet, so GitHub does not refuse the push: the rule depends on you.',
  ];
  if (ctx.pinning === 'lockfile') {
    rules.push(
      '- Hand workflow and `actions.lock` changes to the owner as a patch. Never run `gh actions-lock` without `--verify`: relocking is an owner task.',
      '- `gh actions-lock --verify` is read-only and part of the Gate (task `lint-workflows`). It needs the `github/gh-actions-lock` extension at the version in `.github/ci-setup.json` and `gh auth`. When either is missing, the Gate fails that task: do not install the extension or relock; report the failure and hand the check to the owner.',
      '- Owner sessions only: run `gh actions-lock` after a workflow edit and commit `actions.lock` in the same commit. Never pass `--accept-moved` or `--no-narrow`. Never edit `actions.lock` by hand.',
      '- When `actions.lock` has a merge conflict, the owner restores it from `origin/main` and runs `gh actions-lock` again.',
    );
  } else {
    rules.push(
      '- Hand workflow changes to the owner as a patch.',
      '- Pin every action by its full commit SHA with a version comment (`uses: owner/repo@<sha> # vX.Y.Z`).',
    );
  }
  return rules.join('\n');
}

export function renderAgentsSection(ctx) {
  const tasks = stackTasks(ctx.stack).map((t) => `\`${t}\``).join(', ');
  return fill(readTemplate('agents-section.md'), {
    TASK_LIST: tasks, WORKFLOW_EDIT_RULES: workflowEditRules(ctx),
  }, 'AGENTS.md section');
}

function renderSecurity(ctx) {
  const repo = ctx.discovery.repo ?? {};
  const full = repo.full_name ?? `${repo.owner}/${repo.name}`;
  return fill(readTemplate('SECURITY.md'), { REPO_FULL_NAME: full, OWNER_LOGIN: ownerLogin(ctx) }, 'SECURITY.md');
}

function copyClassifierAssets(ctx, files) {
  const dir = ctx.options.assets_dir ?? CI_ASSETS_DIR;
  const read = (rel) => {
    try { return readFileSync(join(dir, rel), 'utf8'); } catch (err) {
      throw new Error(`classifier asset missing: ${join(dir, rel)} (${err.code ?? err.message})`);
    }
  };
  const scripts = ['classify.mjs', 'gate.mjs', 'test-baseline.mjs'];
  if (ctx.stack === 'docs-repo') scripts.push('lint-skills.mjs');
  if (ctx.stack === 'rust') scripts.push('cargo-unaudited.mjs');
  for (const s of scripts) files.set(`.github/ci/${s}`, read(s));
  const pm = ctx.stack === 'typescript' ? ctx.pmName : null;
  let config = adaptClassifierConfig(read(`config/${ctx.stack}/classify.json`), pm);
  let fixtures = adaptClassifierConfig(read(`config/${ctx.stack}/classify.fixtures.json`), pm);
  const docMd = ctx.stack === 'rust' ? ctx.facts.rust?.doc_markdown ?? [] : [];
  if (docMd.length) [config, fixtures] = withCodePaths(config, fixtures, docMd);
  files.set('.github/ci/classify.json', config);
  files.set('.github/ci/classify.fixtures.json', fixtures);
}

// A repo path as a Classifier glob that matches it: the glob tokens * ? { } , become ?.
export const literalGlob = (path) => path.replace(/[*?{},]/g, '?');

// The doc_markdown decision when render keeps an existing .github/ci/classify.json (a re-run, or
// a repo that had one). Render never changes the owner's file, so a Markdown file that rustdoc
// compiles and that the kept config does not flag as code gets no pattern: a pull request that
// changes only that file runs no code job, and a broken doc test passes. The decision tests each
// path with the Classifier's own classifyPaths and names each path without the code flag with
// the exact pattern to add by hand.
export function keptClassifierDocDecision(paths, configText) {
  const intro = `rustdoc compiles ${listNames(paths)} (a doc = include_str!(...) target, or Markdown under src/ of a member); their code blocks are doc tests. Render kept the existing .github/ci/classify.json and did not change it`;
  const patterns = (list) => list.map((p) => JSON.stringify(literalGlob(p))).join(', ');
  let config;
  try {
    config = JSON.parse(configText);
    validateConfig(config);
  } catch (err) {
    return { key: 'doc_markdown', value: `${intro}, and cannot read it (${err.message}). Check by hand that its code patterns match each of these files, for example with ${patterns(paths)}`, source: 'detected', needs_review: true };
  }
  const missing = paths.filter((p) => !classifyPaths([p], config, null).flags.code);
  if (missing.length === 0) return { key: 'doc_markdown', value: `${intro}; it sets the code flag for each of them`, source: 'detected' };
  return {
    key: 'doc_markdown',
    value: `${intro}, and it does not set the code flag for ${listNames(missing)}: a pull request that changes only such a file runs no code job, so a broken doc test passes. Add these patterns to the "code" list under "flags" in .github/ci/classify.json by hand: ${patterns(missing)}`,
    source: 'detected',
    needs_review: true,
  };
}

// Adds repo paths to the code patterns of a Classifier config, such as the Markdown files that
// rustdoc compiles (doc_markdown). The config keeps its layout. A fixture row that expects no
// code flag for such a path loses that path, and a row with no path left is dropped, so the
// seeded fixtures still pass; the fixtures are then written again as JSON.
export function withCodePaths(configText, fixturesText, paths) {
  const globs = paths.map(literalGlob);
  const config = configText.replace(/("code": \[[^\]]*?)\]/, (m, head) => `${head},\n             ${globs.map((g) => JSON.stringify(g)).join(', ')}]`);
  const isCode = compileGlobs(globs);
  const fx = JSON.parse(fixturesText);
  let changed = false;
  fx.rows = fx.rows.flatMap((row) => {
    if ((row.mode ?? 'diff') !== 'diff' || row.expect?.code !== false || !(row.paths ?? []).some(isCode)) return [row];
    changed = true;
    const kept = row.paths.filter((p) => !isCode(p));
    return kept.length ? [{ ...row, paths: kept }] : [];
  });
  return [config, changed ? `${JSON.stringify(fx, null, 2)}\n` : fixturesText];
}

// The TypeScript Classifier config names the pnpm lockfile. An npm repo gets the same config
// with package-lock.json in its place and no pnpm-workspace.yaml, so `deps` (the dependency
// audit) runs there too. The edit keeps the file's layout.
export function adaptClassifierConfig(text, packageManager) {
  if (packageManager !== 'npm') return text;
  return text
    .replace(/,\s*"pnpm-workspace\.yaml"/g, '')
    .replace(/"pnpm-workspace\.yaml",\s*/g, '')
    .replace(/pnpm-lock\.yaml/g, 'package-lock.json');
}

// Paths copied verbatim from assets/ci; the placeholder scan skips them.
export function isCopiedAsset(path) {
  return /^\.github\/ci\/(classify|gate|test-baseline|lint-skills|cargo-unaudited)\.mjs$/.test(path)
    || /^\.github\/ci\/classify(\.fixtures)?\.json$/.test(path);
}

export function renderRepoFiles({ discovery, versions, options = {} }) {
  const ctx = context({ discovery, versions, options });
  checkVersions(ctx);
  const files = new Map();
  const dated = { SKILL_VERSION: ctx.skillVersion, GENERATED_DATE: ctx.date };
  files.set('mise.toml', renderMise(ctx));
  if (ctx.stack === 'typescript') {
    if (ctx.lint === 'biome') files.set('biome.json', renderBiome(ctx));
    if (ctx.tests === 'vitest' && vitestConfigDecision(ctx)) {
      files.set('vitest.config.ts', readTemplate('vitest.config.ts'));
    }
  }
  if (ctx.stack === 'python' && ruffConfigDecision(ctx)) {
    files.set('ruff.toml', fill(readTemplate('ruff.toml'), dated, 'ruff.toml'));
  }
  if (ctx.stack === 'rust') {
    files.set('.github/ci/nextest.toml', fill(readTemplate('nextest.toml'), dated, '.github/ci/nextest.toml'));
    if (denyConfigDecision(ctx)) files.set('deny.toml', fill(readTemplate('deny.toml'), dated, 'deny.toml'));
  }
  if (ctx.facts.renovate) {
    ctx.decisions.push({ key: 'dependabot', value: 'no .github/dependabot.yml written: the repo has a Renovate config, and Dependabot version updates never run next to Renovate', source: 'detected', needs_review: true });
  } else {
    files.set('.github/dependabot.yml', renderDependabot(ctx));
  }
  files.set('.github/CODEOWNERS', renderCodeowners(ctx));
  if (discovery.repo?.visibility === 'public') files.set('SECURITY.md', renderSecurity(ctx));
  files.set('AGENTS.md', `# Agent instructions\n\n${renderAgentsSection(ctx)}`);
  files.set('CLAUDE.md', '@AGENTS.md\n');
  files.set('.gitleaks.toml', fill(readTemplate('gitleaks.toml'), dated, '.gitleaks.toml'));
  files.set('.markdownlint-cli2.yaml', fill(readTemplate('markdownlint-cli2.yaml'), dated, '.markdownlint-cli2.yaml'));
  files.set('.github/ci/test-baseline.json', fill(readTemplate('test-baseline.json'), dated, 'test-baseline.json'));
  files.set('.github/ci/quarantine.json', fill(readTemplate('quarantine.json'), {}, 'quarantine.json'));
  copyClassifierAssets(ctx, files);
  const dormant = isDormantStack(ctx);
  if (dormant && ctx.stack === 'rust') {
    ctx.decisions.push({ key: 'dormant_stack', value: 'no root Cargo.toml: setup installs nothing; the code jobs start when the user adds Cargo.toml, and the dependency audit when the user commits Cargo.lock; dormant_dev_tools is empty: mise.toml pins Rust, cargo-nextest and cargo-deny, so the user adds no dev tool with Cargo.toml; the first tests need a seeded test baseline in the same pull request (test-baseline fails while min_tests is 0 and at least one test executed)', source: 'detected' });
  } else if (dormant) {
    const manifest = ctx.stack === 'python' ? 'pyproject.toml' : 'package.json';
    const pin = ctx.stack === 'python' && !ctx.existing.has('.python-version')
      ? '; when the project exists, commit .python-version with uv python pin <version>, or the Gate and CI can run different Python versions'
      : '';
    const tools = dormantDevTools(ctx).map((t) => `${t.name} ${t.version}`).join(', ');
    ctx.decisions.push({ key: 'dormant_stack', value: `no root ${manifest}: dev_dependencies is empty and setup installs nothing; the code and deps jobs start when the user adds ${manifest} and the dev tools (dormant_dev_tools: ${tools})${pin}; the first tests need a seeded test baseline in the same pull request (test-baseline fails while min_tests is 0 and at least one test executed)`, source: 'detected' });
  }
  const devDeps = devDependencies(ctx);
  return {
    files, stack: ctx.stack, decisions: ctx.decisions, agents_section: renderAgentsSection(ctx),
    dev_dependencies: devDeps, dormant_stack: dormant, dormant_dev_tools: dormantDevTools(ctx),
  };
}

// ---------------------------------------------------------------------------------------------
// Merging with files that already exist in the target repo

// Replaces the text between the markers, or appends the section. Throws on a broken marker pair.
export function mergeAgentsMd(existing, section) {
  if (existing == null) return `# Agent instructions\n\n${section}`;
  const start = existing.indexOf(AGENTS_START);
  const end = existing.indexOf(AGENTS_END);
  if (start === -1 && end === -1) {
    const sep = existing.endsWith('\n\n') ? '' : existing.endsWith('\n') ? '\n' : '\n\n';
    return `${existing}${sep}${section}`;
  }
  if (start === -1 || end === -1 || end < start) {
    throw new Error(`AGENTS.md has a broken ${AGENTS_START} / ${AGENTS_END} pair; fix it by hand`);
  }
  const tail = existing.slice(end + AGENTS_END.length).replace(/^\n/, '');
  return `${existing.slice(0, start)}${section}${tail}`;
}

// Returns the new CLAUDE.md text, or null when it already imports AGENTS.md.
export function mergeClaudeMd(existing) {
  if (existing == null) return '@AGENTS.md\n';
  if (existing.split(/\r?\n/).some((l) => l.trim() === '@AGENTS.md')) return null;
  const sep = existing === '' || existing.endsWith('\n') ? '' : '\n';
  return `${existing}${sep}@AGENTS.md\n`;
}

// GitHub reads the first of these CODEOWNERS files that exists and ignores the others.
export const CODEOWNERS_LOCATIONS = ['.github/CODEOWNERS', 'CODEOWNERS', 'docs/CODEOWNERS'];
export const CODEOWNERS_START = '# ci-setup:start';
export const CODEOWNERS_END = '# ci-setup:end';
const CODEOWNERS_START_RE = /^# ci-setup:start[ \t]*\r?$/m;
const CODEOWNERS_END_RE = /^# ci-setup:end[ \t]*\r?$/m;

// Splits an existing CODEOWNERS file into the text outside the ci-setup block and reports
// whether it held one. Throws on a broken marker pair, like mergeAgentsMd.
export function stripCodeownersBlock(existing) {
  const start = existing.match(CODEOWNERS_START_RE);
  const end = existing.match(CODEOWNERS_END_RE);
  if (!start && !end) return existing;
  if (!start || !end || end.index < start.index) {
    throw new Error(`CODEOWNERS has a broken ${CODEOWNERS_START} / ${CODEOWNERS_END} pair; fix it by hand`);
  }
  const tail = existing.slice(end.index + end[0].length).replace(/^\n/, '');
  return `${existing.slice(0, start.index)}${tail}`;
}

// Appends the rendered CODEOWNERS text as a marked block at the end of an existing file. An
// earlier block is removed first, so a re-run leaves one block and it stays last: CODEOWNERS is
// last-match-wins, so the owner keeps the protected paths even when an earlier line assigns
// them to someone else. The text outside the block stays byte-identical.
export function mergeCodeowners(existing, rendered) {
  const rest = stripCodeownersBlock(existing);
  const body = rendered.endsWith('\n') ? rendered : `${rendered}\n`;
  const sep = rest === '' || rest.endsWith('\n\n') ? '' : rest.endsWith('\n') ? '\n' : '\n\n';
  return `${rest}${sep}${CODEOWNERS_START}\n${body}${CODEOWNERS_END}\n`;
}

// ---------------------------------------------------------------------------------------------
// Manifest (.github/ci-setup.json), schema 3

export function unavailableFeatures(repo = {}) {
  const priv = repo.visibility && repo.visibility !== 'public';
  const free = !repo.plan || repo.plan === 'free' || repo.plan === 'unknown';
  return priv && free ? [...PRIVATE_FREE_UNAVAILABLE] : [];
}

export function buildManifest({ discovery, options = {}, stack, ownedFiles, seededFiles, unprovenJobs = [], decisions = [] }) {
  const repo = discovery.repo ?? {};
  const layout = discovery.layout ?? LAYOUTS.PUBLIC;
  const jobs = JOBS[stack]?.[layout] ?? [];
  const timeouts = {};
  for (const j of jobs) if (TIMEOUTS[j] !== undefined) timeouts[j] = TIMEOUTS[j];
  const pinning = options.pinning ?? 'lockfile';
  const agent = options.agent_login ?? discovery.agent_account?.login ?? null;
  const owned = {};
  for (const p of OWNED_WORKFLOWS) if (ownedFiles[p]) owned[p] = ownedFiles[p];
  return {
    schema: MANIFEST_SCHEMA,
    skill_version: options.skill_version ?? '0.0.0',
    generated_at: options.now ?? new Date().toISOString(),
    repo: {
      owner: repo.owner ?? null, name: repo.name ?? null, full_name: repo.full_name ?? null,
      visibility: repo.visibility ?? null, owner_type: repo.owner_type ?? null,
      plan: repo.plan ?? discovery.plan ?? null, default_branch: repo.default_branch ?? null,
    },
    layout,
    shape: discovery.shape,
    stack,
    detected: { signals: discovery.signals ?? [], facts: discovery.facts ?? {} },
    declared_stack: options.declared_stack ?? discovery.declared_stack ?? [],
    agent_account: { login: agent, permission: agent ? 'write' : null, token_scopes_checked: false },
    owner_login: options.owner_login ?? repo.owner ?? null,
    protected_paths: protectedPaths(stack),
    // Languages that `classify.mjs --languages` does not warn about. Setup acknowledges the
    // weak languages it already reported (source files with no manifest and no job).
    acknowledged_languages: [...(discovery.facts?.weak_languages ?? [])].sort(),
    pinning: pinning === 'lockfile'
      ? { mode: 'lockfile', gh_actions_lock: LOCK_EXTENSION.pin, lock_schema: LOCK_SCHEMA, lock_path: LOCK_PATH }
      : { mode: 'sha', gh_actions_lock: null, lock_schema: null, lock_path: null },
    decisions,
    timeouts,
    required_contexts: [{ context: CI_OK_JOB, integration_id: GITHUB_ACTIONS_APP_ID }],
    unavailable: unavailableFeatures({ ...repo, plan: repo.plan ?? discovery.plan }),
    unproven_jobs: unprovenJobs,
    owned_files: owned,
    seeded_files: [...seededFiles].sort(),
  };
}
