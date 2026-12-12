#!/usr/bin/env python3
"""Regenerate the synthetic validator fixtures.

All values are synthetic. Chain 31337 is the local development chain id; the
addresses, hashes and balances do not refer to any live token. The fixtures
demonstrate the validator's behavior; they are not findings about anything.

Run: python3 make_fixtures.py   (writes sibling directories)
"""

from __future__ import annotations

import copy
import json
import os
from datetime import datetime, timezone

HERE = os.path.dirname(os.path.abspath(__file__))

TOKEN = "0x1000000000000000000000000000000000000001"
POOL = "0x2000000000000000000000000000000000000002"
LOCKER = "0x3000000000000000000000000000000000000003"
MULTISIG = "0x4000000000000000000000000000000000000004"
DEPLOYER = "0x5000000000000000000000000000000000000005"
QUOTE = "0x6000000000000000000000000000000000000006"
CODE_HASH_TOKEN = "0x" + "a1" * 32
CODE_HASH_POOL = "0x" + "b2" * 32
CODE_HASH_LOCKER = "0x" + "c3" * 32
CODE_HASH_SAFE = "0x" + "d4" * 32
CODE_HASH_QUOTE = "0x" + "e5" * 32
EMPTY_CODE_HASH = "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"
BLOCK = 1234567
BLOCK_HASH = "0x" + "7f3a" * 16
PARENT_HASH = "0x" + "6e2b" * 16
TS = int(datetime(2026, 9, 9, 0, 0, 0, tzinfo=timezone.utc).timestamp())
TS_ISO = "2026-09-09T00:00:00Z"
TX_SELL = "0x" + "9c" * 32


def valid_manifest() -> dict:
    return {
        "manifest_version": 1,
        "synthetic": True,
        "mode": "broad",
        "generated_at_utc": "2026-09-09T01:00:00Z",
        "question": "Broad diligence: can holders exit and who can remove principal?",
        "target": {
            "requested": {"chain_id": 31337, "address": TOKEN, "symbol_hint": "SYN", "source": "user"},
            "observed": {"chain_id": 31337, "address": TOKEN, "rpc_host": "127.0.0.1:8545",
                         "client_version": "anvil/v1.7.1"},
        },
        "metadata": {
            "name": {"status": "resolved", "value": "Synthetic Token"},
            "symbol": {"status": "resolved", "value": "SYN"},
            "decimals": {"status": "resolved", "value": 18},
            "total_supply": {"status": "resolved", "value": "1000000000000000000000000000"},
        },
        "pins": [{
            "chain_id": 31337, "block_number": BLOCK, "block_hash": BLOCK_HASH, "timestamp_utc": TS_ISO,
            "rpc_host": "127.0.0.1:8545",
            "captured_header": {"number": hex(BLOCK), "hash": BLOCK_HASH, "parentHash": PARENT_HASH,
                                "timestamp": hex(TS)},
        }],
        "runtime": {"code_hash": CODE_HASH_TOKEN, "code_size": 4096,
                    "proxy": {"pattern": "none", "implementation": None, "admin": None, "beacon": None}},
        "scope": [
            {"address": TOKEN, "chain_id": 31337, "role": "token", "provenance": "user-supplied",
             "runtime_status": "contract", "code_hash": CODE_HASH_TOKEN, "material": True},
            {"address": POOL, "chain_id": 31337, "role": "pool", "provenance": "decoded-log",
             "runtime_status": "contract", "code_hash": CODE_HASH_POOL, "material": True},
            {"address": LOCKER, "chain_id": 31337, "role": "locker", "provenance": "rpc-call",
             "runtime_status": "contract", "code_hash": CODE_HASH_LOCKER, "material": True},
            {"address": MULTISIG, "chain_id": 31337, "role": "multisig", "provenance": "storage",
             "runtime_status": "contract", "code_hash": CODE_HASH_SAFE, "material": True},
            {"address": DEPLOYER, "chain_id": 31337, "role": "deployer", "provenance": "receipt",
             "runtime_status": "eoa", "code_hash": EMPTY_CODE_HASH, "material": True},
            {"address": QUOTE, "chain_id": 31337, "role": "quote_asset", "provenance": "rpc-call",
             "runtime_status": "contract", "code_hash": CODE_HASH_QUOTE, "material": True},
        ],
        "findings": [
            {"id": "F-01", "proposition": "Token runtime dispatcher reaches no mint, pause, blacklist or upgrade "
                                          "function and contains no DELEGATECALL; owner() reverts (no Ownable slot).",
             "chain_id": 31337, "address": TOKEN, "pin_block": BLOCK,
             "artifact": "artifacts/token-code.hex; artifacts/token-disasm.txt; selectors.json",
             "decoding_basis": "disassembly of the dispatcher (every reachable selector enumerated), opcode scan for "
                               "DELEGATECALL, EIP-1967 slot reads, owner() eth_call revert",
             "evidence_type": "runtime", "confidence": "strong",
             "alternatives": "Non-standard dispatch could hide a path; no verified source to confirm the disassembly.",
             "coverage": "Full runtime at pin disassembled; EIP-1967 slots read.",
             "stale_when": "Any code change at the address (not possible without selfdestruct/CREATE2 redeploy)."},
            {"id": "F-02", "proposition": "Canonical LP position is held by the locker; locker owner is the multisig; "
                                          "unlock time is after the pin.",
             "chain_id": 31337, "address": LOCKER, "pin_block": BLOCK,
             "artifact": "artifacts/locker-reads.json", "decoding_basis": "eth_call owner(), unlockTime(), ownerOf(tokenId)",
             "evidence_type": "rpc-call", "confidence": "proven",
             "alternatives": "Locker could be upgradeable; see F-03.",
             "coverage": "Reads at pin only.", "stale_when": "Unlock time passes or locker code changes."},
            {"id": "F-03", "proposition": "Locker runtime dispatcher reaches no upgrade, arbitrary-call, rescue or "
                                          "early-withdraw function and contains no DELEGATECALL; EIP-1967 slots are empty.",
             "chain_id": 31337, "address": LOCKER, "pin_block": BLOCK,
             "artifact": "artifacts/locker-code.hex; artifacts/locker-disasm.txt",
             "decoding_basis": "disassembly of the dispatcher (every reachable selector enumerated), opcode scan for "
                               "DELEGATECALL and SELFDESTRUCT, EIP-1967 slot reads",
             "evidence_type": "runtime", "confidence": "strong",
             "alternatives": "Non-standard dispatch could hide a path; no verified source to confirm the disassembly.",
             "coverage": "Full runtime at pin disassembled; no verified source.", "stale_when": "Never for this runtime hash."},
            {"id": "F-04", "proposition": "A historical sell of 1e21 units executed successfully with quote-asset delta "
                                          "matching the Swap event.",
             "chain_id": 31337, "address": POOL, "tx_hash": TX_SELL,
             "artifact": "artifacts/tx-sell.receipt.json", "decoding_basis": "Swap event decode + seller balance delta",
             "evidence_type": "receipt", "confidence": "proven",
             "alternatives": "Proves execution at that historical state only.",
             "coverage": "One transaction.", "stale_when": "Immediately; historical evidence."},
            {"id": "F-05", "proposition": "Quoted exit of top-5 holder size degrades 38% versus spot at the pin.",
             "chain_id": 31337, "address": POOL, "pin_block": BLOCK,
             "artifact": "artifacts/quotes.json", "decoding_basis": "quoter eth_call at pin, decoded uint256 amountOut",
             "evidence_type": "rpc-call", "confidence": "strong",
             "alternatives": "Quoter ignores transfer tax; token has none (F-01).",
             "coverage": "Sizes 1e18, 1e21, 5e24.", "stale_when": "Any pool state change."},
            {"id": "F-06", "proposition": "Multisig threshold is 2 of 3 signers.",
             "chain_id": 31337, "address": MULTISIG, "pin_block": BLOCK,
             "artifact": "artifacts/safe-reads.json", "decoding_basis": "getOwners(), getThreshold() eth_call",
             "evidence_type": "rpc-call", "confidence": "proven",
             "alternatives": "None.", "coverage": "Reads at pin.", "stale_when": "Owner set changes."},
        ],
        "checks": [
            {"id": "C-01", "surface": "token_controls", "description": "Privileged token functions present?",
             "status": "pass", "evidence": ["F-01"]},
            {"id": "C-02", "surface": "canonical_lp_principal_custody", "description": "Canonical position removable?",
             "status": "pass", "evidence": ["F-02", "F-03"]},
            {"id": "C-03", "surface": "side_pool_removal_risk", "description": "Side pools discovered and custody resolved?",
             "status": "unknown", "evidence": [], "reason": "Factory log search limited to 50k blocks by RPC rate limit."},
            {"id": "C-04", "surface": "sellability_exit_depth", "description": "Historical sell and pinned quotes obtained?",
             "status": "fail", "evidence": ["F-04", "F-05"], "reason": "Holder-sized exit degrades 38%."},
            {"id": "C-05", "surface": "current_concentration", "description": "Holder snapshot reconciled to total supply?",
             "status": "skipped", "evidence": [], "reason": "Transfer replay not run in this synthetic fixture."},
            {"id": "C-06", "surface": "historical_launch_integrity", "description": "Launch decoded?",
             "status": "skipped", "evidence": [], "reason": "Not run in this synthetic fixture."},
            {"id": "C-07", "surface": "admin_treasury_reward_custody", "description": "Admin custody resolved?",
             "status": "pass", "evidence": ["F-06"]},
            {"id": "C-08", "surface": "reward_accounting_liveness", "description": "Reward layer present?",
             "status": "not_applicable", "evidence": [], "reason": "No reward contract in scope."},
            {"id": "C-09", "surface": "utility_redemption_rights", "description": "Utility live?",
             "status": "not_applicable", "evidence": [], "reason": "No utility claimed."},
            {"id": "C-10", "surface": "external_dependencies", "description": "Oracles or bridges?",
             "status": "not_applicable", "evidence": [], "reason": "None found in the architecture pass."},
            {"id": "C-11", "surface": "development_disclosure", "description": "Source correspondence?",
             "status": "unknown", "evidence": [], "reason": "No verified source published."},
        ],
        "ratings": {
            "token_controls": {"rating": "low", "basis_checks": ["C-01"], "severity": "none", "likelihood": "n/a",
                               "confidence": "high", "coverage": "runtime at pin", "time_basis": "pin"},
            "canonical_lp_principal_custody": {"rating": "low", "basis_checks": ["C-02"], "severity": "none",
                                               "likelihood": "n/a", "confidence": "high", "coverage": "locker reads at pin",
                                               "time_basis": "pin"},
            "side_pool_removal_risk": {"rating": "unknown", "basis_checks": ["C-03"], "reason": "discovery incomplete",
                                       "severity": "unknown", "likelihood": "unknown", "confidence": "low",
                                       "coverage": "50k blocks of factory logs", "time_basis": "pin"},
            "sellability_exit_depth": {"rating": "high", "basis_checks": ["C-04"], "severity": "high",
                                       "likelihood": "certain at tested sizes", "confidence": "high",
                                       "coverage": "three sizes", "time_basis": "pin"},
            "current_concentration": {"rating": "unknown", "basis_checks": ["C-05"], "reason": "not measured",
                                      "severity": "unknown", "likelihood": "unknown", "confidence": "none",
                                      "coverage": "none", "time_basis": "pin"},
            "historical_launch_integrity": {"rating": "unknown", "basis_checks": ["C-06"], "reason": "not measured",
                                            "severity": "unknown", "likelihood": "unknown", "confidence": "none",
                                            "coverage": "none", "time_basis": "n/a"},
            "admin_treasury_reward_custody": {"rating": "moderate", "basis_checks": ["C-07"], "severity": "moderate",
                                              "likelihood": "requires 2 of 3 signers", "confidence": "high",
                                              "coverage": "Safe reads at pin", "time_basis": "pin"},
            "reward_accounting_liveness": {"rating": "unknown", "basis_checks": ["C-08"], "reason": "not applicable",
                                           "severity": "n/a", "likelihood": "n/a", "confidence": "n/a",
                                           "coverage": "n/a", "time_basis": "n/a"},
            "utility_redemption_rights": {"rating": "unknown", "basis_checks": ["C-09"], "reason": "not applicable",
                                          "severity": "n/a", "likelihood": "n/a", "confidence": "n/a",
                                          "coverage": "n/a", "time_basis": "n/a"},
            "external_dependencies": {"rating": "unknown", "basis_checks": ["C-10"], "reason": "not applicable",
                                      "severity": "n/a", "likelihood": "n/a", "confidence": "n/a",
                                      "coverage": "architecture pass", "time_basis": "pin"},
            "development_disclosure": {"rating": "unknown", "basis_checks": ["C-11"], "reason": "no verified source",
                                       "severity": "unknown", "likelihood": "unknown", "confidence": "low",
                                       "coverage": "none", "time_basis": "pin"},
        },
        "verdict": {
            "statement": VERDICT,
            "conditional_on": ["locker unlock time remains in the future", "side-pool discovery completed"],
        },
        "safety": {"no_real_signing": True, "no_broadcast": True, "simulation": {"used": False}},
        "coverage_limitations": [
            {"kind": "rate_limit", "description": "Public RPC limited eth_getLogs to 50k-block windows.",
             "affects_checks": ["C-03"]},
        ],
        "report": {"path": "report.md"},
    }


VERDICT = ("NO-GO under a requirement for holder-sized exit; canonical LP principal is locked at the pin "
           "but side-pool custody is unknown.")


def valid_report(chain_id: int = 31337, address: str = TOKEN, block: int = BLOCK, block_hash: str = BLOCK_HASH,
                 extra: str = "", ratings_block: str | None = None) -> str:
    if ratings_block is None:
        ratings_block = ratings_lines(valid_manifest())
    ledger_rows_text = ledger_rows(valid_manifest())
    return f"""# SYNTHETIC FIXTURE report (not a real token)

## Verdict

{VERDICT}

```target-integrity
chain_id: {chain_id}
address: {address}
symbol: SYN
block_number: {block}
block_hash: {block_hash}
no_real_signing: true
no_broadcast: true
simulation_used: false
```

## Ratings

```ratings
{ratings_block}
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
{ledger_rows_text}
{extra}
"""


def ratings_lines(manifest: dict) -> str:
    keys = ("rating", "severity", "likelihood", "confidence", "coverage", "time_basis")
    return "\n".join(f"{k}: " + " | ".join(str(v.get(q, "")) for q in keys) for k, v in manifest["ratings"].items())


def ledger_rows(manifest: dict) -> str:
    rows = []
    for f in manifest["findings"]:
        pin = f.get("tx_hash") or str(f.get("pin_block"))
        cells = [f["id"], f["proposition"], str(f["chain_id"]), f["address"], pin, f["artifact"], f["decoding_basis"],
                 f["evidence_type"], f["confidence"], f["alternatives"], f["coverage"], f["stale_when"]]
        rows.append("| " + " | ".join(c.replace("|", "/") for c in cells) + " |")
    return "\n".join(rows)


def write(dirname: str, manifest: dict, report: str) -> None:
    path = os.path.join(HERE, dirname)
    os.makedirs(path, exist_ok=True)
    with open(os.path.join(path, "manifest.json"), "w", encoding="utf-8") as fh:
        json.dump(manifest, fh, indent=2)
        fh.write("\n")
    with open(os.path.join(path, "report.md"), "w", encoding="utf-8") as fh:
        fh.write(report)


def main() -> None:
    write("valid", valid_manifest(), valid_report())

    # 1. Same-symbol token substituted from another chain: the user asked for chain 8453,
    #    the packet was built by querying chain 31337 where a token with symbol SYN exists.
    m = valid_manifest()
    m["target"]["requested"]["chain_id"] = 8453
    write("reject-wrong-chain", m, valid_report())

    # 2. Report refers to the wrong target address.
    write("reject-wrong-target-report", valid_manifest(),
          valid_report(address="0x9999999999999999999999999999999999999999"))

    # 3. Fake or inconsistent block pin: hash disagrees with the captured header,
    #    and a second pin uses a placeholder hash.
    m = valid_manifest()
    m["pins"][0]["block_hash"] = "0x" + "ab" * 32
    m["pins"].append({"chain_id": 1, "block_number": 0, "block_hash": "0x" + "0" * 64, "timestamp_utc": "TBD",
                      "captured_header": {"number": "0x0", "hash": "0x" + "0" * 64, "parentHash": "0x" + "0" * 64,
                                          "timestamp": "0x0"}})
    write("reject-fake-pin", m, valid_report())

    # 4. Unknown check presented as a pass: the side-pool rating is favorable although its only
    #    basis check is unknown, and C-05 is marked presented_as pass while skipped.
    m = valid_manifest()
    m["ratings"]["side_pool_removal_risk"] = {"rating": "low", "basis_checks": ["C-03"], "severity": "none",
                                              "likelihood": "n/a", "confidence": "high",
                                              "coverage": "partial", "time_basis": "pin"}
    m["checks"][4]["presented_as"] = "pass"
    write("reject-unknown-as-pass", m, valid_report(ratings_block=ratings_lines(m)))

    print("fixtures written under", HERE)


if __name__ == "__main__":
    main()
