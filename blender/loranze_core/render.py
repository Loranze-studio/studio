# SPDX-License-Identifier: GPL-3.0-or-later
"""The Studio stage's "Render all": every shot, in the story's order, rendered by a Blender with no window
(blender/render_shot.py: the picture and the recorded voice), then joined into renders/final.mp4. Or one scene of the story on its own (renders/scenes/<scene>.mp4), to see how
it looks before the whole video. A shot whose file hasn't changed since its last render at the same settings is
reused, so a scene rendered first makes the whole video quicker (and the other way round)."""
import os
import re
import shutil
import subprocess
import threading
import time

from . import js
from .animate import read_animate, shot_sound
from .characters import BLENDER_DIR, blender_bin, blender_says, child_env
from .projects import now_iso, project_path, read_json, shot_path, write_json
from .server import emit
from .shots import save_open_shot
from .story import stage_status

ENGINES = ["eevee", "cycles", "workbench"]
QUALITIES = ["draft", "normal", "best"]
_jobs = {}   # project -> its running render


def _renders(p):
    return os.path.join(project_path(p), "renders")


def _clip(p, sid, eng, qual):
    return os.path.join(_renders(p), "shots", f"{sid}.{eng}-{qual}.mp4")


def _final(p):
    return os.path.join(_renders(p), "final.mp4")


def _scene_file(p, sc):
    return os.path.join(_renders(p), "scenes", f"{sc}.mp4")


def _video(p, f, info, url):
    return {"url": f"{url}?v={js.rnd(os.stat(f).st_mtime * 1000)}", **(info or {})} if os.path.exists(f) else None


def _scenes(p, story):
    """Each scene of the story: its shots, how many are made, and its own video (if rendered), with `changed` when
    one of its shots was saved after it."""
    out = {}
    for s in story:
        sc = out.setdefault(s["scene"], {"id": s["scene"], "title": s.get("sceneTitle"), "shots": 0, "made": 0, "newest": 0})
        sc["shots"] += 1
        blend = os.path.join(shot_path(p, s["id"]), "shot.blend")
        if os.path.exists(blend):
            sc["made"] += 1
            sc["newest"] = max(sc["newest"], _mtime_ms(blend))
    for sc in out.values():
        f = _scene_file(p, sc["id"])
        info = read_json(os.path.join(_renders(p), "scenes", f"{sc['id']}.json"))
        sc["video"] = _video(p, f, info, f"/files/{p}/renders/scenes/{sc['id']}.mp4")
        if sc["video"]:
            sc["video"]["changed"] = sc["newest"] > _mtime_ms(f)
        del sc["newest"]
    return list(out.values())


def _ffmpeg():
    return shutil.which("ffmpeg") or next((f for f in ("/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg") if os.path.exists(f)), None)


def read_render(p):
    job = _jobs.get(p)
    f = _final(p)
    last = read_json(os.path.join(_renders(p), "final.json"))
    base = dict(job["state"]) if job else {"engine": (last or {}).get("engine") or "eevee", "quality": (last or {}).get("quality") or "draft", "shots": []}
    try:
        scenes = _scenes(p, read_animate(p)["shots"])
    except Exception:
        scenes = []
    return {"running": bool(job), "scene": None, **base, "final": _video(p, f, last, f"/files/{p}/renders/final.mp4"), "scenes": scenes,
            "engines": list(ENGINES), "qualities": list(QUALITIES)}


def _tell(p):
    emit({"type": "render", "project": p, "render": read_render(p)})


def _run_blender(job, args, on_line=None):
    """One Blender with no window; on_line hears its output. Returns its last words; raises on failure."""
    b = blender_bin()
    if not b:
        raise ValueError("Loranze can't find Blender to render with.")
    child = subprocess.Popen([b, *args], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=child_env())
    job["child"] = child
    log = ""
    try:
        for raw in child.stdout:
            line = raw.decode("utf-8", "replace")
            log = (log + line)[-8000:]
            if on_line:
                on_line(line.rstrip("\n"))
    finally:
        child.stdout.close()
        code = child.wait()
        job["child"] = None
    if job["stop"]:
        raise ValueError("stopped")
    if code == 0:
        return log
    raise ValueError(blender_says(log, code) if blender_says(log, code) != f"exit {code}" else f"Blender stopped (exit {code})")


def _join(p, job, clips, out):
    """Join the shots' clips into one MP4: ffmpeg without re-encoding when it's installed, else Blender's sequencer."""
    tmp = re.sub(r"\.mp4$", ".part.mp4", out)
    if os.path.exists(tmp):
        os.remove(tmp)
    ff = _ffmpeg()
    if ff:
        lst = os.path.join(_renders(p), "shots", "list.txt")
        with open(lst, "w", encoding="utf-8") as f:
            f.write("\n".join("file '" + c.replace("'", "'\\''") + "'" for c in clips) + "\n")
        r = subprocess.run([ff, "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst, "-c", "copy", "-movflags", "+faststart", tmp],
                           stdin=subprocess.DEVNULL, capture_output=True)
        if r.returncode != 0:
            raise ValueError(f"joining the shots failed: {r.stderr.decode('utf-8', 'replace')[-300:]}")
    else:
        spec = os.path.join(_renders(p), "shots", "join.json")
        write_json(spec, {"clips": clips, "out": tmp})
        _run_blender(job, ["-b", "--factory-startup", "--python", os.path.join(BLENDER_DIR, "join_shots.py"), "--", spec])
    os.replace(tmp, out)


def _mtime_ms(f):
    return os.stat(f).st_mtime * 1000


def render_all(p, b):
    if p in _jobs:
        raise ValueError("This video is already rendering.")
    eng, qual, fresh, scene = b.get("engine", "eevee"), b.get("quality", "draft"), bool(b.get("fresh")), b.get("scene") or None
    if eng not in ENGINES:
        raise ValueError(f"engine is one of {', '.join(ENGINES)}")
    if qual not in QUALITIES:
        raise ValueError(f"quality is one of {', '.join(QUALITIES)}")
    if not blender_bin():
        raise ValueError("Loranze can't find Blender to render with.")
    story = read_animate(p)["shots"]
    if scene is not None:
        story = [s for s in story if s["scene"] == scene]
        if not story:
            raise ValueError(f"There's no scene {scene!r} in the story.")
    todo = [s for s in story if os.path.exists(os.path.join(shot_path(p, s["id"]), "shot.blend"))]
    if not todo:
        raise ValueError(f"{'This scene has' if scene else 'There are'} no shots to render yet: make them in Animate first.")
    job = {"child": None, "stop": False, "state": {
        "scene": scene, "sceneTitle": story[0].get("sceneTitle") if scene else None, "engine": eng, "quality": qual, "startedAt": int(time.time() * 1000), "current": None, "eta": None, "error": None,
        "skipped": [s["id"] for s in story if s not in todo],
        "shots": [{"id": s["id"], "what": s["what"], "status": "waiting", "frame": 0, "frames": None} for s in todo],
    }}
    _jobs[p] = job
    try:
        save_open_shot()   # what's open in Blender's window, saved, so the render sees it
    except Exception:
        pass
    _tell(p)
    threading.Thread(target=_render, args=(p, job, eng, qual, fresh, scene), daemon=True).start()
    return read_render(p)


def _render(p, job, eng, qual, fresh, scene=None):
    st = job["state"]
    os.makedirs(os.path.join(_renders(p), "shots"), exist_ok=True)
    clips = []
    frames_done, secs = 0, 0.0
    try:
        for row in st["shots"]:
            blend = os.path.join(shot_path(p, row["id"]), "shot.blend")
            clip = _clip(p, row["id"], eng, qual)
            clips.append(clip)
            sound = shot_sound(p, row["id"])
            sound_spec = os.path.join(_renders(p), "shots", f"{row['id']}.sound.json")
            if sound:
                write_json(sound_spec, sound)
            parts = read_json(os.path.join(shot_path(p, row["id"]), "assemble.json"), {}) or {}
            used = [(parts.get("set") or {}).get("file"), *[c.get("file") for c in parts.get("cast") or []]]
            if sound:
                used += [l["file"] for l in sound["lines"]] + ([sound["music"]["file"]] if sound["music"] else [])
            newest = max([_mtime_ms(blend)] + [_mtime_ms(f) for f in used if f and os.path.exists(f)])
            if not fresh and os.path.exists(clip) and _mtime_ms(clip) > newest:
                row["status"] = "reused"
                _tell(p)
                continue
            row["status"] = "rendering"
            st["current"] = row["id"]
            _tell(p)
            t0 = time.time()
            last = [0.0]

            def hear(line, row=row):
                m = re.match(r"^LORANZE_FRAME (\d+) (\d+)", line)
                if not m:
                    return
                row["frame"], row["frames"] = int(m.group(1)), int(m.group(2))
                if time.time() - last[0] > 0.5:
                    last[0] = time.time()
                    _tell(p)
            _run_blender(job, ["-b", blend, "--factory-startup", "--python", os.path.join(BLENDER_DIR, "render_shot.py"), "--",
                               clip + ".part", eng, qual, *([sound_spec] if sound else [])], hear)
            os.replace(clip + ".part", clip)
            secs += time.time() - t0
            frames_done += row["frames"] or 0
            row["status"] = "done"
            left = len([r for r in st["shots"] if r["status"] == "waiting"])
            per = secs / max(1, len([r for r in st["shots"] if r["status"] == "done"]))
            st["eta"] = js.rnd(left * per)
            _tell(p)
        st["current"] = "joining"
        _tell(p)
        out = _scene_file(p, scene) if scene else _final(p)
        os.makedirs(os.path.dirname(out), exist_ok=True)
        _join(p, job, clips, out)
        write_json(re.sub(r"\.mp4$", ".json", out), {
            "engine": eng, "quality": qual, "at": now_iso(), "shots": len(clips), "skipped": st["skipped"],
            "seconds": js.rnd((time.time() * 1000 - st["startedAt"]) / 1000)})
        _jobs.pop(p, None)
        if not scene:
            emit({"type": "stage", "project": p, "stages": stage_status(p)})   # Studio's tick: the final render exists now
        _tell(p)
    except Exception as e:
        for c in clips:
            try:
                os.remove(c + ".part")
            except OSError:
                pass
        _jobs.pop(p, None)
        emit({"type": "render", "project": p, "render": {**read_render(p), "error": None if job["stop"] else str(e), "stopped": job["stop"]}})


def stop_render(p):
    job = _jobs.get(p)
    if not job:
        return read_render(p)
    job["stop"] = True
    if job["child"]:
        job["child"].terminate()
    return {"stopping": True}
