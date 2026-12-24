"""Adds the texts of the custom cards to those of the official ones: join_cards.py <official.npz> <custom.npz> <out.npz>"""
import sys

import numpy as np

official, custom = np.load(sys.argv[1]), np.load(sys.argv[2])
new = ~np.isin(custom["codes"], official["codes"])
np.savez_compressed(sys.argv[3], **{k: np.concatenate([official[k], custom[k][new]]) if k in custom else official[k] for k in official})
