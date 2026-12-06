# SPDX-License-Identifier: GPL-3.0-or-later
"""Render one shot to an MP4 (picture and its recorded voice), in a Blender with no window:
    blender -b <shots/<id>/shot.blend> --factory-startup --python blender/render_shot.py -- <out.mp4> <engine> <quality> [sound.json]
engine: eevee | cycles | workbench. quality: draft | normal | best. sound.json: the shot's sound as it is now
({"lines": [{"file", "start"}], "music": {"file", "offset", "volume"} | null}), the same as playing it in the window.
Prints `LORANZE_FRAME <n> <of>` after every frame and `LORANZE_RENDERED {json}` at the end.
The shot's own file is never saved: these settings only last for this render.
"""
import json
import os
import sys

import bpy

args = sys.argv[sys.argv.index("--") + 1:]
out, engine, quality = args[:3]
sc = bpy.context.scene
r = sc.render

# ---------- the sound as it is now: the recorded lines and the music (as the window plays it) ----------
if len(args) > 3 and os.path.exists(args[3]):
    with open(args[3]) as f:
        snd = json.load(f)
    ed = sc.sequence_editor or sc.sequence_editor_create()
    strips = ed.strips if hasattr(ed, "strips") else ed.sequences
    for s in list(strips):
        if s.type == "SOUND" and (s.name.startswith("line ") or s.name.startswith("music")):
            strips.remove(s)
    fps = r.fps / (r.fps_base or 1)
    for k, l in enumerate(snd.get("lines") or []):
        if os.path.exists(l["file"]):
            strips.new_sound(f"line {k + 1}", l["file"], channel=1 + (k % 2), frame_start=sc.frame_start + round(float(l["start"]) * fps))
    m = snd.get("music")
    if m and os.path.exists(m["file"]):
        ms = strips.new_sound("music", m["file"], channel=3, frame_start=sc.frame_start - round(float(m.get("offset", 0)) * fps))
        ms.volume = float(m.get("volume", 0.35))

# ---------- the engine and how good ----------
# (resolution %, EEVEE samples, Cycles samples)
LEVELS = {"draft": (50, 8, 16), "normal": (100, 32, 64), "best": (100, 96, 256)}
pct, eevee_samples, cycles_samples = LEVELS.get(quality, LEVELS["normal"])
r.resolution_percentage = pct

if engine == "cycles":
    r.engine = "CYCLES"
    sc.cycles.samples = cycles_samples
    sc.cycles.use_denoising = True
    sc.cycles.use_adaptive_sampling = True
    try:   # the Mac's GPU (Metal) when there is one; the CPU otherwise
        prefs = bpy.context.preferences.addons["cycles"].preferences
        prefs.compute_device_type = "METAL"
        prefs.get_devices()
        for d in prefs.devices:
            d.use = True
        sc.cycles.device = "GPU"
    except Exception:
        sc.cycles.device = "CPU"
elif engine == "workbench":
    # the quickest look: flat colours from the materials, no lighting (a check of timing and framing, not the look)
    r.engine = "BLENDER_WORKBENCH"
    sh = sc.display.shading
    sh.light = "FLAT"
    sh.color_type = "MATERIAL"
    sc.display.render_aa = "FXAA" if quality == "draft" else "8"
else:
    r.engine = "BLENDER_EEVEE_NEXT"
    sc.eevee.taa_render_samples = eevee_samples

# ---------- the file: H.264 with the voice (the sequencer's sound strips) as AAC ----------
r.use_sequencer = True           # mixes the voice (sound strips) in; with only sound strips the picture is still the 3D scene
r.image_settings.file_format = "FFMPEG"
r.ffmpeg.format = "MPEG4"
r.ffmpeg.codec = "H264"
r.ffmpeg.constant_rate_factor = "MEDIUM" if quality == "draft" else "HIGH"
r.ffmpeg.ffmpeg_preset = "REALTIME" if quality == "draft" else "GOOD"
r.ffmpeg.gopsize = 12
r.ffmpeg.audio_codec = "AAC"
r.ffmpeg.audio_channels = "STEREO"
r.ffmpeg.audio_mixrate = 48000
r.ffmpeg.audio_bitrate = 192
r.use_file_extension = False
r.filepath = out

total = sc.frame_end - sc.frame_start + 1


@bpy.app.handlers.persistent
def _done(scene, *_):
    print(f"LORANZE_FRAME {scene.frame_current - scene.frame_start + 1} {total}", flush=True)


bpy.app.handlers.render_write.append(_done)
bpy.ops.render.render(animation=True)
print("LORANZE_RENDERED " + json.dumps({
    "file": out, "frames": total, "fps": r.fps,
    "size": [r.resolution_x * pct // 100, r.resolution_y * pct // 100], "engine": r.engine,
}), flush=True)
