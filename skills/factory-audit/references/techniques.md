# Techniques

One entry per check of `scripts/lib/catalogue.mjs`, grouped and ordered as
the catalogue is. Each entry says what the check decides, what the catalogue
detects per language, what the check costs, and "When it pays": the evidence
in a repository that justifies adding it. Step 5 of `SKILL.md` matches
evidence to "When it pays". A tool that an entry does not name is not
detected.

For a `tool` check, a command that an entry names gives `in-workflow` on a
workflow `run:` or `uses:` line and `in-task` on a line of a local task
source. A dependency, file or config line alone gives `configured`. For a
`property` check, any detector gives `present`. A match says where a tool
is named, not that the invocation fails the build: step 2 of `SKILL.md`
confirms the wiring.

## Codebase shape

### strict-types

Decides whether the type checker runs in its strict mode. Detected:
TypeScript, `"strict": true` in a tsconfig file outside a comment, or an
`extends` that names `@tsconfig/strictest`. Python, `strict = true` in
`[tool.mypy]` or `[mypy]`, pyright `typeCheckingMode` `"strict"`, or
a ty or pyrefly config file or table. Cost: one setting, but an old codebase
shows many errors at first; each type suppression that the script counts is
one more to fix. When it pays: fix commits for null or undefined values, or
review findings about wrong or missing types.

### codemods

Decides whether the repository has tools that change code by its syntax tree.
Detected: an ast-grep config (`sgconfig.yml`) or package, jscodeshift,
ts-morph, LibCST, and comby files. Cost: a codemod is code; it needs tests on
sample input. When it pays: the same mechanical edit across many files in the
history, such as a renamed API, or a migration that review found incomplete.

## Static analysis

### typecheck

Decides whether a type checker runs. Detected: TypeScript, `tsc`,
`vue-tsc`, `tsgo`, `astro check`, `svelte-check`. Python, mypy,
pyright, basedpyright, `ty check`, pyrefly, and Trunk with mypy or pyright.
Rust, `cargo [+toolchain]` `check`, `build`, `clippy`, `test` or
`nextest`, because the compiler checks types. Cost: seconds to minutes per
run. When it pays: in every typed repository; wire it into CI first where no
workflow runs it.

### lint

Decides whether a linter runs. Detected: TypeScript, ESLint, Biome
(`check`, `lint`, `ci`), Oxlint. Python, `ruff check`, the Ruff hook
and action, flake8, pylint. Rust, `cargo clippy`. Shell, ShellCheck and its
action. Trunk, when `.trunk/trunk.yaml` enables the linter and `trunk
check` or the trunk-action runs. Cost: fast; a new rule on an old codebase
needs a fix pass or a baseline, and each lint suppression that the script
counts is a violation to fix. When it pays: review findings of a known bug
pattern, and shell scripts that CI runs.

### format

Decides whether a formatter checks the code. Detected: TypeScript, Prettier,
Biome (`format`, `check`, `ci`), dprint, oxfmt. Python, `ruff format`,
Black. Rust, `cargo fmt`, rustfmt. Shell, shfmt. Trunk, as for `lint`, and
`trunk fmt`. A run without a check flag matches too; confirm that it fails
the build. Cost: low, plus one large reformat commit at the start. When it pays: review comments about style, or
diffs where style edits hide the real change.

### custom-lint-rules

Decides whether the repository has lint rules of its own. Detected: local
ESLint rules (eslint-plugin-local, eslint-plugin-local-rules,
eslint-plugin-rulesdir, an `eslint-rules/` directory), ast-grep rules,
Semgrep rule files, Biome GritQL plugins (`.grit`), Clippy `disallowed-`
lists, Dylint, and a script under `scripts/` with "lint" in its name. Cost:
each rule is code to write and test; false alarms cost trust. When it pays: a
review-finding class that repeats, an incident whose pattern a parser can
see, or a hot file with many suppressions.

### import-boundaries

Decides whether imports across forbidden layers fail. Detected: TypeScript,
dependency-cruiser, madge, eslint-plugin-boundaries, and the ESLint or Nx
rules `no-restricted-imports`, `no-restricted-paths`,
`enforce-module-boundaries`. Python, import-linter (`lint-imports`), tach.
Cost: the layers must be written down; a first run lists the old violations.
When it pays: fix commits or review findings about an import in the wrong
direction or an import cycle.

### unused-code

Decides whether dead code and unused dependencies fail. Detected: TypeScript,
knip, ts-prune, ts-unused-exports, unimported. Python, vulture. Rust,
cargo-machete, cargo-udeps. Cost: false alarms for code reached by dynamic
import or by entry points the tool does not know; it needs an ignore list.
When it pays: large refactors in the history, or agents that leave old code
beside new code.

## Testing

### tests

Decides whether automated tests run. Detected: TypeScript, Vitest, Jest,
Mocha, AVA, `node [flags] --test`, `bun test`, `playwright test`.
Python, pytest, `python -m unittest`, tox, nox, `python` on a test file.
Rust, `cargo test`, `cargo nextest`. Shell, Bats, a run of a
`*.test.sh` script. Test files alone give `configured`. Cost: suite run
time on every change; flaky tests cost trust. When it pays: always. Tests that exist but do
not run in CI come first.

### e2e

Decides whether tests drive the product in a real browser. Detected:
Playwright (TypeScript and Python; `playwright install` only downloads browsers
and does not count) and Cypress. Cost: slow, needs a browser
and often a running service, and fails at random more often than unit tests.
When it pays: fix commits in UI or routing code that unit tests did not
catch.

### snapshot

Decides whether changes to rendered or serialized output show in the diff.
Detected: `__snapshots__/` directories and `.snap` files; syrupy,
pytest-snapshot, inline-snapshot; insta. Cost: low to add, but a large
snapshot gets approved without being read. When it pays: fix commits in
renderers, serializers or generated files.

### property-based

Decides whether tests check properties over generated input, including
generated orders of events. Detected: fast-check; Hypothesis; proptest,
quickcheck. Cost: a property takes more thought than an example, and runs
take longer. It is the first rung of the formal-methods ladder. When it pays:
fix commits for a bound or arithmetic rule (caps, limits, refunds,
balances), for edge-case input such as empty, very large or non-ASCII
values, or for a wrong order of events; and parsers and encoders.

### fuzz

Decides whether unusual or hostile input is fed to the code for a long time.
Detected: cargo-fuzz (`fuzz/Cargo.toml`, libfuzzer-sys), afl; Jazzer.js;
Atheris. Cost: long runs that do not fit the fast gate; usually a scheduled
job. When it pays: code that parses untrusted input, and crash or hang fixes
in the history.

### contract

Decides whether a change breaks the API that a client relies on. Detected:
Pact (JavaScript, Python and Rust packages), Schemathesis, Dredd. Cost: both
sides must agree on the contract and share it. When it pays: incidents or
reverts where a service change broke a client.

### mutation

Decides whether the tests notice a deliberate fault in the code. Detected:
Stryker; mutmut, cosmic-ray; cargo-mutants. Cost: one test run per mutant, so
it is slow; usually limited to changed files or a scheduled job. When it
pays: bugs that reach the default branch in code with high coverage, or a
test-audit that finds tests which assert little.

### coverage-threshold

Decides whether a fall in test coverage fails the build. Detected: Vitest or
Jest `thresholds` and `coverageThreshold`, `fail_under` in coverage
config, `--cov-fail-under`, `--fail-under` after `coverage report` or
`cargo llvm-cov` (not after pylint or interrogate). Cost: a number to maintain; it
counts lines run, not assertions. When it pays: fix commits in files that no
test covers.

## Formal methods

Route by the class of the bug, and start at the cheapest rung that can catch
it. The ladder and the repro rule below follow a post by Addy Osmani
(2026-12-15, https://x.com/addyosmani/status/2132737146096353512).

- A rule that must hold for every input, such as a cap, a limit, a refund
  that never exceeds its charge, or a balance that never goes below zero:
  `property-based` first. Add `proofs` when one such bug costs much.
- A bug that depends on the order of events, such as a cancel, restart,
  retry, pause or timeout between a step and its save, or two writers in a
  sync: a property test over generated event orders first. Add
  `model-checking` when the history shows such bugs again.

When the first rung is absent, recommend it before the second. Agents now
write the models and proofs, so learning the language is no longer the cost.
The cost that stays is keeping the model in step with the code, and reading
its rules.

A model checks a model of the code, not the code, so it can be wrong. The
"First step" of every recommendation of this group, and of `property-based`
when the ladder brings it, is the repro rule:

1. State each invariant in plain English, such as "a finished run always
   counts".
2. Reproduce each counterexample of the tool in the real code, as a failing
   test.
3. Fix the code only then.

A model or proof file with no line that runs a checker the catalogue knows
reads `configured`. Confirm by reading the workflow and task files. A model
that nothing runs drifts from the code: wiring it into CI comes before a new
one.

Skip formal methods for simple CRUD or UI code: a test or a type catches its
bugs at a lower cost. For a UI flow, a statechart drawn from the user's view
(the screens, and the events between them) is a review aid next to a
state-machine model. It is not a check.

The catalogue detects these files and commands. A run gives `in-task` or
`in-workflow`; a file alone gives `configured`.

- `model-checking`: TLA+ (`.tla`; TLC as `tlc`, `tlc2.TLC` or java with
  `tla2tools.jar`; Apalache `check` or `simulate`), Quint (`.qnt`; `quint
  verify`, `run` or `test`), Alloy (`.als`), P (a `.pproj` file with a `.p`
  file in its directory or below; `p check`), Kani for Rust (a
  `metadata.kani` table or `cfg(kani)` in Cargo.toml; `cargo kani`, `kani`
  on a `.rs` file, the Kani action), and CBMC (`cbmc` as a command).
- `proofs`: Lean (`lakefile`, `.lean`; `lake build`, `exe` or `test`, the
  lean-action, `lean` on a file), Rocq or Coq (`_RocqProject`,
  `_CoqProject`; `rocq compile`, `coqc`), Dafny (`.dfy`; `dafny verify`,
  `build` or `test`), Isabelle (a `ROOT` file with a `.thy` file in its
  directory or below; `isabelle build`), and Verus for Rust (the `vstd`
  crate; `cargo verus`, `verus` on a `.rs` file).

A `.p` file, a `ROOT` file and a `.thy` file alone count for nothing: the
names are too common.

### model-checking

Decides whether a model of a design, or bounded code, is checked in every
reachable order of events. Detected: TLA+, Quint, Alloy and P models, Kani
and CBMC; the list above names the files and commands. Cost: an agent writes
the model; keeping it in step with the code and reading its rules stay. When
it pays: fix commits or incidents about cancel, restart, retry, pause,
timeout, stale or lost saves, races or sync. Not for simple CRUD or UI code.

### proofs

Decides whether a machine proves a claim about the code for every input.
Detected: Lean, Rocq (Coq), Dafny, Isabelle and Verus; the list above names
the files and commands. Cost: an agent writes the proof; keeping it in step
with the code and reading its statements stay. When it pays: a costly bug in
a bound or arithmetic rule, such as a cap, limit, refund or balance. Not for
simple CRUD or UI code.

### smt

Decides whether a solver checks constraints that have too many cases to list
by hand. Detected: z3-solver (npm and PyPI), the z3 crate, pysmt, cvc5.
Kani, CBMC and Verus call a solver themselves; they count under
`model-checking` and `proofs`. Cost: encoding the problem, and solver run
times that are hard to predict. When it pays: permission policies,
configuration rules or schedules with fix commits for a missed case.

### contracts

Decides whether pre- and postconditions are checked when the code runs.
Detected: Python, icontract, deal. Rust, contracts, prusti-contracts. Cost:
conditions to write, and some run time. When it pays: functions with fix
commits for invalid input or a broken invariant.

## Runtime

### runtime-validation

Decides whether data from outside the program is checked against a schema.
Detected: TypeScript, zod, valibot, arktype, io-ts, TypeBox, ajv, yup,
superstruct, effect. Python, pydantic, msgspec, beartype, typeguard, attrs,
marshmallow. Cost: schemas to keep in step with the types. When it pays: fix
commits for bad data from an API, a config file, the environment or model
output.

### simulation

Decides whether concurrency and network faults are replayed with a fixed
seed. Detected: Rust, turmoil, madsim, shuttle, loom, the Antithesis SDK.
TypeScript, the Antithesis SDK. Cost: time, randomness and I/O must pass
through a seam, which is a large change. When it pays: concurrency bugs that
are hard to reproduce, and flaky tests tied to timing.

### record-replay

Decides whether tests run without live network services. Detected:
TypeScript, nock, msw, Polly.JS. Python, vcrpy, pytest-recording, responses,
respx. Rust, wiremock, rvcr. Cost: recordings and mocks go stale when the
remote API changes. When it pays: tests that call live services and fail for
reasons outside the change.

### observability

Decides whether production faults reach someone before a user reports them.
Detected: Sentry, OpenTelemetry and Datadog SDKs, pino, structlog, and the
Rust tracing crate. Cost: SDK setup, data volume, and someone who reads the
alerts. When it pays: a service in production, and incidents that users
found first.

### feature-flags

Decides whether a risky change can be turned off without a deployment.
Detected: LaunchDarkly, GrowthBook, Unleash, Flagsmith, OpenFeature and
PostHog SDKs, and the `flags` npm package. Cost: every flag is a branch to
test and later remove. When it pays: reverts after a deployment.

## Feedback loop

### ci

Decides whether a shared machine runs checks on every change. Detected:
GitHub Actions workflows, each with the events of its `on:` key. GitLab
CI, CircleCI, Buildkite, Azure Pipelines, Jenkins, Travis CI and Bitbucket
Pipelines files are detected but not read. Step 2 of `SKILL.md` decides
whether a workflow runs on pull requests; step 3 reads whether GitHub
requires its checks before a merge. Cost: runner time. When it pays: always; without
CI, no other check binds a change.

### gate-command

Decides whether one local command runs the checks that CI runs. Commands:
`npm`, `pnpm`, `yarn`, `bun` or `turbo` `[run] check`, `ci`,
`verify` or `validate`; `mise`, `make` or `just` `check` or
`ci`; `scripts/check.sh`. Config: such a package.json script, mise task,
Make target or just recipe, or the `scripts/check.sh` file. Cost: one
file. When it pays: CI failures on changes that passed locally, or agents that
run a different set of commands each time.

### lockfile

Decides whether dependency versions are fixed. Detected: package-lock.json,
pnpm-lock.yaml, yarn.lock, bun.lock, bun.lockb; uv.lock, poetry.lock,
pdm.lock, Pipfile.lock, and a requirements*.txt file with `--hash=` lines
(hash-pinned, for `pip install --require-hashes`); Cargo.lock. Cost: lockfile churn in diffs. When it
pays: always for applications, and after a fix or revert caused by a new
dependency release.

### pinned-toolchain

Decides whether the language version is pinned. Detected: .nvmrc,
.node-version, a `volta` key in package.json; .python-version;
rust-toolchain, rust-toolchain.toml; a node, python or rust entry under
`[tools]` of mise.toml or in .tool-versions. A range (`engines`,
`requires-python`) and `packageManager` do not pin. Cost: one file; upgrades become explicit
changes. When it pays: failures that appear only on one machine or only in CI.

### pinned-actions

Decides whether every third-party `uses:` in the workflow and local action
files names a 40-hex commit SHA (a docker reference needs a digest). Not
applicable when there is nothing to pin. The evidence lists up to ten
unpinned lines. With a workflow file that was not read, it is `unknown`
unless an unpinned line is visible. Cost: updates need a tool
that bumps the SHAs, such as Dependabot or Renovate. When it pays: always for
workflows that hold secrets or write access.

### dev-environment

Decides whether a new machine or sandbox gets the same environment. Detected:
`.devcontainer/`, a root Dockerfile, flake.nix, devbox.json. Cost: an image
to maintain, and a slower first start. When it pays: agents in fresh
sandboxes, setup steps written only in prose, and bugs seen on one machine.

### pre-commit

Decides whether cheap checks run before a commit. Detected:
.pre-commit-config.yaml, lefthook, `.husky/`, a `prepare` script that
names husky or lefthook, simple-git-hooks, Trunk git-hook actions. Cost: slower commits; a hook can
be skipped, so CI must still run the checks. When it pays: CI failures on
format or lint that a local hook would have caught.

### check-integrity

Decides whether a change can edit the check that judges it without a second
party. Detected: CODEOWNERS entries with an owner, and Claude Code
`permissions.deny` rules that stop an edit (Edit or Read). The evidence
counts the guarded workflow files, tests and gate config. CODEOWNERS binds
only when a branch rule requires code-owner review (not read); a deny rule
binds Claude Code's own tools only. Cost: an owner reviews each change. When it pays: fix commits that also weakened a test or
workflow, or review findings about edited tests.

### evals

Decides whether changes to prompts, models or agents are measured. Detected:
an `evals/` or `docs/evals/` directory, a promptfoo config; promptfoo, braintrust, evalite,
langsmith (npm); inspect-ai, deepeval, braintrust, langsmith (PyPI). Cost:
cases and graders to build and validate, and model calls that cost money.
When it pays: a repository that ships prompts, agents or skills, and changes
them without a measurement.

## Agent judgment

Rules and skills are for what no tool above can decide. A review finding that
repeats should become a lint rule or a test, not another sentence of prose. A
rule or skill needs an eval to show that it helps.

### agent-rules

Decides whether agents get the repository's conventions in writing. Detected:
AGENTS.md, AGENTS.override.md or CLAUDE.md at any depth, `.claude/rules/`,
`.cursor/rules/`, .cursorrules, .github/copilot-instructions.md,
`.github/instructions/`. The evidence shows the line count of each,
for up to ten files, the files nearest the root first.
Cost: an agent reads this text on every task, and a long file buries its
rules. When it pays: conventions that no tool can check.

### agent-hooks

Decides whether a script checks agent actions as they happen. Detected: a
`hooks` object with a non-empty array in .claude/settings.json and no
`"disableAllHooks": true`, and .codex/hooks.json.
Cost: a hook runs on every matching tool call; a slow or wrong hook blocks
work. When it pays: a rule that agents break again and again, and that a
script can decide at the moment of the tool call.

### agent-skills

Decides whether repeated agent tasks follow written steps. Detected:
`.claude/skills/*/SKILL.md`, `.claude/commands/*.md`, `.agents/skills/`,
`skills/*/SKILL.md`, and a SKILL.md one directory below the root. Cost: prose to maintain, and
descriptions that use context. When it pays: a task with several steps that
agents repeat and do differently each time.

### agent-verify

Decides whether an agent can run the app to a given state and see its change
work. Detected: a skill or command with "verify" in its name under
`.claude/skills/`, `.claude/commands/` or `.agents/skills/`.
Cost: seams that follow the app (seeded randomness, a steppable clock, a
headless mode), and proof that fits the domain: video or screenshots and a
trace for UI, golden input/output fixtures for a pipeline or compiler, a
telemetry query for a service. When it pays: fix commits for bugs found by
hand, and UI regressions.

### review-guide

Decides whether reviewers get the defect classes this repository has had
before. Detected: docs/review.md, REVIEW.md, docs/REVIEW.md,
.github/claude/review-prompt.md. Cost: reviewers read it on every review.
When it pays: review findings that repeat. For docs/review.md, REVIEW.md or
docs/REVIEW.md, the history block counts the `(class: <slug>)` tags per
class.
