#!/usr/bin/env python3
"""Compare the sales tables of two CoinTracking tax reports.

Usage: compare_sales_tables.py <old.csv> <new.csv> [--limit AMOUNT]

Each file is the CSV download of a report's gains table (German interface:
`Gewinn- und Verlustbericht`, button `CSV Download`). The script groups the
rows by coin, sale date, sale account and type, and prints each group whose
gain differs by more than the limit (default 0.005, in the report currency)
or whose sold amount differs.

Exit 0: no such group. Exit 1: at least one. Exit 2: a file could not be read
as a sales table of the German interface (missing columns, or a number that
is not written with a decimal comma).
"""

from __future__ import annotations

import argparse
import collections
import csv
import re
import sys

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


def number(text: str) -> float:
    text = text.replace("\xa0", "").replace(" ", "")
    if text in ("", "-"):
        return 0.0
    if not GERMAN_NUMBER.match(text):
        raise ValueError("%r is not a number with a decimal comma" % text)
    return float(text.replace(".", "").replace(",", "."))


def columns(path: str, head: list[str]) -> dict[str, int]:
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
    return col


def load(path: str) -> list[dict]:
    with open(path, encoding="utf-8-sig", newline="") as handle:
        raw = handle.read()
    if not raw.strip():
        raise ValueError("%s is empty" % path)
    dialect = csv.Sniffer().sniff(raw[:4000], delimiters=",;\t")
    rows = list(csv.reader(raw.splitlines(), dialect))
    head = [h.replace("\xa0", " ").strip() for h in rows[0]]
    col = columns(path, head)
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
    return out


def groups(rows: list[dict]) -> dict:
    table = collections.defaultdict(lambda: [0.0, 0.0, 0.0, 0.0])
    for row in rows:
        group = table[(row["coin"], row["sold"], row["account"], row["type"])]
        group[0] += row["amount"]
        group[1] += row["cost"]
        group[2] += row["proceeds"]
        group[3] += row["gain"]
    return table


def totals(rows: list[dict]) -> dict:
    total = collections.Counter()
    for row in rows:
        total[row["term"]] += row["gain"]
    return {key: round(value, 2) for key, value in sorted(total.items())}


def compare(old: list[dict], new: list[dict], limit: float) -> list[tuple]:
    before, after = groups(old), groups(new)
    found = []
    for key in sorted(set(before) | set(after)):
        x, y = before.get(key, [0.0] * 4), after.get(key, [0.0] * 4)
        if abs(y[3] - x[3]) > limit or abs(y[0] - x[0]) > 1e-9:
            found.append((y[3] - x[3], key, x, y))
    found.sort(key=lambda item: -abs(item[0]))
    return found


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("old")
    parser.add_argument("new")
    parser.add_argument("--limit", type=float, default=0.005)
    args = parser.parse_args(argv)
    try:
        old, new = load(args.old), load(args.new)
    except (OSError, ValueError, csv.Error) as err:
        print("cannot compare: %s" % err, file=sys.stderr)
        return 2
    print("rows: old %d, new %d" % (len(old), len(new)))
    print("gain by term: old %s, new %s" % (totals(old), totals(new)))
    found = compare(old, new, args.limit)
    net = sum(item[0] for item in found)
    print("groups that differ: %d, sum of differences %.2f" % (len(found), net))
    for diff, key, x, y in found:
        print("%+10.2f  %s | sold %s | %s | %s" % ((diff,) + key))
        print("            old: amount %.8f cost %.2f proceeds %.2f gain %.2f" % tuple(x))
        print("            new: amount %.8f cost %.2f proceeds %.2f gain %.2f" % tuple(y))
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
