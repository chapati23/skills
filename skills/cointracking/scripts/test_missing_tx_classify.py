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

MISSING_FIELDS = ['CT ID', 'Datum', 'Type', 'Amount', 'Fee', 'Fee Cur.', 'Cur.', 'Wert in EUR', 'Börse',
                  'Trade Gruppe', 'Kommentar', 'Trade ID', 'Treffer']
OVERRIDE_FIELDS = ['CT ID', 'Bucket', 'Proposed action', 'Evidence', 'Confidence', 'Paired with CT ID']
ADDRESS = '0x' + 'ab' * 20
HASH_1 = '0x' + 'cd' * 32
HASH_2 = '0x' + 'ce' * 32


def row(cid, date, typ, amount, cur, eur, wallet, fee='', group='', comment='', tid='', treffer='', fee_cur=''):
    return {'CT ID': str(cid), 'Datum': date, 'Type': typ, 'Amount': amount, 'Fee': fee, 'Fee Cur.': fee_cur,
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


def run(rows, ledger=(), overrides=None, applied=None, de_minimis=None, stdout=None, fields=MISSING_FIELDS):
    """Run the classifier in a temporary work directory; return the decision rows in file order."""
    with tempfile.TemporaryDirectory() as tmp:
        work = Path(tmp)
        missing = work / 'missing.csv'
        with open(missing, 'w', encoding='utf-8-sig', newline='') as f:
            w = csv.DictWriter(f, fieldnames=fields, delimiter=';', extrasaction='ignore')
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
        with contextlib.redirect_stdout(stdout if stdout is not None else io.StringIO()):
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
            row(201, '02.07.2024 18:05:00', 'Withdrawal', '150', 'TKB', '75.00', 'ETH Wallet A'),
            row(202, '02.07.2024 18:20:00', 'Deposit', '149.85', 'TKB2', '74.90', 'LINEA Wallet A'),
        ]))
        self.assertEqual(d['201']['Bucket'], 'ticker-variant-pair')
        self.assertIn('TKB vs TKB2', d['201']['Proposed action'])
        self.assertEqual(d['202']['Paired with CT ID'], '201')
        # D7.7: a digit-suffix variant may be another coin: check the contract, medium at most.
        self.assertIn('verify the contract address first', d['201']['Proposed action'].lower())
        self.assertEqual(d['201']['Confidence'], 'medium')

    def test_wrapped_token_counts_as_underlying(self):
        d = by_id(run([
            row(211, '23.10.2023 05:33:00', 'Withdrawal', '0.8', 'WETH', '1820.00', 'ETH Wallet A'),
            row(212, '23.10.2023 05:47:00', 'Deposit', '0.7991', 'ETH', '1818.10', 'BASE Wallet A'),
        ]))
        self.assertEqual(d['211']['Bucket'], 'ticker-variant-pair')
        # D7.7: Pattern A needs both steps, the ticker alignment and the unwrap.
        self.assertIn('Swap (steuerfrei)', d['211']['Proposed action'])
        self.assertIn('align', d['211']['Proposed action'].lower())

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
        # D1: the Trade replaces the withdrawal; the bridge-out follows one second later.
        self.assertIn('into a Trade', d['401']['Proposed action'])
        self.assertIn('one second', d['401']['Proposed action'])
        self.assertIn('bridge-out', d['401']['Proposed action'])
        self.assertIn('keep', d['402']['Proposed action'].lower())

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
        # Corrected (D7.1): the counterpart of a missing deposit is a WITHDRAWAL on the other wallet.
        tid = f'{ADDRESS}-TKC-{HASH_2}-D'
        ledger = [ledger_row(f'{HASH_2}-W', 'Withdrawal', 'ETH Wallet B', sell=(40.0, 'TKC'))]
        rows = [row(311, '08.08.2024 12:30:00', 'Deposit', '40', 'TKC', '120.00', 'BASE Wallet A', tid=tid)]
        d = by_id(run(rows, ledger))
        self.assertEqual(d['311']['Bucket'], 'transfer-pair')
        self.assertEqual(d['311']['Confidence'], 'high')
        self.assertEqual(d['311']['Paired with CT ID'], '')

    def test_same_direction_on_other_wallet_goes_to_research(self):
        tid = f'{ADDRESS}-TKC-{HASH_2}-D'
        ledger = [ledger_row(f'{HASH_2}-D', 'Deposit', 'ETH Wallet B', buy=(40.0, 'TKC'))]
        rows = [row(312, '08.08.2024 12:30:00', 'Deposit', '40', 'TKC', '120.00', 'BASE Wallet A', tid=tid)]
        d = by_id(run(rows, ledger))['312']
        self.assertTrue(d['Bucket'].startswith('research-'), d['Bucket'])
        self.assertIn('same direction', d['Evidence'])

    def test_same_wallet_trade_with_same_hash_is_not_a_duplicate(self):
        tid = f'{ADDRESS}-TKC-{HASH_2}-W'
        ledger = [ledger_row(f'{HASH_2}-T', 'Trade', 'BASE Wallet A', buy=(0.05, 'ETH'), sell=(40.0, 'TKC'))]
        rows = [row(313, '08.08.2024 12:30:00', 'Withdrawal', '40', 'TKC', '120.00', 'BASE Wallet A', tid=tid)]
        d = by_id(run(rows, ledger))['313']
        self.assertNotEqual(d['Bucket'], 'duplicate-import')
        self.assertIn('Trade', d['Evidence'])

    def test_both_copies_on_the_missing_list_are_never_both_deleted(self):
        # R1: each copy names the other; delete exactly one.
        tid_a, tid_b = f'{ADDRESS}-TKC-{HASH_1}-D', f'job_{HASH_1}_2'
        ledger = [ledger_row(tid_a, 'Deposit', 'BASE Wallet A', buy=(40.0, 'TKC')),
                  ledger_row(tid_b, 'Deposit', 'BASE Wallet A', buy=(40.0, 'TKC'))]
        rows = [row(321, '08.08.2024 12:30:00', 'Deposit', '40', 'TKC', '120.00', 'BASE Wallet A', tid=tid_a),
                row(322, '08.08.2024 12:30:00', 'Deposit', '40', 'TKC', '120.00', 'BASE Wallet A', tid=tid_b)]
        d = by_id(run(rows, ledger))
        for cid, other in (('321', '322'), ('322', '321')):
            self.assertEqual(d[cid]['Bucket'], 'duplicate-import')
            self.assertEqual(d[cid]['Confidence'], 'medium')
            self.assertIn('exactly one of 321, 322', d[cid]['Proposed action'])
            self.assertIn(other, d[cid]['Evidence'])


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
            row(201, '02.07.2024 18:05:00', 'Withdrawal', '150', 'TKB', '75.00', 'ETH Wallet A'),
            row(202, '02.07.2024 18:20:00', 'Deposit', '149.85', 'TKB2', '74.90', 'LINEA Wallet A'),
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
        # An empty action keeps the mechanical value only while the pair stays the mechanical one.
        self.assertNotIn('Pair legs', d['101']['Proposed action'])
        self.assertIn('give the row its own action', d['101']['Proposed action'])

    def test_one_sided_unpair_clears_the_back_link(self):
        # Corrected (D7.8): the old test asserted that 102 kept its stale link to 101.
        d = by_id(run(FEE_PAIR, overrides=[['101', 'transfer-pair', '', '', '', '']]))
        self.assertEqual(d['101']['Paired with CT ID'], '')
        self.assertEqual(d['102']['Paired with CT ID'], '')
        self.assertTrue(d['102']['Bucket'].startswith('research-'))

    def test_override_partner_leaves_the_matching(self):
        # R3: 401 is paired with 403 by override; 402, its exact mechanical match, stays unpaired.
        rows = [row(401, '15.05.2024 10:00:00', 'Withdrawal', '100', 'TKA', '300.00', 'ETH Wallet A'),
                row(402, '15.05.2024 10:20:00', 'Deposit', '100', 'TKA', '300.00', 'OP Wallet B'),
                row(403, '15.05.2024 10:25:00', 'Deposit', '99.8', 'TKA', '299.40', 'BASE Wallet C')]
        d = by_id(run(rows, overrides=[['401', 'transfer-pair', '', 'explorer shows 403', 'high', '403']]))
        self.assertEqual((d['401']['Paired with CT ID'], d['403']['Paired with CT ID']), ('403', '401'))
        self.assertEqual(d['403']['Bucket'], 'transfer-pair')
        self.assertEqual(d['403']['Status'], 'open')  # only a row with its own override is adjudicated
        self.assertEqual(d['402']['Paired with CT ID'], '')
        self.assertNotEqual(d['402']['Bucket'], 'transfer-pair')

    def test_override_for_unknown_row_is_listed(self):
        out = io.StringIO()
        run(FEE_PAIR, overrides=[['999', 'spam', '', '', '', '']], stdout=out)
        self.assertIn('match no row', out.getvalue())
        self.assertIn('999', out.getvalue())

    def test_duplicate_override_id_fails(self):
        with self.assertRaises(SystemExit) as ctx:
            run(FEE_PAIR, overrides=[['101', 'spam', '', '', '', ''], ['101', 'de-minimis', '', '', '', '']])
        self.assertIn('duplicate CT ID 101', str(ctx.exception))

    def test_failed_guard_keeps_the_old_decision_file(self):
        # R7: write to a temporary file, validate, then replace.
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            with open(work / 'missing.csv', 'w', encoding='utf-8-sig', newline='') as f:
                w = csv.DictWriter(f, fieldnames=MISSING_FIELDS, delimiter=';')
                w.writeheader()
                w.writerows(FEE_PAIR)
            (work / 'ledger.json').write_text('{"trades": []}', encoding='utf-8')
            with open(work / 'overrides.csv', 'w', encoding='utf-8', newline='') as f:
                csv.writer(f, delimiter=';').writerows([OVERRIDE_FIELDS, ['101', 'transfer-pair', '', '', '', '999']])
            (work / 'decision.csv').write_text('previous valid file\n', encoding='utf-8')
            with contextlib.redirect_stdout(io.StringIO()), self.assertRaises(SystemExit):
                mtc.classify_files(str(work / 'missing.csv'), str(work / 'ledger.json'), str(work))
            self.assertEqual((work / 'decision.csv').read_text(encoding='utf-8'), 'previous valid file\n')
            self.assertEqual(sorted(os.listdir(work)), ['decision.csv', 'ledger.json', 'missing.csv', 'overrides.csv'])

    def test_bad_override_fails_guard(self):
        with self.assertRaises(SystemExit):
            run(FEE_PAIR, overrides=[['101', 'no-such-bucket', '', '', 'high', '']])


class MatchingSafetyTests(unittest.TestCase):
    def test_same_wallet_in_and_out_is_not_a_transfer(self):
        # D7.2: a same-wallet in-and-out is a pass-through or a round trip.
        for amount in ('250', '251'):
            with self.subTest(amount=amount):
                d = by_id(run([row(901, '06.06.2024 08:00:00', 'Deposit', '250', 'USDX', '230.00', 'ETH Wallet A'),
                               row(902, '06.06.2024 10:00:00', 'Withdrawal', amount, 'USDX', '231.00', 'ETH Wallet A')]))
                for cid in ('901', '902'):
                    self.assertTrue(d[cid]['Bucket'].startswith('research-'), d[cid]['Bucket'])
                    self.assertIn('same wallet', d[cid]['Evidence'])

    def test_treffer_pair_needs_alias_and_small_residual(self):
        cases = (('1', 'AAA', '900', 'BBB'), ('100', 'TKA', '90', 'TKA'))
        for w_amt, w_cur, d_amt, d_cur in cases:
            with self.subTest(w_cur=w_cur, d_cur=d_cur):
                d = by_id(run([
                    row(911, '17.08.2024 09:00:00', 'Withdrawal', w_amt, w_cur, '40.00', 'ETH Wallet A', treffer='G1'),
                    row(912, '21.08.2024 09:00:00', 'Deposit', d_amt, d_cur, '41.00', 'OP Wallet B', treffer='G1')]))
                self.assertNotEqual(d['911']['Bucket'], 'transfer-pair')

    def test_treffer_pair_outside_the_window(self):
        # Coverage: 100 out, 99.7 in, 3 days later (outside the -24 h/+48 h window): residual 0.3009 %.
        d = by_id(run([
            row(917, '26.11.2023 14:20:00', 'Withdrawal', '100', 'TKA', '40.00', 'ETH Wallet A', treffer='G7'),
            row(918, '29.11.2023 14:20:00', 'Deposit', '99.7', 'TKA', '39.90', 'OP Wallet B', treffer='G7')]))
        self.assertEqual(d['917']['Bucket'], 'transfer-pair')
        self.assertEqual(d['917']['Confidence'], 'high')
        self.assertEqual(d['918']['Paired with CT ID'], '917')

    def test_ambiguous_candidates_are_not_picked_by_row_order(self):
        # D7.3: two equal deposits on two wallets; also a lowest-residual tie for the near check.
        out_row = row(921, '12.09.2024 07:00:00', 'Withdrawal', '100', 'USDX', '92.00', 'ETH Wallet A')
        for amount in ('100', '99.5'):
            dep_b = row(922, '12.09.2024 07:10:00', 'Deposit', amount, 'USDX', '92.00', 'OP Wallet B')
            dep_c = row(923, '12.09.2024 07:12:00', 'Deposit', amount, 'USDX', '92.00', 'BASE Wallet C')
            for order in ([out_row, dep_b, dep_c], [out_row, dep_c, dep_b]):
                with self.subTest(amount=amount, first=order[1]['CT ID']):
                    d = by_id(run(order))
                    self.assertNotEqual(d['921']['Confidence'], 'high')
                    self.assertEqual(d['921']['Paired with CT ID'], '')
                    self.assertIn('922', d['921']['Evidence'])
                    self.assertIn('923', d['921']['Evidence'])

    def test_fee_in_another_currency_is_not_subtracted(self):
        # D7.4: a 1 ETH fee does not explain a 1 USDX gap.
        d = by_id(run([row(931, '17.03.2024 11:00:00', 'Withdrawal', '10', 'USDX', '9.20', 'ETH Wallet A',
                           fee='1', fee_cur='ETH'),
                       row(932, '17.03.2024 11:05:00', 'Deposit', '9', 'USDX', '8.28', 'OP Wallet B')]))
        self.assertNotEqual(d['931']['Bucket'], 'transfer-pair')

    def test_negative_fee_counts_as_its_absolute_value(self):
        # 10 out, fee -0.5 in the same asset, 9.5 in: exact after the fee.
        d = by_id(run([row(933, '17.03.2024 11:00:00', 'Withdrawal', '10', 'USDX', '9.20', 'ETH Wallet A', fee='-0.5'),
                       row(934, '17.03.2024 11:05:00', 'Deposit', '9.5', 'USDX', '8.74', 'OP Wallet B')]))
        self.assertEqual(d['933']['Bucket'], 'transfer-pair')
        self.assertIn('after fee', d['933']['Evidence'])


class UnknownValueAndSpamTests(unittest.TestCase):
    def test_unpriced_row_is_not_de_minimis(self):
        d = by_id(run([row(941, '09.04.2024 15:00:00', 'Deposit', '5000', 'TKV', '', 'ETH Wallet A')]))['941']
        self.assertEqual(d['Bucket'], 'research-full-evidence')
        self.assertEqual(d['EUR at date'], '')
        self.assertIn('unknown', d['Evidence'])

    def test_swap_and_bridge_needs_known_values(self):
        d = by_id(run([row(942, '21.09.2024 07:02:00', 'Withdrawal', '3', 'TKW', '9000.00', 'ETH Wallet A'),
                       row(943, '21.09.2024 07:07:00', 'Deposit', '5', 'TKX', '', 'BASE Wallet A')]))
        self.assertNotEqual(d['942']['Bucket'], 'swap-and-bridge')

    def test_repeated_valuable_or_unpriced_deposits_are_not_spam(self):
        # D7.6: fixed recurring payouts that are still held must not be proposed for deletion.
        for eur in ('1000.00', ''):
            rows = [row(n, f'{day}.05.2024 10:00:00', 'Deposit', '1000', 'TKR', eur, 'ETH Wallet A')
                    for n, day in ((951, 10), (952, 17), (953, 24))]
            with self.subTest(eur=eur):
                d = by_id(run(rows))
                self.assertNotIn('spam', {r['Bucket'] for r in d.values()})
                self.assertIn('repeated', d['951']['Evidence'])

    def test_unpriced_nft_is_not_spam(self):
        d = by_id(run([row(961, '02.03.2024 18:00:00', 'Withdrawal', '0.5', 'ETH', '1500.00', 'ETH Wallet A'),
                       row(962, '02.03.2024 18:00:00', 'Deposit', '1', 'N-XMPL7', '', 'ETH Wallet A')]))
        self.assertNotEqual(d['962']['Bucket'], 'spam')
        self.assertTrue(d['962']['Bucket'].startswith('research-'))

    def test_native_coin_dust_on_any_chain_of_that_coin_is_not_spam(self):
        for wallet, cur in (('AETH Wallet A', 'ETH'), ('POL Wallet A', 'MATIC')):
            rows = [row(n, '05.02.2024 09:00:00', 'Deposit', '0.001', cur, '0', wallet) for n in (971, 972, 973)]
            with self.subTest(wallet=wallet):
                self.assertNotIn('spam', {r['Bucket'] for r in run(rows)})

    def test_variant_disposal_blocks_deletes(self):
        # R2: the token was sold under its digit-suffix variant.
        ledger = [ledger_row('trade-9', 'Trade', 'ETH Wallet A', buy=(0.01, 'ETH'), sell=(50.0, 'TKQ2'))]
        spam = [row(n, '11.06.2024 03:15:00', 'Deposit', '777', 'TKQ', '0', 'ETH Wallet A') for n in (981, 982, 983)]
        dust = [row(984, '30.10.2024 20:44:00', 'Deposit', '12', 'TKU', '1.00', 'ETH Wallet A')]
        ledger.append(ledger_row('trade-10', 'Trade', 'ETH Wallet A', buy=(0.01, 'ETH'), sell=(12.0, 'TKU3')))
        d = by_id(run(spam + dust, ledger))
        for cid in ('981', '984'):
            self.assertTrue(d[cid]['Bucket'].startswith('research-'), d[cid]['Bucket'])
            self.assertIn('possible ticker variant', d[cid]['Proposed action'])

    def test_any_outgoing_type_counts_as_disposal(self):
        # R8: a donation of the token is a disposal; only a plain withdrawal is not.
        ledger = [ledger_row('gift-1', 'Donation', 'ETH Wallet A', sell=(777.0, 'JNKA')),
                  ledger_row('dep-1', 'Deposit', 'ETH Wallet A', buy=(1.0, 'ETH'))]
        self.assertNotIn('spam', {r['Bucket'] for r in run(SpamAndValueTests.SPAM, ledger)})

    def test_ledger_without_known_types_fails_closed(self):
        ledger = [ledger_row('x-1', 'Kauf', 'ETH Wallet A', buy=(1.0, 'ETH'), sell=(777.0, 'JNKA'))]
        with self.assertRaises(SystemExit) as ctx:
            run(SpamAndValueTests.SPAM, ledger)
        self.assertIn('Kauf', str(ctx.exception))

    def test_swap_history_is_not_inherited(self):
        # R10: a two-sided swap type is not an income-like type for a one-sided deposit.
        ledger = [ledger_row(f'swap-{n}', 'Swap (non taxable)', 'ETH Wallet A', buy=(5.0, 'TKS'), sell=(5.0, 'TKS0'))
                  for n in range(3)]
        d = by_id(run([row(985, '14.08.2024 12:00:00', 'Deposit', '5', 'TKS', '10.00', 'ETH Wallet A')], ledger))
        self.assertNotEqual(d['985']['Bucket'], 'sibling-inherit')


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
