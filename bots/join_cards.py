"""Adds the texts of the custom cards to those of the official ones: join_cards.py <official.npz> <custom.npz>... <out.npz>

A card that is in more than one file keeps the first. The bot finds a card by binary search, so the result is in the order of the codes.
"""
import sys

import numpy as np

joined = dict(np.load(sys.argv[1]))
for name in sys.argv[2:-1]:
	custom = np.load(name)
	new = ~np.isin(custom["codes"], joined["codes"])
	joined = {k: np.concatenate([v, custom[k][new]]) if k in custom and len(v.shape) else v for k, v in joined.items()}
order = np.argsort(joined["codes"])
np.savez_compressed(sys.argv[-1], **{k: v[order] if len(v.shape) and len(v) == len(order) else v for k, v in joined.items()})
