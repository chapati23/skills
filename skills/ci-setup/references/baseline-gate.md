# Phase 6: Baseline Gate

This file holds the steps of SKILL.md phase 6 ("6. Baseline Gate").

TypeScript, Python or Rust repo (the report has no `dormant_stack`):

```
mise run test
mise run test-integration
node .github/ci/test-baseline.mjs reports --seed --require-reports
mise run check
```

Always run the seed with `--require-reports` in a TypeScript, Python or Rust repo. Do not pick
the flag from file names: a file name cannot tell a Vitest `*.spec.ts` suite
from a Playwright spec. The flag makes `--seed` exit 1 in two cases. Read the
stderr line to tell them apart:

- `no JUnit report files`: the test tasks did not write a report. Fix the
  task that failed, then run the two test tasks and the seed again.
- `hold 0 executed tests`: this is the zero-test question. It is the only
  question that phase 6 adds, and it is not a repeat of the baseline question.
  It fires in any repo with no unit or integration tests, for example a new
  TypeScript repo that has only Playwright specs. Ask the owner, and wait for the answer:
  "Does this repo have unit or integration tests?"
  - Yes: the Vitest or Jest `include` patterns miss the test files (for
    example, a Vitest suite named `*.spec.ts`), pytest does not collect
    them (for example, `testpaths` names another directory), or cargo builds
    no test target for them (for example, `autotests = false`). Fix the patterns
    in a separate commit on the Setup PR, run the two test tasks and the seed
    again.
  - No: the repo has only Playwright specs, or no tests yet. Run
    `node .github/ci/test-baseline.mjs reports --seed` without the flag. The
    seed then sets `min_tests` to 0. Say that in the Setup PR body.
  - No, only doc tests (Rust repo whose `doc_tests` decision in the render
    report names lib targets): the `test` task runs them with
    `cargo test --doc`, and no JUnit report counts them. First confirm in
    the output of `mise run test` that they ran and passed: the task exits 0,
    and after each `Doc-tests <crate>` line the summary line reads
    `test result: ok. N passed; 0 failed; ...` (a run of Rust 1.100.1
    printed `test result: ok. 1 passed; 0 failed; 0 ignored; 0 measured; 0 filtered out`),
    with N above 0 for at least one crate. Then seed without the flag, as
    above. Say in the Setup PR body and in the phase 10 report, as a
    `needs_review` item, that `min_tests` is 0 because the baseline does not
    count doc tests: a removed doc test is not noticed.

Rust repo with the `needs_review` decision `platform_tests`: some tests sit
behind a platform `cfg` (`target_os`, `target_family`, `target_arch`,
`unix` or `windows`), and CI runs on Linux only. A seed on macOS or Windows
can count tests that the Linux runner does not build. It can also run
tests that the Linux runner skips (`cfg_attr(target_os = ..., ignore)`).
The Setup PR then fails `test-baseline`: `min_tests` is above the Linux
executed count, or `max_skipped` is below the Linux skipped count. Seed on
Linux when you can. Otherwise, after the seed, set `min_tests` and
`max_skipped` in `.github/ci/test-baseline.json` by hand to the executed
and skipped counts of a Linux run. The `test-baseline` step of the Setup PR
prints both counts (`N executed, M skipped`). Say that in the Setup PR body. Discover finds such tests by a text search of each `*.rs` file
(references/rust.md, "Tests"); a gate in another file is not found.

Never seed a baseline of 0 for a repo that has unit or integration tests.
Rust doc tests are the one exception above: no report counts them. A seed with the flag
that fails is the signal to ask, not a reason to remove the flag. Playwright
specs do not count as unit tests: the e2e task runs them, and the seeded
Vitest config matches `*.test.*` only and skips `e2e/`.

Docs repo, or a TypeScript, Python or Rust repo with `dormant_stack: true`: `mise run check`
only. A docs repo has no test tasks and no test baseline. A dormant stack has
no tests yet, and the Classifier keeps its tasks off.

A first Gate can fail `lint-docs` on Markdown that the task treats on purpose. It lints the files that git lists, once each, and skips every symlink: a finding in a symlinked skill directory shows once, at the real path, so fix it there. In prompt files (`prompts/**`, `*.prompt.*`) MD033 and MD040 are off and every other rule applies: a finding from another rule is a real finding, and the baseline question below applies. Do not add `markdownlint-disable` comments to a prompt file. A `lint-docs` task in a `mise.toml` that the repo keeps is not replaced: its file selection and its `markdownlint-cli2` pin stay as they are, and render only reports them for review. The generated task also lints a tracked file that `.gitignore` matches; add an `ignores` entry to skip it. An existing Markdown lint config in the repo replaces the seeded one, so the prompt exemption is absent: MD033 and MD040 findings in prompt files then stand, and the baseline question applies. A nested lint config below `prompts/` owns that directory's rules, so the exemption can be missing there too. `references/docs-repos.md` ("Tasks") has the details.

The order matters. The seeded `.github/ci/test-baseline.json` has
`min_tests: 0` and `max_skipped: 0`. The Gate runs the `test-baseline` task,
so a repo with one skipped test fails its first Gate before a seed. The test
tasks write the JUnit reports to `reports/`. `--seed` then sets `min_tests`
and `max_skipped` to the counts of those reports, and the Gate checks against
them. Use `--seed` only here; later runs use `--update`, which only raises
`min_tests`.

The Setup PR changes `.github/**`, so every Change flag is true and every task
runs, except a task whose flag the Classifier forces off. If a task fails on
unchanged repo code (also a test task before the seed), show the failures by
layer and ask the baseline question:

- A: fix the code in a separate commit on the Setup PR (recommended for
  format and lint autofixes);
- B: stop. Report each failing layer and its failures. No file or setting
  changes.

This version cannot make a layer advisory or drop it: `render` has no option
for that, and a hand edit of `ci.yml` breaks its hash in
`.github/ci-setup.json`. Never edit a generated file to get either result.

After the Gate passes, commit these files in one commit: the generated files,
`.github/ci/test-baseline.json`, `mise.lock`, the sidecars under
`.mise/locks/`, `.github/workflows/actions.lock`, and `package.json` with its
lockfile, or `pyproject.toml` with `uv.lock`, when phase 4 step 3
(references/generate.md) changed them.
