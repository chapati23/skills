# Solana, SVM, And Hyperliquid

## Solana / SVM

Local `solana` CLI may not be installed. Prefer:

- a wallet balance RPC read for native SOL, separate from SPL token accounts
- owner/mint-scoped token-account RPC reads for current SPL balances
- signature and transaction RPC reads for recent transaction history
- DuneSQL for historical reconstruction when indexed tables cover the asset
- Solscan/SolanaFM browser/API for one-off evidence

For historical token movement, avoid paginating the full wallet history. Use token-account-specific lookup:

1. Identify the mint address from CoinTracking, tx metadata, or explorer.
2. Find the associated token account for the wallet and mint.
3. Query signatures for that token account, not the whole wallet.
4. Inspect only the time window around the CoinTracking discrepancy.

Be mindful of RPC retention. Older Solana `getTransaction` calls may return null on public RPC even when explorers have indexed data.

## Hyperliquid

Use Hyperliquid-specific data for:

- spot transfers
- deposits/withdrawals
- perpetual fills
- funding payments
- vault deposits
- ledger updates

Preferred source order:

1. User export or Hyperliquid API for account ledger/fills.
2. Hyperliquid explorer for transaction-level evidence.
3. CoinTracking import rows when API/export does not expose public on-chain tx hashes.

Classify:

- USDC deposit/withdrawal to/from Hyperliquid as self-transfer when it maps to an owned wallet/account.
- Funding paid as fee/expense category depending CoinTracking setup.
- Funding received or realized PnL as income/profit category depending CoinTracking setup.

Mark CEX/internal-only evidence as `CEX/internal - no public on-chain tx` when no explorer link exists.
