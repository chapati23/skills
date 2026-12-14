# Surface G: Rewards and backing

Load when: the decision question depends on rewards, revenue sharing, a vault said to back the token, or a redemption right.

## Minimum evidence

Produce these evidence rows before you rate Surface G.

- `F-G1` Inventory: which contract holds which asset, at what amount, at the pin. Evidence type: rpc-call.
- `F-G2` Liability: the total amount owed to claimants at the pin, and how it is computed. Evidence type: rpc-call or decoded-log.
- `F-G3` Claim path: who can claim, which function, which asset arrives, the conversion unit, fees, timing, caps, and approvals. Evidence type: runtime.
- `F-G4` Admin dependencies on the claim path: pause, upgrade, withdraw, parameter change, oracle. Evidence type: runtime plus rpc-call.
- `F-G5` Availability test for each backing asset: free, pledged, admin-withdrawable, or synthetic. Evidence type: runtime.
- `F-G6` Fee-origin trace when a claim of "these holdings came from LP fees" is made. Evidence type: decoded-log plus receipt.
- `F-G7` Epoch accounting table with the conservation residual.
- `F-G8` Liveness: last distribution block, the gap to the pin, and the keeper dependency. Evidence type: decoded-log.
- `F-G9` Ratings "Reward accounting and liveness" and the redemption half of "Utility and redemption rights".

## 1. Separate inventory from liabilities

Write two ledgers. Never net them into one number without showing both.

```
inventory(asset, block)   = balance held by the vault, the pool, and any escrow
liability(asset, block)   = entitled_unclaimed + accrued_unpaid + owed_to_other_claimants
coverage_ratio            = inventory / liability          # state both sides, per asset
```

Rules.

1. Compute the ratio per asset. Do not mix assets without a stated price source and a stated price block.
2. A price-based ratio is an inference. Name the oracle or the source and the block.
3. State whether the liability figure is contract-computed or estimated by you. Say which.

## 2. Availability test for backing

A balance in a vault is not available backing. Test each asset against all five questions.

1. Can an admin withdraw it? Read the withdraw functions and their access control. If yes, it is admin custody.
2. Is it pledged, staked, or used as collateral elsewhere? Read the position.
3. Is it a synthetic or a receipt token? Then the backing is a claim on a third contract, not the underlying asset.
4. Is it already owed to another claimant? Then it is not free for this claim.
5. Can a holder actually take it out? Identify the exit function, its preconditions, and its cost.

```bash
cast call "$ASSET" "balanceOf(address)(uint256)" "$VAULT" --block "$PIN_BLOCK"   # ERC-20 backing held by the vault
cast balance "$VAULT" --block "$PIN_BLOCK"                                       # native asset held by the vault
cast call "$VAULT" "owner()(address)" --block "$PIN_BLOCK"
cast call "$VAULT" "paused()(bool)" --block "$PIN_BLOCK"
```

Read each backing balance from the asset contract, never from the vault's own `balanceOf`. For an ERC-4626 or other tokenized vault, `$VAULT.balanceOf($VAULT)` returns the vault's own share balance, which is usually zero and says nothing about the assets it holds.

Verify: withdraw, pause, and role getter names are contract specific. Read the runtime and the verified source of the target vault.

Report the result as one of: free, pledged, admin-withdrawable, synthetic, or unknown.

## 3. Promise versus enforceable right

Classify every stated reward or redemption. A statement on a website or in a document is a promise. An enforceable right is code.

An enforceable right needs all of these.

1. A function a holder can call.
2. An entitlement the contract computes from state, not from an off-chain signature the operator controls.
3. An asset the contract can actually deliver at the pin.
4. No admin action required between the holder's call and the delivery.

If an operator signature, a merkle root the operator publishes, a keeper run, or an admin approval sits in the path, the right is conditional. Say which condition, and who controls it.

Record the exit route: the function, the asset delivered, the fee, the delay, the cap, and the required approval.

## 4. Did these holdings come from LP fees?

Answer this with receipt-level fee collections plus forwarding transfers. A balance that resembles fee income proves nothing.

Uniswap v3.

```bash
cast sig-event "Collect(address,address,int24,int24,uint128,uint128)"          # pool event
cast sig-event "Collect(uint256,address,uint256,uint256)"                      # position manager event
cast call "$NPM" "positions(uint256)" "$TOKEN_ID" --block "$PIN_BLOCK"
```

`positions(uint256)` returns `tokensOwed0` and `tokensOwed1` as the last two fields. Those are unclaimed fees. They are not vault holdings.

Uniswap v4. Fees are collected through the `PoolManager` singleton. A collection appears as a liquidity modification with a zero liquidity delta plus a fee settlement, or as a hook fee event when a hook takes the fee.

```bash
cast sig-event "ModifyLiquidity(bytes32,address,int24,int24,int256,bytes32)"
```

Verify: the exact v4 event name, field list, and the fee settlement path depend on the deployed `PoolManager` and the hook. Confirm both against the deployed contracts on the target chain before you decode.

Uniswap v2. There is no fee event. The fee accrues into the reserves and raises the value of each LP share.

```
value_per_share(t) = reserve_asset(t) / totalSupply_LP(t)
fee_accrued_to_holder = shares_held * ( value_per_share(t1) - value_per_share(t0) ) - impermanent_change
```

Report a v2 fee attribution as an inference. Price movement and liquidity changes also move `value_per_share`.

Required chain of evidence for a fee-origin claim.

1. The collection transaction, with the `Collect` or equivalent log and the amounts.
2. The recipient of the collection.
3. Every forwarding transfer from that recipient to the vault, with transaction hashes.
4. A reconciliation of the vault balance against the sum of forwarded amounts.

```
vault_balance(asset, pin) = opening + sum(forwarded_from_fee_collections) + sum(other_inflows) - sum(outflows) + unexplained
```

Keep three quantities distinct: vault holdings, pool inventory, and unclaimed fees (`tokensOwed`). Never add them.

## 5. Distribution conservation

Test each distribution epoch. Use these identities.

```
sum(paid_in_epoch)        == sum(entitled_in_epoch) - sum(unpaid_in_epoch)      +/- rounding
sum over epochs of paid(recipient) <= cap(recipient)                            where a cap exists
count(payments where recipient == r and epoch == e) <= 1                        unless the rules allow repeats
closing_inventory(epoch)   = opening_inventory(epoch) + inflow(epoch) - sum(paid_in_epoch) - fees(epoch) - other_outflows(epoch)
net_inventory_change(epoch) = inflow(epoch) - sum(paid_in_epoch) - fees(epoch) - other_outflows(epoch)   # can be negative when prefunding or carryover is spent
```

Procedure.

1. Read the entitlement rule from the runtime. Record whether it uses a snapshot, a balance at claim time, or an off-chain list.
2. Enumerate the payment logs for the epoch. State the block range and the pagination. This is a discovery claim.
3. Group payments by recipient and epoch. Report duplicates with transaction hashes.
4. Compute the unpaid amount and say why it is unpaid: unclaimed, ineligible, capped, or failed.
5. Report the residual of the first identity as a number and as a fraction of the entitled total.

Do not assume that distributed amounts must be smaller than purchases or than fee income. Prefunding, donations, carryover from a prior epoch, and minting can all raise the paid total above the period's income. Test for each of these before you call an excess a defect.

## 6. Epoch accounting table

One row per epoch.

| Epoch | Block range | Opening inventory | Entitled total | Paid total | Recipients paid | Unpaid total | Unpaid reason | Duplicates | Cap breaches | Closing inventory | Residual | Residual % | Basis |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

Record the asset for each column. Add one table per asset when the distribution pays more than one asset.

## 7. Liveness

A distribution system that stops paying is a finding even when its accounting is correct.

```bash
cast logs "RewardPaid(address indexed user, uint256 reward)" --address "$DISTRIBUTOR" \
  --from-block "$SCAN_FROM" --to-block "$PIN_BLOCK" --json | jq 'if type == "object" and .success == false then error(.errors | tostring) else (.data? // .) end | last'
cast block "$PIN_BLOCK" --json | jq 'if type == "object" and .success == false then error(.errors | tostring) else (.data? // .) end | {number, hash, timestamp}'
```

Verify: the payout event name is contract specific. Read it from the runtime of the target distributor.

Record.

1. The block and timestamp of the last payout.
2. The gap from that block to the pin, in blocks and in time.
3. The historical cadence, with the block range you measured.
4. The trigger: permissionless call, keeper contract, or operator transaction. Name the address that has triggered it.
5. Whether a holder can trigger a payout without the operator.

A single operator address as the only observed trigger is an operational dependency. Report it as such.

## Traps

1. Calling a vault balance "backing" without the availability test.
2. Adding `tokensOwed` to the vault balance.
3. Adding pool inventory to vault holdings.
4. Treating a receipt or synthetic token as the underlying asset.
5. Proving a fee origin from a balance that matches an expected fee amount.
6. Decoding a v4 fee collection with a v3 event signature.
7. Reporting a v2 fee attribution as a proven fact.
8. Assuming that paid must be less than or equal to purchased. Prefunding and carryover break that assumption.
9. Reporting a coverage ratio across assets with no price source and no price block.
10. Calling a promise on a website an enforceable right.
11. Treating an operator-published merkle root as a contract-computed entitlement.
12. Missing duplicate payments because the grouping ignored the epoch key.
13. Reporting a distribution as live because the contract exists. Check the last payout block.

## Bounded conclusions

- "At block [N] (hash [H], [UTC]), vault [address] holds [X] [asset]. [Address] can withdraw it through `[function]`. It is admin custody, not holder-owned backing. Proven fact."
- "Inventory of [X] [asset] covers a computed liability of [Y] [asset]. The coverage ratio is [R] for that asset. We did not convert across assets. Strongly supported."
- "Holders can claim through `[function]`. The asset delivered is [asset]. The conversion is [rule]. The fee is [F]. The delay is [T]. The cap is [C]. Proven fact."
- "The claim path requires [admin action] by [role holder]. The right is conditional on that action. Proven fact for the dependency."
- "[X] [asset] entered the vault from [K] `Collect` transactions on position [id] between blocks [A] and [B], forwarded in [M] transfers. This accounts for [P] of the vault balance at the pin. Strongly supported."
- "The remaining [Y] [asset] of the vault balance has no traced fee origin. Unknown."
- "In epoch [E], entitled [X], paid [Y], unpaid [Z] because [reason]. The residual is [D], which is [P] of entitled. No duplicate recipient-epoch pair was found in [C] payments. Strongly supported."
- "The last payout was at block [B] ([UTC]), [G] blocks before the pin. Every observed payout was triggered by [address]. Holders cannot trigger a payout. Proven fact."
- "The reward is described as [claim] in [source]. The source is a website and is untrusted evidence. No contract function enforces it. Unknown as an enforceable right."

## Unknown if incomplete

Report "unknown" for Surface G, and name the missing artifact, when any of the following holds.

1. Inventory and liability are not both computed at the pin.
2. The availability test is not applied to a material backing asset.
3. The claim function, the delivered asset, or the conversion unit is not read from the runtime.
4. An admin dependency in the claim path is not enumerated.
5. A fee-origin claim lacks collection transactions or forwarding transfers.
6. A v4 fee path is decoded without confirming the deployed event shape.
7. An epoch has no entitlement rule read from the runtime.
8. The conservation residual exceeds the materiality threshold.
9. Duplicate detection was not run per recipient and epoch.
10. The last payout block or the trigger address is not identified.
11. A cross-asset coverage ratio has no price source and no price block.

An unknown item is never a pass. Rate "Reward accounting and liveness" and the redemption half of "Utility and redemption rights" with severity, likelihood, confidence, coverage, and time basis. Cover the utility half in `utility-dependencies.md`.
