#!/usr/bin/env node
// Phase 1 of the ci-setup skill: Discover. It reads the repo tree and the GitHub API facts and
// writes discovery.json (build contract section 4.2). Terms follow ci-setup/CONTEXT.md.
//
//   node discover.mjs --repo-dir DIR (--facts FILE | --online --repo o/r) [--declared a,b]
//                     [--facts-out FILE] [--now ISO] (--out FILE | --json)
//
// Exit codes: 0 ok, 2 bad usage or missing input, 3 a stop rule matched (discovery.json is
// still written and names the stop), 1 any other failure.
//
// Stop codes (discovery.stop.code), checked in this order:
//   archived           the repo is archived
//   existing-ci        workflows or other CI that ci-setup does not own
//   edited-owned-file  an owned workflow differs from its recorded hash
//   scan-truncated     the repo has more files than the scan reads (MAX_GIT_FILES from the git
//                      file list, MAX_FILES from the file-system walk); a stack chosen from a
//                      partial list can be wrong, so shape is "unknown" and supported is false
//   unsupported        the shape or the Declared stack is outside this version's scope
//
// A repo that is not empty and whose code this version cannot build CI for stops as
// unsupported with docs_fallback true. `--declared docs` (or a manifest that an earlier such
// run wrote: shape docs-repo with declared_stack ["docs"]) then builds it as docs-repo.
// detected_shape keeps the shape of the code, and that code's languages move to
// facts.weak_languages, because no job checks them. A repo whose manifest records another
// stack from an earlier run gets neither the offer nor the build. A re-run keeps the stack that
// the manifest records and never switches it; --declared does not change that. A repo whose
// manifest records the docs-repo stack keeps it, also when its code is now of a stack that this
// version builds (stack_migration names both). A repo whose manifest records typescript,
// python or rust and whose code is now of another supported stack stops as unsupported. This
// version does not switch an existing setup to another stack (issue 14 in chapati23/skills).

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  EXIT, LAYOUTS, MANAGED_HEADER, MANIFEST_PATH, OWNED_WORKFLOWS, SUPPORTED_SHAPES,
} from './lib/constants.mjs';
import { makeGh } from './lib/gh.mjs';
import { ownedHash } from './lib/owned-hash.mjs';
import { uvLockPackages } from './lib/render-files.mjs';
import { rustFacts, rustSupport } from './lib/rust-facts.mjs';
import { readText, scanTree } from './lib/signals.mjs';

// ---------------------------------------------------------------------------------------------
// API facts (contract section 4.1)

const PLANS = ['free', 'pro', 'team', 'enterprise'];
// The default branch of a repo with no commits: GitHub's default name for a new branch.
export const EMPTY_REPO_DEFAULT_BRANCH = 'main';

function permissionOf(collaborator) {
  const role = collaborator.role_name;
  if (role === 'admin' || role === 'maintain' || role === 'triage' || role === 'read') return role;
  if (role === 'write' || role === 'push') return 'write';
  const p = collaborator.permissions || {};
  if (p.admin) return 'admin';
  if (p.maintain) return 'maintain';
  if (p.push) return 'write';
  if (p.triage) return 'triage';
  return 'read';
}

function invitationOf(inv) {
  return { login: inv.invitee ? inv.invitee.login : null, permission: inv.permissions === 'push' ? 'write' : inv.permissions };
}

function listOrWarn(gh, path, warnings) {
  try {
    const { data } = gh.api('GET', path, { paginate: true });
    return Array.isArray(data) ? data : [];
  } catch (err) {
    warnings.push(`GET ${path} failed: ${err.message}`);
    return [];
  }
}

const planOf = (body) => {
  const name = String((body && body.plan && body.plan.name) || '').toLowerCase();
  return PLANS.includes(name) ? name : 'unknown';
};

// A user plan is readable only as that user: GET /user returns plan.name for the token user.
function userPlan(gh, owner) {
  const user = gh.api('GET', '/user').data;
  if (!user || !user.login || user.login.toLowerCase() !== owner.toLowerCase()) return 'unknown';
  return planOf(user);
}

// GET /orgs/{org} returns the plan object to an organization owner only. A member gets the
// organization without plan; a 403 or 404 means the token cannot read the organization.
function orgPlan(gh, org, warnings) {
  const path = `/orgs/${org}`;
  const r = gh.api('GET', path, { allow: [403, 404] });
  if (r.status >= 400) {
    warnings.push(`GET ${path} returned ${r.status}: the plan of ${org} is unknown; re-run settings.mjs plan with --plan-name if you know it`);
    return 'unknown';
  }
  const plan = planOf(r.data);
  if (plan === 'unknown') {
    warnings.push(`GET ${path} returned no plan (only an organization owner can read it): the plan of ${org} is unknown; re-run settings.mjs plan with --plan-name if you know it`);
  }
  return plan;
}

export function collectFacts({ gh, repo }) {
  const [owner, name] = String(repo || '').split('/');
  if (!owner || !name) throw new Error(`repo must be owner/name, got "${repo}"`);
  const base = `/repos/${owner}/${name}`;
  const warnings = [];

  const r = gh.api('GET', base).data;
  const repoFacts = {
    owner: r.owner.login,
    name: r.name,
    full_name: r.full_name,
    visibility: r.visibility || (r.private ? 'private' : 'public'),
    owner_type: r.owner.type,
    default_branch: r.default_branch || null,
    admin: Boolean(r.permissions && r.permissions.admin),
    fork: Boolean(r.fork),
    archived: Boolean(r.archived),
  };

  const plan = repoFacts.owner_type === 'Organization'
    ? orgPlan(gh, repoFacts.owner, warnings)
    : userPlan(gh, repoFacts.owner);

  // 409 means the repo has no commits.
  const commits = gh.api('GET', `${base}/commits?per_page=1`, { allow: [409] });
  const empty = commits.status === 409 || (Array.isArray(commits.data) && commits.data.length === 0);

  const collaborators = listOrWarn(gh, `${base}/collaborators?per_page=100`, warnings)
    .map((c) => ({ login: c.login, permission: permissionOf(c) }));
  const invitations = repoFacts.admin
    ? listOrWarn(gh, `${base}/invitations?per_page=100`, warnings).map(invitationOf)
    : [];
  const rulesets = listOrWarn(gh, `${base}/rulesets?per_page=100`, warnings)
    .map((rs) => ({ id: rs.id, name: rs.name, target: rs.target, enforcement: rs.enforcement }));

  const facts = { schema: 1, repo: repoFacts, plan, empty, collaborators, invitations, rulesets };
  if (warnings.length > 0) facts.warnings = warnings;
  return facts;
}

// ---------------------------------------------------------------------------------------------
// Signals in the tree

const ext = (f) => {
  const base = f.slice(f.lastIndexOf('/') + 1);
  const dot = base.lastIndexOf('.');
  return dot <= 0 ? '' : base.slice(dot + 1).toLowerCase();
};
const baseName = (f) => f.slice(f.lastIndexOf('/') + 1);
const atRoot = (f) => !f.includes('/');

// Files that do not make a repo non-empty (report section "8.4 Empty or near-empty repo").
// `.gitkeep` and `.gitattributes` are added here: git cannot track an empty directory.
function isEmptyFiller(f) {
  if (f.startsWith('.github/')) return true;
  if (!atRoot(f)) return false;
  return /^(readme|license|licence|copying)(\.[a-z0-9]+)?$/i.test(f)
    || f === '.gitignore' || f === '.gitkeep' || f === '.gitattributes';
}

// Strong signals are manifests. Weak signals are source files alone (report section
// "8.1 Detection method", step 4: a stray main.py becomes a note, not a job).
const LANGUAGE_SIGNALS = {
  typescript: {
    strong: (f) => baseName(f) === 'package.json' || /^tsconfig.*\.json$/.test(baseName(f)),
    weak: (f) => ['ts', 'tsx', 'mts', 'cts'].includes(ext(f)),
  },
  python: {
    strong: (f) => baseName(f) === 'pyproject.toml' || /^requirements.*\.txt$/.test(baseName(f)),
    weak: (f) => ext(f) === 'py',
  },
  rust: {
    strong: (f) => baseName(f) === 'Cargo.toml',
    weak: (f) => ext(f) === 'rs',
  },
};

const isMarkdown = (f) => ['md', 'mdx', 'markdown'].includes(ext(f));
const isShell = (f) => ['sh', 'bash', 'bats'].includes(ext(f));
// Exported for the test that keeps the seeded markdownlint prompt filter equal to this definition.
export const isPrompt = (f) => f.startsWith('prompts/') || /\.prompt(\.|$)/.test(baseName(f));
const isDoc = (f) => isMarkdown(f) || isShell(f) || isPrompt(f);

// Shape registry. Each entry decides from the language sets; the first match wins.
// Extend this list (not scattered if chains) when a shape gains support.
const SHAPE_RULES = [
  { shape: 'empty', match: (s) => s.nonFiller.length === 0 },
  { shape: 'polyglot', match: (s) => s.code.length >= 2 },
  { shape: 'typescript', match: (s) => s.code[0] === 'typescript' },
  { shape: 'python', match: (s) => s.code[0] === 'python' },
  { shape: 'rust', match: (s) => s.code[0] === 'rust' },
  { shape: 'docs-repo', match: (s) => s.nonFiller.some(isDoc) },
  { shape: 'other', match: () => true },
];

function codeLanguages(files) {
  const strong = [];
  const weak = [];
  for (const [lang, sig] of Object.entries(LANGUAGE_SIGNALS)) {
    if (files.some(sig.strong)) strong.push(lang);
    else if (files.some(sig.weak)) weak.push(lang);
  }
  // A weak-only language counts when no other language has a manifest.
  if (strong.length === 0) return { code: weak, weakOnly: [] };
  return { code: strong, weakOnly: weak };
}

export function detectShape(files) {
  const nonFiller = files.filter((f) => !isEmptyFiller(f));
  const { code, weakOnly } = codeLanguages(nonFiller);
  const state = { nonFiller, code };
  const rule = SHAPE_RULES.find((r) => r.match(state));
  return { shape: rule.shape, code, weakOnly };
}

const SIGNAL_PATTERNS = [
  /^package\.json$/, /^pnpm-lock\.yaml$/, /^package-lock\.json$/, /^yarn\.lock$/, /^bun\.lockb?$/,
  /^pnpm-workspace\.yaml$/, /^tsconfig.*\.json$/, /^biome\.jsonc?$/, /^vitest\.config\./,
  /^jest\.config\./, /^playwright\.config\./, /^cypress\.config\./, /^next\.config\./,
  /^vite\.config\./, /^astro\.config\./, /^eslint\.config\./, /^\.eslintrc/, /^turbo\.json$/,
  /^nx\.json$/, /^\.nvmrc$/, /^\.node-version$/, /^\.tool-versions$/, /^mise\.toml$/,
  /^pyproject\.toml$/, /^uv\.lock$/, /^requirements.*\.txt$/, /^\.python-version$/,
  /^Cargo\.toml$/, /^Cargo\.lock$/, /^rust-toolchain(\.toml)?$/, /^AGENTS\.md$/, /^CLAUDE\.md$/,
  /^renovate\.json5?$/, /^\.renovaterc/, /^\.github\/dependabot\.ya?ml$/,
  /^\.pre-commit-config\.yaml$/, /^lefthook\.yml$/, /^Makefile$/, /^justfile$/,
  /^scripts\/check\.sh$/,
];

function signalFiles(files) {
  return files.filter((f) => SIGNAL_PATTERNS.some((re) => re.test(f)) || baseName(f) === 'SKILL.md');
}

// ---------------------------------------------------------------------------------------------
// TypeScript facts (report section "4.1 TypeScript")

const LOCKFILES = [
  ['pnpm-lock.yaml', 'pnpm'], ['package-lock.json', 'npm'], ['yarn.lock', 'yarn'],
  ['bun.lock', 'bun'], ['bun.lockb', 'bun'],
];
const UI_FRAMEWORKS = {
  react: 'react', next: 'next', vue: 'vue', svelte: 'svelte', '@sveltejs/kit': 'sveltekit',
  astro: 'astro', 'solid-js': 'solid', '@angular/core': 'angular', preact: 'preact',
};
const UI_CONFIGS = [/^next\.config\./, /^astro\.config\./, /^svelte\.config\./, /^nuxt\.config\./];
const LLM_PACKAGES = [
  '@anthropic-ai/sdk', '@anthropic-ai/claude-agent-sdk', 'openai', '@openai/agents', 'ai',
  'langchain', 'llamaindex', '@modelcontextprotocol/sdk', '@google/genai', '@mistralai/mistralai',
  'cohere-ai',
];
const LLM_PY = [
  'anthropic', 'openai', 'claude-agent-sdk', 'openai-agents', 'pydantic-ai', 'langchain',
  'langgraph', 'llama-index', 'litellm', 'instructor', 'dspy', 'mcp', 'fastmcp', 'google-genai',
  'google-generativeai', 'mistralai', 'cohere', 'crewai', 'smolagents', 'agno',
];

function allDeps(pkg) {
  if (!pkg) return {};
  return { ...pkg.peerDependencies, ...pkg.optionalDependencies, ...pkg.devDependencies, ...pkg.dependencies };
}

function managerName(spec) {
  const m = /^([a-z]+)/.exec(String(spec || ''));
  return m ? m[1] : null;
}

function packageManager(pkg, files, warnings) {
  const lockfiles = LOCKFILES.filter(([f]) => files.includes(f));
  if (lockfiles.length > 1) {
    warnings.push(`several lockfiles: ${lockfiles.map(([f]) => f).join(', ')}; ask which manager to keep`);
  }
  const lockfile = lockfiles.length > 0 ? lockfiles[0][0] : null;
  const declared = managerName(pkg && pkg.packageManager)
    || managerName(pkg && pkg.devEngines && pkg.devEngines.packageManager && pkg.devEngines.packageManager.name);
  if (declared) return { package_manager: declared, lockfile };
  if (lockfile) return { package_manager: lockfiles[0][1], lockfile };
  return { package_manager: 'pnpm', lockfile: null };
}

function rootMatch(files, re) {
  return files.some((f) => atRoot(f) && re.test(f));
}

function lintTool(deps, files) {
  if ('@biomejs/biome' in deps || rootMatch(files, /^biome\.jsonc?$/)) return 'biome';
  if ('oxlint' in deps || rootMatch(files, /^\.?oxlintrc/)) return 'oxlint';
  if ('eslint' in deps || rootMatch(files, /^(eslint\.config\.|\.eslintrc)/)) return 'eslint';
  return null;
}

function testRunner(deps, files) {
  if ('vitest' in deps || rootMatch(files, /^vitest\.(config|workspace)\./)) return 'vitest';
  if ('jest' in deps || rootMatch(files, /^jest\.config\./)) return 'jest';
  return null;
}

// The Classifier sets the e2e flag only when a root playwright.config.* exists (classify.json
// `requires`), so a Playwright dependency without that file is not an e2e job that can run.
function e2eTool(deps, files) {
  if (rootMatch(files, /^playwright\.config\./)) return 'playwright';
  if ('cypress' in deps || rootMatch(files, /^cypress\.config\./)) return 'cypress';
  return null;
}

function frameworks(deps, files) {
  const found = new Set();
  for (const [dep, label] of Object.entries(UI_FRAMEWORKS)) if (dep in deps) found.add(label);
  if ('vite' in deps || rootMatch(files, /^vite\.config\./)) found.add('vite');
  if (rootMatch(files, /^next\.config\./)) found.add('next');
  if (rootMatch(files, /^astro\.config\./)) found.add('astro');
  return [...found].sort();
}

function hasUi(fw, files) {
  if (fw.some((f) => f !== 'vite')) return true;
  if (fw.includes('vite') && files.includes('index.html')) return true;
  return files.some((f) => UI_CONFIGS.some((re) => re.test(f)));
}

// Only a plain numeric version (24, 24.1, 24.1.0, with an optional leading v) is copied into
// mise.toml. Aliases such as lts/* or lts/iron and engines ranges such as >=18 are ignored:
// mise may not resolve the alias, and the lower bound of a range can be an end-of-life Node.
// With no usable value, render uses its default Node version.
const NUMERIC_VERSION = /^v?(\d+(?:\.\d+){0,2})$/;
const numericVersion = (v) => {
  const m = NUMERIC_VERSION.exec(String(v || '').trim());
  return m ? m[1] : null;
};

function nodeVersion(root, files, pkg) {
  const candidates = [];
  for (const f of ['.nvmrc', '.node-version']) {
    if (files.includes(f)) candidates.push((readText(root, f) || '').trim().split(/\r?\n/, 1)[0]);
  }
  if (files.includes('mise.toml')) {
    const m = /^\s*node\s*=\s*["']?([^"'\s]+)/m.exec(readText(root, 'mise.toml') || '');
    if (m) candidates.push(m[1]);
  }
  if (files.includes('.tool-versions')) {
    const m = /^nodejs\s+(\S+)/m.exec(readText(root, '.tool-versions') || '');
    if (m) candidates.push(m[1]);
  }
  if (pkg && pkg.engines && pkg.engines.node) candidates.push(pkg.engines.node);
  for (const c of candidates) {
    const v = numericVersion(c);
    if (v) return v;
  }
  return null;
}

function llmSignal(root, files, deps) {
  if (LLM_PACKAGES.some((p) => p in deps) || Object.keys(deps).some((d) => d.startsWith('@langchain/'))) return true;
  if (files.includes('pyproject.toml')) {
    const text = (readText(root, 'pyproject.toml') || '').toLowerCase();
    if (LLM_PY.some((p) => new RegExp(`["'\\s]${p.replace(/[-.]/g, '[-_.]')}\\s*([<>=~!\\[;"']|$)`, 'm').test(text))) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------------------------
// Python facts (references/python.md)

// The first root lockfile names the manager. This version renders Python CI for uv only.
const PY_LOCKFILES = [['uv.lock', 'uv'], ['poetry.lock', 'poetry'], ['pdm.lock', 'pdm'], ['Pipfile.lock', 'pipenv']];

// Type checkers that render keeps when the repo configures one, in this order: a root config
// file, or a [tool.<name>] table in pyproject.toml (mypy also reads [mypy] in setup.cfg).
// basedpyright and ty are kept with the check command that their documentation gives
// (`basedpyright`; `ty check`).
const TYPE_CHECKERS = [
  ['mypy', ['mypy.ini', '.mypy.ini']],
  ['pyright', ['pyrightconfig.json']],
  ['basedpyright', []],
  ['pyrefly', ['pyrefly.toml']],
  ['ty', ['ty.toml']],
];

const hasToolTable = (text, name) => new RegExp(`^\\s*\\[\\[?tool\\.${name}[\\].]`, 'm').test(text);
// The first INI section header that matches re, such as [flake8] or [pylint.messages control].
const iniSection = (text, re) => new RegExp(`^\\s*(\\[(?:${re})\\])`, 'm').exec(text ?? '')?.[1] ?? null;

// Linters and formatters that ruff replaces but does not read the config of, with the files that
// configure them (each tool's documentation). The lint task runs ruff; render names each one.
const OTHER_LINTERS = [
  ['flake8', { files: ['.flake8'], ini: { 'setup.cfg': 'flake8', 'tox.ini': 'flake8' } }],
  ['black', { table: 'black' }],
  ['isort', { files: ['.isort.cfg'], table: 'isort', ini: { 'setup.cfg': 'isort|tool:isort', 'tox.ini': 'isort' } }],
  ['pylint', { files: ['pylintrc', '.pylintrc', 'pylintrc.toml', '.pylintrc.toml'], table: 'pylint',
    ini: { 'setup.cfg': 'pylint|pylint\\.[^\\]]*', 'tox.ini': 'pylint|pylint\\.[^\\]]*' } }],
];

function otherLinters(files, texts) {
  const found = [];
  for (const [tool, spec] of OTHER_LINTERS) {
    for (const f of spec.files ?? []) if (files.includes(f)) found.push({ tool, config: f });
    if (spec.table && hasToolTable(texts['pyproject.toml'], spec.table)) found.push({ tool, config: `[tool.${spec.table}] in pyproject.toml` });
    for (const [f, re] of Object.entries(spec.ini ?? {})) {
      const header = iniSection(texts[f], re);
      if (header) found.push({ tool, config: `${header} in ${f}` });
    }
  }
  return found;
}

// The text of one TOML table or INI section, from its header line to the next header.
function sectionText(text, header) {
  const lines = String(text ?? '').split(/\r?\n/);
  const start = lines.findIndex((l) => l.replace(/\s#.*$/, '').trim() === header);
  if (start < 0) return null;
  const end = lines.findIndex((l, i) => i > start && /^\s*\[/.test(l));
  return lines.slice(start + 1, end < 0 ? lines.length : end).join('\n');
}

// The pytest configs that pytest reads (its "Configuration file formats" documentation), with
// the section that holds addopts. A -m there is a marker expression that the test tasks replace.
const PYTEST_SECTIONS = [
  ['pytest.toml', '[pytest]'], ['.pytest.toml', '[pytest]'], ['pytest.ini', '[pytest]'], ['.pytest.ini', '[pytest]'],
  ['pyproject.toml', '[tool.pytest]'], ['pyproject.toml', '[tool.pytest.ini_options]'],
  ['tox.ini', '[pytest]'], ['setup.cfg', '[tool:pytest]'],
];

// True when an addopts value in the section passes -m: an INI value with its continuation
// lines, or a TOML string or array.
function addoptsHasMarker(section) {
  const m = /^\s*addopts\s*=(.*(?:\n(?!\s*[A-Za-z_][\w.-]*\s*=).*)*)/m.exec(String(section ?? ''));
  return Boolean(m) && /(^|[\s"'[,])-m(?=[\s"'=,\]]|$)/.test(m[1]);
}

function pytestMarkerConfigs(texts) {
  return PYTEST_SECTIONS.filter(([f, header]) => addoptsHasMarker(sectionText(texts[f], header)))
    .map(([f, header]) => `${header} in ${f}`);
}

// True when uv.lock has a top-level conflicts key: the lines before its first table header.
function lockDeclaresConflicts(lock) {
  const head = String(lock ?? '').split(/\r?\n/);
  const end = head.findIndex((l) => /^\s*\[/.test(l));
  return head.slice(0, end < 0 ? head.length : end).some((l) => /^conflicts\s*=/.test(l));
}

function pythonFacts(root, files, warnings) {
  const read = (f) => (files.includes(f) ? readText(root, f) || '' : '');
  const texts = Object.fromEntries(['pyproject.toml', 'setup.cfg', 'tox.ini', 'pytest.toml', '.pytest.toml', 'pytest.ini', '.pytest.ini']
    .map((f) => [f, read(f)]));
  const pyproject = texts['pyproject.toml'];
  const setupCfg = texts['setup.cfg'];
  const locks = PY_LOCKFILES.filter(([f]) => files.includes(f));
  if (locks.length > 1) {
    warnings.push(`several Python lockfiles: ${locks.map(([f]) => f).join(', ')}; ask which manager to keep`);
  }
  // basedpyright also reads a pyright config (pyrightconfig.json, [tool.pyright]). uv.lock tells
  // which of the two the repo installs: basedpyright and no pyright means basedpyright.
  const locked = uvLockPackages(read('uv.lock'));
  const basedOnly = locked.has('basedpyright') && !locked.has('pyright');
  const configured = [...new Set(TYPE_CHECKERS.filter(([name, configs]) => configs.some((c) => files.includes(c))
    || hasToolTable(pyproject, name) || (name === 'mypy' && /^\s*\[mypy\]/m.test(setupCfg)))
    .map(([name]) => (name === 'pyright' && basedOnly ? 'basedpyright' : name)))];
  if (configured.length > 1) {
    warnings.push(`several type checkers are configured: ${configured.join(', ')}; the typecheck task runs ${configured[0]} only`);
  }
  return {
    python_manager: locks.length > 0 ? locks[0][1] : 'uv',
    python_lockfile: locks.length > 0 ? locks[0][0] : null,
    typecheck: configured[0] ?? null,
    // A uv workspace: the install task syncs every member (--all-packages).
    uv_workspace: hasToolTable(pyproject, 'uv\\.workspace'),
    // [tool.uv] conflicts: extras or groups that cannot be installed together. The install task
    // passes --all-extras --all-groups, which uv rejects for them, so discover stops. A workspace
    // member can declare them too; uv.lock records every declaration as a top-level conflicts key.
    uv_conflicts: /^\s*conflicts\s*=/m.test(sectionText(pyproject, '[tool.uv]') ?? '')
      || lockDeclaresConflicts(read('uv.lock')),
    other_linters: otherLinters(files, texts),
    pytest_addopts_marker: pytestMarkerConfigs(texts),
  };
}

// A Python test file that pytest collects by default (test_*.py, *_test.py) or a conftest.py.
const PY_TEST_FILE = /(^|\/)(test_[^/]*|[^/]*_test|conftest)\.py$/;

// True when a Python test file applies the pytest marker integration: a decorator
// (@pytest.mark.integration, @mark.integration), a pytestmark assignment that holds it, or an
// add_marker(...) call with it. A comment, a string (a registration help text) and a marker that
// the config only registers do not count. The test tasks split the tests on this marker.
function pythonIntegrationMarker(root, files) {
  return files.some((f) => PY_TEST_FILE.test(f) && appliesIntegrationMarker(pythonCode(readText(root, f) || '')));
}

const INTEGRATION_MARK = String.raw`(?<![\w.])(?:pytest\.)?mark\.integration\b`;

function appliesIntegrationMarker(code) {
  if (new RegExp(String.raw`^[ \t]*@${INTEGRATION_MARK}`, 'm').test(code)) return true;
  if (new RegExp(String.raw`\badd_marker\(\s*(?:${INTEGRATION_MARK}|"integration")`).test(code)) return true;
  for (const m of code.matchAll(/^[ \t]*pytestmark\s*(?::[^=\n]*)?=(?!=)/gm)) {
    if (new RegExp(INTEGRATION_MARK).test(pythonStatement(code, m.index + m[0].length))) return true;
  }
  return false;
}

// The text of a Python file without comments, with each string literal emptied to "" unless its
// value is exactly "integration", the string form that add_marker takes.
function pythonCode(text) {
  let out = '';
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '#') {
      const nl = text.indexOf('\n', i);
      i = nl === -1 ? text.length : nl;
    } else if (c === '"' || c === "'") {
      const q = text.startsWith(c.repeat(3), i) ? c.repeat(3) : c;
      let j = i + q.length;
      while (j < text.length && !text.startsWith(q, j) && !(q.length === 1 && text[j] === '\n')) j += text[j] === '\\' ? 2 : 1;
      out += text.slice(i + q.length, j) === 'integration' ? '"integration"' : '""';
      i = text.startsWith(q, j) ? j + q.length : j;
    } else {
      out += c;
      i += 1;
    }
  }
  return out;
}

// The rest of the statement that starts at `start`: up to a line end outside brackets.
function pythonStatement(code, start) {
  let depth = 0;
  for (let i = start; i < code.length; i += 1) {
    if ('([{'.includes(code[i])) depth += 1;
    else if (')]}'.includes(code[i])) depth -= 1;
    else if (code[i] === '\n' && depth <= 0) return code.slice(start, i);
  }
  return code.slice(start);
}

function languagesOf(files, code) {
  const langs = new Set(code);
  if (files.some(isMarkdown)) langs.add('markdown');
  if (files.some(isShell)) langs.add('shell');
  return [...langs].sort();
}

// seeded: the files that an earlier run seeded (the manifest's seeded_files).
export function extractFacts(root, tree, detected, warnings, declaredStack = [], seeded = new Set()) {
  const { files, packageJson: pkg } = tree;
  const deps = allDeps(pkg);
  const isTs = detected.code.includes('typescript') || declaredStack.includes('typescript');
  const isPy = detected.code.includes('python') || declaredStack.includes('python');
  const isRust = detected.code.includes('rust') || declaredStack.includes('rust');
  const pm = isTs ? packageManager(pkg, files, warnings) : { package_manager: null, lockfile: null };
  const { uv_workspace: uvWorkspace = false, ...py } = isPy
    ? pythonFacts(root, files, warnings) : { python_manager: null, python_lockfile: null, typecheck: null };
  const rust = isRust ? rustFacts(root, files, warnings, { git: tree.source === 'git', seeded }) : null;
  // A Python repo always gets ruff and pytest (pytest also runs unittest test cases), and a
  // Rust repo clippy and cargo-nextest.
  const pyOnly = isPy && !isTs;
  const rustOnly = isRust && !isTs && !isPy;
  const fw = frameworks(deps, files);
  return {
    ...pm,
    ...py,
    lint: pyOnly ? 'ruff' : rustOnly ? 'clippy' : lintTool(deps, files),
    tests: pyOnly ? 'pytest' : rustOnly ? 'nextest' : testRunner(deps, files),
    e2e: e2eTool(deps, files),
    ui: hasUi(fw, files),
    languages: languagesOf(files, detected.code),
    weak_languages: detected.weakOnly,
    llm: llmSignal(root, files, deps),
    scripts: pkg && pkg.scripts ? Object.keys(pkg.scripts).sort() : [],
    node_version: nodeVersion(root, files, pkg),
    frameworks: fw,
    has_shell: files.some(isShell),
    skills: files.filter((f) => baseName(f) === 'SKILL.md'),
    workspace: files.includes('pnpm-workspace.yaml') || Boolean(pkg && pkg.workspaces) || uvWorkspace || rust?.workspace === true,
    integration_tests: files.some((f) => f.startsWith('tests/integration/') || /\.int\.test\.[cm]?[jt]sx?$/.test(f))
      || (isPy && pythonIntegrationMarker(root, files)),
    renovate: files.some((f) => /^(renovate\.json5?|\.renovaterc(\.json5?)?|\.github\/renovate\.json5?)$/.test(f)),
    // The Rust facts (lib/rust-facts.mjs), or null when the repo holds no Rust stack.
    rust,
  };
}

// ---------------------------------------------------------------------------------------------
// Existing workflows and owned files (contract section 4.2, report "8.6 Repos that already have CI")

const OTHER_CI = [/^\.circleci\//, /^\.gitlab-ci\.yml$/, /^\.travis\.yml$/, /^azure-pipelines\.yml$/, /^Jenkinsfile$/, /^\.buildkite\//];

export const sha256 = (text) => createHash('sha256').update(text).digest('hex');

// owned_files may be a map {path: hex | "sha256:hex"} or a list [{path, sha256}].
function ownedHashes(manifest) {
  const out = new Map();
  const owned = manifest && manifest.owned_files;
  if (Array.isArray(owned)) {
    for (const e of owned) if (e && e.path) out.set(e.path, String(e.sha256 || e.hash || ''));
  } else if (owned && typeof owned === 'object') {
    for (const [p, h] of Object.entries(owned)) out.set(p, String(typeof h === 'object' && h ? h.sha256 : h));
  }
  for (const [p, h] of out) out.set(p, h.replace(/^sha256:/, '').toLowerCase());
  return out;
}

function readManifest(root, files, warnings) {
  if (!files.includes(MANIFEST_PATH)) return null;
  try {
    return JSON.parse(readText(root, MANIFEST_PATH));
  } catch (err) {
    warnings.push(`${MANIFEST_PATH} is not valid JSON: ${err.message}`);
    return {};
  }
}

export function classifyWorkflows(root, files, warnings = [], manifest = readManifest(root, files, warnings)) {
  const existing = files.filter((f) => /^\.github\/workflows\/[^/]+\.ya?ml$/.test(f));
  const hashes = ownedHashes(manifest);
  const owned = [];
  const unowned = [];
  const edited = [];
  for (const path of existing) {
    const text = readText(root, path) || '';
    const firstLine = text.split(/\r?\n/, 1)[0];
    if (!OWNED_WORKFLOWS.includes(path) || firstLine !== MANAGED_HEADER) {
      unowned.push(path);
      continue;
    }
    owned.push(path);
    // ownedHash ignores uses: refs, so a Dependabot action bump is not a hand edit. The raw
    // sha256 is still accepted for a manifest written before render used ownedHash.
    const recorded = hashes.get(path);
    if (recorded !== ownedHash(text) && recorded !== sha256(text)) edited.push(path);
  }
  const otherCi = [...new Set(files.filter((f) => OTHER_CI.some((re) => re.test(f)))
    .map((f) => (f.includes('/') ? `${f.split('/')[0]}/` : f)))];
  return { existing, owned, unowned, edited_owned: edited, other_ci: otherCi };
}

// ---------------------------------------------------------------------------------------------
// Declared stack, Agent account, stop rules

const DECLARABLE = ['typescript', 'docs', 'python', 'rust'];
// The code stacks of a Declared stack. Two of them are polyglot, which this version does not build.
const CODE_STACKS = ['typescript', 'python', 'rust'];
const DOCS_FALLBACK_HINT = 'To build CI for the docs, shell, skill and workflow files only, run discover again with --declared docs. That CI does not lint, type-check or test the code.';

export function parseDeclared(value) {
  if (value === undefined || value === null || value === '') return [];
  const list = (Array.isArray(value) ? value : String(value).split(','))
    .map((s) => s.trim().toLowerCase()).filter(Boolean);
  const bad = list.filter((s) => !DECLARABLE.includes(s));
  if (bad.length > 0) {
    const err = new Error(`unknown Declared stack value: ${bad.join(', ')} (use ${DECLARABLE.join(', ')})`);
    err.usage = true;
    throw err;
  }
  return [...new Set(list)];
}

function agentAccount(facts) {
  const owner = String(facts.repo.owner || '').toLowerCase();
  const candidates = (facts.collaborators || [])
    .filter((c) => c && c.login && c.permission === 'write' && c.login.toLowerCase() !== owner)
    .map((c) => c.login).sort();
  const pending = (facts.invitations || [])
    .filter((i) => i && i.login && i.login.toLowerCase() !== owner)
    .map((i) => ({ login: i.login, permission: i.permission }));
  return { login: candidates.length === 1 ? candidates[0] : null, candidates, pending };
}

function truncatedStop(tree) {
  const where = tree.source === 'git' ? 'the git file list (git ls-files)' : 'the file-system walk';
  return {
    code: 'scan-truncated',
    message: `The repo has more files than the scan reads (${tree.limit} from ${where}). ci-setup cannot choose a stack from a partial file list.`,
    details: [`scan source: ${tree.source}`, `file limit: ${tree.limit}`],
  };
}

// declared_stack of the manifest that an earlier run wrote, reduced to the known values.
function manifestDeclared(manifest) {
  if (!manifest || !Array.isArray(manifest.declared_stack)) return [];
  return [...new Set(manifest.declared_stack
    .map((d) => String(typeof d === 'string' ? d : (d && (d.name || d.stack)) || '').toLowerCase())
    .filter((d) => DECLARABLE.includes(d)))];
}

const isDocsOnly = (list) => list.length === 1 && list[0] === 'docs';

function stopFor({ facts, workflows, supported, reason, tree, docsFallback = false }) {
  const full = facts.repo.full_name || `${facts.repo.owner}/${facts.repo.name}`;
  if (facts.repo.archived) {
    return { code: 'archived', message: `${full} is archived. Unarchive it before you run ci-setup.`, details: [] };
  }
  if (workflows.unowned.length > 0 || workflows.other_ci.length > 0) {
    return {
      code: 'existing-ci',
      message: 'The repo already has CI that ci-setup does not own. v1 does not audit, merge or extend existing CI.',
      details: [...workflows.unowned, ...workflows.other_ci],
    };
  }
  if (workflows.edited_owned.length > 0) {
    return {
      code: 'edited-owned-file',
      message: `An owned workflow differs from its sha256 in ${MANIFEST_PATH}. Someone edited it by hand.`,
      details: [...workflows.edited_owned],
    };
  }
  if (tree.truncated) return truncatedStop(tree);
  if (!supported) return { code: 'unsupported', message: reason, details: docsFallback ? [DOCS_FALLBACK_HINT] : [] };
  return null;
}

const RENDERED_MANAGERS = ['pnpm', 'npm'];

// Why a Python repo cannot get CI in this version, or null. CI installs with uv sync --locked,
// so the repo needs a root pyproject.toml and a committed uv.lock, and no other manager.
function pythonSupport(files, manager, uvConflicts = false) {
  if (!files.includes('pyproject.toml')) {
    return 'A Python repo needs a root pyproject.toml. Add one (for example with uv init), then run ci-setup again.';
  }
  if (manager && manager !== 'uv') {
    return `The repo uses the ${manager} package manager. This version builds Python CI for uv only.`;
  }
  if (!files.includes('uv.lock')) {
    return 'A Python repo needs a committed uv.lock, because CI installs with uv sync --locked. Run uv lock, commit uv.lock, then run ci-setup again.';
  }
  if (uvConflicts) {
    return 'The project declares [tool.uv] conflicts (in pyproject.toml or a workspace member; uv.lock records them): extras or dependency groups that cannot be installed together. The generated install task syncs every extra and group at once (uv sync --locked --all-extras --all-groups), which uv rejects for conflicting ones. This version does not support such a repo yet.';
  }
  return null;
}

function supportFor(shape, declared, detected, { files = [], packageManager = null, pythonManager = null, uvConflicts = false, rust = null } = {}) {
  if (shape === 'empty') {
    const code = CODE_STACKS.filter((d) => declared.includes(d));
    if (code.length > 1) {
      return { supported: false, reason: `The Declared stack holds ${code.join(' and ')}. This version does not build polyglot CI. Declare one of them.` };
    }
    return { supported: true, reason: null };
  }
  if (shape === 'typescript' && !files.includes('package.json')) {
    // The Classifier forces the code flag off while no package.json exists, so CI would
    // run no lint, typecheck or test on the TypeScript files.
    return { supported: false, reason: 'A TypeScript repo needs a root package.json. Add one (for example with pnpm init), then run ci-setup again.' };
  }
  if (shape === 'typescript' && packageManager && !RENDERED_MANAGERS.includes(packageManager)) {
    return { supported: false, reason: `The repo uses the ${packageManager} package manager. This version builds TypeScript CI for ${RENDERED_MANAGERS.join(' and ')} only.` };
  }
  if (shape === 'python') {
    const python = pythonSupport(files, pythonManager, uvConflicts);
    if (python) return { supported: false, reason: python };
  }
  if (shape === 'rust') {
    const reason = rustSupport(rust);
    if (reason) return { supported: false, reason };
  }
  if (SUPPORTED_SHAPES.includes(shape)) return { supported: true, reason: null };
  if (shape === 'polyglot') {
    return { supported: false, reason: `The repo holds several code stacks (${detected.code.join(', ')}). This version does not build polyglot CI.` };
  }
  if (shape === 'other') {
    return { supported: false, reason: 'The repo holds no stack that this version covers (typescript, python, rust, docs-repo).' };
  }
  return { supported: false, reason: `This version builds CI for typescript, python, rust and docs-repo only, not for the shape ${shape}.` };
}

// `scan` passes options to scanTree (tests lower maxFiles and maxGitFiles). When the scan is
// truncated, the result has stop scan-truncated, shape "unknown" and supported false: the
// alphabetically first files of a large repo can look like a docs-repo while package.json and
// the TypeScript sources lie past the cap.
export function discover({ repoDir, facts, declared = [], now, scan = {} } = {}) {
  if (!facts || !facts.repo) throw new Error('facts with a repo object are required');
  const root = resolve(repoDir || '.');
  const warnings = [];
  const tree = scanTree(root, scan);
  if (tree.packageJsonError) warnings.push(`package.json is not valid JSON: ${tree.packageJsonError}`);

  const declaredList = parseDeclared(declared);
  const manifest = readManifest(root, tree.files, warnings);
  // Seeded files (mise.toml, AGENTS.md, ...) come from an earlier run. They do not make an
  // empty repo non-empty, so a re-run of a Declared-stack repo keeps its shape.
  const seeded = new Set(Array.isArray(manifest && manifest.seeded_files) ? manifest.seeded_files : []);
  // Phase 4 writes these lockfiles after render, so an earlier run leaves them in an empty repo.
  // They are setup output, not stack content, so they do not make the repo non-empty.
  const SETUP_OUTPUT = new Set(['mise.lock', '.github/workflows/actions.lock', '.github/ci/test-baseline.json']);
  // `mise lock` also writes a sidecar lockfile per npm tool under .mise/locks/, and
  // `mise install --locked` in CI needs it, so phase 6 commits it with mise.lock.
  const isSetupOutput = (f) => SETUP_OUTPUT.has(f) || f.startsWith('.mise/locks/');
  const found = detectShape(tree.files.filter((f) => !seeded.has(f) && !isSetupOutput(f)));
  const detectedShape = tree.truncated ? 'unknown' : found.shape;
  const workflows = classifyWorkflows(root, tree.files, warnings, manifest);
  const fromManifest = manifestDeclared(manifest);
  let declaredStack = detectedShape === 'empty' ? declaredList : [];
  // A re-run keeps the recorded stack, also in a repo that is still empty: a Declared stack that
  // differs from the recorded one is ignored. Otherwise render would build the new stack over the
  // seeded files of the recorded one (issue 14 tracks the switch).
  const sameList = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());
  if (detectedShape === 'empty' && declaredStack.length > 0 && manifest && typeof manifest.stack === 'string'
    && !sameList(declaredStack, fromManifest)) {
    warnings.push(`--declared ${declaredStack.join(',')} is ignored: ${MANIFEST_PATH} records the stack ${manifest.stack}, and a re-run keeps the recorded stack`);
    declaredStack = [];
  }
  if (detectedShape === 'empty' && declaredStack.length === 0 && fromManifest.length > 0) {
    declaredStack = fromManifest;
    warnings.push(`Declared stack read from ${MANIFEST_PATH}: ${declaredStack.join(', ')}`);
  }
  // The facts and the support of the code as found. Their warnings count only when that
  // code decides the stack.
  const foundWarnings = [];
  let detected = found;
  let shape = detectedShape;
  let extracted = extractFacts(root, tree, found, foundWarnings, declaredStack, seeded);
  let { supported, reason } = tree.truncated
    ? { supported: false, reason: truncatedStop(tree).message }
    : supportFor(shape, declaredStack, found, { files: tree.files, packageManager: extracted.package_manager, pythonManager: extracted.python_manager, uvConflicts: extracted.uv_conflicts === true, rust: extracted.rust });
  // A repo that is not empty, with code that this version cannot build CI for. Not for a
  // repo that an earlier run set up with another stack: nothing migrates its seeded mise.toml
  // or retires the owned workflows that docs-repo lacks (nightly.yml).
  const earlierStack = manifest && typeof manifest.stack === 'string' ? manifest.stack : null;
  const docsFallback = !tree.truncated && detectedShape !== 'empty' && !supported
    && (earlierStack === null || earlierStack === 'docs-repo');
  // The manifest counts only when an earlier run made this same choice: a docs-repo build
  // with a Declared stack of docs. A Declared stack of docs from the empty-repo question
  // (manifest shape "empty") says nothing about code that the repo got later.
  const builtAsDocs = Boolean(manifest) && manifest.shape === 'docs-repo' && isDocsOnly(fromManifest);
  const docsDeclared = isDocsOnly(declaredList) || (declaredList.length === 0 && builtAsDocs);
  // An earlier run recorded a stack, and the repo now holds code of another stack that this
  // version builds. A re-run keeps the recorded stack and never switches: render keeps every
  // seeded file that exists (mise.toml, the Classifier config), so building the new stack over
  // them would mix the two. --declared does not switch either.
  const stackDiffers = !tree.truncated && detectedShape !== 'empty' && supported && earlierStack !== null
    && earlierStack !== detectedShape;
  // A recorded docs-repo stack can still be built: keep it.
  const keepDocs = stackDiffers && earlierStack === 'docs-repo';
  // A recorded typescript, python or rust stack cannot be built once its code is gone: stop.
  const keepStops = stackDiffers && earlierStack !== 'docs-repo';
  let stackMigration = null;
  if (keepDocs) {
    stackMigration = { recorded: 'docs-repo', detected: detectedShape };
    if (declaredList.length > 0) {
      warnings.push(`--declared is ignored: the repo is not empty (shape ${detectedShape}), and the re-run keeps the stack docs-repo that ${MANIFEST_PATH} records`);
    }
    warnings.push(`${MANIFEST_PATH} records the stack docs-repo, and the repo now holds ${detectedShape} code. The re-run keeps docs-repo, and no job checks the ${detectedShape} code. This version does not switch an existing setup to another stack (issue 14 in chapati23/skills).`);
  }
  if ((docsFallback && docsDeclared) || keepDocs) {
    // The owner declared docs: build the docs-repo stack. The code stays in the repo with no
    // job, so its languages are reported as weak (acknowledged) languages.
    const unchecked = [...new Set([...found.code, ...found.weakOnly])].sort();
    const built = keepDocs
      ? `The repo is built as docs-repo, because ${MANIFEST_PATH} records that stack.`
      : `Declared stack docs${declaredList.length === 0 ? ` (read from ${MANIFEST_PATH})` : ''}: the repo is built as docs-repo, because this version cannot build CI for its code (shape ${detectedShape}).`;
    warnings.push(`${built} No job lints, type-checks or tests ${unchecked.length > 0 ? `the ${unchecked.join(', ')} code` : 'the files outside the docs checks'}.`);
    detected = { shape: 'docs-repo', code: [], weakOnly: unchecked };
    shape = 'docs-repo';
    declaredStack = ['docs'];
    extracted = extractFacts(root, tree, detected, warnings, declaredStack, seeded);
    ({ supported, reason } = supportFor(shape, declaredStack, detected, { files: tree.files, packageManager: null }));
  } else {
    warnings.push(...foundWarnings);
    if (detectedShape !== 'empty' && declaredList.length > 0) {
      warnings.push(docsFallback
        ? `--declared is ignored: only --declared docs applies to a repo that is not empty (shape ${shape})`
        : `--declared is ignored: the repo is not empty (shape ${shape})`);
    }
  }
  if (keepStops) {
    supported = false;
    reason = `${MANIFEST_PATH} records the stack ${earlierStack}, and the repo now has the shape ${detectedShape} and no ${earlierStack} code. A re-run keeps the recorded stack and cannot build it. This version does not switch an existing setup to another stack (issue 14 in chapati23/skills).`;
  }
  // The stop names the docs option only while the repo is not built from it. An earlier stop
  // rule (archived, existing-ci, edited-owned-file) hides it: --declared docs does not clear those.
  const offerDocs = docsFallback && shape !== 'docs-repo';
  // A repo with no commits has no branch yet. GitHub may still report a default branch name:
  // a live run on 2026-12-14 got "main" for such a repo. When it reports none (null), the
  // workflows target "main", the branch that the bootstrap commit in phase 7 creates.
  const repo = { ...facts.repo, plan: facts.plan || 'unknown', empty: Boolean(facts.empty) };
  if (repo.empty && !repo.default_branch) {
    repo.default_branch = EMPTY_REPO_DEFAULT_BRANCH;
    warnings.push(`the repo has no commits: default branch set to "${EMPTY_REPO_DEFAULT_BRANCH}", the branch the bootstrap commit creates`);
  }

  const stop = stopFor({ facts, workflows, supported, reason, tree, docsFallback: offerDocs });
  return {
    schema: 1,
    discovered_at: now || new Date().toISOString(),
    repo,
    layout: facts.repo.visibility === 'public' ? LAYOUTS.PUBLIC : LAYOUTS.PRIVATE,
    workflows,
    stop,
    signals: signalFiles(tree.files),
    facts: extracted,
    shape,
    detected_shape: detectedShape,
    supported,
    unsupported_reason: reason,
    docs_fallback: offerDocs && stop !== null && stop.code === 'unsupported',
    declared_stack: declaredStack,
    // The stack that an earlier run recorded in the manifest, and the kept docs-repo stack of a
    // repo whose code this version can now check ({recorded, detected}, else null).
    recorded_stack: earlierStack,
    stack_migration: stackMigration,
    needs_question: shape === 'empty' && declaredStack.length === 0,
    agent_account: agentAccount(facts),
    warnings: [...(facts.warnings || []), ...warnings],
  };
}

// ---------------------------------------------------------------------------------------------
// CLI

const HELP = `Usage: discover.mjs --repo-dir DIR (--facts FILE | --online --repo o/r)
                   [--declared typescript,docs] [--facts-out FILE] [--now ISO]
                   (--out FILE | --json)

Reads the repo tree and the GitHub API facts and writes discovery.json.
--facts FILE      offline API facts (facts.json)
--online          read the facts through gh; needs --repo
--facts-out FILE  also write the facts that --online read
--declared LIST   Declared stack for an empty repo: typescript, docs, python or rust (two
                  code stacks are polyglot and stop).
                  For a repo with code that this version cannot build CI for, only
                  "docs": it builds the docs-repo stack, and no job checks the code.
                  A re-run keeps the stack that the manifest records; --declared
                  does not switch it.
Exit: 0 ok, 1 failed, 2 bad usage, 3 a stop rule matched.`;

function parseArgs(argv) {
  const opts = { repoDir: '.' };
  const valued = { '--repo-dir': 'repoDir', '--facts': 'facts', '--repo': 'repo', '--declared': 'declared', '--out': 'out', '--now': 'now', '--facts-out': 'factsOut' };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--help' || a === '-h') opts.help = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--online') opts.online = true;
    else if (a in valued) {
      if (i + 1 >= argv.length) throw Object.assign(new Error(`${a} needs a value`), { usage: true });
      opts[valued[a]] = argv[++i];
    } else throw Object.assign(new Error(`unknown argument: ${a}`), { usage: true });
  }
  return opts;
}

// The first run writes into a directory that does not exist yet (for example .ci-setup/).
function writeOut(file, text) {
  mkdirSync(dirname(resolve(file)), { recursive: true });
  writeFileSync(file, text);
}

function usageError(message) {
  return Object.assign(new Error(message), { usage: true });
}

export function main(argv, { gh } = {}) {
  let opts;
  try {
    opts = parseArgs(argv);
    if (opts.help) { process.stdout.write(`${HELP}\n`); return EXIT.OK; }
    if (opts.facts && opts.online) throw usageError('use --facts or --online, not both');
    if (!opts.facts && !opts.online) throw usageError('give --facts FILE or --online --repo o/r');
    if (opts.online && !opts.repo) throw usageError('--online needs --repo o/r');
    if (!opts.out && !opts.json) throw usageError('give --out FILE or --json');
    parseDeclared(opts.declared);
  } catch (err) {
    process.stderr.write(`discover: ${err.message}\n${err.usage ? HELP + '\n' : ''}`);
    return EXIT.INCOMPLETE;
  }
  try {
    let facts;
    if (opts.online) {
      facts = collectFacts({ gh: gh || makeGh(), repo: opts.repo });
      if (opts.factsOut) writeOut(opts.factsOut, `${JSON.stringify(facts, null, 2)}\n`);
    } else {
      facts = JSON.parse(readFileSync(opts.facts, 'utf8'));
    }
    const result = discover({ repoDir: opts.repoDir, facts, declared: opts.declared, now: opts.now });
    const text = `${JSON.stringify(result, null, 2)}\n`;
    if (opts.out) writeOut(opts.out, text);
    if (opts.json) process.stdout.write(text);
    const summary = [`shape ${result.shape}`, `layout ${result.layout}`, `supported ${result.supported}`];
    if (result.needs_question) summary.push('needs the Declared stack question');
    process.stderr.write(`discover: ${summary.join(', ')}\n`);
    for (const w of result.warnings) process.stderr.write(`discover: warning: ${w}\n`);
    if (result.stop) {
      process.stderr.write(`discover: stop (${result.stop.code}): ${result.stop.message}\n`);
      for (const d of result.stop.details) process.stderr.write(`  ${d}\n`);
      return EXIT.PRECONDITION;
    }
    return EXIT.OK;
  } catch (err) {
    process.stderr.write(`discover: ${err.message}\n`);
    return EXIT.FAIL;
  }
}

// Compare real paths: the skill runs through the symlinked ~/.agents/skills directory.
function isMain() {
  try { return realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url)); } catch { return false; }
}

if (process.argv[1] && isMain()) {
  process.exitCode = main(process.argv.slice(2));
}
