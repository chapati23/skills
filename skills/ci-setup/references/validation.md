# Validation

Purpose: what the local checks and the Canary PR prove, what they do not prove, and the manual checklist for the stages this version does not run.

## Stages this version runs

| Stage | How | Proves |
|---|---|---|
| 1 Static lint | `mise run lint-workflows` | actionlint, `zizmor --offline` and `gh actions-lock --verify` pass on the generated workflows |
| 2 Generator invariants | `render.mjs render` (exit 1 on a violation) | `ci-ok` shape and `needs`, the `edited` type and its title-or-body-edit guards, no `pull_request_target`, `permissions: {}`, timeouts, `persist-credentials: false`, pinning, triggers, cache-save rules (also the uv cache prune of a Python repo), runner labels, Python tools through `uv run --locked`, every cargo command with `--locked` and one package and feature selection, clippy with `-D warnings`, the nextest report flags, one Rust toolchain source |
| 3 Classifier fixtures | `node .github/ci/classify.mjs --test` | The fixture rows of `.github/ci/classify.fixtures.json` pass, including fail-open, drift warning and `--protected` rows |
| 4 Cargo check | `node <skill>/scripts/rust-cargo-check.mjs --discovery <state>/discovery.json` | In a Rust repo, `cargo metadata --no-deps` lists the same members as discover, and per member the same doc-testable lib, edition and `rust-version`, no `tests/*.rs` file without a test target where discover says `autotests`, and the same floor (references/rust.md, "Cargo check"). Other stacks: nothing compared |
| 5 Baseline Gate | `mise run check` | The repo passes its own Gate before any remote write |
| 6 Settings | `settings.mjs apply`, then `readback` | Every available setting reads back with its desired value; the ruleset exists, disabled. `pending` rows (open Agent account invitation; CODEOWNERS errors 404 before the merge; CodeQL default setup while GitHub reports `not-configured`) count as matching and are read again in stage 15 |
| 7 Setup PR run | `gh run list --branch ci-setup/setup --json databaseId,conclusion,event,workflowName,headSha` | Every run concludes `success`; one job of the newest `ci.yml` run that is not a title-or-body-edit run (its `ci-ok` job is named `no CI run (title or body edit)`; a body edit of the Setup PR adds one) logs "Using locked action versions from the workflow's lockfile". `nightly.yml` cannot run from the Setup PR branch (it has only `schedule` and `workflow_dispatch`), so stage 11 proves it |
| 8, 9 Canary PR | `canary.mjs start`, `wait`, `assert` per case; `start` and `assert` with `--render-report`, every command with `--state <state>/canary.json` | CI turns red on planted faults and skips what it should |
| 11 Activation | `settings.mjs activate --repo <o/r> --sha <sha>` | The `ci-ok` job of the newest `push` run of `ci.yml` on the merge commit passed; the active rules include `ci-ok` and code-owner review |
| 11 Nightly proof | `gh workflow run nightly.yml --ref <default>` (it prints the run URL when GitHub returns it), then `gh run list --workflow nightly.yml --branch <default> --event workflow_dispatch --limit 1 --json databaseId,headSha,status,createdAt` until the newest run is newer than the dispatch and its `headSha` is the default-branch head; `gh run view <id> --json status,conclusion,headSha` every 30 seconds until `status` is `completed` (at most 30 minutes); then `gh run view <id> --log` | The dispatched nightly run concludes `success`; in lockfile mode one job logs the lockfile line |
| 13 Blocking test | second Canary PR from the default branch, then `gh pr view <n> --json mergeStateStatus` | A failing PR shows `BLOCKED` |
| 15 Read-back | `settings.mjs readback --plan <state>/plan.json` | CODEOWNERS errors `[]`, Agent account permission `write`, no open invitations, no Agent account SSH keys. A row still `pending` is reported unproven |
| 17 Cleanup | `canary.mjs cleanup --all --repo <o/r>` or `--canary <n>` | Canary PRs closed, branches and merge-ref caches deleted. `--all` touches only PRs and branches whose head the state file records; the probe branch `ci-setup/agent-probe` only when the state records it |

## Who opens the Canary PR

`canary.mjs` opens the Canary PR itself with `gh pr create`, not through the `ship-pr` skill. Reason: the Canary PR is a throwaway PR that fails on purpose, and `ship-pr` would review it and babysit it to READY. This is an exception to the rule that every PR goes through `ship-pr`; the owner confirms it with answer A at the SKILL.md phase 3 confirmation.

## Canary cases

| Case | Change | Public layout expectation | Private layout expectation |
|---|---|---|---|
| `a` clean | a valid source file | every job `pass` (skippable jobs may skip) | `check`, `ci-ok` `pass` |
| `b` lint error | Biome error (typescript), ruff error (python), clippy and rustfmt error in an integration test file (rust) or shellcheck error (docs-repo) | `lint`, `ci-ok` `fail` | `check`, `ci-ok` `fail` |
| `d` failing test | a Vitest or Jest test (typescript), a pytest test (python) or an integration test that returns `Err` (rust; the `unit` step passes and the `integration` step fails) | `test`, `ci-ok` `fail` | `check`, `ci-ok` `fail` |
| `e` docs-only | one Markdown file | `test`, `e2e`, `workflows` `skipping`; `ci-ok` `pass` | `e2e` `skipping`; `check`, `ci-ok` `pass` |
| `f` workflow touch | a comment in `ci.yml` (typescript, python and rust; owner session) | every job runs and passes | every step and `e2e` run |

- The first `start` of a canary needs `--render-report`. The checks come from `jobs.forced_off_flags` and `jobs.unproven`: a job whose flag is forced off, or that is unproven, skips in every case. For example, `e2e` is forced off unless discover found a root `playwright.config.*`.
- Not run: cases `b`, `d` and `f` do not run while `code` is forced off (for example an empty repo with a Declared stack). Case `d` also does not run without a Vitest, Jest, pytest or nextest runner. In a Rust repo, cases `a`, `b` and `d` do not run when no package builds `tests/*.rs` (`rust.md`, "Canary cases"). `start` and `assert` then exit 0 with `not_run: true` and the reason, and push nothing. Report such a case as "not run (unproven)", never as passed.
- Each commit reverts the previous fault. `wait` must exit 0 before the next `start`, because a new push cancels the running PR run.
- `wait` exit codes: 0 every run of the case head finished; 3 a run still runs, or no run has started yet and 600 seconds have not passed since the first wait (call it again); 1 with `no_run` when no `pull_request` run started (a merge conflict, a moved head, or no run within 600 seconds of the first wait, whatever `--timeout` each call has). After exit 1, do not call `wait` again: run `cleanup --all` and report the case.
- `assert` compares `gh pr checks` buckets, `gh run list` conclusions and the step conclusions of `gh run view` with the case. A `startup_failure` run fails the case. `wait` and `assert` ignore a title-or-body-edit run of the Canary PR; where its skipped check replaces a job's result in `gh pr checks`, `assert` takes the job's conclusion from the case run. Cases `b` and `d` also check named steps: in the public layout the planted step fails (and, in TypeScript, Python and Rust, the `install` step passes; in Rust case `d`, the `unit` step passes too); in the private layout `check:base` passes and `check:stack` fails, which is a weaker proof. Case `f` checks that its named steps pass. `lib/canary-cases.mjs` (`CASES`) holds the step names.
- Cases `c` and `g` to `m` (type error, lockfile edit, LLM network block, drift warning, Declared-stack skip, integration test, audit, test weakening) run offline in this version, as Classifier fixtures and generator invariants. Report them as "not run live".

## What the Canary PR does not prove

- The fork path of the trusted-author rule: the Canary PR comes from a branch inside the repo.
- The `edited` event (see "Base changes and title or body edits"). The tests prove only what the rendered `ci.yml` asks GitHub to do. These stay unproven until a live run: that a base change starts a run whose `GITHUB_SHA` is the merge commit with the new base; that a title or body edit cancels no running run and adds no `ci-ok` check run to the head commit; that a run with `name:` set by an expression reports its check run under the evaluated name; and when the new run's `ci-ok` appears on the head SHA after a base change. Until it appears, the old `ci-ok` result is the newest on that SHA, because a base change keeps the head SHA. If the old run passed, the PR can merge on the old result during that time (`general.md`, "Title and body edits", says to wait or to push). A base change also puts two `ci-ok` results on one SHA, so it is correct only if the ruleset evaluates the newest one: see the next item. GitHub starts no `pull_request` run while the PR has a merge conflict with its new base, so the old `ci-ok` result stays; the conflict blocks the merge anyway.
- Which of two `ci-ok` runs on one SHA a ruleset evaluates. A base change always makes two such runs. Before the `edited` type, only `reopened`, `ready_for_review` and a re-run did.
- Anything about the Agent account: the skill runs as the owner.

## Base changes and title or body edits

GitHub sends a change of a PR's base branch as a `pull_request` event of type `edited`, the same type as a title or body edit. A workflow cannot filter on the changed field: the field is in `github.event.changes`, and `changes.base` (`ref.from`, `sha.from`) exists only on a base change. `general.md` ("Title and body edits") gives the design.

What the tests prove by construction:

- `scripts/lib/render-workflows.test.mjs` ("edited events") evaluates the rendered expressions with `tests/gh-expression.mjs` against sample payloads, in both layouts and both shapes. A base change, `opened` and `synchronize` use the PR's group, cancel the older run, run the flags job and the evaluate step, and give one job the name `ci-ok`. A title edit and a body edit use the run's own group, cancel nothing, skip the flags job and the evaluate step, and give no job the name `ci-ok`. Every other job needs the flags job and has no status function, so it skips with it.
- The generator invariants refuse a `ci.yml` without the `edited` type, with another concurrency group or `cancel-in-progress`, with another `ci-ok` name, or without the exact guard on the flags job and on the evaluate step.

GitHub documentation that the design relies on (read 2026-12-14):

- Events that trigger workflows, `pull_request` (https://docs.github.com/en/actions/reference/workflows-and-actions/events-that-trigger-workflows#pull_request): `edited` is an activity type, and a workflow runs only for `opened`, `synchronize` and `reopened` by default. `GITHUB_SHA` is the last merge commit of the PR merge branch. "Workflows will not run on `pull_request` activity if the pull request has a merge conflict."
- The `pull_request` `edited` payload, as the octokit/webhooks schema gives it (https://github.com/octokit/webhooks/blob/main/payload-schemas/api.github.com/pull_request/edited.schema.json), because the GitHub webhook reference page was too long to read in full: `changes.title.from`, `changes.body.from`, and `changes.base.ref.from` with `changes.base.sha.from`.
- Control jobs with conditions (https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-jobs-with-conditions): "A job that is skipped will report its status as "Success". It will not prevent a pull request from merging, even if it is a required check." So `ci-ok` must not skip on an edit.
- Contexts reference, context availability (https://docs.github.com/en/actions/reference/workflows-and-actions/contexts#context-availability): `jobs.<job_id>.name` and the workflow-level `concurrency` can read the `github` context.
- Control workflow concurrency (https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/control-workflow-concurrency): a group has at most one running run, and `cancel-in-progress` can be an expression.
- actions/runner issue 1215 (https://github.com/actions/runner/issues/1215), not GitHub documentation: GitHub does not evaluate the `name:` expression of a skipped job. So `ci-ok` runs, under the evaluated name, and does not skip.

## Live proof

State on 2026-11-26, from three runs on public repos on GitHub Free: a TypeScript repo (phases 1 to 11), a repo built as `docs-repo` from a Declared stack of `docs` over code (phases 1 to 11), and a README-only repo with a Declared stack of `docs` (phases 1 to 11; its blocking test used a manual commit, because canary case `b` reports "not run" there). Those runs predate the expression name of `ci-ok`: until a new live run, matching the required check by its evaluated name is unproven on every event, activation included.

Proven:

- The Setup PR run passes under `sha_pinning_required`, the `selected` actions allowlist and the workflow lockfile. Its jobs log the lockfile line.
- `mise.lock` with its `.mise/locks/` sidecars installs in CI. The `ubuntu-slim` job `classify` has `jq` and `git`.
- A `pull_request` run starts on a Canary PR whose base is `ci-setup/setup`.
- Activation: the ruleset requires `ci-ok` (integration 15368) and code-owner review at 0 approvals. A failing PR shows `BLOCKED`. A PR that touches no protected path merges without a review.
- The owner's own PR that touches protected paths (`.github/`, `mise.toml`, `AGENTS.md`) is not blocked: `mergeStateStatus` is `CLEAN`, no review is required, and a normal merge without the admin bypass succeeds. A Dependabot PR on the same paths shows `BLOCKED` until the code owner approves it. So the code-owner rule protects against other authors only; sessions that push as the owner pass it, which is why the Agent account exists.
- A fork PR from a first-time contributor: GitHub holds the run (`action_required`), and the PR shows no check. After the owner approves the run, `classify` and `lint` pass and `ci-ok` fails at the step "Require a trusted author for fork PRs". `author_association` is `FIRST_TIME_CONTRIBUTOR`.
- A fork PR whose fork is deleted: GitHub closes the PR at once and refuses to reopen it, so no further run starts. `ci-ok` never sees a PR without a head repository.
- CodeQL default setup: GitHub answers 202 for a README-only repo (state `configured`, no languages; still so after the Setup PR merged) and configures a repo with code at once. No 422 was seen.
- `GET .../codeowners/errors` before the merge: the row is `pending`. After the merge it matches.
- The nightly workflow passes after the merge (TypeScript run).
- Dependabot opens an action bump that changes `ci.yml` and `actions.lock` together, and its run passes.
- On the runner (git 2.56.1) the `secrets` task runs with its `git log` probe and `--remerge-diff`. `lint-shell` passes a clean script and fails a badly formatted one.

Still unproven:

- The `private-compact` layout (a private repo on GitHub Free).
- The `python` shape: the pipeline tests render it in both layouts, and its tasks ran locally on a fixture repo, but no live run has proven it.
- The `rust` shape: the pipeline tests render it in both layouts, and its tasks and canary case files ran locally on macOS arm64 with a real toolchain, but no live run has proven it. `rust.md` ("Limits") lists what is unproven, for example the runner's `CARGO_HOME` and cache hits.
- A repo with no commits: the bootstrap commit, and CodeQL default setup after it.
- The Agent account: the invitation, the token without the `workflow` scope and the push probes (manual checklist, items 1 to 3).
- The admin bypass of the ruleset: no case needed it.
- The items under "What the Canary PR does not prove", except the fork path above.

## Manual checklist

Print each item with its exact command. Mark each one "unproven" until the user reports the result.

1. Agent account: create it with its own email and 2FA. Accept the collaborator invitation as the Agent account. See `agents.md`.
2. Classic PAT for the Agent account: scopes `repo` and `read:org`, no `workflow`, an expiry date. Check with `gh api -i user` as the Agent account: the `X-OAuth-Scopes` header lacks `workflow`.
3. Stage 14 push probes, as the Agent account, on a branch `ci-setup/agent-probe`: push a new workflow file with unique contents (GitHub must refuse it); push a composite action file; push a changed `.github/workflows/actions.lock` alone. Record each result. If the `actions.lock` push is accepted, CODEOWNERS and `gh actions-lock --verify` guard the file. On public repos after activation, also open a PR that touches `.github/` (expect `reviewDecision: REVIEW_REQUIRED` and `mergeStateStatus: BLOCKED`) and one that touches only `src/` (no review needed). Delete the probe branch afterwards.
4. Stage 12 cache test, after the merge: `gh cache list --ref refs/heads/<default> -L 100 --json key,sizeInBytes,lastAccessedAt`. The next PR run restores the cache (`cache-hit` true), and no PR-scoped cache is saved.
5. Stage 10 third-party allowlist: a third-party action runs under `allowed_actions: selected`. The Setup PR run covers `jdx/mise-action`. A private repo allows all actions (`allowed_actions: all` with `sha_pinning_required: true`), so this check applies to public repos only.
6. Provider spend caps: when CI ever uses a model key, create a dedicated key with a hard spend limit. The skill cannot set it.
7. "Require lockfile" policy (public repos, UI only): Settings, Actions, Policies, New policy, Require lockfile, all workflows, Active. Do it after the `workflows` job passed on the default branch.
8. Stage 16 baseline metrics: `gh api repos/<o/r>/actions/runs/<id>/jobs`; queue time is `started_at - created_at`, run time is `completed_at - started_at`. Take one cold and one warm run.
9. Scheduled workflows on public repos stop after 60 days without repository activity. Re-enable with `gh workflow enable nightly.yml`.

## Pass and fail rules

- A missing tool in stages 1 to 3 ends validation with exit 2 (incomplete). Do not open a Canary PR.
- Any unexpected result stops the run before the next phase. Run `canary.mjs cleanup --all`, keep the settings that a successful `apply` wrote (the ruleset stays disabled), and report the stage, the command and the observed result. When `apply` itself exits 1, it has already restored what it wrote; run `settings.mjs rollback` only for its `not_rolled_back` list (references/settings-apply.md). Before the Setup PR exists, also follow SKILL.md "Leave the clone clean".
- If the user does not merge the Setup PR, stages 11 to 16 are "not run: Setup PR unmerged". Cleanup runs in every case.

## Known limits

Accepted on 2026-11-25. Report each one where it applies.

- The local Gate secret scan covers the commits since the merge base, not uncommitted files. Run `mise run check` again after the commit.
- The README that GitHub generates for a new repo with a description (`# name`, then the description on the next line) fails the seeded Markdown lint (MD022, no blank line after the heading). The first Gate then fails on `lint-docs`, and the baseline question applies. The fix is one blank line.
- In an empty repo with a Declared stack of `docs`, `canary.mjs start` reports case `b` as not run, because the render report lists `code` as forced off. The script that the case plants would turn the flag on: in the live run, a manual commit of a badly formatted script on the Canary PR branch failed `lint` and `ci-ok`. `canary.mjs cleanup` then refuses the branch, because its head is not a commit that the state file records; close that PR and delete the branch by hand.
- A re-run of the skill writes its own pins into the workflow `uses:` refs. This undoes a Dependabot bump of an action.
- Classifier globs start at the repository root. A monorepo app below the root needs its globs added to `.github/ci/classify.json` by hand. A re-run of the skill writes that file again, so add the globs again after it.
- The docs-repo Classifier sets the `code` flag for every file under a `skills/` directory (`**/skills/**`), so `lint-skills` runs when a file that a `SKILL.md` links to changes. A skill outside a `skills/` directory gets this only for `SKILL.md`, `references/**`, `scripts/**` and shell files. Add a pattern for its directory to the `code` flag in `.github/ci/classify.json` by hand; a re-run of the skill writes that file again, so add it again after it.
- The rendered-task tests in `scripts/render.test.mjs` that run `lint-shell` and `secrets` in a temp git repo skip when `shfmt`, `shellcheck` or `gitleaks` is not on PATH, and the `secrets` probe test skips on a git older than 2.36 (no `--remerge-diff`). Run them once with the pinned tools on PATH after a change to those tasks.
- The rendered-output markdownlint tests (`scripts/pipeline.test.mjs` and `scripts/render.test.mjs`) skip when `markdownlint-cli2` is not on PATH, as in this repository's CI. Run them once with the tool installed after a change to the seeded Markdown files or to the markdownlint config; the prompt tests need version 0.23.0 or later and skip below it, and render refuses a pinned version below 0.23.0 (`mise exec npm:markdownlint-cli2@0.24.1 -- node --test skills/ci-setup/scripts/render.test.mjs skills/ci-setup/scripts/pipeline.test.mjs`).
