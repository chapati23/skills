#!/usr/bin/env python3
"""Tests for cmux_send.py title resolution. Synthetic cmux tree fixtures only."""

from __future__ import annotations

import copy
import io
import json
import os
import subprocess
import sys
import unittest
from unittest import mock

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import cmux_send  # noqa: E402


def surface(ref: str, title: str, kind: str = "terminal") -> dict:
    n = ref.split(":")[1]
    return {"ref": ref, "id": f"UUID-{n}", "title": title, "type": kind, "pane_ref": "pane:" + n}


def tree(*workspaces: tuple[str, list[dict]], caller: str = "surface:9") -> dict:
    return {
        "caller": {"surface_ref": caller, "surface_id": "UUID-" + caller.split(":")[1]},
        "windows": [{"ref": "window:1", "workspaces": [
            {"ref": f"workspace:{i}", "title": name, "panes": [{"ref": "pane:x", "surfaces": items}]}
            for i, (name, items) in enumerate(workspaces)
        ]}],
    }


FIXTURE = tree(
    ("Private CI", [surface("surface:3", "private-ci | orchard"), surface("surface:9", "Skillguard checks")]),
    ("Orchard", [surface("surface:5", "~/orchard"), surface("surface:6", "~/orchard"),
                 surface("surface:7", "Orchard Workspace Sync")]),
    ("Web", [surface("surface:8", "Docs", kind="browser")]),
)


class ResolveTests(unittest.TestCase):
    def test_exact_title(self) -> None:
        self.assertEqual(cmux_send.resolve(FIXTURE, "private-ci | orchard")["ref"], "surface:3")

    def test_case_insensitive_title(self) -> None:
        self.assertEqual(cmux_send.resolve(FIXTURE, "ORCHARD WORKSPACE SYNC")["ref"], "surface:7")

    def test_unique_substring(self) -> None:
        self.assertEqual(cmux_send.resolve(FIXTURE, "private-ci")["ref"], "surface:3")

    def test_exact_match_wins_over_substring(self) -> None:
        fixture = tree(("W", [surface("surface:1", "ci"), surface("surface:2", "private-ci")]))
        self.assertEqual(cmux_send.resolve(fixture, "ci")["ref"], "surface:1")

    def test_duplicate_titles_are_ambiguous(self) -> None:
        with self.assertRaisesRegex(cmux_send.ResolveError, "ambiguous"):
            cmux_send.resolve(FIXTURE, "~/orchard")

    def test_ambiguous_substring_lists_candidates(self) -> None:
        with self.assertRaisesRegex(cmux_send.ResolveError, r"UUID-3[\s\S]*UUID-7"):
            cmux_send.resolve(FIXTURE, "orchard")

    def test_caller_is_never_a_target(self) -> None:
        with self.assertRaisesRegex(cmux_send.ResolveError, "no surface"):
            cmux_send.resolve(FIXTURE, "Skillguard checks")

    def test_browser_surfaces_are_skipped(self) -> None:
        with self.assertRaisesRegex(cmux_send.ResolveError, "no surface"):
            cmux_send.resolve(FIXTURE, "Docs")

    def test_unknown_and_empty_titles_fail(self) -> None:
        for title in ("nothing-here", "   "):
            with self.assertRaises(cmux_send.ResolveError):
                cmux_send.resolve(FIXTURE, title)

    def test_workspace_title_is_reported(self) -> None:
        self.assertEqual(cmux_send.resolve(FIXTURE, "private-ci")["workspace"], "Private CI")


    def test_ambiguous_list_gives_stable_ids(self) -> None:
        with self.assertRaisesRegex(cmux_send.ResolveError, r"UUID-5[\s\S]*UUID-6"):
            cmux_send.resolve(FIXTURE, "~/orchard")

    def test_uuid_selects_one_of_duplicate_titles(self) -> None:
        self.assertEqual(cmux_send.resolve(FIXTURE, "uuid-6")["ref"], "surface:6")

    def test_caller_uuid_is_never_a_target(self) -> None:
        with self.assertRaises(cmux_send.ResolveError):
            cmux_send.resolve(FIXTURE, "UUID-9")

    def test_no_match_lists_workspaces(self) -> None:
        with self.assertRaisesRegex(cmux_send.ResolveError, r"no surface[\s\S]*workspace 'Orchard'"):
            cmux_send.resolve(FIXTURE, "nothing-here")


class MainTests(unittest.TestCase):
    """Drive main() with a fake cmux; no real cmux socket is touched."""

    def run_main(self, argv: list[str], stdin: str, fixture: dict = FIXTURE) -> tuple[int, list[list[str]], str]:
        calls: list[list[str]] = []
        sent: list[str] = []

        def fake_run(command, **kwargs):
            calls.append(command)
            if command[:2] == ["cmux", "tree"]:
                return subprocess.CompletedProcess(command, 0, stdout=json.dumps(fixture))
            sent.append(kwargs.get("input", ""))
            return subprocess.CompletedProcess(command, 0)

        with mock.patch.object(cmux_send.subprocess, "run", fake_run), \
                mock.patch.object(cmux_send.sys, "stdin", io.StringIO(stdin)), \
                mock.patch.object(cmux_send.sys, "stderr", io.StringIO()):
            code = cmux_send.main(argv)
        return code, calls, sent[0] if sent else ""

    def test_sends_to_stable_uuid_with_reply_line(self) -> None:
        code, calls, sent = self.run_main(["private-ci"], "Do X.")
        self.assertEqual(code, 0)
        self.assertIn("--id-format", calls[0])
        self.assertEqual(calls[1][:4], ["cmux", "agent", "message", "UUID-3"])
        self.assertIn("Sent from surface UUID-9", sent)
        self.assertNotIn("cmux agent message", sent)

    def test_dry_run_needs_no_message(self) -> None:
        code, calls, _ = self.run_main(["--dry-run", "private-ci"], "")
        self.assertEqual(code, 0)
        self.assertEqual(len(calls), 1)

    def test_missing_uuid_is_refused(self) -> None:
        fixture = copy.deepcopy(FIXTURE)
        fixture["windows"][0]["workspaces"][0]["panes"][0]["surfaces"][0].pop("id")
        code, calls, _ = self.run_main(["private-ci"], "Do X.", fixture)
        self.assertEqual(code, 3)
        self.assertEqual(len(calls), 1)

    def test_reply_uses_cmux_recorded_sender(self) -> None:
        code, calls, sent = self.run_main(["--reply-to", "msg-123"], "Ack.")
        self.assertEqual(code, 0)
        self.assertEqual(calls, [["cmux", "agent", "message", "--reply-to", "msg-123", "-"]])
        self.assertEqual(sent, "Ack.")

    def test_empty_message_is_refused(self) -> None:
        code, calls, _ = self.run_main(["private-ci"], "  ")
        self.assertEqual(code, 2)
        self.assertEqual(calls, [])


class ReplyLineTests(unittest.TestCase):
    def test_reply_line_names_caller(self) -> None:
        text = cmux_send.with_reply_line("Do X.\n", "surface:9")
        self.assertTrue(text.startswith("Do X."))
        self.assertIn("Sent from surface surface:9", text)

    def test_no_caller_leaves_text_unchanged(self) -> None:
        self.assertEqual(cmux_send.with_reply_line("Do X.", None), "Do X.")


if __name__ == "__main__":
    unittest.main()
