# Transfer patterns

Seven patterns cover most rows on the missing-transactions report (Analyse → Fehlende Transaktionen). Each pattern below has a signature, a check that confirms it, the exact fix, and notes that generalise it. The per-row procedure (effort by value, approval, apply) is in [`references/missing-transactions.md`](missing-transactions.md). Click paths for the edit dialog are in [`references/ui-map.md`](ui-map.md). Contract names, explorers and trade-ID anatomy are in [`references/chains.md`](chains.md).

All amounts, dates, tickers, wallet labels and values in the examples are invented. The arithmetic in each example is exact. Wallet labels follow CoinTracking's `<chain prefix> <wallet label>` format, for example `AETH Wallet A`.

UI labels are from the German UI. The public references confirm these English labels: Einzahlung = Deposit, Auszahlung = Withdrawal, Sonstige Gebühr = Other Fee, Kauf = Buy, Verkauf = Sell, Börse = Exchange / wallet, Kommentar = Comment. The English labels of Duplizieren, Neu, Swap (steuerfrei), Airdrop (steuerfrei), Als Spam markieren, Löschen, In Trade umwandeln, Trade Gruppe, Transaktions Gebühr, Typ der Transaktion, Eingehend and Ausgehend were not verified.

The safety rules in [`SKILL.md`](../SKILL.md) apply to every fix here: propose first, name each affected row by trade ID and **Importiert von** in the approval request, and take a backup before any bulk delete.

| Pattern | Signature | Fix |
|---|---|---|
| **A**: bridge split by a wrapped-token mismatch | Two adjacent rows; withdrawal minus fee equals deposit; tickers differ | Align the tickers and the fee currency; insert a Swap (steuerfrei) for the wrap or unwrap |
| **B**: mass distribution | One sender, hundreds of recipients, a batching contract | Airdrop (steuerfrei); check the ticker variant |
| **C**: swap-and-bridge in one transaction | Different assets, different chains, minutes apart, both orphaned | Edit the withdrawal into a Trade for the gross swap amount; insert a `Bridge` withdrawal with the bridge fee one second later; keep the arrival |
| **D**: bridge to a chain that is not imported | The explorer shows a bridge to a chain with no ledger in the book | Add CoinTracking's importer for that chain |
| **E**: spam NFT drop | ERC-1155, dozens of identical mints, zero value | Check for a disposal; then mark as spam and delete |
| **F**: intent swap settled in two transactions | Same wallet, different assets, minutes apart, value parity | Convert the two rows into one Trade |
| **G**: relay cross-chain execution | Native-coin withdrawal on chain A; an NFT or token arrives on chain B | Convert the two rows into one Trade and check the wallets; pair failed-fill refunds as equal legs plus one fee |

## Evidence shortcut: the transaction action box

Before any manual tracing, read the **Transaction Action** box at the top of the explorer's transaction page (Etherscan, Basescan, Arbiscan and the other Etherscan-family explorers). For Relay, Mayan and similar intent bridges, the box names the bridge and cites the exact transaction hash on the counterpart chain, for example "Deposit 312.40 USDC to Base via Relay with transaction `<tx-hash>`". One lookup confirms or refutes a cross-chain pair. Solana legs appear the same way on the EVM side: "Withdraw 0.004 ETH from Solana via Relay with transaction `<solana-signature>`".

A sweep of these boxes across all open swap-and-bridge candidates is fast. It also exposes false pairs: a supposed pair can turn out to be a relay purchase (Pattern G) or a bridge to a different chain than the supposed partner.

**Value parity.** Compare the value at the transaction date (`Wert in EUR` on a EUR account) of the two legs. If the in-leg is worth much more than the out-leg, the two rows are probably not a pair. A bridge loses a fee; it never gains value.

---

## Pattern A: bridge transfer split by a wrapped-token mismatch

### Signature

Two adjacent rows, seconds apart, both in trade group `Bridge`:

| Type | Amount | Cur. | Fee | Wert in EUR | Börse | Datum |
|---|---|---|---|---|---|---|
| Withdrawal | -0.42815530 | WETH | 0.00063210 ETH | 1,287.43 | BASE Wallet A | 07.06.2024 09:41:27 |
| Deposit | 0.42752320 | ETH | | 1,291.06 | ETH Wallet A | 07.06.2024 09:41:39 |

`0.42815530 − 0.00063210 = 0.42752320`, exactly. The rows are twelve seconds apart and both carry `Bridge`. This is one transfer: WETH left Base and the same amount arrived on Ethereum. The importer recorded the arriving asset as `ETH` and the departing asset as `WETH`, and the matcher does not pair two different tickers.

Do the subtraction on every pair of adjacent rows. It is the strongest signal on the report and it costs nothing.

### Confirm

Check whether the *withdrawal* side carries the wrong label instead. Search the source ledger for other transactions in that ticker: an earlier ETH → WETH swap, or an LP withdrawal paid out in WETH, shows that the wallet really held WETH and that the outgoing label is correct. Without this check you can fix the mismatch in the wrong direction and corrupt a balance that was correct.

**Check the fee currency.** The importer can label the bridge's deduction with the native coin's ticker (`ETH` here) although the bridge deducted the transferred token. The identity shows which asset was deducted: withdrawal minus fee equals deposit only when the fee came out of the WETH. Set the fee currency to the asset that was deducted (`WETH` here), so that the fee is not counted in two assets. CoinTracking's exact fee semantics (whether it books a fee on top of the amount or inside it) were not verified; after the fix, check the wallet's balance in both assets.

### Fix

The wallet held WETH on the source chain and holds ETH on the destination chain. Two things happened: a bridge transfer and an unwrap. Book both.

1. **Align the transfer legs.** Edit the deposit's currency from `ETH` to `WETH`, and set the withdrawal's fee currency to `WETH` (the fee-currency check under "Confirm" above). Both sides now read WETH and the pair matches. Inline editing makes each of these one cell edit.
2. **Insert the unwrap as its own transaction.** Select the deposit and use **Duplizieren**, not **Neu**. The duplicate inherits the timestamp, the Börse and the trade group, so you change only what differs:
   - Typ der Transaktion: **Swap (steuerfrei)**
   - Datum: the deposit's timestamp **plus one second** (`07.06.2024 09:41:40`). The unwrap must sort after the arrival.
   - Eingehend: `0.42752320 ETH` · Ausgehend: `0.42752320 WETH`
   - Börse: the destination ledger (`ETH Wallet A`)

### Why Swap (steuerfrei) and not Trade

A wrap or unwrap of the same underlying asset is not a disposal: it is the same asset in a different representation. Under one reading of German private-investor treatment, a Trade here would realise a gain and restart the holding period. The tax-free swap type exists for this case and for similar equivalences (stETH ↔ ETH, WBTC ↔ BTC). This is method, not tax advice: other jurisdictions and other readings differ, and a tax advisor decides borderline cases.

### Verify

Reload the missing-transactions report. If the entry is still listed with a tiny residual, the *other* leg still carries the old ticker: apply the same currency correction there. Both rows then leave the report.

### Generalising

Any pair where withdrawal minus fee equals deposit within a plausible window is one movement. A ticker difference is one cause. Other causes: the two ledgers are not cross-matched under the "Gleiche Börsen matchen" setting, or the timestamps fall outside the time tolerance. In each case the fix is a correction, never a reclassification to income.

---

## Pattern B: mass distribution (airdrop) with no counterpart

### Signature

| Type | Amount | Cur. | Fee | Wert in EUR | Börse | Datum |
|---|---|---|---|---|---|---|
| Deposit | 412.50 | XMPL | 0.0315 | | AETH Wallet C | 23.10.2024 16:52:08 |

A token deposit with no matching withdrawal anywhere in the book.

### Value it at the transaction date first

At today's price of about 0.011 EUR, 412.5 XMPL is worth about 4.54 EUR. That looks like a small amount to close quickly, and that conclusion is wrong. On the transaction date the price was about 0.74 EUR, so the deposit was worth **305.25 EUR**. The price fell about 98.5% since then. The row is far above the upper threshold and needs a full trace.

Pull the historical price before you apply a value threshold: CoinTracking's own `Wert in EUR` column (already priced at the transaction date, in the account's reporting currency), or the historical-data page of a price site. The default thresholds are in [`references/missing-transactions.md`](missing-transactions.md).

### Read the explorer

On the chain's explorer, the transaction shows:

- **Transaction Action:** a batch call, for example `Call Scatter ERC20Token Function`
- **ERC-20 Tokens Transferred:** several hundred, all from one sender to distinct recipients, about 1,100 XMPL (814 EUR at the date's price) each
- Value 0; the sender paid an ordinary gas fee

One sender, hundreds of recipients, a batching contract, and recipients who did nothing to trigger it: this is a distribution, not a transfer that the wallet owner started. Contract names in the `Scatter` / `Disperse` / `MerkleDistributor` family are a strong sign; so is a transfer count in the hundreds.

When the transfer list alone is ambiguous, look at the **Internal Txns**, **Logs** and **State** tabs and at the decoded input data.

### Corroborate before you conclude

The on-chain shape says "distribution". It does not say *whose*. For a material row, search the web for a known distribution on that chain at that date ("was there an XMPL airdrop on <chain> in <month> <year>"). A common answer: no airdrop by the token's protocol, but the chain itself ran an ecosystem-wide points or airdrop campaign at the time, with rewards based on wallet holdings and DeFi activity. That still classifies the row.

The standard for a material row is on-chain evidence *plus* a named campaign that fits the date and the wallet's activity. Put the finding in **Kommentar** so that the reasoning survives; a later reader or an auditor must not have to repeat the work.

Where the corroboration is thin, say so. Treat a single explorer read on a row above the upper threshold as provisional, and flag it for more research instead of presenting it as settled.

### Check for a ticker collision

The same ledger also holds `XMPL2`: a buy of 980 XMPL2 and a later sale of 1,392.5 XMPL2. The sale is exactly 980 + 412.5. The token had migrated to a new contract, CoinTracking listed the asset under two tickers, and the importer gave this deposit the other one. A chain rebrand or a token migration can have the same effect across two ledgers. CoinTracking appends a digit to a ticker to tell such variants apart.

So the fix is two changes: set the type to **Airdrop (steuerfrei)** *and* correct the currency to `XMPL2`, so that the position lines up with the later sale. With the wrong ticker, the sale of 1,392.5 XMPL2 exceeds the 980 XMPL2 held and the balance goes negative; the cost basis of the sale is also wrong. Whenever a token exists in variants, check which variant this row is against the contract address on the explorer before you save.

### Generalising

Mass distributions are the most common genuine cause of unmatched deposits (as distinct from a matching failure). The type is nearly always **Airdrop (steuerfrei)**, with the comment `Airdrop ohne Gegenleistung`. The type choice depends on the jurisdiction; the reasoning for German accounts is in [`references/missing-transactions.md`](missing-transactions.md). What varies is how much corroboration the value justifies, and whether CoinTracking assigned the correct ticker.

The later *disposal* of an airdropped token is a separate entry. Book it as a Trade. It often shows up as Pattern C.

---

## Pattern C: swap-and-bridge in one transaction

### Signature

Two rows that look unrelated: different assets, different chains, about ten minutes apart. Both sit on the report on their own, and neither obviously belongs to the other.

| Type | Amount | Cur. | Börse | Datum |
|---|---|---|---|---|
| Withdrawal | 1,250.00000000 | QRZ | BASE Wallet B | 16.09.2024 18:03:12 |
| Deposit | 846.26841500 | USDC | AETH Wallet B | 16.09.2024 18:14:55 |

### Read the explorer

The source-chain transaction settles it. Its **Transaction Action** box reads:

> Deposit **846.512730 USDC** to **Arbitrum** via **<bridge>** with transaction `<tx-hash>`

The detail confirms the shape:

- **From:** the wallet itself · **To:** a routing aggregator's contract (for example LI.FI, Socket or Squid)
- **Several ERC-20 transfers** that walk QRZ through one or more DEX pools or a DEX aggregator, ending with the aggregator handing 846.512730 USDC to the bridge pool
- An **internal transaction** if the bridge charges its fee in the chain's native coin

One action did three things: it sold QRZ for USDC across DEX pools, handed the USDC to the bridge, and the bridge paid out on the destination chain. The importers saw only the two ends.

Recognising the middle depends on contract names: see the aggregator and bridge list in [`references/chains.md`](chains.md). The Transaction Action box usually states the whole event in one sentence; read it before you scroll into the transfer list.

### Find the far leg

Take the amount and the timestamp from the explorer, then search CoinTracking around them:

- **The amount is the strongest key.** Search `846 usdc` on the missing-transactions report. Amounts are far more distinctive than dates.
- **Bridges take about five to fifteen minutes.** Search a window after the source timestamp, not the same minute. Here: out at 18:03:12, in at 18:14:55.
- The arriving amount is slightly *less* than the amount that entered the bridge (846.512730 → 846.268415). The difference, 0.244315 USDC, is the bridge fee. Record it (see below).

If the far leg is *also* on the report, the two rows are one event. Check this explicitly: it turns two open items into one.

### Fix: the withdrawal becomes the Trade, then insert the bridge-out

The QRZ withdrawal records the right outflow in the wrong form: the QRZ was sold, not moved. One transaction is missing: the USDC that left the source chain.

1. **Edit the original withdrawal into the Trade.** Open the QRZ withdrawal with **Editieren** → type **Trade** → Verkauf `1250.00000000 QRZ`, Kauf `846.51273000 USDC`, Börse `BASE Wallet B`. Keep its timestamp (`16.09.2024 18:03:12`) and its network fee. Use the **gross** amount that the swap produced, as the explorer shows it entering the bridge. Do not use the smaller amount that arrived.
   Do not duplicate the withdrawal into a Trade and keep it. The kept withdrawal and the Trade would both debit 1,250 QRZ, so the wallet would lose 2,500 QRZ for a 1,250 QRZ outflow, and the kept withdrawal would stay on the report because nothing pairs with it.
2. **Insert the bridge-out**, on the source chain, **one second after** the Trade. Select the Trade and use **Duplizieren** → type **Auszahlung** → `16.09.2024 18:03:13` → Anzahl `846.51273000 USDC`, **Transaktions Gebühr `0.24431500 USDC`** (in place of the inherited fee), Börse `BASE Wallet B`, Trade Gruppe `Bridge`.

Keep the original deposit unchanged. It is the real arrival; it now has a counterpart.

### Record the bridge fee

It is tempting to put the *arriving* amount (846.268415) on both the Trade and the withdrawal: the legs then match exactly with nothing left over. Do not do this. It understates the sale proceeds by the fee, and it removes a real cost from the books instead of recording it as an expense.

The correct split is `846.512730 out − 0.244315 fee = 846.268415 in`. CoinTracking's matcher handles this: withdrawal minus fee equals deposit is the same arithmetic it uses for ordinary transfers (the Pattern A signature). Recording the fee still matches, and the fee stays on the books.

The fee currency is the one the bridge actually charged. Many bridges deduct the fee from the transferred token (USDC here). Some charge the chain's native coin instead; that fee then appears under **Internal Transactions** on the explorer, not in the ERC-20 list, and you record it in that currency.

The result reads in the order of events: QRZ is sold for USDC on the source chain (the Trade) → USDC leaves the source chain (the bridge-out) → USDC arrives on the destination chain (the original deposit). The arrival has a counterpart and leaves the report.

### Timestamp discipline

The Trade keeps the original withdrawal's timestamp. The bridge-out goes **one second after** the Trade, because it happens in the same source transaction. The invariant is: Trade, then bridge-out, then arrival. Lane 3 in [`references/bulk-workflow.md`](bulk-workflow.md) uses the same rule. Rows sort by timestamp. An inserted row on the wrong side of its neighbour produces a negative intermediate balance and can break the FIFO order of the cost basis. One second is enough separation and keeps the group together on screen.

### Watch the currency dropdown

The **Währung** autocomplete offers many USDC variants: `USDCE`, `USDCE2`, `USDCE3`, `USDCV`, `USDCN` and more, each a bridged or wrapped version on some chain. A bridged variant where the rest of the book uses plain `USDC` recreates the ticker mismatch you are fixing. Use the ticker of the existing arrival row unless you have a reason not to.

### Generalising

Any aggregator or bridge front end (LI.FI, Socket, Squid, Across, Stargate, Jumper) can combine a swap and a cross-chain transfer in one transaction. Each produces the same signature: two orphans on different chains. The recipe is always the same:

1. Identify the middle on the explorer.
2. Find the far leg by amount.
3. Turn the original withdrawal of the sold asset into a **Trade** for the gross swap amount from explorer evidence. Edit the row; do not keep it next to a new Trade.
4. Insert an **Auszahlung** of the bridged asset, tagged `Bridge`, one second after the Trade, with the bridge fee on it. It pairs with the existing **Einzahlung**, which stays unchanged.

Convert to a Trade only when the explorer shows a swap. If the transaction only bridged (no swap, the same asset at both ends), it is not this pattern: the original withdrawal is the bridge-out, so pair it with the deposit as a transfer (Pattern A covers a ticker mismatch).

---

## Pattern D: bridge to a chain that was never imported

### Signature

| Type | Amount | Cur. | Fee | Wert in EUR | Börse | Datum |
|---|---|---|---|---|---|---|
| Withdrawal | -0.02518400 | ETH | 0.00018400 ETH | 61.73 | ETH Wallet C | 03.11.2024 22:19:48 |

An ordinary-looking ETH outflow with no counterpart anywhere, because the counterpart is on a chain that CoinTracking does not import for this wallet.

### The function name identifies it

The explorer's **Transaction Action** reads "Deposit 0.025 ETH to <L2 name>" (`0.02518400 − 0.00018400 = 0.02500000`). The **To** field is a contract named `<L2 name>: L1StandardBridge (Proxy)`, and the decoded **Input Data** shows:

```
Function: bridgeETHTo(address _to, uint32 _minGasLimit, bytes _extraData)
```

`bridgeETHTo` on an `L1StandardBridge` is the OP Stack canonical bridge: this is a deposit to an L2. One line replaces a lot of guessing. Check the decoded function name on every unidentified transaction before anything else.

### Do not start by searching the destination explorer

The obvious move is to open the destination chain's explorer and find the arrival. That is often slow. Small chains' explorers can shut down with the chain's operations. Multi-chain aggregator explorers may list the address but offer no way to page back far: no page parameter in the URL, click-only pagination, a short date filter, or no entry for the chain at all.

### Fix: add the importer

Check CoinTracking's importer catalogue first: Imports → search the chain name → open that chain's address importer → paste the wallet address → import. The import form's settings are in [`references/ui-map.md`](ui-map.md).

One import pulls in the missing counterpart *and every other unmatched row on that chain*, and keeps doing so on each scheduled run. It fixes the class of rows, not one row, in minutes instead of hours.

**When a row bridges to a chain that has no ledger in the book, check the importer catalogue before you trace anything.** Coverage is broader than expected and includes small L2s. When it applies, this is the step with the highest return in the workflow.

While the import runs, annotate the open row so that it reads as pending, not unexamined: trade group `Bridge`, and a comment that names the destination (for example `To <L2 name>`).

### If there is no importer

Trace the arrival, and expect friction: see the fringe-chain section in [`references/chains.md`](chains.md). Where an explorer is missing or unusable, query an RPC endpoint directly; that is often faster than a bad UI. Find an endpoint (chainlist.org), then script the address's history. Many public endpoints prune old state, so historical queries can need an archive node. For exact on-chain balances or state at a block or date, use the public skill `onchain-reconcile`.

---

## Pattern E: spam NFT drop

### Signature

| Type | Amount | Cur. | Wert in EUR | Börse | Kommentar | Datum |
|---|---|---|---|---|---|---|
| Deposit | 1.00000000 | N-XQ17Z | 0.00000000 | BASE Wallet C | `SPAMX [1]` | 12.08.2024 04:26:51 |

An unknown NFT with a machine-generated ticker and zero valuation.

### Strip the suffix from the trade ID

NFT trade IDs carry a trailing `_<nft-id>` segment after the hash (`<tx-hash>_<nft-id>`). It is not part of the transaction hash. Remove it before you search the explorer; otherwise the lookup returns nothing and the transaction seems not to exist.

### Read it

On the chain's explorer the transaction shows **ERC-1155 Tokens Transferred** in the dozens: identical "For 1 of Token ID [1]" transfers from one vanity address (many leading zeros, `<vanity-zero sender address>`) to many unrelated recipients, zero native value, trivial gas.

This is Pattern B's shape in ERC-1155 form. Unsolicited mass NFT mints to addresses that did nothing are almost always spam, often phishing bait that leads holders to a malicious site.

### Check for a disposal, then delete

Search the ticker across all transactions. **If the token was ever sold or swapped, keep the receipt** and book it as **Airdrop (steuerfrei)**: deleting the acquisition leaves the disposal with no cost basis.

If the search is empty, nothing tax-relevant happened. Use **Als Spam markieren** in the edit dialog, then **Löschen**. The row leaves the report and the token stops cluttering the portfolio.

**Als Spam markieren is also a bulk delete.** After the mark, CoinTracking states how many transactions the token has and offers to delete all of them in one step. So run the disposal check on the *ticker*, not on the one row, because the deletion takes every row of that ticker. If the ticker's other rows include a purchase or another real acquisition, do not mark it as spam: delete only the verified spam rows with **Löschen**. Take a backup before you confirm, and name the ticker and each affected row (trade ID, date, amount, Börse, **Importiert von**) in the approval request. The count can also include the rows of another ticker of the same contract; `references/ui-map.md` ("Marking spam and deleting") says how to check that.

The spam button is rendered per chain and does not always appear on the first page load. **Reload the page** before you conclude that a chain does not support it. After a delete, CoinTracking recalculates ("Berechne neue Trades / Berechne die Trading Bilanz"). Let it finish before you judge whether the report changed.

### Why delete rather than classify

A tax-free airdrop is correct for an unsolicited token with real value, or for one that was later sold: the receipt must exist for the disposal to make sense. A worthless spam NFT that was never touched has no tax consequence, so the accurate record is no record. Classifying it instead carries permanent noise into every later report.

The gate between the two answers is the disposal search, not the token's appearance. Run it.

---

## Pattern F: intent swap settled in two transactions (CoW Swap and similar)

### Signature

Two orphans on the *same* wallet, seconds to minutes apart, in different assets:

| Type | Amount | Cur. | Wert in EUR | Börse | Datum |
|---|---|---|---|---|---|
| Withdrawal | -3.20000000 | ETH | 7,354.12 | ETH Wallet A | 22.04.2025 14:08:19 |
| Deposit | 8,019.55210300 | USDC | 7,351.88 | ETH Wallet A | 22.04.2025 14:09:02 |

CoW Swap and other intent-based routers settle a swap in two on-chain transactions. In the first, the sell token leaves the wallet toward the settlement contract. In the second, the buy token arrives after a solver executes the order. CoW Protocol's settlement contract is the public contract GPv2Settlement, `0x9008D19f58AAbD9eD0D60971565AA8510560ab41`. The importer sees two unrelated transfers. Both land on the report, and the matcher can never pair them because the currencies differ.

### The offline signature: value parity

The two legs are the same value in different assets. Their values at the transaction date typically agree within about 1 %; here 7,354.12 EUR against 7,351.88 EUR, a difference of 2.24 EUR (about 0.03 %). The bulk classifier's mechanical bound is 3 % ([`references/bulk-workflow.md`](bulk-workflow.md)). A genuine transfer cannot produce that across two different assets. Same wallet, different asset, minutes apart and value parity together are near-conclusive before you open an explorer.

### Confirm on the explorer

Open the sell leg's transaction. The token's recipient must be the settlement contract (Etherscan labels it `CoW Protocol: GPv2Settlement`). That one check separates an intent swap from two unrelated transfers that happen to coincide.

### Fix

Convert the two rows into **one Trade**: select both → **In Trade umwandeln**, or delete both and add the Trade. Never add a Trade next to the two rows: the sold ETH and the bought USDC would then each count twice. The Trade has the sell-leg amount as Verkauf and the buy-leg amount as Kauf, on the wallet's Börse, timestamped at the settlement (buy) leg. Which timestamp **In Trade umwandeln** assigns was not verified; check it after the conversion. This records the disposal of the sold asset, which is the tax-relevant event. Do not insert bridge legs: nothing moved between wallets. Convert to a Trade only after the settlement-contract check; a same-wallet pair in the *same* asset is a round trip or a refund, not a swap.

### The trap for matchers

The near-match can cross-wire with a *real* transfer of the buy token. Example: the wallet receives 8,019.552103 USDC from the settlement and, a few minutes later, sends 8,019.56 USDC to a centralised exchange. CoinTracking's near-match can pair the settlement deposit with the exchange-bound withdrawal at a score close to 100% and leave the true legs stranded.

Rule: **exact-amount matches (to 8 decimal places, or exactly amount minus fee) always outrank near-matches** when you pair transfers.

### Generalising

Any two-step settlement produces this shape: CoW limit orders, 1inch Fusion, UniswapX, and DEX aggregators with private solvers. If a wallet shows a sell-side orphan and a buy-side orphan with value parity, assume an intent swap and verify the settlement contract. Do not treat them as two separate unknowns.

---

## Pattern G: relay cross-chain execution (pay on chain A, act on chain B)

### Signature

A small native-coin withdrawal on one chain and, as the only visible counterpart, an NFT or token that arrives on a *different* chain seconds later. No funds deposit appears anywhere:

| Type | Amount | Cur. | Börse | Datum |
|---|---|---|---|---|
| Withdrawal | -0.00837512 | ETH | OP Wallet B | 05.01.2025 11:32:47 |
| Deposit | 1.00000000 | N-PL4KD | BSC Wallet B | 05.01.2025 11:32:55 |

Relay (relay.link) executes actions across chains. The wallet pays on the origin chain (the transaction goes to a contract labelled `Relay Receiver`), and a solver performs the action on the destination chain from its own liquidity: a purchase, a mint or a swap. **No funds ever land in the wallet on the destination chain**, so there is no bridge arrival to find. Searching for one wastes the whole effort.

### The cross-reference that proves it

The destination-chain transaction's **Transaction Action** names the origin transaction: "Withdraw 0.00829100 ETH from OP Mainnet via Relay with transaction `<origin-tx-hash>`". Look up the destination transaction first (the hash of the NFT or token transfer). If its action box cites the origin hash, the link is proven.

### Fix

Convert the two rows into **one Trade**: select both → **In Trade umwandeln**, or delete both and add the Trade. Sell the origin-chain payment, buy the delivered asset. This records the acquisition cost. The difference between the payment and the cost of the destination action is the relay fee (`0.00837512 − 0.00829100 = 0.00008412 ETH` here), absorbed in the Trade. Convert only after the action box proves the link.

A Trade row has one Börse. After the conversion, check that the delivered asset sits on the destination wallet (`BSC Wallet B`) and the payment on the origin wallet (`OP Wallet B`). If CoinTracking puts both on one wallet, book the Trade on the origin wallet. Then add a `Bridge` withdrawal of the delivered asset from the origin wallet and a `Bridge` deposit of it to the destination wallet, in that order, one second apart, after the Trade. How **In Trade umwandeln** treats two rows on different wallets was not verified.

### Failed fills refund within seconds

A relay fill that fails refunds on the origin chain within seconds, from the relay's solver address (labelled for example `Relay.link: Bridge Solver`), minus a small fee. On the report this appears as a withdrawal and a deposit of almost the same amount, seconds apart, on the same wallet:

| Type | Amount | Cur. | Börse | Datum |
|---|---|---|---|---|
| Withdrawal | -0.00912000 | ETH | OP Wallet B | 13.03.2025 16:27:41 |
| Deposit | 0.00898650 | ETH | OP Wallet B | 13.03.2025 16:27:52 |

Make the two legs equal so that they pair: set the withdrawal amount to the refunded amount, `0.00898650`. Then book the difference once as **Sonstige Gebühr** on the same wallet: `0.00912000 − 0.00898650 = 0.00013350 ETH`. The round trip now nets to zero, and the fee row carries the loss: `0.00898650 + 0.00013350 = 0.00912000 ETH`, the amount that left. Do not keep the full withdrawal and add the fee on top: the two legs already net to −0.00013350 ETH, so the fee row would debit it a second time. Do not convert a round trip in the same asset to a Trade. Expect the *successful* attempt to appear shortly after as a slightly larger withdrawal.

### Generalising

Withdrawal and deposit cycles of the same asset on one wallet, seconds apart, with a small loss, are router refunds, not transfers. Any orphan withdrawal where the explorer shows `Relay Receiver`, `LI.FI` or another solver-based router is a reason to check what happened on *other* chains in the next block or two. The counterpart may not be money.
