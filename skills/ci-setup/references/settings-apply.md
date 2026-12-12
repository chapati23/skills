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
- `apply` exit 1: a write failed, and `apply` already restored the snapshots
  of the steps it wrote, the one in flight included. Report `failed`, `error` and `not_rolled_back`. Do
  not restore anything else. Only when `not_rolled_back` is not empty, run
  `settings.mjs rollback --plan <state>/plan.json --snapshot-dir <state>/before`
  once. It retries only the writes that the journal still holds. A step with
  the reason "cannot be reversed" needs a manual undo: report it.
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
