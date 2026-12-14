#!/usr/bin/env python3
"""Lint the skill's documented commands: the live RPC endpoint never appears as a process argument.

Many RPC providers put the API key in the URL, and other users of the machine can
read process arguments. cast and target_packet.py read the endpoint from the
environment variable ETH_RPC_URL, so no documented command passes it. Commands
against the local fork keep --rpc-url "$FORK_RPC". anvil starts the fork through
the alias "live", which a foundry.toml line resolves from ETH_RPC_URL; both lines
are pinned in references/local-fork.md.
"""

from __future__ import annotations

import glob
import os
import re
import unittest

SKILL_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FORK_PATH = "references/local-fork.md"
ANVIL_LINE = '(cd "$FORK_DIR" && anvil --fork-url live --fork-block-number "$PIN_BLOCK" --port 18545)'
TOML_LINE = 'live = "${ETH_RPC_URL}"'  # anvil expands it when it reads foundry.toml; the shell never does
FORK_VALUE = '"$FORK_RPC"'

VALUE = r"""(?:=|[ \t]+)("[^"]*"|'[^']*'|[^\s`)]+)"""  # an option's value, quoted or bare
RPC_URL_FLAG = re.compile(r"--rpc-url" + VALUE)  # cast's option, and an alias of anvil's --fork-url
CAST_SHORT_FLAG = re.compile(r"""(?<!\S)-r(?:=|[ \t]*)("[^"]*"|'[^']*'|[^\s`)]+)""")  # cast also takes -rVALUE
FORK_URL_FLAG = re.compile(r"--fork-url" + VALUE)
ANVIL_SHORT_FLAG = re.compile(r"(?<!\S)-f" + VALUE)
BARE_RPC_URL = re.compile(r"(?<![A-Za-z0-9_])RPC_URL(?![A-Za-z0-9_])")
ETH_RPC_URL_EXPANSION = re.compile(r"\$\{?ETH_RPC_URL\b")
CURL_COMMAND = re.compile(r"(?:^|[\s;|&(`])curl\s")
CAST_JSON_PIPE = re.compile(r"(?:^|[\s;&(`])cast\s[^|;&]*--json\b[^|;&]*\|(?!\|)\s*")  # cast ... --json and the pipe after it
JQ_PREFIX = 'if type == "object" and .success == false then error(.errors | tostring) else (.data? // .) end'  # opens every jq program on cast --json output
JQ_OPTION = r"""(?:--(?:arg|argjson|slurpfile|rawfile)[ \t]+\S+[ \t]+(?:"[^"]*"|'[^']*'|\S+)|--?[A-Za-z][\w-]*)"""
JQ_STAGE = re.compile(r"jq(?:[ \t]+" + JQ_OPTION + r")*[ \t]+'" + re.escape(JQ_PREFIX) + r"(?: \||')")  # jq, its options, then a program that opens with JQ_PREFIX
SEGMENT_END = re.compile(r"\|\|?|&&|;|\$\(|`")  # where one shell command ends and the next starts


def documented_files() -> list[str]:
    """SKILL.md, references/*.md and every file under assets/, as paths relative to the skill root."""
    paths = ["SKILL.md", *glob.glob("references/*.md", root_dir=SKILL_ROOT),
             *glob.glob("assets/**/*", root_dir=SKILL_ROOT, recursive=True)]
    return sorted(p for p in paths if os.path.isfile(os.path.join(SKILL_ROOT, p)))


def segments(line: str, command: str) -> list[str]:
    """Return each shell command in line that runs command, from that word on.

    The word may follow assignments or a wrapper such as timeout or env.
    """
    found = []
    for segment in SEGMENT_END.split(line):
        words = segment.split()
        if command in words:
            found.append(" ".join(words[words.index(command):]))
    return found


def is_endpoint(value: str) -> bool:
    return "$" in value or "://" in value


def line_violations(path: str, line: str) -> list[str]:
    """Return one message per rule that the (logical) line breaks."""
    found = []
    for value in RPC_URL_FLAG.findall(line):
        if value != FORK_VALUE:
            found.append(f"--rpc-url with a value other than {FORK_VALUE}: cast reads the live endpoint from ETH_RPC_URL")
    for value in (v for cast in segments(line, "cast") for v in CAST_SHORT_FLAG.findall(cast)):
        if value != FORK_VALUE:
            found.append(f"cast -r with a value other than {FORK_VALUE}: cast reads the live endpoint from ETH_RPC_URL")
    if BARE_RPC_URL.search(line):
        found.append("RPC_URL: the variable is ETH_RPC_URL")
    if ETH_RPC_URL_EXPANSION.search(line) and not (path == FORK_PATH and line.strip() == TOML_LINE):
        found.append("$ETH_RPC_URL expanded: the endpoint becomes a process argument or output")
    fork_values = FORK_URL_FLAG.findall(line) + [v for anvil in segments(line, "anvil") for v in ANVIL_SHORT_FLAG.findall(anvil)]
    if any(is_endpoint(value) for value in fork_values):
        found.append("anvil fork URL as an argument: start anvil with the alias live (references/local-fork.md)")
    elif fork_values and not (path == FORK_PATH and line.strip() == ANVIL_LINE):
        found.append("--fork-url outside the one anvil line in references/local-fork.md")
    for match in CAST_JSON_PIPE.finditer(line):
        if not JQ_STAGE.match(line, match.end()):
            found.append("the stage after cast --json | must be jq with a program that starts with JQ_PREFIX (cast wraps some output in an envelope and prints errors as one)")
    for match in CURL_COMMAND.finditer(line):
        command = SEGMENT_END.split(line[match.end():], 1)[0]
        if is_endpoint(command):
            found.append("curl with a URL or a variable argument: use cast rpc")
    return found


def logical_lines(text: str) -> list[tuple[int, str]]:
    """Join backslash-continued lines and lines that end with a pipe; return (first line number, joined text) pairs."""
    joined, start, parts = [], 0, []
    for number, line in enumerate(text.splitlines(), start=1):
        if not parts:
            start = number
        if line.endswith("\\"):
            parts.append(line[:-1])
            continue
        if line.rstrip().endswith("|") and not line.lstrip().startswith("|"):  # a Markdown table row also ends with a pipe
            parts.append(line)
            continue
        joined.append((start, " ".join([*parts, line])))
        parts = []
    if parts:
        joined.append((start, " ".join(parts)))
    return joined


def violations(path: str, text: str) -> list[str]:
    return [f"{path}:{number}: {message}"
            for number, line in logical_lines(text)
            for message in line_violations(path, line)]


def read(path: str) -> str:
    with open(os.path.join(SKILL_ROOT, path), encoding="utf-8") as fh:
        return fh.read()


class ReferenceCommandTests(unittest.TestCase):
    def test_documented_commands_keep_the_endpoint_out_of_arguments(self):
        paths = documented_files()
        self.assertIn("references/chains.md", paths)
        self.assertIn("assets/report-template.md", paths)
        found = [v for path in paths for v in violations(path, read(path))]
        self.assertEqual(found, [], "\n".join(found))

    def test_the_fork_start_lines_are_pinned_once(self):
        lines = [line.strip() for line in read(FORK_PATH).splitlines()]
        for pinned in (ANVIL_LINE, TOML_LINE):
            with self.subTest(pinned):
                self.assertEqual(lines.count(pinned), 1)
                others = [p for p in documented_files() if p != FORK_PATH and pinned in read(p)]
                self.assertEqual(others, [])

    def test_each_rule_flags_its_pattern(self):
        bad = [
            'cast call "$TOKEN" "owner()(address)" --rpc-url "$ETH_RPC_URL" --block "$PIN_BLOCK"',
            "cast chain-id --rpc-url=https://rpc.example/v2/KEY",
            'python3 target_packet.py --rpc-url "$RPC" --chain-id 1',
            'cast call "$TOKEN" "owner()(address)" -r "$MAINNET" --block "$PIN_BLOCK"',
            "cast block latest -r https://rpc.example/v2/KEY",
            'X=1 cast chain-id -r=https://rpc.example/v2/KEY',
            "Use `$RPC_URL` in every command.",
            'echo "$ETH_RPC_URL"',
            '[ -n "${ETH_RPC_URL:-}" ] || echo "${ETH_RPC_URL:-}"',
            'anvil --fork-url "$ETH_RPC_URL" --fork-block-number "$PIN_BLOCK"',
            "anvil --fork-url https://rpc.example/v2/KEY",
            'anvil -f "$LIVE" --port 18545',
            'anvil --rpc-url "$LIVE" --port 18545',
            "anvil --fork-url mainnet --port 18545",
            "curl -s -X POST \"$ETH_RPC_URL\" --data '{}'",
            "curl -s -X POST \"${MAINNET}\" --data '{}'",
            "curl -s https://rpc.example/v2/KEY -d '{}'",
            "curl -s -X POST -H 'content-type: application/json' \\\n  --data '{}' \"$ENDPOINT\"",
            "cast logs --address \"$T\" \\\n  -r \"$MAINNET\" --json",
            'cast chain-id -r"$MAINNET"',
            "cast chain-id -rhttps://rpc.example/v2/KEY",
            'timeout 30 cast chain-id -r "$MAINNET"',
            'env FOO=1 cast chain-id -r "$MAINNET"',
            'timeout 60 anvil -f "$LIVE" --port 18545',
        ]
        for text in bad:
            with self.subTest(text=text):
                self.assertTrue(violations("references/example.md", text))
        self.assertTrue(line_violations("references/example.md", ANVIL_LINE))  # pinned only in local-fork.md
        self.assertTrue(line_violations("references/example.md", TOML_LINE))
        # The bare form would move the caller's working directory into the fork directory.
        self.assertTrue(line_violations(FORK_PATH, 'anvil --fork-url live --fork-block-number "$PIN_BLOCK" --port 18545'))
        good = [
            'cast call "$TOKEN" "owner()(address)" --block "$PIN_BLOCK"',
            'cast rpc anvil_nodeInfo --rpc-url "$FORK_RPC"',
            'cast call "$TOKEN" "owner()(address)" -r "$FORK_RPC"',
            'timeout 30 cast call "$TOKEN" "owner()(address)" -r"$FORK_RPC"',
            "cast block \"$PIN_BLOCK\" --rpc-url \"$FORK_RPC\" --json | jq -r '" + JQ_PREFIX + " | .hash'",
            "Set the endpoint in the environment as `ETH_RPC_URL`. The helper refuses `--rpc-url`.",
            "cast rpc web3_clientVersion",
            "SNAP=$(cast rpc evm_snapshot --rpc-url \"$FORK_RPC\")",
            'ETH_RPC_URL="$DEST_ETH_RPC_URL" cast block latest --json',
            'if [ -n "$(printenv ETH_RPC_URL)" ]; then',
            "  echo 'ETH_RPC_URL is not exported or is empty: stop'",
            "Do not use `curl` for RPC calls.",
            'rm -f "$FORK_DIR/foundry.toml"',
        ]
        for text in good:
            with self.subTest(text=text):
                self.assertEqual(violations("references/example.md", text), [])
        self.assertEqual(line_violations(FORK_PATH, ANVIL_LINE), [])
        self.assertEqual(line_violations(FORK_PATH, TOML_LINE), [])

    def test_jq_on_cast_json_starts_with_the_prefix(self):
        loose = "(.data? // .)"
        bad = [
            'cast block "$PIN_BLOCK" --rpc-url "$FORK_RPC" --json | jq -r .hash',
            'cast block "$PIN_BLOCK" --json | jq \'{number, hash, timestamp}\'',
            "cast receipt \"$TX\" --json | jq '.logs[] | {address, topics, data}'",
            "cast receipt \"$TX\" --json | jq '.status, (.logs | length)'",
            "cast receipt \"$TX\" --json | jq '{status, gasUsed, effectiveGasPrice, from}'",
            "cast receipt \"$Q\" --json | jq --arg quote \"$QUOTE\" '.logs[] | select(.address == ($quote | ascii_downcase))'",
            "cast logs --address \"$T\" \\\n  --json | jq -r '.[].data'",
            "cast block latest --json | jq -r '.data.hash'",
            "cast tx \"$H\" --json | jq -c '.input'",
            # the loose prefix reads an error envelope as a payload
            "cast block \"$PIN_BLOCK\" --json | jq -r '" + loose + ".hash'",
            "cast block \"$PIN_BLOCK\" --json | jq '" + loose + " | {number, hash, timestamp}'",
            "cast receipt \"$TX\" --json | jq '" + loose + " | .logs[] | {address, topics, data}'",
            "cast receipt \"$TX\" --json | jq '" + loose + " | .status, (.logs | length)'",
            "cast receipt \"$TX\" --json | jq '" + loose + " | {status, gasUsed, effectiveGasPrice, from}'",
            "cast receipt \"$Q\" --json | jq '" + loose + " | .logs[] | select(.address == ($quote | ascii_downcase))' --arg quote \"$QUOTE\"",
            "cast logs --address \"$T\" --json | jq '" + loose + " | last'",
            # another stage between cast and jq; cast prints one JSON document on one line
            "cast logs --address \"$T\" --json | tail -n 1 | jq '" + JQ_PREFIX + " | last'",
            "cast logs --address \"$T\" --json | tail -n 1",
            'cast chain-id --json | tee out.json',
            "cast block latest --json | head -c 100 | jq -r .hash",
            # a second pipeline on the same logical line
            "cast block 1 --json | jq '" + JQ_PREFIX + " | .hash'; cast block 2 --json | jq -r .hash",
            "cast block 1 --json | jq -r '" + JQ_PREFIX + " | .hash' && cast block 2 --json | jq -r .hash",
            "A=$(cast block 1 --json | jq -r '" + JQ_PREFIX + " | .hash') B=$(cast block 2 --json | jq -r .hash)",
            # a pipe at the end of a line continues on the next line
            "cast block latest --json |\njq -r .hash",
        ]
        for text in bad:
            with self.subTest(text=text):
                self.assertTrue(violations("references/example.md", text))
        good = [
            "cast block \"$PIN_BLOCK\" --json | jq -r '" + JQ_PREFIX + " | .hash'",
            "cast block \"$PIN_BLOCK\" --json | jq '" + JQ_PREFIX + " | {number, hash, timestamp}'",
            "cast block \"$PIN_BLOCK\" --json | jq -r '" + JQ_PREFIX + "'",
            "cast receipt \"$TX\" --json | jq '" + JQ_PREFIX + " | .logs[] | {address, topics, data}'",
            "cast receipt \"$TX\" --json | jq '" + JQ_PREFIX + " | .status, (.logs | length)'",
            "cast receipt \"$TX\" --json | jq '" + JQ_PREFIX + " | {status, gasUsed, effectiveGasPrice, from}'",
            "cast receipt \"$Q\" --json | jq '" + JQ_PREFIX + " | .logs[] | select(.address == ($quote | ascii_downcase))' --arg quote \"$QUOTE\"",
            "cast receipt \"$Q\" --json | jq --arg quote \"$QUOTE\" '" + JQ_PREFIX + " | .logs[] | select(.address == ($quote | ascii_downcase))'",
            "cast logs --address \"$T\" \\\n  --json | jq '" + JQ_PREFIX + " | last'",
            "cast logs --address \"$T\" --json |\njq '" + JQ_PREFIX + " | last'",
            "cast block 1 --json | jq -r '" + JQ_PREFIX + " | .hash'; cast block 2 --json | jq -r '" + JQ_PREFIX + " | .hash'",
            # no pipe after cast --json
            'cast block latest --json',
            'cast logs --address "$T" --json >> "$OUT_FILE"',
            'CHUNK=$(cast logs --address "$T" --json)',
            "echo \"$OUT\" | jq -r .hash",
            "echo '{}' | jq -r .hash",
            'cast block "$PIN_BLOCK" -f hash',
            'cast block "$PIN_BLOCK" --rpc-url "$FORK_RPC" -f hash',
            "cast call \"$TOKEN\" 'decimals()(uint8)' | jq -r .x",
            "| Command | Output |\n| --- | --- |\n| `cast block latest -f hash` | a hash |",
        ]
        for text in good:
            with self.subTest(text=text):
                self.assertEqual(violations("references/example.md", text), [])

    def test_messages_name_the_flag_but_not_its_value(self):
        # A rejected value can be a credentialed URL; CI logs must not show it.
        secret = "https://user:PW-5e1a@rpc.example/v2/KEY-5e1a?apikey=Q-5e1a"
        for line in (f"cast chain-id --rpc-url {secret}", f'cast chain-id --rpc-url="{secret}"',
                     f"cast chain-id -r {secret}", f"cast chain-id -r{secret}",
                     f"anvil --fork-url {secret}", f"anvil -f {secret}"):
            with self.subTest(line=line.split(" ", 2)[-1][:12]):
                found = violations("references/example.md", line)
                self.assertTrue(found)
                for message in found:
                    self.assertTrue(message.startswith("references/example.md:1: "), message)
                    for part in ("PW-5e1a", "KEY-5e1a", "Q-5e1a", "rpc.example"):
                        self.assertNotIn(part, message)


if __name__ == "__main__":
    unittest.main(verbosity=2)
