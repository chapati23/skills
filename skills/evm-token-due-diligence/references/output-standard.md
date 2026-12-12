# Output standard, ratings, and the evidence ledger

Load when: writing any conclusion, rating, report, or manifest.

## Verdict first

Open with one direct, conditional sentence that answers the user's actual
question. Name the requirement the verdict is measured against.

Examples of acceptable verdict shapes:

- "GO under a requirement that canonical LP principal cannot be removed by a
  single key at the pinned block; NO-GO if the requirement includes exit at
  the top-10 holder size, where the quoted degradation is 38%."
- "The vault holdings are not proven to originate from LP fees: 61% of
  inflows reconcile to `Collect` receipts, 39% arrive from an unlabeled
  funder."
- "Unknown: the RPC pruned state before block N, so launch-cohort accounting
  could not be completed. No conclusion about launch integrity is offered."

Never write an unconditional "safe". Never imply that a favorable review
predicts returns. The validator rejects verdicts that use unconditional
safety or return language.

## Bounded language

Use sentences that carry their own limits:

- "No current executable removal path found at the pinned block."
- "Sellable at the tested sizes under the quoted state."
- "Unknown because historical state was unavailable."
- "NO-GO under the stated requirement for rug resistance."
- "Executed once at block N; this does not establish current sellability."
- "Locked at the pinned block; unlock is possible after timestamp T by address A."
- "Discovery covered blocks A to B; pools created outside that range were not searched."

Avoid: "safe", "rug-proof", "fully locked", "no risk", "verified" without
saying what was verified against what.

## Separate ratings

Rate each surface on its own. Do not average. A critical finding on one
surface stands even when every other surface is favorable.

| Surface | Key |
| --- | --- |
| Token controls | `token_controls` |
| Canonical LP-principal custody | `canonical_lp_principal_custody` |
| Side-pool removal risk | `side_pool_removal_risk` |
| Sellability and exit depth | `sellability_exit_depth` |
| Current concentration | `current_concentration` |
| Historical launch integrity | `historical_launch_integrity` |
| Admin, treasury, and reward custody | `admin_treasury_reward_custody` |
| Reward accounting and liveness | `reward_accounting_liveness` |
| Utility and redemption rights | `utility_redemption_rights` |
| External dependencies | `external_dependencies` |
| Development and disclosure | `development_disclosure` |

Rating values: `low`, `moderate`, `high`, `critical`, `unknown`. A rating is
a risk level, not a grade. `unknown` is a legitimate rating and requires a
reason. A favorable rating (`low`, `moderate`) needs at least one passing
basis check with proven or strong evidence. A rating whose basis checks are
unknown, skipped, or not applicable cannot be favorable.

For broad and formal reports, each rating also states severity, likelihood,
confidence, coverage, and time basis (which pin or range).

## Report structure (broad and formal)

1. Verdict and the requirement it answers.
2. Target identity block (below) and packet version.
3. Ratings table with the five qualifiers.
4. Main reasons, in order of decision weight.
5. Strongest contrary evidence.
6. Unresolved questions and what evidence would change the conclusion.
7. Recommendations that address observed deficiencies only.
8. Coverage limitations (RPC, pruning, API, ranges).
9. Finding-to-evidence ledger.
10. Safety declarations.

The report must contain this fenced block; the validator reads it:

````markdown
```target-integrity
chain_id: 4663
address: 0x<token, same case as the manifest>
symbol: <resolved symbol, omit if unresolved>
block_number: <pin>
block_hash: 0x<pin hash>
no_real_signing: true
no_broadcast: true
simulation_used: false
manifest_sha256: <required in formal mode>
```
````

When simulation was used, add `simulation_used: true` and
`fork_verified: true`, list impersonated addresses in the manifest's
`simulation.impersonated_accounts`, and label every simulated number
"counterfactual".

Broad and formal reports also restate the ratings in exactly one second
fenced block that the validator compares with the manifest, one line per
surface with the rating and its five qualifiers separated by `|`:

````markdown
```ratings
token_controls: low | none | n/a | high | runtime at pin | pin
side_pool_removal_risk: unknown | unknown | unknown | low | 50k blocks of factory logs | pin
...
```
````

The "Coverage limitations" section holds a table whose rows are
`| kind | description | affected checks |`; the validator requires the rows
to equal the manifest's `coverage_limitations` (same kind, description, and
comma-separated affected check ids), with no extra or missing rows.
`--report` is mandatory in broad and formal mode.

The validator further requires exactly one heading titled "Verdict" and
exactly one titled "Coverage limitations" (any heading level, title exact,
case-insensitive); a second section with either title fails, so a report
cannot carry two verdicts or two limitation tables. A sub-heading such as
"Verdict rationale" is not counted, and its text is not read as part of the
section above it. The Verdict section must contain the manifest's verdict
statement verbatim. The report must also have a
"Finding-to-evidence ledger" heading followed by a Markdown table with one
row per manifest finding: the first cell is the finding id, the second the
proposition verbatim, the eighth the evidence type and the ninth the
confidence, twelve cells in all (see `assets/report-template.md`). Rows
without a manifest finding, or manifest findings without a row, fail.

Digest rule: in formal mode the report carries `manifest_sha256`. Do not
also declare `report.sha256` inside the manifest, because each digest would
change the other file; the validator rejects that combination. Keep the
report digest outside the manifest when one is needed. `report.path` in the
manifest must name the file being validated, resolved relative to the
manifest. `observed.rpc_host` is `hostname[:port]` only.

Every surface needs at least one check in broad and formal mode. A surface
that was not examined gets a check with status `unknown` or `skipped` and a
reason, never an absent check. A rating's basis checks belong to the same
surface. The verdict never calls the token "safe" except in a negation.

## Finding-to-evidence ledger

One row per proposition. Fields (all required; the validator enforces them):

| Field | Content |
| --- | --- |
| `id` | `F-01`, `F-02`, ... |
| `proposition` | One exact, falsifiable sentence. |
| `chain_id`, `address` | Where the evidence lives; the address must be in scope. |
| `pin_block` or `tx_hash` | Current-state evidence cites a recorded pin; historical evidence cites the tx. |
| `artifact` | Path or query that reproduces the evidence. |
| `decoding_basis` | ABI, event signature, storage layout, or selector table used. |
| `evidence_type` | `runtime`, `storage`, `rpc-call`, `calldata`, `receipt`, `decoded-log`, `trace`, `explorer`, `dashboard`, `website`, `label`, `simulation-counterfactual`, `user-supplied`, `derived` |
| `confidence` | `proven`, `strong`, `inference`, `unknown` |
| `alternatives` | What else could explain the evidence. |
| `coverage` | What was and was not examined. |
| `stale_when` | The condition that invalidates the row. |

Explorer, dashboard, website, label, and user-supplied rows cannot be
`proven` or `strong`. They are discovery or corroboration; confirm material
claims with runtime, storage, RPC, receipt, or decoded-log rows.

## Checks

Each check has an `id` (`C-01`), a `surface`, a `description`, a `status`
(`pass`, `fail`, `unknown`, `skipped`, `not_applicable`), the finding ids it
rests on, and a `reason` when the status is not pass or fail. A pass requires
at least one proven or strong finding. A check affected by a coverage
limitation cannot be a pass.

## Discovery claims

Every "we found N of X" claim records:

- Search universe (factories, event topics, indexers).
- Block ranges or pagination actually covered.
- Inclusion rules and exclusions.
- Materiality thresholds, and the note that authority discovery used none.

## Formal reports and visuals

Complete and validate the manifest before formatting. Visuals (holder
distribution, exit degradation, fee flow) are rendered from ledger rows and
cite their finding ids. Do not run new research during formatting; if a
visual needs data that is not in the ledger, add the finding first.

## Delivery checklist

- Verdict is conditional and names the requirement.
- Eleven ratings present; every `unknown` has a reason.
- No unknown or skipped check is presented as a pass.
- Every material claim cites a ledger row with a pin or tx.
- Coverage limitations listed, not hidden.
- Safety declarations present; simulation results labeled counterfactual.
- `validate_manifest.py` passes with `--report`.
