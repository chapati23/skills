#!/usr/bin/env python3
"""Tests for missing_tx_classify.py. All fixtures are synthetic."""

from __future__ import annotations

import contextlib
import csv
import io
import json
import os
import tempfile
import unittest
from pathlib import Path

import missing_tx_classify as mtc

MISSING_FIELDS = ['CT ID', 'Datum', 'Type', 'Amount', 'Fee', 'Cur.', 'Wert in EUR', 'Börse',
                  'Trade Gruppe', 'Kommentar', 'Trade ID', 'Treffer']
OVERRIDE_FIELDS = ['CT ID', 'Bucket', 'Proposed action', 'Evidence', 'Confidence', 'Paired with CT ID']
ADDRESS = '0x' + 'ab' * 20
HASH_1 = '0x' + 'cd' * 32
HASH_2 = '0x' + 'ce' * 32


def row(cid, date, typ, amount, cur, eur, wallet, fee='', group='', comment='', tid='', treffer=''):
    return {'CT ID': str(cid), 'Datum': date, 'Type': typ, 'Amount': amount, 'Fee': fee,
            'Cur.': cur, 'Wert in EUR': eur, 'Börse': wallet, 'Trade Gruppe': group,
            'Kommentar': comment, 'Trade ID': tid, 'Treffer': treffer}


def ledger_row(tradeid, typ, exchange, buy=(None, None), sell=(None, None), buy_val=None, sell_val=None):
    return {'tradeid': tradeid, 'type': typ, 'exchange': exchange,
            'buy_amount': buy[0], 'buy_cur': buy[1], 'buy_value_in_fiat': buy_val,
            'sell_amount': sell[0], 'sell_cur': sell[1], 'sell_value_in_fiat': sell_val}


# Fee-difference pair: 2.5 out, 2.4937 in, no fee recorded; residual 0.0063 (0.2526 %).
FEE_PAIR = [
    row(101, '14.03.2024 09:17:00', 'Withdrawal', '2.5', 'TKA', '812.40', 'ETH Wallet A'),
    row(102, '14.03.2024 09:41:00', 'Deposit', '2.4937', 'TKA', '810.35', 'AETH Wallet B'),
]


def run(rows, ledger=(), overrides=None, applied=None, de_minimis=None):
    """Run the classifier in a temporary work directory; return the decision rows in file order."""
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        missing = work / 'missing.csv'
        with open(missing, 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.DictWriter(f, fieldnames=MISSING_FIELDS, delimiter=';')
            w.writeheader()
            w.writerows(rows)
        (work / 'ledger.json').write_text(json.dumps({'trades': list(ledger)}), encoding='utf-8')
        if overrides is not None:
            with open(work / 'overrides.csv', 'w', encoding='utf-8', newline='') as f:
                w = csv.writer(f, delimiter=';')
                w.writerow(OVERRIDE_FIELDS)
                w.writerows(overrides)
        if applied is not None:
            (work / 'applied.txt').write_text(applied, encoding='utf-8')
        kwargs = {} if de_minimis is None else {'de_minimis_eur': de_minimis}
        with contextlib.redirect_stdout(io.StringIO()):
            out = mtc.classify_files(str(missing), str(work / 'ledger.json'), str(work), **kwargs)
        with open(out, encoding='utf-8') as f:
            return list(csv.DictReader(f, delimiter=';'))


def by_id(rows):
    return {r['CT ID']: r for r in rows}


class PairTests(unittest.TestCase):
    def test_fee_difference_pair(self):
        d = by_id(run(FEE_PAIR))
        self.assertEqual(d['101']['Bucket'], 'transfer-pair')
        self.assertEqual(d['101']['Confidence'], 'high')
        self.assertEqual(d['101']['Paired with CT ID'], '102')
        self.assertEqual(d['102']['Paired with CT ID'], '101')
        self.assertIn('residual 0.2526%', d['101']['Evidence'])

    def test_exact_match_after_fee(self):
        # 3.0 out with a 0.0042 fee; 2.9958 in.
        d = by_id(run([
            row(111, '03.11.2023 16:08:00', 'Withdrawal', '3.0', 'TKA', '95.10', 'ETH Wallet A', fee='0.0042'),
            row(112, '04.11.2023 01:52:00', 'Deposit', '2.9958', 'TKA', '94.97', 'OP Wallet C'),
        ]))
        self.assertEqual(d['111']['Bucket'], 'transfer-pair')
        self.assertIn('identical to 8 dp after fee', d['111']['Evidence'])

    def test_ticker_variant_pair(self):
        # 150 out, 149.85 in: residual 0.15 (0.1001 %).
        d = by_id(run([
            row(201, '02.07.2024 18:05:00', 'Withdrawal', '150', 'TKB', '75.00', 'FTM Wallet A'),
            row(202, '02.07.2024 18:20:00', 'Deposit', '149.85', 'TKB2', '74.90', 'SONIC Wallet A'),
        ]))
        self.assertEqual(d['201']['Bucket'], 'ticker-variant-pair')
        self.assertIn('TKB vs TKB2', d['201']['Proposed action'])
        self.assertEqual(d['202']['Paired with CT ID'], '201')

    def test_wrapped_token_counts_as_underlying(self):
        d = by_id(run([
            row(211, '19.01.2024 05:33:00', 'Withdrawal', '0.8', 'WETH', '1820.00', 'ETH Wallet A'),
            row(212, '19.01.2024 05:47:00', 'Deposit', '0.7991', 'ETH', '1818.10', 'BASE Wallet A'),
        ]))
        self.assertEqual(d['211']['Bucket'], 'ticker-variant-pair')

    def test_intent_swap_same_wallet(self):
        d = by_id(run([
            row(601, '27.04.2024 10:00:00', 'Withdrawal', '1.2', 'TKG', '2400.00', 'ETH Wallet A'),
            row(602, '27.04.2024 10:06:00', 'Deposit', '2390', 'TKH', '2388.00', 'ETH Wallet A'),
        ]))
        self.assertEqual(d['601']['Bucket'], 'intent-swap')
        self.assertIn('sell TKG / buy TKH', d['601']['Proposed action'])

    def test_swap_and_bridge_candidate(self):
        d = by_id(run([
            row(401, '21.09.2024 07:02:00', 'Withdrawal', '0.35', 'TKD', '910.00', 'ETH Wallet A'),
            row(402, '21.09.2024 07:11:00', 'Deposit', '905.5', 'TKE', '903.20', 'BASE Wallet A'),
        ]))
        self.assertEqual(d['401']['Bucket'], 'swap-and-bridge')
        self.assertEqual(d['402']['Paired with CT ID'], '401')
        self.assertIn('references/transfer-patterns.md', d['401']['Proposed action'])

    def test_swap_and_bridge_needs_value_parity(self):
        d = by_id(run([
            row(411, '21.09.2024 07:02:00', 'Withdrawal', '0.35', 'TKD', '910.00', 'ETH Wallet A'),
            row(412, '21.09.2024 07:11:00', 'Deposit', '500', 'TKE', '640.00', 'BASE Wallet A'),
        ]))
        self.assertNotEqual(d['411']['Bucket'], 'swap-and-bridge')


class DuplicateTests(unittest.TestCase):
    def test_duplicate_import_same_wallet(self):
        tid = f'{ADDRESS}-TKC-{HASH_1}-D'
        ledger = [ledger_row(f'job_{HASH_1}_1', 'Deposit', 'BASE Wallet A', buy=(40.0, 'TKC'))]
        d = by_id(run([row(301, '08.08.2024 12:30:00', 'Deposit', '40', 'TKC', '120.00', 'BASE Wallet A', tid=tid)],
                      ledger))
        self.assertEqual(d['301']['Bucket'], 'duplicate-import')
        self.assertEqual(d['301']['Confidence'], 'high')

    def test_same_hash_on_other_wallet_is_a_transfer(self):
        tid = f'{ADDRESS}-TKC-{HASH_2}-D'
        ledger = [ledger_row(f'{HASH_2}-D', 'Deposit', 'ETH Wallet B', buy=(40.0, 'TKC'))]
        rows = [row(311, '08.08.2024 12:30:00', 'Deposit', '40', 'TKC', '120.00', 'BASE Wallet A', tid=tid)]
        d = by_id(run(rows, ledger))
        self.assertEqual(d['311']['Bucket'], 'transfer-pair')
        self.assertEqual(d['311']['Paired with CT ID'], '')


class SpamAndValueTests(unittest.TestCase):
    SPAM = [row(n, f'{day}.06.2024 0{day % 7}:15:00', 'Deposit', '777', 'JNKA', '0', 'ETH Wallet A')
            for n, day in ((701, 11), (702, 15), (703, 23))]

    def test_spam_pattern_without_disposal(self):
        d = by_id(run(self.SPAM))
        self.assertEqual({r['Bucket'] for r in d.values()}, {'spam'})
        self.assertEqual(d['701']['Confidence'], 'high')

    def test_spam_pattern_with_later_disposal_is_kept(self):
        ledger = [ledger_row('trade-1', 'Trade', 'ETH Wallet A', buy=(0.01, 'ETH'), sell=(777.0, 'JNKA'))]
        d = by_id(run(self.SPAM, ledger))
        self.assertEqual({r['Bucket'] for r in d.values()}, {'de-minimis'})
        self.assertIn('do NOT delete', d['701']['Proposed action'])

    def test_native_dust_is_not_spam(self):
        rows = [row(n, '05.02.2024 09:00:00', 'Deposit', '0.001', 'ETH', '0', 'ETH Wallet A') for n in (711, 712, 713)]
        self.assertNotIn('spam', {r['Bucket'] for r in run(rows)})

    def test_de_minimis_threshold_flag(self):
        rows = [row(501, '30.10.2024 20:44:00', 'Deposit', '12', 'TKF', '3.00', 'ETH Wallet A')]
        default = by_id(run(rows))['501']
        self.assertEqual(default['Bucket'], 'de-minimis')
        self.assertIn('< 5;', default['Evidence'])
        lower = by_id(run(rows, de_minimis=2))['501']
        self.assertEqual(lower['Bucket'], 'research-light-check')
        higher = by_id(run([row(502, '30.10.2024 20:44:00', 'Withdrawal', '9', 'TKF', '6.00', 'ETH Wallet A')],
                           de_minimis=7.5))['502']
        self.assertEqual(higher['Bucket'], 'de-minimis')
        self.assertIn('< 7.5;', higher['Evidence'])

    def test_full_evidence_tier_and_hyperliquid(self):
        d = by_id(run([
            row(801, '12.12.2024 13:13:00', 'Deposit', '5', 'TKJ', '64.00', 'ETH Wallet A'),
            row(802, '12.12.2024 13:13:00', 'Withdrawal', '0.4', 'TKK', '2000.00', 'HYPE Wallet A'),
        ]))
        self.assertEqual(d['801']['Bucket'], 'research-full-evidence')
        self.assertEqual(d['802']['Bucket'], 'research-hyperliquid')

    def test_bucket_order(self):
        rows = FEE_PAIR + self.SPAM + [row(501, '30.10.2024 20:44:00', 'Deposit', '12', 'TKF', '3.00', 'ETH Wallet A')]
        buckets = [r['Bucket'] for r in run(rows)]
        ranks = [mtc.BUCKET_ORDER.index(b) for b in buckets]
        self.assertEqual(ranks, sorted(ranks))
        self.assertEqual(buckets[0], 'transfer-pair')


class WorkdirFileTests(unittest.TestCase):
    def test_applied_txt_sets_status(self):
        overrides = [['202', 'ticker-variant-pair', '', 'checked', 'high', '201']]
        rows = FEE_PAIR + [
            row(201, '02.07.2024 18:05:00', 'Withdrawal', '150', 'TKB', '75.00', 'FTM Wallet A'),
            row(202, '02.07.2024 18:20:00', 'Deposit', '149.85', 'TKB2', '74.90', 'SONIC Wallet A'),
        ]
        d = by_id(run(rows, overrides=overrides, applied='# rows done in CoinTracking\n101\n\n102  # its pair\n'))
        self.assertEqual(d['101']['Status'], 'applied')
        self.assertEqual(d['102']['Status'], 'applied')
        self.assertEqual(d['202']['Status'], 'adjudicated')
        self.assertEqual(d['201']['Status'], 'open')

    def test_no_applied_txt_means_open(self):
        self.assertEqual({r['Status'] for r in run(FEE_PAIR)}, {'open'})

    def test_bad_applied_entry_fails(self):
        with self.assertRaises(SystemExit) as ctx:
            run(FEE_PAIR, applied='101\nnot-an-id\n')
        self.assertIn('line 2', str(ctx.exception))

    def test_override_can_unpair(self):
        overrides = [['101', 'research-full-evidence', '', 'explorer shows two transfers', 'low', ''],
                     ['102', 'research-full-evidence', '', 'explorer shows two transfers', 'low', '']]
        d = by_id(run(FEE_PAIR, overrides=overrides))
        for cid in ('101', '102'):
            self.assertEqual(d[cid]['Paired with CT ID'], '')
            self.assertEqual(d[cid]['Bucket'], 'research-full-evidence')
            self.assertEqual(d[cid]['Status'], 'adjudicated')
        # An empty override field keeps the mechanical value.
        self.assertIn('timestamps/exchanges', d['101']['Proposed action'])

    def test_one_sided_unpair_still_passes_guard(self):
        d = by_id(run(FEE_PAIR, overrides=[['101', 'transfer-pair', '', '', '', '']]))
        self.assertEqual(d['101']['Paired with CT ID'], '')
        self.assertEqual(d['102']['Paired with CT ID'], '101')

    def test_bad_override_fails_guard(self):
        with self.assertRaises(SystemExit):
            run(FEE_PAIR, overrides=[['101', 'no-such-bucket', '', '', 'high', '']])


class CommandLineTests(unittest.TestCase):
    def test_main_writes_only_into_workdir(self):
        with tempfile.TemporaryDirectory() as tmp:
            src = Path(tmp) / 'in'
            work = Path(tmp) / 'work'
            src.mkdir()
            work.mkdir()
            with open(src / 'missing.csv', 'w', encoding='utf-8-sig', newline='') as f:
                w = csv.DictWriter(f, fieldnames=MISSING_FIELDS, delimiter=';')
                w.writeheader()
                w.writerows(FEE_PAIR)
            (src / 'ledger.json').write_text('{"trades": []}', encoding='utf-8')
            before = set(os.listdir(os.path.dirname(os.path.abspath(mtc.__file__))))
            with contextlib.redirect_stdout(io.StringIO()):
                code = mtc.main(['--missing', str(src / 'missing.csv'), '--ledger', str(src / 'ledger.json'),
                                 '--workdir', str(work), '--de-minimis-eur', '5'])
            self.assertEqual(code, 0)
            self.assertEqual(os.listdir(work), ['decision.csv'])
            after = set(os.listdir(os.path.dirname(os.path.abspath(mtc.__file__))))
            self.assertEqual(before, after)

    def test_missing_workdir_is_an_error(self):
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            mtc.main(['--missing', 'm.csv', '--ledger', 'l.json', '--workdir', '/nonexistent/work'])


if __name__ == '__main__':
    unittest.main()
