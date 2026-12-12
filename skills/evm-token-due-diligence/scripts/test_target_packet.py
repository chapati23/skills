#!/usr/bin/env python3
"""Tests for target_packet.py against a local fake JSON-RPC server (no network)."""

from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, HTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)

import target_packet as tp  # noqa: E402
import validate_manifest as vm  # noqa: E402
from keccak import keccak256_hex  # noqa: E402

TOKEN = "0x1000000000000000000000000000000000000001"
IMPL = "0x2000000000000000000000000000000000000002"
ADMIN = "0x3000000000000000000000000000000000000003"
OWNER = "0x4000000000000000000000000000000000000004"
CODE = "0x6080604052" + "00" * 20 + "f4" + "00" * 5  # contains a 0xf4 byte
HEADER = {"number": "0x12d687", "hash": "0x" + "7f3a" * 16, "parentHash": "0x" + "6e2b" * 16,
          "timestamp": hex(1788912000), "stateRoot": "0x" + "11" * 32}


def abi_string(text: str) -> str:
    b = text.encode()
    return "0x" + (32).to_bytes(32, "big").hex() + len(b).to_bytes(32, "big").hex() + (b + b"\x00" * ((32 - len(b) % 32) % 32)).hex()


def word(value: int) -> str:
    return "0x" + value.to_bytes(32, "big").hex()


class FakeRpc:
    """Canned JSON-RPC responses. `responses` maps method -> callable(params) -> result or RpcErrorDict."""

    def __init__(self, responses: dict) -> None:
        self.responses = responses
        self.calls: list[tuple[str, list]] = []
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):  # silence
                pass

            def do_POST(self):
                length = int(self.headers.get("content-length", "0"))
                req = json.loads(self.rfile.read(length))
                outer.calls.append((req["method"], req["params"]))
                fn = outer.responses.get(req["method"])
                if fn is None:
                    body = {"jsonrpc": "2.0", "id": req["id"], "error": {"code": -32601, "message": "method not found"}}
                else:
                    out = fn(req["params"])
                    if isinstance(out, dict) and out.get("__error__"):
                        body = {"jsonrpc": "2.0", "id": req["id"], "error": {"code": -32000, "message": out["__error__"]}}
                    else:
                        body = {"jsonrpc": "2.0", "id": req["id"], "result": out}
                data = json.dumps(body).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_exc):
        self.server.shutdown()
        self.server.server_close()

    @property
    def url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}/v2/SECRET-KEY?apikey=ALSO-SECRET"


def standard_responses(chain_id: int = 31337, symbol_raw: str | None = None, proxy: bool = False,
                       name_reverts: bool = False) -> dict:
    def eth_call(params):
        data = params[0]["data"]
        if data == tp.SELECTORS["name"]:
            return {"__error__": "execution reverted"} if name_reverts else abi_string("Synthetic Token")
        if data == tp.SELECTORS["symbol"]:
            return symbol_raw if symbol_raw is not None else abi_string("SYN")
        if data == tp.SELECTORS["decimals"]:
            return word(18)
        if data == tp.SELECTORS["totalSupply"]:
            return word(10 ** 27)
        if data == tp.SELECTORS["owner"]:
            return "0x" + "00" * 12 + OWNER[2:]
        return "0x"

    def storage(params):
        slot = params[1]
        if proxy and slot == tp.SLOT_IMPL:
            return "0x" + "00" * 12 + IMPL[2:]
        if proxy and slot == tp.SLOT_ADMIN:
            return "0x" + "00" * 12 + ADMIN[2:]
        return "0x" + "00" * 32

    return {
        "eth_chainId": lambda _p: hex(chain_id),
        "web3_clientVersion": lambda _p: "fake/v0",
        "eth_getBlockByNumber": lambda _p: HEADER,
        "eth_getCode": lambda _p: CODE,
        "eth_getStorageAt": storage,
        "eth_call": eth_call,
    }


class TargetPacketTests(unittest.TestCase):
    def test_redaction_strips_credentials(self):
        self.assertEqual(tp.redact_rpc_url("https://user:pw@rpc.example.com:8545/v2/KEY?x=1"), "rpc.example.com:8545")
        self.assertEqual(tp.redact_rpc_url("https://rpc.example.com/v2/KEY"), "rpc.example.com")
        self.assertEqual(tp.redact_rpc_url("http://[::1]:8545/"), "[::1]:8545")
        self.assertEqual(tp.redact_rpc_url("http://[2001:db8::1]/v2/KEY"), "[2001:db8::1]")

    def test_happy_path_packet_and_manifest_validate(self):
        with FakeRpc(standard_responses()) as fake:
            rpc = tp.Rpc(fake.url)
            packet = tp.build_packet(rpc, 31337, TOKEN, None, "syn")
        self.assertTrue(packet["identity_ok"])
        self.assertEqual(packet["observed"]["chain_id"], 31337)
        self.assertNotIn("SECRET", json.dumps(packet))
        self.assertEqual(packet["pin"]["block_number"], 0x12d687)
        self.assertEqual(packet["pin"]["block_hash"], HEADER["hash"])
        self.assertEqual(packet["pin"]["timestamp_utc"], "2026-09-09T00:00:00Z")  # 1788912000
        self.assertEqual(packet["runtime"]["code_hash"], keccak256_hex(bytes.fromhex(CODE[2:])))
        # CODE contains a 0xf4 byte with empty EIP-1967 slots: proxy resolution stays unknown until disassembly
        self.assertEqual(packet["runtime"]["proxy"]["pattern"], "unknown")
        self.assertTrue(packet["runtime"]["proxy"]["delegatecall_opcode_present"])
        self.assertIn("DELEGATECALL", packet["runtime"]["proxy"]["reason"])
        self.assertEqual(packet["metadata"]["symbol"], {"status": "resolved", "value": "SYN"})
        self.assertEqual(packet["metadata"]["decimals"]["value"], 18)
        self.assertEqual(packet["metadata"]["totalSupply"]["value"], str(10 ** 27))
        self.assertEqual(packet["metadata"]["owner"]["value"], OWNER)
        self.assertTrue(packet["symbol_hint_matches"])
        # the reads after the header are all pinned to the header's block
        pinned = [p for m, p in fake.calls if m in ("eth_getCode", "eth_getStorageAt", "eth_call")]
        self.assertTrue(all(p[-1] == "0x12d687" for p in pinned))
        # the header is re-fetched after the reads and its hash recorded
        self.assertEqual([m for m, _ in fake.calls].count("eth_getBlockByNumber"), 2)
        self.assertEqual(packet["pin"]["recheck_hash"], HEADER["hash"])
        # raw results are preserved for every query
        self.assertTrue(all("result" in q for q in packet["queries"]))
        self.assertIn(CODE, [q["result"] for q in packet["queries"] if q["method"] == "eth_getCode"])
        # skeleton manifest: pins, identity, metadata are valid; only the unfilled verdict/question fail
        skeleton = tp.manifest_skeleton(packet, "broad")
        with tempfile.TemporaryDirectory() as tmp:
            path = os.path.join(tmp, "m.json")
            with open(path, "w") as fh:
                json.dump(skeleton, fh)
            res = vm.validate(skeleton, path)
        structural = [e for e in res.errors if e["code"] in {"IDENT", "META", "PIN", "SCOPE", "SAFE"}
                      and "manifest.question" not in e["message"]]  # the skeleton's FILL question is meant to fail
        self.assertFalse(structural, res.errors)

    def test_chain_mismatch_stops_before_any_state_read(self):
        with FakeRpc(standard_responses(chain_id=1)) as fake:
            rpc = tp.Rpc(fake.url)
            packet = tp.build_packet(rpc, 8453, TOKEN, None, None)
            methods = [m for m, _ in fake.calls]
        self.assertFalse(packet["identity_ok"])
        self.assertIn("chain mismatch", packet["error"])
        self.assertEqual(packet["observed"]["chain_id"], 1)
        self.assertNotIn("eth_getCode", methods)
        self.assertNotIn("eth_call", methods)
        self.assertEqual(packet["queries"][0]["method"], "eth_chainId")
        self.assertEqual(packet["queries"][0]["result"], "0x1")

    def test_callcode_runtime_is_unresolved_proxy(self):
        responses = standard_responses()
        responses["eth_getCode"] = lambda _p: "0x6080604052" + "00" * 20 + "f2" + "00" * 5
        with FakeRpc(responses) as fake:
            packet = tp.build_packet(tp.Rpc(fake.url), 31337, TOKEN, None, None)
        self.assertEqual(packet["runtime"]["proxy"]["pattern"], "unknown")
        self.assertTrue(packet["runtime"]["proxy"]["callcode_opcode_present"])

    def test_bytes32_symbol_is_nonstandard_and_revert_is_unresolved(self):
        raw = "0x" + b"SYN".ljust(32, b"\x00").hex()
        with FakeRpc(standard_responses(symbol_raw=raw, name_reverts=True)) as fake:
            packet = tp.build_packet(tp.Rpc(fake.url), 31337, TOKEN, None, None)
        self.assertEqual(packet["metadata"]["symbol"]["status"], "nonstandard")
        self.assertEqual(packet["metadata"]["symbol"]["value"], "SYN")
        self.assertEqual(packet["metadata"]["name"]["status"], "unresolved")
        self.assertIsNone(packet["metadata"]["name"]["value"])
        self.assertIn("reverted", packet["metadata"]["name"]["reason"])

    def test_eip1967_proxy_detected(self):
        with FakeRpc(standard_responses(proxy=True)) as fake:
            packet = tp.build_packet(tp.Rpc(fake.url), 31337, TOKEN, None, None)
        proxy = packet["runtime"]["proxy"]
        self.assertEqual(proxy["pattern"], "eip1967")
        self.assertEqual(proxy["implementation"], IMPL)
        self.assertEqual(proxy["upgrade_authority"], ADMIN)

    def test_proxy_without_admin_records_unresolved_reason(self):
        responses = standard_responses(proxy=True)
        inner = responses["eth_getStorageAt"]
        responses["eth_getStorageAt"] = lambda p: "0x" + "00" * 32 if p[1] == tp.SLOT_ADMIN else inner(p)
        with FakeRpc(responses) as fake:
            packet = tp.build_packet(tp.Rpc(fake.url), 31337, TOKEN, None, None)
        proxy = packet["runtime"]["proxy"]
        self.assertEqual(proxy["upgrade_authority"], "unresolved")
        self.assertIn("admin slot is empty", proxy["upgrade_authority_reason"])

    def test_reorg_during_reads_fails_the_packet(self):
        responses = standard_responses()
        calls = {"n": 0}

        def header(_p):
            calls["n"] += 1
            return HEADER if calls["n"] == 1 else dict(HEADER, hash="0x" + "ab" * 32)

        responses["eth_getBlockByNumber"] = header
        with FakeRpc(responses) as fake:
            packet = tp.build_packet(tp.Rpc(fake.url), 31337, TOKEN, None, None)
        self.assertFalse(packet["identity_ok"])
        self.assertIn("hash changed during the reads", packet["error"])
        self.assertEqual(packet["pin"]["block_hash"], HEADER["hash"])

    def test_artifacts_dir_writes_one_file_per_query(self):
        with FakeRpc(standard_responses()) as fake:
            with tempfile.TemporaryDirectory() as tmp:
                art = os.path.join(tmp, "artifacts")
                rc = tp.main(["--rpc-url", fake.url, "--chain-id", "31337", "--address", TOKEN,
                              "--out", os.path.join(tmp, "p.json"), "--artifacts-dir", art])
                self.assertEqual(rc, 0)
                files = sorted(os.listdir(art))
                self.assertTrue(files and files[0].endswith("eth_chainId.json"))
                with open(os.path.join(art, files[0])) as fh:
                    self.assertEqual(json.load(fh)["result"], hex(31337))
                with open(os.path.join(tmp, "p.json")) as fh:
                    self.assertEqual(len(json.load(fh)["artifacts"]), len(files))

    def test_no_code_is_an_identity_failure(self):
        responses = standard_responses()
        responses["eth_getCode"] = lambda _p: "0x"
        with FakeRpc(responses) as fake:
            packet = tp.build_packet(tp.Rpc(fake.url), 31337, TOKEN, None, None)
            methods = [m for m, _ in fake.calls]
        self.assertFalse(packet["identity_ok"])
        self.assertIn("no runtime code", packet["error"])
        self.assertEqual(methods.count("eth_getBlockByNumber"), 2)  # header re-checked before concluding

    def test_no_code_after_reorg_is_reported_as_reorg_not_identity(self):
        responses = standard_responses()
        responses["eth_getCode"] = lambda _p: "0x"
        calls = {"n": 0}

        def header(_p):
            calls["n"] += 1
            return HEADER if calls["n"] == 1 else dict(HEADER, hash="0x" + "ab" * 32)

        responses["eth_getBlockByNumber"] = header
        with FakeRpc(responses) as fake:
            packet = tp.build_packet(tp.Rpc(fake.url), 31337, TOKEN, None, None)
        self.assertFalse(packet["identity_ok"])
        self.assertIn("hash changed during the reads", packet["error"])
        self.assertNotIn("not a contract", packet["error"])

    def test_clean_runtime_without_delegatecall_is_pattern_none(self):
        responses = standard_responses()
        responses["eth_getCode"] = lambda _p: "0x6080604052" + "00" * 26
        with FakeRpc(responses) as fake:
            packet = tp.build_packet(tp.Rpc(fake.url), 31337, TOKEN, None, None)
        self.assertEqual(packet["runtime"]["proxy"]["pattern"], "none")

    def test_non_canonical_owner_word_is_unresolved(self):
        responses = standard_responses()
        inner = responses["eth_call"]
        responses["eth_call"] = lambda p: ("0x" + "ff" * 12 + OWNER[2:]) if p[0]["data"] == tp.SELECTORS["owner"] else inner(p)
        with FakeRpc(responses) as fake:
            packet = tp.build_packet(tp.Rpc(fake.url), 31337, TOKEN, None, None)
        self.assertEqual(packet["metadata"]["owner"]["status"], "unresolved")
        self.assertIn("non-zero high-order bytes", packet["metadata"]["owner"]["reason"])

    def test_malformed_storage_word_marks_proxy_unknown(self):
        responses = standard_responses()
        responses["eth_getStorageAt"] = lambda _p: "0x"
        with FakeRpc(responses) as fake:
            packet = tp.build_packet(tp.Rpc(fake.url), 31337, TOKEN, None, None)
        self.assertEqual(packet["runtime"]["proxy"]["pattern"], "unknown")
        self.assertIn("malformed", packet["runtime"]["proxy"]["reason"])
        self.assertTrue(any("instead of 32" in lim["description"] for lim in packet["coverage_limitations"]))

    def test_missing_client_version_is_a_limitation_not_a_failure(self):
        responses = standard_responses()
        del responses["web3_clientVersion"]
        with FakeRpc(responses) as fake:
            packet = tp.build_packet(tp.Rpc(fake.url), 31337, TOKEN, None, None)
        self.assertTrue(packet["identity_ok"])
        self.assertEqual(packet["coverage_limitations"][0]["kind"], "api_unavailable")

    def test_transport_failure_exit_code(self):
        rc = tp.main(["--rpc-url", "http://127.0.0.1:9/", "--chain-id", "1", "--address", TOKEN, "--timeout", "1"])
        self.assertEqual(rc, 4)

    def test_cli_chain_mismatch_exit_code(self):
        with FakeRpc(standard_responses(chain_id=1)) as fake:
            with tempfile.TemporaryDirectory() as tmp:
                out = os.path.join(tmp, "packet.json")
                rc = tp.main(["--rpc-url", fake.url, "--chain-id", "8453", "--address", TOKEN, "--out", out])
                self.assertEqual(rc, 3)
                with open(out) as fh:
                    self.assertIn("chain mismatch", json.load(fh)["error"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
