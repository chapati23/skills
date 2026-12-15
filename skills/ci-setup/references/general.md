# Decision model

Purpose: the rules that decide triggers, concurrency, Tiers, Change flags, CI-OK and the job layout of a generated `ci.yml`.

## Triggers

`ci.yml` has exactly this `on:` block:

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review, edited]
  push:
    branches: [<default>]
  workflow_dispatch: {}
```

- `edited` is there for a change of the base branch, for example a stacked PR that is retargeted to the default branch. GitHub sends only `edited` for it, so without the type the PR keeps the `ci-ok` result of its old base. A title or body edit also sends `edited`, and it runs the whole workflow too: see "Title and body edits" below.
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

- Every `pull_request` event of a PR (a new push, a change of its base branch, a title or body edit) cancels the older run of the same PR.
- Each push to the default branch gets its own group (`github.run_id`). No merge cancels another merge's run.
- Every group name starts with `github.workflow`. Groups are shared across workflows.
- `nightly.yml` uses `${{ github.workflow }}-${{ github.run_id }}` and `cancel-in-progress: false`.

## Title and body edits

Mechanism, seen live on 2026-12-14 on public repos on GitHub Free with an active ruleset: GitHub evaluates a required check only in the newest GitHub Actions check suite of the workflow on the head commit. The newest suite is the one that GitHub created last, not the one that changed last. Every `pull_request` event starts a run, and each run creates a new check suite on the same head SHA. The live runs did not tell whether GitHub groups the suites per workflow or per app.

- When the newest suite holds no check run named `ci-ok`, GitHub treats the required check as missing. A green PR becomes `BLOCKED` and stays `BLOCKED` until the next push. A wait, a re-run of the edit run and a re-run of the older run's `ci-ok` job did not clear it.
- A skipped `ci-ok` in the newest suite counts as passed, also over a failed `ci-ok` in an older suite: a title edit made a failing PR mergeable.
- No API names the reason. `gh pr checks --required` and the GraphQL `statusCheckRollup` keep showing the older passing `ci-ok`. Only `mergeStateStatus` (`BLOCKED`) changes, 20 to 40 seconds after the event.

The form before 2026-12-14 ran `ci-ok` under another name on a title or body edit and skipped every other job. Its suite held no `ci-ok`, so every edit blocked a green PR until the next push.

Decision (2026-12-14): every `pull_request` event, `edited` included, runs the whole workflow, as a push to the PR does. No job or step has a condition on `github.event.action`. `ci-ok` has the literal name `ci-ok` and `if: always()`, and its evaluate step has no `if:`, so each new suite holds a `ci-ok` that evaluates. All `pull_request` events of a PR share one concurrency group with `cancel-in-progress`, so a push after an edit cancels the edit's run. The generator invariants refuse another `ci-ok` name, another `ci-ok` `if:`, an `if:` on the evaluate step or on the flags job, and every job or step `if:` that reads `github.event.action`.

Cost:

- One full CI run per title or body edit. In a private repo these minutes are billed (`hosted-runners.md`).
- An edit during a run cancels the run and starts it again, so the result comes one whole run later.
- The cancelled run's `ci-ok` (`if: always()`) reports a failure in its older suite. That failure does not count, because only the newest suite counts.

Rejected forms:

- Skip `ci-ok` on an edit (`if: always() && !<title or body edit>`): unsafe. A skipped job keeps its static name and counts as passed, so a title edit made a failing PR mergeable (seen live).
- Repeat the earlier result through the API: the edit run reads the newest other `ci-ok` check run of the head and exits with its conclusion. It needs `checks: read` on `ci-ok` and about 20 lines of logic over check-suite ids. Its first form failed live on an edit during a run: the running run had no `ci-ok` check run yet, so the edit run failed, and the green PR stayed `BLOCKED`.

A change of the base branch starts a full run, like a push to the PR: every job, with the diff against the new base. It differs from a push in one way: the head SHA stays the same, so the old `ci-ok` result stays on that SHA. The new run's suite is the newest one, so the PR stays `BLOCKED` until the new run's `ci-ok` passes. Live on 2026-12-14, the state read `UNKNOWN` 3 s after the retarget, `BLOCKED` from 10 s to 39 s while the old passing `ci-ok` was still the newest `ci-ok` result, and `CLEAN` at 47 s, after the new `ci-ok` passed. No merge was tried in that window. The new `ci-ok` reports only after every job that it needs has ended (`e2e`: up to 30 minutes). This applies also when GitHub retargets a stacked PR after its parent merges.

## Tiers

| Tier | Event | Runs | Required |
|---|---|---|---|
| Fast | `pull_request` | Jobs whose Change flag is true | `ci-ok` (required where the plan has rulesets: public repos, and private repos on a paid plan) |
| Full | `push` to the default branch | Every job: the Classifier runs with `--all` | No; it is the post-merge backstop and writes the caches |
| Nightly | `schedule`, `workflow_dispatch` in `nightly.yml` | e2e, audit, workflow lint and `gh actions-lock --verify` | No |

## Change flags and the Classifier

- Flags: `code`, `e2e`, `docs`, `workflows`, `deps`.
- `.github/ci/classify.mjs` reads `.github/ci/classify.json`. Config keys: `flags` (globs per flag), `always_all` (a match turns every flag on), `requires` (a flag is forced false while no tracked file matches), `requires_base` (the flags of `requires` that stay on when the base of the comparison has a matching file), `ignore`, `warn_languages`, and `gate` (the task map for the local Gate).
- `ignore` holds the paths that never set a flag, among them the test output paths `test-results/**`, `playwright-report/**` and `coverage/**`. `reports/**` is not in `ignore`: `test-baseline` counts the reports there, so a committed file under `reports/` is an unknown path and every flag turns on. `test-baseline` fails when the committed file is one of the reports that it counts (`junit-unit.xml`, `junit-integration.xml`).
- Fail open: an unknown path, an empty diff, a missing base SHA, a git error or a git call past its 60 s deadline turns every flag on.
- Pull requests diff `base.sha...head.sha` (three dots, `git diff --name-only -z --no-renames`, so a non-ASCII path reaches the Classifier unquoted). Push, schedule and dispatch use `--all`.
- `--all` turns every flag on, then `requires` forces off a flag whose files the repo lacks. The render report lists these flags as `jobs.forced_off_flags`.
- `--languages` prints a non-failing `::warning` for a language that has files but no job. `--protected` prints a `::notice` for each changed protected path.
- `requires` keeps Declared-stack jobs skipped in an empty repo. The report marks them unproven.
- For a flag in `requires_base` (`code` and `deps` in the TypeScript, Python and Rust shapes), `requires` forces the flag off only while the stack is dormant on the base too. When a file of the base matches the flag's `requires` patterns and no file at the head does, the change removed the stack's required files (for example `package.json`, `pyproject.toml` or `Cargo.toml`): the flag stays on, so the install step fails loudly, and the Classifier prints a non-failing `::warning` on stderr that names the files. The base is the commit that the three-dot diff starts from: the merge base of `base.sha` and `HEAD` on a pull request (the classify step passes `base.sha` with `--stdin --base`), the merge base of `--base` and `--head`, and the merge-base in `--local` mode (the Gate). When git cannot compute the merge base, the Classifier reads the files of the `--base` commit and prints a note on stderr. `--base` and `--head` take a SHA or a ref name, such as `main` in a local run; git resolves a name to its commit (before 2026-12-14 a name failed the SHA check, and the Classifier printed "cannot compute the merge base"). Without a readable base (`--all` on push, schedule and dispatch, or a fail-open result), only the head counts: a push that removes those files forces the flag off. A re-run keeps an existing `.github/ci/classify.mjs` and `.github/ci/classify.json`, like every seeded file. A setup that was built before this rule therefore keeps its old Classifier, which accepts `--stdin --base` and ignores the base, and its old config, which has no `requires_base` key. A new script with the old config does not apply the rule. To get the rule, delete `.github/ci/classify.mjs`, `.github/ci/classify.json` and `.github/ci/classify.fixtures.json` together on the setup branch and run render again: render then seeds all three, and the new fixture rows test the rule. Re-apply each local edit of the old config and fixture files to the new files.
- In this version `lint` and `test` run whenever their stack file exists (public layout). The flags decide `e2e`, `workflows`, the docs-only skip and `deps`.

## The Gate

- The Gate is `mise run check`. It runs `node .github/ci/gate.mjs`.
- `gate.mjs` runs `classify.mjs --local` against `merge-base(origin/HEAD, HEAD)` and runs the same mise tasks that the CI jobs run. It skips a task whose flag is false. It reads the Classifier's github-output format (flag lines and `base=`).
- `gate.mjs` sets `SCAN_BASE` in each task to the Classifier's merge-base, so the `secrets` task scans the same commits as CI. It sets `color.ui` and `color.diff` to `never` (through `GIT_CONFIG_COUNT`, after any entries the caller set) in each task and scan: gitleaks parses the output of `git diff` and `git log -p`, and with color set to `always` in a git config it finds nothing (gitleaks 8.30.1). It removes `SCAN_BASE` when there is no base (`--all`, a missing ref, a branch with no commit, a failed Classifier), and still runs the `secrets` task, so a task that the repo keeps runs as written. Without a base the generated task scans the whole tree with `gitleaks dir`, which also reads the ignored files of the checkout (for example `node_modules/` and `.env`).
- The range scan reads commits only: before the first commit of a branch it scans nothing (seen live on 2026-12-14: "0 commits scanned" with 25 untracked files). So right after the `secrets` task, the Gate scans the changes that are not committed with gitleaks' own modes, through `mise exec`, at the top of the checkout:
  - `gitleaks git --pre-commit --staged` reads `git diff --staged`: the content of the next commit, also on a branch with no commit.
  - `gitleaks git --pre-commit` reads `git diff`: the unstaged changes of tracked files.
  - Both scans read the repository's `.gitleaks.toml` and `.gitleaksignore`. Neither reads an ignored file, and neither follows a tracked directory that was replaced by a symlink (gitleaks 8.30.1, checked on 2026-12-14).
  - An untracked file is not scanned until it is staged. This is the limit of the design. Stage the files of the next commit before you run the Gate; phase 6 does this.
  - The `secrets` result fails when the task or a scan fails. A note names the scan (`staged changes` or `unstaged changes of tracked files`), and the other tasks still run. CI does not run these scans: its checkout holds no uncommitted change. A finding of these scans has no commit in its fingerprint: it is `path:rule:line`, with the line number in the new file content. Add that fingerprint to `.gitleaksignore` or an allowlist to `.gitleaks.toml`; a commit fingerprint does not cover it.
- In CI the classify step gives two scan bases. On a pull request, its `base` output is the PR base, and the scan steps pass it as `SCAN_BASE`. On a push, every flag is on, `base` stays empty, and its `push_base` output is the push's previous head (`github.event.before`) when it is not all zeros and `git cat-file -e` finds the commit in the checkout; the scan steps pass it as `SCAN_PUSH_BASE`. The task scans the range from `SCAN_BASE` and stops there. Without `SCAN_BASE`, it scans the range from `SCAN_PUSH_BASE` when that is set, so a secret that the pushed range adds and removes again is found, and then the whole tree with `gitleaks dir`, so a secret that already sits in an unchanged file is found too. Without either base (a push that creates the branch, a previous head that the checkout lacks, a manual run), the task scans the whole tree only. The task stops when a range scan fails.
- Rule of construction: an owned workflow must stay correct with a retained older task. A re-run of ci-setup regenerates `ci.yml` and `nightly.yml` but keeps an existing `mise.toml`, so a repo can run a new workflow with a `secrets` task that an earlier ci-setup wrote. That task reads only `SCAN_BASE`: with it, it scans the range only; without it, the whole tree. So a push passes its range base in the new variable `SCAN_PUSH_BASE` and leaves `SCAN_BASE` empty, and an older task still scans the whole tree on a push. `scripts/lib/render-workflows.test.mjs` runs the rendered flags step for a push and runs the older task under the scan step's environment.
- The generator invariants check the push base (`push_base`, never `base`, from `PUSH_BEFORE`), the `SCAN_BASE` and `SCAN_PUSH_BASE` sources of each scan step for the layout (`needs.classify.outputs.base` and `needs.classify.outputs.push_base` in the public layout, `steps.flags.outputs.base` and `steps.flags.outputs.push_base` in the private layout), the `base` and `push_base` outputs of the public classify job, and the shape of the rendered `secrets` task.
- The `secrets` task of every shape passes `--remerge-diff` to `git log` (`--log-opts="--remerge-diff ${from}..HEAD"`, where `from` is `SCAN_BASE`, else `SCAN_PUSH_BASE`). Without it, `git log -p` prints no patch for a merge commit, and gitleaks misses a secret that only a conflict resolution adds. `--remerge-diff` adds only the changes beyond the automatic merge, so the commits of a merged-in branch are not scanned twice. The task first runs `git log -n 0 --remerge-diff "${from}..HEAD"` and stops when it fails: with a git older than 2.36, or with a base that does not exist, gitleaks reports "0 commits scanned" and exits 0. gitleaks reports such a finding in a conflicted file with the path `b/<path>`, because of the `remerge CONFLICT` line in the patch header; a path allowlist in `.gitleaks.toml` that names `<path>` does not match it (gitleaks 8.30.1).
- The Classifier call has a 120 s deadline; a timeout fails open with a note on stderr. The `mise run <task>` calls have no deadline in this version: in CI the job `timeout-minutes` bounds them, locally nothing does.
- `gate.mjs --all` takes the flags from `classify.mjs --all`, so `requires` still applies: a repo without `playwright.config.*` skips `e2e`. `--dry-run` prints the task list. `--json` output has a `base` key, and each entry of `results[]` has a `signal` field; the `secrets` entry also has `worktree` (`ok` or `failed`), the result of the Gate's scans of the staged and the unstaged changes. `--dry-run --json` gives `worktree_scan`: `["staged", "unstaged"]` when the `secrets` task runs, else `null`. A task killed by a signal counts as failed (exit 1).
- CI jobs call the mise tasks one by one. `GATE_MAP` in `scripts/lib/constants.mjs` is the single source for which task runs under which flag. One difference between the local Gate and CI is stated in `CI_ALWAYS_GATE_FLAGGED`: in the private layout, CI runs `check:base` (`secrets`, `lint-docs`, `lint-workflows`) on every change, and the local Gate runs `lint-workflows` only when the `workflows` flag is on, as in every layout. A change that touches no workflow file cannot change the result of that task. In lockfile mode the task ends in `gh actions-lock --verify`, which needs the `gh-actions-lock` extension and a gh sign-in that agent sessions do not have; on every change it would fail the Gate for agents. The pipeline test compares the Gate's conditions with CI's and allows only this difference.

## CI-OK

- The job id is `ci-ok`, and its `name:` is the literal `ci-ok` on every event (see "Title and body edits"). It has `if: always()` and `needs:` lists every other job.
- It passes when every needed job passed, or was skipped because its flag output is exactly `"false"` (or, for `e2e`, the PR is a draft and the `e2e` flag is `"true"`). A missing or malformed flag output fails it. `classify` and `lint` (private layout: `check`) must succeed.
- It runs on `ubuntu-latest`, uses no checkout and no action, and needs only `jq`.
- The ruleset requires it as `{"context": "ci-ok", "integration_id": 15368}`. The app id stops any other token from posting a fake `ci-ok` status.
- It also enforces the trusted-author rule (see `security.md`).
- The name `ci-ok` appears in one workflow only.

## Layouts

| Layout | When | Jobs (typescript) | Jobs (python and rust) | Jobs (docs-repo) |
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

Public `rust` tasks per job:

- `lint`: `secrets`, `lint-docs`; with flag `code`: `install`, `lint` (clippy and rustfmt); with flag `deps`: `audit`. Rust has no `typecheck` task: clippy compiles every target.
- `test` (flag `code`): `install`, `test`, `test-integration`, `test-baseline`. Rust has no `build` task.
- `workflows` (flag `workflows`): `lint-workflows`.

Public `docs-repo`: `lint` runs `secrets`, `lint-docs`, then with flag `code` `lint-shell` and `lint-skills`.

Private `check` job: the Classifier step first, then `mise run check:base` (`secrets`, `lint-docs`, `lint-workflows`), then `mise run check:stack` when `code` is true, then `mise run audit` when `deps` is true.

Why two layouts: hosted minutes are free on public repos, so parallel jobs cost only slots. On a private Free repo each job rounds up to a whole minute against $12 of included compute (prices verified 2026-11-25; see `hosted-runners.md`).

## Job rules

- Top-level `permissions: {}`. Each job grants only what it needs, usually `contents: read`.
- `timeout-minutes` on every job: classify 5, lint 15, test 20, e2e 30, workflows 10, check 20, ci-ok 5.
- `persist-credentials: false` on every checkout.
- Caches: restore in every job, save only from `lint` (private: `check`) on a push to the default branch. The TypeScript cache paths and key follow the package manager (`ts.md`, "Toolchain"). A Python repo also caches the uv cache, keyed by `uv.lock`, and the saving job runs `uv cache prune --ci` right before the save (`python.md`, "Cache"). A Rust repo also caches the Cargo registry and git caches, keyed by `Cargo.lock` and `rust-toolchain.toml`, and caches no `target/` (`rust.md`, "Cache").
- Untracked test output and agent worktrees must not count as changes: the Classifier ignores the test output paths except `reports/`, and the bootstrap `.gitignore` lists `reports/`, `test-results/`, `playwright-report/` and `.claude/worktrees/` (`security.md`, settings step 12). It also lists the Python outputs `__pycache__/`, `*.pyc`, `*.egg-info/`, `.coverage` and `htmlcov/`. The Python Classifier sets `code` for `__pycache__/` and `*.pyc` paths, because Python can import committed bytecode. The bootstrap `.gitignore` also lists Cargo's build directory `target/`, and the Rust Classifier sets `code` for `target/` paths.
- Protected paths include every tool config that a task reads (`security.md`, "Protected paths"), and the `ci-ok` trusted-author step has invariants that render checks (`security.md`, "Fork PRs").
- Seeded configs: `.markdownlint-cli2.yaml` (`gitignore: true`, MD013 and MD041 off, MD033 and MD040 off for prompt files; `docs-repos.md`, "Tasks") for the `lint-docs` task, which lints the Markdown files that git lists and skips symlinks. A repo with a Renovate config gets no `.github/dependabot.yml` (`security.md`, "Protected paths").
- One matrix cell on PRs. No macOS on PRs.
- Every `upload-artifact` sets `retention-days`.
