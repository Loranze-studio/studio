# SPDX-License-Identifier: GPL-3.0-or-later
"""Assemble a SCENE as one file (plans.md "One Blender file per scene", step 0 prototype), in a Blender with no window:

    blender -b --factory-startup --python assemble_scene.py -- <scene dir>

<scene dir>/assemble.json: { "id", "fps", "frames", "set": {"file"},
  "cast": [{"id", "name", "file", "area"}]   each character once, starting in the area of its first shot,
  "lines": [{"file", "start"}]                (seconds in the scene),
  "shots": [{"id", "start", "end", "area"}]   (seconds in the scene) }

One connected world (the scene's set, linked: its look stays the library's), each character once as a library
override, ONE timeline with the voice on it, a marker where each shot starts (named by shot id), and one "Scene camera"
that every shot shares: it moves, it never cuts. The camera gets a first rough key at each shot's start, looking at
that shot's area; Loranze Agent replaces it when it acts the shots out. Prints `LORANZE_BUILT {json}` with the areas
found in the set (their names and where they are in the scene).
"""
import json
import math
import os
import sys

import bpy
from mathutils import Vector

scene_dir = sys.argv[sys.argv.index("--") + 1]
spec = json.load(open(os.path.join(scene_dir, "assemble.json")))
out = os.path.join(scene_dir, "scene.blend")
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.wm.save_as_mainfile(filepath=out)   # first, so libraries are linked with paths relative to this file
sc = bpy.context.scene
sc.name = spec["id"]
sc.render.resolution_x, sc.render.resolution_y = 1080, 1920
fps = int(spec.get("fps", 24))
sc.render.fps = fps
sc.frame_start, sc.frame_end = 1, max(1, int(spec["frames"]))
engines = {e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items}
sc.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engines else "BLENDER_EEVEE"


def frame_of(seconds):
    return 1 + round(float(seconds) * fps)


def world(ob):
    m = ob.matrix_basis.copy()
    while ob.parent:
        m = ob.parent.matrix_basis @ ob.matrix_parent_inverse @ m
        ob = ob.parent
    return m


def tag(ob, role):
    ob["loranze_role"] = role
    ob["loranze_role_source"] = "set"


# ---------- the world (linked as it is) ----------
areas, set_cam = {}, None
with bpy.data.libraries.load(spec["set"]["file"], link=True, relative=True) as (src, dst):
    dst.collections = list(src.collections)
    dst.worlds = list(src.worlds[:1])
    dst.scenes = list(src.scenes[:1])
tops = list(dst.scenes[0].collection.children) if dst.scenes else list(dst.collections)
for col in tops:
    inst = bpy.data.objects.new(f"Set: {col.name}" if col.name != "Set" else "Set", None)
    inst.instance_type, inst.instance_collection = "COLLECTION", col
    sc.collection.objects.link(inst)
    tag(inst, "set")
    for ob in col.all_objects:
        if ob.get("loranze_area"):
            areas[ob["loranze_area"]] = {"name": ob.name.replace("Area: ", ""), "at": list(world(ob).translation),
                                         "size": ob.empty_display_size * 2, "about": ob.get("loranze_area_about", "")}
        if ob.type == "CAMERA" and set_cam is None:
            set_cam = ob
if dst.scenes and dst.scenes[0].camera:
    set_cam = dst.scenes[0].camera
if dst.worlds:
    sc.world = dst.worlds[0]
if dst.scenes:
    s0 = dst.scenes[0]
    sc.view_settings.view_transform, sc.view_settings.look, sc.view_settings.exposure = s0.view_settings.view_transform, s0.view_settings.look, s0.view_settings.exposure
    for k in ("taa_render_samples", "use_shadows", "use_raytracing", "use_gtao", "volumetric_end"):
        if hasattr(sc.eevee, k) and hasattr(s0.eevee, k):
            setattr(sc.eevee, k, getattr(s0.eevee, k))

# ---------- the scene camera: one, shared by every shot ----------
cam_data = bpy.data.cameras.new("Scene camera")
cam_data.sensor_fit = "VERTICAL"
cam = bpy.data.objects.new("Scene camera", cam_data)
sc.collection.objects.link(cam)
tag(cam, "camera")
if set_cam:
    cam_data.lens, cam_data.sensor_height = set_cam.data.lens, set_cam.data.sensor_height
    cam_data.clip_end = max(cam_data.clip_end, set_cam.data.clip_end, 400)
sc.camera = cam


def aim(at, target):
    cam.location = at
    cam.rotation_euler = (Vector(target) - Vector(at)).to_track_quat("-Z", "Y").to_euler()


for k, shot in enumerate(spec["shots"]):
    a = areas.get(shot.get("area"))
    f = frame_of(shot["start"])
    if k == 0 and set_cam:
        cam.matrix_world = world(set_cam)
    elif a:   # a rough first framing of the area: in front of it and above, further back for a bigger area
        c, size = Vector(a["at"]), max(2.0, a["size"])
        aim(c + Vector((size * 0.35, -size * 0.9, size * 0.35)), c)
    else:
        continue
    cam.keyframe_insert("location", frame=f)
    cam.keyframe_insert("rotation_euler", frame=f)
    sc.timeline_markers.new(shot["id"], frame=f)

# ---------- the characters, once each (library overrides: editable here, still the library's) ----------
right = Vector((1, 0, 0))
for i, c in enumerate(spec.get("cast", [])):
    with bpy.data.libraries.load(c["file"], link=True, relative=True) as (src, dst):
        dst.collections = [x for x in src.collections if x == c["name"]] or [x for x in src.collections if x != "Studio"][:1]
    if not dst.collections:
        continue
    inst = bpy.data.objects.new(c["name"], None)
    inst.instance_type, inst.instance_collection = "COLLECTION", dst.collections[0]
    sc.collection.objects.link(inst)
    bpy.context.view_layer.objects.active = inst
    over = dst.collections[0].override_hierarchy_create(sc, bpy.context.view_layer, do_fully_editable=True)
    bpy.data.objects.remove(inst)
    root = next((o for o in over.all_objects if o.get("loranze_role") == "character"), None)
    if root is None:
        continue
    a = areas.get(c.get("area"))
    base = Vector(a["at"]) if a else Vector((0, 0, 0))
    root.location = base + right * (i * 1.3)
    for con in root.constraints:   # a standee faces the scene camera
        if con.type == "LOCKED_TRACK":
            con.target = cam

# ---------- the voice, on the scene's one timeline ----------
lines = spec.get("lines") or []
if lines:
    ed = sc.sequence_editor_create()
    strips = ed.strips if hasattr(ed, "strips") else ed.sequences
    for k, l in enumerate(lines):
        if os.path.exists(l["file"]):
            s = strips.new_sound(f"line {k + 1}", bpy.path.relpath(l["file"]), channel=1 + (k % 2), frame_start=frame_of(l["start"]))
            s.show_waveform = True

bpy.data.orphans_purge(do_recursive=True)
bpy.ops.wm.save_mainfile()
print("LORANZE_BUILT", json.dumps({"scene": spec["id"], "cast": len(spec.get("cast", [])), "shots": len(spec["shots"]),
                                   "lines": len(lines), "areas": {k: {**v, "at": [round(x, 2) for x in v["at"]]} for k, v in areas.items()}}))
