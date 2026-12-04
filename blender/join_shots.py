# SPDX-License-Identifier: GPL-3.0-or-later
"""Join rendered shots into one MP4 with Blender's sequencer (used when ffmpeg isn't installed):
    blender -b --factory-startup --python blender/join_shots.py -- <join.json>
join.json: {"clips": [mp4, ...], "out": mp4}. Each clip goes on after the last, picture and sound.
"""
import json
import sys

import bpy

spec = json.load(open(sys.argv[sys.argv.index("--") + 1]))
sc = bpy.context.scene
ed = sc.sequence_editor_create()
f = 1
for k, clip in enumerate(spec["clips"]):
    m = ed.strips.new_movie(f"shot {k + 1}", clip, channel=1, frame_start=f)
    ed.strips.new_sound(f"sound {k + 1}", clip, channel=2, frame_start=f)
    if k == 0:   # the video's size and speed: the first clip's
        el = m.elements[0]
        sc.render.resolution_x, sc.render.resolution_y = el.orig_width, el.orig_height
        sc.render.resolution_percentage = 100
        sc.render.fps = round(m.fps)
    f += m.frame_final_duration
sc.frame_start, sc.frame_end = 1, f - 1

r = sc.render
r.use_sequencer = True
r.image_settings.file_format = "FFMPEG"
r.ffmpeg.format = "MPEG4"
r.ffmpeg.codec = "H264"
r.ffmpeg.constant_rate_factor = "HIGH"
r.ffmpeg.audio_codec = "AAC"
r.ffmpeg.audio_channels = "STEREO"
r.ffmpeg.audio_mixrate = 48000
r.ffmpeg.audio_bitrate = 192
r.use_file_extension = False
r.filepath = spec["out"]
bpy.ops.render.render(animation=True)
print("LORANZE_JOINED " + json.dumps({"file": spec["out"], "frames": f - 1}), flush=True)
