#!/usr/bin/env python3
"""Tests for compare_sales_tables.py."""

from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

import compare_sales_tables as mod

HEAD = (
    '"Anzahl","Währung","Erwerbsdatum","Verkaufsdatum","Short/Long","Kauf /Eingang\xa0bei",'
    '"Verkauf /Ausgang\xa0bei","Typ","Kostenbasis in EUR","Erlös in EUR","Gewinn/Verlust in EUR"\n'
)


def row(proceeds: str, gain: str, coin: str = "AAA", amount: str = "1.019,31242318") -> str:
    return (
        '"%s","%s","13.06.2025","30.06.2025","Short","Wallet 1","Wallet 2","Trade",'
        '"889,81968152","%s","%s"\n' % (amount, coin, proceeds, gain)
    )


class CompareSalesTablesTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def write(self, name: str, text: str) -> str:
        path = Path(self.tmp.name) / name
        path.write_text(text, encoding="utf-8-sig")
        return str(path)

    def test_equal_tables_exit_0(self):
        a = self.write("a.csv", HEAD + row("807,30636868", "-82,51331284"))
        b = self.write("b.csv", HEAD + row("807,30636868", "-82,51331284"))
        self.assertEqual(mod.main([a, b]), 0)

    def test_revalued_trade_is_found_with_its_difference(self):
        a = self.write("a.csv", HEAD + row("807,30636868", "-82,51331284"))
        b = self.write("b.csv", HEAD + row("869,54027996", "-20,27940156"))
        found = mod.compare(mod.load(a), mod.load(b), 0.005)
        self.assertEqual(len(found), 1)
        self.assertAlmostEqual(found[0][0], 62.23391128, places=6)
        self.assertEqual(found[0][1], ("AAA", "30.06.2025", "Wallet 2", "Trade"))
        self.assertEqual(mod.main([a, b]), 1)

    def test_difference_below_the_limit_passes(self):
        a = self.write("a.csv", HEAD + row("807,30", "-82,5100"))
        b = self.write("b.csv", HEAD + row("807,30", "-82,5140"))
        self.assertEqual(mod.main([a, b]), 0)
        self.assertEqual(mod.main([a, b, "--limit", "0.001"]), 1)

    def test_group_only_in_one_table_is_found(self):
        a = self.write("a.csv", HEAD + row("807,30", "-82,51"))
        b = self.write("b.csv", HEAD + row("807,30", "-82,51") + row("0,00", "0,00", coin="BBB"))
        found = mod.compare(mod.load(a), mod.load(b), 0.005)
        self.assertEqual([item[1][0] for item in found], ["BBB"])

    def test_thousands_points_are_read(self):
        a = self.write("a.csv", HEAD + row("2.787,83251012", "1.898,01282860", amount="75.000,00000000"))
        rows = mod.load(a)
        self.assertAlmostEqual(rows[0]["amount"], 75000.0)
        self.assertAlmostEqual(rows[0]["proceeds"], 2787.83251012)

    def test_number_with_a_decimal_point_is_refused(self):
        a = self.write("a.csv", HEAD + row("807.30", "-82.51", amount="1019.31"))
        b = self.write("b.csv", HEAD + row("807,30", "-82,51"))
        self.assertEqual(mod.main([a, b]), 2)

    def test_file_of_another_kind_is_refused(self):
        a = self.write("a.csv", '"Type","Buy"\n"Trade","1"\n')
        b = self.write("b.csv", HEAD + row("1,00", "1,00"))
        self.assertEqual(mod.main([a, b]), 2)

    def test_short_line_is_refused(self):
        a = self.write("a.csv", HEAD + '"1,0","AAA","13.06.2025"\n')
        b = self.write("b.csv", HEAD + row("1,00", "1,00"))
        self.assertEqual(mod.main([a, b]), 2)

    def test_missing_file_is_refused(self):
        b = self.write("b.csv", HEAD + row("1,00", "1,00"))
        self.assertEqual(mod.main([str(Path(self.tmp.name) / "none.csv"), b]), 2)

    def test_other_report_currency_is_read(self):
        head = HEAD.replace("in EUR", "in CHF")
        a = self.write("a.csv", head + row("807,30", "-82,51"))
        self.assertEqual(len(mod.load(a)), 1)


if __name__ == "__main__":
    unittest.main()
