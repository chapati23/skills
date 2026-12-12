# Arkham API — Focused Endpoint Reference

Curated reference for the endpoints that the public repository `mento-protocol/monitoring-monorepo` uses, verified
against the live API and <https://arkm.com/llms-full.txt> on 2026-08-24.
The full catalogue is now ~141 endpoints; groups we deliberately don't
detail here (Hypercore perp/spot data, ~19 Polymarket endpoints, token
market data, prediction-market Elo) live in `llms-full.txt` — pull from
there only when you have a concrete need.

All requests:

```
Host: api.arkm.com
Header: API-Key: <key>
```

EVM addresses MUST be lowercase. Solana addresses are case-sensitive.

Pagination defaults worth knowing: `/transfers` default 20 (no hard cap),
`/swaps` default 50, `/counterparties/*` default and max 1000,
`/tag/{id}/params` default 100 / max 1000.

## 1. Address intelligence

### `GET /intelligence/address/{address}?chain={chain}`

Curated label for one address on one chain. Standard rate limit (100/s).

Response (200):

```json
{
  "address": "0xd8da6bf26964af9d7eed9e03e53415d37aa96045",
  "chain": "ethereum",
  "arkhamEntity": {
    "id": "vitalik-buterin",
    "name": "Vitalik Buterin",
    "note": "",
    "type": "individual",
    "service": null,
    "website": null,
    "twitter": "https://twitter.com/VitalikButerin",
    "crunchbase": "https://www.crunchbase.com/person/vitalik-buterin",
    "linkedin": "https://www.linkedin.com/in/vitalik-buterin-267a7450"
  },
  "arkhamLabel": {
    "name": "vitalik.eth",
    "address": "0xd8da6bf26964af9d7eed9e03e53415d37aa96045",
    "chainType": "evm"
  },
  "isUserAddress": false,
  "contract": false
}
```

Returns `404` for unlabeled addresses — that's normal in batch loops.
`depositServiceID` is omitted entirely (not null) when inapplicable.

### `GET /intelligence/address/{address}/all`

Same shape, keyed by chain. One call covers every supported chain where
the address has data. Use this for a chain-agnostic global label.

### `GET /intelligence/address_enriched/{address}?chain={chain}`

Adds optional enrichment fields. All default to `true`; pass
`includeTags=false` etc. to drop them.

Extra fields beyond the base address shape:

- `populatedTags: Array<{ id, label, rank, excludeEntities, chain, disablePage, tagParams? }>`
  — Arkham's curated category tags. **This replaced the older
  `tags[{slug,name,description}]` shape** (live-verified 2026-08-24).
  `id` is the stable machine identifier (e.g. `kol`, `contract-deployer`,
  `gnosis-safe-signer-of-safe`); `label` is for display.
- `entityPredictions: Array<{ entityId, confidence, reason }>` — ML
  attribution. `confidence` ∈ [0, 1]. Use ≥ 0.85 as the high-confidence
  bar. May be absent entirely for addresses with curated attribution,
  even when requested.
- `clusterIds: Array<string>` — SHA-256 cluster identifiers (mostly
  Bitcoin input clustering). Rarely useful for EVM labeling — leave
  `includeClusters=false` unless investigating BTC.

### `GET /intelligence/address_enriched/{address}/all`

Multi-chain version. Same enrichment knobs. Returns one key per EVM-ish
chain (bitcoin/tron/solana/dogecoin/zcash excluded); newer chains like
`hypercore` may return a stripped shape (`{address, chain, isUserAddress}`
only).

### Batch lookups — NEW (2026)

```
POST /intelligence/address/batch
POST /intelligence/address/batch/all
POST /intelligence/address_enriched/batch
POST /intelligence/address_enriched/batch/all
```

Up to **1000 addresses per call**. Heavy bucket (1 req/s) — so effective
throughput is 1000 labels/sec vs 100/s from single GETs. Use for bulk
refresh jobs; single GETs remain simpler for <20 addresses.

### Update feeds — NEW (2026)

```
GET /intelligence/addresses/updates
GET /intelligence/address_tags/updates
GET /intelligence/entities/updates
GET /intelligence/tags/updates
```

Incremental change feeds (params: `since`, `from`, `to`, `status`).
Useful for keeping an address-book sync job incremental instead of
re-enriching everything on a cron.

### `GET /intelligence/search?query=…` — NEW (2026)

Full-text search across `arkhamEntities`, `arkhamAddresses`, `ens`,
`services`, `twitter`, `tokens`, `tags`, and more. Per-category limit
params (default 5, max 50). **Heavy bucket (1 req/s).** Handy for
resolving "which entity slug is this?" during forensic work.

## 2. Entity lookup

### `GET /intelligence/entity/{entitySlug}`

Read entity metadata by slug (e.g. `binance`, `vitalik-buterin`,
`jump-trading`). Returns name, type, social links, populated tags.

`type` enum: `individual`, `exchange`, `fund`, `protocol`, `dao`,
`custodian`, `market_maker`, `bridge`, plus others — the live list is at
`GET /intelligence/entity_types`.

### `GET /intelligence/entity/{entitySlug}/summary`

Aggregate stats: `numAddresses`, `volumeUsd`, `balanceUsd`, `firstTx`,
`lastTx`. Precomputed for large Arkham entities; on-the-fly for user
entities.

### `GET /intelligence/entity_predictions/{entitySlug}`

Returns ML-predicted addresses for the entity (with USD balance). Useful
for expanding coverage beyond Arkham's hand-curated set, but treat as
advisory — predictions are not verified.

## 3. Contract metadata

### `GET /intelligence/contract/{chain}/{address}`

For contract addresses, returns deployer + internalDeployer (with their
own nested `arkhamEntity` / `arkhamLabel`), `isProxy`, `proxyAddress`,
deployment timestamp, and `functionSighashes`. Useful for surfacing
"this contract was deployed by Mento Labs" style labels.

## 4. Counterparties (HEAVY — 1 req/sec)

### `GET /counterparties/address/{address}`

Top counterparties for a single address by USD volume. Aggregates
in/out flows over a time window. Shape re-verified live 2026-08-24.

Key params:

- `flow`: `in` | `out` — use `in`, `out`, or omit entirely for
  bidirectional results. **`either`, `both`, and `all` are rejected
  with `400 {"message":"flow must be 'in' or 'out' if not empty"}`.**
- `limit`: 1–1000 (default 100)
- `chains`: comma-separated
- `tokens`: comma-separated CoinGecko IDs or contract addresses
- `timeLast`: `24h` | `7d` | `30d` (mutually exclusive with `timeGte`/`timeLte`)
- `timeGte` / `timeLte`: Unix ms

Response is **keyed by chain**, not grouped into `in`/`out` arrays. Each
chain key maps to an array of counterparty objects:

```json
{
  "ethereum": [
    {
      "address": {
        /* nested Address object with arkhamEntity/arkhamLabel */
      },
      "usd": 1234567.89,
      "transactionCount": 42,
      "flow": "out",
      "chains": ["ethereum"]
    }
  ]
}
```

The `flow` field on each item shows which direction this counterparty was
(`in` or `out`). Each `address` carries the same nested `arkhamEntity` /
`arkhamLabel` as the intelligence endpoints — so this single call doubles
as a label discovery tool for everyone an address has touched.

### `GET /counterparties/entity/{entitySlug}`

Same shape, aggregated across every address Arkham knows for the entity.

## 5. Transfers + transactions (HEAVY — 1 req/sec except /tx)

### `GET /transfers?base=<address>&limit=N`

Transaction-level transfer history for an address. **The address goes in
the `base` query parameter — there is no path segment.** `GET
/transfers/{address}` returns `405 Method Not Allowed`.

Key params:

- `base`: EVM address (lowercase), required
- `limit`: default 20, no hard cap (billed 2 credits/row)
- `timeLast`: `24h` | `7d` | `30d`
- `timeGte` / `timeLte`: Unix ms
- `chains`, `tokens`: comma-separated
- `flow`: `in` | `out` (omit for both directions; same rules as `/counterparties`)

Response:

```json
{
  "transfers": [
    {
      "transactionHash": "0xabc...",
      "fromAddress": {
        /* nested Address object */
      },
      "toAddress": {
        /* nested Address object */
      },
      "tokenAddress": "0xdef...",
      "usd": 500000.0,
      "blockTimestamp": 1700000000000,
      "chain": "ethereum"
    }
  ]
}
```

### `GET /transfers/unenriched` — NEW (2026)

Same filters as `/transfers`, no entity/label enrichment, 1 credit/row
instead of 2. Use for volume math where labels don't matter.

### `GET /tx/{hash}` — NEW (2026), standard bucket

Full transaction detail keyed by chain (the same hash can exist on more
than one chain): block/gas/value, DEX trades, bridges, token transfers,
entity/label enrichment. Covers Solana and other non-EVM chains.

### `GET /transfers/tx/{hash}?transferType=…&chain=…` — NEW (2026)

All transfers within one transaction. `transferType`
(`external`/`internal`/`token`) and `chain` are required. EVM + Tron
only — use `/tx/{hash}` for Solana.

## 6. Balances, history, portfolio, risk — NEW groups (2026)

### `GET /balances/address/{address}` (live-verified)

Current token balances keyed by chain. Params: `chains`. Response:
`{addresses, balances, totalBalance, totalBalance24hAgo}`. Responses are
large (hundreds of KB for active addresses) — pass `chains` to narrow.
Entity variant: `GET /balances/entity/{entity}` (supports `cheap=true`).

### `GET /history/address/{address}` (live-verified)

USD balance time series keyed by chain, each a list of `{time, usd}`
points. Can return thousands of points per chain — very large responses.
Entity variant: `/history/entity/{entity}`.

### Portfolio

`GET /portfolio/address/{address}` (requires Unix-ms `time` param,
truncated to UTC midnight) and
`GET /portfolio/timeSeries/address/{address}?pricingId=…` for per-token
daily series. Entity variants exist.

### Flow / volume / loans

`GET /flow/{address|entity}/…` (historical USD in/out; heavy bucket),
`GET /volume/…` (exchange/service volume), `GET /loans/…` (lending
positions). Detail in `llms-full.txt` when needed.

### Risk scoring (Beta, PAID ADD-ON — not on standard keys)

Launched June 2026; requires enabling via `api@arkm.com` (trial capped at
10k scores).

```
GET  /risk/address/{address}
GET  /risk/address/{address}/paths
POST /risk/address/batch        (≤200 addresses)
GET  /risk/entity/{entity_id}
POST /risk/entity/batch         (≤200 entities)
```

Returns 0–100 scores across 12 categories (`hacker`, `sanctions`, `scam`,
`mixer`, `ransomware`, `darkweb`, `gambling`, `privacy`, `ponzi`,
`token-blacklist`, `non-kyc-service`, `mixed-kyc-service`), plus
`sanctioned_1hop_score`, forward/backward propagation, `top_sources[]`
tracing, and `risk_level` (NONE/LOW/MEDIUM/HIGH/SEVERE). Relevant if we
ever screen counterparties touching Mento pools.

## 7. User labels (private to your API key)

### `GET /user/labels`

List your private labels.

### `POST /user/labels`

Body: array of `{ name, note?, address, chainType }`. Bulk create
**and update — POST upserts.** Re-POSTing an address replaces `name` and
`note` entirely (an empty note clears a stored one). Addresses are
case-normalized on storage. `name` ≤ 256 chars, `note` ≤ 1024 chars.

**There is no PUT anymore** — the old `PUT /user/labels/{address}` is
gone from the current reference.

### `DELETE /user/labels/{chainType}/{address}`

Delete one label. **Path order changed** from the old
`{address}:{chainType}` suffix form. Bulk delete:
`DELETE /user/labels?labels=addr1:evm,addr2:bitcoin`.

`chainType` enum (broader than the chain enum — collapses every EVM
chain into one bucket): `evm`, `bitcoin`, `tron`, `ton`, `solana`,
`dogecoin`.

User labels are **not** visible in the public Arkham label graph and
don't enrich `/intelligence` responses for other consumers.

### User entities and alerts — NEW (2026)

`/user/entities` CRUD (group your own addresses into private entities;
`PUT /user/entities/only_add/{id}` appends without replacing) and
`/user/alerts` CRUD (server-side transfer alerts feeding the v2
WebSocket). Detail in `llms-full.txt`.

## 8. WebSocket — v2 (v1 deprecated)

The old `wss://api.arkm.com/ws/transfers` session flow (POST
`/ws/sessions`, 500 credits) is **deprecated** — still functional, no
removal date announced. New flow:

```
POST   /ws/v2/streams        # create stream, filters in JSON body — FREE
GET    /ws/v2/streams        # list — FREE
DELETE /ws/v2/streams/{id}   # delete — FREE
wss://api.arkm.com/ws/v2/transfers?stream_id={id}
```

- Filters set at creation: `base`, `from`, `to`, `chains`, `tokens`,
  `usdGte`, `usdLte`, `valueGte`, `valueLte`. At least one of `base`,
  `from`, `to`, `tokens`, or `usdGte ≥ 250000` is required.
- No client subscribe messages — connect and receive
  `{"type":"transfer","payload":{"transfer":{…},"alertId":N}}`.
- Max **10 active streams per user**; 10-minute reconnection buffer
  (v1 was 5); 2 credits per delivered transfer row.

## 9. Plumbing + account introspection

### `GET /health`

Returns `ok` (text/plain). Use for liveness probes.

### `GET /chains`

Returns `string[]` of supported chain identifiers. Run this once at
startup — Arkham adds AND removes chains (TON was dropped in 2026).

### `GET /subscription/intel-usage` — NEW, free

Label-lookup usage vs the billing-period Intel Label Limit
(total/limit/per-chain). Same data as the
`X-Intel-Datapoints-Usage/-Limit/-Remaining` response headers.

### `GET /analytics/endpoint-calls`, `GET /analytics/credit-periods` — NEW, free

Per-endpoint call counts and credit-spend history for your key.

### `GET /networks/status` — NEW, free

Current indexing status for all supported chains.

## Error taxonomy

| Status | Meaning                                                                                           | Action                                          |
| ------ | ------------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| `400`  | Malformed input (mixed-case EVM address, wrong chain, conflicting `timeLast` + `timeGte`). Never-supported chains say `invalid chain`; deregistered ones say `invalid chain: chain unregistered: <x>` | Fix input; don't retry                          |
| `401`  | Missing/invalid `API-Key`                                                                          | Check env var; rotate if compromised            |
| `404`  | Address/entity/cluster has no Arkham data                                                          | Skip, don't escalate                            |
| `405`  | Wrong verb (e.g. GET on a POST-only path like `/transfers/{addr}` or `/alerts`)                    | Check the reference — the path may exist under another verb |
| `429`  | Rate-limited (`{"error":"too many requests"}`)                                                     | Back off ≥ 1 s; lower concurrency               |
| `5xx`  | Arkham server problem                                                                              | Retry with exponential backoff (max 3 attempts); never billed |

## Address shape (returned everywhere)

The same `Address` object appears in `/intelligence`, `/counterparties`,
`/contract`, `/transfers`, etc. — learn it once:

```typescript
type Address = {
  address: string; // lowercase EVM, base58 BTC, etc.
  chain: string; // chain enum, e.g. "ethereum"
  depositServiceID?: string | null; // often omitted entirely
  arkhamEntity: ArkhamEntity | null;
  arkhamLabel: ArkhamLabel | null;
  isUserAddress: boolean | null; // true if the API key's user owns it
  contract: boolean | null;
};
```

`arkhamEntity` carries `id`, `name`, `note`, `type`, `service`,
`addresses`, `website`, `twitter`, `crunchbase`, `linkedin`.

`arkhamLabel` carries `name` (human-readable, e.g. "Binance 14"),
`address`, `chainType` (`evm` | `bitcoin` | `tron` | `ton` | `solana` |
`dogecoin`).
