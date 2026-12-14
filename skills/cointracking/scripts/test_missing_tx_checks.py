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
# Synthetic Solana values: base58 wallet addresses and an 88-character signature of one repeated group.
SOL_A, SOL_B = 'Gk' * 22, 'Hm' * 22
SOL_SIG = '3x' * 44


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


class SolanaHashTests(unittest.TestCase):
    def test_solana_counterpart_in_the_ledger_is_a_transfer_pair(self):
        # 0.01 SOL in, worth EUR 2.00 (under the de-minimis value); the ledger holds its withdrawal.
        ledger = [ledger_row(f'{SOL_B}-SOL-{SOL_SIG}-W', 'Withdrawal', 'SOL Wallet B', sell=(0.01, 'SOL'))]
        rows = [row(1081, '17.07.2025 03:25:00', 'Deposit', '0.01', 'SOL', '2.00', 'SOL Wallet A',
                    tid=f'{SOL_A}-SOL-{SOL_SIG}-D')]
        d = by_id(run(rows, ledger))['1081']
        self.assertEqual(d['Bucket'], 'transfer-pair')
        self.assertEqual(d['Confidence'], 'high')
        self.assertIn('opposite leg with the same tx hash', d['Evidence'])

    def test_solana_signatures_that_differ_in_case_do_not_match(self):
        # base58 is case-sensitive: an upper-case copy of the signature is another transaction.
        ledger = [ledger_row(f'{SOL_B}-SOL-{SOL_SIG.upper()}-W', 'Withdrawal', 'SOL Wallet B', sell=(0.01, 'SOL'))]
        rows = [row(1082, '17.07.2025 03:25:00', 'Deposit', '0.01', 'SOL', '2.00', 'SOL Wallet A',
                    tid=f'{SOL_A}-SOL-{SOL_SIG}-D')]
        self.assertNotEqual(by_id(run(rows, ledger))['1082']['Bucket'], 'transfer-pair')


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


HASH_4 = '0x' + 'c1' * 32
ALIAS_DUP = 'never delete on an alias match'
NO_SPAM = 'do not mark the ticker as spam'


class AliasIdentityTests(unittest.TestCase):
    """A delete or a plain transfer pair needs the same exact ticker; an alias-only match does not."""

    def copies(self, cur_a, cur_b):
        tids = (f'{ADDRESS}-{cur_a}-{HASH_4}-D', f'job_{HASH_4}_7')
        return by_id(run([row(1201, '07.05.2025 13:25:00', 'Deposit', '25', cur_a, '60.00', 'BASE Wallet A', tid=tids[0]),
                          row(1202, '07.05.2025 13:25:00', 'Deposit', '25', cur_b, '60.00', 'BASE Wallet A',
                              tid=tids[1])]))

    def test_copies_on_the_list_with_alias_only_tickers_go_to_research(self):
        d = self.copies('TKO', 'TKO2')
        for cid, other in (('1201', 'CT 1202 (TKO2)'), ('1202', 'CT 1201 (TKO)')):
            self.assertTrue(d[cid]['Bucket'].startswith('research-'), d[cid]['Bucket'])
            self.assertIn(ALIAS_DUP, d[cid]['Proposed action'])
            self.assertIn(other, d[cid]['Evidence'])

    def test_copies_on_the_list_with_one_ticker_are_still_duplicates(self):
        d = self.copies('tko', 'TKO')  # the ticker compare ignores letter case
        self.assertEqual({d['1201']['Bucket'], d['1202']['Bucket']}, {'duplicate-import'})
        self.assertIn('exactly one of 1201, 1202', d['1201']['Proposed action'])

    def test_same_wallet_ledger_row_with_alias_only_ticker_is_not_deleted(self):
        # 0.75 WETH received; the ledger holds 0.75 ETH on the same wallet with the same hash.
        ledger = [ledger_row(f'job_{HASH_4}_1', 'Deposit', 'BASE Wallet A', buy=(0.75, 'ETH'))]
        rows = [row(1211, '18.02.2025 22:05:00', 'Deposit', '0.75', 'WETH', '1650.00', 'BASE Wallet A',
                    tid=f'{ADDRESS}-WETH-{HASH_4}-D')]
        d = by_id(run(rows, ledger))['1211']
        self.assertTrue(d['Bucket'].startswith('research-'), d['Bucket'])
        self.assertIn(ALIAS_DUP, d['Proposed action'])

    def test_counterpart_with_alias_only_ticker_gets_the_variant_action(self):
        # WETH out on another wallet, ETH in: an unwrap, not a plain transfer pair.
        for out_cur, in_cur, step, conf in (('WETH', 'ETH', 'Swap (steuerfrei)', 'high'),
                                            ('TKC2', 'TKC', 'verify the contract address first', 'medium')):
            ledger = [ledger_row(f'{HASH_4}-W', 'Withdrawal', 'ETH Wallet B', sell=(0.75, out_cur))]
            rows = [row(1221, '18.02.2025 22:05:00', 'Deposit', '0.75', in_cur, '1650.00', 'BASE Wallet A',
                        tid=f'{ADDRESS}-{in_cur}-{HASH_4}-D')]
            with self.subTest(out_cur=out_cur):
                d = by_id(run(rows, ledger))['1221']
                self.assertEqual(d['Bucket'], 'ticker-variant-pair')
                self.assertIn(step.lower(), d['Proposed action'].lower())
                self.assertEqual(d['Confidence'], conf)
                self.assertEqual(d['Paired with CT ID'], '')

    def treffer(self, w_amt, w_cur, d_amt, d_cur, d_date='26.01.2025 10:25:00'):
        return by_id(run([row(1231, '26.01.2025 08:10:00', 'Withdrawal', w_amt, w_cur, '45.00', 'ETH Wallet A',
                              treffer='G9'),
                          row(1232, d_date, 'Deposit', d_amt, d_cur, '44.95', 'OP Wallet B', treffer='G9')]))

    def test_treffer_pair_with_a_wrap_gets_the_unwrap_step(self):
        # 1 WETH out, 0.999 ETH in: residual 0.001 (0.1001 %).
        d = self.treffer('1', 'WETH', '0.999', 'ETH')
        self.assertEqual(d['1231']['Bucket'], 'ticker-variant-pair')
        self.assertIn('Swap (steuerfrei)', d['1231']['Proposed action'])
        self.assertEqual(d['1232']['Paired with CT ID'], '1231')

    def test_treffer_pair_with_a_digit_variant_is_capped(self):
        # 200 out, 199.6 in: residual 0.4 (0.2004 %), under 0.5 %, but the ticker needs a contract check.
        d = self.treffer('200', 'TKD', '199.6', 'TKD2')
        self.assertEqual(d['1231']['Bucket'], 'ticker-variant-pair')
        self.assertIn('verify the contract address first', d['1231']['Proposed action'].lower())
        self.assertEqual(d['1231']['Confidence'], 'medium')

    def test_treffer_pair_with_one_ticker_is_still_a_transfer_pair(self):
        d = self.treffer('200', 'TKG', '199.6', 'TKG', d_date='30.01.2025 19:40:00')
        self.assertEqual(d['1231']['Bucket'], 'transfer-pair')
        self.assertEqual(d['1231']['Confidence'], 'high')
        self.assertIn('Pair legs', d['1231']['Proposed action'])


class SpamAcquisitionTests(unittest.TestCase):
    """Marking a ticker as spam deletes every row of it: never when the book acquired it otherwise."""

    def spam_rows(self, tids=('', '', '')):
        return [row(n, f'{day}.09.2025 1{day % 10}:05:00', 'Deposit', '333', 'JNKB', '0', 'ETH Wallet A', tid=tid)
                for (n, day), tid in zip(((1301, 4), (1302, 12), (1303, 27)), tids)]

    def test_other_acquisition_blocks_the_ticker_wide_spam_delete(self):
        cases = (('Trade', [ledger_row('buy-1', 'Trade', 'ETH Wallet A', buy=(500.0, 'JNKB'), sell=(2000.0, 'EUR'))]),
                 ('Deposit', [ledger_row('dep-9', 'Deposit', 'OP Wallet B', buy=(40.0, 'JNKB'), buy_val=0.05)]),
                 ('Trade', [ledger_row('buy-2', 'Trade', 'ETH Wallet A', buy=(500.0, 'JNKB2'), sell=(2000.0, 'EUR'))]))
        for typ, ledger in cases:
            with self.subTest(ledger=ledger[0]['tradeid']):
                d = by_id(run(self.spam_rows(), ledger))
                self.assertNotIn('spam', {r['Bucket'] for r in d.values()})
                self.assertIn(NO_SPAM, d['1301']['Proposed action'])
                self.assertIn(f'{typ} 1', d['1301']['Evidence'])

    def test_group_rows_in_the_ledger_are_not_other_acquisitions(self):
        # The group's own ledger rows: matched by Trade ID, else by wallet, ticker and amount.
        tids = ('jnk-1', 'jnk-2', 'jnk-3')
        for with_tid in (True, False):
            ledger = [ledger_row(t, 'Deposit', 'ETH Wallet A', buy=(333.0, 'JNKB')) for t in tids]
            with self.subTest(with_tid=with_tid):
                d = by_id(run(self.spam_rows(tids if with_tid else ('', '', '')), ledger))
                self.assertEqual({r['Bucket'] for r in d.values()}, {'spam'})
                self.assertEqual(d['1301']['Confidence'], 'high')

    def test_de_minimis_offers_no_spam_delete_with_other_acquisitions(self):
        dust = [row(1311, '21.11.2025 06:50:00', 'Deposit', '12', 'TKZ', '1.00', 'ETH Wallet A')]
        ledger = [ledger_row('buy-3', 'Trade', 'ETH Wallet A', buy=(300.0, 'TKZ'), sell=(25.0, 'EUR'))]
        d = by_id(run(dust, ledger))['1311']
        self.assertEqual(d['Bucket'], 'de-minimis')
        self.assertIn(NO_SPAM, d['Proposed action'])
        self.assertNotIn('if clearly junk', d['Proposed action'])

    def test_de_minimis_spam_option_says_it_deletes_every_row(self):
        d = by_id(run([row(1312, '21.11.2025 06:50:00', 'Deposit', '12', 'TKZ', '1.00', 'ETH Wallet A')]))['1312']
        self.assertEqual(d['Bucket'], 'de-minimis')
        self.assertIn('deletes every row of the ticker', d['Proposed action'])


class ReviewRoundThreeTests(unittest.TestCase):
    PAIR = [row(1101, '05.03.2025 08:12:00', 'Withdrawal', '0.35', 'TKD', '910.00', 'ETH Wallet A'),
            row(1102, '05.03.2025 08:21:00', 'Deposit', '905.5', 'TKE', '903.20', 'BASE Wallet A')]

    def test_override_action_is_not_copied_to_the_implicit_partner(self):
        # The override gives the withdrawal a leg-specific action; the arrival keeps its own.
        over = [['1101', 'swap-and-bridge', 'Lane 3: delete this out-leg; import the Trade and the bridge-out',
                 'explorer action summary read', 'high', '1102']]
        d = by_id(run(self.PAIR, overrides=over))
        self.assertIn('delete this out-leg', d['1101']['Proposed action'])
        self.assertEqual(d['1102']['Paired with CT ID'], '1101')
        self.assertEqual(d['1102']['Bucket'], 'swap-and-bridge')
        self.assertNotIn('delete', d['1102']['Proposed action'].lower())
        self.assertIn('keep', d['1102']['Proposed action'].lower())

    def test_partner_in_another_mechanical_bucket_points_to_the_override_row(self):
        # Mechanically these rows do not pair (values differ too much), so the partner has no
        # action of its own for the override's bucket.
        rows = [row(1111, '06.03.2025 08:12:00', 'Withdrawal', '0.35', 'TKD', '910.00', 'ETH Wallet A'),
                row(1112, '06.03.2025 08:21:00', 'Deposit', '300', 'TKE', '300.00', 'BASE Wallet A')]
        over = [['1111', 'swap-and-bridge', 'Lane 3: delete this out-leg', 'explorer read', 'medium', '1112']]
        d = by_id(run(rows, overrides=over))
        self.assertNotIn('delete', d['1112']['Proposed action'].lower())
        self.assertIn('CT 1111', d['1112']['Proposed action'])

    def test_bracket_hype_label_is_kept_out_of_the_mechanical_checks(self):
        rows = [row(1120 + n, f'0{n + 1}.04.2025 10:00:00', 'Deposit', '0.004', 'TKU', '0.00', 'Wallet A [hype]')
                for n in range(3)]
        d = by_id(run(rows))
        self.assertEqual({r['Bucket'] for r in d.values()}, {'research-hyperliquid'})


HASH_5 = '0x' + 'c5' * 32


class ReviewRoundFourTests(unittest.TestCase):
    # Two mechanical swap-and-bridge pairs, hours apart: CT 1401-1402 and CT 1403-1404.
    # EUR at date: 1240.00 out, 1228.50 in (0.93 % apart); 515.00 out, 511.80 in (0.62 % apart).
    TWO_PAIRS = [
        row(1401, '11.06.2025 07:05:00', 'Withdrawal', '0.42', 'TKD', '1240.00', 'ETH Wallet A'),
        row(1402, '11.06.2025 07:14:00', 'Deposit', '1230', 'TKE', '1228.50', 'BASE Wallet A'),
        row(1403, '11.06.2025 15:40:00', 'Withdrawal', '0.18', 'TKF', '515.00', 'OP Wallet B'),
        row(1404, '11.06.2025 15:52:00', 'Deposit', '512', 'TKG', '511.80', 'AETH Wallet B')]

    def assert_pairs_consistent(self, d):
        # Every numeric pair link points back, and no action names a CT ID that is not the row's partner.
        for cid, r in d.items():
            pair = r['Paired with CT ID']
            if pair.isdigit():
                self.assertEqual(d[pair]['Paired with CT ID'], cid)
            for other in (o for o in d if o not in (cid, pair)):
                self.assertNotIn(f'CT {other}', r['Proposed action'], (cid, r['Proposed action']))

    def test_mechanical_run_has_two_swap_and_bridge_pairs(self):
        d = by_id(run(self.TWO_PAIRS))
        self.assertEqual([d[c]['Paired with CT ID'] for c in ('1401', '1402', '1403', '1404')],
                         ['1402', '1401', '1404', '1403'])
        self.assertEqual({r['Bucket'] for r in d.values()}, {'swap-and-bridge'})
        self.assertIn('CT 1403', d['1404']['Proposed action'])

    def test_override_that_changes_the_partner_gives_it_the_partner_action(self):
        over = [['1401', 'swap-and-bridge', 'Lane 3: edit this withdrawal into a Trade', 'explorer read', 'high',
                 '1404']]
        d = by_id(run(self.TWO_PAIRS, overrides=over))
        self.assertEqual((d['1401']['Paired with CT ID'], d['1404']['Paired with CT ID']), ('1404', '1401'))
        self.assertEqual(d['1404']['Bucket'], 'swap-and-bridge')
        self.assertIn('CT 1401', d['1404']['Proposed action'])
        self.assertNotIn('1403', d['1404']['Proposed action'])
        # The rows that lost their partners leave the pairing and go to research.
        for cid, old in (('1402', '1401'), ('1403', '1404')):
            self.assertEqual(d[cid]['Paired with CT ID'], '')
            self.assertTrue(d[cid]['Bucket'].startswith('research-'), d[cid]['Bucket'])
            self.assertNotIn('1401', d[cid]['Proposed action'])
            self.assertNotIn('1404', d[cid]['Proposed action'])
            self.assertIn(f'mechanical partner CT {old}', d[cid]['Evidence'])
        self.assert_pairs_consistent(d)

    def test_override_row_with_empty_action_and_a_new_partner_drops_the_old_text(self):
        # The deposit's mechanical action names CT 1403; the override pairs it with CT 1401.
        d = by_id(run(self.TWO_PAIRS, overrides=[['1404', 'swap-and-bridge', '', 'explorer read', '', '1401']]))
        self.assertEqual(d['1401']['Paired with CT ID'], '1404')
        self.assertNotIn('1403', d['1404']['Proposed action'])
        self.assert_pairs_consistent(d)

    def test_override_with_the_mechanical_partner_keeps_its_action(self):
        over = [['1401', 'swap-and-bridge', 'Lane 3: edit this withdrawal into a Trade', 'explorer read', 'high',
                 '1402'],
                ['1403', 'swap-and-bridge', '', 'explorer read', '', '1404']]  # an empty action, the same pair
        d = by_id(run(self.TWO_PAIRS, overrides=over))
        self.assertTrue(d['1402']['Proposed action'].startswith('Keep this arrival deposit'))
        self.assertTrue(d['1403']['Proposed action'].startswith('Pattern C'), d['1403']['Proposed action'])
        self.assertIn('CT 1401', d['1402']['Proposed action'])
        self.assertEqual((d['1403']['Paired with CT ID'], d['1404']['Paired with CT ID']), ('1404', '1403'))
        self.assert_pairs_consistent(d)

    # 75 TKR leaves Wallet A. 75 TKR comes back to Wallet A 6 minutes later (a refund, same hash),
    # and 75 TKR arrives on Wallet B 25 minutes later.
    OUT = row(1411, '23.09.2025 18:30:00', 'Withdrawal', '75', 'TKR', '150.00', 'ETH Wallet A',
              tid=f'{ADDRESS}-TKR-{HASH_5}-W')
    REFUND = row(1412, '23.09.2025 18:36:00', 'Deposit', '75', 'TKR', '150.00', 'ETH Wallet A',
                 tid=f'{ADDRESS}-TKR-{HASH_5}-D')
    OTHER = row(1413, '23.09.2025 18:55:00', 'Deposit', '75', 'TKR', '150.00', 'OP Wallet B')

    def test_refund_on_the_same_wallet_competes_with_the_cross_wallet_deposit(self):
        d = by_id(run([self.OUT, self.REFUND, self.OTHER]))
        for cid in ('1411', '1412', '1413'):
            self.assertTrue(d[cid]['Bucket'].startswith('research-'), (cid, d[cid]['Bucket']))
            self.assertEqual(d[cid]['Paired with CT ID'], '')
            self.assertIn('CT 1411, 1412, 1413', d[cid]['Evidence'])
            self.assertIn('check the explorer', d[cid]['Evidence'])

    def test_deposit_with_a_same_wallet_and_a_cross_wallet_withdrawal_pairs_nothing(self):
        # 60 TKS leaves Wallet B at 09:10 and Wallet A at 09:20; 60 TKS arrives on Wallet A at 09:25.
        rows = [row(1421, '02.10.2025 09:10:00', 'Withdrawal', '60', 'TKS', '84.00', 'OP Wallet B'),
                row(1422, '02.10.2025 09:20:00', 'Withdrawal', '60', 'TKS', '84.00', 'ETH Wallet A'),
                row(1423, '02.10.2025 09:25:00', 'Deposit', '60', 'TKS', '84.00', 'ETH Wallet A')]
        d = by_id(run(rows))
        for cid in ('1421', '1422', '1423'):
            self.assertTrue(d[cid]['Bucket'].startswith('research-'), (cid, d[cid]['Bucket']))
            self.assertIn('CT 1421, 1422, 1423', d[cid]['Evidence'])

    def test_one_cross_wallet_candidate_without_a_refund_still_pairs(self):
        d = by_id(run([self.OUT, self.OTHER]))
        self.assertEqual(d['1411']['Bucket'], 'transfer-pair')
        self.assertEqual(d['1411']['Confidence'], 'high')
        self.assertEqual(d['1413']['Paired with CT ID'], '1411')

    def test_same_wallet_in_and_out_alone_still_goes_to_research(self):
        d = by_id(run([self.OUT, self.REFUND]))
        for cid in ('1411', '1412'):
            self.assertTrue(d[cid]['Bucket'].startswith('research-'), d[cid]['Bucket'])
            self.assertIn('same wallet in-and-out', d[cid]['Evidence'])


if __name__ == '__main__':
    unittest.main()
