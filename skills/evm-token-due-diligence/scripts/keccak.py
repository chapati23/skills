#!/usr/bin/env python3
"""Pure-Python Keccak-256 and EIP-55 helpers (stdlib only).

Used by validate_manifest.py (EIP-55 checks) and v4_pool_id.py (PoolId).
Keccak-256 here is the Ethereum variant (pad 0x01 ... 0x80), not SHA3-256.
"""

from __future__ import annotations

import sys

_RC = [
    0x0000000000000001, 0x0000000000008082, 0x800000000000808A, 0x8000000080008000,
    0x000000000000808B, 0x0000000080000001, 0x8000000080008081, 0x8000000000008009,
    0x000000000000008A, 0x0000000000000088, 0x0000000080008009, 0x000000008000000A,
    0x000000008000808B, 0x800000000000008B, 0x8000000000008089, 0x8000000000008003,
    0x8000000000008002, 0x8000000000000080, 0x000000000000800A, 0x800000008000000A,
    0x8000000080008081, 0x8000000000008080, 0x0000000080000001, 0x8000000080008008,
]
# _ROT[x][y]
_ROT = [
    [0, 36, 3, 41, 18],
    [1, 44, 10, 45, 2],
    [62, 6, 43, 15, 61],
    [28, 55, 25, 21, 56],
    [27, 20, 39, 8, 14],
]
_MASK = (1 << 64) - 1
_RATE = 136  # bytes, for Keccak-256


def _rol(value: int, shift: int) -> int:
    shift %= 64
    if shift == 0:
        return value
    return ((value << shift) | (value >> (64 - shift))) & _MASK


def _keccak_f(a: list[list[int]]) -> None:
    for rnd in range(24):
        c = [a[x][0] ^ a[x][1] ^ a[x][2] ^ a[x][3] ^ a[x][4] for x in range(5)]
        d = [c[(x - 1) % 5] ^ _rol(c[(x + 1) % 5], 1) for x in range(5)]
        for x in range(5):
            for y in range(5):
                a[x][y] ^= d[x]
        b = [[0] * 5 for _ in range(5)]
        for x in range(5):
            for y in range(5):
                b[y][(2 * x + 3 * y) % 5] = _rol(a[x][y], _ROT[x][y])
        for x in range(5):
            for y in range(5):
                a[x][y] = b[x][y] ^ ((~b[(x + 1) % 5][y]) & b[(x + 2) % 5][y] & _MASK)
        a[0][0] ^= _RC[rnd]


def keccak256(data: bytes) -> bytes:
    """Return the 32-byte Keccak-256 digest of data."""
    state = [[0] * 5 for _ in range(5)]
    padded = bytearray(data)
    padded.append(0x01)
    while len(padded) % _RATE != 0:
        padded.append(0x00)
    padded[-1] |= 0x80
    for offset in range(0, len(padded), _RATE):
        block = padded[offset:offset + _RATE]
        for i in range(_RATE // 8):
            lane = int.from_bytes(block[i * 8:(i + 1) * 8], "little")
            state[i % 5][i // 5] ^= lane
        _keccak_f(state)
    out = bytearray()
    for i in range(4):
        out += state[i % 5][i // 5].to_bytes(8, "little")
    return bytes(out)


def keccak256_hex(data: bytes) -> str:
    return "0x" + keccak256(data).hex()


def is_hex_address(value: object) -> bool:
    if not isinstance(value, str) or len(value) != 42 or not value.startswith("0x"):
        return False
    try:
        int(value[2:], 16)
    except ValueError:
        return False
    return True


def to_checksum_address(address: str) -> str:
    """EIP-55 checksum encoding. Input must be a 0x-prefixed 40-hex address."""
    if not is_hex_address(address):
        raise ValueError(f"not a hex address: {address!r}")
    low = address[2:].lower()
    digest = keccak256(low.encode("ascii")).hex()
    out = []
    for ch, nib in zip(low, digest):
        out.append(ch.upper() if ch in "abcdef" and int(nib, 16) >= 8 else ch)
    return "0x" + "".join(out)


def checksum_status(address: str) -> str:
    """Return 'lowercase', 'uppercase', 'valid', or 'invalid' for an address string."""
    if not is_hex_address(address):
        return "invalid"
    body = address[2:]
    if body == body.lower():
        return "lowercase"
    if body == body.upper():
        return "uppercase"
    return "valid" if to_checksum_address(address) == address else "invalid"


if __name__ == "__main__":
    arg = sys.argv[1] if len(sys.argv) > 1 else ""
    if arg.startswith("0x"):
        print(keccak256_hex(bytes.fromhex(arg[2:])))
    else:
        print(keccak256_hex(arg.encode("utf-8")))
