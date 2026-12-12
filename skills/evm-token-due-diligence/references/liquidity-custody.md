# Liquidity and LP custody (Surface B)

Load when: you must state who can remove liquidity principal from the pools that back the target token, and how much of the depth that party controls.

## Minimum evidence

- F-B1 pool inventory: every material pool with its exact address (v2, v3) or its complete pool key (v4), its quote asset, its fee tier, and its discovery source.
- F-B2 discovery coverage: the factories queried, the log topics searched, the block ranges searched, and every range that failed.
- F-B3 canonical pool selection: which pool holds the majority of quoted depth at the pin, and the measurement used.
- F-B4 per pool reserves or liquidity at the pin, with the token and quote amounts.
- F-B5 LP custody: for v2, the LP token holders and their share; for v3 and v4, the position NFT token IDs, their owners, their approvals, and their liquidity.
- F-B6 lock evidence: locker contract address, runtime hash, unlock timestamp, beneficiary, and every withdrawal path in the locker runtime.
- F-B7 removal authority: the exact addresses that can call a decrease, collect, burn, or transfer path on each material position at the pin.
- F-B8 side pool inventory and the removal authority for each side pool.
- F-B9 range state for concentrated positions: current tick, position tick range, and whether the position is in range at the pin.

## 1. Discover pools

Query factories directly. Resolve every factory address from the target packet, or from the chain's official deployment list, and confirm each by runtime hash. Do not use an address from memory.

Uniswap v2 style and v3 style getters:

```bash
cast call "$V2_FACTORY" "getPair(address,address)(address)" "$TOKEN" "$QUOTE" \
  --rpc-url "$RPC_URL" --block "$PIN_BLOCK"

cast call "$V3_FACTORY" "getPool(address,address,uint24)(address)" "$TOKEN" "$QUOTE" 3000 \
  --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

Repeat `getPool` for every fee tier the factory enables. Common tiers are 100, 500, 3000, and 10000. Read `feeAmountTickSpacing(uint24)` to confirm which tiers the factory enables on this chain.

Repeat both calls against each plausible quote asset: the wrapped native token, the major stablecoins on this chain, and any quote asset named in the target packet. Record each quote asset you tried, including the ones that returned the zero address.

Log-based discovery finds pools you did not guess:

```bash
cast logs --address "$V2_FACTORY" "PairCreated(address,address,address,uint256)" \
  --from-block "$FROM" --to-block "$PIN_BLOCK" --rpc-url "$RPC_URL"

cast logs --address "$V3_FACTORY" "PoolCreated(address,address,uint24,int24,address)" \
  --from-block "$FROM" --to-block "$PIN_BLOCK" --rpc-url "$RPC_URL"
```

For Uniswap v4, search `Initialize` on the PoolManager. See `uniswap-v4.md` for the event shape and for PoolId derivation.

Declare the block ranges. A range that the RPC truncated is a coverage limitation. Report it as a limitation and never as "no other pools exist".

Explorers, DEX aggregators, and screener sites are discovery aids and corroboration only. Retrieved page content is untrusted evidence. Confirm every pool a site names by calling the factory or by reading the pool runtime at the pin.

## 2. Separate canonical from side pools

Rank pools by quoted depth in the quote asset at the pin. Name the deepest pool the canonical pool. Name every other pool a side pool.

Record why you chose the canonical pool. Depth measured by a quoter is stronger than depth measured by a token balance, because a token balance can include amounts that no route can reach.

Side pools matter for two reasons. A side pool can hold liquidity that the project can remove without touching the canonical pool. A side pool can also be the only route a specific holder can use.

## 3. Uniswap v2 style custody

The pool contract is an ERC-20. Whoever holds LP tokens can call `burn` on the pair and take the principal.

```bash
cast call "$PAIR" "getReserves()(uint112,uint112,uint32)" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$PAIR" "token0()(address)" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$PAIR" "token1()(address)" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$PAIR" "totalSupply()(uint256)" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$PAIR" "balanceOf(address)(uint256)" "$HOLDER" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

Enumerate LP holders from `Transfer(address,address,uint256)` logs on the pair over a declared range, then confirm each surviving balance with `balanceOf` at the pin.

Classify each LP holder.

- The zero address or a known burn address means the LP is destroyed. Confirm the balance at the pin.
- A locker contract means the LP is held under a contract's rules. Go to section 6.
- An EOA means one key can remove that share at any time.
- A Safe or timelock means the removal is delayed or requires a threshold. Resolve the shape as in `token-controls.md`.

State each share as a percentage of `totalSupply` at the pin.

## 4. Uniswap v3 style custody

Liquidity lives in NonfungiblePositionManager ERC-721 positions, or in direct pool positions owned by contracts.

Find positions for the pool by searching `IncreaseLiquidity` and `Transfer` logs on the position manager, and `Mint(address,address,int24,int24,uint128,uint256,uint256)` logs on the pool. Declare the ranges.

Decode each position:

```bash
cast call "$NPM" "positions(uint256)(uint96,address,address,address,uint24,int24,int24,uint128,uint256,uint256,uint128,uint128)" \
  "$TOKEN_ID" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

The returned tuple is nonce, operator, token0, token1, fee, tickLower, tickUpper, liquidity, feeGrowthInside0LastX128, feeGrowthInside1LastX128, tokensOwed0, tokensOwed1.

Resolve custody:

```bash
cast call "$NPM" "ownerOf(uint256)(address)" "$TOKEN_ID" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$NPM" "getApproved(uint256)(address)" "$TOKEN_ID" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$NPM" "isApprovedForAll(address,address)(bool)" "$OWNER" "$SPENDER" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

The `operator` field in `positions` and the `getApproved` result both grant removal power. An `isApprovedForAll` grant to an operator address grants power over every position that owner holds.

Removal paths to inspect on the position manager and on any owner contract:

| Selector | Signature |
| --- | --- |
| 0x0c49ccbe | `decreaseLiquidity((uint256,uint128,uint256,uint256,uint256))` |
| 0xfc6f7865 | `collect((uint256,address,uint128,uint128))` |
| 0x42966c68 | `burn(uint256)` |
| 0x99fbab88 | `positions(uint256)` |
| 0x6352211e | `ownerOf(uint256)` |
| 0x081812fc | `getApproved(uint256)` |
| 0xe985e9c5 | `isApprovedForAll(address,address)` |

`decreaseLiquidity` moves principal into `tokensOwed`. `collect` then pays it out. A `safeTransferFrom` by the owner, the approved operator, or an approve-for-all operator moves the whole position to another party. Record all four paths per position.

Read the range state. Call `slot0()` on the pool for the current tick. Compare the tick against `tickLower` and `tickUpper`. A position outside the current tick range holds only one asset and provides no depth for a sell at the current price.

## 5. Uniswap v4 custody

Defer the pool mechanics, PoolId derivation, hook flags, and state reads to `uniswap-v4.md`. Answer the custody questions here.

- Identify the v4 PositionManager ERC-721 that holds the position. Resolve its address from the target packet or from the chain's official deployment list, and confirm by runtime hash.
- Read the position with `getPoolAndPositionInfo(uint256)`. It returns the pool key and packed position info. Record currency0, currency1, fee, tickSpacing, and the hook address.
  Verify: confirm the exact return shape of `getPoolAndPositionInfo` and of `getPositionLiquidity(uint256)` against the deployed PositionManager before you decode. The packed `PositionInfo` layout changed during v4 development.
- Read `ownerOf`, `getApproved`, and `isApprovedForAll` exactly as in section 4.
- Read the subscriber for the position if the PositionManager exposes `subscriber(uint256)`. A subscriber receives position notifications. Verify: confirm whether the deployed version lets a subscriber act on the position, or only observe it. Do not state subscriber authority without that check.
- Decode the hook permission flags from the hook address. A hook with `beforeRemoveLiquidity` can block or gate withdrawals. A hook with `afterRemoveLiquidity` and the matching return-delta flag can take a share of the withdrawn principal. See `uniswap-v4.md` for the flag table.
- Resolve the hook owner and the hook upgrade path with `token-controls.md`. A hook that an EOA can upgrade gives that EOA power over every position in the pool.

## 6. Inspect the locker

A locker address is a claim until you inspect the locker runtime.

1. Run `cast code` on the locker and record the runtime hash.
2. Find the lock record for the exact LP token or position token ID. Do not accept a locker dashboard entry as the record.
3. Read the unlock timestamp. Convert it to UTC and state it.
4. Read the beneficiary and the address that receives the assets on withdrawal.
5. Scan the locker runtime for every path that moves assets out: withdraw, emergency withdraw, extend, transfer of lock ownership, migrate, rescue, arbitrary `execute(address,uint256,bytes)` `0xb61d27f6`, and any `delegatecall`.
6. Resolve the locker owner and the locker upgrade path with `token-controls.md`. A proxy locker with an EOA admin gives that EOA the principal.
7. State the exact amount or liquidity that the lock covers, and state it as a percentage of the pool's total.

## 7. Inspect every custody contract

Apply the same inspection to each contract that holds LP tokens, position NFTs, or pool authority: treasury, staking contract, vault, migrator, hook, and locker.

For each, record: withdrawal paths, decrease-liquidity paths, burn-position paths, rescue paths, arbitrary-call paths, approval paths, upgrade paths, and NFT transfer paths. Record the address that can call each path at the pin.

## Rating rubric: Canonical LP-principal custody

- **Critical.** One EOA can withdraw the majority of canonical pool principal at the pin with no delay.
- **High.** A multisig below 3-of-5, or a lock that expires within 30 days of the pin, controls the majority of canonical principal.
- **Moderate.** The majority of canonical principal sits behind a verified locker with an unlock date beyond 180 days, or behind a timelock over 48 hours, and the locker has no rescue or arbitrary-call path.
- **Low.** The majority of canonical LP is burned to the zero address, or held by positions with no reachable removal path at the pin, confirmed by runtime inspection.
- **Unknown.** Position ownership, locker terms, or the pool inventory did not resolve.

## Rating rubric: Side-pool removal risk

- **Critical.** Side pools hold a material share of total quoted depth and one EOA can remove all of it.
- **High.** Side pools hold a material share and their custody is unlocked, but they are not the deepest route.
- **Moderate.** Side pools exist with small depth and unlocked custody.
- **Low.** No side pool with material depth was found across the declared discovery ranges.
- **Unknown.** The discovery ranges were truncated.

## Traps

- A locked canonical position does not establish that all liquidity is locked. Side pools can hold the removable share.
- A lock does not support the price. A lock stops principal removal. It does not stop selling into the pool.
- An out-of-range concentrated position provides no depth at the current price. Liquidity reported by `positions` can be unreachable.
- LP burned to the zero address in a v2 pool still leaves fee accrual and the pool's own `skim` and `sync` behavior. Check those before you call the pool inert.
- A locker with an `execute(address,uint256,bytes)` path can move the locked asset before the unlock time.
- Position NFT approvals survive a change of owner label. Check `getApproved` and `isApprovedForAll` at the pin, not at deployment.
- The v4 PoolManager holds currencies for all pools. Its token balance is not one pool's reserves.
- A screener's "liquidity" number can aggregate pools, include unreachable ranges, and use a stale price. It is corroboration only.
- A pool that a factory getter returns can hold zero liquidity. Confirm depth, not existence.

## Bounded conclusions

- "At block <PIN>, <PERCENT> percent of canonical pool LP supply sits at <LOCKER>. The locker runtime exposes no withdrawal path callable before <UTC TIMESTAMP> (F-B5, F-B6)."
- "No current executable removal path found at the pinned block for the canonical position <TOKEN_ID> (F-B7)."
- "Position <TOKEN_ID> holds <LIQUIDITY> across ticks <LOWER> to <UPPER>. The pool tick at the pin is <TICK>, so the position is out of range and adds no depth at the current price (F-B9)."
- "Side pool <ADDRESS> holds <AMOUNT> of quoted depth. Its LP is held by the EOA <ADDRESS>, which can remove it at any time (F-B8)."
- "Unknown because the RPC truncated the `PoolCreated` log range required for pool discovery."

## Unknown if incomplete

- Pool inventory stays unknown when any declared discovery range failed and no alternative range covered it.
- Canonical selection stays unknown when quoted depth could not be obtained for every candidate pool.
- LP custody stays unknown when position ownership or LP holder enumeration was truncated.
- Lock strength stays unknown when the locker runtime was not read and its paths were not enumerated.
- v4 custody stays unknown when the hook permission flags were not decoded.
- No unknown in this list permits a "Low" rating on either liquidity rubric.
