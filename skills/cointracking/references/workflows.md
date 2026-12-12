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
   - Resolve missing transfers by checking both sides, time gap, amount after fees, transaction type, and duplicate suppression.
5. Reconcile balances.
   - Compare `API Live Data` reported balances with `Balance by Exchange` calculated balances and `Balance Check` differences.
   - Cross-check important centralized exchange balances directly in the exchange account.
   - Cross-check on-chain wallets with block explorers or chain-specific balance tools.
   - Explain all material differences; small dust/rounding differences can be logged as accepted.
   - For negative non-fiat balances, load both `Double-Entry List` and `Trade List` exports; the ledger shows where balance goes negative, while the trade list usually has the transaction hashes needed for on-chain verification.
6. Remove spam.
   - Verify suspected spam via transaction hash or contract address on the relevant block explorer.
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

## Missing Transaction Triage

For each unmatched or low-confidence row:

- identify whether it is a transfer, trade, income, expense, or spam
- compare withdrawal and deposit amounts after fees
- check if deposit happened before withdrawal due to timezone, exchange delay, or incorrect timestamp
- check if multiple withdrawals/deposits were merged by an exchange
- check if one side was skipped because of duplicates
- add a comment when an unmatched white entry is expected and intentionally left unresolved

Action priority:

1. Add a missing counterpart when one side of a real self-transfer is absent.
2. Confirm an auto-detected match when amounts/timestamps/source ownership are clear.
3. Reclassify rows that do not need counterparts, such as staking income, LP deposit/withdrawal, or fees.
4. Convert bridge-and-swap cases to a trade when the token changed.
5. Delete only verified spam, duplicate imports, zero-value NFT transfer artifacts, or other confirmed import noise.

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
