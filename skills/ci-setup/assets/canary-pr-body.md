## tl;dr

Do not merge. This Canary PR plants faults on purpose to prove that the new CI fails when it should and skips what it should. The `ci-setup` skill closes it and deletes its branch.

## The Problem

A CI setup can look correct and still pass a broken change, block a docs-only change, or fail to start. Only a real pull request run shows how the required check `ci-ok` behaves.

## The Solution

The skill pushes one fault commit at a time and waits for its run to finish before the next push:

- a clean change: every job passes or skips on purpose
- a lint error: `lint` and `ci-ok` fail
- a failing test: `test` and `ci-ok` fail
- a docs-only change: code jobs skip and `ci-ok` passes
- a workflow touch (owner session only): every job runs and passes

Each commit reverts the fault before it.

## Risk

Low. The branch name starts with `ci-setup/canary`. The skill never merges this PR, so no fault reaches the base branch. The runs use Actions minutes.

## Validation

- Each case: `gh pr checks`, `gh run list` and the failed step match the expectation.
- A `startup_failure` run fails the case.
- The report lists every case, its head SHA and run id, or why it did not run.

## Deferrals

- Type-error, lockfile, drift-warning, integration-test, audit and test-weakening cases run offline in this version.
- Cleanup closes this PR, deletes its branch and deletes its merge-ref caches.
