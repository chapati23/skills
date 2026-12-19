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
   - Fix `Validate Transactions` red errors before warnings, then review the notices (hidden by default; see "Tax-Year Close Gates").
   - Review duplicates by source and transaction ID; do not delete all blindly if one side of a transfer may have been skipped.
   - Resolve missing transfers with `references/missing-transactions.md`.
5. Reconcile balances.
   - Run "Balance And Price Check" below: the Balance Check page, the project name and price of each held coin, and an external portfolio site when the user permits it.
   - Compare `API Live Data` reported balances with `Balance by Exchange` calculated balances where the Balance Check page has no live reading.
   - Cross-check important centralized exchange balances directly in the exchange account.
   - Cross-check on-chain wallets with block explorers or chain-specific balance tools.
   - Explain all material differences; small dust/rounding differences can be logged as accepted.
   - For negative non-fiat balances, load both `Double-Entry List` and `Trade List` exports; the ledger shows where balance goes negative, while the trade list usually has the transaction hashes needed for on-chain verification.
6. Remove spam.
   - Verify suspected spam via transaction hash or contract address on the relevant block explorer.
   - Before any delete, search the ticker for a later disposal; a token that was ever sold keeps its receipt. Marking a token as spam can delete every row of that ticker, so it needs the backup from step 1 and explicit confirmation.
   - Prefer `Tools -> Spam Center` or `Transactions -> Mark as Spam` so future imports are blocked.
   - Deleted spam can return with a later import. "Import Start Date After A Close" says when to set a start date on the import job.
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

## Import Start Date After A Close

An importer can fetch old history again at a later run. Then it brings back rows that were deleted: spam, or a row that a conversion replaced. A start date on the import job stops that for rows dated before it.

After a chain or an account is fully processed, set the start date of each of its import jobs to the last day that was processed. Fully processed means that the checks of the close are clean and that a backup exists. Rows that returned after such a close do not reopen it: set the start date first, delete the returned rows again, then run the checks again.

- Rows that are already in the book stay.
- Transactions from the start date on still import. Use the last processed day, not the day after it, so that a later transaction of that day is not lost.
- The start day itself is still fetched. A row of that day that was deleted can return: check that day after the next import.
- The job no longer fetches the history before the date. Clear the date before you restore an older backup or build the account again from the importer.
- A start date changes an import job. Get the user's approval, or follow a standing rule that the user gave.
- Record the old date and the new date of each job.
- This section is for rows that the importer fetches again from old history. A deleted duplicate that an exchange import brings back follows the rule in the table of "Per-Wallet Test With Depot Separation": keep the copy and remove its effect.

Open the edit form through the **Editieren** link on the job's row in the list of jobs (seen on the address import lists for Binance Chain, `/import/bc_address/`, and for Bitcoin). The form's address ends in `edit.php?j=<job>` and carries a version number that differs per chain, and an address with the wrong number shows an error page. The form holds the job name and the import start date. Write the date with the time 00:00:00 (`DD.MM.YYYY 00:00:00`), so that the whole start day is fetched. In one test, a value without seconds was not stored. Set the value of the field directly: a click into the field opens a date picker that can cover the `Update` button. The buttons `Update` and `Löschen` sit side by side: click `Update` by its element reference, never by its position. A save shows `Dein Job wurde aktualisiert!`. After the save, read the date in the list of jobs.

## Import Troubleshooting Order

1. Read the importer warning text.
2. Click `Check Now`.
3. Check API key permissions, copied key/secret/passphrase spacing, IP allowlists, and exchange-specific restrictions.
4. Confirm whether the exchange API omits data types such as staking, income, rewards, or old history.
5. If switching between CSV and API, set an importer start date to avoid overlap.
6. If still broken, recreate the API job, knowing that deleting an API job does not delete already-imported transactions.
7. Fill gaps with CSV or manual entries, and tag them clearly.

**A failed API job can recover with one refresh.** A Kraken API job (`/import/kraken_api/`) showed `Fehler: Import has failed. Please try again later.` One click on that job's **Aktualisieren** link started a new run, which ended with `Import abgeschlossen!` and cleared the error.

- A run took between about 10 and 40 minutes. The list kept showing the old error while it ran.
- Start one refresh per job. Wait until the job shows `Import abgeschlossen!`, or for about 40 minutes, then read the list again. Do not click again while a run may still be going.
- Do not report the import as broken, and do not go on to step 3 above, before that wait ends.
- A job that still shows the old error after the wait is not a confirmed failure: a run can take longer. Report it as pending, and do not recreate the job (step 6) without the user's approval.
- This note uses the German label. Whether **Aktualisieren** is the `Check Now` of step 2 was not checked.

## Missing Transactions In The Close

Resolve unmatched or low-confidence rows with `references/missing-transactions.md`. It holds the per-row checks, the transaction-type choice and the approval rule. For a backlog larger than a few dozen rows, use `references/bulk-workflow.md`.

For the close summary, record how many rows were resolved, which rows remain open and why, and the comment left on each row that stays unmatched on purpose.

## Tax Report Readiness

Before generating a final tax report (for a tax-year close, the stricter "Tax-Year Close Gates" below also apply):

- validate transactions report has no red errors
- duplicate report has no unexplained duplicate clusters
- missing transaction report has no material unresolved transfers
- balance mismatches are explained or below the user's materiality threshold
- spam tokens are blocked and deleted from calculations
- transaction prices or asset values are reviewed where CoinTracking shows missing or unrealistic prices
- each "sales without a purchase" item is checked against the report's gains table: the data check also counts tax-free airdrops that enter at zero cost, and a zero-cost sale that has a purchase date is not a missing purchase when real acquisition lots cover the whole sold amount
- country, tax year/date range, currency, accounting method, depot separation, grouping, filters, previous-trade inclusion, and personal tax rate are explicitly recorded

For Germany-specific reports, verify FIFO/default country settings with the user or their tax advisor. CoinTracking docs describe Germany as using a one-year holding-period exemption and typically FIFO, but do not treat that as tax advice.

## Tax-Year Close Gates

To finish a tax year, pass these six gates in this order. Each gate must be clean before the next one starts, because a fix at one gate can change the result of a later gate. A fix at a later gate can also break an earlier gate, for example a new trade without a price. So when a later fix changes the book, run the earlier gates again. A run that only checks, with no fix in between, may read on after a gate that is not clean ("Record A Year-Close Run"). Create the tax report only after the first five are clean. The year is finished only when that report passes the sixth gate on the final book.

1. **Missing transactions.** Reconcile every row with `references/missing-transactions.md`. The page leaves out fiat by default (`Alle Währungen außer FIAT`), so it hides an unpaired USD transfer between two exchange accounts. Run it a second time with `Alle Währungen außer EUR` (or another account currency). Also look for the gaps that the report does not list (see "Gaps the report does not list" in that file).
2. **Duplicates.** Eliminate every duplicate in `Duplicate Transactions`. Review the import source of each side before you delete.
3. **Validate Transactions.** Resolve every item: errors, warnings and notices. The page hides the notices by default. Set the filter to `Fehler | Warnungen | Hinweise`, or open `/validate_transactions.php?notices=1`. "Mispriced Trades" below covers the most common notice.
4. **Transaction Flow Report** (`/double_entry_detailed.php`, German `Transaktionsfluss Report`, the detailed double-entry view). It must show no warning and no coin balance that is negative, even for a short time. A negative fiat balance is expected when the book does not track fiat deposits and withdrawals (see `doc-index.md`, "Negative fiat balances"). The report takes depot separation from the most recently generated tax report (confirmed in the live UI on 2026-12-16). Pass this gate with the setting that the final report uses: when the last report used another setting, create a draft tax report with the intended settings first. Then run the test in "Per-Wallet Test With Depot Separation" below. The page shows the date of its last generated version, so press **Refresh** before you read it. While it regenerates, the page shows `Generating report...` and the footer `Keine Einträge`; that is not a result. Wait until `Last generated` is back with the new time. **Show warnings only** filters the report to the problem rows; a clean result names the total, `Keine Einträge (gefiltert aus <n> Einträgen)`. Trace a negative balance with `references/onchain-reconciliation.md`.
5. **Balances and prices.** The book must hold what the accounts hold, and each held coin must be the right token. The first four gates cannot see a wrong token that was never sold, or a wallet that the book does not know. Run "Balance And Price Check" below.
6. **Warnings in the tax report itself.** Open the report that you just created. It must show no unexplained sale without a purchase, and every incoming asset with a value of 0 must have a recorded reason. A warning may stay only for a cause that you recorded and the user accepted, for example a gap in a filed year. The first five gates can all be clean while the report still has warnings. See "Tax Report Warnings" below.

## Record A Year-Close Run

Keep one record per run, so that "final" rests on results that were read in this run and not on memory of an earlier one. `scripts/year_close_record.py` writes `<run dir>/gates.json`. Choose a run directory outside the skill and outside any public repository.

```bash
python3 "<skill-root>/scripts/year_close_record.py" --run <run dir> --init --year <tax year>
python3 "<skill-root>/scripts/year_close_record.py" --run <run dir> --gate <id> --status pass|fail|accepted --evidence "<text>" [--file <export>]
python3 "<skill-root>/scripts/year_close_record.py" --run <run dir> --summary
```

`--summary` exits 0 only when each of the 14 ids has `pass` or `accepted`. The record has two ids beyond the six gates, `roll-forward` and `final-backup`: a year is final in the record only with both. `--list` prints the ids in the order of the run:

| Id | Gate | Pass means |
|---|---|---|
| `missing` | 1 | No row with the match filter `Alle 100% Treffer ausblenden` and the currency filter `Alle Währungen außer FIAT`, and the gaps that the report does not list were looked for |
| `missing-fiat` | 1 | No row without a recorded reason with the currency filter `Alle Währungen außer EUR` (or another account currency) |
| `duplicates` | 2 | The page finds no duplicate |
| `validation` | 3 | No error and no warning |
| `notices` | 3 | No notice without a recorded reason. A notice of an earlier year can change the cost of a later sale, so it needs a reason too, for example a filed year that the user does not reopen. Record the count per year |
| `flow` | 4 | After **Refresh**, no warning row, except a negative fiat balance that gate 4 expects |
| `per-wallet` | 4 | "Per-Wallet Test With Depot Separation": every gap that starts in or before the closing year has a recorded cause, and the setting is restored |
| `balances` | 5 | "Balance And Price Check": every difference above the limit has a confirmed cause, and every account without a current reading is named |
| `roll-forward` | - | "Roll Forward Report": the gain per coin agrees, and each extreme sale has a reason |
| `report-settings` | 6 | The final report was created with the recorded settings ("Tax Report Warnings", the settings block) |
| `report-warnings` | 6 | No sale and no fee row with a warning |
| `report-zero-income` | 6 | Every incoming asset with a value of 0 has a recorded reason |
| `report-diff` | 6 | Every difference to the previous report of the year is explained ("After a fix"). With no earlier report of the year, record `pass` and say so |
| `final-backup` | - | A backup of the final book exists, and the report's files are stored |

Rules for the record:

- Record a gate when you have read it. The evidence is the text that means pass, the time, the number of transactions in the book and, for a report, its number. Read the clock for the time; an estimated time was wrong by several minutes when observed.
- Read the number of transactions before each gate (`get_account`, `usage.total_transactions`). When it changed, an import added rows: book them and start a new run.
- `accepted` is for a finding that the user accepted, or one below a limit that the user stated. Put the user's words or the limit, and the amount, in the evidence.
- `fail` is for a gate with an open finding and for a gate that you could not read. Do not count a gate as covered by another gate. One case is defined: when the final report itself uses depot separation, gate 4 already ran per wallet and the separate test is skipped. Then record `per-wallet` as `pass`, and name in its evidence that setting of the final report and the result of `flow`.
- A run that only checks, with no fix in between, may go on after a `fail`, so that you know every finding before the first fix. After any fix, start a new run: a result that was read on the earlier book does not carry over. The order for fixing in "Tax-Year Close Gates" stays as it is.
- `--file` stores the SHA-256 of an export beside the result. Keep the exports; the record does not hold them.

## Per-Wallet Test With Depot Separation

Without depot separation (`Depottrennung`), one pool covers all wallets, so a gap in one wallet stays hidden while another wallet holds the same coin. A test run with separation on shows these gaps. Run it once per close, after gate 4 is clean. When the final report itself uses separation, gate 4 already covers this test: skip it.

1. Record the intended settings from the last report that was created with them (the draft that gate 4 asks for, or an earlier final report with the same settings): its tax year, and every line of its block `Berichtseinstellungen (<n> Parameter)`. The settings box at `/tax/` can hold the values of the last created report, which can have other settings, and its year select and rewards switches do not keep their values ("Tax Report Warnings"). Record from the settings box only the settings that the block does not list. In the settings box, set every recorded value, turn on **Depottrennung aktivieren**, change nothing else, and create a report. This is a test report: note its number and never use its figures for the return, because the cost basis differs.
2. Read the warnings of the test report. They cover only its tax year. The report has a warning filter on the gains table and a second one on the fee table (`Gebührenbericht`); read both.
3. Open the Transaction Flow Report, press **Refresh**, wait until `Last generated` shows the new time, then use **Show warnings only**. This list covers all years. The button `Vorschau des Transaktionsfluss Reports` in the tax settings does not replace this step: its settings list does not name depot separation.
4. Group the rows by wallet and coin, and look at the first row of each group. One gap marks every later row until the balance recovers: in one book, a single futures account caused 1,228 of 1,264 rows. A separate gap starts at every row with `Bilanz bevor` at zero or more and `Bilanz danach` below zero. Both columns stay visible with the warning filter on, so check each of these rows. Set the page size to 1000 and read every page: the first page of a long list can hold one group only. A group whose first row lies after the closing year belongs to the next close: record it and go on.
5. Restore the setting. The switch keeps the value of the last created report, so set it back to the value that you recorded in step 1. Set the year and the rewards switches to the values of step 1 again, check the other settings, and create a new report. Refresh the Transaction Flow Report again and confirm that it has no warning. The new report replaces the earlier final report: compare the figures of both. After a report with warnings, `/tax/` shows a banner (`<n> Fehler in deinem Steuerreport`) that moves the settings control and the list down; locate them again before you click.

| What the first row shows | Usual cause | Action |
|---|---|---|
| A sale and the deposit that funds it have the same second | The sale is processed before the deposit | Move the deposit to a time after its withdrawal and before the sale |
| A shortfall of a few units of the eighth decimal | Rounding | First confirm that only rounding explains it, as in "Sales without a purchase" below. When the row is a transfer, do not lower it: that moves the gap to the receiving wallet. Raise the last receipt before it that is not a transfer by the shortfall, or lower the last sale. Then check both wallets |
| A withdrawal slightly larger than the balance | A network fee that the wallet did not pay (sponsored gas), or a missing small receipt | Check the sender and the gas payer on chain |
| The same sale twice in one second | Duplicate that the duplicate report does not list | Compare the trade IDs, then use gate 2. An automatic import can bring the deleted copy back (observed with Kraken). Then keep the copy, so that the importer recognises its ID, and remove its effect: no leg may change a balance by more than dust. Check every coin of the row, also the bought coin and the fee |
| A sale in one sub-account of an exchange, the deposit in another | The internal transfer is not imported, or only one leg of it | Confirm the transfer in the exchange records. Add only the legs that the book does not have |
| A balance that stays negative up to today | A missing deposit or internal transfer, also in fiat, or two accounts that share one balance | See "Compare with the exchange" below |

**Compare with the exchange.** Read the balance that the exchange reports for each of its accounts (`check_data_health` with the account name). The tool returns only the differences, so use the Balance Check page or a statement for the full figures. First find out which accounts share one balance. Compare separate accounts one by one. For accounts that share a balance, add up their book balances and compare the sum with the shared balance once. When the two differ, look for a single row with the amount of the difference. Example (2026): after a user turned on Kraken's Unified Wallet, spot and futures shared one balance. The import booked the incoming amount on spot, but not the withdrawal from futures, so the book held the amount twice. Add the missing withdrawal. The futures account then stays negative in this test, because its later fees and losses draw on the shared balance: record that as the reason.

A warning in the test report can also appear for a transfer fee although the wallet never goes below zero; record it, and do not edit the row for it.

Get the user's approval before you edit amounts or delete rows, and before any edit in a filed year.

## Balance And Price Check

This check compares the book of today with the accounts of today. Bring every import up to date before gate 1 ("Sources Without A Daily Import" below); when an import adds rows here, run gates 1 to 4 again. The check has three parts, because each source misses something.

Set three things first:

- **The accounts.** Ask the user to confirm the list of wallets and exchange accounts for the period. None of the three parts can find an account whose address nobody supplies. Report each account that you could not check.
- **The limit.** Use the materiality limit that the user gave for a balance difference in the account currency. When there is none, ask for it and propose one.
- **The year.** A difference found today blocks the close only when its cause lies in or before the year that you close. Find the first row that causes it. Record a later cause as an open point of the current year. Today's holdings also do not show a wrong token that was sold after the closing date, so test the coins that the book held at the end of that year too. For the material accounts, compare the balance at the closing date with a statement or with the `$onchain-reconcile` skill.

**1. Balance Check page** (`/balancecheck`, German `Bilanzen Check`). Select an account to see the reported balance (`Gemeldete Bilanz`), the calculated balance (`Berechnete Bilanz`) and the difference for each coin.

- Read every account, not only those with an orange dot. The page loads all accounts at once, and switching between them sent no further request when observed on 2026-12-16. **Export**, then `Export as CSV`, downloads all accounts in one file with the columns `Konto, Asset, Name, Gemeldete Bilanz, Berechnete Bilanz, Differenz`. It holds amounts and no values, and an empty `Gemeldete Bilanz` marks an account without a live reading. `check_data_health` gives the value of each difference in the account currency (kind `exchange_disagrees`).
- Read the label beside the account name. `Letzte Synchronisierung` or `Letzter Import` with a recent time shows that an import ran. An old time, `Letzte Anpassung` or `Importierte Daten` means that nothing current was compared. A difference of 0 proves nothing there. For each account without a current reading, and for a few accounts with one, read the balance on chain or in a current exchange statement. When neither exists, report the account as not verified; the gate is then open until the user accepts that gap.
- The page leaves out some held coins without a notice (observed on 2026-12-16 with staked tokens). Compare the coins of the page with the dashboard, with its filter `0-Werte ausblenden` turned off. For each coin that only the dashboard shows, read the amount on chain.
- A reported balance with a calculated balance of 0 is often spam with a false price, which can make the account total absurdly high. It is not in the book, so leave it out. First confirm that the token is worthless: the same pattern also shows a real receipt that the book does not have.
- `Berechnete Bilanz` is the sum of the incoming amounts minus the sum of the outgoing amounts. It does not subtract a fee that a row carries in a third coin, for example a token withdrawal whose bridge fee is booked in the fee field in the chain's coin (observed on 2026-12-18). The Transaction Flow Report and the tax report do subtract that fee. Such a row leaves a difference here although the book is right: add up the fee fields in that coin on the rows where neither side is that coin, and compare the sum with the difference.
- The reported balance can also be wrong for a coin that the wallet holds: on 2026-12-18 the page reported 0 and 1 for two tokens that a Solana wallet held in full under their genuine mints. Read the token accounts on chain before you call a held coin missing.
- Explain each difference above the limit. Usual harmless causes are one coin under two tickers (`WETH` and `ETH`, `DAI` and `XDAI`), two accounts that share one balance, fiat transfers to a bank that the import does not book, a pool token whose stake the book holds on a pool wallet ("LP Provide / Remove" in `references/classification.md`), and a position that the live check does not know. Confirm the cause on chain or in the exchange records.

**2. Dashboard** (`/dashboard`). It shows the project name and the price that CoinTracking uses for each held coin.

- Turn off the filter `0-Werte ausblenden`, which hides coins with a value of 0 by default. Do not use CoinTracking's value to leave a coin out, because a wrong price can make a valuable coin look small. Get an independent price for every coin that is not dust, and leave out only the coins that are below the limit at that price. Report the coins whose value you could not find. For all of these, confirm that the project name is the token that the wallet holds. Compare the contract, not the symbol. An airdrop or a small token often gets the ticker of a better known project. For example, a worthless airdrop `XMPL` can appear as the listed project `XMPL` with a high value.
- Compare the price with today's price of that exact contract from an independent source: DefiLlama by chain and address, or a DEX price page for the contract. CoinTracking's own value and a search by name or symbol can repeat the same wrong match. Also check the liquidity: a price without a market is not a value.
- Correct a wrong token with "Find the right variant" and "Rename and recheck" below. When no variant fits, follow "When no variant fits" below. Then check every sale and every income row of the coin, because a wrong price there changes the tax result.
- A wrong price on a coin that was received tax-free and never sold changes only the displayed total. A later sale would use the wrong lots, so correct it anyway.

**3. An external portfolio site** (for example Octav or DeBank). It finds deposits in protocols, unclaimed rewards and accounts that the book does not know.

- These sites receive the wallet addresses and can link them to one person. Before you open one with addresses, get the user's permission to send these addresses to that service. A link with the addresses that the user gives you for this check is that permission.
- Open each protocol position and find its counterpart in the book: a receipt token, a staked coin, an LP token or the coins on a pool wallet (see "LP Provide / Remove" in `references/classification.md`). The book often holds a token without a price, so compare amounts and not values. A pool wallet holds the coins as they were paid in, and the site shows the mix that the pool pays out today. Do not expect equal coin amounts there: check that every entry and exit of the position is in the book, and that the pool token amount on chain fits them. Compare in one unit: the site can show the underlying coins while the book holds shares. Read the share amount on chain, or convert both sides at the same block.
- A position without a counterpart is a missing source. Rebuild its history from the first deposit. Do not book only the difference. Find the withdrawal that funded it: the book can have paired that withdrawal with something else. For example, a coin that funded a futures account can be booked as the payment for an NFT, and then no other check shows a gap.
- Unclaimed rewards are not in the book. List them for the user with the amount and the date, because the time of taxation can come before the claim. The site shows only today's amount. For a closed year, rebuild the amount at the closing date from claim records or chain state, also for rewards claimed since then, or report it as not checked. For Germany, see "Unclaimed Rewards" in `references/german-reporting.md`.
- The site has gaps too. A coin that it does not show is not proof of an error in the book.

Record each accepted difference with its amount and its cause. Report the coins that no source could confirm.

## Roll Forward Report

`/roll_forward.php` (German `Roll Forward / Prüfbericht`) lists every movement with its cost, sale price and difference. Tax advisors use it to find wrong lots. It has its own method, price, currency and depot separation settings and does not change the tax report. It shows old data until you press **Daten generieren**. On a book of 74,000 rows this took about 80 seconds.

1. Set the method, price basis, currency selection and depot separation to the values of the tax report. Then press **Daten generieren** and wait until `Zuletzt generiert` shows the new time. Leave the date filter empty, because it can cut off earlier purchases. Keep the rows whose own date lies in the period of the tax report, for example by a search for the year.
2. Compare the gain per coin with the gains table of the tax report. Most coins must agree.
3. Expect one difference: this report books the coins received in a `Swap (steuerfrei)` at cost 0 (observed), and the tax report carries the cost over. So wrapped and migrated coins show a gain that is too high here. Do not correct the book for it. Tax-free airdrops also differ when the tax report sets them to cost 0.
4. List the sales with proceeds below one fifth or above four times the cost. Each one needs a reason: a real price move, checked against an independent price, or an error. A typical error is a `Return LP Token` row with the value 0 although the pool paid out: the whole cost becomes a false loss. Type the value of the coins that the same transaction paid out, or convert the position to a pool wallet ("LP Provide / Remove" in `references/classification.md`).

## Sources Without A Daily Import

The other gates cannot see a source that stopped. Before the close, list the last transaction date of each wallet and its import source.

- A wallet that was filled from files (for example Hyperliquid, Polymarket or an exchange without an API connection) ends at the last upload. Fetch the rest from the public interface or a new export. Compare both balances at the same time: book everything up to now and use the live balance, or use a statement of the closing date.
- CoinTracking stops the daily import of a wallet after a long time without a login. The import page then shows an old `Letzter Check` date. Press **Aktualisieren** once for each of these. A run can take many minutes ("Import Troubleshooting Order").
- A book balance that differs from the live balance is not always a book error. The live check can miss a token or mix it with another token of the same name. Read the balance on chain before you book anything.

## Tax Report Warnings

A generated report shows its warnings in these places:

- the report list at `/tax/`: a warning triangle next to the number of sales
- the top of the report page: a box that counts the sales with a missing cost basis (`Veräußerung(en) mit fehlender Kostenbasis`) and the incoming assets with a value of 0
- the gains table (`Gewinn- und Verlustbericht`): `Warnungen in diesem Report: <n>`, with the button **Warnungen anzeigen**
- the fee table (`Gebührenbericht`): the same line and button, for a fee that uses more of a coin than the report sees
- the CSV of the gains table: `Short (Warnung)` in the column `Short/Long`
- the block `Berichtseinstellungen (<n> Parameter)` below the notices: the line `Warnungen im Bericht` with the count

That block also lists the settings that the report was created with: `Methode`, `Depottrennung verwendet`, both grouping lines, the four lines `... rewards unter Kapitalerträge`, `Transaktionstypen mit 0 Kostenbasis`, and the creation time `Zeitpunkt des Steuerexports`. To prove the settings of a finished report, open it with **Bericht** ("Tax report list" in `references/ui-map.md`), expand the block and read these lines, for example `Depottrennung verwendet`.

The settings box next to the year select on `/tax/` shows only what the next report will use, and it does not keep every value. Check these before you create each report:

- The year select returns to its default when the page reloads.
- **Depottrennung aktivieren** is stored only when a report is created with it. A change to this switch without a new report is lost.
- Under **Erweiterte Einstellungen anzeigen**, the switches in the block `Rewards den 'Einkünften aus Kapitalvermögen' zuordnen` do not keep the last choice. Set and check them for every report.

A new report appears in the list after about 40 seconds.

### Sales without a purchase

The triangle means that a sale, a fee or a swap uses more of a coin than the purchases that the report sees before it. Check the report settings first: a filter that leaves out a wallet or a type, or a report without the previous trades, causes the same warning on a correct book. Then look at the amount.

**A few units of the eighth decimal** (for example 0.00000001) point to a rounding gap. The book holds amounts rounded to eight decimals (observed) and most tokens have eighteen, so the booked sale can be 0.00000001 larger than the sum of the booked purchases. Confirm it before you edit: the full amounts on chain or in the exchange record must add up, so that only the rounding to eight decimals explains the gap. When they do not add up, treat it as a real gap. A row of type Swap (steuerfrei) carries the cost over and passes the gap on. In a token migration with a fixed rate of 5.5, a gap of 0.00000001 becomes 0.00000006 in the next swap. Get the user's approval for the rows and save their old amounts. Then fix the first confirmed gap of each chain:

1. List the coin's rows in time order. Leave out the amounts of transfers between own wallets, but subtract every fee in that coin, also the fee of a transfer: a transfer fee of 0.00000001 is enough to cause the gap. Use the rows of all wallets when the report runs without depot separation (`Depottrennung`). When it runs with depot separation, use one wallet at a time and keep that wallet's transfers.
2. Keep a running total. The first row that takes it below zero is the row to fix. When the total never goes below zero, an earlier swap passed the gap on: repeat the steps for the coin that was swapped into this one. When that coin has no gap either, the cause is a report setting.
3. Lower the sold amount of that row by the shortfall, for example from 12.34567891 to 12.34567890. The shortfall is the amount below zero after the sale and any fee that the row charges in the same coin. Change nothing else in the row. When the row uses the coin only as its fee, lower the fee amount and leave the traded or transferred amount alone. When the row is a transfer between own wallets, do not lower it, because the gap moves to the receiving wallet. Raise the last receipt before it that is not a transfer, or lower the last sale, and check both wallets again.
4. Follow the swaps from there before you edit a second row. The next warnings in the chain usually disappear with the first one.

On 2026-12-16, three such edits cleared all six warnings of a report.

**A larger amount** is a real gap: a purchase, a deposit or a whole import is missing, or two tickers split one coin. Go back to gate 1 and gate 3. Never lower the sold amount to hide a real gap.

Do not change a row of a year whose tax return is already filed without the user's confirmation. When the first gap lies in a filed year, ask the user whether to correct that row. Do not move the correction to a later row that matches its record. Without the correction, leave the warning and record its cause and its effect in the account currency.

### Incoming assets with a value of 0

**Überprüfe Einkommen** scrolls to the table `Einkommensbericht` and does not filter it (observed on 2026-12-18). Set the page size of that table to its largest value and keep the rows whose value at receipt is 0. Give every row one outcome: a value that you found and typed, or the reason why 0 is right (no market at receipt, a receipt token whose value is booked elsewhere, dust). A value of 0 understates income when the coin had a price on that day. A typed value changes the taxable income, so get the user's approval first and save the old value.

### After a fix

1. Wait for the recalculation, then run gates 1 to 5 again.
2. Create a new report with the same settings. A finished report does not change when the book changes.
3. Export the gains table of the old and the new report as CSV and compare them by coin, sale date, sale account, type and holding period: `python3 "<skill-root>/scripts/compare_sales_tables.py" <old.csv> <new.csv>` prints each group whose gain or sold amount differs and exits 1 when there is one, or when the total gain of a holding period differs by more than the limit. A sale that moved from `Short` to `Long` shows as two groups, and so does a sale whose warning was resolved, because the column then reads `Short` and no longer `Short (Warnung)`. Explain every difference. Equal totals do not prove equal tables: two trades can move the same amount between their ends. A difference can also appear without an edit: on 2026-12-16 a later report valued three trades by their other side. Name each such trade with the values of both sides before you accept the difference. Open each report from the list of reports before you export its table: a change of the report number in the address alone leaves the old report on the page. Check one known line of the report first.

## Mispriced Trades

Validate Transactions often lists trades that are mispriced or have no price. Treat each one as a warning sign. The notice `Nicht übereinstimmende Asset Werte` (mismatched asset values) means that the two sides of a trade differ in value by more than 20 percent.

A common cause is a wrong ticker. Several coins can share a name and differ only by a digit suffix (for example `XMPL` and `XMPL2`), and the importer or an exchange import can pick the wrong one. Search for the right variant before you do anything else. The search takes minutes.

A wrong ticker is never cosmetic, even when the fiat side of a trade sets the value. The coin can carry a wrong price in the balances and in later trades. It can also split one coin's purchase lots over two tickers, and FIFO then matches a sale against the wrong lots.

### Price test for the whole year

Do not rely on the notices alone. Take every trade of each open year against a major coin or fiat. Use a source that gives the stored value of both sides in the account currency at the trade date; an export with quantities only cannot give the ratio, so mark the test incomplete then. Divide the value of the coin's side by the value of the other side. List each coin whose ratio is missing or outside about 0.75 to 1.35. That list is the search list for the variant search below. On 2026-12-16 a pass that checked only one year missed the mispriced coins of the other year.

Report every coin on the list with one outcome: renamed, right coin without a price, no variant, or identity not confirmed.

### Find the right variant

1. Open the edit dialog of any transaction (`references/ui-map.md`, "Editing a transaction"). Type in the **Währung** field. The autocomplete lists every variant with its project name.
2. Search by the symbol and by the project name. A renamed coin sits under its new symbol: on 2026-12-16, Toncoin was listed as `GRAM2 -> Gram prev. Toncoin`, and `TON` was Tokamak Network. `[Toter Coin]` marks a dead series.
3. Choose the candidate by project. When the coin has a contract, the chain and the contract address must match (`references/chains.md`, "Token identity"); a migrated token can have an old and a new contract under one project. Use the issuer only for a coin without a contract.
4. Confirm it by price. Compare the variant's price with the book's own fills of the coin against EUR, USD or USDC on the same day. When the book has no such fill (an airdrop or a transfer only), use an independent historical price (`references/chains.md`, "Historical prices").
5. Check whether the right variant is already in the book under another ticker. Example of 2026-12-16: one coin was booked as `LIGHTER` and as `LIT5` (Lighter) at the same time.

Examples from the autocomplete on 2026-12-16: `AUSD -> Avaware USD` and `AUSD5 -> AUSD`; `VVV -> Venice-token` and `VVV3 -> Venice Token`; `YEET2 -> YEET DAO` and `YEET3 -> Yeet`; `GRASS` and `GRASS4`. After the renames `AUSD` to `AUSD5`, `VVV` to `VVV3`, `GRASS` to `GRASS4`, `LIGHTER` to `LIT5` and `YEET` to `YEET3`, every price matched the fills. The list changes, so search every time.

### Rename and recheck

The rename is a bulk edit. Create a backup and get the user's confirmation for the affected rows first, as the Operating Model in `SKILL.md` requires.

1. Rename every row of the coin that carries the wrong ticker: all wallets, all years, and the buy, sell and fee side. A multi-row edit changes one side at a time, so run it once for each side. A change to some rows only splits the balance across two tickers and can make it negative.
2. Check the linked transfer legs on other wallets: a deposit left on the old ticker no longer pairs with its withdrawal.
3. Remove each manual value (**Asset Wert anpassen**) that was typed to make up for the wrong ticker. The automatic price must show again so that you can test it. Keep a manual value that has another, verified reason, and record it. On 2026-12-16, the multi-row rename removed the typed values of the edited rows; check which are left and which were lost, and type a lost verified value again.
4. Values show 0 after a multi-row edit until the recalculation finishes. Wait for it, then read the prices again and check the notices list again. Only an automatic price comes back. A typed value stays lost (step 3).
5. Test the price on every row date, not on one row. The right ticker can still carry a wrong price on some days. Example of 2026-12-16: after `TON` to `GRAM2`, two of three fills matched, and on one day CoinTracking's price was about a quarter of the fill. In a trade against fiat or USDC, the Best Price conversion method values the trade by the fiat or stablecoin side, so such a day does not change the result. CoinTracking's article "Conversion method" states that Purchase Prices and Transaction Prices can use the coin's own price instead. Check the account's conversion method and the report value of that trade before you call the day harmless, and record the day and the reason.

### When no variant fits

A manual value is the fallback only when no variant fits the project and the price. Then report each such coin by name: say that no variant exists and which value you typed.

A manual value changes the stored rows, not the price of the coins that are still held. So when CoinTracking keeps pricing a held coin as another project, also move the coin to a ticker that CoinTracking does not know (it accepted such tickers on 2026-12-16). Use "Rename and recheck" above for this, with its backup, its approval and steps 1 and 2: a transfer leg or a fee left on the old ticker makes a balance negative. Keep or type the value of every trade and income row, or the missing-price notice comes back. Search the book for the new ticker first. Use it when it already belongs to the same token; otherwise choose another one. Check the price of these coins at every close, because CoinTracking can list the ticker later. Never leave a wrong or missing ticker out of the report.

### Align both sides of a trade

Some notices stay after the search: an NFT, a coin for which no priced variant exists, or a thin coin whose price differs from the fill. Clear them with a typed value when one side has a reliable price. When neither side has one, leave the notice and record why. In a sale between strangers, the side with the reliable price (fiat, a stablecoin or a major coin) is good evidence of what the other side was worth.

1. First check that the row is a plain trade. These cases also raise the notice, but a typed value would hide a booking error:
   - a claim where only a fee was paid: find out what the claim returned. Book a reward or an airdrop with its own type and the fee as a fee. Returned principal is a transfer back and not income (`references/classification.md`)
   - a purchase through a bridge or relay that shows only the refund: book the purchase and the refund as separate rows (`references/transfer-patterns.md`)
   - a closed loan where collateral and debt differ: both prices are right, so leave the notice and record the reason
2. Create a backup. Get the user's approval for the list of rows, and save the old values of both sides.
3. Start with two or three rows. Type the value of the reliable side into both value fields that **Asset Wert anpassen** opens (`Kaufwert` and `Verkaufswert`). Use the account currency at the trade time: 100 USDC is not 100 EUR.
4. Recalculate, because the notice stays until then. Edit the other rows only after the notices of the first rows are gone.
5. Reload the transaction table at the end and compare both values of every edited row. On 2026-12-16 one of 156 saved values was back at 0 after an automatic import had run during the edits.

This is more than cosmetic. When both coins of a trade have a price, CoinTracking can take the proceeds from one side and the cost of the bought coin from the other side. The difference is then counted twice or left out. On 2026-12-16 two trades between small coins counted a gain twice, and equal values on both sides corrected it.

Do not align rows of a year whose tax return is already filed without the user's confirmation: the new value can change the cost of coins that a filed return used.

## Report Link Hygiene

For reconciliation notes or handoff reports:

- Link every on-chain transaction to the relevant explorer.
- Do not use truncated hashes as the only evidence.
- For centralized-exchange internal IDs with no public transaction, write `CEX internal - no on-chain tx`.
- Run `scripts/validate_report_links.py <report.md>` before delivery.
