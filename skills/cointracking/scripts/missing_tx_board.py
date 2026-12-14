#!/usr/bin/env python3
"""Render the approval board for missing-transactions decisions as one HTML page.

    python3 missing_tx_board.py --decision <dir>/decision.csv --out <dir>/board.html

The board shows the pair buckets (transfer pairs, ticker-variant pairs,
swap-and-bridge, intent swaps) and the duplicate imports, one table each, with
explorer links for every leg. It validates decision.csv with the schema guard
first. Amounts keep their full precision; only trailing zeros are trimmed.
Each table is sorted by the date that its Date column shows.
"""

from __future__ import annotations

import argparse
import csv
import html
import re
from collections import Counter
from datetime import datetime
from decimal import Decimal, InvalidOperation

from missing_tx_guard import DATE_FORMAT, validate_decision

# Public block explorers, keyed by the chain prefix of the CoinTracking wallet label.
EXPL = {
    'ETH': ('Etherscan', 'https://etherscan.io/tx/'),
    'AETH': ('Arbiscan', 'https://arbiscan.io/tx/'),
    'BASE': ('Basescan', 'https://basescan.org/tx/'),
    'BERA': ('Berascan', 'https://berascan.com/tx/'),
    'MATIC': ('Polygonscan', 'https://polygonscan.com/tx/'),
    'BSC': ('BscScan', 'https://bscscan.com/tx/'),
    'OP': ('OP Etherscan', 'https://optimistic.etherscan.io/tx/'),
    'SONIC': ('Sonicscan', 'https://sonicscan.org/tx/'),
    'FTM': ('Ftmscan', 'https://ftmscan.com/tx/'),
    'MANTLE': ('Mantlescan', 'https://mantlescan.xyz/tx/'),
    'MODE': ('Modescan', 'https://modescan.io/tx/'),
}
SECTIONS = [
    ('duplicate-import', 'Duplicate imports'),
    ('transfer-pair', 'Transfer pairs'),
    ('ticker-variant-pair', 'Ticker-variant pairs'),
    ('swap-and-bridge', 'Swap and bridge'),
    ('intent-swap', 'Intent swaps'),
]
STATUS_CHIP = {
    'applied': '<span class="chip ok">✓ applied</span>',
    'adjudicated': '<span class="chip info">✓ adjudicated</span>',
    'open': '<span class="chip warn">open</span>',
}
DIM_DASH = '<span class="dim">—</span>'
CSS = """
body{font:14px/1.4 system-ui,sans-serif;margin:24px;color:#1d1d1f}
table{border-collapse:collapse;width:100%;margin:8px 0 24px}
th,td{border-bottom:1px solid #ddd;padding:4px 8px;text-align:left;vertical-align:top}
.mono{font-family:ui-monospace,monospace}.dim{color:#888}.linkc{text-align:center}
.chip{border-radius:8px;padding:1px 6px;font-size:12px}
.ok{background:#d8f5d8}.info{background:#dbe8ff}.warn{background:#ffefc2}
"""


def hash_of(tid):
    m = re.findall(r'0x[0-9a-fA-F]{64}', tid or '')
    return m[-1] if m else None


def chain_of(boerse):
    return boerse.split()[0].upper() if boerse.split() else ''


def sol_sig(tid):
    # Solana trade ids: <wallet-address>-<CUR>-<base58 signature, 80-90 chars>-<D|W|T>
    m = re.search(r'-([1-9A-HJ-NP-Za-km-z]{80,90})-[DWT]$', tid or '')
    return m.group(1) if m else None


def _link(url, label):
    return f'<a href="{html.escape(url, quote=True)}" target="_blank" rel="noopener">{label}&nbsp;↗</a>'


def tx_link(r):
    """Return the HTML of the transaction-link cell of one row."""
    h = hash_of(r['Trade ID'])
    ch = chain_of(r['Börse'])
    if ch == 'SOL':
        sig = sol_sig(r['Trade ID'])
        if sig:
            return _link(f'https://solscan.io/tx/{sig}', 'tx')
    if not h:
        return '<span class="dim">no&nbsp;tx</span>'
    if ch == 'HYPE':
        return _link(f'https://app.hyperliquid.xyz/explorer/tx/{h}', 'L1')
    if ch in EXPL:
        return _link(EXPL[ch][1] + h, 'tx')
    return '<span class="dim">no&nbsp;tx</span>'


def status_chip(*rows):
    st = [r.get('Status', 'open') for r in rows if r]
    if all(x == 'applied' for x in st):
        return STATUS_CHIP['applied']
    if all(x in ('adjudicated', 'applied') for x in st):
        return STATUS_CHIP['adjudicated']
    return STATUS_CHIP['open']


def fmt_amt(a):
    """Absolute amount with thousands separators, full precision, no trailing zeros."""
    try:
        v = Decimal(a.strip()).copy_abs()
    except (InvalidOperation, AttributeError):
        return str(a)
    if v == 0:
        return '0'
    s = f'{v:,f}'
    return s.rstrip('0').rstrip('.') if '.' in s else s


def eur(r):
    return float(r['EUR at date'])


def when(r):
    return datetime.strptime(r['Datum'], DATE_FORMAT)


def shown_date(r):
    return r['Datum'][:10]


class Board:
    """Renders the tables; numbers rows globally across all tables."""

    def __init__(self, rows):
        self.rows = rows
        self.by_id = {r['CT ID']: r for r in rows}
        self.idx = 0

    def idx_cell(self):
        self.idx += 1
        return f'<td class="mono idx">#{self.idx}</td>'

    def pairs_of(self, bucket):
        """Return (withdrawal, deposit) pairs, or (row, None) when the row has no pair in the bucket."""
        seen, out = set(), []
        for r in (r for r in self.rows if r['Bucket'] == bucket):
            if r['CT ID'] in seen:
                continue
            p = self.by_id.get(r['Paired with CT ID'])
            if p is None or p['Bucket'] != bucket:
                out.append((r, None))
                seen.add(r['CT ID'])
                continue
            w, d = (r, p) if r['Type'] == 'Withdrawal' else (p, r)
            out.append((w, d))
            seen.update({r['CT ID'], p['CT ID']})
        # The Date column shows the first row of each tuple; sort on that same timestamp.
        out.sort(key=lambda t: when(t[0]))
        return out

    @staticmethod
    def leg_cell(r):
        return (f'<td class="legc"><span class="mono">{html.escape(fmt_amt(r["Amount"]))} {html.escape(r["Cur"])}</span> '
                f'<span class="mono val">{eur(r):,.0f}&nbsp;€</span> '
                f'<span class="dim">· {html.escape(r["Börse"])}</span></td>')

    @staticmethod
    def info_cell(tip):
        return f'<td class="linkc info" title="{html.escape(tip, quote=True)}">ⓘ</td>'

    @staticmethod
    def conf_chip(conf):
        if not conf:
            return DIM_DASH
        return f'<span class="chip {"ok" if conf == "high" else "warn"}">{html.escape(conf)}</span>'

    def single_row(self, r):
        filled = self.leg_cell(r)
        empty = '<td class="legc"><span class="dim">counterpart in ledger</span></td>'
        is_out = r['Type'] == 'Withdrawal'
        out_cell, in_cell = (filled, empty) if is_out else (empty, filled)
        out_tx = tx_link(r) if is_out else DIM_DASH
        in_tx = tx_link(r) if r['Type'] == 'Deposit' else DIM_DASH
        return ('<tr>' + self.idx_cell() + f'<td class="mono">{shown_date(r)}</td>'
                + out_cell + f'<td class="linkc">{out_tx}</td>'
                + in_cell + f'<td class="linkc">{in_tx}</td>'
                + f'<td>{self.conf_chip(r["Confidence"])}</td><td>{status_chip(r)}</td>'
                + self.info_cell(r['Evidence']) + '</tr>')

    def pair_row(self, w, d):
        conf = w['Confidence'] or d['Confidence']
        return ('<tr>' + self.idx_cell() + f'<td class="mono">{shown_date(w)}</td>'
                + self.leg_cell(w) + f'<td class="linkc">{tx_link(w)}</td>'
                + self.leg_cell(d) + f'<td class="linkc">{tx_link(d)}</td>'
                + f'<td>{self.conf_chip(conf)}</td><td>{status_chip(w, d)}</td>'
                + self.info_cell(w['Evidence']) + '</tr>')

    def pair_table(self, bucket):
        h = ['<div class="sample"><table><thead><tr><th>#</th><th>Date</th>'
             '<th>Out <span class="dim">(from wallet)</span></th><th class="linkc">TX</th>'
             '<th>In <span class="dim">(to wallet)</span></th><th class="linkc">TX</th>'
             '<th>Conf.</th><th>Status</th>'
             '<th class="linkc" title="hover a row&#39;s ⓘ for its evidence">ⓘ</th></tr></thead><tbody>']
        for w, d in self.pairs_of(bucket):
            h.append(self.single_row(w) if d is None else self.pair_row(w, d))
        h.append('</tbody></table></div>')
        return '\n'.join(h)

    def dup_table(self):
        grp = sorted((r for r in self.rows if r['Bucket'] == 'duplicate-import'), key=when)
        h = ['<div class="sample"><table><thead><tr><th>#</th><th>Date</th><th>Asset</th>'
             '<th>Wallet</th><th class="linkc">TX</th><th>Status</th></tr></thead><tbody>']
        for r in grp:
            h.append('<tr>' + self.idx_cell() + f'<td class="mono">{shown_date(r)}</td>'
                     f'<td>{html.escape(fmt_amt(r["Amount"]))} {html.escape(r["Cur"])}</td>'
                     f'<td>{html.escape(r["Börse"])}</td>'
                     f'<td class="linkc">{tx_link(r)}</td><td>{status_chip(r)}</td></tr>')
        h.append('</tbody></table></div>')
        return '\n'.join(h)

    def summary(self):
        counts = Counter(r['Bucket'] for r in self.rows)
        status = Counter(r['Status'] for r in self.rows)
        items = ''.join(f'<tr><td>{html.escape(b)}</td><td class="mono">{n}</td></tr>'
                        for b, n in sorted(counts.items()))
        st = ', '.join(f'{k}: {status[k]}' for k in ('open', 'adjudicated', 'applied'))
        return (f'<p>{len(self.rows)} rows ({st}).</p>'
                f'<table><thead><tr><th>Bucket</th><th>Rows</th></tr></thead><tbody>{items}</tbody></table>')

    def page(self):
        parts = ['<!doctype html><html lang="en"><head><meta charset="utf-8">',
                 '<title>Missing transactions: approval board</title>',
                 f'<style>{CSS}</style></head><body>',
                 '<h1>Missing transactions: approval board</h1>', self.summary()]
        for bucket, title in SECTIONS:
            table = self.dup_table() if bucket == 'duplicate-import' else self.pair_table(bucket)
            parts.append(f'<h2 id="{bucket}">{title}</h2>\n{table}')
        parts.append('</body></html>\n')
        return '\n'.join(parts)


def load_rows(path):
    validate_decision(path)
    with open(path, encoding='utf-8-sig', newline='') as f:
        return list(csv.DictReader(f, delimiter=';'))


def main(argv=None):
    parser = argparse.ArgumentParser(description='Render the missing-transactions approval board.')
    parser.add_argument('--decision', required=True, help='decision.csv written by missing_tx_classify.py')
    parser.add_argument('--out', required=True, help='HTML file to write, for example <dir>/board.html')
    args = parser.parse_args(argv)
    page = Board(load_rows(args.decision)).page()
    with open(args.out, 'w', encoding='utf-8') as f:
        f.write(page)
    print(f'written: {args.out} ({len(page)} bytes)')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
