#!/usr/bin/env python3
"""Offline classifier for the CoinTracking missing-transactions list.

    python3 missing_tx_classify.py --missing <missing-transactions.csv> \
        --ledger <trade-table.json> --workdir <dir> [--de-minimis-eur N]

--missing is the "Missing Transactions" CSV export (semicolon, UTF-8 with BOM,
dot as the decimal separator, no thousands separator); --ledger is the
trade-table JSON export of the full ledger ({"trades": [...]}).
Optional: <dir>/overrides.csv (row verdicts that win over every check) and
<dir>/applied.txt (one CT ID per line, "#" comments: rows already applied).
Writes <dir>/decision.csv, the approval-gate artifact, through a temporary
file that the schema guard validates first. Never writes to CoinTracking.
Use a private working directory outside the skill.
"""

from __future__ import annotations

import argparse
import copy
import os
from collections import Counter, defaultdict
from datetime import timedelta

from missing_tx_common import BUCKET_ORDER  # noqa: F401 (re-exported for callers and tests)
from missing_tx_common import (ALIAS_DUP_ACTION, CLASSIFIED_GOOD, TYPE_DIRECTION, VARIANT_ACTION, LedgerIndex,
                               acquisitions_note, alias_sym, apply_status, close, de_minimis_action, eur_text, ids,
                               keep_best, leg_matches, load_applied, load_ledger, load_missing, load_overrides,
                               mutual_pairs, native_coins, no_spam_action, orphan_note, override_fields,
                               pattern_c_actions, print_summary, priced, same_ticker, seconds, short, tx_key,
                               variant_action, write_decision)

DEFAULT_DE_MINIMIS_EUR = 5.0
FULL_EVIDENCE_EUR = 50.0
WINDOW = (-24 * 3600, 48 * 3600)   # deposit time minus withdrawal time, in seconds
NEAR_BOUND = 0.02                  # residual bound of the near-match and Treffer checks
PARTNER_ACTION = 'Partner leg of CT {}: follow that row; give this row its own override if its action differs'


class Classifier:
    """Runs the checks in a fixed order; the first check that claims a row wins.

    Overrides claim their rows, and the partners that they name, before any check.
    """

    def __init__(self, missing, index, de_minimis_eur=DEFAULT_DE_MINIMIS_EUR, overrides=None, baseline=None):
        self.missing = missing
        self.ix = index
        self.de_minimis_eur = de_minimis_eur
        self.overrides = overrides or {}
        self.baseline = baseline or {}   # CT ID -> mechanical result, for empty override fields
        self.missing_tids = {m['Trade ID'] for m in missing if m['Trade ID']}
        self.unknown_overrides = []
        self.results = []

    def mark(self, m, bucket, action, evidence, confidence, pair=''):
        m['_bucket'] = bucket
        self.results.append({
            'CT ID': m['CT ID'], 'Datum': m['Datum'], 'Type': m['Type'], 'Amount': m['Amount'],
            'Cur': m['Cur.'], 'EUR at date': '' if m['_eur'] is None else f"{m['_eur']:.2f}",
            'Börse': m['Börse'], 'Trade Gruppe': m['Trade Gruppe'],
            'Kommentar': m['Kommentar'], 'Trade ID': m['Trade ID'], 'Bucket': bucket,
            'Proposed action': action, 'Evidence': evidence, 'Confidence': confidence, 'Paired with CT ID': pair,
        })

    def research(self, m, *notes, action='Explorer work (Phase 2)'):
        tier = 'full-evidence' if m['_eur'] is None or m['_eur'] >= FULL_EVIDENCE_EUR else 'light-check'
        self.mark(m, f'research-{tier}', action, '; '.join([eur_text(m), *notes, *m['_notes']]), '')

    def open_rows(self, typ=None):
        return [m for m in self.missing if not m['_bucket'] and (typ is None or m['Type'] == typ)]

    def mark_pair(self, w, d, bucket, action, evidence, confidence, d_action=None):
        self.mark(w, bucket, action, evidence, confidence, d['CT ID'])
        self.mark(d, bucket, d_action or action, evidence, confidence, w['CT ID'])

    def run(self):
        self.apply_overrides()
        for check in (self.hyperliquid, self.duplicates, self.exact_pairs, self.intent_swaps,
                      self.treffer_pairs, self.near_pairs, self.swap_and_bridge, self.siblings,
                      self.spam, self.bridge_research, self.de_minimis, self.residual):
            check()
        return self.results

    def apply_overrides(self):
        rows = {m['CT ID']: m for m in self.missing}
        self.unknown_overrides = sorted((c for c in self.overrides if c not in rows), key=lambda s: (len(s), s))
        partners = {}
        for cid, o in self.overrides.items():
            p = o['Paired with CT ID']
            if cid in rows and p in rows and p not in self.overrides:
                if p in partners:
                    raise SystemExit(f'overrides.csv: CT {partners[p]} and CT {cid} both pair with CT {p}; '
                                     f'give CT {p} its own override row')
                partners[p] = cid
        for cid, o in self.overrides.items():
            if cid in rows:
                self.mark_override(rows[cid], o, o['Evidence'], o['Paired with CT ID'])
        for p, cid in partners.items():
            o, base = self.overrides[cid], self.baseline.get(p, {})
            ev = f'paired by the override of CT {cid}' + (f"; {o['Evidence']}" if o['Evidence'] else '')
            own = base.get('Bucket') == o['Bucket'] and base.get('Paired with CT ID') == cid
            act = base.get('Proposed action') if own else PARTNER_ACTION.format(cid)
            self.mark_override(rows[p], {**o, 'Proposed action': act}, ev, cid)
        # A row whose mechanical partner an override claimed loses that pairing: research, no link.
        claimed = {r['CT ID']: r['Paired with CT ID'] for r in self.results}
        for m in self.open_rows():
            old = self.baseline.get(m['CT ID'], {}).get('Paired with CT ID', '')
            if old in claimed:
                self.research(m, orphan_note(old, claimed[old]))

    def mark_override(self, m, o, evidence, pair):
        # The pair field is authoritative even when empty: an override can un-pair a row.
        act, ev, conf = override_fields(o, self.baseline.get(m['CT ID'], {}), evidence, pair)
        self.mark(m, o['Bucket'], act, ev, conf, pair)

    def hyperliquid(self):
        # CoinTracking's generic address importer has no Hyperliquid L1 awareness and can book
        # perp position changes, builder-market fills and funding as spot deposits and
        # withdrawals. No mechanical bucket is trustworthy for these rows.
        for m in self.open_rows():
            if m['_chain'] == 'HYPE' or m['Börse'].startswith('HYPE'):
                self.mark(m, 'research-hyperliquid',
                          'Phase 2: resolve via app.hyperliquid.xyz portfolio/explorer — the importer can book '
                          'L1 perp activity as spot transfers', f'Hyperliquid ledger row; {eur_text(m)} at date', '')

    def missing_copies(self):
        # R1: copies of one transaction that are all on the missing list: never delete all of them.
        groups = defaultdict(list)
        for m in self.open_rows():
            h = tx_key(m['Trade ID'])
            if h:
                groups[(h, m['Börse'], m['Type'], m['_alias'])].append(m)
        for grp in groups.values():
            grp.sort(key=lambda m: m['_amt'])
            cluster = [grp[0]]
            for m in grp[1:] + [None]:
                if m is not None and close(m['_amt'], cluster[-1]['_amt']):
                    cluster.append(m)
                    continue
                if len(cluster) > 1:
                    self.mark_copies(cluster)
                cluster = [m]

    def mark_copies(self, cluster):
        # Only copies with the same exact ticker are duplicates; an alias-only match can be a
        # ticker variant or two real receipts in one transaction.
        by_cur = defaultdict(list)
        for c in cluster:
            by_cur[c['Cur.'].upper()].append(c)
        for same in (s for s in by_cur.values() if len(s) > 1):
            word = 'exactly one of' if len(same) == 2 else 'all but one of'
            act = f"Delete {word} {ids(same)}; keep the automatic job's row (compare Importiert von)"
            for c in same:
                others = ids(x for x in same if x is not c)
                self.mark(c, 'duplicate-import', act, f'same tx hash, wallet, ticker and amount as CT {others}, '
                          'which is also on the missing list', 'medium')
        for c in (c for c in cluster if not c['_bucket']):
            others = ', '.join(f"CT {x['CT ID']} ({x['Cur.']})" for x in cluster if x is not c)
            self.research(c, f"same tx hash, wallet, type and amount as {others}, alias ticker only",
                          action=ALIAS_DUP_ACTION)

    def duplicates(self):
        # Same on-chain hash. A duplicate is the same type on the same wallet; a counterpart is the
        # opposite transfer direction on another wallet. Anything else goes to research.
        self.missing_copies()
        for m in self.open_rows():
            h = tx_key(m['Trade ID'])
            if not h or m['Type'] not in TYPE_DIRECTION:
                continue
            inward = TYPE_DIRECTION[m['Type']] == 'in'
            own, opp = ('buy', 'sell') if inward else ('sell', 'buy')
            same_type, variants, other_type, other_wallet, counterparts, variant_cps = [], [], [], [], [], []
            for t in self.ix.by_hash.get(h, []):
                if t.get('tradeid') in self.missing_tids:
                    continue  # rows on the missing list are matched by the other checks
                here = t.get('exchange') == m['Börse']
                if leg_matches(t, own, m):
                    if not here:
                        other_wallet.append(t)
                    elif TYPE_DIRECTION.get(t.get('type')) == TYPE_DIRECTION[m['Type']]:
                        (same_type if same_ticker(t, own, m) else variants).append(t)
                    else:
                        other_type.append(t)
                elif (not here and TYPE_DIRECTION.get(t.get('type')) == ('out' if inward else 'in')
                      and leg_matches(t, opp, m)):
                    (counterparts if same_ticker(t, opp, m) else variant_cps).append(t)
            if same_type:
                ev = '; '.join(f"dup ledger row {short(t)}" for t in same_type[:2])
                self.mark(m, 'duplicate-import', 'Delete redundant row (check Importiert von in UI: keep job_*)',
                          f'same tx hash, type, wallet, ticker and amount in the ledger; {ev}', 'high')
            elif variants:
                self.research(m, f"same tx hash, type, wallet and amount in the ledger under {variants[0].get(own + '_cur')}, "
                                 f'alias ticker only: {short(variants[0])}', action=ALIAS_DUP_ACTION)
            elif len(counterparts) == 1:
                self.mark(m, 'transfer-pair', 'Counterpart exists on the other wallet — pair the legs '
                          '(timestamp/exchange kept them apart)',
                          f'opposite leg with the same tx hash, ticker and amount: {short(counterparts[0])}', 'high')
            elif counterparts:
                self.mark(m, 'transfer-pair', 'Several possible counterparts on other wallets — pick one on the '
                          'explorer, then pair the legs', 'competing ledger rows: '
                          + '; '.join(short(t) for t in counterparts[:3]), 'medium')
            elif len(variant_cps) == 1:
                t = variant_cps[0]
                other = {'Cur.': t.get(opp + '_cur')}
                act, capped = variant_action(*((other, m) if inward else (m, other)))
                self.mark(m, 'ticker-variant-pair', act, f"opposite leg with the same tx hash and amount under "
                          f"{other['Cur.']}, alias ticker only: {short(t)}", 'medium' if capped else 'high')
            elif variant_cps:
                self.research(m, 'several opposite legs with the same tx hash under other tickers: '
                              + '; '.join(short(t) for t in variant_cps[:3]), action=VARIANT_ACTION)
            elif other_type:
                self.research(m, f'the same wallet has a {other_type[0].get("type")} row with the same hash and '
                                 f'amount ({short(other_type[0])}): likely the swap itself, not a duplicate to delete')
            elif other_wallet:
                self.research(m, f'same direction, same hash and amount on another wallet: {short(other_wallet[0])}; '
                                 'a double import or a wrong wallet, not a transfer counterpart')

    def match(self, score):
        """Pair open withdrawals and deposits on different wallets whose best candidates are
        mutual and unique and have no same-wallet candidate. score(w, d) gives a number (lower is
        better) or None."""
        wds, dps = self.open_rows('Withdrawal'), self.open_rows('Deposit')
        best_w, best_d, same_wallet = {}, {}, defaultdict(list)
        for w in wds:
            for d in dps:
                if not WINDOW[0] <= seconds(w, d) <= WINDOW[1]:
                    continue
                s = score(w, d)
                if s is None:
                    continue
                if w['Börse'] == d['Börse']:
                    same_wallet[w['CT ID']].append((w, d))
                    same_wallet[d['CT ID']].append((d, w))
                    continue
                keep_best(best_w, w['CT ID'], s, d)
                keep_best(best_d, d['CT ID'], s, w)
        return (*mutual_pairs(wds, best_w, best_d, same_wallet), same_wallet)

    def settle(self, label, ties, same_wallet):
        """Send ties and same-wallet in-and-out rows of one check to research."""
        for group in ties:
            local = any(r['CT ID'] in same_wallet for r in group)
            note = '; a same-wallet in-and-out competes: round trip or transfer, check the explorer' if local else ''
            for r in (r for r in group if not r['_bucket']):
                self.research(r, f'ambiguous {label}: competing rows CT {ids(group)}; not picked by row order{note}')
        for links in same_wallet.values():
            m = links[0][0]
            if not m['_bucket']:
                self.research(m, f'same wallet in-and-out ({label}) with CT {ids(o for _, o in links)}: '
                                 'a pass-through or round trip, not a transfer')

    def exact_pairs(self):
        # An amount identical to 8 dp (or identical after the fee) on the same ticker is a
        # stronger transfer signal than any near-match. Taking these pairs first stops an
        # intent-swap coincidence from stealing them: CoinTracking's own near-match can
        # cross-wire an intent swap with a transfer.
        def score(w, d):
            if d['Cur.'] != w['Cur.']:
                return None
            exact = abs(w['_amt'] - d['_amt']) < 1e-8
            return 0.0 if exact or (w['_fee'] and abs(w['_amt'] - w['_fee'] - d['_amt']) < 1e-8) else None
        pairs, ties, same_wallet = self.match(score)
        for w, d, _s in pairs:
            after_fee = abs(w['_amt'] - d['_amt']) >= 1e-8
            ev = (f"amounts identical to 8 dp{' after fee' if after_fee else ''}; "
                  f"Δt {timedelta(seconds=abs(seconds(w, d)))}; {w['Börse']} → {d['Börse']}")
            self.mark_pair(w, d, 'transfer-pair', 'Pair legs: exact amount match — timestamps/exchanges kept them apart',
                           ev, 'high')
        self.settle('exact match', ties, same_wallet)

    def intent_swaps(self):
        # Intent swaps (CoW Swap style) settle in two transactions: the sell token leaves the
        # wallet and the buy token arrives minutes later in a separate transaction. Signature:
        # same wallet, different asset, minutes apart, and EUR values at date that agree.
        # A transfer of one asset cannot fake that value parity.
        for w in self.open_rows('Withdrawal'):
            best = None
            for d in self.open_rows('Deposit'):
                if not w['Börse'] or d['Börse'] != w['Börse'] or d['_alias'] == w['_alias'] or not priced(w, d):
                    continue
                dt = seconds(w, d)
                if not -120 <= dt <= 45 * 60:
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
        # CoinTracking's own near-match ("Treffer") pairs: same alias ticker, other wallet, and a
        # residual under the near-match bound.
        groups = defaultdict(list)
        for m in self.missing:
            if m['Treffer']:
                groups[m['Treffer']].append(m)
        for tr, grp in groups.items():
            if len(grp) != 2 or any(x['_bucket'] for x in grp):
                continue
            w = next((x for x in grp if x['Type'] == 'Withdrawal'), None)
            d = next((x for x in grp if x['Type'] == 'Deposit'), None)
            if not (w and d):
                continue
            diff = w['_amt'] - w['_fee'] - d['_amt']
            rel = abs(diff) / max(d['_amt'], 1e-9)
            ev = f"CT near-match {tr}; withdrawal-fee-deposit residual {diff:+.8f} ({rel*100:.4f}%); Δt {(d['_dt']-w['_dt'])}"
            if w['Börse'] == d['Börse']:
                for x in (w, d):
                    self.research(x, f'same wallet in-and-out: {ev}; a pass-through or round trip, not a transfer')
            elif w['_alias'] != d['_alias'] or rel >= NEAR_BOUND:
                for x in (w, d):
                    x['_notes'].append(f'{ev}: not paired (ticker or residual differs)')
            else:
                self.mark_alias_pair(w, d, 'Pair legs: fix the timestamp so the matcher links them (see evidence)',
                                     ev, 'high' if rel < 0.005 else 'medium')

    def mark_alias_pair(self, w, d, action, ev, conf):
        """Pair two legs with one alias ticker: a plain transfer pair only when the tickers are equal."""
        if d['Cur.'] == w['Cur.']:
            self.mark_pair(w, d, 'transfer-pair', action, ev, conf)
            return
        act, capped = variant_action(w, d)
        self.mark_pair(w, d, 'ticker-variant-pair', act, ev, 'medium' if capped else conf)

    def near_pairs(self):
        # Generic all-pairs fee-difference scan over the alias ticker, window -24 h / +48 h.
        def score(w, d):
            if d['_alias'] != w['_alias']:
                return None
            rel = abs(w['_amt'] - w['_fee'] - d['_amt']) / max(d['_amt'], 1e-9)
            return rel if rel < NEAR_BOUND else None
        pairs, ties, same_wallet = self.match(score)
        for w, d, rel in pairs:
            conf = 'high' if rel < 0.003 else 'medium'
            ev = f"withdrawal-fee vs deposit residual {rel*100:.4f}%; Δt {timedelta(seconds=seconds(w, d))}; {w['Börse']} → {d['Börse']}"
            self.mark_alias_pair(w, d, 'Pair legs: timestamps/exchanges kept them apart', ev, conf)
        self.settle('near match', ties, same_wallet)

    def swap_and_bridge(self):
        # Different asset, different chain, 0 to 20 minutes apart, known EUR values within 10 %,
        # and exactly one candidate on each side.
        wds, dps = self.open_rows('Withdrawal'), self.open_rows('Deposit')
        cands_w, cands_d = defaultdict(list), defaultdict(list)
        for w in wds:
            for d in dps:
                if not (w['_chain'] and d['_chain']) or d['_chain'] == w['_chain'] or d['_alias'] == w['_alias']:
                    continue
                if not 0 <= seconds(w, d) <= 20 * 60 or not priced(w, d):
                    continue
                if abs(w['_eur'] - d['_eur']) / max(w['_eur'], d['_eur']) <= 0.10:
                    cands_w[w['CT ID']].append(d)
                    cands_d[d['CT ID']].append(w)
        for w in wds:
            ds = cands_w.get(w['CT ID'], [])
            if len(ds) != 1 or len(cands_d[ds[0]['CT ID']]) != 1:
                continue
            d = ds[0]
            ev = (f"cross-chain orphan pair: {w['Cur.']} out of {w['Börse']}, {d['Cur.']} into {d['Börse']} "
                  f"{timedelta(seconds=seconds(w, d))} later")
            w_act, d_act = pattern_c_actions(w)
            self.mark_pair(w, d, 'swap-and-bridge', w_act, ev, 'medium', d_act)

    def siblings(self):
        # Only low-value priced deposits where the token's income-like history clearly dominates.
        # Other rows go to research with the sibling note attached as evidence.
        for m in self.open_rows('Deposit'):
            types = self.ix.cur_types.get(m['Cur.'], Counter())
            good = {ty: n for ty, n in types.items() if ty in CLASSIFIED_GOOD}
            if not good:  # no classified history to inherit
                continue
            top = max(good, key=good.get)
            total = sum(types.values())
            dominant = good[top] >= 2 and good[top] / max(total, 1) >= 0.25
            note = f"{m['Cur.']} classified elsewhere: {dict(good)} of {total} typed entries"
            if m['_eur'] is not None and m['_eur'] < FULL_EVIDENCE_EUR and dominant:
                self.mark(m, 'sibling-inherit', f"Set type to '{top}' (inherit existing classification)", note, 'high')
            else:
                m['_notes'].append(note)

    def spam(self):
        groups = defaultdict(list)
        for m in self.open_rows('Deposit'):
            groups[m['Cur.']].append(m)
        for cur, grp in groups.items():
            # Dust of a chain's own native coin is likelier rewards than spam.
            if any(alias_sym(cur) in native_coins(g['_chain']) for g in grp):
                continue
            exact, alias = self.ix.cur_disposals.get(cur, 0), self.ix.alias_disposals.get(alias_sym(cur), 0)
            top = max(Counter(g['_amt'] for g in grp).values())
            repeated = len(grp) >= 3 and top >= 3
            worthless = all(g['_eur'] is not None and g['_eur'] < 0.01 for g in grp)
            nft_like = cur.upper().startswith('N-')
            only_deposits = self.ix.cur_types.get(cur, Counter()).get('Deposit', 0) == len(grp)
            would = worthless and (repeated or nft_like or (len(grp) >= 2 and only_deposits))
            ev = (f"{len(grp)} deposits of {cur}, every value known and below EUR 0.01: {worthless}, "
                  f"disposals in ledger: {exact} (alias {alias}), repeated identical: {repeated}")
            others = self.ix.other_acquisitions(grp, self.missing_tids) if would and alias == 0 else []
            if others:
                for g in grp:
                    self.research(g, ev, acquisitions_note(cur, others), action=no_spam_action(cur))
            elif would and alias == 0:
                for g in grp:
                    self.mark(g, 'spam', 'Als Spam markieren → confirm bulk delete (never sold, no other '
                              'acquisition of the ticker; check the other tickers of its contract; backup first)', ev, 'high')
            elif would and exact == 0:
                for g in grp:
                    self.research(g, ev, f'disposals only under a variant of {cur}', action=VARIANT_ACTION)
            elif nft_like and any(g['_eur'] is None for g in grp):
                for g in grp:
                    self.research(g, f'NFT {cur} with unknown value: never spam without evidence')
            elif repeated and not worthless:
                for g in grp:
                    self.research(g, f'{cur} repeated identical amount {top}x with real or unknown value: '
                                     'a recurring payout is not spam')

    def bridge_research(self):
        # A bridge-out with no counterpart: the destination chain may have no importer.
        for m in self.open_rows('Withdrawal'):
            txt = (m['Trade Gruppe'] + ' ' + m['Kommentar']).lower()
            if 'bridge' in txt or 'token out' in txt:
                self.mark(m, 'bridge-research', 'Trace destination chain; check Imports for an importer',
                          f"bridge-out marked but no counterpart found by any check; group/comment: {txt[:60]}", 'low')

    def de_minimis(self):
        limit = self.de_minimis_eur
        for m in self.open_rows():
            if m['_eur'] is None or m['_eur'] >= limit:
                continue
            exact, alias = self.ix.cur_disposals.get(m['Cur.'], 0), self.ix.alias_disposals.get(m['_alias'], 0)
            if m['Type'] == 'Deposit' and alias and not exact:
                self.research(m, f'disposals only under a variant of {m["Cur."]}', action=VARIANT_ACTION)
                continue
            others = self.ix.other_acquisitions([m], self.missing_tids) if m['Type'] == 'Deposit' and not alias else []
            if others:
                m['_notes'].append(acquisitions_note(m['Cur.'], others))
            self.mark(m, 'de-minimis', de_minimis_action(m, alias, others),
                      '; '.join([f"EUR {m['_eur']:.2f} at tx date < {limit:g}; disposals: {alias}", *m['_notes']]),
                      'medium')

    def residual(self):
        for m in self.open_rows():
            notes = ['no mechanical match']
            mp = self.ix.med_price.get(m['Cur.'])
            if m['_eur'] is not None and mp is not None and m['_amt'] > 1e-9:
                implied = m['_eur'] / m['_amt']
                if mp > 0 and (implied > 10 * mp or 0 < implied < mp / 10):
                    notes.append(f"SUSPECT PRICE FEED: implied {implied:.4f} EUR/unit vs ledger median {mp:.4f}")
            elif mp is None and m['_eur'] is not None and m['_eur'] > 1000:
                notes.append("SUSPECT PRICE FEED: no ledger price history for this token — verify before trusting the EUR value")
            self.research(m, *notes)



def classify_files(missing_path, ledger_path, workdir, de_minimis_eur=DEFAULT_DE_MINIMIS_EUR):
    """Run the whole pipeline; return the path of the decision.csv it wrote."""
    index = LedgerIndex(load_ledger(ledger_path))
    overrides_path = os.path.join(workdir, 'overrides.csv')
    overrides = load_overrides(overrides_path)
    missing = load_missing(missing_path)
    baseline = {}
    if overrides:  # mechanical values fill the empty fields of an override row
        baseline = {r['CT ID']: r for r in Classifier(copy.deepcopy(missing), index, de_minimis_eur).run()}
    clf = Classifier(missing, index, de_minimis_eur, overrides, baseline)
    results = clf.run()
    if clf.unknown_overrides:
        print(f"overrides for CT IDs that match no row in the export: {', '.join(clf.unknown_overrides)}")
    if os.path.exists(overrides_path):
        print(f"applied {len(overrides) - len(clf.unknown_overrides)} overrides from overrides.csv")
    else:
        print('no overrides.csv')
    apply_status(results, load_applied(os.path.join(workdir, 'applied.txt')), set(overrides))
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
