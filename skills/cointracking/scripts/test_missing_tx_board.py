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


def drow(cid, date, typ, amount, pair='', bucket='transfer-pair', wallet='ETH Wallet A', cur='TKA', tid='',
         action='Pair legs', evidence='synthetic evidence', eur='10.00'):
    return dict(zip(DECISION_FIELDS, [
        str(cid), date, typ, amount, cur, eur, wallet, '', '', tid, bucket,
        action, evidence, 'high', str(pair), 'open']))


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
        self.assertIn('no&nbsp;tx', tx_link(drow(1, '', 'Deposit', '1', tid=f'{ADDRESS}-TKA-{"x" * 30}-D')))

    def test_text_fields_are_escaped(self):
        page = Board([drow(1, '09.05.2024 08:00:00', 'Deposit', '1', cur='<b>X')]).page()
        self.assertNotIn('<b>X', page)
        self.assertIn('&lt;b&gt;X', page)
        page = Board([drow(1, '09.05.2024 08:00:00', 'Deposit', '1', bucket='spam', wallet='<i>W',
                           evidence='<u>E', action='<s>A')]).page()
        for raw in ('<i>W', '<u>E', '<s>A'):
            self.assertNotIn(raw, page)

    def test_pol_and_solana_links(self):
        tid = f'{ADDRESS}-TKA-{HASH}-D'
        self.assertIn(f'https://polygonscan.com/tx/{HASH}', tx_link(drow(1, '', 'Deposit', '1', wallet='POL Wallet A', tid=tid)))
        sig = '5' * 88
        self.assertIn(f'https://solscan.io/tx/{sig}',
                      tx_link(drow(1, '', 'Deposit', '1', wallet='SOL Wallet A', tid=f'{ADDRESS}-TKA-{sig}-D')))

    def test_solana_link_keeps_the_signature_case(self):
        sig = 'aB' * 44  # base58 is case-sensitive
        link = tx_link(drow(1, '', 'Deposit', '1', wallet='SOL Wallet A', tid=f"{'Gk' * 22}-SOL-{sig}-D"))
        self.assertIn(f'https://solscan.io/tx/{sig}', link)
        self.assertIn('no&nbsp;tx', tx_link(drow(1, '', 'Deposit', '1', wallet='ETH Wallet A',
                                                 tid=f"{'Gk' * 22}-SOL-{sig}-D")))

    def test_bracket_wallet_label_gets_its_explorer_link(self):
        # A Börse label of the form "Wallet [base]": the chain is in the brackets.
        tid = f'{ADDRESS}-TKA-{HASH}-D'
        self.assertIn(f'https://basescan.org/tx/{HASH}',
                      tx_link(drow(1, '', 'Deposit', '1', wallet='Wallet [base]', tid=tid)))


class ContentTests(unittest.TestCase):
    def test_pair_row_shows_ids_actions_and_both_evidence(self):
        rows = [drow(11, '09.05.2024 08:00:00', 'Withdrawal', '3', pair=12, action='edit into a Trade',
                     evidence='out evidence', bucket='swap-and-bridge'),
                drow(12, '09.05.2024 08:05:00', 'Deposit', '3', pair=11, action='keep this deposit',
                     evidence='in evidence', bucket='swap-and-bridge')]
        table = section(Board(rows).page(), 'swap-and-bridge')
        for text in ('CT 11', 'CT 12', 'edit into a Trade', 'keep this deposit', 'out evidence', 'in evidence'):
            self.assertIn(text, table)

    def test_every_bucket_is_rendered(self):
        buckets = ('spam', 'de-minimis', 'sibling-inherit', 'bridge-research', 'research-light-check',
                   'research-full-evidence', 'research-hyperliquid', 'nft-purchase', 'lp-remove')
        rows = [drow(20 + n, '09.05.2024 08:00:00', 'Deposit', '1', bucket=b, action=f'act-{b}')
                for n, b in enumerate(buckets)]
        page = Board(rows).page()
        for b in buckets:
            self.assertIn(f'act-{b}', section(page, b))

    def test_pair_needs_both_links(self):
        rows = [drow(31, '09.05.2024 08:00:00', 'Withdrawal', '3', pair=32),
                drow(32, '09.05.2024 08:05:00', 'Deposit', '3')]
        table = section(Board(rows).page(), 'transfer-pair')
        self.assertEqual(len(re.findall(r'#\d+</td>', table)), 2)

    def test_unknown_value_is_shown_as_unpriced(self):
        page = Board([drow(41, '09.05.2024 08:00:00', 'Deposit', '1', bucket='spam', eur='')]).page()
        self.assertIn('unpriced', page)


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
