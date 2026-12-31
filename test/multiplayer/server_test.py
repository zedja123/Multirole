#!/usr/bin/env python3
"""Rooms for 3 and 4 players (Domain), tested on a running server with simulated players.

  server_test.py <multirole build dir> <MASQPro dir> <LFListsZedja dir> <BabelCDB dir> <CardScripts dir>
                 [--work DIR] [--duels N] [--only NAME] [--prompts N] [--seed N] [--running]

Starts multirole with local git repositories, then plays whole duels over the network protocol:
3 and 4 players with random legal decks, players who surrender, disconnect, run out of time or
send invalid answers, late spectators, rematches, and the two-player rooms. Checked in each duel:

 - every player and spectator gets the same public messages in the same order as the replay;
 - nobody gets the code of a card they may not see, and everyone gets the codes of their own;
 - only the player who is asked gets the question;
 - the saved replay, repeated by the core of MASQPro, gives the same messages.

Needs EDOPRO_CORE and EDOPRO_CACHE like MASQPro's tests/domain (the core that build_core.py makes).
--running plays on a server that is already on this machine: --port is its port for rooms and --work the
folder with its "replays". It must use the core and the cards given here.
The server listens on IPv6 sockets: on a machine without IPv6, build a copy that uses tcp::v4().
"""
import argparse
import json
import lzma
import os
import random
import select
import shutil
import signal
import socket
import struct
import subprocess
import sys
import time
import traceback
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

DUEL_MULTIPLAYER = 0x4000000000
DUEL_BOSS = 0x8000000000
MAGIC = struct.pack("<I", 0x54414553)
MASTER = 0x215A4D44
VERSION = bytes((41, 0, 11, 0))
HANDSHAKE = 4043399681
# client to server
(RESPONSE, UPDATE_DECK, RPS_CHOICE, TURN_CHOICE, PLAYER_INFO, CREATE_GAME, JOIN_GAME, SURRENDER, CHAT, TO_DUELIST,
 TO_OBSERVER, READY, NOT_READY, TRY_KICK, TRY_START, REMATCH) = (
	1, 2, 3, 4, 0x10, 0x11, 0x12, 0x14, 0x16, 0x20, 0x21, 0x22, 0x23, 0x24, 0x25, 0xF0)
# server to client
S = dict(GAME=1, ERROR=2, RPS=3, ORDER=4, RPS_RESULT=5, CREATE=0x11, JOIN=0x12, TYPE=0x13, DUEL_START=0x15,
         DUEL_END=0x16, OPEN_REPLAY=0x17, TIME=0x18, ENTER=0x20, CHANGE=0x21, WATCH=0x22, REPLAY=0x30, CATCHUP=0xF0,
         REMATCH=0xF1, REMATCH_WAIT=0xF2, CHAT=0xF3)
START, WIN, WAITING, UPDATE_DATA, UPDATE_CARD, HINT = 4, 5, 3, 6, 7, 2
CONFIRM_CARDS, SHUFFLE_HAND, SHUFFLE_EXTRA, MOVE, SET, DRAW, MISSED = 31, 33, 39, 50, 54, 90, 120
SPSUMMONING, RETRY, ELIMINATED, OLD_REPLAY = 62, 1, 213, 231
PRIVATE = {HINT, CONFIRM_CARDS, MISSED, UPDATE_DATA, UPDATE_CARD, WAITING, START, RETRY, WIN, OLD_REPLAY}
HAND, DECK, EXTRA = 2, 1, 0x40


def u16s(text, n=20):
	raw = text.encode("utf-16-le")[:n * 2 - 2]
	return raw + bytes(n * 2 - len(raw))


def chat(body):
	return body[42:].decode("utf-16-le").split("\0")[0]


class Client:
	def __init__(self, port, name):
		self.name, self.log, self.buffer, self.closed = name, [], b"", False
		self.sock = socket.create_connection(("127.0.0.1", port))
		self.sock.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
		self.send(PLAYER_INFO, u16s(name))
		self.seat = None
		self.deck = None

	def send(self, kind, body=b""):
		self.sock.sendall(struct.pack("<HB", len(body) + 1, kind) + body)

	def host(self, info, notes=b"test"):
		self.send(CREATE_GAME, info + u16s("") + u16s("") + notes + bytes(200 - len(notes)))

	def join(self, room, knows=True):
		self.send(JOIN_GAME, struct.pack("<HHI", 0, 0, room) + u16s("") + VERSION + MAGIC * knows)

	def ready(self, deck):
		self.deck = deck
		cards = deck["main"] + deck["extra"]
		body = struct.pack(f"<II{len(cards)}I", len(cards), 0, *cards)
		if deck.get("master"):
			body += struct.pack("<II", MASTER, deck["master"])
		self.send(UPDATE_DECK, body)
		self.send(READY)

	def read(self):
		"""New messages: [(kind, body)]."""
		try:
			data = self.sock.recv(1 << 20)
		except OSError:
			data = b""
		if not data:
			self.closed = True
			return []
		self.buffer += data
		out, i = [], 0
		while i + 2 <= len(self.buffer):
			size = struct.unpack_from("<H", self.buffer, i)[0]
			if i + 2 + size > len(self.buffer):
				break
			out.append((self.buffer[i + 2], self.buffer[i + 3:i + 2 + size]))
			i += 2 + size
		self.buffer = self.buffer[i:]
		self.log += out
		return out

	def got(self, kind):
		return [b for k, b in self.log if k == S[kind]]

	def close(self):
		self.closed = True
		self.sock.close()


def pump(clients, until, timeout=20, handler=None):
	"""Reads what the server sends until the condition holds."""
	end = time.time() + timeout
	while not until():
		live = {c.sock: c for c in clients if not c.closed}
		ready = select.select(list(live), [], [], max(0, end - time.time()))[0] if live else []
		if not ready:
			raise AssertionError("timeout; last messages: " + "; ".join(
				f"{c.name}{' (closed)' if c.closed else ''} {[(k, b[:12].hex()) for k, b in c.log[-4:]]} {[chat(b) for b in c.got('CHAT')][-2:]}" for c in clients))
		for s in ready:
			for kind, body in live[s].read():
				if handler:
					handler(live[s], kind, body)


def quiet(clients, seconds=.3):
	end = time.time() + seconds
	while time.time() < end:
		live = {c.sock: c for c in clients if not c.closed}
		for s in select.select(list(live), [], [], max(0, end - time.time()))[0]:
			live[s].read()


# ---------------------------------------------------------------- who may see what
def queries(raw):
	"""[{flag: value bytes} or None] of a location query."""
	out, cur, i = [], {}, 0
	while i + 2 <= len(raw):
		size = struct.unpack_from("<H", raw, i)[0]
		i += 2
		if not size:
			out.append(None)
			continue
		flag = struct.unpack_from("<I", raw, i)[0]
		cur[flag] = raw[i + 4:i + size]
		i += size
		if flag == 0x80000000:
			out.append(cur)
			cur = {}
	return out


def codes_by_viewer(m, viewer):
	"""[(code, must be hidden, belongs to the viewer)] of the cards in a message."""
	kind, b = m[0], m[1:]
	if kind == DRAW:
		n = struct.unpack_from("<I", b, 1)[0]
		for i in range(n):
			code, pos = struct.unpack_from("<II", b, 5 + 8 * i)
			yield code, b[0] != viewer and not pos & 5, b[0] == viewer
	elif kind in (SHUFFLE_HAND, SHUFFLE_EXTRA):
		n = struct.unpack_from("<I", b, 1)[0]
		for code in struct.unpack_from(f"<{n}I", b, 5):
			yield code, b[0] != viewer, b[0] == viewer
	elif kind == SET:
		yield struct.unpack_from("<I", b)[0], True, False
	elif kind == MOVE:
		code, con, loc, _, pos = struct.unpack_from("<IBBII", b[:4] + b[14:24])
		public = loc & 0x90 and not loc & 3 or not pos & 10
		yield code, con != viewer and not public, con == viewer and loc != 0
	elif kind == SPSUMMONING:
		code, con, loc, _, pos = struct.unpack_from("<IBBII", b)
		yield code, con != viewer and pos & 10, con == viewer and pos & 5
	elif kind == UPDATE_DATA:
		con, loc = b[0], b[1]
		for q in queries(b[6:]):
			if q:
				yield from query_code(q, con, loc, viewer)
	elif kind == UPDATE_CARD:
		for q in queries(b[3:]):
			if q:
				yield from query_code(q, b[0], b[1], viewer)


def query_code(q, con, loc, viewer):
	code = int.from_bytes(q.get(1, b""), "little")
	pos = int.from_bytes(q.get(2, b"\0"), "little")
	public = q.get(0x100000, b"\0") != b"\0" or loc != HAND and pos & 5
	yield code, con != viewer and 2 in q and not public, False


def check_view(name, viewer, messages, public, errors):
	for m in messages:
		for code, hidden, own in codes_by_viewer(m, viewer):
			if hidden and code:
				errors.append(f"{name} sees the hidden card {code}: {m[0]} {m[1:40].hex()}")
			if own and not code:
				errors.append(f"{name} does not see their own card: {m[0]} {m[1:40].hex()}")
		if m[0] in PROMPTS and m[1] != viewer:
			errors.append(f"{name} got the question {m[0]} of player {m[1]}")
	mine = [(m[0], len(m)) for m in messages if m[0] not in PRIVATE and m[0] not in PROMPTS]
	if mine != public[len(public) - len(mine):] or len(mine) > len(public):
		i = next((i for i, (x, y) in enumerate(zip(mine, public)) if x != y), min(len(mine), len(public)))
		errors.append(f"{name} got other public messages than the replay: {i} of {len(mine)}/{len(public)} "
		              f"{mine[i:i + 3]} {public[i:i + 3]}")
	return len(mine)


def expected_confirms(messages, seats, viewer, boss=False):
	"""The revealed cards this viewer should get: the core sends one message to each player who sees them."""
	out, alive, i = [], len(seats), 0
	while i < len(messages):
		m = messages[i]
		i += 1
		if m[0] == ELIMINATED:
			alive -= 1
		if m[0] != CONFIRM_CARDS:
			continue
		viewers = [m[1]]
		if m[11] == DECK:
			if viewer in viewers:
				out.append(m[2:])
			continue
		public = boss and m[10] != 1  # The cards of the players against a boss.
		while i < len(messages) and messages[i][0] == CONFIRM_CARDS and messages[i][2:] == m[2:] and (
				messages[i][1] not in viewers if public else len(viewers) < alive - 1):
			viewers.append(messages[i][1])
			i += 1
		if viewer in viewers or m[1] == m[10] or len(viewers) >= alive - 1 or public:
			out.append(m[2:])
	return out


# ---------------------------------------------------------------- replays
class Replay:
	def __init__(self, data):
		_, _, self.flags, _, size, _ = struct.unpack_from("<6I", data)
		self.version = struct.unpack_from("<Q", data, 32)[0]
		p = data[24:29]
		dec = lzma.LZMADecompressor(format=lzma.FORMAT_RAW, filters=[dict(
			id=lzma.FILTER_LZMA1, lc=p[0] % 9, lp=p[0] // 9 % 5, pb=p[0] // 45, dict_size=struct.unpack("<I", p[1:])[0])])
		body = dec.decompress(data[72:], max_length=size)
		assert len(body) == size
		self.names, i = self.players(body, 0)
		self.duel_flags = struct.unpack_from("<Q", body, i)[0]
		i += 8
		self.messages, yrp = [], None
		while i < len(body):
			n = struct.unpack_from("<I", body, i + 1)[0]
			m = body[i:i + 1] + body[i + 5:i + 5 + n]
			i += 5 + n
			if m[0] == OLD_REPLAY:
				yrp = m[1:]
			else:
				self.messages.append(m)
		_, _, self.yrp_flags, _, size, _ = struct.unpack_from("<6I", yrp)
		assert len(yrp) == size + 72, "size of the YRP"
		self.yrp_version, *self.seed = struct.unpack_from("<5Q", yrp, 32)
		names, i = self.players(yrp, 72)
		assert names == self.names
		self.lp, self.hand, self.draw, flags = struct.unpack_from("<IIIQ", yrp, i)
		assert flags == self.duel_flags
		i += 20

		def cards():
			nonlocal i
			n = struct.unpack_from("<I", yrp, i)[0]
			i += 4 + 4 * n
			return struct.unpack_from(f"<{n}I", yrp, i - 4 * n)
		self.decks = [(cards(), cards(), cards() if self.yrp_flags & 0x400 else ()) for _ in sum(names, [])]
		self.rules = cards()
		self.log = []
		while i < len(yrp):
			if not self.yrp_flags & 0x800:
				n = yrp[i]
				self.log.append(yrp[i + 1:i + 1 + n])
				i += 1 + n
			elif yrp[i] == 1:
				n = struct.unpack_from("<H", yrp, i + 1)[0]
				self.log.append(yrp[i + 3:i + 3 + n])
				i += 3 + n
			else:
				assert yrp[i] == 2
				self.log.append((yrp[i + 1], yrp[i + 2]))
				i += 3
		assert i == len(yrp)

	@staticmethod
	def players(body, i):
		out = []
		for _ in range(2):
			n = struct.unpack_from("<I", body, i)[0]
			out.append([body[i + 4 + 40 * k:i + 44 + 40 * k].decode("utf-16-le").split("\0")[0] for k in range(n)])
			i += 4 + 40 * n
		return out, i

	def repeat(self, second_first=False):
		"""The messages of the core for the same decks, seed and answers."""
		from seats import SeatDuel, lib, C, MultiplayerOptions, Player
		players = sum(map(len, self.names))
		mine = lib.OCG_CreateMultiplayerDuel
		two = lib.OCG_CreateDuel

		def create(out, opts, extra):
			o = opts._obj
			for i in range(4):
				o.seed[i] = self.seed[i]
			team = Player(self.lp, self.hand, self.draw)
			o.team1 = team
			o.team2 = Player(self.lp * (players - 1), self.hand, self.draw) if self.duel_flags & DUEL_BOSS else team
			if players == 2:
				return two(out, opts)
			return mine(out, opts, C.byref(MultiplayerOptions(players, team, team, team)))
		lib.OCG_CreateMultiplayerDuel = create
		try:
			d = SeatDuel(players, flags=self.duel_flags, lp=self.lp)
		finally:
			lib.OCG_CreateMultiplayerDuel = mine
		assert not self.rules
		order = list(zip(d.seats, self.decks))
		if second_first:
			order.reverse()
		for seat, (main, extra, master) in order:
			for c in main:
				d.add(c, seat, "deck")
			for c in extra:
				d.add(c, seat, "extra")
			for c in master:
				d.add(c, seat, 0x40000000, pos=10)
		d.start()
		d.replay(self.log)
		return d


SKIPPED = {HINT, UPDATE_DATA, UPDATE_CARD, START, RETRY}


# surrendered, ran out of time, connection lost, wrong answer
SERVER_REASONS = {0, 3, 4, 5}


def check_replay(replay, errors, second_first=False):
	d = replay.repeat(second_first)
	a = [m for m in replay.messages if m[0] not in SKIPPED]
	b = [bytes((m.type,)) + m.raw for m in d.messages if m.type not in SKIPPED and m.type not in PROMPTS]
	win = next((i for i, m in enumerate(b) if m[0] == WIN), len(b))
	b = b[:win + 1]
	if a and a[-1][0] == WIN and a[-1][2] in SERVER_REASONS and a != b:
		a.pop()  # the server ended the duel; the core only finds out when it goes on
		b = b[:len(a)]
	if a != b:
		i = next((i for i, (x, y) in enumerate(zip(a, b)) if x != y), min(len(a), len(b)))
		errors.append(f"the repeated replay differs at {i} of {len(a)}/{len(b)}: {[x.hex()[:60] for x in a[i:i + 2]]} "
		              f"{[x.hex()[:60] for x in b[i:i + 2]]}")
	return len(a)


# ---------------------------------------------------------------- rooms
class Setup:
	"""What the workers need, set once in each process."""

	def __init__(self, a):
		self.a = a
		os.environ.update(EDOPRO_TOOLS=f"{a.scripts}/.claude/skills/edopro-card-scripting/tools", EDOPRO_CDB=a.babel)
		sys.path[:0] = [f"{a.masqpro}/tests/domain", f"{a.lflists}/tools"]
		import domain_ref as R
		global PROMPTS
		import seats
		PROMPTS = seats.PROMPTS
		self.R, self.seats = R, seats
		self.lst = R.find_domain_list(f"{a.lflists}/Domain.lflist.conf")
		self.cards = R.load_cards(R.babel_cdbs(a.babel))
		out = subprocess.run([sys.executable, "-I", f"{a.lflists}/tools/domain_ref.py", "hash",
		                      f"{a.lflists}/Domain.lflist.conf"], capture_output=True, text=True, check=True).stdout
		self.hash = int(out.split("\t")[2].split()[0], 0)
		cards = [c for c in sorted(self.cards.values(), key=lambda c: c.code) if c.alias == 0
		         and not c.type & (R.TYPE_TOKEN | R.TYPE_SKILL) and c.type & (R.TYPE_MONSTER | R.TYPE_SPELL | R.TYPE_TRAP)
		         and Path(a.scripts, "official", f"c{c.code}.lua").exists()]
		self.monsters = [c for c in cards if c.type & R.TYPE_MONSTER]
		self.spells = [c for c in cards if not c.type & R.TYPE_MONSTER]

	def deck(self, rng):
		R = self.R
		while True:
			dm = rng.choice(self.monsters)
			if R.is_forbidden_dm(self.lst, dm):
				continue
			dom = R.deck_master_domain(self.lst, dm)
			inside = [c for c in self.monsters if c.code != dm.code and R.in_domain(c, dom, self.cards)]
			extra = [c for c in inside if c.type & R.TYPES_EXTRA]
			main = [c for c in inside if not c.type & R.TYPES_EXTRA]
			if len(main) < 35:
				continue
			d = dict(master=dm.code, main=[c.code for c in rng.sample(main, 35) + rng.sample(self.spells, 25)],
			         extra=[c.code for c in rng.sample(extra, min(15, len(extra)))])
			path = f"{self.a.work}/deck{os.getpid()}.ydk"
			Path(path).write_text("\n".join(map(str, ["#main", *d["main"], *d["extra"], "!side", "#master", dm.code])) + "\n")
			if not R.check_deck(R.read_ydk(path, self.cards), self.lst, self.cards)[0]:
				return d

	def info(self, players, lp=8000, limit=0, banlist=None, best=1, allowed=3):
		flags = 0x2E800 | 0x2000000000 | (DUEL_MULTIPLAYER if players > 2 else 0)
		return struct.pack("<I5B3xIBBHII4siiiIiH6H2x", self.hash if banlist is None else banlist, allowed, 0, 5, 0, 0, lp, 5, 1,
		                   limit, flags >> 32, HANDSHAKE, VERSION, players if players > 2 else 1, 0 if players > 2 else 1,
		                   best, flags & 0xFFFFFFFF, 0, 0, 40, 60, 0, 15, 0, 15)

	def table(self, rng, players, watchers=0, **kw):
		"""A room with every player ready, before the start."""
		port = self.a.port
		cs = [Client(port, f"P{i}") for i in range(players + watchers)]
		cs[0].host(self.info(players, **kw))
		pump(cs[:1], lambda: cs[0].got("TYPE"))
		room = struct.unpack("<I", cs[0].got("CREATE")[0])[0]
		for i in range(1, len(cs)):
			cs[i].join(room, players > 2)
			pump(cs[:i + 1], lambda: cs[i].got("TYPE"))
			assert cs[i].got("TYPE")[0][0] & 15 == (i if i < players else 7), "position"
		for c in cs[:players]:
			c.ready(self.deck(rng))
		pump(cs, lambda: len({b[0] >> 4 for b in cs[0].got("CHANGE") if b[0] & 15 == 9}) == players)
		return room, cs


class Game:
	"""One duel, from the start until the replay is there."""

	def __init__(self, setup, rng, cs, players, prompts, plan=None, two_first=None):
		self.setup, self.rng, self.cs, self.players = setup, rng, cs, players
		self.duelists, self.plan, self.prompts, self.max = cs[:players], plan or {}, 0, prompts
		self.policy, self.easy = setup.seats.RandomPolicy(rng.randrange(1 << 30)), setup.seats.Policy()
		self.last, self.planned = {}, bool(plan)
		self.gone, self.out, self.retries, self.events = set(), set(), 0, []
		self.first = {c: len(c.log) for c in cs}
		self.announce_candidates = [89631139]
		self.asked = None
		self.silent = set()

	def messages(self, c):
		return [b for k, b in c.log[self.first.get(c, 0):] if k == S["GAME"]]

	def handle(self, c, kind, body):
		if kind == S["RPS"]:
			c.send(RPS_CHOICE, bytes((1 + self.rng.randrange(3),)))
		elif kind == S["ORDER"]:
			c.send(TURN_CHOICE, b"\1")
		if kind != S["GAME"] or c not in self.duelists:
			return
		if body[0] == START:
			c.seat = body[1] if self.players > 2 else body[1] & 1
		if body[0] == ELIMINATED:
			self.out |= {x for x in self.duelists if x.seat == body[1]}
		if body[0] not in PROMPTS or c in self.gone or c in self.silent:
			return
		self.asked = c
		self.prompts += 1
		for n in [n for n in self.plan if n <= self.prompts]:
			self.plan.pop(n)(self, c)
			if c in self.gone or c in self.silent:
				return
		if self.prompts > self.max:  # enough: everybody else leaves, or the whole team against a boss
			boss = self.players > len(self.duelists)
			for x in self.duelists:
				if (x is not c or boss) and x not in self.gone:
					self.surrender(x)
			return
		m = self.setup.seats.decode(body[0], body[1:])
		again = self.last.get(c) == (body, self.errors(c))
		self.last[c] = body, self.errors(c) + 1
		if again:
			self.retries += 1
		policy = self.easy if again else self.policy
		c.send(RESPONSE, getattr(policy, "on_" + m.name.lower())(self, m))

	@staticmethod
	def errors(c):
		return sum("processing your response" in chat(b) for b in c.got("CHAT"))

	def surrender(self, c):
		self.gone.add(c)
		self.events.append("surrender")
		c.send(SURRENDER)

	def disconnect(self, c):
		self.gone.add(c)
		self.events.append("disconnect")
		c.close()

	def run(self, timeout=60):
		def done():
			return all(c.closed or len(c.log) > self.first.get(c, 0) and any(
				k in (S["DUEL_END"], S["REMATCH_WAIT"]) for k, _ in c.log[self.first.get(c, 0):]) for c in self.cs)
		pump(self.cs, done, timeout, self.handle)
		self.replay = next(b for c in self.cs for k, b in reversed(c.log) if k == S["REPLAY"])
		return self

	def check(self):
		errors = []
		r = Replay(self.replay)
		multi = self.players > 2
		if multi != bool(r.flags & 0x800) or multi != bool(r.yrp_flags & 0x800) or r.version != 1 + multi or r.yrp_version != 1 + multi:
			errors.append(f"replay header {r.flags:x} {r.version} {r.yrp_flags:x} {r.yrp_version}")
		if multi and (len(r.names[0]) != self.players or r.names[1]):
			errors.append(f"names {r.names}")
		public = [(m[0], len(m)) for m in r.messages if m[0] not in PRIVATE and m[0] not in PROMPTS]
		counts = {}
		win = [m for m in r.messages if m[0] == WIN]
		seats = self.setup.seats.SEATS[self.players]
		if multi:
			by_seat = {c.seat: c for c in self.duelists}
			if sorted(by_seat) != list(seats):
				errors.append(f"seats {sorted(by_seat)}")
			else:
				if [by_seat[s].name for s in seats] != r.names[0]:
					errors.append("order of the names")
				for s, (main, extra, master) in zip(seats, r.decks):
					d = by_seat[s].deck
					if sorted(main) != sorted(d["main"]) or sorted(extra) != sorted(d["extra"]) or list(master) != [d["master"]]:
						errors.append(f"deck of {by_seat[s].name}")
		confirms = 0
		for c in self.cs:
			ms = self.messages(c)
			ended = [k for k, _ in c.log[self.first.get(c, 0):] if k == S["DUEL_END"]]
			if c.closed and c not in self.gone and not ended:
				errors.append(f"{c.name} was disconnected")
			if not c.closed or ended:
				if [m for m in ms if m[0] == WIN] != win or len(win) != 1:
					errors.append(f"{c.name}: result")
				viewer = c.seat if c in self.duelists else 0xFF
				counts[c.name] = check_view(c.name, viewer, ms, public, errors)
				if counts[c.name] != len(public) and c in self.first and self.first[c]:
					errors.append(f"{c.name} misses messages")
				if [b for k, b in c.log if k == S["REPLAY"]][-1] != self.replay:
					errors.append(f"{c.name}: replay")
			if multi and not self.planned:
				mine, want = [m[2:] for m in ms if m[0] == CONFIRM_CARDS], expected_confirms(r.messages, seats, viewer)
				confirms += len(want)
				if mine != want:
					errors.append(f"{c.name}: revealed cards {[x.hex() for x in mine]} instead of {[x.hex() for x in want]}")
			if multi:
				st = next((m for m in ms if m[0] == START), None)
				rows = [struct.unpack_from("<BBIHH", st, 3 + 10 * i) for i in range(st[2])] if st else []
				if [x[0] for x in rows] != list(seats) or st[1] != (c.seat if c in self.duelists else 0xF0):
					errors.append(f"{c.name}: start {st and st.hex()}")
				elif any(self.duelists[x[1]].seat != x[0] or x[3] != 60 for x in rows):
					errors.append(f"{c.name}: seats in the start {rows}")
		saved = [p for p in Path(self.setup.a.work, "replays").glob("*.yrpX") if p.stat().st_size == len(self.replay)]
		if not any(p.read_bytes() == self.replay for p in saved):
			errors.append("the replay was not saved")
		# With 2 players the server adds the cards of its first team first, whoever has the first turn;
		# the readers of a replay do not, so cards handled at the same time can come in another order there.
		n = check_replay(r, errors, not multi and self.duelists[0].seat == 1)
		turns = sum(m[0] == 40 for m in r.messages)
		return errors, dict(seats=[c.seat for c in self.duelists], messages=n, turns=turns, confirms=confirms, prompts=self.prompts, retries=self.retries, events=self.events,
		                    eliminated=sum(m[0] == ELIMINATED for m in r.messages), win=win[0][1:].hex() if win else None)


SETUP = None


def init(a):
	global SETUP
	SETUP = Setup(a)


def need(errors, ok, text):
	if not ok:
		errors.append(text)


def play(rng, players, a, watchers=1, plan=None, prompts=None, **kw):
	_, cs = SETUP.table(rng, players, watchers, **kw)
	g = Game(SETUP, rng, cs, players, prompts or a.prompts, plan)
	cs[0].send(TRY_START)
	return g.run()


def finish(g, errors=None, info=None):
	e, i = g.check()
	for c in g.cs:
		if not c.closed:
			c.close()
	return (errors or []) + e, {**i, **(info or {})}


# Each scenario returns (errors, information).
def random_4(rng, a):
	return finish(play(rng, 4, a, 1, lp=rng.choice((2000, 4000, 8000))))


def random_3(rng, a):
	return finish(play(rng, 3, a, 1, lp=rng.choice((2000, 4000, 8000))))


def leave(rng, a, how):
	players = rng.choice((3, 4))
	plan = {}
	for i in range(rng.randint(1, players - 1)):
		def act(g, asked, own=rng.random() < .5):
			left = [c for c in g.duelists if c not in g.gone and c not in g.out]
			who = asked if own else rng.choice(left)
			(g.surrender if how == "surrender" else g.disconnect)(who)
		plan[rng.randint(1, 120) + i / 10] = act
	g = play(rng, players, a, 1, plan=plan)
	return finish(g, info=dict(players=players))


def surrender(rng, a):
	return leave(rng, a, "surrender")


def disconnect(rng, a):
	return leave(rng, a, "disconnect")


def timeout(rng, a):
	"""One player stops answering: only that one is out."""
	who = []

	def act(g, asked):
		who.append(asked)
		g.silent.add(asked)
	g = play(rng, 3, a, 0, plan={rng.randint(2, 30): act}, limit=1, prompts=80)
	errors = []
	r = Replay(g.replay)
	need(errors, (who[0].seat, 3) in r.log, f"time-out is not in the replay {[x for x in r.log if isinstance(x, tuple)]}")
	need(errors, any("ran out of time" in chat(b) for b in g.cs[0].got("CHAT")), "no message about the time-out")
	need(errors, g.prompts > 40 or g.retries, f"the others did not go on ({g.prompts})")
	return finish(g, errors)


def invalid(rng, a):
	"""Two invalid answers in a row: only that player is out."""
	bad = []

	def act(g, asked):
		bad.append(asked)
		g.silent.add(asked)
		asked.send(RESPONSE, b"\xee" * 64)
		asked.send(RESPONSE, b"\xee" * 64)
		g.again = lambda: asked.send(RESPONSE, b"\xee" * 64)
	g = None

	class Bad(Game):
		def handle(self, c, kind, body):
			if c in self.silent and kind == S["GAME"] and body[0] in PROMPTS:
				c.send(RESPONSE, b"\xee" * 64)
			super().handle(c, kind, body)
	_, cs = SETUP.table(rng, 4, 0)
	g = Bad(SETUP, rng, cs, 4, 80, {rng.randint(2, 30): act})
	cs[0].send(TRY_START)
	g.run()
	errors = []
	r = Replay(g.replay)
	left = [x for x in r.log if isinstance(x, tuple)]
	need(errors, left and left[0][0] == bad[0].seat, f"who left: {left}")
	need(errors, not any(m[0] == RETRY for c in g.cs for m in g.messages(c)), "the clients would stop at the RETRY message")
	need(errors, not any(m[0] == RETRY for m in r.messages), "the replay would stop at the RETRY message")
	need(errors, any("invalid response" in chat(b) for b in g.cs[1].got("CHAT")), "no message about the invalid answer")
	need(errors, g.prompts > 40 or g.retries, f"the others did not go on ({g.prompts})")
	return finish(g, errors)


def late_spectator(rng, a):
	"""Someone who comes in the middle sees the public part of the whole duel; so do eliminated players."""
	def act(g, asked):
		c = Client(a.port, "Late")
		c.join(g.room)
		g.cs.append(c)
		g.surrender(rng.choice([x for x in g.duelists if x is not asked]))
	room, cs = SETUP.table(rng, 4, 0)
	g = Game(SETUP, rng, cs, 4, 100, {40: act})
	g.room = room
	cs[0].send(TRY_START)
	g.run()
	errors = []
	late = g.cs[-1]
	g.first[late] = 1
	need(errors, len(late.got("ENTER")) == 4, f"names {len(late.got('ENTER'))}")
	need(errors, len(late.got("CATCHUP")) == 2, "catching up")
	return finish(g, errors)


def rematch(rng, a):
	"""Everybody accepts: new seats are drawn."""
	errors, orders = [], []
	_, cs = SETUP.table(rng, 4, 1)
	cs[0].send(TRY_START)
	for i in range(4):
		g = Game(SETUP, rng, cs, 4, 12).run()
		e, info = g.check()
		errors += e
		orders.append([c.seat for c in cs[:4]])
		pump(cs, lambda: all(c.log[-1][0] in (S["REMATCH"], S["REMATCH_WAIT"]) for c in cs))
		if i == 3:
			break
		for c in cs[:4]:
			c.send(REMATCH, b"\1")
	need(errors, len({tuple(o) for o in orders}) > 1, f"always the same seats {orders}")
	cs[1].send(REMATCH, b"\0")
	pump(cs, lambda: all(c.got("DUEL_END") for c in cs))
	for c in cs:
		c.close()
	return errors, dict(orders=orders)


def after_disconnect(rng, a):
	"""With a player gone there is no rematch."""
	g = play(rng, 3, a, 0, plan={5: lambda g, c: g.disconnect(c)}, prompts=30)
	errors = []
	need(errors, all(c.got("DUEL_END") and not c.got("REMATCH") for c in g.cs if not c.closed), "rematch offered")
	return finish(g, errors)


def lobby(rng, a):
	"""Rooms: positions, kick, spectators, old clients, bad decks, start."""
	errors = []
	room, cs = SETUP.table(rng, 4, 0)
	h, b, c, d = cs
	info = h.got("JOIN")[0]
	need(errors, struct.unpack_from("<iii", info, 32) == (4, 0, 1), "players in the room")
	need(errors, struct.unpack_from("<I", info, 20)[0] & 0x60 == 0x60, "flags in the room")
	old = Client(a.port, "Old")
	old.join(room, knows=False)
	pump([old], lambda: old.got("ERROR"))
	need(errors, any("Update MASQPro" in chat(x) for x in old.got("CHAT")), "text for an old client")
	need(errors, not old.got("JOIN"), "old client got in")
	fifth = Client(a.port, "Fifth")
	fifth.join(room)
	pump([fifth], lambda: fifth.got("TYPE"))
	need(errors, fifth.got("TYPE")[-1][0] == 7, "the fifth one watches")
	d.send(TO_OBSERVER)
	pump(cs, lambda: d.got("TYPE")[-1][0] == 7)
	h.send(TRY_START)
	quiet(cs)
	need(errors, not h.got("DUEL_START"), "started with 3 of 4")
	b.send(TO_DUELIST)  # moves to the free position
	pump(cs, lambda: b.got("TYPE")[-1][0] == 3)
	fifth.send(TO_DUELIST)
	pump(cs + [fifth], lambda: fifth.got("TYPE")[-1][0] == 1)
	h.send(TRY_KICK, b"\3")
	pump(cs, lambda: b.closed and h.got("CHANGE")[-1][0] == 0x3B)
	h.send(TRY_KICK, b"\7")  # nobody there
	d.send(TO_DUELIST)
	pump([h, c, d, fifth], lambda: d.got("TYPE")[-1][0] == 3)
	deck = SETUP.deck(rng)
	d.ready(dict(deck, main=deck["main"][:-1]))
	pump([d], lambda: d.got("ERROR"))
	d.ready(deck)
	fifth.ready(SETUP.deck(rng))
	cs = [h, fifth, c, d]
	need(errors, not h.got("DUEL_START"), "started too early")
	pump(cs, lambda: {x[0] for x in h.got("CHANGE")[-2:]} == {0x19, 0x39})
	g = Game(SETUP, rng, cs, 4, 20)
	h.send(TRY_START)
	return finish(g.run(), errors)


def other_rooms(rng, a):
	"""The flag without a Domain list is a normal room, old clients can play it; 5 players become 4."""
	errors = []
	c = Client(a.port, "Host")
	c.host(SETUP.info(4, banlist=0))
	pump([c], lambda: c.got("TYPE"))
	info = c.got("JOIN")[0]
	need(errors, struct.unpack_from("<ii", info, 32) == (1, 1) and not struct.unpack_from("<I", info, 20)[0] & 0x60, "no list")
	old = Client(a.port, "Old")
	old.join(struct.unpack("<I", c.got("CREATE")[0])[0], knows=False)
	pump([old], lambda: old.got("TYPE"))
	five = Client(a.port, "Host5")
	five.host(SETUP.info(5))
	pump([five], lambda: five.got("TYPE"))
	need(errors, struct.unpack_from("<ii", five.got("JOIN")[0], 32) == (4, 0), "5 players")
	for x in (c, old, five):
		x.close()
	return errors, {}


def two(rng, a):
	"""Two-player Domain, as before."""
	return finish(play(rng, 2, a, 1, lp=rng.choice((2000, 8000))))


def two_leave(rng, a):
	def act(g, asked):
		who = rng.choice(g.duelists)
		rng.choice((g.surrender, g.disconnect))(who)
	return finish(play(rng, 2, a, 1, plan={rng.randint(1, 60): act}))


SCENARIOS = dict(lobby=(lobby, 1), other_rooms=(other_rooms, 1), rematch=(rematch, 1), after_disconnect=(after_disconnect, 1),
                 timeout=(timeout, 2), invalid=(invalid, 3), late_spectator=(late_spectator, 3), random_4=(random_4, 0),
                 random_3=(random_3, 0), surrender=(surrender, 0), disconnect=(disconnect, 0), two=(two, 0), two_leave=(two_leave, 0))


def one(job):
	name, seed = job
	try:
		errors, info = SCENARIOS[name][0](random.Random(seed), SETUP.a)
	except Exception as e:  # noqa: BLE001
		errors, info = [f"{type(e).__name__}: {e} {traceback.format_exc()[-500:] if not isinstance(e, AssertionError) else ''}"], {}
	return name, seed, errors, info


# ---------------------------------------------------------------- server
def repo(path, files):
	if path.exists():
		return
	path.mkdir(parents=True)
	for f in files:
		shutil.copy(f, path)
	git = ["git", "-C", str(path), "-c", "user.name=test", "-c", "user.email=test@localhost"]
	for cmd in (["init", "-q"], ["add", "."], ["commit", "-qm", "test"]):
		subprocess.run(git + cmd, check=True)


def start_server(a):
	if listening(a.port):
		sys.exit(f"port {a.port} is in use")
	work = Path(a.work)
	scripts, masq = Path(a.scripts), Path(a.masqpro)
	remotes = work / "remotes"
	repo(remotes / "scripts", [*scripts.glob("*.lua"), *(scripts / "official").glob("*.lua")])
	repo(remotes / "databases", Path(a.babel).glob("*.cdb"))
	repo(remotes / "banlists", Path(a.lflists).glob("*.lflist.conf"))
	shutil.rmtree(remotes / "bin", ignore_errors=True)
	repo(remotes / "bin", [a.core, *(() if a.no_seats else (masq / "ocgcore/seats.lua", masq / "ocgcore/seat_rules.lua"))])
	shutil.rmtree(work / "sync/bin", ignore_errors=True)
	shutil.rmtree(work / "replays", ignore_errors=True)
	for d in ("sync", "tmp"):
		(work / d).mkdir(exist_ok=True)
	cfg = json.loads((Path(__file__).resolve().parents[2] / "etc/config.json").read_text())
	cfg.update(lobbyMaxConnections=500, roomHostingPort=a.port, lobbyListingPort=a.port + 1)
	for i, r in enumerate(cfg["repos"]):
		r.update(remote=str(remotes / r["name"]), webhookPort=a.port + 2 + i)
	cfg["coreProvider"]["coreType"] = a.core_type
	(work / "config.json").write_text(json.dumps(cfg))
	for exe in ("multirole", "hornet"):
		(work / exe).unlink(missing_ok=True)
		shutil.copy(Path(a.build) / exe, work / exe)
	log = open(work / "server.log", "w")
	p = subprocess.Popen(["./multirole"], cwd=work, stdout=log, stderr=log)
	for _ in range(600):
		time.sleep(.1)
		if p.poll() is not None:
			sys.exit("the server stopped: " + (work / "server.log").read_text()[-1500:])
		if "Initialization finished" in (work / "server.log").read_text() or listening(a.port):
			return p
	sys.exit("the server does not answer")


def listening(port):
	try:
		socket.create_connection(("127.0.0.1", port), 1).close()
		return True
	except OSError:
		return False


def main():
	ap = argparse.ArgumentParser()
	for x in ("build", "masqpro", "lflists", "babel", "scripts"):
		ap.add_argument(x, type=os.path.abspath)
	ap.add_argument("--work", default="/tmp/multirole-test")
	ap.add_argument("--core", default=os.path.join(os.environ.get("EDOPRO_CACHE", ""), "libocgcore.so"))
	ap.add_argument("--duels", type=int, default=10)
	ap.add_argument("--prompts", type=int, default=300)
	ap.add_argument("--seed", type=int, default=1)
	ap.add_argument("--only", action="append")
	ap.add_argument("--core-type", default="hornet", choices=("hornet", "shared"))
	ap.add_argument("--port", type=int, default=17911)
	ap.add_argument("--jobs", type=int, default=os.cpu_count())
	ap.add_argument("--no-seats", action="store_true", help="a server without seats.lua: hosting must be refused")
	ap.add_argument("--running", action="store_true", help="use a server that is already running")
	a = ap.parse_args()
	signal.signal(signal.SIGTERM, lambda *_: sys.exit(1))
	if a.running and not listening(a.port):
		sys.exit(f"no server on port {a.port}")
	p = None if a.running else start_server(a)
	# Connections that say nothing must not keep the server from ending.
	idle = [socket.create_connection(("127.0.0.1", port)) for port in (a.port, a.port + 1)] if p else []
	bad = 0
	try:
		if a.no_seats:
			init(a)
			c = Client(a.port, "Host")
			c.host(SETUP.info(4))
			pump([c], lambda: c.got("ERROR"))
			ok = any("does not support" in chat(b) for b in c.got("CHAT")) and not c.got("CREATE")
			print("ok" if ok else "FAIL", "no seats.lua")
			return not ok
		jobs = [(n, a.seed + i) for n, (_, k) in SCENARIOS.items() if not a.only or n in a.only for i in range(k or a.duels)]
		with ProcessPoolExecutor(a.jobs, initializer=init, initargs=(a,)) as pool:
			for name, seed, errors, info in pool.map(one, jobs):
				bad += bool(errors)
				print("FAIL" if errors else "ok  ", name, seed, json.dumps(info), flush=True)
				for e in errors[:6]:
					print("     ", e[:900])
		if p.poll() is not None if p else not listening(a.port):
			bad += 1
			print("FAIL the server stopped", p.returncode if p else "")
		print(f"{len(jobs)} runs, {bad} with problems")
	finally:
		if p:
			p.terminate()
		try:
			if p:
				p.wait(40)  # An idle connection has 30 seconds.
		except subprocess.TimeoutExpired:
			print("FAIL the server does not stop")
			p.kill()
			bad += 1
		for sock in idle:
			sock.close()
	return 1 if bad else 0


if __name__ == "__main__":
	sys.exit(main())
