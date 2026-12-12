# Uniswap v4 pools and hooks

Load when: the target token trades in a Uniswap v4 pool, or a hook address appears in the target packet.

## Minimum evidence

- F-V1 complete pool key: currency0, currency1, fee, tickSpacing, hooks. Record all five in the target packet.
- F-V2 derived PoolId, and the derivation command that produced it.
- F-V3 pool existence at the pin, proven by a non-zero `sqrtPriceX96` from `getSlot0` or from `extsload`.
- F-V4 pool state at the pin: sqrtPriceX96, tick, protocolFee, lpFee, and active liquidity.
- F-V5 hook address and its decoded permission flags.
- F-V6 hook custody: hook owner, hook upgrade path, and any hook parameter an administrator can change.
- F-V7 fee destination: which contract actually receives swap value, the pool LPs or the hook.
- F-V8 quoted output at the tested sizes, with the quoter address and the pin.

## 1. Build the pool key

A v4 pool has no address. It is identified by a key.

```
PoolKey {
  address currency0;   // lower address
  address currency1;   // higher address
  uint24  fee;
  int24   tickSpacing;
  address hooks;
}
```

Rules:

1. `currency0` is strictly less than `currency1` when compared as 20-byte addresses.
2. Native ETH is `address(0)`. Because `address(0)` is the lowest possible address, native ETH is always `currency0`.
3. `fee` is in hundredths of a basis point. 3000 means 0.30 percent.
4. `fee` equal to `0x800000` is the dynamic fee flag. The applied fee is then the pool's stored `lpFee` (read it with `getSlot0`), which the hook changes through `updateDynamicLPFee`; a hook that also has `beforeSwap` can override it per swap. The pool-key value tells you nothing about the cost of a swap. Read the stored fee, inspect how and when the hook calls the update function, and quote the pool.
5. `hooks` is `address(0)` when the pool has no hook.

Record all five fields in the target packet. A pool key with one wrong field describes a different pool.

## 2. Derive the PoolId

`PoolId = keccak256(abi.encode(poolKey))`. `PoolKey` is a static struct, so `abi.encode` produces exactly five 32-byte words, or 160 bytes.

```bash
cast keccak "$(cast abi-encode 'f(address,address,uint24,int24,address)' \
  "$CURRENCY0" "$CURRENCY1" "$FEE" "$TICK_SPACING" "$HOOKS")"
```

Confirm the intermediate encoding is 160 bytes before you hash it. A shorter or longer encoding means a wrong argument type.

The skill bundles a helper with the same result:

```bash
python3 <skill-root>/scripts/v4_pool_id.py \
  --currency0 0x0000000000000000000000000000000000000000 \
  --currency1 0x... \
  --fee 3000 \
  --tick-spacing 60 \
  --hooks 0x...
```

Use the helper and the `cast` pipeline, then compare the two results. A mismatch means an ordering or type error. Do not proceed on a PoolId you derived only once.

## 3. Read pool state

Two paths exist. Use the periphery reader when it is deployed on the chain. Use raw `extsload` when it is not, or when you want a proven-fact storage read.

### StateView

Resolve the StateView address from the target packet, or from the chain's official deployment list, and confirm it by runtime hash.

```bash
cast call "$STATE_VIEW" "getSlot0(bytes32)(uint160,int24,uint24,uint24)" "$POOL_ID" \
  --rpc-url "$RPC_URL" --block "$PIN_BLOCK"

cast call "$STATE_VIEW" "getLiquidity(bytes32)(uint128)" "$POOL_ID" \
  --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

`getSlot0` returns sqrtPriceX96, tick, protocolFee, lpFee. A `sqrtPriceX96` of zero means the pool is not initialized at the pin. Treat that as a finding, not as an error.

`getPositionInfo` returns the liquidity and fee growth for one position. The position key is derived from the owner, tickLower, tickUpper, and salt.
Verify: confirm the exact `getPositionInfo` overload set and the position key preimage against the deployed StateView before you decode. The preimage is `keccak256(abi.encodePacked(owner, tickLower, tickUpper, salt))` in the reference implementation.

### Raw extsload on PoolManager

The PoolManager exposes `extsload(bytes32)(bytes32)`, `extsload(bytes32,uint256)(bytes32[])`, and `extsload(bytes32[])(bytes32[])`.

The per-pool state root slot is `keccak256(abi.encode(poolId, POOLS_SLOT))`.

```bash
STATE_SLOT=$(cast keccak "$(cast abi-encode 'f(bytes32,uint256)' "$POOL_ID" 6)")
cast call "$POOL_MANAGER" "extsload(bytes32)(bytes32)" "$STATE_SLOT" \
  --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

Verify: `POOLS_SLOT` is 6 in the reference `StateLibrary`. Confirm the value against the deployed PoolManager runtime before you rely on a raw read. If the derived slot0 disagrees with StateView, the slot constant is wrong.

Offsets from the state root slot, in the reference layout:

| Offset | Contents |
| --- | --- |
| +0 | slot0, packed |
| +1 | feeGrowthGlobal0X128 |
| +2 | feeGrowthGlobal1X128 |
| +3 | liquidity |
| +4 | ticks mapping root |
| +5 | tickBitmap mapping root |
| +6 | positions mapping root |

The packed slot0 word, from the least significant bit upward:

| Bits | Field |
| --- | --- |
| 0 to 159 | sqrtPriceX96, uint160 |
| 160 to 183 | tick, int24 |
| 184 to 207 | protocolFee, uint24 |
| 208 to 231 | lpFee, uint24 |
| 232 to 255 | unused |

Decode `tick` as a signed 24-bit value. A raw value at or above `0x800000` is negative.

## 4. Never read the singleton balance as pool reserves

The PoolManager is a singleton. It holds the currency balances for every v4 pool on the chain, plus flash accounting deltas. `balanceOf(PoolManager)` for the target token is the sum across all pools and is not the target pool's depth.

Derive depth one of two ways.

1. From state. Use active `liquidity` at the current tick, then walk the tick bitmap and per-tick `liquidityNet` to build a depth curve.
2. From a quoter. Ask the v4 Quoter for the output at each tested size. This includes hook effects. See section 7.

Prefer the quoter for holder-facing conclusions, because a hook can change the realized output.

## 5. Decode hook permissions

A v4 hook declares its callbacks in the low bits of its own address. The deployer mines an address whose low bits match the hook's permissions.

| Bit | Mask | Permission | Holder risk |
| --- | --- | --- | --- |
| 13 | 0x2000 | beforeInitialize | Controls pool creation parameters. |
| 12 | 0x1000 | afterInitialize | Sets pool state at creation. |
| 11 | 0x0800 | beforeAddLiquidity | Can block deposits, including yours. |
| 10 | 0x0400 | afterAddLiquidity | Runs code after a deposit. |
| 9 | 0x0200 | beforeRemoveLiquidity | Can block or gate withdrawals of principal. |
| 8 | 0x0100 | afterRemoveLiquidity | Runs code after a withdrawal. |
| 7 | 0x0080 | beforeSwap | Can block a sell, or a specific seller. |
| 6 | 0x0040 | afterSwap | Runs code after a swap; a revert here also blocks the sell. |
| 5 | 0x0020 | beforeDonate | Gates donations. |
| 4 | 0x0010 | afterDonate | Runs code after a donation. |
| 3 | 0x0008 | beforeSwapReturnDelta | Can change swap amounts and take value. |
| 2 | 0x0004 | afterSwapReturnDelta | Can take a share of swap output. |
| 1 | 0x0002 | afterAddLiquidityReturnDelta | Can take a share of a deposit. |
| 0 | 0x0001 | afterRemoveLiquidityReturnDelta | Can take a share of withdrawn principal. |

Mask the hook address with `0x3FFF` and read the set bits.

```bash
python3 -c "print(hex(int('$HOOKS',16) & 0x3fff))"
```

Interpretation rules:

- A flag that is set proves the PoolManager will call that callback. It does not prove what the callback does.
- A flag that is clear proves the PoolManager will not call that callback. This is a real negative and is worth stating.
- Either `beforeSwap` or `afterSwap` set permits sell blocking: a revert in either callback reverts the whole swap. Inspect both callbacks for reverts and access-dependent branches, and confirm actual behavior by simulation on a local fork. See `local-fork.md`.
- A return-delta flag moves value on a path only when its matching callback flag is also set (beforeSwapReturnDelta needs beforeSwap, afterSwapReturnDelta needs afterSwap, and the liquidity return-delta flags need the corresponding after-liquidity callback); the PoolManager never invokes a callback whose flag is clear, so an orphan return-delta bit grants nothing. When both bits are set, read the hook code or measure the loss by simulation.
- `hooks == address(0)` means no hook. All fourteen flags are clear.

## 6. Resolve hook authority

Treat the hook as a privileged contract in the system. Apply `token-controls.md` to it.

- Read `cast code` on the hook and record the runtime hash.
- Check the EIP-1967 slots on the hook. A hook behind an upgradeable proxy can change every rule in the pool.
- Read `owner()`, `pendingOwner()`, and role membership on the hook.
- Find every setter the hook exposes: fee rates, allow lists, block lists, recipients, and pause switches.
- Record the address that receives hook fees.

A hook cannot change its own permission flags, because the flags are its address. A hook can change what its permitted callbacks do, if it is upgradeable or parameterized.

## 7. Quote a v4 pool

Resolve the v4 Quoter from the target packet or the chain's official deployment list, and confirm it by runtime hash.

```bash
cast call "$V4_QUOTER" \
  "quoteExactInputSingle(((address,address,uint24,int24,address),bool,uint128,bytes))(uint256,uint256)" \
  "(($CURRENCY0,$CURRENCY1,$FEE,$TICK_SPACING,$HOOKS),$ZERO_FOR_ONE,$EXACT_AMOUNT,0x)" \
  --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

Notes:

- `zeroForOne` is true when you sell currency0 for currency1. Set it from the currency ordering, not from the token name.
- `hookData` is the bytes the hook receives. An empty `0x` is the neutral case. A hook can behave differently with different `hookData`, so state that your quote used empty hook data.
- The v4 Quoter uses revert-based accounting internally. It unlocks the PoolManager, performs the swap, and reverts with the result, which the quoter catches. The function is therefore not `view`. Call it with `eth_call` and never in a transaction.
- A revert that reaches you is a result. Record the revert reason. A revert from a hook is evidence that the hook can block the swap at that size.
- The quote reflects pool fees and hook deltas. It does not reflect a transfer tax charged by the token contract. See `sellability.md`.

## 8. Events

Search these on the PoolManager over declared ranges. `id` is indexed.

- `Initialize(bytes32 indexed id, address indexed currency0, address indexed currency1, uint24 fee, int24 tickSpacing, address hooks, uint160 sqrtPriceX96, int24 tick)`
- `ModifyLiquidity(bytes32 indexed id, address indexed sender, int24 tickLower, int24 tickUpper, int256 liquidityDelta, bytes32 salt)`
- `Swap(bytes32 indexed id, address indexed sender, int128 amount0, int128 amount1, uint160 sqrtPriceX96, uint128 liquidity, int24 tick, uint24 fee)`

Use `Initialize` for pool discovery when you do not know the fee tier or the tick spacing. Filter by the currency topics, then read the fee, tickSpacing, and hooks from the data. This recovers the complete pool key from a chain read.

Verify: the ABI types for `Currency` and `IHooks` are `address` and for `PoolId` is `bytes32`. Confirm the exact event signature hash against the deployed PoolManager before you filter on a topic0 you computed yourself.

The `fee` field in a `Swap` event is the fee actually applied to that swap. On a dynamic fee pool this is the number that matters, not the pool key fee.

## Traps

- A pool key fee of 0 is a real pattern, and it does not by itself mean the hook takes a fee. The hook may lack the return-delta permissions, may implement unrelated callbacks, or the pool may be fee-free. Inspect the hook permissions and code, the `Swap` events, or measured deltas on a fork; state a hook fee and its recipient only when one of those establishes it.
- Sorting the currencies by symbol instead of by address produces a wrong PoolId and a pool that does not exist.
- Using wrapped native instead of `address(0)` produces a different, valid pool. Both can exist. Check both.
- The PoolManager token balance is not pool depth.
- Active `liquidity` is the liquidity at the current tick only. Depth at a larger size depends on the tick bitmap.
- A hook address with no flags set in the low bits still receives no callbacks, but the same contract can hold authority elsewhere, for example as a pool operator or a position owner.
- Two pools can share the same currencies and fee but differ in tick spacing or hook. They are different pools with different depth.
- A quoter result at one block does not survive a hook parameter change.
- `sqrtPriceX96` is a price, not a depth. A high price with no liquidity is not a market.

## Bounded conclusions

- "PoolId <ID> derives from currency0 <A>, currency1 <B>, fee <F>, tickSpacing <T>, hooks <H>. Two independent derivations agree (F-V1, F-V2)."
- "At block <PIN>, `getSlot0` returns sqrtPriceX96 <X> and tick <T>, and `getLiquidity` returns <L>. The pool is initialized and holds active liquidity (F-V3, F-V4)."
- "The hook <ADDRESS> has beforeSwap and beforeSwapReturnDelta set. The hook can block a swap and can take value from a swap. Behavior at the pin was measured by simulation and is counterfactual (F-V5)."
- "The pool key fee is 0. The `Swap` events at the pin report an applied fee of <F>, collected by <ADDRESS> (F-V7)."
- "No hook is attached. All fourteen hook permission bits are clear at the pinned hook address `address(0)` (F-V5)."
- "Unknown because the deployed StateView address could not be confirmed by runtime hash on this chain."

## Unknown if incomplete

- The pool identity stays unknown when the two PoolId derivations disagree.
- Pool state stays unknown when neither StateView nor a confirmed `extsload` slot constant produced a reading.
- Hook behavior stays unknown when the flags are set and neither the hook source nor a fork simulation resolved what the callbacks do.
- Fee destination stays unknown when the pool uses a dynamic fee and no `Swap` event in the searched range reported an applied fee.
- Depth stays unknown when the quoter is unavailable and the tick bitmap was not walked.
- A v4 pool with an unknown hook never receives a "Low" rating on any surface.
