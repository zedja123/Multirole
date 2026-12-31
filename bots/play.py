#!/usr/bin/env python3
"""Plays with decklight in the rooms of players, when the accounts service asks for it. See README.md.

  GET /bots    {"bots": [{"id", "name", "boss", "main", "side"}], "spares": [codes]}
  POST /play   {"bot", "name", "room", "ticket", "owner", "main", "side"}   503 if too many bots play
"""
import collections
import contextlib
import functools
import hashlib
import json
import os
import re
import secrets
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import time
import traceback
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import install_model
import one_opponent
from install_model import read_deck

HERE = Path(__file__).parent
DECKLIGHT = Path(os.environ.get("DECKLIGHT", "/decklight"))
# Models installed beside the image with install_model.py.
MODELS = Path(os.environ.get("MODELS", "/models"))
CARDS = Path(os.environ.get("CARDS", "/cards"))  # The folder "sync" of the server.
SERVER, SERVER_PORT = os.environ.get("GAME_SERVER", "server:7911").rsplit(":", 1)
MAX_BOTS = int(os.environ.get("MAX_BOTS", 1))
# The search thinks for at most two minutes in each turn. See README.md.
OPTIONS = os.environ.get("BOT_OPTIONS", "--search-budget 120 --think 0.2,0.6").split()
LOAD_SECONDS, GAME_SECONDS = 90, 3 * 3600
MAX_BODY = 1 << 16
# Where the server keeps the replays against bots. What the bot did in them goes there too. Nothing is kept without it.
RECORDS = Path(os.environ["RECORDS"]) if os.environ.get("RECORDS") else None


def image_bots():
	data = json.loads((HERE / "bots.json").read_text())
	bots = {b["id"]: b | read_deck(HERE / "decks" / f"{b['id']}.ydk") for b in data["bots"]}
	for b in bots.values():
		model = b.get("model", "base")
		b.update(model=model, net=DECKLIGHT / "nets" / model, emb=DECKLIGHT / "cards.npz")
	return bots, data["spares"]


BOTS, SPARES = image_bots()


@functools.cache
def base_stamp():
	return install_model.base_stamp()


def load_bots():
	"""The bots of the image, with the installed models in their place or beside them. Read each time, so that an
	install counts at once. A duel that goes on keeps the files of its version."""
	bots = dict(BOTS)
	for folder in sorted(MODELS.glob("*")) if MODELS.is_dir() else ():
		bot = folder.name
		try:
			if not (folder / "current").is_symlink():
				continue
			version = folder / os.readlink(folder / "current")
			if json.loads((version / "stamp.json").read_text())["base"] != base_stamp():
				log(f"{bot} {version.name} was built for another image: run install_model.py refresh")
				continue
			b = bots.get(bot, {"id": bot, "name": install_model.bot_name(bot)})
			if (version / "source/deck.ydk").exists():
				b = b | read_deck(version / "source/deck.ydk")
			assert b.get("main"), "it has no deck"
			bots[bot] = b | {"model": f"{bot}@{version.name}", "net": version / "net", "emb": version / "cards.npz",
			                 "siding": version / "source" / install_model.SIDE_PLANS}
		except (AssertionError, KeyError, ValueError, OSError) as e:
			log(f"can't use the model of {bot}:", repr(e))
	return bots


def log(*what):
	print(time.strftime("%Y-%m-%d %H:%M:%S"), *what, flush=True)


def model_hash(folder):
	"""Tells one trained policy from another."""
	h = hashlib.sha256()
	for f in sorted(p for p in folder.rglob("*") if p.is_file()):
		h.update(f.name.encode())
		with f.open("rb") as x:
			while part := x.read(1 << 20):
				h.update(part)
	return h.hexdigest()[:16]


COLUMNS = {"datas": "id,ot,alias,setcode,type,atk,def,level,race,attribute,category",
           "texts": "id,name,desc," + ",".join(f"str{i}" for i in range(1, 17))}


def link_databases(folder):
	"""The databases for the engine of the search: the official ones, and the custom cards that it knows as they are now.

	Its scripts are translations (rust/ of ZedjaCustomCards). A card that is new, or changed since its translation, is left
	out: the engine then refuses a duel with it, and the policy plays that duel without the search, as for any unknown card.
	"""
	folder.mkdir(parents=True)
	for f in (CARDS / "databases").glob("*.cdb"):
		(folder / f.name).symlink_to(f)
	ports = DECKLIGHT / "ports.json"
	ports = json.loads(ports.read_text()) if ports.exists() else {}
	old = []
	with contextlib.closing(sqlite3.connect((folder / "release-custom.cdb").as_uri(), uri=True)) as db:  # The engine reads only some names.
		for f in sorted((CARDS / "custom").glob("*.cdb")):
			try:
				old += copy_known(db, f, ports)
			except (sqlite3.Error, OSError) as e:  # The policy can play without it.
				db.rollback()
				log(f"no search with the cards of {f.name}: {e}")
	if old:
		log("changed since their translation, so there is no search with them:", *old)


def copy_known(db, database, ports):
	"""Copies the cards of a database whose translations fit their scripts, and gives the ones whose script changed."""
	old, known = [], []
	with contextlib.closing(sqlite3.connect(database.as_uri() + "?immutable=1", uri=True)) as custom:
		for code, in custom.execute("select id from datas"):
			script = CARDS / "custom/script" / f"c{code}.lua"
			if not script.exists() or ports.get(str(code)) == script_hash(script):
				known.append(code)
			elif str(code) in ports:
				old.append(code)
		for table, columns in COLUMNS.items():
			db.execute(f"create table if not exists {table} ({columns.replace('id', 'id integer primary key', 1)})")
			for code in known:
				for row in custom.execute(f"select {columns} from {table} where id = ?", (code,)):
					db.execute(f"insert or replace into {table} values ({','.join('?' * len(row))})", row)
	db.commit()
	return old


def script_hash(path):
	"""As in tools/port_cards.py of ZedjaCustomCards."""
	return hashlib.sha256(path.read_bytes().replace(b"\r\n", b"\n")).hexdigest()[:16]


class Game:
	loading = threading.Lock()  # Memory and processor are needed most while the cards load: one at a time.

	def __init__(self, bot, request):
		self.bot, self.request, self.id = bot, request, secrets.token_hex(3)
		self.process, self.stopped, self.lock = None, False, threading.Lock()

	def stop(self):
		with self.lock:
			self.stopped = True
			if self.process and self.process.poll() is None:
				self.process.kill()

	def command(self, folder, server):
		r, extra = self.request, set(self.bot["extra"])
		deck = folder / "deck.ydk"
		parts = ("#main", [c for c in r["main"] if c not in extra]), ("#extra", [c for c in r["main"] if c in extra]), ("!side", r["side"])
		deck.write_text("".join(f"{name}\n" + "".join(f"{c}\n" for c in codes) for name, codes in parts))
		# The search looks for the cards here.
		link_databases(folder / "root/external/BabelCDB")
		for name, target in ("external/CardScripts", CARDS / "scripts"), ("lua_fixes", DECKLIGHT / "lua_fixes"):
			(folder / "root" / name).symlink_to(target)
		return [DECKLIGHT / "product_join", *self.record(), "--host", server[0], "--port", server[1], "--roomid", r["room"], "--password", r["ticket"],
		        "--name", r["name"], "--deck", deck, "--seed", secrets.randbelow(1 << 31),
		        "--onnx", self.bot["net"], "--s1-table", DECKLIGHT / "s1_lookup.json",
		        "--opp-deck-prior", DECKLIGHT / "prior", "--cdb-dir", CARDS / "databases", "--scripts-dir", CARDS / "scripts",
		        "--extra-dir", CARDS / "custom", "--stale-cards-ok", "--record-dir", folder, "--no-stream-record",
		        "--lobby-timeout", 900, "--timeout", 900, "--side-timeout", 400, *OPTIONS,
		        # Only a model that brings side plans changes its deck between the duels of a match.
		        *(("--side-plans", self.bot["siding"]) if self.bot.get("siding") and self.bot["siding"].exists() else ()),
		        # The search repeats the duel in an engine without the rules of the bosses, and these refill the Deck.
		        *(("--conf-skip", 0, "--deck-refills") if self.bot.get("boss") else ())]

	def record(self):
		"""Writes which bot plays, and gives the option with which it writes down its choices. Duels go on without it."""
		if not RECORDS:
			return ()
		r = self.request
		name = f"{r['room']}-{self.id}"
		version = DECKLIGHT / "VERSION"
		try:
			RECORDS.mkdir(exist_ok=True)
			(RECORDS / f"{name}.bot.json").write_text(json.dumps({
				"room": r["room"], "time": int(time.time()), "bot": self.bot["id"], "boss": self.bot.get("boss", False),
				"account": r["owner"],  # A number that only the accounts service can turn into a player.
				"main": r["main"], "side": r["side"], "model": self.bot["model"], "modelHash": model_hash(self.bot["net"]),
				"decklight": version.read_text().strip() if version.exists() else "", "patch": hashlib.sha256((HERE / "decklight.patch").read_bytes()).hexdigest()[:16],
				"options": OPTIONS, "image": os.environ.get("MASQPRO_IMAGE", "")}))
		except OSError as e:
			log(self.id, "can't keep a record:", e)
			return ()
		return "--out", RECORDS / f"{name}.bot.jsonl"

	def play(self):
		with tempfile.TemporaryDirectory(prefix="bot.") as folder:
			with Game.loading:
				server = SERVER, int(SERVER_PORT)
				if self.bot.get("boss"):  # It may play against several players.
					door = one_opponent.listen()
					threading.Thread(target=self.relay, args=(door, server), daemon=True).start()
					server = door.getsockname()
				with self.lock:
					if self.stopped:
						return
					self.process = subprocess.Popen(
						[str(x) for x in self.command(Path(folder), server)], cwd=folder, text=True, errors="replace",
						stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
						env=os.environ | {"YGO_OCGCORE_RS": str(DECKLIGHT / "libocgcore_rs.so"), "YGO_CAPI_RS": str(DECKLIGHT / "libygoenv_capi_rs.so"),
						                  "ORT_DYLIB_PATH": str(DECKLIGHT / "libonnxruntime.so"), "YGO_EMB": str(self.bot["emb"]),
						                  "YGO_RS_CDB_DIR": f"{folder}/root/external/BabelCDB", "YGO_ROOT": f"{folder}/root",
						                  "DL_OBS_DIFF": "1"})  # It says why a search failed.
				joined, end = threading.Event(), []
				reader = threading.Thread(target=self.read, args=(joined, end), daemon=True)
				reader.start()
				if not joined.wait(LOAD_SECONDS):
					log(self.id, "did not start in time")
					self.stop()
			try:
				self.process.wait(GAME_SECONDS)
			except subprocess.TimeoutExpired:
				log(self.id, "played for too long")
				self.stop()
				self.process.wait()
			reader.join(5)
			log(self.id, "left, code", self.process.returncode, *end)

	def relay(self, door, server):
		try:
			one_opponent.serve(door, server, LOAD_SECONDS)
		except OSError as e:
			if not self.stopped:
				log(self.id, "connection:", e)
		except Exception:
			log(self.id, "failed to translate a message:", traceback.format_exc()[-1500:])
			self.stop()

	def read(self, joined, end):
		failures = collections.Counter()  # Why its picture of the duel did not agree with what happened.
		for line in self.process.stdout:
			if line.startswith("product_join: joining"):
				joined.set()
			elif any(x in line for x in ("cannot write imported record", "cannot import the replay", "server closed the connection")):
				pass  # Its record of the duel is thrown away anyway, and players leave and remove bots.
			elif line.startswith(("product_join: adopt refused", "product_join: obs_mismatch")):
				failures[line.strip().partition(": ")[2][:300]] += 1
			elif "ALERT" in line or "panicked" in line:
				log(self.id, line.strip()[:500])
			elif line.startswith("product_join: siding "):
				siding = json.loads(line.partition("siding ")[2])
				log(self.id, f"sides against {siding['opponent'] or 'an unknown deck'}: {len(siding['swaps'])} cards")
			elif line.startswith("product_join: game "):
				counts = re.findall(r"\b(turns \d+|(?:decisions|searched|det_skip|clock_fallbacks)=\d+)", line)
				log(self.id, "duel over:", *counts)
				for why, n in failures.most_common(3):
					log(self.id, f"{n} times without a search:", why)
				failures.clear()
			elif line.startswith("product_join: client exit"):
				end.append(line.strip().partition(" (")[2].rstrip(")"))
		joined.set()


class Games:
	def __init__(self):
		self.lock, self.of, self.open = threading.Lock(), {}, True

	def start(self, bot, request):
		"""False if there is no room for another one. An account has one bot: the new one ends the old one."""
		game, owner = Game(bot, request), request["owner"]
		with self.lock:
			old = self.of.get(owner)
			if not self.open or (old is None and len(self.of) >= MAX_BOTS):
				return False
			self.of[owner] = game
		if old:
			old.stop()
		log(game.id, bot["id"], "goes to room", request["room"])
		threading.Thread(target=self.run, args=(game, owner), daemon=True).start()
		return True

	def run(self, game, owner):
		try:
			game.play()
		except Exception as e:
			log(game.id, "failed:", repr(e))
			game.stop()
		with self.lock:
			if self.of.get(owner) is game:
				del self.of[owner]

	def close(self):
		with self.lock:
			self.open, games = False, list(self.of.values())
		for g in games:
			g.stop()


GAMES = Games()


def check(r):
	"""The bot of the request. The values become arguments of a program and lines of a file."""
	codes = lambda x: isinstance(x, list) and len(x) <= 120 and all(type(c) is int and 0 < c < 1 << 32 for c in x)
	assert type(r["room"]) is int and 0 < r["room"] < 1 << 32
	assert re.fullmatch(r"[\w-]{16,19}", r["ticket"], re.A) and re.fullmatch(r"Bot [\w -]{1,15}|Boss [\w -]{1,14}", r["name"], re.A)
	assert isinstance(r["owner"], str) and codes(r["main"]) and codes(r["side"])
	return load_bots()[r["bot"]]


class Handler(BaseHTTPRequestHandler):
	timeout = 10

	def answer(self, status, value):
		body = json.dumps(value).encode()
		self.send_response(status)
		self.send_header("content-type", "application/json")
		self.send_header("content-length", str(len(body)))
		self.end_headers()
		self.wfile.write(body)

	def do_GET(self):
		if self.path != "/bots":
			return self.answer(404, {"error": "not_found"})
		self.answer(200, {"bots": [{"id": b["id"], "name": b["name"], "boss": b.get("boss", False), "main": b["main"] + b["extra"], "side": b["side"]} for b in load_bots().values()],
		                  "spares": SPARES})

	def do_POST(self):
		if self.path != "/play":
			return self.answer(404, {"error": "not_found"})
		try:
			size = int(self.headers.get("content-length", 0))
			assert 0 < size <= MAX_BODY
			request = json.loads(self.rfile.read(size))
			bot = check(request)
		except (AssertionError, KeyError, TypeError, ValueError):
			return self.answer(400, {"error": "bad_request"})
		if GAMES.start(bot, request):
			self.answer(200, {})
		else:
			self.answer(503, {"error": "bots_full"})

	def log_message(self, *args):
		pass


def main():
	port = int(os.environ.get("PORT", 8090))
	server = ThreadingHTTPServer(("", port), Handler)

	def end(*_):
		GAMES.close()
		sys.exit(0)
	signal.signal(signal.SIGTERM, end)
	signal.signal(signal.SIGINT, end)
	log(f"{len(load_bots())} bots on port {port}, {MAX_BOTS} at once, for {SERVER}:{SERVER_PORT}")
	server.serve_forever()


if __name__ == "__main__":
	main()
