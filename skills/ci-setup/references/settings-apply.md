# Phase 7: Settings apply

This file holds the steps of SKILL.md phase 7 ("7. Settings apply"). Run them only after answer A.

```
node <skill>/scripts/settings.mjs snapshot --plan <state>/plan.json --dir <state>/before
node <skill>/scripts/settings.mjs apply --plan <state>/plan.json --snapshot-dir <state>/before --approved
node <skill>/scripts/settings.mjs readback --plan <state>/plan.json
```

- `snapshot` writes `<state>/before/meta.json` with the repo and the plan
  sha256. `snapshot`, `apply` and `rollback` exit 3 for a directory that
  another repo or plan made. After a new plan, use a new directory, for
  example `<state>/before-2`, and write the new plan to a new file, for example
  `<state>/plan-2.json`, so the old plan file survives. When the old `apply`
  left `not_rolled_back` entries, run `settings.mjs rollback` with the old plan
  file and the old directory first; the refusal message names both.
- `apply` writes the steps in report order, skips no-op writes and reads each
  value back. The ruleset is created with `enforcement: disabled`. It writes
  the journal entry of a step before it sends the write (`in_flight: true`),
  so a write that GitHub applied but whose answer was lost (a timeout, a 5xx or
  408 answer, a killed process) is still restored. Only a 4xx answer other than
  408 proves that nothing was written and drops the entry.
- `snapshot`, `apply`, `rollback` and `readback` try a read (GET) again
  when it fails with a 5xx answer or with no HTTP answer (a timeout, a
  transport error): at most 3 attempts, with a wait of 2 s and then 5 s. A
  write is never retried.
- `apply` exit 1: a step failed, and `apply` already restored the snapshots
  of the steps it wrote, the one in flight included. Report `failed`, `error` and `not_rolled_back`. Do
  not restore anything else. Only when `not_rolled_back` is not empty, run
  `settings.mjs rollback --plan <state>/plan.json --snapshot-dir <state>/before`
  once. It retries only the writes that the journal still holds. A step with
  the reason "cannot be reversed" needs a manual undo: report it.
- An `apply` that exited 1 with every write restored (`not_rolled_back` is
  empty, or the `rollback` above reported success) may be run again with the
  same plan and directory, for example after a GitHub outage. Fix the cause
  first. "Continue after a stop in phase 7" below says how to continue the
  run.
- `apply` result `pending`: GitHub applies the setting later. Result
  `not-applicable`: GitHub refused the step with a status it lists (422 for
  CodeQL default setup); the result carries a `retry_command` for phase 11.
- `readback` exit 0: every row matches its desired value. Rows with result
  `pending` or `not-applicable` count as matching. `readback` exit 1: a row
  differs. A `pending` row waits for a later event, does not stop the run, and
  phase 11 reads it back again:
  - `check-agent-permission` and `check-invitations` while the Agent
    account's invitation is open;
  - `check-codeowners-errors` while `GET .../codeowners/errors` returns 404,
    before the Setup PR merges CODEOWNERS;
  - `code-scanning-default-setup` while GitHub reports `not-configured`,
    whatever the cause (a 422, or a request that GitHub accepted and has not
    applied). The row carries its `retry_command` for phase 11.
- `repo.admin: false`: do not run `apply`. Print the manual commands.
- Repo with no commits: `apply` pushes the bootstrap commit. Then run
  `git fetch origin` and `git rebase origin/<default>` on `ci-setup/setup`.

## Continue after a stop in phase 7

Continue only when `apply` exited 1 with an empty `not_rolled_back` list, or
after `settings.mjs rollback` reported success: then no reversible write of
the run is left. A write that cannot be reversed (a bootstrap commit, the
invitation of the Agent account; the journal lists them under
`not_reversible`) stays, and the next run reads it back as done and does not
write it again. Fix the cause first.

- In the same session: run `git switch ci-setup/setup`. Then run phase 7
  again with the same `<state>` directory and go on with phase 8. Answer A
  still holds.
- In a later session, phase 1 stops on the dirty tree or on `git switch`.
  The tree is dirty when the earlier run's install and test outputs (for
  example `reports/`) are untracked on the default branch: its `.gitignore`
  lacks them until the Setup PR merges, and "Leave the clone clean" leaves
  them in place. `git switch` fails because the local branch
  `ci-setup/setup` still holds the setup commit. Never delete that branch:
  nothing proves that it holds only the generated files. Resume on it when
  every check below passes:
  1. `<state>/plan.json`, `<state>/before/meta.json` and `<report>` still
     exist.
  2. `git ls-remote --heads origin ci-setup/setup` prints nothing: the
     branch was never pushed.
  3. The branch holds only this run's commits. No file in `<state>`
     records them, so read them: `git log --stat origin/<default>..ci-setup/setup`
     (when `origin/<default>` does not exist, in a repo that had no commits:
     `git log --stat ci-setup/setup`). The newest commit is the setup commit.
     It changes only paths in `written` of `<report>`, `.gitignore`,
     `mise.lock`, files under `.mise/locks/`,
     `.github/workflows/actions.lock`, and `package.json` with its lockfile
     or `pyproject.toml` with `uv.lock` (phase 4, step 3 of
     `references/generate.md`). Each path in `written` still holds the file
     that render wrote, except `.github/ci/test-baseline.json`: phase 6
     seeds it after render. This command prints nothing:
     ```
     jq -r '.written[] | select(. != ".github/ci/test-baseline.json")' <report> | while read -r p; do git show "ci-setup/setup:$p" | cmp -s - "<state>/render/$p" || echo "$p"; done
     ```
     For `.github/ci/test-baseline.json`, check that it parses and holds
     `min_tests` and `max_skipped` as numbers; this command prints `true`:
     ```
     git show ci-setup/setup:.github/ci/test-baseline.json | jq -e '(.min_tests | type) == "number" and (.max_skipped | type) == "number"'
     ```
     Each older commit is a phase 6 fix that the user approved: a code fix
     after answer A, a test pattern fix after a zero-test "Yes", or the
     commit that untracks a committed JUnit report (`git rm --cached <path>`)
     after `test-baseline` failed with "git tracks report files"
     (`references/baseline-gate.md`). Show each one with its paths, and the
     user confirms it.
  4. `git status --porcelain --untracked-files=no` prints nothing.

  Then run `git switch ci-setup/setup`. In a repo that had no commits, the
  branch is still checked out; skip the switch. When `git switch` refuses
  because an untracked file would be overwritten, it changed nothing: report
  the path, and the user decides. On the branch, the setup commit's
  `.gitignore` ignores the earlier outputs when it lists them. Phase 1 does
  not run again, so an untracked output does not stop the resumed run; never
  add one to a commit. Show the phase 3
  confirmation again from `<state>/plan.json` and `<report>`. After answer
  A, run phase 7 again with the same `<state>` directory and go on with
  phase 8.
- When check 2, 3 or 4 fails, change nothing. Report the check and its
  output, for example each path outside the lists above. The user decides:
  resume on the branch after they accept each listed change, or set the run
  aside with the steps below.
- When only check 1 fails (the state directory is gone, for example because
  `$TMPDIR` was cleared), set the earlier run aside and run again:
  1. Rename the branch, for example
     `git branch -m ci-setup/setup ci-setup/stopped-20261214T1530` (the UTC
     date and time). `git branch -m` also renames the checked-out branch of a
     repo that had no commits, and it keeps every commit.
  2. Run `git status --porcelain`. Each untracked path (`??`) among
     `reports/`, `test-results/`, `playwright-report/`, `.venv/`, `target/`,
     `node_modules/` and `.mise/locks/` is an output of the earlier run's
     install and test tasks. Move each one out of the clone, for example
     `mkdir -p <state>/earlier-run && mv reports <state>/earlier-run/`. Leave
     every other path in place and report it: phase 1 then stops on it, and
     the user decides.
  3. Run `/ci-setup` again. Report the renamed branch and the moved paths;
     the user deletes them when they are no longer needed.
