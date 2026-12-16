# check: serial
"""Behaviour tests for typefully/scripts/typefully.sh against a local stub API.

The script under test is copied with API_BASE pointed at a loopback stub, so no
request leaves the machine and no real credential is used. Run: python3 <file>.
"""

import http.server
import json
import os
import pathlib
import re
import shlex
import subprocess
import tempfile
import threading
import time
import unittest

SCRIPT = pathlib.Path(__file__).resolve().parent.parent / "scripts" / "typefully.sh"
HELPER = SCRIPT.with_name("typefully_posts.py")
UUID_RX = r"[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}"
MEDIA_A = "550e8400-e29b-41d4-a716-446655440000"
MEDIA_B = "550e8400-e29b-41d4-a716-446655440001"
MEDIA_C = "550e8400-e29b-41d4-a716-446655440002"
UPLOAD_URL = "https://typefully-uploads.s3.amazonaws.com/u/photo_1.png?X-Amz-Signature=abc"

# The only request forms the stub serves: the documented Typefully v2 routes the
# script uses. Anything else gets a 599 and is recorded as unserved, and every
# test fails when an unserved request was made.
ROUTES = [
    ("GET", re.compile(r"/social-sets")),
    ("GET", re.compile(r"/social-sets/\d+/drafts\?limit=\d+(&status=[a-z_]+)?")),
    ("GET", re.compile(r"/social-sets/\d+/drafts/\d+")),
    ("POST", re.compile(r"/social-sets/\d+/drafts")),
    ("PATCH", re.compile(r"/social-sets/\d+/drafts/\d+")),
    ("DELETE", re.compile(r"/social-sets/\d+/drafts/\d+")),
    ("POST", re.compile(r"/social-sets/\d+/media/upload")),
    ("GET", re.compile(r"/social-sets/\d+/media/" + UUID_RX)),
]


def served(method, path):
    path = path[len("/slow"):] if path.startswith("/slow/") else path
    return any(m == method and rx.fullmatch(path) for m, rx in ROUTES)


class Stub(http.server.BaseHTTPRequestHandler):
    """Records every request; serves only ROUTES, with a paginated /social-sets."""

    def _handle(self):
        n = int(self.headers.get("Content-Length") or 0)
        body = self.rfile.read(n).decode() if n else ""
        srv = self.server
        srv.requests.append({
            "method": self.command,
            "path": self.path,
            "auth": self.headers.get("Authorization"),
            "body": body,
        })
        if not served(self.command, self.path):
            srv.unserved.append(f"{self.command} {self.path}")
            self._reply(599, {"error": "unserved request form"})
            return
        if self.path.startswith("/slow/"):
            time.sleep(5)
        if self.path == "/social-sets":
            out = {"count": srv.social_sets, "limit": 10, "offset": 0,
                   "next": None, "previous": None,
                   "results": [{"id": 42 + i, "username": "u", "name": "n"}
                               for i in range(srv.social_sets)]}
        elif self.path.endswith("/media/upload"):
            self._reply(201, {"media_id": MEDIA_A, "upload_url": UPLOAD_URL})
            return
        elif "/media/" in self.path:
            state = srv.media_states.pop(0) if srv.media_states else "ready"
            out = {"media_id": MEDIA_A, "file_name": "photo_1.png", "status": state}
        elif self.command == "GET" and re.fullmatch(r"/social-sets/\d+/drafts/\d+", self.path):
            out = srv.draft
        else:
            out = {"ok": True}
        self._reply(200, out)

    def _reply(self, status, out):
        data = json.dumps(out).encode()
        try:
            self.send_response(status)
            self.end_headers()
            self.wfile.write(data)
        except (BrokenPipeError, ConnectionResetError):
            pass

    do_GET = do_POST = do_PATCH = do_PUT = do_DELETE = _handle

    def log_message(self, *args):
        pass


class TypefullyScriptTest(unittest.TestCase):
    def setUp(self):
        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Stub)
        self.server.daemon_threads = True
        self.server.requests = []
        self.server.unserved = []
        self.addCleanup(lambda: self.assertEqual(self.server.unserved, [],
                                                 "unserved request forms"))
        self.server.social_sets = 1
        self.server.media_states = []
        self.server.draft = {"id": 5, "platforms": {}}
        threading.Thread(target=self.server.serve_forever, daemon=True).start()
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.addCleanup(self.server.server_close)
        self.addCleanup(self.server.shutdown)
        self.script = self._copy_script("", 60)

    def _copy_script(self, prefix, max_time):
        base = f"http://127.0.0.1:{self.server.server_address[1]}{prefix}"
        text = SCRIPT.read_text()
        self.assertIn('API_BASE="https://api.typefully.com/v2"\n', text)
        text = text.replace('API_BASE="https://api.typefully.com/v2"\n',
                            f'API_BASE="{base}"\n', 1)
        text = text.replace("CURL_MAX_TIME=60\n", f"CURL_MAX_TIME={max_time}\n", 1)
        self.assertIn("MEDIA_POLL_SECONDS=2\n", text)
        text = text.replace("MEDIA_POLL_SECONDS=2\n", "MEDIA_POLL_SECONDS=0\n", 1)
        path = pathlib.Path(self.tmp.name) / ("typefully" + prefix.replace("/", "-") + ".sh")
        path.write_text(text)
        (path.parent / HELPER.name).write_text(HELPER.read_text())
        return path

    def run_script(self, *args, stdin="", script=None, social_set=None, extra_env=None):
        env = {k: v for k, v in os.environ.items()
               if k.lower() not in ("http_proxy", "https_proxy", "all_proxy")}
        env.update({
            "TYPEFULLY_API_KEY": "test-key",
            "NO_PROXY": "127.0.0.1,localhost",
            "no_proxy": "127.0.0.1,localhost",
            # An empty store: the pass fallback must never reach a real one.
            "PASSWORD_STORE_DIR": os.path.join(self.tmp.name, "no-store"),
        })
        env.pop("TYPEFULLY_SOCIAL_SET_ID", None)
        if social_set is not None:
            env["TYPEFULLY_SOCIAL_SET_ID"] = social_set
        env.update(extra_env or {})
        return subprocess.run(["bash", str(script or self.script), *args],
                              input=stdin, capture_output=True, text=True,
                              env=env, timeout=60, check=False)

    def writes(self):
        return [r for r in self.server.requests if r["method"] != "GET"]

    def test_temp_file_goes_to_tmpdir(self):
        # macOS mktemp without a template ignores TMPDIR and writes to the
        # Darwin user temp folder, which a sandbox can deny. The shim fails
        # that form, as the sandbox did, and passes a template through.
        tmpdir = pathlib.Path(self.tmp.name) / "tmpdir"
        bindir = pathlib.Path(self.tmp.name) / "bin"
        tmpdir.mkdir()
        bindir.mkdir()
        real = subprocess.run(["bash", "-c", "command -v mktemp"],
                              capture_output=True, text=True, check=True).stdout.strip()
        shim = bindir / "mktemp"
        shim.write_text("#!/bin/bash\n"
                        "[ $# -eq 0 ] && { echo 'mkstemp failed' >&2; exit 1; }\n"
                        f"case \"$1\" in \"$TMPDIR\"/*) exec {shlex.quote(real)} \"$@\";; esac\n"
                        "echo \"template outside TMPDIR: $1\" >&2; exit 1\n")
        shim.chmod(0o755)
        res = self.run_script("get-draft", "5", extra_env={
            "TMPDIR": str(tmpdir), "PATH": f"{bindir}:{os.environ['PATH']}"})
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(list(tmpdir.iterdir()), [], "temp files left behind")

    def test_single_social_set_is_detected_from_the_paginated_list(self):
        res = self.run_script("get-draft", "5")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual([r["path"] for r in self.server.requests],
                         ["/social-sets", "/social-sets/42/drafts/5"])
        self.assertTrue(all(r["auth"] == "Bearer test-key"
                            for r in self.server.requests))

    def test_multiple_social_sets_stop_before_any_draft_request(self):
        self.server.social_sets = 3
        res = self.run_script("delete-draft", "5")
        self.assertEqual(res.returncode, 1)
        self.assertIn("Multiple social sets", res.stderr)
        self.assertEqual([r["path"] for r in self.server.requests], ["/social-sets"])

    def test_edit_and_schedule_use_patch(self):
        self.assertEqual(self.run_script("edit-draft", "5", "hi",
                                         social_set="7").returncode, 0)
        self.assertEqual(self.run_script("schedule-draft", "5", "next-free-slot",
                                         social_set="7").returncode, 0)
        self.assertEqual([(r["method"], r["path"]) for r in self.writes()],
                         [("PATCH", "/social-sets/7/drafts/5")] * 2)
        self.assertEqual(json.loads(self.writes()[1]["body"]),
                         {"publish_at": "next-free-slot"})

    def test_extra_arguments_refuse_a_write(self):
        for args in (("delete-draft", "5", "--dry-run"),
                     ("schedule-draft", "5", "now", "--dry-run"),
                     ("get-draft",)):
            res = self.run_script(*args, social_set="7")
            self.assertEqual(res.returncode, 2, args)
        self.assertEqual(self.server.requests, [])

    def test_thread_from_stdin_with_a_leading_option(self):
        res = self.run_script("create-draft", "--thread", stdin="one\n---\ntwo\n",
                              social_set="7")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual([(r["method"], r["path"]) for r in self.writes()],
                         [("POST", "/social-sets/7/drafts")])
        body = json.loads(self.writes()[0]["body"])
        self.assertEqual(body["platforms"]["x"]["posts"],
                         [{"text": "one"}, {"text": "two"}])

    def test_usage_errors_make_no_request(self):
        # An unknown command fails before the account lookup; an option without
        # a value fails before any draft request.
        res = self.run_script("foo")
        self.assertEqual(res.returncode, 2, res.stderr)
        for args in (("create-draft", "hi", "--platform"),
                     ("create-draft", "hi", "--platform", ""),
                     ("create-draft", "hi", "--schedule")):
            res = self.run_script(*args, social_set="7")
            self.assertEqual(res.returncode, 2, (args, res.stderr))
        self.assertEqual(self.server.requests, [])

    def test_create_draft_can_publish_now(self):
        res = self.run_script("create-draft", "hi", "--schedule", "now",
                              social_set="7")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(self.writes()[0]["body"])["publish_at"], "now")

    def test_thread_separators(self):
        cases = {"literal backslash-n": "one\\n---\\ntwo",
                 "CRLF": "one\r\n---\r\ntwo",
                 "LF": "one\n---\ntwo"}
        for name, text in cases.items():
            self.server.requests.clear()
            res = self.run_script("create-draft", text, "--thread", social_set="7")
            self.assertEqual(res.returncode, 0, (name, res.stderr))
            posts = json.loads(self.writes()[0]["body"])["platforms"]["x"]["posts"]
            self.assertEqual(posts, [{"text": "one"}, {"text": "two"}], name)

    def test_schedule_values_are_checked_before_sending(self):
        for bad in ("2027-03-01T09:00:00", '2027-03-01T09:00:00Z","x":"y'):
            res = self.run_script("create-draft", "hi", "--schedule", bad,
                                  social_set="7")
            self.assertEqual(res.returncode, 1, bad)
        self.assertEqual(self.server.requests, [])
        res = self.run_script("create-draft", "hi", "--schedule",
                              "2027-03-01T09:00:00+01:00", social_set="7")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(self.writes()[0]["body"])["publish_at"],
                         "2027-03-01T09:00:00+01:00")

    def test_list_drafts_checks_status_and_limit(self):
        for args in (("draft&x=1",), ("drafts",), ("draft", "0"),
                     ("draft", "51"), ("draft", "5x")):
            res = self.run_script("list-drafts", *args, social_set="7")
            self.assertEqual(res.returncode, 1, args)
        self.assertEqual(self.server.requests, [])
        res = self.run_script("list-drafts", "planned", "50", social_set="7")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual([r["path"] for r in self.server.requests],
                         ["/social-sets/7/drafts?limit=50&status=planned"])

    def test_a_hung_request_times_out(self):
        slow = self._copy_script("/slow", 1)
        start = time.monotonic()
        res = self.run_script("delete-draft", "5", script=slow, social_set="7")
        self.assertLess(time.monotonic() - start, 4.5)
        self.assertEqual(res.returncode, 1)
        self.assertIn("timed out", res.stderr)

    # --- Media ---

    def curl_shim(self, put_code="200", put_rc=0):
        """A PATH shim for curl: the presigned S3 PUT (curl -T) is recorded and
        answered locally, so no request leaves the machine; every other call
        goes to the real curl and the loopback stub."""
        bindir = pathlib.Path(self.tmp.name) / "shimbin"
        bindir.mkdir(exist_ok=True)
        real = subprocess.run(["bash", "-c", "command -v curl"],
                              capture_output=True, text=True, check=True).stdout.strip()
        self.put_log = pathlib.Path(self.tmp.name) / "put.json"
        shim = bindir / "curl"
        record = bindir / "record_put.py"
        record.write_text("import json, sys\n"
                          "with open(sys.argv[1], 'w') as f:\n"
                          "    json.dump({'argv': sys.argv[2:], 'config': sys.stdin.read()}, f)\n")
        shim.write_text(
            "#!/bin/bash\n"
            "loop=\n"
            # Only requests to the loopback stub reach the real curl; any
            # other form (the S3 PUT included) stays local.
            "for a in \"$@\"; do case \"$a\" in http://127.0.0.1:*) loop=1;; esac; done\n"
            f"[ -z \"$loop\" ] || exec {shlex.quote(real)} \"$@\"\n"
            f"python3 -I {shlex.quote(str(record))} {shlex.quote(str(self.put_log))} \"$@\"\n"
            f"printf %s {shlex.quote(put_code)}\n"
            f"exit {int(put_rc)}\n")
        shim.chmod(0o755)
        return {"PATH": f"{bindir}:{os.environ['PATH']}"}

    def media_file(self, name="photo 1.png"):
        path = pathlib.Path(self.tmp.name) / name
        path.write_bytes(b"\x89PNG fake")
        return str(path)

    def test_create_draft_attaches_media_per_post(self):
        res = self.run_script("create-draft", "one\n---\ntwo\n---\nthree", "--thread",
                              "--media", f"1={MEDIA_A}",
                              "--media", f"3={MEDIA_B},{MEDIA_C}",
                              "--platform", "x,linkedin", social_set="7")
        self.assertEqual(res.returncode, 0, res.stderr)
        platforms = json.loads(self.writes()[0]["body"])["platforms"]
        want = [{"text": "one", "media_ids": [MEDIA_A]}, {"text": "two"},
                {"text": "three", "media_ids": [MEDIA_B, MEDIA_C]}]
        self.assertEqual(platforms["x"]["posts"], want)
        self.assertEqual(platforms["linkedin"]["posts"], want)

    def test_bad_media_options_make_no_request(self):
        for spec in (f"3={MEDIA_A}", "1=not-a-uuid", f"x={MEDIA_A}", MEDIA_A,
                     f"0={MEDIA_A}", "1=,,", f"1={MEDIA_A},", "9" * 400 + f"={MEDIA_A}"):
            res = self.run_script("create-draft", "one\n---\ntwo", "--thread",
                                  "--media", spec, social_set="7")
            self.assertEqual(res.returncode, 2, (spec, res.stderr))
        res = self.run_script("edit-draft", "5", "one", "--media", f"1={MEDIA_A}",
                              "--media", "1=", social_set="7")
        self.assertEqual(res.returncode, 2, res.stderr)
        for plats in ("x,", ",x", "x,,linkedin"):
            res = self.run_script("create-draft", "hi", "--platform", plats, social_set="7")
            self.assertEqual(res.returncode, 1, (plats, res.stderr))
        self.assertEqual(self.server.requests, [])

    def test_edit_draft_refuses_an_unreadable_draft(self):
        # A read that is not a draft must not become a PATCH that drops media.
        for draft in ({"ok": True}, [], {"platforms": None},
                      {"platforms": {"x": {"posts": [{"text": "a", "media_ids": MEDIA_A}]}}}):
            self.server.requests.clear()
            self.server.draft = draft
            res = self.run_script("edit-draft", "5", "hi", social_set="7")
            self.assertEqual(res.returncode, 1, (draft, res.stderr))
            self.assertIn("nothing was changed", res.stderr)
            self.assertEqual(self.writes(), [])

    def draft_with_media(self):
        return {"id": 5, "platforms": {
            "x": {"enabled": True, "posts": [
                {"text": "a", "media_ids": [MEDIA_A], "quote_post_url": None},
                {"text": "b", "media_ids": [MEDIA_B, MEDIA_C]},
                {"text": "c", "media_ids": [MEDIA_C]}]},
            "linkedin": {"enabled": True, "posts": [{"text": "a", "media_ids": [MEDIA_B]}]},
            "threads": {"enabled": False, "posts": []}}}

    def test_edit_draft_keeps_each_posts_media(self):
        self.server.draft = self.draft_with_media()
        res = self.run_script("edit-draft", "5", "one\n---\ntwo", "--thread",
                              "--platform", "x,linkedin,threads", social_set="7")
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual([(r["method"], r["path"]) for r in self.server.requests],
                         [("GET", "/social-sets/7/drafts/5"),
                          ("PATCH", "/social-sets/7/drafts/5")])
        platforms = json.loads(self.writes()[0]["body"])["platforms"]
        self.assertEqual(platforms["x"]["posts"],
                         [{"text": "one", "media_ids": [MEDIA_A]},
                          {"text": "two", "media_ids": [MEDIA_B, MEDIA_C]}])
        self.assertEqual(platforms["linkedin"]["posts"],
                         [{"text": "one", "media_ids": [MEDIA_B]}, {"text": "two"}])
        self.assertEqual(platforms["threads"]["posts"], [{"text": "one"}, {"text": "two"}])
        # The third X post goes, and the caller is told its media goes with it.
        self.assertIn(f"x post 3 is removed with its media {MEDIA_C}", res.stderr)
        self.assertIn("x had 3 post(s), now 2", res.stderr)

    def test_edit_draft_reads_the_text_from_stdin(self):
        # "-" and a leading option once became the draft's text.
        self.server.draft = self.draft_with_media()
        for args in (("-", "--thread"), ("--thread",)):
            self.server.requests.clear()
            res = self.run_script("edit-draft", "5", *args, stdin="one\n---\n--two\n",
                                  social_set="7")
            self.assertEqual(res.returncode, 0, (args, res.stderr))
            posts = json.loads(self.writes()[0]["body"])["platforms"]["x"]["posts"]
            self.assertEqual([p["text"] for p in posts], ["one", "--two"], args)

    def test_a_separator_at_the_end_of_stdin_is_no_text(self):
        self.server.draft = self.draft_with_media()
        for args in (("edit-draft", "5", "-", "--thread"), ("create-draft", "-", "--thread")):
            self.server.requests.clear()
            res = self.run_script(*args, stdin="one\n---\n", social_set="7")
            self.assertEqual(res.returncode, 0, (args, res.stderr))
            posts = json.loads(self.writes()[0]["body"])["platforms"]["x"]["posts"]
            self.assertEqual([p["text"] for p in posts], ["one"], args)

    def test_a_bad_option_is_reported_before_stdin_is_read(self):
        for args in (("edit-draft", "5", "-"), ("create-draft", "-")):
            res = self.run_script(*args, "--platform", social_set="7")
            self.assertEqual(res.returncode, 2, (args, res.stderr))
            self.assertIn("--platform needs a value", res.stderr)
        self.assertEqual(self.server.requests, [])

    def test_a_blank_text_is_refused(self):
        self.server.draft = self.draft_with_media()
        for command in (("edit-draft", "5"), ("create-draft",)):
            for args, stdin in ((("",), ""), ((" \n",), ""), (("-",), ""), (("--thread",), ""),
                                (("-",), "\xa0\n"), (("-", "--thread"), " \n---\n \n")):
                res = self.run_script(*command, *args, stdin=stdin, social_set="7",
                                      extra_env={"LC_ALL": "C"})
                self.assertEqual(res.returncode, 1, (command, args, res.stderr))
                self.assertIn("No text provided", res.stderr)
        self.assertEqual(self.server.requests, [])

    def test_edit_draft_media_option_replaces_or_clears_one_post(self):
        self.server.draft = self.draft_with_media()
        res = self.run_script("edit-draft", "5", "one\n---\ntwo\n---\nthree", "--thread",
                              "--media", "1=", "--media", f"2={MEDIA_A}", social_set="7")
        self.assertEqual(res.returncode, 0, res.stderr)
        posts = json.loads(self.writes()[0]["body"])["platforms"]["x"]["posts"]
        self.assertEqual(posts, [{"text": "one"},
                                 {"text": "two", "media_ids": [MEDIA_A]},
                                 {"text": "three", "media_ids": [MEDIA_C]}])

    def test_upload_media_puts_the_file_without_headers_and_waits(self):
        self.server.media_states = ["processing", "processing", "ready"]
        env = self.curl_shim()
        res = self.run_script("upload-media", self.media_file(), "--alt-text",
                              "A \"quoted\" cat", social_set="7", extra_env=env)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout)["status"], "ready")
        self.assertEqual([(r["method"], r["path"]) for r in self.server.requests],
                         [("POST", "/social-sets/7/media/upload")] +
                         [("GET", f"/social-sets/7/media/{MEDIA_A}")] * 3)
        self.assertEqual(json.loads(self.server.requests[0]["body"]),
                         {"file_name": "photo_1.png", "alt_text": "A \"quoted\" cat"})
        put = json.loads(self.put_log.read_text())
        # Raw bytes from the file, no header of any kind (the presigned
        # signature covers none), and the URL only on stdin, never in argv.
        self.assertEqual(put["argv"][0], "-q")  # no ~/.curlrc headers
        self.assertIn("--globoff", put["argv"])
        self.assertIn("-T", put["argv"])
        self.assertEqual(put["argv"][put["argv"].index("-T") + 1], self.media_file())
        self.assertFalse(any(a in ("-H", "--header", "-d", "--data-binary")
                             for a in put["argv"]), put["argv"])
        self.assertFalse(any(UPLOAD_URL in a for a in put["argv"]))
        self.assertEqual(put["config"], f'url = "{UPLOAD_URL}"\n')

    def test_upload_media_no_wait_prints_the_id(self):
        env = self.curl_shim(put_code="204")
        # "[" stays literal: curl globbing is off.
        res = self.run_script("upload-media", self.media_file("clip[1].MOV"), "--no-wait",
                              social_set="7", extra_env=env)
        self.assertEqual(res.returncode, 0, res.stderr)
        self.assertEqual(json.loads(res.stdout), {"media_id": MEDIA_A})
        self.assertEqual([r["method"] for r in self.server.requests], ["POST"])

    def test_a_blocked_upload_put_fails_without_polling(self):
        # An exec egress filter refuses the S3 host: curl exits
        # 56 through the proxy, or the proxy answers 403.
        for code, rc, says in (("000", 56, "curl exit 56"), ("403", 0, "HTTP 403"),
                               ("000", 28, "timed out")):
            self.server.requests.clear()
            env = self.curl_shim(put_code=code, put_rc=rc)
            res = self.run_script("upload-media", self.media_file(), social_set="7",
                                  extra_env=env)
            self.assertEqual(res.returncode, 1, res.stdout)
            self.assertIn(says, res.stderr)
            if rc != 28:
                self.assertIn("S3 upload host", res.stderr)
            self.assertEqual([r["method"] for r in self.server.requests], ["POST"])

    def test_media_processing_failure_and_bad_input(self):
        self.server.media_states = ["failed"]
        res = self.run_script("upload-media", self.media_file(), social_set="7",
                              extra_env=self.curl_shim())
        self.assertEqual(res.returncode, 1)
        self.assertIn("failed processing", res.stderr)
        self.server.requests.clear()
        for args in (("upload-media", self.media_file("notes.txt")),
                     ("upload-media", str(pathlib.Path(self.tmp.name) / "missing.png")),
                     ("get-media", "../drafts/5")):
            res = self.run_script(*args, social_set="7")
            self.assertEqual(res.returncode, 1, args)
        self.assertEqual(self.run_script("get-media", social_set="7").returncode, 2)
        res = self.run_script("upload-media", self.media_file(), "--alt-text", "--no-wait",
                              social_set="7")
        self.assertEqual(res.returncode, 2, res.stderr)
        self.assertEqual(self.server.requests, [])
        res = self.run_script("get-media", MEDIA_A, social_set="7")
        self.assertEqual(res.returncode, 0, res.stderr)


if __name__ == "__main__":
    unittest.main()
