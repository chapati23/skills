# SYNTHETIC FIXTURE report (not a real token)

## Verdict

NO-GO under a requirement for holder-sized exit; canonical LP principal is locked at the pin but side-pool custody is unknown.

```target-integrity
chain_id: 31337
address: 0x9999999999999999999999999999999999999999
symbol: SYN
block_number: 1234567
block_hash: 0x7f3a7f3a7f3a7f3a7f3a7f3a7f3a7f3a7f3a7f3a7f3a7f3a7f3a7f3a7f3a7f3a
no_real_signing: true
no_broadcast: true
simulation_used: false
```

## Ratings

```ratings
token_controls: low | none | n/a | high | runtime at pin | pin
canonical_lp_principal_custody: low | none | n/a | high | locker reads at pin | pin
side_pool_removal_risk: unknown | unknown | unknown | low | 50k blocks of factory logs | pin
sellability_exit_depth: high | high | certain at tested sizes | high | three sizes | pin
current_concentration: unknown | unknown | unknown | none | none | pin
historical_launch_integrity: unknown | unknown | unknown | none | none | n/a
admin_treasury_reward_custody: moderate | moderate | requires 2 of 3 signers | high | Safe reads at pin | pin
reward_accounting_liveness: unknown | n/a | n/a | n/a | n/a | n/a
utility_redemption_rights: unknown | n/a | n/a | n/a | n/a | n/a
external_dependencies: unknown | n/a | n/a | n/a | architecture pass | pin
development_disclosure: unknown | unknown | unknown | low | none | pin
```

## Main reasons

1. F-02, F-03: the locker holds the canonical position with no upgrade or arbitrary-call path.
2. F-04, F-05: a historical sell executed, but a top-5 holder exit degrades 38% at the pin.
3. F-01: no privileged token selectors; F-06: the multisig is 2 of 3.

## Coverage limitations

| Kind | Description | Affected checks |
| --- | --- | --- |
| rate_limit | Public RPC limited eth_getLogs to 50k-block windows. | C-03 |

## Finding-to-evidence ledger

| ID | Proposition | Chain | Address | Pin or tx | Artifact | Decoding basis | Type | Confidence | Alternatives | Coverage | Stale when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| F-01 | Token runtime dispatcher reaches no mint, pause, blacklist or upgrade function and contains no DELEGATECALL; owner() reverts (no Ownable slot). | 31337 | 0x1000000000000000000000000000000000000001 | 1234567 | artifacts/token-code.hex; artifacts/token-disasm.txt; selectors.json | disassembly of the dispatcher (every reachable selector enumerated), opcode scan for DELEGATECALL, EIP-1967 slot reads, owner() eth_call revert | runtime | strong | Non-standard dispatch could hide a path; no verified source to confirm the disassembly. | Full runtime at pin disassembled; EIP-1967 slots read. | Any code change at the address (not possible without selfdestruct/CREATE2 redeploy). |
| F-02 | Canonical LP position is held by the locker; locker owner is the multisig; unlock time is after the pin. | 31337 | 0x3000000000000000000000000000000000000003 | 1234567 | artifacts/locker-reads.json | eth_call owner(), unlockTime(), ownerOf(tokenId) | rpc-call | proven | Locker could be upgradeable; see F-03. | Reads at pin only. | Unlock time passes or locker code changes. |
| F-03 | Locker runtime dispatcher reaches no upgrade, arbitrary-call, rescue or early-withdraw function and contains no DELEGATECALL; EIP-1967 slots are empty. | 31337 | 0x3000000000000000000000000000000000000003 | 1234567 | artifacts/locker-code.hex; artifacts/locker-disasm.txt | disassembly of the dispatcher (every reachable selector enumerated), opcode scan for DELEGATECALL and SELFDESTRUCT, EIP-1967 slot reads | runtime | strong | Non-standard dispatch could hide a path; no verified source to confirm the disassembly. | Full runtime at pin disassembled; no verified source. | Never for this runtime hash. |
| F-04 | A historical sell of 1e21 units executed successfully with quote-asset delta matching the Swap event. | 31337 | 0x2000000000000000000000000000000000000002 | 0x9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c9c | artifacts/tx-sell.receipt.json | Swap event decode + seller balance delta | receipt | proven | Proves execution at that historical state only. | One transaction. | Immediately; historical evidence. |
| F-05 | Quoted exit of top-5 holder size degrades 38% versus spot at the pin. | 31337 | 0x2000000000000000000000000000000000000002 | 1234567 | artifacts/quotes.json | quoter eth_call at pin, decoded uint256 amountOut | rpc-call | strong | Quoter ignores transfer tax; token has none (F-01). | Sizes 1e18, 1e21, 5e24. | Any pool state change. |
| F-06 | Multisig threshold is 2 of 3 signers. | 31337 | 0x4000000000000000000000000000000000000004 | 1234567 | artifacts/safe-reads.json | getOwners(), getThreshold() eth_call | rpc-call | proven | None. | Reads at pin. | Owner set changes. |

