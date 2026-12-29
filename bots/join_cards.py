"""Adds the texts of the custom cards to those of the official ones: join_cards.py <official.npz> <custom.npz> <out.npz>

The bot finds a card by binary search, so the result is in the order of the codes.
"""
import sys

import numpy as np

official, custom = np.load(sys.argv[1]), np.load(sys.argv[2])
new = ~np.isin(custom["codes"], official["codes"])
joined = {k: np.concatenate([official[k], custom[k][new]]) if k in custom else official[k] for k in official}
order = np.argsort(joined["codes"])
np.savez_compressed(sys.argv[3], **{k: v[order] if len(v.shape) and len(v) == len(order) else v for k, v in joined.items()})
