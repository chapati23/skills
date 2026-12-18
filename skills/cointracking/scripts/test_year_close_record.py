#!/usr/bin/env python3
"""Tests for year_close_record.py."""

from __future__ import annotations

import contextlib
import hashlib
import io
import json
import tempfile
import unittest
from pathlib import Path

import year_close_record as mod


def run(*argv: str) -> int:
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        try:
            return mod.main(list(argv))
        except SystemExit as err:  # argparse reports a usage error with exit 2
            return int(err.code)


class YearCloseRecordTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.run_dir = str(Path(self.tmp.name) / "run")

    def record(self) -> dict:
        return json.loads((Path(self.run_dir) / "gates.json").read_text(encoding="utf-8"))

    def test_summary_is_final_only_with_every_gate(self):
        self.assertEqual(run("--run", self.run_dir, "--init", "--year", "2025"), 0)
        self.assertEqual(run("--run", self.run_dir, "--gate", "duplicates", "--status", "pass", "--evidence", "x"), 0)
        self.assertEqual(run("--run", self.run_dir, "--summary"), 1)
        for gate in mod.GATES:
            run("--run", self.run_dir, "--gate", gate, "--status", "pass", "--evidence", "x")
        self.assertEqual(run("--run", self.run_dir, "--summary"), 0)

    def test_accepted_counts_and_fail_does_not(self):
        run("--run", self.run_dir, "--init", "--year", "2025")
        for gate in mod.GATES:
            run("--run", self.run_dir, "--gate", gate, "--status", "accepted", "--evidence", "owner: ok")
        self.assertEqual(run("--run", self.run_dir, "--summary"), 0)
        run("--run", self.run_dir, "--gate", "flow", "--status", "fail", "--evidence", "one warning")
        self.assertEqual(run("--run", self.run_dir, "--summary"), 1)

    def test_a_new_result_keeps_the_earlier_one(self):
        run("--run", self.run_dir, "--init", "--year", "2025")
        run("--run", self.run_dir, "--gate", "flow", "--status", "fail", "--evidence", "first")
        run("--run", self.run_dir, "--gate", "flow", "--status", "pass", "--evidence", "second")
        entry = self.record()["gates"]["flow"]
        self.assertEqual(entry["status"], "pass")
        self.assertEqual([(e["status"], e["evidence"]) for e in entry["earlier"]], [("fail", "first")])

    def test_a_new_result_keeps_the_files_of_the_earlier_one(self):
        run("--run", self.run_dir, "--init", "--year", "2025")
        export = Path(self.tmp.name) / "export.csv"
        export.write_text("a,b\n", encoding="utf-8")
        run("--run", self.run_dir, "--gate", "flow", "--status", "fail", "--evidence", "first", "--file", str(export))
        run("--run", self.run_dir, "--gate", "flow", "--status", "pass", "--evidence", "second")
        entry = self.record()["gates"]["flow"]
        self.assertEqual(entry["files"], [])
        self.assertEqual(entry["earlier"][0]["files"][0]["sha256"], hashlib.sha256(b"a,b\n").hexdigest())

    def test_a_file_that_is_not_a_run_record_is_refused(self):
        run("--run", self.run_dir, "--init", "--year", "2025")
        path = Path(self.run_dir) / "gates.json"
        head = '{"tax_year": "2025", "started": "x", "gates": {"flow": '
        broken = (
            "[]",
            "{}",
            head + '{"status": "done", "evidence": "x"}}}',
            head + '{"status": "pass", "evidence": null}}}',
            head + '{"status": "pass", "evidence": "x", "earlier": null}}}',
            head + '{"status": "pass", "evidence": "x", "files": "a.csv"}}}',
            "not json",
        )
        for text in broken:
            path.write_text(text, encoding="utf-8")
            self.assertEqual(run("--run", self.run_dir, "--summary"), 2, text)
            self.assertEqual(run("--run", self.run_dir, "--gate", "flow", "--status", "pass", "--evidence", "x"), 2, text)
            self.assertEqual(path.read_text(encoding="utf-8"), text)

    def test_init_does_not_overwrite(self):
        self.assertEqual(run("--run", self.run_dir, "--init", "--year", "2025"), 0)
        run("--run", self.run_dir, "--gate", "flow", "--status", "pass", "--evidence", "kept")
        self.assertEqual(run("--run", self.run_dir, "--init", "--year", "2025"), 2)
        self.assertEqual(self.record()["gates"]["flow"]["evidence"], "kept")

    def test_init_with_a_gate_is_refused_and_writes_nothing(self):
        self.assertEqual(
            run("--run", self.run_dir, "--init", "--year", "2025", "--gate", "flow", "--status", "pass", "--evidence", "x"),
            2,
        )
        self.assertFalse((Path(self.run_dir) / "gates.json").exists())

    def test_list_names_the_per_wallet_test_before_the_balances(self):
        self.assertEqual(len(mod.GATES), 14)
        self.assertEqual(len(set(mod.GATES)), 14)
        self.assertLess(mod.GATES.index("flow"), mod.GATES.index("per-wallet"))
        self.assertLess(mod.GATES.index("per-wallet"), mod.GATES.index("balances"))

    def test_file_digest_is_stored_and_a_missing_file_is_refused(self):
        run("--run", self.run_dir, "--init", "--year", "2025")
        export = Path(self.tmp.name) / "export.csv"
        export.write_text("a,b\n", encoding="utf-8")
        self.assertEqual(
            run("--run", self.run_dir, "--gate", "balances", "--status", "pass", "--evidence", "x", "--file", str(export)),
            0,
        )
        stored = self.record()["gates"]["balances"]["files"][0]
        self.assertEqual(stored["sha256"], hashlib.sha256(b"a,b\n").hexdigest())
        self.assertEqual(
            run("--run", self.run_dir, "--gate", "flow", "--status", "pass", "--evidence", "x", "--file", str(export) + ".none"),
            2,
        )
        self.assertNotIn("flow", self.record()["gates"])

    def test_unknown_gate_empty_evidence_and_missing_record_are_refused(self):
        self.assertEqual(run("--run", self.run_dir, "--summary"), 2)
        run("--run", self.run_dir, "--init", "--year", "2025")
        self.assertEqual(run("--run", self.run_dir, "--gate", "nope", "--status", "pass", "--evidence", "x"), 2)
        self.assertEqual(run("--run", self.run_dir, "--gate", "flow", "--status", "pass", "--evidence", " "), 2)
        self.assertEqual(run("--run", self.run_dir, "--gate", "flow", "--status", "maybe", "--evidence", "x"), 2)
        self.assertEqual(self.record()["gates"], {})


if __name__ == "__main__":
    unittest.main()
