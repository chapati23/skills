# Surface D: Supply and concentration

Load when: the decision question depends on supply accounting, holder concentration, or how much float can reach the market.

## Minimum evidence

Produce these evidence rows before you rate Surface D. Bind every current-state row to the pin.

- `F-D1` Accounting model of the token: standard ERC-20, rebasing, fee-on-transfer, reflection, or mixed. Evidence type: runtime.
- `F-D2` `totalSupply()` and `decimals()` at the pin. Evidence type: rpc-call.
- `F-D3` Replay coverage: first block, pin block, chunk size, log count, retry list, gap list. Evidence type: decoded-log. This row is a discovery claim. Record the search universe.
- `F-D4` Replay-versus-state check for a named sample of addresses. Evidence type: decoded-log plus rpc-call.
- `F-D5` Holder snapshot table at the pin, with the class of each listed balance. Evidence type: rpc-call, or explorer or dashboard for discovery plus rpc-call for confirmation.
- `F-D6` Concentration figures with the denominator and the exclusion list stated in the proposition text.
- `F-D7` Every balance-changing path that does not emit a standard `Transfer` event. Evidence type: runtime, storage, or trace.
- `F-D8` Rating "Current concentration". Rate "Historical launch integrity" in `launch-integrity.md`, not here.

## 1. Classify the accounting model first

Read the runtime and the verified source before you count anything. The model decides which identity you can use.

```bash
cast code "$TOKEN" --block "$PIN_BLOCK" > "$OUT/runtime.hex"
cast keccak "$(cat "$OUT/runtime.hex")"
cast call "$TOKEN" "totalSupply()(uint256)" --block "$PIN_BLOCK"
cast call "$TOKEN" "decimals()(uint8)" --block "$PIN_BLOCK"
```

Probe for the marker functions of each model. A revert does not prove that the selector is absent: an implemented function can revert on its arguments, on current state, on access control, or through a proxy. Treat a revert as unresolved. Confirm absence from the runtime selector scan (`token-controls.md` section 3) or from verified source before you classify the model.

```bash
cast call "$TOKEN" "sharesOf(address)(uint256)" "$HOLDER" --block "$PIN_BLOCK"
cast call "$TOKEN" "getTotalShares()(uint256)" --block "$PIN_BLOCK"
cast call "$TOKEN" "getPooledEthByShares(uint256)(uint256)" 1000000000000000000 --block "$PIN_BLOCK"
```

Verify: `sharesOf`, `getTotalShares`, and `getPooledEthByShares` are the Lido-style names. Other rebasing tokens use `sharesOf` with a different pair, or `rebase`/`_gonsPerFragment`. Confirm the exact names against the runtime of the target token.

## 2. Model identities

Use the identity that matches the model. Report the residual, not a claim of exactness.

Standard ERC-20:

```
for each address a: balance_replay(a) = sum(Transfer.value where to == a) - sum(Transfer.value where from == a)
sum over all a != 0x0 of balance_replay(a) == totalSupply(pin)
balance_replay(a) == balanceOf(a) at the pin, for every sampled a
```

Rebasing, shares model:

```
sum over all a of sharesOf(a) == getTotalShares(pin)
balanceOf(a) == getPooledEthByShares(sharesOf(a))   (allow documented rounding, typically 1 to 2 wei)
totalSupply(pin) == getPooledEthByShares(getTotalShares(pin))
```

Reflection, rOwned/tOwned model:

```
rate = _rTotal / _tTotal
balanceOf(a) = _rOwned[a] / rate        for a not in the excluded set
balanceOf(a) = _tOwned[a]               for a in the excluded set
sum(_rOwned over all accounts, excluded and non-excluded) == _rTotal
sum(balanceOf over all accounts) == _tTotal   (allow rounding of a few units)
```

Fee-on-transfer:

```
credited(to) = Transfer(from -> to).value        only if the contract emits the net amount
otherwise: credited(to) = Transfer(from -> to).value - sum(Transfer(from -> sink).value in the same tx)
```

Excluded accounts keep both `_rOwned` and `_tOwned`, and after reflections have moved the rate their `_rOwned` no longer equals `rate * _tOwned`. Reconcile `_rTotal` against the actual `_rOwned` of every account; use `_tOwned` only to reproduce an excluded account's visible balance.

Read reflection or share state from storage when the getters are absent.

```bash
cast index address "$HOLDER" 0                       # mapping slot for mapping at storage index 0
cast storage "$TOKEN" "$(cast index address "$HOLDER" 0)" --block "$PIN_BLOCK"
```

Verify: the storage index of `_rOwned`, `_tOwned`, or `shares` is contract specific. Confirm it from verified source or from a compiler storage layout. Do not guess the index.

## 3. Full Transfer replay

Compute the topic yourself. Do not trust a copied hash.

```bash
cast sig-event "Transfer(address,address,uint256)"
# expected: 0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef
```

Replay from the deployment block to the pin block in declared chunks.

```bash
FROM=$DEPLOY_BLOCK
while [ "$FROM" -le "$PIN_BLOCK" ]; do
  TO=$(( FROM + 1999 ))
  [ "$TO" -gt "$PIN_BLOCK" ] && TO=$PIN_BLOCK
  if CHUNK=$(
    cast logs "Transfer(address indexed from, address indexed to, uint256 value)" \
      --address "$TOKEN" --from-block "$FROM" --to-block "$TO" \
      --json
  ); then
    printf "%s\n" "$CHUNK" >> "$OUT/transfers.ndjson"
  else
    echo "GAP $FROM $TO" >> "$OUT/gaps.txt"
  fi
  FROM=$(( TO + 1 ))
done
```

Each line of `transfers.ndjson` is one JSON array of logs, one array per successful chunk. A failed chunk writes nothing to the file. Its error envelope stays out of the data.

Rules for the replay.

1. Record the chunk size and the total chunk count. Both belong in `F-D3`.
2. Record every failed chunk in a gap list. A gap is a coverage limitation, not a token finding.
3. Retry each gap with a smaller chunk. Report the gaps that remain after retry.
4. Accumulate balances in raw units. Convert to human units only for presentation.
5. Treat `from == 0x0` as a mint and `to == 0x0` as a burn. Some tokens burn to `0x...dEaD` instead. That is a normal transfer, not a supply reduction.
6. Compare the replayed total to `totalSupply()` at the pin.
7. Compare replayed balances to `balanceOf` for at least the top 20 holders, every pool, every treasury, and every burn sink.

```bash
cast call "$TOKEN" "balanceOf(address)(uint256)" "$ADDR" --block "$PIN_BLOCK"
```

State the residual as an equation with a number:

```
replay_total - totalSupply(pin) = residual_raw
residual_raw / totalSupply(pin) = residual_fraction
```

A residual above the materiality threshold is an unknown. It is not a pass.

## 4. Balance changes without ordinary Transfer events

Search for each path. Record the result even when the path is absent.

1. Rebase. Balances change with no `Transfer`. Replay of `Transfer` alone will not reconcile. Use the shares identity.
2. Direct storage writes. An upgradeable implementation or an admin function can write a balance slot. Look for functions that assign to the balance mapping outside `_transfer`, `_mint`, and `_burn`. Confirm with `debug_traceTransaction` on a suspect transaction when the node supports it.
3. Merkle claims that mint. The claim emits `Transfer` from `0x0`. Replay captures it. The unclaimed remainder is a supply liability, not a current balance. Read the claim root, the total allocated amount, and the claimed amount.
4. Bridged mint and burn. Supply on this chain is not the global supply. Each chain gets its own pin. Never add balances across chains without saying so.
5. Airdrop by pull from a funded holder. This is an ordinary transfer.

## 5. Balance classification

Classify every material balance. Do not leave a large balance unlabeled.

| Class | Inclusion rule | Required evidence |
| --- | --- | --- |
| Pool custody | Uniswap v2 pair, v3 pool, v4 `PoolManager` singleton, or another AMM vault holding the token | runtime plus factory read |
| Position manager custody | v3 or v4 position manager holding token owed to positions | runtime plus `positions()` read |
| Protocol custody | contract owned by the protocol that holds token for its own logic | runtime plus admin read |
| Locker | contract that blocks withdrawal until a time or condition | runtime plus lock read |
| Treasury | EOA or multisig declared as treasury | label plus on-chain corroboration |
| Burn sink | `0x0`, `0x...dEaD`, and any declared sink with no spending path | runtime |
| Creator allocation | balance traced to the launch signer or the deployment sequence | calldata plus decoded-log |
| Investor-like | any other balance | decoded-log |

For the v4 singleton, the `PoolManager` balance covers every pool it hosts. It is not the target token's pool balance. Derive the per-pool amount from the pool state, not from `balanceOf(PoolManager)`.

Verify: the v4 accounting uses `PoolManager` as a single custody address with internal per-pool accounting. Confirm the per-pool derivation against the deployed `PoolManager` version on the target chain before you publish a number.

## 6. Holder snapshot table

Use this format. One row per address.

| Rank | Address | Raw balance | Human balance | % of total supply | % of float | Class | Basis | Label source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | 0x... | 123456... | 123.456 | 12.35% | 18.02% | Pool custody | rpc-call at pin | explorer, discovery only |

Rules.

1. Discover the holder set by replay, by explorer API, or by a Dune query. Confirm every material row by `balanceOf` at the pin.
2. Record the discovery source and the confirmation source in separate columns of the evidence ledger.
3. Use neutral role labels. Do not write "team wallet" unless a proven fact supports it. Write "launch signer" or "observed controller".
4. Never merge two addresses into one actor without proven-fact evidence of common control.

## 7. Concentration denominators

State the denominator inside the claim. A concentration number with no denominator is not usable.

```
D_total  = totalSupply(pin)
D_float  = D_total - burned - locked - protocol_custody - unclaimed_escrow
D_market = balance held by pools that the public can trade against
```

Rules.

1. List every subtraction in `D_float` with its address and its evidence row. An unlabeled subtraction is not allowed.
2. Report "top 10" twice when the sets differ: including pools and burns, and excluding pools and burns. Name the exclusion list.
3. Report a Gini coefficient or an HHI only with the universe, the denominator, and the exclusions in the same sentence. Pool custody inflates or deflates these measures depending on inclusion.
4. Do not treat float as sellable size. Sellable size comes from the liquidity and sell-path surfaces, not from this one.

## 8. Unit hygiene

Keep these units distinct in every table and sentence.

1. Raw token units, at `decimals()`.
2. Rebasing units: shares versus balances.
3. Synthetic claims: a receipt token or a points balance is not the underlying asset.
4. Bond or NFT shares: an ERC-721 or ERC-1155 position is not a fungible balance.
5. LP shares: an LP token balance is a claim on two assets, not a token balance.
6. Custody: an address holding token for others is not an owner.
7. Total supply versus circulating float.

## Traps

1. Treating `balanceOf(PoolManager)` in Uniswap v4 as the target pool's inventory. It is the singleton total across pools.
2. Treating a burn to `0x...dEaD` as a `totalSupply` reduction. `totalSupply` does not change unless the contract burns.
3. Replaying `Transfer` on a rebasing token and reporting the mismatch as a token defect. The mismatch is expected.
4. Using the `Transfer` value on a fee-on-transfer token as the credited amount without checking for the fee leg.
5. Reporting "top 10 hold 70%" where a pool, a locker, and a bridge escrow are three of the ten.
6. Reading an explorer holder list and calling it a proven fact. The explorer is discovery.
7. Merging addresses into one "team" cluster from shared funding or shared timing alone.
8. Adding balances from two chains into one supply number without a per-chain pin.
9. Calling an unreconciled residual "rounding" without computing it.
10. Reporting a Gini figure computed over an address set that the source never defined.

## Bounded conclusions

Use these templates. Replace every bracket. Keep the tier word.

- "At block [N] (hash [H], [UTC]), `totalSupply()` is [X] raw units, [Y] at [D] decimals. Proven fact."
- "Transfer replay from block [A] to block [N] in [C] chunks reconciles to `totalSupply()` with a residual of [R] raw units, which is [P] of supply. [S] sampled addresses match `balanceOf` exactly. Strongly supported."
- "Excluding pool custody at [addresses] and burn sinks at [addresses], the top 10 addresses hold [P] of a float denominator of [D_float] raw units. The float denominator subtracts [list]. Strongly supported."
- "The token is a rebasing token. Shares reconcile to `getTotalShares()` with a residual of [R]. Balance replay from `Transfer` alone does not apply, and we did not use it. Proven fact."
- "Address [0x...] holds [P] of supply. Its role is [neutral label]. We did not establish who controls it. Inference for the role, unknown for control."
- "We could not reconcile [R] raw units, which is [P] of supply. The cause is unknown. This is not a pass."

## Unknown if incomplete

Report "unknown" for Surface D, and say which item is missing, when any of the following holds.

1. The accounting model is not classified from the runtime.
2. The replay has gaps that remain after retry, and the gapped ranges could hold material transfers.
3. The residual exceeds the materiality threshold in the target packet.
4. Any material balance is unlabeled by class.
5. A concentration figure exists without a stated denominator and exclusion list.
6. A non-`Transfer` balance path exists and its size is not bounded.
7. Holder discovery came only from an explorer or a dashboard, with no `balanceOf` confirmation at the pin.
8. The token exists on more than one chain and only one chain is pinned.

An unknown item never becomes a pass. Report it as a limitation with the exact missing artifact.
