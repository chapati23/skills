# Security baseline

Purpose: what GitHub Free allows per visibility, which settings the skill applies, how fork PRs and protected paths work, and how actions are pinned.

All plan gates below were verified on 2026-11-25. Check them again before you quote them.

## Plan gates on Free (verified 2026-11-25)

The plan comes from `GET /user` (`plan.name`) when the token user owns the repo, and from `GET /orgs/{org}` (`plan.name`, shown to organization owners) for an organization-owned repo. A 403 or 404, an answer without a plan object (`GET /user` answers `plan: null` to a token without the `user` scope, also for the owner's own repo), or a token user who is not the owner leaves the plan `unknown`. `settings.mjs plan` then treats a private repo like Free for what it does (no ruleset, no code-owner enforcement) but says "plan unknown" in each skip reason and lists the override command: `settings.mjs plan --plan-name free|pro|team|enterprise`.

| Feature | Public repo | Private repo |
|---|---|---|
| Rulesets, required checks | Yes | No: nothing can be required |
| CODEOWNERS enforcement | Through the ruleset | No |
| Environments and required reviewers | Yes | No |
| Secret scanning, push protection | Free; switch on by API | No (paid Secret Protection) |
| CodeQL, dependency review | Free | No (paid Code Security) |
| Dependency graph, Dependabot | Yes | Yes |
| Private vulnerability reporting | Yes | Not researched |
| `sha_pinning_required`, allowed-actions policy | Yes | Yes; `patterns_allowed` applies to public repos only |
| Workflow lockfiles | GA since 2026-10-28 | GA since 2026-10-28 |
| "Require lockfile" policy | UI only, no REST field | Enforcement unknown |
| Merge queue | Out of v1 | No |

On a private Free repo the skill writes the same workflows, skips the unavailable settings, and lists each one in the report as "unavailable on this plan". It offers two ways out: make the repo public, or upgrade the plan.

## Settings (order of `settings.mjs plan`)

The plan follows report section "6.5 Settings by API, in order". The request bodies are in `assets/api/*.json`.

1. `repo-merge-settings`: squash merges only, delete merged branches, `allow_auto_merge: false`.
2. `collaborator-invitation`: invite the Agent account (when a login is known).
3. `actions-permissions`: `sha_pinning_required: true`, with `allowed_actions: selected` on a public repo and `allowed_actions: all` on a private repo.
4. `selected-actions` (public): GitHub-owned actions plus the third-party actions that the workflows use.
5. `workflow-permissions`: `GITHUB_TOKEN` read-only; workflows cannot approve PRs.
6. `fork-pr-contributor-approval` (public): `first_time_contributors` (settled decision C4).
7. `fork-pr-workflows-private-repos` and `actions-access` (private): no fork workflows, no sharing. All four fork fields are `false`, `require_approval_for_fork_pr_workflows` included: no fork run can happen, so nothing waits for an approval. GitHub does not keep that field `true` while fork runs are off. It answers the PUT with 204 and stores `false` (seen twice on a private repo on Free, 2026-12-14), so a plan that asked for `true` failed its read-back.
8. `vulnerability-alerts`, `automated-security-fixes`.
9. `secret-scanning` (public): secret scanning and push protection.
10. `private-vulnerability-reporting` (public). `SECURITY.md` points to it.
11. `code-scanning-default-setup` (public). For a repo with no commits, the plan defers the step to a manual step for after the merge (not tested live). Every other repo gets the step, also a docs or README-only repo: on 2026-11-26 GitHub answered 202 for a public repo that held only a README, and the state read `configured` with no languages. An HTTP 422 from GitHub makes the step `not-applicable` with a `retry_command`, not a failure. references/activate.md runs the command.
12. Bootstrap commit (repo with no commits only): `README.md` and `.gitignore` on the default branch through the Contents API. The API makes one commit per file, and each commit message names its own file. The `.gitignore` lists `reports/`, `test-results/`, `playwright-report/` and `.claude/worktrees/`, and the Python outputs `__pycache__/`, `*.pyc`, `*.egg-info/`, `.coverage` and `htmlcov/`, because `classify.mjs --local` counts untracked files as changes. It also lists Cargo's build directory `target/`. An existing `.gitignore` that lacks one of them gets a `needs_review` decision with key `.gitignore` in the render report. The decision asks for `test-results/` and `playwright-report/` only in a shape with an e2e job (`typescript`), for the Python outputs only in the Python shape (`*.py[cod]` counts for `*.pyc`), and for `target/` only in the Rust shape (`/target` counts for it).
13. `ruleset` (public, and private on a paid plan; private Free has none): created with `enforcement: disabled`. `settings.mjs activate` switches it on after `ci-ok` passed on the default branch.

`snapshot` saves each target into `<state>/before` and writes `meta.json` with the repo and the plan sha256. `snapshot`, `apply` and `rollback` exit 3 for a directory that another repo or plan made, so a new plan needs a new directory. A second `snapshot` keeps the file of every step that the journal lists as written. `apply` skips no-op writes and reads each value back. `apply` writes a journal entry `{id, in_flight: true, created_id: null}` before it sends a write and clears `in_flight` after the answer (or after a verified read-back on a later run). Only a 4xx answer other than 408 drops the entry; a timeout, a 408 or 5xx answer, or a killed process keeps it, because GitHub may have applied the write. A failed write on an available step stops the apply and restores the snapshots of the steps it wrote, the step in flight included. Rollback finds a ruleset whose id is unknown by name and deletes it only when the snapshot held none; a ruleset of that name that someone else created in the same gap would be treated as ours (known limit). The `--json` rollback result names such a ruleset in `deleted_id`. A write that cannot be reversed, such as the collaborator invitation, moves to `journal.not_reversible` after a rollback. Slice 1 omits the environment steps (`live-llm`, `llm-scheduled`).

`readback` exit codes: 0 when every row matches; 1 when a row differs. A row with result `pending` (it waits for a later event) or `not-applicable` (GitHub answered with a status the step lists) counts as matching. Pending rows: `check-agent-permission` and `check-invitations` while the Agent account's invitation is open, `check-codeowners-errors` while the endpoint returns 404 before the Setup PR merges CODEOWNERS, and `code-scanning-default-setup` while GitHub reports `not-configured`, whatever the cause (a 422, or a request that GitHub accepted and has not applied). An open invitation of another account is a difference.

`activate` reads `GET /repos/{o}/{r}/actions/runs?head_sha=<sha>&event=push` and takes the newest push run of `.github/workflows/ci.yml` on the default branch. Its `ci-ok` job must have conclusion `success`.

On a private repo, `patterns_allowed` applies only when the repo belongs to an enterprise. `allowed_actions: selected` would then allow GitHub-owned actions only and block `jdx/mise-action` in every job. So the plan sets `allowed_actions: all` there and keeps `sha_pinning_required: true`.

## Ruleset

- Name `ci-setup default branch`, target the default branch.
- Rules: `deletion`, `non_fast_forward`, `required_linear_history`, `required_status_checks` (`ci-ok`, `integration_id` 15368, `strict_required_status_checks_policy: false`), `pull_request` (squash only, `required_approving_review_count: 0`, `require_code_owner_review: true`, `dismiss_stale_reviews_on_push: true`, `required_review_thread_resolution: true`).
- Bypass: the Repository admin role (`actor_id: 5`, `actor_type: RepositoryRole`, `bypass_mode: pull_request`). Never bypass the Write role: the Agent account holds it.
- An active ruleset before the merge would leave every open PR pending. Activate only after the merge.

## Fork PRs

- Fork PRs on `pull_request` get a read-only token and no secrets.
- First-time contributors wait for approval (`first_time_contributors`). After one merged PR their runs start without approval.
- Trusted-author rule (owner decision C1, 2026-11-25): `ci-ok` fails a PR whose head branch lives in another repository, unless `author_association` is `OWNER`, `MEMBER` or `COLLABORATOR`. The owner reads such a PR and merges it with the admin bypass. The Agent account has no bypass, so it cannot merge an outsider's PR.
- The generator invariants guard the rule: the trusted-author step's `if:` is exactly `github.event_name == 'pull_request'`, the evaluate step has no `if:` (it evaluates on every event, a title or body edit included), and neither the `ci-ok` job nor any of its steps sets `continue-on-error`.
- The evaluate step accepts a skipped job only when its Change flag output is exactly `"false"`, and the draft skip only for `e2e` with `DRAFT` `"true"` and the `e2e` flag `"true"`. A missing or malformed flag output fails `ci-ok`.
- Never generate `pull_request_target`. Pass untrusted context through `env:`, never inline in `run:`.
- Run logs and artifacts are public on a public repo. Never upload `.env`, `~/.npmrc`, `.git`, authenticated traces, HAR files or model transcripts.

## Protected paths

Owner-approval paths (`PROTECTED_PATHS` in `scripts/lib/constants.mjs`): `/.github/`, `/mise.toml`, `/mise.lock`, `/AGENTS.md`, `/CLAUDE.md`, `/.claude/`, `/.codex/`; every other file that mise reads config, tools or tasks from (`/mise.*.toml`, `/.mise.toml`, `/.mise.*.toml`, `/mise.*.lock`, `/.mise/`, `/mise/`, `/.config/mise.toml`, `/.config/mise.*.toml`, `/.config/mise/`, `/mise-tasks/`, `/.mise-tasks/`, `/.tool-versions`), so a PR cannot override a protected task; the gitleaks files `/.gitleaks.toml` and `/.gitleaksignore`; `/.gitignore`, which Biome and markdownlint-cli2 read; and the tool configs `biome.json*`, `tsconfig*.json`, `vitest.config.*`, `playwright.config.*`, `eslint.config.*`, `.eslintrc*`, `jest.config.*`, `vite.config.*`, `.markdownlint*`, `.markdownlint-cli2.*`, `.shellcheckrc`, `.editorconfig` (shfmt reads it), `ruff.toml`, `pytest.ini`, `mypy.ini`, `.ruff.toml`, `.mypy.ini`, `pytest.toml`, `.pytest.toml`, `.pytest.ini`, `pyrightconfig.json`, `pyrefly.toml`, `ty.toml`, `setup.cfg`, `tox.ini` (mypy and pytest read settings there), `clippy.toml`, `.clippy.toml`, `rustfmt.toml`, `.rustfmt.toml`, `deny.toml`, `.deny.toml`, `rust-toolchain.toml`. The tool configs are unanchored, because each tool also reads a nested copy. Three Rust paths are anchored, because the tasks run at the repo root: `/rust-toolchain` (rustup reads the legacy file), `/.cargo/` (the cargo config, and `.cargo/deny.toml`) and `/.config/deny.toml` (cargo-deny finds both). A `[tool.*]` table in `pyproject.toml` is not protected, because `pyproject.toml` is a dependency manifest (`python.md`, "Supply chain"). Dependency manifests and lockfiles are not protected (settled decision Q12).

The rendered manifest and CODEOWNERS carry the list for the repo's stack (`protected_paths` in `.github/ci-setup.json`), so a docs repo lacks the TypeScript patterns, a TypeScript repo lacks the Python patterns, and only a Rust repo gets the Rust patterns.

Seeded configs: render writes `.markdownlint-cli2.yaml` with `gitignore: true` (for editors and a direct run of the tool; the `lint-docs` task takes its file list from git) and MD013 and MD041 off (the seeded `AGENTS.md` and `CLAUDE.md` would fail them). It also turns MD033 and MD040 off for prompt files (`docs-repos.md`, "Tasks"). It has no list of symlinked paths: the `lint-docs` task skips symlinks at run time. An existing `.markdownlint*` or `.markdownlint-cli2.*` file replaces the seeded one, and render adds a `needs_review` decision. A repo with a Renovate config gets no `.github/dependabot.yml` and a `needs_review` decision with key `dependabot`.

Four layers protect them:

1. CODEOWNERS: `.github/CODEOWNERS` names the owner for each path. Never name the Agent account. The skill writes the file in every repo, and GitHub enforces it where the plan has rulesets (public repos, and private repos on a paid plan).
2. The ruleset with `require_code_owner_review: true`. Repos whose plan has rulesets: public repos, and private repos on a paid plan.
3. Token scope: the Agent account's classic PAT has no `workflow` scope, so GitHub refuses its push of a workflow file. This works on every repo.
4. Secrets away from agent code: no repository secret for a paid API.

On a private Free repo only layers 3 and 4 work, plus the non-failing `classify.mjs --protected` notice in the run summary.

## Action pinning

Default: lockfile mode.

- Workflows use full semver tags (`actions/checkout@v7.0.1`).
- `.github/workflows/actions.lock` pins each tag to a commit. Write it with `gh actions-lock` from the repo root, in the same commit as the workflow edits.
- Extension pin: `gh extension install github/gh-actions-lock --pin v0.4.1` (verified 2026-11-25; re-evaluate v0.5.1 on or after 2026-12-03). Never below v0.3.0.
- `--pin` checks no signature. After each install, CI compares the binary with the v0.4.1 linux-amd64 sha256 (`LOCK_EXTENSION_SHA256` in `scripts/lib/constants.mjs`, report section 6.6, row "Binary check") and fails the job on a mismatch. A local install downloads the release asset, runs `gh attestation verify` on it against `github/gh-actions-lock`, and installs that same file as a local extension (references/generate.md step 5). It does not use `--pin` locally: on macOS `gh` signs the `--pin` copy ad hoc, so that copy has another sha256 and no attestation.
- CI runs `gh actions-lock --verify` in the `workflows` job and in `nightly.yml`.
- Never run `--accept-moved` or `--no-narrow`. Never edit or delete the lockfile by hand. A merge conflict: restore the file from `origin/main` and run `gh actions-lock` again.
- `unreachable-pin`, `misleading-sha` and `repo-replaced` findings need a human. Stop and report them.
- Only owner sessions relock. The Agent account cannot push workflow files.

Fallback: SHA mode (`render.mjs render --pinning sha`).

- Use it when lockfile mode cannot work in this repo, for example when the extension cannot be installed. Name it at the confirmation (answer B).
- Every `uses:` carries a 40-character SHA with a version comment. Dependabot `github-actions` updates keep them current. `sha_pinning_required: true` stays on.
- Dependabot raises no vulnerability alerts for SHA-pinned actions.
- Never run pinact v5.0.2 over a locked repo.

Dependabot cooldown: every seeded entry (`github-actions`, and `npm`, `uv` or `cargo`) sets `cooldown: {default-days: 14}` (`MIN_AGE_DAYS` in `scripts/lib/constants.mjs`), so Dependabot proposes no release that the 14-day rule of `versions.mjs` holds back. Before this, the entries waited 7 days, and on 2026-12-14 Dependabot opened an action bump to a release that the same setup had held back as too new. The Dependabot options reference (https://docs.github.com/en/code-security/reference/supply-chain-security/dependabot-options-reference, read 2026-12-14) lists `default-days` for every ecosystem. It lists `semver-major-days`, `semver-minor-days` and `semver-patch-days` only for some: not for `github-actions` (nor Bazel, Devcontainers, Docker, Docker Compose, Gitsubmodule, Helm, Nix flakes, OpenTofu, pre-commit, Terraform and vcpkg); `npm`, `uv` and `cargo` take them. So the entries set `default-days` only. `cooldown` applies to version updates, not to security updates.

## Proof

A stale lockfile or a policy block ends in `startup_failure`. That run has no PR check. Read run conclusions with `gh run list`, and confirm the log line "Using locked action versions from the workflow's lockfile" in one job of the Setup PR's `ci.yml` run. `nightly.yml` has no `pull_request` trigger, so its log line comes from the dispatched run after the merge (references/activate.md).
