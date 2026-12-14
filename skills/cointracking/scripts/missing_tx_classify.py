#!/usr/bin/env python3
"""Offline classifier for the CoinTracking missing-transactions list.

    python3 missing_tx_classify.py --missing <missing-transactions.csv> \
        --ledger <trade-table.json> --workdir <dir> [--de-minimis-eur N]

--missing is the "Missing Transactions" CSV export (semicolon, UTF-8 with BOM);
--ledger is the trade-table JSON export of the full ledger ({"trades": [...]}).
Optional: <dir>/overrides.csv (row verdicts that win over every check) and
<dir>/applied.txt (one CT ID per line, "#" comments: rows already applied).
Writes <dir>/decision.csv, the approval-gate artifact. Never writes to
CoinTracking. Use a private working directory outside the skill.
"""

from __future__ import annotations

import argparse
import csv
import json
import os
import re
from collections import Counter, defaultdict
from datetime import datetime, timedelta

from missing_tx_guard import DECISION_FIELDS, validate_decision, validate_overrides

DEFAULT_DE_MINIMIS_EUR = 5.0
FULL_EVIDENCE_EUR = 50.0
DATE_FORMAT = '%d.%m.%Y %H:%M:%S'

BUCKET_ORDER = ['duplicate-import', 'transfer-pair', 'ticker-variant-pair', 'intent-swap',
                'swap-and-bridge', 'nft-purchase', 'lp-remove', 'sibling-inherit',
                'spam', 'de-minimis', 'bridge-research', 'research-light-check',
                'research-full-evidence', 'research-hyperliquid']

# Wrapped and liquid-staking tokens count as their underlying asset when legs are matched.
WRAPS = {'WETH': 'ETH', 'WBTC': 'BTC', 'WSOL': 'SOL', 'WMATIC': 'MATIC', 'WFTM': 'FTM', 'WBERA': 'BERA',
         'STETH': 'ETH', 'WSTETH': 'ETH', 'CBETH': 'ETH', 'RETH': 'ETH', 'WCANTO': 'CANTO', 'WPLS': 'PLS',
         'WXDAI': 'XDAI', 'WAVAX': 'AVAX', 'WGLMR': 'GLMR', 'WKAVA': 'KAVA'}
CLASSIFIED_GOOD = {'Airdrop (non taxable)', 'Income (non taxable)', 'Swap (non taxable)',
                   'Reward / Bonus', 'Staking', 'Income', 'Other Income'}
DISPOSAL_TYPES = ('Trade', 'Spend', 'Expense (non taxable)', 'Other Expense', 'Swap (non taxable)')
HASH_RE = re.compile(r'(0x[0-9a-fA-F]{60,})')

def chain_of(exch):
    b = re.search(r'\[(.+?)\]', exch)
    return b.group(1).upper() if b else exch.split()[0].upper()

def base_sym(cur):
    return re.sub(r'\d+$', '', cur).upper()

def alias_sym(cur):
    if cur.upper().startswith('N-'):  # NFT ids: never strip digits
        return cur.upper()
    return WRAPS.get(base_sym(cur), base_sym(cur))

def tx_hash(tradeid):
    if not isinstance(tradeid, str):
        return None
    mm = HASH_RE.search(tradeid)
    if mm:
        return mm.group(1).lower()
    return tradeid.lower() if tradeid.startswith('0x') and len(tradeid) > 60 else None

def load_missing(path):
    with open(path, encoding='utf-8-sig') as f:
        missing = list(csv.DictReader(f, delimiter=';'))
    for m in missing:
        m['_amt'] = abs(float(m['Amount']))
        m['_fee'] = float(m['Fee']) if m['Fee'] else 0.0
        m['_eur'] = abs(float(m['Wert in EUR'])) if m['Wert in EUR'] else 0.0
        m['_dt'] = datetime.strptime(m['Datum'], DATE_FORMAT)
        m['_bucket'] = None
        m['_chain'] = chain_of(m['Börse'])
        m['_alias'] = alias_sym(m['Cur.'])
    return missing

def load_ledger(path):
    with open(path, encoding='utf-8') as f:
        return json.load(f)['trades']

def load_applied(path):
    """Read applied.txt: one numeric CT ID per line; "#" starts a comment."""
    applied = set()
    if not os.path.exists(path):
        return applied
    with open(path, encoding='utf-8-sig') as f:
        for n, line in enumerate(f, start=1):
            entry = line.split('#', 1)[0].strip()
            if not entry:
                continue
            if not re.fullmatch(r'\d+', entry):
                raise SystemExit(f'applied.txt line {n}: {entry[:40]!r} is not a numeric CT ID')
            applied.add(entry)
    return applied

class LedgerIndex:
    """Lookups over the full ledger: rows by tx hash, types and disposals per ticker, prices."""

    def __init__(self, ledger):
        # Pricing sanity uses the median unit price per ticker from the ledger's own valuations.
        unit_prices = defaultdict(list)
        self.by_hash = defaultdict(list)
        self.cur_types = defaultdict(Counter)   # cur -> Counter(type)
        self.cur_disposals = defaultdict(int)   # cur -> rows where it was sold or traded away
        for t in ledger:
            h = tx_hash(t['tradeid'])
            if h:
                self.by_hash[h].append(t)
            if t['buy_cur'] and t['buy_cur'] != 'null':
                self.cur_types[t['buy_cur']][t['type']] += 1
            if t['sell_cur'] and t['sell_cur'] != 'null' and t['type'] in DISPOSAL_TYPES:
                self.cur_disposals[t['sell_cur']] += 1
            for side in ('buy', 'sell'):
                amt, val, cur = t[f'{side}_amount'], t[f'{side}_value_in_fiat'], t[f'{side}_cur']
                if amt and val and cur and cur != 'null' and abs(amt) > 1e-9:
                    unit_prices[cur].append(abs(val) / abs(amt))
        self.med_price = {c: sorted(v)[len(v) // 2] for c, v in unit_prices.items() if v}

class Classifier:
    """Runs the checks in a fixed order; the first check that claims a row wins."""

    def __init__(self, missing, index, de_minimis_eur=DEFAULT_DE_MINIMIS_EUR):
        self.missing = missing
        self.ix = index
        self.de_minimis_eur = de_minimis_eur
        self.results = []

    def mark(self, m, bucket, action, evidence, confidence, pair=''):
        m['_bucket'] = bucket
        self.results.append({
            'CT ID': m['CT ID'], 'Datum': m['Datum'], 'Type': m['Type'],
            'Amount': m['Amount'], 'Cur': m['Cur.'], 'EUR at date': f"{m['_eur']:.2f}",
            'Börse': m['Börse'], 'Trade Gruppe': m['Trade Gruppe'], 'Kommentar': m['Kommentar'],
            'Trade ID': m['Trade ID'], 'Bucket': bucket, 'Proposed action': action,
            'Evidence': evidence, 'Confidence': confidence, 'Paired with CT ID': pair,
        })

    def open_rows(self, typ):
        return [m for m in self.missing if m['Type'] == typ and not m['_bucket']]

    def mark_pair(self, w, d, bucket, action, evidence, confidence):
        self.mark(w, bucket, action, evidence, confidence, d['CT ID'])
        self.mark(d, bucket, action, evidence, confidence, w['CT ID'])

    def run(self):
        for check in (self.hyperliquid, self.duplicates, self.exact_pairs, self.intent_swaps,
                      self.treffer_pairs, self.near_pairs, self.swap_and_bridge, self.siblings,
                      self.spam, self.bridge_research, self.de_minimis, self.residual):
            check()
        return self.results

    def hyperliquid(self):
        # The Hyperliquid importer books L1 perp actions (position opens, builder-market
        # fills) as spot deposits and withdrawals. No mechanical bucket is trustworthy for
        # these rows; they need Phase 2 research in the Hyperliquid app and explorer.
        for m in self.missing:
            if m['Börse'].startswith('HYPE'):
                self.mark(m, 'research-hyperliquid',
                          'Phase 2: resolve via app.hyperliquid.xyz portfolio/explorer — importer books perp actions as spot transfers',
                          f"Hyperliquid ledger row; EUR {m['_eur']:.2f} at date", '')

    def duplicates(self):
        # Same on-chain hash with more than one ledger row of the same direction, ticker and amount.
        for m in self.missing:
            if m['_bucket']:
                continue
            h = tx_hash(m['Trade ID'])
            if not h:
                continue
            sibs = self.ix.by_hash.get(h, [])
            same, xwallet = [], []
            for t in sibs:
                if t['tradeid'] == m['Trade ID']:
                    continue
                amt = t['buy_amount'] if m['Type'] == 'Deposit' else t['sell_amount']
                cur = t['buy_cur'] if m['Type'] == 'Deposit' else t['sell_cur']
                if amt is None or not cur or cur == 'null' or alias_sym(cur) != m['_alias']:
                    continue
                if abs(abs(amt) - m['_amt']) / max(abs(amt), m['_amt'], 1e-9) < 0.005:
                    (same if t['exchange'] == m['Börse'] else xwallet).append(t)
            if same:
                ev = '; '.join(f"dup ledger row tradeid={t['tradeid'][:40]}… {t['type']} {t['exchange']}" for t in same[:2])
                self.mark(m, 'duplicate-import', 'Delete redundant row (check Importiert von in UI: keep job_*)',
                          f"same tx hash appears {len(sibs)}x in ledger, incl. same wallet+cur+amount; {ev}", 'high')
            elif xwallet:
                t = xwallet[0]
                ev = f"same tx hash + cur + amount on other wallet: {t['exchange']} ({t['type']}, tradeid {t['tradeid'][:40]}…)"
                self.mark(m, 'transfer-pair', 'Counterpart exists on the other wallet — pair the legs (timestamp/exchange kept them apart)',
                          ev, 'high')

    def exact_pairs(self):
        # An amount identical to 8 dp (or identical after the fee) on the same ticker is a
        # stronger transfer signal than any near-match. Taking these pairs first stops an
        # intent-swap coincidence from stealing them: CoinTracking's own near-match can
        # cross-wire an intent swap with a transfer.
        wds, dps = self.open_rows('Withdrawal'), self.open_rows('Deposit')
        for w in wds:
            if w['_bucket']:
                continue
            for d in dps:
                if d['_bucket'] or d['Cur.'] != w['Cur.']:
                    continue
                dt = (d['_dt'] - w['_dt']).total_seconds()
                if not (-24 * 3600 <= dt <= 48 * 3600):
                    continue
                exact = abs(w['_amt'] - d['_amt']) < 1e-8
                exact_less_fee = abs(w['_amt'] - w['_fee'] - d['_amt']) < 1e-8
                if exact or exact_less_fee:
                    ev = (f"amounts identical to 8 dp{' after fee' if exact_less_fee and not exact else ''}; "
                          f"Δt {timedelta(seconds=abs(dt))}; {w['Börse']} → {d['Börse']}")
                    self.mark_pair(w, d, 'transfer-pair',
                                   'Pair legs: exact amount match — timestamps/exchanges kept them apart', ev, 'high')
                    break

    def intent_swaps(self):
        # Intent swaps (CoW Swap style) settle in two transactions: the sell token leaves the
        # wallet and the buy token arrives minutes later in a separate transaction. Signature:
        # same wallet, different asset, minutes apart, and EUR values at date that agree.
        # A transfer of one asset cannot fake that value parity.
        for w in self.open_rows('Withdrawal'):
            best = None
            for d in self.open_rows('Deposit'):
                if d['Börse'] != w['Börse'] or d['_alias'] == w['_alias']:
                    continue
                dt = (d['_dt'] - w['_dt']).total_seconds()
                if not (-120 <= dt <= 45 * 60) or w['_eur'] <= 0 or d['_eur'] <= 0:
                    continue
                parity = abs(w['_eur'] - d['_eur']) / max(w['_eur'], d['_eur'])
                if parity < 0.03 and (best is None or parity < best[1]):
                    best = (d, parity, dt)
            if best:
                d, parity, dt = best
                ev = (f"same wallet ({w['Börse']}), {w['Cur.']} out → {d['Cur.']} in {timedelta(seconds=abs(dt))} later; "
                      f"EUR values at date agree to {parity*100:.2f}% ({w['_eur']:,.0f} vs {d['_eur']:,.0f})")
                act = f"Book as one Trade: sell {w['Cur.']} / buy {d['Cur.']} (two-tx intent swap, CowSwap-style) — confirm sell leg on explorer"
                self.mark_pair(w, d, 'intent-swap', act, ev, 'medium')

    def treffer_pairs(self):
        # CoinTracking's own near-match ("Treffer") pairs.
        by_treffer = defaultdict(list)
        for m in self.missing:
            if m['Treffer']:
                by_treffer[m['Treffer']].append(m)
        for tr, grp in by_treffer.items():
            if len(grp) != 2 or grp[0]['_bucket'] is not None or grp[1]['_bucket'] is not None:
                continue
            w = next((x for x in grp if x['Type'] == 'Withdrawal'), None)
            d = next((x for x in grp if x['Type'] == 'Deposit'), None)
            if w and d:
                diff = w['_amt'] - w['_fee'] - d['_amt']
                rel = abs(diff) / max(d['_amt'], 1e-9)
                ev = f"CT near-match {tr}; withdrawal-fee-deposit residual {diff:+.8f} ({rel*100:.4f}%); Δt {(d['_dt']-w['_dt'])}"
                conf = 'high' if rel < 0.005 else 'medium'
                self.mark_pair(w, d, 'transfer-pair', 'Pair legs: fix ticker/timestamp so matcher links them (see evidence)', ev, conf)

    def near_pairs(self):
        # Generic all-pairs fee-difference scan, window -24 h / +48 h.
        wds, dps = self.open_rows('Withdrawal'), self.open_rows('Deposit')
        for w in wds:
            if w['_bucket']:
                continue
            best = None
            for d in dps:
                dt = (d['_dt'] - w['_dt']).total_seconds()
                if d['_bucket'] or not (-24 * 3600 <= dt <= 48 * 3600) or d['_alias'] != w['_alias']:
                    continue
                rel = abs(w['_amt'] - w['_fee'] - d['_amt']) / max(d['_amt'], 1e-9)
                if rel < 0.02 and (best is None or rel < best[1]):
                    best = (d, rel, dt)
            if best:
                d, rel, dt = best
                same_cur = d['Cur.'] == w['Cur.']
                bucket = 'transfer-pair' if same_cur else 'ticker-variant-pair'
                act = ('Pair legs: timestamps/exchanges kept them apart' if same_cur
                       else f"Relabel so tickers match ({w['Cur.']} vs {d['Cur.']}), then legs pair")
                ev = f"withdrawal-fee vs deposit residual {rel*100:.4f}%; Δt {timedelta(seconds=dt)}; {w['Börse']} → {d['Börse']}"
                self.mark_pair(w, d, bucket, act, ev, 'high' if rel < 0.003 else 'medium')

    def swap_and_bridge(self):
        # Different asset, different chain, 0 to 20 minutes apart, EUR values within 10 %.
        act = 'Insert connecting synthetic trades (references/transfer-patterns.md recipe)'
        for w in self.open_rows('Withdrawal'):
            cands = []
            for d in self.open_rows('Deposit'):
                dt = (d['_dt'] - w['_dt']).total_seconds()
                if 0 <= dt <= 20 * 60 and d['_chain'] != w['_chain'] and d['_alias'] != w['_alias']:
                    if w['_eur'] > 0 and d['_eur'] > 0 and abs(w['_eur'] - d['_eur']) / max(w['_eur'], d['_eur']) > 0.10:
                        continue
                    cands.append((d, dt))
            if len(cands) == 1:
                d, dt = cands[0]
                ev = f"cross-chain orphan pair: {w['Cur.']} out of {w['Börse']}, {d['Cur.']} into {d['Börse']} {timedelta(seconds=dt)} later"
                self.mark_pair(w, d, 'swap-and-bridge', act, ev, 'medium')

    def siblings(self):
        # Only low-value deposits where the token's classified history clearly dominates.
        # High-value rows go to research with the sibling note attached as evidence.
        for m in self.missing:
            if m['_bucket'] or m['Type'] != 'Deposit':
                continue
            types = self.ix.cur_types.get(m['Cur.'], Counter())
            good = {ty: n for ty, n in types.items() if ty in CLASSIFIED_GOOD}
            if not good:  # no classified history to inherit
                continue
            top = max(good, key=good.get)
            total = sum(types.values())
            dominant = good[top] >= 2 and good[top] / max(total, 1) >= 0.25
            m['_sibling_note'] = f"{m['Cur.']} classified elsewhere: {dict(good)} of {total} typed entries"
            if m['_eur'] < FULL_EVIDENCE_EUR and dominant:
                self.mark(m, 'sibling-inherit', f"Set type to '{top}' (inherit existing classification)",
                          m['_sibling_note'], 'high')

    def spam(self):
        dep_groups = defaultdict(list)
        for m in self.missing:
            if not m['_bucket'] and m['Type'] == 'Deposit':
                dep_groups[m['Cur.']].append(m)
        for cur, grp in dep_groups.items():
            disposals = self.ix.cur_disposals.get(cur, 0)
            repeated = len(grp) >= 3 and max(Counter(g['_amt'] for g in grp).values()) >= 3
            all_worthless = all(g['_eur'] < 0.01 for g in grp)
            nft_like = cur.startswith('N-')
            # Dust of a chain's own native token in its own wallet is likelier rewards than spam.
            if any(alias_sym(cur) == g['_chain'] for g in grp):
                continue
            only_deposits = self.ix.cur_types.get(cur, Counter()).get('Deposit', 0) == len(grp)
            if disposals == 0 and (repeated or (nft_like and all_worthless)
                                   or (len(grp) >= 2 and all_worthless and only_deposits)):
                for g in grp:
                    ev = f"{len(grp)} deposits of {cur}, EUR≈0: {all_worthless}, disposals in ledger: {disposals}, repeated identical: {repeated}"
                    self.mark(g, 'spam', 'Als Spam markieren → confirm bulk delete (never sold)', ev,
                              'high' if all_worthless else 'medium')

    def bridge_research(self):
        # A bridge-out with no counterpart: the destination chain may have no importer.
        for m in self.missing:
            txt = (m['Trade Gruppe'] + ' ' + m['Kommentar']).lower()
            if not m['_bucket'] and m['Type'] == 'Withdrawal' and ('bridge' in txt or 'token out' in txt):
                self.mark(m, 'bridge-research', 'Trace destination chain; check Imports for an importer',
                          f"bridge-out marked but no counterpart found by any check; group/comment: {txt[:60]}", 'low')

    def de_minimis(self):
        limit = self.de_minimis_eur
        for m in self.missing:
            if m['_bucket'] or m['_eur'] >= limit:
                continue
            disposals = self.ix.cur_disposals.get(m['Cur.'], 0)
            if m['Type'] == 'Deposit' and disposals == 0:
                act = 'Airdrop (steuerfrei), comment "Airdrop ohne Gegenleistung" — or spam-delete if clearly junk'
            elif m['Type'] == 'Deposit':
                act = f'Airdrop (steuerfrei) (has {disposals} later disposals — keep, do NOT delete)'
            else:
                act = 'Sonstige Gebühr or leave; value immaterial'
            self.mark(m, 'de-minimis', act, f"EUR {m['_eur']:.2f} at tx date < {limit:g}; disposals: {disposals}", 'medium')

    def residual(self):
        for m in self.missing:
            if m['_bucket']:
                continue
            tier = 'full-evidence' if m['_eur'] >= FULL_EVIDENCE_EUR else 'light-check'
            notes = [f"EUR {m['_eur']:.2f}; no mechanical match"]
            if m.get('_sibling_note'):
                notes.append(m['_sibling_note'])
            mp = self.ix.med_price.get(m['Cur.'])
            if mp is not None and m['_amt'] > 1e-9:
                implied = m['_eur'] / m['_amt']
                if mp > 0 and (implied > 10 * mp or (implied > 0 and implied < mp / 10)):
                    notes.append(f"SUSPECT PRICE FEED: implied {implied:.4f} EUR/unit vs ledger median {mp:.4f}")
            elif mp is None and m['_eur'] > 1000:
                notes.append("SUSPECT PRICE FEED: no ledger price history for this token — verify before trusting the EUR value")
            self.mark(m, f'research-{tier}', 'Explorer work (Phase 2)', '; '.join(notes), '')

def apply_overrides(results, path):
    """Apply <workdir>/overrides.csv; it wins over every mechanical check. Return the overrides."""
    if not os.path.exists(path):
        return {}
    validate_overrides(path)
    with open(path, encoding='utf-8-sig') as f:
        overrides = {o['CT ID']: o for o in csv.DictReader(f, delimiter=';')}
    n = 0
    for r in results:
        o = overrides.get(r['CT ID'])
        if o:
            for k in ('Bucket', 'Proposed action', 'Evidence', 'Confidence'):
                if o.get(k):
                    r[k] = o[k]
            # The pair field is authoritative even when empty: an override can un-pair a row.
            r['Paired with CT ID'] = o.get('Paired with CT ID', '')
            n += 1
    print(f"applied {n} overrides from overrides.csv")
    return overrides

def apply_status(results, applied, overrides):
    # applied: done in CoinTracking; adjudicated: verdict in overrides.csv; open: needs work
    for r in results:
        if r['CT ID'] in applied:
            r['Status'] = 'applied'
        elif r['CT ID'] in overrides:
            r['Status'] = 'adjudicated'
        else:
            r['Status'] = 'open'

def write_decision(results, path):
    rank = {b: i for i, b in enumerate(BUCKET_ORDER)}
    results.sort(key=lambda r: (rank.get(r['Bucket'], 99), r['Cur'], r['Datum']))
    with open(path, 'w', encoding='utf-8', newline='') as f:
        wtr = csv.DictWriter(f, fieldnames=DECISION_FIELDS, delimiter=';')
        wtr.writeheader()
        wtr.writerows(results)
    validate_decision(path)

def print_summary(results, total, path):
    print(f"rows classified: {len(results)} / {total} (guard: OK)")
    c, eur = Counter(r['Bucket'] for r in results), defaultdict(float)
    for r in results:
        eur[r['Bucket']] += float(r['EUR at date'])
    for b in (b for b in BUCKET_ORDER if c.get(b)):
        print(f"  {b:24s} {c[b]:4d} rows   {eur[b]:12.2f} EUR")
    print('written:', path)

def classify_files(missing_path, ledger_path, workdir, de_minimis_eur=DEFAULT_DE_MINIMIS_EUR):
    """Run the whole pipeline; return the path of the decision.csv it wrote."""
    missing = load_missing(missing_path)
    index = LedgerIndex(load_ledger(ledger_path))
    results = Classifier(missing, index, de_minimis_eur).run()
    overrides = apply_overrides(results, os.path.join(workdir, 'overrides.csv'))
    apply_status(results, load_applied(os.path.join(workdir, 'applied.txt')), overrides)
    out = os.path.join(workdir, 'decision.csv')
    write_decision(results, out)
    print_summary(results, len(missing), out)
    return out

def main(argv=None):
    parser = argparse.ArgumentParser(description='Classify CoinTracking missing transactions into decision.csv.')
    parser.add_argument('--missing', required=True, help='missing-transactions CSV export')
    parser.add_argument('--ledger', required=True, help='trade-table JSON export of the full ledger')
    parser.add_argument('--workdir', required=True, help='private directory: overrides.csv, applied.txt in; decision.csv out')
    parser.add_argument('--de-minimis-eur', type=float, default=DEFAULT_DE_MINIMIS_EUR,
                        help='value at tx date below which a row is de-minimis (default: %(default)s)')
    args = parser.parse_args(argv)
    if not os.path.isdir(args.workdir):
        parser.error(f'--workdir {args.workdir} is not a directory')
    classify_files(args.missing, args.ledger, args.workdir, args.de_minimis_eur)
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
