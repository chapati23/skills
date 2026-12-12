#!/usr/bin/env python3
"""Send a message to another cmux pane, addressed by its surface title.

Usage: cmux_send.py [--dry-run] <surface-title-or-uuid> < message.txt
       cmux_send.py --reply-to <message-id> < reply.txt

A surface UUID selects that pane directly. A title resolves against
`cmux tree --all --json`: an exact match first,
then a case-insensitive match, then a unique case-insensitive substring.
No match or several matches is an error that lists the candidates. The
caller's own pane is never a target. The message ends with informational
caller metadata. Reply with --reply-to <message-id>, so cmux selects the
sender surface it recorded.
"""

from __future__ import annotations

import json
import subprocess
import sys

MAX_MESSAGE_BYTES = 16 * 1024


class ResolveError(Exception):
    pass


def surfaces(tree: dict) -> list[dict]:
    found: list[dict] = []

    def walk(node: object, workspace: str) -> None:
        if isinstance(node, dict):
            if str(node.get("ref", "")).startswith("workspace:"):
                workspace = str(node.get("title") or node.get("name") or workspace)
            if str(node.get("ref", "")).startswith("surface:") and "title" in node:
                found.append({"ref": node["ref"], "id": node.get("id"), "title": str(node["title"] or ""),
                              "type": node.get("type"), "workspace": workspace})
            for value in node.values():
                walk(value, workspace)
        elif isinstance(node, list):
            for value in node:
                walk(value, workspace)

    walk(tree.get("windows", []), "")
    return found


def describe(s: dict) -> str:
    return f"  {s.get('id') or s['ref']}  {s['title']!r}  (workspace {s['workspace']!r})"


def caller_id(tree: dict) -> str | None:
    caller = tree.get("caller") or {}
    return caller.get("surface_id") or caller.get("surface_ref")


def resolve(tree: dict, title: str) -> dict:
    caller = tree.get("caller") or {}
    own = {caller.get("surface_id"), caller.get("surface_ref")} - {None}
    candidates = [s for s in surfaces(tree)
                  if s["ref"] not in own and s.get("id") not in own and s["type"] == "terminal"]
    wanted = title.strip()
    if not wanted:
        raise ResolveError("empty surface title")
    by_id = [s for s in candidates if s.get("id") and s["id"].casefold() == wanted.casefold()]
    if by_id:
        return by_id[0]
    for match in (
        lambda s: s["title"] == wanted,
        lambda s: s["title"].casefold() == wanted.casefold(),
        lambda s: wanted.casefold() in s["title"].casefold(),
    ):
        hits = [s for s in candidates if match(s)]
        if len(hits) == 1:
            return hits[0]
        if len(hits) > 1:
            listing = "\n".join(describe(s) for s in hits)
            raise ResolveError(f"surface title {wanted!r} is ambiguous; pass one UUID instead:\n{listing}")
    listing = "\n".join(describe(s) for s in candidates)
    raise ResolveError(f"no surface titled {wanted!r}; candidates:\n{listing}")


def with_reply_line(text: str, caller: str | None) -> str:
    if not caller:
        return text
    return f"{text.rstrip()}\n\nSent from surface {caller}. Reply with the cmux-message skill's --reply-to option."


def reply(message_id: str) -> int:
    """Answer a received message. cmux routes it to the sender surface it recorded."""
    text = sys.stdin.read()
    if not text.strip() or len(text.encode()) > MAX_MESSAGE_BYTES:
        print("cmux_send: reply text must be non-empty and within the size limit", file=sys.stderr)
        return 2
    return subprocess.run(["cmux", "agent", "message", "--reply-to", message_id, "-"],
                          input=text, text=True).returncode


def main(argv: list[str]) -> int:
    if len(argv) == 2 and argv[0] == "--reply-to":
        return reply(argv[1])
    dry_run = "--dry-run" in argv
    args = [a for a in argv if a != "--dry-run"]
    if len(args) != 1:
        print(__doc__.strip().splitlines()[2], file=sys.stderr)
        return 2
    text = ""
    if not dry_run:
        text = sys.stdin.read()
        if not text.strip():
            print("cmux_send: empty message on stdin", file=sys.stderr)
            return 2
        if len(text.encode()) > MAX_MESSAGE_BYTES:
            print(f"cmux_send: message exceeds {MAX_MESSAGE_BYTES} bytes", file=sys.stderr)
            return 2
    # UUIDs: a surface:N ref is resolved relative to the caller's window.
    tree = json.loads(subprocess.run(["cmux", "tree", "--all", "--json", "--id-format", "both"], check=True,
                                     capture_output=True, text=True).stdout)
    try:
        target = resolve(tree, args[0])
    except ResolveError as error:
        print(f"cmux_send: {error}", file=sys.stderr)
        return 3
    if not target.get("id"):
        print(f"cmux_send: no stable id for {target['ref']}; refusing a window-relative ref", file=sys.stderr)
        return 3
    caller = caller_id(tree)
    print(f"cmux_send:{describe(target)}", file=sys.stderr)
    if dry_run:
        return 0
    command = ["cmux", "agent", "message", target["id"]]
    label = (tree.get("caller") or {}).get("surface_ref")
    if label:
        command += ["--from", label]
    command.append("-")
    return subprocess.run(command, input=with_reply_line(text, caller), text=True).returncode


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
