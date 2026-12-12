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

    def test_plain_url_to_tx_accepted(self):
        self.assertEqual(check(f"See https://etherscan.io/tx/{TX_HASH}.\n"), [])

    def test_autolink_to_tx_accepted(self):
        self.assertEqual(check(f"See <https://etherscan.io/tx/{TX_HASH}>.\n"), [])

    def test_plain_url_with_address_as_tx_rejected(self):
        errors = check(f"See https://etherscan.io/tx/{ADDRESS}\n")
        self.assertTrue(any("tx hash" in e for e in errors), errors)

    def test_autolink_with_truncated_tx_rejected(self):
        errors = check(f"See <https://etherscan.io/tx/{TX_HASH[:20]}>\n")
        self.assertTrue(errors, errors)

    def test_address_and_token_links_accepted(self):
        for kind in ("address", "token"):
            text = f"Wallet [{ADDRESS}](https://basescan.org/{kind}/{ADDRESS}).\n"
            self.assertEqual(check(text), [], kind)

    def test_address_link_with_tx_hash_rejected(self):
        errors = check(f"[x](https://etherscan.io/address/{TX_HASH})\n")
        self.assertTrue(any("address" in e for e in errors), errors)

    def test_truncated_address_link_rejected(self):
        errors = check(f"[x](https://etherscan.io/address/{ADDRESS[:20]})\n")
        self.assertTrue(errors, errors)

    def test_other_explorer_path_accepts_full_values_only(self):
        self.assertEqual(check(f"[x](https://etherscan.io/nft/{ADDRESS}/1)\n"), [])
        self.assertEqual(check(f"[x](https://etherscan.io/block/x/{TX_HASH})\n"), [])
        self.assertTrue(check(f"[x](https://etherscan.io/nft/{ADDRESS[:20]}/1)\n"))
        self.assertTrue(check("[x](https://etherscan.io/blocks)\n"))

    def test_hash_linked_to_other_host_accepted(self):
        self.assertEqual(check(f"[{TX_HASH}](https://example.com/tx/{TX_HASH})\n"), [])

    def test_hex_longer_than_64_digits_not_matched(self):
        self.assertEqual(check("Value 0x" + "a" * 70 + ".\n"), [])


if __name__ == "__main__":
    unittest.main()
