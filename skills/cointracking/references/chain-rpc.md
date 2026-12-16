# Public chain servers: endpoints, limits and failures

Use this file when a CoinTracking investigation needs raw chain data and no explorer or importer
gives it: a token-transfer scan over months, a receipt, a balance at a block, a bridge status. It
lists keyless public servers that answered, the limits that were measured, and the failures that
cost time. The `onchain-reconcile` skill points here; it covers the method for exact state at a
block or date.

Every entry is an observation of 2026-12-14 to 2026-12-16, not a provider guarantee. Limits change
without notice. Probe before a long run (see "Rules").

## EVM chains

`getLogs limit` is the largest block range one `eth_getLogs` call accepted without a key.

| Chain | Endpoint that worked | getLogs limit | Failures observed |
|---|---|---|---|
| Ethereum | `https://mainnet.gateway.tenderly.co` | 1,500 blocks | A script that read the range error as "no logs" reported a false negative. |
| Base | `https://base.gateway.tenderly.co` | 10,000 blocks | A full-year scan of several wallets ran through at 10,000 blocks per call. |
| Celo | `https://forno.celo.org` | 5,000 blocks | Occasional `IncompleteRead` and empty receipts; a bounded refetch fixed them. |
| Celo | `https://celo.gateway.tenderly.co` | 10,000 blocks accepted | None seen. |
| Monad | `https://rpc1.monad.xyz` | about 100 blocks (101 accepted, 200 rejected) | `IncompleteRead` on large receipts. |
| Monad | `https://monad.gateway.tenderly.co` | about 1,000 blocks (1,001 accepted, 2,000 rejected) | None seen. |
| BNB Chain | `https://bsc-dataseed1.defibit.io` | not measured | None seen for receipts. |
| Berachain | `https://rpc.berachain.com` | not measured | None seen. |
| Metis | `https://andromeda.metis.io/?owner=1088` | not measured | None seen. |
| Arbitrum | `https://arbitrum.gateway.tenderly.co` | not measured | `https://arb1.arbitrum.io/rpc` once returned "failed to decode receipt". |
| Optimism, Polygon, zkSync Era, Sonic | `https://<net>.gateway.tenderly.co` (`optimism`, `polygon`, `zksync`, `sonic`) | not measured | Only `eth_blockNumber` was tested. |
| Abstract, Plasma | `https://api.mainnet.abs.xyz`, `https://rpc.plasma.to` | not measured | Only `eth_blockNumber` was tested. |

Servers that failed. Do not start with them:

| Endpoint | Result |
|---|---|
| `https://rpc.monad.xyz` | TLS certificate verification failed in Python and curl. |
| `https://monad.drpc.org` | Returned a null receipt for an existing transaction. |
| `https://mainnet.base.org` | HTTP 429 "request limit reached" on log queries. |
| `https://base.drpc.org` | Free plan rejects log ranges over 100 blocks. |
| `https://eth.drpc.org` | HTTP 429. |
| `https://base-rpc.publicnode.com`, `https://ethereum-rpc.publicnode.com`, `https://bsc-rpc.publicnode.com` | HTTP 403; archive requests need a personal token. |
| `https://1rpc.io/base` | Log range limited to 50 blocks; 1rpc.io also returned 403 for a balance call. |
| `https://eth.llamarpc.com`, `https://base.llamarpc.com` | HTTP 525. |
| `https://metis.gateway.tenderly.co`, `https://sophon.gateway.tenderly.co`, `https://monad-mainnet.gateway.tenderly.co` | Empty answer or HTTP 404. Tenderly does not serve every chain. |
| `https://*.public.blastapi.io` | Shut down: "Blast API is no longer available". |
| `https://rpc.sophon.xyz` | No answer. No public server with Sophon history was found. |
| Canto | No public server with history was found. |
| `https://base.blockscout.com`, `https://eth.blockscout.com` (API) | HTTP 403 to scripts on some days. Stop and use RPC. |

## Other chains and services

| Chain or service | Endpoint that worked | Limits and notes |
|---|---|---|
| Solana | `https://api.mainnet-beta.solana.com` | Pause about 1.5 s between `getTransaction` calls. Use `jsonParsed` and `maxSupportedTransactionVersion: 0`. |
| Sui | `https://graphql.mainnet.sui.io/graphql` | The old Sui JSON-RPC refused the call. |
| Hyperliquid | `POST https://api.hyperliquid.xyz/info` | `userNonFundingLedgerUpdates` with `startTime` and `endTime`. Reported cap: 2,000 rows per call; page by moving `startTime`. |
| Cosmos chains | `https://rest.cosmos.directory/<chain>/...` | Stride returned HTTP 502. Noble sometimes returned `IncompleteRead`. `https://noble-rest.publicnode.com` returned 404. |
| Relay bridge | `https://api.relay.link/intents/status/v3?requestId=<id>` | Gives origin and destination chain and status of one bridge request. `requests/v2?user=<address>` lists a wallet's requests. |
| Historical prices | `https://coins.llama.fi/prices/historical/<unix>/<chain>:<address>?searchWidth=6h` | DefiLlama answered every request. The CoinGecko public API returned HTTP 429 after five requests. |

## Rules

- **Probe first.** Send one `eth_getLogs` call with a large range before a long scan. The error
  message often names the maximum. Then use a step below it.
- **Fail loudly.** Treat an HTTP error, a JSON-RPC `error` object or a missing `result` as a stop.
  Never count it as "no logs" or "no transfers": that gives a false negative.
- **Retry a bounded number of times.** `IncompleteRead`, timeouts and null receipts happen. Refetch
  three or four times with a growing pause, then stop and report the block range or transaction.
- **Stop on 403 and 429.** Do not retry the same host. Move to another endpoint from the table, or
  stop and report.
- **Keep TLS verification on.** When a certificate fails, use another server.
- **Go slowly.** One worker per host and a pause of about 0.5 s between calls worked. Four parallel
  workers against public Base servers were refused.
- **Record progress.** Write each finished block range to a file, so that a restart resumes and a
  gap shows.
- **Declare hosts.** The Claude Code sandbox reaches only the hosts in the command's
  `allowed_domains`. List every host that a script calls.
- **Stay keyless.** The public servers above were enough; a paid provider was not needed. Put a key,
  if one is ever used, in an environment variable, never in a URL in a command or a report.

## Cosmos: one key, many addresses

One Cosmos key gives one address per chain, with a different bech32 prefix (`cosmos`, `osmo`,
`noble`, `celestia`, `stars` and others). Decode the bech32 address and encode the same data with
each prefix. Then query `/cosmos/auth/v1beta1/accounts/<address>` and the bank balances on each
chain (`/cosmos/bank/v1beta1/balances/<address>`). For history, use
`/cosmos/tx/v1beta1/txs` with a `transfer.sender` or `transfer.recipient` query. HTTP 404 on the account means that the address never had a transaction on that chain. This
check found an unbooked wallet on a chain that the book did not cover.

The derivation is valid only for chains with the same coin type (118). Chains with another coin
type, such as Injective or Evmos (60), have different addresses.

## Hyperliquid: distributor test

A sender that paid about 2,000 wallets in one minute is an airdrop distributor, not an own transfer.
Count the sender's recipients in the same window before you pair a Hyperliquid receipt with a
withdrawal.
