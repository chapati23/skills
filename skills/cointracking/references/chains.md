# Chains, explorers and trade-ID anatomy

Read this file when you have a trade ID or a `Börse` label and need the explorer, when a hash does
not resolve, when a chain looks unfamiliar, or when a ticker might name the wrong asset. The per-row
resolution procedure is in [`references/missing-transactions.md`](missing-transactions.md).

## Trade ID format (CoinTracking wallet imports)

```text
<wallet-address>-<currency>-<tx-hash>-<D|W>
```

Example with placeholder values:

```text
<wallet-address>-USDC-<tx-hash>-D
```

- `D` means deposit (incoming). `W` means withdrawal (outgoing).
- The hash is the handle for the block explorer.
- The wallet address is the account's own address on that chain. It helps to spot internal
  transfers: if the explorer shows a counterparty address that also appears in the account's trade
  IDs, the account moved its own funds.
- Some exchange and protocol imports use a different ID scheme (no `0x`, no hash). You cannot trace
  those on-chain. Use the exchange's own history export instead.

Search by trade ID: see the section "Search box" in [`references/ui-map.md`](ui-map.md). In
practice the hash fragment is the more useful query, because it also finds the other leg when that
leg was imported under a different ID.

## Börse label, chain and explorer

The **Börse** column names the import job. The label format is `<chain prefix> <wallet label>`, for
example `AETH Wallet A`. CoinTracking assigns the prefix, and the prefix names the chain. The wallet
label tells the account's wallets apart; it does not name a chain. A label with a chain in square
brackets, such as `Wallet [base]`, names the chain in the brackets; the scripts read both forms.

| Börse prefix | Chain | Explorer |
|---|---|---|
| `AETH` | Arbitrum One | `https://arbiscan.io/tx/<hash>` |
| `AVAX` (prefix not verified) | Avalanche C-Chain | `https://snowtrace.io/tx/<hash>` |
| `BASE` | Base | `https://basescan.org/tx/<hash>` |
| `BERA` | Berachain | `https://berascan.com/tx/<hash>` |
| `BSC` | BNB Chain | `https://bscscan.com/tx/<hash>` |
| `ETH` | Ethereum mainnet | `https://etherscan.io/tx/<hash>` |
| `FTM` | Fantom | `https://ftmscan.com/tx/<hash>` |
| `GNOSIS` (prefix not verified) | Gnosis Chain | `https://gnosisscan.io/tx/<hash>` |
| `HYPE` | Hyperliquid. Two environments; see "Hyperliquid (`HYPE …`)" below | Depends on the environment |
| `LINEA` (prefix not verified) | Linea | `https://lineascan.build/tx/<hash>` |
| `MANTLE` (prefix not verified) | Mantle | `https://mantlescan.xyz/tx/<hash>` |
| `MATIC` / `POL` | Polygon | `https://polygonscan.com/tx/<hash>` |
| `MODE` (prefix not verified) | Mode | `https://modescan.io/tx/<hash>` |
| `OP` | OP Mainnet | `https://optimistic.etherscan.io/tx/<hash>` |
| `SCROLL` (prefix not verified) | Scroll | `https://scrollscan.com/tx/<hash>` |
| `SOL` (prefix not verified) | Solana | `https://solscan.io/tx/<signature>` |
| `SONIC` | Sonic | `https://sonicscan.org/tx/<hash>` |
| `ZKSYNC` (prefix not verified) | zkSync Era | `https://explorer.zksync.io/tx/<hash>` |

For a prefix that is not in the table, search for the chain's canonical explorer. Do not guess a URL
pattern: an Etherscan-style clone is likely but not guaranteed. Reports need full clickable links;
see "Explorer Links" in [`references/onchain-reconciliation.md`](onchain-reconciliation.md).

Address pages (`/address/<address>`) often answer "what is this token" better than the transaction
page. They show token holdings, the full transfer list, and how many other addresses received the
same token.

## Contract labels on an explorer

Explorers label known contracts. The label often tells you what the transaction was faster than the
transfer list does. Start with the **Transaction Action** line at the top of the page. It often
summarises the whole transaction, for example "Deposit <amount> USDC to <chain> via <bridge>".

| Label seen | Meaning |
|---|---|
| Jumper, LI.FI, Rango, Socket, Squid | Routing aggregator. The transaction bundles a swap and often a bridge. |
| Across, Celer cBridge, deBridge, Hop, Stargate, Synapse, Wormhole | Cross-chain bridge. Expect a matching arrival on another chain some minutes later. |
| 0x, 1inch, Odos, OpenOcean, Paraswap | DEX aggregator. A genuine sale, routed across several pools. |
| Balancer, Curve, PancakeSwap, Uniswap `… Pair` or `… Pool` | Single liquidity pools that the swap routed through. These are intermediate hops, not separate events. |
| `Scatter ERC20Token`, `Disperse`, `MerkleDistributor` | Batch distribution: an airdrop or a reward. |
| `… : System`, bridge deposit addresses | Exchange or L1 infrastructure. |

A long transfer list that contains several pool names is one swap, not several. Only the first input
and the final output matter for the book; the hops between them are routing.

**Internal Transactions** carry native-token movements (bridge fees, refunds) that the ERC-20 list
does not show. Check that tab when the numbers do not add up.

## Function names in Input Data

The decoded function name is the most direct statement of what a transaction did. On
Etherscan-style explorers it sits below the fold: expand **Click to show more**, and use
**Decode Input Data** when the page shows only raw hex. Check it before you infer anything from the
transfer list.

| Function or contract | What happened |
|---|---|
| `bridgeETHTo`, `bridgeERC20To`, `depositETH` on `L1StandardBridge` | OP Stack canonical bridge deposit to an L2. The counterpart is on that L2. |
| `swapExactTokensFor…`, `exactInput`, aggregator `swap` | A sale. |
| `Pay`, `mint`, `purchase` | An outgoing payment for something. Identify it by the recipient contract. |
| `claim`, `Get Reward`, `Withdraw Reward` | A protocol reward or an airdrop claim. |
| `Unwrap` or `deposit` on a wrapped-token contract | Wrap or unwrap of the same underlying asset: a non-taxable swap type, not a Trade. See [`references/missing-transactions.md`](missing-transactions.md). |
| `Scatter…`, `disperse…` | Batch distribution. |

## Fringe chains: explorers are not guaranteed

Small chains break the usual assumptions, and it costs much time to find that out. Before you
start a manual trace on an unfamiliar chain:

1. **Check whether CoinTracking has an importer for the chain** (`Imports`, then search the chain
   name). This is almost always the better answer. Do it first. The form is described in "Adding a
   wallet importer for a chain" in [`references/ui-map.md`](ui-map.md), and the pattern in
   [`references/transfer-patterns.md`](transfer-patterns.md).
2. Only then look for an explorer.

What goes wrong when you trace them by hand:

- **Chains shut down.** When a small L2 winds down, its explorer often goes with it, and the project
  can rebrand away from the chain. A chain that worked when the transactions happened can have no
  working explorer today. Old reconciliation backlogs sit in exactly that period.
- **Explorers are often Blockscout instances** at `explorer.<project>.io`, not Etherscan clones.
  Search `"<chain> explorer"` instead of guessing a `…scan.io` URL. Aggregators such as Thirdweb
  and Blockscout's own directory can point to the current explorer.
- **Multi-chain aggregators** (blockscan.com and similar) are good for breadth: which chains an
  address touched, and current holdings across all of them. They are poor for depth: click-only
  pagination, no page parameter in the URL, date filters that reach back only weeks, and incomplete
  chain coverage. Use them to orient, not to find an old transaction.
- **RPC is the fallback.** When no usable explorer exists, query the chain directly. Find an endpoint
  (chainlist.org or the project's docs) and script the address's history. Public endpoints often
  prune historical state, so old blocks can need an archive node. This is often faster than a bad
  explorer UI, and it is the right tool when the chain still runs but its front end does not.
  [`references/chain-rpc.md`](chain-rpc.md) lists servers that worked, their limits and the rules
  for a scan. For exact balances at a block or a date, use the `onchain-reconcile` skill.

## NFT trade IDs carry a suffix

CoinTracking appends `_<suffix>` to NFT trade IDs (`<tx-hash>_<suffix>`). The suffix is not part of
the transaction hash. Strip it before you search an explorer. Otherwise the lookup returns nothing,
and the transaction looks as if it does not exist.

NFT transfers show as **ERC-1155** or **ERC-721**, not ERC-20. The mass-distribution signature is the
same: many identical "For 1 of Token ID [n]" transfers from one sender to unrelated recipients mean
an unsolicited drop.

## Token identity: tickers can mislead, contract addresses do not

Two tokens with the same ticker, or one token under two tickers, break both matching and cost
basis. Common causes:

- **Chain rebrands and migrations.** A chain rebrand or a token migration can leave one asset under
  two tickers, often on two ledgers. CoinTracking appends a digit to tell variants apart (for
  example `XMPL` and `XMPL2`). A receipt booked under one symbol never offsets a sale booked under
  the other.
- **Ticker squatting.** Unrelated projects reuse popular three- to five-letter tickers across
  chains. A spam token often borrows a real ticker.
- **Wrapped and native pairs.** `WETH` and `ETH`, `WBTC` and `BTC`, `WFTM` and `FTM` are
  economically equivalent but distinct symbols in the book.

When a ticker looks suspicious, resolve it by contract address. The explorer's token page gives the
address, and CoinGecko lists the canonical contract per chain under **Info → Contract**. Compare the
two before you decide that two entries are the same asset, or that they are not. CoinTracking's own
articles on migrations, rebrandings and ticker renaming are listed in
[`references/doc-index.md`](doc-index.md) under "Token Specific Adjustments".

## Historical prices

A de-minimis decision uses the value **at the transaction date**, in the account's reporting
currency. The default thresholds are in [`references/missing-transactions.md`](missing-transactions.md).
Sources, most convenient first:

1. CoinTracking's own value column on the missing-transactions list (`Wert in EUR` on a EUR
   account). It is already priced at the transaction date.
2. CoinGecko's coin page, **Historical Data** tab, or the price chart with the date range set.
3. Some explorers show a USD value next to the transfer, priced at the time.
4. For a script, DefiLlama's historical price API; the CoinGecko public API rate-limits quickly. See
   [`references/chain-rpc.md`](chain-rpc.md).

Today's price is a valid shortcut only when the token is stable, or when the position is trivially
small at both prices. A token that has fallen by 90% or more reads as de-minimis today although the
original receipt was material.

## Hyperliquid (`HYPE …`)

Hyperliquid has two environments. A hash from one does not exist on the other.

1. **HyperEVM**: the general-purpose EVM chain. Explorers: https://hyperevmscan.io/ and
   https://purrsec.com/. Regular ERC-20 transfers, contract calls and airdrops live here.
2. **Hyperliquid L1 (core)**: the order book, perps, spot, staking, and the deposit and withdrawal
   bridge. These are not EVM transactions and do not resolve on HyperEVMScan. The L1 transaction
   page is `https://app.hyperliquid.xyz/explorer/tx/<hash>`.

**The address importer can book L1 perp actions as spot transfers.** The generic address importer
has no L1 awareness and can book perp position changes, builder-market fills and funding as spot
deposits and withdrawals. A "deposit" of an unfamiliar ticker can then be a builder-market fill, not
a spam token. So:

- Never trust the type or the amount of a `HYPE` row at face value.
- Never auto-pair or spam-delete a `HYPE` row. Check the transaction on the L1 explorer first.
- In bulk runs, keep all `HYPE` rows in their own research bucket.

The import strategy, the public Hyperliquid data endpoints and the cleanup of these rows are in
[`references/hyperliquid-import.md`](hyperliquid-import.md).

When an explorer lookup for a `HYPE` row returns nothing, use Hyperliquid's own interfaces:

- **Deposits and withdrawals**: `https://app.hyperliquid.xyz/`, then Portfolio, then the deposit and
  withdrawal history of the specific sub-account.
- **Funding history**: `https://app.hyperliquid.xyz/fundingHistory/<address>`. Perp funding arrives
  as many tiny USDC credits. This is a very common source of sub-cent unmatched deposits. If the
  amount is a fraction of a cent on a date with open perp positions, funding is the likely cause.
- **Hypurrscan** (https://hypurrscan.io/) indexes L1 activity. It is often faster than the app UI
  for a single lookup.
- **Check the correct sub-account.** Hyperliquid accounts often have several, and the wallet label
  in the `Börse` column tells them apart.

Before HyperEVM, Hyperliquid's bridge ran as contracts on **Arbitrum**. For older entries, an
Arbiscan lookup on the account's address around that date can show the deposit.

## When the hash resolves to nothing anywhere

Two benign explanations, the more likely first:

1. The import comes from a centralised venue or an off-chain protocol event, and the "hash" is an
   internal ID that only that venue recognises. In a report, write `CEX internal - no on-chain tx`
   (see [`references/onchain-reconciliation.md`](onchain-reconciliation.md)).
2. The hash belongs to a chain other than the one the `Börse` label implies. A bridge import can
   record the destination-chain job with the source-chain hash. Try the counterpart chain before
   you conclude that the transaction does not exist.

When you compare explorer times with CoinTracking times, allow for the timezone offset; see
"Timezone Gotcha" in [`references/german-reporting.md`](german-reporting.md).

If neither explanation holds and the value is under the de-minimis threshold, classify from context
and note that the origin was untraceable. Above the threshold, report the dead end. Do not guess.
