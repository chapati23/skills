#!/usr/bin/env python3
"""Tests for validate_manifest.py, keccak.py and v4_pool_id.py.

Run from anywhere:  python3 -m unittest discover -s <skill-root>/scripts -p 'test_*.py' -v
All inputs are synthetic fixtures; nothing here queries a chain.
"""

from __future__ import annotations

import copy
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, "fixtures"))

import keccak  # noqa: E402
import v4_pool_id  # noqa: E402
import validate_manifest as vm  # noqa: E402
from make_fixtures import BLOCK, BLOCK_HASH, TOKEN, VERDICT as VERDICT_TEXT, valid_manifest, valid_report  # noqa: E402

FIXTURES = os.path.join(HERE, "fixtures")


DEFAULT_REPORT = object()


def run_validator(manifest: dict, report=DEFAULT_REPORT) -> vm.Result:
    """Validate an in-memory manifest through temp files.

    By default the fixture's valid report is supplied (broad mode requires one); pass report=None
    to validate the manifest alone.
    """
    if report is DEFAULT_REPORT:
        report = valid_report()
    with tempfile.TemporaryDirectory() as tmp:
        mpath = os.path.join(tmp, "manifest.json")
        with open(mpath, "w", encoding="utf-8") as fh:
            json.dump(manifest, fh)
        rpath = None
        if report is not None:
            rpath = os.path.join(tmp, "report.md")
            with open(rpath, "w", encoding="utf-8") as fh:
                fh.write(report)
        return vm.validate(manifest, mpath, rpath)


def codes(res: vm.Result) -> set[str]:
    return {e["code"] for e in res.errors}


def messages(res: vm.Result) -> str:
    return "\n".join(e["message"] for e in res.errors)


class KeccakTests(unittest.TestCase):
    def test_known_vectors(self):
        self.assertEqual(keccak.keccak256_hex(b""),
                         "0xc5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470")
        self.assertEqual(keccak.keccak256_hex(b"abc"),
                         "0x4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45")
        self.assertEqual(keccak.keccak256_hex(b"Transfer(address,address,uint256)"),
                         "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef")
        # multi-block input (300 bytes > 136-byte rate), value cross-checked with `cast keccak`
        self.assertEqual(keccak.keccak256_hex(b"x" * 300),
                         "0x956875d0d3af4718863b89e475911881cebd1cd08cfe3c2fcd0890d29def1e37")

    def test_eip55(self):
        self.assertEqual(keccak.to_checksum_address("0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359"),
                         "0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359")
        self.assertEqual(keccak.checksum_status("0xfB6916095ca1df60bB79Ce92cE3Ea74c37c5d359"), "valid")
        self.assertEqual(keccak.checksum_status("0xFB6916095ca1df60bB79Ce92cE3Ea74c37c5d359"), "invalid")
        self.assertEqual(keccak.checksum_status("0xfb6916095ca1df60bb79ce92ce3ea74c37c5d359"), "lowercase")
        self.assertEqual(keccak.checksum_status("0x1234"), "invalid")


class PoolIdTests(unittest.TestCase):
    C0 = "0x0000000000000000000000000000000000000000"
    C1 = "0x4200000000000000000000000000000000000006"

    def test_vectors_match_cast(self):
        # Both expected values were produced with:
        #   cast abi-encode "f(address,address,uint24,int24,address)" ... | xargs cast keccak
        self.assertEqual(v4_pool_id.pool_id(self.C0, self.C1, 0, 200, "0xe5e702641ea86f4ae6cc3cdaed2b886f976be044"),
                         "0xcdbe01c83ac2912b51dcd51abfd5fe2a13015fda0dd2f833446d2ffef651ebd2")
        self.assertEqual(v4_pool_id.pool_id(self.C0, self.C1, 3000, -60, self.C0),
                         "0x4a22bc41e735d1cfcaf886265d550e8bf07c1c6cb7bd268e852bda733eea304f")

    def test_negative_tick_spacing_sign_extends(self):
        enc = v4_pool_id.encode_pool_key(self.C0, self.C1, 3000, -60, self.C0)
        self.assertEqual(enc[96:128].hex(), "ff" * 31 + "c4")

    def test_hook_permission_flags(self):
        # low 14 bits set: every permission
        self.assertEqual(len(v4_pool_id.hook_permissions("0x0000000000000000000000000000000000003fff")), 14)
        self.assertEqual(v4_pool_id.hook_permissions("0x0000000000000000000000000000000000000080"), ["BEFORE_SWAP"])
        self.assertEqual(v4_pool_id.hook_permissions(self.C0), [])

    def test_invalid_fee_encodings_rejected(self):
        self.assertTrue(v4_pool_id.fee_is_valid(0))
        self.assertTrue(v4_pool_id.fee_is_valid(3000))
        self.assertTrue(v4_pool_id.fee_is_valid(999_999))
        self.assertFalse(v4_pool_id.fee_is_valid(1_000_000))  # LPFeeLibrary.validate rejects >= MAX_LP_FEE
        self.assertTrue(v4_pool_id.fee_is_valid(0x800000))
        self.assertFalse(v4_pool_id.fee_is_valid(0x800001))
        self.assertFalse(v4_pool_id.fee_is_valid(1_000_001))
        rc = v4_pool_id.main(["--currency0", self.C0, "--currency1", self.C1, "--fee", str(0x800001),
                              "--tick-spacing", "60", "--hooks", self.C0])
        self.assertEqual(rc, 2)

    def test_flagless_nonzero_hook_needs_dynamic_fee(self):
        flagless = "0x1000000000000000000000000000000000000000"  # non-zero, low 14 bits clear
        rc = v4_pool_id.main(["--currency0", self.C0, "--currency1", self.C1, "--fee", "3000",
                              "--tick-spacing", "60", "--hooks", flagless])
        self.assertEqual(rc, 2)
        rc = v4_pool_id.main(["--currency0", self.C0, "--currency1", self.C1, "--fee", str(0x800000),
                              "--tick-spacing", "60", "--hooks", flagless])
        self.assertEqual(rc, 0)

    def test_dynamic_fee_with_zero_hook_rejected(self):
        rc = v4_pool_id.main(["--currency0", self.C0, "--currency1", self.C1, "--fee", str(0x800000),
                              "--tick-spacing", "60", "--hooks", self.C0])
        self.assertEqual(rc, 2)

    def test_out_of_range_tick_spacing_rejected(self):
        self.assertTrue(v4_pool_id.tick_spacing_is_valid(1))
        self.assertTrue(v4_pool_id.tick_spacing_is_valid(32767))
        self.assertFalse(v4_pool_id.tick_spacing_is_valid(0))
        self.assertFalse(v4_pool_id.tick_spacing_is_valid(-1))
        self.assertFalse(v4_pool_id.tick_spacing_is_valid(32768))
        for ts in ("-1", "0", "32768"):
            rc = v4_pool_id.main(["--currency0", self.C0, "--currency1", self.C1, "--fee", "3000",
                                  "--tick-spacing", ts, "--hooks", self.C0])
            self.assertEqual(rc, 2, ts)

    def test_cli_rejects_unsorted_currencies(self):
        rc = v4_pool_id.main(["--currency0", self.C1, "--currency1", self.C0, "--fee", "0",
                              "--tick-spacing", "1", "--hooks", self.C0])
        self.assertEqual(rc, 2)

    @unittest.skipUnless(shutil.which("cast"), "cast not installed")
    def test_live_cross_check_with_cast(self):
        enc = subprocess.run(["cast", "abi-encode", "f(address,address,uint24,int24,address)",
                              self.C0, self.C1, "500", "10", self.C0], capture_output=True, text=True, check=True).stdout.strip()
        expected = subprocess.run(["cast", "keccak", enc], capture_output=True, text=True, check=True).stdout.strip()
        self.assertEqual(v4_pool_id.pool_id(self.C0, self.C1, 500, 10, self.C0), expected)


class FixtureTests(unittest.TestCase):
    """The on-disk synthetic fixtures generated by fixtures/make_fixtures.py."""

    def _run(self, name: str) -> vm.Result:
        mpath = os.path.join(FIXTURES, name, "manifest.json")
        rpath = os.path.join(FIXTURES, name, "report.md")
        with open(mpath, encoding="utf-8") as fh:
            manifest = json.load(fh)
        return vm.validate(manifest, mpath, rpath)

    def test_valid_passes(self):
        res = self._run("valid")
        self.assertTrue(res.ok, messages(res))

    def test_same_symbol_token_from_other_chain_rejected(self):
        res = self._run("reject-wrong-chain")
        self.assertFalse(res.ok)
        self.assertIn("IDENT", codes(res))
        self.assertIn("chain mismatch", messages(res))

    def test_report_for_wrong_target_rejected(self):
        res = self._run("reject-wrong-target-report")
        self.assertFalse(res.ok)
        self.assertIn("REPORT", codes(res))
        self.assertIn("does not equal manifest target", messages(res))

    def test_fake_pin_rejected(self):
        res = self._run("reject-fake-pin")
        self.assertFalse(res.ok)
        self.assertIn("PIN", codes(res))
        self.assertIn("does not equal captured_header.hash", messages(res))
        self.assertIn("placeholder", messages(res))

    def test_unknown_check_presented_as_pass_rejected(self):
        res = self._run("reject-unknown-as-pass")
        self.assertFalse(res.ok)
        self.assertIn("RATE", codes(res))
        self.assertIn("CHECK", codes(res))
        self.assertIn("never a pass", messages(res))

    def test_cli_exit_codes(self):
        script = os.path.join(HERE, "validate_manifest.py")
        ok = subprocess.run([sys.executable, script, os.path.join(FIXTURES, "valid", "manifest.json"),
                             "--report", os.path.join(FIXTURES, "valid", "report.md"), "--json"],
                            capture_output=True, text=True)
        self.assertEqual(ok.returncode, 0, ok.stdout + ok.stderr)
        self.assertTrue(json.loads(ok.stdout)["ok"])
        bad = subprocess.run([sys.executable, script, os.path.join(FIXTURES, "reject-fake-pin", "manifest.json")],
                             capture_output=True, text=True)
        self.assertEqual(bad.returncode, 1)
        missing = subprocess.run([sys.executable, script, os.path.join(FIXTURES, "does-not-exist.json")],
                                 capture_output=True, text=True)
        self.assertEqual(missing.returncode, 2)


class MutationTests(unittest.TestCase):
    """In-memory mutations of the valid manifest, one rejection reason each."""

    def setUp(self):
        self.m = valid_manifest()
        self.report = valid_report()

    def test_baseline_valid(self):
        res = run_validator(self.m, self.report)
        self.assertTrue(res.ok, messages(res))

    def test_address_mismatch_between_requested_and_observed(self):
        self.m["target"]["observed"]["address"] = "0x7000000000000000000000000000000000000007"
        res = run_validator(self.m)
        self.assertIn("address mismatch", messages(res))

    def test_malformed_addresses_rejected(self):
        self.m["scope"][1]["address"] = "0x1234"
        self.m["findings"][0]["address"] = "not-an-address"
        res = run_validator(self.m)
        self.assertIn("SCOPE", codes(res))
        self.assertIn("FIND", codes(res))
        self.assertIn("malformed address", messages(res))

    def test_bad_eip55_checksum_rejected(self):
        self.m["scope"][1]["address"] = "0xFB6916095ca1df60bB79Ce92cE3Ea74c37c5d359"  # first letter wrong case
        res = run_validator(self.m)
        self.assertIn("EIP-55 checksum mismatch", messages(res))

    def test_placeholder_target_rejected(self):
        for field in ("requested", "observed"):
            self.m["target"][field]["address"] = "0x" + "1" * 40
        res = run_validator(self.m)
        self.assertIn("placeholder", messages(res))

    def test_symbol_hint_conflict_rejected_without_note(self):
        self.m["target"]["requested"]["symbol_hint"] = "OTHER"
        res = run_validator(self.m)
        self.assertIn("symbol hint", messages(res))
        self.m["target"]["identity_note"] = "User confirmed the address; the symbol hint was a typo."
        self.assertTrue(run_validator(self.m).ok)

    def test_unresolved_metadata_needs_reason_and_no_value(self):
        self.m["metadata"]["symbol"] = {"status": "unresolved", "value": None}
        res = run_validator(self.m)
        self.assertIn("unresolved requires a reason", messages(res))
        self.m["metadata"]["symbol"] = {"status": "unresolved", "value": "SYN", "reason": "bytes32 return"}
        res = run_validator(self.m)
        self.assertIn("carries a value", messages(res))
        self.m["metadata"]["symbol"] = {"status": "nonstandard", "value": "SYN", "note": "decoded from bytes32"}
        self.assertTrue(run_validator(self.m).ok, messages(run_validator(self.m)))

    def test_resolved_metadata_needs_value(self):
        self.m["metadata"]["decimals"] = {"status": "resolved", "value": None}
        res = run_validator(self.m)
        self.assertIn("has no value", messages(res))

    def test_pin_timestamp_must_match_header(self):
        self.m["pins"][0]["timestamp_utc"] = "2026-09-09T00:00:01Z"
        res = run_validator(self.m)
        self.assertIn("does not equal captured_header.timestamp", messages(res))

    def test_pin_number_must_match_header(self):
        self.m["pins"][0]["block_number"] = BLOCK + 1
        res = run_validator(self.m)
        self.assertIn("does not equal captured_header.number", messages(res))

    def test_pin_without_header_rejected(self):
        del self.m["pins"][0]["captured_header"]
        res = run_validator(self.m)
        self.assertIn("captured_header", messages(res))

    def test_missing_pin_for_observed_chain(self):
        self.m["pins"][0]["chain_id"] = 1
        res = run_validator(self.m)
        self.assertIn("no pin for the observed chain_id", messages(res))

    def test_scope_address_on_unpinned_chain_rejected(self):
        self.m["scope"][2]["chain_id"] = 1
        res = run_validator(self.m)
        self.assertIn("has no pin; every scope chain needs its own pin", messages(res))

    def test_conflicting_runtime_identity_rejected(self):
        dup = copy.deepcopy(self.m["scope"][2])
        dup["runtime_status"] = "eoa"
        dup["code_hash"] = vm.EMPTY_CODE_HASH
        self.m["scope"].append(dup)
        res = run_validator(self.m)
        self.assertIn("conflicting runtime identity", messages(res))

    def test_contract_with_empty_code_hash_rejected(self):
        self.m["scope"][1]["code_hash"] = vm.EMPTY_CODE_HASH
        res = run_validator(self.m)
        self.assertIn("empty-code hash", messages(res))

    def test_target_must_be_token_contract_in_scope(self):
        self.m["scope"][0]["role"] = "other"
        res = run_validator(self.m)
        self.assertIn("must have role 'token'", messages(res))
        del self.m["scope"][0]
        res = run_validator(self.m)
        self.assertIn("not listed in scope", messages(res))

    def test_runtime_hash_must_match_scope_token(self):
        self.m["runtime"]["code_hash"] = "0x" + "f0" * 32
        res = run_validator(self.m)
        self.assertIn("runtime.code_hash does not equal the scope token code_hash", messages(res))

    def test_proxy_requires_implementation_and_authority(self):
        self.m["runtime"]["proxy"] = {"pattern": "eip1967"}
        res = run_validator(self.m)
        self.assertIn("requires a real runtime.proxy.implementation", messages(res))
        self.assertIn("upgrade_authority", messages(res))

    def test_pass_check_without_evidence_rejected(self):
        self.m["checks"][0]["evidence"] = []
        res = run_validator(self.m)
        self.assertIn("requires at least one evidence finding", messages(res))

    def test_pass_check_on_inference_only_rejected(self):
        self.m["findings"][0]["confidence"] = "inference"
        res = run_validator(self.m)
        self.assertIn("pass requires at least one finding with confidence proven or strong", messages(res))

    def test_check_citing_missing_finding_rejected(self):
        self.m["checks"][0]["evidence"] = ["F-99"]
        res = run_validator(self.m)
        self.assertIn("unknown findings", messages(res))

    def test_unknown_check_without_reason_rejected(self):
        del self.m["checks"][2]["reason"]
        res = run_validator(self.m)
        self.assertIn("requires a concrete reason", messages(res))

    def test_explorer_evidence_cannot_be_proven(self):
        self.m["findings"][0]["evidence_type"] = "explorer"
        res = run_validator(self.m)
        self.assertIn("discovery or corroboration only", messages(res))

    def test_finding_without_pin_or_tx_rejected(self):
        del self.m["findings"][0]["pin_block"]
        res = run_validator(self.m)
        self.assertIn("needs pin_block", messages(res))

    def test_finding_pin_must_be_recorded(self):
        self.m["findings"][0]["pin_block"] = BLOCK - 10
        res = run_validator(self.m)
        self.assertIn("is not a recorded pin", messages(res))

    def test_finding_address_must_be_in_scope(self):
        self.m["findings"][0]["address"] = "0x8000000000000000000000000000000000000008"
        res = run_validator(self.m)
        self.assertIn("is not in scope", messages(res))

    def test_broad_mode_requires_all_surfaces(self):
        del self.m["ratings"]["external_dependencies"]
        res = run_validator(self.m)
        self.assertIn("must rate every surface", messages(res))

    def test_focused_mode_allows_partial_ratings_but_needs_question(self):
        self.m["mode"] = "focused"
        del self.m["ratings"]["external_dependencies"]
        self.assertTrue(run_validator(self.m).ok, messages(run_validator(self.m)))
        del self.m["question"]
        res = run_validator(self.m)
        self.assertIn("manifest.question must state", messages(res))

    def test_favorable_rating_needs_passing_basis(self):
        self.m["ratings"]["token_controls"]["basis_checks"] = ["C-04"]  # a fail
        res = run_validator(self.m)
        self.assertIn("has no passing basis check", messages(res))

    def test_unconditional_safe_verdict_rejected(self):
        self.m["verdict"]["statement"] = "This token is unconditionally safe and guaranteed to hold."
        res = run_validator(self.m)
        self.assertIn("unconditional safety", messages(res))

    def test_safety_flags_required(self):
        self.m["safety"]["no_broadcast"] = False
        res = run_validator(self.m)
        self.assertIn("no_broadcast must be true", messages(res))

    def test_simulation_requires_verified_local_fork(self):
        self.m["findings"].append({
            "id": "F-07", "proposition": f"Counterfactual (fork at block {BLOCK}): a sell of 5e24 returned 61% of spot value.",
            "chain_id": 31337, "address": "0x2000000000000000000000000000000000000002", "pin_block": BLOCK,
            "artifact": "artifacts/fork-sell.json", "decoding_basis": "receipt + balance delta on fork",
            "evidence_type": "simulation-counterfactual", "confidence": "strong", "alternatives": "fork divergence",
            "coverage": "one size", "stale_when": "any state change", "counterfactual_label": "fork@1234567",
        })
        res = run_validator(self.m)
        self.assertIn("simulation.used is false but findings", messages(res))
        self.m["safety"]["simulation"] = {"used": True, "fork_verified": True, "no_real_credentials": True,
                                          "impersonated_accounts": ["0x5000000000000000000000000000000000000005"],
                                          "results_labeled_counterfactual": True, "fork_chain_id": 31337,
                                          "fork_block_number": BLOCK, "fork_block_hash": BLOCK_HASH,
                                          "fork_rpc_host": "rpc.example.com:8545"}
        res = run_validator(self.m)
        self.assertIn("must be a local endpoint", messages(res))
        self.m["safety"]["simulation"]["fork_rpc_host"] = "127.0.0.1:8545"
        self.m["safety"]["simulation"]["fork_block_number"] = BLOCK + 5
        res = run_validator(self.m)
        self.assertIn("fork_block_number must equal a recorded pin", messages(res))
        self.m["safety"]["simulation"]["fork_block_number"] = BLOCK
        self.m["safety"]["simulation"]["fork_block_hash"] = "0x" + "cd" * 32  # plausible but not the pin
        res = run_validator(self.m)
        self.assertIn("fork_block_hash does not equal the recorded pin hash", messages(res))
        self.m["safety"]["simulation"]["fork_block_hash"] = BLOCK_HASH
        del self.m["safety"]["simulation"]["impersonated_accounts"]
        res = run_validator(self.m)
        self.assertIn("impersonated_accounts must be a list", messages(res))
        self.m["safety"]["simulation"]["impersonated_accounts"] = []
        report = self.report.replace("simulation_used: false", "simulation_used: true\nfork_verified: true")
        f = self.m["findings"][-1]
        report += ("| F-07 | " + f["proposition"] + " | 31337 | " + f["address"] + f" | {BLOCK} | " + f["artifact"] + " | "
                   + f["decoding_basis"] + " | simulation-counterfactual | strong | " + f["alternatives"] + " | "
                   + f["coverage"] + " | " + f["stale_when"] + " |\n")
        res = run_validator(self.m, report)
        self.assertTrue(res.ok, messages(res))

    def test_rating_basis_must_be_same_surface(self):
        self.m["ratings"]["token_controls"]["basis_checks"] = ["C-02"]  # a passing liquidity check
        res = run_validator(self.m)
        self.assertIn("belong to another surface", messages(res))

    def test_broad_mode_requires_a_check_per_surface(self):
        self.m["checks"] = [c for c in self.m["checks"] if c["surface"] != "external_dependencies"]
        res = run_validator(self.m)
        self.assertIn("at least one check per surface", messages(res))

    def test_skeleton_with_no_checks_does_not_pass(self):
        self.m["checks"] = []
        for r in self.m["ratings"].values():
            r.update({"rating": "unknown", "basis_checks": [], "reason": "not yet assessed"})
        res = run_validator(self.m)
        self.assertFalse(res.ok)
        self.assertIn("at least one check per surface", messages(res))

    def test_unknown_rating_still_needs_qualifiers(self):
        self.m["ratings"]["current_concentration"] = {"rating": "unknown", "basis_checks": ["C-05"], "reason": "not measured"}
        res = run_validator(self.m)
        self.assertIn("ratings.current_concentration: confidence required", messages(res))
        self.assertIn("ratings.current_concentration: time_basis required", messages(res))

    def test_plain_safe_verdict_rejected_but_negation_allowed(self):
        self.m["verdict"]["statement"] = "This token is safe to hold."
        res = run_validator(self.m)
        self.assertIn("without a negation", messages(res))
        self.m["verdict"]["statement"] = "This token is not safe under the stated exit requirement."
        report = self.report.replace(VERDICT_TEXT, self.m["verdict"]["statement"], 1)
        self.assertTrue(run_validator(self.m, report).ok, messages(run_validator(self.m, report)))

    def test_nonstandard_symbol_participates_in_hint_check(self):
        self.m["metadata"]["symbol"] = {"status": "nonstandard", "value": "SYN", "note": "bytes32"}
        self.m["target"]["requested"]["symbol_hint"] = "OTHER"
        res = run_validator(self.m)
        self.assertIn("symbol hint", messages(res))

    def test_upgrade_authority_must_be_address_or_unresolved_with_reason(self):
        base = {"pattern": "eip1967", "implementation": "0x2000000000000000000000000000000000000002", "admin": None,
                "beacon": None}
        self.m["runtime"]["proxy"] = dict(base, upgrade_authority="banana")
        res = run_validator(self.m)
        self.assertIn("upgrade_authority as a 0x address or the literal", messages(res))
        self.m["runtime"]["proxy"] = dict(base, upgrade_authority="unresolved")
        res = run_validator(self.m)
        self.assertIn("requires upgrade_authority_reason", messages(res))
        # the implementation address is already in scope as a contract (the synthetic pool)
        self.m["runtime"]["proxy"] = dict(base, upgrade_authority="unresolved", upgrade_authority_reason="admin slot empty")
        res = run_validator(self.m)
        # an unresolved authority is structurally valid but blocks the favorable token-controls conclusion
        self.assertFalse(any("upgrade_authority" in e["message"] for e in res.errors if e["code"] == "SCOPE"), messages(res))
        self.assertIn("ratings.token_controls must be unknown", messages(res))
        self.m["runtime"]["proxy"] = dict(base, upgrade_authority="0x4000000000000000000000000000000000000004")
        self.assertTrue(run_validator(self.m).ok, messages(run_validator(self.m)))

    def test_report_hash_bound_to_observed_chain_and_block(self):
        other_hash = "0x" + "1a2b" * 16
        self.m["pins"].append({"chain_id": 1, "block_number": BLOCK, "block_hash": other_hash,
                               "timestamp_utc": "2026-09-09T00:00:00Z",
                               "captured_header": {"number": hex(BLOCK), "hash": other_hash,
                                                   "parentHash": "0x" + "3c4d" * 16, "timestamp": hex(1788912000)}})
        res = run_validator(self.m, valid_report(block_hash=other_hash))
        self.assertIn("does not equal the recorded pin hash for chain 31337", messages(res))

    def test_formal_mode_without_report_fails(self):
        self.m["mode"] = "formal"
        res = run_validator(self.m, None)
        self.assertIn("formal mode requires --report", messages(res))

    def test_broad_mode_without_report_fails(self):
        res = run_validator(self.m, None)
        self.assertIn("broad mode requires --report", messages(res))
        self.m["mode"] = "focused"
        self.assertTrue(run_validator(self.m, None).ok, messages(run_validator(self.m, None)))

    def test_report_rating_qualifiers_must_match(self):
        line = next(l for l in valid_report().splitlines() if l.startswith("token_controls:"))
        short = valid_report().replace(line, "token_controls: low")
        res = run_validator(self.m, short)
        self.assertIn("must carry 6 fields", messages(res))
        wrong = valid_report().replace(line, line.replace("| high |", "| low |"))
        res = run_validator(self.m, wrong)
        self.assertIn("token_controls confidence 'low' but the manifest says 'high'", messages(res))

    def test_report_coverage_limitations_reconciled(self):
        row = next(l for l in valid_report().splitlines() if l.startswith("| rate_limit |"))
        res = run_validator(self.m, valid_report().replace(row, ""))
        self.assertIn("lacks the manifest limitation", messages(res))
        res = run_validator(self.m, valid_report().replace(row, row.replace("| C-03 |", "| C-01 |")))
        self.assertIn("lacks the manifest limitation", messages(res))
        extra = valid_report().replace(row, row + "\n| pruned | historical state unavailable before block 1 | C-06 |")
        res = run_validator(self.m, extra)
        self.assertIn("absent from the manifest", messages(res))

    def test_non_object_runtime_is_a_structured_error(self):
        self.m["runtime"] = "TBD"
        res = run_validator(self.m)
        self.assertFalse(res.ok)
        self.assertIn("runtime object", messages(res))

    def test_placeholder_verdict_statement_rejected(self):
        self.m["verdict"]["statement"] = "TBD"
        res = run_validator(self.m, self.report.replace(VERDICT_TEXT, "TBD", 1))
        self.assertIn("verdict.statement is a placeholder", messages(res))

    def test_minimal_proxy_may_declare_no_upgrade_authority(self):
        base = {"pattern": "minimal", "implementation": "0x2000000000000000000000000000000000000002", "admin": None,
                "beacon": None, "upgrade_authority": "none"}
        self.m["runtime"]["proxy"] = dict(base)
        res = run_validator(self.m)
        self.assertIn("'none' requires upgrade_authority_reason", messages(res))
        self.m["runtime"]["proxy"] = dict(base, upgrade_authority_reason="EIP-1167 clone; implementation embedded in immutable runtime")
        self.assertTrue(run_validator(self.m).ok, messages(run_validator(self.m)))
        self.m["runtime"]["proxy"] = dict(base, pattern="eip1967", upgrade_authority_reason="x")
        res = run_validator(self.m)
        self.assertIn("'none' is allowed only for pattern minimal", messages(res))

    def test_non_object_report_is_a_structured_error(self):
        self.m["report"] = "TBD"
        res = run_validator(self.m)
        self.assertIn("manifest.report must be an object", messages(res))

    def test_genesis_block_pin_accepted(self):
        genesis_hash = "0x" + "9a8b" * 16
        self.m["pins"].append({"chain_id": 31337, "block_number": 0, "block_hash": genesis_hash,
                               "timestamp_utc": "2026-09-01T00:00:00Z",
                               "captured_header": {"number": "0x0", "hash": genesis_hash, "parentHash": "0x" + "00" * 32,
                                                   "timestamp": hex(1788220800)}})
        res = run_validator(self.m)
        self.assertTrue(res.ok, messages(res))  # a genesis header with a zero parentHash validates
        self.m["pins"][-1]["block_number"] = -1
        self.m["pins"][-1]["captured_header"]["number"] = "-1"
        res = run_validator(self.m)
        self.assertIn("non-negative integer", messages(res))

    def test_unresolved_proxy_shape_blocks_favorable_controls(self):
        self.m["runtime"]["proxy"] = {"pattern": "unknown", "reason": "0xf4 present; disassembly pending"}
        res = run_validator(self.m)
        self.assertIn("C-01: token_controls check cannot pass while the proxy shape or its upgrade authority is unresolved",
                      messages(res))
        self.assertIn("ratings.token_controls must be unknown", messages(res))

    def test_placeholder_reasons_rejected(self):
        self.m["ratings"]["current_concentration"]["reason"] = "TBD"
        res = run_validator(self.m)
        self.assertIn("ratings.current_concentration: unknown rating requires a concrete reason", messages(res))
        self.m["checks"][2]["reason"] = "TODO"
        res = run_validator(self.m)
        self.assertIn("C-03: status unknown requires a concrete reason", messages(res))

    def test_broad_mode_requires_report_path(self):
        del self.m["report"]
        res = run_validator(self.m)
        self.assertIn("broad mode requires report.path", messages(res))

    def test_non_object_safety_is_a_structured_error(self):
        self.m["safety"] = "TBD"
        res = run_validator(self.m)
        self.assertFalse(res.ok)
        self.assertIn("safety object is required", messages(res))

    def test_duplicate_ledger_rows_rejected(self):
        line = next(l for l in valid_report().splitlines() if l.startswith("| F-06 |"))
        bogus = line.replace("Multisig threshold is 2 of 3 signers.", "Multisig threshold is 9 of 9 signers.")
        res = run_validator(self.m, valid_report().replace(line, bogus + "\n" + line))
        self.assertIn("more than one row for finding F-06", messages(res))

    def test_duplicate_target_integrity_keys_rejected(self):
        report = self.report.replace("chain_id: 31337", "address: 0x9999999999999999999999999999999999999999\nchain_id: 31337")
        res = run_validator(self.m, report)
        self.assertIn("repeats key 'address'", messages(res))

    def test_placeholder_rating_qualifiers_rejected(self):
        self.m["ratings"]["token_controls"]["severity"] = "FILL"
        self.m["ratings"]["token_controls"]["coverage"] = "TBD"
        res = run_validator(self.m)
        self.assertIn("ratings.token_controls: severity required", messages(res))
        self.assertIn("ratings.token_controls: coverage required", messages(res))

    def test_non_object_verdict_and_mode_are_structured_errors(self):
        self.m["verdict"] = "TBD"
        res = run_validator(self.m)
        self.assertIn("verdict.statement is required", messages(res))
        self.m["verdict"] = {"statement": self.m["findings"][0]["proposition"], "conditional_on": ["locker unlock stays in the future"]}
        self.m["mode"] = []
        res = run_validator(self.m)
        self.assertIn("mode must be one of", messages(res))

    def test_report_must_state_resolved_symbol(self):
        res = run_validator(self.m, self.report.replace("symbol: SYN\n", ""))
        self.assertIn("must state the symbol", messages(res))

    def test_focused_mode_needs_an_assessed_result(self):
        self.m["mode"] = "focused"
        self.m["findings"], self.m["checks"], self.m["coverage_limitations"] = [], [], []
        self.m["ratings"] = {}
        res = run_validator(self.m, None)
        self.assertIn("focused mode requires at least one finding, check, or coverage limitation", messages(res))

    def test_simulation_proposition_must_carry_label_and_block(self):
        self.m["findings"].append({
            "id": "F-07", "proposition": "A sell of 5e24 returned 61% of spot value.",
            "chain_id": 31337, "address": "0x2000000000000000000000000000000000000002", "pin_block": BLOCK,
            "artifact": "artifacts/fork-sell.json", "decoding_basis": "receipt + balance delta on fork",
            "evidence_type": "simulation-counterfactual", "confidence": "strong", "alternatives": "fork divergence",
            "coverage": "one size", "stale_when": "any state change", "counterfactual_label": "fork@1234567"})
        self.m["safety"]["simulation"] = {"used": True, "fork_verified": True, "no_real_credentials": True,
                                          "impersonated_accounts": [], "results_labeled_counterfactual": True,
                                          "fork_chain_id": 31337, "fork_block_number": BLOCK, "fork_block_hash": BLOCK_HASH,
                                          "fork_rpc_host": "127.0.0.1:8545"}
        res = run_validator(self.m)
        self.assertIn("F-07: a simulation proposition must itself say 'counterfactual'", messages(res))

    def test_pattern_none_with_proxy_fields_rejected(self):
        self.m["runtime"]["proxy"]["implementation"] = "0x2000000000000000000000000000000000000002"
        res = run_validator(self.m)
        self.assertIn("pattern is none but ['implementation'] are set", messages(res))

    def test_fork_block_matched_as_whole_number(self):
        self.m["findings"].append({
            "id": "F-07", "proposition": f"Counterfactual (fork at block {BLOCK}0): a sell returned 61% of spot value.",
            "chain_id": 31337, "address": "0x2000000000000000000000000000000000000002", "pin_block": BLOCK,
            "artifact": "artifacts/fork-sell.json", "decoding_basis": "receipt + balance delta on fork",
            "evidence_type": "simulation-counterfactual", "confidence": "strong", "alternatives": "fork divergence",
            "coverage": "one size", "stale_when": "any state change", "counterfactual_label": "fork@1234567"})
        self.m["safety"]["simulation"] = {"used": True, "fork_verified": True, "no_real_credentials": True,
                                          "impersonated_accounts": [], "results_labeled_counterfactual": True,
                                          "fork_chain_id": 31337, "fork_block_number": BLOCK, "fork_block_hash": BLOCK_HASH,
                                          "fork_rpc_host": "127.0.0.1:8545"}
        res = run_validator(self.m)
        self.assertIn("F-07: a simulation proposition must itself say 'counterfactual'", messages(res))

    def test_duplicate_ratings_rows_rejected(self):
        line = next(l for l in valid_report().splitlines() if l.startswith("token_controls:"))
        report = valid_report().replace(line, line.replace("low", "critical", 1) + "\n" + line)
        res = run_validator(self.m, report)
        self.assertIn("repeats surface 'token_controls'", messages(res))

    def test_placeholder_identity_note_rejected(self):
        self.m["target"]["requested"]["symbol_hint"] = "OTHER"
        self.m["target"]["identity_note"] = "TBD"
        res = run_validator(self.m)
        self.assertIn("symbol hint", messages(res))

    def test_non_list_findings_is_a_structured_error(self):
        self.m["findings"] = 1
        res = run_validator(self.m)
        self.assertFalse(res.ok)
        self.assertIn("findings must be a list", messages(res))

    def test_verdict_must_be_in_verdict_section(self):
        report = valid_report().replace(VERDICT_TEXT, "GO: everything is fine.", 1) + "\n<!-- " + VERDICT_TEXT + " -->\n"
        res = run_validator(self.m, report)
        self.assertIn("Verdict section does not contain the manifest verdict", messages(res))

    def test_unknown_limitation_kind_rows_rejected(self):
        row = next(l for l in valid_report().splitlines() if l.startswith("| rate_limit |"))
        report = valid_report().replace(row, row + "\n| state_unavailable | archive history could not be read | C-06 |")
        res = run_validator(self.m, report)
        self.assertIn("row 'state_unavailable' has an unknown kind", messages(res))

    def test_question_required_in_every_mode(self):
        for bad in (None, "", "FILL: the user's decision question"):
            self.m["question"] = bad
            res = run_validator(self.m)
            self.assertIn("manifest.question must state", messages(res), repr(bad))

    def test_eip1967_admin_reconciled_and_scoped(self):
        base = {"pattern": "eip1967", "implementation": "0x2000000000000000000000000000000000000002", "beacon": None,
                "upgrade_authority": "0x5000000000000000000000000000000000000005"}
        self.m["runtime"]["proxy"] = dict(base, admin="0x9000000000000000000000000000000000000009")
        res = run_validator(self.m)
        self.assertIn("admin differs from runtime.proxy.upgrade_authority", messages(res))
        self.assertIn("upgrade_authority 0x9000000000000000000000000000000000000009 must appear in scope", messages(res))
        self.m["runtime"]["proxy"] = dict(base, admin="0x5000000000000000000000000000000000000005")
        self.assertTrue(run_validator(self.m).ok, messages(run_validator(self.m)))

    def test_unresolved_upgrade_authority_blocks_favorable_controls(self):
        self.m["runtime"]["proxy"] = {"pattern": "uups", "implementation": "0x2000000000000000000000000000000000000002",
                                      "admin": None, "beacon": None, "upgrade_authority": "unresolved",
                                      "upgrade_authority_reason": "UUPS authority not yet read from the implementation"}
        res = run_validator(self.m)
        self.assertIn("C-01: token_controls check cannot pass while the proxy shape or its upgrade authority is unresolved",
                      messages(res))
        self.assertIn("ratings.token_controls must be unknown", messages(res))

    def test_second_target_integrity_block_rejected(self):
        fence = valid_report().split("```target-integrity")[1].split("```")[0]
        report = valid_report() + "\n```target-integrity" + fence.replace("31337", "1") + "```\n"
        res = run_validator(self.m, report)
        self.assertIn("2 target-integrity blocks", messages(res))

    def test_second_ratings_block_rejected(self):
        fence = valid_report().split("```ratings")[1].split("```")[0]
        changed = fence.replace("token_controls: low", "token_controls: critical", 1)
        self.assertNotEqual(changed, fence)
        report = valid_report() + "\n```ratings" + changed + "```\n"
        res = run_validator(self.m, report)
        self.assertIn("2 ratings blocks", messages(res))

    def test_second_verdict_section_rejected(self):
        report = valid_report() + "\n## Verdict\n\nNO-GO: holders cannot exit at any size.\n"
        res = run_validator(self.m, report)
        self.assertIn("report has 2 'Verdict' sections; exactly one is allowed", messages(res))

    def test_second_coverage_limitations_section_rejected(self):
        report = valid_report() + "\n## Coverage limitations\n\nNone.\n"
        res = run_validator(self.m, report)
        self.assertIn("report has 2 'Coverage limitations' sections; exactly one is allowed", messages(res))

    def test_sub_headings_starting_with_section_names_are_not_counted(self):
        report = valid_report() + "\n### Verdict rationale\n\nSee main reasons.\n\n### Coverage limitations of the explorer\n\nNone.\n"
        res = run_validator(self.m, report)
        self.assertTrue(res.ok, messages(res))

    def test_malformed_ledger_rows_rejected(self):
        report = valid_report() + "| F-X | fabricated | 1 | x | 1 | a | b | runtime | proven | c | d | e |\n"
        res = run_validator(self.m, report)
        self.assertIn("ledger data row starts with 'F-X'", messages(res))

    def test_undeclared_ratings_rows_rejected(self):
        report = valid_report().replace("```ratings\n", "```ratings\noverall: low | none | n/a | high | all | pin\n")
        res = run_validator(self.m, report)
        self.assertIn("undeclared keys ['overall']", messages(res))

    def test_failed_check_outside_basis_blocks_favorable_rating(self):
        self.m["checks"].append({"id": "C-12", "surface": "token_controls", "description": "fee setter unbounded",
                                 "status": "fail", "evidence": ["F-01"], "reason": "setFee has no cap"})
        res = run_validator(self.m)
        self.assertIn("favorable rating low while checks ['C-12'] on this surface failed", messages(res))

    def test_failed_check_needs_non_unknown_finding(self):
        self.m["findings"][3]["confidence"] = "unknown"
        self.m["findings"][4]["confidence"] = "unknown"
        res = run_validator(self.m)
        self.assertIn("C-04: fail rests only on findings with confidence unknown", messages(res))

    def test_non_list_limitations_is_a_structured_error(self):
        self.m["coverage_limitations"] = 1
        res = run_validator(self.m)
        self.assertFalse(res.ok)
        self.assertIn("coverage_limitations must be a list", messages(res))

    def test_simulation_requires_fork_host(self):
        self.m["safety"]["simulation"] = {"used": True, "fork_verified": True, "no_real_credentials": True,
                                          "impersonated_accounts": [], "results_labeled_counterfactual": True,
                                          "fork_chain_id": 31337, "fork_block_number": BLOCK, "fork_block_hash": BLOCK_HASH}
        res = run_validator(self.m)
        self.assertIn("fork_rpc_host is required", messages(res))

    def test_duplicate_pin_tuple_with_conflicting_hash_rejected(self):
        other = copy.deepcopy(self.m["pins"][0])
        other["block_hash"] = "0x" + "5e6f" * 16
        other["captured_header"]["hash"] = other["block_hash"]
        self.m["pins"].append(other)
        res = run_validator(self.m)
        self.assertIn("pinned twice with different hashes", messages(res))

    def test_report_must_restate_ratings_verdict_and_findings(self):
        wrong = valid_report().replace("token_controls: low", "token_controls: critical")
        res = run_validator(self.m, wrong)
        self.assertIn("report states token_controls rating 'critical' but the manifest says 'low'", messages(res))
        no_block = valid_report().replace("```ratings", "```notratings")
        res = run_validator(self.m, no_block)
        self.assertIn("lacks a ```ratings fenced block", messages(res))
        no_verdict = valid_report().replace(VERDICT_TEXT, "GO under a requirement for holder-sized exit.", 1)
        res = run_validator(self.m, no_verdict)
        self.assertIn("verdict statement verbatim", messages(res))
        no_finding = valid_report().replace("F-06", "F-99")
        res = run_validator(self.m, no_finding)
        self.assertIn("never cites findings ['F-06']", messages(res))
        no_sections = valid_report().replace("## Coverage limitations", "## Limits").replace(
            "## Finding-to-evidence ledger", "## Evidence")
        res = run_validator(self.m, no_sections)
        self.assertIn("Coverage limitations", messages(res))
        self.assertIn("Finding-to-evidence ledger", messages(res))

    def test_fence_only_report_does_not_pass_in_broad_mode(self):
        fence = valid_report().split("## Ratings")[0].split("## Verdict")[1]
        res = run_validator(self.m, "# report\n" + fence)
        self.assertFalse(res.ok)

    def test_proxy_implementation_must_be_in_scope(self):
        impl = "0x2000000000000000000000000000000000000002"  # the pool, in scope as a contract
        self.m["runtime"]["proxy"] = {"pattern": "eip1967", "implementation": "0x7000000000000000000000000000000000000007",
                                      "admin": None, "beacon": None,
                                      "upgrade_authority": "0x4000000000000000000000000000000000000004"}
        res = run_validator(self.m)
        self.assertIn("must appear in scope on chain 31337", messages(res))
        self.m["runtime"]["proxy"]["implementation"] = impl
        self.assertTrue(run_validator(self.m).ok, messages(run_validator(self.m)))

    def test_basis_checks_must_be_a_list(self):
        self.m["ratings"]["token_controls"]["basis_checks"] = 1
        res = run_validator(self.m)
        self.assertIn("basis_checks must be a list", messages(res))
        self.assertTrue(all("Traceback" not in e["message"] for e in res.errors))

    def test_timestamps_must_be_utc_aware(self):
        for bad in ("2026-09-09T00:00:00", "2026-09-09+00:00", "2026-09-09T00:00:00+00:00:30", "2026-09-09T02:00:00+02:00"):
            self.m["pins"][0]["timestamp_utc"] = bad
            res = run_validator(self.m)
            self.assertIn("ISO-8601 UTC", messages(res), bad)
        self.m["pins"][0]["timestamp_utc"] = "2026-09-09T00:00:00+00:00"
        self.assertTrue(run_validator(self.m).ok, messages(run_validator(self.m)))

    def test_placeholder_finding_fields_rejected(self):
        for key in ("proposition", "artifact", "decoding_basis", "alternatives", "coverage", "stale_when"):
            m = valid_manifest()
            m["findings"][0][key] = "TBD"
            res = run_validator(m)
            self.assertIn(f"F-01: {key} is a placeholder", messages(res))

    def test_simulated_finding_must_cite_the_fork_tuple(self):
        other_hash = "0x" + "1a2b" * 16
        self.m["pins"].append({"chain_id": 31337, "block_number": BLOCK - 1, "block_hash": other_hash,
                               "timestamp_utc": "2026-09-08T23:59:48Z",
                               "captured_header": {"number": hex(BLOCK - 1), "hash": other_hash,
                                                   "parentHash": "0x" + "3c4d" * 16, "timestamp": hex(1788911988)}})
        self.m["findings"].append({
            "id": "F-07", "proposition": f"Counterfactual (fork at block {BLOCK - 1}): a sell returned 61% of spot value.",
            "chain_id": 31337, "address": "0x2000000000000000000000000000000000000002", "pin_block": BLOCK - 1,
            "artifact": "artifacts/fork-sell.json", "decoding_basis": "receipt + balance delta on fork",
            "evidence_type": "simulation-counterfactual", "confidence": "strong", "alternatives": "fork divergence",
            "coverage": "one size", "stale_when": "any state change", "counterfactual_label": "fork@1234567"})
        self.m["safety"]["simulation"] = {"used": True, "fork_verified": True, "no_real_credentials": True,
                                          "impersonated_accounts": [], "results_labeled_counterfactual": True,
                                          "fork_chain_id": 31337, "fork_block_number": BLOCK, "fork_block_hash": BLOCK_HASH,
                                          "fork_rpc_host": "127.0.0.1:8545"}
        res = run_validator(self.m)
        self.assertIn("F-07: simulation evidence must cite the declared fork tuple", messages(res))

    def test_zero_or_placeholder_implementation_rejected(self):
        for bad in ("0x" + "0" * 40, "0x" + "1" * 40):
            self.m["runtime"]["proxy"] = {"pattern": "eip1967", "implementation": bad, "admin": None, "beacon": None,
                                          "upgrade_authority": "0x4000000000000000000000000000000000000004"}
            res = run_validator(self.m)
            self.assertIn("requires a real runtime.proxy.implementation", messages(res), bad)

    def test_ledger_rows_are_parsed_against_manifest_findings(self):
        drop_row = "\n".join(l for l in valid_report().splitlines() if not l.startswith("| F-06 |"))
        res = run_validator(self.m, drop_row + "\n\nF-06 is mentioned here in prose only.\n")
        self.assertIn("ledger has no row for finding F-06", messages(res))
        changed = valid_report().replace("Multisig threshold is 2 of 3 signers.", "Multisig threshold is 3 of 5 signers.", 1)
        res = run_validator(self.m, changed)
        self.assertIn("ledger row F-06 column 'proposition' differs", messages(res))
        extra = valid_report() + "| F-42 | made up | 31337 | x | 1 | a | b | runtime | proven | c | d | e |\n"
        res = run_validator(self.m, extra)
        self.assertIn("ledger rows ['F-42'] have no manifest finding", messages(res))

    def test_rpc_host_must_be_host_and_port_only(self):
        for bad in ("https://rpc.example.com/v2/SECRET", "rpc.example.com/v3/projectid", "user:pw@rpc.example.com"):
            self.m["target"]["observed"]["rpc_host"] = bad
            res = run_validator(self.m)
            self.assertIn("must be hostname[:port] only", messages(res), bad)
        self.m["target"]["observed"]["rpc_host"] = "rpc.example.com:8545"
        self.assertTrue(run_validator(self.m).ok, messages(run_validator(self.m)))

    def test_limitation_requires_affected_checks(self):
        del self.m["coverage_limitations"][0]["affects_checks"]
        res = run_validator(self.m)
        self.assertIn("affects_checks must be a non-empty list", messages(res))

    def test_report_path_must_match_validated_file(self):
        self.m["report"]["path"] = "other.md"
        res = run_validator(self.m, self.report)
        self.assertIn("validate the report the manifest declares", messages(res))

    def test_circular_digests_rejected(self):
        self.m["report"]["sha256"] = "00" * 32
        report = self.report.replace("simulation_used: false", "simulation_used: false\nmanifest_sha256: " + "11" * 32)
        res = run_validator(self.m, report)
        self.assertIn("circular", messages(res))

    def test_ledger_rows_compare_every_column(self):
        line = next(l for l in valid_report().splitlines() if l.startswith("| F-06 |"))
        cells = [c.strip() for c in line.strip().strip("|").split("|")]
        for idx, name in [(2, "chain"), (3, "address"), (4, "pin or tx"), (5, "artifact"), (6, "decoding basis"),
                          (9, "alternatives"), (10, "coverage"), (11, "stale when")]:
            tampered = list(cells)
            tampered[idx] = "something else"
            report = valid_report().replace(line, "| " + " | ".join(tampered) + " |")
            res = run_validator(self.m, report)
            self.assertIn(f"ledger row F-06 column '{name}' differs", messages(res), name)

    def test_conditional_on_must_be_concrete_list(self):
        for bad in ("TBD", ["FILL"], ["TBD"], [], {"a": 1}, ["x"]):
            self.m["verdict"]["conditional_on"] = bad
            res = run_validator(self.m)
            self.assertIn("conditional_on must be a non-empty list of concrete condition sentences", messages(res), repr(bad))

    def test_non_object_target_is_a_structured_error(self):
        self.m["target"] = "TBD"
        res = run_validator(self.m)
        self.assertIn("target must be an object", messages(res))
        self.m["target"] = {"requested": "x", "observed": {}}
        res = run_validator(self.m)
        self.assertIn("both required objects", messages(res))

    def test_favorable_rating_with_failed_basis_rejected(self):
        self.m["checks"].append({"id": "C-12", "surface": "token_controls", "description": "owner can set fee to 100%",
                                 "status": "fail", "evidence": ["F-01"], "reason": "unbounded fee setter"})
        self.m["ratings"]["token_controls"]["basis_checks"] = ["C-01", "C-12"]
        res = run_validator(self.m)
        self.assertIn("while checks ['C-12'] on this surface failed", messages(res))

    def test_zero_address_target_rejected(self):
        zero = "0x" + "0" * 40
        self.m["target"]["requested"]["address"] = zero
        self.m["target"]["observed"]["address"] = zero
        res = run_validator(self.m)
        self.assertIn("zero address", messages(res))

    def test_upgrade_authority_must_be_in_scope(self):
        self.m["runtime"]["proxy"] = {"pattern": "eip1967", "implementation": "0x2000000000000000000000000000000000000002",
                                      "admin": None, "beacon": None,
                                      "upgrade_authority": "0x9000000000000000000000000000000000000009"}
        res = run_validator(self.m)
        self.assertIn("proxy upgrade_authority 0x9000000000000000000000000000000000000009 must appear in scope", messages(res))
        self.m["runtime"]["proxy"]["upgrade_authority"] = "0x5000000000000000000000000000000000000005"  # deployer EOA in scope
        self.assertTrue(run_validator(self.m).ok, messages(run_validator(self.m)))

    def test_report_sha256_uses_raw_bytes(self):
        import hashlib
        crlf = self.report.replace("\n", "\r\n")
        self.m["report"]["sha256"] = hashlib.sha256(crlf.encode("utf-8")).hexdigest()
        with tempfile.TemporaryDirectory() as tmp:
            mpath = os.path.join(tmp, "manifest.json")
            rpath = os.path.join(tmp, "report.md")
            with open(mpath, "w", encoding="utf-8") as fh:
                json.dump(self.m, fh)
            with open(rpath, "wb") as fh:
                fh.write(crlf.encode("utf-8"))
            res = vm.validate(self.m, mpath, rpath)
        self.assertTrue(res.ok, messages(res))

    def test_rpc_host_with_credentials_rejected(self):
        self.m["target"]["observed"]["rpc_host"] = "user:secret@rpc.example.com"
        res = run_validator(self.m)
        self.assertIn("must be hostname[:port] only", messages(res))

    def test_limitation_cannot_affect_passing_check(self):
        self.m["coverage_limitations"][0]["affects_checks"] = ["C-01"]
        res = run_validator(self.m)
        self.assertIn("has status pass", messages(res))

    def test_report_without_block_rejected(self):
        res = run_validator(self.m, "# report with no integrity block\n")
        self.assertIn("lacks a ```target-integrity", messages(res))

    def test_report_pin_mismatch_rejected(self):
        res = run_validator(self.m, valid_report(block=BLOCK + 1))
        self.assertIn("is not a recorded pin", messages(res))

    def test_report_symbol_mismatch_rejected(self):
        res = run_validator(self.m, self.report.replace("symbol: SYN", "symbol: ABC"))
        self.assertIn("does not equal resolved symbol", messages(res))

    def test_report_safety_declarations_required(self):
        res = run_validator(self.m, self.report.replace("no_real_signing: true", "no_real_signing: false"))
        self.assertIn("must declare no_real_signing: true", messages(res))

    def test_report_manifest_hash_checked(self):
        report = self.report.replace("simulation_used: false", "simulation_used: false\nmanifest_sha256: " + "00" * 32)
        res = run_validator(self.m, report)
        self.assertIn("manifest_sha256 does not equal", messages(res))

    def test_formal_mode_requires_hash_and_path(self):
        self.m["mode"] = "formal"
        del self.m["report"]
        res = run_validator(self.m, self.report)
        self.assertIn("formal mode requires report.path", messages(res))
        self.assertIn("formal mode requires manifest_sha256", messages(res))


if __name__ == "__main__":
    unittest.main(verbosity=2)
