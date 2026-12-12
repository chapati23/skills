---
name: arkham
description: "Arkham Intelligence API: fetch address labels, entities, tags, counterparties, transfers, balances, risk scores, and enrichment data. Use for Arkham, ARKM, intel.arkm.com, api.arkm.com, API-Key auth, arkhamEntity, or arkhamLabel."
metadata:
  title: Arkham Skill
  status: active
  owner: eng
  canonical: "true"
  last_verified: "2026-08-24"
---

# Arkham Intelligence API

Quick reference for hitting Arkham's blockchain intelligence API. The full
endpoint reference lives in `endpoints.md`; load that when you need shapes
beyond the address-labeling core covered here.

## Auth + base URL

- **Base URL:** `https://api.arkm.com`
- **Auth:** every request needs `API-Key: <key>` header. No OAuth, no JWT.
  Up to 5 keys per account by default.
- **Get a key:** self-serve free trial at <https://arkm.com/api> ("Start
  free trial"; 30 days). Paid access is usage-based from ~$100/month;
  larger/custom tiers still go through sales (`api@arkm.com`). The old
  pilot-only gate is gone.
- **Keyless alternative (x402):** `https://api.arkm.com/x402` accepts
  per-request USDC payment (Base or Solana, ~$0.20/credit) via Coinbase's
  x402 protocol — no account or key. Read-only subset (~92 endpoints), all
  POST with JSON bodies. Useful for one-off agent lookups, not batch jobs.
- **Local dev:** read the key from `ARKHAM_API_KEY`. Never commit it. In the
  public repository `mento-protocol/monitoring-monorepo`, store it via Terraform-managed env vars (mirror the
  `UPSTASH_REDIS_REST_*` pattern in `terraform/main.tf`).
- **Docs for machines:** <https://arkm.com/llms-full.txt> is the
  authoritative, continuously regenerated reference (full endpoint table +
  credit pricing + rate limits). Per-endpoint pages:
  `https://arkm.com/llms/<method>-<path>.md`. The OpenAPI spec at
  `arkm.com/openapi.json` is Cloudflare-gated to browsers; the old
  `docs.intel.arkm.com/_mock/openapi` mock now just redirects to the SPA.

## Rate limits + billing

| Bucket    | Limit                           | When                                                                                                                                          |
| --------- | ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Standard  | **100 req/sec**                 | Most endpoints (intelligence, balances, history, portfolio, labels, tokens). Was 20/s pre-relaunch.                                           |
| Heavy     | **1 req/sec**                   | `/transfers*`, `/swaps`, `/counterparties/*`, `/token/top*`, `/token/volume/*`, `/intelligence/search`, `/flow/*`, intelligence batch POSTs, `/hypercore/trades*` |
| 429 body  | `{"error":"too many requests"}` | Always back off, never retry tighter than the limit                                                                                            |
| x402 rail | 100/s standard, **5/s heavy**   | Looser heavy bucket than classic keys                                                                                                          |
| WebSocket | v2 streams: max 10 active/user  | `wss://api.arkm.com/ws/v2/transfers?stream_id=…` (v1 `/ws/transfers` is deprecated)                                                            |

Billing is **credit-based**: every endpoint has a per-call or per-row
credit weight (e.g. enriched transfers 2 credits/row, unenriched 1).
Failed requests (4xx/5xx) are never charged.

Separate from per-second limits, **Intel Label Limits** cap unique
labeled-address lookups per billing period (Trial 10k, Individual 1M,
Organization 10M/seat). Track via `X-Intel-Datapoints-Usage/-Limit/-Remaining`
response headers or `GET /subscription/intel-usage`.

For heavy endpoints, 1.1s spacing leaves headroom for clock drift. The
standard bucket is rarely the bottleneck now — the label limit is.

## Supported chains (relevant to Mento)

**Live `GET /chains` on 2026-08-24 returns:** `ethereum, polygon, bsc,
optimism, avalanche, arbitrum_one, base, bitcoin, tron, flare, solana,
dogecoin, zcash, hyperevm, hypercore, robinhood`.

Changes vs the 2026-04 snapshot: **`ton` removed** (now
`400 {"message":"invalid chain: chain unregistered: ton"}`),
**`hypercore`** (Hyperliquid L1) and **`robinhood`** (Robinhood Chain)
added.

- ❌ **Celo NOT supported.** `?chain=celo` returns `400 {"message":"invalid chain"}` (re-verified live 2026-08-24).
- ❌ **Monad NOT supported** (re-verified live 2026-08-24).
- ✅ **Polygon IS supported — and Mento now runs there.** Since the indexer
  covers Polygon FPMM pools and Wormhole NTT flows, Polygon-side addresses
  get native Arkham coverage: `?chain=polygon` works on every endpoint,
  and the heavy endpoints (`/transfers`, `/counterparties` with
  `chains=polygon`) return real per-chain activity. Only Celo and Monad
  need the cross-chain-attribution workaround below.
- ✅ **EVM addresses are chain-agnostic.** A Binance hot-wallet on Celo (seen
  via a bridge inflow in `BridgeTransfer.sender`) is the same `0x` string
  Arkham labels on Ethereum/BSC. Use `/intelligence/address_enriched/{addr}/all`
  to pull cross-chain attribution that still applies on Celo.
- Always call `GET /chains` at startup to validate the live list — Arkham
  adds AND removes coverage over time (TON is the proof).

## Core data model

- **Address** — a single blockchain address on a chain. May carry an
  `arkhamEntity` (the owning real-world entity) and an `arkhamLabel`
  (Arkham's curated short name like "Binance 14").
- **Entity** — slug-keyed real-world actor (e.g. `binance`, `vitalik-buterin`).
  Has a `type` (`exchange`, `individual`, `fund`, `protocol`, `dao`,
  `custodian`, `market_maker`, `bridge`, …) and may aggregate many
  addresses across chains.
- **Tag** — a category bucket (`kol`, `individual`, `contract-deployer`,
  `gnosis-safe-signer-of-safe`, …). **Live enriched responses carry these
  as `populatedTags`** with shape `{id, label, rank, chain, …}` — the older
  documented `tags[{slug,name,description}]` shape no longer appears. Use
  `id` as the stable machine identifier, `label` for display.
- **Cluster** — group of addresses linked by on-chain heuristics (mostly
  Bitcoin input clustering). Identified by SHA-256 hash.
- **EntityPrediction** — ML-inferred attribution with `confidence` (0–1)
  and `reason`. Treat ≥0.85 as high-confidence; anything lower needs
  manual review. Note: predictions may be absent entirely for addresses
  that already have curated attribution.
- **Risk score** (paid add-on, June 2026) — 0–100 illicit-exposure score
  per address/entity across 12 categories (sanctions, hacker, mixer, scam,
  …) with `risk_level` NONE/LOW/MEDIUM/HIGH/SEVERE. See `endpoints.md` §6.

## Core endpoints for labeling addresses

When the goal is "given an address, get a high-quality label":

```bash
# Multi-chain enrichment — the right shape for Celo/Monad-side addresses
# (unsupported chains, so we union attribution across every chain Arkham
# covers). Polygon-side addresses can use ?chain=polygon directly.
GET /intelligence/address_enriched/{address}/all
  ?includeTags=true&includeEntityPredictions=true&includeClusters=false

# Batch variants now exist (up to 1000 addresses per call, heavy bucket).
# For bulk refresh jobs these replace the old one-request-per-address loop.
POST /intelligence/address_enriched/batch
POST /intelligence/address_enriched/batch/all

# Per-chain variants — useful only for chains Arkham actually covers.
# `?chain=celo` returns 400 invalid chain.
GET /intelligence/address/{address}?chain=ethereum
GET /intelligence/address_enriched/{address}?chain=ethereum
```

Quality filter — only treat the response as a "high-confidence" label when
**at least one** of these holds:

- `arkhamEntity != null` (curated)
- `arkhamLabel != null` (curated)
- some `entityPredictions[i].confidence >= 0.85` (ML-inferred)

If none hold, Arkham doesn't have meaningful data for that address — skip
writing a label rather than persisting `null`/empty entries.

## Quirks that bite you

- **EVM addresses must be lowercase.** Solana addresses are case-sensitive
  (Base58). Mixed case on EVM gives `400 Bad Request`.
- **Timestamps are Unix milliseconds**, not seconds. Convert before passing
  `time`, `timeGte`, `timeLte`.
- **Enriched responses use `populatedTags`, not `tags`.** Item shape is
  `{id, label, rank, excludeEntities, chain, disablePage, tagParams?}`.
  Code reading `tags[].slug` silently gets nothing. (The dashboard's
  `entity-directory.ts` already reads `populatedTags`.)
- **`depositServiceID` may be omitted entirely**, not just null, when
  inapplicable. Don't destructure it as a required field.
- **`entityPredictions` may not surface for curated addresses** even with
  `includeEntityPredictions=true` — don't treat its absence as an API bug.
- **Batch endpoints are heavy-bucket.** 1000 addresses per call, but 1
  call/sec. For <20 addresses the single GETs on the standard bucket are
  faster.
- **Portfolio `time` is truncated to UTC midnight.** You can't ask for a
  mid-day snapshot.
- **`transfers/histogram` requires API tier auth**, not just an API key.
  The `simple` variant has dropped out of the current endpoint reference
  (still in the pricing table) — verify before depending on it.
- **`orderByDesc` and `orderByPercent` on `/token/top` are STRINGS**
  (`"true"` / `"false"`), not booleans. Sending booleans returns 400.
- **`/intelligence/address_enriched` defaults all enrichments to `true`.**
  Explicitly set `includeClusters=false` when you don't need clusters —
  they bloat the response.
- **404 is normal** for `/intelligence/address/{addr}` — most addresses
  are unlabeled. Don't log it as an error in batch jobs.
- **User labels: no PUT anymore.** `POST /user/labels` upserts — re-POSTing
  an address replaces name AND note (an empty note clears a stored one).
  Delete path is now `DELETE /user/labels/{chainType}/{address}`.
- **Custom user labels (`/user/labels`) are private to the API key.**
  They are NOT visible to other consumers and don't enrich the public
  Arkham label graph.

## Minimal TypeScript client

```typescript
const ARKHAM_BASE = "https://api.arkm.com";

type Chain = "ethereum" | "polygon" | "arbitrum_one" | "base" | /* … */ string;

type ArkhamEntity = {
  id: string;
  name: string;
  type: string | null;
  service: boolean | null;
  website: string | null;
  twitter: string | null;
};
type ArkhamLabel = { name: string; address: string; chainType: string };
type EntityPrediction = {
  entityId: string;
  confidence: number;
  reason: string;
};
type PopulatedTag = {
  id: string; // stable machine identifier (e.g. "contract-deployer")
  label: string; // display name
  rank: number;
  chain?: string;
};

type EnrichedAddress = {
  address: string;
  chain: string;
  arkhamEntity: ArkhamEntity | null;
  arkhamLabel: ArkhamLabel | null;
  contract: boolean | null;
  populatedTags?: PopulatedTag[];
  entityPredictions?: EntityPrediction[]; // often absent for curated addresses
  clusterIds?: string[];
};

async function fetchAddress(
  address: string,
  chain: Chain,
  apiKey: string,
): Promise<EnrichedAddress | null> {
  const url = new URL(
    `/intelligence/address_enriched/${address.toLowerCase()}`,
    ARKHAM_BASE,
  );
  url.searchParams.set("chain", chain);
  url.searchParams.set("includeTags", "true");
  url.searchParams.set("includeEntityPredictions", "true");
  url.searchParams.set("includeClusters", "false");

  const res = await fetch(url, {
    headers: { "API-Key": apiKey },
    signal: AbortSignal.timeout(10_000),
  });

  if (res.status === 404) return null;
  if (res.status === 429) {
    // Caller paces requests — surface so they can back off.
    throw new Error("arkham_rate_limited");
  }
  if (!res.ok) throw new Error(`arkham_${res.status}`);
  return res.json();
}

// Heavy-bucket pacer (batch POSTs, transfers, counterparties): 1 req/s.
async function pacedHeavy<T>(items: T[], fn: (t: T) => Promise<unknown>) {
  for (const item of items) {
    await fn(item);
    await new Promise((r) => setTimeout(r, 1_100));
  }
}
```

## Labeling decision rule (Mento-specific)

Map an Arkham response to an `AddressEntry` (see
`ui-dashboard/src/lib/address-labels-shared.ts` in the public repository
`mento-protocol/monitoring-monorepo`):

| Arkham field                                               | `AddressEntry` field   |
| ---------------------------------------------------------- | ---------------------- |
| `arkhamLabel.name` / `entity.name` / `prediction.entityId` | `name`                 |
| Provenance ("this came from Arkham")                       | `source: "arkham"`     |
| `entity.type` + `populatedTags[].id`                       | `tags` (real metadata) |
| ML prediction confidence note                              | `notes`                |

```typescript
function toAddressEntry(data: EnrichedAddress): AddressEntry | null {
  const label = data.arkhamLabel?.name?.trim();
  const entity = data.arkhamEntity;
  const highConfidencePred = data.entityPredictions?.find(
    (p) => p.confidence >= 0.85,
  );

  // Quality gate — drop unlabeled addresses entirely
  if (!label && !entity && !highConfidencePred) return null;

  const name =
    label || entity?.name?.trim() || highConfidencePred?.entityId || "";
  // Tags carry real Arkham metadata only — entity type + behavioural ids.
  // Provenance lives in `source` now (used to be the "arkham" sentinel tag).
  const tags = [
    ...(entity?.type ? [entity.type] : []),
    ...(data.populatedTags?.map((t) => t.id) ?? []),
  ].slice(0, 20); // shared-schema cap

  const note = highConfidencePred
    ? `Arkham prediction (${(highConfidencePred.confidence * 100).toFixed(0)}% confidence)`
    : undefined;

  return {
    name: name.slice(0, 200),
    tags,
    notes: note,
    isPublic: false,
    source: "arkham",
    updatedAt: new Date().toISOString(),
  };
}
```

Always preserve manual labels: before writing, check that the existing
entry doesn't already exist OR has `source === "arkham"` (i.e. was a
previous automated write). The `ARKHAM_TAG = "arkham"` constant is
retained as a backward-compat fallback for entries written before the
`source` field was introduced — `filterCandidates` and
`mergeRefreshEntry` accept either form.

## When to use which endpoint

| Goal                                     | Endpoint                                       | Bucket           |
| ---------------------------------------- | ---------------------------------------------- | ---------------- |
| Tag a single address (label only)        | `/intelligence/address/{a}?chain=…`            | Standard         |
| Tag with full enrichment                 | `/intelligence/address_enriched/{a}?chain=…`   | Standard         |
| Tag across all EVM chains                | `/intelligence/address_enriched/{a}/all`       | Standard         |
| Bulk-tag many addresses (≤1000/call)     | `POST /intelligence/address_enriched/batch/all`| **Heavy (1/s)**  |
| Free-text search (entities, ENS, tokens) | `/intelligence/search?query=…`                 | **Heavy (1/s)**  |
| Lookup an entity by slug                 | `/intelligence/entity/{slug}`                  | Standard         |
| Incremental label sync since a timestamp | `/intelligence/addresses/updates?since=…`      | Standard         |
| Find addresses Mento interacts with most | `/counterparties/address/{mentoPool}`          | **Heavy (1/s)**  |
| Fetch transfer history for an address    | `/transfers?base={address}&limit=N`            | **Heavy (1/s)**  |
| Decode one tx hash (any chain, enriched) | `/tx/{hash}`                                   | Standard         |
| Cross-chain balances for an address      | `/balances/address/{address}`                  | Standard         |
| USD balance time series for an address   | `/history/address/{address}`                   | Standard         |
| Illicit-exposure screening               | `/risk/address/{address}`                      | Paid add-on      |
| Stream new transfers                     | `POST /ws/v2/streams` + `wss://…/ws/v2/transfers` | Free to create; 2 credits/row |
| Manage personal labels                   | `/user/labels` (GET/POST/DELETE)               | Standard         |
| Check label-lookup quota usage           | `/subscription/intel-usage`                    | Free             |
| Verify chain support                     | `/chains`                                      | Standard         |
| Health check                             | `/health`                                      | Standard         |

## See also

- `endpoints.md` — full reference for the address/entity/counterparty
  endpoints that `mento-protocol/monitoring-monorepo` uses, plus the 2026 additions (batch,
  search, tx, balances/history, risk scoring, WebSocket v2).
- Official docs: <https://arkm.com/api/docs> (JS-rendered SPA; useless to
  WebFetch). Machine-readable and reliable instead:
  <https://arkm.com/llms-full.txt> and
  `https://arkm.com/llms/<method>-<path>.md`. The x402 catalog's OpenAPI
  spec is openly fetchable at <https://api.arkm.com/x402/openapi.json>.
  The old Vyntral GitHub mirror is dead (404) — do not cite it.
