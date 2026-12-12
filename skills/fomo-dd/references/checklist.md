# Due-diligence checklists

Each item ends as PASS, FAIL, or UNKNOWN with the measured value and the
source. UNKNOWN is a real result: it lowers the verdict and goes into the
report. Thresholds below are starting points, not guarantees. Say when you
deviate from them and why.

## Token checklist

Mirrors the checks Fomo Guard runs in the browser, so the agent can produce
the same grade without the extension.

### Where the on-chain rows come from

T1, T2, and T10 to T14 are FOMO-specific and always run here. T3 to T9 are
generic on-chain safety checks and depend on the chain:

- **EVM token (Robinhood Chain, Base, BNB Chain, Ethereum, Monad):** do not
  re-derive T3 to T9 here. Run the `evm-token-due-diligence` skill in broad
  mode with the chain id and contract address, reuse its evidence ledger, and
  map its surface ratings onto the rows with the table below. That skill owns
  proxies, roles, sell simulation on a local fork, LP-principal custody
  including Uniswap v3 and v4 positions, concentration, launch cohorts, and
  the Robinhood Chain specifics. Keep its report as an appendix and cite its
  block pin in the Coverage section.
- **Solana token:** run the T3 to T9 rows below as written; they carry the
  Solana procedures only.

| EVM skill surface rating | Row | PASS | FAIL | UNKNOWN |
| --- | --- | --- | --- | --- |
| Token controls | T3 | `low`, `moderate` | `high`, `critical` | `unknown` |
| Sellability and exit depth | Split by the ledger's evidence rows: blocked or reverting sells, allowlists, per-address limits, and buy or sell tax above about 10% map to T4; price-impact and exit-depth findings map to T5 and T8 only. A `high` rating caused only by exit depth leaves T4 PASS and fails T5 or T8. Read the measured buy tax from the ledger directly: above about 10% is a T4 FAIL even when the surface rating is favorable, since the EVM rubric grades taxes on sells | T4: no sell-path or tax finding; T5/T8: no exit-depth finding | as split | `unknown` on the surface, or the tax or sell simulation missing from the ledger |
| Canonical LP-principal custody, Side-pool removal risk | T6 | both `low` or `moderate` | either `high` or `critical`; an observed `high` or `critical` on one surface overrides `unknown` on the other | both surfaces `unknown`, or one `unknown` with the other `low` or `moderate` |
| Current concentration | T7 and T8 | `low`, `moderate` | `high`, `critical` | `unknown` |
| Historical launch integrity | T9 | `low`, `moderate` | `high`, `critical` | `unknown` |

The liquidity-to-market-cap ratio in T5 and the wash-volume check in T10
stay local for both chains; the EVM skill does not compute them. Its other
surfaces (admin, treasury, and reward custody; reward accounting; utility and
redemption rights; external dependencies; development and disclosure) have
no row but still grade the verdict: when the token's value depends on that
surface (a treasury, vault, backing, or redemption the token page or theses
rely on), `critical` caps the verdict at AVOID and `high` caps it at
CAUTION, recorded as an extra line T15 in the checklist table with the
surface named. When the token has no such dependency, record those ratings
in Key findings only.

| # | Check | How to measure | FAIL when |
| --- | --- | --- | --- |
| T1 | Contract identity | Chain, address, symbol, launchpad, fomo.family token URL. Confirm the address on the token page matches the one the user gave. When the user gave only a ticker, find every token with that symbol on the chain and get the user to confirm one address | Address mismatch, or ticker-only input that cannot be pinned to one confirmed address. A T1 FAIL stops the token assessment: the verdict is UNVERIFIED and no other check is graded until one address is confirmed, because a safety verdict about the wrong contract is worse than none. Duplicate tickers alone do not fail a token whose address is confirmed; note them as context |
| T2 | Graduation status | `GET /v2/leaderboard/tokens/graduated` or the token page. Note bonding-curve versus DEX pool | Not a fail by itself; pre-graduation tokens get the bot-dump warning from fomo.family's own docs |
| T3 | Mint, freeze, and extension authority (Solana; EVM via the EVM skill) | Identify the token program first. For SPL Token read mint and freeze authority. For Token-2022 also list every enabled extension and its authority: permanent delegate, transfer hook (and the hook program's upgrade authority), default account state, transfer fee config, and confidential transfer or mint close authority. Any of these held by the dev can confiscate, block, or tax after the review | FAIL: an authority positively observed in the hands of the dev or another untrusted party. UNKNOWN (not FAIL): authorities or a hook program's upgrade authority cannot be read |
| T4 | Honeypot / blocked sell / punitive tax (Solana; EVM via the EVM skill) | Simulate a representative buy and then a sell from an ordinary holder address (not the dev, not a known allowlisted wallet) against the live pool (`simulateTransaction`) and read the transfer fee, transfer-hook outcome, and error on each side; a punitive buy fee loses the buyer's money even when sells work. Observed sells by other wallets only corroborate; a hook or default account state can let some addresses out while ordinary holders fail | Either simulation fails, transfer fee above about 10%, or a hook or account state that blocks ordinary holders. If either side cannot be simulated, the item is UNKNOWN, not PASS |
| T5 | Liquidity versus market cap | Pool reserves in USD divided by market cap. Use `liquidity` and `marketCap` from the graduated board or the token page, verify against the pool | Below about 5% at a market cap over $100k, or the pool cannot absorb a top-holder exit without a large price drop |
| T6 | LP lock or burn (Solana; EVM via the EVM skill) | Identify the pool type first. Fungible-LP pool (Raydium AMM, Meteora dynamic pool, bonding-curve pool): find the LP token supply and where it sits: burn address, locker contract, or dev wallet. Concentrated-liquidity pool (Raydium CLMM, Orca Whirlpool, Meteora DLMM): liquidity lives in position NFTs or position accounts, so list the positions holding most of the liquidity and read each one's owner, liquidity share, and any lock or withdrawal authority; a dev-owned position is dev-controlled liquidity. For a locker, read the unlock timestamp, the beneficiary, and whether anyone can withdraw early or shorten the lock. A lock that expires soon after the review is not protection | FAIL: LP tokens in a dev-controlled wallet; a concentrated-liquidity position holding a material share of the pool (about 20% or more) owned by the dev or a dev-linked wallet without a lock; a lock with less than about 30 days remaining; or an early-withdrawal or lock-shortening authority held by the dev. UNKNOWN (not FAIL): LP or position location, or lock terms, cannot be read |
| T7 | Top-10 concentration (Solana; EVM via the EVM skill) | Sum of the top 10 token accounts by owner, excluding the pool, burn addresses, and the bonding-curve program account. Explorer holder data and token-account RPC reads; consolidate accounts by owner and mark incomplete holder coverage UNKNOWN | Over about 30% of circulating supply |
| T8 | Single-wallet risk (Solana; EVM via the EVM skill) | Largest externally controlled circulating holder, after the same exclusions as T7 (pool, burn addresses, bonding-curve or protocol custody that cannot sell), and what its exit would do to price given T5 | One externally controlled wallet able to move price more than about 50% |
| T9 | Bundled and sniper supply (Solana; EVM via the EVM skill) | Wallets that bought in the launch slot or the first few slots, funded from a common source, still holding | Large unsold early supply in linked wallets |
| T10 | Wash volume | Compare 24h volume with unique traders and with liquidity. Repeated round-trips between the same wallets | Volume dominated by a handful of wallets or by the dev's own wallets |
| T11 | Dev identity and history | Deployer or creator wallet resolved to a FOMO account. Prior launches and their outcomes. Dev's `pnl` | Serial launcher with dead tokens, or dev wallet already selling |
| T12 | Thesis wall | `GET /v2/thesis/token/{addr}`. Share of theses with `authorIsDev`, share with `closedAt` set, median `holdingsUsd` | Mostly dev posts, or posters who already exited |
| T13 | Holder and shill overlap | Cross top holders with thesis authors and their resolved wallets | Top holders are the loudest posters and are net sellers since posting |
| T14 | Cluster buys | Buys of the token by three or more accounts within about ten minutes, especially accounts that follow each other | Coordinated entry with no organic buyers after |

Grading:

- The same grading applies whether a row was measured here or mapped from
  the EVM skill's ratings. An observed `high` or `critical` rating on any
  mapped surface is a FAIL on its row, whatever the companion surfaces say;
  `unknown` never masks an observed failure. T15 (unmapped EVM surfaces the
  token depends on) grades as described above the table.
- T3, T4, and T6 are critical. A FAIL on any of them caps the verdict at
  AVOID. An UNKNOWN on any of them caps the verdict at CAUTION: a token whose
  sell path or LP status could not be checked never reads as CLEAN.
- Any FAIL on a non-critical check, or two or more UNKNOWNs in total, caps
  the verdict at CAUTION. There is no outcome between CLEAN and CAUTION.
- CLEAN requires no FAIL, no UNKNOWN on T3, T4, or T6, and at most one
  UNKNOWN elsewhere. CLEAN is still not a prediction that price goes up.

## Trader checklist

Use before copying or following a FOMO account.

| # | Check | How to measure | FAIL when |
| --- | --- | --- | --- |
| U1 | Identity resolved | Canonical handle, stable `id`, Solana and EVM wallets, X link | No verified wallet: the trade history cannot be checked |
| U2 | Track record measured | `pnl` windows give `netUsd` (cash flow), `returnPct`, `volumeUsd`, `trades`, `rank`. Quote them as cash flow. All-time PnL estimate: all-time `netUsd` plus the current USD value of FOMO positions still held (from explorer or read-only RPC balances on both wallets, priced separately), corrected for external transfers as portfolio cash flows: subtract the USD value at transfer time of inventory that arrived by transfer rather than a FOMO buy (this also neutralises its later sale proceeds, which `netUsd` would otherwise count as pure profit), and add the USD value at transfer time of purchased inventory that left by transfer rather than a FOMO sell. If the transfer history cannot be read or priced, the estimate is UNKNOWN. Period (30d) PnL: mark-to-market over the window, which needs a priced opening snapshot of the FOMO positions held at the window start, the priced ending snapshot, and the cash flows and fees in between (explorer/RPC transaction history plus historical prices, or DuneSQL for long histories); trades alone cannot value inventory that entered the window already held. Thesis items cover only tokens the trader chose to post about and carry no window attribution, so they cannot stand in for this; without the opening snapshot or the trade history the 30d part is UNKNOWN. Both estimates deduct network fees (EVM gas, Solana base and priority fees) summed from the receipts or signatures of the trades in scope; if fees cannot be summed, say the figure is before fees and treat a result within the plausible fee total of zero as UNKNOWN | Estimated all-time PnL negative, or 30d PnL from trade history negative. Marketing wins while the numbers are negative is an additional red flag for the report, not a condition for the FAIL |
| U3 | Concentration of wins | Per-token realized and unrealized PnL from the thesis items (`realizedPnlUsd`, `unrealizedPnlUsd`) and from explorer/RPC transaction history on both wallets | One or two positions explain almost all of the estimated PnL |
| U4 | Post-then-sell, or post-after-exit | For each thesis: compare `closedAt` with `fomoCreatedAt`, and read the author's on-chain sells on that token after `fomoCreatedAt` | `closedAt` earlier than `fomoCreatedAt` (the position was closed before the bullish post), or sells within hours of the post while the post stays up |
| U5 | Skin in the game | `holdingsUsd` and `authorTradeUsd` on theses versus the size of the account | Loud posts with tiny positions |
| U6 | Dev conflicts | Any thesis with `authorIsDev`; tokens launched by the account and their outcomes | Promotes own launches without disclosure, or launches that died |
| U7 | Wallet hygiene | Funding source, age, other activity, labels via `arkham` | Fresh wallet, funded from a wallet tied to rugs or known bad actors |
| U8 | Cluster membership | Same tokens bought within minutes by accounts that follow each other or share funding | Trades look coordinated |
| U9 | Copyability | Trade sizes relative to pool liquidity, chains used, holding time | Positions too large or too fast for a follower to fill at the same price |

Grading:

- FAIL on U4 or U6 caps the verdict at AVOID. UNKNOWN on U2 or U4 caps the
  verdict at CAUTION.
- FAIL on U1 means UNVERIFIED, unless an AVOID condition is already
  established from evidence that does not need the wallet (for example
  theses with `authorIsDev` and no disclosure). AVOID overrides UNVERIFIED;
  UNVERIFIED is used only when no stronger conclusion is supported. State
  the missing wallet in the report either way.
- Any other FAIL (including U9, since an uncopyable trader is not a clean
  copy target), or two or more UNKNOWNs in total, caps the verdict at CAUTION.
- CLEAN requires U1 through U9 all PASS, or all PASS with at most one
  UNKNOWN outside U2 and U4. CLEAN describes the evidence, not future
  performance.

## Red-flag patterns from FOMO's own docs and community

- Bonding-curve launches are prone to bots buying a large early share cheaply
  and dumping (fomo.family learning docs).
- "Anyone can launch a coin, including bad actors whose aim is to rug"
  (FOMO risk warning, reported).
- Honeypot waves on Robinhood Chain punished traders who confused sniping
  speed with due diligence (trustswap.com, reported).
- Leaderboard names are not identities. A profile can be renamed; the stable
  user `id` and the verified wallets are what persist.
