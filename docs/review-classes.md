# Review classes

The finding-class catalogue of this repository. Every `(class: <slug>)` tag in `docs/review.md` resolves to a slug or an alias here. A review never edits this file: the PR that adds a guide bullet with a new slug adds its line here. Rules for slugs: the `review` skill's `references/finding-classes.md`.

## Classes

- `hand-parser-misreads-valid-syntax`: A hand-written parser of a formal language or file syntax (YAML, shell, gitignore, CODEOWNERS, Markdown) misreads valid input, so the input is mis-measured, mistyped or rejected. First seen 2026-12-15.
- `overbroad-string-match`: A regex, substring or pattern match is unanchored, greedy or position-insensitive and matches more than intended. First seen 2026-12-15.
- `unbounded-input-cost`: Work on input from outside the program (a regular expression, a scan or a loop) has no bound on time or size, so a crafted or large input stalls it. First seen 2026-12-15. Aliases: `regex-quadratic-backtracking`, `unbounded-work-on-untrusted-input`.
