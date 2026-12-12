---
name: fomo-dd
description: "Due diligence on FOMO app (fomo.family) tokens, traders, and wallets across Solana, Robinhood Chain, Base, BNB Chain, and Ethereum. Use whenever the user mentions the FOMO app, fomo.family, Robinhood Chain memecoins, a FOMO handle or profile, which FOMO account is behind a wallet, copy trading a FOMO trader, fomoscan, copyfomo, fomoscope, fomoguard, fomosignal, fomo-helper, or asks whether a FOMO token or trader is safe to buy or copy, even without the words due diligence. Not for the emotion fear of missing out or for wallets with no FOMO app context."
compatibility: Needs network access and curl. FOMOSCAN_API_KEY unlocks the FomoScan REST API; without it use the free browser tools. A real browser is needed for pages behind Cloudflare or client-side rendering. EVM token safety rows delegate to the evm-token-due-diligence skill. Optional dune and arkham skills for on-chain evidence.
---

# FOMO due diligence

Research a token, a trader, or a wallet on the FOMO app before the user buys,
copies, or trusts it. The output is an evidence-backed verdict, not a vibe.

## Operating model

`<skill-root>` is the directory of this file. Resolve bundled scripts and
references from it.

FOMO (fomo.family) is a social trading app. Each account can have one
verified Solana wallet and one verified EVM wallet; some accounts have neither
on record, which is why resolvers return null addresses. The EVM wallet trades
on every EVM chain FOMO runs on, including Robinhood Chain (chain id 4663).
The app hides wallet addresses, so identity resolution is the first job in
almost every investigation. Third-party tools fill that gap; none of them is
run by FOMO.

Core principles:

- **Unknown caps the grade.** When a check cannot run, record it as UNKNOWN
  and lower the verdict. Never let a missing check read as safe.
- **Prefer measured over reported.** On-chain numbers beat leaderboard
  screenshots. FomoScan's `netUsd` is cash flow (sold minus bought), not
  realized profit. Say which one you are quoting.
- **Cheapest reliable lookup first.** Free browser tools before paid API
  credits. A FomoScan wallet lookup costs 50,000 CU; a handle lookup costs
  2,500 CU. Resolve handles, not wallets, whenever the handle is known.
- **Do not bypass network blocks.** Some of these domains sit behind DNS
  filters on some networks. If a fetch returns a block page or a certificate
  error, report it and continue with the other tools. Do not use alternate
  resolvers or proxies to get around it.
- **No financial advice.** Report evidence, red flags, and what remains
  unknown. The buy or copy decision stays with the user.

## Inputs

Classify the input before choosing a route:

| Input looks like | Type | Route |
| --- | --- | --- |
| `@handle`, `fomo.family/profile/<handle>` | FOMO account | Trader DD |
| Base58 string of 32 to 44 chars | Solana wallet or mint | Resolve first, then Trader or Token DD |
| `0x` plus 40 hex chars | EVM wallet or contract | Resolve first, then Trader or Token DD |
| `fomo.family/tokens/<chain>/<address>` | Token page | Token DD |
| Ticker only (`$FOO`) | Ambiguous token | Ask for chain or contract, or find it on the fomo.family token page and confirm the address with the user |
| Screenshot of a profile or token card | Image | Read handle or address from it, then route. `copyfomo.com/find` also accepts screenshots |

A wallet address can be a trader or a token contract. On Solana, a mint
account is owned by the token program. On EVM, a contract has code, but the
same `0x` address can hold code on one chain and be an ordinary account on
another, so pin the chain first: use the chain the user or the token page
names, and for a bare address check every chain FOMO runs on and ask the
user to disambiguate if more than one has code. Check before you assume.

## Tools

Read [references/tools.md](references/tools.md) for the full catalog with URL
patterns, what each tool answers, auth, cost, and verification status. Short
map:

| Question | First choice | Fallback |
| --- | --- | --- |
| Which wallets does this handle own? | FomoScan wallet checker (free, browser) or `GET /v2/user/handle/{handle}` | copyfomo.com/find, fomowalletfinder.com |
| Which FOMO account owns this wallet? | copyfomo.com/find (free; address input reported by the user, not confirmed) | `GET /v2/user/wallet/{address}` (50,000 CU) |
| Trader track record, measured on chain | `GET /v2/user/handle/{handle}/pnl` | fomo.family profile page, explorer transaction history |
| Who posts theses on this token and what do they hold? | `GET /v2/thesis/token/{tokenAddress}` | fomo-helper card in the browser |
| EVM token controls, sellability, LP custody, concentration, launch integrity | `evm-token-due-diligence` skill, mapped onto checklist rows T3 to T9 | Fomo Guard extension in the browser |
| Solana token safety, plus liquidity ratio, wash volume, and the FOMO social rows on any chain | [references/checklist.md](references/checklist.md) | Fomo Guard extension in the browser |
| Holders, balances, recent trades | Chain explorer holdings and transaction history | Read-only RPC for known tokens and transactions |
| Cluster buys, tracked-trader alerts | fomosignal extension (browser only) | Manual: compare thesis authors and top holders |
| Leaderboards and positions as an API | FomoScan leaderboards | fomoscope.xyz API (endpoints unverified) |

The FomoScan API is the only tool with a verified OpenAPI spec. Its endpoints,
costs, and response fields are in
[references/fomoscan-api.md](references/fomoscan-api.md). Call it through
`scripts/fomoscan.sh` so credit costs stay visible.

## Workflow: Trader DD

Use when the user wants to copy, follow, or trust a FOMO account.

1. **Resolve identity.** Get the canonical handle, the stable user `id`, and
   both wallets. Users rename: key on `id`, not `handle`. Record the X account
   if verified.
2. **Measure the track record.** Pull the PnL windows (24h, 7d, 30d, all) with
   `rank`, `volumeUsd`, `trades`, `returnPct`. State that `netUsd` is cash
   flow. An account that only buys shows negative `netUsd` while it holds.
3. **Read the wallets on chain.** Current balances and recent activity for
   both wallets via chain explorers or read-only RPC. Look for: account size relative to the
   trades it posts, whether wins came from one lucky position, whether it
   sells into its followers shortly after posting a thesis.
4. **Read the theses.** `GET /v2/thesis/user/{id}`. Compare `holdingsUsd` and
   `closedAt` against what the trader says. A thesis posted after the position
   closed is marketing.
5. **Check for dev conflicts.** `authorIsDev` on any thesis means the trader
   launched that token. Count how many of their tokens graduated versus died.
6. **Check for clusters.** Do related wallets buy the same tokens within
   minutes? Shared funding sources? Use holder and activity data, not the
   app's follower count.
7. **Write the report** with
   [references/report-template.md](references/report-template.md).

## Workflow: Token DD

Use when the user wants to buy a token on FOMO or asks if it is a rug.

1. **Pin the token.** Chain, contract or mint, symbol, fomo.family token URL,
   launchpad, and graduation status. A hit on
   `GET /v2/leaderboard/tokens/graduated` (launchpad under `raw`) is positive
   evidence of graduation, but the board holds at most 100 entries, so
   absence proves nothing. When the token is absent, read graduation state
   from the token page, the launchpad, or the pool on chain.
2. **Run the safety checklist** in
   [references/checklist.md](references/checklist.md). Every item gets PASS,
   FAIL, or UNKNOWN with the number and source behind it. For an EVM token,
   the on-chain rows T3 to T9 come from the `evm-token-due-diligence` skill
   (broad mode, chain id plus contract address); the checklist has the
   rating-to-row mapping. Run it once and reuse its ledger; do not re-derive
   controls, sellability, LP custody, or concentration here. For a Solana
   token, run those rows as written.
3. **Identify the dev.** Deployer or creator wallet, then resolve it to a FOMO
   account. Pull that account's history: prior launches, outcomes, PnL.
4. **Read the thesis wall.** Who is shilling, what did they hold when they
   posted, are they the dev, has their position already closed. Sort by
   `likeCount` and by `holdingsUsd`, but label `holdingsUsd` as the value at
   post time: an author can sell most of a position and leave `closedAt`
   null. For the authors that matter, resolve their wallets and read the
   current balance of this token through an explorer or read-only RPC before quoting what they hold.
5. **Map the holders.** Top 10 concentration excluding the pool and burn
   addresses, single-wallet share, sniper and bundle wallets from the first
   blocks, overlap between top holders and thesis authors.
6. **Check liquidity.** Pool size relative to market cap, lock or burn status,
   whether the pool address matches what the token page claims.
7. **Write the report** with
   [references/report-template.md](references/report-template.md).

## Workflow: Wallet DD

Use when the input is a bare address and the user does not know whose it is.

1. Decide contract versus wallet.
2. Resolve wallet to FOMO account (free tools first). If none, say so: FOMO
   accounts without a verified wallet look identical to non-FOMO wallets.
3. Treat the match as non-exclusive. Several accounts can verify the same
   address, and `GET /v2/user/wallet/{address}` returns only the
   longest-standing link. Confirm the reverse direction (resolve the handle
   and check both addresses match) and, where a second resolver is
   available, compare its answer. Agreement between sources raises
   confidence in the surfaced account but does not rule out others, because
   no current resolver enumerates every account linked to an address. Keep
   the wording "verified link, other accounts possible" in the report unless
   a source states that it returns the complete link set.
4. If the user asked only whose wallet this is, stop here and return the
   caveated match. Continue into Trader DD only when they also asked whether
   to trust, follow, or copy the account, since that workflow spends more
   lookups and possibly API credits. If no account was found, fall back to
   the `arkham` skill for labels and chain explorers for activity, then
   report what the wallet does without claiming a FOMO identity.

## Chains and explorers

| Chain | Chain id | Explorer | Notes |
| --- | --- | --- | --- |
| Robinhood Chain | 4663 | robinhoodchain.blockscout.com | Arbitrum Orbit. RPC `https://rpc.mainnet.chain.robinhood.com`. The explorer API sits behind a Cloudflare challenge; use a browser or `cast` against the RPC |
| Solana | n/a | solscan.io | Check mint and freeze authority on the mint account |
| Base, BNB Chain, Ethereum, Monad | 8453, 56, 1, see explorer | Standard explorers | Pin the chain before reading holdings or activity |

## Completion condition

An identity-only request (whose wallet is this, which wallets does this
handle own) is complete when the caveated match, or the absence of one, is
returned with its source; the checklist does not apply.

A token or trader assessment is complete when the report names the subject
unambiguously, every checklist item carries a status and a source, unknowns
are listed with the reason they are unknown, and the verdict follows from
the evidence. If a tool
was blocked or a key was missing, the report says so in the Coverage section.
