# CoinTracking Cross-Check Rules

Use this reference together with the `cointracking` skill. To resolve unmatched deposits and withdrawals row by row, follow that skill's `references/missing-transactions.md`.

## Required Inputs

Ask for or extract:

- CoinTracking account/exchange label
- CoinTracking coin/ticker
- wallet address or exchange account source
- chain and token contract address
- CoinTracking date/time and timezone
- CoinTracking amount and balance column
- tx hash if available
- materiality threshold

If token contract is unknown, identify it from the transaction hash or explorer before comparing balances. CoinTracking tickers are not enough: BTC/WBTC, ETH/stETH, UST/aUST, USDC bridged variants, and chain-specific wrapped tokens can all be distinct assets.

## Time Rules

CoinTracking in a Germany workflow usually displays Europe/Berlin local time:

- CET winter: UTC+1
- CEST summer: UTC+2

On-chain timestamps are normally UTC. Convert CoinTracking time to UTC and then to a block. For missing-transfer matching, allow normal bridge/exchange delays; for exact balance snapshots, use the exact block and state whether the comparison is before or after the transaction.

## Comparison Rules

- Compare raw units when possible; normalize only for presentation.
- Use token decimals from the contract at the block or a trusted token registry.
- Record whether the CoinTracking row uses `Calculated Balance`, `Reported Balance`, `Difference`, or a custom export column.
- Use absolute and relative tolerances. Dust can be accepted only if it is below the user's materiality threshold.
- If CoinTracking reports a negative balance, trace the first negative row in the double-entry export before inventing fixes.

## Evidence Format

For every discrepancy, report:

```text
Account:
CoinTracking ticker:
Chain/token:
CoinTracking amount:
On-chain amount:
Difference:
Block/time:
Source:
Evidence:
Likely cause:
Recommended CoinTracking action:
```

Evidence should be one of:

- exact `cast` balance at block
- DuneSQL query/result id or SQL summary
- RPC or explorer current-state summary with block/slot and retrieval time
- explorer transaction/account URL
- centralized exchange statement/export row

## Action Mapping

- On-chain transfer exists but CoinTracking lacks one side: add missing Deposit/Withdrawal counterpart.
- On-chain transfer is same token between owned wallets: match as internal transfer.
- On-chain route swapped into a different asset: the original withdrawal of the sold asset becomes a trade for the gross swap amount from explorer evidence (edit it; do not keep it next to a new trade, which debits the sold asset twice). Insert a withdrawal of the bridged asset one second after the trade, with the bridge fee on it, and keep the original arrival deposit. A wrap or unwrap of the same asset (WETH to ETH) is a non-taxable swap type (`Swap (steuerfrei)` in the German UI), not a trade.
- On-chain spam/scam token: mark spam or delete only after confirmation.
- CoinTracking duplicated one on-chain transfer: delete duplicate row, not both.
- Token contract/ticker mismatch: correct ticker/asset mapping before editing amounts.
