#!/usr/bin/env python3
"""Render the approval board for missing-transactions decisions as one HTML page.

    python3 missing_tx_board.py --decision <dir>/decision.csv --out <dir>/board.html

The board shows every bucket of decision.csv, one table each, with the CT IDs,
the proposed action, the evidence, and explorer links for every leg. The pair
buckets (transfer pairs, ticker-variant pairs, swap-and-bridge, intent swaps)
show the two legs on one line, but only when both rows point at each other;
every other bucket shows one row per line. It validates decision.csv with the
schema guard first. Amounts keep their full precision; only trailing zeros are
trimmed. Each table is sorted by the date that its Date column shows.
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

# Public block explorers, keyed by the chain prefix of the CoinTracking wallet label (alphabetical).
EXPL = {
    'AETH': ('Arbiscan', 'https://arbiscan.io/tx/'),
    'AVAX': ('Snowtrace', 'https://snowtrace.io/tx/'),
    'BASE': ('Basescan', 'https://basescan.org/tx/'),
    'BERA': ('Berascan', 'https://berascan.com/tx/'),
    'BSC': ('BscScan', 'https://bscscan.com/tx/'),
    'ETH': ('Etherscan', 'https://etherscan.io/tx/'),
    'FTM': ('Ftmscan', 'https://ftmscan.com/tx/'),
    'GNOSIS': ('Gnosisscan', 'https://gnosisscan.io/tx/'),
    'LINEA': ('Lineascan', 'https://lineascan.build/tx/'),
    'MANTLE': ('Mantlescan', 'https://mantlescan.xyz/tx/'),
    'MATIC': ('Polygonscan', 'https://polygonscan.com/tx/'),
    'MODE': ('Modescan', 'https://modescan.io/tx/'),
    'OP': ('OP Etherscan', 'https://optimistic.etherscan.io/tx/'),
    'POL': ('Polygonscan', 'https://polygonscan.com/tx/'),
    'SCROLL': ('Scrollscan', 'https://scrollscan.com/tx/'),
    'SONIC': ('Sonicscan', 'https://sonicscan.org/tx/'),
    'ZKSYNC': ('zkSync Era Explorer', 'https://explorer.zksync.io/tx/'),
}
PAIR_BUCKETS = {'transfer-pair', 'ticker-variant-pair', 'swap-and-bridge', 'intent-swap'}
SECTIONS = [
    ('duplicate-import', 'Duplicate imports'),
    ('transfer-pair', 'Transfer pairs'),
    ('ticker-variant-pair', 'Ticker-variant pairs'),
    ('swap-and-bridge', 'Swap and bridge'),
    ('intent-swap', 'Intent swaps'),
    ('nft-purchase', 'NFT purchases'),
    ('lp-remove', 'Liquidity removals'),
    ('sibling-inherit', 'Inherit an existing classification'),
    ('spam', 'Spam (delete proposals)'),
    ('de-minimis', 'De-minimis rows'),
    ('bridge-research', 'Bridge research'),
    ('research-light-check', 'Research: light check'),
    ('research-full-evidence', 'Research: full evidence'),
    ('research-hyperliquid', 'Research: Hyperliquid'),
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
.chip{border-radius:8px;padding:1px 6px;font-size:12px}.small{font-size:12px}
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


def eur_cell(r):
    return f"{float(r['EUR at date']):,.0f}&nbsp;€" if r['EUR at date'] else 'unpriced'


def both(w, d, key):
    """One escaped text for a pair: the shared value, or each leg's value when they differ."""
    a, b = w[key], d[key]
    if a == b:
        return html.escape(a)
    return f'Out: {html.escape(a)}<br>In: {html.escape(b)}'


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
        """Return (withdrawal, deposit) pairs, or (row, None) when the row has no reciprocal partner."""
        seen, out = set(), []
        for r in (r for r in self.rows if r['Bucket'] == bucket):
            if r['CT ID'] in seen:
                continue
            p = self.by_id.get(r['Paired with CT ID'])
            if (p is None or p is r or p['Bucket'] != bucket or p['Paired with CT ID'] != r['CT ID']
                    or p['CT ID'] in seen):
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
        return (f'<td class="legc"><span class="dim">CT {html.escape(r["CT ID"])}</span> '
                f'<span class="mono">{html.escape(fmt_amt(r["Amount"]))} {html.escape(r["Cur"])}</span> '
                f'<span class="mono val">{eur_cell(r)}</span> '
                f'<span class="dim">· {html.escape(r["Börse"])}</span></td>')

    @staticmethod
    def conf_chip(conf):
        if not conf:
            return DIM_DASH
        return f'<span class="chip {"ok" if conf == "high" else "warn"}">{html.escape(conf)}</span>'

    def tail_cells(self, action, evidence, conf, *rows):
        return (f'<td class="small">{action}</td><td class="small dim">{evidence}</td>'
                f'<td>{self.conf_chip(conf)}</td><td>{status_chip(*rows)}</td></tr>')

    def lone_leg_row(self, r):
        filled = self.leg_cell(r)
        empty = '<td class="legc"><span class="dim">no paired row in decision.csv</span></td>'
        is_out = r['Type'] == 'Withdrawal'
        out_cell, in_cell = (filled, empty) if is_out else (empty, filled)
        out_tx = tx_link(r) if is_out else DIM_DASH
        in_tx = DIM_DASH if is_out else tx_link(r)
        return ('<tr>' + self.idx_cell() + f'<td class="mono">{shown_date(r)}</td>'
                + out_cell + f'<td class="linkc">{out_tx}</td>'
                + in_cell + f'<td class="linkc">{in_tx}</td>'
                + self.tail_cells(html.escape(r['Proposed action']), html.escape(r['Evidence']),
                                  r['Confidence'], r))

    def pair_row(self, w, d):
        conf = w['Confidence'] or d['Confidence']
        return ('<tr>' + self.idx_cell() + f'<td class="mono">{shown_date(w)}</td>'
                + self.leg_cell(w) + f'<td class="linkc">{tx_link(w)}</td>'
                + self.leg_cell(d) + f'<td class="linkc">{tx_link(d)}</td>'
                + self.tail_cells(both(w, d, 'Proposed action'), both(w, d, 'Evidence'), conf, w, d))

    def pair_table(self, bucket):
        h = ['<div class="sample"><table><thead><tr><th>#</th><th>Date</th>'
             '<th>Out <span class="dim">(from wallet)</span></th><th class="linkc">TX</th>'
             '<th>In <span class="dim">(to wallet)</span></th><th class="linkc">TX</th>'
             '<th>Proposed action</th><th>Evidence</th><th>Conf.</th><th>Status</th></tr></thead><tbody>']
        for w, d in self.pairs_of(bucket):
            h.append(self.lone_leg_row(w) if d is None else self.pair_row(w, d))
        h.append('</tbody></table></div>')
        return '\n'.join(h)

    def row_table(self, bucket):
        grp = sorted((r for r in self.rows if r['Bucket'] == bucket), key=when)
        h = ['<div class="sample"><table><thead><tr><th>#</th><th>Date</th><th>CT ID</th><th>Type</th>'
             '<th>Asset</th><th>Value</th><th>Wallet</th><th class="linkc">TX</th>'
             '<th>Proposed action</th><th>Evidence</th><th>Conf.</th><th>Status</th></tr></thead><tbody>']
        for r in grp:
            h.append('<tr>' + self.idx_cell() + f'<td class="mono">{shown_date(r)}</td>'
                     f'<td class="mono">{html.escape(r["CT ID"])}</td><td>{html.escape(r["Type"])}</td>'
                     f'<td class="mono">{html.escape(fmt_amt(r["Amount"]))} {html.escape(r["Cur"])}</td>'
                     f'<td class="mono">{eur_cell(r)}</td><td>{html.escape(r["Börse"])}</td>'
                     f'<td class="linkc">{tx_link(r)}</td>'
                     + self.tail_cells(html.escape(r['Proposed action']), html.escape(r['Evidence']),
                                       r['Confidence'], r))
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
            table = self.pair_table(bucket) if bucket in PAIR_BUCKETS else self.row_table(bucket)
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
