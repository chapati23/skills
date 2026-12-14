# Chains and RPC handling

Load when: you start work on any chain, the target spans more than one chain, or the target is on Robinhood Chain.

Chain facts are evidence. Record them in the target packet before any token
query. A query against the wrong chain produces a confident wrong answer.

## 1. Verify the chain before any other query

Do this first, on every chain, in every session. The JSON-RPC method is
`eth_chainId`; `cast rpc eth_chainId` sends it as a raw request.

Confirm first that `ETH_RPC_URL` is exported and not empty. When it is unset,
or set but not exported, `cast` reads another endpoint and reports nothing.
`cast` 1.9.0 then reads `eth_rpc_url` from a `foundry.toml` in the working
directory or a parent directory. Without such a file it reads
`http://localhost:8545`, which can be a local fork. When the variable is empty,
`cast` fails with `the RPC URL is empty`. In the test below, `printenv` takes
the name of the variable as its argument, not the value. `cast` runs only
when the test passes.

```bash
if [ -n "$(printenv ETH_RPC_URL)" ]; then
  cast chain-id
else
  echo 'ETH_RPC_URL is not exported or is empty: stop'
fi
```

A runtime can start each command in a new shell. Then source the endpoint file
at the start of every command that reads the live chain. A command without the
variable reads another endpoint without an error.

1. Compare the returned chain ID to the requested chain ID.
2. Stop when they differ. Do not proceed with any read. Report the mismatch.
3. Record the returned chain ID in the target packet as an observed fact.

## 2. Record the RPC host and the client

```bash
cast rpc web3_clientVersion
```

1. Record the RPC hostname. Redact API keys, tokens, and credential path
   segments.
2. Record the client version. It tells you which trace methods and precompiles
   to expect.
3. Never write a credentialed URL into the packet, the ledger, or the report.
   Published commands hold no endpoint, because `cast` reads it from
   `ETH_RPC_URL`.
4. `cast` can print the endpoint's scheme, host and port in a transport error.
   Redact command output before you record it.
5. Stop when the client version names anvil. The command read a local fork,
   not the live chain.

## 3. Pin each chain separately

A pin is a block number, a block hash, and a UTC timestamp from a real header.
Read one with `cast block latest --json`.

The JSON shape depends on the subcommand and the cast version.

- In cast 1.9.0, `cast block`, `cast tx`, and `cast chain-id` wrap the payload
  in a success envelope:
  `{"schema_version":1,"success":true,"data":{...},"errors":[],"warnings":[]}`.
- `cast receipt`, `cast send`, and `cast logs` print the payload directly.
  `cast logs` prints a JSON array of log objects, or `[]` when it finds none.
- When any cast 1.9.0 subcommand fails, it exits 1 and prints an error envelope
  on stdout:
  `{"schema_version":1,"success":false,"data":null,"errors":[{"level":"error","code":"cast.error","message":"..."}],"warnings":[]}`.
- Older cast versions print the payload directly for every subcommand.

Start each jq program that reads cast JSON with this prefix. Add ` | <rest>`
when the program has more.

```
if type == "object" and .success == false then error(.errors | tostring) else (.data? // .) end
```

The prefix does three things.

- On a success envelope, it returns the payload under `data`.
- On a direct payload (object or array), it returns the payload unchanged.
- On an error envelope, it stops jq with the cast error and a non-zero exit.

When one field is enough, skip JSON: `cast block latest -f hash`.

1. Take the pin from a real header. Never compute a pin from a timestamp guess.
2. Give each chain its own pin. Do not reuse a block number across chains.
3. Use the pin block on every read for that chain.
4. On an L2, the pin uses the RPC block number, which is the L2 block number.
5. For another chain, set that chain's endpoint for one command only:
   `ETH_RPC_URL="$DEST_ETH_RPC_URL" cast block latest --json`. The assignment
   sets the environment of that command. It is not a process argument. The
   same form works for `scripts/target_packet.py`.

## 4. Confirm archive capability before historical reads

Historical reads fail differently on pruned nodes than on archive nodes.

```bash
cast balance 0x0000000000000000000000000000000000000000 \
  --block 1
```

1. A successful read at an old block indicates archive state for that range.
2. Classify these errors as coverage limitations, not as token findings:
   "missing trie node", "header not found", "state not available", and "block
   range too large".
3. Record the earliest block that answered. That block bounds your coverage.
4. State the coverage bound in every finding that depends on history.

## 5. Handle rate limits and log ranges

1. Chunk `eth_getLogs` by block range. Start small. Increase only when the host
   accepts it.
2. Record the chunk size and the total scanned range.
3. Retry a failed chunk with a smaller range before you conclude that no logs
   exist. An empty result from a failed chunk is a limitation, not an absence.

```bash
cast logs --from-block "$FROM" --to-block "$TO" \
  --address "$TARGET" "Transfer(address,address,uint256)"
```

## 6. Resolve wrapped native and quote assets

1. Take the wrapped native address from the chain's official deployment list.
2. Confirm the address on chain. Read `symbol()`, `decimals()`, and the runtime
   code size at the pin.
3. Do the same for every canonical quote asset used by a candidate pool.
4. Never carry an address from another chain, unless a deterministic deployment
   is proven on that chain.
5. Record each resolved address with its source and its confirmation read.

## 7. Explorer differences

Explorer APIs are not interchangeable. Record which family you used.

| Capability | Etherscan family | Blockscout |
| --- | --- | --- |
| Verified source endpoint | `getsourcecode` | `/api/v2/smart-contracts/{address}` |
| Proxy detection | reports implementation when detected | varies by instance and version |
| ABI endpoint | `getabi` | included in the contract response |
| Log queries | `logs` module | `/api/v2/addresses/{address}/logs` |
| Rate limits | key-based | instance-dependent |

1. Prefer RPC reads over explorer reads for any fact that a rating depends on.
2. Use the explorer for verified source and for a first pass on proxy detection.
3. Confirm every explorer proxy claim against the EIP-1967 storage slots. An
   unavailable explorer API is a coverage limitation.

## 8. L2 specifics

### 8.1 Arbitrum-stack chains

1. Inside a contract, `block.number` returns the L1 block number. Over RPC, block
   numbers are L2 block numbers. The two are different scales.
2. To interpret a block number a contract stored, read the L2 block number from
   the ArbSys precompile at `0x0000000000000000000000000000000000000064`.

```bash
cast call 0x0000000000000000000000000000000000000064 \
  "arbBlockNumber()(uint256)"
```

3. Pins always use RPC L2 block numbers. Do not pin on an L1 block number.
4. Receipts carry L1 data fee fields. Expect `gasUsedForL1` and `l1BlockNumber`.
   Do not treat them as ordinary gas accounting.
5. Sequencer dependence is a dependency. Record the forced-inclusion delay from
   the chain's documentation, or mark it unknown.

### 8.2 OP-stack chains

1. Receipts carry `l1Fee` and related fields. Cost comparisons must include them.
   Sequencer dependence applies here as well.

### 8.3 Local forks

1. `anvil` may not emulate chain precompiles such as ArbSys or ArbGasInfo.
2. Test that the precompile answers on the fork before you rely on it.
3. When a precompile does not answer on the fork, label the result as not
   simulatable, not as a failure of the target.
4. Simulate only on a disposable fork with synthetic accounts. Label every result
   "counterfactual".

## 9. Robinhood Chain (facts retrieved 2026-09-09 from the official docs and third-party providers; verify from RPC before use)

- Mainnet chain ID: 4663.
- Testnet chain ID: 46630.
- Public mainnet RPC: `https://rpc.mainnet.chain.robinhood.com` (rate-limited).
- Public testnet RPC: `https://rpc.testnet.chain.robinhood.com`.
- Mainnet explorer: `robinhoodchain.blockscout.com` (Blockscout).
- Testnet explorer: `explorer.testnet.chain.robinhood.com`.
- Gas token: ETH.
- Architecture: Arbitrum Orbit (Nitro) L2 settling to Ethereum, with blob data
  availability.
- Sequencer feed: `wss://feed.mainnet.chain.robinhood.com`.
- Bridging: the canonical Arbitrum bridge.
- Public opening: 2026-07-01.
- Uniswap v4 is present on the chain. Pons v2 graduates into it. See
  `launch-integrity.md` for the Pons contract list. Do not repeat that list here.
- Tokenized-stock assets exist on the chain. They may carry transfer
  restrictions or allowlists that affect pools quoted in them.

Treat every item as a starting point. Confirm each from RPC and runtime reads.

### 9.1 Robinhood Chain verification checklist

1. Chain ID from RPC equals 4663 for mainnet.

```bash
cast chain-id
```

2. The client version reports a Nitro client.

```bash
cast rpc web3_clientVersion
```

3. The ArbSys precompile responds.

```bash
cast call 0x0000000000000000000000000000000000000064 \
  "arbBlockNumber()(uint256)"
```

4. The Blockscout API answers. When it does not, record a coverage limitation and
   rely on RPC reads for the affected checks.
5. Resolve the Uniswap v4 addresses for chain 4663 from the official Uniswap
   deployment list: PoolManager, PositionManager, StateView, and Quoter. Confirm
   each by runtime hash at the pin. Never invent or copy these addresses.

```bash
cast code "$POOL_MANAGER" --block "$PIN_BLOCK" | cast keccak
```

6. Resolve the WETH address the same way, from the official deployment list, and
   confirm `symbol()`, `decimals()`, and the runtime at the pin.
7. When a candidate pool quotes the target in a tokenized-stock asset, treat that
   asset as an external dependency with its own control surface. Read its
   transfer restrictions, allowlist state, and pause authority before you rate
   sellability. See `utility-dependencies.md` section 4.
8. Record the sequencer dependence and the forced-inclusion delay as a
   dependency. Verify: the exact forced-inclusion delay for this chain is not
   established here. Read it from the docs or the inbox contract, or report it
   as unknown.

## 10. Chain facts recorded in the target packet

Fill one table per chain. Leave no cell blank. Use "unknown" and name the reason.

| Field | Value | Basis |
| --- | --- | --- |
| Requested chain ID | | user request |
| Observed chain ID | | `eth_chainId` |
| Chain name | | official docs |
| RPC host (redacted) | | session config |
| Client version | | `web3_clientVersion` |
| Archive capability, earliest answering block | | old-block probe |
| Pin (number, hash, UTC timestamp) | | header read |
| Stack and settlement layer | | docs, client string |
| Gas token | | docs, receipts |
| Wrapped native address | | deployment list plus runtime |
| Quote assets in scope | | pool discovery plus runtime |
| Explorer family and API status | | endpoint probe |
| Trace methods available | | probe result |
| Sequencer dependence, forced-inclusion delay | | docs or unknown |
| Coverage limitations | | probe results |

## Traps

1. Reading the token before verifying the chain ID.
2. Reusing an L1 address on an L2. Verify each address by runtime.
3. Pinning on an L1 block number returned by a contract read, or reading
   `block.number` from an Arbitrum-stack contract as if it were an L2 block.
4. Treating an empty `eth_getLogs` result as proof that no events exist, or a
   pruned-node error as a token finding.
5. Trusting an explorer proxy flag without the EIP-1967 slot read.
6. Copying Uniswap v4 addresses from another chain to chain 4663.
7. Rating sellability against a tokenized-stock quote asset without reading its
   transfer restrictions.
8. Writing a credentialed RPC URL into the packet or the report.
9. Relying on a precompile inside an `anvil` fork without testing it first.

## Bounded conclusions

- "The RPC at {host} returned chain ID {id}. The requested chain was {id2}. The
  session stopped. No token findings were produced."
- "The pin for chain {id} is block {number}, hash {hash}, at {timestamp} UTC. All
  reads for this chain used that block."
- "The node answered at block {n} and failed below it with 'missing trie node'.
  History before block {n} is a coverage limitation, not an absence of events."
- "The explorer API was unavailable. Verified-source checks are unknown."
- "The pool quotes the target in {asset}, a tokenized-stock asset with an
  allowlist controlled by {authority}. Sellability depends on that allowlist."

## Unknown if incomplete

- The chain ID was not read. All findings for the chain are void.
- The client version was not read. Trace availability is unknown.
- The archive probe did not run. Historical coverage is unknown.
- The quote asset was not confirmed by runtime. Pool identity is unknown.
- The Uniswap v4 addresses were not resolved from the official list. Pool
  discovery on chain 4663 is unknown.
- The tokenized-stock transfer restrictions were not read. No sellability rating
  may be published.
- The forced-inclusion delay was not found. The delay is unknown.

An unknown chain fact blocks every finding that depends on it. Say so plainly.
