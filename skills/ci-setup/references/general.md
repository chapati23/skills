# Decision model

Purpose: the rules that decide triggers, concurrency, Tiers, Change flags, CI-OK and the job layout of a generated `ci.yml`.

## Triggers

`ci.yml` has exactly this `on:` block:

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
  push:
    branches: [<default>]
  workflow_dispatch: {}
```

- Never put `paths`, `paths-ignore` or `branches` on `pull_request`. A skipped workflow leaves the required check Pending forever. A `branches` filter also gives no CI to the upper layers of a PR stack.
- `push` runs only on the default branch. An unfiltered `push` runs a second time on every PR branch push.
- Never use `pull_request_target`, `issue_comment`, `issues` or `discussion`. From 2026-12-02 GitHub blocks `pull_request_target` in all public repos.
- No `merge_group`: merge queues are out of v1.
- `schedule` appears only in `nightly.yml`, never at minute 0. Use an off-the-hour cron such as `'17 3 * * *'`.
- `workflow_dispatch` and `schedule` runs never satisfy a required check.

## Concurrency

```yaml
concurrency:
  group: ${{ github.workflow }}-${{ github.event_name == 'pull_request' && format('pr-{0}', github.event.pull_request.number) || github.run_id }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}
```

- A new push to a PR cancels the older run of the same PR.
- Each push to the default branch gets its own group (`github.run_id`). No merge cancels another merge's run.
- Every group name starts with `github.workflow`. Groups are shared across workflows.
- `nightly.yml` uses `${{ github.workflow }}-${{ github.run_id }}` and `cancel-in-progress: false`.

## Tiers

| Tier | Event | Runs | Required |
|---|---|---|---|
| Fast | `pull_request` | Jobs whose Change flag is true | `ci-ok` (required where the plan has rulesets: public repos, and private repos on a paid plan) |
| Full | `push` to the default branch | Every job: the Classifier runs with `--all` | No; it is the post-merge backstop and writes the caches |
| Nightly | `schedule`, `workflow_dispatch` in `nightly.yml` | e2e, audit, workflow lint and `gh actions-lock --verify` | No |

## Change flags and the Classifier

- Flags: `code`, `e2e`, `docs`, `workflows`, `deps`.
- `.github/ci/classify.mjs` reads `.github/ci/classify.json`. Config keys: `flags` (globs per flag), `always_all` (a match turns every flag on), `requires` (a flag is forced false while no tracked file matches), `requires_base` (the flags of `requires` that stay on when the base of the comparison has a matching file), `ignore`, `warn_languages`, and `gate` (the task map for the local Gate).
- `ignore` holds the paths that never set a flag, among them the test output paths `reports/**`, `test-results/**`, `playwright-report/**` and `coverage/**`.
- Fail open: an unknown path, an empty diff, a missing base SHA, a git error or a git call past its 60 s deadline turns every flag on.
- Pull requests diff `base.sha...head.sha` (three dots, `git diff --name-only -z --no-renames`, so a non-ASCII path reaches the Classifier unquoted). Push, schedule and dispatch use `--all`.
- `--all` turns every flag on, then `requires` forces off a flag whose files the repo lacks. The render report lists these flags as `jobs.forced_off_flags`.
- `--languages` prints a non-failing `::warning` for a language that has files but no job. `--protected` prints a `::notice` for each changed protected path.
- `requires` keeps Declared-stack jobs skipped in an empty repo. The report marks them unproven.
- For a flag in `requires_base` (`code` and `deps` in the TypeScript and Python shapes), `requires` forces the flag off only while the stack is dormant on the base too. When a file of the base matches the flag's `requires` patterns and no file at the head does, the change removed the stack's required files (for example `package.json` or `pyproject.toml`): the flag stays on, so the install step fails loudly, and the Classifier prints a non-failing `::warning` on stderr that names the files. The base is the commit that the three-dot diff starts from: the merge base of `base.sha` and `HEAD` on a pull request (the classify step passes `base.sha` with `--stdin --base`), the merge base of `--base` and `--head`, and the merge-base in `--local` mode (the Gate). When git cannot compute the merge base, the Classifier reads the files of the `--base` commit and prints a note on stderr. Without a readable base (`--all` on push, schedule and dispatch, or a fail-open result), only the head counts: a push that removes those files forces the flag off. A re-run keeps an existing `.github/ci/classify.mjs` and `.github/ci/classify.json`, like every seeded file. A setup that was built before this rule therefore keeps its old Classifier, which accepts `--stdin --base` and ignores the base, and its old config, which has no `requires_base` key. A new script with the old config does not apply the rule. To get the rule, delete `.github/ci/classify.mjs`, `.github/ci/classify.json` and `.github/ci/classify.fixtures.json` together on the setup branch and run render again: render then seeds all three, and the new fixture rows test the rule. Re-apply each local edit of the old config and fixture files to the new files.
- In this version `lint` and `test` run whenever their stack file exists (public layout). The flags decide `e2e`, `workflows`, the docs-only skip and `deps`.

## The Gate

- The Gate is `mise run check`. It runs `node .github/ci/gate.mjs`.
- `gate.mjs` runs `classify.mjs --local` against `merge-base(origin/HEAD, HEAD)` and runs the same mise tasks that the CI jobs run. It skips a task whose flag is false. It reads the Classifier's github-output format (flag lines and `base=`).
- `gate.mjs` sets `SCAN_BASE` in each task to the Classifier's merge-base, so the `secrets` task scans the same commits as CI. It removes `SCAN_BASE` when there is no base.
- The `secrets` task of every shape passes `--remerge-diff` to `git log` (`--log-opts="--remerge-diff ${SCAN_BASE}..HEAD"`). Without it, `git log -p` prints no patch for a merge commit, and gitleaks misses a secret that only a conflict resolution adds. `--remerge-diff` adds only the changes beyond the automatic merge, so the commits of a merged-in branch are not scanned twice. The task first runs `git log -n 0 --remerge-diff "${SCAN_BASE}..HEAD"` and stops when it fails: with a git older than 2.36, or with a `SCAN_BASE` that does not exist, gitleaks reports "0 commits scanned" and exits 0. gitleaks reports such a finding in a conflicted file with the path `b/<path>`, because of the `remerge CONFLICT` line in the patch header; a path allowlist in `.gitleaks.toml` that names `<path>` does not match it (gitleaks 8.30.1).
- The Classifier call has a 120 s deadline; a timeout fails open with a note on stderr. The `mise run <task>` calls have no deadline in this version: in CI the job `timeout-minutes` bounds them, locally nothing does.
- `gate.mjs --all` takes the flags from `classify.mjs --all`, so `requires` still applies: a repo without `playwright.config.*` skips `e2e`. `--dry-run` prints the task list. `--json` output has a `base` key, and each entry of `results[]` has a `signal` field. A task killed by a signal counts as failed (exit 1).
- CI jobs call the mise tasks one by one. `GATE_MAP` in `scripts/lib/constants.mjs` is the single source for which task runs under which flag.

## CI-OK

- Job id and `name:` are the literal `ci-ok`. It has `if: always()` and `needs:` lists every other job.
- It passes when every needed job passed, or was skipped because its flag output is exactly `"false"` (or, for `e2e`, the PR is a draft and the `e2e` flag is `"true"`). A missing or malformed flag output fails it. `classify` and `lint` (private layout: `check`) must succeed.
- It runs on `ubuntu-latest`, uses no checkout and no action, and needs only `jq`.
- The ruleset requires it as `{"context": "ci-ok", "integration_id": 15368}`. The app id stops any other token from posting a fake `ci-ok` status.
- It also enforces the trusted-author rule (see `security.md`).
- The name `ci-ok` appears in one workflow only.

## Layouts

| Layout | When | Jobs (typescript) | Jobs (python) | Jobs (docs-repo) |
|---|---|---|---|---|
| `public-parallel` | Public repo | `classify`, `lint`, `test`, `e2e`, `workflows`, `ci-ok` | `classify`, `lint`, `test`, `workflows`, `ci-ok` | `classify`, `lint`, `workflows`, `ci-ok` |
| `private-compact` | Private repo on Free | `check`, `e2e`, `ci-ok` | `check`, `ci-ok` | `check`, `ci-ok` |

Public `typescript` tasks per job:

- `lint`: `secrets`, `lint-docs`; with flag `code`: `install`, `lint`, `typecheck`; with flag `deps`: `audit`.
- `test` (flag `code`): `install`, `test`, `test-integration`, `test-baseline`, `build`.
- `e2e` (flag `e2e`, not a draft PR): `install`, `e2e`.
- `workflows` (flag `workflows`): `lint-workflows`.

Public `python` tasks per job:

- `lint`: `secrets`, `lint-docs`; with flag `code`: `install`, `lint` (ruff), `typecheck`; with flag `deps`: `audit`.
- `test` (flag `code`): `install`, `test`, `test-integration`, `test-baseline`. Python has no `build` task.
- `workflows` (flag `workflows`): `lint-workflows`.

Public `docs-repo`: `lint` runs `secrets`, `lint-docs`, then with flag `code` `lint-shell` and `lint-skills`.

Private `check` job: the Classifier step first, then `mise run check:base` (`secrets`, `lint-docs`, `lint-workflows`), then `mise run check:stack` when `code` is true, then `mise run audit` when `deps` is true.

Why two layouts: hosted minutes are free on public repos, so parallel jobs cost only slots. On a private Free repo each job rounds up to a whole minute against $12 of included compute (prices verified 2026-11-25; see `hosted-runners.md`).

## Job rules

- Top-level `permissions: {}`. Each job grants only what it needs, usually `contents: read`.
- `timeout-minutes` on every job: classify 5, lint 15, test 20, e2e 30, workflows 10, check 20, ci-ok 5.
- `persist-credentials: false` on every checkout.
- Caches: restore in every job, save only from `lint` (private: `check`) on a push to the default branch. The TypeScript cache paths and key follow the package manager (`ts.md`, "Toolchain"). A Python repo also caches the uv cache, keyed by `uv.lock`, and the saving job runs `uv cache prune --ci` right before the save (`python.md`, "Cache").
- Untracked test output and agent worktrees must not count as changes: the Classifier ignores the test output paths, and the bootstrap `.gitignore` lists `reports/`, `test-results/`, `playwright-report/` and `.claude/worktrees/` (`security.md`, settings step 12). It also lists the Python outputs `__pycache__/`, `*.pyc`, `*.egg-info/`, `.coverage` and `htmlcov/`. The Python Classifier sets `code` for `__pycache__/` and `*.pyc` paths, because Python can import committed bytecode.
- Protected paths include every tool config that a task reads (`security.md`, "Protected paths"), and the `ci-ok` trusted-author step has invariants that render checks (`security.md`, "Fork PRs").
- Seeded configs: `.markdownlint-cli2.yaml` (`gitignore: true`, MD013 and MD041 off) for the `lint-docs` task, `markdownlint-cli2 '**/*.md' '#**/node_modules'`. A repo with a Renovate config gets no `.github/dependabot.yml` (`security.md`, "Protected paths").
- One matrix cell on PRs. No macOS on PRs.
- Every `upload-artifact` sets `retention-days`.
