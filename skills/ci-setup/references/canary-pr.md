# Phase 9: Canary PR

This file holds the commands and rules of SKILL.md phase 9 ("9. Canary PR").

```
node <skill>/scripts/canary.mjs start --repo <o/r> --base ci-setup/setup --case <id> --discovery <state>/discovery.json --render-report <report> --state <state>/canary.json
node <skill>/scripts/canary.mjs wait --state <state>/canary.json
node <skill>/scripts/canary.mjs assert --case <id> --pr <n> --render-report <report> --state <state>/canary.json
```

- `canary.mjs` opens the Canary PR itself with `gh pr create`, not through the
  `ship-pr` skill. Reason: the Canary PR is a throwaway PR that fails on
  purpose, and `ship-pr` would review it and babysit it to READY. This is an
  exception to the rule that every PR goes through `ship-pr`; the owner
  confirms it with answer A in phase 3.
- The first `start` needs `--render-report`. It reads the enabled checks from
  `jobs.forced_off_flags` and `jobs.unproven`. It opens the Canary PR with the
  fixed body in `assets/canary-pr-body.md`. Read the PR number from its output
  or from `<state>/canary.json`.
- Not run: `start` exits 0 with `not_run: true` and prints
  `case <id>: not run (unproven): <reason>` when a case cannot prove anything.
  Cases `b`, `d` and `f` do not run while `jobs.forced_off_flags` holds
  `code`. Case `d` also does not run without a Vitest, Jest, pytest or nextest
  runner. In a Rust repo, cases `a`, `b` and `d` do not run when no package
  builds `tests/*.rs` (`references/rust.md`, "Canary cases"). Skip
  `wait` and `assert` for that case. Report it as not run (unproven), never as
  passed.
- A job whose flag is in `jobs.forced_off_flags`, or that `jobs.unproven`
  lists, must skip in every case. For example, `e2e` runs only when discover
  found a Playwright config.
- `wait` runs for at most 540 seconds. Exit 0: every run of the case head
  finished. Exit 3: a run still runs, or no run has started yet and the first
  600 seconds are not over; call `wait` again. Do not push the next case
  before `wait` exits 0.
- `wait` exit 1 with `no_run`: no `pull_request` run started (the PR has a
  merge conflict, its head moved, or no run appeared within 600 seconds of the
  first `wait`, whatever `--timeout` each call has). Do not call `wait` again.
  That stops the run.
- Case `f` (workflow touch) needs `--owner-session`.
- Clean up on every exit path, also after a failure:
  `node <skill>/scripts/canary.mjs cleanup --all --repo <o/r> --state <state>/canary.json`.
