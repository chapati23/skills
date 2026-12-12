# Token controls (Surface A)

Load when: you must state what privileged actors can change, mint, take, block, or tax on the target token and on every other privileged contract in its system.

## Minimum evidence

Produce these evidence rows before you rate this surface. Each row binds to the pin in the target packet.

- F-A1 runtime hash of the address in the target packet, and of the implementation if the address is a proxy.
- F-A2 proxy shape: EIP-1967 implementation, EIP-1967 admin, EIP-1967 beacon, UUPS, diamond, or none.
- F-A3 upgrade authority: the exact address that can replace the runtime, or "no upgrade path found in the deployed runtime".
- F-A4 owner and role holders: `owner()`, `pendingOwner()`, and every AccessControl role hash observed with its members.
- F-A5 administrator shape: EOA, Safe with owner set and threshold, timelock with minimum delay and role holders, or unknown.
- F-A6 supply controls: mint, burn-from-others, rebase, and direct balance write paths present or absent in the runtime.
- F-A7 transfer controls: pause, blacklist, whitelist, cooldown, maximum transaction, maximum wallet, trading gate.
- F-A8 value extraction: fee or tax parameters, current values, maximum settable values, and the recipient address.
- F-A9 external control: `delegatecall`, arbitrary `execute`, router or hook addresses the administrator can change.
- F-A10 the same rows for every other privileged contract in the system: reward layer, fee router, hook, locker, staking or vesting contract.

## 1. Freeze the code identity

Run these before any interpretation. Bind every result to the pin.

```bash
cast code   "$TOKEN" --rpc-url "$RPC_URL" --block "$PIN_BLOCK" > runtime.hex
cast keccak "$(cat runtime.hex)"
cast codesize "$TOKEN" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

Raw JSON-RPC alternative: `eth_getCode` with the pinned block number.

Record the runtime hash in the target packet. An empty runtime means the address is an EOA or an undeployed address. State that as a finding, not as an error.

## 2. Resolve the proxy shape

Read the three EIP-1967 slots. Each slot is `keccak256(<label>) - 1`. The preimages were verified with `cast keccak`.

- implementation `0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc`
- admin `0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103`
- beacon `0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50`

```bash
cast storage "$TOKEN" 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast storage "$TOKEN" 0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103 --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast storage "$TOKEN" 0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50 --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

Raw alternative: `eth_getStorageAt` with the same slot and block.

Then classify.

1. A non-zero implementation slot means a transparent or UUPS proxy. Repeat step 1 on the implementation address.
2. A non-zero admin slot names the proxy administrator. Repeat step 5 on that address.
3. A non-zero beacon slot means a beacon proxy. Call `implementation()` on the beacon, then read the beacon `owner()`.
4. A zero implementation slot does not prove immutability. Check for `proxiableUUID()` `0x52d1902d`, a diamond `facets()` surface, and any non-standard implementation slot found by scanning storage slots 0 to 20.

Then decide the upgrade authority. For a transparent proxy, the EIP-1967 admin can replace the runtime. For UUPS, the implementation itself gates `upgradeTo(address)` `0x3659cfe6` and `upgradeToAndCall(address,bytes)` `0x4f1ef286`. Read the modifier target in the verified source, or resolve the authority by simulation on a local fork. See `local-fork.md`.

Also check redeploy patterns. A `selfdestruct` opcode in the runtime plus a CREATE2 deployment allows an administrator to replace code at the same address on chains where `SELFDESTRUCT` still clears code. Record the deployment transaction and the deployer from the target packet. State the chain's current `SELFDESTRUCT` semantics as an assumption, and mark it "Verify:" if you cannot confirm the chain's active hard fork.

## 3. Scan the selector surface

A 4-byte scan of the runtime is a discovery step. It finds selectors that appear as PUSH4 constants in the dispatcher. It does not prove that a function is reachable, that it is permissioned, or that it does what its name suggests.

```bash
cast code "$TOKEN" --rpc-url "$RPC_URL" --block "$PIN_BLOCK" \
  | grep -o -E '63[0-9a-f]{8}' | cut -c3- | sort -u
```

Match the results against this table. Each selector was computed with `cast sig`.

| Selector | Signature | Class |
| --- | --- | --- |
| 0x40c10f19 | `mint(address,uint256)` | supply |
| 0xa0712d68 | `mint(uint256)` | supply |
| 0x9dc29fac | `burn(address,uint256)` | supply, seizure |
| 0x79cc6790 | `burnFrom(address,uint256)` | supply, seizure |
| 0x42966c68 | `burn(uint256)` | supply |
| 0x0ab114f9 | `rebase(int256)` | balance rewrite |
| 0xe30443bc | `setBalance(address,uint256)` | balance rewrite |
| 0xb2a02ff1 | `seize(address,address,uint256)` | seizure |
| 0xf3bdc228 | `destroyBlackFunds(address)` | seizure |
| 0x8456cb59 | `pause()` | transfer gate |
| 0x3f4ba83a | `unpause()` | transfer gate |
| 0x153b0d1e | `setBlacklist(address,bool)` | address gate |
| 0x44337ea1 | `addToBlacklist(address)` | address gate |
| 0xfe575a87 | `isBlacklisted(address)` | address gate |
| 0x8d1fdf2f | `freeze(address)` | address gate |
| 0x8a8c523c | `enableTrading()` | trading gate |
| 0x8f70ccf7 | `setTrading(bool)` | trading gate |
| 0x69fe0e2d | `setFee(uint256)` | tax |
| 0x0b78f9c0 | `setFees(uint256,uint256)` | tax |
| 0x437823ec | `excludeFromFee(address)` | tax exemption |
| 0xec28438a | `setMaxTxAmount(uint256)` | limit |
| 0x27a14fc2 | `setMaxWalletAmount(uint256)` | limit |
| 0x4fc3f41a | `setCooldown(uint256)` | limit |
| 0xc0d78655 | `setRouter(address)` | external control |
| 0x3659cfe6 | `upgradeTo(address)` | upgrade |
| 0x4f1ef286 | `upgradeToAndCall(address,bytes)` | upgrade |
| 0xd784d426 | `setImplementation(address)` | upgrade |
| 0x8f283970 | `changeAdmin(address)` | upgrade |
| 0x52d1902d | `proxiableUUID()` | upgrade marker |
| 0xb61d27f6 | `execute(address,uint256,bytes)` | arbitrary call |
| 0xac9650d8 | `multicall(bytes[])` | call batching |
| 0x57376198 | `rescueTokens(address,uint256)` | rescue |
| 0x9e281a98 | `withdrawToken(address,uint256)` | rescue |
| 0x01681a62 | `sweep(address)` | rescue |

The table is not exhaustive. Projects rename functions. Treat an empty scan result as "no listed selector matched", never as "no privileged function exists". Confirm each candidate with a real `eth_call` or with verified source.

Also search the runtime for the `DELEGATECALL` opcode `0xf4` and the `CALL` opcode `0xf1` inside the transfer path. A `delegatecall` in the transfer path lets a controlled address change every transfer rule without an upgrade.

## 4. Read the privilege graph

Call the ownership and role readers at the pin.

```bash
cast call "$TOKEN" "owner()(address)"        --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$TOKEN" "pendingOwner()(address)" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$TOKEN" "hasRole(bytes32,address)(bool)" 0x0000000000000000000000000000000000000000000000000000000000000000 "$CANDIDATE" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

`DEFAULT_ADMIN_ROLE` is `bytes32(0)`. Common role hashes, computed with `cast keccak`:

| Role | Hash |
| --- | --- |
| `MINTER_ROLE` | 0x9f2df0fed2c77648de5860a4cc508cd0818c85b8b8a1ab4ceeef8d981c8956a6 |
| `PAUSER_ROLE` | 0x65d7a28e3265b37a6474929f336521b332c1681b933f6cb9f3376673440d862a |
| `BURNER_ROLE` | 0x3c11d16cbaffd01df69ce1c404f6340ee057498f5f00246190ea54220576a848 |
| `UPGRADER_ROLE` | 0x189ab7a9244df0848122154315af71fe140f3db0fe014031783b0946b8c9d2e3 |
| `BLACKLISTER_ROLE` | 0x98db8a220cd0f09badce9f22d0ba7e93edb3d404448cc3560d391ab096ad16e9 |

Enumerate real members from logs, not from guesses. Search `RoleGranted(bytes32,address,address)` and `RoleRevoked(bytes32,address,address)` over a declared block range, then confirm each surviving member with `hasRole`.

```bash
cast logs --address "$TOKEN" \
  "RoleGranted(bytes32,address,address)" \
  --from-block "$DEPLOY_BLOCK" --to-block "$PIN_BLOCK" --rpc-url "$RPC_URL"
```

Declare the searched range. If the RPC rejects the range, split it and declare the split. A truncated log search is a coverage limitation, not a finding.

When no getter exists, read storage. OpenZeppelin `Ownable` places `_owner` in the first free slot of the contract, which is slot 0 in many single-inheritance tokens. Confirm by comparing `cast storage "$TOKEN" 0` against `owner()`. OpenZeppelin v5 upgradeable contracts use ERC-7201 namespaced storage. These locations were derived with `cast keccak`:

- `Ownable` 0x9016d09d72d40fdae2fd8ceac6b6234c7706214fd39c1cd1e609a0528c199300
- `AccessControl` 0x02dd7bc7dec4dceedda775e58dd541e08a116c6c53815c0bd028192f7b626800
- `Pausable` 0xcd5ed15c6e187e77e9aee88184c21f4f2182ab5827cb3b7e07fbedcd63f03300
- `ERC20` 0x52c63247e1f47db19d5ce0460030c497f067ca4cebf71ba98eeadabe20bace00

## 5. Resolve administrators

An owner address is not an answer. Resolve what the owner is.

1. Run `cast code` on the owner. Zero runtime means an EOA. One key controls the surface.
2. For a Safe, read the owner set and the threshold.

```bash
cast call "$OWNER" "getOwners()(address[])"  --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
cast call "$OWNER" "getThreshold()(uint256)" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

State the threshold as m-of-n. Check whether the owner keys are distinct entities or unlabeled addresses funded from one source. Treat entity labels as corroboration only.
Verify: Safe module and guard enumeration uses `getModulesPaginated(address,uint256)`. Confirm the exact signature against the deployed Safe version before you rely on it. An enabled module can execute transactions without the threshold.

3. For a timelock, read the delay and the roles.

```bash
cast call "$OWNER" "getMinDelay()(uint256)" --rpc-url "$RPC_URL" --block "$PIN_BLOCK"
```

Role hashes for OpenZeppelin `TimelockController`, computed with `cast keccak`:

- `PROPOSER_ROLE` 0xb09aa5aeb3702cfd50b6b62bc4532604938f21248a27a1d5ca736082b6819cc1
- `EXECUTOR_ROLE` 0xd8aa0f3194971a2a116679f7c2090f6939c8d4e01a2a8d7e41d55e5351469e63
- `CANCELLER_ROLE` 0xfd643c72710c63c0180259aba6b2d05451e3591a24e58b62239378085726f783
- `TIMELOCK_ADMIN_ROLE` 0x5f58e3a2316349923ce3780f8d587db2d72378aed66a8261c916544fa6846ca5

A timelock delays a change. It does not prevent it. State the delay in seconds and in hours. State who can cancel. An `EXECUTOR_ROLE` granted to `address(0)` means anyone can execute a queued action.

4. Ask who can change the administrator. Read `transferOwnership(address)` `0xf2fde38b`, `changeAdmin(address)` `0x8f283970`, and role admin relations through `getRoleAdmin(bytes32)` `0x248a9ca3`.

## 6. Treat renouncement as a claim

"No owner" and "renounced" describe one contract at one block. They do not describe the system.

- Confirm renouncement at the pin, not from a website. `owner()` returning the zero address is the evidence.
- Check `pendingOwner()`. A two-step transfer can be pending.
- Check whether an upgrade path survives renouncement. A UUPS implementation with a separate `UPGRADER_ROLE` still allows a full code replacement.
- Repeat every step of this reference on each other privileged contract: reward or reflection layer, fee router, treasury, staking contract, vesting contract, liquidity locker, and any Uniswap v4 hook. An immutable token with a mutable hook is a mutable system.
- Record each contract, its administrator, and its power over holders in a table.

## 7. Detect taxes and gates by behavior

Static reading can miss a tax that lives in a helper contract. Confirm behavior two ways.

1. Historical evidence. Take a real successful swap receipt that moves the token. Decode every `Transfer(address,address,uint256)` log in that receipt. Compare the amount that left the sender against the amount that reached the recipient. A difference is a transfer tax or a reflection. Name the address that received the difference. This is a proven fact for that historical block only.

2. Counterfactual evidence. Run a buy and a sell on a verified local fork at the pin. Measure the token received and the quote asset returned. See `local-fork.md`. Label the result counterfactual with the fork pin.

Report the tax on buy and on sell separately. Report the maximum value the administrator can set, not only the current value. A current fee of 0 with a settable maximum of 100 percent is a control finding.

## Rating rubric: Token controls

Assign one rating. State the rating with the evidence rows that support it.

- **Critical.** A single EOA can mint without a cap, rewrite balances, seize tokens, block sells, or replace the runtime with no delay.
- **High.** A multisig below 3-of-5, or a timelock under 24 hours, holds mint, blacklist, pause, upgrade, or unbounded fee authority.
- **Moderate.** Bounded controls exist. Examples are a capped fee, a pause with a published operator, or an upgrade behind a timelock over 48 hours with an independent canceller.
- **Low.** The runtime has no upgrade path, no mint path, no balance rewrite, no seizure, and no address gate at the pin, and every other privileged contract in the system carries the same result.
- **Unknown.** The runtime is unverified and the checks above did not finish.

## Traps

- A selector scan that finds nothing proves nothing. Renamed functions and dispatcher layouts defeat a PUSH4 grep.
- Verified source on an explorer describes the implementation the explorer holds. Confirm it against the deployed runtime hash.
- `owner()` reverting does not mean there is no owner. The contract may use roles, a custom `admin()` getter, or a hard-coded address.
- A renounced token can still route every transfer through a mutable router or hook.
- A timelock owned by the same EOA that proposes and executes gives no protection.
- Zero current fee is not zero settable fee.
- A mint function guarded by a cap can still allow a cap increase.
- `rescueTokens` style functions often permit withdrawal of the token itself from the contract, including user deposits.
- An immutable token with an upgradeable reward contract can still stop payouts.
- Explorer "contract is renounced" badges are labels. Treat them as discovery only.

## Bounded conclusions

Use these sentence templates. Replace the placeholders with evidence row IDs.

- "At block <PIN>, the deployed runtime exposes `mint(address,uint256)` gated by `MINTER_ROLE`, held by <ADDRESS> (F-A6, F-A4)."
- "No current executable removal path found at the pinned block for holder balances by the token contract (F-A6, F-A7)."
- "The EIP-1967 implementation slot is non-zero at the pinned block. The EIP-1967 admin <ADDRESS> can replace the runtime with no delay (F-A2, F-A3)."
- "The token reports `owner()` as the zero address at the pinned block. The fee router <ADDRESS> remains owned by <ADDRESS> and can change the sell tax (F-A4, F-A10)."
- "Buy tax measured at <X> percent and sell tax at <Y> percent on a verified local fork at block <PIN>. This result is counterfactual (F-A8)."
- "Unknown because the RPC rejected the log range required to enumerate role grants."

## Unknown if incomplete

State these as unknown, never as a pass, when the procedure cannot finish.

- Upgrade authority stays unknown when the runtime shows a UUPS marker and you cannot resolve the authorizing modifier.
- Role membership stays unknown when the log range for `RoleGranted` was truncated or rate limited.
- Administrator shape stays unknown when the owner address has runtime code you did not decode.
- Tax behavior stays unknown when no historical swap receipt exists and no fork simulation ran.
- System control stays unknown when any privileged contract in the system was not inspected.
- Every unknown listed here blocks a "Low" rating on this surface.
