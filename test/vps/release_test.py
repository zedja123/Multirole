#!/usr/bin/env python3
"""Tests util/vps/masqpro-release with a stand-in for GitHub."""
import hashlib
import http.server
import json
import os
import pathlib
import pty
import re
import subprocess
import tempfile
import threading
import unittest

TOOL = pathlib.Path(__file__).resolve().parents[2] / "util/vps/masqpro-release"
GOOD = "github_pat_good1"
COMMIT = "a" * 40


class GitHub(http.server.BaseHTTPRequestHandler):
    releases, assets, calls, damage = [], {}, [], None

    def answer(self, code, value=None):
        body = b"" if value is None else json.dumps(value).encode()
        self.send_response(code)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def handle_any(self):
        body = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        cls, path = GitHub, self.path
        cls.calls.append((self.command, path))
        if self.headers.get("Authorization") != f"Bearer {GOOD}":
            return self.answer(401, {})
        if self.command == "GET" and "/assets" in path:
            return self.answer(200, cls.assets[int(path.split("/")[-2])])
        if self.command == "GET":
            return self.answer(200, cls.releases)
        if self.command == "DELETE":
            for files in cls.assets.values():
                files[:] = [file for file in files if str(file["id"]) != path.split("/")[-1]]
            return self.answer(204)
        if path.startswith("/upload/"):
            name = re.search("name=(.*)", path)[1]
            if name == cls.damage:
                body = body[:-1] + b"?"
            cls.assets[int(path.split("/")[2].split("?")[0])].append({
                "id": len(cls.calls), "name": name, "state": "uploaded",
                "digest": "sha256:" + hashlib.sha256(body).hexdigest()})
            return self.answer(201, {})
        return self.answer(201, self.make(**json.loads(body)))

    do_GET = do_POST = do_DELETE = do_PATCH = handle_any

    def make(self=None, **fields):
        number = len(GitHub.releases) + 1
        release = {"id": number, "html_url": f"https://github.com/draft/{number}",
                   "upload_url": f"{ADDRESS}/upload/{number}{{?name,label}}", **fields}
        GitHub.releases.append(release)
        GitHub.assets[number] = []
        return release

    def log_message(self, *_):
        pass


SERVER = http.server.ThreadingHTTPServer(("127.0.0.1", 0), GitHub)
ADDRESS = f"http://127.0.0.1:{SERVER.server_port}"


class Release(unittest.TestCase):
    def setUp(self):
        GitHub.releases, GitHub.assets, GitHub.calls, GitHub.damage = [], {}, [], None
        holder = tempfile.TemporaryDirectory()
        self.addCleanup(holder.cleanup)
        self.root = pathlib.Path(holder.name)
        self.folder = self.root / "files"
        self.folder.mkdir()
        self.put({"MASQPro.zip": b"windows", "MASQPro.apk": b"android" * 99999})
        (self.root / "github-release-token").write_text(GOOD)
        self.environment = {**os.environ, "MASQPRO_ROOT": str(self.root), "MASQPRO_GITHUB_API": ADDRESS,
                            "MASQPRO_GITHUB_UPLOADS": ADDRESS, "MASQPRO_WAIT": "0", "no_proxy": "127.0.0.1"}

    def put(self, files):
        lines = []
        for name, content in files.items():
            (self.folder / name).write_bytes(content)
            lines.append(f"{hashlib.sha256(content).hexdigest()}  {name}\n")
        (self.folder / "SHA256").write_text("".join(lines))

    def run_tool(self, *arguments):
        done = subprocess.run([TOOL, *arguments], env=self.environment, capture_output=True, text=True, timeout=30)
        self.assertNotIn(GOOD, done.stdout + done.stderr)
        return done.returncode, done.stdout + done.stderr

    def draft(self, commit=COMMIT):
        return self.run_tool("draft", "1.0.21", commit, str(self.folder))

    def sent(self):
        return [path for method, path in GitHub.calls if path.startswith("/upload/")]

    def changed(self):
        return [call for call in GitHub.calls if call[0] != "GET"]

    def test_draft(self):
        (self.folder / "notes.md").write_text("New things")
        code, text = self.draft()
        self.assertEqual(code, 0, text)
        self.assertIn("All 2 files are correct", text)
        self.assertIn("https://github.com/draft/1", text)
        self.assertIn("MASQPro-ios.ipa", text)
        release = GitHub.releases[0]
        self.assertEqual((release["draft"], release["target_commitish"], release["body"]), (True, COMMIT, "New things"))
        self.assertEqual({method for method, _ in GitHub.calls}, {"GET", "POST"})

    def test_again_sends_only_what_differs(self):
        self.draft()
        self.put({"MASQPro.zip": b"windows", "MASQPro.apk": b"new"})
        GitHub.calls = []
        code, text = self.draft()
        self.assertEqual(code, 0, text)
        self.assertEqual(self.sent(), ["/upload/1?name=MASQPro.apk"])
        self.assertEqual(len(GitHub.releases), 1)
        self.assertEqual(len(GitHub.assets[1]), 2)

    def test_draft_of_another_commit(self):
        self.draft()
        GitHub.calls = []
        self.assertIn("another commit", self.draft("b" * 40)[1])
        self.assertEqual(self.changed(), [])

    def test_damaged_here(self):
        (self.folder / "MASQPro.apk").write_bytes(b"cut")
        self.assertIn("MASQPro.apk is missing or damaged", self.draft()[1])
        self.assertEqual(GitHub.calls, [])

    def test_damaged_on_the_way(self):
        GitHub.damage = "MASQPro.apk"
        code, text = self.draft()
        self.assertEqual(code, 1)
        self.assertIn("NOT correct at GitHub: MASQPro.apk", text)
        self.assertNotIn("waits for Miguel", text)

    def test_other_files_are_refused(self):
        self.put({"service.env": b"secret"})
        self.assertIn("not a file of a release", self.draft()[1])
        self.assertEqual(GitHub.calls, [])

    def test_published_is_not_a_draft(self):
        GitHub.make(tag_name="1.0.21", draft=False, target_commitish=COMMIT)
        self.assertIn("already published", self.draft()[1])
        self.assertEqual(self.changed(), [])

    def test_add_never_replaces(self):
        GitHub.make(tag_name="1.0.20", draft=False, target_commitish=COMMIT)
        self.put({"MASQPro-ios.ipa": b"iphone"})
        self.assertIn("All 1 files are correct", self.run_tool("add", "1.0.20", str(self.folder))[1])
        self.put({"MASQPro-ios.ipa": b"other"})
        GitHub.calls = []
        self.assertIn("was not changed", self.run_tool("add", "1.0.20", str(self.folder))[1])
        self.assertEqual(self.changed(), [])

    def test_add_needs_a_published_release(self):
        self.draft()
        self.assertIn("is not published", self.run_tool("add", "1.0.21", str(self.folder))[1])
        self.assertIn("is not published", self.run_tool("add", "1.0.22", str(self.folder))[1])

    def test_no_or_wrong_token(self):
        (self.root / "github-release-token").write_text("github_pat_old")
        self.assertIn("wrong or has expired", self.draft()[1])
        (self.root / "github-release-token").unlink()
        self.assertIn("no token yet", self.draft()[1])

    def type_token(self, token):
        """getpass reads from the terminal."""
        pid, terminal = pty.fork()
        if pid == 0:
            os.execve(TOOL, [str(TOOL), "token"], self.environment)
        text = b""
        while b"shown" not in text:
            text += os.read(terminal, 1000)
        os.write(terminal, token.encode() + b"\n")
        try:
            while block := os.read(terminal, 1000):
                text += block
        except OSError:
            pass
        os.waitpid(pid, 0)
        self.assertNotIn(token, text.decode())
        return text.decode()

    def test_token(self):
        file = self.root / "github-release-token"
        file.unlink()
        self.assertIn("not a fine-grained token", self.type_token("ghp_all"))
        self.assertIn("wrong or has expired", self.type_token("github_pat_bad"))
        self.assertFalse(file.exists())
        self.assertIn("It is saved", self.type_token(GOOD))
        self.assertEqual((file.read_text(), file.stat().st_mode & 0o777), (GOOD, 0o600))


if __name__ == "__main__":
    threading.Thread(target=SERVER.serve_forever, daemon=True).start()
    unittest.main()
