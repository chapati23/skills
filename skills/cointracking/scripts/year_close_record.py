#!/usr/bin/env python3
"""Keep the run record of a tax-year close.

  year_close_record.py --run <dir> --init --year <tax year>
  year_close_record.py --run <dir> --gate <id> --status pass|fail|accepted --evidence "<text>" [--file <path> ...]
  year_close_record.py --run <dir> --summary
  year_close_record.py --list

The record is <dir>/gates.json. Each gate keeps its latest result and the
results that it replaced, with their file digests. --file stores the SHA-256 of an export beside the
result. --summary exits 0 only when every gate of the list has the status
pass or accepted; otherwise it exits 1. Exit 2: the record is missing or not
a run record, exists already (--init), or a named file is not there.
"""

from __future__ import annotations

import argparse
import datetime
import hashlib
import json
import os
import sys

# The order is the order of the run: references/workflows.md, "Record A
# Year-Close Run".
GATES = [
    "missing",
    "missing-fiat",
    "duplicates",
    "validation",
    "notices",
    "flow",
    "per-wallet",
    "balances",
    "roll-forward",
    "report-settings",
    "report-warnings",
    "report-zero-income",
    "report-diff",
    "final-backup",
]
STATUSES = ("pass", "fail", "accepted")
DONE = ("pass", "accepted")


def now() -> str:
    return datetime.datetime.now().astimezone().isoformat(timespec="seconds")


def record_path(run: str) -> str:
    return os.path.join(run, "gates.json")


def load(run: str) -> dict:
    with open(record_path(run), encoding="utf-8") as handle:
        record = json.load(handle)
    if not isinstance(record, dict) or not isinstance(record.get("gates"), dict):
        raise ValueError("%s is not a run record" % record_path(run))
    for key in ("tax_year", "started"):
        if key not in record:
            raise ValueError("%s lacks %r" % (record_path(run), key))
    for gate, entry in record["gates"].items():
        if not isinstance(entry, dict) or entry.get("status") not in STATUSES:
            raise ValueError("%s: the entry of gate %r has no valid status" % (record_path(run), gate))
        if not isinstance(entry.get("evidence"), str):
            raise ValueError("%s: the entry of gate %r has no evidence text" % (record_path(run), gate))
        for key in ("files", "earlier"):
            if not isinstance(entry.get(key, []), list):
                raise ValueError("%s: %r of gate %r is not a list" % (record_path(run), key, gate))
    return record


def save(run: str, record: dict) -> None:
    tmp = record_path(run) + ".tmp"
    with open(tmp, "w", encoding="utf-8") as handle:
        json.dump(record, handle, indent=1, ensure_ascii=False)
        handle.write("\n")
    os.replace(tmp, record_path(run))


def sha256(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for block in iter(lambda: handle.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def summary(record: dict) -> tuple[bool, list[str]]:
    lines = []
    final = True
    for gate in GATES:
        entry = record["gates"].get(gate)
        status = entry["status"] if entry else "not run"
        if status not in DONE:
            final = False
        evidence = (entry or {}).get("evidence", "")
        lines.append("%-20s %-9s %s" % (gate, status, evidence[:90]))
    return final, lines


def init(run: str, year: str) -> int:
    if os.path.exists(record_path(run)):
        print("a record exists already: %s" % record_path(run), file=sys.stderr)
        return 2
    os.makedirs(run, exist_ok=True)
    save(run, {"tax_year": year, "started": now(), "gates": {}})
    print(record_path(run))
    return 0


def record_gate(run: str, record: dict, args: argparse.Namespace) -> int:
    files = []
    for path in args.file:
        if not os.path.isfile(path):
            print("file not found: %s" % path, file=sys.stderr)
            return 2
        files.append({"path": os.path.abspath(path), "sha256": sha256(path)})
    entry = {
        "status": args.status,
        "evidence": args.evidence,
        "recorded": now(),
        "files": files,
    }
    earlier = record["gates"].get(args.gate)
    if earlier:
        kept = {key: earlier.get(key) for key in ("status", "evidence", "recorded")}
        kept["files"] = earlier.get("files", [])
        entry["earlier"] = earlier.get("earlier", []) + [kept]
    record["gates"][args.gate] = entry
    save(run, record)
    print("%s: %s" % (args.gate, args.status))
    return 0


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--run")
    parser.add_argument("--init", action="store_true")
    parser.add_argument("--year")
    parser.add_argument("--gate")
    parser.add_argument("--status", choices=STATUSES)
    parser.add_argument("--evidence")
    parser.add_argument("--file", action="append", default=[])
    parser.add_argument("--summary", action="store_true")
    parser.add_argument("--list", action="store_true")
    args = parser.parse_args(argv)
    if args.list:
        print("\n".join(GATES))
        return 0
    if not args.run:
        parser.error("--run is required")
    if args.init:
        if not args.year:
            parser.error("--init needs --year")
        if args.gate or args.summary:
            parser.error("--init creates the record only; record a gate in a second call")
        return init(args.run, args.year)
    try:
        record = load(args.run)
    except (OSError, ValueError) as err:
        print("no readable run record: %s" % err, file=sys.stderr)
        return 2
    if args.summary:
        final, lines = summary(record)
        print("tax year %s, started %s" % (record["tax_year"], record["started"]))
        print("\n".join(lines))
        print("RESULT: %s" % ("every gate has pass or accepted" if final else "not final"))
        return 0 if final else 1
    if not (args.gate and args.status and args.evidence and args.evidence.strip()):
        parser.error("--gate, --status and a non-empty --evidence are required")
    if args.gate not in GATES:
        parser.error("unknown gate %r; see --list" % args.gate)
    return record_gate(args.run, record, args)


if __name__ == "__main__":
    sys.exit(main())
