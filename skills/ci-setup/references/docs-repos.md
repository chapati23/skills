# Skill, prompt, docs and shell repos

Purpose: the checks for the `docs-repo` shape, which has no build.

Versions are the state on 2026-11-25; `versions.mjs` resolves the real ones at run time.

## Detection

Shape `docs-repo`: Markdown, `SKILL.md`, shell or prompt files, and no TypeScript, Python or Rust signal. A repo with only README, LICENSE or `.gitignore` is `empty`; a Declared stack of `docs` renders the same jobs.

A repo that holds code this version cannot build CI for stops as `unsupported` with `docs_fallback: true`. Examples: TypeScript files with no root `package.json` (a Claude Code plugin whose types and tests come from the plugin host), Python, Rust and polyglot repos. A Declared stack of `docs` (`/ci-setup docs`) then builds the repo as `docs-repo`. `detected_shape` keeps the shape of the code. The code's languages go to `facts.weak_languages` and to `acknowledged_languages` in the manifest, so `classify.mjs --languages` does not warn about them; it still warns about a language outside that list, such as Go. Render adds the `needs_review` decision `unchecked_code`. No job lints, type-checks or tests that code. The settings plan turns on CodeQL default setup on a public repo, as for every repo that has commits. A repo that is not empty and has a supported stack ignores `--declared docs`. A repo whose manifest records another stack from an earlier run gets neither the option nor the build, because nothing migrates its `mise.toml` or retires the owned workflows that `docs-repo` lacks. A re-run reads the choice from `.github/ci-setup.json` only when that manifest records the shape `docs-repo` with `declared_stack` `["docs"]`; a Declared stack of `docs` from the empty-repo question does not cover code added later, and such a repo stops with the offer again.

## Jobs

- Public layout: `classify`, `lint`, `workflows`, `ci-ok`. No `test` or `e2e` job.
- Private layout: `check`, `ci-ok`.
- `lint` runs `secrets` and `lint-docs` on every change. With the `code` flag it also runs `lint-shell` and `lint-skills`.
- The Classifier sets the `code` flag for shell files, `bin/**`, and every `SKILL.md`, `references/**`, `scripts/**` and `skills/**` path. `**/skills/**` covers the files that a `SKILL.md` links to, such as `.agents/skills/<name>/features/desktop.md`, and extensionless scripts in a skill directory, so `lint-skills` checks the links again when one of them changes. `requires.code` lists `**/skills/**` too, so a repo whose only such file is a script under `skills/` keeps the flag. A skill outside a `skills/` directory needs its own pattern under `code` in `.github/ci/classify.json`; add it by hand.

## Tasks

| Task | Tool | Notes |
|---|---|---|
| `secrets` | gitleaks CLI | `gitleaks git` over the PR range when the Classifier gives a base, with `--log-opts="--remerge-diff ${SCAN_BASE}..HEAD"`: `--remerge-diff` (git 2.36 or later) gives each merge commit a patch of its conflict resolution and other changes beyond the automatic merge, so a secret that only a merge adds is scanned. A `git log -n 0` probe of the same range runs first, because gitleaks exits 0 when `git log` fails; `gitleaks dir` on push and when the base is missing |
| `lint-docs` | markdownlint-cli2 | `markdownlint-cli2 '**/*.md' '#**/node_modules'`. The seeded `.markdownlint-cli2.yaml` sets `gitignore: true` and turns MD013 and MD041 off. It also turns MD033 and MD040 off for prompt files only (`prompts/**` and `**/*.prompt.md`, the prompt paths that discover knows), so a lint fix never rewrites a tag or a bare fence that the model reads; every other rule still applies there. This `overrides` block needs markdownlint-cli2 0.23.0 or later. For each symlinked directory whose real target in the repo holds Markdown (`facts.markdown_symlinks`, for example `.claude/skills/demo` pointing to `.agents/skills/demo`) it adds `ignores`, so the lint reads that Markdown once, through the real path. A real directory at that path stays linted, and so does a link to a target that is outside the repo, gitignored or without Markdown |
| `lint-shell` | shellcheck, then `shfmt -d` | shellcheck reads the tracked `*.sh` and `*.bash` files. shfmt checks the files that `shfmt -f=0 .` detects (also by shebang) and that `git ls-files -z --cached --others --exclude-standard` lists: the tracked files and the untracked files that no ignore rule matches. So a script in a gitignored directory, such as another agent worktree under `.claude/worktrees/`, or inside a submodule, does not fail the local Gate. The NUL-ended lists keep a file name such as `café.sh` unquoted, and each path gets the prefix `./`. A file name with a line break is not supported. Two probes run first (`shfmt -f .` and `git rev-parse --is-inside-work-tree`), so the task fails when shfmt or git cannot run; the pipeline alone would pass with an empty list |
| `lint-skills` | `node .github/ci/lint-skills.mjs` | No dependencies. Checks each `SKILL.md`: frontmatter delimiters, `name` equals the directory (not checked for a root `SKILL.md`, whose checkout directory name differs between CI and a clone) and matches `^[a-z0-9]+(-[a-z0-9]+)*$` (1 to 64 characters), `description` 1 to 1024 characters, and every relative link target exists. At the top of a git work tree it lints only the files that `git ls-files --cached --others --exclude-standard` lists, so a gitignored `SKILL.md` (for example under `.claude/worktrees/`) is skipped; elsewhere it walks the tree |
| `lint-workflows` | actionlint, `zizmor --offline`, `gh actions-lock --verify` | Every shape has it |

## Rules

- Do not use super-linter or MegaLinter. Their bundled versions differ from `mise.toml`.
- External link checks belong in the nightly Tier, not in PR CI.
- A large bats suite gets its own job. This version does not generate one.
- A prompt repo with an eval package needs an evals workflow. That is out of this version.

## Canary cases

`a` clean (a valid shell script), `b` lint error (a shellcheck error, SC2045), `e` docs-only. Case `b` does not run while the render report lists `code` in `jobs.forced_off_flags`; report it as not run (unproven).
