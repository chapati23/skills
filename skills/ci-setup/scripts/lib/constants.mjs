// Shared constants for the ci-setup scripts. Terms follow ci-setup/CONTEXT.md.
// Treat this file as read-only unless you own it: other scripts import it.

export const API_VERSION = '2026-03-10';
export const GITHUB_ACTIONS_APP_ID = 15368;
export const CI_OK_JOB = 'ci-ok';
export const MIN_AGE_DAYS = 14;

export const MANIFEST_PATH = '.github/ci-setup.json';
export const MANIFEST_SCHEMA = 3;
export const MANAGED_HEADER = '# Managed by ci-setup; see .github/ci-setup.json';

// Only these files are hash-owned. Every other generated file is seeded once and then
// belongs to the repo: humans and agents edit mise.toml, biome.json, AGENTS.md and the
// baselines on purpose, so a hash mismatch there must never block a re-run.
// Seeded files whose content depends on the stack. render keeps each one that exists, so a
// change of stack needs them deleted first (decision stack_migration, discover stop).
export const STACK_SEEDED_FILES = ['mise.toml', '.github/ci/classify.json', '.github/ci/classify.fixtures.json',
  '.github/dependabot.yml'];

// The files to delete on the setup branch before a change of stack away from `recorded`: the
// seeded files (`seeded`, by default all of them), mise.lock, and the skill lint script that
// only the docs-repo stack uses.
export function stackMigrationDeletes(recorded, seeded = STACK_SEEDED_FILES) {
  return [...seeded, 'mise.lock', ...(recorded === 'docs-repo' ? ['.github/ci/lint-skills.mjs'] : [])];
}

export const OWNED_WORKFLOWS = ['.github/workflows/ci.yml', '.github/workflows/nightly.yml'];

export const SETUP_BRANCH = 'ci-setup/setup';
export const CANARY_BRANCH_PREFIXES = ['ci-setup/canary', 'ci-setup/agent-probe'];

export const LOCK_EXTENSION = { repo: 'github/gh-actions-lock', pin: 'v0.4.1' };
// `gh extension install --pin` checks no signature. CI compares the installed binary with this
// sha256 of the v0.4.1 linux-amd64 release asset (report section 6.6, row "Binary check",
// verified 2026-11-25). Change it together with LOCK_EXTENSION.pin.
export const LOCK_EXTENSION_SHA256 = '39deb2fe714dbf74b073d8245fc7f3d50cd0eee18d5c0900e9e849ae933ae17e';
export const LOCK_PATH = '.github/workflows/actions.lock';

export const LAYOUTS = { PUBLIC: 'public-parallel', PRIVATE: 'private-compact' };

// Repo shapes. Rust is in the v1 scope but ships in a follow-up change: discover reports it
// as unsupported and the skill stops with a report. So does a polyglot repo.
export const SHAPES = ['typescript', 'docs-repo', 'python', 'rust', 'polyglot', 'empty'];
export const SUPPORTED_SHAPES = ['typescript', 'docs-repo', 'python', 'empty'];

// Job ids per shape and layout. ci-ok is always last and needs every other job.
export const JOBS = {
  typescript: {
    [LAYOUTS.PUBLIC]: ['classify', 'lint', 'test', 'e2e', 'workflows', CI_OK_JOB],
    [LAYOUTS.PRIVATE]: ['check', 'e2e', CI_OK_JOB],
  },
  'docs-repo': {
    [LAYOUTS.PUBLIC]: ['classify', 'lint', 'workflows', CI_OK_JOB],
    [LAYOUTS.PRIVATE]: ['check', CI_OK_JOB],
  },
  python: {
    [LAYOUTS.PUBLIC]: ['classify', 'lint', 'test', 'workflows', CI_OK_JOB],
    [LAYOUTS.PRIVATE]: ['check', CI_OK_JOB],
  },
};

export const TIMEOUTS = {
  classify: 5, lint: 15, test: 20, e2e: 30, workflows: 10, check: 20, [CI_OK_JOB]: 5,
};

// The mise tasks that mise.toml defines. CI jobs and the local Gate call tasks by name.
// `lint-shell` and `lint-skills` exist only in the docs-repo shape.
export const MISE_TASKS = [
  'install', 'secrets', 'lint', 'lint-docs', 'lint-shell', 'lint-skills', 'typecheck', 'test',
  'test-integration', 'test-baseline', 'build', 'audit', 'lint-workflows', 'e2e',
  'check:base', 'check:stack', 'check:fast', 'check',
];

// Single source for "which mise task runs under which Change flag". The local Gate
// (gate.mjs, reading `gate` in classify.json) and the CI job templates must agree with it.
// `always` tasks run on every change. A task listed twice across flags runs once.
export const GATE_MAP = {
  typescript: {
    always: ['secrets', 'lint-docs'],
    workflows: ['lint-workflows'],
    code: ['install', 'lint', 'typecheck', 'test', 'test-integration', 'test-baseline', 'build'],
    deps: ['audit'],
    e2e: ['install', 'e2e'],
  },
  'docs-repo': {
    always: ['secrets', 'lint-docs'],
    workflows: ['lint-workflows'],
    code: ['lint-shell', 'lint-skills'],
  },
  python: {
    always: ['secrets', 'lint-docs'],
    workflows: ['lint-workflows'],
    code: ['install', 'lint', 'typecheck', 'test', 'test-integration', 'test-baseline'],
    deps: ['audit'],
  },
};

// Change flags produced by the Classifier.
export const FLAGS = ['code', 'e2e', 'docs', 'workflows', 'deps'];

// Owner-approval paths (CODEOWNERS patterns). Dependency manifests and lockfiles are not here.
// Every file that mise merges over mise.toml or reads tasks and tools from is here too, so a
// PR cannot replace a protected task with a no-op. So are the gitleaks config and ignore
// files that the `secrets` task reads, and .gitignore, which Biome and markdownlint-cli2 read
// (vcs.useIgnoreFile, gitignore: true). The tool configs that a kept ESLint, Jest or Vite setup
// reads, the markdownlint configs, .shellcheckrc and .editorconfig (shfmt reads it) are
// unanchored: each tool also reads a nested copy. So are the Python tool configs that ruff,
// mypy, pytest, pyright, pyrefly and ty read before a [tool.*] table in pyproject.toml, and
// setup.cfg and tox.ini, where mypy ([mypy]) and pytest ([tool:pytest], [pytest]) read settings.
export const PROTECTED_PATHS = [
  '/.github/', '/mise.toml', '/mise.lock', '/AGENTS.md', '/CLAUDE.md', '/.claude/', '/.codex/',
  '/mise.*.toml', '/.mise.toml', '/.mise.*.toml', '/mise.*.lock', '/.mise/', '/mise/',
  '/.config/mise.toml', '/.config/mise.*.toml', '/.config/mise/', '/mise-tasks/', '/.mise-tasks/',
  '/.tool-versions', '/.gitleaks.toml', '/.gitleaksignore', '/.gitignore',
  'biome.json*', 'tsconfig*.json', 'vitest.config.*', 'playwright.config.*',
  'eslint.config.*', '.eslintrc*', 'jest.config.*', 'vite.config.*',
  '.markdownlint*', '.markdownlint-cli2.*', '.shellcheckrc', '.editorconfig',
  'ruff.toml', 'pytest.ini', 'mypy.ini', '.ruff.toml', '.mypy.ini', 'pytest.toml', '.pytest.toml',
  '.pytest.ini', 'pyrightconfig.json', 'pyrefly.toml', 'ty.toml', 'setup.cfg', 'tox.ini', 'clippy.toml',
  'rustfmt.toml', 'deny.toml', 'rust-toolchain.toml',
];

// Exit codes follow scripts/check.sh: 0 ok, 1 failed, 2 incomplete (missing tool or bad usage),
// 3 precondition not met (for example the default-branch ci-ok run has not passed yet).
export const EXIT = { OK: 0, FAIL: 1, INCOMPLETE: 2, PRECONDITION: 3 };
