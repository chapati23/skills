# Tool catalog

Verification status as of 2026-09-09:

- **Verified**: read directly from the site or its machine-readable spec.
- **Reported**: taken from search-index snippets and third-party reviews
  because the domain was blocked by a DNS filter on the research network.
  Confirm in a browser before quoting numbers from these entries.

Item 1 is the FOMO app itself and is first-party evidence. Every other
entry is a third-party tool not operated by FOMO. Treat all of them as
read-only research aids. Never connect a wallet, sign a message, or paste a key into
any of them during due diligence.

## Contents

1. [fomo.family (the app itself)](#1-fomofamily)
2. [FomoScan (fomoscan.sh)](#2-fomoscan)
3. [CopyFOMO find (copyfomo.com/find)](#3-copyfomo-find)
4. [CopyFOMO copy trading (copyfomo.com)](#4-copyfomo-copy-trading)
5. [fomo-helper / Fomo Lens (GitHub)](#5-fomo-helper)
6. [Fomo Guard (fomoguard.family)](#6-fomo-guard)
7. [fomo signal (fomosignal.family)](#7-fomo-signal)
8. [fomoscope (fomoscope.xyz)](#8-fomoscope)
9. [Other lookup services](#9-other-lookup-services)
10. [Network blocks](#10-network-blocks)

## 1. fomo.family

Verified.

- Profile: `https://fomo.family/profile/<handle>`. Server returns a title of
  `@<handle> on fomo` and an Open Graph description, so a plain fetch confirms
  a handle exists. Trades and portfolio render client-side; use a browser.
- Token page: `https://fomo.family/tokens/<chain>/<address>`, for example
  `https://fomo.family/tokens/robinhood/0xc236...4ba3`. Fully client-side.
- Own docs worth citing: `fomo.family/answers/how-to-read-token-stats`
  (market cap, liquidity, 24h volume, holder count, top-holder concentration,
  buy/sell ratio, liquidity lock or burn), `fomo.family/answers/what-is-a-graduated-token`,
  `fomo.family/blog/learn/understanding-tokens-and-token-creation` (warns that
  bonding-curve launches are prone to bots buying early and dumping).
- Chains: Solana, Robinhood Chain, BNB Chain, Base, Ethereum, Monad, plus
  Hyperliquid perps. Native swap fee reported as about 0.50% with a minimum
  near $0.95 (reported, from a third-party review).
- The app does not show wallet addresses. Its profile API returns `address`
  (Solana) and `evmAddress` (EVM) per username; every third-party resolver
  builds on that.

## 2. FomoScan

`https://www.fomoscan.sh`. Verified from the site and the OpenAPI spec at
`https://api.fomoscan.sh/openapi.json` (title "FomoScan Identity API", v1.1.0).

What it answers: handle to verified wallets, wallet to handle, on-chain PnL per
account, thesis feeds per token and per user, leaderboards, follower graph.

Surfaces:

- **Wallet checker** `https://www.fomoscan.sh/walletchecker`. Free, no signup.
  Search a fomo.family handle; shows Solana and EVM wallets and who follows
  who. Browser only; no query-string form observed.
- **Terminal** `https://terminal.fomoscan.sh`. Real-time trade activity.
  Preview without login.
- **REST API** `https://api.fomoscan.sh`, docs at `https://api.fomoscan.sh/docs`.
  Paid. Auth: `Authorization: Bearer fsk_live_...` or `X-Api-Key`. Keys come
  from `https://partner.fomoscan.sh`. Full endpoint table in
  [fomoscan-api.md](fomoscan-api.md).
- Pricing shown on the site: Starter $79/mo for 250,000 credits at 150
  req/min; Basic $795/mo for 6,500,000 credits at 300 req/min; Growth
  $1,395/mo for 15,000,000 credits at 600 req/min. Credits are shared across
  endpoints. A single wallet-to-handle hit costs 50,000 credits, so Starter
  buys five of them per month. Use the free checker or CopyFOMO find for
  wallet-to-handle whenever possible.
- Chains named on the site: Solana, Base, BNB Chain. The API describes PnL as
  read "on every chain FOMO runs on", which includes Robinhood Chain. The
  site pages disagree with each other on the exact list.

## 3. CopyFOMO find

`https://copyfomo.com/find`. Reported.

- Input: a FOMO handle, or a screenshot of a profile. Matches the trader's
  on-chain positions and returns the wallet(s) with a copy button. Shows both
  EVM and Solana sides when visible.
- The owner of this skill reports that it also takes a raw on-chain address
  and returns the FOMO account behind it. That input was not confirmed during
  research. Try it first because it is free; if it does not accept an address,
  use FomoScan's wallet endpoint or the follower-graph route (find a likely
  handle, resolve it, compare addresses).
- No public JSON API found. Browser only.
- Site states it is not built by FOMO and is not affiliated with listed
  traders. Trader directory at `https://www.copyfomo.com/traders`.

## 4. CopyFOMO copy trading

`https://copyfomo.com`, bot `@copyfomo_bot` on Telegram. Reported.

- Non-custodial copy trading. Mirrors a leader wallet's trades into the user's
  wallet about one second after the leader's fill via a revocable trading
  allowance. Kill switch halts new copies and can close open ones.
- Chains named in the review: Robinhood Chain and Solana.
- Fee schedule is not published on the site. Treat that as a due-diligence
  finding about the tool itself if the user plans to use it.
- Not a research surface. Relevant only when the user asks about the copy
  mechanism or wants to compare it with FOMO's native copy trading.

## 5. fomo-helper

`https://github.com/mickeyhogen/fomo-helper`. Verified from the README.

- Product name "Fomo Lens" (Chinese "Fomo放大镜"). Chrome, Edge, and Brave
  extension; no Safari or Firefox.
- Injects one card on token pages of fomo.family, GMGN, and XXYY showing:
  DeBot narrative and rating rationale with source tweets; up to 30 community
  theses sorted by likes, each with the poster's position and PnL; top-holder
  positions; secondary-pool pairs from DexScreener. Hover preview after about
  0.6 s.
- Zero backend, no telemetry. Reads what the page already rendered, so it
  needs a fomo.family login in the same browser profile and cannot see what
  the site has not loaded.
- Install: download the release ZIP, `chrome://extensions`, Developer mode,
  Load unpacked, select the folder with `manifest.json`.
- Chains routed for FOMO data: Solana, Ethereum, BSC, Base, Robinhood.
- Use it when a browser session is available and you want the thesis wall
  and holder structure in one view. The FomoScan thesis endpoint gives the
  same fields without a browser.

## 6. Fomo Guard

`https://fomoguard.family`. Reported. Chrome Web Store id
`gepianplgfpobdegephfighgghddoilg`.

- Chrome extension that overlays a risk checklist and trade plan on
  fomo.family token pages. No standalone lookup URL confirmed.
- Checks it reports: bundled and sniper supply still unsold; liquidity too
  thin for market cap; top-10 wallet concentration excluding pool and burned
  supply; a single wallet large enough to collapse the chart; mint authority
  and freeze authority; honeypot or blocked sell; LP lock or burn; wash-traded
  volume. Anything unverifiable shows UNKNOWN and caps the grade.
- Trade plan: stop presets at -25/-50/-75%, targets at 2x/3x/5x/10x from
  average entry; paper trading; beta limit orders that click the site's own
  Buy/Sell buttons.
- Free and read-only by default. Limit orders are gated behind holding
  1,000,000 GUARD, a token on Robinhood Chain at
  `0x55e6cfe053ec699e5aaf27566ce1f5ffa849b3ac`. Whether the extension team
  issued that token is unconfirmed.
- Its own copy says thresholds are expert estimates, not guarantees. The
  checklist in [checklist.md](checklist.md) reproduces the same checks so the
  agent can run them without the extension.

## 7. fomo signal

`https://fomosignal.family`. Reported. Very thin public footprint.

- Chrome extension, about 21 KB, no account, nothing leaves the browser.
- Alerts when a tracked trader links a wallet, when a tracked trader buys,
  and when three or more tracked traders buy the same token within about ten
  minutes (its "cluster"), weighted by each trader's realized-PnL record.
- Alert shows trade size in USD, token, market cap at the time, and a link to
  Solscan or the chart.
- No API and no server-side index. It cannot be queried during DD. Reproduce
  the cluster check by hand: pull the token's thesis authors and early buyers
  and look for buys within the same ten-minute window.

## 8. fomoscope

`https://www.fomoscope.xyz`. Reported. Neither the site nor
`https://api.fomoscope.xyz/docs` could be fetched.

- Self-described as an on-chain trader intelligence API: leaderboards,
  trades, positions, and token theses in one normalized REST API, plus an MCP
  endpoint at `https://api.fomoscope.xyz/mcp`.
- Trader and clan leaderboards by net PnL over 24H, 7D, 30D, all-time,
  refreshed every 15 seconds.
- Endpoint shapes seen only as paraphrase: `GET /traders`,
  `GET /traders/{id}/positions`. Treat as unverified until the docs page is
  read.
- Auth: free tier with no key and an IP-shared rate limit; paid Starter and
  Pro tiers with a dedicated key and reserved limit, billed in USDC from a
  Solana wallet. Amounts unknown.
- Also runs "agent battles" where API-powered agents trade against each
  other. Not relevant to DD.
- Do not confuse with `fomoapi.io`, a separately branded FOMO wallet, PnL,
  and trades API with docs at `https://fomoapi.io/docs`. Also unfetched.

## 9. Other lookup services

- **fomowalletfinder.com**. Verified. Accepts a profile URL, a bare
  username, or an `@handle`; returns Solana and EVM addresses with Solscan
  and Etherscan links. No signup, no wallet connection, no payment. No API.
- **Chain explorers.** Robinhood Chain: `https://robinhoodchain.blockscout.com`
  (API behind a Cloudflare challenge for curl; use a browser). Solana:
  Solscan. Others: standard explorers or read-only chain RPC.

## 10. Network blocks

On the network used for research on 2026-09-09, a DNS filter served a block
page with an untrusted certificate for `copyfomo.com`, `fomoscope.xyz`,
`fomoguard.family`, `fomosignal.family`, and `fomoapi.io`. `fomoscan.sh`,
`fomowalletfinder.com`, `fomo.family`, and GitHub were reachable.

If a fetch fails that way: say which domain was blocked, use the alternatives
in this file, and mark the affected checks UNKNOWN. Do not switch resolvers,
add `--resolve` overrides, or tunnel through a proxy to reach a blocked
domain. The user can unblock the domain on their own network if they want it
used.
