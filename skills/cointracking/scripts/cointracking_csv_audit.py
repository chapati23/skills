#!/usr/bin/env python3
"""Summarize CoinTracking CSV exports without loading full files into context."""

from __future__ import annotations

import argparse
import csv
import json
import re
import unicodedata
from collections import Counter
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Iterable


DATE_PATTERNS = (
    "%Y-%m-%d %H:%M:%S",
    "%Y-%m-%d %H:%M",
    "%Y-%m-%d",
    "%d.%m.%Y %H:%M:%S",
    "%d.%m.%Y %H:%M",
    "%d.%m.%Y",
    "%m/%d/%Y %H:%M:%S",
    "%m/%d/%Y %H:%M",
    "%m/%d/%Y",
)

ISSUE_WORDS = (
    "error",
    "warning",
    "notice",
    "missing",
    "duplicate",
    "mismatch",
    "invalid",
    "negative",
    "spam",
    "no suitable purchase",
    "cost basis",
)


@dataclass
class FileAudit:
    path: str
    kind: str
    rows: int = 0
    columns: list[str] = field(default_factory=list)
    date_columns: list[str] = field(default_factory=list)
    date_min: str | None = None
    date_max: str | None = None
    issue_counts: dict[str, int] = field(default_factory=dict)
    duplicate_keys: list[dict[str, object]] = field(default_factory=list)
    suspicious_rows: list[dict[str, object]] = field(default_factory=list)
    top_values: dict[str, list[tuple[str, int]]] = field(default_factory=dict)
    numeric_totals: dict[str, float] = field(default_factory=dict)


def normalize_header(value: str) -> str:
    ascii_value = unicodedata.normalize("NFKD", value.strip().lower()).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", " ", ascii_value).strip()


def detect_kind(path: Path, headers: list[str]) -> str:
    haystack = " ".join([path.name.lower(), *map(normalize_header, headers)])
    if "double entry" in haystack or "ledger" in haystack:
        return "double-entry-ledger"
    if "missing" in haystack or "fehlend" in haystack:
        return "missing-transactions"
    if "duplicate" in haystack or "doppelt" in haystack:
        return "duplicates"
    if "validate" in haystack or "validation" in haystack or "validierung" in haystack:
        return "validation"
    if "balance check" in haystack or "difference" in haystack and "balance" in haystack:
        return "balance-check"
    if "tax" in haystack or "gain" in haystack or "loss" in haystack:
        return "tax-report"
    if "trade" in haystack or "transaction" in haystack or "typ kauf cur verkauf" in haystack:
        return "transactions"
    return "unknown"


def parse_date(value: str) -> datetime | None:
    value = value.strip()
    if not value:
        return None
    value = value.replace("T", " ").replace("Z", "")
    for pattern in DATE_PATTERNS:
        try:
            return datetime.strptime(value[: len(datetime.now().strftime(pattern))], pattern)
        except ValueError:
            continue
    return None


SCIENTIFIC_EXPONENT = re.compile(r"(?<=[0-9.,])[eE]([+-]?[0-9]+)(?![0-9A-Za-z])")


def parse_float(value: str) -> float | None:
    raw = value.strip()
    if not raw:
        return None
    raw = raw.replace("\u00a0", " ")
    # Keep a scientific-notation exponent ("1E+8", "2,5e-3") apart: the
    # character filter below would merge its digits into the mantissa.
    exponent = 0
    match = SCIENTIFIC_EXPONENT.search(raw)
    if match:
        exponent = int(match.group(1))
        raw = raw[: match.start()] + raw[match.end() :]
    raw = re.sub(r"[^0-9,.\-]", "", raw)
    if not raw or raw in {"-", ".", ","}:
        return None
    if "," in raw and "." in raw:
        if raw.rfind(",") > raw.rfind("."):
            raw = raw.replace(".", "").replace(",", ".")
        else:
            raw = raw.replace(",", "")
    elif "," in raw:
        raw = raw.replace(",", ".")
    try:
        return float(f"{raw}e{exponent}")
    except ValueError:
        return None


def candidate_files(paths: Iterable[Path]) -> list[Path]:
    files: list[Path] = []
    for path in paths:
        if path.is_dir():
            files.extend(sorted(p for p in path.rglob("*") if p.suffix.lower() in {".csv", ".tsv"}))
        elif path.suffix.lower() in {".csv", ".tsv"}:
            files.append(path)
    return sorted(set(files))


def sniff_dialect(path: Path) -> csv.Dialect:
    sample = path.read_text(encoding="utf-8-sig", errors="replace")[:8192]
    try:
        return csv.Sniffer().sniff(sample, delimiters=",;\t")
    except csv.Error:
        return csv.excel_tab if path.suffix.lower() == ".tsv" else csv.excel


def audit_file(path: Path, sample_limit: int) -> FileAudit:
    dialect = sniff_dialect(path)
    with path.open(newline="", encoding="utf-8-sig", errors="replace") as handle:
        reader = csv.DictReader(handle, dialect=dialect)
        headers = reader.fieldnames or []
        audit = FileAudit(path=str(path), kind=detect_kind(path, headers), columns=headers)
        normalized = {header: normalize_header(header) for header in headers}
        date_headers = [h for h, n in normalized.items() if "date" in n or "time" in n or n == "datum"]
        audit.date_columns = date_headers

        txid_headers = [
            h
            for h, n in normalized.items()
            if n in {"tx id", "txid", "transaction id", "trade id", "tx hash"} or "transaction id" in n
        ]
        issue_headers = [
            h
            for h, n in normalized.items()
            if any(word in n for word in ("error", "warning", "notice", "status", "message", "match"))
        ]
        category_headers = [
            h
            for h, n in normalized.items()
            if n
            in {
                "exchange",
                "wallet",
                "account",
                "currency",
                "coin",
                "type",
                "transaction type",
                "match",
                "borse",
                "gruppe",
                "typ",
                "cur",
            }
        ]
        numeric_headers = [
            h
            for h, n in normalized.items()
            if any(
                word in n
                for word in (
                    "difference",
                    "gain",
                    "loss",
                    "tax",
                    "fee",
                    "value",
                    "amount",
                    "balance",
                    "kauf",
                    "verkauf",
                    "gebuhr",
                )
            )
        ]

        txid_counts: Counter[tuple[str, str]] = Counter()
        top_counters: dict[str, Counter[str]] = {h: Counter() for h in category_headers[:8]}
        date_min: datetime | None = None
        date_max: datetime | None = None
        issue_counts: Counter[str] = Counter()

        for index, row in enumerate(reader, start=2):
            audit.rows += 1

            for header in date_headers:
                parsed = parse_date(row.get(header, ""))
                if parsed is None:
                    continue
                date_min = parsed if date_min is None or parsed < date_min else date_min
                date_max = parsed if date_max is None or parsed > date_max else date_max

            for header in txid_headers:
                value = row.get(header, "").strip()
                if value:
                    txid_counts[(header, value)] += 1

            row_text = " | ".join(row.get(header, "") for header in headers).lower()
            matched_words = [word for word in ISSUE_WORDS if word in row_text]
            for word in matched_words:
                issue_counts[word] += 1

            for header in issue_headers:
                value = row.get(header, "").strip()
                if value:
                    issue_counts[f"{header}: {value[:80]}"] += 1

            for header, counter in top_counters.items():
                value = row.get(header, "").strip()
                if value:
                    counter[value] += 1

            for header in numeric_headers[:20]:
                value = parse_float(row.get(header, ""))
                if value is not None and abs(value) > 0:
                    audit.numeric_totals[header] = audit.numeric_totals.get(header, 0.0) + value

            if matched_words and len(audit.suspicious_rows) < sample_limit:
                audit.suspicious_rows.append(
                    {
                        "row": index,
                        "matches": matched_words,
                        "preview": {h: row.get(h, "") for h in headers[:10]},
                    }
                )

        audit.date_min = date_min.isoformat(sep=" ") if date_min else None
        audit.date_max = date_max.isoformat(sep=" ") if date_max else None
        audit.issue_counts = dict(issue_counts.most_common(30))
        audit.duplicate_keys = [
            {"column": header, "value": value, "count": count}
            for (header, value), count in txid_counts.items()
            if count > 1
        ][:50]
        audit.top_values = {header: counter.most_common(10) for header, counter in top_counters.items()}
        audit.numeric_totals = {
            header: round(total, 8)
            for header, total in sorted(audit.numeric_totals.items(), key=lambda item: item[0].lower())
        }
        return audit


def to_markdown(audits: list[FileAudit]) -> str:
    lines = ["# CoinTracking CSV Audit", ""]
    lines.append(f"Files audited: {len(audits)}")
    lines.append("")
    for audit in audits:
        lines.extend(
            [
                f"## {Path(audit.path).name}",
                "",
                f"- Kind: `{audit.kind}`",
                f"- Rows: {audit.rows}",
                f"- Columns: {', '.join(audit.columns) if audit.columns else '(none)'}",
            ]
        )
        if audit.date_min or audit.date_max:
            lines.append(f"- Date range: {audit.date_min or '?'} to {audit.date_max or '?'}")
        if audit.issue_counts:
            lines.append("- Issue signals:")
            for key, count in list(audit.issue_counts.items())[:12]:
                lines.append(f"  - {key}: {count}")
        if audit.duplicate_keys:
            lines.append("- Duplicate transaction IDs / keys:")
            for item in audit.duplicate_keys[:12]:
                lines.append(f"  - {item['column']}={item['value']} ({item['count']} rows)")
        if audit.top_values:
            lines.append("- Top categories:")
            for header, values in audit.top_values.items():
                compact = ", ".join(f"{value} ({count})" for value, count in values[:6])
                lines.append(f"  - {header}: {compact}")
        if audit.numeric_totals:
            lines.append("- Numeric totals:")
            for header, total in list(audit.numeric_totals.items())[:12]:
                lines.append(f"  - {header}: {total}")
        if audit.suspicious_rows:
            lines.append("- Suspicious row samples:")
            for item in audit.suspicious_rows:
                preview = "; ".join(f"{k}={v}" for k, v in item["preview"].items() if v)
                lines.append(f"  - row {item['row']}: {', '.join(item['matches'])} | {preview[:300]}")
        lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("paths", nargs="+", type=Path, help="CSV/TSV files or directories of CoinTracking exports")
    parser.add_argument("--markdown", type=Path, help="Write a Markdown report to this path")
    parser.add_argument("--json", type=Path, help="Write a JSON report to this path")
    parser.add_argument("--sample-limit", type=int, default=20, help="Suspicious row samples per file")
    args = parser.parse_args()

    files = candidate_files(args.paths)
    audits = [audit_file(path, args.sample_limit) for path in files]

    payload = {"files": [audit.__dict__ for audit in audits]}
    if args.json:
        args.json.write_text(json.dumps(payload, indent=2, ensure_ascii=False), encoding="utf-8")
    markdown = to_markdown(audits)
    if args.markdown:
        args.markdown.write_text(markdown, encoding="utf-8")
    if not args.json and not args.markdown:
        print(markdown)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
