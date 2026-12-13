#!/usr/bin/env python3
"""Build the frozen target packet for one token from raw JSON-RPC (stdlib only).

  python3 target_packet.py --chain-id 4663 --address 0x... \
      [--block 123456] [--symbol-hint ABC] [--out packet.json] [--manifest-out manifest.json]

The endpoint comes from the environment variable ETH_RPC_URL, which cast also reads.
Many providers put the API key in the URL, and other users of the machine can read
process arguments. The script therefore refuses --rpc-url and exits 2.
A usage error names options but never echoes an argument value.

What it does, in order:
  1. eth_chainId and compares it with --chain-id (mismatch => exit 3, packet still written).
  2. eth_getBlockByNumber (latest or --block) and records the raw header as the pin.
  3. eth_getCode at the pin, keccak256 of the runtime, EIP-1967 implementation/admin/beacon slots.
  4. name/symbol/decimals/totalSupply/owner via eth_call at the pin, with explicit
     resolved / unresolved / nonstandard states (bytes32 symbols are 'nonstandard').
  5. Re-fetches the pinned header and fails the packet if its hash changed during the reads.
  6. Writes the packet (with every raw RPC result under "queries"), optionally a manifest
     skeleton for validate_manifest.py, and optionally one artifact file per query.
ETH_RPC_URL must start with http:// or https:// and name a host; otherwise the script exits 2.
User information in the URL (user:password@) is sent as an HTTP Basic Authorization header,
as cast sends it, and is removed from the URL that urllib receives.
What the script itself writes about the endpoint holds only its host and port: stdout, stderr,
the packet, the manifest and the artifact files. Error text that can quote the URL is withheld
or redacted. Raw RPC results are evidence with a digest; they are stored as the endpoint
returned them, not redacted.
Redirects are refused (exit 4): urllib would send the Authorization header to the new location.
No transaction is signed or broadcast. Failures of individual reads are recorded
as coverage limitations, never as findings.
"""

from __future__ import annotations

import argparse
import base64
import datetime as dt
import http.client
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from keccak import is_hex_address, keccak256_hex  # noqa: E402

SLOT_IMPL = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc"
SLOT_ADMIN = "0xb53127684a568b3173ae13b9f8a6016e243e63b6e8ee1178d6a717850b5d6103"
SLOT_BEACON = "0xa3f0ad74e5423aebfd80d3ef4346578335a9a72aeaee59ff6cb3582b35133d50"
SELECTORS = {
    "name": "0x06fdde03", "symbol": "0x95d89b41", "decimals": "0x313ce567",
    "totalSupply": "0x18160ddd", "owner": "0x8da5cb5b",
}
SURFACES = [
    "token_controls", "canonical_lp_principal_custody", "side_pool_removal_risk", "sellability_exit_depth",
    "current_concentration", "historical_launch_integrity", "admin_treasury_reward_custody",
    "reward_accounting_liveness", "utility_redemption_rights", "external_dependencies", "development_disclosure",
]


class RpcError(Exception):
    pass


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    """Refuse every redirect: urllib would copy the Authorization header to the new location, also on another host.

    The refused response then surfaces as an HTTPError with its 3xx status.
    """

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_OPENER = urllib.request.build_opener(_NoRedirect)


class Rpc:
    def __init__(self, url: str, timeout: float = 30.0) -> None:
        self.url = url
        self._request_url, self._authorization = split_userinfo(url)
        self.timeout = timeout
        self.log: list[dict] = []
        self._id = 0

    def call(self, method: str, params: list) -> object:
        self._id += 1
        body = json.dumps({"jsonrpc": "2.0", "id": self._id, "method": method, "params": params}).encode()
        try:
            headers = {"content-type": "application/json"}
            if self._authorization:
                headers["authorization"] = self._authorization
            req = urllib.request.Request(self._request_url, data=body, headers=headers)
            with _OPENER.open(req, timeout=self.timeout) as resp:
                payload = json.loads(resp.read().decode())
        except (urllib.error.URLError, TimeoutError, OSError, ValueError, http.client.HTTPException) as exc:
            reason = describe_transport_error(exc, self.url)
            self.log.append({"method": method, "params": params, "error": f"transport: {reason}"})
            # from None: a chained traceback would print the original exception, which can quote the URL.
            raise RpcError(f"{method}: transport failure: {reason}") from None
        if "error" in payload and payload["error"]:
            error = scrub_rpc_url(payload["error"], self.url)
            self.log.append({"method": method, "params": params, "error": error})
            raise RpcError(f"{method}: {error}")
        result = payload.get("result")
        digest = keccak256_hex(json.dumps(result, sort_keys=True).encode())
        self.log.append({"method": method, "params": params, "result": result, "result_keccak": digest})
        return result

    def write_artifacts(self, directory: str) -> list[str]:
        """Write one JSON file per query (raw result included) and return the paths."""
        os.makedirs(directory, exist_ok=True)
        paths = []
        for i, entry in enumerate(self.log, start=1):
            path = os.path.join(directory, f"{i:03d}_{entry['method']}.json")
            with open(path, "w", encoding="utf-8") as fh:
                json.dump(entry, fh, indent=2)
                fh.write("\n")
            paths.append(path)
        return paths


def split_userinfo(url: str) -> tuple[str, str | None]:
    """Return url without its user information, and the Basic Authorization header value for it (None without it).

    cast sends user information this way. urllib would keep it in the host name: the name would go to the
    resolver, and through an https proxy into the CONNECT line. User and password are percent-decoded first.
    """
    try:
        parts = urllib.parse.urlsplit(url)
    except ValueError:
        return url, None
    userinfo, at, hostport = parts.netloc.rpartition("@")
    if not at:
        return url, None
    stripped = urllib.parse.urlunsplit(parts._replace(netloc=hostport))
    if not userinfo:
        return stripped, None
    user, _, password = userinfo.partition(":")
    credentials = f"{urllib.parse.unquote(user)}:{urllib.parse.unquote(password)}"
    return stripped, "Basic " + base64.b64encode(credentials.encode()).decode()


def redact_rpc_url(url: str) -> str:
    try:
        parsed = urllib.parse.urlparse(url)
        host = parsed.hostname or "unknown-host"
    except ValueError:  # malformed netloc: keep none of it
        return "unknown-host"
    try:
        port = parsed.port
    except ValueError:  # a non-numeric port can hold part of a secret
        port = None
    if ":" in host:  # IPv6 literal: urlparse strips the brackets, the manifest format requires them
        host = f"[{host}]"
    return f"{host}:{port}" if port else host


def _secret_parts(url: str) -> list[str]:
    """Return the parts of url that can hold a secret, longest first. Scheme, host and a numeric port are left out.

    Each part is also returned percent-decoded, and with "+" decoded as a space, as a server can echo it.
    A part shorter than four characters is not returned: replacing it would garble the text around it.
    """
    parts = {url}
    port = ""
    try:
        parsed = urllib.parse.urlsplit(url)
        host = parsed.hostname or ""
    except ValueError:
        parsed, host = None, ""
    if parsed is not None:
        userinfo, _, hostport = parsed.netloc.rpartition("@")
        authorization = split_userinfo(url)[1]
        if authorization:  # the header value a server can echo back
            parts.update([authorization, authorization.split(" ", 1)[1]])
        parts.update([userinfo, *userinfo.split(":"), parsed.path, *parsed.path.split("/"),
                      parsed.query, *parsed.query.replace("=", "&").split("&"), parsed.fragment])
        if not hostport.endswith("]") and ":" in hostport:
            parts.add(hostport.rpartition(":")[2])
            port = hostport.rpartition(":")[2]
    parts |= {urllib.parse.unquote(p) for p in parts} | {urllib.parse.unquote_plus(p) for p in parts}
    # An all-digit part can be a numeric key or password; only the numeric port is not a secret.
    keep = {p for p in parts if len(p) >= 4 and p != host and not (p == port and p.isdigit())}
    return sorted(keep, key=len, reverse=True)


def scrub_rpc_url(value: object, url: str) -> object:
    """Replace every secret-bearing part of url in value; strings in dicts and lists, and dict keys, are scrubbed too."""
    if isinstance(value, dict):
        return {scrub_rpc_url(k, url): scrub_rpc_url(v, url) for k, v in value.items()}
    if isinstance(value, list):
        return [scrub_rpc_url(v, url) for v in value]
    if not isinstance(value, str):
        return value
    for part in _secret_parts(url):
        value = value.replace(part, "<redacted>")
    return value


def describe_transport_error(exc: BaseException, url: str) -> str:
    """Describe a transport failure without the endpoint URL. Only the redacted host may appear."""
    if isinstance(exc, urllib.error.HTTPError):
        text = f"HTTP status {exc.code}"
        if 300 <= exc.code < 400:  # the Location value can hold a secret; it is never shown
            text += "; redirects are not followed"
    elif isinstance(exc, urllib.error.URLError):
        reason = exc.reason
        if isinstance(reason, BaseException):
            text = f"{type(reason).__name__}: {reason}"
        else:  # a string reason such as "unknown url type: ..." quotes the URL, lowercased past the scrubber
            text = f"URLError for the endpoint at {redact_rpc_url(url)} (message withheld: it can quote the URL)"
    elif isinstance(exc, (OSError, json.JSONDecodeError, UnicodeDecodeError)):
        text = f"{type(exc).__name__}: {exc}"
    else:  # ValueError, http.client.InvalidURL and similar quote the URL or parts of it
        text = f"{type(exc).__name__} for the endpoint at {redact_rpc_url(url)} (message withheld: it can quote the URL)"
    return str(scrub_rpc_url(text, url))


def _hex_to_int(value: object) -> int:
    return int(str(value), 16)


def _strip_word(data: str) -> bytes:
    return bytes.fromhex(data[2:]) if isinstance(data, str) and data.startswith("0x") else b""


def decode_string_or_bytes32(raw: str) -> tuple[str, object, str]:
    """Return (status, value, note) for a name()/symbol() return value."""
    data = _strip_word(raw)
    if len(data) == 0:
        return "unresolved", None, "empty return data"
    if len(data) == 32:
        text = data.rstrip(b"\x00")
        try:
            return "nonstandard", text.decode("utf-8"), "bytes32 return decoded as UTF-8"
        except UnicodeDecodeError:
            return "unresolved", None, "32-byte return that is not UTF-8"
    if len(data) >= 64:
        offset = int.from_bytes(data[:32], "big")
        if offset + 32 <= len(data):
            length = int.from_bytes(data[offset:offset + 32], "big")
            chunk = data[offset + 32:offset + 32 + length]
            if len(chunk) == length:
                try:
                    return "resolved", chunk.decode("utf-8"), ""
                except UnicodeDecodeError:
                    return "unresolved", None, "ABI string is not UTF-8"
    return "unresolved", None, f"undecodable return of {len(data)} bytes"


def decode_uint(raw: str, bits: int) -> tuple[str, object, str]:
    data = _strip_word(raw)
    if len(data) != 32:
        return "unresolved", None, f"expected 32 bytes, got {len(data)}"
    value = int.from_bytes(data, "big")
    if value >= (1 << bits):
        return "nonstandard", str(value), f"value exceeds uint{bits}"
    return "resolved", value if bits <= 64 else str(value), ""


def build_packet(rpc: Rpc, chain_id_expected: int, address: str, block: int | None, symbol_hint: str | None) -> dict:
    limitations: list[dict] = []
    packet: dict = {
        "packet_version": 1,
        "generated_at_utc": dt.datetime.now(dt.timezone.utc).replace(microsecond=0).isoformat().replace("+00:00", "Z"),
        "requested": {"chain_id": chain_id_expected, "address": address, "symbol_hint": symbol_hint, "source": "user"},
        "observed": {"rpc_host": redact_rpc_url(rpc.url)},
        "identity_ok": False,
    }
    observed_chain = _hex_to_int(rpc.call("eth_chainId", []))
    packet["observed"]["chain_id"] = observed_chain
    try:
        packet["observed"]["client_version"] = rpc.call("web3_clientVersion", [])
    except RpcError as exc:
        limitations.append({"kind": "api_unavailable", "description": f"web3_clientVersion unavailable: {exc}"})
    if observed_chain != chain_id_expected:
        packet["error"] = (f"chain mismatch: requested {chain_id_expected} but RPC reports {observed_chain}; "
                           "stop and fix the RPC or the request")
        packet["coverage_limitations"] = limitations
        packet["queries"] = rpc.log  # the eth_chainId response is the evidence for stopping
        return packet

    tag = hex(block) if block is not None else "latest"
    header = rpc.call("eth_getBlockByNumber", [tag, False])
    if not isinstance(header, dict) or not header.get("hash"):
        raise RpcError(f"eth_getBlockByNumber({tag}) returned no header")
    number = _hex_to_int(header["number"])
    ts = _hex_to_int(header["timestamp"])
    packet["pin"] = {
        "chain_id": observed_chain,
        "block_number": number,
        "block_hash": header["hash"],
        "timestamp_utc": dt.datetime.fromtimestamp(ts, dt.timezone.utc).isoformat().replace("+00:00", "Z"),
        "rpc_host": packet["observed"]["rpc_host"],
        "captured_header": {k: header.get(k) for k in ("number", "hash", "parentHash", "timestamp", "stateRoot")},
    }
    block_tag = hex(number)

    def recheck_header() -> bool:
        """Re-fetch the pinned header by number; False when its hash no longer equals the captured one."""
        recheck = rpc.call("eth_getBlockByNumber", [block_tag, False])
        recheck_hash = recheck.get("hash") if isinstance(recheck, dict) else None
        packet["pin"]["recheck_hash"] = recheck_hash
        if not recheck_hash or str(recheck_hash).lower() != str(header["hash"]).lower():
            packet["identity_ok"] = False
            packet["error"] = (f"block {number} hash changed during the reads ({header['hash']} -> {recheck_hash}); "
                               "reorg or inconsistent provider, rebuild the packet")
            return False
        return True

    code = rpc.call("eth_getCode", [address, block_tag])
    code_bytes = _strip_word(code)
    packet["observed"]["address"] = address
    packet["runtime"] = {
        "code_hash": keccak256_hex(code_bytes),
        "code_size": len(code_bytes),
        "has_code": len(code_bytes) > 0,
    }
    if not code_bytes:
        # Confirm the empty-code result came from the pinned block before concluding anything about identity.
        if recheck_header():
            packet["error"] = f"no runtime code at {address} on chain {observed_chain} at block {number}; target is not a contract here"
        packet["coverage_limitations"] = limitations
        packet["queries"] = rpc.log
        return packet
    packet["identity_ok"] = True

    proxy = {"pattern": "none", "implementation": None, "admin": None, "beacon": None}
    for key, slot in (("implementation", SLOT_IMPL), ("admin", SLOT_ADMIN), ("beacon", SLOT_BEACON)):
        try:
            word = _strip_word(rpc.call("eth_getStorageAt", [address, slot, block_tag]))
        except RpcError as exc:
            limitations.append({"kind": "api_unavailable", "description": f"eth_getStorageAt {key} slot failed: {exc}"})
            proxy["pattern"] = "unknown"
            proxy["reason"] = "EIP-1967 slot read failed"
            continue
        if len(word) != 32:
            limitations.append({"kind": "other", "description": f"eth_getStorageAt {key} slot returned {len(word)} bytes "
                                "instead of 32; proxy resolution is unknown, not 'none'"})
            proxy["pattern"] = "unknown"
            proxy["reason"] = "malformed EIP-1967 slot response"
            continue
        if any(word[12:]):
            proxy[key] = "0x" + word[12:].hex()
    if proxy["pattern"] != "unknown":
        if proxy["beacon"]:
            proxy["pattern"] = "beacon"
        elif proxy["implementation"]:
            proxy["pattern"] = "eip1967"
        if proxy["pattern"] != "none":
            proxy["upgrade_authority"] = proxy["admin"] or "unresolved"
            if not proxy["admin"]:
                proxy["upgrade_authority_reason"] = ("EIP-1967 admin slot is empty; resolve the beacon owner or the "
                                                     "UUPS upgradeTo authority from the implementation before rating")
            proxy["note"] = ("EIP-1967 slots are populated. Resolve the implementation runtime, the admin or beacon owner, "
                             "and UUPS upgradeTo authority before rating token controls. Minimal proxies (EIP-1167) and "
                             "custom proxies do not populate these slots; inspect the runtime for DELEGATECALL.")
    if (b"\xf4" in code_bytes or b"\xf2" in code_bytes) and proxy["pattern"] == "none":
        proxy["delegatecall_opcode_present"] = b"\xf4" in code_bytes
        proxy["callcode_opcode_present"] = b"\xf2" in code_bytes
        proxy["pattern"] = "unknown"
        proxy["reason"] = ("byte 0xf4 (DELEGATECALL) or 0xf2 (CALLCODE) occurs in the runtime with empty EIP-1967 slots; "
                           "it may be a reachable call that executes foreign code in this storage context (custom proxy "
                           "or clone) or data. Disassemble before rating; until then the executing code is unresolved")
    packet["runtime"]["proxy"] = proxy

    metadata: dict = {}
    for field, selector in SELECTORS.items():
        try:
            raw = rpc.call("eth_call", [{"to": address, "data": selector}, block_tag])
        except RpcError as exc:
            if field == "owner":
                metadata[field] = {"status": "unresolved", "value": None, "reason": f"owner() reverted or absent: {exc}"}
            else:
                metadata[field] = {"status": "unresolved", "value": None, "reason": f"eth_call reverted or failed: {exc}"}
            continue
        if field in ("name", "symbol"):
            status, value, note = decode_string_or_bytes32(raw)
        elif field == "decimals":
            status, value, note = decode_uint(raw, 8)
        elif field == "totalSupply":
            status, value, note = decode_uint(raw, 256)
        else:
            data = _strip_word(raw)
            if len(data) == 32 and not any(data[:12]):
                status, value, note = "resolved", "0x" + data[12:].hex(), ""
            elif len(data) == 32:
                status, value, note = "unresolved", None, ("owner() returned a 32-byte word with non-zero high-order bytes; "
                                                          "not a canonical ABI address")
            else:
                status, value, note = "unresolved", None, "owner() returned no address"
        entry: dict = {"status": status, "value": value}
        if status == "unresolved":
            entry["reason"] = note
        elif note:
            entry["note"] = note
        metadata[field] = entry
    packet["metadata"] = metadata
    if symbol_hint and metadata.get("symbol", {}).get("status") in ("resolved", "nonstandard"):
        observed_symbol = str(metadata["symbol"]["value"])
        packet["symbol_hint_matches"] = observed_symbol.strip().lower() == symbol_hint.strip().lower()

    # Every state read above used only the block number. Re-fetch the header by number and require the
    # same hash, so a reorg between the pin capture and the reads cannot attribute state to the wrong block.
    recheck_header()
    packet["coverage_limitations"] = limitations
    packet["queries"] = rpc.log
    return packet


def manifest_skeleton(packet: dict, mode: str) -> dict:
    meta = packet.get("metadata", {})
    owner = meta.get("owner", {})
    return {
        "manifest_version": 1,
        "mode": mode,
        "generated_at_utc": packet["generated_at_utc"],
        "question": "FILL: the user's decision question",
        "target": {
            "requested": packet["requested"],
            "observed": {k: v for k, v in packet["observed"].items() if k in ("chain_id", "address", "rpc_host", "client_version")},
        },
        "metadata": {k: meta[k] for k in ("name", "symbol", "decimals", "total_supply") if k in meta}
        | ({"total_supply": meta["totalSupply"]} if "totalSupply" in meta else {}),
        "pins": [packet["pin"]],
        "runtime": {"code_hash": packet["runtime"]["code_hash"], "code_size": packet["runtime"]["code_size"],
                    "proxy": packet["runtime"]["proxy"]},
        "scope": [{"address": packet["observed"]["address"], "chain_id": packet["observed"]["chain_id"], "role": "token",
                   "provenance": "user-supplied", "runtime_status": "contract",
                   "code_hash": packet["runtime"]["code_hash"], "material": True}],
        "observed_owner": owner,
        "findings": [],
        "checks": [],
        "ratings": {s: {"rating": "unknown", "basis_checks": [], "reason": "not yet assessed", "confidence": "none",
                        "coverage": "none", "severity": "unknown", "likelihood": "unknown", "time_basis": "pin"}
                    for s in SURFACES},
        "verdict": {"statement": "FILL: conditional verdict", "conditional_on": ["FILL"]},
        "safety": {"no_real_signing": True, "no_broadcast": True, "simulation": {"used": False}},
        "coverage_limitations": packet.get("coverage_limitations", []),
        "report": {"path": "report.md"},
    }


class _ValueFreeParser(argparse.ArgumentParser):
    """An argument parser whose errors never echo an argument value: a misplaced value can be the endpoint URL."""

    def error(self, message: str) -> None:  # type: ignore[override]
        withheld = "values are not shown because one can hold the endpoint URL; see --help"
        if message.startswith("the following arguments are required:"):  # option names only
            pass
        elif message.startswith("unrecognized arguments:"):
            names = [m.group(0) for token in message.split()[2:]
                     if (m := re.match(r"-{1,2}[A-Za-z][A-Za-z0-9_-]*", token))]
            message = f"unrecognized arguments{' (options: ' + ', '.join(names) + ')' if names else ''}; {withheld}"
        elif message.startswith("argument ") and ": " in message:  # "argument --mode: invalid choice: 'x' ..."
            message = f"{message.split(': ', 1)[0]}: invalid or missing value; {withheld}"
        else:
            message = f"the arguments could not be parsed; {withheld}"
        self.exit(2, f"{self.prog}: error: {message}\n")


def main(argv: list[str] | None = None) -> int:
    parser = _ValueFreeParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    # Defined only to refuse it, and hidden from the usage text: an unknown option would make argparse echo
    # the URL in its error message.
    parser.add_argument("--rpc-url", help=argparse.SUPPRESS)
    parser.add_argument("--chain-id", type=int, required=True, help="the chain the user requested")
    parser.add_argument("--address", required=True, help="the exact token contract address the user requested")
    parser.add_argument("--block", type=int, help="pin to this block instead of latest")
    parser.add_argument("--symbol-hint", help="symbol the user expects; recorded and compared, never used to resolve")
    parser.add_argument("--out", help="write the packet JSON here (default stdout)")
    parser.add_argument("--manifest-out", help="also write a manifest skeleton for validate_manifest.py")
    parser.add_argument("--artifacts-dir", help="write one JSON file per RPC query (raw result included) here")
    parser.add_argument("--mode", default="broad", choices=["focused", "broad", "formal"])
    parser.add_argument("--timeout", type=float, default=30.0)
    args = parser.parse_args(argv)
    if args.rpc_url is not None:
        print("error: --rpc-url is refused because other users can read process arguments; "
              "set the endpoint in the environment variable ETH_RPC_URL", file=sys.stderr)
        return 2
    rpc_url = os.environ.get("ETH_RPC_URL", "")
    if not rpc_url:
        print("error: set the JSON-RPC endpoint in the environment variable ETH_RPC_URL", file=sys.stderr)
        return 2
    try:
        parsed = urllib.parse.urlsplit(rpc_url)
        usable = parsed.scheme in ("http", "https") and bool(parsed.hostname)
    except ValueError:
        usable = False
    if not usable:  # urllib would quote the start of the value in its error, userinfo included
        print("error: ETH_RPC_URL must be an http:// or https:// URL with a host; its value is not shown", file=sys.stderr)
        return 2
    if not is_hex_address(args.address):
        print("error: --address must be a 0x-prefixed 40-hex address; the value is not shown", file=sys.stderr)
        return 2
    rpc = Rpc(rpc_url, args.timeout)
    try:
        packet = build_packet(rpc, args.chain_id, args.address.lower(), args.block, args.symbol_hint)
    except RpcError as exc:
        print(json.dumps({"error": str(exc), "rpc_host": redact_rpc_url(rpc_url), "kind": "coverage_limitation"}, indent=2))
        return 4
    if args.artifacts_dir:
        packet["artifacts"] = rpc.write_artifacts(args.artifacts_dir)
    text = json.dumps(packet, indent=2)
    if args.out:
        with open(args.out, "w", encoding="utf-8") as fh:
            fh.write(text + "\n")
    else:
        print(text)
    if packet.get("error"):
        print(f"error: {packet['error']}", file=sys.stderr)
        return 3
    if args.manifest_out:
        with open(args.manifest_out, "w", encoding="utf-8") as fh:
            json.dump(manifest_skeleton(packet, args.mode), fh, indent=2)
            fh.write("\n")
    return 0


if __name__ == "__main__":
    sys.exit(main())
