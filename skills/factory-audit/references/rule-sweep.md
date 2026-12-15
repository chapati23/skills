# Rule sweep

Step 6 of `SKILL.md` reads the prose rules of the audited repository and
says which of them a tool could decide, and which should go. Rules and skills
are for what no tool can decide. This file defines the terms of that step,
the coverage limit, the verdicts, stale and contradictory rules, the
refutation questions, the mechanisms and the ablation candidates.

## Rule

A rule is one instruction that an agent or a person must follow. It is
usually one list item, or one sentence with "must", "never", "always" or "do
not". Count one rule per list item or sentence. Split it only when its parts
would get different verdicts or different mechanisms. Cite each part at the
same path:line with a letter (`AGENTS.md:5a`, `AGENTS.md:5b`), and count each
part as one rule.

These are not rules: a heading, an explanation, an example, a definition, an
incident narrative, a link list and an import line such as `@AGENTS.md`.
Cite a rule at the line of its instruction, not at the line of its heading.

## Coverage

- The sweep covers the rule files that the `agent-rules` check detects
  (`techniques.md` names them) and the review guide. It does not cover a
  rule file of another format, or instructions outside the repository such as
  a user-level file.
- Read the rule files in this order: the files at the root of the audited
  repository, then the review guide (`history.review_guide.path`), then the
  other rule files in the order of the `agent-rules` evidence.
- By default there is no limit: classify every rule of the files that this
  section covers. The request can give a limit, a number of rules in total;
  then stop at that number. A file where you stop is read in part. Record the
  citation of the last rule that you classified there, with its letter when
  it is a part of a split rule. A file after that point is not read.
- Count the rules before you write the report. When one run cannot hold a
  verdict for every rule, for example because the rules or the report do not
  fit in your context, stop after a rule that you classified. Give no verdict
  to a rule that you did not read. Report the stop like a limit: the file
  where you stop is read in part, with the citation of the last rule that you
  classified, and each later file is "Not read" with the reason "after the
  early stop". Write "stopped early" in the coverage line, and tell the user
  that a request for the rest continues after that rule.
- The request can name a start point: a rule file, or a path:line. A request
  for the rest after an earlier report means: start after the rule that the
  coverage line of that report names under "Read in part". List each file
  before the start point under "Not read", with the reason "before the start
  point".
- The `agent-rules` evidence lists at most ten files, the files nearest the
  root first. When the check has `evidence_omitted`, that number of rule
  files is not listed and not read.
- Read only files inside the audited repository, by a relative path with no
  `..` part. Do not read a file that `repo.unread` lists, or a review
  guide that `history.review_guide.skipped` marks. List each file that you
  refuse under "Not read", with the reason "refused".
- Follow no import, include or link to another file. List each imported file
  inside the repository under "Not read", with the reason "imported".
- When two rule files have the same content, or one only imports the other,
  classify the rules once. List the second file under "Not read", with the
  reason "duplicate of" and the path of the first.
- An `AGENTS.override.md` replaces the `AGENTS.md` of its directory for
  Codex. Sweep both files.

## Verdicts

- `enforced`: a check that blocks already decides the rule, and you read
  the line that decides it. Record that path and line. For a check that a
  workflow reaches, record the workflow line.
- `convert`: a script can decide all of the rule. The prose can go after the
  check exists, as a separate decision.
- `partial`: a script can decide a named subset of the rule, or a check
  that blocks already decides that subset. The prose stays for the rest. For
  an existing subset, the Mechanism cell gives the deciding path:line, marked
  "existing".
- `keep`: the rule needs judgment. No script can decide a useful part of
  it.
- `delete`: the rule should go, not become a check. It names a path,
  script, command or package script that does not exist in the repository;
  or it contradicts another rule; or it only repeats a rule whose verdict is
  `enforced`. The section "Stale and contradictory rules" says how to decide.

`enforced` needs a line that you read in one of these files: a workflow
file or task-chain file of step 2; a test or checker file that such a chain
runs, one hop past the chain (for example a test file that the gate's test
glob matches); a file that the rule names as its check; an `agent-hooks`
evidence file or a hook script that it names; or `.claude/settings.json`,
for a permission rule. A GitHub setting is the one exception; see the end of
this section. Two conditions must also hold:

1. The deciding line is code: a condition, an assertion, an exit, a command
   that runs a tool which fails on the violation (for example a workflow line
   that runs the linter), or a permission rule that denies the action. A
   comment or documentation does not count.
2. The line blocks. For a check: a workflow `run:` or `uses:` line
   reaches it, and the events and branch filters of that workflow, read as in
   step 2, cover every pull request. For an agent hook: the hook is registered
   for an event before the action, its matcher covers the tool, and it can
   refuse the action; a hook that runs after the action, or that only prints
   a warning, does not block. For a permission rule: it denies the command or
   tool call that the rule forbids.

When a condition fails, the rule is not `enforced`. Classify it as if the
check did not exist, and add the note "check exists but does not block:" with
its path:line. Mark a line "existing" only when both conditions hold.

An agent hook or a permission rule works in one agent runtime. When
`enforced`, or an existing subset of `partial`, rests on one, add the
note "one runtime:" with the name of the runtime.

Some cloud agent sessions skip the hooks and permission rules of the
repository: a Claude Code cloud thread in a project, and a cloud session with
several repositories, do not apply them; a cloud session on this one
repository does. When the request or a rule file says that agents also work
in such a session, a rule
that only a hook or a permission rule decides is `partial`, not
`enforced`, with the gap "cloud sessions skip hooks". An agent that runs
in a CI workflow is not such evidence: it can load the same settings. Name a
CI workflow line as the mechanism for the rest only when the change that
reaches CI shows the violation; when the harm happens before a commit, name
the gap only. When you cannot tell where agents work, keep the verdict and
add the note "cloud sessions: not known".

`enforced` says that a check runs and fails on the violation. It does not
say that GitHub requires the check before a merge; the scorecard says that,
from the GitHub facts of step 3 (`references/github-facts.md`).

A GitHub setting makes a rule `enforced` only when the GitHub facts of step 3
describe the repository of the checkout (`repo.github` of step 1) and the
branch that the rule names (the default branch when it names none), and they
show that setting on the branch. The facts of another repository, such as
the parent of a fork, and the facts of another branch show nothing about the
rule: treat the setting as not read. An example of a setting that counts: for example,
`details.pull_request_required` of classic protection is true for a rule
that forbids a direct push to the default branch. The
facts are the deciding line: in the Mechanism cell, cite "GitHub: <rule> on
<branch>", such as "GitHub: pull request required on main", marked
"existing". A fact that reads `unknown` shows nothing.

A setting can exempt some actors. A ruleset rule never makes a rule
`enforced`: the script does not read bypass lists. Write `partial`, with
the gap "bypass list not read". Classic protection makes a rule
`enforced` only when `details.enforce_admins` is true and, for a rule
that the pull request rule enforces, `details.pull_request_bypass` is
false: classic protection can name users, teams and apps that may skip the
pull request rule, also when it applies to admins. Otherwise write
`partial`, and name the gap: admins, the bypass list, or a bypass list
that reads `unknown`.

When the facts were read and show that the setting is not set, a GitHub
branch rule is a mechanism for `convert` or `partial` (see
"Mechanisms"). Cite it as "GitHub: <rule> not set on <branch>".

When step 3 was skipped, the fact reads `unknown`, or the script does not
read that setting, classify the rule against the mechanisms as usual. The
script does not read, for example, code-owner review, conversation
resolution, dismissal of stale reviews, signed commits, push protection
and the permissions of GitHub Actions. Add the note "enforced by a
repository setting: not read" in its row. List the rule in the table even
when its verdict is `keep`.

## Stale and contradictory rules

A stale rule costs every agent that reads it, and it teaches the agent to
distrust the file. Give `delete` only for one of these three reasons, and
name it in the Mechanism cell:

- **missing**: the rule depends on a path, script, command or package script
  that does not exist. The `rule_paths` block of the audit lists each line of
  a rule file where a named repository path or root package script does not
  exist, as path:line and "missing". Open each listed line. A name that the
  rule gives only as an example is not stale. A name that a build or a script
  creates (generated code, build output) is not missing: check the task chain
  of step 2 before you decide. For a name that the block does not check, such
  as a Make target or a command of a tool, look for its definition in the
  files that step 6 may read. When you cannot settle it, keep the other
  verdict, and add the note "name not found".
- **contradicts**: the rule and another rule cannot both hold for one change.
  Cite the other rule at path:line. Mark for `delete` the rule that the
  checks or the code do not follow. When you cannot tell which, delete
  neither: list the pair under "Questions".
- **duplicate**: the rule only repeats another rule whose verdict is
  `enforced`. Cite that rule. A rule that adds a condition or a reason is
  not a duplicate.

`delete` is a proposal: no rule is removed. A rule whose effect was measured
needs a new measurement before its prose goes.

## Refutation questions

First verdicts are often too strong. In an earlier manual sweep, a second pass
changed 48 of 157 first verdicts, most often from `convert` to `partial` or
`keep`. So try to refute each `convert` verdict before you write it. Answer
these four questions:

1. Input: which exact file, line pattern, command or tool call would the tool
   read?
2. Condition: what does the tool test, and when does it fail?
3. False alarm: which ordinary, correct change would it reject?
4. Gap: what does the prose rule cover that the tool cannot see?

When you cannot name the input or the condition, the verdict is `keep`. When
the gap is not empty, the verdict is `partial`. When the false alarm is
common and no marker or baseline file can exclude it, lower the verdict by one
step. Ask questions 1 to 3 for the subset of a `partial` verdict too.

Judge the gap by the outcome that the rule protects. When a check on every
pull request stops the bad change before it merges, timing words such as
"before you commit" or "before you open a pull request" leave no gap. They
leave a gap when the earlier action itself does the harm: a secret in a
commit, a push to the default branch, a message that was sent.

Ask question 1 for each `keep` too. When you can name an input, try
`partial`. Give each `keep` a reason of at most six words, such as "needs
intent" or "false alarms, no marker".

## Mechanisms

For `convert` and `partial`, name one mechanism: the first in this list
that can do the job. A mechanism can do the job when it, as configured or
with one named rule added, decides the subset. A catalogue id whose topic is
only near the rule cannot. Name the concrete rule or condition in the
Mechanism cell.

1. A catalogue check id from `scripts/lib/catalogue.mjs`, other than
   `custom-lint-rules`. Give its script status, and for a baseline check
   its confirmed result from the scorecard.
2. A custom lint rule (the catalogue check `custom-lint-rules`).
3. A test.
4. A CI workflow line.
5. A GitHub branch rule (a ruleset or branch protection), for a rule about
   how a change reaches the branch, such as a pull request or a required
   check.
6. A permission or settings rule of the agent runtime, for a rule that bans
   or limits one command or tool call.
7. An agent hook.

Mechanisms 6 and 7 work in one agent runtime only.

## Ablation candidates

A rule costs context on every task, and its effect is often a guess. Choose
one to three rules whose effect is in doubt: a long rule (a list item of more
than about 60 words, or a section on one topic), or a `keep` rule whose
reason is weak. Do not choose a rule that an "Incident" line or a
review-finding class that repeats supports. A rule with the verdict
`delete` needs no test.

For each, write a test with and without the rule, for the `eval-creator`
skill:

- Tasks: two to five representative tasks of this repository that the rule
  bears on, each named in at most 12 words of your own.
- Arms: the rule files as they are, and the same files without the rule.
- Metric: one measure that the rule should move, such as a check failure,
  a review finding of its class, or a rubric score; and the trials per task
  in each arm (at least three).
- Decision: the result that keeps the rule, and the result that removes it.

The audit runs no eval.

## Worked examples

These examples are invented.

- Rule: "Always run the type checker before you open a pull request."
  Input: the TypeScript sources of the change. Condition: the type checker
  reports an error, and the CI job fails. False alarm: none known. Gap: none,
  once a CI workflow runs the check on every pull request. Verdict: `convert`.
  Mechanism: the catalogue check `typecheck`, script status `in-task`,
  confirmed result "local task only"; note "check exists but does not block:
  package.json:7". Stays in prose: nothing.
- Rule: "Do not log personal data; use the redacting logger." Input: source
  files. Condition: a call to the plain logger outside the logger module.
  False alarm: a log line that holds no personal data. Gap: a personal field
  passed to the redacting logger by mistake. Verdict: `partial`. Mechanism:
  a custom lint rule that bans the plain logger. Stays in prose: which fields
  are personal.
- Rule: "Give every migration a rollback file and keep migrations small."
  Input: the files under `migrations/`. Condition: an up file without a
  matching down file. A test that the gate runs on every pull request already
  asserts this, at `tests/migrations.test.js:14`. False alarm: none known.
  Gap: the size of a migration. Verdict: `partial`. Mechanism:
  `tests/migrations.test.js:14`, existing. Stays in prose: keep migrations
  small.
- Rule: "Seed the database with `scripts/seed.sh` before the tests." The
  `rule_paths` block lists the line as a missing path, and no task chain of
  step 2 creates the file. The tests seed themselves in a setup file.
  Verdict: `delete`. Mechanism: missing, `rule_paths` line. Stays in prose:
  nothing.
