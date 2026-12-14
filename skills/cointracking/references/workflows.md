# CoinTracking Workflows

## Choose a data source

For a focused account lookup, use the connected CoinTracking MCP server if its tools cover the question. Check the filters, date range, and pagination before drawing conclusions. Use the corresponding page or export if the server omits required fields or the account cannot access a result. See [Connect to CoinTracking MCP](mcp.md).

Use browser interaction when the task needs session state, clicks, or irreversible changes:

- refresh API jobs or blockchain importers
- inspect importer warnings and supported import type notes
- edit/delete transactions, change transaction types, or add comments
- mark tokens as spam or not spam
- generate tax reports and download outputs

Use exports and local scripts when the task is tabular or high-volume:

- transaction list / trade list review
- double-entry ledger review
- duplicate transaction clusters
- missing transaction match-quality triage
- validation errors/warnings
- balance discrepancies
- tax report transaction-detail calculations

Use both for reconciliation: browser to obtain current reported state, exports to explain it.

## Monthly or Quarterly Close Checklist

1. Create a backup in `Account -> Trades Backup`.
2. Refresh imports.
   - Open `Imports`.
   - For each API/blockchain job, check status, last run, warnings, permissions, start date, and automatic/manual mode.
   - Use `Check Now` for stale jobs.
   - If a job is broken, note its exact warning before recreating it.
3. Confirm coverage.
   - Every active exchange and wallet should have exactly one canonical import method.
   - Avoid overlapping API and CSV imports for the same account/time range unless intentional.
   - Use importer labels/trade groups so source attribution survives later audits.
4. Validate data quality.
   - Fix `Validate Transactions` red errors before warnings.
   - Review duplicates by source and transaction ID; do not delete all blindly if one side of a transfer may have been skipped.
   - Resolve missing transfers with `references/missing-transactions.md`.
5. Reconcile balances.
   - Compare `API Live Data` reported balances with `Balance by Exchange` calculated balances and `Balance Check` differences.
   - Cross-check important centralized exchange balances directly in the exchange account.
   - Cross-check on-chain wallets with block explorers or chain-specific balance tools.
   - Explain all material differences; small dust/rounding differences can be logged as accepted.
   - For negative non-fiat balances, load both `Double-Entry List` and `Trade List` exports; the ledger shows where balance goes negative, while the trade list usually has the transaction hashes needed for on-chain verification.
6. Remove spam.
   - Verify suspected spam via transaction hash or contract address on the relevant block explorer.
   - Before any delete, search the ticker for a later disposal; a token that was ever sold keeps its receipt. Marking a token as spam can delete every row of that ticker, so it needs the backup from step 1 and explicit confirmation.
   - Prefer `Tools -> Spam Center` or `Transactions -> Mark as Spam` so future imports are blocked.
   - Use importer start dates when old spam or duplicate entries keep returning.
7. Review ledger and report readiness.
   - Export `Double-Entry List` in detailed mode when possible.
   - Confirm no unexpected warnings or unexplained negative non-fiat balances.
   - Generate a draft tax report and inspect warnings before treating numbers as final.
8. Produce the close summary.
   - Imports: refreshed, stale, errored, or intentionally manual.
   - Validation: count by severity and notable fixes.
   - Duplicates/missing transfers: resolved count and remaining explanations.
   - Balances: material mismatches by account/asset and next action.
   - Spam: tokens/contracts added or restored.
   - Tax: report settings, taxable gain/loss, estimated tax shown by CoinTracking, warnings.

## Import Troubleshooting Order

1. Read the importer warning text.
2. Click `Check Now`.
3. Check API key permissions, copied key/secret/passphrase spacing, IP allowlists, and exchange-specific restrictions.
4. Confirm whether the exchange API omits data types such as staking, income, rewards, or old history.
5. If switching between CSV and API, set an importer start date to avoid overlap.
6. If still broken, recreate the API job, knowing that deleting an API job does not delete already-imported transactions.
7. Fill gaps with CSV or manual entries, and tag them clearly.

## Missing Transactions In The Close

Resolve unmatched or low-confidence rows with `references/missing-transactions.md`. It holds the per-row checks, the transaction-type choice and the approval rule. For a backlog larger than a few dozen rows, use `references/bulk-workflow.md`.

For the close summary, record how many rows were resolved, which rows remain open and why, and the comment left on each row that stays unmatched on purpose.

## Tax Report Readiness

Before generating a final tax report:

- validate transactions report has no red errors
- duplicate report has no unexplained duplicate clusters
- missing transaction report has no material unresolved transfers
- balance mismatches are explained or below the user's materiality threshold
- spam tokens are blocked and deleted from calculations
- transaction prices or asset values are reviewed where CoinTracking shows missing or unrealistic prices
- country, tax year/date range, currency, accounting method, depot separation, grouping, filters, previous-trade inclusion, and personal tax rate are explicitly recorded

For Germany-specific reports, verify FIFO/default country settings with the user or their tax advisor. CoinTracking docs describe Germany as using a one-year holding-period exemption and typically FIFO, but do not treat that as tax advice.

## Report Link Hygiene

For reconciliation notes or handoff reports:

- Link every on-chain transaction to the relevant explorer.
- Do not use truncated hashes as the only evidence.
- For centralized-exchange internal IDs with no public transaction, write `CEX internal - no on-chain tx`.
- Run `scripts/validate_report_links.py <report.md>` before delivery.
