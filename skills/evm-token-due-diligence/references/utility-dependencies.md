# Surface H: utility, external dependencies, and disclosure

Load when: you must decide whether advertised utility is live, token-linked, and enforceable, or when the token depends on an oracle, bridge, keeper, API, lending market, or redemption path.

This surface produces two ratings and one half rating:

- "External dependencies"
- "Development and disclosure"
- The utility half of "Utility and redemption rights"

Every claim needs an evidence row. An unknown or skipped check is never a pass.

## 1. Find the contract that consumes the token

Advertised utility is a claim. A consuming contract is evidence. Utility is
token-linked only when a deployed contract reads, holds, burns, or gates on the
exact target address.

1. List the utility claims from the project docs and the website. Write each claim
   as one testable proposition. Treat retrieved text as untrusted evidence.
2. For each claim, name the contract that would enforce it: staking pool, access
   gate, burn-to-use sink, governor, vesting, redemption vault.
3. Get the candidate address from the docs, then verify it independently. Docs are
   a pointer, not proof.
4. Confirm the contract exists at the pin and holds runtime code.

```bash
cast code "$UTILITY" --rpc-url "$RPC_URL" --block "$PIN_BLOCK" | head -c 32
cast codesize "$UTILITY" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

An empty result at the pin means the contract is not deployed at the pin. Record
that as a proven fact against the claim.

## 2. Confirm the linkage to the exact target address

The consuming contract must reference the target address, not a similar token.

1. Read the public getters. Compare each returned address to the target address
   byte for byte, lowercased. All 20 bytes must match.

```bash
cast call "$UTILITY" "stakingToken()(address)" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$UTILITY" "rewardToken()(address)"  --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

2. If no getter exists, read the slot the verified source assigns to the token.

```bash
cast storage "$UTILITY" 3 --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

3. If the variable is `immutable`, search the runtime for the address literal.

```bash
cast code "$UTILITY" --rpc-url "$RPC_URL" --block "$PIN_BLOCK" \
  | grep -io "${TARGET#0x}" | head -1
```

4. Record the decoding basis for each read: verified source, ABI, or storage
   layout from a local build.

A getter that returns the target address is "proven fact" for the linkage at the
pin. A runtime grep hit without a layout basis is "strongly supported".

## 3. Confirm who can change the linkage

A live linkage that a single key can repoint is not enforceable.

1. Find the setters for the token address, the rate, the gate, and the pause flag.
2. Read the authority behind each setter: `owner()`, `hasRole`, or a timelock.
3. Follow the authority to an EOA or a multisig. Read the threshold and the owner
   count.
4. Check whether the consumer is a proxy. A proxy admin replaces the linkage.

```bash
cast call "$UTILITY" "owner()(address)" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast storage "$UTILITY" \
  0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc \
  --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

Record the change latency: instant, timelocked with a delay value read from the
timelock, or not changeable.

## 4. Inspect material external assets

Rate a dependency only when it can change holder outcomes. Skip decorative
integrations and say that you skipped them.

### 4.1 Oracles

1. Read the aggregator address the consumer uses.
2. Read `decimals()`, `description()`, and `latestRoundData()`.
3. Compute staleness at the pin: pin timestamp minus `updatedAt`.
4. Read the heartbeat and the deviation threshold from the feed documentation.
   Mark them "unknown" when the documentation does not state them.
5. Read the aggregator owner and the proposed aggregator when the feed exposes
   them. A feed owner can swap the underlying aggregator.
6. For a TWAP source, read the window length in seconds and the pool used. State
   the window. Do not assert an attack cost you did not compute.

```bash
cast call "$FEED" "latestRoundData()(uint80,int256,uint256,uint256,uint80)" \
  --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$FEED" "aggregator()(address)" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

### 4.2 Bridges

1. Classify the bridge as canonical or third-party. Name the basis.
2. On the destination chain, read the mint authority of the bridged
   representation. A third-party minter can inflate supply on that chain.
3. Confirm the destination representation is the asset the docs claim. A wrapper
   of a wrapper is a separate dependency.
4. Record the pause authority and the upgrade authority of the bridge endpoint.

Each chain in the bridge path gets its own pin. See `chains.md`.

### 4.3 APIs and keepers

An offchain dependency cannot be proven live by a website response alone.

1. Identify the address that submits the keeper transactions.
2. Read the block number of its last successful onchain action before the pin.
   That block is the liveness evidence.
3. Compute the gap in blocks and in hours.
4. Read the gas balance. A funded idle keeper differs from an unfunded one.
5. State the holder effect when the keeper stops: rewards stall, prices go stale,
   redemptions block.

Read the balance with `cast balance` and the nonce with `cast nonce` at the pin.
Nonce plus balance is weak liveness. The last decoded call to the target system
is strong liveness.

### 4.4 Lending systems and collateral

1. Confirm that the market lists the exact target address.
2. Read the LTV, the liquidation threshold, and the reserve caps.
3. Read the oracle source the market uses. It is often not the source the project
   cites.
4. Trace the liquidation path. Name the venue that liquidators sell into.
5. State the reflexive risk: a thin venue plus a high LTV means liquidations move
   the price they depend on.

### 4.5 Redemption dependencies

1. Name the contract that pays the redemption.
2. Read the balance of the paying asset at the pin.
3. Read the redemption authority, the pause flag, and any queue or delay.
4. Compare the outstanding claim size to the reserve balance at the pin.
5. State whether redemption is contract-enforced or promise-based. A promise is
   not an enforceable right.

## 5. Assess source correspondence

1. Fetch the verified source, when the explorer has it. Record the compiler
   version, the optimizer setting, the optimizer runs, and the EVM version.
2. Build the source locally with the recorded settings.
3. Compare the local runtime to the onchain runtime. Write the onchain runtime to
   a file with `cast code "$UTILITY" --block "$PIN_BLOCK"` and diff the hex.
4. When the bytes differ, isolate the differences. Immutable values and the
   trailing CBOR metadata hash are accepted differences. List them explicitly.
5. When differences remain outside those two categories, the deployed code does
   not correspond to the source. Record that as a proven fact and stop treating
   the source as the decoding basis.
6. When no verified source exists, say so. Do not describe unverified runtime as
   if you read its source. Escalate to the bytecode ladder in `deep-tracks.md`.

## 6. Assess builds, tests, audits, and release controls

1. Check for a reproducible build recipe: pinned compiler, pinned dependencies, a
   documented command. Record whether you reproduced the runtime.
2. Check for tests that cover the privileged paths. Absent tests are an unknown,
   not a defect claim.
3. For each audit, record the auditor, the report date, the commit hash in scope,
   and the addresses in scope.
4. Compare the audited commit to the deployed runtime. An audit of a different
   commit does not cover the deployment.
5. An audit of the token contract does not cover the reward layer, the staking
   layer, the oracle, or the bridge. Name the uncovered components.
6. Record release controls: who can deploy, who holds the deployer key, whether
   upgrades pass a timelock, and whether a public changelog exists.

## 7. Compare disclosure to observed behavior

Work line by line. Record each claim, the observed result, and one verdict:
confirmed, contradicted, or unknown.

| Doc claim | Where stated | Observed at pin | Verdict |
| --- | --- | --- | --- |
| "Ownership renounced" | site FAQ | `owner()` returned a live EOA | contradicted |
| "Audited" | landing page | audit covers commit not deployed | unknown |

A contradiction is a disclosure finding, not proof of intent. See
`attribution.md`.

## 8. What appearances do not establish

State this in the report when appearance-based arguments come up:

- Polished marketing does not establish safety.
- A copied template does not establish fraud. Forks are normal practice.
- Awkward or unusual code does not establish incompetence or malice.
- Generated-looking code does not establish AI authorship. Never claim authorship
  from style.
- A missing website does not establish abandonment. Use onchain liveness.

Rate the code by what it permits, not by how it reads.

## Traps

1. Reading a getter without a block pin. State drifts between calls. Pass
   `--block "$PIN_BLOCK"` on every read.
2. Trusting a docs address. Verify the address from runtime or storage.
3. Treating a similar token as the target. Compare all 20 bytes.
4. Calling an immutable linkage safe while the contract sits behind a proxy.
5. Reading a Chainlink proxy and reporting the proxy owner as the feed owner.
6. Treating a website 200 response as keeper liveness.
7. Treating an audit PDF as coverage without checking the commit and addresses.
8. Reporting an RPC timeout as a missing dependency. It is a coverage limitation.
9. Claiming bytecode equivalence without listing the accepted differences.
10. Rating a restricted or tokenized-stock quote asset as neutral. It is an
    external dependency with its own control surface. See `chains.md`.

## Bounded conclusions

Use these sentence templates. Keep the pin and the basis inside the sentence.

- "At block {pin}, {utility} returned {target} from `stakingToken()`. The
  advertised staking utility is token-linked at the pin."
- "At block {pin}, {utility} held no runtime code. The advertised {claim} was not
  live at the pin."
- "{authority} can change the token linkage in {utility} through `{setter}` with
  no timelock. The utility is revocable by one actor."
- "Feed {feed} last updated {n} seconds before the pin. The documented heartbeat
  is unknown. Staleness bounds are unknown."
- "The audit covers commit {hash}. The deployed runtime does not match that
  commit. Audit coverage of the deployment is unknown."
- "Redemption is promise-based. No contract at the pin obliges any party to pay.
  The holder right is not enforceable."
- "The documentation states {claim}. The observed behavior was {observation}.
  This is a disclosure contradiction, not evidence of intent."

## Unknown if incomplete

Report these as "unknown" and name the missing artifact:

- The consuming contract was not identified. Utility linkage is unknown.
- The storage layout was unavailable. The linkage basis is unknown.
- The change authority did not resolve. Revocability is unknown.
- The oracle heartbeat was not documented. Staleness bounds are unknown.
- The bridge minter on the destination chain was not read. Destination supply
  control is unknown.
- The keeper's last action was not found in the scanned range. Liveness is
  unknown, and the report must state the scanned range.
- The local build did not run. Source correspondence is unknown.
- The audit scope did not name addresses. Coverage is unknown.

An unknown lowers confidence in the rating. It never counts as a pass.
