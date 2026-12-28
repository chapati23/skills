# Review classes

The finding-class catalogue of this repository. Every `(class: <slug>)` tag in `docs/review.md` resolves to a slug or an alias here. A review never edits this file: the PR that adds a guide bullet with a new slug adds its line here. Rules for slugs: the `review` skill's `references/finding-classes.md`.

## Classes

- `case-insensitive-path-merge`: Paths that differ only in letter case are treated as separate, but a case-insensitive file system merges them, so the result holds content that was not expected. First seen 2026-12-22.
- `check-coverage-lost-in-replacement`: A new check replaces an old one but misses faults the old one caught. First seen 2026-12-26.
- `duplicate-record-unhandled`: Repeated records for one logical entity cause lookup, counting, or rewriting to violate the duplicate policy. First seen 2026-12-23.
- `guard-missing-in-sibling-instruction`: A confirmation or check is stated in one place while another place gives the same action without it. First seen 2026-12-26.
- `hand-parser-misreads-valid-syntax`: A hand-written parser of a formal language or file syntax (YAML, shell, gitignore, CODEOWNERS, Markdown) misreads valid input, so the input is mis-measured, mistyped or rejected. First seen 2026-12-15.
- `implicit-version-downgrade`: An automatic choice of version can select one that lacks changes already present. First seen 2026-12-25.
- `local-edit-not-recorded`: A local change to third-party text is missing from the record that the next sync relies on. First seen 2026-12-26.
- `overbroad-string-match`: A regex, substring or pattern match is unanchored, greedy or position-insensitive and matches more than intended. First seen 2026-12-15.
- `partial-write-on-refusal`: A run stops on a condition it could have checked earlier and leaves some files changed. First seen 2026-12-25.
- `path-escape-through-symlink`: A write follows a symlink that was not checked and lands outside the intended folder. First seen 2026-12-25.
- `review-listing-omits-files`: A listing that a reviewer relies on leaves out items that a later step copies or runs, so unread content passes the review. First seen 2026-12-22.
- `reviewed-state-not-pinned`: The step after a review is not bound to the exact version, folder and name that was reviewed, so it can use something else. First seen 2026-12-15. Aliases: `install-target-not-verified`, `toctou-approval-binding`.
- `side-effect-not-stated`: Instructions leave out a further effect of an action that the user would want to know. First seen 2026-12-26.
- `unbounded-input-cost`: Work on input from outside the program (a regular expression, a scan or a loop) has no bound on time or size, so a crafted or large input stalls it. First seen 2026-12-15. Aliases: `regex-quadratic-backtracking`, `unbounded-work-on-untrusted-input`.
- `untrusted-name-in-shell-command`: A name from an untrusted source is placed in a shell command without a character check, so a crafted name changes what runs. First seen 2026-12-15. Aliases: `shell-injection-from-data`.
- `validated-record-bypassed`: A later read or output merge uses unchecked stored values in place of validated ones. First seen 2026-12-23. Aliases: `guard-bypassed-by-second-lookup`.
