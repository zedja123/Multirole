#!/usr/bin/env python3
"""Matches asked by the match service (docs/matches.md), tested on a running server with simulated players.

  match_test.py <multirole build dir> <libocgcore.so> <CardScripts dir> [--only NAME] [--seconds READY,RETURN,CHOICE,SIDE]

Starts multirole with its own small card database and ban list, then plays every way in which a match can end, all at
the same time. With the real waiting times it takes about four minutes. --seconds is for a build where the times of
src/Multirole/Room/Match.hpp were changed.

The server listens on IPv6 sockets: on a machine without IPv6, build a copy that uses tcp::v4().
"""
import argparse
import http.client
import json
import os
import secrets
import shutil
import signal
import socket
import sqlite3
import struct
import subprocess
import sys
import tempfile
import time
import traceback
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

KEY = secrets.token_hex(32)
ROOMS, LIST, API = 18511, 18522, 18580
UPDATE_DECK, RPS, TURN, PLAYER_INFO, JOIN, SURRENDER, READY = 2, 3, 4, 0x10, 0x12, 0x14, 0x22
S = dict(GAME=1, ERROR=2, ASK_RPS=3, ASK_TURN=4, RPS_RESULT=5, SIDE=7, JOIN=0x12, DUEL_START=0x15, DUEL_END=0x16,
         ENTER=0x20, CHAT=0xF3, TYPE=0x13)
VANILLA = list(range(90000001, 90000021))
BANNED, PRERELEASE, CUSTOM, DRAW, HANG = range(90000050, 90000055)
MAIN = [c for c in VANILLA[:14] for _ in range(3)][:40]
SIDE_DECK = [VANILLA[15]] * 2 + [DRAW]
DRAWING = [DRAW] + MAIN[1:], [VANILLA[15]] * 2 + [MAIN[0]]  # The card that ends the duel in a draw, from the side deck.
HANGING = [HANG] + MAIN[1:], SIDE_DECK  # Stops the core if its owner goes first.
OPTIONS = dict(banlist="Match test", allowed=7, bestOf=3, timeLimit=180)


def make_repos(work, core, scripts):
	src = {n: work / "src" / n for n in ("scripts", "databases", "banlists", "bin")}
	for d in src.values():
		d.mkdir(parents=True)
	for f in Path(scripts).glob("*.lua"):
		shutil.copy(f, src["scripts"])
	for code, operation in ((DRAW, "Duel.Win(PLAYER_NONE,0)"), (HANG, "while Duel.IsTurnPlayer(e:GetHandler():GetOwner()) do end")):
		(src["scripts"] / f"c{code}.lua").write_text(f"""local s,id=GetID()
function s.initial_effect(c)
	local e1=Effect.CreateEffect(c)
	e1:SetType(EFFECT_TYPE_FIELD+EFFECT_TYPE_CONTINUOUS)
	e1:SetCode(EVENT_PHASE_START+PHASE_DRAW)
	e1:SetRange(0xff)
	e1:SetOperation(function(e) {operation} end)
	c:RegisterEffect(e1)
end
""")
	db = sqlite3.connect(src["databases"] / "cards.cdb")
	db.execute("create table datas(id integer primary key,ot integer,alias integer,setcode integer,type integer,atk integer,"
	           "def integer,level integer,race integer,attribute integer,category integer)")
	db.execute("create table texts(id integer primary key,name text,desc text," + ",".join(f"str{i} text" for i in range(1, 17)) + ")")
	for code, scope, kind in [(c, 3, 0x11) for c in VANILLA + [BANNED]] + [(PRERELEASE, 0x103, 0x11), (CUSTOM, 0x20, 0x11), (DRAW, 0x20, 0x21), (HANG, 0x20, 0x21)]:
		db.execute("insert into datas values(?,?,0,0,?,1000,1000,4,1,1,0)", (code, scope, kind))
		db.execute("insert into texts(id,name,desc) values(?,?,'')", (code, f"Card {code}"))
	db.commit()
	db.close()
	(src["banlists"] / "test.lflist.conf").write_text(f"#[Match test]\n!2026.11 Match test\n#Forbidden\n{BANNED} 0 --Card\n!2026.10 Match test\n{CUSTOM} 0\n"
	                                                  f"!Match test other\n{CUSTOM} 0\n!Ranked\n{BANNED} 0\n")
	shutil.copy(core, src["bin"] / "libocgcore.so")
	env = dict(os.environ, GIT_CONFIG_GLOBAL="/dev/null")
	for d in src.values():
		for c in (["init", "-q"], ["add", "-A"], ["-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "t"]):
			subprocess.run(["git", "-C", d, *c], check=True, env=env)
	return src


class Server:
	def __init__(self, build, work, src, **match_api):
		self.work = work
		config = json.loads((Path(__file__).parents[2] / "etc/config.json").read_text())
		config.update(roomHostingPort=ROOMS, lobbyListingPort=LIST, lobbyMaxConnections=-1,
		              matchApi=dict(address="127.0.0.1", port=API, path="./matches/", keyFile="./key", **match_api))
		(work / "key").write_text(KEY + "\n")
		for i, r in enumerate(config["repos"]):
			r.update(remote=str(src[r["name"]]), webhookPort=18590 + i)
		(work / "config.json").write_text(json.dumps(config))
		for x in ("multirole", "hornet"):
			os.symlink(Path(build, x).resolve(), work / x)
		(work / "sync").mkdir()
		self.start()

	def start(self):
		self.log = open(self.work / "server.log", "a")
		self.process = subprocess.Popen(["./multirole"], cwd=self.work, stdout=self.log, stderr=self.log)
		for _ in range(300):
			try:
				socket.create_connection(("127.0.0.1", API)).close()
				return
			except OSError:
				assert self.process.poll() is None, "the server did not start"
				time.sleep(.1)


def api(method, path="/v1/matches", body=None, key=KEY):
	c = http.client.HTTPConnection("127.0.0.1", API, timeout=10)
	c.request(method, path, body if isinstance(body, str) else json.dumps(body) if body else None, {"Authorization": f"Bearer {key}"})
	r = c.getresponse()
	return r.status, json.loads(r.read())


class Player:
	def __init__(self, room, ticket, name="whoever"):
		self.buffer, self.log = b"", []
		self.sock = socket.create_connection(("127.0.0.1", ROOMS))
		self.send(PLAYER_INFO, name.encode("utf-16-le").ljust(40, b"\0"))
		self.send(JOIN, struct.pack("<HHI", 0, 0, room) + ticket.encode("utf-16-le").ljust(40, b"\0") + bytes((41, 0, 11, 0)))

	def send(self, kind, body=b""):
		self.sock.sendall(struct.pack("<HB", len(body) + 1, kind) + body)

	def next(self, end):
		"""The next message, None if the time is over, or b'' if the server closed the connection."""
		while True:
			if len(self.buffer) >= 2 and len(self.buffer) >= 2 + (n := struct.unpack_from("<H", self.buffer)[0]):
				m, self.buffer = self.buffer[2:2 + n], self.buffer[2 + n:]
				self.log.append(m)
				return m
			left = end - time.time()
			if left <= 0:
				return None
			self.sock.settimeout(left)
			try:
				data = self.sock.recv(1 << 16)
			except socket.timeout:
				return None
			except OSError:
				data = b""
			if not data:
				return b""
			self.buffer += data

	def wait(self, *kinds, seconds=20, accept=lambda m: True):
		end = time.time() + seconds
		kinds = [S[k] for k in kinds]
		while m := self.next(end):
			if m[0] in kinds and accept(m):
				return m
		raise AssertionError(f"expected {kinds}, got {'the end' if m == b'' else 'nothing'} after {[(x[0], x[1:9].hex()) for x in self.log[-5:]]}")

	def closed(self, seconds=20):
		end = time.time() + seconds
		while m := self.next(end):
			pass
		return m == b""

	def deck(self, main=MAIN, side=SIDE_DECK):
		self.send(UPDATE_DECK, struct.pack(f"<II{len(main) + len(side)}I", len(main), len(side), *main, *side))

	def leave(self):
		self.sock.close()


class Match:
	def __init__(self, hold=60, **options):
		self.id = "t" + secrets.token_hex(8)
		self.tickets = [secrets.token_hex(9) for _ in range(2)]
		status, r = api("POST", body=dict(id=self.id, holdSeconds=hold, options={**OPTIONS, **options}, players=[
			dict(name=f"Player {i}", ticket=t) for i, t in enumerate(self.tickets)]))
		assert status == 200, r
		self.room, self.p, self.duels = r["room"], [None, None], 0

	def join(self, seat):
		self.p[seat] = Player(self.room, self.tickets[seat])
		self.p[seat].wait("TYPE")
		return self.p[seat]

	def ready(self, decks=((MAIN, SIDE_DECK),) * 2):
		for i in (0, 1):
			self.join(i)
		for p, d in zip(self.p, decks):
			p.deck(*d)
			p.send(READY)
		for p in self.p:
			p.wait("DUEL_START")
		return self

	def rps(self):
		for p in self.p:
			p.wait("ASK_RPS")
		self.p[0].send(RPS, b"\2")
		self.p[1].send(RPS, b"\1")
		for p in self.p:
			p.wait("RPS_RESULT")
		return self

	def turn(self, chooser=0, first=True):
		self.p[chooser].wait("ASK_TURN")
		self.p[chooser].send(TURN, bytes((first,)))
		return self

	def started(self):
		for p in self.p:
			p.wait("GAME", accept=lambda m: m[1] == 4)
		return self

	def lose(self, seat):
		self.p[seat].send(SURRENDER)
		return self

	def side(self, decks=((MAIN, SIDE_DECK),) * 2):
		for p, d in zip(self.p, decks):
			p.wait("SIDE")
			p.deck(*d)
		for p in self.p:
			p.wait("DUEL_START")
		return self

	def result(self, seconds=20):
		end = time.time() + seconds
		while time.time() < end:
			for r in api("GET")[1]["results"]:
				if r["id"] == self.id:
					return r
			time.sleep(.2)
		raise AssertionError("no result")

	def ends(self, end, winner, duels, seconds=20, absent=(False, False)):
		r = self.result(seconds)
		assert (r["end"], r["winner"], [d["winner"] for d in r["duels"]], tuple(r["absent"])) == (end, winner, duels, absent), r
		assert r["counts"] == (end in ("duels", "connection_lost", "side_deck_timeout"))
		for p in self.p:
			if p:
				assert p.closed(), "the server left a player in the room"
		return r


# ---------------------------------------------------------------- how a match can end
def two_nil():
	m = Match().ready().rps().turn().started().lose(1).side().turn(1).started().lose(1)
	r = m.ends("duels", 0, [0, 0])
	assert [d["reason"] for d in r["duels"]] == ["surrendered"] * 2 and all(d["replay"] for d in r["duels"])
	assert [sorted(d["main"]) for d in r["decks"]] == [sorted(MAIN)] * 2 and r["decks"][0]["side"] == SIDE_DECK
	for i, p in enumerate(m.p):
		names = {x[1:41].decode("utf-16-le").split("\0")[0] for x in p.log if x[0] == S["ENTER"]}
		assert names == {"Player 0", "Player 1"}, names


def two_one():
	Match().ready().rps().turn().started().lose(0).side().turn(0).started().lose(1).side().turn(1).started().lose(0) \
		.ends("duels", 1, [1, 0, 1])


def single_duel():
	Match(bestOf=1).ready().rps().turn().started().lose(0).ends("duels", 1, [1])


def leaves_in_choices():
	a, b = Match().ready(), Match().ready().rps()
	a.p[0].leave()
	b.p[1].leave()
	a.p[0] = b.p[1] = None
	a.ends("connection_lost", 1, [])
	b.ends("connection_lost", 0, [])


def leaves_in_duel():
	m = Match().ready().rps().turn().started().lose(1).side().turn(1).started()
	m.p[0].leave()
	m.p[0] = None
	m.ends("connection_lost", 1, [0, 1])


def leaves_in_side_deck():
	m = Match().ready().rps().turn().started().lose(1)
	m.p[0].wait("SIDE")
	m.p[1].wait("SIDE")
	m.p[0].leave()
	m.p[0] = None
	m.ends("connection_lost", 1, [0])


def comes_back_before_start():
	m = Match()
	m.join(0).leave()
	time.sleep(.5)
	m.ready().rps().turn().started().lose(1).side().turn(1).started().lose(1).ends("duels", 0, [0, 0])


def nobody_comes():
	Match(hold=2).ends("not_ready", None, [], absent=(True, True))


def one_comes():
	m = Match(hold=3)
	m.join(1).deck()
	m.ends("not_ready", None, [], absent=(True, False))


def one_is_not_ready():
	m = Match()
	m.join(0)
	m.join(1).deck()
	m.p[1].send(READY)
	m.ends("not_ready", None, [], absent=(True, False), seconds=SECONDS[0] + 5)


def leaves_the_room():
	m = Match()
	m.join(0)
	m.join(1).leave()
	m.p[1] = None
	m.ends("not_ready", None, [], absent=(False, True), seconds=SECONDS[1] + 5)


def nobody_chooses():
	m = Match().ready()
	for p in m.p:
		p.wait("ASK_RPS")
	chooser = None
	while chooser is None:  # Chance can draw.
		for p in m.p:
			r = p.wait("RPS_RESULT", seconds=SECONDS[2] + 5)
		if r[1] != r[2]:
			chooser = next(i for i, p in enumerate(m.p) if p.next(time.time() + 2))
	for p in m.p:
		p.wait("GAME", accept=lambda x: x[1] == 4, seconds=SECONDS[2] + 5)
	m.lose(chooser).side().turn(chooser).started().lose(chooser).ends("duels", 1 - chooser, [1 - chooser] * 2)


def late_side_deck():
	m = Match().ready().rps().turn().started().lose(1)
	for p in m.p:
		p.wait("SIDE")
	m.p[1].deck()
	m.ends("side_deck_timeout", 1, [0], seconds=SECONDS[3] + 5)


def both_late_side_deck():
	m = Match().ready().rps().turn().started().lose(1)
	m.ends("side_deck_timeout", 0, [0], seconds=SECONDS[3] + 5)


def turn_time_is_a_duel():
	m = Match(timeLimit=30).ready().rps().turn().started()
	for p in m.p:
		p.wait("SIDE", seconds=45)
	assert m.p[0].log
	for p in m.p:
		p.deck()
	m.turn(0).started().lose(0)
	r = m.ends("duels", 1, [1, 1])
	assert r["duels"][0]["reason"] == "timed_out"


def only_draws():
	decks = DRAWING, (MAIN, SIDE_DECK)
	m = Match().ready(decks).rps().turn()
	for _ in range(4):
		m.side(decks).turn(0)
	r = m.ends("duels", None, [None] * 5)
	assert {d["reason"] for d in r["duels"]} == {"won"}


def draws_and_a_win():
	decks = DRAWING, (MAIN, SIDE_DECK)
	m = Match().ready().rps().turn().started().lose(1)
	m.side(decks).turn(1)
	for _ in range(3):
		m.side(decks).turn(1)
	m.ends("duels", 0, [0, None, None, None, None])


def single_draw():
	Match(bestOf=1).ready((DRAWING, (MAIN, SIDE_DECK))).rps().turn().ends("duels", None, [None])


def crash():
	"""Ends the core that is stuck in a script, as if it had failed there."""
	def busy():
		out = {}
		for c in subprocess.run(["pgrep", "-P", str(SERVER.process.pid), "hornet"], capture_output=True, text=True).stdout.split():
			out[c] = int(Path(f"/proc/{c}/stat").read_text().rsplit(")", 1)[1].split()[11])
		return out
	time.sleep(1)
	before = busy()
	time.sleep(.5)
	stuck = [c for c, t in busy().items() if t - before.get(c, t) > 20]
	assert len(stuck) == 1, stuck
	os.kill(int(stuck[0]), signal.SIGKILL)


def crashes():
	"""Runs alone, to know which core is whose."""
	decks = HANGING, (MAIN, SIDE_DECK)
	m = Match().ready(decks).rps().turn(0)
	crash()
	for p in m.p:
		p.wait("DUEL_START")
	m.turn(0, first=False).started().lose(1).side(decks).turn(1).started().lose(1)
	r = m.ends("duels", 0, [None, 0, 0])
	assert r["duels"][0]["reason"] == "core_crashed"
	m = Match().ready(decks).rps().turn(0)
	crash()
	for p in m.p:
		p.wait("DUEL_START")
	m.turn(0)
	crash()
	m.ends("core_crashed", None, [None, None])


# ---------------------------------------------------------------- who and what can enter
def tickets():
	m = Match()
	refused = lambda ticket: Player(m.room, ticket).wait("ERROR", "TYPE")[0] == S["ERROR"]
	assert refused("") and refused("0" * 18) and refused(m.id)
	m.join(0)
	assert refused(m.tickets[0]), "two people with one ticket"
	time.sleep(2.5)  # The list of rooms is made every 2 seconds.
	c = http.client.HTTPConnection("127.0.0.1", LIST)
	c.request("GET", "/api/getrooms")
	assert json.loads(c.getresponse().read()) == {"rooms": []}, "the match is in the list of rooms"
	m.join(1)
	m.p[0].send(0x24, b"\1")  # kick
	m.p[0].send(0x25)  # start
	m.p[0].send(0x21)  # watch
	m.p[0].send(0x20)  # play
	for p in m.p:
		p.deck()
		p.send(READY)
	for p in m.p:
		p.wait("DUEL_START")
	assert refused(m.tickets[0]) and refused(m.tickets[1]), "nobody else enters after the start"
	m.rps().turn().started().lose(0).side().turn(0).started().lose(0).ends("duels", 1, [1, 1])


def decks():
	m = Match()
	m.join(0)
	for code, ok in ((BANNED, False), (PRERELEASE, False), (CUSTOM, True)):
		m.p[0].deck([code] + MAIN[1:], [])
		m.p[0].send(READY)
		if not ok:
			got = m.p[0].wait("ERROR", seconds=3)
			assert struct.pack("<I", code) in got, got.hex()
	m.join(1).deck()
	m.p[1].send(READY)
	m.p[0].wait("DUEL_START")
	m.p[1].wait("DUEL_START")
	m.rps().turn().started().lose(1).side(((([CUSTOM] + MAIN[1:]), []), (MAIN, SIDE_DECK))).turn(1).started().lose(1).ends("duels", 0, [0, 0])


def requests():
	good = dict(id="q" + secrets.token_hex(4), holdSeconds=1, options=OPTIONS,
	            players=[dict(name="Á", ticket="a" * 19), dict(name="B", ticket="b" * 19)])
	player = lambda **k: dict(good, players=[dict(good["players"][0], **k), good["players"][1]])
	for want, args in {
		"key": (401, dict(method="GET", key="0" * 64)), "no key": (401, dict(method="GET", key="")),
		"path": (404, dict(method="GET", path="/v1/matchesx")), "method": (405, dict(method="PUT")),
		"text": (400, dict(method="POST", body="{")), "list": (400, dict(method="POST", body="[]")),
		"no id": (400, dict(method="POST", body={k: v for k, v in good.items() if k != "id"})),
		"id": (400, dict(method="POST", body=dict(good, id="../x"))),
		"name": (400, dict(method="POST", body=player(name="x" * 20))), "empty name": (400, dict(method="POST", body=player(name=""))),
		"ticket": (400, dict(method="POST", body=player(ticket="short"))), "same ticket": (400, dict(method="POST", body=player(ticket="b" * 19))),
		"three": (400, dict(method="POST", body=dict(good, players=good["players"] * 2))),
		"number": (400, dict(method="POST", body=dict(good, options=dict(OPTIONS, bestOf=-1)))),
		"ban list": (422, dict(method="POST", body=dict(good, options=dict(OPTIONS, banlist="Matc test")))),
		"no ban list": (422, dict(method="POST", body=dict(good, options=dict(OPTIONS, banlist="")))),
		"good": (200, dict(method="POST", body=good)), "again": (409, dict(method="POST", body=good)),
		"confirm": (404, dict(method="DELETE", path="/v1/matches/nothing")),
		"big": (None, dict(method="POST", body="x" * 70000)),
	}.items():
		status, expected = None, args[0]
		try:
			status, _ = api(**args[1])
		except (OSError, http.client.HTTPException, ValueError):
			pass
		assert status == expected, f"{want}: {status}, not {expected}"
	m = Match(hold=1)
	m.ends("not_ready", None, [], absent=(True, True))
	assert (SERVER.work / "matches" / f"{m.id}.json").exists()
	assert api("DELETE", f"/v1/matches/{m.id}")[0] == 200 and api("DELETE", f"/v1/matches/{m.id}")[0] == 404
	assert not (SERVER.work / "matches" / f"{m.id}.json").exists()


def core_killed_while_waiting():
	"""Runs alone, like when the system ends a core because there is no memory left."""
	m = Match().ready().rps().turn().started()
	time.sleep(.5)
	subprocess.run(["pkill", "-KILL", "-P", str(SERVER.process.pid), "hornet"], check=True)
	m.lose(1).side().turn(1).started().lose(1).ends("duels", 0, [0, 0])


def server_stops():
	"""Runs last: a match goes on while the server stops, and the result is there when it is back."""
	waiting, playing = Match(), Match().ready().rps().turn().started()
	waiting.join(0)
	before = api("GET")[1]
	assert {waiting.id, playing.id} <= set(before["playing"])
	SERVER.process.send_signal(signal.SIGTERM)
	assert waiting.p[0].closed()
	time.sleep(1)
	assert SERVER.process.poll() is None, "the server did not wait for the match"
	playing.lose(1).side().turn(1).started().lose(1)
	for p in playing.p:
		assert p.closed()
	assert SERVER.process.wait(20) == 0
	SERVER.start()
	after = api("GET")[1]
	assert after["boot"] != before["boot"] and not after["playing"]
	assert {r["id"] for r in after["results"]} >= {r["id"] for r in before["results"]}
	playing.p = waiting.p = [None, None]
	waiting.ends("server_stopped", None, [])
	playing.ends("duels", 0, [0, 0])


TOGETHER = [two_nil, two_one, single_duel, leaves_in_choices, leaves_in_duel, leaves_in_side_deck, comes_back_before_start,
            nobody_comes, one_comes, one_is_not_ready, leaves_the_room, nobody_chooses, late_side_deck, both_late_side_deck,
            turn_time_is_a_duel, only_draws, draws_and_a_win, single_draw, tickets, decks, requests]
ALONE = [crashes, core_killed_while_waiting, server_stops]


def run(test):
	start = time.time()
	try:
		test()
		print(f"ok     {test.__name__} ({time.time() - start:.0f} s)", flush=True)
		return True
	except Exception:
		print(f"FAILED {test.__name__}\n{traceback.format_exc()}", flush=True)
		return False


if __name__ == "__main__":
	p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
	p.add_argument("build")
	p.add_argument("core")
	p.add_argument("scripts")
	p.add_argument("--only")
	p.add_argument("--seconds", default="180,60,30,185")
	a = p.parse_args()
	SECONDS = [int(x) for x in a.seconds.split(",")]
	work = Path(tempfile.mkdtemp(prefix="match_test."))
	SERVER = Server(a.build, work, make_repos(work, a.core, a.scripts))
	try:
		with ThreadPoolExecutor(len(TOGETHER)) as pool:
			done = list(pool.map(run, [t for t in TOGETHER if a.only in (None, t.__name__)]))
		done += [run(t) for t in ALONE if a.only in (None, t.__name__)]
	finally:
		SERVER.process.kill()
	log = (work / "server.log").read_text(errors="replace")
	if "ERROR: AddressSanitizer" in log or "runtime error" in log:
		print(log[-5000:])
		done.append(False)
	print(f"{sum(done)} of {len(done)} passed; log in {work}")
	sys.exit(not all(done))
