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
| LP Deposit | LP Einzahlung | Jurisdiction-dependent | Providing liquidity; may be treated as disposal depending settings/jurisdiction. |
| LP Withdrawal | LP Auszahlung | Jurisdiction-dependent | Removing liquidity; reacquired assets may get new basis depending report settings. |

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

Providing liquidity often appears as withdrawals of the underlying assets. Removing liquidity often appears as deposits of the returned assets. Use CoinTracking's LP types/settings when appropriate, and escalate tax treatment questions.

### Staking Delegate / Undelegate

Delegating and undelegating the principal are usually internal transfers between liquid and staked wallet/account labels. Rewards are staking income.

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
