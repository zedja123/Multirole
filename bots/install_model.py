#!/usr/bin/env python3
"""Installs trained models beside the image, so that a new bot needs no new image. See README.md.

  install_model.py install <models> <bot> <source>                     <source>: a "server" folder of masqpro-models
  install_model.py back <models> <bot>                                 To the version before. Again: forward
  install_model.py list <models>
  install_model.py approved <file> <server>                            Reads approved.json of masqpro-models
  install_model.py refresh <models>                                    Builds again what was made with another image

<models>/<bot>/<version>/ has the files as they came (source/), what the bot plays with (net/, cards.npz) and stamp.json.
<models>/<bot>/current and previous are links to a version.
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).parent
DECKLIGHT = Path(os.environ.get("DECKLIGHT", "/decklight"))
POLICY = "policy.onnx", "card_proj.onnx", "unknown.npy"
VALUE = "value.onnx", "card_proj_value.onnx", "unknown_value.npy"  # Its own, for the search. All or none.
BOT_ID = re.compile(r"[a-z0-9]+(-[a-z0-9]+)*")


def sha256(path):
	h = hashlib.sha256()
	with path.open("rb") as f:
		while part := f.read(1 << 20):
			h.update(part)
	return h.hexdigest()


def base_stamp():
	"""Tells apart the images: what is built here depends on their engine, nets and card texts."""
	files = [DECKLIGHT / "VERSION", DECKLIGHT / "cards.npz", *sorted((DECKLIGHT / "nets/base").iterdir())]
	return hashlib.sha256("".join(sha256(f) for f in files if f.is_file()).encode()).hexdigest()[:16]


def bot_name(bot):
	"""The name of a bot that the image does not have. Players see "Bot <name>"."""
	return bot.replace("-", " ").title()[:15].strip()


def verify(source):
	"""The files of the model, if SHA256SUMS has all of them and they are as it says."""
	sums = {}
	for line in (source / "SHA256SUMS").read_text().splitlines():
		digest, name = line.split(maxsplit=1)
		sums[name.lstrip("*")] = digest
	value = [f for f in VALUE if (source / f).exists()]
	if value and len(value) != len(VALUE):
		sys.exit(f"The value net is incomplete: it has only {', '.join(value)}.")
	files = [*POLICY, "cards.npz", *value] + ["deck.ydk"] * (source / "deck.ydk").exists()
	for name in files:
		path = source / name
		if path.is_symlink() or not path.is_file():
			sys.exit(f"{name} is missing.")
		if sums.get(name) != sha256(path):
			sys.exit(f"{name} is not as SHA256SUMS says.")
	return [*files, "SHA256SUMS"]


def join_cards(official, custom, out):
	"""The card texts of the image, where those of the model come first, in the order of the codes."""
	import numpy as np
	joined, own = dict(np.load(official)), np.load(custom)
	rows = len(joined["codes"])
	keep = ~np.isin(joined["codes"], own["codes"])
	for k, v in joined.items():
		if v.ndim and len(v) == rows:
			joined[k] = np.concatenate([v[keep], own[k]])
	order = np.argsort(joined["codes"])
	np.savez_compressed(out, **{k: v[order] if v.ndim and len(v) == len(order) else v for k, v in joined.items()})


def check_nets(net):
	"""The engine of this image can read each net."""
	import onnxruntime
	graphs = json.loads((net / "manifest.json").read_text())["graphs"]
	for name, graph in graphs.items():
		session = onnxruntime.InferenceSession(net / f"{name}.onnx", providers=["CPUExecutionProvider"])
		got = {x.name for x in session.get_inputs()}
		if not got <= set(graph["inputs"]):
			sys.exit(f"{name}.onnx wants inputs that this image does not give: {', '.join(sorted(got - set(graph['inputs'])))}")


def build(version, stamp):
	"""Makes net/ and cards.npz from source/. Nothing of the version changes if that fails."""
	source, work = version / "source", version / "work"
	shutil.rmtree(work, ignore_errors=True)
	shutil.copytree(DECKLIGHT / "nets/base", work / "net")
	for name in (*POLICY, *VALUE):
		if (source / name).exists():
			shutil.copyfile(source / name, work / "net" / name)
	# It also writes the sum of the compressed policy in the manifest.
	subprocess.run([sys.executable, HERE / "compress_policy.py", work / "net/policy.onnx"], check=True)
	manifest = work / "net/manifest.json"
	content = json.loads(manifest.read_text())
	for name in content["outputs"]:
		if (source / name).exists() and name != "policy.onnx":
			content["outputs"][name] = sha256(work / "net" / name)
	manifest.write_text(json.dumps(content, indent=2) + "\n")
	join_cards(DECKLIGHT / "cards.npz", source / "cards.npz", work / "cards.npz")
	check_nets(work / "net")
	shutil.rmtree(version / "net", ignore_errors=True)
	(work / "net").rename(version / "net")
	(work / "cards.npz").replace(version / "cards.npz")
	work.rmdir()
	(version / "stamp.json").write_text(json.dumps({"base": stamp}) + "\n")


def linked(folder, link):
	path = folder / link
	return os.readlink(path) if path.is_symlink() else None


def point(folder, link, version):
	"""Sets or removes a link in one step, because the bots read it meanwhile."""
	if version is None:
		(folder / link).unlink(missing_ok=True)
		return
	new = folder / f".{link}"
	new.unlink(missing_ok=True)
	new.symlink_to(version)
	new.replace(folder / link)


def install(models, bot, source):
	if not BOT_ID.fullmatch(bot) or len(bot) > 30:
		sys.exit("The id of a bot has small letters, digits and hyphens, 30 at most.")
	image = {b["id"] for b in json.loads((HERE / "bots.json").read_text())["bots"]}
	files = verify(source)
	version = sha256(source / "SHA256SUMS")[:12]  # The same files are the same version.
	folder = models / bot
	old = linked(folder, "current")
	if bot not in image and "deck.ydk" not in files and not (old and (folder / old / "source/deck.ydk").exists()):
		sys.exit(f"The image has no bot \"{bot}\", so its model needs a deck.ydk.")
	target = folder / version
	(target / "source").mkdir(parents=True, exist_ok=True)
	for name in files:
		shutil.copyfile(source / name, target / "source" / name)
	# A new model of an installed bot keeps its deck unless it brings another one.
	if old and old != version and "deck.ydk" not in files and (folder / old / "source/deck.ydk").exists():
		shutil.copyfile(folder / old / "source/deck.ydk", target / "source/deck.ydk")
	try:
		build(target, base_stamp())
	except BaseException:
		if version not in (old, linked(folder, "previous")):
			shutil.rmtree(target)
			if not any(folder.iterdir()):
				folder.rmdir()
		raise
	if old != version:
		point(folder, "previous", old)
		point(folder, "current", version)
	keep = {linked(folder, "current"), linked(folder, "previous")}
	for f in folder.iterdir():
		if f.is_dir() and not f.is_symlink() and f.name not in keep:
			shutil.rmtree(f)
	before = linked(folder, "previous") or ("the one of the image" if bot in image else "no bot")
	print(f"Installed \"{bot}\" {version}. Before: {before}.")


def back(models, bot):
	folder = models / bot
	if not BOT_ID.fullmatch(bot) or not folder.is_dir():
		sys.exit(f"Nothing was installed for \"{bot}\".")
	current, previous = linked(folder, "current"), linked(folder, "previous")
	point(folder, "current", previous)
	point(folder, "previous", current)
	print(f"\"{bot}\" now: {previous or 'as in the image, if it has this bot'}. Before: {current or 'as in the image'}.")


def approved(file, server):
	"""A line "<bot> <folder> <commit>" for each model approved for this server. See README.md."""
	entries = json.loads(file.read_text()).get(server, {})
	for bot, entry in entries.items():
		folder, commit = entry["folder"], entry["commit"]
		# They become arguments of git and parts of paths.
		if not (BOT_ID.fullmatch(bot) and len(bot) <= 30 and BOT_ID.fullmatch(folder) and re.fullmatch(r"[0-9a-f]{40}", commit)):
			sys.exit(f"The entry of {bot!r} is wrong: it has a folder and the 40 characters of a commit.")
	for bot, entry in entries.items():
		print(bot, entry["folder"], entry["commit"])


def list_models(models):
	for folder in sorted(p for p in models.iterdir() if p.is_dir()):
		print(f"{folder.name}: {linked(folder, 'current') or 'not used'}, before {linked(folder, 'previous') or 'none'}")


def refresh(models):
	"""Run before the bots of a new image start. A version that fails stays unused."""
	stamp, failed = base_stamp(), False
	for folder in (p for p in models.iterdir() if p.is_dir()):
		for name in {linked(folder, "current"), linked(folder, "previous")} - {None}:
			version = folder / name
			try:
				if json.loads((version / "stamp.json").read_text())["base"] != stamp:
					print(f"Building {folder.name} {name} again for this image.", flush=True)
					build(version, stamp)
			except (Exception, SystemExit) as e:
				print(f"{folder.name} {name}: {e}", file=sys.stderr)
				failed = True
	if failed:
		sys.exit(1)


def main():
	parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
	parser.add_argument("command", choices=["install", "back", "list", "refresh", "approved"])
	parser.add_argument("models", type=Path)
	parser.add_argument("bot", nargs="?")
	parser.add_argument("source", nargs="?", type=Path)
	a = parser.parse_args()
	if a.command == "approved":
		approved(a.models, a.bot or "")  # Here: <file> <server>.
	elif a.command == "install":
		if not (a.bot and a.source):
			parser.error("install needs <bot> <source>")
		install(a.models, a.bot, a.source)
	elif a.command == "back":
		back(a.models, a.bot or "")
	elif a.command == "list":
		list_models(a.models)
	else:
		refresh(a.models)


if __name__ == "__main__":
	main()
