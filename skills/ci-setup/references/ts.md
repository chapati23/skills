# TypeScript playbook

Purpose: the toolchain, mise tasks and detection rules for the `typescript` shape.

Versions below are the state on 2026-11-25; `versions.mjs` resolves the real ones at run time.

## Detection

- Shape `typescript`: a `package.json` or `tsconfig.json`, or `*.ts` or `*.tsx` files. Shell or Markdown files do not change the shape.
- This version needs a root `package.json`. Without one, discover reports `unsupported` (exit 3) and asks the user to add one, for example with `pnpm init`.
- Package manager: pnpm for a new repo. An existing repo keeps its manager. Precedence: `packageManager`, then `devEngines.packageManager`, then the lockfile. This version renders CI for pnpm and npm only; any other manager (yarn, bun) is `unsupported` (exit 3).
- Node version: discover reads `.nvmrc`, `.node-version`, `node` in `mise.toml`, `nodejs` in `.tool-versions`, then `engines.node`. It accepts only a plain version (`22`, `v22.11`, `22.11.0`). A range such as `>=18` is ignored. With no plain version, `facts.node_version` is null and render uses its default and records the default decision.
- e2e: `facts.e2e` is `playwright` only when a root `playwright.config.*` exists. A `@playwright/test` dependency alone is not enough.
- Discover records `lint`, `tests`, `e2e`, `ui`, `frameworks` and `node_version` in `discovery.facts`.

## Toolchain

| Layer | Default | Notes |
|---|---|---|
| Setup | `jdx/mise-action` installs Node and pnpm from `mise.toml` | Never `corepack enable`: Node 25 and later do not ship it |
| Install | `pnpm install --frozen-lockfile` (npm: `npm ci`) | Task `install` |
| Format and lint | Biome, pinned exactly; `biome ci --error-on-warnings .` | Task `lint`. Settled decision Q14: Biome for both, no ESLint, no oxlint in v1 |
| Framework rules | Biome linter domains (`next`, `react`, `test`, `playwright`) from dependencies | `next lint` no longer exists in Next.js 16 |
| Typecheck | `tsc --noEmit` | Task `typecheck` |
| Unit | Vitest, `projects` entry `unit` | Task `test` |
| Integration | Vitest `projects` entry `integration` | Task `test-integration` |
| Test baseline | `node .github/ci/test-baseline.mjs reports/` | Task `test-baseline`; reads `reports/junit-unit.xml` and `reports/junit-integration.xml` |
| Build | the repo's `build` script | Task `build` |
| Audit | `pnpm audit --prod --audit-level high` | Task `audit`; runs when the `deps` flag is true and nightly |
| e2e | Playwright, only with a root `playwright.config.*` | Task `e2e`; installs only the browsers the tests use |

Every Node tool in a mise task runs through the exec prefix of the detected manager: `pnpm exec` for pnpm, `npm exec --no --` for npm. `--no` stops npm from downloading a tool that the repo does not install.

Dev dependencies: when `package.json` lacks a tool that the tasks call (`@biomejs/biome`, `typescript`, `vitest`, or `jest-junit` for Jest), the render report lists it under `dev_dependencies` with the version from `versions.json`. references/generate.md adds each one as an exact devDependency before the frozen install runs. For a dormant stack (an empty repo with a Declared stack and no `package.json`) the list is empty and the report has `dormant_stack: true`: nothing creates `package.json` until the user does, so the Classifier keeps the stack jobs off. `dormant_dev_tools` lists the tools, with their versions, that the user adds with `package.json`.

Cache: CI caches `~/.local/share/mise` plus the store of the package manager: `~/.local/share/pnpm/store` keyed by `pnpm-lock.yaml` for pnpm, `~/.npm` keyed by `package-lock.json` for npm. Both keys also hash `mise.toml` and `mise.lock`.

## Test baseline

- `.github/ci/test-baseline.json` starts with `min_tests: 0`, `max_skipped: 0` and `reports_expected: false`.
- Phase 6 runs `mise run test` and `mise run test-integration` first, then `node .github/ci/test-baseline.mjs reports --seed`, then `git add` of the setup files, then the Gate. The seeded baseline has `min_tests: 0` and `max_skipped: 0`, so a repo with a skipped test, or with any executed test, would fail a Gate that runs before the seed: `test-baseline` fails while `min_tests` is 0 and at least one test executed. `--seed` sets `min_tests` and `max_skipped` from the current counts. It sets `reports_expected: true` when at least one report exists.
- Later, `--update` only raises `min_tests`. It never changes `max_skipped` or `reports_expected`.
- The check fails on zero report files only when `reports_expected` is true.
- The check counts only `junit-unit.xml` and `junit-integration.xml`, the reports that the test tasks write. Another file in `reports/` does not count. The check fails when git tracks one of these two files: a committed report could raise the count and hide deleted tests. Another tracked file under `reports/` does not fail it.

## Kept tools

- An existing Jest setup stays. Do not migrate it as part of CI setup. The test tasks pass `--reporters=default --reporters=jest-junit` and write `reports/junit-unit.xml` and `reports/junit-integration.xml`. The integration task uses `--testPathPattern` for Jest 29 and older and `--testPathPatterns` for Jest 30. When the Jest version is unreadable, render uses the Jest 30 flag and adds a `needs_review` decision with key `jest_version`. No pipeline case covers Jest in this version.
- An existing `vitest.config.*` stays. The Vitest tasks pass `--reporter=default --reporter=github-actions --reporter=junit` with `--outputFile.junit=...` themselves (a CLI `--reporter` replaces the config's list), so the retained config needs no reporter. The unit and integration tasks pass `--passWithNoTests`: `test-baseline` is what catches deleted tests, and phase 6 seeds it with `--seed --require-reports` when the repo has unit or integration test files. That flag fails the seed when the reports hold zero executed tests, so test files that no `include` pattern matches cannot hide behind `--passWithNoTests`. The seeded `vitest.config.ts` matches `*.test.*` only, because Playwright's default spec files are named `*.spec.ts` (`tests/example.spec.ts`) and Vitest must not run them. This path is unproven on a live repo.
- The seeded `vitest.config.ts` excludes `**/.claude/**` and `**/.git/**`, because Vitest does not read `.gitignore`.
- An existing ESLint config stays when the repo already uses it. Its files are protected paths (see below).

## e2e rules

- Own job, gated by the `e2e` Change flag, skipped on draft PRs, full on main and nightly.
- e2e is proven only for Playwright. Any other e2e tool (for example Cypress) or no tool puts `e2e` in `jobs.forced_off_flags` and the `e2e` job in `jobs.unproven`. The Classifier's `requires` rule (`playwright.config.*`) keeps the flag false at run time. A pull request that removes the last `playwright.config.*` turns `e2e` off, because `requires_base` lists only `code` and `deps`. A pull request that removes `package.json` or the lockfile keeps `code` or `deps` on, because the base has the file (references/general.md, "Change flags and the Classifier").
- Never run Playwright on `ubuntu-slim`.
- Upload the report with `retention-days: 3`. On public repos never upload traces or videos of authenticated sessions.
- Target: Playwright `webServer` against a local build. Preview deployments are out of v1.

## Supply chain

- pnpm: `minimumReleaseAge`, `trustPolicy: no-downgrade` and `trustLockfile: false` in `pnpm-workspace.yaml` are recommended, but this version does not write `pnpm-workspace.yaml`. The settings are deferred; nothing sets them. pnpm 11 and later ignore non-auth keys in `.npmrc`.
- Dependabot `npm` entry with `cooldown: {default-days: 14}`, the 14-day rule of `versions.mjs`. A dormant stack gets no `npm` entry and the `needs_review` decision `dependabot_dormant`, because each Dependabot run of an `npm` entry without a `package.json` is expected to fail as the `uv` entry did live (`python.md`, "Supply chain"). A repo with a Renovate config gets no `.github/dependabot.yml`; render adds a `needs_review` decision with key `dependabot`.
- Dependency manifests and lockfiles are not protected paths. The audit task and the cooldown cover them.

## Protected tool configs

`biome.json*`, `tsconfig*.json`, `vitest.config.*`, `playwright.config.*`, `eslint.config.*`, `.eslintrc*`, `jest.config.*`, `vite.config.*` and the markdownlint configs are in CODEOWNERS (owner decision C2, 2026-11-25; the full list is in `security.md`). An agent cannot weaken a lint, type or test rule without the owner's review on a public repo.

## Canary cases

`a` clean, `b` lint error (a `debugger` statement and bad formatting), `d` failing test, `e` docs-only, `f` workflow touch (owner session). Case `d` runs with Vitest or Jest (`canary.mjs start --tests vitest|jest`, or `facts.tests`; Vitest when discover found no runner, because render seeds Vitest). The seeded Vitest `unit` project must include `src/**/*.test.ts` for case `d`.
