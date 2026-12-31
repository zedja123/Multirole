#!/usr/bin/env python3
"""Whole duels in rooms of a real server: a player signs in, hosts a room, asks the service for a bot (bots/), and plays
against it. The player is the same program as the bot, behind a proxy that signs it in like the client does.

  bots_test.py <multirole build dir> <DECKLIGHT> <cards> [--seconds 200] [--only bots|boss|custom] [--decks a.ydk b.ydk]

<DECKLIGHT> is the folder /decklight of the image of bots/, and <cards> the folder "sync" of a server that ran before.
Needs node, and `npm ci` in service/.
"""
import argparse
import collections
import json
import os
import re
import socket
import sqlite3
import struct
import subprocess
import sys
import tempfile
import threading
import time
from http.server import ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).parents[2]
sys.path.insert(0, str(ROOT / "test/matches"))
import match_test as mt
import service_test as st
import sign_in_test as si

BOTS = 18602
DECKS = ROOT / "bots/decks"
KICK, CREATE, CREATED = 0x24, 0x11, 0x11


def start_server(build, work, cards):
	config = json.loads((ROOT / "util/vps/config.json").read_text())
	config.update(roomHostingPort=mt.ROOMS, lobbyListingPort=mt.LIST, lobbyMaxConnections=-1,
	              matchApi=dict(address="127.0.0.1", port=mt.API, path="./matches/", keyFile="./key", requireSignIn=True))
	for i, r in enumerate(config["repos"]):
		r.update(remote=f"file://{cards / r['name']}", webhookPort=18590 + i)
		r.pop("updateMinutes", None)
	(work / "key").write_text(mt.KEY)
	(work / "config.json").write_text(json.dumps(config))
	for x in ("multirole", "hornet"):
		os.symlink((build / x).resolve(), work / x)
	for x in ("sync", "tmp", "replays", "room-logs", "matches"):
		(work / x).mkdir()
	env = dict(os.environ, GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="safe.directory", GIT_CONFIG_VALUE_0="*")
	process = subprocess.Popen(["./multirole"], cwd=work, env=env, stdout=open(work / "server.log", "w"), stderr=subprocess.STDOUT)
	st.until(lambda: socket.socket().connect_ex(("127.0.0.1", mt.API)) == 0, 60)
	return process


def read_list(text):
	return {int(c): int(n) for c, n in re.findall(r"^(\d+) (\d)\b", text, re.M)}


def list_hash(limits):
	"""The hash of a ban list, as the clients calculate it."""
	value = 0x7dfcee6a
	for code, count in limits.items():
		value ^= code << 18 ^ code >> 14 ^ code << 27 + count ^ code >> 5 - count
	return value & 0xFFFFFFFF


def legal_deck(name, limits, cards, path):
	"""The deck of a bot with spares for what the list takes out. It ends with the Extra Deck."""
	lines, spares = (ROOT / f"bots/decks/{name}.ydk").read_text().split(), json.loads((ROOT / "bots/bots.json").read_text())["spares"]
	count, deck = {}, []
	real = {code: alias or code for code, alias in sqlite3.connect(cards).execute("select id, alias from datas")}
	of = lambda x: real.get(int(x), int(x))
	fine = lambda x: count.setdefault(of(x), 0) < limits.get(of(x), 3)
	for x in lines:
		while x.isdigit() and not fine(x):
			x = str(spares.pop(0))
		if x.isdigit():
			count[of(x)] += 1
		deck.append(x)
	path.write_text("\n".join(deck) + "\n")
	return path


class Host:
	"""Hosts a room with a program that plays by itself."""
	def __init__(self, name, deck, decklight, work, best_of=1, allowed=2, banlist=0):
		self.name, self.best_of, self.allowed, self.banlist, self.room, self.names = name, best_of, allowed, banlist, None, []
		self.messages = []  # Of the duels: all from the server, but only the kind and what the tests look at.
		door = socket.create_server(("127.0.0.1", 0))
		threading.Thread(target=self.proxy, args=(door,), daemon=True).start()
		self.out = work / f"host.{name}.{time.time_ns()}.log"
		sync = work / "sync"
		root = work / f"root.{self.out.stem}"
		(root / "external").mkdir(parents=True)
		for link, target in ("external/BabelCDB", sync / "databases"), ("external/CardScripts", sync / "scripts"), ("lua_fixes", decklight / "lua_fixes"):
			(root / link).symlink_to(target)
		self.process = subprocess.Popen(
			[str(x) for x in (decklight / "product_join", "--create", "--rule", 3, "--host", "127.0.0.1", "--port", door.getsockname()[1], "--name", "typed",
			                  "--deck", deck, "--seed", 1, "--onnx", decklight / "nets/base",
			                  "--s1-table", decklight / "s1_lookup.json", "--opp-deck-prior", decklight / "prior", "--cdb-dir", sync / "databases",
			                  "--scripts-dir", sync / "scripts", "--extra-dir", sync / "custom", "--stale-cards-ok", "--record-dir", work / "records",
			                  "--no-stream-record", "--conf-skip", 0, "--timeout", 200)],
			env=os.environ | dict(YGO_OCGCORE_RS=str(decklight / "libocgcore_rs.so"), YGO_CAPI_RS=str(decklight / "libygoenv_capi_rs.so"),
			                      ORT_DYLIB_PATH=str(decklight / "libonnxruntime.so"), YGO_EMB=str(decklight / "cards.npz"), YGO_RS_CDB_DIR=str(sync / "databases"), YGO_ROOT=str(root)),
			stdout=open(self.out, "w"), stderr=subprocess.STDOUT)
		st.until(lambda: self.room or self.process.poll() is not None, 40)
		assert self.room, self.out.read_text()

	def proxy(self, door):
		client, self.server = door.accept()[0], socket.create_connection(("127.0.0.1", mt.ROOMS))
		threading.Thread(target=self.pump, args=(self.server, client, self.from_server), daemon=True).start()
		self.pump(client, self.server, self.from_client)

	def pump(self, source, to, change):
		buffer = b""
		try:
			while data := source.recv(1 << 16):
				buffer += data
				while len(buffer) >= 2 and len(buffer) >= 2 + (n := struct.unpack_from("<H", buffer)[0]):
					m = change(buffer[2], bytearray(buffer[3:2 + n]))
					to.sendall(struct.pack("<HB", len(m) + 1, buffer[2]) + m)
					buffer = buffer[2 + n:]
		except OSError:
			pass
		for s in (source, to):
			try:
				s.shutdown(socket.SHUT_RDWR)
			except OSError:
				pass

	def from_client(self, kind, body):
		if kind == mt.PLAYER_INFO:
			body += b"PASS" + si.sign(self.name)
		if kind == CREATE:
			struct.pack_into("<I", body, 0, self.banlist)
			body[4] = self.allowed
			struct.pack_into("<i", body, 40, self.best_of)
		return bytes(body)

	def from_server(self, kind, body):
		if kind == CREATED:
			self.room = struct.unpack_from("<I", body)[0]
		if kind == mt.S["ENTER"]:
			self.names.append(body[:40].decode("utf-16-le").split("\0")[0])
		if kind == mt.S["GAME"]:
			self.messages.append(bytes(body[:60]))
		return bytes(body)

	def kick(self):
		self.server.sendall(struct.pack("<HBB", 2, KICK, 1))

	def games(self):
		return self.out.read_text().count("product_join: game ")

	def leave(self):
		self.process.kill()
		self.process.wait()


def bots(a, work, hosts, add, ana, bia, caio, done):
	h1 = Host("ana", DECKS / "blue-eyes.ydk", a.decklight, work)
	h2 = Host("bia", DECKS / "sky-striker.ydk", a.decklight, work, best_of=3, allowed=7)
	h3 = Host("caio", DECKS / "blackwing.ydk", a.decklight, work)
	hosts += [h1, h2, h3]
	fits = lambda key, h: {b["id"]: b["fits"] for b in st.api("GET", f"/v1/bots?room={h.room}", key=key)["bots"] if not b["boss"]}
	assert not fits(ana, h1)["wiccanthrope"] and sum(fits(ana, h1).values()) == len(fits(ana, h1)) - 1 and all(fits(bia, h2).values())
	print("ok     custom cards only where the room allows them")

	assert add(ana, h1, "wiccanthrope")[0] == 409 and add(ana, h2, "maliss")[0] == 403
	assert add(ana, h1, "maliss") == add(bia, h2, "wiccanthrope") == done
	assert add(caio, h3, "branded") == (503, '{"error":"bots_full"}')
	st.until(lambda: h1.names[1:] and h2.names[1:], 60)
	assert h1.names == ["ana", "Bot Maliss"] and h2.names == ["bia", "Bot Wiccanthrope"], (h1.names, h2.names)
	print("ok     two bots enter, and a third has to wait")

	start = time.time()
	st.until(lambda: h1.games() >= 2, a.seconds)
	print(f"ok     two single duels, the second as a rematch, in {time.time() - start:.0f} s")
	h1.leave()
	assert st.until(lambda: add(caio, h3, "branded") == done, 30)
	print("ok     when the player leaves, so does the bot, and there is a place for another one")
	st.until(lambda: h2.process.poll() is not None, max(5, a.seconds - (time.time() - start)))
	assert 2 <= h2.games() <= 3, h2.out.read_text()[-2000:]
	print(f"ok     a match of {h2.games()} duels with the bot for custom cards")
	st.until(lambda: h3.games() >= 1, a.seconds)


def custom(a, work, hosts, add, ana, bia, done):
	"""The bot for custom cards against custom cards: the search has to know them."""
	waiting, users, playing, start = list(a.decks), {"ana": ana, "bia": bia}, {}, time.time()
	while waiting or playing:
		for user in [u for u in users if waiting and u not in playing]:
			h = playing[user] = Host(user, waiting.pop(0), a.decklight, work, allowed=7)
			hosts.append(h)
			st.until(lambda: add(users[user], h, "wiccanthrope") == done, 60)  # The one before has to leave first.
		time.sleep(1)
		assert time.time() - start < a.seconds, "the duels take too long"
		for user in [u for u, h in playing.items() if h.games() >= 1 or h.process.poll() is not None]:
			playing.pop(user).leave()
	text = (work / "bots.log").read_text()
	assert "not in the card DB" not in text and "no compiled script" not in text, text
	counts = [tuple(map(int, x)) for x in re.findall(r"turns (\d+) decisions=(\d+).*? searched=(\d+).*? det_skip=(\d+)", text)]
	counts = [x[1:] for x in counts if x[0] > 2]  # Not the ones that begin when the player leaves.
	assert counts and all(s > 1 for _, s, _ in counts), text
	print(f"ok     {len(counts)} duels between custom cards; choices, searched, failed searches:", *counts)


def siding(a, work, hosts, add, ana, bia, done):
	"""Matches against the Wiccanthrope bot with an installed model that has side plans, and against a bot without them."""
	plans = json.loads((a.models / "wiccanthrope/current/source/side-plans.json").read_text())["contexts"]
	known = a.models / "wiccanthrope/current/source/decks"
	h1 = Host("ana", known / "atlantis-mermail.ydk", a.decklight, work, best_of=3, allowed=7)
	h2 = Host("bia", known / "atlantis-mermail.ydk", a.decklight, work, best_of=3, allowed=7)
	hosts += [h1, h2]
	assert add(ana, h1, "wiccanthrope") == add(bia, h2, "magistus") == done
	st.until(lambda: h1.process.poll() is not None and h2.process.poll() is not None, a.seconds)
	text = (work / "bots.log").read_text()
	said = re.findall(r"sides against (.+): (\d+) cards", text)
	assert said and len(said) == h1.games() - 1, text  # Between the duels, and the other bot not at all.
	duels = sorted((json.loads(f.read_text()) for f in (work / "replays/bots").glob("[0-9]*.json") if not f.name.endswith(".bot.json")), key=lambda d: d["replay"])
	sides = lambda h: [sorted(next(p for p in d["players"] if p["bot"])["side"]) for d in duels if d["room"] == h.room]
	first, *later = sides(h1)
	assert len(later) == len(said) and len({str(x) for x in sides(h2)}) == 1, (sides(h1), sides(h2))
	for side, (opponent, count) in zip(later, said):
		possible = [first]
		for p in plans:
			if (p["deck"], p["opp"]) == ("wiccanthrope", opponent) and len(p["best"]) == int(count):
				possible.append(sorted((collections.Counter(first) - collections.Counter(x[0] for x in p["best"]) + collections.Counter(x[1] for x in p["best"])).elements()))
		assert side in possible[bool(int(count)):], (side, possible)
	print("ok     the bot with side plans sides:", *(f"{n} cards against {o};" for o, n in said), "the other one never")


def boss(a, work, hosts, add, ana, done):
	"""One player against the boss, with the ranking's list of official cards."""
	limits = read_list((work / "sync/custom/lflists/Ranked.lflist.conf").read_text(encoding="utf-8"))
	h = Host("ana", legal_deck("magistus", limits, work / "sync/databases/cards.cdb", work / "deck.ydk"), a.decklight, work, banlist=list_hash(limits))
	hosts.append(h)
	bosses = [b for b in st.api("GET", f"/v1/bots?room={h.room}", key=ana)["bots"] if b["boss"]]
	assert bosses and all(b["fits"] for b in bosses), bosses
	start = time.time()
	assert add(ana, h, bosses[0]["id"]) == done
	st.until(lambda: h.games() >= 3 or h.process.poll() is not None, a.seconds)
	kinds = lambda kind: [m for m in h.messages if m[0] == kind]
	assert h.names[1] == f"Boss {bosses[0]['name']}" and h.games() >= 3, h.out.read_text()[-2000:]
	assert all(m[1] & 0xF == 0 for m in kinds(4)), "the player goes first"
	refills = [m for m in kinds(50) if m[6] == 0 and m[15] == 1 and m[16] & 0x41]  # New cards that move to its Deck or Extra Deck.
	assert refills, "the Skill card brings the rules of the boss"
	print(f"ok     {h.games()} duels against the boss in {time.time() - start:.0f} s, the boss won {sum(m[1] == 1 for m in kinds(5))}")
	h.leave()


def main():
	p = argparse.ArgumentParser()
	p.add_argument("build", type=Path)
	p.add_argument("decklight", type=Path)
	p.add_argument("cards", type=Path)
	p.add_argument("--seconds", type=int, default=200, help="longest time for the duels")
	p.add_argument("--only", choices=["bots", "boss", "custom", "siding"])
	p.add_argument("--models", type=Path, default=Path("/nowhere"), help="models installed with install_model.py; siding needs one of wiccanthrope with side plans")
	p.add_argument("--decks", type=Path, nargs="+", default=[DECKS / "wiccanthrope.ydk"] * 2, help="custom decks for the player")
	a = p.parse_args()
	work = Path(tempfile.mkdtemp(prefix="bots_test."))
	threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", st.DISCORD), st.Discord).serve_forever, daemon=True).start()
	processes, hosts = [start_server(a.build, work, a.cards.resolve())], []
	bots_log = work / "bots.log"
	try:
		env = dict(os.environ, PORT=str(BOTS), DECKLIGHT=str(a.decklight), CARDS=str(work / "sync"), GAME_SERVER=f"127.0.0.1:{mt.ROOMS}", MAX_BOTS="2", BOT_OPTIONS=f"--search-budget {15 if a.only == 'custom' else 5}", RECORDS=str(work / "replays/bots"), MODELS=str(a.models))  # Little search, and no pauses to think.
		processes.append(subprocess.Popen([sys.executable, ROOT / "bots/play.py"], env=env, stdout=open(bots_log, "w"), stderr=subprocess.STDOUT))
		env = dict(os.environ, PORT=str(st.PORT), SERVICE_ENV="/nowhere", DATABASE=str(work / "service.db"), PUBLIC_URL="http://127.0.0.1",
		           DISCORD_APP_ID="1", DISCORD_CLIENT_SECRET="x", DISCORD_URL=f"http://127.0.0.1:{st.DISCORD}", GAME_PORT=str(mt.ROOMS), CARDS_REPO="",
		           MULTIROLE_URL=f"http://127.0.0.1:{mt.API}", MATCH_API_KEY_FILE=str(work / "key"), BOTS_URL=f"http://127.0.0.1:{BOTS}")
		processes.append(subprocess.Popen(["node", "src/main.ts"], cwd=st.SERVICE, env=env, stdout=open(work / "service.log", "w"), stderr=subprocess.STDOUT))
		st.until(lambda: "Multirole answers" in (work / "service.log").read_text())
		ana, bia, caio = (st.sign_in(x) for x in st.Discord.USERS)
		add = lambda key, host, bot: st.http("POST", "/v1/bots", dict(room=host.room, bot=bot), key)[:2]
		done = (200, "{}")

		if a.only in (None, "bots"):
			bots(a, work, hosts, add, ana, bia, caio, done)
		if a.only in (None, "custom"):
			custom(a, work, hosts, add, ana, bia, done)
		if a.only == "siding":
			siding(a, work, hosts, add, ana, bia, done)
		if a.only in (None, "boss"):
			boss(a, work, hosts, add, ana, done)
		text = bots_log.read_text()
		assert "ALERT" not in text and "failed" not in text, text
		for h in hosts:
			# decklight's import of the replay, which nobody uses, does not know every message.
			assert all("cannot import the replay" in line for line in h.out.read_text().splitlines() if "ALERT" in line), h.out
		print("ok     no refused moves")
		folder = work / "replays/bots"
		duels = [json.loads(f.read_text()) for f in folder.glob("[0-9]*.json") if not f.name.endswith(".bot.json")]
		records = [(json.loads(f.read_text()), f.with_suffix(".jsonl").read_text().splitlines()) for f in folder.glob("*.bot.json")]
		# Another room can get the same number later: the bot of a duel is the last one that went to that room before it.
		of = lambda d: max((r for r in records if r[0]["room"] == d["room"] and r[0]["time"] <= d["time"]), key=lambda r: r[0]["time"])
		assert duels and all((folder / f"{d['replay']}.yrpX").exists() and of(d) for d in duels), duels
		for d in (d for d in duels if d["reason"] == "won"):
			bot, lines = of(d)[0], [json.loads(x) for x in of(d)[1]]
			assert next(p["bot"] for p in d["players"] if p["bot"]).split(" ", 1)[1].lower().replace(" ", "-") == bot["bot"], (d, bot)
			games = [x for x in lines if x["kind"] == "game"]
			seat = next(p["seat"] for p in d["players"] if p["bot"])
			assert any(x["s_seat"] == seat and x["winner"] == d["winner"] for x in games) and len(lines) > len(games), (d, bot)
		print(f"ok     {len(duels)} duels kept, with the choices of the bots")
		if a.only != "boss":
			assert re.search(r"searched=[1-9]", text), text
			searches = [d["search"] for _, lines in records for d in map(json.loads, lines) if d["kind"] == "decision" and d["search"]]
			assert searches and all(len(s["cands"]) == len(s["scores"]) and s["policy"] in s["cands"] for s in searches), searches[:3]
			print("ok     the search works, and what it weighed is kept")
	finally:
		for h in hosts:
			h.leave()
		for x in reversed(processes):
			x.terminate()
			x.wait()
		print("logs in", work)


if __name__ == "__main__":
	main()
