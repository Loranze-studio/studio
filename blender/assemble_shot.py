# SPDX-License-Identifier: GPL-3.0-or-later
"""Assemble a shot from its card (Loranze's core runs this in a Blender with no window):

    blender -b --factory-startup --python assemble_shot.py -- <shot dir>

<shot dir>/assemble.json: { "id", "what", "fps", "frames", "set": {"file"} | null,
  "cast": [{"id", "name", "file"}], "lines": [{"file", "start"}] (seconds) }

The set is LINKED from the library (its look stays the library's), the characters are linked as library OVERRIDES
(still the library's, but each can be moved, posed and animated in this shot), so changing either in the library
changes every shot. Paths are relative, so the Loranze folder can move. Then a shot camera (started where the set's
camera is), the length, and the recorded voice as sound strips.
"""
import json
import math
import os
import sys

import bpy
from mathutils import Vector

shot_dir = sys.argv[sys.argv.index("--") + 1]
spec = json.load(open(os.path.join(shot_dir, "assemble.json")))
out = os.path.join(shot_dir, "shot.blend")
bpy.ops.wm.read_factory_settings(use_empty=True)
# save first, so the libraries are linked with paths relative to the shot's own file
bpy.ops.wm.save_as_mainfile(filepath=out)
sc = bpy.context.scene
sc.name = spec["id"]
sc.render.resolution_x, sc.render.resolution_y = 1080, 1920
sc.render.fps = int(spec.get("fps", 24))
sc.frame_start, sc.frame_end = 1, max(1, int(spec["frames"]))
engines = {e.identifier for e in bpy.types.RenderSettings.bl_rna.properties["engine"].enum_items}
sc.render.engine = "BLENDER_EEVEE_NEXT" if "BLENDER_EEVEE_NEXT" in engines else "BLENDER_EEVEE"


def world(ob):
    """An object's place in the world from its own transform and its parents' (a linked object that isn't in this
    scene has no evaluated matrix yet)."""
    m = ob.matrix_basis.copy()
    while ob.parent:
        m = ob.parent.matrix_basis @ ob.matrix_parent_inverse @ m
        ob = ob.parent
    return m


def tag(ob, role):
    ob["loranze_role"] = role
    ob["loranze_role_source"] = "set"


# ---------- the set (linked as it is) ----------
mark, set_cam = None, None
if spec.get("set"):
    with bpy.data.libraries.load(spec["set"]["file"], link=True, relative=True) as (src, dst):
        dst.collections = list(src.collections)   # sorted out below: the ones the set's scene shows
        dst.worlds = list(src.worlds[:1])
        dst.scenes = list(src.scenes[:1])
    # every collection the set's own scene shows at its top (Loranze Agent may add its own beside "Set")
    tops = [c for c in (dst.scenes[0].collection.children if dst.scenes else dst.collections)]
    for col in tops:
        inst = bpy.data.objects.new(f"Set: {col.name}" if col.name != "Set" else "Set", None)
        inst.instance_type, inst.instance_collection = "COLLECTION", col
        sc.collection.objects.link(inst)
        tag(inst, "set")
    # objects straight in the set's scene, in no collection (sets saved before Loranze tidied them): linked too, or
    # they'd be missing from the shot (a tunnel, a sign, the lights)
    loose = list(dst.scenes[0].collection.objects) if dst.scenes else []
    if loose:
        lc = bpy.data.collections.new("Set: loose")
        sc.collection.children.link(lc)
        for ob in loose:
            lc.objects.link(ob)
    set_cam = dst.scenes[0].camera if dst.scenes and dst.scenes[0].camera else None
    for col in tops:
        for ob in col.all_objects:
            if ob.type == "CAMERA" and set_cam is None:
                set_cam = ob
            if ob.name.startswith("Character size"):
                mark = world(ob).translation.copy()
    if dst.worlds:
        sc.world = dst.worlds[0]
    if dst.scenes:   # the set's look: its colour management and EEVEE settings
        s0 = dst.scenes[0]
        sc.view_settings.view_transform = s0.view_settings.view_transform
        sc.view_settings.look = s0.view_settings.look
        sc.view_settings.exposure = s0.view_settings.exposure
        if hasattr(sc, "eevee") and hasattr(s0, "eevee"):
            for k in ("taa_render_samples", "use_shadows", "use_raytracing", "use_gtao"):
                if hasattr(sc.eevee, k):
                    setattr(sc.eevee, k, getattr(s0.eevee, k))

# ---------- the shot camera ----------
cam_data = bpy.data.cameras.new("Shot camera")
cam_data.sensor_fit = "VERTICAL"
cam = bpy.data.objects.new("Shot camera", cam_data)
sc.collection.objects.link(cam)
tag(cam, "camera")
if set_cam:
    cam.matrix_world = world(set_cam)
    cam_data.lens, cam_data.sensor_height = set_cam.data.lens, set_cam.data.sensor_height
    cam_data.clip_end = max(cam_data.clip_end, set_cam.data.clip_end)
else:
    cam.location, cam.rotation_euler, cam_data.lens = (0, -9, 1.6), (math.radians(86), 0, 0), 14
sc.camera = cam

# ---------- the characters (library overrides: editable here, still the library's) ----------
if mark is None:   # no mark in the set: a few metres in front of the camera, on the ground
    fwd = cam.matrix_world.to_quaternion() @ Vector((0, 0, -1))
    mark = cam.matrix_world.translation + fwd * 6
    mark.z = 0
right = cam.matrix_world.to_quaternion() @ Vector((1, 0, 0))
right.z = 0
right = right.normalized() if right.length else Vector((1, 0, 0))
n = len(spec.get("cast", []))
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
    root.location = mark + right * ((i - (n - 1) / 2) * 1.3)
    root.location.z = mark.z
    for con in root.constraints:   # the standee faces THIS shot's camera
        if con.type == "LOCKED_TRACK":
            con.target = cam

# ---------- the voice ----------
lines = spec.get("lines") or []
if lines:
    ed = sc.sequence_editor_create()
    strips = ed.strips if hasattr(ed, "strips") else ed.sequences
    for k, l in enumerate(lines):
        if os.path.exists(l["file"]):
            s = strips.new_sound(f"line {k + 1}", bpy.path.relpath(l["file"]), channel=1 + (k % 2), frame_start=1 + round(l["start"] * sc.render.fps))
            s.show_waveform = True

# unused linked helpers (the character file's own studio) don't come along: only what's in the scene is kept
bpy.data.orphans_purge(do_recursive=True)
bpy.ops.wm.save_mainfile()
print("LORANZE_BUILT", json.dumps({"shot": spec["id"], "cast": n, "set": bool(spec.get("set")), "lines": len(lines)}))
