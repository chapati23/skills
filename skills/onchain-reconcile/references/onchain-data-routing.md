# RPC, Dune, Arkham, And Explorer Routing

Use existing skills rather than duplicating their full instructions.

## Use RPC or explorers for current state

Use the target chain's explorer for holdings and activity. Use read-only RPC
to confirm known native or token balances and transaction receipts.

- Pin the chain and wallet before each lookup.
- Record the block or slot, retrieval time, token address or mint, and raw units.
- Explorer token lists are indexed views. RPC balance reads for known tokens do
  not discover every holding or DeFi position. State coverage limits explicitly.
- On Solana, read native SOL separately from token-account balances for the
  owner and mint. Use signature and transaction reads for activity. Include
  all relevant token accounts.
- Use a separate cited price source for USD values. A raw balance is not a price.
- For keyless public servers per chain, their measured `eth_getLogs` range limits, servers that
  failed, and rules for scripted scans, read the `cointracking` skill's
  [`references/chain-rpc.md`](../../cointracking/references/chain-rpc.md). That table is kept there
  only.
- Use protocol-specific read-only data for DeFi positions and explorer NFT views
  for collectibles. Mark unavailable evidence unknown rather than zero.

Do not sign transactions or change provider credentials. Use existing configured
access, keep secrets out of commands and output, and ask before large paid or
paginated lookups. Current-state results do not prove historical balances.

## Use `dune`

Use the `dune` skill for historical/indexed analysis:

- historical transfer reconstruction over long ranges
- joins between CoinTracking-exported addresses and chain data
- decoded contract/event tables
- DEX trades, swaps, bridge events, protocol-specific events
- multi-address or multi-token batch analysis
- cases where RPC archive state is unavailable

Always use `-o json`. Use temporary/raw SQL for one-off analysis unless the user asks for saved queries/dashboards.

Typical EVM transfer reconstruction shape:

```sql
WITH transfers AS (
  SELECT
    evt_block_time AS block_time,
    evt_block_number AS block_number,
    evt_tx_hash AS tx_hash,
    "from",
    "to",
    value
  FROM erc20_ethereum.evt_Transfer
  WHERE contract_address = 0x...
    AND evt_block_time <= TIMESTAMP '2026-01-01 09:00:00'
    AND ("from" = 0x... OR "to" = 0x...)
)
SELECT
  -- Count incoming and outgoing separately: a self-transfer matches both and nets to zero.
  SUM(CASE WHEN "to" = 0x... THEN value ELSE 0 END)
    - SUM(CASE WHEN "from" = 0x... THEN value ELSE 0 END) AS raw_balance
FROM transfers;
```

Adapt table names per chain and Dune schema.

## Use Arkham

Use the `arkham` skill for attribution:

- exchange/entity labels
- likely owner/operator metadata
- counterparties and enrichment

Do not use Arkham as the primary balance truth for accounting unless its endpoint specifically returns the needed state and timestamp.

## Use Explorer APIs Or Browser

Use explorer APIs/CSV/browser when:

- a chain is not covered well by Dune or the available RPC
- transaction evidence is easier from a direct tx page
- the question is one tx or one address with rich explorer UI
- exchange/importer evidence needs a human-readable URL

For Etherscan-family APIs, avoid hardcoding API keys in commands. Use configured env/auth where available, and redact tokens from outputs.
