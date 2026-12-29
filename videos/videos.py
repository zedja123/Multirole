#!/usr/bin/env python3
"""Makes videos of replays with the MASQPro client, one at a time, when the accounts service asks for it. See README.md.

  POST /videos?limit=<bytes>   the .yrpX file   202 {"id"}, 503 if too many wait
  GET /videos/<id>             {"state": "waiting" | "working" | "ready" | "failed", "before": videos before it, "cut": bool}
  GET /videos/<id>/file        the .mp4, not larger than the limit
"""
import json
import os
import re
import secrets
import shutil
import signal
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

GAME = Path(os.environ.get("GAME", "/game"))  # The client, with its pictures and settings.
CARDS = Path(os.environ.get("CARDS", "/cards"))  # The folder "sync" of the server.
DOMAIN = Path(os.environ.get("DOMAIN_IMAGES", "/domain"))  # Images of the cards with their Domain text.
DATA = Path(os.environ.get("DATA", "/data"))  # Card images that were downloaded, and the videos until they are sent.
WORK = Path(os.environ.get("WORK", "/tmp/game"))
MAX_WAITING = int(os.environ.get("MAX_WAITING", 5))
MAX_REPLAY = 2 << 20
# Of the video. What comes after it is left out.
MAX_SECONDS = int(os.environ.get("MAX_SECONDS", 20 * 60))
# For making it.
MAX_WORK = int(os.environ.get("MAX_WORK", 60 * 60))
KEEP_SECONDS = 15 * 60
FPS = 30
SIZE = "1024x640"
SOUND_BITS = 72_000  # For each second.


def log(*what):
	print(time.strftime("%Y-%m-%d %H:%M:%S"), *what, flush=True)


class Failed(Exception):
	pass


def prepare():
	"""The folder of the client with the current cards. It writes in some of its folders, and its own ones are read-only."""
	shutil.rmtree(WORK, ignore_errors=True)
	expansions = WORK / "expansions"
	expansions.mkdir(parents=True)
	for name in ("cacert.pem", "fonts", "lflists", "skin", "sound", "textures"):
		(WORK / name).symlink_to(GAME / name)
	shutil.copytree(GAME / "config", WORK / "config")
	for repository in ("databases", "custom"):
		files = sorted((CARDS / repository).glob("*.cdb"))
		if not files:
			# Without them the cards would be grey.
			raise Failed(f"no cards in {CARDS / repository}")
		for file in files:
			shutil.copy(file, expansions)
	if (CARDS / "custom/strings.conf").exists():
		shutil.copy(CARDS / "custom/strings.conf", expansions)
	(expansions / "pics").symlink_to(CARDS / "custom/pics")
	pics = DATA / "pics"
	pics.mkdir(parents=True, exist_ok=True)
	(WORK / "pics").symlink_to(pics)
	if not (pics / "domain").is_symlink():
		shutil.rmtree(pics / "domain", ignore_errors=True)
		(pics / "domain").symlink_to(DOMAIN)


def duration(video):
	command = ["ffprobe", "-v", "error", "-show_entries", "format=duration", "-of", "csv=p=0", video]
	try:
		return float(subprocess.run(command, capture_output=True, text=True, check=True, timeout=60).stdout)
	except (subprocess.SubprocessError, ValueError):
		raise Failed("no video") from None


class Video:
	def __init__(self, replay, limit):
		self.id, self.limit = secrets.token_hex(16), limit
		self.state, self.cut, self.ended = "waiting", False, None
		self.folder = DATA / "jobs" / self.id
		self.file = self.folder / "replay.mp4"
		self.picture, self.sound = self.folder / "picture.mp4", self.folder / "sound.wav"
		self.folder.mkdir(parents=True)
		(self.folder / "replay.yrpX").write_bytes(replay)
		self.processes = []

	def start(self, command, **options):
		process = subprocess.Popen(command, **options)
		self.processes.append(process)
		return process

	def make(self):
		began = time.monotonic()
		prepare()
		self.render(began + MAX_WORK)
		self.join(began + MAX_WORK)
		seconds = duration(self.file)
		self.cut = seconds >= MAX_SECONDS - 1
		full = self.file.stat().st_size
		if full > self.limit:
			self.shrink(seconds, began + MAX_WORK)
		log(self.id[:8], f"{seconds:.0f} s of video in {time.monotonic() - began:.0f} s, {full} bytes, sent {self.file.stat().st_size}")

	def render(self, end):
		number, ready = os.pipe()
		screen = self.start(["Xvfb", "-displayfd", str(ready), "-screen", "0", f"{SIZE}x24", "-nolisten", "tcp"],
		                    pass_fds=[ready], stderr=subprocess.DEVNULL)
		os.close(ready)
		with os.fdopen(number) as f:
			display = f.readline().strip()
		if not display:
			raise Failed(f"Xvfb ended with {screen.wait()}")
		frames, output = os.pipe()
		encoder = self.start(
			["ffmpeg", "-v", "error", "-y", "-f", "image2pipe", "-c:v", "ppm", "-framerate", str(FPS), "-i", "pipe:0", "-t", str(MAX_SECONDS),
			 "-pix_fmt", "yuv420p", "-c:v", "libx264", "-threads", "1", "-preset", "veryfast", "-crf", "26", self.picture],
			stdin=frames)
		os.close(frames)
		env = {"PATH": os.environ["PATH"], "HOME": str(WORK), "DISPLAY": f":{display}", "LIBGL_ALWAYS_SOFTWARE": "1", "LP_NUM_THREADS": "1"}
		env |= {k: v for k, v in os.environ.items() if k.lower() in ("https_proxy", "ssl_cert_file")}
		with open(self.folder / "client.log", "wb") as f:
			client = self.start(
				[GAME / "MASQPro", "-C", WORK, "-i-want-to-be-admin", "-render-replay", self.folder / "replay.yrpX", "-render-to", f"/dev/fd/{output}",
				 "-render-sound-to", self.sound],
				pass_fds=[output], env=env, stdin=subprocess.DEVNULL, stdout=f, stderr=f)
		os.close(output)
		# Either can end first: the client after the last frame, or ffmpeg at the longest video.
		code = client.wait(max(1, end - time.monotonic()))
		encoded = encoder.wait(120)
		if encoded != 0 or (code != 0 and (not self.picture.exists() or duration(self.picture) < MAX_SECONDS - 1)):
			lines = (self.folder / "client.log").read_text(errors="replace").splitlines()
			raise Failed(f"client {code}, ffmpeg {encoded}: {' | '.join(lines[-3:])}")
		screen.terminate()

	def join(self, end):
		"""Puts the sound into the video."""
		encoder = self.start(["ffmpeg", "-v", "error", "-y", "-i", self.picture, "-i", self.sound, "-map", "0:v", "-map", "1:a", "-c:v", "copy",
		                      "-c:a", "aac", "-b:a", str(SOUND_BITS), "-shortest", "-movflags", "+faststart", self.file])
		if encoder.wait(max(1, end - time.monotonic())) != 0:
			raise Failed("the sound failed")
		self.picture.unlink()

	def shrink(self, seconds, end):
		"""Encodes it again in two passes, with the bits that fit in the limit."""
		small = self.folder / "small.mp4"
		bits = self.limit * 8 / seconds
		sound, sound_options = (SOUND_BITS, []) if bits > 4 * SOUND_BITS else (24_000, ["-ac", "1"]) if bits > 130_000 else (12_000, ["-ac", "1", "-ar", "22050"])
		for part in (0.93, 0.8):
			rate = int(bits * part) - sound
			if rate < 10_000:
				raise Failed("it does not fit in the limit")
			# Few bits look better in fewer pixels and frames.
			size = ["-vf", f"fps={FPS // 2},scale=768:480", "-g", "300"] if rate < 110_000 else []
			for number in ("1", "2"):
				output = ["-an", "-f", "null", "/dev/null"] if number == "1" else [
					"-c:a", "aac", "-b:a", str(sound), *sound_options, "-shortest", "-movflags", "+faststart", small]
				encoder = self.start(["ffmpeg", "-v", "error", "-y", "-i", self.file, "-i", self.sound, "-map", "0:v", "-map", "1:a", *size,
				                      "-c:v", "libx264", "-threads", "1", "-preset", "veryfast", "-b:v", str(rate),
				                      "-pass", number, "-passlogfile", self.folder / "pass", *output])
				if encoder.wait(max(1, end - time.monotonic())) != 0:
					raise Failed("the smaller video failed")
			if small.stat().st_size <= self.limit:
				small.replace(self.file)
				return
		raise Failed("it does not fit in the limit")

	def stop(self):
		for process in self.processes:
			if process.poll() is None:
				process.kill()
				process.wait()

	def delete(self):
		shutil.rmtree(self.folder, ignore_errors=True)


class Videos:
	def __init__(self):
		self.lock = threading.Condition()
		self.all = {}
		self.waiting = []

	def add(self, replay, limit):
		with self.lock:
			self.clean()
			if len(self.waiting) >= MAX_WAITING:
				return None
			video = Video(replay, limit)
			self.all[video.id] = video
			self.waiting.append(video)
			self.lock.notify()
			return video

	def clean(self):
		for video in [v for v in self.all.values() if v.ended and time.monotonic() - v.ended > KEEP_SECONDS]:
			video.delete()
			del self.all[video.id]

	def answer(self, id):
		with self.lock:
			self.clean()
			video = self.all.get(id)
			if not video:
				return None
			before = 0
			if video in self.waiting:
				before = self.waiting.index(video) + any(v.state == "working" for v in self.all.values())
			return {"state": video.state, "before": before, "cut": video.cut}

	def work(self):
		while True:
			with self.lock:
				self.clean()
				if not self.waiting:
					self.lock.wait(60)
					continue
				video = self.waiting.pop(0)
				video.state = "working"
			state = "failed"
			try:
				video.make()
				state = "ready"
			except Exception as e:  # A replay can be anything, and the next one has to go on.
				log(video.id[:8], "failed:", str(e) if isinstance(e, Failed) else repr(e))
			video.stop()
			(video.folder / "replay.yrpX").unlink(missing_ok=True)
			with self.lock:
				video.state, video.ended = state, time.monotonic()


VIDEOS = Videos()


class Handler(BaseHTTPRequestHandler):
	timeout = 60

	def answer(self, status, value):
		body = json.dumps(value).encode()
		self.send_response(status)
		self.send_header("content-type", "application/json")
		self.send_header("content-length", str(len(body)))
		self.end_headers()
		self.wfile.write(body)

	def do_GET(self):
		found = re.fullmatch(r"/videos/([0-9a-f]{32})(/file)?", self.path)
		state = VIDEOS.answer(found[1]) if found else None
		if not state or (found[2] and state["state"] != "ready"):
			return self.answer(404, {"error": "not_found"})
		if not found[2]:
			return self.answer(200, state)
		with open(DATA / "jobs" / found[1] / "replay.mp4", "rb") as f:
			self.send_response(200)
			self.send_header("content-type", "video/mp4")
			self.send_header("content-length", str(os.fstat(f.fileno()).st_size))
			self.end_headers()
			shutil.copyfileobj(f, self.wfile)

	def do_POST(self):
		url = urlsplit(self.path)
		size, limit = self.headers.get("content-length", ""), parse_qs(url.query).get("limit", [""])[0]
		if url.path != "/videos":
			return self.answer(404, {"error": "not_found"})
		if not (size.isdecimal() and 0 < int(size) <= MAX_REPLAY and limit.isdecimal() and int(limit) > 0):
			return self.answer(400, {"error": "bad_request"})
		replay = self.rfile.read(int(size))
		if replay[:4] != b"yrpX":
			return self.answer(400, {"error": "bad_request"})
		video = VIDEOS.add(replay, int(limit))
		if video:
			self.answer(202, {"id": video.id})
		else:
			self.answer(503, {"error": "full"})

	def log_message(self, *args):
		pass


def main():
	port = int(os.environ.get("PORT", 8091))
	# Those of before a restart.
	shutil.rmtree(DATA / "jobs", ignore_errors=True)
	server = ThreadingHTTPServer(("", port), Handler)

	def end(*_):
		for video in list(VIDEOS.all.values()):
			video.stop()
		os._exit(0)
	signal.signal(signal.SIGTERM, end)
	signal.signal(signal.SIGINT, end)
	threading.Thread(target=VIDEOS.work, daemon=True).start()
	log(f"videos on port {port}")
	server.serve_forever()


if __name__ == "__main__":
	main()
