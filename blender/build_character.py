# SPDX-License-Identifier: GPL-3.0-or-later
"""Build one character from its look, in a Blender with no window (Loranze's core runs this; the live Blender is never
touched): the style's template makes it, then item.blend (the character in a plain studio) and thumb.png are written.

    blender -b --factory-startup --python build_character.py -- <item dir> <style dir>

<item dir>/item.json holds the look; the character's collection is named after the item's name.
"""
import importlib.util
import json
import os
import sys

import bpy

item_dir, style_dir = sys.argv[sys.argv.index("--") + 1:][:2]
item = json.load(open(os.path.join(item_dir, "item.json")))
spec = importlib.util.spec_from_file_location("loranze_character", os.path.join(style_dir, "character.py"))
template = importlib.util.module_from_spec(spec)
spec.loader.exec_module(template)

bpy.ops.wm.read_factory_settings(use_empty=True)
look = dict(item.get("look") or {}, id=item["id"], name=item["name"])
template.stage()
root = template.build(look)
root["loranze_item"] = item["id"]
root["loranze_version"] = item.get("version", 1)

sc = bpy.context.scene
sc.frame_start = sc.frame_end = 1
if hasattr(sc, "eevee"):
    sc.eevee.taa_render_samples = 24
sc.render.resolution_x, sc.render.resolution_y = 540, 960
sc.render.image_settings.file_format = "PNG"
sc.render.filepath = os.path.join(item_dir, "thumb.png")
bpy.ops.render.render(write_still=True)
sc.render.resolution_x, sc.render.resolution_y = 1080, 1920
if hasattr(sc, "eevee"):
    sc.eevee.taa_render_samples = 64

tmp = os.path.join(item_dir, "item.blend.tmp")
bpy.ops.wm.save_as_mainfile(filepath=tmp, compress=True)
os.replace(tmp, os.path.join(item_dir, "item.blend"))
print("LORANZE_BUILT", json.dumps({"collection": root.users_collection[0].name, "parts": len(root.children_recursive)}))
