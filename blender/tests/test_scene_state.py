# SPDX-License-Identifier: GPL-3.0-or-later
# blender/scene_state.py in a real hidden Blender: the time fence sees a change outside a shot's frames (a key, an
# unkeyed move, a constraint, a material) and not one inside them; a shot's fingerprint changes only when its own
# frames do; the camera check finds a whip that's too fast and a jittering lens. Skipped when Blender isn't installed.
import json
import os
import subprocess
import tempfile
import unittest

from test_bridge import find_blender

HERE = os.path.dirname(os.path.abspath(__file__))
BLENDER_DIR = os.path.dirname(HERE)

SCRIPT = r"""
import json, sys
sys.path.insert(0, %(dir)r)
import bpy
import scene_state as ss
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.frame_start, sc.frame_end = 1, 100
bpy.ops.mesh.primitive_cube_add(); c = bpy.context.object; c.name = "Crate"
m = bpy.data.materials.new("Red"); m.use_nodes = True; c.data.materials.append(m)
for f, x in ((1, 0), (50, 2), (100, 4)):
    c.location.x = x; c.keyframe_insert("location", index=0, frame=f)
bpy.ops.object.camera_add(location=(0, -10, 2)); cam = bpy.context.object; cam.name = "Scene camera"; sc.camera = cam
cam.rotation_euler = (1.4, 0, 0); cam.keyframe_insert("rotation_euler", frame=1); cam.keyframe_insert("rotation_euler", frame=40)
cam.rotation_euler = (1.4, 0, 3.0); cam.keyframe_insert("rotation_euler", frame=42)   # 170 degrees in 2 frames
for f, l in ((60, 35), (63, 50), (66, 35), (69, 50), (72, 35)):
    cam.data.lens = l; cam.data.keyframe_insert("lens", frame=f)

out = {}
outside = [f for f in range(1, 101, 3) if f < 30 or f > 60]
pinned = None
def fence():
    global pinned
    if pinned is not None:
        ss.hold(pinned, 30, 60)
    pinned = ss.pin(30, 60)
    return {"w": ss.sample(outside), "s": ss.still()}
def leaks(a, b):
    return [d["what"] for d in ss.diff(a["w"], b["w"])] + ss.still_diff(a["s"], b["s"])
shots = {"one": range(1, 30), "two": range(30, 61), "three": range(61, 101)}
def prints():
    return {k: ss.digest(v, with_still=False) for k, v in shots.items()}

p0 = prints()
b = fence()
fc = c.animation_data.action.fcurves[0]
fc.keyframe_points.insert(45, 1.0)             # inside 30..60
out["inside"] = leaks(b, fence())
changed = prints(); out["prints_inside"] = sorted(k for k in shots if changed[k] != p0[k])

b = fence()
fc.keyframe_points.insert(90, 9.0)             # outside
out["key_outside"] = leaks(b, fence())

b = fence()
bpy.ops.mesh.primitive_uv_sphere_add(); s = bpy.context.object; s.name = "Spray"
s.hide_render = True; s.keyframe_insert("hide_render", frame=29)
s.hide_render = False; s.keyframe_insert("hide_render", frame=35)
s.hide_render = True; s.keyframe_insert("hide_render", frame=58)
out["new_hidden_outside"] = leaks(b, fence())

b = fence()
bpy.ops.mesh.primitive_ico_sphere_add(location=(2, 0, 0)); tiny = bpy.context.object; tiny.name = "Tiny puff"
tiny.scale = (0.001, 0.001, 0.001)
out["tiny_new"] = leaks(b, fence())

b = fence()
con = c.constraints.new("LIMIT_LOCATION"); con.use_max_x = True; con.max_x = 1.0
out["constraint"] = leaks(b, fence())
c.constraints.remove(con)

bpy.ops.mesh.primitive_cone_add(location=(5, 0, 0)); k = bpy.context.object; k.name = "Still cone"
pinned = None
b = fence()
k.location.z = 3; k.keyframe_insert("location", index=2, frame=40)
k.location.z = 6; k.keyframe_insert("location", index=2, frame=50)
out["new_curve_held"] = leaks(b, fence())

b = fence()
m.node_tree.nodes["Principled BSDF"].inputs["Roughness"].default_value = 0.1
out["material"] = leaks(b, fence())

# the shot after isn't acted yet: what this turn ends with carries on (no snap back at frame hi+1)
bpy.ops.mesh.primitive_cube_add(location=(0, 0, 0)); r = bpy.context.object; r.name = "Runner"
p2 = ss.pin(30, 60, before=True, after=False)
r.location.x = 0; r.keyframe_insert("location", index=0, frame=35)
r.location.x = 5; r.keyframe_insert("location", index=0, frame=55)
ss.hold(p2, 30, 60)
sc.frame_set(90); out["carried"] = round(r.matrix_world.translation.x, 3)
sc.frame_set(10); out["held_before"] = round(r.matrix_world.translation.x, 3)
out["camera_keys_after"] = sorted(round(k.co.x) for k in cam.animation_data.action.fcurves[0].keyframe_points if k.co.x > 60)
out["camera"] = ss.camera_report(1, 100)
out["flips"] = ss.lens_flips(1, 100)
# a character: a top empty with its body as a child mesh, in front of the camera
bpy.ops.object.empty_add(location=(0, 0, 0)); top = bpy.context.object; top.name = "Hero.001"; top["loranze_role"] = "character"
bpy.ops.mesh.primitive_cube_add(size=0.5, location=(0, 0, 1)); body = bpy.context.object; body.parent = top
sc.camera.animation_data_clear(); sc.camera.location = (0, -10, 1); sc.camera.rotation_euler = (1.5708, 0, 0)
out["hero"] = ss.in_frame(["Hero"], 1, 9)
for name, f in (("s1-01", 1), ("s1-02", 30), ("s1-03", 61)):
    sc.timeline_markers.new(name, frame=f)
things = bpy.data.collections.new("s1-02 things"); sc.collection.children.link(things)
for c2 in list(s.users_collection): c2.objects.unlink(s)
things.objects.link(s)
out["summary"] = ss.summary()
print("RESULT " + json.dumps(out))
"""


@unittest.skipUnless(find_blender(), "Blender isn't installed")
class SceneStateTest(unittest.TestCase):
    def test_fence_prints_and_camera(self):
        with tempfile.TemporaryDirectory() as d:
            f = os.path.join(d, "t.py")
            with open(f, "w") as fh:
                fh.write(SCRIPT % {"dir": BLENDER_DIR})
            r = subprocess.run([find_blender(), "-b", "--factory-startup", "--python-exit-code", "1", "--python", f],
                               capture_output=True, text=True, timeout=180)
        line = next((l for l in r.stdout.splitlines() if l.startswith("RESULT ")), None)
        self.assertIsNotNone(line, r.stdout[-2000:] + r.stderr[-2000:])
        out = json.loads(line[7:])
        self.assertEqual(out["inside"], [])                       # a key inside the shot's frames: fine
        self.assertEqual(out["prints_inside"], ["two"])           # only that shot's fingerprint changed
        self.assertEqual(out["key_outside"], ["Crate"])           # a key outside: caught
        self.assertEqual(out["new_hidden_outside"], [])           # a new thing hidden outside: fine
        self.assertEqual(out["tiny_new"], [])                     # a new thing shrunk to nothing: fine
        self.assertIn("Crate", out["constraint"])                 # a constraint that works on every frame: caught
        self.assertEqual(out["hero"]["Hero"]["whole"], 1.0)   # found by its linked name, measured by its body
        self.assertEqual(out["carried"], 5.0)        # after an unacted shot: carries on from the turn's last key
        self.assertEqual(out["held_before"], 0.0)    # before (an acted shot): held where it was
        self.assertNotIn(61, out["camera_keys_after"])   # no pin at hi+1 when nothing after is acted
        self.assertEqual(out["new_curve_held"], [])               # a still thing keyed inside: held outside
        self.assertTrue(any(x.startswith("material Red") for x in out["material"]))
        self.assertTrue(any("fast turn at frames 41–42" in x for x in out["camera"]), out["camera"])   # the whip, measured
        self.assertEqual(out["flips"], 3)                                                            # the lens's back and forth
        summary = out["summary"]
        self.assertIn("s1-02 (frames 30–60)", summary)
        self.assertIn("made for it: \"Spray\", shows 35–", summary)
        self.assertRegex(summary, r"s1-03 \(frames 61–100\):\n  - \"Crate\": location \d+ keys")


BUILD = r"""
import bpy, sys
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.resolution_x, sc.render.resolution_y = 64, 64
sc.frame_start, sc.frame_end = 1, 8
bpy.ops.mesh.primitive_cube_add(); c = bpy.context.object; c.name = "Crate"
for f, x in ((1, 0), (8, 2)):
    c.location.x = x; c.keyframe_insert("location", index=0, frame=f)
bpy.ops.object.camera_add(location=(0, -10, 0), rotation=(1.5708, 0, 0)); sc.camera = bpy.context.object
if len(sys.argv) > sys.argv.index("--") + 2:   # the change: a splash seen only in frames 5..8
    bpy.ops.mesh.primitive_uv_sphere_add(location=(1, 0, 0)); s = bpy.context.object; s.name = "Splash"
    for f, h in ((1, True), (5, False)):
        s.hide_render = h; s.keyframe_insert("hide_render", frame=f)
bpy.ops.wm.save_as_mainfile(filepath=sys.argv[sys.argv.index("--") + 1])
"""


@unittest.skipUnless(find_blender(), "Blender isn't installed")
class RenderSceneTest(unittest.TestCase):
    def test_only_changed_shots_render_again(self):
        b = find_blender()
        with tempfile.TemporaryDirectory() as d:
            build, blend, spec = os.path.join(d, "build.py"), os.path.join(d, "scene.blend"), os.path.join(d, "render.json")
            with open(build, "w") as fh:
                fh.write(BUILD)
            with open(spec, "w") as fh:
                json.dump({"dir": d, "engine": "workbench", "quality": "draft",
                           "shots": [{"id": "a", "frames": [1, 4]}, {"id": "b", "frames": [5, 8]}]}, fh)

            def render():
                r = subprocess.run([b, "-b", blend, "--factory-startup", "--python", os.path.join(BLENDER_DIR, "render_scene.py"), "--", spec],
                                   capture_output=True, text=True, timeout=300)
                line = next((l for l in r.stdout.splitlines() if l.startswith("LORANZE_RENDERED ")), None)
                self.assertIsNotNone(line, r.stdout[-2000:] + r.stderr[-2000:])
                return json.loads(line[len("LORANZE_RENDERED "):])
            subprocess.run([b, "-b", "--factory-startup", "--python", build, "--", blend], capture_output=True, timeout=120)
            first = render()
            self.assertEqual((first["rendered"], first["reused"]), (["a", "b"], []))
            self.assertTrue(all(os.path.getsize(c) > 0 for c in first["clips"]))
            again = render()
            self.assertEqual((again["rendered"], again["reused"]), ([], ["a", "b"]))
            subprocess.run([b, "-b", "--factory-startup", "--python", build, "--", blend, "changed"], capture_output=True, timeout=120)
            changed = render()
            self.assertEqual((changed["rendered"], changed["reused"]), (["b"], ["a"]))



SIM = r"""
import bpy, sys
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene; sc.frame_start, sc.frame_end = 1, 6
bpy.ops.object.camera_add(location=(0, -6, 1), rotation=(1.5, 0, 0)); sc.camera = bpy.context.object
bpy.ops.mesh.primitive_cube_add(size=2); dom = bpy.context.object; dom.name = "Tank"
m = dom.modifiers.new("F", "FLUID"); m.fluid_type = "DOMAIN"; d = m.domain_settings
d.domain_type = "LIQUID"; d.resolution_max = 12; d.use_mesh = True; d.cache_type = "ALL"
d.cache_directory = "//cache/tank"; d.cache_frame_start, d.cache_frame_end = 1, 6
bpy.ops.mesh.primitive_cube_add(size=0.6, location=(0, 0, 0.3 if "moved" in sys.argv else 0.0)); w = bpy.context.object
m = w.modifiers.new("W", "FLUID"); m.fluid_type = "FLOW"; m.flow_settings.flow_type = "LIQUID"; m.flow_settings.flow_behavior = "GEOMETRY"
bpy.ops.wm.save_as_mainfile(filepath=sys.argv[sys.argv.index("--") + 1])
"""


@unittest.skipUnless(find_blender(), "Blender isn't installed")
class BakeTest(unittest.TestCase):
    def test_simulation_baked_once_and_again_when_changed(self):
        b = find_blender()
        with tempfile.TemporaryDirectory() as d:
            build, blend, spec = os.path.join(d, "sim.py"), os.path.join(d, "scene.blend"), os.path.join(d, "render.json")
            with open(build, "w") as fh:
                fh.write(SIM)
            with open(spec, "w") as fh:
                json.dump({"dir": d, "engine": "workbench", "quality": "draft", "shots": [{"id": "a", "frames": [1, 6]}]}, fh)

            def render():
                r = subprocess.run([b, "-b", blend, "--factory-startup", "--python", os.path.join(BLENDER_DIR, "render_scene.py"), "--", spec],
                                   capture_output=True, text=True, timeout=300)
                return [l.split()[-1] for l in r.stdout.splitlines() if l.startswith("LORANZE_BAKE ")]
            subprocess.run([b, "-b", "--factory-startup", "--python", build, "--", blend], capture_output=True, timeout=120)
            self.assertEqual(render(), ["baking", "done"])
            self.assertTrue(os.listdir(os.path.join(d, "cache", "tank", "data")))
            self.assertEqual(render(), ["reused"])
            subprocess.run([b, "-b", "--factory-startup", "--python", build, "--", blend, "moved"], capture_output=True, timeout=120)
            self.assertEqual(render(), ["baking", "done"])


if __name__ == "__main__":
    unittest.main()
