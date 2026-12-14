# GitHub facts

Step 3 of `SKILL.md` runs `scripts/remote.mjs`. The script reads facts about
one GitHub repository through `gh api`, with GET requests only. This file
defines each fact, each reason for `unknown`, and how to decide "required
before merge".

The script reports facts. It decides nothing that needs interpretation. It
does not match a required check name to a workflow job. You make that match.

## Facts

Every fact is a value or `{ "unknown": "<reason>" }`. The list `unknown`
repeats each unknown fact with its reason.

- `branch`: the branch whose rules were read. `source` is `default` (the
  default branch of the repository) or `flag` (the `--branch` value).
- `repository`: `default_branch`, `visibility`, `archived` and `fork`.
  `parent` is the OWNER/REPO of the parent of a fork, and `null` when the
  repository is not a fork. Under
  `merge`: `allowed_methods` (`merge`, `squash`, `rebase`),
  `auto_merge` and `delete_branch_on_merge`. GitHub returns the merge
  settings only to a login with write access.
- `rules`: the active ruleset rules of the branch. Several rulesets can
  apply, and their rules add up. The script reads one page of 100 rules.
  When GitHub has more, `rules` reads `unknown` with the reason
  `truncated`.
  - `pull_request.required`: a ruleset requires a pull request.
    `required_approving_review_count` is the highest count of those rules.
  - `required_status_checks.contexts`: every check name that a ruleset
    requires. `checks` gives each required check as `{ context, app_id }`:
    `app_id` is the `integration_id` of the rule, the one GitHub App whose
    check counts, and `null` when a check from any source counts. `strict`
    is true when a rule requires the branch to be up to date before the
    merge.
  - `force_push_blocked`, `deletion_blocked`, `merge_queue`: a rule of that
    type is active.
  - `other_types`: the types of the other active rules.
- `classic_protection`: branch protection, the older mechanism.
  `protected` and `required_status_checks` come from the branch, which any
  login with read access can see. `protected` is `protection.enabled` of
  the branch: the `protected` flag of the branch is also true for a branch
  that only a ruleset covers. `required_status_checks.checks` gives each
  required check as `{ context, app_id }`, as for rules; it reads
  `unknown` (`not-returned`) when GitHub lists the names without it.
  `details` comes from the protection endpoint, which needs admin access. `details` is `null` when the branch
  has no classic protection (`protected` is false).
  `details.pull_request_bypass` is true when the pull request rule names
  users, teams or apps that may skip it
  (`bypass_pull_request_allowances`), also when `enforce_admins` is
  true; it is `null` when no pull request is required, and `unknown`
  (`not-returned`) when the response has no such list.
  `details.force_push_blocked` and `details.deletion_blocked` read
  `unknown` (`bad-response`) when the response gives no boolean for the
  setting.
- `ci_runs`: the newest N completed workflow runs with the event
  `pull_request`, one page. `sample` gives N (`requested`), the runs
  returned and `total_count`. Per workflow file: `runs`, `conclusions`
  (`none` for a run without one), `duration_seconds` and `reruns` (runs
  with `run_attempt` above 1). A duration is the time from the start of the
  last attempt to the last update of the run. `median` and `p90` are
  nearest-rank values over the `measured` runs.
- `not_read`: the fixed list of what the script does not read.

Rulesets and classic protection are separate. A branch can have both. Use
the union of the two lists of required checks.

The GitHub Actions app has the id 15368. A required check with that
`app_id` counts only when GitHub Actions reports it.

## Reasons for unknown

| Reason | Meaning |
| --- | --- |
| `gh-missing` | `gh` is not installed or not on PATH. No call was made. Every fact reads this reason. |
| `unauthenticated-401` | `gh` is not logged in, or GitHub refused its token. Every fact reads this reason. |
| `refused-403` | GitHub refused the request. |
| `plan-limit` | The plan does not offer the feature for this repository. A private repository on a free plan gives this for rulesets and protection. |
| `rate-limited` | The API rate limit is used up: HTTP 429, or a 403 with no request left or with a `Retry-After` header (a secondary rate limit). |
| `not-found-404` | Not found, or the login lacks the permission to see it. For classic protection details, a login without admin access gets this. |
| `http-error` | Another HTTP error. |
| `timeout` | `gh` did not answer within 20 seconds. |
| `gh-failed` | `gh` failed before it printed an HTTP status. |
| `bad-response` | The response was not the JSON shape that the script expects. |
| `not-returned` | The response holds no value for the field. |
| `no-branch` | The branch is unknown, because the repository could not be read. |
| `truncated` | The response has more pages than the one page that the script reads. |

An unknown fact is never "no protection" and never "no rule". `plan-limit`
says that the login could not read the setting; it does not say that the
branch has no rule.

## Required before merge

Decide this for each baseline check whose confirmed result of step 2 is "runs
on every pull request".

When the repository of the facts is not `repo.github` of step 1, every
result is `cannot tell`, with the reason "the facts describe
<OWNER/REPO>, not the repository of the checkout". This happens when the
request names another repository, when you read the parent of a fork, and
when `repo.github` is null. The workflow files of the checkout do not
say which jobs run in that repository. Otherwise:

1. Find the job that runs the check: the workflow file and the job of the
   `run:` line that step 2 cited.
2. Find the check name of that job. GitHub names the check of a job by its
   `name:` value, or by its job id when the job has no `name:`. A matrix
   job adds its matrix values in parentheses, for example `build
   (ubuntu-latest)`. A job that a reusable workflow runs is named
   `<caller job> / <called job>`. A `name:` of the form
   `${{ <condition> && '<a>' || '<b>' }}`, with two string literals, gives
   `<a>` when the condition is true and `<b>` otherwise. Since
   2026-12-14 the ci-setup skill writes the literal name `ci-ok` for its
   `ci-ok` job. A setup built before that date can still carry this form:
   `${{ (github.event.action == 'edited' && !github.event.changes.base) && 'no CI run (title or body edit)' || 'ci-ok' }}`.
   Its condition is true only for a title or body edit of a pull request.
   So the check name of that job is `ci-ok` on every other event. This form
   is not harmless: GitHub reads a required check only in the newest check
   suite on the head commit, and the run of a title or body edit starts a
   newer suite that holds no `ci-ok`. A green pull request then stays
   blocked until the next push (seen live on 2026-12-14). Report the form
   with the result, and name the fix: run ci-setup again, which regenerates
   `ci.yml` with the literal name.
3. Compare that name with the required checks: the union of
   `rules.required_status_checks.checks` and
   `classic_protection.required_status_checks.checks`.
4. Write one result:
   - `yes`: a required check has the check name of that job, and its
     `app_id` is `null` or 15368 (GitHub Actions). When
     `rules.merge_queue` is true, `yes` also needs the event
     `merge_group` in the workflow of that job: a merge queue runs the
     required checks on that event. Without it, write `cannot tell`, with
     the reason "merge queue on, the workflow has no merge_group event".
   - `no`: both lists of required checks were read, and no required name
     is the check name of that job.
   - `cannot tell`: a required check has the check name of that job, but
     its `app_id` names another app or reads `unknown` (a check of the
     same name from GitHub Actions does not satisfy that rule); a required
     check has `inexact: true` (the script cut or cleaned its name, so the
     name cannot support an exact match); a list of
     required checks is unknown; the job name comes from an expression
     that step 2 does not resolve;
     or a required check is an aggregate job (for example "all checks
     passed") whose `needs:` you did not read. Also
     `cannot tell` when `rules.other_types` contains `workflows` or
     `code_scanning`: those rules require checks that the lists of
     required checks do not name. Give the reason under "Questions".

A required check that no workflow job produces can come from an app or from
an external CI system. Say so; do not count it as a match.

## Using the facts

- The facts describe the branch of the facts (`branch.name`). When it
  differs from `repository.default_branch`, make no statement about the
  default branch.
- Use only the `ci_runs` rows whose `path` is a workflow file that
  step 1 lists (`workflows`). Name the other rows "workflows not in the
  checkout": they support no statement about the CI of the repository.
- When `repository.fork` is true, the facts describe the fork, not the
  repository that receives the changes. Read the facts of
  `repository.parent` instead (step 3).
- No pull request is required when `rules.pull_request.required` is
  false and classic protection does not require one (`protected` is
  false, or `details.pull_request_required` is false). When `protected`
  is true and `details` is unknown, you cannot tell.
- Whether the branch accepts a direct push: when `rules.other_types`
  contains `update`, you cannot tell. That rule restricts pushes to the
  branch, and the script does not read who may still push.
- A failure rate is not a flake rate. A run can fail because the change is
  wrong. Report the counts, not a flake rate.
- `reruns` counts runs with a second attempt. A re-run can follow a flaky
  failure, or a fix outside the change; it is a signal, not proof.
- Durations of skipped and cancelled runs are short. Read the median with the
  counts by conclusion.

## The branch-rules recommendation

Step 5 of `SKILL.md` recommends `branch-rules` only in these two cases.
Name the case in the recommendation.

- Case (a), no pull request required: the facts were read (`rules` and
  `classic_protection` are not unknown, nor is `details` when
  `protected` is true), no pull request is required (see "Using the
  facts"), and `rules.other_types` holds no `update` rule. Recommend:
  require a pull request for the branch of the facts.
- Case (b), no required check: a pull request is required, both lists of
  required checks were read, both are empty, `rules.other_types` holds
  no `workflows` rule, and the facts describe the repository of the
  checkout. Recommend: require the gate check before merge. Without a gate
  command, name the jobs of the baseline tool checks.

Every other case is a question, not a recommendation. Write it under
"Questions":

- Required checks exist, but none has the check name of the job that runs
  the gate. Name those checks: one of them can be an aggregate job that
  depends on the gate job.
- A fact that decides a case reads `unknown`, or `rules.other_types`
  holds `update` or `workflows`. Name the fact and its reason.
- Step 3 was skipped. Name the reason.

When the gate check is already required, recommend nothing about branch
rules.

## Worked examples

These examples are invented.

- Facts: `rules` unknown (`plan-limit`); `classic_protection.protected`
  false. The workflow `ci.yml` runs `pnpm check` in the job `gate` on
  every pull request. Result for each baseline check that `pnpm check`
  runs: required before merge: cannot tell, because the rulesets could not
  be read. Ranking: no `branch-rules` recommendation. Questions: "Does a
  ruleset require the check `gate` on `main`? The plan of the account
  hides rulesets from the API."
- Facts: `rules.pull_request.required` true;
  `rules.required_status_checks.contexts` is `lint`;
  `classic_protection.protected` false. The facts describe the
  repository of the checkout. The job `lint` runs the linter; the check
  `lint` has `app_id` null. The job `test` runs `make check`, the
  gate. Result: lint, required before merge: yes. Tests, required before
  merge: no. Ranking: no `branch-rules` recommendation, because a check
  is required. Questions: "Does the required check `lint` depend on the
  gate job `test`? If not, require `test` before merge."
- Facts: `rules.pull_request.required` true; both lists of required
  checks are empty; `rules.other_types` is empty;
  `classic_protection.protected` false. The job `gate` runs `pnpm
  check`. Ranking: `branch-rules`, case (b): require the check `gate`
  before merge.
