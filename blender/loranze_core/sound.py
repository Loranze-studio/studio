# SPDX-License-Identifier: GPL-3.0-or-later
"""The video's sound as its style asks: the voice's settings, the music composed to the vibe, and the mix.

Loranze only connects: the style says how it should sound (styles/<id>/style.json "sound": voice settings, the
delivery tags it uses, the music's description, the mix numbers); Claude Code writes the lines (with tags) and the
music cues in the story; ElevenLabs speaks and composes; ffmpeg mixes. A style without "sound" gets plain defaults.
"""
import os
import re
import shutil
import threading
import time

from . import elevenlabs
from .projects import now_iso, project_path, read_json, read_project, write_json
from .server import emit

DEFAULT_MIX = {"music_volume": 0.3, "duck_db": 10, "loudness_lufs": -14, "true_peak_db": -1.0}
_making = {}
_lock = threading.Lock()


def style_sound(p):
    """The project's style's "sound" (empty when the style says nothing)."""
    from .agent import STYLES_DIR
    style = (read_project(p) or {}).get("style")
    if not style or not re.match(r"^[a-z0-9-]+$", style):
        return {}
    return (read_json(os.path.join(STYLES_DIR, style, "style.json"), {}) or {}).get("sound") or {}


def voice_settings(p):
    """(model, settings) for speaking this project's lines, from the style."""
    v = style_sound(p).get("voice") or {}
    model = v.get("model") if v.get("model") in elevenlabs.SPEECH_MODELS else elevenlabs.SPEECH_MODELS[0]
    return model, {k: v[k] for k in ("stability", "similarity_boost", "style", "speed", "use_speaker_boost") if k in v}


def mix_of(p):
    return {**DEFAULT_MIX, **(style_sound(p).get("mix") or {})}


def _audio_dir(p):
    return os.path.join(project_path(p), "audio")


def music_file(p):
    d = _audio_dir(p)
    for ext in ("mp3", "m4a", "wav", "ogg", "aac", "flac"):
        f = os.path.join(d, f"music.{ext}")
        if os.path.exists(f):
            return f
    return None


def video_seconds(p):
    """How long the video is: its shots' seconds (timed from the voice where it's recorded)."""
    from .animate import read_animate
    try:
        return sum(float(s.get("seconds") or 0) for s in read_animate(p)["shots"])
    except Exception:
        return 0.0


PROMPT_ROOM = 2000   # the music prompt's length (ElevenLabs allows more; past this the music follows it less well)


def music_prompt(p):
    """The music's description: the style's vibe, then this story's turns (its shots' music cues, in order)."""
    from .story import read_story
    m = style_sound(p).get("music") or {}
    base = m.get("prompt") or "Upbeat instrumental background music for a short video, no vocals."
    sb = read_story(p)["storyboard"]
    cues, at = [], 0.0
    for sc in sb["scenes"]:
        for sh in sc["shots"]:
            snd = sh.get("sound") or ""
            music = re.split(r"\bmusic\s*:\s*", snd, maxsplit=1, flags=re.I)   # "sfx… Music: the cue": only the music part
            cue = music[1] if len(music) > 1 else snd if re.search(r"music|sting|beat|hit|drop|swell|tiptoe|silence", snd, re.I) else ""
            if cue.strip():
                cues.append(f"at {at:.0f} s: {cue.strip().rstrip('.')}")
            at += float(sh.get("seconds") or 0)
    mood = ((read_project(p) or {}).get("sound") or {}).get("musicMood")
    out = base + (f" Mood: {mood}." if mood and mood != "Auto" else "")
    kept = []   # whole cues only, never cut mid-word, within the room left in the prompt
    for c in cues:
        if len(out) + 40 + sum(len(k) + 2 for k in kept) + len(c) > PROMPT_ROOM:
            break
        kept.append(c)
    if kept:
        out += " It follows the story's turns: " + "; ".join(kept) + "."
    return out


def read_music(p):
    f = music_file(p)
    info = read_json(os.path.join(_audio_dir(p), "music.json"), {}) or {}
    return {"file": os.path.basename(f) if f else None, "made": info if f else None, "making": p in _making,
            "configured": elevenlabs.configured(), "seconds": round(video_seconds(p), 2), "prompt": music_prompt(p)}


def make_music(p, seconds=None):
    """Compose the video's music from the style and the story, exactly as long as the video (ElevenLabs Music),
    into audio/music.mp3. An earlier music file is kept beside it (music-before-<time>.<ext>). In the background."""
    with _lock:
        if p in _making:
            raise ValueError("The music is already being made.")
        if not elevenlabs.configured():
            raise ValueError("No ElevenLabs key: add ELEVENLABS_API_KEY to ~/Loranze/.env.")
        secs = float(seconds or video_seconds(p) or 0)
        if secs < 3:
            raise ValueError("Time the video first (record the voice): the music is made to its length.")
        _making[p] = True
    m = style_sound(p).get("music") or {}
    prompt = music_prompt(p)
    emit({"type": "music", "project": p, "phase": "start", "seconds": secs})

    def work():
        t0 = time.time()
        try:
            r = elevenlabs.compose_music(prompt, secs, model=m.get("model") or elevenlabs.MUSIC_MODELS[0],
                                         instrumental=m.get("instrumental", True))
            d = _audio_dir(p)
            os.makedirs(d, exist_ok=True)
            old = music_file(p)
            if old:   # the earlier music stays, renamed
                shutil.move(old, os.path.join(d, f"music-before-{time.strftime('%Y%m%d-%H%M%S')}{os.path.splitext(old)[1]}"))
            tmp = os.path.join(d, "music.part.mp3")
            with open(tmp, "wb") as fh:
                fh.write(r["mp3"])
            os.replace(tmp, os.path.join(d, "music.mp3"))
            write_json(os.path.join(d, "music.json"), {"at": now_iso(), "model": r["model"], "seconds": secs, "prompt": prompt})
            emit({"type": "music", "project": p, "phase": "done", "seconds": secs, "took": round(time.time() - t0, 1)})
            print(f"Loranze: music for {p}: {secs:.1f} s with {r['model']} in {time.time() - t0:.0f} s", flush=True)
        except Exception as e:
            emit({"type": "music", "project": p, "phase": "error", "message": str(e)})
            print(f"Loranze: music for {p} failed: {e}", flush=True)
        finally:
            _making.pop(p, None)
    threading.Thread(target=work, name="loranze-music", daemon=True).start()
    return {"started": True, "seconds": secs}


def mix_filter(voice_inputs, music_input, mix, music_offset=0.0, length=None):
    """An ffmpeg filter_complex for the final sound: the voice lines ([(input index, start s)]) on top, the music
    (input index, starting `music_offset` s into it) under them, dipping by mix["duck_db"] while anyone speaks, then
    the loudness set to mix["loudness_lufs"] with peaks under mix["true_peak_db"]. Output label [aout]."""
    parts, voice = [], None
    for k, (i, start) in enumerate(voice_inputs):
        parts.append(f"[{i}:a]aformat=channel_layouts=stereo,adelay={int(round(float(start) * 1000))}:all=1[v{k}]")   # stereo, like the music
    if voice_inputs:
        joined = "".join(f"[v{k}]" for k in range(len(voice_inputs)))
        parts.append(f"{joined}amix=inputs={len(voice_inputs)}:normalize=0[vmix]")
        voice = "vmix"
    if music_input is not None:
        trim = f"atrim=start={max(0.0, float(music_offset)):.3f},asetpts=PTS-STARTPTS," if music_offset else ""
        parts.append(f"[{music_input}:a]aformat=channel_layouts=stereo,{trim}volume={float(mix['music_volume']):.3f}[mus]")
        if voice:
            parts.append(f"[{voice}]asplit=2[vout][vkey]")
            # the duck: a compressor on the music keyed by the voice; ratio picked so speech pulls it down ~duck_db
            ratio = max(2.0, min(20.0, 1.0 + float(mix["duck_db"]) / 2.0))
            parts.append(f"[mus][vkey]sidechaincompress=threshold=0.02:ratio={ratio:.1f}:attack=15:release=350[mduck]")
            parts.append("[vout][mduck]amix=inputs=2:normalize=0:duration=longest[pre]")
        else:
            parts.append("[mus]anull[pre]")
    elif voice:
        parts.append(f"[{voice}]anull[pre]")
    else:
        return None
    pad = f",apad,atrim=0:{float(length):.3f}" if length else ",apad"
    # loudnorm works at 192 kHz inside: back to 48 kHz after it
    parts.append(f"[pre]loudnorm=I={float(mix['loudness_lufs'])}:TP={float(mix['true_peak_db'])}:LRA=11,aresample=48000,aformat=channel_layouts=stereo{pad}[aout]")
    return ";".join(parts)


def scene_offset(p, sc):
    """Where a scene starts in the whole video, in seconds (its earlier scenes' shots): where its music starts."""
    from .animate import read_animate
    from .story import read_story
    secs = {s["id"]: float(s.get("seconds") or 0) for s in read_animate(p)["shots"]}
    at = 0.0
    for scene in read_story(p)["storyboard"]["scenes"]:
        if scene["id"] == sc:
            return at
        at += sum(secs.get(sh["id"], float(sh.get("seconds") or 0)) for sh in scene["shots"])
    return at
