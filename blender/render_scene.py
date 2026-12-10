# SPDX-License-Identifier: GPL-3.0-or-later
"""Render a scene's file shot by shot, in a Blender with no window:
    blender -b <scenes/<id>/scene.blend> --factory-startup --python blender/render_scene.py -- <render.json>

render.json: {"dir", "engine", "quality", "fresh", "shots": [{"id", "frames": [a, b]}]}
Each shot's frames a..b become <dir>/<shot>.<engine>-<quality>.mp4 (pictures only: the scene's voice is mixed in
when the clips are joined). A shot's clip is reused while the fingerprint of its frames (blender/scene_state.py:
every object's place, pose, visibility and lens at every frame, plus materials, world and constraints) and the
settings are the same: a change re-renders only the shots whose frames it touched.
Prints `LORANZE_SHOT <id> fingerprinting|reused|rendering|done`, `LORANZE_FRAME <n> <of>`, and at the end
`LORANZE_RENDERED {"clips", "rendered", "reused"}`. The scene's file is never saved. Simulations (liquid,
smoke) are baked first when new or changed (`LORANZE_BAKE <domain> baking|done|reused`).
"""
import json
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene_state  # noqa: E402

spec = json.load(open(sys.argv[sys.argv.index("--") + 1]))
d, engine, quality = spec["dir"], spec["engine"], spec["quality"]
sc = bpy.context.scene
r = sc.render

# (resolution %, EEVEE samples, Cycles samples): as render_shot.py
LEVELS = {"draft": (50, 8, 16), "normal": (100, 32, 64), "best": (100, 96, 256)}
pct, eevee_samples, cycles_samples = LEVELS.get(quality, LEVELS["normal"])
r.resolution_percentage = pct
if engine == "cycles":
    r.engine = "CYCLES"
    sc.cycles.samples = cycles_samples
    sc.cycles.use_denoising = True
    try:
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        for dev in prefs.devices:
            dev.use = True
        sc.cycles.device = "GPU"
    except Exception:
        sc.cycles.device = "CPU"
elif engine == "workbench":
    r.engine = "BLENDER_WORKBENCH"
    sc.display.shading.light = "FLAT"
    sc.display.shading.color_type = "MATERIAL"
else:
    r.engine = "BLENDER_EEVEE_NEXT"
    sc.eevee.taa_render_samples = eevee_samples
    if quality == "draft":
        # fog and underwater volumes are most of a draft's time: coarser for a draft
        for k, v in (("volumetric_tile_size", "16"), ("volumetric_samples", 32)):
            try:
                setattr(sc.eevee, k, v)
            except Exception:
                pass

r.use_sequencer = False   # pictures only
r.image_settings.file_format = "FFMPEG"
r.ffmpeg.format = "MPEG4"
r.ffmpeg.codec = "H264"
r.ffmpeg.constant_rate_factor = "MEDIUM" if quality == "draft" else "HIGH"
r.ffmpeg.ffmpeg_preset = "REALTIME" if quality == "draft" else "GOOD"
r.ffmpeg.gopsize = 12
r.ffmpeg.audio_codec = "NONE"
r.use_file_extension = False



def bake_simulations():
    """Blender's liquid and smoke simulations (fluid domains baked to disk) are baked before rendering: a new one, or
    one whose drivers changed (what flows in, what it hits, and how they move over its frames, or its own settings).
    A bake is stamped in its cache folder, so an unchanged one is never baked twice."""
    import hashlib
    import shutil
    for dom in list(sc.objects):
        for m in dom.modifiers:
            if m.type != "FLUID" or m.fluid_type != "DOMAIN" or m.domain_settings.cache_type not in ("ALL", "MODULAR"):
                continue
            ds = m.domain_settings
            lo, hi = ds.cache_frame_start, ds.cache_frame_end
            movers = [o for o in sc.objects if any(x.type == "FLUID" and x.fluid_type in ("FLOW", "EFFECTOR") for x in o.modifiers)]
            sig = [dom.name, ds.domain_type, ds.resolution_max, lo, hi, [list(dom.matrix_world.col[3])]]
            for f in range(lo, hi + 1, 2):
                sc.frame_set(f)
                sig.append([[round(v, 3) for col in o.matrix_world.col for v in col] for o in movers])
            stamp = hashlib.sha1(json.dumps(sig).encode()).hexdigest()
            cache = bpy.path.abspath(ds.cache_directory)
            stamp_file = os.path.join(cache, "loranze-bake.json")
            try:
                same = json.load(open(stamp_file)).get("stamp") == stamp
            except Exception:
                same = False
            if same:
                print(f"LORANZE_BAKE {dom.name} reused", flush=True)
                continue
            print(f"LORANZE_BAKE {dom.name} baking", flush=True)
            home = os.path.dirname(bpy.data.filepath)
            if home and os.path.abspath(cache).startswith(os.path.abspath(home) + os.sep):
                shutil.rmtree(cache, ignore_errors=True)   # this simulation's own old cache, next to the file
            sc.frame_set(lo)
            hidden = dom.hide_viewport
            dom.hide_viewport = False
            with bpy.context.temp_override(scene=sc, object=dom, active_object=dom, selected_objects=[dom]):
                bpy.ops.fluid.bake_all()
            dom.hide_viewport = hidden
            os.makedirs(cache, exist_ok=True)
            with open(stamp_file, "w") as fh:
                json.dump({"stamp": stamp}, fh)
            print(f"LORANZE_BAKE {dom.name} done", flush=True)


bake_simulations()
settings = json.dumps([engine, quality, r.resolution_x, r.resolution_y, pct, r.fps], sort_keys=True)
still = scene_state.digest([], with_still=True)
clips, rendered, reused = [], [], []
for s in spec["shots"]:
    a, b = s["frames"]
    clip = os.path.join(d, f"{s['id']}.{engine}-{quality}.mp4")
    stamp_file = clip[:-4] + ".json"
    clips.append(clip)
    print(f"LORANZE_SHOT {s['id']} fingerprinting", flush=True)
    stamp = {"frames": [a, b], "settings": settings, "still": still, "print": scene_state.digest(range(a, b + 1), with_still=False)}
    try:
        old = json.load(open(stamp_file))
    except (OSError, ValueError):
        old = None
    if not spec.get("fresh") and old == stamp and os.path.exists(clip):
        reused.append(s["id"])
        print(f"LORANZE_SHOT {s['id']} reused", flush=True)
        continue
    print(f"LORANZE_SHOT {s['id']} rendering", flush=True)
    sc.frame_start, sc.frame_end = a, b
    r.filepath = clip + ".part"
    total = b - a + 1

    @bpy.app.handlers.persistent
    def _frame(scene, *_, a=a, total=total):
        print(f"LORANZE_FRAME {scene.frame_current - a + 1} {total}", flush=True)
    bpy.app.handlers.render_write.clear()
    bpy.app.handlers.render_write.append(_frame)
    bpy.ops.render.render(animation=True)
    os.replace(clip + ".part", clip)
    with open(stamp_file, "w") as f:
        json.dump(stamp, f)
    rendered.append(s["id"])
    print(f"LORANZE_SHOT {s['id']} done", flush=True)

print("LORANZE_RENDERED " + json.dumps({"clips": clips, "rendered": rendered, "reused": reused}), flush=True)
