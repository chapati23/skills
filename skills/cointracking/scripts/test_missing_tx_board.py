#!/usr/bin/env python3
"""Tests for missing_tx_board.py. All fixtures are synthetic."""

from __future__ import annotations

import contextlib
import csv
import io
import re
import tempfile
import unittest
from pathlib import Path

from missing_tx_board import Board, fmt_amt, load_rows, main, tx_link
from missing_tx_guard import DECISION_FIELDS

ADDRESS = '0x' + 'ab' * 20
HASH = '0x' + 'cd' * 32


def drow(cid, date, typ, amount, pair='', bucket='transfer-pair', wallet='ETH Wallet A', cur='TKA', tid=''):
    return dict(zip(DECISION_FIELDS, [
        str(cid), date, typ, amount, cur, '10.00', wallet, '', '', tid, bucket,
        'Pair legs', 'synthetic evidence', 'high', str(pair), 'open']))


def write_decision(tmp, rows):
    path = Path(tmp) / 'decision.csv'
    with open(path, 'w', encoding='utf-8', newline='') as f:
        w = csv.DictWriter(f, fieldnames=DECISION_FIELDS, delimiter=';')
        w.writeheader()
        w.writerows(rows)
    return str(path)


def section(page, bucket):
    return page.split(f'<h2 id="{bucket}">', 1)[1].split('</table>', 1)[0]


class AmountTests(unittest.TestCase):
    def test_keeps_precision_and_trims_trailing_zeros(self):
        self.assertEqual(fmt_amt('0.123441'), '0.123441')
        self.assertEqual(fmt_amt('0.123449'), '0.123449')
        self.assertEqual(fmt_amt('1.50000000'), '1.5')
        self.assertEqual(fmt_amt('-0.00000001'), '0.00000001')
        self.assertEqual(fmt_amt('1234567.123456789'), '1,234,567.123456789')
        self.assertEqual(fmt_amt('100'), '100')
        self.assertEqual(fmt_amt('2.000'), '2')
        self.assertEqual(fmt_amt('0'), '0')

    def test_close_legs_stay_distinct_on_the_board(self):
        rows = [drow(1, '09.05.2024 08:00:00', 'Withdrawal', '0.123449', pair=2),
                drow(2, '09.05.2024 08:30:00', 'Deposit', '0.123441', pair=1)]
        page = Board(rows).page()
        self.assertIn('0.123449 TKA', page)
        self.assertIn('0.123441 TKA', page)


class SortTests(unittest.TestCase):
    def test_sort_key_equals_displayed_date(self):
        # Pair 1: the deposit precedes its withdrawal (allowed by the classifier's window).
        rows = [drow(1, '10.05.2024 08:00:00', 'Withdrawal', '3', pair=2),
                drow(2, '09.05.2024 22:00:00', 'Deposit', '3', pair=1),
                drow(3, '09.05.2024 23:30:00', 'Withdrawal', '4', pair=4),
                drow(4, '10.05.2024 00:10:00', 'Deposit', '4', pair=3),
                drow(5, '08.05.2024 17:45:00', 'Deposit', '5')]
        table = section(Board(rows).page(), 'transfer-pair')
        dates = re.findall(r'<td class="mono">(\d\d\.\d\d\.\d{4})</td>', table)
        self.assertEqual(dates, ['08.05.2024', '09.05.2024', '10.05.2024'])
        self.assertEqual(re.findall(r'#(\d+)</td>', table), ['1', '2', '3'])

    def test_duplicate_table_sorted_by_date(self):
        rows = [drow(7, '02.01.2025 10:00:00', 'Deposit', '1', bucket='duplicate-import'),
                drow(8, '28.12.2024 10:00:00', 'Deposit', '1', bucket='duplicate-import')]
        table = section(Board(rows).page(), 'duplicate-import')
        self.assertEqual(re.findall(r'<td class="mono">(\d\d\.\d\d\.\d{4})</td>', table),
                         ['28.12.2024', '02.01.2025'])


class LinkTests(unittest.TestCase):
    def test_explorer_links(self):
        tid = f'{ADDRESS}-TKA-{HASH}-D'
        self.assertIn(f'https://etherscan.io/tx/{HASH}', tx_link(drow(1, '', 'Deposit', '1', tid=tid)))
        self.assertIn(f'https://app.hyperliquid.xyz/explorer/tx/{HASH}',
                      tx_link(drow(1, '', 'Deposit', '1', wallet='HYPE Wallet A', tid=tid)))
        self.assertIn('no&nbsp;tx', tx_link(drow(1, '', 'Deposit', '1', wallet='XYZ Wallet A', tid=tid)))
        self.assertIn('no&nbsp;tx', tx_link(drow(1, '', 'Deposit', '1')))

    def test_text_fields_are_escaped(self):
        page = Board([drow(1, '09.05.2024 08:00:00', 'Deposit', '1', cur='<b>X')]).page()
        self.assertNotIn('<b>X', page)
        self.assertIn('&lt;b&gt;X', page)


class CommandLineTests(unittest.TestCase):
    def test_main_writes_board(self):
        with tempfile.TemporaryDirectory() as tmp:
            dec = write_decision(tmp, [drow(1, '09.05.2024 08:00:00', 'Deposit', '1')])
            out = Path(tmp) / 'board.html'
            with contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(main(['--decision', dec, '--out', str(out)]), 0)
            self.assertTrue(out.read_text(encoding='utf-8').startswith('<!doctype html>'))
            self.assertEqual(len(load_rows(dec)), 1)

    def test_invalid_decision_is_refused(self):
        with tempfile.TemporaryDirectory() as tmp:
            bad = drow(1, '09.05.2024 08:00:00', 'Deposit', '1', bucket='unknown')
            dec = write_decision(tmp, [bad])
            with self.assertRaises(SystemExit):
                main(['--decision', dec, '--out', str(Path(tmp) / 'board.html')])
            self.assertFalse((Path(tmp) / 'board.html').exists())


if __name__ == '__main__':
    unittest.main()
