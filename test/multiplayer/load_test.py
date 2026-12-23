#!/usr/bin/env python3
"""Many rooms at the same time on a running server, for minutes or hours.

  load_test.py <the five folders of server_test.py> --port 7921 --work <folder with "replays">
               [--rooms 5,10,20] [--minutes 5] [--pace 0.5] [--delay 0.05,0.25] [--lost 0.2]
               [--container NAME] [--list-port 7932] [--out load.csv]

Each room plays Domain duels with 2, 3 or 4 players, one after another. A player thinks for --pace seconds on
average, and each message arrives after a random --delay. In a part of the duels (--lost) players lose their
connection, one or all of them. One duel in ten gets all checks of server_test.py, with the replay repeated.
Prints one line for each number of rooms, and writes memory and CPU of the container every 10 seconds.
The server must allow the connections: "lobbyMaxConnections" -1.
"""
import argparse
import csv
import os
import random
import subprocess
import sys
import threading
import time
import traceback
import urllib.request
from collections import Counter
from concurrent.futures import ThreadPoolExecutor

import server_test as T

# The core and the card database belong to one thread.
CHECK = ThreadPoolExecutor(1)


class Slow(T.Client):
	"""A client far away: what it sends leaves later, and it waits before the first answer to a question."""
	delay = (0, 0)
	pace = 0

	def send(self, kind, body=b""):
		wait = random.uniform(*self.delay)
		if kind == T.RESPONSE:
			wait += random.expovariate(1 / self.pace) if self.pace else 0
		time.sleep(min(wait, 10))
		if not self.closed:
			try:
				super().send(kind, body)
			except OSError:
				self.closed = True


class Game(T.Game):
	"""A duel that ends when the test ends."""
	stop = None

	def handle(self, c, kind, body):
		if self.stop.is_set():
			raise InterruptedError
		super().handle(c, kind, body)


def lost(rng, players):
	"""One player leaves, or everybody."""
	everybody = rng.random() < .3

	def act(g, asked):
		for c in g.duelists if everybody else [rng.choice(g.duelists)]:
			if c not in g.gone:
				g.disconnect(c)
	return {rng.randint(1, 150): act}


def room(a, seed, stop, stats, errors):
	rng = random.Random(seed)
	while not stop.is_set():
		players = rng.choice((2, 3, 4))
		cs = []
		began = time.time()
		try:
			_, cs = T.SETUP.table(rng, players)
			plan = lost(rng, players) if rng.random() < a.lost else {}
			g = Game(T.SETUP, rng, cs, players, rng.choice((200, 600, 3000)), plan)
			cs[0].send(T.TRY_START)
			g.stop = stop
			try:
				g.run(3600)
			except StopIteration:  # nobody was left to get the replay
				if len(g.gone) < players:
					raise AssertionError("no replay") from None
			stats["duels"] += 1
			stats["prompts"] += g.prompts
			stats["lost"] += "disconnect" in g.events
			stats["natural"] += not g.events
			if "disconnect" not in g.events and rng.random() < .1:
				e, _ = CHECK.submit(g.check).result()
				stats["checked"] += 1
				errors += e[:3]
		except Exception as e:  # noqa: BLE001
			if stop.is_set():
				break
			stats["failed"] += 1
			errors.append(f"seed {seed}, {players} players, after {time.time() - began:.0f} s: {type(e).__name__}: {e} "
			              + ("" if isinstance(e, AssertionError) else traceback.format_exc()[-300:]))
			time.sleep(1)
		finally:
			for c in cs:
				if not c.closed:
					c.close()


def number(text):
	units = {"GiB": 1024, "MiB": 1, "KiB": 1 / 1024, "B": 1 / 1024 ** 2}
	unit = next(u for u in units if text.endswith(u))
	return float(text[:-len(unit)]) * units[unit]


def sample(a):
	"""(memory in MiB, CPU in %, threads and processes, restarts, open rooms)"""
	out = subprocess.run(["docker", "stats", "--no-stream", "--format", "{{.MemUsage}};{{.CPUPerc}};{{.PIDs}}", a.container],
	                     capture_output=True, text=True).stdout.strip().split(";")
	restarts = subprocess.run(["docker", "inspect", "-f", "{{.RestartCount}}", a.container], capture_output=True, text=True).stdout.strip()
	with urllib.request.urlopen(f"http://127.0.0.1:{a.list_port}/api/getrooms", timeout=20) as r:
		rooms = r.read().count(b'"roomid"')
	return number(out[0].split("/")[0].strip()), float(out[1].rstrip("%")), int(out[2]), int(restarts), rooms


def main():
	ap = argparse.ArgumentParser()
	for x in ("build", "masqpro", "lflists", "babel", "scripts"):
		ap.add_argument(x, type=os.path.abspath)
	ap.add_argument("--work", required=True)
	ap.add_argument("--core", default=os.path.join(os.environ.get("EDOPRO_CACHE", ""), "libocgcore.so"))
	ap.add_argument("--port", type=int, default=7921)
	ap.add_argument("--list-port", type=int, default=7932)
	ap.add_argument("--container", default="masqpro-test")
	ap.add_argument("--rooms", default="5,10,20")
	ap.add_argument("--minutes", type=float, default=5)
	ap.add_argument("--pace", type=float, default=.5)
	ap.add_argument("--delay", default="0.05,0.25")
	ap.add_argument("--lost", type=float, default=.2)
	ap.add_argument("--seed", type=int, default=1)
	ap.add_argument("--out", default="load.csv")
	a = ap.parse_args()
	if a.container == "masqpro-live":
		sys.exit("Not on the live server.")
	Slow.delay, Slow.pace = tuple(map(float, a.delay.split(","))), a.pace
	T.Client = Slow
	CHECK.submit(T.init, a).result()
	bad = 0
	with open(a.out, "w", newline="") as f:
		out = csv.writer(f)
		out.writerow("time wanted_rooms memory_mib cpu_percent pids restarts open_rooms duels".split())
		for step, n in enumerate(map(int, a.rooms.split(","))):
			stop, stats, errors, rows = threading.Event(), Counter(), [], []
			ts = [threading.Thread(target=room, args=(a, a.seed + 1000 * step + i, stop, stats, errors), daemon=True) for i in range(n)]
			for t in ts:
				t.start()
				time.sleep(.1)
			end = time.time() + 60 * a.minutes
			while time.time() < end:
				try:
					rows.append(sample(a))
					out.writerow([int(time.time()), n, *rows[-1], stats["duels"]])
					f.flush()
				except Exception as e:  # noqa: BLE001
					errors.append(f"sample: {type(e).__name__}: {e}")
				time.sleep(10)
			stop.set()
			for t in ts:
				t.join(60)
			time.sleep(5)
			try:
				left = sample(a)[4]
			except Exception as e:  # noqa: BLE001
				left = str(e)
			mem, cpu = [r[0] for r in rows] or [0], [r[1] for r in rows] or [0]
			print(f"{n} rooms: {stats['duels']} duels ({stats['natural']} to a natural end, {stats['lost']} with lost connections, "
			      f"{stats['checked']} checked), {stats['failed']} failed, {len(errors)} errors; memory {mem[0]:.0f} to {mem[-1]:.0f}, "
			      f"at most {max(mem):.0f} MiB; CPU {sum(cpu) / len(cpu):.0f}%, at most {max(cpu):.0f}%; "
			      f"restarts {rows[-1][3] if rows else '?'}; rooms left {left}; {stats['prompts'] / 60 / a.minutes:.0f} answers a second", flush=True)
			for e in errors[:5]:
				print("     ", e[:600], flush=True)
			bad += len(errors)
	return 1 if bad else 0


if __name__ == "__main__":
	sys.exit(main())
