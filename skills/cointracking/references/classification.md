# CoinTracking Classification Notes

These are operational heuristics for classifying transactions in CoinTracking. Verify material or ambiguous tax treatment with the live CoinTracking docs and a qualified tax advisor.

## Common Transaction Types

| Type | German UI | Typical treatment | Notes |
|---|---|---|---|
| Trade | Trade | Disposal/acquisition | Crypto-to-crypto, crypto-to-fiat, fiat-to-crypto, or bridge-and-swap. |
| Deposit | Einzahlung | Not a taxable event by itself | Incoming side of self-transfer or external receipt. Needs context. |
| Withdrawal | Auszahlung | Not a taxable event by itself | Outgoing side of self-transfer. Needs counterpart if it is your own transfer. |
| Income | Einkommen / Sonstige Einnahme | Income category | General rewards, referrals, gameplay rewards, some airdrops. |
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
- plausible timing, normally within 24-72 hours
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

## Resolution Actions

Use this order:

1. Add missing counterpart.
   - Use when a real self-transfer has only one side.
   - Match amount after fees, account names, date/time, and comment/group.
2. Confirm match.
   - Use when CoinTracking found a plausible pair and ownership/amount/time all check out.
3. Reclassify.
   - Use when no counterpart should exist: staking reward, income, LP deposit/withdrawal, other fee, lost/stolen.
4. Convert to trade.
   - Use when a bridge also swapped token A into token B, e.g. USDT to USDC.
5. Delete.
   - Use only for verified spam, duplicate imports, zero-value NFT transfer artifacts, test transactions, or other confirmed noise.

## Patterns

### Same-Token Bridge

Withdrawal on source chain plus deposit on destination chain, same ticker and similar amount after bridge fee. Treat as internal transfer when both wallets are owned by the user.

### Bridge And Swap

If the bridge changes the asset, classify as a trade rather than a same-token transfer. Example: USDT withdrawn and USDC received.

### LP Provide / Remove

Providing liquidity often appears as withdrawals of the underlying assets. Removing liquidity often appears as deposits of the returned assets. Use CoinTracking's LP types/settings when appropriate, and escalate tax treatment questions.

### Staking Delegate / Undelegate

Delegating and undelegating the principal are usually internal transfers between liquid and staked wallet/account labels. Rewards are staking income.

### Exchange Internal Transfer

Spot to futures, main to subaccount, or CEX-internal transfers are self-transfers if both accounts belong to the user. Use account labels/groups to make this traceable.

### NFT Tokens

CoinTracking may import NFTs as generated tickers such as `N-XXXXX`.

- Zero-value transfer with no sale: often delete or ignore after verification.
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

## CoinTracking UI Search Constraints

Do not rely on transaction ID as the primary lookup instruction in the Transactions UI. Advanced Search is usually better for:

- Type / `Typ`
- Buy amount and currency / `Kauf`
- Sell amount and currency / `Verkauf`
- Fee and currency / `Gebühr`
- Exchange / `Börse`
- Group / `Gruppe`
- Comment / `Kommentar`
- Date / `Datum`

When writing fix instructions, give a copy-pasteable search string plus row identity:

```text
03.02.2021 Kraken
Type: Withdrawal
Amount: 1.234 ETH
Exchange: Kraken
```

## Common Mistakes

- CoinTracking treats different tickers as different currencies even if economically related: BTC/WBTC, ETH/stETH, UST/aUST, etc.
- Do not leave self-transfer withdrawals unpaired; add or find the deposit counterpart.
- Do not leave self-transfer deposits unpaired; add or find the withdrawal counterpart.
- A same-token bridge is different from a bridge-and-swap.
- Internal transfers should preserve original holding-period context.
- Income values depend on value at receipt; review missing or unrealistic asset values.
