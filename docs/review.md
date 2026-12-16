# Review guide

Review checks drawn from review findings this repository confirmed and fixed. The `review` skill applies a section when its trigger matches a change; the checks add to the skill's instructions and do not replace them. Each bullet ends with its class from `docs/review-classes.md`.

## Scripts that read another repository's files

**Trigger:** a change to a skill script that parses or matches files of a repository it audits or sets up (patterns, configs, rule files, workflow lines, Markdown), for example `skills/factory-audit/scripts/**` or `skills/ci-setup/scripts/**`.

- Every regular expression, scan or loop that runs on text from the read repository has a bound that holds for a crafted input: no nested or overlapping quantifiers over that text, a length cap, or a deadline that reports partial coverage. A test feeds a long adversarial line and asserts that the work grows at most linearly with its length, or finishes within a generous deadline. (class: unbounded-input-cost)
- Code that re-implements another tool's pattern or file syntax (gitignore, CODEOWNERS paths and owners, globs, agent permission rules, Markdown fences and code spans) has a test for each rule of that tool's documentation it claims to support: leading and trailing `/`, `*` against `**`, `!` negation, `[...]` classes, escapes, owner forms, fence info strings. Where the tool itself is available (for example `git check-ignore`), the tests compare against it. A rule it does not support is named as a limit. (class: hand-parser-misreads-valid-syntax)
- A pattern that detects a command, tool, path or name matches only that target: not a longer word, a suffix, a flag, a help call, a task name, or trailing punctuation. Tests include a near miss for each pattern. (class: overbroad-string-match)
