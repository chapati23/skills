# Hosted runners

Purpose: the runner labels, limits and costs that shape the job graph.

Re-check before quoting: every price, limit and label mapping below was verified on 2026-11-25. GitHub changes them with short notice. Check the GitHub docs and the runner-images README before you quote a number to the user.

## Labels

| Job | Label in this version | Why |
|---|---|---|
| `classify` | `ubuntu-slim` | 1 CPU, 5 GB RAM, 15-minute hard limit, no Docker daemon. Enough for the Classifier |
| `lint`, `test`, `e2e`, `workflows`, `check` | `ubuntu-24.04` | An explicit label, so an image migration does not change the job |
| `ci-ok` | `ubuntu-latest` | Owner decision. It runs only `jq`, so a label migration cannot change its result |

- `RUNNERS` in `scripts/lib/render-workflows.mjs` holds these labels.
- Open item: the report recommends `ubuntu-26.04` for heavy jobs, because `ubuntu-latest` moved to 26.04 in the runner-images README (migration from 2026-10-19). The docs.github.com table still mapped it to 24.04 on 2026-11-25. The templates use `ubuntu-24.04` until this is resolved.
- Never generate `ubuntu-22.04` (deprecated from 2026-09-17, retired 2027-04-17), `macos-14` or larger-runner labels.
- Never rely on image defaults for language versions. `jdx/mise-action` installs the pinned toolchain from `mise.toml`.

## Limits (verified 2026-11-25)

| Limit | Value |
|---|---|
| Concurrent hosted jobs, Free | 20 per account, 5 of them macOS; further jobs queue |
| Job execution time | 6 hours; the default `timeout-minutes` is 360 |
| `ubuntu-slim` job | 15 minutes |
| Workflow run lifetime | 35 days; 50 re-runs per run |
| Workflow file size | 500 KB |
| Actions cache | 10 GB per repo; entries idle for 7 days are evicted |
| Artifact retention | 1 to 90 days on public repos, 1 to 400 on private; default 90 |
| `GITHUB_TOKEN` rate | 1,000 REST requests per hour per repo |

A public PR run uses 3 to 6 `ci.yml` jobs, plus CodeQL default setup (one job per detected language, `actions` included) and dependency review. It holds about 6 to 7 slots at its peak.

## Costs (verified 2026-11-25)

| Item | Public repo | Private repo on Free |
|---|---|---|
| Standard hosted minutes | Free, unlimited | $12 of included compute per month; usage stops at the limit without a payment method |
| VM size, Linux | 4 vCPU, 16 GB | 2 vCPU, 8 GB |
| Rounding | No cost effect | Each job rounds up to a whole minute |
| Linux x64 | Free | $0.006 per minute |
| Linux arm64 | Free | $0.005 per minute |
| `ubuntu-slim` | Free | $0.002 per minute |
| Windows | Free | $0.010 per minute |
| macOS | Free | $0.062 per minute |
| Artifact and Packages storage | — | 500 MB; $0.25 per GB-month above |

Budget arithmetic (not a GitHub figure): $12 buys about 2,000 Linux x64 minutes. A run with two 4-minute jobs and a 1-minute `ci-ok` costs 9 minutes, so about 220 such runs fit in a month. Each title or body edit of a PR runs the whole `ci.yml` again (`general.md`, "Title and body edits"), and on a private repo that run is billed like a push to the PR.

Canary estimate for the confirmation on a private repo: runs times jobs times rounded minutes times $0.006. No script prints it: compute it from this section. On 2026-12-14 every live job of a small private Python repo took under one minute (17 to 24 s for `check`, 3 to 5 s for `ci-ok`), so each rounded up to 1 minute. An estimate of 3 rounded minutes per job is then an upper bound.

Billed minutes cannot be read back with the usual owner token (seen on 2026-12-14, private repo on Free): `GET /repos/<o/r>/actions/runs/<id>/timing` returned 0 billable milliseconds for every job of 8 runs, and the billing usage API (`GET /users/<login>/settings/billing/usage`) answered 404 because it needs the `user` scope.

GitHub also starts runs that the plan, the per-event job counts and the canary estimate do not list (seen on 2026-12-14 in a private Python repo on Free, all with event `dynamic` on hosted runners):

- Turning on Dependabot alerts (settings step `vulnerability-alerts`) started one "Dependency Graph" run on the default branch (one job, 62 s).
- The merge of the Setup PR, which adds `.github/dependabot.yml`, started two "Dependabot Updates" runs on the default branch at once, one per entry. Each later scheduled update of an entry runs the same way (not timed live).

Whether these runs are billed could not be read back (see above). GitHub documentation (read 2026-12-14) says they are not: "Running Dependabot on standard GitHub-hosted or self-hosted runners does not count towards your included GitHub Actions minutes" (https://docs.github.com/en/code-security/concepts/supply-chain-security/dependabot-on-actions), and Dependabot graph jobs, which GitHub runs for Go and Python, do "not incur charges for GitHub Actions minutes", while automatic dependency submission for other ecosystems "counts toward your GitHub Actions minutes" (https://docs.github.com/en/code-security/concepts/supply-chain-security/dependency-graph-data).

## Schedules

- GitHub disables scheduled workflows in a public repo after 60 days without repository activity. Re-enable with `gh workflow enable nightly.yml`. Never add bot commits to keep a repo active.
- Schedules at the start of an hour are delayed or dropped. Use an off-hour minute.
