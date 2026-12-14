#!/usr/bin/env python3
"""More tests for missing_tx_classify.py: checks that the main test file does not pin down,
the formula guard on every free-text column, and the run messages. All fixtures are synthetic."""

from __future__ import annotations

import csv
import io
import tempfile
import unittest
from pathlib import Path

from missing_tx_board import Board, load_rows
from missing_tx_guard import DECISION_FIELDS
from test_missing_tx_classify import ADDRESS, HASH_1, by_id, ledger_row, row, run

HASH_3 = '0x' + 'cf' * 32


class CheckTests(unittest.TestCase):
    def test_treffer_pair_with_other_alias_and_small_residual_is_not_paired(self):
        # 100 TKA out, 99.7 TKM in: residual 0.3 (0.3009 %), under 2 %, but the alias tickers differ.
        d = by_id(run([
            row(1011, '19.08.2024 14:20:00', 'Withdrawal', '100', 'TKA', '40.00', 'ETH Wallet A', treffer='G3'),
            row(1012, '22.08.2024 14:20:00', 'Deposit', '99.7', 'TKM', '39.90', 'OP Wallet B', treffer='G3')]))
        self.assertNotEqual(d['1011']['Bucket'], 'transfer-pair')
        self.assertIn('not paired (ticker or residual differs)', d['1011']['Evidence'])

    def test_same_hash_trade_on_other_wallet_is_not_a_counterpart(self):
        # The Trade's sell side matches the missing deposit, but a Trade is not a withdrawal.
        tid = f'{ADDRESS}-TKC-{HASH_3}-D'
        ledger = [ledger_row(f'{HASH_3}-T', 'Trade', 'ETH Wallet B', buy=(0.03, 'ETH'), sell=(40.0, 'TKC'))]
        rows = [row(1021, '13.10.2024 06:45:00', 'Deposit', '40', 'TKC', '120.00', 'BASE Wallet A', tid=tid)]
        d = by_id(run(rows, ledger))['1021']
        self.assertNotEqual(d['Bucket'], 'transfer-pair')

    def test_sibling_history_that_does_not_dominate_is_a_note(self):
        # One Staking row among five typed entries: under 2 rows, so no inheritance.
        ledger = [ledger_row('stk-1', 'Staking', 'ETH Wallet A', buy=(2.0, 'TKN'))]
        ledger += [ledger_row(f'dep-{n}', 'Deposit', 'ETH Wallet B', buy=(3.0, 'TKN')) for n in range(4)]
        d = by_id(run([row(1031, '27.01.2025 19:05:00', 'Deposit', '2', 'TKN', '20.00', 'ETH Wallet A')],
                      ledger))['1031']
        self.assertNotEqual(d['Bucket'], 'sibling-inherit')
        self.assertIn('classified elsewhere', d['Evidence'])

    def test_bridge_out_without_counterpart_goes_to_bridge_research(self):
        d = by_id(run([row(1041, '08.04.2025 22:10:00', 'Withdrawal', '12', 'TKB', '30.00', 'ETH Wallet A',
                           group='Bridge')]))['1041']
        self.assertEqual(d['Bucket'], 'bridge-research')
        self.assertEqual(d['Confidence'], 'low')

    def test_suspect_price_feed_is_flagged(self):
        # Ledger median 1.25 EUR per TKP (25 EUR for 20 TKP); the row implies 37 EUR per TKP.
        ledger = [ledger_row('buy-1', 'Trade', 'ETH Wallet A', buy=(20.0, 'TKP'), sell=(0.01, 'ETH'), buy_val=25.0)]
        rows = [row(1051, '16.02.2025 05:30:00', 'Deposit', '1', 'TKP', '37.00', 'ETH Wallet A'),
                row(1052, '16.02.2025 05:30:00', 'Deposit', '3', 'TKY', '4200.00', 'ETH Wallet A')]
        d = by_id(run(rows, ledger))
        self.assertIn('SUSPECT PRICE FEED: implied', d['1051']['Evidence'])
        self.assertIn('SUSPECT PRICE FEED: no ledger price history', d['1052']['Evidence'])

    def test_de_minimis_withdrawal_action(self):
        d = by_id(run([row(1061, '03.12.2024 11:25:00', 'Withdrawal', '9', 'TKF', '2.40', 'ETH Wallet A')]))['1061']
        self.assertEqual(d['Bucket'], 'de-minimis')
        self.assertEqual(d['Proposed action'], 'Sonstige Gebühr or leave; value immaterial')

    def test_case_only_ticker_difference_needs_a_contract_check(self):
        # 50 tkl out, 49.9 TKL in: residual 0.1 (0.2004 %), under the 0.3 % high bound.
        d = by_id(run([
            row(1071, '24.06.2025 16:40:00', 'Withdrawal', '50', 'tkl', '20.00', 'ETH Wallet A'),
            row(1072, '24.06.2025 16:55:00', 'Deposit', '49.9', 'TKL', '19.96', 'OP Wallet B')]))
        self.assertEqual(d['1071']['Bucket'], 'ticker-variant-pair')
        self.assertIn('verify the contract address first', d['1071']['Proposed action'].lower())
        self.assertIn('tickers match', d['1071']['Proposed action'])
        self.assertEqual(d['1071']['Confidence'], 'medium')


class FormulaGuardTests(unittest.TestCase):
    def test_every_free_text_column_is_neutralised(self):
        # A deposit that inherits a classification: its evidence starts with the raw ticker.
        ledger = [ledger_row(f'stk-{n}', 'Staking', 'ETH Wallet A', buy=(1.0, '-TKS')) for n in range(3)]
        rows = [row(1081, '09.09.2025 08:35:00', 'Deposit', '-1', '-TKS', '6.50', 'ETH Wallet A', tid='@tid-1'),
                row(1082, '09.09.2025 08:35:00', 'Deposit', '2', 'TKT', '6.50', 'ETH Wallet A')]
        overrides = [['1082', 'research-light-check', '=act()', '+evidence', 'low', 'partner in the book']]
        d = by_id(run(rows, ledger, overrides=overrides))
        self.assertEqual(d['1081']['Bucket'], 'sibling-inherit')
        self.assertTrue(d['1081']['Evidence'].startswith("'-TKS classified elsewhere"), d['1081']['Evidence'])
        self.assertEqual(d['1081']['Cur'], "'-TKS")
        self.assertEqual(d['1081']['Trade ID'], "'@tid-1")
        self.assertEqual(d['1081']['Amount'], '-1')
        self.assertEqual(d['1082']['Proposed action'], "'=act()")
        self.assertEqual(d['1082']['Evidence'], "'+evidence")
        self.assertEqual(d['1082']['Paired with CT ID'], 'partner in the book')

    def test_legitimate_values_get_no_apostrophe_and_the_board_reads_them(self):
        tid = f'{ADDRESS}-TKA-{HASH_1}-W'
        rows = [row(1091, '14.03.2024 09:17:00', 'Withdrawal', '2.5', 'TKA', '812.40', 'ETH Wallet A', tid=tid),
                row(1092, '14.03.2024 09:41:00', 'Deposit', '2.4937', 'TKA', '810.35', 'AETH Wallet B')]
        d = run(rows)
        for r in d:
            for key in ('Cur', 'Börse', 'Trade ID', 'Proposed action', 'Evidence'):
                self.assertFalse(r[key].startswith("'"), (key, r[key]))
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / 'decision.csv'
            with open(path, 'w', encoding='utf-8', newline='') as f:
                w = csv.DictWriter(f, fieldnames=DECISION_FIELDS, delimiter=';')
                w.writeheader()
                w.writerows(d)
            page = Board(load_rows(str(path))).page()
        self.assertIn(f'https://etherscan.io/tx/{HASH_1}', page)
        self.assertNotIn("'Pair legs", page)
        self.assertIn('Pair legs', page)


class MessageTests(unittest.TestCase):
    def test_no_overrides_file_prints_no_override_count(self):
        out = io.StringIO()
        run([row(1101, '29.07.2025 21:50:00', 'Deposit', '1', 'TKA', '80.00', 'ETH Wallet A')], stdout=out)
        self.assertNotIn('applied 0 overrides', out.getvalue())

    def test_unknown_ledger_types_message_names_the_expected_types(self):
        ledger = [ledger_row('x-1', 'Kauf', 'ETH Wallet A', buy=(1.0, 'ETH'))]
        with self.assertRaises(SystemExit) as ctx:
            run([row(1111, '29.07.2025 21:50:00', 'Deposit', '1', 'TKA', '80.00', 'ETH Wallet A')], ledger)
        msg = str(ctx.exception)
        self.assertNotIn('English type names such as', msg)
        self.assertIn("'Trade', 'Deposit', 'Withdrawal'", msg)
        self.assertIn("'Einzahlung', 'Auszahlung'", msg)


if __name__ == '__main__':
    unittest.main()
