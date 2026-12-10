# SPDX-License-Identifier: GPL-3.0-or-later
"""Start a set: an empty place ready for Loranze Agent to build in (Loranze's core runs this in a Blender with no window).

    blender -b --factory-startup --python new_set.py -- <item dir> [<style dir>]

<item dir>/item.json names the set. Writes item.blend: a camera at a character's eye height, a sun, a sky, a ground,
and a stand-in for a character's size (hidden in renders). The frame size, the speed and the characters' height are
the style's (<style dir>/design.json: format.fps, characters.height_m), so any style brings its own; the frame is the
video's setting (9:16 here unless a resolution is given).
"""
import json
import math
import os
import sys

import bpy

item_dir = sys.argv[sys.argv.index("--") + 1]
item = json.load(open(os.path.join(item_dir, "item.json")))
args = sys.argv[sys.argv.index("--") + 1:]
design = {}
if len(args) > 1 and os.path.exists(os.path.join(args[1], "design.json")):
    design = json.load(open(os.path.join(args[1], "design.json")))
fmt = design.get("format") or {}
res = fmt.get("resolution") or [1080, 1920]
fps = int(fmt.get("fps") or 24)
height = float((design.get("characters") or {}).get("height_m") or 2.0)
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.name = item["name"]
sc.render.resolution_x, sc.render.resolution_y = int(res[0]), int(res[1])
sc.render.fps = fps
sc.frame_start, sc.frame_end = 1, fps * 3
engines = {e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items}
sc.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engines else "BLENDER_EEVEE"
sc.view_settings.view_transform = "AgX" if "AgX" in [t.identifier for t in sc.view_settings.bl_rna.properties["view_transform"].enum_items] else "Filmic"

col = bpy.data.collections.new("Set")
sc.collection.children.link(col)


def put(ob, role):
    col.objects.link(ob)
    ob["loranze_role"] = role
    ob["loranze_role_source"] = "set"
    return ob


me = bpy.data.meshes.new("Ground")
s = 30
me.from_pydata([(-s, -s, 0), (s, -s, 0), (s, s, 0), (-s, s, 0)], [], [(0, 1, 2, 3)])
mat = bpy.data.materials.new("Ground")
mat.use_nodes = True
mat.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = (0.35, 0.33, 0.3, 1)
me.materials.append(mat)
put(bpy.data.objects.new("Ground", me), "set")

sun = bpy.data.lights.new("Sun", "SUN")
sun.energy, sun.angle = 3.5, math.radians(6)
o = put(bpy.data.objects.new("Sun", sun), "light")
o.rotation_euler = (math.radians(55), 0, math.radians(-35))

cam = bpy.data.cameras.new("Camera")
cam.sensor_fit, cam.lens = "VERTICAL", 35
o = put(bpy.data.objects.new("Camera", cam), "camera")
o.location = (0, -9, height * 0.7)
o.rotation_euler = (math.radians(86), 0, 0)
sc.camera = o

world = bpy.data.worlds.new("Sky")
world.use_nodes = True
bg = world.node_tree.nodes["Background"]
bg.inputs["Color"].default_value = (0.45, 0.65, 0.95, 1)
bg.inputs["Strength"].default_value = 1.0
sc.world = world

# a character's size, to build to (the style's character height; not rendered)
stand = bpy.data.objects.new("Character size (not rendered)", None)
stand.empty_display_type = "SINGLE_ARROW"
stand.empty_display_size = height
put(stand, "helper")
stand.hide_render = True

tmp = os.path.join(item_dir, "item.blend.tmp")
bpy.ops.wm.save_as_mainfile(filepath=tmp, compress=True)
os.replace(tmp, os.path.join(item_dir, "item.blend"))
print("LORANZE_BUILT", json.dumps({"set": item["id"]}))
