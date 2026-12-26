# Review guide

Review checks drawn from review findings this repository confirmed and fixed. The `review` skill applies a section when its trigger matches a change; the checks add to the skill's instructions and do not replace them. Each bullet ends with its class from `docs/review-classes.md`.

## Scripts that read another repository's files

**Trigger:** a change to a script that parses or matches files of a repository it audits, sets up or copies from, or a table or record that steers that work (patterns, configs, rule files, workflow lines, frontmatter, Markdown), for example `skills/factory-audit/scripts/**`, `skills/ci-setup/scripts/**` or `scripts/upstream-sync/**`.

- Every regular expression, scan or loop that runs on text from the read repository has a bound that holds for a crafted input: no nested or overlapping quantifiers over that text, a length cap, or a deadline that reports partial coverage. A test feeds a long adversarial line and asserts that the work grows at most linearly with its length, or finishes within a generous deadline. (class: unbounded-input-cost)
- Code that re-implements another tool's pattern or file syntax (gitignore, CODEOWNERS paths and owners, globs, agent permission rules, Markdown fences and code spans) has a test for each rule of that tool's documentation it claims to support: leading and trailing `/`, `*` against `**`, `!` negation, `[...]` classes, escapes, owner forms, fence info strings. Where the tool itself is available (for example `git check-ignore`), the tests compare against it. A rule it does not support is named as a limit. (class: hand-parser-misreads-valid-syntax)
- A pattern that detects a command, tool, path or name matches only that target: not a longer word, a suffix, a flag, a help call, a task name, or trailing punctuation. Tests include a near miss for each pattern. (class: overbroad-string-match)

## Skills that review or install third-party code

**Trigger:** a change to instructions or a script that has an agent review, shelve, install or update code from a repository the user does not control, for example `skills/find-skills/**` or `skills/skill-shelf/**`.

- What the agent is told to read before an install covers everything the install copies. Each kind of item that the listing can leave out or show in another form (symlink targets, submodules, nested files, names that git quotes, comments that a rendered page hides) is read, or stops the review. (class: review-listing-omits-files)
- An install uses exactly what was reviewed: the same full commit, folder and skill name. The same holds when a reviewed skill is used from a pinned shelf instead of installed. Check how the install tool resolves its argument (branch against commit, a name that matches twice, percent escapes in a URL). An update of an installed skill is reviewed as a diff only when the installed version of the same folder and skill was itself reviewed; otherwise every file is read. Re-pinning a bookmark that installs nothing needs no full review, but it pins the exact commit the user approved. (class: reviewed-state-not-pinned)
- A file, folder or skill name from the third-party repository goes into a shell command, run by the agent or printed for the user to run, only after a stated character rule accepts it, and only where it cannot be read as an option. Quotes alone are not enough. (class: untrusted-name-in-shell-command)
- A review before an install also finds paths that differ only in letter case from the skill folder or from another path in it, and stops on them, because macOS and Windows can merge them on install. (class: case-insensitive-path-merge)

## Commands that share persisted records

**Trigger:** A change to how commands validate, look up, count, print, or rewrite records in a shared file.

- Verify that each command uses validated record values for actions and output, including after a reread or output merge. (class: validated-record-bypassed)
- Test repeated logical records wherever the change affects lookup, counting, or rewriting. All operations use the same rule for which records describe the same thing, and each one follows its documented treatment of duplicates. (class: duplicate-record-unhandled)
