# Surface F: Fees and treasury

Load when: the decision question depends on where trading fees go, who can claim them, or what happens to treasury assets afterwards.

## Minimum evidence

Produce these evidence rows before you rate Surface F.

- `F-F1` Fee basis for each fee: what quantity the rate applies to, and in which asset the fee is denominated. Evidence type: runtime.
- `F-F2` Current split configuration read at the pin, per recipient, with the raw values. Evidence type: rpc-call or storage.
- `F-F3` Claim authority: which address can move each escrowed balance, and by which function. Evidence type: runtime plus rpc-call.
- `F-F4` Configurable routes: every parameter that can redirect a fee, its setter, and its access control. Evidence type: runtime.
- `F-F5` Historically realized rate computed from receipts over a declared block range. Evidence type: receipt plus decoded-log. This is a discovery claim.
- `F-F6` Per-asset reconciliation table for each tracked wallet, with a bounded unexplained delta.
- `F-F7` Bridge-leg table for every cross-chain movement, with a destination pin.
- `F-F8` Commingling stop points, with the reason for each stop.
- `F-F9` Rating "Admin, treasury, and reward custody".

## 1. Define the fee objects before measuring

Write each fee as a separate object. Do not merge two fees into one rate.

For each fee record: name, trigger, basis, rate, denomination, payer, immediate destination, escrow contract, claim function, claim authority, and final recipient.

Separate these two shapes in every sentence. They are not comparable.

```
gross_fee   = rate_gross * trade_value        # a share of the whole trade
bucket_fee  = rate_bucket * fee_bucket        # a share of an already collected fee
```

A "20% fee" that means 20% of a 1% pool fee is 20 bps of the trade. Write both numbers when you report either.

## 2. Read the current configuration at the pin

```bash
cast call "$HOOK" "feeBps()(uint24)" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$SPLITTER" "shares(address)(uint256)" "$RECIPIENT" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$SPLITTER" "totalShares()(uint256)" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$ESCROW" "owner()(address)" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

Verify: getter names are contract specific. Read them from the runtime and the verified source of the target contracts. Do not assume `feeBps`, `shares`, or `totalShares`.

State the split as an identity and check it:

```
sum over recipients of shares(recipient) == totalShares()
recipient_share_fraction = shares(recipient) / totalShares()
```

Record the setter for each parameter, its access control, and whether a timelock guards it. A configurable route is a risk even when the current value is benign.

## 3. Compute the historically realized rate

Configuration at the pin does not prove what was paid. Compute the realized rate from receipts.

1. Declare the block range and the sampling rule. Full enumeration is preferred. State the chunk size when you page logs.
2. For each trade in the range, read the trade value from the swap log and the fee amount from the fee log or the fee transfer.
3. Aggregate per asset.

```
realized_rate = sum(fee_amount) / sum(trade_value)     # same asset on both sides only
```

Do not divide amounts of different assets. When the fee is taken in the quote asset and the trade value is measured in the token, report them separately and say so.

Report the realized rate with the number of trades, the block range, and the coverage. Report the difference from the configured rate. A gap between the configured rate and the realized rate is a finding.

## 4. Per-asset reconciliation

Reconcile each tracked wallet and each tracked asset over a declared window. Use this identity.

```
opening_balance(asset, wallet, block_start)
  + inflows(asset, wallet, window)
  + explained_adjustments(asset, wallet, window)
  = outflows(asset, wallet, window)
  + closing_balance(asset, wallet, block_end)
  + unexplained_delta
```

For the native asset add gas:

```
closing_native = opening_native + native_in - native_out - gas_paid_by_wallet
```

Table format. One row per asset per wallet per window.

| Wallet | Asset | Window (blocks) | Opening | Inflows | Explained adjustments | Outflows | Gas paid | Closing | Unexplained delta | Delta as % of inflows | Basis |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

Rules.

1. Read the opening and closing balances at real blocks with `--block`. Do not compute them from the flows you are checking.
2. State the unexplained delta as a number and as a fraction. Never write "reconciles" when the delta is unbounded.
3. Keep raw units. Convert for presentation only.
4. Each row is a discovery claim about the flows. Record the log topics, the block range, and the pagination.

```bash
cast balance "$WALLET" --rpc-url "$RPC_URL" --block "$BLOCK_START"
cast call "$ASSET" "balanceOf(address)(uint256)" "$WALLET" --rpc-url "$RPC_URL" --block "$BLOCK_START"
```

## 5. Transformations, not income

Do not count a transformation as an inflow or an outflow of value.

1. WETH `deposit` and `withdraw` convert native to wrapped and back. Net both legs. Counting the WETH `Transfer` and the native transfer separately double-counts.
2. A swap is two legs of one event. Count the net position change, not each leg as income.
3. A burn removes an asset. It is an outflow with no recipient. It is not revenue.
4. A bridge is two legs on two chains. It is one movement, not two receipts.
5. A wrap into a receipt token, a stake, or an LP position changes the form of the claim. Track it as an adjustment with the new instrument named.
6. Gas is a real outflow of the native asset for the paying wallet.
7. Reverted transactions moved no assets. Exclude their transfers. Include the gas when the tracked wallet paid it.

```bash
cast receipt "$TX" --rpc-url "$RPC_URL" --json | jq '{status, gasUsed, effectiveGasPrice, from}'
```

Record the exclusion rule you applied for reverts in the coverage field of the evidence row.

## 6. Bridge tracing

Trace every cross-chain movement leg by leg. Never assume delivery.

Required fields per leg.

| Field | Source |
| --- | --- |
| Source chain ID and pin | header read on the source chain |
| Source transaction hash | receipt |
| Bridge contract on source | runtime |
| Message or deposit identifier | decoded-log |
| Amount sent, asset, decimals | decoded-log |
| Declared recipient on destination | decoded-log or calldata |
| Destination chain ID and its own pin | header read on the destination chain |
| Destination transaction hash | receipt on the destination chain |
| Amount delivered, asset, decimals | decoded-log on the destination chain |
| Fee or slippage difference | computed |
| Match basis | identifier match, or amount plus time plus recipient |

Rules.

1. Each chain gets its own pin. Never reuse a source pin on the destination.
2. Match by the bridge's own identifier when one exists. Amount and timing alone give an inference, not a proven fact.
3. When the destination leg is not found, report the movement as sent and undelivered-as-observed. Do not report the source amount as a receipt on the destination.
4. The delivered asset is often a different token contract. Name both contracts.
5. Record the amount difference as a bridge fee only when the bridge documents or emits it. Otherwise it is an unexplained difference.

## 7. Commingling stop rules

Stop exact attribution at the first commingled hop. Record the stop point and the reason.

Stop at any of these.

1. An exchange deposit address. Funds join other users' funds.
2. A mixer or a privacy pool.
3. A large router, aggregator, or general-purpose contract that nets many users.
4. A custodian or an omnibus wallet.
5. A bridge whose destination leg cannot be matched.

After a stop, report only what is proven: the amount that reached the commingled address, the asset, and the block.

An exchange deposit does not prove a sale. It does not prove a fiat withdrawal. It does not identify the final beneficiary. Write that sentence in the report when a stop occurs at an exchange.

## 8. Escrow, claim authority, and subsequent use

For each escrowed balance answer these questions with evidence.

1. Which contract holds the balance, and at what address.
2. Which function releases it, and what its access control is.
3. Who holds that role at the pin, and whether the role is transferable.
4. Whether a timelock, a pause, or a guardian can block or accelerate the release.
5. Whether the balance is pledged, already owed to a claimant, or free.
6. Where the released asset went, traced with the reconciliation table above.

An admin-withdrawable escrow is admin custody. Report it as custody, not as a holder-owned balance.

## Traps

1. Reporting "20% of fees" without saying 20% of which quantity.
2. Comparing a configured rate to a realized rate without the block range.
3. Counting a WETH unwrap as income.
4. Counting both legs of a swap as inflow and outflow of value.
5. Counting a reverted transaction's internal transfers.
6. Ignoring gas when reconciling a native-asset wallet.
7. Matching a bridge leg by amount alone and calling it proven.
8. Reusing the source chain pin for a destination-chain balance.
9. Calling an exchange deposit a sale.
10. Reporting a reconciliation as complete while an unexplained delta stays unbounded.
11. Treating a treasury multisig balance as a holder claim.
12. Reading a dashboard revenue figure and citing it as evidence. A dashboard is corroboration.

## Bounded conclusions

- "At block [N] (hash [H], [UTC]), the fee is [R] bps of the [asset] leg of each trade. It is denominated in [asset]. Proven fact."
- "The split at the pin sends [P1] to [address 1] and [P2] to [address 2]. `shares` sums to `totalShares`. Proven fact."
- "[Address] can change the fee route through `[function]` with no timelock. Proven fact for the capability. We did not observe its use in blocks [A] to [B]."
- "Across blocks [A] to [B], [C] trades paid [X] [asset] in fees on [Y] [asset] of volume. The realized rate is [R] bps against a configured [R2] bps. Strongly supported. Coverage: [rule]."
- "Wallet [0x...] opened at [O] [asset], received [I], sent [S], paid [G] gas, and closed at [C]. The unexplained delta is [D], which is [P] of inflows. Strongly supported."
- "[X] [asset] left on chain [id1] in transaction [hash1] through bridge [address] with identifier [id]. [Y] [asset2] arrived on chain [id2] in transaction [hash2] to [recipient]. Matched by identifier. Proven fact."
- "[X] [asset] reached exchange deposit address [0x...] at block [B]. Attribution stops there. This does not prove a sale, a fiat withdrawal, or a final beneficiary. Proven fact for the deposit, unknown beyond it."
- "The escrowed [X] [asset] at [address] is withdrawable by [role holder] through `[function]`. It is admin custody. Proven fact."

## Unknown if incomplete

Report "unknown" for Surface F, and name the missing artifact, when any of the following holds.

1. The fee basis is not read from the runtime.
2. A rate is reported without its denomination and its basis quantity.
3. Claim authority for any material escrow is not identified.
4. The realized rate has no declared block range or coverage rule.
5. Any per-asset reconciliation leaves an unbounded unexplained delta.
6. Gas is omitted from a native-asset reconciliation.
7. A bridge leg has no destination-chain evidence.
8. A destination chain has no pin of its own.
9. Attribution continues past a commingled hop.
10. A treasury figure comes only from a dashboard or an explorer.

An unknown item is never a pass. Rate "Admin, treasury, and reward custody" with severity, likelihood, confidence, coverage, and time basis.
