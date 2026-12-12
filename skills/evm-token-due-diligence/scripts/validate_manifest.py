#!/usr/bin/env python3
"""Validate a target-integrity manifest and (optionally) the report built from it.

Usage:
  python3 validate_manifest.py <manifest.json> [--report <report.md>] [--json]

Exit codes: 0 = PASS, 1 = FAIL (errors listed), 2 = usage or unreadable input.

What a PASS means: the manifest and report are internally consistent. It does
not establish RPC honesty, discovery completeness, or protocol safety.

Checks (each error carries a code):
  IDENT  requested vs observed chain/address, symbol hint vs resolved symbol
  META   metadata fields with explicit resolved/unresolved/nonstandard state
  PIN    block pins against captured headers; placeholder rejection
  SCOPE  chain, role, provenance, runtime status, code hash for scope addresses
  CHECK  check status values; unknown/skipped never counts as pass
  FIND   finding rows: required fields, pin or tx binding, chain/address in scope
  RATE   ratings cover all surfaces (broad/formal); favorable ratings need
         evidence-backed basis checks
  SAFE   no-real-signing / no-broadcast declarations and fork restrictions
  REPORT report target block matches manifest; manifest hash when declared
  LIMIT  coverage limitations reference known checks
Stdlib only. Requires Python 3.10+.
"""

from __future__ import annotations

import argparse
import datetime as dt
import hashlib
import json
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from keccak import checksum_status, is_hex_address  # noqa: E402

MANIFEST_VERSION = 1
EMPTY_CODE_HASH = "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470"

SURFACES = [
    "token_controls",
    "canonical_lp_principal_custody",
    "side_pool_removal_risk",
    "sellability_exit_depth",
    "current_concentration",
    "historical_launch_integrity",
    "admin_treasury_reward_custody",
    "reward_accounting_liveness",
    "utility_redemption_rights",
    "external_dependencies",
    "development_disclosure",
]
MODES = {"focused", "broad", "formal"}
RATINGS = {"low", "moderate", "high", "critical", "unknown"}
FAVORABLE_RATINGS = {"low", "moderate"}
CHECK_STATUSES = {"pass", "fail", "unknown", "skipped", "not_applicable"}
NON_EVIDENCE_STATUSES = {"unknown", "skipped", "not_applicable"}
CONFIDENCES = {"proven", "strong", "inference", "unknown"}
STRONG_CONFIDENCES = {"proven", "strong"}
META_STATUSES = {"resolved", "unresolved", "nonstandard"}
ROLES = {
    "token", "pool", "position_manager", "pool_manager", "hook", "locker", "router", "factory",
    "curve", "treasury", "fee_recipient", "vault", "reward_distributor", "multisig", "timelock",
    "proxy_admin", "implementation", "beacon", "deployer", "holder", "burn", "bridge", "oracle",
    "quote_asset", "other",
}
PROVENANCES = {
    "user-supplied", "rpc-call", "decoded-log", "storage", "runtime", "receipt", "calldata",
    "explorer", "dashboard", "website", "label", "derived",
}
RUNTIME_STATUSES = {"contract", "eoa", "unknown"}
EVIDENCE_TYPES = {
    "runtime", "storage", "rpc-call", "calldata", "receipt", "decoded-log", "trace", "explorer",
    "dashboard", "website", "label", "simulation-counterfactual", "user-supplied", "derived",
}
LIMIT_KINDS = {"rpc_timeout", "pruned", "rate_limit", "dns", "api_unavailable", "other"}
PLACEHOLDER_WORDS = {"", "tbd", "todo", "latest", "pending", "placeholder", "n/a", "none", "null", "xxx"}
HEX32_RE = re.compile(r"^0x[0-9a-fA-F]{64}$")
FINDING_ID_RE = re.compile(r"^F-\d{2,}$")
CHECK_ID_RE = re.compile(r"^C-\d{2,}$")
REPORT_BLOCK_RE = re.compile(r"```target-integrity\s*\n(.*?)\n```", re.DOTALL)


PIN_HASHES: dict[tuple[int, int], str] = {}
PROXY_UNRESOLVED = [False]
EXPECTED_IN_SCOPE: list[tuple[str, str]] = []


class Result:
    def __init__(self) -> None:
        self.errors: list[dict] = []
        self.warnings: list[dict] = []

    def error(self, code: str, message: str) -> None:
        self.errors.append({"code": code, "message": message})

    def warn(self, code: str, message: str) -> None:
        self.warnings.append({"code": code, "message": message})

    @property
    def ok(self) -> bool:
        return not self.errors


def _is_placeholder_hash(value: object) -> bool:
    if not isinstance(value, str):
        return True
    low = value.strip().lower()
    if low in PLACEHOLDER_WORDS:
        return True
    if not HEX32_RE.match(low):
        return True
    body = low[2:]
    return len(set(body)) == 1  # 0x000..., 0xfff..., 0x111...


def _is_placeholder_address(value: object) -> bool:
    if not isinstance(value, str):
        return True
    low = value.strip().lower()
    if low in PLACEHOLDER_WORDS or not is_hex_address(low):
        return True
    return len(set(low[2:])) == 1 and low[2:] != "0" * 40  # allow the zero address (burn sink)


def _parse_utc(value: object) -> dt.datetime | None:
    if not isinstance(value, str):
        return None
    text = value.strip()
    if not re.match(r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|\+00:00)$", text):
        return None
    try:
        parsed = dt.datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None or parsed.utcoffset() != dt.timedelta(0):
        return None
    return parsed


def _hex_int(value: object) -> int | None:
    if isinstance(value, int) and not isinstance(value, bool):
        return value
    if isinstance(value, str):
        try:
            return int(value, 16) if value.lower().startswith("0x") else int(value)
        except ValueError:
            return None
    return None


def _is_placeholder_text(value: object) -> bool:
    if not isinstance(value, str):
        return True
    low = value.strip().lower()
    return low in PLACEHOLDER_WORDS or low in {"fill", "..", "...", "-", "?", "wip"} or low.startswith("fill:")


UNFINISHED_WORDS = {"", "tbd", "todo", "fill", "placeholder", "xxx", "?", "-", "..", "...", "wip"}


def _is_unfinished_text(value: object) -> bool:
    """Like _is_placeholder_text but permits legitimate qualifier values such as none, n/a, unknown."""
    if not isinstance(value, str):
        return True
    low = value.strip().lower()
    return low in UNFINISHED_WORDS or low.startswith("fill:")


def _check_address(res: Result, code: str, label: str, value: object) -> str | None:
    if not is_hex_address(value):
        res.error(code, f"{label}: malformed address {value!r}")
        return None
    status = checksum_status(value)
    if status == "invalid":
        res.error(code, f"{label}: EIP-55 checksum mismatch for {value}")
        return None
    return value.lower()


# ---------------------------------------------------------------- sections

def check_identity(m: dict, res: Result) -> tuple[int | None, str | None]:
    target = m.get("target")
    if not isinstance(target, dict):
        res.error("IDENT", "target must be an object with requested and observed sub-objects")
        return None, None
    req, obs = target.get("requested"), target.get("observed")
    if not isinstance(req, dict) or not isinstance(obs, dict) or not req or not obs:
        res.error("IDENT", "target.requested and target.observed are both required objects")
        return None, None
    req_chain, obs_chain = _hex_int(req.get("chain_id")), _hex_int(obs.get("chain_id"))
    if req_chain is None or req_chain <= 0:
        res.error("IDENT", f"requested chain_id invalid: {req.get('chain_id')!r}")
    if obs_chain is None or obs_chain <= 0:
        res.error("IDENT", f"observed chain_id invalid: {obs.get('chain_id')!r}")
    if req_chain and obs_chain and req_chain != obs_chain:
        res.error("IDENT", f"chain mismatch: requested chain_id {req_chain} but queried chain_id {obs_chain}; "
                  "a same-symbol token on another chain is not the target")
    req_addr = _check_address(res, "IDENT", "requested address", req.get("address"))
    obs_addr = _check_address(res, "IDENT", "observed address", obs.get("address"))
    if req_addr and (_is_placeholder_address(req_addr) or int(req_addr, 16) == 0):
        res.error("IDENT", f"requested address is a placeholder or the zero address: {req_addr}")
    if obs_addr and int(obs_addr, 16) == 0:
        res.error("IDENT", "observed address is the zero address; a token target cannot be the zero address")
    if req_addr and obs_addr and req_addr != obs_addr:
        res.error("IDENT", f"address mismatch: requested {req_addr} but queried {obs_addr}")
    if not obs.get("rpc_host"):
        res.warn("IDENT", "observed.rpc_host missing; record the RPC host with credentials redacted")
    else:
        host = str(obs["rpc_host"])
        if not re.match(r"^(\[[0-9a-fA-F:]+\]|[A-Za-z0-9.-]+)(:\d{1,5})?$", host):
            res.error("IDENT", f"observed.rpc_host must be hostname[:port] only, got {host!r}; scheme, path and query "
                      "(which carry provider keys) must be redacted as target_packet.py does")
    return obs_chain, obs_addr


def check_metadata(m: dict, res: Result) -> dict:
    meta = m.get("metadata")
    if not isinstance(meta, dict):
        res.error("META", "metadata object is required (name, symbol, decimals, total_supply)")
        return {}
    resolved: dict = {}
    for field in ("name", "symbol", "decimals", "total_supply"):
        entry = meta.get(field)
        if not isinstance(entry, dict) or entry.get("status") not in META_STATUSES:
            res.error("META", f"metadata.{field} must be an object with status in {sorted(META_STATUSES)}")
            continue
        status, value = entry["status"], entry.get("value")
        if status == "resolved":
            if value is None or value == "":
                res.error("META", f"metadata.{field} is 'resolved' but has no value")
                continue
            if field == "decimals" and not (isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 255):
                res.error("META", f"metadata.decimals resolved value must be an integer 0..255, got {value!r}")
                continue
            if field == "total_supply" and not (isinstance(value, str) and value.isdigit()):
                res.error("META", "metadata.total_supply resolved value must be a decimal integer string (raw units)")
                continue
            resolved[field] = value
        elif status == "unresolved":
            if value not in (None, ""):
                res.error("META", f"metadata.{field} is 'unresolved' but carries a value; use status 'nonstandard' "
                          "for a decoded but nonstandard value")
            if not entry.get("reason"):
                res.error("META", f"metadata.{field} unresolved requires a reason (revert, bytes32 decode, missing selector)")
        else:  # nonstandard
            if not entry.get("note"):
                res.error("META", f"metadata.{field} nonstandard requires a note describing the decoding")
            elif value not in (None, ""):
                resolved[field] = value  # a decoded nonstandard value still binds identity
    target = m.get("target") if isinstance(m.get("target"), dict) else {}
    requested = target.get("requested") if isinstance(target.get("requested"), dict) else {}
    hint = requested.get("symbol_hint")
    if hint and "symbol" in resolved and str(hint).strip().lower() != str(resolved["symbol"]).strip().lower():
        if not target.get("identity_note") or _is_placeholder_text(target.get("identity_note")):
            res.error("IDENT", f"symbol hint {hint!r} does not match resolved symbol {resolved['symbol']!r}; "
                      "add target.identity_note explaining why the address is still the intended target, or fix the target")
    return resolved


def check_pins(m: dict, res: Result, obs_chain: int | None) -> dict[int, set[int]]:
    pins = m.get("pins")
    by_chain: dict[int, set[int]] = {}
    PIN_HASHES.clear()
    if not isinstance(pins, list) or not pins:
        res.error("PIN", "pins must be a non-empty list; every chain needs its own pin")
        return by_chain
    for i, pin in enumerate(pins):
        label = f"pins[{i}]"
        if not isinstance(pin, dict):
            res.error("PIN", f"{label}: not an object")
            continue
        chain = _hex_int(pin.get("chain_id"))
        number = _hex_int(pin.get("block_number"))
        bhash = pin.get("block_hash")
        ts = _parse_utc(pin.get("timestamp_utc"))
        header = pin.get("captured_header")
        if chain is None or chain <= 0:
            res.error("PIN", f"{label}: chain_id invalid")
            continue
        if number is None or number < 0:
            res.error("PIN", f"{label}: block_number must be a non-negative integer, got {pin.get('block_number')!r}")
        if _is_placeholder_hash(bhash):
            res.error("PIN", f"{label}: block_hash is missing, malformed, or a placeholder: {bhash!r}")
        if ts is None:
            res.error("PIN", f"{label}: timestamp_utc must be ISO-8601 UTC (e.g. 2026-01-01T00:00:00Z)")
        if not isinstance(header, dict):
            res.error("PIN", f"{label}: captured_header (raw eth_getBlockByNumber result) is required")
            continue
        h_number, h_hash, h_ts = _hex_int(header.get("number")), header.get("hash"), _hex_int(header.get("timestamp"))
        h_parent = header.get("parentHash")
        if h_number is None or number is None or h_number != number:
            res.error("PIN", f"{label}: block_number {number} does not equal captured_header.number {header.get('number')!r}")
        if not isinstance(h_hash, str) or _is_placeholder_hash(h_hash) or (isinstance(bhash, str) and h_hash.lower() != bhash.lower()):
            res.error("PIN", f"{label}: block_hash does not equal captured_header.hash")
        genesis_parent = number == 0 and isinstance(h_parent, str) and HEX32_RE.match(h_parent) and int(h_parent, 16) == 0
        if not genesis_parent and (h_parent is None or _is_placeholder_hash(h_parent)
                                   or (isinstance(h_hash, str) and str(h_parent).lower() == h_hash.lower())):
            res.error("PIN", f"{label}: captured_header.parentHash missing, placeholder, or equal to hash")
        if h_ts is None or ts is None:
            res.error("PIN", f"{label}: captured_header.timestamp missing")
        elif int(ts.timestamp()) != h_ts:
            res.error("PIN", f"{label}: timestamp_utc {pin.get('timestamp_utc')} does not equal captured_header.timestamp {h_ts}")
        if number is not None:
            by_chain.setdefault(chain, set()).add(number)
            if isinstance(bhash, str):
                prior = PIN_HASHES.get((chain, number))
                if prior is not None and prior != bhash.lower():
                    res.error("PIN", f"{label}: chain {chain} block {number} is pinned twice with different hashes; "
                              "a finding bound by pin_block would be ambiguous")
                PIN_HASHES[(chain, number)] = bhash.lower()
    if obs_chain is not None and obs_chain not in by_chain:
        res.error("PIN", f"no pin for the observed chain_id {obs_chain}")
    return by_chain


def check_scope(m: dict, res: Result, pins: dict[int, set[int]], obs_chain: int | None, obs_addr: str | None) -> dict[tuple[int, str], dict]:
    scope = m.get("scope")
    index: dict[tuple[int, str], dict] = {}
    if not isinstance(scope, list) or not scope:
        res.error("SCOPE", "scope must be a non-empty list of material addresses")
        return index
    for i, item in enumerate(scope):
        label = f"scope[{i}]"
        if not isinstance(item, dict):
            res.error("SCOPE", f"{label}: not an object")
            continue
        addr = _check_address(res, "SCOPE", f"{label}.address", item.get("address"))
        chain = _hex_int(item.get("chain_id"))
        if chain is None or chain <= 0:
            res.error("SCOPE", f"{label}: chain_id invalid")
            continue
        if chain not in pins:
            res.error("SCOPE", f"{label}: chain_id {chain} has no pin; every scope chain needs its own pin")
        if item.get("role") not in ROLES:
            res.error("SCOPE", f"{label}: role {item.get('role')!r} not in {sorted(ROLES)}")
        if item.get("provenance") not in PROVENANCES:
            res.error("SCOPE", f"{label}: provenance {item.get('provenance')!r} not in {sorted(PROVENANCES)}")
        rstatus = item.get("runtime_status")
        if rstatus not in RUNTIME_STATUSES:
            res.error("SCOPE", f"{label}: runtime_status {rstatus!r} not in {sorted(RUNTIME_STATUSES)}")
        code_hash = item.get("code_hash")
        if rstatus == "contract":
            if _is_placeholder_hash(code_hash):
                res.error("SCOPE", f"{label}: contract requires a real code_hash (keccak256 of runtime)")
            elif str(code_hash).lower() == EMPTY_CODE_HASH:
                res.error("SCOPE", f"{label}: runtime_status is contract but code_hash is the empty-code hash")
        elif rstatus == "eoa" and isinstance(code_hash, str) and code_hash.lower() not in ("", EMPTY_CODE_HASH):
            res.error("SCOPE", f"{label}: runtime_status is eoa but code_hash is non-empty")
        elif rstatus == "unknown" and not item.get("reason"):
            res.error("SCOPE", f"{label}: runtime_status unknown requires a reason (coverage limitation)")
        if addr is None:
            continue
        key = (chain, addr)
        if key in index:
            prev = index[key]
            if prev.get("runtime_status") != rstatus or (prev.get("code_hash") or "").lower() != (code_hash or "").lower():
                res.error("SCOPE", f"{label}: conflicting runtime identity for {addr} on chain {chain}")
            if prev.get("role") != item.get("role"):
                res.warn("SCOPE", f"{label}: {addr} listed twice with roles {prev.get('role')} and {item.get('role')}")
        index[key] = item
    if obs_chain is not None:
        for role, addr in EXPECTED_IN_SCOPE:
            entry = index.get((obs_chain, addr))
            if entry is None:
                res.error("SCOPE", f"proxy {role} {addr} must appear in scope on chain {obs_chain} with a resolved "
                          "runtime status and code hash; the executing code is otherwise unrated")
            elif role != "upgrade_authority" and entry.get("runtime_status") != "contract":
                res.error("SCOPE", f"proxy {role} {addr} is in scope but not resolved as a contract")
            elif role == "upgrade_authority" and entry.get("runtime_status") not in ("contract", "eoa"):
                res.error("SCOPE", f"proxy upgrade authority {addr} is in scope but its runtime status is unresolved")
    if obs_chain is not None and obs_addr is not None:
        tok = index.get((obs_chain, obs_addr))
        if tok is None:
            res.error("SCOPE", f"target {obs_addr} on chain {obs_chain} is not listed in scope with role 'token'")
        else:
            if tok.get("role") != "token":
                res.error("SCOPE", f"target {obs_addr} must have role 'token' in scope, got {tok.get('role')!r}")
            if tok.get("runtime_status") != "contract":
                res.error("SCOPE", "target token runtime_status must be 'contract'")
            rt = m.get("runtime") if isinstance(m.get("runtime"), dict) else {}
            if rt.get("code_hash") and tok.get("code_hash") and str(rt["code_hash"]).lower() != str(tok["code_hash"]).lower():
                res.error("SCOPE", "runtime.code_hash does not equal the scope token code_hash")
    return index


def check_runtime(m: dict, res: Result) -> None:
    EXPECTED_IN_SCOPE.clear()
    PROXY_UNRESOLVED[0] = False
    rt = m.get("runtime")
    if not isinstance(rt, dict):
        res.error("SCOPE", "runtime object (code_hash, proxy) is required")
        return
    if _is_placeholder_hash(rt.get("code_hash")) or str(rt.get("code_hash")).lower() == EMPTY_CODE_HASH:
        res.error("SCOPE", "runtime.code_hash must be the keccak256 of non-empty deployed runtime")
    proxy = rt.get("proxy")
    if not isinstance(proxy, dict) or proxy.get("pattern") not in {"none", "eip1967", "beacon", "uups", "minimal", "custom", "unknown"}:
        res.error("SCOPE", "runtime.proxy.pattern must be one of none|eip1967|beacon|uups|minimal|custom|unknown")
        return
    if proxy["pattern"] == "none":
        stray = [k for k in ("implementation", "admin", "beacon") if proxy.get(k) not in (None, "", False)]
        if stray:
            res.error("SCOPE", f"runtime.proxy.pattern is none but {stray} are set; either the runtime is a proxy "
                      "(set the pattern) or these fields must be null")
    if proxy["pattern"] in {"eip1967", "uups", "beacon", "minimal", "custom"}:
        impl = proxy.get("implementation")
        if not is_hex_address(impl) or _is_placeholder_address(impl) or int(str(impl), 16) == 0:
            res.error("SCOPE", f"proxy pattern {proxy['pattern']} requires a real runtime.proxy.implementation address "
                      f"(zero or placeholder addresses are rejected), got {impl!r}")
        else:
            EXPECTED_IN_SCOPE.append(("implementation", str(impl).lower()))
        if proxy["pattern"] == "beacon":
            beacon = proxy.get("beacon")
            if not is_hex_address(beacon) or _is_placeholder_address(beacon) or int(str(beacon), 16) == 0:
                res.error("SCOPE", f"beacon proxy requires a real runtime.proxy.beacon address, got {beacon!r}")
            else:
                EXPECTED_IN_SCOPE.append(("beacon", str(beacon).lower()))
        authority = proxy.get("upgrade_authority")
        if proxy["pattern"] == "minimal" and authority == "none":
            if not proxy.get("upgrade_authority_reason"):
                res.error("SCOPE", "runtime.proxy.upgrade_authority 'none' requires upgrade_authority_reason "
                          "(e.g. EIP-1167 clone with the implementation embedded in immutable runtime)")
        elif is_hex_address(authority):
            if checksum_status(authority) == "invalid":
                res.error("SCOPE", "runtime.proxy.upgrade_authority has an invalid EIP-55 checksum")
            elif int(authority, 16) == 0 or _is_placeholder_address(authority):
                res.error("SCOPE", "runtime.proxy.upgrade_authority is the zero or a placeholder address")
            else:
                EXPECTED_IN_SCOPE.append(("upgrade_authority", str(authority).lower()))
        elif authority == "unresolved":
            if not proxy.get("upgrade_authority_reason"):
                res.error("SCOPE", "runtime.proxy.upgrade_authority 'unresolved' requires upgrade_authority_reason")
            PROXY_UNRESOLVED[0] = True  # executing-code authority unknown: same restrictions as an unknown shape
        else:
            res.error("SCOPE", "proxy requires runtime.proxy.upgrade_authority as a 0x address or the literal "
                      "'unresolved' with upgrade_authority_reason ('none' is allowed only for pattern minimal)")
    if proxy["pattern"] == "unknown" and not proxy.get("reason"):
        res.error("SCOPE", "runtime.proxy.pattern unknown requires a reason")
    if proxy["pattern"] == "unknown":
        PROXY_UNRESOLVED[0] = True
    admin = proxy.get("admin")
    if proxy["pattern"] != "none" and admin not in (None, "", False):
        if not is_hex_address(admin) or int(str(admin), 16) == 0 or _is_placeholder_address(admin):
            res.error("SCOPE", f"runtime.proxy.admin must be a real address when set, got {admin!r}")
        else:
            authority = proxy.get("upgrade_authority")
            if is_hex_address(authority) and str(authority).lower() != str(admin).lower():
                res.error("SCOPE", "runtime.proxy.admin differs from runtime.proxy.upgrade_authority; the EIP-1967 admin "
                          "controls a transparent proxy, so reconcile the two or mark the authority unresolved")
            EXPECTED_IN_SCOPE.append(("upgrade_authority", str(admin).lower()))


def check_findings(m: dict, res: Result, pins: dict[int, set[int]], scope: dict[tuple[int, str], dict]) -> dict[str, dict]:
    findings = m.get("findings")
    index: dict[str, dict] = {}
    if not isinstance(findings, list):
        res.error("FIND", "findings must be a list (may be empty only in focused mode with no checks)")
        return index
    required = ("proposition", "chain_id", "address", "artifact", "decoding_basis", "evidence_type",
                "confidence", "alternatives", "coverage", "stale_when")
    TEXT_FIELDS = {"proposition", "artifact", "decoding_basis", "alternatives", "coverage", "stale_when"}
    for i, f in enumerate(findings):
        label = f"findings[{i}]"
        if not isinstance(f, dict):
            res.error("FIND", f"{label}: not an object")
            continue
        fid = f.get("id")
        if not isinstance(fid, str) or not FINDING_ID_RE.match(fid):
            res.error("FIND", f"{label}: id must look like F-01")
            continue
        if fid in index:
            res.error("FIND", f"{fid}: duplicate finding id")
        index[fid] = f
        for key in required:
            if not f.get(key):
                res.error("FIND", f"{fid}: missing {key}")
            elif key in TEXT_FIELDS and _is_placeholder_text(f.get(key)):
                res.error("FIND", f"{fid}: {key} is a placeholder ({f.get(key)!r}); a finding with placeholder "
                          "evidence cannot support any check")
        if f.get("evidence_type") not in EVIDENCE_TYPES:
            res.error("FIND", f"{fid}: evidence_type {f.get('evidence_type')!r} not in {sorted(EVIDENCE_TYPES)}")
        if f.get("confidence") not in CONFIDENCES:
            res.error("FIND", f"{fid}: confidence {f.get('confidence')!r} not in {sorted(CONFIDENCES)}")
        if f.get("confidence") in STRONG_CONFIDENCES and f.get("evidence_type") in {"explorer", "dashboard", "website", "label", "user-supplied"}:
            res.error("FIND", f"{fid}: confidence {f['confidence']} is not allowed for evidence_type {f['evidence_type']} "
                      "(discovery or corroboration only)")
        chain = _hex_int(f.get("chain_id"))
        addr = _check_address(res, "FIND", f"{fid}.address", f.get("address"))
        if chain is None or chain not in pins:
            res.error("FIND", f"{fid}: chain_id {f.get('chain_id')!r} has no pin")
        elif addr and (chain, addr) not in scope:
            res.error("FIND", f"{fid}: address {addr} on chain {chain} is not in scope")
        pin_block, tx_hash = _hex_int(f.get("pin_block")), f.get("tx_hash")
        if pin_block is None and tx_hash is None:
            res.error("FIND", f"{fid}: needs pin_block (current state) or tx_hash (historical evidence)")
        if pin_block is not None and chain in pins and pin_block not in pins[chain]:
            res.error("FIND", f"{fid}: pin_block {pin_block} is not a recorded pin for chain {chain}")
        if tx_hash is not None and _is_placeholder_hash(tx_hash):
            res.error("FIND", f"{fid}: tx_hash malformed or placeholder")
        if f.get("evidence_type") == "simulation-counterfactual":
            label = str(f.get("counterfactual_label") or "")
            prop = str(f.get("proposition") or "")
            if not label:
                res.error("SAFE", f"{fid}: simulation evidence requires counterfactual_label naming the fork pin")
            if "counterfactual" not in prop.lower() or (pin_block is not None
                                                          and not re.search(r"(?<!\d)" + str(pin_block) + r"(?!\d)", prop)):
                res.error("SAFE", f"{fid}: a simulation proposition must itself say 'counterfactual' and name the fork "
                          f"block {pin_block}, so the published ledger row cannot read as an observed result")
    return index


def check_checks(m: dict, res: Result, findings: dict[str, dict]) -> dict[str, dict]:
    checks = m.get("checks")
    index: dict[str, dict] = {}
    if not isinstance(checks, list):
        res.error("CHECK", "checks must be a list")
        return index
    for i, c in enumerate(checks):
        label = f"checks[{i}]"
        if not isinstance(c, dict):
            res.error("CHECK", f"{label}: not an object")
            continue
        cid = c.get("id")
        if not isinstance(cid, str) or not CHECK_ID_RE.match(cid):
            res.error("CHECK", f"{label}: id must look like C-01")
            continue
        if cid in index:
            res.error("CHECK", f"{cid}: duplicate check id")
        index[cid] = c
        if c.get("surface") not in SURFACES:
            res.error("CHECK", f"{cid}: surface {c.get('surface')!r} not in {SURFACES}")
        if not c.get("description"):
            res.error("CHECK", f"{cid}: description required")
        status = c.get("status")
        if status not in CHECK_STATUSES:
            res.error("CHECK", f"{cid}: status {status!r} not in {sorted(CHECK_STATUSES)}")
            continue
        if PROXY_UNRESOLVED[0] and c.get("surface") == "token_controls" and status == "pass":
            res.error("CHECK", f"{cid}: token_controls check cannot pass while the proxy shape or its upgrade "
                      "authority is unresolved; the executing code or who can replace it is unknown")
        evidence = c.get("evidence") or []
        if not isinstance(evidence, list):
            res.error("CHECK", f"{cid}: evidence must be a list of finding ids")
            evidence = []
        missing = [e for e in evidence if e not in findings]
        if missing:
            res.error("CHECK", f"{cid}: references unknown findings {missing}")
        if status in ("pass", "fail"):
            if not evidence:
                res.error("CHECK", f"{cid}: status {status} requires at least one evidence finding")
            elif status == "pass" and not any(findings[e].get("confidence") in STRONG_CONFIDENCES for e in evidence if e in findings):
                res.error("CHECK", f"{cid}: pass requires at least one finding with confidence proven or strong; "
                          "an inference or unknown cannot make a check pass")
            if status == "pass" and any(findings[e].get("confidence") == "unknown" for e in evidence if e in findings):
                res.error("CHECK", f"{cid}: pass cites a finding with confidence unknown")
            if status == "fail" and evidence and not any(findings[e].get("confidence") in ("proven", "strong", "inference")
                                                        for e in evidence if e in findings):
                res.error("CHECK", f"{cid}: fail rests only on findings with confidence unknown; keep the check unknown "
                          "until evidence establishes the failure")
        else:
            if not c.get("reason") or _is_placeholder_text(c.get("reason")):
                res.error("CHECK", f"{cid}: status {status} requires a concrete reason (no placeholders)")
            if status in NON_EVIDENCE_STATUSES and c.get("presented_as"):
                if str(c["presented_as"]).lower() == "pass":
                    res.error("CHECK", f"{cid}: status {status} presented as pass; an unknown or skipped check is never a pass")
    return index


def check_ratings(m: dict, res: Result, checks: dict[str, dict], mode: str) -> None:
    ratings = m.get("ratings")
    if not isinstance(ratings, dict):
        res.error("RATE", "ratings object is required")
        return
    if mode in ("broad", "formal"):
        missing = [s for s in SURFACES if s not in ratings]
        if missing:
            res.error("RATE", f"{mode} report must rate every surface; missing {missing}")
        covered = {c.get("surface") for c in checks.values()}
        unchecked = [s for s in SURFACES if s not in covered]
        if unchecked:
            res.error("RATE", f"{mode} report must record at least one check per surface; none for {unchecked} "
                      "(record an unperformed surface as a check with status unknown or skipped and a reason)")
    for surface, entry in ratings.items():
        if surface not in SURFACES:
            res.error("RATE", f"ratings.{surface}: unknown surface")
            continue
        if not isinstance(entry, dict) or entry.get("rating") not in RATINGS:
            res.error("RATE", f"ratings.{surface}: rating must be one of {sorted(RATINGS)}")
            continue
        rating = entry["rating"]
        basis = entry.get("basis_checks")
        if basis is None:
            basis = []
        if not isinstance(basis, list) or any(not isinstance(b, str) for b in basis):
            res.error("RATE", f"ratings.{surface}: basis_checks must be a list of check ids")
            continue
        unknown_basis = [b for b in basis if b in checks and checks[b].get("status") in NON_EVIDENCE_STATUSES]
        missing_basis = [b for b in basis if b not in checks]
        if missing_basis:
            res.error("RATE", f"ratings.{surface}: basis_checks reference unknown checks {missing_basis}")
        foreign = [b for b in basis if b in checks and checks[b].get("surface") != surface]
        if foreign:
            res.error("RATE", f"ratings.{surface}: basis_checks {foreign} belong to another surface; "
                      "a rating rests only on checks of its own surface")
        for key in ("confidence", "coverage"):
            if not entry.get(key) or _is_unfinished_text(entry.get(key)):
                res.error("RATE", f"ratings.{surface}: {key} required (concrete, no placeholders)")
        if mode in ("broad", "formal"):
            for key in ("severity", "likelihood", "time_basis"):
                if not entry.get(key) or _is_unfinished_text(entry.get(key)):
                    res.error("RATE", f"ratings.{surface}: {key} required for {mode} reports (concrete, no placeholders)")
        if surface == "token_controls" and PROXY_UNRESOLVED[0] and rating != "unknown":
            res.error("RATE", "ratings.token_controls must be unknown while the proxy shape or its upgrade authority is unresolved")
        if rating == "unknown":
            if not entry.get("reason") or _is_placeholder_text(entry.get("reason")):
                res.error("RATE", f"ratings.{surface}: unknown rating requires a concrete reason (no placeholders)")
            continue
        if not basis:
            res.error("RATE", f"ratings.{surface}: rating {rating} requires basis_checks")
        if rating in FAVORABLE_RATINGS and unknown_basis:
            res.error("RATE", f"ratings.{surface}: favorable rating {rating} rests on {unknown_basis} with status "
                      "unknown/skipped/not_applicable; an unknown check is never a pass")
        if rating in FAVORABLE_RATINGS and basis and all(checks.get(b, {}).get("status") != "pass" for b in basis):
            res.error("RATE", f"ratings.{surface}: favorable rating {rating} has no passing basis check")
        failed_on_surface = [cid for cid, c in checks.items() if c.get("surface") == surface and c.get("status") == "fail"]
        if rating in FAVORABLE_RATINGS and failed_on_surface:
            res.error("RATE", f"ratings.{surface}: favorable rating {rating} while checks {failed_on_surface} on this "
                      "surface failed; a failed check is not averaged away or left out of the basis")
    verdict = m.get("verdict")
    if not isinstance(verdict, dict) or not verdict.get("statement"):
        res.error("RATE", "verdict.statement is required")
    elif _is_placeholder_text(verdict.get("statement")) or len(str(verdict.get("statement")).strip()) < 20:
        res.error("RATE", "verdict.statement is a placeholder or too short to be a conditional verdict")
    else:
        text = str(verdict["statement"]).lower()
        if re.search(r"\bguaranteed\b|\bwill (go up|moon|profit)\b|\brug[- ]?proof\b|\bno risk\b", text):
            res.error("RATE", "verdict uses unconditional safety or return language")
        for match in re.finditer(r"\bsafe\b", text):
            before = text[max(0, match.start() - 12):match.start()]
            if not re.search(r"\b(not|never|un)\s*$", before):
                res.error("RATE", "verdict calls the token 'safe' without a negation; state the bounded condition "
                          "instead (e.g. 'no current executable removal path found at the pinned block')")
                break
        cond = verdict.get("conditional_on")
        if not isinstance(cond, list) or not cond or any(not isinstance(c, str) or _is_placeholder_text(c) or len(c.strip()) < 8
                                                          for c in cond):
            res.error("RATE", "verdict.conditional_on must be a non-empty list of concrete condition sentences "
                      "(no placeholders such as TBD or FILL)")


def check_safety(m: dict, res: Result, findings: dict[str, dict], pins: dict[int, set[int]]) -> None:
    safety = m.get("safety")
    if not isinstance(safety, dict):
        res.error("SAFE", "safety object is required (no_real_signing, no_broadcast, simulation)")
        return
    if safety.get("no_real_signing") is not True:
        res.error("SAFE", "safety.no_real_signing must be true")
    if safety.get("no_broadcast") is not True:
        res.error("SAFE", "safety.no_broadcast must be true")
    sim = safety.get("simulation")
    if not isinstance(sim, dict) or "used" not in sim:
        res.error("SAFE", "safety.simulation.used (true/false) is required")
        return
    sim_findings = [fid for fid, f in findings.items() if f.get("evidence_type") == "simulation-counterfactual"]
    fork_chain = _hex_int(sim.get("fork_chain_id")) if isinstance(sim, dict) else None
    fork_block = _hex_int(sim.get("fork_block_number")) if isinstance(sim, dict) else None
    for fid in sim_findings:
        f = findings[fid]
        if _hex_int(f.get("chain_id")) != fork_chain or _hex_int(f.get("pin_block")) != fork_block:
            res.error("SAFE", f"{fid}: simulation evidence must cite the declared fork tuple chain {fork_chain} "
                      f"block {fork_block} in chain_id/pin_block; it cites {f.get('chain_id')!r}/{f.get('pin_block')!r}")
    if sim["used"] is False:
        if sim_findings:
            res.error("SAFE", f"simulation.used is false but findings {sim_findings} are simulation evidence")
        return
    if sim["used"] is not True:
        res.error("SAFE", "safety.simulation.used must be a boolean")
        return
    for key in ("fork_verified", "no_real_credentials", "results_labeled_counterfactual"):
        if sim.get(key) is not True:
            res.error("SAFE", f"simulation.{key} must be true when simulation is used")
    impersonated = sim.get("impersonated_accounts")
    if impersonated is None:
        res.error("SAFE", "simulation.impersonated_accounts must be a list (empty when only synthetic dev accounts were used)")
    elif not isinstance(impersonated, list) or any(not is_hex_address(a) for a in impersonated):
        res.error("SAFE", "simulation.impersonated_accounts must be a list of 0x addresses")
    fork_chain = _hex_int(sim.get("fork_chain_id"))
    fork_block = _hex_int(sim.get("fork_block_number"))
    fork_hash = sim.get("fork_block_hash")
    if fork_chain is None or fork_chain not in pins:
        res.error("SAFE", "simulation.fork_chain_id must equal a pinned chain")
    elif fork_block is None or fork_block not in pins[fork_chain]:
        res.error("SAFE", "simulation.fork_block_number must equal a recorded pin on the fork chain")
    elif _is_placeholder_hash(fork_hash):
        res.error("SAFE", "simulation.fork_block_hash must be the verified fork block hash")
    elif str(fork_hash).lower() != PIN_HASHES.get((fork_chain, fork_block)):
        res.error("SAFE", f"simulation.fork_block_hash does not equal the recorded pin hash for chain {fork_chain} "
                  f"block {fork_block}; the fork loaded a different state")
    host = str(sim.get("fork_rpc_host") or "")
    if host and not re.match(r"^(localhost|127\.0\.0\.1|\[::1\]|0\.0\.0\.0)(:\d+)?$", host):
        res.error("SAFE", f"simulation.fork_rpc_host must be a local endpoint, got {host!r}")
    if not host:
        res.error("SAFE", "simulation.fork_rpc_host is required when simulation was used; it must be the local fork endpoint")


def check_limitations(m: dict, res: Result, checks: dict[str, dict]) -> None:
    limits = m.get("coverage_limitations", [])
    if not isinstance(limits, list):
        res.error("LIMIT", "coverage_limitations must be a list")
        return
    for i, lim in enumerate(limits):
        if not isinstance(lim, dict) or lim.get("kind") not in LIMIT_KINDS or not lim.get("description"):
            res.error("LIMIT", f"coverage_limitations[{i}]: needs kind in {sorted(LIMIT_KINDS)} and description")
            continue
        affected = lim.get("affects_checks")
        if not isinstance(affected, list) or not affected:
            res.error("LIMIT", f"coverage_limitations[{i}]: affects_checks must be a non-empty list of check ids; "
                      "a limitation that affects nothing is not a limitation")
            continue
        for cid in affected:
            if cid not in checks:
                res.error("LIMIT", f"coverage_limitations[{i}]: affects unknown check {cid}")
            elif checks[cid].get("status") == "pass":
                res.error("LIMIT", f"coverage_limitations[{i}]: check {cid} is affected by a limitation but has status pass")


def check_report(m: dict, res: Result, report_path: str | None, manifest_path: str, obs_chain: int | None,
                 obs_addr: str | None, pins: dict[int, set[int]], resolved_meta: dict, mode: str) -> None:
    declared = m.get("report")
    if declared is None:
        declared = {}
    if not isinstance(declared, dict):
        res.error("REPORT", "manifest.report must be an object with path (and optional sha256)")
        declared = {}
    if mode in ("broad", "formal") and not declared.get("path"):
        res.error("REPORT", f"{mode} mode requires report.path in the manifest so the deliverable is identified")
    if declared.get("path") and report_path is not None:
        expected = os.path.realpath(os.path.join(os.path.dirname(os.path.abspath(manifest_path)), str(declared["path"])))
        if expected != os.path.realpath(report_path):
            res.error("REPORT", f"manifest report.path resolves to {expected} but --report is {os.path.realpath(report_path)}; "
                      "validate the report the manifest declares")
    if report_path is None:
        if mode in ("broad", "formal"):
            res.error("REPORT", f"{mode} mode requires --report; the report identity, ratings, verdict, ledger and "
                      "coverage limitations must validate together with the manifest")
        return
    try:
        with open(report_path, "rb") as fh:
            raw = fh.read()
        text = raw.decode("utf-8")
    except (OSError, UnicodeDecodeError) as exc:
        res.error("REPORT", f"cannot read report: {exc}")
        return
    blocks = REPORT_BLOCK_RE.findall(text)
    if not blocks:
        res.error("REPORT", "report lacks a ```target-integrity fenced block")
        return
    if len(blocks) > 1:
        res.error("REPORT", f"report has {len(blocks)} target-integrity blocks; exactly one is allowed")
        return
    match = REPORT_BLOCK_RE.search(text)
    block: dict[str, str] = {}
    for line in match.group(1).splitlines():
        if ":" in line:
            k, v = line.split(":", 1)
            key = k.strip().lower()
            if key in block:
                res.error("REPORT", f"report target-integrity block repeats key {key!r}; a contradictory duplicate is rejected")
            block[key] = v.strip()
    r_chain = _hex_int(block.get("chain_id"))
    r_addr = _check_address(res, "REPORT", "report address", block.get("address"))
    if obs_chain is not None and r_chain != obs_chain:
        res.error("REPORT", f"report chain_id {block.get('chain_id')!r} does not equal manifest observed chain_id {obs_chain}")
    if obs_addr is not None and r_addr != obs_addr:
        res.error("REPORT", f"report address {block.get('address')!r} does not equal manifest target {obs_addr}")
    r_block = _hex_int(block.get("block_number"))
    r_hash = block.get("block_hash", "")
    if obs_chain in pins and r_block not in pins[obs_chain]:
        res.error("REPORT", f"report block_number {block.get('block_number')!r} is not a recorded pin for chain {obs_chain}")
    elif obs_chain is not None and r_block is not None and r_hash.lower() != PIN_HASHES.get((obs_chain, r_block)):
        res.error("REPORT", f"report block_hash does not equal the recorded pin hash for chain {obs_chain} block {r_block}")
    if "symbol" in resolved_meta:
        if "symbol" not in block:
            res.error("REPORT", "report target-integrity block must state the symbol because the manifest resolved one")
        elif block["symbol"].strip().lower() != str(resolved_meta["symbol"]).lower():
            res.error("REPORT", f"report symbol {block['symbol']!r} does not equal resolved symbol {resolved_meta['symbol']!r}")
    for key in ("no_real_signing", "no_broadcast"):
        if block.get(key, "").lower() != "true":
            res.error("REPORT", f"report target-integrity block must declare {key}: true")
    safety = m.get("safety") if isinstance(m.get("safety"), dict) else {}
    simulation = safety.get("simulation") if isinstance(safety.get("simulation"), dict) else {}
    sim_used = simulation.get("used")
    if str(block.get("simulation_used", "")).lower() != str(bool(sim_used)).lower():
        res.error("REPORT", f"report simulation_used {block.get('simulation_used')!r} does not equal manifest safety.simulation.used {sim_used!r}")
    if sim_used and block.get("fork_verified", "").lower() != "true":
        res.error("REPORT", "report must declare fork_verified: true when simulation was used")
    if block.get("manifest_sha256"):
        if declared.get("sha256"):
            res.error("REPORT", "report declares manifest_sha256 and the manifest declares report.sha256; the two "
                      "digests are circular. Keep manifest_sha256 in the report (formal mode) and drop report.sha256, "
                      "or store the report digest outside the manifest")
        with open(manifest_path, "rb") as fh:
            digest = hashlib.sha256(fh.read()).hexdigest()
        if block["manifest_sha256"].lower().removeprefix("0x") != digest:
            res.error("REPORT", "report manifest_sha256 does not equal the sha256 of the manifest file")
    elif mode == "formal":
        res.error("REPORT", "formal mode requires manifest_sha256 in the report target-integrity block")
    if declared.get("sha256"):
        digest = hashlib.sha256(raw).hexdigest()
        if str(declared["sha256"]).lower().removeprefix("0x") != digest:
            res.error("REPORT", "manifest report.sha256 does not equal the sha256 of the report file")
    if re.search(r"\b(unknown|skipped|not checked)\b[^\n]{0,40}\b(pass|passed|ok)\b", text, re.IGNORECASE):
        res.warn("REPORT", "report text places 'unknown/skipped' near 'pass'; confirm no unknown check is presented as a pass")
    if mode in ("broad", "formal"):
        check_report_content(m, res, text)


RATINGS_BLOCK_RE = re.compile(r"```ratings\s*\n(.*?)\n```", re.DOTALL)


def _unique_section(res: Result, text: str, title: str) -> "re.Match[str] | None":
    """Return the body of the one heading whose title is exactly `title`; record an error otherwise.

    Only exact titles count, so a sub-heading such as "### Verdict rationale" is not a second section.
    """
    pattern = re.compile(r"^#+[ \t]*" + re.escape(title) + r"[ \t#]*\r?(?:\n|\Z)(.*?)(?=^#+\s|\Z)",
                         re.IGNORECASE | re.MULTILINE | re.DOTALL)
    found = list(pattern.finditer(text))
    if not found:
        res.error("REPORT", f"broad/formal report lacks a '{title}' section")
        return None
    if len(found) > 1:
        res.error("REPORT", f"report has {len(found)} '{title}' sections; exactly one is allowed")
        return None
    return found[0]


def check_report_content(m: dict, res: Result, text: str) -> None:
    """Broad/formal reports must restate the manifest's ratings, verdict and cited findings."""
    ratings = m.get("ratings") if isinstance(m.get("ratings"), dict) else {}
    match = RATINGS_BLOCK_RE.search(text)
    ratings_blocks = len(RATINGS_BLOCK_RE.findall(text))
    if not match:
        res.error("REPORT", "broad/formal report lacks a ```ratings fenced block restating every surface rating")
    elif ratings_blocks > 1:
        res.error("REPORT", f"report has {ratings_blocks} ratings blocks; exactly one is allowed")
    else:
        stated: dict[str, list[str]] = {}
        for line in match.group(1).splitlines():
            if ":" in line:
                k, v = line.split(":", 1)
                key = k.strip().lower()
                if key in stated:
                    res.error("REPORT", f"report ratings block repeats surface {key!r}; contradictory duplicates are rejected")
                stated[key] = [c.strip().lower() for c in v.split("|")]
        qualifiers = ["rating", "severity", "likelihood", "confidence", "coverage", "time_basis"]
        undeclared = sorted(set(stated) - set(SURFACES))
        if undeclared:
            res.error("REPORT", f"report ratings block lists undeclared keys {undeclared}; only the eleven surfaces are allowed")
        for surface in SURFACES:
            entry = ratings.get(surface) if isinstance(ratings.get(surface), dict) else {}
            got = stated.get(surface)
            if got is None:
                res.error("REPORT", f"report ratings block omits {surface}")
                continue
            if len(got) != len(qualifiers):
                res.error("REPORT", f"report ratings line for {surface} must carry {len(qualifiers)} fields "
                          f"({' | '.join(qualifiers)}), got {len(got)}")
                continue
            for name, value in zip(qualifiers, got):
                want = " ".join(str(entry.get(name, "")).split()).lower()
                if want and value != want:
                    res.error("REPORT", f"report states {surface} {name} {value!r} but the manifest says {want!r}")
    verdict_obj = m.get("verdict") if isinstance(m.get("verdict"), dict) else {}
    verdict = str(verdict_obj.get("statement") or "").strip()
    section = _unique_section(res, text, "Verdict")
    if section and verdict:
        visible = re.sub(r"<!--.*?-->", " ", section.group(1), flags=re.DOTALL)
        if " ".join(verdict.split()) not in " ".join(visible.split()):
            res.error("REPORT", "the Verdict section does not contain the manifest verdict statement verbatim")
    cited = set()
    checks_list = m.get("checks") if isinstance(m.get("checks"), list) else []
    for c in checks_list:
        if isinstance(c, dict) and c.get("status") in ("pass", "fail"):
            cited.update(e for e in (c.get("evidence") or []) if isinstance(e, str))
    missing = sorted(fid for fid in cited if not re.search(r"\b" + re.escape(fid) + r"\b", text))
    if missing:
        res.error("REPORT", f"report never cites findings {missing} that back pass/fail checks in the manifest")
    limits_section = _unique_section(res, text, "Coverage limitations")
    if limits_section:
        stated_limits = []
        for line in limits_section.group(1).splitlines():
            if line.strip().startswith("|"):
                cells = [c.strip() for c in line.strip().strip("|").split("|")]
                if not cells or cells[0].lower() in ("kind", "") or set(cells[0]) <= {"-", ":"}:
                    continue  # header or separator row
                if len(cells) < 3 or cells[0].lower() not in LIMIT_KINDS:
                    res.error("REPORT", f"report coverage limitations row {cells[0]!r} has an unknown kind or too few cells; "
                              f"kinds are {sorted(LIMIT_KINDS)}")
                    continue
                stated_limits.append((cells[0].lower(), " ".join(cells[1].split()).lower(),
                                      {c.strip() for c in cells[2].split(",") if c.strip()}))
        manifest_limits = [(str(l.get("kind", "")).lower(), " ".join(str(l.get("description", "")).split()).lower(),
                            set(l.get("affects_checks") or []))
                           for l in (m.get("coverage_limitations") if isinstance(m.get("coverage_limitations"), list) else [])
                           if isinstance(l, dict)]
        for kind, desc, affects in manifest_limits:
            if not any(kind == k and desc == d and affects == a for k, d, a in stated_limits):
                res.error("REPORT", f"report coverage limitations table lacks the manifest limitation "
                          f"({kind}: {desc[:60]!r}, affects {sorted(affects)}) with matching affected checks")
        for kind, desc, affects in stated_limits:
            if not any(kind == k and desc == d and affects == a for k, d, a in manifest_limits):
                res.error("REPORT", f"report lists a coverage limitation ({kind}: {desc[:60]!r}) absent from the manifest")
    ledger = re.search(r"^#+\s*(?:finding-to-evidence )?ledger[^\n]*\n(.*?)(?=^#+\s|\Z)", text,
                       re.IGNORECASE | re.MULTILINE | re.DOTALL)
    if not ledger:
        res.error("REPORT", "broad/formal report lacks a 'Finding-to-evidence ledger' section")
        return
    rows: dict[str, list[str]] = {}
    for line in ledger.group(1).splitlines():
        if line.strip().startswith("|"):
            cells = [c.strip() for c in line.strip().strip("|").split("|")]
            if not cells or cells[0].lower() in ("id", "") or set(cells[0]) <= {"-", ":"}:
                continue  # header or separator row
            if not FINDING_ID_RE.match(cells[0]):
                res.error("REPORT", f"ledger data row starts with {cells[0]!r}, which is not a finding id")
                continue
            if cells[0] in rows:
                res.error("REPORT", f"ledger has more than one row for finding {cells[0]}")
            rows[cells[0]] = cells
    findings_list = m.get("findings") if isinstance(m.get("findings"), list) else []
    manifest_findings = {f.get("id"): f for f in findings_list if isinstance(f, dict)}
    for fid, f in manifest_findings.items():
        row = rows.get(fid)
        if row is None:
            res.error("REPORT", f"ledger has no row for finding {fid}")
            continue
        if len(row) < 12:
            res.error("REPORT", f"ledger row {fid} has {len(row)} cells; the ledger needs id, proposition, chain, address, "
                      "pin or tx, artifact, decoding basis, type, confidence, alternatives, coverage, stale-when")
            continue
        def norm(v: object) -> str:
            return " ".join(str(v if v is not None else "").replace("|", "/").split()).lower()

        pin_or_tx = f.get("tx_hash") or f.get("pin_block")
        expected = [("proposition", f.get("proposition")), ("chain", f.get("chain_id")), ("address", f.get("address")),
                    ("pin or tx", pin_or_tx), ("artifact", f.get("artifact")), ("decoding basis", f.get("decoding_basis")),
                    ("evidence type", f.get("evidence_type")), ("confidence", f.get("confidence")),
                    ("alternatives", f.get("alternatives")), ("coverage", f.get("coverage")), ("stale when", f.get("stale_when"))]
        for idx, (name, value) in enumerate(expected, start=1):
            if norm(row[idx]) != norm(value):
                res.error("REPORT", f"ledger row {fid} column '{name}' differs from the manifest finding")
    extra = sorted(set(rows) - set(manifest_findings))
    if extra:
        res.error("REPORT", f"ledger rows {extra} have no manifest finding")


# ---------------------------------------------------------------- driver

def validate(manifest: dict, manifest_path: str, report_path: str | None = None) -> Result:
    res = Result()
    if not isinstance(manifest, dict):
        res.error("IDENT", "manifest root must be an object")
        return res
    if manifest.get("manifest_version") != MANIFEST_VERSION:
        res.error("IDENT", f"manifest_version must be {MANIFEST_VERSION}")
    mode = manifest.get("mode")
    if not isinstance(mode, str) or mode not in MODES:
        res.error("IDENT", f"mode must be one of {sorted(MODES)}")
        mode = "broad"
    if not manifest.get("question") or _is_placeholder_text(manifest.get("question")):
        res.error("IDENT", "manifest.question must state the user's decision question (no placeholders) in every mode")
    if _parse_utc(manifest.get("generated_at_utc")) is None:
        res.error("IDENT", "generated_at_utc must be ISO-8601 UTC")
    obs_chain, obs_addr = check_identity(manifest, res)
    resolved_meta = check_metadata(manifest, res)
    pins = check_pins(manifest, res, obs_chain)
    check_runtime(manifest, res)
    scope = check_scope(manifest, res, pins, obs_chain, obs_addr)
    findings = check_findings(manifest, res, pins, scope)
    checks = check_checks(manifest, res, findings)
    check_ratings(manifest, res, checks, mode)
    check_safety(manifest, res, findings, pins)
    check_limitations(manifest, res, checks)
    if mode == "focused" and not findings and not checks and not manifest.get("coverage_limitations"):
        res.error("RATE", "focused mode requires at least one finding, check, or coverage limitation that answers "
                  "the question; an uninvestigated request cannot pass")
    check_report(manifest, res, report_path, manifest_path, obs_chain, obs_addr, pins, resolved_meta, mode)
    return res


PASS_NOTE = ("PASS validates internal consistency of the manifest and report only. It does not establish "
             "RPC honesty, discovery completeness, or protocol safety.")


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("manifest")
    parser.add_argument("--report", help="Markdown report to check against the manifest")
    parser.add_argument("--json", action="store_true", help="machine-readable output")
    args = parser.parse_args(argv)
    try:
        with open(args.manifest, "r", encoding="utf-8") as fh:
            manifest = json.load(fh)
    except (OSError, json.JSONDecodeError) as exc:
        print(f"error: cannot load manifest: {exc}", file=sys.stderr)
        return 2
    res = validate(manifest, args.manifest, args.report)
    if args.json:
        print(json.dumps({"ok": res.ok, "errors": res.errors, "warnings": res.warnings, "note": PASS_NOTE}, indent=2))
    else:
        for w in res.warnings:
            print(f"WARN  [{w['code']}] {w['message']}")
        for e in res.errors:
            print(f"ERROR [{e['code']}] {e['message']}")
        print(("PASS: " if res.ok else f"FAIL: {len(res.errors)} error(s). ") + PASS_NOTE)
    return 0 if res.ok else 1


if __name__ == "__main__":
    sys.exit(main())
