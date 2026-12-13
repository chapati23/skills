# Local fork simulation

Load when: a finding needs a write, a state change, or an executed transaction to settle it.

Every result from this reference is a counterfactual. Label it with the fork pin in every place it appears.

## Minimum evidence

- F-L1 fork verification: chain ID, pinned block number, pinned block hash from the fork, fork endpoint, and the `anvil_nodeInfo` response.
- F-L2 account provenance: every account used, labeled synthetic (anvil dev account) or impersonated (real-chain address via `anvil_impersonateAccount`), with the impersonated list copied into `simulation.impersonated_accounts`.
- F-L3 the exact commands run, in order.
- F-L4 the receipt for every simulated transaction: hash, status, gas used.
- F-L5 balance readings before and after each simulated transaction, for every asset that matters to the conclusion.
- F-L6 decoded events from each receipt.
- F-L7 divergence notes: every reason the fork may not match the real chain.
- F-L8 the completed safety checklist at the end of this file.

## 1. Hard rules

1. Simulate writes only on a disposable local fork. Never write against a public RPC.
2. Verify the fork before you trust any result. An unverified fork is not evidence.
3. Use two account kinds only, and record which one each transaction used. Synthetic accounts are the development accounts anvil prints at startup. Impersonated accounts are real-chain addresses driven with `anvil_impersonateAccount`; list every one in `simulation.impersonated_accounts`. Neither kind involves a real credential.
4. Never use a real private key. Never use a real seed phrase. Never read one from a file.
5. Never broadcast. Never sign a transaction for a public network.
6. A fork runs on localhost only. Never point a simulation at a remote endpoint.
7. Discard the fork when the check ends. Do not reuse a fork across pins.
8. Label every output counterfactual.

## 2. Start the fork

Start anvil from a scratch directory that holds a two-line `foundry.toml`.
anvil resolves the alias `live` in `[rpc_endpoints]` and reads the URL from
`ETH_RPC_URL`. The process arguments show only `live`.

```bash
FORK_DIR=$(mktemp -d)
cat > "$FORK_DIR/foundry.toml" <<'EOF'
[rpc_endpoints]
live = "${ETH_RPC_URL}"
EOF
(cd "$FORK_DIR" && anvil --fork-url live --fork-block-number "$PIN_BLOCK" --port 18545)
```

The quoted `'EOF'` stops the shell from expanding the variable. anvil expands
it when it reads the file. anvil 1.9.0 reads `foundry.toml` only from the
directory where it starts. It does not search parent directories, even inside a
git repository. The subshell starts anvil in `$FORK_DIR` and leaves your
working directory unchanged, so later relative paths stay where they were.
Delete `$FORK_DIR` when you discard the fork.

An anvil that does not resolve the alias fails at start. anvil 1.9.0 started
from another directory reports `failed to fetch network chain ID` and reads
`live` as a file path. Start it from `$FORK_DIR`. anvil gives the same error
when `ETH_RPC_URL` is unset, and `the RPC URL is empty` when it is empty.
Confirm that the variable is exported and not empty (`chains.md`, section 1). If it
still fails, upgrade Foundry. Pass the URL as an argument only when the URL
holds no key or the machine has no other users.

Set `FORK_RPC=http://127.0.0.1:18545` for every later command.

Do not run the fork on port 8545. When `ETH_RPC_URL` is unset, `cast` reports
nothing. It reads `eth_rpc_url` from a `foundry.toml` in the working directory
or a parent directory, and otherwise `http://localhost:8545` (`chains.md`,
section 1). A live-chain command in a shell without the variable could then
read the fork.

Two forks cannot share a port. Start a second fork at the same time on another
free port, such as 18546, with `ETH_RPC_URL` set to that chain's endpoint. Set
its own `FORK_RPC` to the matching URL for the commands against that fork.

An agent runtime can start each command in a new shell. Then `FORK_DIR`,
`FORK_RPC` and `ETH_RPC_URL` do not carry over. Set them, or source the file
that sets them, in each command.

Every command against the fork passes `--rpc-url "$FORK_RPC"`. The flag
overrides `ETH_RPC_URL`. A fork command without it reads the live chain.
A local fork URL holds no key, so it can stay on the command line.

Notes:

- `--fork-block-number` must equal the pin in the target packet. A fork at head is not pinned and produces results you cannot reproduce.
- Each chain gets its own pin and its own fork. Do not mix chains in one fork.
- Run anvil in the background and capture its output. The startup banner lists the development accounts and the fork block.
- The startup banner prints the fork endpoint. anvil 1.9.0 printed only the scheme, host and port in a test. Redact the banner like other command output before you record it.

## 3. Verify the fork

Run all four checks. Record every result as F-L1. Stop if any check fails.

```bash
# 1. Chain ID matches the target chain.
cast chain-id --rpc-url "$FORK_RPC"

# 2. The pinned block hash matches the target packet.
cast block "$PIN_BLOCK" --rpc-url "$FORK_RPC" --json | jq -r .hash

# 3. The endpoint is local.
echo "$FORK_RPC"   # must be http://127.0.0.1 or http://localhost

# 4. The node is anvil.
cast rpc anvil_nodeInfo --rpc-url "$FORK_RPC"
```

Check 2 is the one that matters most. A block hash that differs from the pinned hash means the fork loaded a different state. Every result from that fork is invalid.

Also confirm one anchor value. Read a balance or a storage slot that you already read on the public RPC at the pin, and confirm the fork returns the same value.

## 4. Fund and impersonate

```bash
cast rpc anvil_impersonateAccount "$HOLDER" --rpc-url "$FORK_RPC"
cast rpc anvil_setBalance "$HOLDER" 0xde0b6b3a7640000 --rpc-url "$FORK_RPC"
cast send "$TARGET" "someFunction()" --from "$HOLDER" --unlocked --rpc-url "$FORK_RPC"
cast rpc anvil_stopImpersonatingAccount "$HOLDER" --rpc-url "$FORK_RPC"
```

Rules:

- `anvil_setBalance` funds gas only. Do not use it to fabricate a token balance for a sellability claim, because a fabricated balance is not the holder's real position.
- `anvil_setStorageAt` can rewrite token balances. Use it only to build a scenario you label as constructed. Never present a constructed balance as an observed holding.
- Take a snapshot before a scenario and revert after it, so scenarios do not contaminate each other.

```bash
SNAP=$(cast rpc evm_snapshot --rpc-url "$FORK_RPC")
# ... run the scenario ...
cast rpc evm_revert "$SNAP" --rpc-url "$FORK_RPC"
```

## 5. Procedure: buy-then-sell round trip

This measures the transfer tax and detects a one-way gate.

1. Snapshot the fork.
2. Use a development account with no history against the token.
3. Read the account's quote-asset balance and token balance.
4. Buy the token through the canonical route. Record the receipt and the token balance delta.
5. Compute the buy tax: the amount the pool sent, minus the amount the account received, divided by the amount the pool sent.
6. Approve the router for the received token amount.
7. Sell the entire received amount through the same route. Record the receipt.
8. Read the quote-asset balance after. Compute the round-trip loss.
9. Compute the sell tax from the `Transfer` logs in the sell receipt.
10. Revert the snapshot.

Report buy tax and sell tax separately. Report the round-trip loss including the pool fee. State the gas used, but keep it out of the tax number.

A sell that reverts here is a finding. Record the exact revert reason.

## 6. Procedure: holder-sized sell

This tests exit depth at a real position size.

1. Snapshot the fork.
2. Pick a top holder from the concentration work. Confirm the holder's real balance at the pin on the fork with `balanceOf`.
3. Check the holder's runtime with `cast code`. Impersonate the holder directly only when it is an EOA. When the holder is a contract (Safe, locker, vault, pool, position manager), impersonating it originates calls the contract may have no path to make, so the result proves nothing about custody. Instead, drive the contract through its real authorization path (for a Safe: impersonate the owner keys and call `execTransaction` at the real threshold; for a locker or vault: call its documented withdraw or sell function as its owner), or record the holder-sized exit as not simulatable. Fund gas with `anvil_setBalance`.
4. Approve the router.
5. Sell the full balance, or the size stated in the decision question.
6. Read the holder's quote-asset balance before and after. The delta is the realized proceeds.
7. Compare the realized proceeds against the quote from `sellability.md`. Explain any gap using the pool fee, the transfer tax, and the route.
8. Revert the snapshot.

Do not fabricate the balance. The point of this check is that the position is real.

## 7. Procedure: administrator-path counterfactual

This demonstrates that a control path is executable. It does not predict that anyone will use it.

1. Snapshot the fork.
2. Impersonate the exact administrator resolved in `token-controls.md`: the owner, the role holder, the Safe, or the timelock.
3. Call the control path. Examples are `pause()`, `setBlacklist(address,bool)`, `setFee(uint256)`, `decreaseLiquidity(...)`, and `upgradeTo(address)`.
4. Record the receipt and the state change.
5. Re-run the sell from section 5 and record the new outcome.
6. Revert the snapshot.

Write the finding in this form: "The path is executable by <ADDRESS> at the pinned block. This demonstrates capability, not intent."

For a timelock, note that impersonating the timelock skips the delay. State the real delay next to the result.

For a Safe, note that impersonating the Safe skips the signature threshold. State the real threshold next to the result.

## 8. Procedure: redemption or claim counterfactual

Use this when the token promises a redemption, a claim, or a backing asset.

1. Snapshot the fork.
2. Impersonate a real holder with a real balance.
3. Call the redemption or claim path.
4. Confirm the receipt status is 1.
5. Read the balance of the asset the holder is supposed to receive, before and after.
6. Confirm the delta is non-zero and matches the promised ratio.
7. Revert the snapshot.

A success flag is not enough. An emitted event is not enough. The balance delta of the intended underlying asset is the evidence.

## 9. Trace a transaction

Use `cast run` against the fork to see the full call tree.

```bash
cast run "$TX_HASH" --rpc-url "$FORK_RPC" --trace-printer
```

`cast run` also works against a public RPC for a historical transaction, if the node supports tracing. Use it to find which contract reverted and which contract took the difference in a taxed transfer.

Raw alternative: `debug_traceTransaction`, when the node exposes it. Many public endpoints do not. That is a coverage limitation, not a finding.

## 10. What to record

For every simulation, write these into the evidence ledger.

- The fork pin: chain ID, block number, block hash, and UTC timestamp.
- The full command list, in order. Commands name the fork endpoint as `$FORK_RPC`. Record the live endpoint by its host only.
- Every receipt: hash, status, gas used, and the block number on the fork.
- Every balance reading, before and after, with the asset and the decimals.
- Every decoded event from every receipt.
- Every revert reason, in full.
- The snapshot and revert points.

Set the evidence type to `simulation-counterfactual` for every row that came from a fork.

## 11. Divergence limits

Fork state can differ from the real chain. Name every applicable limit in the report.

- **Oracle staleness.** A fork holds oracle values from the pin. Logic that checks a price age can behave differently after fork time advances.
- **Time-dependent logic.** Vesting, cooldowns, and unlock checks read `block.timestamp`. Advancing time on the fork changes outcomes. State any time advance you made.
- **Block number semantics on L2.** On Arbitrum-stack chains, `block.number` reports an L1-derived value, not a local sequencer count. Contracts that meter by block behave differently on a fork.
- **Chain precompiles and predeploys.** Arbitrum precompiles and OP-stack predeploys may be absent or inert on the fork. A call into one can revert on the fork and succeed on chain, or the reverse.
- **Sequencer behavior.** L2 fee markets, batch posting, and sequencer-only functions do not exist on a local fork.
- **Mempool and ordering.** A fork has no competing transactions. Real execution faces sandwiching and front-running that a fork does not show.
- **Missing archive state.** A fork of a pruned node can fail to load historical storage on demand. Watch for calls that revert with a state-not-available error.
- **Impersonation bypass.** Impersonation skips signature checks, thresholds, and delays. State each bypass next to the result.

Any divergence you cannot rule out downgrades the result from proven to counterfactual with a stated caveat.

## Traps

- A fork at head is not pinned and cannot be reproduced. Always pass `--fork-block-number`.
- A matching chain ID with a mismatched block hash means the wrong state. Check both.
- `anvil_setStorageAt` makes any claim provable. A constructed state proves nothing about the real chain.
- A receipt with status 1 does not prove value moved. Read balances.
- Reusing one fork across scenarios lets an earlier state change leak into a later result.
- A revert on the fork can come from a missing precompile rather than from the token.
- Gas numbers from a fork are indicative. L2 gas accounting differs.
- A simulated administrator action shows capability. Do not report it as an expected event.
- Impersonating a contract-held position and calling `approve` or a router from it bypasses the contract's own custody logic. Such a result does not show the position is sellable.

## Bounded conclusions

- "On a verified local fork at block <PIN>, a round trip of <AMOUNT> lost <PERCENT>. Buy tax <X> percent, sell tax <Y> percent, pool fee <Z> percent. This result is counterfactual (F-L4, F-L5)."
- "On a verified local fork at block <PIN>, the holder <ADDRESS> sold <AMOUNT> and received <PROCEEDS>. The realized proceeds match the pinned quote within <PERCENT>. This result is counterfactual (F-L5)."
- "The administrator <ADDRESS> executed `setBlacklist(address,bool)` on a verified local fork at block <PIN>. A later sell from the blacklisted address reverted with <REASON>. The path is executable. This demonstrates capability, not intent (F-L4)."
- "The redemption path returned status 1 but the holder's <ASSET> balance did not change. The redemption did not deliver the underlying asset in this simulation (F-L5)."
- "Unknown because the fork block hash did not match the pinned block hash, so no simulation result is admissible."

## Unknown if incomplete

- Every simulation result stays unknown when any of the four fork verification checks failed.
- Tax measurement stays unknown when the round trip could not complete and no historical receipt supplied the numbers.
- Holder-sized exit stays unknown when the impersonated holder's balance on the fork did not match the balance at the pin.
- An administrator path stays unknown when the call reverted for a reason you could not attribute to the token or to the fork.
- Redemption stays unknown when the intended underlying asset could not be identified.
- Report a limitation, not a pass, when anvil is unavailable or the fork could not start.

## Safety checklist

Copy this block into the report, filled in, whenever a fork was used or considered.

```
Simulation used: yes/no
Fork verified: yes/no
  chain id match: yes/no
  pinned block hash match: yes/no
  endpoint is localhost: yes/no
  anvil_nodeInfo present: yes/no
Synthetic dev accounts used: yes/no
Impersonated real-chain accounts: none, or the list (also in simulation.impersonated_accounts)
No real credentials: yes
No real signing: yes
No broadcast: yes
Constructed state used: yes/no (list every anvil_setStorageAt)
Time advanced on fork: yes/no (state the advance)
Fork pin: chain <ID>, block <N>, hash <H>, <UTC timestamp>
```

A "no" on fork verification invalidates every simulation result in the report. Say so in the findings, and mark those findings unknown.
