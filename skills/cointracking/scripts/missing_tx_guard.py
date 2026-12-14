#!/usr/bin/env python3
"""Schema guard for the missing-transactions pipeline.

It catches the column-shift class of bug (an unquoted delimiter inside a
field pushes every later column left) and general data rot. It fails loudly
with line numbers, so bad data never reaches the approval board.

    python3 missing_tx_guard.py <decision.csv|overrides.csv> [...]

A path named overrides.csv that does not exist is reported as a note (the file
is optional); any other missing path is an error. Rows whose fields are all
empty are skipped. Bucket is required in every override row.

The guard tells the two kinds of file apart by their header. The other two
scripts import it: missing_tx_classify.py calls validate_overrides() before it
applies overrides and validate_decision() after it writes decision.csv;
missing_tx_board.py calls validate_decision() before it renders the board.
A failed check raises SystemExit with the list of problems (exit status 1).
"""

from __future__ import annotations

import argparse
import csv
import os
import re
from datetime import datetime

CONFIDENCE = {'high', 'medium', 'low', ''}
STATUS = {'applied', 'adjudicated', 'open'}
BUCKETS = {
    'duplicate-import', 'transfer-pair', 'ticker-variant-pair', 'intent-swap',
    'swap-and-bridge', 'nft-purchase', 'lp-remove', 'sibling-inherit', 'spam',
    'de-minimis', 'bridge-research', 'research-light-check',
    'research-full-evidence', 'research-hyperliquid',
}
OVERRIDE_FIELDS = ['CT ID', 'Bucket', 'Proposed action', 'Evidence',
                   'Confidence', 'Paired with CT ID']
DECISION_FIELDS = ['CT ID', 'Datum', 'Type', 'Amount', 'Cur', 'EUR at date',
                   'Börse', 'Trade Gruppe', 'Kommentar', 'Trade ID', 'Bucket',
                   'Proposed action', 'Evidence', 'Confidence',
                   'Paired with CT ID', 'Status']
DATE_FORMAT = '%d.%m.%Y %H:%M:%S'


def _fail(problems, path):
    lines = '\n  '.join(problems[:12])
    more = f'\n  … and {len(problems) - 12} more' if len(problems) > 12 else ''
    raise SystemExit(
        f"GUARD: {os.path.basename(path)} failed validation "
        f"({len(problems)} problem(s)):\n  {lines}{more}\n"
        "Column shift from an unquoted delimiter inside a field is the usual "
        "cause — write the file with csv.writer, never by string-joining."
    )


def _read(path):
    """Return the header and (line number, fields) for each row that has a non-empty field."""
    with open(path, encoding='utf-8-sig', newline='') as f:
        rdr = csv.reader(f, delimiter=';')
        header = next(rdr, [])
        rows = [(rdr.line_num, r) for r in rdr if any(c.strip() for c in r)]
    return header, rows


def validate_overrides(path):
    """Check an overrides.csv file. A missing file is valid and has 0 rows."""
    if not os.path.exists(path):
        return 0
    header, rows = _read(path)
    problems, seen = [], set()
    if header != OVERRIDE_FIELDS:
        problems.append(f'header mismatch: {header}')
    for i, r in rows:
        if len(r) != len(OVERRIDE_FIELDS):
            problems.append(f'line {i}: {len(r)} fields, expected {len(OVERRIDE_FIELDS)} (CT ID {r[0] if r else "?"})')
            continue
        cid, bucket, _action, _evidence, conf, pair = r
        if not re.fullmatch(r'\d+', cid):
            problems.append(f'line {i}: CT ID {cid!r} is not numeric')
        if cid in seen:
            problems.append(f'line {i}: duplicate CT ID {cid}')
        seen.add(cid)
        # The pair field is a CT ID, or a short description of a partner already in the book.
        if pair == cid:
            problems.append(f'line {i}: CT {cid} pairs with itself')
        if bucket not in BUCKETS:  # required: an override row always names its bucket
            problems.append(f'line {i} (CT {cid}): unknown bucket {bucket!r}')
        if conf not in CONFIDENCE:
            problems.append(f'line {i} (CT {cid}): Confidence {conf[:50]!r} not in {sorted(CONFIDENCE - {""})} — column shift?')
    if problems:
        _fail(problems, path)
    return len(rows)


def _check_decision_row(i, d, problems):
    cid = d['CT ID']
    if d['Bucket'] not in BUCKETS:
        problems.append(f'line {i} (CT {cid}): unknown bucket {d["Bucket"]!r}')
    if d['Confidence'] not in CONFIDENCE:
        problems.append(f'line {i} (CT {cid}): Confidence {d["Confidence"][:50]!r} — column shift?')
    if d['Status'] not in STATUS:
        problems.append(f'line {i} (CT {cid}): Status {d["Status"][:50]!r} not in {sorted(STATUS)}')
    try:
        float(d['Amount'])
        if d['EUR at date']:  # empty: the value at the date is unknown
            float(d['EUR at date'])
    except ValueError:
        problems.append(f'line {i} (CT {cid}): non-numeric Amount/EUR')
    try:
        datetime.strptime(d['Datum'], DATE_FORMAT)
    except ValueError:
        problems.append(f'line {i} (CT {cid}): bad Datum {d["Datum"]!r}')


def validate_decision(path):
    """Check a decision.csv file: schema, enums, numbers, dates, pair reciprocity."""
    header, rows = _read(path)
    problems = []
    if header != DECISION_FIELDS:
        problems.append(f'header mismatch: {header}')
        _fail(problems, path)
    seen, pair_of, bucket_of = set(), {}, {}
    for i, r in rows:
        if len(r) != len(DECISION_FIELDS):
            problems.append(f'line {i}: {len(r)} fields, expected {len(DECISION_FIELDS)}')
            continue
        d = dict(zip(DECISION_FIELDS, r))
        cid = d['CT ID']
        if cid in seen:
            problems.append(f'line {i}: duplicate CT ID {cid}')
        seen.add(cid)
        bucket_of[cid] = d['Bucket']
        _check_decision_row(i, d, problems)
        if re.fullmatch(r'\d+', d['Paired with CT ID'] or ''):
            pair_of[cid] = d['Paired with CT ID']
    # Reciprocity: a numeric pair target must exist, point back, and share the bucket.
    for a, b in pair_of.items():
        if a == b:
            problems.append(f'CT {a} pairs with itself')
        elif b not in seen:
            problems.append(f'CT {a} pairs with {b}, which is not in the file')
        elif pair_of.get(b) != a:
            problems.append(f'pair not reciprocal: {a} → {b} but {b} → {pair_of.get(b) or "no pair"}')
        elif bucket_of[a] != bucket_of[b] and a < b:
            problems.append(f'pair {a} ↔ {b} spans different buckets: {bucket_of[a]} and {bucket_of[b]}')
    if problems:
        _fail(problems, path)
    return len(rows)


def validate_file(path):
    """Validate one file of either kind; return (kind, row count)."""
    if not os.path.isfile(path):
        raise SystemExit(f'GUARD: {path} does not exist')
    header, _rows = _read(path)
    if header == OVERRIDE_FIELDS or (header != DECISION_FIELDS and 'Status' not in header
                                     and len(header) <= len(OVERRIDE_FIELDS)):
        return 'overrides', validate_overrides(path)
    return 'decision', validate_decision(path)


def main(argv=None):
    parser = argparse.ArgumentParser(description='Validate decision.csv and overrides.csv files.')
    parser.add_argument('paths', nargs='+', help='decision.csv or overrides.csv files')
    args = parser.parse_args(argv)
    for path in args.paths:
        if not os.path.exists(path) and os.path.basename(path) == 'overrides.csv':
            print(f'guard: note — {path} does not exist; overrides.csv is optional, nothing to check')
            continue
        kind, n = validate_file(path)
        print(f'guard: OK — {path} ({kind}) {n} rows')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
