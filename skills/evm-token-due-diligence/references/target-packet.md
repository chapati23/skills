# Target packet and block pins

Load when: starting any investigation, adding a chain, or refreshing a pin.

The target packet is the single frozen input for every lane, check, and
report. Build it first. Never analyze before it exists.

## Contents

| Field | Source | Rule |
| --- | --- | --- |
| Requested chain ID and address | User request | Verbatim. Record a symbol hint separately; never resolve the target from a symbol. |
| Observed chain ID | `eth_chainId` | Must equal the requested chain ID or the packet is invalid. |
| RPC host and client version | URL host only; `web3_clientVersion` | Redact user info, paths, query strings. |
| Name, symbol, decimals, total supply | `eth_call` at the pin | Each carries a state: resolved, unresolved (with reason), nonstandard (with note). |
| Pin | `eth_getBlockByNumber` | Block number, block hash, UTC timestamp, and the captured header. |
| Runtime hash and size | `eth_getCode` at the pin, keccak256 | Empty code means the target is not a contract on this chain. |
| Proxy information | EIP-1967 slots at the pin, runtime DELEGATECALL scan | Pattern, implementation, admin, beacon, upgrade authority. |
| Deployment or launch transaction | Explorer discovery, confirmed by receipt | Record the creating tx hash, deployer, block, and factory when applicable. |
| Candidate pools and related contracts | Architecture pass | Exact addresses or complete v4 pool keys with derived PoolIds. |
| Decision question, scope, materiality, limitations | User and operator | Written before analysis; changes are versioned. |

## Build it

Set the endpoint in the environment as `ETH_RPC_URL`. The helper and `cast`
read it from there. Never put the endpoint on a command line: many providers
put the API key in the URL, and other users of the machine can read process
arguments. The helper refuses `--rpc-url`.
The user puts `export ETH_RPC_URL=...` into a file that only the user can read
(mode 600). Or the user exports the variable in their own terminal before the
session. An agent never types or prints the value. An agent sources the file
where a command needs the endpoint (`references/chains.md`, section 1).

```bash
python3 "<skill-root>/scripts/target_packet.py" \
  --chain-id 4663 --address 0x<token> --symbol-hint ABC \
  --out packet.json --manifest-out manifest.json
```

Exit codes: 0 built; 2 usage, including a missing `ETH_RPC_URL`, one that is
not an http(s) URL with a host, or a `--rpc-url` argument; 3 identity failure (chain mismatch or no code);
4 transport failure (record as a coverage limitation and retry or switch RPC).

Manual equivalent with Foundry:

```bash
if [ -n "$(printenv ETH_RPC_URL)" ]; then
  cast chain-id
  cast block latest --json          # number, hash, parentHash, timestamp; under .data in cast 1.9.0
  cast code 0x<token> --block <n> | cast keccak
  cast storage 0x<token> 0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc --block <n>
  cast call 0x<token> "symbol()(string)" --block <n>
else
  echo 'ETH_RPC_URL is not exported or is empty: stop'
fi
```

If `symbol()(string)` fails to decode, try `symbol()(bytes32)` and record the
state as nonstandard. If both revert, record unresolved with the revert reason.

## Pin discipline

1. Capture the header once. Copy number, hash, and timestamp from it. Never
   type a pin by hand.
2. Use the pinned block number for every `eth_call`, `eth_getStorageAt`, and
   `eth_getCode` that supports a block parameter. `latest` is not a pin.
3. Give every additional chain (bridge destinations, mirrored deployments)
   its own pin captured from that chain's RPC.
4. Historical evidence (a sell in the past, a launch) carries its own block or
   transaction hash. Do not present it as current state.
5. If a read fails at the pin because the node pruned state, record a
   coverage limitation. Do not move the pin forward silently. If a fresh pin
   is required, create a new packet version and state which findings were
   produced under which pin.
6. On Arbitrum-stack chains, pins use RPC block numbers (L2). A contract's
   stored `block.number` is an L1 number; see `references/chains.md`.

## Identity failures

| Symptom | Meaning | Action |
| --- | --- | --- |
| `eth_chainId` differs from the request | Wrong RPC or wrong request | Stop. Do not read further. Resolve with the user. |
| No code at the address on the requested chain | The token lives elsewhere, or the address is wrong | Stop. A same-symbol token on another chain is not the target. |
| Symbol hint differs from resolved symbol | Possible substitution | Continue only after the user confirms the address; record `identity_note`. |
| Metadata reverts | Nonstandard token | Record unresolved. The investigation continues with the address as identity. |

## Reproducibility record

Store beside the packet:

- `queries`: method, params, raw result, and keccak of each result (the
  helper writes this into the packet; pass `--artifacts-dir` to also write
  one JSON file per query).
- Raw artifacts: header JSON, runtime hex, storage words, call return data.
- The post-read header re-check: the helper re-fetches the pinned block after
  the state reads and fails the packet if the hash changed (reorg).
- The exact command lines. They hold no endpoint, because `cast` reads it
  from `ETH_RPC_URL`.

Every finding cites an artifact path or a query from this record.

## Packet versioning

Freeze `packet.json` after the architecture pass. If scope grows (a new pool,
a reward contract), append to `scope` in the manifest and note the addition
with its provenance. If the pin must move, write `packet.v2.json` and keep
both. Reports state which packet version each rating uses.
