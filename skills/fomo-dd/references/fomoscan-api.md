# FomoScan Identity API

Source: `https://api.fomoscan.sh/openapi.json`, version 1.1.0, read on
2026-09-09. Human docs at `https://api.fomoscan.sh/docs`. Re-read the spec
when an endpoint here returns 404 or an unexpected shape.

## Auth and cost

- Base URL `https://api.fomoscan.sh`.
- Header `Authorization: Bearer fsk_live_...` (test keys start `fsk_test_`).
  `X-Api-Key: <key>` also works.
- Store the key in `FOMOSCAN_API_KEY`. Never commit it or paste it into a
  report.
- Every call is charged in credit units (CU), including 404s. `GET /v2/me`
  is free and shows plan, scopes, `usage.unitsRemaining`, and top-up balance.
  Call it once at the start of a session to know the budget.

| Endpoint | CU per call | Notes |
| --- | --- | --- |
| `GET /v2/user/handle/{handle}` | 2,500 hit, 250 miss | Cheapest identity lookup |
| `GET /v2/user/id/{id}` | 2,500 hit, 250 miss | Same record by stable id |
| `GET /v2/user/wallet/{address}` | 50,000 hit, 250 miss | Expensive. Free tools first |
| `POST /v2/user/handle/{handle}/resolve` | not stated | Live crawl, 4 to 7 s, may return 202 |
| `GET /v2/user/handle/{handle}/pnl` | 2,500 always | Four windows in one call |
| `GET /v2/thesis...` (all variants) | 250 per page | 25 items per page |
| `GET /v2/leaderboard/...` | 250 per call | Boards of at most 100 |
| `GET /v2/me` | 0 | Key introspection |

## Identity endpoints

### GET /v2/user/handle/{handle}

Handle is case-insensitive; a leading `@` is stripped. 404 when unknown. A
200 with both addresses null means the user exists but has no verified
wallet, never that they have none.

Response fields: `id` (stable, cache and join on this), `handle` (users
rename, do not key on it), `name`, `bio`, `banner`, `profilePicture`,
`twitter` (normalised `https://x.com/<handle>`), `solanaAddress` (base58),
`evmAddress` (`0x`-prefixed), optional `socials[]` with `provider`,
`subject` (stable provider id), `handle`.

### GET /v2/user/wallet/{address}

Solana base58 or EVM `0x` address; chain inferred from format. Same record as
above. If several users share an address, the longest-standing verified link
wins. This is the 50,000 CU call.

### POST /v2/user/handle/{handle}/resolve

Answers from cache when a verified wallet exists (`x-fomoscan-resolve:
cached`), otherwise sends a crawler to fomo.family and waits up to 15 s
(`x-fomoscan-resolve: live`). 202 with `{ pending: true, reason, position,
retryAfterSeconds }` means queued, not failed; repeat calls join the same job.
202 with `reason: "rate_limited"` means the crawler budget for the minute is
spent. 404 when fomo.family has no such user. Use this only when the plain
GET returned null wallets and the user needs the address now.

### GET /v2/user/handle/{handle}/pnl

FOMO trades read on chain across every chain FOMO runs on, summed over the
account's wallets, refreshed every five minutes.

Fields: `handle`, `displayName`, `avatarUrl`, `twitter` (bare username),
`followers`, `wallet` (Solana), `evmWallet`, `updatedAt`, `windows` with keys
`24h`, `7d`, `30d`, `all`. Each window carries the same measures as a
leaderboard entry: `rank` among every FOMO account with a traded wallet,
`netUsd`, `returnPct`, `volumeUsd`, `trades`. A null window means no FOMO
trade on chain in that window.

Read `netUsd` correctly: quote received on sells minus quote paid on buys.
It is cash flow, not realized profit. An account that only bought shows a
negative number equal to what it spent, however well the position is doing.
`returnPct` is `netUsd` over what was paid on buys, null when nothing was
bought.

## Thesis endpoints

- `GET /v2/thesis` all theses, newest first.
- `GET /v2/thesis/token/{tokenAddress}` theses for one token. EVM addresses
  are lower-cased for you; Solana base58 is case-sensitive. If FomoScan holds
  nothing yet, the first call fetches from FOMO before answering.
- `GET /v2/thesis/user/{id}` theses by a user (user `id`, not handle).
- `GET /v2/thesis/user/{id}/token/{tokenAddress}` one user on one token.
- `GET /v2/ws` WebSocket firehose or token-list stream for live feeds.

Pagination: 25 per page. `before` is the `id` of the last thesis seen (use
the page's `nextBefore`), not a timestamp. Stop when `hasMore` is false. An
unknown `before` is a 400.

Page fields: `tokenAddress`, `tokenNetwork` (`sol`, `eth`, `base`, ...),
`symbol`, `updatedAt`, `count`, `hasMore`, `nextBefore`, `items[]`.

Item fields that matter for DD:

| Field | Use |
| --- | --- |
| `authorId`, `authorHandle`, `authorName` | Resolve the author with `/v2/user/id/{id}` |
| `authorIsDev` | Author launched the token. Dev shilling their own token is a conflict, not a signal |
| `thesis`, `segments` | The text and its links |
| `likeCount` | Social weight only |
| `holdingsUsd` | Author's position value at post time. Zero or tiny means talk without skin |
| `authorTradeUsd` | Size of the trade behind the post |
| `realizedPnlUsd`, `unrealizedPnlUsd`, `percentageRealizedPnl`, `percentageUnrealizedPnl` | Prefer these over legacy `pnl` |
| `tokenAmount` | Author's token balance |
| `closedAt` | Null while open. When `closedAt` is earlier than `fomoCreatedAt`, the thesis was posted after the author exited: a post-exit narrative. When it is later, check how soon after the post the author sold |
| `fomoCreatedAt` | Post time, epoch ms. Compare against `closedAt` and the author's sells on chain |

## Leaderboard endpoints

- `GET /v2/leaderboard/traders-fomoscan?window=24h|7d|30d|all&order=best|worst`
  FomoScan's own ranking of about 366,000 accounts, measured on chain,
  refreshed every five minutes, nothing filtered. Entry fields: `rank`,
  `handle`, `displayName`, `avatarUrl`, `twitter`, `followers`, `wallet`,
  `evmWallet`, `netUsd`, `returnPct`, `volumeUsd`, `trades`. `order=worst`
  gives the bottom 100, useful for finding serial losers who market
  themselves as winners.
- `GET /v2/leaderboard/traders?window=&at=` and
  `GET /v2/leaderboard/clans?window=&at=` mirror FOMO's own scoreboard: only
  accounts FOMO chose to rank, FOMO's figures, sampled every 30 s.
- `GET /v2/leaderboard/tokens/most-held`, `.../tokens/trending`,
  `.../tokens/graduated`, each with optional `at=` (epoch ms) to read the
  board as it stood then. Graduated entries carry the launchpad under `raw`.
  Token entries carry `marketCap`, `price`, `liquidity`, `volume`.
- `capturedAt` much older than a minute means the sampler is behind, not that
  the board is quiet.

## Pump.fun endpoints (experimental)

`/v2/pump/user/wallet/{wallet}`, `/v2/pump/thesis`,
`/v2/pump/thesis/token/{mint}`, `/v2/pump/thesis/wallet/{wallet}`,
`/v2/pump/leaderboard/traders?period=&at=`. Marked experimental in the spec.
Useful only when a FOMO trader's Solana wallet also trades on pump.fun.

## Using the bundled script

`scripts/fomoscan.sh` wraps these calls, prints the CU cost before each
request, and refuses the 50,000 CU wallet lookup unless `--confirm-expensive`
is passed. Run it with no arguments for usage.

```sh
export FOMOSCAN_API_KEY=fsk_live_...
<skill-root>/scripts/fomoscan.sh me
<skill-root>/scripts/fomoscan.sh handle <handle>
<skill-root>/scripts/fomoscan.sh pnl <handle>
<skill-root>/scripts/fomoscan.sh thesis-token 0xc2362aff2a2a4cc1f48cf3dab2c4e2605eb94ba3
<skill-root>/scripts/fomoscan.sh wallet 0xabc... --confirm-expensive
```
