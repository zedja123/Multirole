#!/usr/bin/env python3
"""Whole duels of 2 to 4 players against a boss in rooms of a real server. The players answer at random. The boss is the
bot of bots/, which sees one opponent at a time (bots/one_opponent.py).

  team_test.py <multirole build dir> <DECKLIGHT> <cards> <MASQPro dir> [--duels 4] [--at-once 2] [--seed 1]

<DECKLIGHT> and <cards> as in bots_test.py. EDOPRO_CORE, EDOPRO_CACHE, EDOPRO_TOOLS, EDOPRO_CDB and EDOPRO_CUSTOM as in
MASQPro's tests/boss, with the same core and cards as <cards>.
"""
import argparse
import json
import os
import random
import struct
import subprocess
import sys
import tempfile
import types
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).parents[2]
sys.path[:0] = [str(ROOT / "test/multiplayer"), str(ROOT / "test/bots")]
import bots_test as bt
import server_test as sv
from bots_test import mt, si, st

BOSS = 1
SEATS = {2: (0, 1, 6), 3: (0, 1, 6, 7), 4: (0, 1, 6, 7, 8)}


class Player(sv.Client):
	def __init__(self, name):
		self.account = name
		super().__init__(mt.ROOMS, name)

	def send(self, kind, body=b""):
		super().send(kind, body + (b"PASS" + si.sign(self.account) if kind == sv.PLAYER_INFO else b""))



def info(players, banlist, **changes):
	"""A client asks for a boss room. The server corrects what does not suit one."""
	v = dict(lp=4000, hand=6, allowed=3, flags=0x2F800, best=3, t0=players + 1, t1=2) | changes
	high = (sv.DUEL_MULTIPLAYER | sv.DUEL_BOSS) >> 32
	return struct.pack("<I5B3xIBBHII4siiiIiH6H2x", banlist, v["allowed"], 0, 5, 1, 0, v["lp"], v["hand"], 1, 0, high, sv.HANDSHAKE,
	                   sv.VERSION, v["t0"], v["t1"], v["best"], v["flags"], 0, 0, 40, 60, 0, 15, 0, 15)


def invite(room, host, deck, bot, name):
	ticket = mt.secrets.token_hex(9)
	status, r = mt.api("POST", f"/v1/rooms/{room}/bot", dict(host=host, name=name, ticket=ticket, boss=name.startswith("Boss")))
	if status != 200:
		return status, r["error"]
	body = dict(bot=bot, name=name, room=room, ticket=ticket, owner=host, main=deck["main"] + deck["extra"], side=[])
	request = urllib.request.Request(f"http://127.0.0.1:{bt.BOTS}/play", json.dumps(body).encode(), {"content-type": "application/json"})
	urllib.request.urlopen(request).close()
	return 200, None


def table(number, players, decks, bot, limits):
	names = [f"p{number}{x}" for x in "abcde"[:players + 1]]
	cs = [Player(n) for n in names]
	cs[0].host(info(players, bt.list_hash(limits)))
	sv.pump(cs[:1], lambda: cs[0].got("TYPE"))
	room = struct.unpack("<I", cs[0].got("CREATE")[0])[0]
	hi = cs[0].got("JOIN")[0]
	got = struct.unpack_from("<IBBI", hi, 12), hi[4], hi[7], struct.unpack_from("<iiiI", hi, 32), struct.unpack_from("<I", hi, 20)[0]
	assert got == ((8000, 5, 1, got[0][3]), 2, 0, (players + 1, 0, 1, 0x2E800), 0xC0), f"rules of the room {got}"
	for i in range(1, len(cs)):
		cs[i].join(room)
		sv.pump(cs[:i + 1], lambda: cs[i].got("TYPE"))
		assert cs[i].got("TYPE")[0][0] & 15 == (i if i < players else 7), "the last position is for the boss"
	assert invite(room, names[0], bot, bot["id"], "Bot nobody") == (409, "no_bots_here")
	assert invite(room, names[0], bot, bot["id"], f"Boss {bot['name']}") == (200, None)
	for c in cs[:players]:
		c.ready(decks)
	sv.pump(cs, lambda: len({b[0] >> 4 for b in cs[0].got("CHANGE") if b[0] & 15 == 9}) == players + 1, 90)
	assert invite(room, names[0], bot, bot["id"], f"Boss {bot['name']}") == (409, "room_full")
	return cs


def check(duel, players, errors):
	r = sv.Replay(duel.replay)
	public = [(m[0], len(m)) for m in r.messages if m[0] not in sv.PRIVATE and m[0] not in sv.PROMPTS]
	seats = SEATS[players]
	win = [m for m in r.messages if m[0] == sv.WIN]
	if sorted(c.seat for c in duel.duelists) != [s for s in seats if s != BOSS] or not r.names[0][1].startswith("Boss ") or len(r.names[0]) != players + 1:
		errors.append(f"seats {[c.seat for c in duel.duelists]} {r.names}")
	for c in duel.cs:
		ms = duel.messages(c)
		viewer = c.seat if c in duel.duelists else 0xFF
		if c in duel.gone and c.closed:
			continue
		if [m for m in ms if m[0] == sv.WIN] != win or len(win) != 1:
			errors.append(f"{c.name}: result")
		sv.check_view(c.name, viewer, ms, public, errors)
		start = next(m for m in ms if m[0] == sv.START)
		rows = [struct.unpack_from("<BBIHH", start, 3 + 10 * i) for i in range(start[2])]
		if [(x[0], x[2]) for x in rows] != [(s, 8000 * players if s == BOSS else 8000) for s in seats] or rows[1][1] != players:
			errors.append(f"{c.name}: start {rows}")
		mine, want = [m[2:] for m in ms if m[0] == sv.CONFIRM_CARDS], sv.expected_confirms(r.messages, seats, viewer, True)
		if mine != want:
			errors.append(f"{c.name}: revealed cards {[x.hex() for x in mine]} instead of {[x.hex() for x in want]}")
	sv.check_replay(r, errors)
	turns = [m[1] for m in r.messages if m[0] == 40]
	return dict(turns=len(turns), winner=win and win[0][1:].hex(), out=[m[1] for m in r.messages if m[0] == sv.ELIMINATED],
	            summons=sum(m[0] == 62 and m[5] == BOSS for m in r.messages), attacks=sum(m[0] == 110 and m[1] == BOSS for m in r.messages),
	            answers=len(r.log), left=duel.events)


def one(number, rng, setup, deck, bot, limits):
	players = 2 + number % 3
	cs = table(number, players, deck, bot, limits)
	plan = {}
	if number % 4 == 3:
		plan = {rng.randint(5, 40): lambda g, c: g.surrender(c)}
	elif number % 4 == 0 and number:
		plan = {rng.randint(5, 40): lambda g, c: g.disconnect(c)}
	duel = sv.Game(setup, rng, cs, players, 1500, plan)
	duel.players = players + 1
	cs[0].send(sv.TRY_START)
	try:
		duel.run(150)
	finally:
		for c in cs:
			c.close()
	return players, duel


def main():
	p = argparse.ArgumentParser()
	p.add_argument("build", type=Path)
	p.add_argument("decklight", type=Path)
	p.add_argument("cards", type=Path)
	p.add_argument("masqpro", type=Path)
	p.add_argument("--duels", type=int, default=4)
	p.add_argument("--at-once", type=int, default=2)
	p.add_argument("--seed", type=int, default=1)
	a = p.parse_args()
	sys.path[:0] = [str(a.masqpro / "tests/domain")]
	import seats
	sv.PROMPTS = seats.PROMPTS
	setup = types.SimpleNamespace(seats=seats, a=None)
	work = Path(tempfile.mkdtemp(prefix="team_test."))
	processes = [bt.start_server(a.build, work, a.cards.resolve())]
	log, bad = work / "bots.log", 0
	try:
		env = dict(os.environ, PORT=str(bt.BOTS), DECKLIGHT=str(a.decklight), CARDS=str(work / "sync"), GAME_SERVER=f"127.0.0.1:{mt.ROOMS}",
		           MAX_BOTS=str(a.at_once + 1), BOT_OPTIONS="--conf-skip 0")
		processes.append(subprocess.Popen([sys.executable, ROOT / "bots/play.py"], env=env, stdout=open(log, "w"), stderr=subprocess.STDOUT))
		st.until(lambda: mt.socket.socket().connect_ex(("127.0.0.1", bt.BOTS)) == 0, 20)
		bots = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{bt.BOTS}/bots").read())["bots"]
		boss = next(b for b in bots if b["boss"])
		boss = dict(id=boss["id"], name=boss["name"], main=boss["main"], extra=[])
		limits = bt.read_list((work / "sync/custom/lflists/Ranked.lflist.conf").read_text(encoding="utf-8"))
		text = bt.legal_deck("magistus", limits, work / "sync/databases/cards.cdb", work / "deck.ydk").read_text().split()
		cut = text.index("#extra")
		deck = dict(main=[int(x) for x in text[:cut] if x.isdigit()], extra=[int(x) for x in text[cut:] if x.isdigit()])
		with ThreadPoolExecutor(a.at_once) as pool:
			jobs = [pool.submit(one, i, random.Random(a.seed * 1000 + i), setup, deck, boss, limits) for i in range(a.duels)]
			for i, job in enumerate(jobs):
				try:
					players, duel = job.result()
					errors = []
					result = check(duel, players, errors)
					print("ok    " if not errors else "FAILED", f"{i}: {players} players", result, *errors[:5], sep="  ", flush=True)
					bad += bool(errors)
				except Exception as e:
					print("FAILED", i, type(e).__name__, str(e)[:800], flush=True)
					bad += 1
		if "ALERT" in log.read_text() or "failed" in log.read_text():
			bad += 1
			print("FAILED", log.read_text()[-3000:])
	finally:
		for x in reversed(processes):
			x.terminate()
			try:
				x.wait(5)
			except subprocess.TimeoutExpired:
				x.kill()
		print("logs in", work)
	sys.exit(bool(bad))


if __name__ == "__main__":
	main()
