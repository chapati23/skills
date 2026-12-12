# Behavioral examples

Load when: calibrating a conclusion against a hard case. Every example is
synthetic. None describes a live token. Each shows the evidence that was
gathered, the trap, and the bounded conclusion the skill must produce.

## 1. Locked canonical liquidity with removable side liquidity

Evidence: the v3 position for TOKEN/WETH 1% is owned by a locker whose owner
is a 2-of-3 Safe; `unlockTime` is 400 days after the pin; the locker runtime
has no upgrade or arbitrary-call selector. A second v2 pair TOKEN/USDC holds
12% of the token's pooled inventory; its LP tokens sit in an EOA that funded
the deployer.

Trap: reporting "liquidity locked" from the canonical position alone.

Conclusion: "Canonical LP-principal custody: low at the pinned block; the
position cannot be withdrawn before T by any single key. Side-pool removal
risk: high; the TOKEN/USDC v2 LP tokens (12% of pooled inventory) are held by
an EOA with no lock, removable in one transaction." Ratings stay separate.
The discovery claim records the factories and block ranges searched.

## 2. Fixed supply with severe holder-sized exit degradation

Evidence: total supply is fixed, no mint selector, no owner. A historical
sell of 0.1% of supply executed at block N with the expected quote delta.
Pinned quotes: 0.01% of supply returns 99.4% of spot; the fifth-largest
holder's balance (3.2% of supply) returns 58% of spot; the top holder's
balance reverts in the quoter for exceeding available liquidity.

Trap: rating sellability favorable because the token is immutable and one
small sell executed.

Conclusion: "Token controls: low. Sellability and exit depth: high. Sellable
at the tested small size under the quoted state; a holder-sized exit at 3.2%
of supply degrades 42% versus spot and a top-holder exit is not quotable at
the pin." The degradation table is included with route, quote asset, and
fees. Quotes are not realized exits, and the report says so.

## 3. Upgradeable reward layer surrounding an immutable token

Evidence: the token has no owner and no proxy. Holders are told that fees
accrue to a "rewards vault". The vault is an EIP-1967 proxy; the admin is an
EOA; the implementation has `rescueTokens(address,uint256)` and
`setDistributor(address)`. The vault holds 14% of supply.

Trap: "renounced token" presented as the system's control status.

Conclusion: "Token controls: low. Admin, treasury, and reward custody:
critical; a single EOA can replace the vault implementation and withdraw the
14% of supply it holds at the pinned block. Reward accounting and liveness:
unknown until the distribution rules are decoded from the current
implementation." The verdict states that the immutable token does not bound
what the administrator of the reward layer can take.

## 4. Launch wallets selling and rebuying for new recipients

Evidence: cohort definition: the eight addresses that received CurveBuy
tokens in the first 30 blocks after launch, from the factory's launch tx
onward, per the curve's decoded events. Six of them sold on the curve within
two hours (CurveSell receipts with quote-asset deltas). In the same window,
CurveBuy events show `buyer` equal to one of the sellers and `recipient`
equal to twelve previously unseen addresses.

Trap: calling this "the team cashed out" or "insiders redistributed".

Conclusion: "Historical launch integrity: high risk. Six of eight
early-cohort addresses sold 71% of their allocation on the curve (receipts
listed). The same senders bought for twelve new recipients; this is
market-mediated redistribution. Shared sender does not establish common
control of the recipients. Proceeds are not called profit: cost basis, fees,
and the snipe tax charged to recipients are itemized, and retained inventory
at the pin is 9% of the cohort's initial allocation."

## 5. A vault holding synthetic claims without a proven underlying exit

Evidence: the "backing vault" holds 2.1M units of a receipt token issued by a
third-party protocol. That protocol's `redeem` function is gated by a
`whitelist` mapping; the vault address is not whitelisted at the pin; the
vault's own `withdraw` is callable only by a timelocked multisig. No
historical redemption from the vault exists in the logs searched.

Trap: reporting the vault's balance as backing at face value.

Conclusion: "Utility and redemption rights: high risk. The vault holds
synthetic claims, not the underlying asset. No executable redemption path
exists for the vault at the pinned block because the issuer's whitelist
excludes it. External dependencies: high; the issuer's whitelist owner can
change this state. Unknown: whether an off-chain agreement exists; nothing
onchain enforces one."

## 6. An RPC failure that must remain a coverage limitation

Evidence: the only available RPC for the chain returns "missing trie node"
for every read before block N minus 100k. The launch happened before that.
Current-state reads at the pin succeed.

Trap: writing "no evidence of launch manipulation" or letting the launch
check pass by default.

Conclusion: "Historical launch integrity: unknown because historical state
was unavailable (pruned node; blocks before N minus 100k unreadable). Checks
C-E1 to C-E4 are marked unknown with the limitation attached. Current
ratings for controls, custody, and sellability stand on the pinned state."
The report lists the limitation and names the archive access that would
close it.

## 7. Focused question: did the vault balance come from LP fees?

Evidence: the vault's WETH balance at the pin is 41.2. Inflows over the
searched range: 25.0 WETH from twelve `Collect` receipts on the canonical v3
position, forwarded by the fee router in the same transactions; 16.2 WETH in
three transfers from an address with no fee-collection history.

Conclusion: "Partially. 25.0 of 41.2 WETH (61%) reconciles to receipt-level
fee collections; 16.2 WETH (39%) arrived from an unlabeled funder and is not
LP-fee origin under the searched range. Unexplained delta: 0." The answer
stops here; no full audit is started.
