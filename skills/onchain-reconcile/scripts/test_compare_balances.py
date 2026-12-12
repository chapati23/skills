"""Regression tests for compare_balances.py."""

import contextlib
import io
import json
import sys
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path
from unittest import mock

import compare_balances as cb


class ParseDecimalTest(unittest.TestCase):
    def test_scientific_notation_keeps_its_value(self):
        self.assertEqual(cb.parse_decimal("1E+8"), Decimal(100000000))
        self.assertEqual(cb.parse_decimal("2.5e-3"), Decimal("0.0025"))
        self.assertEqual(cb.parse_decimal("1,5E+3"), Decimal(1500))

    def test_existing_formats_still_parse(self):
        self.assertEqual(cb.parse_decimal("1.234,56"), Decimal("1234.56"))
        self.assertEqual(cb.parse_decimal("1,234.56"), Decimal("1234.56"))
        self.assertEqual(cb.parse_decimal("1.5 ETH"), Decimal("1.5"))
        self.assertEqual(cb.parse_decimal("-0.25"), Decimal("-0.25"))
        self.assertEqual(cb.parse_decimal(""), Decimal(0))

    def test_unsupported_formats_are_rejected(self):
        for value in ("12abc3", "1-2", "1E+8E+2"):
            with self.assertRaises(ValueError, msg=value):
                cb.parse_decimal(value)


class NoMatchTest(unittest.TestCase):
    def run_main(self, *argv):
        out = io.StringIO()
        with mock.patch.object(sys, "argv", ["compare_balances.py", *argv]), contextlib.redirect_stdout(out):
            code = cb.main()
        return code, json.loads(out.getvalue())

    def test_filter_without_rows_is_not_within_tolerance(self):
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = Path(tmp, "balance.csv")
            csv_path.write_text("Exchange,Coin,Calculated Balance\nLedger,ETH,1\n", encoding="utf-8")
            onchain = Path(tmp, "onchain.json")
            onchain.write_text('{"normalized_balance": "0"}', encoding="utf-8")
            code, result = self.run_main(
                "--cointracking-csv", str(csv_path), "--onchain-json", str(onchain), "--account", "Other", "--coin", "ETH"
            )
        self.assertEqual(code, 1)
        self.assertEqual(result["status"], "no_match")
        self.assertEqual(result["rows_matched"], 0)
        self.assertIsNone(result["cointracking_balance"])
        self.assertIsNone(result["difference"])
        self.assertFalse(result["within_tolerance"])

    def test_matching_row_is_compared(self):
        with tempfile.TemporaryDirectory() as tmp:
            csv_path = Path(tmp, "balance.csv")
            csv_path.write_text("Exchange,Coin,Calculated Balance\nLedger,ETH,1\n", encoding="utf-8")
            onchain = Path(tmp, "onchain.json")
            onchain.write_text('{"normalized_balance": "1"}', encoding="utf-8")
            code, result = self.run_main(
                "--cointracking-csv", str(csv_path), "--onchain-json", str(onchain), "--account", "Ledger", "--coin", "ETH"
            )
        self.assertEqual(code, 0)
        self.assertEqual(result["status"], "compared")
        self.assertTrue(result["within_tolerance"])


if __name__ == "__main__":
    unittest.main()
