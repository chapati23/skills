# Phase 11: mode `activate`

This file holds the steps of SKILL.md "Phase 11 (mode `activate`)".

This mode usually runs in a later session, and `<state>` may be missing.
When `<state>/discovery.json`, `<state>/plan.json` or `<report>` is missing,
build `<state>` again first:

1. Run the phase 1 commands, with `git switch --detach origin/<default>` in
   place of `git switch --no-track -c`. For an empty repo, or a repo built with a
   Declared stack of `docs`, pass `--declared` with `declared_stack` from
   `.github/ci-setup.json`.
2. Run the four phase 2 commands. Make no other change.

Then:

1. Find the merge commit: `gh api repos/<o/r>/commits/<default> --jq .sha`.
2. Repos whose plan has a ruleset (`<state>/plan.json` holds an available
   `ruleset` step: public repos, and private repos on a paid plan):
   `node <skill>/scripts/settings.mjs activate --repo <o/r> --sha <sha>`.
   The SHA must be the head of the default branch, and the `ci-ok` job of the
   newest `push` run of `.github/workflows/ci.yml` on that exact SHA must have
   passed. A `workflow_dispatch` or `pull_request` run never counts. Exit 3:
   that push run is missing, still runs, or failed. Wait for the push run and
   call it again. When the head moved, read the SHA again. Private repos on
   Free have no ruleset: report "nothing can be required on this plan". When
   `activate` runs there anyway, GitHub answers 403 for rulesets, and
   `activate` exits 3 with that line; it writes nothing.
3. Blocking test (repos with an active ruleset, as in step 2): open a second
   Canary PR from the default branch with a failing case, then check
   `mergeStateStatus`.
   ```
   node <skill>/scripts/canary.mjs start --repo <o/r> --base <default> --case b --branch ci-setup/canary-2 --discovery <state>/discovery.json --render-report <report> --state <state>/canary.json
   node <skill>/scripts/canary.mjs wait --state <state>/canary.json
   gh pr view <n> --json mergeStateStatus
   node <skill>/scripts/canary.mjs cleanup --canary <n> --repo <o/r> --state <state>/canary.json
   ```
   The expected value is `BLOCKED`. When `start` reports case `b` as not run,
   the blocking test is not run (unproven). This is always so for a dormant
   stack (`dormant_stack: true`): no canary case that runs there fails (`a`,
   `e` and `f` pass; `b` and `d` need the `code` flag). Report the block as
   unproven until the stack is active, and run this step again after the first
   `package.json`, `pyproject.toml` or `Cargo.toml` lands on the default branch. Before you
   run it again, delete `<report>` and rebuild `<state>` as the top of this
   file says. `start` reads the forced-off flags from `<report>`, and the old
   report still lists `code` as forced off, so case `b` would not run.
4. Nightly proof (when `.github/workflows/nightly.yml` exists): start one run
   on the default branch, then read it.
   ```
   gh workflow run nightly.yml --ref <default>
   gh run list --workflow nightly.yml --branch <default> --event workflow_dispatch --limit 1 --json databaseId,headSha,status,createdAt
   gh run view <id> --json status,conclusion,headSha
   gh run view <id> --log
   ```
   Find the run id: `gh workflow run` prints the run URL when GitHub returns
   it (the id is its last path part). Otherwise use the `gh run list` line.
   The run can take a few seconds to appear, so list again until the newest
   run has a `createdAt` after the dispatch and a `headSha` equal to the
   head of `<default>` at the dispatch (step 1 reads it). An older run never
   counts. Then read the run with
   `gh run view <id> --json status,conclusion,headSha` every 30 seconds, for
   at most 30 minutes, until its `status` is `completed`. The run must
   conclude `success`. In lockfile mode, one job must log "Using locked
   action versions from the workflow's lockfile".
5. CodeQL default setup (public repos): read the live state, whatever the
   plan says, because a plan rebuilt in this phase no longer shows what phase
   7 did:
   `gh api repos/<o/r>/code-scanning/default-setup --jq .state`.
   `configured`: nothing to do. `not-configured`: phase 7 deferred the step (a
   repo that had no commits) or GitHub refused it (`not-applicable`, HTTP
   422). Every other repo gets the step in phase 7, also a docs or README-only
   repo: on 2026-11-26 GitHub answered 202 for a public repo that held only a
   README, and the state read `configured` with no languages. For
   `not-configured`, run this command, then read the state again:
   ```
   printf '%s' '{"state":"configured","query_suite":"default"}' | gh api -X PATCH /repos/<o/r>/code-scanning/default-setup -H 'Accept: application/vnd.github+json' -H 'X-GitHub-Api-Version: 2026-03-10' --input -
   ```
   After a 422, or when the state still reads `not-configured`, report the
   step as a manual step for later, with the message that GitHub returned.
   On a private repo on Free the plan marks the CodeQL step unavailable, and
   the GET answers 403 ("Code scanning is not enabled for this repository"):
   report "not available on this plan" and send no PATCH.
6. Run `settings.mjs readback --plan <state>/plan.json` again. It accepts the
   ruleset with `enforcement` `disabled` or `active`; `activate` checks the
   enforcement. A `pending` row (an open Agent account invitation, or CodeQL
   `not-configured` after phase 7 sent the PATCH) stays in the report as
   unproven. When phase 7 deferred CodeQL default setup (a repo with no
   commits), or the plan marks it unavailable (a private repo on Free), readback
   has no CodeQL row: only the GET of step 5 shows the state.
7. List open PRs without a `ci-ok` check:
   `gh pr list --json number,headRefName,mergeStateStatus`. Do not push to
   them. Their next push runs the new CI.
