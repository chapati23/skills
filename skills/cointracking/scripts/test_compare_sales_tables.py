#!/usr/bin/env python3
"""Tests for compare_sales_tables.py."""

from __future__ import annotations

import contextlib
import io
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path

import compare_sales_tables as mod

HEAD = (
    '"Anzahl","Währung","Erwerbsdatum","Verkaufsdatum","Short/Long","Kauf /Eingang\xa0bei",'
    '"Verkauf /Ausgang\xa0bei","Typ","Kostenbasis in EUR","Erlös in EUR","Gewinn/Verlust in EUR"\n'
)
LIMIT = Decimal("0.005")


def row(
    proceeds: str,
    gain: str,
    coin: str = "AAA",
    amount: str = "1.019,31242318",
    term: str = "Short",
    account: str = "Wallet 2",
) -> str:
    return (
        '"%s","%s","13.06.2025","30.06.2025","%s","Wallet 1","%s","Trade",'
        '"889,81968152","%s","%s"\n' % (amount, coin, term, account, proceeds, gain)
    )


def run(*argv: str) -> int:
    with contextlib.redirect_stdout(io.StringIO()), contextlib.redirect_stderr(io.StringIO()):
        try:
            return mod.main(list(argv))
        except SystemExit as err:  # argparse reports a usage error with exit 2
            return int(err.code)


class CompareSalesTablesTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def write(self, name: str, text: str) -> str:
        path = Path(self.tmp.name) / name
        path.write_text(text, encoding="utf-8-sig")
        return str(path)

    def found(self, a: str, b: str) -> list[tuple]:
        return mod.compare(mod.load(a)[0], mod.load(b)[0], LIMIT)

    def test_equal_tables_exit_0(self):
        a = self.write("a.csv", HEAD + row("807,30636868", "-82,51331284"))
        b = self.write("b.csv", HEAD + row("807,30636868", "-82,51331284"))
        self.assertEqual(run(a, b), 0)

    def test_revalued_trade_is_found_with_its_difference(self):
        a = self.write("a.csv", HEAD + row("807,30636868", "-82,51331284"))
        b = self.write("b.csv", HEAD + row("869,54027996", "-20,27940156"))
        found = self.found(a, b)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0][0], Decimal("62.23391128"))
        self.assertEqual(found[0][1], ("AAA", "30.06.2025", "Wallet 2", "Trade", "Short"))
        self.assertEqual(run(a, b), 1)

    def test_difference_below_the_limit_passes(self):
        a = self.write("a.csv", HEAD + row("807,30", "-82,5100"))
        b = self.write("b.csv", HEAD + row("807,30", "-82,5140"))
        self.assertEqual(run(a, b), 0)
        self.assertEqual(run(a, b, "--limit", "0.001"), 1)

    def test_a_negative_limit_is_refused(self):
        a = self.write("a.csv", HEAD + row("807,30", "-82,51"))
        self.assertEqual(run(a, a, "--limit", "-1"), 2)
        self.assertEqual(run(a, a, "--limit", "nan"), 2)

    def test_group_only_in_one_table_is_found(self):
        a = self.write("a.csv", HEAD + row("807,30", "-82,51"))
        b = self.write("b.csv", HEAD + row("807,30", "-82,51") + row("0,00", "0,00", coin="BBB"))
        self.assertEqual([item[1][0] for item in self.found(a, b)], ["BBB"])

    def test_change_of_the_holding_period_is_found(self):
        a = self.write("a.csv", HEAD + row("807,30", "-82,51", term="Short"))
        b = self.write("b.csv", HEAD + row("807,30", "-82,51", term="Long"))
        self.assertEqual(sorted(item[1][4] for item in self.found(a, b)), ["Long", "Short"])
        self.assertEqual(run(a, b), 1)

    def test_change_of_the_sale_account_is_found(self):
        a = self.write("a.csv", HEAD + row("807,30", "-82,51", account="Wallet 2"))
        b = self.write("b.csv", HEAD + row("807,30", "-82,51", account="Wallet 3"))
        self.assertEqual(run(a, b), 1)

    def test_change_of_the_sale_date_is_found(self):
        a = self.write("a.csv", HEAD + row("807,30", "-82,51"))
        b = self.write("b.csv", HEAD + row("807,30", "-82,51").replace('"30.06.2025"', '"01.07.2025"'))
        self.assertEqual(sorted(item[1][1] for item in self.found(a, b)), ["01.07.2025", "30.06.2025"])
        self.assertEqual(run(a, b), 1)

    def test_large_amounts_are_printed_with_every_digit(self):
        a = self.write("a.csv", HEAD + row("1,00", "1,00", amount="123.456.789.012,12345678"))
        b = self.write("b.csv", HEAD + row("1,00", "1,00", amount="123.456.789.012,12345679"))
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            self.assertEqual(mod.main([a, b]), 1)
        self.assertIn("amount 123456789012.12345678 ", out.getvalue())
        self.assertIn("amount 123456789012.12345679 ", out.getvalue())

    def test_change_of_the_type_is_found(self):
        a = self.write("a.csv", HEAD + row("807,30", "-82,51"))
        b = self.write("b.csv", HEAD + row("807,30", "-82,51").replace('"Trade"', '"Spende"'))
        self.assertEqual(sorted(item[1][3] for item in self.found(a, b)), ["Spende", "Trade"])
        self.assertEqual(run(a, b), 1)

    def test_many_differences_below_the_limit_are_found_in_the_total(self):
        old = "".join(row("1,000", "1,000", coin="C%03d" % i) for i in range(500))
        new = "".join(row("1,004", "1,004", coin="C%03d" % i) for i in range(500))
        a, b = self.write("a.csv", HEAD + old), self.write("b.csv", HEAD + new)
        self.assertEqual(self.found(a, b), [])
        shifts = mod.total_shifts(mod.totals(mod.load(a)[0]), mod.totals(mod.load(b)[0]), LIMIT)
        self.assertEqual(shifts, [("Short", Decimal("2.000"))])
        self.assertEqual(run(a, b), 1)

    def test_row_order_does_not_matter_for_large_amounts(self):
        one = row("1,00", "1,00", amount="10.190.108,17365077")
        two = row("2,00", "2,00", amount="0,00000001")
        three = row("3,00", "3,00", amount="123.456.789,12345678")
        a = self.write("a.csv", HEAD + one + two + three)
        b = self.write("b.csv", HEAD + three + two + one)
        self.assertEqual(run(a, b), 0)

    def test_amount_difference_of_one_unit_of_the_eighth_decimal_is_found(self):
        a = self.write("a.csv", HEAD + row("1,00", "1,00", amount="10.190.108,17365077"))
        b = self.write("b.csv", HEAD + row("1,00", "1,00", amount="10.190.108,17365078"))
        self.assertEqual(run(a, b), 1)

    def test_thousands_points_are_read(self):
        a = self.write("a.csv", HEAD + row("2.787,83251012", "1.898,01282860", amount="75.000,00000000"))
        rows, currency = mod.load(a)
        self.assertEqual(rows[0]["amount"], Decimal("75000"))
        self.assertEqual(rows[0]["proceeds"], Decimal("2787.83251012"))
        self.assertEqual(currency, "EUR")

    def test_cell_with_a_line_break_is_read(self):
        a = self.write("a.csv", HEAD + row("807,30", "-82,51", account="Wallet\n2"))
        self.assertEqual(len(mod.load(a)[0]), 1)

    def test_number_with_a_decimal_point_is_refused(self):
        a = self.write("a.csv", HEAD + row("807.30", "-82.51", amount="1019.31"))
        b = self.write("b.csv", HEAD + row("807,30", "-82,51"))
        self.assertEqual(run(a, b), 2)

    def test_file_of_another_kind_is_refused(self):
        a = self.write("a.csv", '"Type","Buy"\n"Trade","1"\n')
        b = self.write("b.csv", HEAD + row("1,00", "1,00"))
        self.assertEqual(run(a, b), 2)

    def test_short_line_is_refused(self):
        a = self.write("a.csv", HEAD + '"1,0","AAA","13.06.2025"\n')
        b = self.write("b.csv", HEAD + row("1,00", "1,00"))
        self.assertEqual(run(a, b), 2)

    def test_missing_file_is_refused(self):
        b = self.write("b.csv", HEAD + row("1,00", "1,00"))
        self.assertEqual(run(str(Path(self.tmp.name) / "none.csv"), b), 2)

    def test_other_report_currency_is_read(self):
        a = self.write("a.csv", HEAD.replace("in EUR", "in CHF") + row("807,30", "-82,51"))
        rows, currency = mod.load(a)
        self.assertEqual((len(rows), currency), (1, "CHF"))
        self.assertEqual(run(a, a), 0)

    def test_reports_in_two_currencies_are_refused(self):
        a = self.write("a.csv", HEAD + row("807,30", "-82,51"))
        b = self.write("b.csv", HEAD.replace("in EUR", "in CHF") + row("807,30", "-82,51"))
        self.assertEqual(run(a, b), 2)

    def test_table_that_names_two_currencies_is_refused(self):
        a = self.write("a.csv", HEAD.replace("Erlös in EUR", "Erlös in CHF") + row("807,30", "-82,51"))
        self.assertEqual(run(a, a), 2)


if __name__ == "__main__":
    unittest.main()
