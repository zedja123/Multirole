#!/usr/bin/env python3
"""Tests util/vps/masqpro-names with replays made here, and with real ones if there are any.

  names_test.py [<folder "replays" of a server>...]
"""
import importlib.machinery
import importlib.util
import json
import lzma
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import time
from pathlib import Path

TOOL = Path(__file__).parents[2] / "util/vps/masqpro-names"
sys.dont_write_bytecode = True
loader = importlib.machinery.SourceFileLoader("names", str(TOOL))
N = importlib.util.module_from_spec(importlib.util.spec_from_loader("names", loader))
loader.exec_module(N)
PROPS = 93, 1 << 22
FILTERS = [dict(id=lzma.FILTER_LZMA1, lc=3, lp=0, pb=2, dict_size=PROPS[1])]


def field(name):
	return name.encode("utf-16-le").ljust(40, b"\0")


def replay(*teams):
	names = b"".join(struct.pack("<I", len(t)) + b"".join(map(field, t)) for t in teams)
	inside = struct.pack("<6I8xQ4Q", N.YRP, 0, 0x200, 0, len(names) + 9, 0, 1, 1, 2, 3, 4) + names + b"the decks"
	body = names + bytes(8) + b"".join(bytes((k,)) + struct.pack("<I", len(m)) + m for k, m in ((4, b"start"), (90, field("ana")), (231, inside)))
	return struct.pack("<6IBI3xQ32x", N.YRPX, 0, 0x201, 5, len(body), 0, *PROPS, 1) + lzma.compress(body, lzma.FORMAT_RAW, filters=FILTERS)


def body(data):
	size = struct.unpack_from("<I", data, 16)[0]
	filters = [dict(id=lzma.FILTER_LZMA1, lc=data[24] % 9, lp=data[24] // 9 % 5, pb=data[24] // 45, dict_size=struct.unpack_from("<I", data, 25)[0])]
	return lzma.LZMADecompressor(lzma.FORMAT_RAW, filters=filters).decompress(data[72:], size)


def main():
	data = replay(["ana"], ["Bot Maliss"])
	new = N.hide(data, {"Bot Maliss"})
	want = replay(["Player 1"], ["Bot Maliss"])
	assert new[:72] == data[:72] and body(new) == body(want), "only the names change, not the same text elsewhere"
	assert N.hide(new, {"Bot Maliss"}) is new
	assert body(N.hide(replay(["ana", "Bot x", "bia"], []))) == body(replay(["Player 1", "Player 2", "Player 3"], []))
	print("ok     names")

	root = Path(tempfile.mkdtemp(prefix="names_test."))
	folder = root / "test/replays"
	(folder / "bots").mkdir(parents=True)
	(folder / "bots/2.json").write_text(json.dumps({"players": [{"bot": None}, {"bot": "Bot Maliss"}]}))
	old = time.time() - 91 * 86400
	for number, age in (1, 0), (2, 0), (3, 80), (10, 90), (11, 90.5):
		(folder / f"{number}.yrpX").write_bytes(data)
		os.utime(folder / f"{number}.yrpX", (old + age * 86400,) * 2)
	(folder / "1.yrpX").write_bytes(data[:90])
	os.utime(folder / "1.yrpX", (old, old))
	run = lambda *a: subprocess.run([TOOL, *map(str, a)], env=dict(os.environ, MASQPRO_ROOT=str(root)), capture_output=True, text=True)
	names = lambda n: [x for x in ("ana", "Player 1", "Bot Maliss", "Player 2") if field(x) in body((folder / f"{n}.yrpX").read_bytes())[:88]]
	r = run()
	assert r.returncode == 1 and "1.yrpX" in r.stderr and "1 replays could not" in r.stderr, r
	assert "out of 1 replays" in r.stdout and not (folder / "names-hidden").exists(), r
	assert names(2) == ["Player 1", "Bot Maliss"] and names(3) == names(10) == ["ana", "Bot Maliss"]
	assert abs((folder / "2.yrpX").stat().st_mtime - old) < 1
	(folder / "1.yrpX").write_bytes(data)
	for number in 1, 3:
		os.utime(folder / f"{number}.yrpX", (old, old))
	r = run()
	assert r.returncode == 0 and "out of 2 replays" in r.stdout and (folder / "names-hidden").read_text() == "3\n", r
	assert names(1) == names(3) == ["Player 1", "Player 2"] and names(10) == ["ana", "Bot Maliss"]
	r = run()
	assert (r.returncode, r.stdout, r.stderr) == (0, "", ""), r
	print("ok     only old replays, a broken one is reported and tried again")

	out = root / "one.yrpX"
	assert run(folder / "10.yrpX", out, "Bot Maliss").returncode == 0 and body(out.read_bytes()) == body(want)
	assert run(folder / "10.yrpX", out).returncode == 1 and names(10) == ["ana", "Bot Maliss"]
	print("ok     one replay into a new file")
	shutil.rmtree(root)

	for f in (f for a in sys.argv[1:] for f in Path(a).glob("*.yrpX")):
		data = f.read_bytes()
		new = N.hide(data)
		assert len(body(new)) == len(body(data)) and N.hide(new) is new, f
		print(f"ok     {f}: {len(data)} bytes, now {len(new)}")


if __name__ == "__main__":
	main()
