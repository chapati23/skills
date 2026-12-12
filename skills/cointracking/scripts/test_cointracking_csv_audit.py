#!/usr/bin/env python3
"""Tests for cointracking_csv_audit.py."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from cointracking_csv_audit import audit_file, parse_float


def audit(text: str):
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "transactions.csv"
        path.write_text(text, encoding="utf-8")
        return audit_file(path, sample_limit=5)


class ParseFloatTests(unittest.TestCase):
    def test_scientific_notation_keeps_exponent(self):
        self.assertEqual(parse_float("1E+8"), 1e8)
        self.assertAlmostEqual(parse_float("2.5e-3"), 0.0025)
        self.assertAlmostEqual(parse_float("-2,5E-3"), -0.0025)
        self.assertEqual(parse_float("1e5 BTC"), 1e5)

    def test_plain_formats_unchanged(self):
        self.assertEqual(parse_float("1.234,56 EUR"), 1234.56)
        self.assertEqual(parse_float("1,234.56"), 1234.56)
        self.assertEqual(parse_float("100 EUR"), 100.0)
        self.assertIsNone(parse_float(""))

    def test_scientific_amount_reaches_totals(self):
        result = audit("Type,Amount\nTrade,2.5e-3\nTrade,1E+2\n")
        self.assertAlmostEqual(result.numeric_totals["Amount"], 100.0025)


class DuplicateKeyTests(unittest.TestCase):
    def test_same_value_in_two_id_columns_of_one_row_is_not_a_duplicate(self):
        result = audit("Transaction ID,Trade ID\nsame-id,same-id\n")
        self.assertEqual(result.duplicate_keys, [])

    def test_duplicate_reported_only_for_its_column(self):
        result = audit("Transaction ID,Trade ID\nsame-id,a\nsame-id,b\n")
        self.assertEqual(
            result.duplicate_keys,
            [{"column": "Transaction ID", "value": "same-id", "count": 2}],
        )


if __name__ == "__main__":
    unittest.main()
