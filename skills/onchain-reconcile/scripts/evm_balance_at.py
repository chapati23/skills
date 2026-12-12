#!/usr/bin/env python3
"""Read an EVM native/ERC20 balance at a timestamp or block with cast."""

from __future__ import annotations

import argparse
import json
import re
import os
import subprocess
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from decimal import Decimal, getcontext
from pathlib import Path
from urllib.parse import urlsplit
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
    requested_timestamp: int | None
    requested_timestamp_utc: str | None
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


def secret_parts(url: str) -> list[str]:
    """Return the parts of an RPC URL that can hold a credential."""
    parts = [url, url.rstrip("/")]
    split = urlsplit(url)
    if "@" in split.netloc:
        parts.append(split.netloc.rsplit("@", 1)[0])
    if split.path not in ("", "/"):
        parts.append(split.path)
    if split.query:
        parts.append(split.query)
    if split.fragment:
        parts.append(split.fragment)
    return sorted({part for part in parts if part}, key=len, reverse=True)


def sanitize(text: str, rpc_url: str) -> str:
    for part in secret_parts(rpc_url):
        text = text.replace(part, "[REDACTED]")
    return text


def run_cast(args: list[str], dry_run: bool, rpc_url: str) -> str:
    """Run cast with the RPC endpoint in ETH_RPC_URL, never in the argument list."""
    command = ["cast", *args]
    if dry_run:
        return "DRY_RUN " + " ".join(command)
    env = {**os.environ, "ETH_RPC_URL": rpc_url}
    completed = subprocess.run(command, text=True, capture_output=True, check=False, env=env)
    if completed.returncode != 0:
        message = sanitize((completed.stderr or completed.stdout).strip(), rpc_url)
        raise RuntimeError(message or f"cast failed: {' '.join(command)}")
    return completed.stdout.strip()


def parse_int(output: str) -> int:
    """Parse one integer that cast printed: decimal, hex, or decimal with a display annotation."""
    text = output.strip()
    if text.startswith("DRY_RUN"):
        return 0
    if re.fullmatch(r"0x[0-9a-fA-F]+", text):
        return int(text, 16)
    # cast 1.9 decodes large uint values as "1000000000000000000 [1e18]".
    match = re.fullmatch(r"(-?\d+)(?:\s+\[[^\]]*\])?", text)
    if not match:
        raise ValueError(f"unexpected integer output from cast: {output!r}")
    return int(match.group(1))


def normalize(raw: int, decimals: int) -> str:
    value = Decimal(raw) / (Decimal(10) ** decimals)
    return format(value.normalize(), "f")


def redact_rpc(url: str) -> str:
    """Keep only the scheme, host and port; the path, query and userinfo can hold a credential."""
    split = urlsplit(url)
    if not split.hostname:
        return "[REDACTED]"
    port = f":{split.port}" if split.port else ""
    return f"{split.scheme}://{split.hostname}{port}"


def resolve_block_at(
    cutoff: int, candidate: int, block_timestamp, latest_block: int, max_steps: int = 256
) -> tuple[int, int]:
    """Return the last block at or before cutoff, and its timestamp.

    cast find-block returns the block closest to the cutoff, which can be after it.
    The forward walk stops at latest_block; an error from a block read propagates.
    Each direction may take max_steps steps.
    """
    timestamp = block_timestamp(candidate)
    steps = 0
    while timestamp > cutoff:
        if candidate == 0 or steps >= max_steps:
            raise RuntimeError(f"no block at or before {cutoff} near block {candidate}")
        candidate -= 1
        timestamp = block_timestamp(candidate)
        steps += 1
    steps = 0
    while candidate < latest_block:
        next_timestamp = block_timestamp(candidate + 1)
        if next_timestamp > cutoff:
            break
        if steps >= max_steps:
            raise RuntimeError(f"could not settle the last block at or before {cutoff} near block {candidate}")
        candidate += 1
        timestamp = next_timestamp
        steps += 1
    return candidate, timestamp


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
            f"- Block time UTC: {result.timestamp_utc or 'unknown'}",
            f"- Requested as-of UTC: {result.requested_timestamp_utc or 'none (block given)'}",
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
    parser.add_argument(
        "--rpc-url",
        default=os.environ.get("ETH_RPC_URL"),
        help="RPC endpoint. Default: the ETH_RPC_URL environment variable. Prefer the variable for a URL that holds an API key.",
    )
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
    if not args.rpc_url:
        parser.error("set ETH_RPC_URL or pass --rpc-url")
    rpc_url = args.rpc_url

    def cast(cast_args: list[str], dry_run: bool = args.dry_run) -> str:
        return run_cast(cast_args, dry_run, rpc_url)

    def block_timestamp(number: int) -> int:
        return parse_int(cast(["block", str(number), "--field", "timestamp"], False))

    requested = parse_dt(args.at, args.timezone) if args.at else None
    requested_utc = datetime.fromtimestamp(requested, tz=timezone.utc).isoformat() if requested is not None else None
    timestamp: int | None = None
    if args.block is None:
        block = parse_int(cast(["find-block", str(requested)]))
        if not args.dry_run:
            # Read after find-block, so the latest block is at or after the candidate.
            latest = parse_int(cast(["block-number"], False))
            block, timestamp = resolve_block_at(requested, block, block_timestamp, latest)
    else:
        block = args.block
        if not args.dry_run:
            try:
                timestamp = block_timestamp(block)
            except Exception:
                timestamp = None
    timestamp_utc = datetime.fromtimestamp(timestamp, tz=timezone.utc).isoformat() if timestamp is not None else None

    token = args.token
    decimals = args.decimals
    symbol = args.symbol
    warning: str | None = None

    try:
        if token.lower() == "native":
            raw = parse_int(cast(["balance", args.wallet, "--block", str(block)]))
            decimals = decimals if decimals is not None else 18
            symbol = symbol or "native"
            method = "cast balance"
        else:
            if decimals is None:
                decimals = parse_int(
                    cast(["call", token, "decimals()(uint8)", "--block", str(block)])
                )
            if symbol is None and not args.dry_run:
                try:
                    symbol = cast(["call", token, "symbol()(string)", "--block", str(block)], False)
                    symbol = symbol.strip().strip('"')
                except Exception:
                    symbol = None
            raw = parse_int(
                cast(["call", token, "balanceOf(address)(uint256)", args.wallet, "--block", str(block)])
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
        requested_timestamp=requested,
        requested_timestamp_utc=requested_utc,
        raw_balance=str(raw),
        normalized_balance=normalize(raw, decimals if decimals is not None else 0),
        rpc_url_redacted=redact_rpc(rpc_url),
        method=method,
        archive_warning=warning,
    )
    write_outputs(result, args.json, args.markdown)
    if not args.json and not args.markdown:
        print(json.dumps(asdict(result), indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
