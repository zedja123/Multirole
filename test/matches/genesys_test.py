#!/usr/bin/env python3
"""A ranked Genesys match with the real cards, scripts and point list: two players sign in, find each other, have decks
refused, and play a best of 3 with random legal decks until each duel ends by the rules of the game. Before that, rooms
that players host themselves with a Genesys list take cards of the TCG only, or of the OCG only with the list of the OCG,
whatever the host asks for.

  genesys_test.py <multirole build dir> <libocgcore.so> <MASQPro dir> <BabelCDB dir> <CardScripts dir> <ZedjaCustomCards dir>
                  [--seed N]

Needs node, and `npm ci` in service/.
"""
import argparse
import os
import random
import re
import shutil
import sqlite3
import struct
import subprocess
import sys
import tempfile
import threading
from http.server import ThreadingHTTPServer
from pathlib import Path
from types import SimpleNamespace

import match_test as mt
import service_test as st

sys.path.insert(0, str(Path(__file__).parents[1] / "multiplayer"))
import server_test as T  # noqa: E402

MONSTER, SPELL, TRAP, TOKEN, SKILL = 1, 2, 4, 0x4000, 0x8000000
EXTRA, PENDULUM, LINK = 0x40 | 0x2000 | 0x800000 | 0x4000000, 0x1000000, 0x4000000
BANNED_LIST, OCG_CARD, TCG_CARD, WRONG_TYPE, TOO_MANY_POINTS, UNOFFICIAL = 1, 2, 3, 9, 0x10, 0xA
PZONES_EMZONES = 0x800 | 0x1000 | 0x2000
OCG_ONLY, TCG_ONLY = 0, 1
SIDE_DECK = 7  # The server asks for the side deck.


def make_repos(work, a):
	remotes, scripts = work / "remotes", Path(a.scripts)
	T.repo(remotes / "scripts", [*scripts.glob("*.lua"), *(scripts / "official").glob("*.lua")])
	T.repo(remotes / "databases", [Path(a.babel) / "cards.cdb", *Path(a.custom).glob("*.cdb")])
	T.repo(remotes / "banlists", (Path(a.custom) / "lflists").glob("*.lflist.conf"))
	T.repo(remotes / "bin", [Path(a.core), Path(a.masqpro) / "ocgcore/seats.lua", Path(a.masqpro) / "ocgcore/seat_rules.lua"])
	return {n: remotes / n for n in ("scripts", "databases", "banlists", "bin")}


def list_hash(text, cap, lines):
	"""The hash of a Genesys list, as the clients calculate it."""
	assert text.count("\n!") == 1
	value = 0x7dfcee6a ^ 0x47454E53 ^ cap * 0x9E3779B1
	for code, count, points in lines:
		value ^= code << 18 ^ code >> 14 ^ code << 27 + count ^ code >> 5 - count
		if points:
			value ^= (code << 7 ^ code >> 25) ^ points * 0x85EBCA77
	return value & 0xFFFFFFFF


class Cards:
	def __init__(self, a, file="Genesys", scope=2):
		text = (Path(a.custom) / f"lflists/{file}.lflist.conf").read_text(encoding="utf-8")
		self.points = {int(c): int(p) for c, p in re.findall(r"^(\d+) 3 (\d+) --", text, re.M)}
		self.cap = int(re.search(r"^\$genesys (\d+)", text, re.M)[1])
		lines = [tuple(map(int, x)) for x in re.findall(r"^(\d+) (\d) (\d+) --", text, re.M)]
		self.hash, self.banned = list_hash(text, self.cap, lines), [code for code, count, _ in lines if not count]
		self.all = {c: (ot, alias, kind) for c, ot, alias, kind in
		            sqlite3.connect(Path(a.babel) / "cards.cdb").execute("select id, ot, alias, type from datas")}
		legal = [c for c, (ot, alias, kind) in self.all.items() if ot in (scope, 3) and c not in self.banned
		         and not alias and not kind & (TOKEN | SKILL | PENDULUM | LINK) and (Path(a.scripts) / f"official/c{c}.lua").exists()]
		self.main = [c for c in legal if not self.all[c][2] & EXTRA]
		self.monsters = [c for c in self.main if self.all[c][2] & MONSTER]
		self.others = [c for c in self.main if not self.all[c][2] & MONSTER]
		self.extra = [c for c in legal if self.all[c][2] & EXTRA]

	def total(self, deck):
		return sum(self.points.get(c, 0) for pile in deck for c in pile)

	def deck(self, rng):
		"""A random deck that uses points, but not more than the cap."""
		while True:
			deck = rng.sample(self.monsters, 24) + rng.sample(self.others, 16), rng.sample(self.extra, 15), rng.sample(self.main, 15)
			if 0 < self.total(deck) <= self.cap:
				return deck


def send_deck(c, deck):
	main, extra, side = deck
	c.send(T.UPDATE_DECK, struct.pack(f"<II{len(main) + len(extra) + len(side)}I", len(main) + len(extra), len(side), *main, *extra, *side))


def refused(c, deck):
	"""(kind of error, count, most, card), or None if the deck was taken."""
	before = len(c.log)
	send_deck(c, deck)
	c.send(T.READY)
	T.pump([c], lambda: any(k == T.S["ERROR"] or k == T.S["CHANGE"] and b[0] & 15 == 9 for k, b in c.log[before:]))
	for k, b in c.log[before:]:
		if k == T.S["ERROR"]:
			_, kind, got, _, most, code = struct.unpack_from("<B3xIIIII", b)
			return kind, got, most, code
	return None


def main():
	ap = argparse.ArgumentParser()
	for x in ("build", "core", "masqpro", "babel", "scripts", "custom"):
		ap.add_argument(x, type=os.path.abspath)
	ap.add_argument("--seed", type=int, default=1)
	a = ap.parse_args()
	work = Path(tempfile.mkdtemp(prefix="genesys_test."))
	(work / "cache").mkdir()
	shutil.copy(a.core, work / "cache/libocgcore.so")
	os.environ.update(EDOPRO_TOOLS=f"{a.scripts}/.claude/skills/edopro-card-scripting/tools", EDOPRO_CDB=a.babel, EDOPRO_CORE=f"{a.masqpro}/ocgcore",
	                  EDOPRO_CACHE=str(work / "cache"))
	sys.path.insert(0, f"{a.masqpro}/tests/domain")
	import seats
	T.PROMPTS = seats.PROMPTS
	cards, rng = Cards(a), random.Random(a.seed)

	threading.Thread(target=ThreadingHTTPServer(("127.0.0.1", st.DISCORD), st.Discord).serve_forever, daemon=True).start()
	server = mt.SERVER = mt.Server(a.build, work, make_repos(work, a))
	env = dict(os.environ, PORT=str(st.PORT), SERVICE_ENV="/nowhere", DATABASE=str(work / "service.db"), PUBLIC_URL="http://127.0.0.1",
	           DISCORD_APP_ID="1", DISCORD_CLIENT_SECRET="x", DISCORD_URL=f"http://127.0.0.1:{st.DISCORD}", GAME_PORT=str(mt.ROOMS),
	           MULTIROLE_URL=f"http://127.0.0.1:{mt.API}", MATCH_API_KEY_FILE=str(work / "key"), CARDS_REPO="")
	log = open(work / "service.log", "a")
	service = subprocess.Popen(["node", "src/main.ts"], cwd=st.SERVICE, env=env, stdout=log, stderr=log)
	try:
		st.until(lambda: "Multirole answers" in (work / "service.log").read_text())
		keys = [st.sign_in("11"), st.sign_in("22")]
		for k in keys:
			st.api("POST", "/v1/queue", dict(version="1.0.17", cards="", rankings=["genesys"]), k)
		found = [st.until(lambda: st.api("GET", "/v1/status", key=k)["match"]) for k in keys]
		assert found[0]["ranking"] == "genesys" and found[0]["id"] == found[1]["id"], found
		players = [T.Client(mt.ROOMS, f"P{i}") for i in range(2)]
		for c, m in zip(players, found):
			c.send(T.JOIN_GAME, struct.pack("<HHI", 0, 0, m["room"]) + T.u16s(m["ticket"]) + T.VERSION)
			T.pump(players, lambda: c.got("TYPE"))

		decks = [cards.deck(rng) for _ in players]
		first, (main_deck, extra, side) = players[0], decks[0]
		change = lambda code: (main_deck[1:] + [code], extra, side)
		dear = [c for c in cards.main if cards.points.get(c, 0) == 100][:2]
		wrong = (main_deck[2:] + dear, extra, side)
		assert (r := refused(first, wrong)) == (TOO_MANY_POINTS, cards.total(wrong), cards.cap, 0), (r, cards.total(wrong))
		# The points of the side deck count too.
		wrong = (main_deck, extra, side[2:] + dear)
		assert (r := refused(first, wrong)) == (TOO_MANY_POINTS, cards.total(wrong), cards.cap, 0), (r, cards.total(wrong))
		link = next(c for c, (ot, alias, kind) in cards.all.items() if ot == 3 and kind & LINK and not alias)
		assert refused(first, (main_deck, extra[1:] + [link], side))[0] == WRONG_TYPE
		pendulum = next(c for c, (ot, alias, kind) in cards.all.items() if ot == 3 and kind & PENDULUM and not alias and not kind & EXTRA)
		assert refused(first, change(pendulum))[0] == WRONG_TYPE
		custom = next(c for f in Path(a.custom).glob("*.cdb") for c, kind in sqlite3.connect(f).execute("select id, type from datas")
		              if not kind & (EXTRA | TOKEN | SKILL | PENDULUM))
		assert refused(first, change(custom)) == (UNOFFICIAL, 0, 0, custom)
		only_ocg = next(c for c, (ot, alias, kind) in cards.all.items() if ot == 1 and not alias and not kind & (EXTRA | TOKEN | PENDULUM))
		assert refused(first, change(only_ocg)) == (OCG_CARD, 0, 0, only_ocg)
		banlist = struct.unpack_from("<I", first.got("JOIN")[0])[0]
		for asked in range(9):
			host = T.Client(mt.ROOMS, "Host")
			host.host(T.Setup.info(SimpleNamespace(hash=banlist), 2, allowed=asked))
			T.pump([host], lambda: host.got("TYPE"))
			assert struct.unpack_from("<IB", host.got("JOIN")[0]) == (banlist, TCG_ONLY), (asked, host.got("JOIN")[0][:5])
			assert refused(host, change(only_ocg)) == (OCG_CARD, 0, 0, only_ocg), asked
			assert refused(host, change(custom)) == (UNOFFICIAL, 0, 0, custom), asked
			assert refused(host, decks[0]) is None, asked
			host.close()
		print("ok     hosted Genesys rooms: TCG cards only, whatever the host asks for")
		assert banlist == cards.hash
		ocg = Cards(a, "GenesysOCG", 1)
		only_tcg = next(c for c, (ot, alias, kind) in ocg.all.items() if ot == 2 and not alias and not kind & (EXTRA | TOKEN | PENDULUM))
		too_new = next(c for c in ocg.banned if c in ocg.all and ocg.all[c][0] in (1, 3) and not ocg.all[c][2] & (EXTRA | PENDULUM))
		for asked in range(9):
			main_deck, extra, side = deck = ocg.deck(rng)
			host = T.Client(mt.ROOMS, "Host")
			host.host(T.Setup.info(SimpleNamespace(hash=ocg.hash), 2, allowed=asked))
			T.pump([host], lambda: host.got("TYPE"))
			assert struct.unpack_from("<IB", host.got("JOIN")[0]) == (ocg.hash, OCG_ONLY), (asked, host.got("JOIN")[0][:5])
			for code, kind in ((only_tcg, TCG_CARD), (custom, UNOFFICIAL), (too_new, BANNED_LIST)):
				assert refused(host, change(code)) == (kind, 0, 0, code), (asked, code)
			assert refused(host, (main_deck, extra[1:] + [link], side))[0] == WRONG_TYPE
			wrong = (main_deck[2:] + [c for c in ocg.main if ocg.points.get(c, 0) == 100][:2], extra, side)
			assert refused(host, wrong) == (TOO_MANY_POINTS, ocg.total(wrong), ocg.cap, 0), asked
			assert refused(host, (main_deck[1:] + [only_ocg], extra, side)) is None or only_ocg in ocg.banned, asked
			host.close()
		print("ok     hosted OCG Genesys rooms: OCG cards only, without the ones that are too new, and with the points of the OCG")
		print("ok     refused: points of the main and side deck, Link, Pendulum, custom and OCG-only cards")

		for c, d in zip(players, decks):
			send_deck(c, d)
			c.send(T.READY)
		setup = SimpleNamespace(seats=seats)
		game = T.Game(setup, rng, players, 2, 10 ** 6)

		def handle(c, kind, body):
			if kind == SIDE_DECK:
				send_deck(c, decks[players.index(c)])
			game.handle(c, kind, body)
		T.pump(players, lambda: all(c.closed for c in players), 600, handle)
		starts = [b for b in game.messages(first) if b[0] == T.START]
		wins = [b for b in game.messages(first) if b[0] == T.WIN]
		reasons = [b[2] for b in wins]
		assert len(wins) in (2, 3, 4, 5) and len(starts) == len(wins), (len(starts), reasons)
		assert not T.SERVER_REASONS - {0} & set(reasons), f"a duel ended by the server: {reasons}"
		replays = [T.Replay(p.read_bytes()) for p in (work / "replays").glob("*.yrpX")]
		assert len(replays) == len(wins) and not any(r.duel_flags & PZONES_EMZONES for r in replays), [hex(r.duel_flags) for r in replays]
		mains = sorted(sorted(d[0]) for d in decks)
		assert all(sorted(sorted(d[0]) for d in r.decks) == mains for r in replays), "the decks in the replays"
		st.until(lambda: not any(st.api("GET", "/v1/status", key=k)["playing"] for k in keys))
		me = [{r["id"]: r for r in st.api("GET", "/v1/me", key=k)["rankings"]} for k in keys]
		history = st.api("GET", "/v1/history", key=keys[0])["matches"][0]
		assert sorted(m["genesys"]["rating"] for m in me) == [1480, 1520] or history["result"] == "draw", me
		assert all(m[r]["rating"] == 1500 for m in me for r in ("tcg", "ocg", "custom")), me
		print(f"ok     best of 3 played to the end: {history['score']}, {game.prompts} questions, points {[cards.total(d) for d in decks]}, "
		      f"turns {[sum(m[0] == 40 for m in r.messages) for r in replays]}, reasons {reasons}, ratings {[m['genesys']['rating'] for m in me]}")
	finally:
		service.terminate()
		server.process.terminate()
		print("logs in", work)


if __name__ == "__main__":
	main()
