#!/usr/bin/env python3
"""Derive a Uniswap v4 PoolId from a complete pool key (stdlib only).

PoolId = keccak256(abi.encode(currency0, currency1, fee, tickSpacing, hooks))
The encoding is five 32-byte words. tickSpacing is int24 (two's complement,
sign-extended to 256 bits). fee is uint24; 0x800000 is the dynamic-fee flag.

Example:
  python3 v4_pool_id.py --currency0 0x0000000000000000000000000000000000000000 \
      --currency1 0x4200000000000000000000000000000000000006 --fee 0 \
      --tick-spacing 200 --hooks 0xe5e702641ea86f4ae6cc3cdaed2b886f976be044

Cross-check with Foundry when available:
  cast abi-encode "f(address,address,uint24,int24,address)" <c0> <c1> <fee> <ts> <hooks> | xargs cast keccak
"""

from __future__ import annotations

import argparse
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from keccak import is_hex_address, keccak256_hex  # noqa: E402

DYNAMIC_FEE_FLAG = 0x800000
MAX_LP_FEE = 1_000_000  # 100% in hundredths of a bip (LPFeeLibrary.MAX_LP_FEE)


MIN_TICK_SPACING = 1
MAX_TICK_SPACING = 32767  # TickMath.MAX_TICK_SPACING = type(int16).max


def tick_spacing_is_valid(tick_spacing: int) -> bool:
    return MIN_TICK_SPACING <= tick_spacing <= MAX_TICK_SPACING


def fee_is_valid(fee: int) -> bool:
    """A v4 pool-key fee is valid only when it is exactly the dynamic flag or at most MAX_LP_FEE."""
    return fee == DYNAMIC_FEE_FLAG or 0 <= fee < MAX_LP_FEE  # LPFeeLibrary.validate rejects fee >= MAX_LP_FEE
HOOK_FLAGS = [
    (13, "BEFORE_INITIALIZE"),
    (12, "AFTER_INITIALIZE"),
    (11, "BEFORE_ADD_LIQUIDITY"),
    (10, "AFTER_ADD_LIQUIDITY"),
    (9, "BEFORE_REMOVE_LIQUIDITY"),
    (8, "AFTER_REMOVE_LIQUIDITY"),
    (7, "BEFORE_SWAP"),
    (6, "AFTER_SWAP"),
    (5, "BEFORE_DONATE"),
    (4, "AFTER_DONATE"),
    (3, "BEFORE_SWAP_RETURNS_DELTA"),
    (2, "AFTER_SWAP_RETURNS_DELTA"),
    (1, "AFTER_ADD_LIQUIDITY_RETURNS_DELTA"),
    (0, "AFTER_REMOVE_LIQUIDITY_RETURNS_DELTA"),
]


def _word_from_address(address: str) -> bytes:
    if not is_hex_address(address):
        raise ValueError(f"not a hex address: {address!r}")
    return bytes.fromhex(address[2:].lower()).rjust(32, b"\x00")


def _word_from_uint(value: int, bits: int) -> bytes:
    if value < 0 or value >= (1 << bits):
        raise ValueError(f"uint{bits} out of range: {value}")
    return value.to_bytes(32, "big")


def _word_from_int(value: int, bits: int) -> bytes:
    lo, hi = -(1 << (bits - 1)), (1 << (bits - 1)) - 1
    if value < lo or value > hi:
        raise ValueError(f"int{bits} out of range: {value}")
    return (value % (1 << 256)).to_bytes(32, "big")


def encode_pool_key(currency0: str, currency1: str, fee: int, tick_spacing: int, hooks: str) -> bytes:
    return (
        _word_from_address(currency0)
        + _word_from_address(currency1)
        + _word_from_uint(fee, 24)
        + _word_from_int(tick_spacing, 24)
        + _word_from_address(hooks)
    )


def pool_id(currency0: str, currency1: str, fee: int, tick_spacing: int, hooks: str) -> str:
    return keccak256_hex(encode_pool_key(currency0, currency1, fee, tick_spacing, hooks))


def hook_permissions(hooks: str) -> list[str]:
    """Decode the permission flags encoded in the low bits of the hook address."""
    if not is_hex_address(hooks):
        raise ValueError(f"not a hex address: {hooks!r}")
    value = int(hooks, 16)
    return [name for bit, name in HOOK_FLAGS if value & (1 << bit)]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--currency0", required=True)
    parser.add_argument("--currency1", required=True)
    parser.add_argument("--fee", type=int, required=True, help="uint24 LP fee in hundredths of a bip; 8388608 = dynamic")
    parser.add_argument("--tick-spacing", type=int, required=True)
    parser.add_argument("--hooks", required=True)
    parser.add_argument("--allow-unsorted", action="store_true", help="do not reject currency0 >= currency1")
    args = parser.parse_args(argv)

    c0, c1 = args.currency0, args.currency1
    if not is_hex_address(c0) or not is_hex_address(c1) or not is_hex_address(args.hooks):
        print("error: currency0, currency1 and hooks must be 0x-prefixed 40-hex addresses", file=sys.stderr)
        return 2
    if int(c0, 16) >= int(c1, 16) and not args.allow_unsorted:
        print("error: currency0 must be numerically lower than currency1 (native ETH is address(0)); "
              "swap the arguments or pass --allow-unsorted to encode as given", file=sys.stderr)
        return 2
    if not tick_spacing_is_valid(args.tick_spacing):
        print(f"error: tick spacing {args.tick_spacing} is outside the v4 range {MIN_TICK_SPACING}..{MAX_TICK_SPACING}; "
              "no pool with this key can be initialized.", file=sys.stderr)
        return 2
    if int(args.hooks, 16) == 0 and args.fee == DYNAMIC_FEE_FLAG:
        print("error: a dynamic-fee pool requires a non-zero hook address (Hooks.isValidHookAddress); no pool with "
              "this key can be initialized.", file=sys.stderr)
        return 2
    if int(args.hooks, 16) != 0 and not hook_permissions(args.hooks) and args.fee != DYNAMIC_FEE_FLAG:
        print("error: a non-zero hook address with no permission flags set is only valid with the dynamic fee "
              "flag (Hooks.isValidHookAddress); no pool with this key can be initialized.", file=sys.stderr)
        return 2
    if not fee_is_valid(args.fee):
        print(f"error: fee {args.fee} is not a valid v4 pool-key fee; it must be < {MAX_LP_FEE} or exactly "
              f"{DYNAMIC_FEE_FLAG} (0x800000, dynamic). No pool with this key can be initialized.", file=sys.stderr)
        return 2
    try:
        encoded = encode_pool_key(c0, c1, args.fee, args.tick_spacing, args.hooks)
    except ValueError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    result = {
        "pool_id": keccak256_hex(encoded),
        "encoded_pool_key": "0x" + encoded.hex(),
        "currency0": c0.lower(),
        "currency1": c1.lower(),
        "fee": args.fee,
        "fee_is_dynamic": args.fee == DYNAMIC_FEE_FLAG,
        "tick_spacing": args.tick_spacing,
        "hooks": args.hooks.lower(),
        "hook_permissions": hook_permissions(args.hooks),
        "note": "Derived offline. Confirm on chain via an Initialize log with this id or StateView.getSlot0(id).",
    }
    print(json.dumps(result, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
