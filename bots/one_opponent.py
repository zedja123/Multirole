"""Lets a bot that only knows duels of one against one play the boss against 2 to 4 players.

It stands between the bot and the server. The boss is seat 1, as in any duel, and the players are seats 0, 6, 7 and 8. The
bot sees one of them, as seat 0: the player whose turn it is, and in its own turn the one with the fewest LP. When that
changes, it is told what the hand, field, GY, banished cards and decks of its opponent are now.

`Table` translates the messages of the core, `serve` the connection. In rooms of one against one nothing is changed.
Messages: docs/multiplayer.md of Multirole.
"""
import select
import socket
import struct

BOSS = 1
TEAM_ROOM = 0x80  # DUEL_BOSS, in the high half of the flags of the room.
TABLE_ROOM = 0x40  # DUEL_MULTIPLAYER, likewise.
KNOWS_TABLES = struct.pack("<I", 0x54414553)
JOIN_GAME, RESPONSE = 0x12, 1  # client to server
GAME, JOINED, TIME_LIMIT = 1, 0x12, 0x18  # server to client

HAND, DECK, MZONE, SZONE, GRAVE, REMOVED, EXTRA, OVERLAY = 2, 1, 4, 8, 0x10, 0x20, 0x40, 0x80
LISTS, ZONES = (HAND, GRAVE, REMOVED, EXTRA), {MZONE: 7, SZONE: 8}
QUERY_CODE, QUERY_POSITION, QUERY_OWNER, QUERY_END = 1, 2, 0x40000, 0x80000000
(HINT, START, UPDATE_DATA, UPDATE_CARD, SELECT_CARD, SELECT_TRIBUTE, SELECT_UNSELECT_CARD, SHUFFLE_HAND, SWAP_GRAVE_DECK, NEW_TURN,
 MOVE, POS_CHANGE, SWAP, CHAINING, DRAW, DAMAGE, RECOVER, LPUPDATE, PAY_LPCOST, REMOVE_CARDS, SELECT_OPPONENT, ELIMINATED) = (
	2, 4, 6, 7, 15, 20, 26, 33, 35, 40, 50, 53, 55, 70, 90, 91, 92, 94, 100, 190, 212, 213)
SELECT_PLACE, SELECT_DISFIELD, SELECT_COUNTER, SORT_CHAIN, SORT_CARD = 18, 24, 22, 21, 25
HINT_SELECTMSG = 3
# No player or card in them, or only in a way that needs no change.
PLAIN = {3, 5, 41, 61, 63, 65, 71, 72, 73, 74, 75, 76, 113, 114, 37, 13, 14, 19, 132, 140, 141, 142, 143}
ABOUT_A_PLAYER = {SHUFFLE_HAND, 32, 39, SWAP_GRAVE_DECK, DRAW, DAMAGE, RECOVER, LPUPDATE, PAY_LPCOST}
ABOUT_A_CARD = {54, 60, 62, 64}  # [code][place]: Set and the Summons
# MASQPro's core has messages of its own for the Summons of a kind, in place of 62 and 63 (see decklight.patch). Some lack the place.
SUMMONS_OF_A_KIND, SUMMONED_OF_A_KIND = range(200, 206), range(206, 212)
# Lists of cards in questions about the boss's own cards: (bytes before the first list, [(bytes of an entry, place of the controller)]).
QUESTIONS = {
	11: (1, [(10, 4), (10, 4), (7, 4), (10, 4), (10, 4), (19, 4)]),  # idle command
	10: (1, [(19, 4), (8, 4)]),  # battle command
	16: (11, [(23, 4)]),  # chain
	23: (14, [(18, 4), (18, 4)]),  # sum
	SELECT_COUNTER: (5, [(9, 4)]), SORT_CHAIN: (1, [(13, 4)]), SORT_CARD: (1, [(13, 4)]),
}
CARDS = {SELECT_CARD: (10, 14, 2), SELECT_TRIBUTE: (10, 11, 2), SELECT_UNSELECT_CARD: (11, 14, 3)}  # (before the list, entry, place of "min")

u32 = struct.Struct("<I")


def record(code, position):
	return struct.pack("<HIIHIIHI", 8, QUERY_CODE, code, 8, QUERY_POSITION, position, 4, QUERY_END)


def fields(rec):
	"""[(place of the value, flag)] of what the server says about a card."""
	i = 0
	while i + 6 <= len(rec):
		size, flag = struct.unpack_from("<HI", rec, i)
		yield i + 6, flag
		if flag == QUERY_END:
			return
		i += 2 + size


def split(raw):
	"""The cards of an UPDATE_DATA. An empty zone is two zeros."""
	out, i, end = [], 4, 4 + u32.unpack_from(raw)[0]
	while i < end:
		start = i
		while True:
			size = struct.unpack_from("<H", raw, i)[0]
			i += 2 + size
			if size == 0 or u32.unpack_from(raw, i - size)[0] == QUERY_END:
				break
		out.append(raw[start:i])
	return out


EMPTY = bytes(2)


def shown(rec):
	"""The same card, with an owner that the bot knows."""
	for i, flag in fields(rec):
		if flag == QUERY_OWNER and rec[i] > 1:
			return rec[:i] + b"\0" + rec[i + 1:]
	return rec


class Side:
	"""What the boss may know about one player."""

	def __init__(self, lp, deck, extra):
		self.lp, self.deck = lp, deck
		self.cards = {loc: [] for loc in LISTS} | {loc: [EMPTY] * n for loc, n in ZONES.items()}
		self.cards[EXTRA] = [record(0, 0xA)] * extra

	def take(self, loc, seq):
		cards = self.cards.get(loc)
		if loc == DECK:
			self.deck -= 1
		elif cards is not None and seq < len(cards):
			if loc in ZONES:
				rec, cards[seq] = cards[seq], EMPTY
				return rec
			return cards.pop(seq)
		return EMPTY

	def put(self, loc, seq, rec):
		cards = self.cards.get(loc)
		if loc == DECK:
			self.deck += 1
		elif loc in ZONES:
			if seq < len(cards):
				cards[seq] = rec
		elif cards is not None:
			cards.insert(seq, rec)


class Table:
	def __init__(self):
		self.sides, self.out, self.view, self.last = {}, set(), 0, 0
		self.hint, self.arrived = None, None  # (arrived: whose Monster Zone the last card came to)
		self.back = None  # Turns the bot's answer into the one for the server.

	# ------------------------------------------------ seats
	def seat(self, seat):
		"""The seat as the bot knows it, or None."""
		return BOSS if seat == BOSS else 0 if seat == self.view else None

	def place(self, raw, i):
		"""The 10 bytes of a card's place. Out of sight is nowhere."""
		seat = self.seat(raw[i])
		return bytes(10) if seat is None else bytes([seat]) + raw[i + 1:i + 10]

	def alive(self):
		return [s for s in self.sides if s not in self.out]

	def target(self):
		"""Whom the boss looks at in its own turn."""
		alive = self.alive()
		return min(alive, key=lambda s: (self.sides[s].lp, s != self.last)) if alive else self.view

	def look(self, seat):
		"""The messages that turn seat 0 into another player."""
		if seat == self.view or seat not in self.sides:
			return []
		deck, side, out = self.sides[self.view].deck, self.sides[seat], []
		self.view = seat
		out.append(struct.pack("<BBI", LPUPDATE, 0, max(side.lp, 0)))
		ends = [bytes(10), struct.pack("<BBII", 0, DECK, 0, 0xA)]  # (the bot counts the Deck: cards come from nowhere or go there)
		out += [bytes([MOVE]) + bytes(4) + b"".join(ends if side.deck > deck else ends[::-1]) + bytes(4)] * abs(side.deck - deck)
		n = len(side.cards[HAND])  # (another number first: what it knew about the hand is about someone else's)
		out += [struct.pack("<BBI", SHUFFLE_HAND, 0, k) + bytes(4 * k) for k in (n + 1, n)]
		return out + [self.location(loc) for loc in side.cards]

	def location(self, loc):
		body = b"".join(map(shown, self.sides[self.view].cards[loc]))
		return bytes([UPDATE_DATA, 0, loc]) + u32.pack(len(body)) + body

	# ------------------------------------------------ messages
	def read(self, raw):
		"""(messages for the bot, answer for the server or None)."""
		if raw[0] == SELECT_OPPONENT:
			seats = list(raw[3:3 + raw[2]])
			players = [s for s in seats if s != BOSS] or seats
			pick = self.view if self.view in players else min(players, key=lambda s: self.sides[s].lp if s in self.sides else 0)
			return self.look(pick), struct.pack("<i", seats.index(pick))
		self.note(raw)
		return self.translate(raw), None

	def note(self, raw):
		"""Keeps the state of every player."""
		t, sides = raw[0], self.sides
		if t == START:
			for i in range(raw[2]):
				seat, _, lp, deck, extra = struct.unpack_from("<BBIHH", raw, 3 + 10 * i)
				if seat == BOSS:
					self.boss = lp, deck, extra
				else:
					sides[seat] = Side(lp, deck, extra)
		elif t == ELIMINATED:
			self.out.add(raw[1])
		elif t == MOVE:
			code = u32.unpack_from(raw, 1)[0]
			(fc, fl, fs, _), (tc, tl, ts, tp) = struct.unpack_from("<BBII", raw, 5), struct.unpack_from("<BBII", raw, 15)
			if fc in sides and not fl & OVERLAY:
				sides[fc].take(fl, fs)
			if tc in sides and not tl & OVERLAY:
				sides[tc].put(tl, ts, record(code, tp))
			if tl == MZONE:
				self.arrived = tc
		elif t == REMOVE_CARDS:
			places = [struct.unpack_from("<BBII", raw, 5 + 10 * i) for i in range(u32.unpack_from(raw, 1)[0])]
			for con, loc, seq, _ in sorted(places, key=lambda p: -p[2]):
				if con in sides and not loc & OVERLAY:
					sides[con].take(loc, seq)
		elif t == SWAP:
			ends = [struct.unpack_from("<BBI", raw, i) for i in (5, 19)]
			recs = [sides[c].take(loc, seq) if c in sides else record(u32.unpack_from(raw, i)[0], 5) for (c, loc, seq), i in zip(ends, (1, 15))]
			for (c, loc, seq), rec in zip(ends, recs[::-1]):
				if c in sides:
					sides[c].put(loc, seq, rec)
		elif len(raw) < 2 or raw[1] not in sides and t != POS_CHANGE:
			return
		elif t == POS_CHANGE:
			con, loc, seq, _, now = raw[5:10]
			if con in sides and loc in ZONES and seq < ZONES[loc]:
				rec = sides[con].cards[loc][seq]
				for i, flag in fields(rec):
					if flag == QUERY_POSITION:
						sides[con].cards[loc][seq] = rec[:i] + u32.pack(now) + rec[i + 4:]
		elif t == UPDATE_DATA:
			if raw[2] in sides[raw[1]].cards:
				cards = split(raw[3:])
				sides[raw[1]].cards[raw[2]] = cards if raw[2] in ZONES else [c for c in cards if len(c) > 2]
		elif t == UPDATE_CARD:
			cards = sides[raw[1]].cards.get(raw[2], [])
			if raw[3] < len(cards):
				cards[raw[3]] = raw[4:]
		elif t == DRAW:
			n = u32.unpack_from(raw, 2)[0]
			sides[raw[1]].deck -= n
			sides[raw[1]].cards[HAND] += [record(*struct.unpack_from("<II", raw, 6 + 8 * i)) for i in range(n)]
		elif t == SWAP_GRAVE_DECK:
			side = sides[raw[1]]
			side.deck, side.cards[GRAVE] = len(side.cards[GRAVE]), []  # (the server tells the new GY after it)
		elif t in (DAMAGE, PAY_LPCOST, RECOVER, LPUPDATE):
			amount, side = u32.unpack_from(raw, 2)[0], sides[raw[1]]
			side.lp = amount if t == LPUPDATE else side.lp + (amount if t == RECOVER else -amount)
			side.lp = max(side.lp, 0)

	def translate(self, raw):
		t = raw[0]
		if t == START:
			self.view = min(self.sides)
			side = self.sides[self.view]
			return [struct.pack("<BBIIHHHH", START, BOSS, side.lp, self.boss[0], side.deck, len(side.cards[EXTRA]), *self.boss[1:])]
		if t == NEW_TURN:
			if raw[1] != BOSS:
				self.last = raw[1]
			return self.look(self.target() if raw[1] == BOSS else raw[1]) + [bytes([t, self.seat(raw[1])])]
		if t == ELIMINATED:
			return self.look(self.target()) if raw[1] == self.view else []
		out = self.one(raw)
		if t == HINT and raw[1] == HINT_SELECTMSG:
			self.hint = out
		return out

	def one(self, raw):
		t = raw[0]
		if t in PLAIN or t in SUMMONED_OF_A_KIND:
			return [raw]
		if t in SUMMONS_OF_A_KIND:
			if len(raw) < 15:
				return [] if self.seat(self.arrived) is None else [raw]
			return [] if self.seat(raw[5]) is None else [raw[:5] + self.place(raw, 5)]
		if t in ABOUT_A_PLAYER or t in (UPDATE_DATA, UPDATE_CARD, HINT):
			i = 2 if t == HINT else 1
			seat = self.seat(raw[i])
			if seat is None or t == HINT and raw[1] >= 200:
				return []
			if t == UPDATE_DATA:
				cards = b"".join(map(shown, split(raw[3:])))
				return [bytes([t, seat, raw[2]]) + u32.pack(len(cards)) + cards]
			if t == UPDATE_CARD:
				return [bytes([t, seat]) + raw[2:4] + shown(raw[4:])]
			return [raw[:i] + bytes([seat]) + raw[i + 1:]]
		if t in ABOUT_A_CARD:
			return [] if self.seat(raw[5]) is None else [raw[:5] + self.place(raw, 5) + raw[15:]]
		if t == MOVE:
			if self.seat(raw[5]) is None and self.seat(raw[15]) is None:
				return []
			return [raw[:5] + self.place(raw, 5) + self.place(raw, 15) + raw[25:]]
		if t == POS_CHANGE:
			seat = self.seat(raw[5])
			return [] if seat is None else [raw[:5] + bytes([seat]) + raw[6:]]
		if t == SWAP:
			if None in (self.seat(raw[5]), self.seat(raw[19])):
				# The server tells both places after it, and the bot has to forget the card that left its sight.
				return [bytes([MOVE]) + raw[i:i + 4] + self.place(raw, i + 4) + bytes(14) for i in (1, 15) if self.seat(raw[i + 4]) is not None]
			return [raw[:5] + self.place(raw, 5) + raw[15:19] + self.place(raw, 19) + raw[29:]]
		if t == CHAINING:  # Also from out of sight: the bot has to know what it can answer.
			return [raw[:5] + self.place(raw, 5) + bytes([self.seat(raw[15]) or 0]) + raw[16:]]
		if t in (83, REMOVE_CARDS):  # Became a target
			places = [self.place(raw, 5 + 10 * i) for i in range(u32.unpack_from(raw, 1)[0]) if self.seat(raw[5 + 10 * i]) is not None]
			return [bytes([t]) + u32.pack(len(places)) + b"".join(places)] if places else []
		if t in (30, 31, 42):  # Shows cards
			if self.seat(raw[1]) is None:
				return []
			cards = [raw[6 + 10 * i:16 + 10 * i] for i in range(u32.unpack_from(raw, 2)[0])]
			cards = [c[:4] + bytes([self.seat(c[4])]) + c[5:] for c in cards if self.seat(c[4]) is not None]
			return [bytes([t, self.seat(raw[1])]) + u32.pack(len(cards)) + b"".join(cards)] if cards else []
		if t == 110:  # Attack
			return [] if self.seat(raw[1]) is None else [raw[:1] + self.place(raw, 1) + self.place(raw, 11)]
		if t == 111:  # Battle
			return [] if self.seat(raw[1]) is None else [raw[:1] + self.place(raw, 1) + raw[11:20] + self.place(raw, 20) + raw[30:]]
		if t == 12:  # Yes or no, about a card
			return [raw[:6] + self.place(raw, 6) + raw[16:]]
		if t in QUESTIONS:
			return [self.question(raw)]
		if t in (SELECT_PLACE, SELECT_DISFIELD):
			return [self.zones(raw)]
		if t in CARDS:
			return self.choice(raw)
		return []  # The bot does not use the others.

	# ------------------------------------------------ questions
	def entries(self, raw, i, size, place=4):
		"""The cards of a list, as the bot knows them, and where the list ends."""
		out = []
		n = u32.unpack_from(raw, i)[0]
		for i in range(i + 4, i + 4 + n * size, size):
			c = raw[i:i + size]
			seat = self.seat(c[place])
			out.append(c[:place] + bytes([0, 0]) + c[place + 2:] if seat is None else c[:place] + bytes([seat]) + c[place + 1:])
		return out, i + size if n else i + 4

	def question(self, raw):
		before, lists = QUESTIONS[raw[0]]
		i = before + 1
		out = raw[:i]
		for size, place in lists:
			cards, i = self.entries(raw, i, size, place)
			out += u32.pack(len(cards)) + b"".join(cards)
		return out + raw[i:]

	def zones(self, raw):
		"""[player][number][zones][the opponent whose zones they are]"""
		opponent = raw[7] if len(raw) > 7 else 0

		def back(answer):
			parts = [answer[i:i + 3] for i in range(0, len(answer), 3)]
			return b"".join(p if p[0] == BOSS else bytes([opponent]) + p[1:] for p in parts)
		self.back = back
		return raw[:7]

	def choice(self, raw):
		"""A choice of cards. Those of the player it looks at are enough, if there are as many as it has to choose."""
		t = raw[0]
		before, size, place = CARDS[t]
		start = before + 1
		n = u32.unpack_from(raw, start)[0]
		seats = [raw[start + 4 + i * size + 4] for i in range(n)]
		need = max(1, 1 if t == SELECT_UNSELECT_CARD else u32.unpack_from(raw, place + 1)[0])
		out, near = [], lambda view: [i for i, s in enumerate(seats) if s in (BOSS, view)]
		keep = near(self.view)
		if len(keep) < min(need, n):
			others = sorted(set(seats) - {BOSS, self.view}, key=lambda s: -len(near(s)))
			if others and len(near(others[0])) >= need:
				out = self.look(others[0]) + (self.hint or [])
				keep = near(self.view)
			else:
				keep = list(range(n))
		cards, end = self.entries(raw, start, size)
		head = bytearray(raw[:start])
		most = place + 5
		head[most:most + 4] = u32.pack(min(u32.unpack_from(raw, most)[0], max(len(keep), 1)))
		msg = bytes(head) + u32.pack(len(keep)) + b"".join(cards[i] for i in keep)
		chosen = 0
		if t == SELECT_UNSELECT_CARD:
			others, end = self.entries(raw, end, size)
			chosen = len(others)
			msg += u32.pack(chosen) + b"".join(others)
		places = keep + [n + i for i in range(chosen)]

		def back(answer):
			if len(answer) < 8:
				return answer  # None of them.
			kind, number = struct.unpack_from("<iI", answer)
			if t == SELECT_UNSELECT_CARD:
				return struct.pack("<iI", kind, places[number])
			form = {0: "I", 1: "H", 2: "B"}[kind]
			picked = struct.unpack_from(f"<{number}{form}", answer, 8)
			return struct.pack(f"<iI{number}I", 0, number, *(places[i] for i in picked))
		self.back = back
		return out + [msg + raw[end:]]

	def answer(self, answer):
		back, self.back = self.back, None
		return back(answer) if back else answer


class Relay:
	"""The packets between one bot and the server."""

	def __init__(self):
		self.team, self.table = False, None

	def from_server(self, kind, body):
		"""(packets for the bot, packets for the server)."""
		if kind == JOINED and len(body) >= 48:
			high = u32.unpack_from(body, 20)[0]
			self.team = bool(high & TEAM_ROOM)
			if self.team:
				body = body[:20] + u32.pack(high & ~(TEAM_ROOM | TABLE_ROOM)) + body[24:32] + struct.pack("<ii", 1, 1) + body[40:]
		elif self.team and kind == TIME_LIMIT:
			body = bytes([BOSS if body[0] == BOSS else 0]) + body[1:]
		elif self.team and kind == GAME:
			if body[0] == START:
				self.table = Table()
			if self.table is None:
				return [], []
			messages, answer = self.table.read(body)
			return [(GAME, m) for m in messages], [] if answer is None else [(RESPONSE, answer)]
		return [(kind, body)], []

	def from_bot(self, kind, body):
		if kind == JOIN_GAME:
			body += KNOWS_TABLES
		elif kind == RESPONSE and self.table:
			body = self.table.answer(body)
		return [(kind, body)]


def packets(buffer):
	"""Takes the whole packets out of the buffer: [(kind, body)]."""
	out, i = [], 0
	while i + 3 <= len(buffer):
		size = struct.unpack_from("<H", buffer, i)[0]
		if i + 2 + size > len(buffer):
			break
		out.append((buffer[i + 2], bytes(buffer[i + 3:i + 2 + size])))
		i += 2 + size
	del buffer[:i]
	return out


def pack(out):
	return b"".join(struct.pack("<HB", len(body) + 1, kind) + body for kind, body in out)


def listen():
	"""A socket for the bot to connect to, on this machine only."""
	return socket.create_server(("127.0.0.1", 0))


def serve(listener, server, timeout=60):
	"""One bot, until one of the two leaves."""
	listener.settimeout(timeout)
	with listener:
		bot, _ = listener.accept()
	with bot, socket.create_connection(server, timeout) as host:
		for s in (bot, host):
			s.settimeout(None)
			s.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
		relay, buffers = Relay(), {bot: bytearray(), host: bytearray()}
		while True:
			for s in select.select([bot, host], [], [])[0]:
				data = s.recv(1 << 16)
				if not data:
					return
				buffers[s] += data
				for kind, body in packets(buffers[s]):
					if s is host:
						to_bot, to_host = relay.from_server(kind, body)
						bot.sendall(pack(to_bot))
						host.sendall(pack(to_host))
					else:
						host.sendall(pack(relay.from_bot(kind, body)))
