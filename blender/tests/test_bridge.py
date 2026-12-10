# SPDX-License-Identifier: GPL-3.0-or-later
# The bridge's commands end to end (the functions Loranze's core calls in Blender): a hidden Blender running
# bridge_main.py, a tiny scene built in the test, every command checked over the bridge's socket. Skipped (not failed)
# when no Blender is installed (LORANZE_BLENDER, else Loranze's own: ~/Loranze/.runtime, or Loranze.app's engine).
import json
import os
import secrets
import shutil
import socket
import struct
import subprocess
import sys
import tempfile
import unittest
import zlib

HERE = os.path.dirname(os.path.abspath(__file__))


def find_blender():
    rt = os.path.join(os.path.expanduser("~"), "Loranze", ".runtime")
    for b in (os.environ.get("LORANZE_BLENDER"), os.path.join(rt, "Blender.app", "Contents", "MacOS", "Blender"),
              os.path.join(rt, "blender", "blender"), "/Applications/Loranze.app/Contents/MacOS/engine"):
        if b and os.path.exists(b):
            return b
    return None


BUILD = """
import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.resolution_x, sc.render.resolution_y = 320, 180
def mat(name, rgba):
    m = bpy.data.materials.new(name); m.use_nodes = True
    m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = rgba
    return m
bpy.ops.mesh.primitive_plane_add(size=20); g = bpy.context.object; g.name = "Ground"
bpy.ops.mesh.primitive_cube_add(location=(-1.6, 0, 1)); c = bpy.context.object; c.name = "Crate"; c.data.materials.append(mat("Red", (1, 0, 0, 1)))
bpy.ops.mesh.primitive_uv_sphere_add(location=(1.6, 0, 1)); s = bpy.context.object; s.name = "Ball"; s.data.materials.append(mat("Blue", (0, 0, 1, 1)))
bpy.ops.object.camera_add(location=(0, -9, 2.2), rotation=(1.45, 0, 0)); sc.camera = bpy.context.object
bpy.ops.object.light_add(type="SUN", location=(0, 0, 10))
bpy.ops.wm.save_as_mainfile(filepath=%s)
"""


def read_png(f):
    """RGBA pixels of a PNG Blender wrote (8-bit RGBA, filters 0-4): (w, h, at(x, y) -> hex or None)."""
    with open(f, "rb") as fh:
        d = fh.read()
    i, w, h, idat = 8, 0, 0, b""
    while i < len(d):
        n, t = struct.unpack(">I", d[i:i + 4])[0], d[i + 4:i + 8]
        c = d[i + 8:i + 8 + n]
        if t == b"IHDR":
            w, h = struct.unpack(">II", c[:8])
        if t == b"IDAT":
            idat += c
        i += 12 + n
    raw, bpp = zlib.decompress(idat), 4
    stride = w * bpp
    px = bytearray(h * stride)
    for y in range(h):
        f_, row = raw[y * (stride + 1)], raw[y * (stride + 1) + 1:(y + 1) * (stride + 1)]
        for x in range(stride):
            a = px[y * stride + x - bpp] if x >= bpp else 0
            b = px[(y - 1) * stride + x] if y else 0
            c = px[(y - 1) * stride + x - bpp] if x >= bpp and y else 0
            p = a + b - c
            pa, pb, pc = abs(p - a), abs(p - b), abs(p - c)
            pred = (0, a, b, (a + b) >> 1, a if pa <= pb and pa <= pc else b if pb <= pc else c)[f_]
            px[y * stride + x] = (row[x] + pred) & 255

    def at(x, y):
        o = (y * w + x) * 4
        return None if px[o + 3] == 0 else px[o:o + 3].hex()
    return w, h, at


class Client:
    def __init__(self, port, token):
        self.s = socket.create_connection(("127.0.0.1", port), timeout=120)
        self.f = self.s.makefile("rw")
        self.n = 0
        self.hello = self.call_raw("hello", {"token": token})

    def call_raw(self, method, params=None):
        self.n += 1
        self.f.write(json.dumps({"id": self.n, "method": method, "params": params or {}}) + "\n")
        self.f.flush()
        line = self.f.readline()
        return json.loads(line) if line else {"error": {"message": "closed"}}

    def call(self, method, **params):
        r = self.call_raw(method, params)
        if "error" in r:
            raise RuntimeError(r["error"]["message"])
        return r["result"]

    def close(self):
        self.f.close()
        self.s.close()


@unittest.skipUnless(find_blender(), "Blender isn't installed")
class Bridge(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.dir = tempfile.mkdtemp(prefix="loranze-bridge-")
        cls.shot = os.path.join(cls.dir, "shot.blend")
        cls.token = secrets.token_hex(24)
        env = {k: v for k, v in os.environ.items() if not k.startswith("LORANZE_")}
        cls.proc = subprocess.Popen([find_blender(), "--background", "--factory-startup", "--python", os.path.join(HERE, "..", "bridge_main.py"),
                                     "--", "--port", "0", "--token", cls.token], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL, env=env)
        for raw in cls.proc.stdout:
            line = raw.decode("utf-8", "replace")
            if line.startswith("LORANZE_BRIDGE_READY port="):
                cls.port = int(line.split("=")[1])
                break
        else:
            raise RuntimeError("the bridge didn't start")
        cls.b = Client(cls.port, cls.token)
        cls.b.call("run_python", code=BUILD % json.dumps(cls.shot))
        cls.b.call("open", path=cls.shot)

    @classmethod
    def tearDownClass(cls):
        try:
            cls.b.call_raw("shutdown")
            cls.b.close()
            cls.proc.wait(20)
        except Exception:
            cls.proc.kill()
        cls.proc.stdout.close()
        shutil.rmtree(cls.dir, ignore_errors=True)

    def manifest(self):
        return self.b.call("manifest")

    def obj(self, m, oid):
        o = next((x for x in m["objects"] if x["id"] == oid), None)
        self.assertIsNotNone(o, f"no {oid}")
        return o

    def test_1_refuses_without_token(self):
        c = Client(self.port, "wrong")
        self.assertIn("error", c.hello)
        c.close()

    def test_2_ids_and_roles(self):
        m = self.manifest()
        by = {o["name"]: o for o in m["objects"]}
        self.assertEqual(by["Crate"]["id"], "crate")
        self.assertEqual(by["Crate"]["role"], "prop")
        self.assertEqual(by["Camera"]["role"], "camera")
        self.assertEqual(m["scene"]["camera"], by["Camera"]["id"])
        self.assertEqual(by["Crate"]["materials"][0]["color"], [1, 0, 0, 1])
        self.assertEqual(by["Ground"]["role"], "set")
        self.assertEqual(by["Sun"]["role"], "light")
        self.assertEqual(by["Crate"]["role_source"], "guess")
        self.assertEqual(m["collections"]["name"], "Scene Collection")
        self.assertIn("crate", m["collections"]["objects"])
        self.b.call("set", id="crate", role="set")   # a role given on purpose stays, and is never guessed again
        again = self.obj(self.manifest(), "crate")
        self.assertEqual([again["role"], again["role_source"]], ["set", "set"])
        self.b.call("set", id="crate", role="prop")

    def test_3_rename_keeps_id(self):
        self.b.call("set", id="crate", name="Wooden crate")
        self.assertEqual(self.obj(self.manifest(), "crate")["name"], "Wooden crate")

    def test_4_changes_only_that_object(self):
        before = self.manifest()
        self.b.call("set", id="ball", color=[0, 1, 0])
        after = self.manifest()
        was = {o["id"]: json.dumps(o, sort_keys=True) for o in before["objects"]}
        changed = [o for o in after["objects"] if json.dumps(o, sort_keys=True) != was.get(o["id"])]
        self.assertEqual([o["id"] for o in changed], ["ball"])
        self.assertEqual(changed[0]["materials"][0]["color"], [0, 1, 0, 1])

    def test_5_undo_to_snapshot(self):
        self.b.call("save")
        n = self.b.call("snapshot")
        self.b.call("set", id="crate", location=[0, 0, 5])
        back = self.b.call("restore", n=n)
        self.assertEqual(self.obj(back, "crate")["location"], [-1.6, 0, 1])

    def test_6_keyframes_and_length(self):
        b = self.b
        b.call("set_range", start=1, end=48)
        b.call("frame", n=1)
        b.call("key_insert", id="ball", what=["position"])
        b.call("set", id="ball", location=[1.6, 0, 3])
        b.call("key_insert", id="ball", frame=24, what=["position"])
        anim = self.obj(self.manifest(), "ball")["animation"]
        self.assertEqual(anim["frames"], [1, 24])
        self.assertEqual(list(anim["groups"]), ["position"])
        b.call("key_move", id="ball", frame=24, to=36)
        self.assertEqual(self.obj(self.manifest(), "ball")["animation"]["frames"], [1, 36])
        b.call("frame", n=18)   # halfway between the keys: halfway up
        z = self.obj(self.manifest(), "ball")["location"][2]
        self.assertTrue(1.2 < z < 2.8, f"ball at z={z}")
        b.call("key_delete", id="ball", frame=36)
        self.assertEqual(self.obj(self.manifest(), "ball")["animation"]["frames"], [1])
        self.assertEqual(self.manifest()["scene"]["frame_end"], 48)

    def test_7_preview_knows_what_was_clicked(self):
        out = os.path.join(self.dir, "prev")
        self.b.call("render_preview", out_dir=out, size=320)
        with open(os.path.join(out, "ids.json")) as fh:
            table = json.load(fh)
        w, h, at = read_png(os.path.join(out, "ids.png"))

        def pick(x, y):
            c = at(x, y)
            return None if c is None else table.get(c)
        self.assertEqual(pick(round(w * 0.36), round(h * 0.5)), "crate")
        self.assertEqual(pick(round(w * 0.64), round(h * 0.5)), "ball")
        self.assertIsNone(pick(round(w * 0.5), 2))


if __name__ == "__main__":
    unittest.main()
