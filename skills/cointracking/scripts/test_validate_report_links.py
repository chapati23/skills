#!/usr/bin/env python3
"""Tests for validate_report_links.py."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from validate_report_links import validate

TX_HASH = "0x" + "ab" * 32
ADDRESS = "0x" + "12" * 20


def check(text: str) -> list[str]:
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "report.md"
        path.write_text(text, encoding="utf-8")
        return validate(path)


class ValidateReportLinksTests(unittest.TestCase):
    def test_bare_full_tx_hash_rejected(self):
        errors = check(f"Transfer {TX_HASH} was missing.\n")
        self.assertTrue(any(TX_HASH in e for e in errors), errors)

    def test_bare_address_rejected(self):
        errors = check(f"Wallet {ADDRESS} sent funds.\n")
        self.assertTrue(any(ADDRESS in e for e in errors), errors)

    def test_linked_full_tx_hash_accepted(self):
        text = f"Transfer [{TX_HASH}](https://etherscan.io/tx/{TX_HASH}) was missing.\n"
        self.assertEqual(check(text), [])


if __name__ == "__main__":
    unittest.main()
