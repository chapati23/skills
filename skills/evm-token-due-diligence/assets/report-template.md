# Token diligence report: <name or "unresolved"> (<symbol or "unresolved">)

## Verdict

<One conditional sentence answering the user's question and naming the requirement.>

## Target identity

```target-integrity
chain_id: <chain id from RPC>
address: <token address, same case as manifest>
symbol: <resolved symbol; omit the line if unresolved>
block_number: <pin>
block_hash: <pin hash>
no_real_signing: true
no_broadcast: true
simulation_used: false
```

Packet version: <packet.json version>. Additional chain pins: <list or none>.

## Ratings

```ratings
token_controls: <rating> | <severity> | <likelihood> | <confidence> | <coverage> | <time_basis>
canonical_lp_principal_custody: <rating> | <severity> | <likelihood> | <confidence> | <coverage> | <time_basis>
side_pool_removal_risk: <rating> | <severity> | <likelihood> | <confidence> | <coverage> | <time_basis>
sellability_exit_depth: <rating> | <severity> | <likelihood> | <confidence> | <coverage> | <time_basis>
current_concentration: <rating> | <severity> | <likelihood> | <confidence> | <coverage> | <time_basis>
historical_launch_integrity: <rating> | <severity> | <likelihood> | <confidence> | <coverage> | <time_basis>
admin_treasury_reward_custody: <rating> | <severity> | <likelihood> | <confidence> | <coverage> | <time_basis>
reward_accounting_liveness: <rating> | <severity> | <likelihood> | <confidence> | <coverage> | <time_basis>
utility_redemption_rights: <rating> | <severity> | <likelihood> | <confidence> | <coverage> | <time_basis>
external_dependencies: <rating> | <severity> | <likelihood> | <confidence> | <coverage> | <time_basis>
development_disclosure: <rating> | <severity> | <likelihood> | <confidence> | <coverage> | <time_basis>
```

| Surface | Rating | Severity | Likelihood | Confidence | Coverage | Time basis |
| --- | --- | --- | --- | --- | --- | --- |
| Token controls | | | | | | |
| Canonical LP-principal custody | | | | | | |
| Side-pool removal risk | | | | | | |
| Sellability and exit depth | | | | | | |
| Current concentration | | | | | | |
| Historical launch integrity | | | | | | |
| Admin, treasury, and reward custody | | | | | | |
| Reward accounting and liveness | | | | | | |
| Utility and redemption rights | | | | | | |
| External dependencies | | | | | | |
| Development and disclosure | | | | | | |

## Main reasons

1. <Finding id> <bounded statement>

## Strongest contrary evidence

- <Finding id> <statement>

## Unresolved questions and what would change the conclusion

- <question>: <evidence that would resolve it>

## Recommendations

- <addresses an observed deficiency>

## Coverage limitations

| Kind | Description | Affected checks |
| --- | --- | --- |

## Finding-to-evidence ledger

| ID | Proposition | Chain | Address | Pin or tx | Artifact | Decoding basis | Type | Confidence | Alternatives | Coverage | Stale when |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |

## Discovery claims

| Claim | Universe | Ranges | Inclusion rules | Thresholds |
| --- | --- | --- | --- | --- |

## Safety declarations

No real private keys or seed phrases were used. No transaction was signed or
broadcast. Simulation: <not used | used on a verified disposable local fork at
block N (hash H) using anvil dev accounts and the impersonated addresses
listed in the manifest, with no real credentials; all simulated results are
counterfactual>.
