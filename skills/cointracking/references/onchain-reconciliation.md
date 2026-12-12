# On-Chain Reconciliation

Use this when CoinTracking double-entry, balance-check, or tax-report warnings point to negative balances, missing inflows, deleted spam that was actually real, or incomplete swap/bridge imports. For exact on-chain balances, block lookups, transfer windows, or transaction evidence, invoke `$onchain-reconcile`.

## Required Exports

Load both:

- Double-Entry List export, preferably detailed mode
- Trade List / Transactions export with transaction hashes and account labels

The double-entry export shows the balance break. The trade list usually has the transaction hash, source importer, comments, and raw row identity needed for investigation.

## Negative Balance Method

1. Find the first row where the balance for `(coin, exchange/account)` goes negative.
2. Trace backward to the last non-negative balance.
3. Find the corresponding trade-list row by date, account, coin, amount, and transaction type.
4. Use the transaction hash to inspect the on-chain transaction.
5. Classify the cause:

| Pattern | Likely cause | Typical fix |
|---|---|---|
| First entry is a sell with no prior buy/inflow | Missing inflow | Add missing trade, airdrop, income, or transfer counterpart. |
| Two identical rows with different wallet/import prefixes | Multi-wallet duplicate import | Delete the duplicate after confirming ownership/source. |
| Sell exceeds balance by amount of a known deleted token receipt | Legitimate inflow deleted as spam | Restore/re-add the inflow with evidence. |
| Swap tx has sell side but missing buy side | Partial swap import | Add or correct trade side. |
| Deposit timestamp before withdrawal in depot separation | Ordering mismatch | Correct timestamp if evidence supports it. |

## Data Source Priority

Prefer structured APIs or exports when available, then browser explorers:

- EVM exact state: use `$onchain-reconcile` with `cast` for block-specific native/ERC20 balance checks.
- EVM chains: Etherscan-family token-transfer APIs, chain explorer CSVs, or RPC `eth_getLogs`.
- Solana: token-account-specific history rather than paginating the full wallet.
- Hyperliquid: Hyperliquid API/explorer for fills, funding, and ledger updates.
- Centralized exchanges: exchange ledger statements or UI; note when no public on-chain tx exists.

Do not scan huge wallet histories blindly. Narrow by token, token account, block/time window, or transaction hash.

## Verification Before Import Fixes

Before producing an import CSV or telling the user a fix is final:

1. Replay the affected ledger rows plus proposed fixes chronologically.
2. Confirm the balance no longer goes negative for the target account/coin.
3. Check for cascading effects: a trade fix can create a new missing sell-side balance in another asset.
4. Compare final balance to on-chain or exchange reality where possible.
5. Include evidence links in the report and validate them with `scripts/validate_report_links.py`.

## Explorer Links

Use full, clickable links:

- EVM: `https://etherscan.io/tx/0x...`, `https://basescan.org/tx/0x...`, `https://arbiscan.io/tx/0x...`, `https://polygonscan.com/tx/0x...`
- Solana: `https://solscan.io/tx/<signature>`
- Hyperliquid: use the current Hyperliquid explorer URL for the fill/ledger item when available

For CEX-only ledger IDs, write `CEX internal - no on-chain tx`.
