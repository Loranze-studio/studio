# SPDX-License-Identifier: GPL-3.0-or-later
# The toon-shorts style's 3D body, built in a real hidden Blender: the head (ball, hair, cap, face) is laid on its own
# ball only, never also onto the body (that made black spikes where they meet), and a face mark of several colours
# keeps them at different depths (else eyes and teeth render as a speckled mix). mend() fixes an older build.
import json
import os
import subprocess
import tempfile
import unittest

from test_bridge import find_blender

HERE = os.path.dirname(os.path.abspath(__file__))
STYLE = os.path.join(os.path.dirname(os.path.dirname(HERE)), "styles", "toon-shorts")

SCRIPT = r"""
import bpy, importlib.util, json, sys
def load(name, f):
    s = importlib.util.spec_from_file_location(name, f); m = importlib.util.module_from_spec(s); sys.modules[name] = m; s.loader.exec_module(m); return m
ch = load("loranze_character", %(style)r + "/character.py")
b3 = sys.modules.get("loranze_body3d") or load("loranze_body3d", %(style)r + "/body3d.py")
bpy.ops.wm.read_factory_settings(use_empty=True)
ch.stage()
root = ch.build({"id": "t", "name": "Tester", "build": "slim", "hair": {"style": "side"}, "outfit": "shirt",
                 "shirt": {"colour": "#6b4a2b", "details": ["buttons"]}, "extras": ["cap"]})
bean = next(o for o in root.children_recursive if o.name.startswith("Body.Bean"))
head = b3.part(root, "Head")
def wrapped_on_bean():
    return sorted(o.name for o in head.children_recursive for m in o.modifiers if m.type == "SHRINKWRAP" and m.target == bean)
def unlayered():
    return sorted(o.name for o in root.children_recursive if o.type == "MESH" and "LayOn" in o.modifiers
                  and len(o.data.materials) > 1 and "Layers" not in o.modifiers)
out = {"on_bean": wrapped_on_bean(), "unlayered": unlayered()}
ring = next(o for o in root.children_recursive if o.name.startswith("Eyes_ring"))
out["ring_layers"] = ring.modifiers["Layers"].strength if "Layers" in ring.modifiers else None
# an older build: the head laid onto the bean too, colours at one depth; mend() fixes it
hair = next(o for o in head.children_recursive if o.name.startswith("Hair") and o.type == "MESH")
m = hair.modifiers.new("LayOn.001", "SHRINKWRAP"); m.target = bean
ring.modifiers.remove(ring.modifiers["Layers"])
out["mended"] = b3.mend(root)
out["after"] = {"on_bean": wrapped_on_bean(), "unlayered": unlayered()}
out["again"] = b3.mend(root)
print("OUT " + json.dumps(out))
"""


@unittest.skipUnless(find_blender(), "Blender isn't installed")
class ToonBodyTest(unittest.TestCase):
    def test_head_and_face_marks(self):
        with tempfile.TemporaryDirectory() as d:
            f = os.path.join(d, "t.py")
            with open(f, "w") as fh:
                fh.write(SCRIPT % {"style": STYLE})
            r = subprocess.run([find_blender(), "-b", "--factory-startup", "--python-exit-code", "1", "--python", f],
                               capture_output=True, text=True, timeout=300)
            line = next((l for l in r.stdout.splitlines() if l.startswith("OUT ")), None)
            self.assertIsNotNone(line, r.stdout[-2000:] + r.stderr[-2000:])
            out = json.loads(line[4:])
        self.assertEqual(out["on_bean"], [])                 # nothing of the head is laid onto the body
        self.assertEqual(out["unlayered"], [])               # every mark of several colours is layered
        self.assertLess(out["ring_layers"], 0)               # towards the front (-Y)
        self.assertEqual(out["mended"], {"unwrapped": 1, "layered": 1})
        self.assertEqual(out["after"], {"on_bean": [], "unlayered": []})
        self.assertEqual(out["again"], {"unwrapped": 0, "layered": 0})


if __name__ == "__main__":
    unittest.main()
