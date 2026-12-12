# EVM Cast Reference

Use `cast` for exact EVM state when you have a chain RPC and need one wallet/token/block answer. Prefer `--block` for historical accounting evidence.

## Timestamp To Block

```bash
cast find-block <unix_seconds> --rpc-url <rpc>
cast block <block> --field timestamp --rpc-url <rpc>
cast block <block> --field hash --rpc-url <rpc>
```

For CoinTracking Germany workflows, convert Berlin local time to UTC before calling `find-block`.

`find-block` returns the block closest to the timestamp, which can be after it. For an as-of balance, read that block's timestamp and step back to the last block at or before the cutoff. If the block is before the cutoff, step forward until the next block is after the cutoff or the block equals `cast block-number`. Treat a failed block read as an error, not as the chain head. `scripts/evm_balance_at.py --at` does this.

Put the endpoint in `ETH_RPC_URL` instead of `--rpc-url` when the URL holds an API key; `cast` reads the variable.

## Native Balance

```bash
cast balance <wallet> --block <block> --rpc-url <rpc>
cast balance <wallet> --block <block> --ether --rpc-url <rpc>
```

Use raw wei for comparisons, then normalize to decimals in the report.

## ERC20 Balance

The convenience wrapper supports block reads:

```bash
cast erc20 balance <token> <wallet> --block <block> --rpc-url <rpc>
```

Raw ABI calls are more explicit and work for odd tokens:

```bash
cast call <token> "balanceOf(address)(uint256)" <wallet> --block <block> --rpc-url <rpc>
cast call <token> "decimals()(uint8)" --block <block> --rpc-url <rpc>
cast call <token> "symbol()(string)" --block <block> --rpc-url <rpc>
```

If `symbol()(string)` fails, try `symbol()(bytes32)` or use the known token symbol from CoinTracking/explorer metadata.

## Transfer Logs

Use logs only for bounded windows; do not query years of logs through a public RPC.

```bash
cast logs "Transfer(address indexed from,address indexed to,uint256 value)" \
  --address <token> \
  --from-block <from_block> \
  --to-block <to_block> \
  --rpc-url <rpc>
```

To filter one wallet, ABI-encode the indexed address topic if needed:

```bash
cast abi-encode "x(address)" <wallet>
```

For broad transfer history, prefer DuneSQL or explorer APIs.

## Transaction Evidence

```bash
cast tx <tx_hash> --rpc-url <rpc>
cast receipt <tx_hash> --rpc-url <rpc>
cast receipt <tx_hash> logs --rpc-url <rpc>
cast 4byte-calldata <calldata>
```

Always include an explorer link in human reports:

```text
https://etherscan.io/tx/<hash>
https://basescan.org/tx/<hash>
https://arbiscan.io/tx/<hash>
https://polygonscan.com/tx/<hash>
```

## Archive RPC Failures

Historical reads fail on pruned/latest-only RPCs. Common symptoms:

- `missing trie node`
- `state not available`
- `historical state unavailable`
- `archive state`
- `header not found`
- `pruned`

When this happens:

1. Note that the RPC is not archive-capable for that block.
2. Retry with a known archive endpoint if one is available.
3. If not, reconstruct the balance from indexed transfer data with DuneSQL or explorer CSV/API.

Do not silently retry at `latest`; that answers a different accounting question.
