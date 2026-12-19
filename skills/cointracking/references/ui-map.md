# CoinTracking UI map (German interface)

Read this file before you search, filter, edit, insert, mark as spam or delete in the CoinTracking
web UI. The per-row resolution procedure is in
[`references/missing-transactions.md`](missing-transactions.md). The shared safety rules in
`SKILL.md` apply to every action here: a backup before any destructive bulk edit, and an explicit
confirmation that names each affected row by trade ID plus import source.

The method was observed on the German UI, so the labels are German. "English UI" marks an English
label that this skill's other references give (mainly [`references/german-reporting.md`](german-reporting.md));
other words in parentheses translate the meaning only, and their English UI label was not verified.

## Pages

| Purpose | URL | German navigation |
|---|---|---|
| Missing transactions report | `https://cointracking.info/missing_transactions.php` | Analyse → Fehlende Transaktionen |
| Transaction list (search and edit) | `https://cointracking.info/enter_coins.php` | Transaktionen |
| Trade list (alternate view, expandable rows) | `https://cointracking.info/trades.php` | Trade Liste |
| Dashboard (the filter `0-Werte ausblenden` hides coins without a value) | `https://cointracking.info/dashboard` | Dashboard |
| Balance Check (reported against calculated balances) | `https://cointracking.info/balancecheck` | Bilanzen Check |
| Trades backup and restore | `https://cointracking.info/backup_trades.php` | Not verified |
| Validate Transactions, notices included | `https://cointracking.info/validate_transactions.php?notices=1` | Filter `Fehler \| Warnungen \| Hinweise` |
| Transaction Flow Report (detailed double entry) | `https://cointracking.info/double_entry_detailed.php` | Transaktionsfluss Report |
| Tax reports (list, settings, report warnings) | `https://cointracking.info/tax/` | Steuerberichte |
| Roll Forward Report (cost and gain per movement) | `https://cointracking.info/roll_forward.php` | Roll Forward / Prüfbericht |

`SKILL.md` gives the English paths `Reports -> Checks -> Missing Transactions` and
`Account -> Trades Backup`; that they are the same menus was not verified, so rely on the URLs.

Both lists search the same data. Make changes on `enter_coins.php` (checkbox and **Editieren**).
`trades.php` expands a row into a detail panel (Buy, Sell, Fee, Trade ID, Trade Date, Trade Added
On) for reading one full record without editing it.

Work with two tabs: read the missing-transactions list once into memory, then drive the
transaction search tab per entry.

## Missing-transactions filters

A row of dropdowns sits above the table. These are the recommended defaults. They accept a few false
positives in exchange for precision.

| Control | Value to set | Meaning |
|---|---|---|
| Currency scope | `Alle Währungen außer FIAT` | All currencies except fiat |
| Exchange matching | `Gleiche Börsen matchen` | Also match within the same exchange |
| `Genauigkeit des Betrages` | `95%` | Amount accuracy |
| `Zeitgenauigkeit` | `Moderat (-24h \| +48h)` | Time accuracy |
| Match filter | `Alle 100% Treffer ausblenden` | Hide all 100% matches |

When you compare these times with explorer times, allow for the timezone offset ("Timezone Gotcha"
in [`references/german-reporting.md`](german-reporting.md)).

Other controls: **Suchen** (search box), **Export** (CSV of the current filtered view; prefer it to
scraping), the page-size control (raise it to 100), and sortable column headers.

Columns as shown: `Type` · `Amount` · `Cur.` · `Fee` · `Fee Cur.` · `Wert in EUR` · `Börse` ·
`Trade Gruppe` · `Kommentar` · `Trade ID` · `Datum` · `Treffer`. The value column carries the
account's reporting currency; `Wert in EUR` is the EUR case. Sort ascending on **Datum** to work
oldest first.

**Alle 90-100% Treffer ausblenden** also hides near-matches and leaves entries with no plausible
counterpart. Use it for a first pass on a long backlog, then switch back: the 90-99% band is where
fee-difference and timestamp-drift pairs hide.

The footer `Treffer: Exakt: … | Hoch: … | Mittel: … | Niedrig: … | Kein Treffer: …` breaks the book
down by match quality. **Kein Treffer** (no match) is the real size of the job; most others resolve
once mislabelled pairs are corrected.

**Search by amount, not by date.** The search box accepts a partial amount (`250 usdc`), which is far
more distinctive than a timestamp when you look for the far leg of a transfer. It is also the
quickest check that a fix landed: reload, search the amount again, and expect no hits.

## Search box

Observed in practice: the plain search box on `enter_coins.php` finds a row by its full trade ID or
by a fragment of the transaction hash. The hash fragment is the more useful query, because it also
finds a leg that was imported under a different ID.

It does not always work: some imports use IDs that are not hashes, and a transaction CSV export may
not include trade IDs ([`references/doc-index.md`](doc-index.md), "Backup And Export"). An empty
result does not prove the row is missing: search with **Erweiterte Suche** by date, exchange,
currency, type and amount, as "CoinTracking UI Search Constraints" in
[`references/classification.md`](classification.md) describes. Verify the behaviour on the live page.

## Erweiterte Suche (English UI: Advanced Search)

The plain search box scans all columns at once; it cannot answer "what else happened on this ledger
that day". **Erweiterte Suche** opens per-column search boxes, each with a **Smart / RegEx** toggle:

`Type` · `Buy` · `Cur.` · `Sell` · `Cur.` · `Fee` · `Cur.` · `Exchange` · `Group` · `Comment` ·
`Trade ID` · `Imported From` · `Add Date` · `Date`

Use it to find the counterpart leg of a failed match. Useful combinations (example values):

- `Date` = `07.06.2024` and `Exchange` = `OP`: everything on one chain's ledgers on one day.
- `Cur.` = `WBTC` and `Exchange` = `OP`: does this wallet hold this token at all? Run this check
  before you relabel a currency, so that a fix for one mismatch does not create another.
- `Date` = `2024` and `Cur.` = `WBTC`: widen to a year when the day yields nothing.
- RegEx mode on `Type` for alternatives, for example `Einzahlung|Auszahlung`.

Partial dates work (`07.06.`, then the year). **Erweiterte Suche schließen** closes the row. Search
`Hinzugefügt am` (Add Date) to isolate everything one importer backfilled in one run.

## Inline editing

With **Inline Bearbeitung: An** (bottom control bar), a click on a cell opens a popup with that field
and an **Update** button (`Anzahl:` for an amount, `Datum der Transaktion:` with a date and time
picker). Most transfer-pair fixes are such single-field corrections, and this is faster than the
full dialog.

## Adding a wallet importer for a chain

Go to `Imports` and search the chain name. The form is at
`https://cointracking.info/import/<chain>_address/`. Coverage is broad and includes small L2s, so
check here before you conclude that a chain cannot be imported.

| Field | Notes |
|---|---|
| **Wallet-Adresse** | Public address only. The page states that it grants no access to assets. |
| **Check your … transactions** | `automatisch (1x/Tag)` (daily) or `manuell`. Automatic is the default and keeps the chain from drifting again. |
| Direction | `Eingehende und ausgehende Transaktionen importieren` (both), or incoming or outgoing only. |
| **Importiere eingehende / ausgehende Transaktionen als** | Defaults `Einzahlung` / `Auszahlung` (English UI: Deposit / Withdrawal). Correct for a plain wallet. |
| **Börsenname** (optional) | Defaults to `<CHAIN> Transactions`. Set it to the account's existing convention, for example `<CHAIN> Wallet A`, so the new ledger sorts with the others. |
| **Label**, **Start-Datum** (optional) | The start date limits how far back the import reaches. See "How to Set a Start Date" in [`references/doc-index.md`](doc-index.md), and "Import Start Date After A Close" in [`references/workflows.md`](workflows.md) for the format and the rule after a close. |
| Email toggle | Sends a notice for each detected transfer. |

Then click **Wallet importieren**. A banner tracks progress (`Transaktionen werden importiert von …`,
then `Import abgeschlossen!`); see "Running imports discard open dialogs". Check the list again when
it finishes: a whole cluster of entries often resolves at once.

## Editing a transaction

1. On `enter_coins.php`, enter the trade ID or the transaction hash in the search box and press
   Enter. Use **Erweiterte Suche** when you need to filter by column (see "Search box").
2. Tick the checkbox at the left of the matching row.
3. Click **Editieren**. The **Transaktion bearbeiten** dialog opens.
4. Set **Typ der Transaktion** from the dropdown (see "The transaction-type grid").
5. If needed, set **Datum der Transaktion**, **Anzahl**, **Währung**, **Börse** and **Trade Gruppe**.
6. Fill **Kommentar**, for example `Airdrop ohne Gegenleistung`.
7. Click **Update**.

The dialog's field groups change with the selected type. A one-sided type (for example
`Airdrop (steuerfrei)`) shows one amount block plus `Transaktions Gebühr`. A two-sided type shows
`Eingehend` / `Ausgehend` (`Kauf` / `Verkauf` for a Trade) plus `Trading Gebühren`. Two buttons sit
under the amount block: **Asset Wert anpassen** (override the valuation) and **Als Spam markieren**
(mark as spam; `SKILL.md` gives the English path `Transactions -> Mark as Spam`).

### Running imports discard open dialogs

Edit only when no import job runs. A background import that completes reloads the page and
discards any open edit dialog without a warning. Check for the import-progress banner before you
open a dialog, and do dialog work in the gaps between automatic import runs.

### A multi-row edit drops typed values

Select several rows and click `Editieren`: the form then changes one field on all of them. This
edit removes the typed EUR values (**Asset Wert anpassen**) of every edited row. It did so when the
edit changed a ticker and when it changed the field `Trade Gruppe`. This is the `Editieren` button
with several rows selected. `Gruppiert Editieren/Löschen` is another tool, and this was not tested
with it. An automatic price comes back with the recalculation. A typed value does not, and a coin
without a price, such as an NFT, then shows 0 on that side.

- For a change that does not need the price to be read again (a group, a comment, a label), edit
  one row at a time. A single-row edit carries both stored values in hidden fields and keeps them.
- Before a batch of edits, save the buy value and the sell value of every row. After the last
  recalculation, reload the table and compare each row.
- After each save, compare the row with its state before the save. Only the field you set may
  differ. Empty address fields that become `null` are no change.
- Reload the page after about 200 single-row edits. In one run the page stopped responding after
  about 250 edits in one page session.

### Marking spam and deleting

**Als Spam markieren** flags the token itself, independent of the transaction's type.

- The button is rendered per chain and **does not always appear on first load**. Reload the page
  before you conclude that a chain does not support it. It is supported more widely than it first
  appears.
- **Marking as spam is also a bulk delete.** After the mark, CoinTracking reports how many
  transactions the token has and offers to delete all of them, with a prompt of the form
  `<TICKER> wurde als Spam markiert. Es gibt [<n>] zugehörige Transaktionen. Möchten Sie alle davon
  löschen?`. Confirming deletes every row that the count covers, not only the row you opened. Most
  often these are the rows of one ticker.
- **The count can cover more than one ticker.** In one run the mark counted every row of the
  token's contract, and two tickers shared that contract. Before the mark, count the rows whose
  contract equals the token's contract (the row fields `buy_coin_contract` and
  `sell_coin_contract`), and run the disposal check below on every ticker among them. Name the
  rows of every such ticker in the confirmation request. The prompt appears after the token is
  marked. When its count is higher than the rows you checked, click `Abbrechen`: no row is
  deleted, and the mark stays. The edit form then offers **Aus Spam entfernen** to remove it.
- **Before you mark or delete, check for a later disposal.** Search the ticker across all
  transactions. If the token was ever sold or swapped, the receipt must stay: a delete leaves the
  disposal with no acquisition and breaks the cost basis. Delete only when the search is empty.
  If the same search shows a purchase or another real acquisition of the ticker, do not mark the
  ticker as spam: select the verified spam rows and use **Löschen**.
- Because the confirmation deletes all rows of the ticker, it is a destructive bulk edit: create a
  backup first and get an explicit confirmation that names the ticker and each affected row by
  trade ID plus import source.
- **Löschen** deletes only the selected rows.

After a delete, wait until the recalculation (`Recalculating…`, `Berechne neue Trades`, `Berechne die
Trading Bilanz`) finishes before you judge the list. A recalculation can hang: in one run its popup
stayed at one step for 50 minutes, where other runs on that book took 1 to 5 minutes. Cancel only
a run that has stayed at one step far longer than a usual run. The popup's `abbrechen` link cancels
it, and the banner link on the tax report page starts it again. Wait until that banner is gone
before you run a check or create a report. After a multi-row edit, the stored values of the edited rows
show 0 until it finishes. CoinTracking's spam articles are listed in
[`references/doc-index.md`](doc-index.md) under "Data Validation".

Row action buttons: `Neu` (new) · `Editieren` (edit) · `Duplizieren` (duplicate) ·
`In Trade umwandeln` (convert to trade) · `Löschen` (delete) · `Gruppiert Editieren/Löschen`
(grouped edit or delete; useful when several entries of the same spam token get the same
treatment). `In Trade umwandeln` is only for a verified swap between different assets; see
[`references/missing-transactions.md`](missing-transactions.md).

### Programmatic bulk selection: the index-space trap

These rules apply when an agent selects rows by running JavaScript in the logged-in page, with any
tool. The table is a DataTables table, and its API has two index spaces:

- `dt.rows().data().toArray()` returns rows in **current display order** (sort applied).
- `dt.rows([i1, i2, …])` addresses **internal row indexes** (insertion order).

Positions from `toArray()` passed to `dt.rows([...])` point at unrelated rows; a bulk delete with
them deletes the wrong rows, and only a backup restore recovers them. The delete dialog states **how
many** rows it deletes, never **which**, so its count does not catch this.

Rules for every bulk selection:

1. **Select with the selector-function form.** It is aligned by definition:
   `dt.rows((i, data, node) => IDS.has(String(data.DT_RowId).replace('row_',''))).select()`
2. **Check the content of the selection before any bulk action.** Before you trigger `Löschen` or
   another bulk action, read the selection back and require **set equality with the target IDs**,
   not only a matching count:
   `dt.rows({selected:true}).data().toArray().map(r => String(r.DT_RowId).replace('row_',''))`.
   Stop unless this set equals the target set exactly. Only then trigger the button, and check the
   dialog count as a second gate.
3. **Verify on a fresh page load.** After a delete, the same page instance can keep the deleted rows
   in its client cache while the row count drops, so neither signal is reliable. Reload
   `enter_coins.php` and wait for the table to load. On a large book the table can block the page's
   main thread for minutes; probe `$.fn.DataTable.isDataTable('#trade_table')` before you query it.
   Then verify by row-ID presence: every deleted ID is absent, and every kept ID is present.
4. **Select only by `DT_RowId`.** `DT_RowId` (`row_<id>`) is stable across ordinary page loads and
   equals CoinTracking's row ID. It is the only safe selection key. Never select by table position.
5. **A backup restore reassigns row IDs.** After a restore in replace mode, many rows carry new
   `DT_RowId` values, and every ID captured before the restore is void. Derive the targets again by a
   content fingerprint: type, ticker, amount, wallet, date, transaction hash and `Importiert von`.
   Require a one-to-one match before you select anything: each fingerprint matches exactly its
   expected number of rows, and the number of distinct rows equals the target count. Duplicate
   imports share every field except `Importiert von`, so a fingerprint without it cannot separate the
   row to delete from the row to keep.
6. **Restore in replace mode.** The restore dialog offers `Bestehende Transaktionen behalten`
   (keep existing transactions, a merge) and `Bestehende Transaktionen vor der Wiederherstellung
   löschen` (delete existing transactions before the restore, a replace). Use replace to recover a
   known state. The merge behaviour against existing rows was not verified.

### Duplizieren, for adding a related transaction

To create a transaction that belongs with an existing one (an unwrap after a bridge arrival, a
disposal after an outflow, a missing bridge leg), select the original and click **Duplizieren**, not
**Neu**. The **Transaktion duplizieren** dialog opens with the original's timestamp, amount,
currency, exchange and trade group, so you change only what differs. With **Neu** you type all of it
again and risk a timestamp that sorts wrongly against the transaction it belongs to.

Duplicate from the row that the new row follows in time, then change only what differs. For example,
in Pattern C (swap-and-bridge), duplicate the bridge-out from the Trade, set it one second later,
and change **Börse** if needed; see "Timestamp discipline" in [`references/transfer-patterns.md`](transfer-patterns.md).

The **Währung** fields autocomplete against CoinTracking's full coin list, and popular tickers have
long lists of bridged and wrapped variants. Typing `USDC` offers `USDCE` (Sonic Bridged USDC.e),
`USDCE2` (Arbitrum Bridged), `USDCE3` (Stargate Bridged USDC Iota EVM), `USDCV`, `USDCN`, `USDCX`
and more. Choose on purpose: a variant that the rest of the book does not use recreates the
ticker mismatch that put the entry on the list.

The same autocomplete is the fastest way to find the right variant for a mispriced coin. Each entry
shows the ticker and the project name, and a search by project name also finds a coin that was
renamed. "Mispriced Trades" in [`references/workflows.md`](workflows.md) gives the procedure.

Recommended conventions for inserted transactions, with their reasons:

- Trade group **`Bridge`** on both legs of a cross-chain movement, so that the pair stays traceable.
- An inserted transaction is offset by exactly one second from the real event it attaches to, so it
  sorts directly before or after that event.
- The **bridge fee goes in the `Transaktions Gebühr` block on the withdrawal**, so the expense is
  visible and not absorbed silently into the amounts.

## The transaction-type grid

The type dropdown expands into a grid of about four columns. Positions matter, because two entries
have almost the same name and opposite treatment. Words in parentheses translate the meaning only.

**Allgemeine Transaktionen**

| Standard | Eingehend (incoming) | Ausgehend (outgoing) |
|---|---|---|
| Trade | Einnahme (income) | Ausgabe (English UI: Spend) |
| Einzahlung (English UI: Deposit) | Geschenk / Trinkgeld (gift or tip received) | Spende (donation) |
| Auszahlung (English UI: Withdrawal) | Belohnung / Bonus (reward or bonus) | Schenkung (gift given) |
| | Staking | Gestohlen / Gehackt / Betrug (stolen, hacked, fraud) |
| | Mining | Verlust (English UI: Lost) |
| | **Airdrop** (taxable at receipt) | Sonstige Gebühr (English UI: Other Fee) |
| | Einnahme (steuerfrei) (tax-free income) | Ausgabe (steuerfrei) (tax-free spend) |

**Erweiterte Transaktionen**

| Fortgeschritten | Margin, Derivate & Futures | Liquidity Mining | Loan & Collateral |
|---|---|---|---|
| Swap (steuerfrei) | Margin Gewinn | LP Rewards | Darlehen erhalten |
| Transfer | Derivate / Futures Gewinn | Remove Liquidity | Collateral erhalten |
| Masternode | Margin Verlust | Receive LP Token | Collateral gesendet |
| Mining (kommerziell) | Margin Gebühr | Provide Liquidity | Darlehen zurückgezahlt |
| Minting | Derivate / Futures Verlust | Return LP Token | Liquidation |
| Dividenden Einnahme | Settlement Gebühr | | |
| Lending Einnahme | Margin Trade | | |
| Zinsen | Derivate / Futures Trade | | |
| Sonstige Einnahme (English UI: Other Income) | | | |
| **Airdrop (steuerfrei)** (not taxed at receipt) | | | |
| Borrowing Gebühr | | | |
| Sonstige Ausgabe | | | |

The two airdrop types sit in different columns: plain **Airdrop** under *Eingehend*, and
**Airdrop (steuerfrei)** under *Fortgeschritten*. The choice between them depends on the
jurisdiction. Under one reading of German private-investor treatment, the tax-free type is the one
for an unsolicited airdrop; [`references/missing-transactions.md`](missing-transactions.md) gives the
reasoning. That is not tax advice: other jurisdictions and other readings differ, and a tax advisor
decides borderline cases.

The dialog shows a hint under the selected type. For `Airdrop (steuerfrei)` it reads *"Einen Airdrop
erhalten, der nicht als steuerpflichtiges Ereignis behandelt wird"*. Use it to confirm the choice.

## Verifying a fix landed

Reload `missing_transactions.php`; the filters persist. A correctly reclassified entry drops off the
list. If it is still there, the type still takes part in matching or the change did not save: check
the entry before you assume the report is stale.

## Tax report list

The list of generated tax reports is on `/tax/`, below the settings box. The report settings and
warnings are in [`references/workflows.md`](workflows.md) ("Tax Report Warnings").

- **Open a report** with the **Bericht** button on its row. A direct visit to the report's hash
  address (`/tax/#/std/<n>`) loads the list, not the report.
- **Delete a report** only with the user's explicit approval for that report number. A deletion
  cannot be undone. Before you ask, check that no year-close record or pending comparison still
  needs the report ("Record A Year-Close Run" in [`references/workflows.md`](workflows.md)). Do not
  delete while an import runs: its end reloads the page and closes open dialogs ("Running imports
  discard open dialogs").
  1. Open the row menu: the three dots at the end of the row.
  2. Click **Bearbeiten / Löschen**. The dialog `Kommentiere oder lösche deinen Steuer Report #<n>`
     opens, with the buttons **Kommentar speichern**, **Steuer Report löschen** and **Abbrechen**.
  3. Read the report number in the dialog. If it is not the approved number, click **Abbrechen**.
  4. Click **Steuer Report löschen**. A second dialog opens: `Steuerbericht #<n> löschen?`, with the
     text `Diese Aktion kann nicht rückgängig gemacht werden`.
  5. Read the report number again, then click **Ja, löschen**.
- Both dialogs are part of the page, not browser dialogs: click their buttons in the page.
- Do not use the link **Gruppiert Löschen/Umbenennen** in the first dialog.
- After a deletion, the list holds one row less and the rows below it move up. Read the list again
  before the next deletion, and do not reuse a row position from before.

## Scale

CoinTracking suggests switching from CSP to SSP (server-side processing) above 10,000 trades. On a
large book the list is slow: let pages settle before you read them, and prefer a narrow search to
paging.
