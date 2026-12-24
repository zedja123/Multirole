#!/usr/bin/env python3
"""Bots in the rooms of players (docs/bots.md): who can bring one, where, and how it enters.

  bot_test.py <multirole build dir> <libocgcore.so> <CardScripts dir>
"""
import sys
import tempfile
from pathlib import Path

import match_test as mt
import sign_in_test as si

KICK = 0x24
NAME = "Bot (bot)"
FINE = dict(main=mt.MAIN, side=[])
# Of the list "2026.11 Match test".
LIST = 0x7dfcee6a ^ ((mt.BANNED << 18 | mt.BANNED >> 14) ^ (mt.BANNED << 27 | mt.BANNED >> 5)) & 0xFFFFFFFF
SPARES = [mt.MAIN[0], *mt.VANILLA[14:20]]  # The first one can't help: the deck has three of it.


def ask(room, what, host="ana", key=None, **body):
	return mt.api("POST", f"/v1/rooms/{room}/{what}", dict(host=host, spares=SPARES, **body), **({"key": key} if key else {}))


def invite(room, **kw):
	ticket = mt.secrets.token_hex(9)
	status, r = ask(room, "bot", name=NAME, ticket=ticket, **kw)
	return ticket if status == 200 else (status, r["error"])


def enter(room, ticket):
	b = si.Player(room, password=ticket, name="typed")
	b.wait("TYPE")
	return b


def info(**changes):
	"""A host whose room differs from the usual one in some values of the message (see sign_in_test.py)."""
	real = si.struct.pack
	def pack(fmt, *v):
		if fmt.startswith("<I5B3x"):
			v = list(v)
			for i, x in changes.items():
				v[int(i[1:])] = x
		return real(fmt, *v)
	si.struct.pack = pack
	try:
		return si.host(si.sign("ana"))
	finally:
		si.struct.pack = real


def main():
	build, core, scripts = sys.argv[1:]
	work = Path(tempfile.mkdtemp(prefix="bot_test."))
	server = mt.SERVER = mt.Server(build, work, mt.make_repos(work, core, scripts), requireSignIn=True)
	try:
		a, room = si.host(si.sign("ana"), password="secret")
		assert ask(room, "decks", decks=[FINE], key="wrong")[0] == 401
		assert ask(room, "decks", decks=[FINE], host="bia") == ask(room + 1, "decks", decks=[FINE]) == (404, dict(error="not_host"))
		assert invite(room, host="bia") == invite(room, host="") == (404, "not_host")
		assert mt.api("POST", "/v1/rooms/x/bot", dict(host="ana"))[0] == 404
		assert mt.api("GET", f"/v1/rooms/{room}/bot")[0] == 405
		assert ask(room, "nothing")[0] == 404
		assert ask(room, "bot", name="x" * 20, ticket="t" * 18)[0] == ask(room, "bot", name=NAME, ticket="short")[0] == 400
		print("ok     only the host is heard")

		M, C, X = mt.MAIN, mt.CUSTOM, mt.VANILLA[14:]
		decks = [FINE, dict(main=M[:39], side=[]), dict(main=M[1:] + [C], side=[]), dict(main=M[2:] + [1, C], side=[1]), dict(main=M, side=[C, X[0]]),
		         dict(main=M[8:] + [C] * 8, side=[]), dict(main=M[4:] + [mt.DRAW, mt.HANG, C, 1], side=[])]
		fitted = lambda room: [d and (sorted(d["main"]), d["side"]) for d in ask(room, "decks", decks=decks)[1]["decks"]]
		assert fitted(room) == [(sorted(M), []), None, (sorted(M), []), (sorted(M[2:] + M[:1] + X[:1]), []), (sorted(M), X[:1]), None,
		                        (sorted(M[4:] + M[:1] + X[:3]), [])], fitted(room)
		customs, custom = info(_1=7)
		assert [fitted(custom)[i] for i in (1, 2, 4)] == [None, (sorted(M[1:] + [C]), []), (sorted(M), [C, X[0]])]
		print("ok     decks are changed to fit the room")

		old, ticket = invite(room), invite(room)
		assert si.Player(room, password=old).refusal() == [si.SIGN_IN], "a new invitation replaces the old one"
		b = enter(room, ticket)
		assert a.settle().names() == {0: "ana", 1: NAME}
		assert si.Player(room, password=ticket).refusal() == [si.SIGN_IN], "a ticket is good once"
		assert invite(room) == (409, "room_full")
		print("ok     the bot enters a closed room with its ticket")

		a.send(KICK, b"\1")
		assert b.closed()
		b = enter(room, invite(room))
		print("ok     a removed bot can be brought again")
		b.leave()
		a.settle()

		late = invite(room)
		c = si.Player(room, si.sign("bia"), password="secret")
		c.wait("TYPE")
		assert si.Player(room, password=late).closed(), "somebody took the seat"
		c.leave()
		a.settle()
		print("ok     a bot does not watch")

		b = enter(room, invite(room))
		for p in (a, b):
			p.deck(side=[])
			p.send(mt.READY)
		a.settle()
		a.send(0x25)
		for p in (a, b):
			p.wait("DUEL_START")
			p.wait("ASK_RPS")
		assert invite(room) == (409, "room_full")
		a.send(mt.RPS, b"\2")
		b.send(mt.RPS, b"\1")
		a.wait("ASK_TURN")
		a.send(mt.TURN, b"\1")
		for p in (a, b):
			p.wait("GAME", accept=lambda m: m[1] == 4)
		b.send(mt.SURRENDER)
		a.wait("DUEL_END", "SIDE", "GAME")
		print("ok     a duel against the bot")

		boss_deck = dict(main=[C] * 41, side=[])
		for change in (dict(_0=0), dict(_1=7), dict(_6=4000), dict(_7=6), dict(_16=0x2F800)):
			usual, usual_room = info(**dict(_0=LIST) | change)
			assert ask(usual_room, "decks", decks=[boss_deck | dict(boss=True), FINE])[1]["decks"] == [None, FINE], change
			assert invite(usual_room, boss=True) == (409, "no_bots_here"), change
			usual.leave()
		a, room = info(_0=LIST)
		assert ask(room, "decks", decks=[boss_deck, boss_deck | dict(boss=True)])[1]["decks"] == [None, boss_deck]
		b = enter(room, invite(room, boss=True))
		b.deck(main=boss_deck["main"], side=[])
		b.send(mt.READY)
		a.deck(side=[])
		a.send(mt.READY)
		a.settle()
		a.send(0x25)
		start = [p.wait("GAME", accept=lambda m: m[1] == 4) for p in (a, b)]
		assert [m[2] & 0xF for m in start] == [0, 1], "the player goes first"
		assert not any(m[0] in (mt.S["ASK_RPS"], mt.S["ASK_TURN"]) for p in (a, b) for m in p.log)
		b.leave()
		print("ok     a boss plays its own deck in rooms with its rules, and the player goes first")

		tags, tag = info(_13=2, _14=2)
		speeds, speed = info(_16=0x400000)
		assert invite(tag) == (409, "no_bots_here")
		assert ask(tag, "decks", decks=[FINE])[0] == ask(speed, "decks", decks=[FINE])[0] == 409
		print("ok     only one against one")
	finally:
		server.process.kill()  # It would wait for the players of the duel, who are still connected.
		server.process.wait()


if __name__ == "__main__":
	main()
