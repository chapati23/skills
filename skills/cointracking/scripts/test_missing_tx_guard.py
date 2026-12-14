#!/usr/bin/env python3
"""Tests for missing_tx_guard.py. All fixtures are synthetic."""

from __future__ import annotations

import contextlib
import csv
import io
import tempfile
import unittest
from pathlib import Path

from missing_tx_guard import (DECISION_FIELDS, OVERRIDE_FIELDS, main, validate_decision,
                              validate_file, validate_overrides)


def decision_row(cid, bucket='transfer-pair', conf='high', pair='', status='open', amount='1.5'):
    return [str(cid), '09.05.2024 08:00:00', 'Deposit', amount, 'TKA', '12.34', 'ETH Wallet A', '', '',
            '', bucket, 'Pair legs', 'synthetic evidence', conf, pair, status]


def write_csv(tmp, name, header, rows):
    path = Path(tmp) / name
    with open(path, 'w', encoding='utf-8', newline='') as f:
        w = csv.writer(f, delimiter=';')
        w.writerow(header)
        w.writerows(rows)
    return str(path)


class DecisionTests(unittest.TestCase):
    def check(self, rows, header=DECISION_FIELDS):
        with tempfile.TemporaryDirectory() as tmp:
            return validate_decision(write_csv(tmp, 'decision.csv', header, rows))

    def assert_fails(self, rows, text, header=DECISION_FIELDS):
        with self.assertRaises(SystemExit) as ctx:
            self.check(rows, header)
        self.assertIn(text, str(ctx.exception))

    def test_valid_file_passes(self):
        rows = [decision_row(1, pair='2'), decision_row(2, pair='1'), decision_row(3, 'spam', 'medium')]
        self.assertEqual(self.check(rows), 3)

    def test_bad_bucket_enum(self):
        self.assert_fails([decision_row(1, bucket='maybe-transfer')], "unknown bucket 'maybe-transfer'")

    def test_bad_status_enum(self):
        self.assert_fails([decision_row(1, status='done')], "Status 'done'")

    def test_shifted_column(self):
        # An unquoted ";" inside the evidence pushes every later column one to the right.
        shifted = decision_row(1)
        shifted[12:13] = ['part one', ' part two']
        self.assert_fails([shifted], '17 fields, expected 16')

    def test_text_in_confidence_column(self):
        self.assert_fails([decision_row(1, conf='synthetic evidence')], 'column shift?')

    def test_non_reciprocal_pair(self):
        rows = [decision_row(1, pair='2'), decision_row(2, pair='3'), decision_row(3, pair='2')]
        self.assert_fails(rows, 'pair not reciprocal: 1 → 2 but 2 → 3')

    def test_pair_target_missing(self):
        self.assert_fails([decision_row(1, pair='9')], 'pairs with 9, which is not in the file')

    def test_one_sided_pair_is_allowed(self):
        self.assertEqual(self.check([decision_row(1, pair='2'), decision_row(2)]), 2)

    def test_duplicate_id_and_bad_numbers(self):
        self.assert_fails([decision_row(1), decision_row(1)], 'duplicate CT ID 1')
        self.assert_fails([decision_row(1, amount='n/a')], 'non-numeric Amount/EUR')

    def test_header_mismatch(self):
        self.assert_fails([decision_row(1)], 'header mismatch', header=DECISION_FIELDS[:-1])


class OverrideTests(unittest.TestCase):
    def check(self, rows, header=OVERRIDE_FIELDS):
        with tempfile.TemporaryDirectory() as tmp:
            return validate_overrides(write_csv(tmp, 'overrides.csv', header, rows))

    def test_valid_and_missing_file(self):
        self.assertEqual(self.check([['7', 'spam', '', '', '', '']]), 1)
        self.assertEqual(validate_overrides('/nonexistent/overrides.csv'), 0)

    def test_errors(self):
        for rows, text in (
            ([['x7', 'spam', '', '', '', '']], 'is not numeric'),
            ([['7', 'unknown', '', '', '', '']], "unknown bucket 'unknown'"),
            ([['7', 'spam', '', 'a', 'b', 'high', '']], '7 fields, expected 6'),
            ([['7', 'spam', '', '', 'very', '']], 'column shift?'),
        ):
            with self.subTest(text=text), self.assertRaises(SystemExit) as ctx:
                self.check(rows)
            self.assertIn(text, str(ctx.exception))


class CommandLineTests(unittest.TestCase):
    def test_detects_kind_and_reports(self):
        with tempfile.TemporaryDirectory() as tmp:
            dec = write_csv(tmp, 'decision.csv', DECISION_FIELDS, [decision_row(1)])
            ovr = write_csv(tmp, 'overrides.csv', OVERRIDE_FIELDS, [['1', 'spam', '', '', '', '']])
            self.assertEqual(validate_file(dec), ('decision', 1))
            self.assertEqual(validate_file(ovr), ('overrides', 1))
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                self.assertEqual(main([dec, ovr]), 0)
            self.assertIn('(decision) 1 rows', out.getvalue())
            self.assertIn('(overrides) 1 rows', out.getvalue())

    def test_missing_file_fails(self):
        with self.assertRaises(SystemExit) as ctx:
            main(['/nonexistent/decision.csv'])
        self.assertIn('does not exist', str(ctx.exception))


if __name__ == '__main__':
    unittest.main()
