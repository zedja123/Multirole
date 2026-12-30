"""Makes the text vectors of custom cards for the bots: embed_texts.py <decklight> <ZedjaCustomCards> <known.npz> <out.npz>

Takes the custom cards that <known.npz> (cards.npz of wiccanthrope.tar.xz) does not have. Run it by hand after a text changes,
with sentence-transformers installed; the image only joins the result (join_cards.py).
"""
import sys
from pathlib import Path

decklight, cards, known, out = map(Path, sys.argv[1:])
sys.path.insert(0, str(decklight / "src"))

import numpy as np
from decklight.cards import embed
from sentence_transformers import SentenceTransformer

texts = embed.card_texts(sorted(cards.glob("*.cdb")))
have = np.load(known)
codes = sorted(set(texts) - set(have["codes"].tolist()))
embed.card_texts = lambda: texts
# Cards that are in both: vectors far from the known ones mean another model, or a text that changed since. Usual: 0.997 to 1.
both = sorted(set(texts) & set(have["codes"].tolist()))
# In 32 bits, because a processor computes the 16 bits of this model too roughly.
model = SentenceTransformer(embed.MODEL, device="cpu", truncate_dim=have["card"].shape[1], model_kwargs={"dtype": "float32"})
embed.build(codes=codes + both, encode=lambda part: model.encode(part, normalize_embeddings=True), tag="all", out_dir=out.parent)
made = np.load(out.parent / "all.npz")
row = {int(c): i for i, c in enumerate(made["codes"])}
old = {int(c): i for i, c in enumerate(have["codes"])}
for c in both:
	alike = float(made["card"][row[c]].astype("f4") @ have["card"][old[c]].astype("f4"))
	if alike < 0.99:
		print("changed since:", c, texts[c][0], round(alike, 3))
keep = [row[c] for c in codes]
np.savez_compressed(out, **{k: v[keep] if len(v.shape) and len(v) == len(row) else v for k, v in made.items()})
(out.parent / "all.npz").unlink()
print(len(both), "known;", len(codes), "new:", ", ".join(f"{c} {texts[c][0]}" for c in codes))
