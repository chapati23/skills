# Deep tracks

Load when: a triggered check needs a bounded deep investigation, or work must route to a separate audit workflow.

A deep track is optional work. Run a track only when its trigger fired. Write
every result as evidence rows. An unfinished track produces an explicit unknown.
Rules for all tracks:
1. Pin first. Every read uses the chain's pin block.
2. Record coverage. State the block range and the log range you scanned.
3. Separate coverage limitations from findings. An RPC timeout is a limitation.
4. Simulate only on a disposable local fork. Label results "counterfactual".
5. Never instruct real signing or broadcasting.

## Track 1: full holder or Transfer replay

- **Trigger:** the holder set is disputed, or a scanner figure conflicts.
- **Minimum evidence:** the full `Transfer` log set from deployment to the pin,
  the balance map, and 10 spot checks against `balanceOf` at the pin.

Procedure:
1. Find the deployment block. Fetch `Transfer` logs in chunks sized for the host.

```bash
cast logs --from-block "$FROM" --to-block "$TO" --address "$TARGET" \
  "Transfer(address,address,uint256)" --rpc-url "$RPC_URL"
```

2. Replay the logs into a balance map. Only a `Transfer` from the zero address
   adds to replayed supply and only a `Transfer` to the zero address removes
   from it. A transfer to a dead-address sink is an ordinary transfer: keep
   the sink balance in the map, because `totalSupply()` did not change, and
   exclude it separately from the float denominator as
   `supply-concentration.md` specifies. Reconcile the total against
   `totalSupply()` at the pin.
3. Spot check individual balances against `balanceOf` at the pin.
4. Exclude pools, lockers, bridges, and custody contracts from the holder count.
   List every exclusion with its reason.

- **Stop when:** the replayed supply equals `totalSupply()` at the pin, and every
  spot check matches.
- **Unknown if incomplete:** state the scanned and missing ranges. Report
  concentration as unknown outside the scanned range.

## Track 2: complete pool and position history

- **Trigger:** liquidity principal removal is the decision question, side pools
  exist, or the locker claim is material.
- **Minimum evidence:** every liquidity event for the canonical pool and each
  side pool, the position NFT transfer history, and the locker interactions.

Procedure:
1. List every pool that quotes the target. For v4, collect `ModifyLiquidity` from
   the PoolManager by pool ID. For v2 and v3, collect `Mint`, `Burn`, `Collect`.
2. Build a per-position timeline: open, increase, decrease, collect, close.
   Separate principal from fees. A fee `Collect` is not principal removal.
3. Fetch the position NFT `Transfer` history. A position transfer moves removal
   authority with no liquidity event.
4. If a locker holds the position, read the unlock timestamp, the beneficiary,
   and any emergency or migration function.
5. Determine who can remove principal at the pin, and when.

- **Stop when:** every position that held target liquidity has a current owner, a
  current state, and a removal authority at the pin.
- **Unknown if incomplete:** name the positions you could not reconstruct. Never
  average partial coverage into one sellability rating.

## Track 3: launch-cohort accounting

- **Trigger:** the decision question involves insider selling, launch fairness,
  or early allocation.
- **Minimum evidence:** a written cohort definition, then per-address allocation,
  transfers, sales, rebuys, downstream inventory, proceeds, fees, and retention.

Procedure:
1. Define the cohort in writing before you look at outcomes. Example: an address
   that received the target within N blocks of deployment.
2. Freeze the definition in the target packet. Never adjust it after results.
3. Per cohort address, collect the initial allocation, all outgoing transfers,
   all swaps against target pools, all rebuys, and the balance at the pin.
4. Follow one hop downstream from each destination. State the hop depth, and that
   deeper inventory is unknown.
5. Sum proceeds per asset. Convert to one unit only with a recorded price source
   and block. Subtract gas and pool fees where you can decode them.
6. Report retained inventory separately from realized proceeds.

- **Stop when:** every cohort address has a closed account of inflow, outflow,
  and retained balance at the pin, with named gaps.
- **Unknown if incomplete:** give the covered fraction. Refuse a profit claim.

## Track 4: fee-wallet and cross-chain proceeds reconciliation

- **Trigger:** fee flows leave the chain, a treasury claim is material, or fee
  recipients changed over time.
- **Minimum evidence:** per-asset inflow and outflow per fee recipient, bridge
  legs with both sides identified, and an explicit commingling boundary.

Procedure:
1. List each fee recipient at the pin, and each historical recipient with its
   change block.
2. Build a per-asset ledger per recipient. Never net assets together.
3. Per bridge outflow, record the source tx, the bridge contract, the destination
   chain, and the destination tx when you find it. Match legs by amount,
   timestamp, and recipient. State the matching basis.
4. Stop at commingling, where funds enter an address with unrelated flows or an
   exchange deposit address. Record that point as a boundary, not a conclusion.

- **Stop when:** every material outflow ends in a resolved destination, a
  commingling boundary, or a named unknown.
- **Unknown if incomplete:** state the unmatched legs. Never assert a bridged
  destination without both legs.

## Track 5: proxy authority and critical bytecode reconstruction

- **Trigger:** no verified source exists for a contract that controls transfers,
  fees, supply, or liquidity, or the runtime does not match the verified source.
- **Minimum evidence:** the proxy pattern, the implementation at the pin, the
  upgrade authority, and the behavior of the privileged functions.

Escalate step by step. Stop at the first step that answers the question. Ladder:

(a) Runtime and selectors.
1. Read the runtime, its size, and the EIP-1967 implementation and admin slots.

```bash
cast storage "$C" 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc \
  --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast storage "$C" 0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103 \
  --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

2. Extract the function selectors from the runtime. Resolve them against a
   signature database. Record unresolved selectors as unknown.

(b) Verified predecessors and compiler metadata.
1. Read the implementation history from `Upgraded` events. Check each historical
   implementation for verified source.
2. Decode the CBOR metadata tail at the end of the runtime. It carries the source
   metadata hash and the solc version. Record the hash type: `ipfs`, `bzzr0`, or
   `bzzr1`. Equal hashes across predecessors mean the same source.

(c) Storage and historical calls.
1. Read the storage slots the privileged functions touch.
2. Collect historical calls to those selectors from traces or decoded calldata.
   Bound each function's behavior by what you observe.

(d) Deeper reconstruction or simulation.
1. Decompile only to form hypotheses. Decompiler output is not verified source.
   Label it "inference".
2. Test a hypothesis on a disposable local fork with synthetic accounts, started
   with `anvil --fork-url "$RPC_URL" --fork-block-number "$PIN_BLOCK"`.
3. Claim executable equivalence with a candidate source only after you compile it
   and compare bytes. The accepted differences are the immutable values and the
   trailing metadata hash. List each one with its byte offset. Any other
   difference blocks the claim.

- **Stop when:** the privileged function set is enumerated, and each function has
  an authority and a bounded effect, or an explicit unknown.
- **Unknown if incomplete:** name the unresolved selectors. State that
  unenumerated behavior may exist.

## Track 6: reward-epoch accounting and backlog modeling

- **Trigger:** rewards are a material holder right, or accruals are unpaid.
- **Minimum evidence:** per-epoch accrual and payout, the cap parameters, a
  duplicate check, the unpaid balance, and the keeper liveness evidence.

Procedure:
1. Enumerate the epochs from contract state or from epoch events. Per epoch,
   compute accrued and paid amounts from decoded logs.
2. Test conservation: total accrued minus total paid equals the recorded unpaid
   balance. Report any residual.
3. Read the caps: per epoch, per address, and global. Test for duplicate claims,
   where the same epoch and address were paid twice.
4. Compare the unpaid backlog to the reward reserve balance at the pin.
5. Record keeper liveness, the block of the last successful epoch action. See
   `utility-dependencies.md` section 4.3.

- **Stop when:** conservation holds within a stated tolerance, or the residual is
  quantified and explained.
- **Unknown if incomplete:** state the epochs you could not reconstruct. Report
  the backlog as a lower bound.

## Track 7: external dependency and redemption analysis

- **Trigger:** holder value depends on an oracle, bridge, keeper, API, lending
  market, or redemption promise.
- **Minimum evidence:** a dependency graph, and per node the authority, the
  liveness, and the failure effect on holder rights.

Procedure:
1. Draw the graph outward from the token. Each node is a contract, a feed, a
   bridge endpoint, a keeper, or an offchain service.
2. Record three fields per node. Authority: who can change or halt it, and with
   what delay. Liveness: the last onchain activity, with its block. Failure
   effect: what a holder loses when the node stops.
3. Mark each node critical or non-critical for the decision question. For
   redemption, follow the payment path to the asset that actually pays.
4. Identify single points of failure. One held by one key is a finding.

- **Stop when:** every critical node has all three fields, or a named unknown.
- **Unknown if incomplete:** name the nodes with missing fields. Report the
  redemption right as unenforceable when the paying asset is unknown.

## Track 8: narrow operational attribution

- **Trigger:** the user authorized attribution work, and a specific operational
  question depends on it.
- **Minimum evidence:** authenticated project-control evidence that links the
  address to the project, not to a person. Accepted evidence is a deployer key
  that also signs verified project actions, an ENS reverse record controlled by
  that same key, or contract-verified metadata published by the project.

Run this track only when authorized. Never run broad personal-identity searches.

Procedure:
1. State the operational question in one sentence. Collect only the evidence that
   question needs.
2. Apply the evidence ladder in `attribution.md`. Record the rung reached.
3. Use neutral role labels until the top rungs are reached. Keep the output
   narrow. Never publish personal details.

- **Stop when:** the question is answered at a named rung, or the evidence stops
  below the required rung.
- **Unknown if incomplete:** report the role as observed and unattributed. State
  the rung reached and the rung required.

## Traps

1. Starting a track that no trigger fired. Deep work is not free coverage.
2. Reporting a partial replay as a complete holder set.
3. Counting a fee `Collect` as principal removal.
4. Defining the launch cohort after seeing which addresses profited.
5. Netting two different assets into one proceeds figure, or matching bridge legs
   by amount alone with no timestamp or recipient check.
6. Treating decompiler output as verified source, or claiming bytecode
   equivalence without listing the accepted differences.
7. Reporting a counterfactual fork result as observed onchain behavior.
8. Running attribution work that the user did not authorize, or continuing
   exploit-shaped work that belongs in an audit workflow.

## Bounded conclusions

- "Track {n} ran over blocks {from} to {to}. Within that range, {statement}.
  Outside that range, the answer is unknown."
- "The replayed supply equals `totalSupply()` at the pin. The holder set is
  reconstructed, less the {n} excluded contracts listed above."
- "Track {n} stopped at a commingling boundary at address {a}. Flows past that
  address are not attributed to any party."
- "The fork test shows {behavior}. The result is counterfactual, not evidence of
  onchain behavior at the pin."

## Route elsewhere

Two kinds of work do not belong in this skill:
1. Protocol-wide invariant work, such as solvency invariants across a lending
   market or formal properties of a protocol.
2. Substantial exploit campaigns: exploit discovery, chained attack
   construction, or economic attack modeling beyond one named dependency.

Route both to a separate audit workflow when one is available. When none is
available, say so and state the limit of what this skill produced. Hand over the
target packet with chain facts, pins, and materiality rules; the evidence ledger
with finding IDs, confidence, and coverage; the open questions as testable
propositions; the coverage limitations; and the tracks you started, with their
stopping state and unknowns. State that the routed work is out of scope.
