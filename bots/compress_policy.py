"""Stores the weights of trained policies in 8 bits: compress_policy.py <policy.onnx>...

The search asks the policy at every step, and that is nearly all of its time. This makes it about twice as fast.
The policy decides very nearly the same: another first choice in about 1 of 100 positions.
"""
import hashlib
import json
import sys
from pathlib import Path

import onnx
from onnxruntime.quantization import QuantType, quantize_dynamic

for path in map(Path, sys.argv[1:]):
	model = onnx.load(path)
	# The export writes the weights as nodes, and only initializers can be compressed.
	nodes = []
	for node in model.graph.node:
		if node.op_type == "Constant" and node.attribute[0].name == "value":
			node.attribute[0].t.name = node.output[0]
			model.graph.initializer.append(node.attribute[0].t)
		else:
			nodes.append(node)
	del model.graph.node[:]
	model.graph.node.extend(nodes)
	before = path.stat().st_size
	quantize_dynamic(model, path, op_types_to_quantize=["MatMul", "Gemm"], per_channel=True, weight_type=QuantType.QInt8)
	after = path.stat().st_size
	print(f"{path}: {before} to {after} bytes")
	if after > before / 2:
		sys.exit("The weights were not compressed.")
	# The export's list of its files.
	manifest = path.with_name("manifest.json")
	content = json.loads(manifest.read_text())
	content["outputs"][path.name] = hashlib.sha256(path.read_bytes()).hexdigest()
	manifest.write_text(json.dumps(content, indent=2) + "\n")
