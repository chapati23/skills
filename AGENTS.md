# Repository rules

This repository holds agent skills. Each skill lives at `skills/<name>/SKILL.md`, where `<name>` equals the directory name.

## Public readership

This repository is public. Do not commit:

- Internal hostnames or private repository names.
- A real person's machine paths (for example `/Users/<name>/...`) or home directory contents.
- Incident notes or postmortems tied to a specific person or machine.
- Model-routing rules that are personal preference rather than a fact about the skill's own behavior.
- Credentials, tokens, secret references, chat IDs, or private e-mail addresses.

Use generic examples instead, for example `~/code/my-skills`. `scripts/leak-check.sh` checks the common shapes of private data. It cannot find every private detail, so review each change for this rule too.

The leak check's private-name rule compares each word with a list of SHA-256 digests. This repository ships no digests, because an unsalted digest of a short word can be found by guessing. The owner keeps a private digest file outside this repository and names it in the environment variable `LEAK_CHECK_DIGESTS` (one lowercase hex SHA-256 per line; `#` starts a comment). When `LEAK_CHECK_DIGESTS` names a file that cannot be read, the check exits 2. CI does not set the variable, so CI runs the generic rules only.

## Changes

- Make every change on a branch and open a pull request. Do not push directly to `main`.
- A pull request needs a green CI run before it is ready.
- Do not merge a pull request, or enable auto-merge, without the owner's explicit approval for that pull request.
- Keep related fixes in separate commits and list them in the pull request body.

## Third-party skills

Some skills come from other repositories. `docs/third-party-skills.md` records each source and the sync procedure.

- Keep the upstream `LICENSE` and `NOTICE` files in the skill directory.
- Keep the upstream file layout, so that a 3-way merge with upstream stays small.
- Mark each local change to upstream text as a local edit or a local addition.

## Shell scripts

- A tracked `.sh` file holds at most 500 lines.
- A shell function holds at most 50 lines.

`scripts/check-shell-size.mjs` enforces both limits. `scripts/shell-size-baseline.txt` holds exemptions; it holds no rows, and new rows are not allowed.

## Checks

Run `npm ci` once per checkout. It installs the shell parser that the size check needs. Then run each check from the repository root:

```bash
node scripts/validate-skills.mjs        # frontmatter and layout of every skill
bash scripts/test-skills.sh             # every skill's own tests
npm run test:scripts                    # tests of the scripts in scripts/
git ls-files -z '*.sh' | xargs -0 shellcheck -S warning
node scripts/check-shell-size.mjs       # shell file and function sizes
python3 scripts/check_malicious_skills.py  # hidden loaders in tracked files
bash scripts/leak-check.sh              # private-data shapes in tracked files
gitleaks dir --redact=100 .             # secrets
```

CI runs the same checks on every pull request and on every push to `main`. In CI, the leak check runs the generic rules only; the private-name rule needs the owner's list through `LEAK_CHECK_DIGESTS`.

`scripts/check_malicious_skills.py` fails on an installed package that is committed in a `node_modules` folder, on a file that unpacks an encoded string and runs code from a string, and on text that orders the agent to run a script at install time. It has no exemption list. The script and its tests in `scripts/tests/check-malicious-skills/` are byte-identical copies from [mento-protocol/agents](https://github.com/mento-protocol/agents): change them there, then copy them, never edit the copies. The `Malicious skills` workflow runs the check on every pull request and compares the copies with the source every week. On a pull request it runs that pull request's own copy, so review a change to these files with that in mind.

The skill tests that need actionlint, shfmt, markdownlint-cli2, gitleaks, cast or puppeteer-core skip on the hosted CI runner. They run in a local check where those tools are installed.

A local `gitleaks dir` after `npm ci` also scans `node_modules/`.
