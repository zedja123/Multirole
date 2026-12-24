#!/usr/bin/env python3
"""What a boss is told about its opponents (bots/one_opponent.py), in random duels of the core.

  one_opponent_test.py <MASQPro dir> [--duels 40] [--seed 1]

A reader that only knows duels of one against one, and that keeps the state like decklight does, gets the translated
messages. Whenever the boss can act, its opponent must be the player that the translator looks at, card by card, and
the answers to the translated questions must be good for the core.
Settings as in MASQPro's tests/boss.
"""
import argparse
import collections
import os
import random
import struct
import sys
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parents[2] / "bots"))
from one_opponent import (BOSS, DAMAGE, DECK, DRAW, EMPTY, EXTRA, GRAVE, HAND, LISTS, LPUPDATE, MOVE, MZONE, NEW_TURN, OVERLAY, PAY_LPCOST,
                          POS_CHANGE, RECOVER, REMOVE_CARDS, SELECT_OPPONENT, SHUFFLE_HAND, START, SWAP, SWAP_GRAVE_DECK, SZONE, Table,
                          UPDATE_CARD, UPDATE_DATA, ZONES, fields, record, split, u32)

IDLE, BATTLE, CHAIN = 11, 10, 16


def code(rec):
	return next((u32.unpack_from(rec, i)[0] for i, flag in fields(rec) if flag == 1), None)


class Reader:
	"""Seats 0 and 1 only. Anything else is an error."""

	def __init__(self):
		self.lp, self.deck, self.cards, self.turn = [0, 0], [0, 0], {}, None

	def take(self, con, loc, seq):
		if con > 1:
			raise AssertionError(f"player {con}")
		if loc & OVERLAY:
			return EMPTY
		if loc == DECK:
			self.deck[con] = max(self.deck[con] - 1, 0)
		cards = self.cards.get((con, loc))
		if cards is None or seq >= len(cards):
			return EMPTY
		if loc in ZONES:
			rec, cards[seq] = cards[seq], EMPTY
			return rec
		return cards.pop(seq)

	def put(self, con, loc, seq, rec):
		if loc == DECK:
			self.deck[con] += 1
		elif loc in ZONES:
			self.cards[con, loc][seq] = rec
		elif loc in LISTS:
			self.cards[con, loc].insert(seq, rec)

	def read(self, raw):
		t = raw[0]
		if t == START:
			assert raw[1] == BOSS and len(raw) == 18
			v = struct.unpack_from("<IIHHHH", raw, 2)
			self.lp, self.deck = list(v[:2]), [v[2], v[4]]
			for p in (0, 1):
				self.cards |= {(p, loc): [] for loc in LISTS} | {(p, loc): [EMPTY] * n for loc, n in ZONES.items()}
				self.cards[p, EXTRA] = [record(0, 0xA)] * v[3 + 2 * p]
		elif t == NEW_TURN:
			self.turn = raw[1]
		elif t == MOVE:
			assert len(raw) == 29
			(fc, fl, fs, _), (tc, tl, ts, tp) = struct.unpack_from("<BBII", raw, 5), struct.unpack_from("<BBII", raw, 15)
			self.take(fc, fl, fs)
			assert tc < 2
			self.put(tc, tl, ts, record(u32.unpack_from(raw, 1)[0], tp))
		elif t == SWAP:
			a, b = (struct.unpack_from("<BBI", raw, i) for i in (5, 19))
			x, y = self.take(*a), self.take(*b)
			self.put(*a, y), self.put(*b, x)
		elif t == REMOVE_CARDS:
			for i in range(u32.unpack_from(raw, 1)[0]):
				self.take(*struct.unpack_from("<BBI", raw, 5 + 10 * i))
		elif t == DRAW:
			self.deck[raw[1]] -= u32.unpack_from(raw, 2)[0]
			self.cards[raw[1], HAND] += [record(*struct.unpack_from("<II", raw, i)) for i in range(6, len(raw), 8)]
		elif t in (DAMAGE, PAY_LPCOST, RECOVER, LPUPDATE):
			n = u32.unpack_from(raw, 2)[0]
			self.lp[raw[1]] = max(0, n if t == LPUPDATE else self.lp[raw[1]] + (n if t == RECOVER else -n))
		elif t == UPDATE_DATA:
			cards = split(raw[3:])
			self.cards[raw[1], raw[2]] = cards if raw[2] in ZONES else [c for c in cards if c != EMPTY]
		elif t == UPDATE_CARD:
			cards = self.cards[raw[1], raw[2]]
			if raw[3] < len(cards):
				cards[raw[3]] = raw[4:]
		elif t == SWAP_GRAVE_DECK:
			self.deck[raw[1]], self.cards[raw[1], GRAVE] = len(self.cards[raw[1], GRAVE]), []
		elif t == POS_CHANGE:
			assert raw[5] < 2


def duel(seed, masqpro):
	sys.path[:0] = [f"{masqpro}/tests/boss", f"{masqpro}/tests/domain"]
	import team_test as team
	from seats import LOC, PROMPTS, RandomPolicy, decode
	players = 2 + seed % 3
	names = {v: k for k, v in LOC.items()}
	boss = team.boss
	d = team.with_skill(players, seed, 4000, decks=lambda r: (r.sample(boss.ALL_MAIN, 40), r.sample(boss.ALL_EXTRA, 15)))
	table, reader, policy = Table(), Reader(), RandomPolicy(seed)
	count = collections.Counter()

	def cards(seat, loc):
		got = split(d.cards_raw(seat, names[loc]))
		return got if loc in ZONES else [c for c in got if c != EMPTY]

	def tell(raw):
		out, answer = table.read(raw)
		for m in out:
			reader.read(m)
		return out, answer

	def refresh(*locs):
		for seat in d.seats:
			for loc in locs:
				body = b"".join(cards(seat, loc))
				tell(bytes([UPDATE_DATA, seat, loc]) + u32.pack(len(body)) + body)

	def compare(kind):
		view, wrong = table.view, []
		lp = d.lp()
		if reader.lp != [lp[view], lp[BOSS]]:
			wrong.append(f"LP {reader.lp} {lp}")
		for p, seat in ((0, view), (1, BOSS)):
			if reader.deck[p] != len(cards(seat, DECK)):
				wrong.append(f"Deck of {seat}: {reader.deck[p]} {len(cards(seat, DECK))}")
			for loc in (*LISTS, *ZONES):
				mine, real = reader.cards[p, loc], cards(seat, loc)
				if loc == EXTRA:  # Nobody tells the Extra Deck of another player, only its face-up cards.
					mine, real = [len(mine)], [len(real)]
				else:
					mine, real = ([code(c) for c in x] for x in (mine, real))
				if mine != real:
					wrong.append(f"{names[loc]} of {seat}: {mine} {real}")
		if wrong:
			raise AssertionError(f"{kind} in turn {count['turns']}, looks at {view}: {wrong[:4]}")
		count["compared"] += 1

	d.start()
	ex = [len(cards(s, EXTRA)) for s in d.seats]
	lps = d.lp()
	tell(bytes([START, BOSS, len(d.seats)]) + b"".join(struct.pack("<BBIHH", s, i, lps[s], len(cards(s, DECK)), n) for i, (s, n) in enumerate(zip(d.seats, ex))))
	done, last = 0, None
	while count["prompts"] < 700:
		m = d.step()
		question = None
		for x in d.messages[done:]:
			raw = bytes([x.type]) + x.raw
			if x.type in PROMPTS and x.type != SELECT_OPPONENT:
				if x.type in (IDLE, BATTLE):
					refresh(HAND, MZONE, SZONE)
				elif x.type == CHAIN:
					refresh(MZONE, SZONE)
				if x.player != BOSS:
					continue
			elif x.type == NEW_TURN:
				count["turns"] += 1
				refresh(MZONE, SZONE)
			elif x.type == SELECT_OPPONENT and x.player != BOSS:
				continue
			question = tell(raw)
			if x.type == MOVE:
				_, tl, ts = struct.unpack_from("<BBI", raw, 15)
				if tl and not tl & (OVERLAY | DECK) and raw[5:7] != raw[15:17]:
					now = cards(raw[15], tl)
					# (The server can tell a card that came there later. Then a wrong one stays, also in duels of one against one.)
					if ts < len(now) and code(now[ts]) == u32.unpack_from(raw, 1)[0]:
						tell(bytes([UPDATE_CARD, raw[15], tl, ts]) + now[ts])
			elif x.type in (DRAW, SHUFFLE_HAND):
				refresh(HAND)
			elif x.type == SWAP_GRAVE_DECK:
				refresh(GRAVE)
			elif x.type == SWAP:
				for i in (5, 19):
					con, loc, seq = struct.unpack_from("<BBI", raw, i)
					tell(bytes([UPDATE_CARD, con, loc, seq]) + cards(con, loc)[seq])
		done = len(d.messages)
		if m is None:
			break
		count["prompts"] += 1
		if m.player != BOSS:
			d.respond(policy.respond(d, m))
			continue
		if d.retries > count["retries"]:
			if m.name not in ("ANNOUNCE_CARD", "SELECT_SUM", "SELECT_TRIBUTE", "SELECT_UNSELECT_CARD"):  # (chance does not always find a good answer)
				raise AssertionError(f"refused: {m.name} {m.raw.hex()} {last}")
			count["retries"] = d.retries
			d.respond(policy.respond(d, m))
			continue
		out, answer = question
		if answer is None:
			assert out, m.name
			if m.type in (IDLE, BATTLE):
				compare(m.name)
			q = decode(out[-1][0], out[-1][1:])
			assert q.type == m.type and q.player == BOSS
			q.data["opponent"] = 0
			import seats
			seats._opponent[BOSS] = 0
			mine = policy.respond(d, q)
			answer = table.answer(mine)
			count["questions"] += 1
		last = out and out[-1].hex(), answer.hex()
		d.respond(answer)
	count["duels"] += 1
	return count


def one(args):
	try:
		return args[0], duel(*args), None
	except Exception as e:  # noqa: BLE001
		import traceback
		return args[0], collections.Counter(), str(e) if isinstance(e, AssertionError) and str(e) else traceback.format_exc()[-900:]


def main():
	p = argparse.ArgumentParser()
	p.add_argument("masqpro", type=Path)
	p.add_argument("--duels", type=int, default=40)
	p.add_argument("--seed", type=int, default=1)
	a = p.parse_args()
	total, bad = collections.Counter(), 0
	with ProcessPoolExecutor(os.cpu_count()) as pool:
		for seed, count, error in pool.map(one, [(s, str(a.masqpro.resolve())) for s in range(a.seed, a.seed + a.duels)]):
			total += count
			if error:
				bad += 1
				print("FAILED", seed, error[:900], flush=True)
	print(dict(total), f"{bad} failed")
	return bool(bad)


if __name__ == "__main__":
	sys.exit(main())
