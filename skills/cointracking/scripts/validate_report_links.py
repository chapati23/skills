#!/usr/bin/env python3
"""Validate block-explorer links in CoinTracking reconciliation reports."""

from __future__ import annotations

import argparse
import re
from pathlib import Path
from urllib.parse import urlparse


MARKDOWN_LINK_RE = re.compile(r"\[([^\]]+)\]\((https?://[^)\s]+)\)")
# A plain URL or the URL of an autolink (<https://...>).
PLAIN_URL_RE = re.compile(r"https?://[^\s<>()\[\]]+")
BARE_EVM_HASH_RE = re.compile(r"(?<![A-Za-z0-9])0x[a-fA-F0-9]{6,64}(?![a-fA-F0-9])")
TRUNCATED_HASH_RE = re.compile(r"0x[a-fA-F0-9]{4,}\.\.\.[a-fA-F0-9]{4,}")
EVM_HASH_RE = re.compile(r"^0x[a-fA-F0-9]{64}$")
EVM_ADDRESS_RE = re.compile(r"^0x[a-fA-F0-9]{40}$")
SOL_SIG_RE = re.compile(r"^[1-9A-HJ-NP-Za-km-z]{80,90}$")

EVM_EXPLORERS = {
    "etherscan.io",
    "basescan.org",
    "arbiscan.io",
    "polygonscan.com",
    "snowtrace.io",
    "routescan.io",
    "bscscan.com",
    "gnosisscan.io",
    "optimistic.etherscan.io",
    "lineascan.build",
    "blastscan.io",
}
SOL_EXPLORERS = {"solscan.io", "solana.fm", "explorer.solana.com"}


def check_evm_path(path_parts: list[str], url: str) -> str | None:
    """Return an error for an EVM explorer path, or None when it is valid."""
    lowered = [part.lower() for part in path_parts]
    for kind, pattern, name in (
        ("tx", EVM_HASH_RE, "tx hash"),
        ("address", EVM_ADDRESS_RE, "address"),
        ("token", EVM_ADDRESS_RE, "address"),
    ):
        if kind in lowered:
            index = lowered.index(kind)
            value = path_parts[index + 1] if index + 1 < len(path_parts) else ""
            if not pattern.match(value):
                return f"invalid EVM {name} after /{kind}/ in {url}"
            return None
    value = next((part for part in path_parts if part.startswith("0x")), "")
    if not (EVM_HASH_RE.match(value) or EVM_ADDRESS_RE.match(value)):
        return f"invalid EVM tx hash or address in {url}"
    return None


def check_link(label: str, url: str, errors: list[str]) -> None:
    parsed = urlparse(url)
    host = parsed.netloc.lower()
    path_parts = [part for part in parsed.path.split("/") if part]

    if TRUNCATED_HASH_RE.search(label) or TRUNCATED_HASH_RE.search(url):
        errors.append(f"truncated hash in link: {label} -> {url}")

    if host in EVM_EXPLORERS or any(host.endswith("." + h) for h in EVM_EXPLORERS):
        error = check_evm_path(path_parts, url)
        if error:
            errors.append(error)
    elif host in SOL_EXPLORERS or any(host.endswith("." + h) for h in SOL_EXPLORERS):
        signature = path_parts[-1] if path_parts else ""
        if not SOL_SIG_RE.match(signature):
            errors.append(f"invalid Solana signature in {url}")


def validate(path: Path) -> list[str]:
    text = path.read_text(encoding="utf-8", errors="replace")
    errors: list[str] = []
    linked_spans: list[tuple[int, int]] = []

    def is_inside_link(index: int) -> bool:
        return any(start <= index < end for start, end in linked_spans)

    for match in MARKDOWN_LINK_RE.finditer(text):
        label, url = match.group(1), match.group(2)
        linked_spans.append(match.span())
        check_link(label, url, errors)

    # Plain URLs and autolinks are clickable too; a hash inside one is not bare.
    for match in PLAIN_URL_RE.finditer(text):
        if is_inside_link(match.start()):
            continue
        url = match.group(0).rstrip(".,;:!?'\"")
        linked_spans.append((match.start(), match.start() + len(url)))
        check_link(url, url, errors)

    for match in TRUNCATED_HASH_RE.finditer(text):
        errors.append(f"truncated bare hash: {match.group(0)}")

    for match in BARE_EVM_HASH_RE.finditer(text):
        if not is_inside_link(match.start()):
            errors.append(f"bare or incomplete EVM hash without explorer link: {match.group(0)}")

    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("reports", nargs="+", type=Path)
    args = parser.parse_args()

    all_errors: list[str] = []
    for report in args.reports:
        for error in validate(report):
            all_errors.append(f"{report}: {error}")

    if all_errors:
        print("Report link validation failed:")
        for error in all_errors:
            print(f"- {error}")
        return 1

    print("Report links look valid.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
