#!/usr/bin/env python3
"""The service (service/) and a running server together: two players sign in, find each other and play a ranked match,
then the server stops during another one.

  service_test.py <multirole build dir> <libocgcore.so> <CardScripts dir>

Needs node, and `npm ci` in service/. Discord is a stand-in, where the code is the id of the user.
"""
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import match_test as mt

PORT, DISCORD = 18600, 18601
HEADERS = {}  # Sent with every request to the service.
SERVICE = Path(__file__).parents[2] / "service"


class Discord(BaseHTTPRequestHandler):
	USERS = {"11": "ana", "22": "bia", "33": "caio"}

	def answer(self, value):
		self.send_response(200)
		self.end_headers()
		self.wfile.write(json.dumps(value).encode())

	def do_POST(self):
		form = urllib.parse.parse_qs(self.rfile.read(int(self.headers["content-length"])).decode())
		self.answer({"access_token": form["code"][0]})

	def do_GET(self):
		if "/avatars/" in self.path:
			self.send_response(200)
			self.end_headers()
			self.wfile.write(b"\x89PNG\r\n\x1a\n")
			return
		user = self.headers["authorization"][7:]
		self.answer({"id": user, "username": self.USERS[user], "avatar": None})

	def log_message(self, *_):
		pass


class NoRedirect(urllib.request.HTTPRedirectHandler):
	def redirect_request(self, *_):
		return None


def http(method, path, body=None, key=None):
	data = body if body is None or isinstance(body, bytes) else json.dumps(body).encode()
	r = urllib.request.Request(f"http://127.0.0.1:{PORT}{path}", data, {"Authorization": f"Bearer {key}", **HEADERS} if key else HEADERS, method=method)
	try:
		with urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect).open(r, timeout=10) as answer:
			return answer.status, answer.read().decode(), answer.headers
	except urllib.error.HTTPError as e:
		return e.code, e.read().decode(), e.headers


def api(method, path, body=None, key=None):
	status, text, _ = http(method, path, body, key)
	assert status == 200, f"{method} {path}: {status} {text}"
	return json.loads(text)


def sign_in(discord_id):
	a = api("POST", "/v1/signin")
	state = urllib.parse.parse_qs(urllib.parse.urlparse(http("GET", f"/signin/{a['id']}")[2]["location"]).query)["state"][0]
	page = http("GET", f"/signin/callback?code={discord_id}&state={state}")[1]
	code = re.search('class="code">(\\w+)<', page)[1]
	return api("POST", "/v1/signin/finish", dict(id=a["id"], secret=a["secret"], code=code))["token"]


def until(what, seconds=20):
	end = time.time() + seconds
	while time.time() < end:
		if value := what():
			return value
		time.sleep(.2)
	raise AssertionError("it did not happen")


class Ranked(mt.Match):
	"""A match that the service asked for, played with the messages that it gives to the clients."""
	def __init__(self, keys):
		for k in keys:
			api("POST", "/v1/queue", dict(version="1.0.15", cards="", rankings=["custom"]), k)
		m = [until(lambda: api("GET", "/v1/status", key=k)["match"]) for k in keys]
		assert m[0]["id"] == m[1]["id"] and m[0]["port"] == mt.ROOMS, m
		self.id, self.room, self.tickets, self.p = m[0]["id"], m[0]["room"], [x["ticket"] for x in m], [None, None]


def main():
	build, core, scripts = sys.argv[1:]
	work = Path(tempfile.mkdtemp(prefix="service_test."))
	threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", DISCORD), Discord).serve_forever, daemon=True).start()
	server = mt.SERVER = mt.Server(build, work, mt.make_repos(work, core, scripts))
	env = dict(os.environ, PORT=str(PORT), SERVICE_ENV="/nowhere", DATABASE=str(work / "service.db"), PUBLIC_URL="http://127.0.0.1",
	           DISCORD_APP_ID="1", DISCORD_CLIENT_SECRET="x", DISCORD_URL=f"http://127.0.0.1:{DISCORD}", GAME_PORT=str(mt.ROOMS),
	           MULTIROLE_URL=f"http://127.0.0.1:{mt.API}", MATCH_API_KEY_FILE=str(work / "key"), CARDS_REPO="")
	log = open(work / "service.log", "a")
	start = lambda: subprocess.Popen(["node", "src/main.ts"], cwd=SERVICE, env=env, stdout=log, stderr=log)
	service = start()
	try:
		until(lambda: "Multirole answers" in (work / "service.log").read_text())
		keys = [sign_in("11"), sign_in("22")]
		rating = lambda: [api("GET", "/v1/me", key=k)["rankings"][2]["rating"] for k in keys]
		idle = lambda: not any(api("GET", "/v1/status", key=k)["playing"] for k in keys)

		m = Ranked(keys)
		m.ready().rps().turn().started().lose(1).side().turn(1).started()
		# The service restarts during the match, and the result is there when it is back.
		service.terminate()
		assert service.wait(10) == 0
		m.lose(1)
		assert all(p.closed() for p in m.p)
		service = start()
		until(lambda: (work / "service.log").read_text().count("Multirole answers") == 2)
		until(idle)
		assert rating() == [1520, 1480], rating()
		history = api("GET", "/v1/history", key=keys[0])["matches"]
		assert [(h["opponent"], h["result"], h["score"], h["ratingChange"]) for h in history] == [("bia", "won", [2, 0], 20)], history
		names = {x[1:41].decode("utf-16-le").split("\0")[0] for x in m.p[0].log if x[0] == mt.S["ENTER"]}
		assert names == {"ana", "bia"}, names
		assert mt.api("GET")[1]["results"] == [], "the result was not confirmed"
		print("ok     ranked match, with a restart of the service")

		m = Ranked(keys)
		m.ready().rps().turn().started()
		m.p[0].leave()
		until(idle)
		assert rating()[0] < 1520 and rating()[1] > 1480, rating()
		print("ok     lost connection is a loss")

		before = rating()
		m = Ranked(keys)
		m.ready().rps().turn().started()
		server.process.kill()
		server.process.wait()
		server.start()
		until(idle)
		assert rating() == before
		assert api("GET", "/v1/history", key=keys[0])["matches"][0]["result"] == "void"
		Ranked(keys)
		print("ok     a server that dies takes the match with it, and the next one works")
	finally:
		service.terminate()
		server.process.terminate()
		print("logs in", work)


if __name__ == "__main__":
	main()
