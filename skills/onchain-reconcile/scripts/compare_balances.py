#!/usr/bin/env python3
"""Compare a CoinTracking CSV balance row/sum to an on-chain snapshot JSON."""

from __future__ import annotations

import argparse
import csv
import json
import re
import unicodedata
from dataclasses import asdict, dataclass
from decimal import Decimal, InvalidOperation
from pathlib import Path


@dataclass
class Comparison:
    account_filter: str | None
    coin_filter: str | None
    status: str
    rows_matched: int
    cointracking_balance: str | None
    onchain_balance: str
    difference: str | None
    relative_difference: str | None
    within_tolerance: bool
    tolerance_absolute: str
    tolerance_relative: str | None


def norm_header(value: str) -> str:
    ascii_value = unicodedata.normalize("NFKD", value.strip().lower()).encode("ascii", "ignore").decode("ascii")
    return re.sub(r"[^a-z0-9]+", " ", ascii_value).strip()


# Unit text holds no digit, separator, sign, parenthesis or whitespace; words of it may be spaced.
UNIT_TEXT = r"[^\d\s.,+\-()]+(?:\s+[^\d\s.,+\-()]+)*"
NUMBER_PATTERN = re.compile(
    rf"(?:{UNIT_TEXT}\s*)?"
    # A space or a no-break space may only separate a digit from a group of exactly three digits.
    r"(?P<mantissa>[+-]?[\d.,]+(?:(?<=\d)[ \u00a0]\d{3}(?!\d)[\d.,]*)*)"
    r"(?P<exponent>[eE][+-]?\d+)?"
    rf"(?:\s*{UNIT_TEXT})?"
)


def parse_decimal(value: str) -> Decimal:
    """Parse an amount: separators in either locale, optional scientific notation, optional unit text."""
    text = str(value).strip()
    if not text:
        return Decimal(0)
    match = NUMBER_PATTERN.fullmatch(text)
    if not match:
        raise ValueError(f"unsupported amount format {value!r}")
    raw = re.sub(r"[ \u00a0]", "", match.group("mantissa"))
    exponent = match.group("exponent") or ""
    if "," in raw and "." in raw:
        if raw.rfind(",") > raw.rfind("."):
            raw = raw.replace(".", "").replace(",", ".")
        else:
            raw = raw.replace(",", "")
    elif "," in raw:
        raw = raw.replace(",", ".")
    try:
        return Decimal(raw + exponent)
    except InvalidOperation as exc:
        raise ValueError(f"could not parse decimal {value!r}") from exc


def sniff_dialect(path: Path) -> csv.Dialect:
    sample = path.read_text(encoding="utf-8-sig", errors="replace")[:8192]
    try:
        return csv.Sniffer().sniff(sample, delimiters=",;\t")
    except csv.Error:
        return csv.excel_tab if path.suffix.lower() == ".tsv" else csv.excel


def find_column(headers: list[str], requested: str | None, candidates: tuple[str, ...]) -> str:
    if requested:
        if requested in headers:
            return requested
        normalized_requested = norm_header(requested)
        for header in headers:
            if norm_header(header) == normalized_requested:
                return header
        raise ValueError(f"column not found: {requested}")
    normalized = {header: norm_header(header) for header in headers}
    for wanted in candidates:
        for header, value in normalized.items():
            if value == wanted or wanted in value:
                return header
    raise ValueError(f"none of these columns were found: {', '.join(candidates)}")


def load_cointracking_sum(
    path: Path,
    account: str | None,
    coin: str | None,
    balance_column: str | None,
    account_column: str | None,
    coin_column: str | None,
) -> tuple[Decimal, int]:
    with path.open(newline="", encoding="utf-8-sig", errors="replace") as handle:
        reader = csv.DictReader(handle, dialect=sniff_dialect(path))
        headers = reader.fieldnames or []
        balance_col = find_column(headers, balance_column, ("calculated balance", "balance", "amount", "difference"))
        acct_col = find_column(headers, account_column, ("exchange", "wallet", "account", "borse")) if account else None
        coin_col = find_column(headers, coin_column, ("coin", "currency", "cur")) if coin else None

        total = Decimal(0)
        matched = 0
        for row in reader:
            if acct_col and account and row.get(acct_col, "").strip().lower() != account.strip().lower():
                continue
            if coin_col and coin and row.get(coin_col, "").strip().lower() != coin.strip().lower():
                continue
            total += parse_decimal(row.get(balance_col, "0"))
            matched += 1
        return total, matched


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cointracking-csv", required=True, type=Path)
    parser.add_argument("--onchain-json", required=True, type=Path)
    parser.add_argument("--account")
    parser.add_argument("--coin")
    parser.add_argument("--balance-column")
    parser.add_argument("--account-column")
    parser.add_argument("--coin-column")
    parser.add_argument("--tolerance-absolute", default="0.000001")
    parser.add_argument("--tolerance-relative", help="Fraction, e.g. 0.001 for 0.1 percent")
    parser.add_argument("--json", type=Path)
    args = parser.parse_args()

    cointracking_balance, matched = load_cointracking_sum(
        args.cointracking_csv,
        args.account,
        args.coin,
        args.balance_column,
        args.account_column,
        args.coin_column,
    )
    onchain_payload = json.loads(args.onchain_json.read_text(encoding="utf-8"))
    onchain_balance = parse_decimal(str(onchain_payload["normalized_balance"]))

    if matched == 0:
        # No export row matched the filters, so the export established no balance.
        comparison = Comparison(
            account_filter=args.account,
            coin_filter=args.coin,
            status="no_match",
            rows_matched=0,
            cointracking_balance=None,
            onchain_balance=str(onchain_balance),
            difference=None,
            relative_difference=None,
            within_tolerance=False,
            tolerance_absolute=args.tolerance_absolute,
            tolerance_relative=args.tolerance_relative,
        )
        output = json.dumps(asdict(comparison), indent=2)
        if args.json:
            args.json.write_text(output + "\n", encoding="utf-8")
        print(output)
        return 1

    difference = onchain_balance - cointracking_balance
    rel = None if onchain_balance == 0 else abs(difference) / abs(onchain_balance)
    tolerance_abs = parse_decimal(args.tolerance_absolute)
    tolerance_rel = parse_decimal(args.tolerance_relative) if args.tolerance_relative else None
    within = abs(difference) <= tolerance_abs
    if tolerance_rel is not None and rel is not None:
        within = within or rel <= tolerance_rel

    comparison = Comparison(
        account_filter=args.account,
        coin_filter=args.coin,
        status="compared",
        rows_matched=matched,
        cointracking_balance=str(cointracking_balance),
        onchain_balance=str(onchain_balance),
        difference=str(difference),
        relative_difference=str(rel) if rel is not None else None,
        within_tolerance=within,
        tolerance_absolute=str(tolerance_abs),
        tolerance_relative=str(tolerance_rel) if tolerance_rel is not None else None,
    )
    output = json.dumps(asdict(comparison), indent=2)
    if args.json:
        args.json.write_text(output + "\n", encoding="utf-8")
    print(output)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
