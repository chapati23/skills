#!/usr/bin/env python3
"""Shared helpers for missing_tx_classify.py: loaders, number parsing, ticker and chain
rules, small matching helpers, and the decision.csv writer.

The classifier imports this module; it has no command line of its own.
"""

from __future__ import annotations

import contextlib
import csv
import json
import os
import re
import tempfile
from collections import Counter, defaultdict
from datetime import datetime

from missing_tx_guard import DECISION_FIELDS, validate_decision, validate_overrides

DATE_FORMAT = '%d.%m.%Y %H:%M:%S'
# No check emits nft-purchase or lp-remove: an override row sets them after research. Keep them.
BUCKET_ORDER = ['duplicate-import', 'transfer-pair', 'ticker-variant-pair', 'intent-swap',
                'swap-and-bridge', 'nft-purchase', 'lp-remove', 'sibling-inherit',
                'spam', 'de-minimis', 'bridge-research', 'research-light-check',
                'research-full-evidence', 'research-hyperliquid']
# Columns the classifier reads from the "Missing Transactions" CSV export. "Fee Cur." is optional.
REQUIRED_COLUMNS = ['CT ID', 'Datum', 'Type', 'Amount', 'Fee', 'Cur.', 'Wert in EUR', 'Börse',
                    'Trade Gruppe', 'Kommentar', 'Trade ID', 'Treffer']
OPTIONAL_COLUMNS = ['Fee Cur.']
NUMBER_RE = re.compile(r'[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?')
HASH_RE = re.compile(r'(0x[0-9a-fA-F]{60,})')
# Solana trade IDs of the wallet import: <wallet-address>-<CUR>-<base58 signature, 80-90 chars>-<D|W|T>.
SOL_SIG_RE = re.compile(r'-([1-9A-HJ-NP-Za-km-z]{80,90})-[DWT]$')
# Imported free text that a spreadsheet could evaluate as a formula.
FORMULA_LEAD = ('=', '+', '-', '@', '\t', '\r')
# decision.csv columns that can hold imported text, directly or inside generated text. They are
# neutralised when the file is written. Amounts, CT IDs, dates, enums and the pair field are not.
FREE_TEXT_FIELDS = ('Cur', 'Börse', 'Trade Gruppe', 'Kommentar', 'Trade ID', 'Proposed action', 'Evidence')

# Wrapped and liquid-staking tokens count as their underlying asset when legs are matched.
WRAPS = {'CBETH': 'ETH', 'RETH': 'ETH', 'STETH': 'ETH', 'WAVAX': 'AVAX', 'WBERA': 'BERA',
         'WBNB': 'BNB', 'WBTC': 'BTC', 'WETH': 'ETH', 'WFTM': 'FTM', 'WMATIC': 'MATIC',
         'WPOL': 'POL', 'WSOL': 'SOL', 'WSTETH': 'ETH', 'WXDAI': 'XDAI'}
# Native coins per chain prefix of the wallet label. A prefix not listed counts as its own coin.
_ETH_L2 = ('AETH', 'BASE', 'ETH', 'LINEA', 'OP', 'SCROLL', 'ZKSYNC')
NATIVE = {**{p: {'ETH'} for p in _ETH_L2},
          'AVAX': {'AVAX'}, 'BERA': {'BERA'}, 'BSC': {'BNB'}, 'FTM': {'FTM'}, 'GNOSIS': {'XDAI'},
          'HYPE': {'HYPE'}, 'MATIC': {'MATIC', 'POL'}, 'POL': {'MATIC', 'POL'}, 'SOL': {'SOL'},
          'SONIC': {'S'}}

# Ledger type strings of the trade-table JSON export. Observed in practice: Trade, Deposit,
# Withdrawal, Spend, Expense (non taxable), Other Expense, Swap (non taxable), Airdrop (non taxable),
# Income (non taxable), Reward / Bonus, Staking, Income, Other Income. Accepted but not verified:
# Gift, Gift Received, Donation, Lost, Stolen, Mining, Interest Income, Airdrop, Einzahlung,
# Auszahlung. Fail closed: a ledger with none of them stops the run.
TYPE_DIRECTION = {'Deposit': 'in', 'Einzahlung': 'in', 'Withdrawal': 'out', 'Auszahlung': 'out'}
PLAIN_OUT_TYPES = {'Withdrawal', 'Auszahlung'}
# Income-like types that a one-sided deposit may inherit (no two-sided swap types).
CLASSIFIED_GOOD = {'Airdrop (non taxable)', 'Income (non taxable)', 'Reward / Bonus', 'Staking',
                   'Income', 'Other Income'}
KNOWN_TYPES = set(TYPE_DIRECTION) | CLASSIFIED_GOOD | {
    'Trade', 'Spend', 'Expense (non taxable)', 'Other Expense', 'Swap (non taxable)', 'Donation',
    'Gift', 'Gift Received', 'Lost', 'Stolen', 'Airdrop', 'Mining', 'Interest Income'}


def chain_of(exch):
    """Chain prefix of a wallet label; '' for an empty label."""
    exch = (exch or '').strip()
    if not exch:
        return ''
    b = re.search(r'\[(.+?)\]', exch)
    return b.group(1).upper() if b else exch.split()[0].upper()


def native_coins(chain):
    return NATIVE.get(chain, {chain}) if chain else set()


def base_sym(cur):
    return re.sub(r'\d+$', '', cur).upper()


def alias_sym(cur):
    if cur.upper().startswith('N-'):  # NFT ids: never strip digits
        return cur.upper()
    return WRAPS.get(base_sym(cur), base_sym(cur))


def wrap_of(cur):
    return WRAPS.get(cur.upper(), cur.upper())


def fee_applies(fee_cur, cur):
    """A fee is subtracted only when it is paid in the transferred asset or its wrap alias."""
    fc = (fee_cur or '').strip().upper()
    return not fc or fc == cur.upper() or wrap_of(fc) == wrap_of(cur)


def tx_key(tradeid):
    """Transaction key of a trade ID: an EVM 0x hash in lower case, or a Solana signature with its
    case kept (base58 is case-sensitive); None for any other trade ID."""
    if not isinstance(tradeid, str):
        return None
    mm = HASH_RE.search(tradeid)
    if mm:
        return mm.group(1).lower()
    sig = SOL_SIG_RE.search(tradeid)
    if sig:
        return sig.group(1)
    return tradeid.lower() if tradeid.startswith('0x') and len(tradeid) > 60 else None


def neutral(text):
    """Prefix formula-leading imported text with an apostrophe for spreadsheet safety."""
    return "'" + text if text and text.startswith(FORMULA_LEAD) else text


def parse_number(text, field, where):
    """Parse a dot-decimal number; '' gives None. Exit with a message on any other format."""
    s = (text or '').strip()
    if not s:
        return None
    if not NUMBER_RE.fullmatch(s):
        raise SystemExit(f"{where}: {field} {s!r} has an unsupported number format. Expected a dot as the "
                         "decimal separator and no thousands separator (for example 1234.5 or -0.25). "
                         "Export with that number format; the classifier does not guess a locale.")
    return float(s)


def load_missing(path):
    with open(path, encoding='utf-8-sig', newline='') as f:
        reader = csv.DictReader(f, delimiter=';')
        header = reader.fieldnames or []
        absent = [c for c in REQUIRED_COLUMNS if c not in header]
        if absent:
            raise SystemExit(f"{path}: missing column(s) {absent}. Expected the Missing Transactions export "
                             f"columns {REQUIRED_COLUMNS} (optional: {OPTIONAL_COLUMNS}); found {header}.")
        rows = [(reader.line_num, m) for m in reader]
    missing = []
    for n, m in rows:
        if not any(v.strip() for v in m.values() if isinstance(v, str)):
            continue  # a row of empty fields
        missing.append(m)
        where = f"{os.path.basename(path)} row {n} (CT ID {m['CT ID']})"
        amt = parse_number(m['Amount'], 'Amount', where)
        if amt is None:
            raise SystemExit(f'{where}: Amount is empty')
        fee = parse_number(m['Fee'], 'Fee', where) or 0.0
        eur = parse_number(m['Wert in EUR'], 'Wert in EUR', where)
        m['_amt'] = abs(amt)
        m['_fee'] = abs(fee) if fee_applies(m.get('Fee Cur.'), m['Cur.']) else 0.0
        m['_eur'] = None if eur is None else abs(eur)  # None: unpriced, not zero
        try:
            m['_dt'] = datetime.strptime(m['Datum'], DATE_FORMAT)
        except ValueError:
            raise SystemExit(f"{where}: Datum {m['Datum']!r} is not dd.mm.yyyy HH:MM:SS") from None
        m['_bucket'] = None
        m['_chain'] = chain_of(m['Börse'])
        m['_alias'] = alias_sym(m['Cur.'])
        m['_notes'] = []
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


def lnum(v):
    """A ledger amount as float, or None."""
    try:
        return None if v is None else float(v)
    except (TypeError, ValueError):
        return None


def _cur(v):
    return v if isinstance(v, str) and v and v != 'null' else None


class LedgerIndex:
    """Lookups over the full ledger: rows by tx hash, types and disposals per ticker, prices."""

    def __init__(self, ledger):
        types = Counter(str(t.get('type')) for t in ledger)
        if ledger and not KNOWN_TYPES & set(types):
            found = ', '.join(f'{k!r} ({n})' for k, n in types.most_common(10))
            raise SystemExit(f'ledger: no row has a type this script knows; found {found}. Expected '
                             "CoinTracking type names such as 'Trade', 'Deposit', 'Withdrawal' (or the "
                             "German 'Einzahlung', 'Auszahlung'); see KNOWN_TYPES in missing_tx_common.py.")
        unit_prices = defaultdict(list)
        self.by_hash = defaultdict(list)
        self.cur_types = defaultdict(Counter)        # cur -> Counter(type)
        self.cur_disposals = defaultdict(int)        # exact ticker sold or given away
        self.alias_disposals = defaultdict(int)      # the same over the alias symbol (variants, wraps)
        self.acquisitions = defaultdict(list)        # alias -> rows with the token on the buy side
        self.tradeids = {t.get('tradeid') for t in ledger if t.get('tradeid')}
        for t in ledger:
            h = tx_key(t.get('tradeid'))
            if h:
                self.by_hash[h].append(t)
            buy, sell = _cur(t.get('buy_cur')), _cur(t.get('sell_cur'))
            if buy:
                self.cur_types[buy][t.get('type')] += 1
                self.acquisitions[alias_sym(buy)].append(t)
            # Disposal: the token on the sell side of any row that is not a plain transfer out.
            if sell and t.get('type') not in PLAIN_OUT_TYPES:
                self.cur_disposals[sell] += 1
                self.alias_disposals[alias_sym(sell)] += 1
            for side, cur in (('buy', buy), ('sell', sell)):
                amt, val = lnum(t.get(f'{side}_amount')), lnum(t.get(f'{side}_value_in_fiat'))
                if amt and val and cur and abs(amt) > 1e-9:
                    unit_prices[cur].append(abs(val) / abs(amt))
        self.med_price = {c: sorted(v)[len(v) // 2] for c, v in unit_prices.items() if v}

    def other_acquisitions(self, grp, missing_tids):
        """Ledger rows that acquire the group's ticker (exact or alias), other than the group's own rows.

        A group row is matched to its ledger copy by Trade ID. A row whose Trade ID is not in the
        ledger takes one ledger deposit of its exact ticker, wallet and amount that is not on the
        missing list. Every other acquisition counts, including rows of other missing-list groups.
        """
        own = {g['Trade ID'] for g in grp if g['Trade ID']}
        rows = [t for t in self.acquisitions.get(grp[0]['_alias'], []) if t.get('tradeid') not in own]
        for g in grp:
            if g['Trade ID'] and g['Trade ID'] in self.tradeids:
                continue
            twin = next((t for t in rows if TYPE_DIRECTION.get(t.get('type')) == 'in'
                         and t.get('tradeid') not in missing_tids and t.get('exchange') == g['Börse']
                         and same_ticker(t, 'buy', g) and leg_matches(t, 'buy', g)), None)
            if twin is not None:
                rows.remove(twin)
        return rows


def acquisitions_note(cur, others):
    types = Counter(str(t.get('type')) for t in others)
    return (f"other acquisitions of {cur} (exact or alias) in the ledger: {len(others)} "
            f"({', '.join(f'{k} {n}' for k, n in types.most_common())})")


VARIANT_ACTION = ('Explorer work (Phase 2): possible ticker variant; verify the contract '
                  '(references/chains.md), then relabel; never delete')
ALIAS_DUP_ACTION = ('Explorer work (Phase 2): possible ticker variant or two real receipts: verify the contract '
                    'address (references/chains.md); never delete on an alias match')


def no_spam_action(cur):
    return (f'the book holds other acquisitions of {cur}: do not mark the ticker as spam (that deletes every '
            'row of it); delete only individually verified dust rows')


def de_minimis_action(m, alias, others):
    """Action for a row under the de-minimis value; Als Spam markieren only without other acquisitions."""
    if m['Type'] != 'Deposit':
        return 'Sonstige Gebühr or leave; value immaterial'
    if alias:
        return f'Airdrop (steuerfrei) (has {alias} later disposals — keep, do NOT delete)'
    act = 'Airdrop (steuerfrei), comment "Airdrop ohne Gegenleistung"; '
    if others:
        return act + no_spam_action(m['Cur.'])
    return act + ('if clearly junk, Als Spam markieren (that deletes every row of the ticker and of any other ticker of its contract; the book holds no '
                  'other acquisition of it; backup first)')


def pattern_c_actions(w):
    """Swap-and-bridge actions (Pattern C): the withdrawal's and the arrival deposit's."""
    w_act = (f"Pattern C (references/transfer-patterns.md): edit this withdrawal into a Trade (sell "
             f"{w['Amount'].lstrip('+-')} {w['Cur.']}, buy the gross swap output from explorer evidence; keep "
             f"its timestamp and network fee), not a second row: a kept withdrawal plus a Trade debits "
             f"{w['Cur.']} twice. Then insert the bridge-out withdrawal of the bridged asset one second "
             f"later (gross amount, bridge fee in the fee field, trade group Bridge, on {w['Börse']}).")
    d_act = (f"Keep this arrival deposit: it pairs with the bridge-out inserted for CT {w['CT ID']} "
             f"(Pattern C, references/transfer-patterns.md)")
    return w_act, d_act


def load_overrides(path):
    """Read <workdir>/overrides.csv after the guard checked it; a missing file gives {}."""
    if not os.path.exists(path):
        return {}
    validate_overrides(path)
    with open(path, encoding='utf-8-sig', newline='') as f:
        rows = [o for o in csv.DictReader(f, delimiter=';') if any((v or '').strip() for v in o.values())]
    return {o['CT ID']: o for o in rows}


def eur_text(m):
    return 'EUR unknown (blank Wert in EUR)' if m['_eur'] is None else f"EUR {m['_eur']:.2f}"


def priced(*rows):
    return all(r['_eur'] is not None and r['_eur'] > 0 for r in rows)


def seconds(w, d):
    return (d['_dt'] - w['_dt']).total_seconds()


def close(a, b, bound=0.005):
    return abs(a - b) / max(a, b, 1e-9) < bound


def leg_matches(t, side, m):
    """The ledger row's side carries the row's alias ticker and amount (within 0.5 %)."""
    amt, cur = lnum(t.get(f'{side}_amount')), t.get(f'{side}_cur')
    if amt is None or not isinstance(cur, str) or cur in ('', 'null') or alias_sym(cur) != m['_alias']:
        return False
    return close(abs(amt), m['_amt'])


def same_ticker(t, side, m):
    """The ledger row's side carries the row's exact ticker (letter case ignored), not only its alias."""
    return (_cur(t.get(f'{side}_cur')) or '').upper() == m['Cur.'].upper()


def short(t):
    return f"{t.get('exchange')} ({t.get('type')}, tradeid {str(t.get('tradeid'))[:40]}…)"


def ids(rows):
    return ', '.join(sorted({r['CT ID'] for r in rows}, key=lambda s: (len(s), s)))


def keep_best(best, key, score, row):
    cur = best.get(key)
    if cur is None or score < cur[0] - 1e-12:
        best[key] = (score, [row])
    elif abs(score - cur[0]) <= 1e-12:
        cur[1].append(row)


def mutual_pairs(wds, best_w, best_d, same_wallet):
    """Pairs whose best cross-wallet candidates are mutual and unique, and the competing groups.
    A same-wallet candidate (a refund or a round trip) competes too: its group pairs nothing."""
    pairs, ties = [], []
    for w in wds:
        if w['CT ID'] not in best_w:
            continue
        s, ds = best_w[w['CT ID']]
        ws = best_d[ds[0]['CT ID']][1]
        if len(ds) > 1:
            group = [w, *ds]
        elif len(ws) > 1:
            group = [ds[0], *ws]
        elif ws[0] is w:
            group = [w, ds[0]]
        else:
            continue
        local = [o for r in group for _, o in same_wallet.get(r['CT ID'], [])]
        if len(group) == 2 and not local:
            pairs.append((w, ds[0], s))
        else:
            ties.append(group + local)
    return pairs, ties


REPAIRED_ACTION = "The override changed this row's pair: give the row its own action in overrides.csv"


def override_fields(o, base, evidence, pair):
    """Action, evidence and confidence of a row that an override claims. A non-empty override field
    wins. An empty one keeps the mechanical value only while the pair stays the mechanical one,
    because a mechanical text can name the old partner."""
    old = base.get('Paired with CT ID', '')
    if old != pair:
        base = {'Proposed action': REPAIRED_ACTION, 'Evidence': f"mechanical result {base.get('Bucket') or 'none'}"
                + (f', paired with CT {old}' if old else '') + '; replaced by the override'}
    return (o['Proposed action'] or base.get('Proposed action', ''), evidence or base.get('Evidence', ''),
            o['Confidence'] or base.get('Confidence', ''))


def orphan_note(old, new):
    """Evidence for a row whose mechanical partner an override claimed."""
    now = f"now pairs with {'CT ' + new if new.isdigit() else new}" if new else 'is now un-paired'
    return f'its mechanical partner CT {old} {now} by an override; this row needs its own verdict'


def variant_action(w, d):
    """Action for two different tickers with one alias, and whether confidence is capped at medium."""
    a, b = w['Cur.'], d['Cur.']
    digit = a.upper() != base_sym(a) or b.upper() != base_sym(b)
    wrap = base_sym(a) != base_sym(b)
    parts = []
    if digit:
        parts.append(f'Verify the contract address first (references/chains.md), then relabel ({a} vs {b}) '
                     'so the legs pair')
    if wrap:
        parts.append(f'Pattern A (references/transfer-patterns.md): align the ticker ({a} vs {b}) so the legs '
                     'pair AND insert a Swap (steuerfrei) for the wrap or unwrap')
    if not (digit or wrap):  # the tickers differ only in letter case
        parts.append(f'Verify the contract address first (references/chains.md), then relabel so the tickers '
                     f'match ({a} vs {b})')
    return '; '.join(parts), digit or not wrap


def apply_status(results, applied, adjudicated):
    # applied: done in CoinTracking; adjudicated: the row has its own override; open: needs work
    for r in results:
        r['Status'] = 'applied' if r['CT ID'] in applied else 'adjudicated' if r['CT ID'] in adjudicated else 'open'


def write_decision(results, path):
    """Sort, neutralise the free text, write to a temporary file, validate it, then replace decision.csv."""
    rank = {b: i for i, b in enumerate(BUCKET_ORDER)}
    results.sort(key=lambda r: (rank.get(r['Bucket'], 99), r['Cur'], datetime.strptime(r['Datum'], DATE_FORMAT)))
    rows = [{**r, **{k: neutral(r[k]) for k in FREE_TEXT_FIELDS}} for r in results]
    fd, tmp = tempfile.mkstemp(prefix='.decision-', suffix='.csv.tmp', dir=os.path.dirname(os.path.abspath(path)))
    try:
        with os.fdopen(fd, 'w', encoding='utf-8', newline='') as f:
            wtr = csv.DictWriter(f, fieldnames=DECISION_FIELDS, delimiter=';')
            wtr.writeheader()
            wtr.writerows(rows)
        validate_decision(tmp)
        os.replace(tmp, path)
    except SystemExit as e:
        with contextlib.suppress(OSError):
            os.remove(tmp)
        raise SystemExit(str(e.code).replace(os.path.basename(tmp), 'new decision.csv (not written)')) from None
    except BaseException:
        with contextlib.suppress(OSError):
            os.remove(tmp)
        raise


def print_summary(results, total, path):
    print(f"rows classified: {len(results)} / {total} (guard: OK)")
    c, eur = Counter(r['Bucket'] for r in results), defaultdict(float)
    for r in results:
        eur[r['Bucket']] += float(r['EUR at date'] or 0)
    for b in (b for b in BUCKET_ORDER if c.get(b)):
        print(f"  {b:24s} {c[b]:4d} rows   {eur[b]:12.2f} EUR (unpriced rows count 0)")
    print('written:', path)
