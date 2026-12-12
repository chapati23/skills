---
name: onchain-reconcile
description: 'Cross-check crypto accounting records against current or historical on-chain balances and transaction evidence. Use for wallet discrepancies, missing entries, or state at an exact date or block.'
---

# Onchain Reconcile

## Operating Model

`<skill-root>` means the absolute directory of this loaded skill. Resolve bundled
scripts from that directory; keep input and output paths explicit.

Use this skill as the router between CoinTracking exports and on-chain reality. The goal is not broad blockchain analytics; it is reproducible evidence for accounting fixes.

Prefer the cheapest reliable lookup:

| Need | First choice | Fallback |
|---|---|---|
| Current EVM wallet/token balances | Explorer UI/API token holdings | Read-only RPC for known tokens |
| Exact EVM native balance at a date/block | `cast balance --block` | DuneSQL balance reconstruction |
| Exact ERC20 balance at a date/block | `cast call balanceOf` or `cast erc20 balance --block` | DuneSQL `evt_Transfer` reconstruction |
| Timestamp to EVM block | `cast find-block` | Dune block tables |
| EVM transfer window around a tx/date | `cast logs` for narrow windows | DuneSQL or explorer API |
| EVM transaction proof | `cast tx`, `cast receipt`, explorer link | Dune transactions/logs |
| Solana current balances | Solana RPC native and token-account balances | Solana explorer |
| Solana historical token movement | targeted token-account RPC / DuneSQL | Solscan/SolanaFM |
| Hyperliquid fills/funding/ledger | Hyperliquid API/explorer | User export |
| Address attribution | `arkham` skill | Explorer labels / manual notes |

If a live RPC or API result conflicts with CoinTracking, do not assume either side is wrong. Record the block/time, source, query, raw amount, normalized amount, and uncertainty.

## Core Workflow

1. Start from CoinTracking evidence: export row, account label, coin/ticker, amount, date, transaction hash, and timezone.
2. Normalize time:
   - CoinTracking Germany workflows usually show Europe/Berlin local time.
   - On-chain data is usually UTC.
   - Use exact block numbers for final balance comparisons whenever possible.
3. Choose the lookup path from the table above.
4. For EVM historical balances, put the RPC endpoint in the `ETH_RPC_URL` environment variable (from existing config, not typed into the command) and run:

```bash
python3 "<skill-root>/scripts/evm_balance_at.py" --wallet <0xwallet> --token <native-or-token> --at "2026-01-01 10:00:00" --timezone Europe/Berlin --markdown /tmp/balance.md --json /tmp/balance.json
```

   The script passes the endpoint to `cast` through `ETH_RPC_URL`, never as an argument, and records only the scheme, host and port. With `--at` it selects the last block at or before that time: `cast find-block` returns the closest block, which can be after the cutoff. The script steps back from that block, or steps forward until the next block is after the cutoff or the block is the latest block (`cast block-number`). Each direction takes at most 256 steps. A failed block read, such as a rate limit or a timeout, stops the script with an error; it never ends the walk early. The output records the block time (`timestamp`, `timestamp_utc`) apart from the requested time (`requested_timestamp`, `requested_timestamp_utc`). It rejects `cast` output that is not one integer, apart from a display annotation such as `1000000000000000000 [1e18]`.

5. Compare a CoinTracking export row or sum to the on-chain snapshot:

```bash
python3 "<skill-root>/scripts/compare_balances.py" --cointracking-csv balance.csv --onchain-json /tmp/balance.json --account "ETH Ledger" --coin ETH --balance-column "Calculated Balance"
```

   Amounts may use either decimal separator, scientific notation (`1E+8`) and unit text before or after the number (`1.5 ETH`). A space or a no-break space inside the number is allowed only as a thousands separator before a group of exactly three digits (`1 234,56`). Any other format is an error, including other spaced digits (`1 2`) and an accounting negative in parentheses (`(1.5)`). When no export row matches the filters, the script prints `"status": "no_match"` with no export balance and exits 1, since the export established no balance.

6. For unresolved differences, inspect transfer windows, tx receipts, and importer coverage. Load `references/evm-cast.md`, `references/onchain-data-routing.md`, or `references/solana-hyperliquid.md` as needed.
7. In the final report, include a full explorer link for every on-chain transaction and state whether the result is exact state, indexed reconstruction, or current-state only.

## Safety

- Never use private keys, signing flags, or `cast send`/write operations for accounting checks.
- Never pass API keys on the command line. Use existing auth/config/env.
- Historical `eth_call` needs an archive-capable RPC. If `cast` reports pruned or unavailable state, switch to DuneSQL/explorer transfer reconstruction.
- Treat spam deletion and tax classification as accounting decisions; provide evidence and ask for confirmation before destructive edits.

## References

- `references/evm-cast.md`: exact EVM state, logs, tx/receipt, archive-RPC failure handling.
- `references/onchain-data-routing.md`: when to use RPC, DuneSQL, Arkham, and explorer APIs.
- `references/cointracking-crosscheck.md`: CoinTracking-specific reconciliation, timezone, ticker, and evidence rules.
- `references/solana-hyperliquid.md`: Solana/SVM and Hyperliquid lookup strategy.
