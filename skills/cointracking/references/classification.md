# CoinTracking Classification Notes

These are operational heuristics for classifying transactions in CoinTracking. Verify material or ambiguous tax treatment with the live CoinTracking docs and a qualified tax advisor. The airdrop type choice depends on the jurisdiction; `references/missing-transactions.md` explains why the tax-free airdrop type matters for a German account.

To resolve individual rows of the Missing Transactions report, follow `references/missing-transactions.md`. This file gives the meaning of the types and the patterns that are not transfers.

## Common Transaction Types

| Type | German UI | Typical treatment | Notes |
|---|---|---|---|
| Trade | Trade | Disposal/acquisition | Crypto-to-crypto, crypto-to-fiat, fiat-to-crypto, or the swap inside a bridge-and-swap. Not for a wrap or unwrap of the same asset. |
| Deposit | Einzahlung | Not a taxable event by itself | Incoming side of self-transfer or external receipt. Needs context. |
| Withdrawal | Auszahlung | Not a taxable event by itself | Outgoing side of self-transfer. Needs counterpart if it is your own transfer. |
| Income | Einkommen / Sonstige Einnahme | Income category | General rewards, referrals, gameplay rewards. For airdrops, see the two airdrop rows. |
| Airdrop (tax-free); English label not verified | Airdrop (steuerfrei), under *Fortgeschritten* | Jurisdiction-dependent | Unsolicited receipt without consideration. In one German reading the receipt is not taxed and a later sale is a private-sale gain. |
| Airdrop; English label not verified | Airdrop, under *Eingehend* | Income at receipt | In the same German reading, taxed as income at the value on the day of receipt. Easy to confuse with the tax-free type. |
| Swap (tax-free); English label not verified | Swap (steuerfrei) | Not a disposal | Wrap or unwrap of the same underlying asset (WETH and ETH, WBTC and BTC, stETH and ETH). |
| Staking | Staking | Income category | Staking rewards. Delegations/undelegations are usually self-transfers, not rewards. |
| Mining | Mining | Income category | Mining payouts. |
| Spend | Ausgabe | Disposal | Paying for goods/services with crypto. |
| Other Fee | Sonstige Gebühr | Fee/expense treatment | Standalone chain, exchange, funding, or protocol fee. |
| Lost | Verlust | Special handling | Lost/stolen/delisted assets need careful review. |
| Provide Liquidity, Remove Liquidity | Provide Liquidity, Remove Liquidity, under *Liquidity Mining* | Disposal and acquisition in the tax report | Do not use. Book a transfer to a pool wallet; see "LP Provide / Remove". A German tax report listed a `Provide Liquidity` row as a sale at market value (observed; a report setting for liquidity pools can change this). |
| Receive LP Token, Return LP Token | Receive LP Token, Return LP Token, under *Liquidity Mining* | Acquisition and disposal of the pool token | Do not use. A German tax report listed a `Return LP Token` row as a sale of the pool token (observed). Pool tokens have no market price in CoinTracking. |

## Missing Transaction Meaning

CoinTracking's Missing Transactions report flags deposits or withdrawals without a matching counterpart.

A clean internal transfer usually has:

- withdrawal from source account
- deposit to destination account
- same currency/ticker
- similar amount after fees
- plausible timing: within the report's time window (by default about -24h to +48h), plus the timezone allowance in `references/german-reporting.md`; bridges usually arrive within minutes
- both sides controlled by the user

Common causes of missing rows:

- not all exchanges/wallets are imported
- bridge source or destination chain missing
- exchange internal transfer between spot/futures/subaccounts
- spam/dust airdrops
- NFT transfer artifacts
- LP provide/remove rows
- staking delegate/undelegate rows
- duplicate import suppression skipped one side
- wrapped or rebranded ticker on one side (WETH out, ETH in)
- an exchange merged or split several transfers

The resolution procedure and its action order are in `references/missing-transactions.md`.

## Patterns

### Same-Token Bridge

Withdrawal on source chain plus deposit on destination chain, same ticker and similar amount after bridge fee. Treat as internal transfer when both wallets are owned by the user.

### Bridge And Swap

If the bridge route swaps into a different asset (USDT withdrawn, USDC received), the swap is a disposal. The original USDT withdrawal becomes the Trade: edit it into a Trade that sells the USDT and buys the gross amount the swap produced, as the explorer shows it, and keep its timestamp. Do not keep the withdrawal next to a new Trade; that debits the USDT twice. Then insert a USDC withdrawal tagged `Bridge` on the source wallet, one second after the Trade, for the gross amount with the bridge fee on it. Keep the original USDC deposit; it pairs with that withdrawal. Do not book the net arrival as the swap proceeds. If the only change is a wrap or unwrap of the same asset (WETH out, ETH in), it is a Swap (steuerfrei), not a Trade. `references/transfer-patterns.md` has the worked recipes.

### LP Provide / Remove

Book liquidity as a transfer between the wallet and a pool wallet. Do not use the types `Provide Liquidity`, `Remove Liquidity`, `Receive LP Token` and `Return LP Token`, unless the user asks for them.

A pool wallet is an account label of its own for one pool position, for example `ETH Uniswap Pool ETH-USDC`. Start the label with the chain prefix and use no square brackets: the scripts read text in square brackets as the chain (`references/chains.md`). Two positions that share a coin need two labels. On one label, the exit of one position uses the coins of the other. CoinTracking cuts an account name at 32 characters (observed in an Excel import in December 2026), so keep each label within that length: two long labels that differ only after the cut become one account.

- **Provide:** book a `Withdrawal` from the wallet and a `Deposit` of the same coins and amounts on the pool wallet.
- **Remove:** book a `Withdrawal` from the pool wallet and a `Deposit` on the wallet.
- **Rewards:** first separate the coins that the protocol paid as a reward or a fee from the returned stake. Book them as `LP Rewards` on the pool wallet. Do not count them again in the changed mix. Many pools keep the fees inside the position and pay no separate amount. Then tell the user that the fees are part of the returned stake, and ask how to book them.
- **Changed mix:** a pool usually returns another mix of coins than it took in. Compare the returned stake with the stake paid in, coin by coin:
  - One coin came back higher and another lower: book the difference as a `Trade` on the pool wallet. A `Trade` row has one coin on each side. When the difference has more than two coins, book one `Trade` for each pair. When the split between the pairs is not clear, ask the user.
  - Every coin came back higher: book the surplus as `LP Rewards`.
  - Every coin came back lower: this is a shortfall, see below.
- **Order:** give the `Trade` and the reward rows a time at least one second before the `Withdrawal` from the pool wallet. CoinTracking can process a withdrawal before a receipt of the same second. Check the Transaction Flow Report after the booking.
- **Partial exit:** compare the payout with the part of the stake that the redeemed pool tokens or liquidity units stand for, not with the whole stake. The other part stays on the pool wallet.
- **Shortfall:** when the pool returned less of every coin than the stake, ask the user how to book the rest. Do not book a loss on your own. A lower amount of one coin with a higher amount of another is a changed mix, not a shortfall.
- **Pool token:** do not book a pool token that stays in the wallet or in the protocol until the exit. The pool wallet holds the stake. A pool token that the user sold, swapped or sent to another person is an asset of its own: keep its rows and ask the user how to book that position.
- **Entry booked as a trade:** a position can already be booked as a `Trade` of a coin for the pool token, for example a position in a yield market. Then the pool token is the asset of the position. Close it in the way it was opened, with a `Trade` of the pool token for the coins that came back. Do not convert it to a pool wallet without the user's decision: the conversion moves the result between years, and it turns a part of the gain into reward income.
- **Full exit:** after a full exit, every coin on the pool wallet is at zero. A remainder is a missing row.

An importer can create rows of the four liquidity types. It can also book the pool token as a plain `Deposit` or `Withdrawal`, or as a pair when the token goes to a farm. Convert one position at a time.

Before the first edit:

- Get the user's approval for the whole conversion of the position. Name its rows and their years. The conversion changes the tax report, because the sales that the liquidity types made disappear.
- For a row of a year whose tax return is filed, follow the rule on filed years in `references/workflows.md`.
- Search the pool token's ticker across all transactions. When the token has a disposal other than its return to the pool, do not convert the position.

Then:

1. Change each `Provide Liquidity` row to a `Withdrawal` and each `Remove Liquidity` row to a `Deposit`. Keep the amount, the time and the Tx-ID.
2. Add the counter rows on the pool wallet, and the `Trade` and reward rows of each exit.
3. Delete the pool token rows of the position: `Receive LP Token`, `Return LP Token`, and plain `Deposit` or `Withdrawal` rows of the pool token. The backup rule in `SKILL.md` applies before the deletion. Check that the pool token's balance is zero after it.
4. Check after the next import that the deleted rows did not return. An importer can bring a deleted row back at each run. When the rows return, tell the user. Delete them again only after the start date of the import job is set: "Import Start Date After A Close" in `references/workflows.md` says when that is allowed.

Reasons for this rule:

- **Tax:** the tax report counts a `Provide Liquidity` row as a sale at market value and a `Return LP Token` row as a sale of the pool token (observed in a German tax report). The report has a setting for liquidity pools (`references/german-reporting.md`), and another value of it can change this. A transfer realises nothing, and the coins keep their cost and their purchase date.
- **Balance:** CoinTracking has no market price for pool tokens. With the liquidity types, the value of the stake leaves the balance until the exit. On a pool wallet, the coins stay visible with their prices.
- **Errors:** a wrong pool token amount, or a pool token row with the value 0, makes a false gain or loss. A pool wallet has no pool token row.

Whether a pool deposit is a disposal is a tax question that depends on the jurisdiction. This rule books the transfer reading. If the user or their tax advisor wants the disposal reading, ask before you book.

### Staking Delegate / Undelegate

Book staking as a transfer between the wallet and a staking wallet, in the same way as a pool position. The principal stays visible on its own account. Rewards are staking income.

A staking wallet is an account label of its own for the staked coins of one wallet, for example `ETH Wallet A Staked`. When the book already has staking wallets, use their naming. The 32-character limit of account names applies to this label too.

- **Stake or delegate:** book a `Withdrawal` from the wallet and a `Deposit` of the staked amount on the staking wallet, with the same timestamp. Book the network fee of the stake once. When the importer already booked it as an `Other Fee` row, do not add it to the withdrawal. After the booking, check that the wallet's balance of the coin equals the liquid balance on the chain.
- **Unstake or undelegate:** book a `Withdrawal` from the staking wallet and a `Deposit` on the wallet. During an unbonding period the coins stay on the staking wallet. Book the pair at the time when the coins arrive in the wallet.
- **Different amount at unstake:** compare the coins that arrive with the principal that this unstake redeems, not with the whole balance of the staking wallet. Move only that principal as a transfer; the other principal stays on the staking wallet. A part above the redeemed principal is a reward: book it as `Staking`. When fewer coins arrive than the redeemed principal, for example after slashing, ask the user how to book the rest. After a full unstake the staking wallet is at zero.
- **Rewards:** book a claimed reward as `Staking` on the wallet that receives it. Do not book an unclaimed reward on your own. At year end, list the unclaimed rewards for the user: see "Unclaimed Rewards" in `references/german-reporting.md`.
- **Liquid staking:** this pattern is for staking that returns no token. A liquid staking token is another asset, and the type table above has the row for it (`Swap (tax-free)`). Do not book its receipt as a transfer to a staking wallet.
- **Balance check:** a live balance and the available balance on an explorer leave staked coins out. When a source reports 0 for a coin that the book holds on a staking chain, read the delegated amount and the unbonding amount on the chain before you treat the coins as gone.

### Exchange Internal Transfer

Spot to futures, main to subaccount, or CEX-internal transfers are self-transfers if both accounts belong to the user. Use account labels/groups to make this traceable.

### NFT Tokens

CoinTracking may import NFTs as generated tickers such as `N-XXXXX`.

- Zero-value transfer: delete only after verification and after a search of the ticker finds no later sale. If it was ever sold, keep the receipt.
- Marketplace sale/purchase: should be represented as a trade/payment flow.
- Valuable NFT movement: do not delete; reconcile like an asset movement.

### Dust And Spam

Spam signs:

- fake/phishing explorer tags
- zero or near-zero value
- unsolicited token receipt
- scammy token names involving claim/swap/reward bait
- no intentional interaction by the user

Prefer `Tools -> Spam Center` or `Transactions -> Mark as Spam` so the token does not re-import.

Before any delete, search the ticker across all transactions for a later disposal. If the token was ever sold or swapped, keep the receipt (as Airdrop (steuerfrei) in a German account); deleting it leaves the disposal without a cost basis. The same holds when the book has a purchase or another real acquisition of the ticker: then delete only the verified spam rows. Marking a token as spam offers to delete every row of that ticker in one step, so create a backup and get confirmation first.

## CoinTracking UI Search Constraints

Two lookups serve different purposes:

- To find one known row, the search box on the transactions page accepts the full Trade ID or a fragment of the transaction hash. This was observed on the German UI (`references/ui-map.md`); verify it on the live page, because CoinTracking's search behaviour can change and not every import has a hash in its Trade ID. A hash fragment can also find the other leg when it was imported under a different ID.
- To find a counterpart or the context of a row, do not rely on an ID. Advanced Search (`Erweiterte Suche`) filters per column and is better for:
  - Type / `Typ`
  - Buy amount and currency / `Kauf`
  - Sell amount and currency / `Verkauf`
  - Fee and currency / `Gebühr`
  - Exchange / `Börse`
  - Group / `Gruppe`
  - Comment / `Kommentar`
  - Date / `Datum`

When writing fix instructions, give the Trade ID plus a copy-pasteable search string and row identity, so the user can find the row even if the ID search fails:

```text
17.06.2021 Exchange A
Type: Withdrawal
Amount: 1.234 ETH
Exchange: Exchange A
Imported from: <import source>
```

## Common Mistakes

- CoinTracking treats different tickers as different currencies even if economically related: BTC/WBTC, ETH/stETH, UST/aUST, etc.
- Do not leave self-transfer withdrawals unpaired; add or find the deposit counterpart.
- Do not leave self-transfer deposits unpaired; add or find the withdrawal counterpart.
- A same-token bridge is different from a bridge-and-swap, and a wrap or unwrap is different from both.
- Internal transfers should preserve original holding-period context.
- Income values depend on value at receipt; review missing or unrealistic asset values.
