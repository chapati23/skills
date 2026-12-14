# Sellability and exit depth (Surface C)

Load when: you must state whether a holder can sell the target token, at what size, and at what realized cost.

## Minimum evidence

- F-C1 at least one historical successful sell: transaction hash, block, `Swap` log with the target token as input, status 1 receipt, and the seller's quote-asset balance delta across that transaction.
- F-C2 the route used by that historical sell: pool, router, and path.
- F-C3 pinned quotes at a small size on the canonical pool, with the quoter address and the pin.
- F-C4 pinned quotes at holder-sized amounts: each of the top-N holder balances, and the size the user stated.
- F-C5 the exit degradation table, complete for every tested size.
- F-C6 transfer tax measured on a real receipt or on a verified local fork, stated separately for buy and sell.
- F-C7 any observed block on selling: a revert, a hook rejection, a blacklist hit, a cooldown, or a maximum transaction limit, with the size at which it appeared.
- F-C8 the pool depth used as the denominator for the "percent of pool depth" column.

## 1. Define the terms before you measure

Use these terms consistently. Do not swap them.

- **Spot price.** The marginal price at the current tick or reserve ratio. It applies to an infinitely small trade.
- **Executable depth.** The quote asset a specific input size actually returns through a specific route.
- **Price impact.** The gap between the spot price and the effective price of a given size, caused by moving along the curve.
- **Slippage tolerance.** A user setting that bounds an acceptable output. It is not a cost and it does not create depth.
- **Pool fee.** The fee the pool charges on the swap.
- **Transfer tax.** A fee the token contract charges inside `transfer`. Quoters do not see it.
- **Gas.** The chain cost of the transaction. Report it separately from the price.
- **Effective price.** Quote asset actually received, divided by tokens actually sent.

## 2. Prove a historical sell

A quote is a prediction. A settled transaction is a proven fact for its block.

1. Search `Swap` logs on the canonical pool over a declared range. For a v2 pool the event is `Swap(address,uint256,uint256,uint256,uint256,address)`. For v3 it is `Swap(address,address,int256,int256,uint160,uint128,int24)`. For v4 see `uniswap-v4.md`.
2. Select a swap where the target token is the input.
3. Fetch the receipt and confirm `status` is 1. The JSON form prints it as `"0x1"`.

```bash
cast receipt "$TX"
cast tx "$TX"
```

4. Decode every `Transfer` log in that receipt. Sum the quote-asset `Transfer` logs to and from the seller inside this receipt; that transaction-level delta is the proceeds. For native-asset proceeds, use a trace of this transaction (`cast run "$TX"` or `debug_traceTransaction`) and read the value transfers to the seller.

```bash
cast receipt "$TX" --json | jq 'if type == "object" and .success == false then error(.errors | tostring) else (.data? // .) end | .logs[] | select(.address == ($quote | ascii_downcase))' --arg quote "$QUOTE"
```

   A block-level comparison of `balanceOf` at `TXBLOCK-1` and `TXBLOCK` measures the seller's net change across every transaction in that block. Use it only as corroboration, and only after you have listed the seller's other transactions in that block and shown that none of them moved the quote asset.

5. Record the size sold, the quote asset received, and the block.

A historical sell proves execution at that historical state only. It does not prove that a sell works now. State that limit in the finding.

If no successful sell exists in the searched range, say so. Also search for failed sell attempts. A pattern of reverted sells with successful buys is strong evidence of a one-way gate.

## 3. Quote at the pin

Quote read-only at the pinned block. Never send a transaction.

### Uniswap v2 style

```bash
cast call "$V2_ROUTER" "getAmountsOut(uint256,address[])(uint256[])" \
  "$AMOUNT_IN" "[$TOKEN,$QUOTE]" --block "$PIN_BLOCK"
```

### Uniswap v3 style

```bash
cast call "$QUOTER_V2" \
  "quoteExactInputSingle((address,address,uint256,uint24,uint160))(uint256,uint160,uint32,uint256)" \
  "($TOKEN,$QUOTE,$AMOUNT_IN,$FEE,0)" --block "$PIN_BLOCK"
```

The tuple is tokenIn, tokenOut, amountIn, fee, sqrtPriceLimitX96. A `sqrtPriceLimitX96` of 0 means no limit. The return is amountOut, sqrtPriceX96After, initializedTicksCrossed, gasEstimate.

QuoterV2 uses revert-based accounting and is not a `view` function. Call it with `eth_call` only.

### Uniswap v4

Use the v4 Quoter as described in `uniswap-v4.md`. Record the `hookData` you used.

### Multi-hop routes

If the canonical route needs a hop, quote the exact path. Record every hop. A route through a second pool inherits that pool's depth and that pool's risks.

Resolve every router and quoter address from the target packet, or from the chain's official deployment list, and confirm each by runtime hash.

## 4. Choose the test sizes

Test at least these sizes and label each one.

1. A small size that approximates spot. Use an amount worth roughly 100 units of the quote asset.
2. Each of the top-N holder balances, from the concentration work. N is at least 10.
3. The size the user stated in the decision question.
4. The total supply held outside the pools, if that is not already covered.

Report every size in token units and in quote-asset units at the pinned spot price.

## 5. Build the exit degradation table

Produce one row per tested size. Use exactly these columns.

| Size (tokens) | Expected out (quote) | Effective price | Percent vs spot | Percent of pool depth |
| --- | --- | --- | --- | --- |

Column rules:

- **Size (tokens).** The exact input amount, in token units, with the decimals stated.
- **Expected out (quote).** The quoter output at the pin, in quote-asset units, with the decimals stated.
- **Effective price.** Expected out divided by size.
- **Percent vs spot.** `(effective price / spot price - 1) * 100`. This is negative for a sell.
- **Percent of pool depth.** Size divided by the token-side depth from F-C8, times 100. State which depth measure you used.

Add a note column for any row where the quote reverted. Record the revert reason. A revert at a size is a finding, not a gap.

Add a second table when a transfer tax exists. Show the quoted output and the tax-adjusted output side by side.

## 6. Handle tax tokens

A quoter simulates the pool. It does not apply a token transfer tax on the way in or on the way out.

1. Take the tax measured in `token-controls.md` section 7.
2. Report both numbers for every size: the quoted output and the expected received amount after tax.
3. Say which number is a quote and which is an estimate.
4. If a fee-on-transfer token routes through a standard router, the standard `swapExactTokensForTokens` path can revert. Record that as a route constraint.
5. Confirm the adjusted number by simulation. A measured fork result outranks an arithmetic adjustment.

## 7. Decisive simulated sale

A decisive sellability finding requires all of the following on a verified local fork at the pin. See `local-fork.md`.

1. The fork is verified: chain ID matches, the pinned block hash matches, and the RPC endpoint is local.
2. The seller is a synthetic or impersonated account holding a real balance at the pin.
3. The sell transaction returns a receipt with `status` 1.
4. The seller's balance of the intended underlying asset increased by a measured amount. Read the balance before and after.
5. The route, the pool fee, the transfer tax, and the gas are all explained and add up to the observed difference.

A success flag alone is insufficient. An emitted event alone is insufficient. Some contracts emit a success event and deliver nothing. The balance delta of the asset the holder wants to end up with is the evidence.

Label every fork result counterfactual with the fork pin.

The same rule applies to a redemption or a claim. If the token promises a redemption for an underlying asset, simulate the redemption and measure the underlying-asset balance delta. A redemption that reverts, or that pays a different asset, is a finding.

## 8. Test the gates

Run each of these on the fork, at the pin, and record the outcome.

- Sell from an address with no prior interaction with the token.
- Sell from a top holder address by impersonation.
- Sell twice in the same block, to detect a cooldown.
- Sell an amount above any observed maximum transaction limit.
- Sell after the administrator calls a blacklist or pause path, to demonstrate that the path is executable. Label this as demonstrating capability, not intent.

Record the exact revert reason for each failure. Map each revert to the control found in `token-controls.md` or to the hook flag found in `uniswap-v4.md`.

## Rating rubric: Sellability and exit depth

- **Critical.** Sells revert at the pin from an ordinary address, or a privileged actor can block sells with one call, or the top holder's position cannot exit at any tested size.
- **High.** Sells succeed but a single top-holder-sized sell loses more than 50 percent against spot, or a transfer tax above 10 percent applies on sells, or a hook can gate sells at the administrator's choice.
- **Moderate.** Sells succeed. A top-holder-sized sell loses between 10 and 50 percent against spot, or the user's stated size loses more than 5 percent.
- **Low.** Sells succeed from ordinary and top-holder addresses at the pin. The user's stated size loses under 5 percent against spot. No gate blocked any tested size.
- **Unknown.** No successful historical sell was found and no fork simulation ran.

State the rating with the exact tested sizes. A rating without sizes is not a finding.

## Traps

- A quote is not an execution. A quoter can return a number for a swap that reverts on chain.
- A successful historical sell at a past block does not prove a sell works at the pin. Controls change.
- A small-size quote does not scale. Concentrated liquidity depth falls off at tick boundaries.
- Spot price from `slot0` or from reserves says nothing about depth.
- A screener "liquidity" number can aggregate unreachable pools.
- A slippage setting does not create depth. Raising slippage tolerance only accepts a worse price.
- A quote that ignores a transfer tax overstates the received amount.
- Selling into the same pool twice compounds impact. Size the second sale against the post-trade state, not against the pin.
- Gas can exceed the proceeds for small sizes on a high-fee chain. Report gas as a separate line.
- A router that succeeds for a small size can revert for a fee-on-transfer token at a large size because of a minimum-output check.
- An honeypot can allow the first sell and block later ones. Test more than once.

## Bounded conclusions

- "Sellable at the tested sizes under the quoted state at block <PIN>. Tested sizes were <LIST> (F-C3, F-C4, F-C5)."
- "A successful sell of <AMOUNT> settled in transaction <HASH> at block <B>. The seller's <QUOTE> balance increased by <DELTA>. This proves execution at that historical state only (F-C1)."
- "At the pinned block, a sale of the largest non-pool holder balance quotes <OUT>, which is <PERCENT> below spot (F-C4, F-C5)."
- "A sell of <AMOUNT> reverted with <REASON> on a verified local fork at block <PIN>. The revert maps to <CONTROL>. This result is counterfactual (F-C7)."
- "Quoted output ignores the measured sell tax of <X> percent. The tax-adjusted estimate is <VALUE> (F-C6)."
- "Unknown because historical state was unavailable for the block range that would contain a sell."

## Unknown if incomplete

- Sellability stays unknown when no successful sell exists in the searched range and no fork simulation ran.
- Realized cost stays unknown when the token charges a transfer tax and neither a real receipt nor a fork measured it.
- Holder-sized exit stays unknown when the quoter reverted at those sizes for a reason you did not resolve.
- Route validity stays unknown when the quoter address could not be confirmed by runtime hash.
- Depth denominators stay unknown when F-C8 could not be measured, which makes the "percent of pool depth" column unknown rather than blank.
- No unknown in this list permits a "Low" rating on this surface.
