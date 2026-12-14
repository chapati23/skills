# CI setup

The vocabulary of the `ci-setup` skill. The skill reads a new GitHub repository, builds GitHub Actions CI that fits it, applies the matching repository settings, and proves that the CI behaves as intended.

## Language

**Gate**:
The single command (`mise run check`) that runs the same checks locally and in CI. Agents run it before they push.
_Avoid_: check script, full check

**CI-OK**:
The always-run job named `ci-ok`. It runs under that literal name on every event, a title or body edit of a PR included (`references/general.md`, "Title and body edits"). It is the only required status check. It passes when every needed job passed or was skipped on purpose.
_Avoid_: gate job, aggregate job

**Tier**:
One of three levels of checking: the fast tier on every pull request, the full tier after a merge to the default branch, and the nightly tier on a schedule.
_Avoid_: stage, level, lane

**Change flag**:
A true or false value for one layer of checks, such as code, end-to-end tests, docs, or workflows. It says whether the files changed in a run make that layer's jobs necessary.
_Avoid_: filter, path filter

**Classifier**:
The script that turns the list of changed files into change flags. A file it does not recognize turns every flag on.
_Avoid_: detector, path filter

**Declared stack**:
The languages the user states for an empty or nearly empty repository. Their jobs stay skipped until matching files exist. For a repository with code that this version cannot check, the user can declare `docs`: the skill then builds the docs checks only and reports the code as unchecked.
_Avoid_: guessed stack, anticipated stack

**Setup PR**:
The pull request that adds the generated CI files. The user merges it; the skill never does.
_Avoid_: init PR, bootstrap PR

**Canary PR**:
A throwaway pull request that the skill opens in the real repository with planted faults, to prove that CI turns red when it should and skips what it should. The skill closes it and deletes its branch afterwards.
_Avoid_: proof PR, test PR

**Agent account**:
A separate GitHub account that agents use to push branches and open pull requests, so that the owner's approval can be required for protected paths. It is the default for new repositories.
_Avoid_: bot user, service account
