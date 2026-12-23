#!/usr/bin/env python3
"""A challenge from Discord to its result: the bot, the service (service/) and a running server together.

  challenge_test.py <multirole build dir> <libocgcore.so> <CardScripts dir> [<LFListsZedja dir> <ZedjaCustomCards/lflists dir>]

With the last two it uses the real ban lists, to see that every format still finds its own.

Needs node, and `npm ci` in service/. Discord is the stand-in of the tests of the bot.
"""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

import match_test as mt
import service_test as st

FORMATS = ("domain", "genesys", "genesys-ocg", "tcg", "ocg", "custom")
OFFICIAL = ((mt.MAIN, [mt.VANILLA[15]] * 3),) * 2  # The decks of match_test have a custom card.
# The server drops lists without cards.
LISTS = "".join(f"!{title}\n{i + 1} 0\n" for i, title in enumerate(
	("2026.10 TCG", "2026.10 OCG", "Domain 1.4\n$domain", "2026.10 Genesys\n$genesys 100", "2026.12 OCG Genesys\n$genesys 100 ocg", "2026.10 Traditional")))


def discord(action, **body):
	r = urllib.request.Request(f"http://127.0.0.1:{st.DISCORD}/test/{action}", json.dumps(body).encode(), {"Content-Type": "application/json"})
	with urllib.request.build_opener(urllib.request.ProxyHandler({})).open(r, timeout=30) as answer:
		value = json.loads(answer.read())
	assert "error" not in value, value
	return value


class Challenge(mt.Match):
	"""Sends /duel, accepts it and gives the match that the service has for both players."""
	def __init__(self, ids, keys, **options):
		sent = discord("command", name="duel", user=ids[0], options=dict(player=ids[1], **options))
		accept = sent["data"]["components"][0]["components"][0]["custom_id"]
		self.token = discord("button", id=accept, user=ids[1])["token"]
		link = discord("edit", token=self.token, nth=1)["components"][0]["components"][0]["url"]
		m = [st.api("GET", "/v1/status", key=k)["match"] for k in keys]
		assert m[0]["kind"] == "challenge" and m[0]["id"] == m[1]["id"], m
		assert link.endswith(f"/join/{m[0]['id']}") and not any(x["ticket"] in link for x in m), link
		assert st.http("GET", f"/join/{m[0]['id']}")[0] == 200
		self.room, self.tickets, self.p = m[0]["room"], [x["ticket"] for x in m], [None, None]

	def result_text(self):
		return discord("edit", token=self.token, nth=2)["content"]


def main():
	build, core, scripts, *lists = sys.argv[1:]
	work = Path(tempfile.mkdtemp(prefix="challenge_test."))
	repos = mt.make_repos(work, core, scripts)
	if lists:
		for folder in lists:
			for f in Path(folder).glob("*.lflist.conf"):
				shutil.copy(f, repos["banlists"])
	else:
		(repos["banlists"] / "formats.lflist.conf").write_text(LISTS)
	for c in (["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "t"]):
		subprocess.run(["git", "-C", repos["banlists"], *c], check=True)
	server = mt.SERVER = mt.Server(build, work, repos)
	env = dict(os.environ, PORT=str(st.PORT), SERVICE_ENV="/nowhere", DATABASE=str(work / "service.db"), PUBLIC_URL="http://127.0.0.1",
	           DISCORD_APP_ID="1523725249252687953", DISCORD_CLIENT_SECRET="x", DISCORD_BOT_TOKEN="fake", GAME_PORT=str(mt.ROOMS),
	           DISCORD_URL=f"http://127.0.0.1:{st.DISCORD}", MULTIROLE_URL=f"http://127.0.0.1:{mt.API}", MATCH_API_KEY_FILE=str(work / "key"),
	           CARDS_REPO="")
	log = open(work / "service.log", "a")
	fake = subprocess.Popen(["node", "test/bot/fake-discord-main.ts", str(st.DISCORD)], cwd=st.SERVICE, stdout=log, stderr=log)
	service = None
	try:
		st.until(lambda: mt.socket.socket().connect_ex(("127.0.0.1", st.DISCORD)) == 0)
		service = subprocess.Popen(["node", "src/main.ts"], cwd=st.SERVICE, env=env, stdout=log, stderr=log)
		st.until(lambda: "Multirole answers" in (work / "service.log").read_text())
		discord("ready")
		pairs = []
		for i in range(len(FORMATS)):
			st.HEADERS["X-Forwarded-For"] = f"10.0.0.{i}"  # The service limits the sign-ins of one address.
			ids = [f"10000000000000{i}001", f"10000000000000{i}002"]
			pairs.append((ids, [st.sign_in(x) for x in ids]))
		(ana, bia), keys = pairs[0]
		before = [st.api("GET", "/v1/me", key=k)["rankings"] for k in keys]

		m = Challenge((ana, bia), keys, format="tcg", best_of=3)
		m.ready(OFFICIAL).rps().turn().started().lose(1).side(OFFICIAL).turn(1).started()
		m.lose(0).side(OFFICIAL).turn(0).started().lose(0)
		text = m.result_text()
		assert text.startswith(f"<@{bia}> won against <@{ana}>, 2-1."), text
		assert [st.api("GET", "/v1/me", key=k)["rankings"] for k in keys] == before
		print("ok     best of 3 from /duel to the result, without a change of rating")

		m = Challenge((ana, bia), keys, format="custom")
		m.ready().rps().turn().started()
		m.p[0].leave()
		text = m.result_text()
		assert text.startswith(f"<@{bia}> won against <@{ana}>, "), text
		print("ok     lost connection")

		for format, (ids, k) in zip(FORMATS, pairs):
			Challenge(ids, k, format=format)
			print("ok     room for", format)
		service.terminate()
		assert service.wait(10) == 0
		print("ok     the service stops with the bot")
	finally:
		if service:
			service.terminate()
		fake.terminate()
		server.process.terminate()
		print("logs in", work)


if __name__ == "__main__":
	main()
