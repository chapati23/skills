# Limits

What the scripts of this skill and the rule sweep cannot read or decide.
The section "What this audit cannot say" of the report names the limits that
apply to one audit. A step number names a step of `SKILL.md`.

- `scripts/audit.mjs` reads files only. GitHub settings and CI runs come from
  `scripts/remote.mjs` (step 3). Neither reads the deployment strategy.
- `scripts/remote.mjs` reads with the permissions of the local `gh` login.
  The merge settings need write access, and the classic protection details
  need admin access; without them they read `unknown`. A private repository
  on a free plan returns `unknown` (`plan-limit`) for its rulesets.
- `scripts/remote.mjs` reads one page of CI runs: the newest completed
  `pull_request` runs, 50 by default and at most 100. It reports a failure
  rate, and a failure rate is not a flake rate. A duration is wall time from
  the start of the last attempt to the last update of the run.
- It reads GitHub Actions workflows only. It detects GitLab CI, CircleCI,
  Buildkite, Azure Pipelines, Jenkins, Travis CI and Bitbucket Pipelines, but
  does not read them.
- The script follows no reference: not `npm run x`, not `make x`, not a
  script path, not an action. The wiring is your confirmed result from step 2.
  The report says which results you confirmed by reading.
- A command that continues over several lines with a backslash is cited at its
  first line, which can be an `env` assignment and not the line that names
  the tool. Open the cited file and read the lines that follow.
- Of a workflow it reads only the values of `run:` and `uses:`. A command
  that a step passes to an action through `with:` is not read.
- It knows TypeScript and JavaScript, Python, Rust and shell, and the tools
  that the catalogue names. A tool that the catalogue does not name is not
  detected; that is a limit of the audit, not proof that the check is
  missing.
- It matches text. An invocation that does not fail the build still matches,
  such as a formatter that rewrites files. Step 2 decides.
- A language counts when the repository has one of its manifests
  (`package.json`, `pyproject.toml`, `Cargo.toml`, and the like) or at
  least three of its source files. Shell has no manifest, so it needs three
  `.sh` or `.bash` files. A lone helper script adds no language and no
  gap.
- It ignores paths under directories named `fixture`, `fixtures`,
  `testdata`, `__fixtures__`, `vendor` or `node_modules`, and under
  `evals/<name>/cases`, `evals/<name>/keys` and `assets/templates`. It
  does not scan directories named `.git`, `node_modules`, `vendor`,
  `.venv` or `target`. The "Not read" list counts or names them.
- It finds fix commits and reverts by their subjects. A repository that does
  not start fix subjects with "fix" shows few fixes.
- The script runs git to list files and to read the history. It turns off
  the global and system config and lazy fetch, but git still reads the
  repository's own config. It does not read the history of a partial clone,
  because git could fetch through the remote; `history.available` is then
  false.
- It reads at most 300 shell scripts as task sources. With more, the rest
  count as unread: the report is incomplete (exit 2) and names them.
- The rule sweep has no default limit; the request can give one. A sweep
  that cannot finish in one run stops early and says so. In a pilot
  on one repository (2026-12-10, Opus 5.5, two trials for each request), an
  audit took 9 min 31 s on average when it classified 283 to 295 rules, and
  4 min 28 s when it stopped at 80 rules. No longer sweep was measured. The
  sweep reads only the rule files that the script lists
  (at most ten) and the review guide. It does not read a rule
  file of a format that the catalogue does not name, agent instructions
  outside the repository, or GitHub settings beyond the facts of step 3. Its
  verdicts are your reading of the text, not checked by a second reviewer; no
  check is written or run.
- The suppression count matches comment text in TypeScript, JavaScript,
  Python, Rust and shell source files, one count per kind and line. A marker inside a string
  counts too, and a suppression in a config file (an ESLint override, a Ruff
  per-file ignore) does not. It reads at most 20000 source files within 20
  seconds, and skips a file larger than 256 KiB. A file that it skips makes
  the count a floor, and the "Not read" list says so.
- The rule-path check reads the code spans and link targets of the rule
  files that the `agent-rules` evidence lists and of the review guide. It
  checks repository paths and the scripts of the package.json nearest above
  each rule file, in at most ten rule files and the review guide. It does
  not check a Make target, a tool command or a path with a placeholder, and
  it reads a path that a `.gitignore` ignores as present. A generated file
  that no `.gitignore` names reads as missing until it is built. It stops
  after 10 seconds, and the "Not read" list then names where it stopped.
- It applies no fix and writes no file.
