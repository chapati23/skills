"""Tests for analyze.py: backlinks resolve [[links]] by filename and by name: slug."""
import os
import re
import subprocess
import sys
import tempfile
import unittest

ANALYZE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "analyze.py")


def write(path, text):
    with open(path, "w", encoding="utf-8") as f:
        f.write(text)


def run(memdir):
    out = subprocess.run(
        [sys.executable, ANALYZE, os.path.join(memdir, "MEMORY.md")],
        capture_output=True, text=True, timeout=60,
        env={**os.environ, "PYTHONDONTWRITEBYTECODE": "1"},
    )
    if out.returncode != 0:
        raise AssertionError(out.stdout + out.stderr)
    return out.stdout


def section(report, num):
    m = re.search(r"\[%d\][^\n]*\n(.*?)(?=\n\[\d\]|\n=)" % num, report, re.S)
    return m.group(1) if m else ""


class BacklinkTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()

    def store(self, files):
        index = "".join(f"- [{fn}]({fn}) — hook for {fn[:-3]}\n" for fn in files)
        write(os.path.join(self.dir, "MEMORY.md"), index)
        for fn, body in files.items():
            write(os.path.join(self.dir, fn), body)

    def test_link_by_name_slug_is_a_backlink(self):
        self.store({
            "reference_foo.md": "---\nname: reference-foo\ntype: reference\n---\nFoo.\n",
            "user_bar.md": "---\nname: user-bar\ntype: user\n---\nSee [[reference-foo]].\n",
        })
        report = run(self.dir)
        self.assertIn("reference_foo.md  <-  user_bar.md", section(report, 7))
        self.assertIn("dangling [[links]]   : none", section(report, 3))

    def test_alias_unlike_the_filename_is_a_backlink(self):
        self.store({
            "reference_foo.md": "---\nname: Foo-Dashboard\ntype: reference\n---\nFoo.\n",
            "user_bar.md": "---\ntype: user\n---\nSee [[foo-dashboard]].\n",
        })
        self.assertIn("reference_foo.md  <-  user_bar.md", section(run(self.dir), 7))

    def test_link_by_filename_stem_is_a_backlink(self):
        self.store({
            "reference_foo.md": "---\nname: something-else\ntype: reference\n---\nFoo.\n",
            "user_bar.md": "---\ntype: user\n---\nSee [[reference_foo]].\n",
        })
        self.assertIn("reference_foo.md  <-  user_bar.md", section(run(self.dir), 7))

    def test_self_link_and_dangling_link(self):
        self.store({
            "reference_foo.md": "---\nname: reference-foo\ntype: reference\n---\n[[reference-foo]] [[gone]]\n",
        })
        report = run(self.dir)
        self.assertIn("no internal [[links]] found", section(report, 7))
        self.assertIn("reference_foo.md  →  [[gone]]", section(report, 3))


if __name__ == "__main__":
    unittest.main()
