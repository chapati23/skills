# Mode `canary`

This file holds the steps of SKILL.md "Mode `canary`".

1. When `<state>/discovery.json`, `<state>/plan.json` or the render report is
   missing, rebuild them as phase 11 says (the phase 1 discover command, with
   `--declared` from `declared_stack` in `.github/ci-setup.json` for an empty
   repo or a repo built with a Declared stack of `docs`, then the phase 2
   commands). While the Setup PR is open, that file is not on
   `origin/<default>`: read it with
   `git show origin/ci-setup/setup:.github/ci-setup.json`. Make no other
   change.
2. Remove what the earlier run left:
   `node <skill>/scripts/canary.mjs cleanup --all --repo <o/r> --state <state>/canary.json`.
3. Pick the base. When `.github/ci-setup.json` exists on `origin/<default>`
   (`git fetch origin`, then `git cat-file -e origin/<default>:.github/ci-setup.json`),
   the Setup PR merged and the base is `<default>`. Otherwise, when
   `gh pr list --head ci-setup/setup --state open` lists the Setup PR, the base
   is `ci-setup/setup`. When neither holds, stop and report that nothing is set
   up yet to prove.
4. Run the cases of phase 9 with that base in `--base`. Leave `--branch` at its
   default (`ci-setup/canary`): the first `start` creates it from the base.
   Case `f` needs `--owner-session`.
5. Clean up as phase 9 says. Report as phase 10 says, without the request to
   merge the Setup PR.
