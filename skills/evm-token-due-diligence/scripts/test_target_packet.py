#!/usr/bin/env python3
"""Tests for target_packet.py against a local fake JSON-RPC server (no network)."""

from __future__ import annotations

import base64
import io
import json
import os
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stderr, redirect_stdout
from http.server import BaseHTTPRequestHandler, HTTPServer
from unittest import mock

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
MARKER = "S3CRET-MARKER-9f2c"  # stands for an API key in the endpoint URL; no output may contain it
HEADER = {"number": "0x12d687", "hash": "0x" + "7f3a" * 16, "parentHash": "0x" + "6e2b" * 16,
          "timestamp": hex(1788912000), "stateRoot": "0x" + "11" * 32}


def abi_string(text: str) -> str:
    b = text.encode()
    return "0x" + (32).to_bytes(32, "big").hex() + len(b).to_bytes(32, "big").hex() + (b + b"\x00" * ((32 - len(b) % 32) % 32)).hex()


def word(value: int) -> str:
    return "0x" + value.to_bytes(32, "big").hex()


class FakeRpc:
    """Canned JSON-RPC responses. `responses` maps method -> callable(params) -> result or RpcErrorDict."""

    def __init__(self, responses: dict, status: int = 200) -> None:
        self.responses = responses
        self.status = status
        self.calls: list[tuple[str, list]] = []
        self.headers: list[dict[str, str]] = []  # lower-cased request headers, one dict per request
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):  # silence
                pass

            def do_POST(self):
                length = int(self.headers.get("content-length", "0"))
                req = json.loads(self.rfile.read(length))
                outer.headers.append({k.lower(): v for k, v in self.headers.items()})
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
                self.send_response(outer.status)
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

    def url_for(self, path: str) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}{path}"

    def url_with_userinfo(self, userinfo: str, path: str = "/v2/x") -> str:
        return f"http://{userinfo}@127.0.0.1:{self.server.server_address[1]}{path}"

    @property
    def marker_url(self) -> str:
        return f"http://127.0.0.1:{self.server.server_address[1]}/v2/{MARKER}?apikey={MARKER}"


class RecordingServer:
    """Answers every request with one status, extra headers and a JSON-RPC body; records each request."""

    def __init__(self, status: int, headers: dict | None = None) -> None:
        self.requests: list[tuple[str, str, dict[str, str]]] = []  # (method, path, lower-cased headers)
        outer = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args):
                pass

            def answer(self):
                length = int(self.headers.get("content-length", "0"))
                self.rfile.read(length)
                outer.requests.append((self.command, self.path, {k.lower(): v for k, v in self.headers.items()}))
                data = json.dumps({"jsonrpc": "2.0", "id": 1, "result": hex(31337)}).encode()
                self.send_response(status)
                for key, value in (headers or {}).items():
                    self.send_header(key, value)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

            do_GET = do_POST = do_HEAD = answer

        self.server = HTTPServer(("127.0.0.1", 0), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.01}, daemon=True)

    def __enter__(self):
        self.thread.start()
        return self

    def __exit__(self, *_exc):
        self.server.shutdown()
        self.server.server_close()

    def url_for(self, path: str, userinfo: str = "") -> str:
        return f"http://{userinfo + '@' if userinfo else ''}127.0.0.1:{self.server.server_address[1]}{path}"


def setUpModule() -> None:
    """Keep requests to the loopback stub server off a proxy that the caller's environment names."""
    patcher = mock.patch.dict(os.environ, {"no_proxy": "127.0.0.1", "NO_PROXY": "127.0.0.1"})
    patcher.start()
    unittest.addModuleCleanup(patcher.stop)


def run_cli(argv: list[str], rpc_url: str | None, extra_env: dict | None = None) -> tuple[int, str, str]:
    """Run main() with ETH_RPC_URL set to rpc_url (unset when None); return (exit code, stdout, stderr)."""
    env = {k: v for k, v in os.environ.items() if k != "ETH_RPC_URL"}
    if rpc_url is not None:
        env["ETH_RPC_URL"] = rpc_url
    env.update(extra_env or {})
    out, err = io.StringIO(), io.StringIO()
    with mock.patch.dict(os.environ, env, clear=True), redirect_stdout(out), redirect_stderr(err):
        try:
            rc = tp.main(argv)
        except SystemExit as exc:  # argparse exits on a usage error; its message is in err
            rc = exc.code
    return rc, out.getvalue(), err.getvalue()


def file_outputs(directory: str) -> dict[str, str]:
    """Return {path: text} for every file below directory."""
    texts = {}
    for root, _dirs, names in os.walk(directory):
        for name in names:
            path = os.path.join(root, name)
            with open(path, encoding="utf-8", errors="replace") as fh:
                texts[path] = fh.read()
    return texts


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
                rc, _out, _err = run_cli(["--chain-id", "31337", "--address", TOKEN,
                                          "--out", os.path.join(tmp, "p.json"), "--artifacts-dir", art], fake.url)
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
        rc, _out, _err = run_cli(["--chain-id", "1", "--address", TOKEN, "--timeout", "1"], "http://127.0.0.1:9/")
        self.assertEqual(rc, 4)

    def test_cli_chain_mismatch_exit_code(self):
        with FakeRpc(standard_responses(chain_id=1)) as fake:
            with tempfile.TemporaryDirectory() as tmp:
                out = os.path.join(tmp, "packet.json")
                rc, _out, _err = run_cli(["--chain-id", "8453", "--address", TOKEN, "--out", out], fake.url)
                self.assertEqual(rc, 3)
                with open(out) as fh:
                    self.assertIn("chain mismatch", json.load(fh)["error"])



class RpcUrlSecrecyTests(unittest.TestCase):
    """The endpoint comes only from ETH_RPC_URL, and no output holds any part of it except host and port."""

    def assert_no_marker(self, out: str, err: str, directory: str) -> None:
        # Case-insensitive: urllib lowercases the text it reads as a scheme before it quotes it.
        self.assertNotIn(MARKER.lower(), out.lower())
        self.assertNotIn(MARKER.lower(), err.lower())
        for path, text in file_outputs(directory).items():
            self.assertNotIn(MARKER.lower(), text.lower(), path)

    def test_endpoint_is_read_from_eth_rpc_url(self):
        with FakeRpc(standard_responses()) as fake:
            with tempfile.TemporaryDirectory() as tmp:
                out = os.path.join(tmp, "p.json")
                rc, _stdout, _stderr = run_cli(["--chain-id", "31337", "--address", TOKEN, "--out", out], fake.url)
                self.assertEqual(rc, 0)
                with open(out) as fh:
                    packet = json.load(fh)
            self.assertIn("eth_chainId", [m for m, _ in fake.calls])
        self.assertEqual(packet["observed"]["rpc_host"], f"127.0.0.1:{fake.server.server_address[1]}")

    def test_missing_or_empty_eth_rpc_url_exits_2(self):
        with FakeRpc(standard_responses()) as fake:
            for value in (None, ""):
                with self.subTest(value=value):
                    # The old variable name must not be read as a fallback.
                    rc, out, err = run_cli(["--chain-id", "31337", "--address", TOKEN], value, {"RPC_URL": fake.url})
                    self.assertEqual(rc, 2)
                    self.assertIn("ETH_RPC_URL", err)
                    self.assertEqual(out, "")
            self.assertEqual(fake.calls, [])

    def test_rpc_url_option_is_refused_without_echoing_the_value(self):
        with FakeRpc(standard_responses()) as fake:
            for flag in (["--rpc-url", fake.marker_url], [f"--rpc-url={fake.marker_url}"]):
                with self.subTest(flag=flag[0][:10]):
                    rc, out, err = run_cli([*flag, "--chain-id", "31337", "--address", TOKEN], fake.url)
                    self.assertEqual(rc, 2)
                    self.assertIn("ETH_RPC_URL", err)
                    self.assertNotIn(MARKER, out + err)
            self.assertEqual(fake.calls, [])

    def test_success_path_writes_no_part_of_the_url(self):
        with FakeRpc(standard_responses()) as fake:
            with tempfile.TemporaryDirectory() as tmp:
                argv = ["--chain-id", "31337", "--address", TOKEN, "--out", os.path.join(tmp, "p.json"),
                        "--manifest-out", os.path.join(tmp, "m.json"), "--artifacts-dir", os.path.join(tmp, "art")]
                rc, out, err = run_cli(argv, fake.marker_url)
                self.assertEqual(rc, 0)
                self.assertEqual(len(file_outputs(tmp)), 2 + len(os.listdir(os.path.join(tmp, "art"))))
                self.assert_no_marker(out, err, tmp)
                rc, out, err = run_cli(["--chain-id", "31337", "--address", TOKEN], fake.marker_url)  # packet on stdout
                self.assertEqual(rc, 0)
                self.assertIn('"rpc_host"', out)
                self.assert_no_marker(out, err, tmp)

    def test_failure_paths_write_no_part_of_the_url(self):
        secret = f"/v2/{MARKER}?apikey={MARKER}"
        failing = {
            "unknown scheme": (f"ftp2://user:{MARKER}@127.0.0.1:9{secret}", None, 2),
            "no scheme": (f"{MARKER}.example{secret}", None, 2),
            "missing scheme with userinfo": (f"{MARKER}@127.0.0.1:8545/v2/x", None, 2),
            "missing scheme with user and password": (f"rpcuser:{MARKER}@127.0.0.1:9/x", None, 2),
            "missing scheme with a lowercase user": (f"{MARKER.lower()}:pw@127.0.0.1:9/x", None, 2),
            "non-numeric port": (f"http://127.0.0.1:{MARKER}{secret}", None, 4),
            "control character": (f"http://127.0.0.1:9/v2/{MARKER}\n?apikey={MARKER}", None, 4),
            "unreachable host": (f"http://user:{MARKER}@127.0.0.1:9{secret}", None, 4),
            "HTTP error status": (None, FakeRpc(standard_responses(), status=401), 4),
            "JSON-RPC error that quotes the key": (None, FakeRpc({"eth_chainId": lambda _p: {"__error__": f"bad key {MARKER}"}}), 4),
            "chain mismatch": (None, FakeRpc(standard_responses(chain_id=1)), 3),
        }
        for name, (url, fake, expected_rc) in failing.items():
            with self.subTest(name), tempfile.TemporaryDirectory() as tmp:
                argv = ["--chain-id", "31337", "--address", TOKEN, "--timeout", "2", "--out", os.path.join(tmp, "p.json"),
                        "--manifest-out", os.path.join(tmp, "m.json"), "--artifacts-dir", os.path.join(tmp, "art")]
                if fake is None:
                    rc, out, err = run_cli(argv, url)
                else:
                    with fake:
                        rc, out, err = run_cli(argv, fake.marker_url)
                self.assertEqual(rc, expected_rc, out + err)
                if expected_rc == 2:
                    self.assertIn("ETH_RPC_URL", err)
                self.assert_no_marker(out, err, tmp)

    def test_url_without_a_host_name_exits_2(self):
        for url in ("http://:8545", f"http://user:{MARKER}@:8545/v2/{MARKER}"):
            with self.subTest(url=url.replace(MARKER, "MARKER")), tempfile.TemporaryDirectory() as tmp:
                rc, out, err = run_cli(["--chain-id", "31337", "--address", TOKEN,
                                        "--out", os.path.join(tmp, "p.json")], url)
                self.assertEqual(rc, 2, out + err)
                self.assertIn("ETH_RPC_URL must be an http:// or https:// URL with a host", err)
                self.assert_no_marker(out, err, tmp)

    def test_redirects_are_refused_and_never_followed(self):
        # urllib follows 301/302/303 by default and copies the Authorization header to the new location.
        location_marker = "LOCATION-MARKER-61d0"
        for status in (301, 302, 303, 307, 308):
            with self.subTest(status=status), RecordingServer(200) as target, tempfile.TemporaryDirectory() as tmp:
                location = target.url_for(f"/v2/{location_marker}?apikey={location_marker}")
                with RecordingServer(status, {"location": location}) as first:
                    argv = ["--chain-id", "31337", "--address", TOKEN, "--timeout", "2",
                            "--out", os.path.join(tmp, "p.json"), "--artifacts-dir", os.path.join(tmp, "art")]
                    rc, out, err = run_cli(argv, first.url_for(f"/v2/{MARKER}", userinfo=f"rpcuser:{MARKER}"))
                self.assertEqual(target.requests, [], "the redirect was followed")
                self.assertEqual(len(first.requests), 1)
                header = first.requests[0][2].get("authorization")
                self.assertIsNotNone(header, "no Authorization header reached the first server")
                self.assertEqual(rc, 4, out + err)
                self.assertIn(f"HTTP status {status}; redirects are not followed", out)
                written = out + err + "".join(file_outputs(tmp).values())
                for secret in (location, location_marker, header, header.split(" ", 1)[1]):
                    self.assertNotIn(secret, written)
                self.assert_no_marker(out, err, tmp)

    def test_rpc_used_as_a_library_withholds_a_quoted_scheme(self):
        # main() refuses such a URL; Rpc must still not quote it when a caller builds one directly.
        rpc = tp.Rpc(f"{MARKER}@127.0.0.1:9/v2/x", timeout=1)
        with self.assertRaises(tp.RpcError) as ctx:
            rpc.call("eth_chainId", [])
        self.assertNotIn(MARKER.lower(), str(ctx.exception).lower())
        self.assertNotIn(MARKER.lower(), json.dumps(rpc.log).lower())

    def test_each_secret_part_is_redacted_when_the_server_echoes_it(self):
        # Each case puts a distinct secret in one part of the URL, and the server echoes only that secret.
        # A scrubber that stops splitting the path, the query or the userinfo, or stops decoding
        # percent-encoding, fails at least one case.
        served = {
            "path segment": ("/v2/PATHKEY-5c1d/x", ["PATHKEY-5c1d"]),
            "query value": ("/v2/x?apikey=QUERYKEY-7a2e", ["QUERYKEY-7a2e"]),
            "percent-encoded path segment": ("/v2/PCTKEY%7E3b9f", ["PCTKEY~3b9f", "PCTKEY%7E3b9f"]),
            "query value with a + the server decoded as a space": ("/v2/x?apikey=PLUS+KEY-3c7d",
                                                                   ["PLUS KEY-3c7d", "PLUS+KEY-3c7d"]),
        }
        for name, (path, secrets) in served.items():
            with self.subTest(name):
                with FakeRpc({"eth_chainId": lambda _p, s=secrets[0]: {"__error__": f"invalid api key {s}"}}) as fake:
                    rc, out, err = run_cli(["--chain-id", "31337", "--address", TOKEN], fake.url_for(path))
                self.assertEqual(rc, 4, out + err)
                self.assertIn("<redacted>", out)  # the echo reached the output path
                for secret in secrets:
                    self.assertNotIn(secret, out + err)
        # The server echoes the user information it received: the password, the user name, and the header value.
        echoed_userinfo = {
            "userinfo password": ("rpcuser", "USERPASS-4d8a"),
            "userinfo user name": ("USERNAME-2e6c", ""),
        }
        for name, (user, password) in echoed_userinfo.items():
            with self.subTest(name):
                holder: dict = {}

                def echo(_p, user=user, password=password):
                    received = holder["fake"].headers[-1].get("authorization")
                    return {"__error__": f"invalid credentials {user}:{password} ({received})"}

                with FakeRpc({"eth_chainId": echo}) as fake:
                    holder["fake"] = fake
                    userinfo = f"{user}:{password}" if password else user
                    rc, out, err = run_cli(["--chain-id", "31337", "--address", TOKEN], fake.url_with_userinfo(userinfo))
                self.assertEqual(rc, 4, out + err)
                self.assertIn("<redacted>", out)
                header = fake.headers[0].get("authorization")
                self.assertIsNotNone(header, "no Authorization header reached the server")
                for secret in [password or user, header, header.split(" ", 1)[1]]:
                    self.assertNotIn(secret, out + err)

    def test_userinfo_is_sent_as_basic_authorization_and_never_written(self):
        # cast sends user information as an HTTP Basic header and keeps it out of the host name. urllib alone
        # would put "user:password@host" into the name it resolves, so no request would reach the server.
        cases = {
            "user and password, percent-encoded": ("USER%40NAME-2e6c:PASS%3AWORD-4d8a",
                                                   "USER@NAME-2e6c:PASS:WORD-4d8a",
                                                   ["USER%40NAME-2e6c", "USER@NAME-2e6c", "PASS%3AWORD-4d8a", "PASS:WORD-4d8a"]),
            "user without a password": ("USERONLY-7c3e", "USERONLY-7c3e:", ["USERONLY-7c3e"]),
        }
        for name, (userinfo, credentials, secrets) in cases.items():
            with self.subTest(name), FakeRpc(standard_responses()) as fake, tempfile.TemporaryDirectory() as tmp:
                argv = ["--chain-id", "31337", "--address", TOKEN, "--out", os.path.join(tmp, "p.json"),
                        "--manifest-out", os.path.join(tmp, "m.json"), "--artifacts-dir", os.path.join(tmp, "art")]
                rc, out, err = run_cli(argv, fake.url_with_userinfo(userinfo))
                self.assertEqual(rc, 0, out + err)
                token = base64.b64encode(credentials.encode()).decode()
                self.assertTrue(fake.headers)
                for headers in fake.headers:
                    self.assertEqual(headers.get("authorization"), f"Basic {token}")
                    self.assertEqual(headers.get("host"), f"127.0.0.1:{fake.server.server_address[1]}")
                written = out + err + "".join(file_outputs(tmp).values())
                self.assertIn('"rpc_host"', written)  # the packet reached an output
                for secret in [*secrets, token]:
                    self.assertNotIn(secret, written)

    def test_misplaced_values_are_refused_without_echoing_them(self):
        # argparse quotes unknown arguments and bad values in its errors; a misspelled flag or a
        # positional URL would then print the key.
        with FakeRpc(standard_responses()) as fake:
            cases = {
                "misspelled flag": ["--rpc_url", fake.marker_url, "--chain-id", "31337", "--address", TOKEN],
                "misspelled flag with =": [f"--rpc_url={fake.marker_url}", "--chain-id", "31337", "--address", TOKEN],
                "positional URL": [fake.marker_url, "--chain-id", "31337", "--address", TOKEN],
                "URL as a choice": ["--mode", fake.marker_url, "--chain-id", "31337", "--address", TOKEN],
                "URL as an integer": ["--chain-id", fake.marker_url, "--address", TOKEN],
                "URL as the address": ["--chain-id", "31337", "--address", fake.marker_url],
            }
            for name, argv in cases.items():
                with self.subTest(name):
                    rc, out, err = run_cli(argv, fake.url)
                    self.assertEqual(rc, 2)
                    self.assertNotIn(MARKER.lower(), (out + err).lower())
            self.assertEqual(fake.calls, [])
        _rc, _out, err = run_cli(["--rpc_url", "x", "--chain-id", "1", "--address", TOKEN], None)
        self.assertIn("--rpc_url", err)  # option names stay visible

    def test_secret_in_a_json_rpc_error_key_is_redacted(self):
        url = "http://127.0.0.1:9/v2/KEYINKEY-81f3"
        body = json.dumps({"jsonrpc": "2.0", "id": 1, "error": {"code": -32000, "message": "denied",
                                                                "data": {"KEYINKEY-81f3": "unknown key"}}}).encode()
        with tempfile.TemporaryDirectory() as tmp:
            with mock.patch.object(tp._OPENER, "open", lambda *_a, **_k: io.BytesIO(body)):
                rc, out, err = run_cli(["--chain-id", "31337", "--address", TOKEN,
                                        "--artifacts-dir", os.path.join(tmp, "art")], url)
            self.assertEqual(rc, 4, out + err)
            self.assertIn("unknown key", out)  # the payload reached the output
            self.assertNotIn("KEYINKEY-81f3", out + err)
            self.assertNotIn("KEYINKEY-81f3", "".join(file_outputs(tmp).values()))

    def test_all_digit_secret_parts_are_redacted_but_the_port_stays(self):
        url = "http://4096:31415926@127.0.0.1:8545/v2/27182818?key=16180339"
        secrets = ["4096", "31415926", "27182818", "16180339"]
        message = "rejected " + " ".join(secrets) + " at 127.0.0.1:8545 for v2"
        body = json.dumps({"jsonrpc": "2.0", "id": 1, "error": {"code": -32000, "message": message}}).encode()
        with mock.patch.object(tp._OPENER, "open", lambda *_a, **_k: io.BytesIO(body)):
            rc, out, err = run_cli(["--chain-id", "31337", "--address", TOKEN], url)
        self.assertEqual(rc, 4, out + err)
        for secret in secrets:
            self.assertNotIn(secret, out + err)
        self.assertIn("127.0.0.1:8545 for v2", out)  # the port and short tokens are not secrets


if __name__ == "__main__":
    unittest.main(verbosity=2)
