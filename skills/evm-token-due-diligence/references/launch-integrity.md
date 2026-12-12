# Surface E: Launch integrity

Load when: the decision question depends on how the token was launched, who received the first supply, or what early holders did with it.

## Minimum evidence

Produce these evidence rows before you rate Surface E. Label each historical row with its own block or transaction hash, not with the pin.

- `F-E1` Deployment transaction: hash, block, sender, factory or direct deploy, constructor calldata. Evidence type: calldata plus receipt.
- `F-E2` Runtime hash of the token, of the factory, and of the curve or launch contract. Evidence type: runtime.
- `F-E3` Decoded launch configuration: supply, decimals, quote asset, fee parameters, tax parameters, graduation condition. Evidence type: calldata or decoded-log.
- `F-E4` Initial allocation split: which address received which amount in the launch transaction. Evidence type: decoded-log.
- `F-E5` Fee or tax exemption list at launch, and every change to it. Evidence type: runtime, storage, or decoded-log.
- `F-E6` Early buy ledger with buyer, recipient, quote in, tokens out, fee, tax, block. Evidence type: decoded-log plus receipt.
- `F-E7` Cohort definition for any investigated wallet group, written before measurement.
- `F-E8` Wallet lifecycle ledger per cohort member: allocation, transfers out, proven sales, rebuys, current inventory, proceeds.
- `F-E9` Graduation or liquidity-seeding event, the locked position, and the locker terms.
- `F-E10` Rating "Historical launch integrity" with severity, likelihood, confidence, coverage, and time basis.

## 1. Find the deployment and the launch sequence

Start from the target packet's deployment transaction. Confirm it, do not assume it.

```bash
cast code "$TOKEN" --rpc-url "$RPC_URL" --block "$LAUNCH_BLOCK" | head -c 20
cast tx "$DEPLOY_TX" --rpc-url "$RPC_URL"
cast receipt "$DEPLOY_TX" --rpc-url "$RPC_URL"
cast receipt "$DEPLOY_TX" --rpc-url "$RPC_URL" --json | jq '.logs[] | {address, topics, data}'
```

Read every log in the deployment receipt. A launchpad emits the token creation, the first mint, the curve creation, and often the first buy in one transaction. Decode each log with a computed topic, then map the token flows.

Order the sequence by log index. Record it as: deploy, mint, allocation transfers, exemption writes, first buys. Do not reorder by intuition.

## 2. Verify the platform by runtime hash

An address is not proof of behavior. A runtime hash is.

```bash
cast keccak "$(cast code "$FACTORY" --rpc-url "$RPC_URL" --block "$LAUNCH_BLOCK")"
cast keccak "$(cast code "$CURVE"   --rpc-url "$RPC_URL" --block "$LAUNCH_BLOCK")"
```

Verify: `cast codehash <address>` may exist in your Foundry version and returns `EXTCODEHASH` directly. Confirm the subcommand before you rely on it. The `cast code` plus `cast keccak` pair above works on every version.

Rules.

1. Compare the factory runtime hash at the launch block with the runtime hash at the pin. A change means the factory was upgraded or the address is a proxy. Say which.
2. If the factory is a proxy, read the implementation slot and hash the implementation.
3. Record the version claim as an inference until an event signature and a runtime hash both match.
4. A documentation page that names a factory version is discovery. It is not evidence of the deployed behavior.

## 3. Deterministic addresses

Launchpads often derive the token or curve address with CREATE2. Reproduce the address to prove the derivation.

```
address = last20bytes( keccak256( 0xff || deployer || salt || keccak256(init_code) ) )
```

```bash
INIT_CODE_HASH=$(cast keccak "$INIT_CODE")
cast keccak "$(cast concat-hex 0xff "$DEPLOYER" "$SALT" "$INIT_CODE_HASH")"
```

Take the last 20 bytes of that digest and compare it to the deployed address.

Verify: `cast create2 --deployer <D> --salt <S> --init-code-hash <H>` is reported to compute a single address in recent Foundry versions, while `cast create2` with `--starts-with` mines vanity salts. Confirm the flag set in your version. The keccak form above is the fallback and needs no version check.

A matching CREATE2 address proves the deployer, the salt, and the init code. It does not prove who chose the salt.

## 4. Decode the launch configuration

Decode the launch calldata against the factory ABI. Record each parameter with its raw value and its human value.

```bash
cast 4byte-decode "$(cast tx "$LAUNCH_TX" --rpc-url "$RPC_URL" input)"
cast decode-calldata "launch(address,uint256,uint256,uint24)" "$CALLDATA"
```

Record: total supply, decimals, quote asset, curve fee, launch fee, tax schedule, graduation threshold, LP fee, tick spacing, hook address, locker address, and the recipient of any swept balance.

Separate two categories in the writeup.

1. Automatic platform behavior. The factory applies the same value to every launch. Prove it by reading the factory constant or by sampling other launches from the same factory.
2. Manually supplied exception. The launch caller passed a non-default value, or an admin wrote a value after launch. Prove it from calldata or from a state-changing transaction.

A manually supplied exception is a finding. Automatic behavior is context.

## 5. Fee and tax exemptions

Enumerate the exemption set at launch and at the pin.

```bash
cast call "$TOKEN" "isExcludedFromFee(address)(bool)" "$ADDR" --rpc-url "$RPC_URL" --block "$LAUNCH_BLOCK"
cast logs "ExclusionSet(address indexed account, bool excluded)" --address "$TOKEN" \
  --from-block "$LAUNCH_BLOCK" --to-block "$PIN_BLOCK" --rpc-url "$RPC_URL"
```

Verify: exemption getter and event names differ per implementation. Read the runtime and the verified source of the target token to get the exact names. Do not assume `isExcludedFromFee`.

Record who can change the set, and every change with its transaction hash. This is a discovery claim. State the block range you scanned.

## 6. Generic bonding-curve procedure

Use this procedure for any bonding-curve launchpad. It does not depend on one platform.

1. Find the launch transaction and the curve address from the deployment receipt.
2. Compute the topic for each curve event with `cast sig-event`. Never copy a hash from documentation.
3. List every buy in the first N blocks after launch. Choose N from the tax decay window and the graduation time. State N and the reason.
4. For each buy record: transaction hash, block, log index, buyer, recipient, quote in, tokens out, fee, tax.
5. Find the graduation or seeding event. Record the position identifier, the token amount, and the quote amount.
6. Map the locked position: which contract holds it, who can withdraw, and when.
7. Reconcile the curve.

```
tokens_minted_to_curve = tokens_sold_on_curve + tokens_swept_to_pool + tokens_left_on_curve
quote_in_total - fees_taken - tax_taken = quote_swept_to_pool + quote_left_on_curve + quote_paid_out_on_sells
```

Report each side of both equations with its own evidence rows. Report the residual as a number.

## 7. Cohort definition before measurement

Write the cohort definition before you compute anything about a wallet group.

Record: inclusion rule, time bounds, sources, exclusions, and coverage. Example inclusion rule: "every address that appears as `recipient` in a `CurveBuy` log of contract [curve] between block [A] and block [A+50], excluding the curve, the router, and the locker."

Rules.

1. Do not add a wallet to the cohort after you see its behavior.
2. Do not remove a wallet from the cohort because its behavior is uninteresting.
3. Record the cohort size and the coverage of your per-wallet tracing.
4. Shared funding, a shared router, a shared exchange, or close timing does not prove coordination. Use the neutral role labels.

## 8. Wallet lifecycle ledger

Track each cohort member through this ledger. One row per wallet.

| Wallet | Initial allocation | Transfers out | Proven sales | Proceeds in quote | Rebuys | Current inventory | Downstream inventory | Basis |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |

Rules.

1. A wallet reaching a zero balance does not prove a cash-out. The token may have moved to a second wallet the same actor holds, to a bridge, or to a custodian.
2. Follow the token one hop past the wallet. Record the downstream inventory. Stop at commingling and say so.
3. Proceeds are the quote-asset amount actually received, net of fee and tax, from a proven sale.
4. Rebuys are purchases by the same address after a sale. Sale by one recipient followed by a purchase by a different recipient is market-mediated redistribution. Use that exact term.

## 9. Proving a sale

A sale needs execution evidence and pool or curve mechanics. Apply all four tests.

1. The transaction succeeded. Check `status == 1` in the receipt. Exclude reverted transactions.
2. A `Swap` or `CurveSell` log exists in that transaction, emitted by the pool or the curve.
3. The quote-asset delta in that log has the sign of a sale for the seller.
4. The token leg matches the wallet's outflow in the same transaction.

```bash
cast receipt "$TX" --rpc-url "$RPC_URL" --json | jq '.status, (.logs | length)'
cast sig-event "Swap(address,address,int256,int256,uint160,uint128,int24)"
```

A transfer to a router address is not a sale. A router approval is not a sale. A pending transaction is not a sale. State "unknown" when only a router transfer exists.

## 10. Pons on Robinhood Chain (discovery hints, verify before use)

The facts in this section were read from third-party documentation (Bitquery docs) on 2026-09-09. They are unverified discovery hints. Confirm every item by runtime hash and by computed event signature on the target chain before you use it in a finding. Do not cite this section as evidence.

Reported addresses, all unverified:

- Factory v2 `0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e`, reported name `PonsV2LaunchFactory`.
- Router `0xe33e9e479df8802cb0866d5d05258bec4cf62948`, reported name `PonsV2LaunchAndBuy`.
- Hook `0xe5e702641ea86f4ae6cc3cdaed2b886f976be044`, reported name `PonsV2MemeHook`.
- Locker `0x267444d099b10fb5ed7c3cc7b7c767adca574952`, reported name `PonsV2LaunchLocker`.
- One bonding-curve contract per token receives the launch mint.
- A v1 factory exists and is reported as superseded.

Reported events, all unverified:

```
TokenLaunched(address indexed token, address indexed curve, address indexed deployer, address pairToken, uint256 launchConfigId, uint256 graduationThreshold)
LaunchSwept(address indexed token, uint256 quoteOut, uint256 tokenOut)
PoolGraduated(address indexed token, uint256 positionId, uint256 tokenAmount, uint256 pairTokenAmount)
CurveBuy(address indexed buyer, address indexed recipient, uint256 quoteIn, uint256 tokensOut, uint256 fee, uint256 tax)
CurveSell(address indexed seller, address indexed recipient, uint256 tokensIn, uint256 quoteOut, uint256 fee, uint256 tax)
SnipeTaxCharged(address indexed recipient, uint256 amount)
```

Reported parameters, all unverified: supply 1,000,000,000 at 18 decimals; graduation threshold 4.2 ETH for native-quoted launches and variable for ERC-20 quote assets; curve fee 100 bps of the quote leg; launch fee 0.0005 ETH; snipe tax starting at 9900 bps and decaying over the first seconds after launch; graduation to Uniswap v4 with the hook, pool LP fee 0 with all fees taken by the hook, tick spacing 200; supply split reported as 5/7 sold on the curve and 2/7 swept to the pool, of which part is a locked position and part is a locker balance.

Confirmation steps, required before use.

```bash
cast sig-event "CurveBuy(address,address,uint256,uint256,uint256,uint256)"
cast sig-event "TokenLaunched(address,address,address,address,uint256,uint256)"
cast keccak "$(cast code 0x7ed598bcef8bd9edd8c97a195c6d13f40801ec7e --rpc-url "$RPC_URL" --block "$LAUNCH_BLOCK")"
cast keccak "$(cast code "$CURVE" --rpc-url "$RPC_URL" --block "$LAUNCH_BLOCK")"
```

1. Compute every topic0 with `cast sig-event`. A listed hash is never authority.
2. Confirm the factory and curve runtime hashes at the launch block and at the pin.
3. Confirm the numeric parameters by reading the curve and factory state, not by citing the list above.
4. Read the `recipient` field of every `CurveBuy`. When `buyer != recipient`, the sender bought for another address. The tokens and the snipe tax belong to the recipient. The snipe tax is a cost of the recipient, not of the sender.
5. Attribute an early allocation to the `recipient`, never to the transaction sender, unless they are the same address.
6. If any confirmation fails, drop the hint and report the platform as unidentified.

## Traps

1. Treating the transaction sender of a curve buy as the beneficiary. Read `recipient`.
2. Charging a snipe tax to the sender in the ledger when the event charged the recipient.
3. Reading a documented parameter as the deployed parameter. Read the contract.
4. Calling a zero balance a cash-out.
5. Calling a router transfer a sale.
6. Counting a reverted buy as an allocation.
7. Building a cohort from wallets you already found interesting.
8. Calling shared funding a proof of one actor.
9. Reporting "we found 12 insider wallets" with no search universe, block range, or inclusion rule. Every such claim is a discovery claim.
10. Mixing the launch-block state with the pin state in one sentence.
11. Assuming the factory address in a document is the factory that launched this token.
12. Treating an automatic platform default as evidence of intent by the launch signer.

## Bounded conclusions

- "The token was deployed in transaction [hash] at block [B] by [address], through factory [address] whose runtime hash at block [B] is [H]. Proven fact."
- "The launch minted [X] raw units to curve [address] in log index [i] of transaction [hash]. Proven fact."
- "In the first [N] blocks, [C] distinct `recipient` addresses received [X] raw units through `CurveBuy`, which is [P] of supply. The cohort rule is [rule]. Search universe: logs of [curve] from block [A] to block [A+N]. Strongly supported."
- "Address [0x...] received [X] units as a curve buy recipient while the sender was [0x...]. We did not establish a relation between them. Unknown."
- "Cohort member [0x...] sold [X] units in transaction [hash] with a `CurveSell` log and a quote-asset delta of [Q]. Proceeds are [Q] minus fee [F] and tax [T]. Proven fact."
- "Sales by [C1] recipients were followed by purchases by [C2] different recipients. This is market-mediated redistribution. We did not establish coordination. Inference."
- "The launch used the platform default for [parameter]. The value [V] appears in [K] other launches from the same factory. Strongly supported."
- "The launch supplied a non-default [parameter] of [V] in the launch calldata. Proven fact."

## Unknown if incomplete

Report "unknown" for Surface E, and name the missing artifact, when any of the following holds.

1. The factory or curve runtime hash is not confirmed at the launch block.
2. Any event topic used in the analysis was copied rather than computed.
3. The launch configuration is not decoded from calldata or from a log.
4. A cohort was measured without a written definition.
5. Sales are supported only by router transfers.
6. The curve reconciliation residual exceeds the materiality threshold.
7. The graduation event, the locked position, or the locker terms are not identified.
8. The `recipient` field was not read for material curve buys.
9. Log coverage has gaps in the early blocks after launch.

An unknown item is never a pass. Rate "Historical launch integrity" with severity, likelihood, confidence, coverage, and the time basis of the evidence.
