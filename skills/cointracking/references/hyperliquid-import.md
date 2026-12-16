# Hyperliquid import

Read this file when any of these applies:

- the classifier (`scripts/missing_tx_classify.py`) put rows in the `research-hyperliquid` bucket;
- a row on the missing-transactions list has a `Börse` label that starts with `HYPE`;
- a `HYPE` hash does not resolve on HyperEVMScan;
- many sub-cent USDC deposits appear on a `HYPE` ledger;
- you set up or change how Hyperliquid activity reaches CoinTracking.

The L1 versus HyperEVM split, the explorers and the single-row lookups are in
"Hyperliquid (`HYPE …`)" in [`references/chains.md`](chains.md). This file covers the import
paths, the public data, and the cleanup of mis-booked rows. The status below is a research result. It was not tested end to end.

## Root cause

CoinTracking has two separate Hyperliquid paths:

1. **The generic blockchain-address importer** (the `HYPE <wallet label>` jobs; their rows show
   `Importiert von` = `job_*`). It decodes the chain generically and has no Hyperliquid L1
   awareness. It can book perp position changes, builder-market fills and funding as spot deposits
   and withdrawals. No import-time filter by type or exclusion was found.
2. **A dedicated Hyperliquid CSV importer** at `https://cointracking.info/import/hyperliquid/`. It
   takes a manual upload of three CSV files exported from `app.hyperliquid.xyz`, Portfolio: Trade
   History, Funding History, and Deposits & Withdrawals. It states that it handles per-event perp
   PnL, funding and liquidations. Its mapping to CoinTracking types is not documented; observe it on
   a short test window.

CoinTracking's own guidance: do not mix import methods for one account, because that risks
duplicates.

## Public Hyperliquid data

No API key is needed; queries are keyed by address. Send `POST https://api.hyperliquid.xyz/info`
with one of these `type` values:

- `userFunding` (`startTime` is required): funding events (`delta.usdc`, `coin`, `fundingRate`,
  `hash`, `time`). Older hourly events come back as one row per UTC day: `nSamples` is the
  number of hours, and the time stamp is the start of that day. When the book already holds some
  hours of the day, book only the rest.
- `userNonFundingLedgerUpdates`: deposits, `spotTransfer`, `accountClassTransfer` (spot to perp
  and back) and liquidations. It separates real transfers from internal moves.
- `userFills` or `userFillsByTime`: per-fill closed PnL.

Verify the exact response schema before you script against it. The CSV export in the Hyperliquid UI
stops at about 10,000 rows, so a long history needs several windows or the API.

## Import split: status

**Not solved.** One `HYPE` address job imports both HyperEVM and L1 activity, and it has no type
filter. "Keep the address job for HyperEVM and use the CSV importer for L1" therefore
cannot be done with that job alone: stopping the job also stops HyperEVM imports, and keeping it
keeps adding mis-booked L1 rows. A separate HyperEVM-only CoinTracking importer was not found. Search
`Imports` for one before you choose an option; if one exists, use it for HyperEVM together with
option B's L1 path.

| Option | What it does | Cost and risk |
|---|---|---|
| A. Keep the address job; fix L1 rows by hand | Leave the job running. Each period, resolve the new `HYPE` rows against the public data above ("Cleanup of mis-booked rows"). | Recurring manual work. No new duplicate risk. |
| B. Cut over at a date | Stop the address job from a cutover date (`manuell` mode or a forward start date; check the job's edit screen for the control that exists). After that date, import L1 with the Hyperliquid CSV importer, and import HyperEVM activity as a CoinTracking CSV built from explorer data (format: "CoinTracking CSV Import Format" in [`references/german-reporting.md`](german-reporting.md)). | HyperEVM is no longer automatic. Rows near the cutover date can duplicate or go missing; compare both sides around that date. The CSV importer's type mapping must first be observed on a short window. |
| C. Keep both, delete L1 rows after each sync | Run both paths and delete the address job's L1 rows. | Not recommended. It mixes import methods against CoinTracking's guidance, repeats a destructive delete each period, and deleted rows can come back. |

Option A is the safe default until the open questions below are answered. Option B changes import
jobs and needs a backup and the user's explicit confirmation first.

## Cleanup of mis-booked rows

Keep every `HYPE` row out of auto-pairing and spam deletion. Classify the rows offline:

- **Funding dust**: match against `userFunding` by time and amount. Book funding as `Sonstige
  Einnahme` (Other Income) or `Sonstige Gebühr` (Other Fee), per CoinTracking's Germany guidance.
- **Perp opens and closes** that the importer booked as withdrawals or deposits: match against
  `userFills` and the L1 explorer.
- **HIP-3 builder-market fills**: book with the `Derivate / Futures` types (see "The
  transaction-type grid" in [`references/ui-map.md`](ui-map.md)), not as spam.
- **Genuine transfers** (from `userNonFundingLedgerUpdates`): pair them normally.

The type choices for funding and derivatives follow CoinTracking's Germany guidance. They are one
reading of German private-investor treatment and not tax advice; other jurisdictions and readings
differ, and a tax advisor decides borderline cases.

Then follow the normal decision-file approval gate and apply lanes in
[`references/bulk-workflow.md`](bulk-workflow.md).

Sanity check afterwards: a funding total of zero over a year with open perp positions is a red flag,
not a clean result.

## Open questions before you change imports

1. Does the `HYPE` address job have a manual-refresh mode, or only a start date?
2. Which CoinTracking types does the Hyperliquid CSV importer produce? Run a short window.
3. Does the CSV importer duplicate rows when the address job also runs? Test on a short window.
4. Work around the L1 decoding, or report it to CoinTracking support with the address and
   transaction IDs? A report through the MCP `submit_feedback` tool needs the user's explicit
   approval of that message ([`references/mcp.md`](mcp.md)).
5. Funding granularity: per-event rows (hourly, so many rows) or a periodic aggregate?
