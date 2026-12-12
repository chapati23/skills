#!/usr/bin/env python3
"""Read an EVM native/ERC20 balance at a timestamp or block with cast."""

from __future__ import annotations

import argparse
import json
import re
import subprocess
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from decimal import Decimal, getcontext
from pathlib import Path
from zoneinfo import ZoneInfo


getcontext().prec = 80

ARCHIVE_ERROR_PATTERNS = (
    "missing trie node",
    "state not available",
    "historical state",
    "archive",
    "pruned",
    "header not found",
)


@dataclass
class BalanceResult:
    wallet: str
    token: str
    symbol: str | None
    decimals: int
    block: int
    timestamp: int | None
    timestamp_utc: str | None
    raw_balance: str
    normalized_balance: str
    rpc_url_redacted: str
    method: str
    archive_warning: str | None = None


def parse_dt(value: str, tz_name: str) -> int:
    value = value.strip()
    if re.fullmatch(r"\d{10}", value):
        return int(value)
    if re.fullmatch(r"\d{13}", value):
        return int(value) // 1000

    normalized = value.replace("Z", "+00:00")
    try:
        parsed = datetime.fromisoformat(normalized)
    except ValueError:
        parsed = None
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M", "%d.%m.%Y %H:%M:%S", "%d.%m.%Y %H:%M"):
            try:
                parsed = datetime.strptime(value, fmt)
                break
            except ValueError:
                continue
        if parsed is None:
            raise ValueError(f"could not parse datetime: {value}")

    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=ZoneInfo(tz_name))
    return int(parsed.astimezone(timezone.utc).timestamp())


def run_cast(args: list[str], dry_run: bool) -> str:
    command = ["cast", *args]
    if dry_run:
        return "DRY_RUN " + " ".join(command)
    completed = subprocess.run(command, text=True, capture_output=True, check=False)
    if completed.returncode != 0:
        message = (completed.stderr or completed.stdout).strip()
        raise RuntimeError(message or f"cast failed: {' '.join(command)}")
    return completed.stdout.strip()


def parse_int(output: str) -> int:
    text = output.strip()
    if text.startswith("DRY_RUN"):
        return 0
    hex_match = re.search(r"0x[0-9a-fA-F]+", text)
    if hex_match:
        return int(hex_match.group(0), 16)
    numbers = re.findall(r"-?\d+", text.replace("_", ""))
    if not numbers:
        raise ValueError(f"no integer found in output: {output!r}")
    return int(numbers[-1])


def normalize(raw: int, decimals: int) -> str:
    value = Decimal(raw) / (Decimal(10) ** decimals)
    return format(value.normalize(), "f")


def redact_rpc(url: str) -> str:
    return re.sub(r"(?i)(apikey=|api-key=|key=|token=)[^&]+", r"\1[REDACTED]", url)


def archive_warning(error: Exception) -> str | None:
    lower = str(error).lower()
    if any(pattern in lower for pattern in ARCHIVE_ERROR_PATTERNS):
        return "RPC did not provide historical archive state for this block; retry with an archive RPC or reconstruct with DuneSQL/explorer transfers."
    return None


def write_outputs(result: BalanceResult, json_path: Path | None, markdown_path: Path | None) -> None:
    payload = asdict(result)
    if json_path:
        json_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
    if markdown_path:
        lines = [
            "# EVM Balance Snapshot",
            "",
            f"- Wallet: `{result.wallet}`",
            f"- Token: `{result.token}`",
            f"- Symbol: `{result.symbol or 'unknown'}`",
            f"- Decimals: {result.decimals}",
            f"- Block: {result.block}",
            f"- Time UTC: {result.timestamp_utc or 'unknown'}",
            f"- Raw balance: `{result.raw_balance}`",
            f"- Normalized balance: `{result.normalized_balance}`",
            f"- Method: `{result.method}`",
            f"- RPC: `{result.rpc_url_redacted}`",
        ]
        if result.archive_warning:
            lines.append(f"- Warning: {result.archive_warning}")
        markdown_path.write_text("\n".join(lines) + "\n", encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--rpc-url", required=True)
    parser.add_argument("--wallet", required=True)
    parser.add_argument("--token", default="native", help="'native' or ERC20 token address")
    parser.add_argument("--at", help="Datetime or Unix timestamp. Used with cast find-block when --block is omitted.")
    parser.add_argument("--timezone", default="UTC", help="Timezone for naive --at values, e.g. Europe/Berlin")
    parser.add_argument("--block", type=int)
    parser.add_argument("--decimals", type=int)
    parser.add_argument("--symbol")
    parser.add_argument("--json", type=Path)
    parser.add_argument("--markdown", type=Path)
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()

    if args.block is None and not args.at:
        parser.error("provide --block or --at")

    timestamp = parse_dt(args.at, args.timezone) if args.at else None
    if args.block is None:
        block_output = run_cast(["find-block", str(timestamp), "--rpc-url", args.rpc_url], args.dry_run)
        block = parse_int(block_output)
    else:
        block = args.block

    timestamp_utc: str | None = None
    if timestamp is not None:
        timestamp_utc = datetime.fromtimestamp(timestamp, tz=timezone.utc).isoformat()
    elif not args.dry_run:
        try:
            block_timestamp = parse_int(
                run_cast(["block", str(block), "--field", "timestamp", "--rpc-url", args.rpc_url], args.dry_run)
            )
            timestamp_utc = datetime.fromtimestamp(block_timestamp, tz=timezone.utc).isoformat()
            timestamp = block_timestamp
        except Exception:
            timestamp = None

    token = args.token
    decimals = args.decimals
    symbol = args.symbol
    warning: str | None = None

    try:
        if token.lower() == "native":
            raw = parse_int(run_cast(["balance", args.wallet, "--block", str(block), "--rpc-url", args.rpc_url], args.dry_run))
            decimals = decimals if decimals is not None else 18
            symbol = symbol or "native"
            method = "cast balance"
        else:
            if decimals is None:
                decimals = parse_int(
                    run_cast(
                        ["call", token, "decimals()(uint8)", "--block", str(block), "--rpc-url", args.rpc_url],
                        args.dry_run,
                    )
                )
            if symbol is None and not args.dry_run:
                try:
                    symbol = run_cast(["call", token, "symbol()(string)", "--block", str(block), "--rpc-url", args.rpc_url], False)
                    symbol = symbol.strip().strip('"')
                except Exception:
                    symbol = None
            raw = parse_int(
                run_cast(
                    ["call", token, "balanceOf(address)(uint256)", args.wallet, "--block", str(block), "--rpc-url", args.rpc_url],
                    args.dry_run,
                )
            )
            method = "cast call balanceOf"
    except Exception as exc:
        warning = archive_warning(exc)
        if warning:
            print(warning)
        raise

    result = BalanceResult(
        wallet=args.wallet,
        token=token,
        symbol=symbol,
        decimals=decimals if decimals is not None else 0,
        block=block,
        timestamp=timestamp,
        timestamp_utc=timestamp_utc,
        raw_balance=str(raw),
        normalized_balance=normalize(raw, decimals if decimals is not None else 0),
        rpc_url_redacted=redact_rpc(args.rpc_url),
        method=method,
        archive_warning=warning,
    )
    write_outputs(result, args.json, args.markdown)
    if not args.json and not args.markdown:
        print(json.dumps(asdict(result), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
