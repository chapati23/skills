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
  MANIFEST_SCHEMA, MIN_AGE_DAYS, gateForLayout, OWNED_WORKFLOWS, PROTECTED_PATHS, TIMEOUTS,
} from './constants.mjs';
// One exec prefix per package manager for mise.toml, the workflows and the invariants.
import { PM_EXEC } from './render-workflows.mjs';
import { compareVersions } from '../versions.mjs';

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
};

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
};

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
  if (shape === 'typescript' || shape === 'docs-repo' || shape === 'python') return shape;
  if (shape === 'empty') {
    if (declared.includes('rust') || (declared.includes('python') && declared.includes('typescript'))) {
      throw new Error(`Declared stack ${declared.join(',')} is not supported in this version`);
    }
    if (declared.includes('typescript')) return 'typescript';
    if (declared.includes('python')) return 'python';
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
// user adds them with the first manifest. The versions come from versions.json, as for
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
  return PROTECTED_PATHS.filter((p) => p.startsWith('/') || tool.has(p));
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
// entry fails (dependency_file_not_found).
function renderDependabot(ctx) {
  const values = { SKILL_VERSION: ctx.skillVersion, GENERATED_DATE: ctx.date, COOLDOWN_DAYS: String(MIN_AGE_DAYS) };
  let out = fill(readTemplate('dependabot.yml'), values, 'dependabot.yml');
  const stackEntry = { typescript: ['dependabot-npm.yml', 'npm', 'package.json'], python: ['dependabot-uv.yml', 'uv', 'pyproject.toml and uv.lock'] }[ctx.stack];
  if (!stackEntry) return out;
  const [template, ecosystem, manifest] = stackEntry;
  if (!isDormantStack(ctx)) return out + fill(readTemplate(template), values, 'dependabot.yml');
  ctx.decisions.push({ key: 'dependabot_dormant', value: `.github/dependabot.yml has no ${ecosystem} entry while the stack is dormant: with no ${manifest}, every Dependabot run of that entry fails (dependency_file_not_found). After the default branch holds ${manifest}, run ci-setup again, and before its render step delete .github/dependabot.yml on the setup branch: a re-run keeps an existing seeded file, so only a deleted file comes back with the ${ecosystem} entry`, source: 'detected', needs_review: true });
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
  for (const s of scripts) files.set(`.github/ci/${s}`, read(s));
  const pm = ctx.stack === 'typescript' ? ctx.pmName : null;
  files.set('.github/ci/classify.json', adaptGate(adaptClassifierConfig(read(`config/${ctx.stack}/classify.json`), pm), ctx.layout));
  files.set('.github/ci/classify.fixtures.json', adaptClassifierConfig(read(`config/${ctx.stack}/classify.fixtures.json`), pm));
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

// Rewrites the `gate` map of a classify.json text for the layout (gateForLayout), one key per line.
export function adaptGate(text, layout) {
  return text.replace(/("gate": \{\n)([^}]*?)(\n\s*\})/, (all, open, body, close) => {
    const parsed = JSON.parse(`{${body}}`);
    const gate = gateForLayout(parsed, layout);
    if (gate === parsed) return all;
    const indent = body.match(/^\s*/)[0];
    return open + Object.entries(gate).map(([k, v]) => `${indent}${JSON.stringify(k)}: ${JSON.stringify(v).replace(/","/g, '", "')}`).join(',\n') + close;
  });
}

// Paths copied verbatim from assets/ci; the placeholder scan skips them.
export function isCopiedAsset(path) {
  return /^\.github\/ci\/(classify|gate|test-baseline|lint-skills)\.mjs$/.test(path)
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
  if (dormant) {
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
