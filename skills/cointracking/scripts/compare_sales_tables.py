#!/usr/bin/env python3
"""Compare the sales tables of two CoinTracking tax reports.

Usage: compare_sales_tables.py <old.csv> <new.csv> [--limit AMOUNT]

Each file is the CSV download of a report's gains table (German interface:
`Gewinn- und Verlustbericht`, button `CSV Download`). The script groups the
rows by coin, sale date, sale account, type and holding period (`Short/Long`),
and prints each group whose gain differs by more than the limit (default
0.005, in the report currency) or whose sold amount differs. A sale that
moves from one holding period to the other shows as two groups. It also
prints each holding period whose total gain differs by more than the limit,
which catches many small differences that add up.

Exit 0: no such group and no such total. Exit 1: at least one. Exit 2: the tables cannot be
compared: a file is not a sales table of the German interface (missing
columns, a short line, or a number that is not written with a decimal
comma), or the two reports use different currencies.
"""

from __future__ import annotations

import argparse
import collections
import csv
import io
import re
import sys
from decimal import Decimal

# The currency of the three value columns is part of their names
# ("Kostenbasis in EUR"), so the columns are found by their prefix.
PLAIN = ("Anzahl", "Währung", "Verkaufsdatum", "Short/Long", "Typ")
PREFIXED = {
    "cost": "Kostenbasis in ",
    "proceeds": "Erlös in ",
    "gain": "Gewinn/Verlust in ",
    "account": "Verkauf /Ausgang",
}
GERMAN_NUMBER = re.compile(r"^-?(\d{1,3}(\.\d{3})+|\d+)(,\d+)?$")


def number(text: str) -> Decimal:
    text = text.replace("\xa0", "").replace(" ", "")
    if text in ("", "-"):
        return Decimal(0)
    if not GERMAN_NUMBER.match(text):
        raise ValueError("%r is not a number with a decimal comma" % text)
    return Decimal(text.replace(".", "").replace(",", "."))


def columns(path: str, head: list[str]) -> tuple[dict[str, int], str]:
    """Return the column positions and the report currency."""
    col = {}
    missing = []
    for name in PLAIN:
        if name in head:
            col[name] = head.index(name)
        else:
            missing.append(name)
    for key, prefix in PREFIXED.items():
        found = [i for i, h in enumerate(head) if h.startswith(prefix)]
        if found:
            col[key] = found[0]
        else:
            missing.append(prefix.strip() + " ...")
    if missing:
        raise ValueError("%s lacks the columns %s" % (path, ", ".join(missing)))
    currencies = {head[col[key]][len(PREFIXED[key]) :].strip() for key in ("cost", "proceeds", "gain")}
    if len(currencies) != 1:
        raise ValueError("%s names more than one currency: %s" % (path, ", ".join(sorted(currencies))))
    return col, currencies.pop()


def load(path: str) -> tuple[list[dict], str]:
    """Return the rows of a sales table and its report currency."""
    with open(path, encoding="utf-8-sig", newline="") as handle:
        raw = handle.read()
    if not raw.strip():
        raise ValueError("%s is empty" % path)
    dialect = csv.Sniffer().sniff(raw[:4000], delimiters=",;\t")
    rows = list(csv.reader(io.StringIO(raw), dialect))
    head = [h.replace("\xa0", " ").strip() for h in rows[0]]
    col, currency = columns(path, head)
    out = []
    for line, row in enumerate(rows[1:], start=2):
        if not any(cell.strip() for cell in row):
            continue
        if len(row) < len(head):
            raise ValueError("%s line %d has %d of %d cells" % (path, line, len(row), len(head)))
        try:
            out.append(
                {
                    "coin": row[col["Währung"]],
                    "sold": row[col["Verkaufsdatum"]],
                    "account": row[col["account"]],
                    "type": row[col["Typ"]],
                    "term": row[col["Short/Long"]],
                    "amount": number(row[col["Anzahl"]]),
                    "cost": number(row[col["cost"]]),
                    "proceeds": number(row[col["proceeds"]]),
                    "gain": number(row[col["gain"]]),
                }
            )
        except ValueError as err:
            raise ValueError("%s line %d: %s" % (path, line, err)) from err
    return out, currency


def groups(rows: list[dict]) -> dict:
    table = collections.defaultdict(lambda: [Decimal(0)] * 4)
    for row in rows:
        key = (row["coin"], row["sold"], row["account"], row["type"], row["term"])
        group = table[key]
        table[key] = [
            group[0] + row["amount"],
            group[1] + row["cost"],
            group[2] + row["proceeds"],
            group[3] + row["gain"],
        ]
    return table


def totals(rows: list[dict]) -> dict:
    total = collections.defaultdict(Decimal)
    for row in rows:
        total[row["term"]] += row["gain"]
    return dict(sorted(total.items()))


def shown(total: dict) -> dict:
    return {key: format(value, ".2f") for key, value in total.items()}


def total_shifts(old: dict, new: dict, limit: Decimal) -> list[tuple]:
    """Holding periods whose total gain differs by more than the limit."""
    out = []
    for term in sorted(set(old) | set(new)):
        diff = new.get(term, Decimal(0)) - old.get(term, Decimal(0))
        if abs(diff) > limit:
            out.append((term, diff))
    return out


def compare(old: list[dict], new: list[dict], limit: Decimal) -> list[tuple]:
    before, after = groups(old), groups(new)
    none = [Decimal(0)] * 4
    found = []
    for key in sorted(set(before) | set(after)):
        x, y = before.get(key, none), after.get(key, none)
        if abs(y[3] - x[3]) > limit or y[0] != x[0]:
            found.append((y[3] - x[3], key, x, y))
    found.sort(key=lambda item: -abs(item[0]))
    return found


def line(group: list[Decimal]) -> str:
    """One group for the output. Decimal formatting keeps every digit."""
    return "amount %s cost %s proceeds %s gain %s" % (
        format(group[0], "f"),
        format(group[1], ".2f"),
        format(group[2], ".2f"),
        format(group[3], ".2f"),
    )


def limit_value(text: str) -> Decimal:
    try:
        value = Decimal(text)
    except ArithmeticError as err:
        raise argparse.ArgumentTypeError("%r is not a number" % text) from err
    if not value.is_finite() or value < 0:
        raise argparse.ArgumentTypeError("the limit must be 0 or more")
    return value


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("old")
    parser.add_argument("new")
    parser.add_argument("--limit", type=limit_value, default=Decimal("0.005"))
    args = parser.parse_args(argv)
    try:
        (old, old_currency), (new, new_currency) = load(args.old), load(args.new)
        if old_currency != new_currency:
            raise ValueError("the reports use different currencies: %s and %s" % (old_currency, new_currency))
    except (OSError, ValueError, csv.Error) as err:
        print("cannot compare: %s" % err, file=sys.stderr)
        return 2
    print("currency %s; rows: old %d, new %d" % (old_currency, len(old), len(new)))
    old_total, new_total = totals(old), totals(new)
    print("gain by term: old %s, new %s" % (shown(old_total), shown(new_total)))
    found = compare(old, new, args.limit)
    net = sum(item[0] for item in found)
    print("groups that differ: %d, sum of their differences %s" % (len(found), format(Decimal(net), ".2f")))
    shifts = total_shifts(old_total, new_total, args.limit)
    for term, diff in shifts:
        print("total gain of %s differs by %s" % (term, format(diff, "+.2f")))
    for diff, key, x, y in found:
        print("%10s  %s | sold %s | %s | %s | %s" % ((format(diff, "+.2f"),) + key))
        print("            old: " + line(x))
        print("            new: " + line(y))
    return 1 if found or shifts else 0


if __name__ == "__main__":
    sys.exit(main())
