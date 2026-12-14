#!/usr/bin/env python3
"""Tests for missing_tx_common.py: helpers, the loader and the decision.csv output.
All fixtures are synthetic."""

from __future__ import annotations

import unittest

from missing_tx_common import (alias_sym, chain_of, fee_applies, native_coins, neutral, parse_number,
                               tx_key, variant_action)
from test_missing_tx_classify import FEE_PAIR, MISSING_FIELDS, by_id, row, run


class HelperTests(unittest.TestCase):
    def test_parse_number(self):
        self.assertEqual(parse_number('-0.25', 'Amount', 'row 2'), -0.25)
        self.assertEqual(parse_number('1e-8', 'Amount', 'row 2'), 1e-8)
        self.assertIsNone(parse_number('  ', 'Wert in EUR', 'row 2'))
        for bad in ('1,5', '1,234.5', '1.234.567', "1'000", '1 000', 'n/a'):
            with self.subTest(bad=bad), self.assertRaises(SystemExit) as ctx:
                parse_number(bad, 'Amount', 'row 7 (CT ID 5)')
            self.assertIn('row 7 (CT ID 5)', str(ctx.exception))

    def test_fee_applies(self):
        self.assertTrue(fee_applies('', 'USDX'))
        self.assertTrue(fee_applies(None, 'USDX'))
        self.assertTrue(fee_applies('usdx', 'USDX'))
        self.assertTrue(fee_applies('ETH', 'WETH'))
        self.assertFalse(fee_applies('ETH', 'USDX'))
        self.assertFalse(fee_applies('TKA', 'TKA2'))  # a digit variant is not a wrap alias

    def test_chain_and_native_coins(self):
        self.assertEqual(chain_of(''), '')
        self.assertEqual(chain_of('  '), '')
        self.assertEqual(chain_of('AETH Wallet A'), 'AETH')
        self.assertEqual(chain_of('Wallet [base]'), 'BASE')
        self.assertEqual(native_coins('AETH'), {'ETH'})
        self.assertEqual(native_coins('POL'), {'MATIC', 'POL'})
        self.assertEqual(native_coins('XYZ'), {'XYZ'})
        self.assertEqual(native_coins(''), set())

    def test_tx_key(self):
        evm, sol_addr, sig = '0x' + 'Cd' * 32, 'Gk' * 22, 'aB' * 44  # synthetic values
        self.assertEqual(tx_key(f"{'0x' + 'ab' * 20}-TKA-{evm}-D"), evm.lower())
        self.assertEqual(tx_key(evm), evm.lower())
        self.assertEqual(tx_key(f'{sol_addr}-SOL-{sig}-D'), sig)  # base58: case kept
        self.assertNotEqual(tx_key(f'{sol_addr}-SOL-{sig.upper()}-W'), sig)
        for bad in (None, '', 'dep-1', f'{sol_addr}-SOL-{sig}', f'{sol_addr}-SOL-{"aB" * 30}-D'):
            self.assertIsNone(tx_key(bad))

    def test_alias_and_neutral(self):
        self.assertEqual(alias_sym('WETH'), 'ETH')
        self.assertEqual(alias_sym('XMPL2'), 'XMPL')
        self.assertEqual(alias_sym('N-XMPL7'), 'N-XMPL7')
        for text in ('=1+1', '+A', '-A', '@A', '\tA', '\rA'):
            self.assertEqual(neutral(text), "'" + text)
        self.assertEqual(neutral('A=1'), 'A=1')
        self.assertEqual(neutral(''), '')

    def test_variant_action(self):
        act, digit = variant_action({'Cur.': 'XMPL'}, {'Cur.': 'XMPL2'})
        self.assertTrue(digit)
        self.assertIn('Verify the contract address first', act)
        act, digit = variant_action({'Cur.': 'WETH'}, {'Cur.': 'ETH'})
        self.assertFalse(digit)
        self.assertIn('Swap (steuerfrei)', act)
        act, cap = variant_action({'Cur.': 'xmpl'}, {'Cur.': 'XMPL'})  # case only: no digit, no wrap
        self.assertTrue(cap)
        self.assertIn('Verify the contract address first', act)
        self.assertIn('tickers match', act)


class LoaderAndOutputTests(unittest.TestCase):
    def test_missing_columns_are_named(self):
        fields = [f for f in MISSING_FIELDS if f != 'CT ID']
        with self.assertRaises(SystemExit) as ctx:
            run(FEE_PAIR, fields=fields)
        self.assertIn("'CT ID'", str(ctx.exception))
        self.assertIn('expected', str(ctx.exception).lower())

    def test_blank_exchange_does_not_stop_the_run(self):
        d = by_id(run([row(991, '07.07.2024 07:07:00', 'Deposit', '3', 'TKA', '70.00', '')]))
        self.assertTrue(d['991']['Bucket'].startswith('research-'))

    def test_decimal_comma_is_rejected_with_a_message(self):
        for amount in ('1,5', '1,234.5'):
            bad = [row(992, '07.07.2024 07:07:00', 'Deposit', amount, 'TKA', '70.00', 'ETH Wallet A')]
            with self.subTest(amount=amount), self.assertRaises(SystemExit) as ctx:
                run(bad)
            self.assertIn('992', str(ctx.exception))
            self.assertIn('number format', str(ctx.exception))

    def test_formula_text_is_neutralised(self):
        # D7.10: free text from imports must not run as a formula in a spreadsheet.
        d = by_id(run([row(993, '07.07.2024 07:07:00', 'Withdrawal', '-5', '=HYPERLINK("x")', '70.00', '+ETH Wallet A',
                           group='@grp', comment='=1+1')]))['993']
        self.assertEqual(d['Cur'], "'=HYPERLINK(\"x\")")
        self.assertEqual(d['Börse'], "'+ETH Wallet A")
        self.assertEqual(d['Trade Gruppe'], "'@grp")
        self.assertEqual(d['Kommentar'], "'=1+1")
        self.assertEqual(d['Amount'], '-5')

    def test_rows_sort_by_parsed_date(self):
        # R4: 20.02 comes before 05.03 although '05' sorts first as text.
        rows = [row(994, '05.03.2024 10:00:00', 'Deposit', '1', 'TKZ', '80.00', 'ETH Wallet A'),
                row(995, '20.02.2024 10:00:00', 'Deposit', '1', 'TKZ', '80.00', 'ETH Wallet A')]
        self.assertEqual([r['CT ID'] for r in run(rows)], ['995', '994'])


if __name__ == '__main__':
    unittest.main()
