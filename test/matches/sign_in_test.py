#!/usr/bin/env python3
"""Passes of the accounts service (docs/matches.md): who can enter a server with and without `requireSignIn`, with which
name, and who sees which photo.

  sign_in_test.py <multirole build dir> <libocgcore.so> <CardScripts dir>
"""
import base64
import hashlib
import hmac
import struct
import sys
import tempfile
import time
from pathlib import Path

import match_test as mt

CREATE, PHOTO, SIGN_IN, NOT_FOUND = 0x11, 0xF4, 0xA, 9
HANDSHAKE = 4043399681
mt.S.update(CREATED=0x11, CHANGE=0x21, PHOTO=PHOTO)
PHOTOS = {n: n[0] * 32 for n in ("ana", "bia", "caio")}
b64 = lambda data: base64.urlsafe_b64encode(data).rstrip(b"=")


def sign(name, seconds=60, key=None, photo=None):
	contents = b64(f"{int(time.time()) + seconds}\n{PHOTOS.get(name, '') if photo is None else photo}\n{name}".encode())
	return contents + b"." + b64(hmac.new((mt.KEY if key is None else key).encode(), b"pass:" + contents, hashlib.sha256).digest())


class Player(mt.Player):
	"""Hosts a room, or joins one."""
	def __init__(self, room=None, text=None, name="typed", password=""):
		self.buffer, self.log = b"", []
		self.sock = mt.socket.create_connection(("127.0.0.1", mt.ROOMS))
		wide = lambda s: s.encode("utf-16-le").ljust(40, b"\0")
		self.send(mt.PLAYER_INFO, wide(name) + (b"PASS" + text if text is not None else b""))
		if room is not None:
			self.send(mt.JOIN, struct.pack("<HHI", 0, 0, room) + wide(password) + bytes((41, 0, 11, 0)))
			return
		info = struct.pack("<I5B3xIBBHII4siiiIiH6H2x", 0, 2, 0, 5, 0, 0, 8000, 5, 1, 0, 0, HANDSHAKE, bytes((41, 0, 11, 0)), 1, 1, 1,
		                   0x2E800, 0, 0, 40, 60, 0, 15, 0, 15)
		self.send(CREATE, info + wide("") + wide(password) + b"\0" * 200)

	def refusal(self):
		assert self.closed()
		return [struct.unpack_from("<I", m, 5)[0] for m in self.log if m[0] == mt.S["ERROR"]]

	def names(self):
		return {m[41]: m[1:41].decode("utf-16-le").split("\0")[0] for m in self.log if m[0] == mt.S["ENTER"]}

	def photos(self):
		return {m[1]: m[2:].decode() for m in self.log if m[0] == PHOTO}

	def settle(self):
		end = time.time() + .5
		while self.next(end):
			pass
		return self


def host(*args, **kw):
	p = Player(None, *args, **kw)
	p.wait("TYPE")
	return p, struct.unpack_from("<I", next(m for m in p.log if m[0] == mt.S["CREATED"]), 1)[0]


def bad_passes():
	good = sign("ana")
	contents, signature = good.split(b".")
	return {
		"another key": sign("ana", key="x" * 64), "no key": sign("ana", key=""), "over": sign("ana", -5), "no signature": contents,
		"empty signature": contents + b".", "short signature": contents + b"." + signature[:-4], "nothing": b"", "not base64": b"!!.!!",
		"another name": sign("bia").split(b".")[0] + b"." + signature, "no name": sign(""), "long name": sign("x" * 20),
		"very long": sign("x" * 600),
	}


def always():
	"""With and without the switch."""
	for what, text in bad_passes().items():
		assert Player(None, text).refusal() == [NOT_FOUND], what
	print("ok     bad passes are refused")

	a, room = host(sign("ana"))
	assert a.settle().names() == {0: "ana"} and a.photos() == {0: PHOTOS["ana"]}
	b = Player(room, sign("bia"))
	b.wait("TYPE")
	both = {0: PHOTOS["ana"], 1: PHOTOS["bia"]}
	assert b.settle().names() == {0: "ana", 1: "bia"} and b.photos() == both and a.settle().photos() == both
	c = Player(room, sign("caio"))
	c.wait("TYPE")
	assert c.settle().photos() == both, "who watches"
	assert a.settle().photos() == both, "nobody has to see who watches"
	print("ok     names and photos in a room")

	# A name typed in the client is not used, and a photo with a strange key is not shown.
	d, _ = host(sign("dora", photo="short"), name="ana")
	assert d.settle().names() == {0: "dora"} and d.photos() == {}
	print("ok     only the name of the pass counts")

	# The tickets of a match are enough, and its names are the ones that the service gave.
	m = mt.Match()
	p = Player(m.room, sign("ana"), password=m.tickets[0])
	q = Player(m.room, password=m.tickets[1])
	for x in (p, q):
		x.wait("TYPE")
	assert p.settle().names() == {0: "Player 0", 1: "Player 1"} and p.photos() == {0: PHOTOS["ana"]}
	assert q.settle().photos() == {}
	print("ok     matches of the service")


def main():
	build, core, scripts = sys.argv[1:]
	for require in (False, True):
		print("requireSignIn:", require)
		work = Path(tempfile.mkdtemp(prefix="sign_in_test."))
		server = mt.SERVER = mt.Server(build, work, mt.make_repos(work, core, scripts), requireSignIn=require)
		try:
			always()
			_, room = host(sign("ana"))
			if require:
				assert Player().refusal() == Player(room).refusal() == [SIGN_IN]
				print("ok     nobody hosts, joins or watches without a pass")
			else:
				old = Player(room)
				old.wait("TYPE")
				assert old.settle().names() == {0: "ana", 1: "typed"} and old.photos() == {}, "a client that does not know the photos"
				print("ok     others play as before")
		finally:
			server.process.terminate()
			server.process.wait()

	# Without a key nobody can be recognised: a server that asks for it stays closed.
	work = Path(tempfile.mkdtemp(prefix="sign_in_test."))
	key, mt.KEY = mt.KEY, "short"
	try:
		server = mt.Server.__new__(mt.Server)
		server.start = lambda: None
		server.__init__(build, work, mt.make_repos(work, core, scripts), requireSignIn=True)
		process = mt.subprocess.Popen(["./multirole"], cwd=work, stdout=open(work / "server.log", "a"), stderr=mt.subprocess.STDOUT)
		try:
			end = time.time() + 30
			while mt.socket.socket().connect_ex(("127.0.0.1", mt.ROOMS)) and time.time() < end:
				time.sleep(.1)
			assert Player().refusal() == Player(None, sign("ana", key="")).refusal() == Player(None, sign("ana")).refusal() == [SIGN_IN]
			print("ok     a server without a key stays closed")
		finally:
			process.terminate()
			process.wait()
	finally:
		mt.KEY = key


if __name__ == "__main__":
	main()
