# SPDX-License-Identifier: GPL-3.0-or-later
"""The Animate stage (docs/PIPELINE.md): each shot card becomes a Blender shot. Loranze assembles it (a Blender with
no window: the scene's set linked from the library, the characters as library overrides, a shot camera, the length,
the recorded voice), then Loranze Agent acts it out in Blender's window, watched live, one undo."""
import os
import threading

from . import js, shots
from .characters import build_item
from .library import item_dir, read_item, use_of
from .projects import now_iso, project_path, read_json, read_project, shot_path, type_note, write_json
from .server import emit, listen
from .sets import turn_ended
from .story import read_story, sketch_words, stage_status
from .trends import fixed_str
from .voice import GAP, time_shots

_making = set()   # "project/shot" while it's assembled
_queues = {}      # project -> its "animate everything" queue


def _r2(x):
    return js.clean_num(js.rnd(x * 100) / 100)


def _file_of(p, kind, as_):
    use = use_of(p, kind, as_)
    if not use:
        return None
    own = p if use.get("from") == "project" else None
    f = os.path.join(item_dir(kind, use["id"], own), "item.blend")
    item = read_item(kind, use["id"], own)
    return f if os.path.exists(f) and (kind != "set" or (item and item.get("thumb"))) else None   # a set counts once built


def read_animate(p):
    sb = read_story(p)["storyboard"]
    timing = read_json(os.path.join(project_path(p), "audio", "timing.json"), {"lines": {}}) or {"lines": {}}
    tl = timing.get("lines") or {}
    by_line = {l["id"]: l for l in sb["lines"]}
    names = {x["id"]: x["name"] for x in [*sb["cast"], *sb["sets"]]}
    out = []
    for sc in sb["scenes"]:
        for sh in sc["shots"]:
            st = sh.get("set") or sc.get("set") or None
            d = shot_path(p, sh["id"])
            meta = read_json(os.path.join(d, "shot.json"), {}) or {}
            t = 0
            lines = []
            for lid in sh["lines"]:
                rec = tl.get(lid)
                at = _r2(t)
                ln = {"id": lid, "who": (by_line.get(lid) or {}).get("who"), "text": (by_line.get(lid) or {}).get("text"), "start": at,
                      "seconds": rec["seconds"] if rec and rec.get("seconds") is not None else None}
                words = [{"text": w["text"], "start": _r2(t + w["start"]), "end": _r2(t + w["end"])} for w in (rec or {}).get("words") or []]
                if words:
                    ln["words"] = words
                if ln["who"] is None:
                    del ln["who"]
                if ln["text"] is None:
                    del ln["text"]
                lines.append(ln)
                if rec:
                    t += rec["seconds"] + GAP
            missing = ([f"the set {names.get(st, st)} (World)"] if st and not _file_of(p, "set", st) else []) + \
                      [f"{names.get(c, c)} (Characters)" for c in sh["cast"] if not _file_of(p, "character", c)]
            out.append({
                "id": sh["id"], "scene": sc["id"], "sceneTitle": sc.get("title"), "set": st, "setName": names.get(st) if st else None,
                "cast": [{"id": c, "name": names.get(c, c)} for c in sh["cast"]], "what": sh.get("what"), "camera": sh.get("camera"),
                "seconds": sh.get("seconds"), "lines": lines,
                "storyboard": sketch_words(sh.get("sketch"), names, sh.get("sketchStale")), "sound": sh.get("sound") or "",
                "made": os.path.exists(os.path.join(d, "shot.blend")), "making": f"{p}/{sh['id']}" in _making,
                "animated": bool(meta.get("animated")), "preview": os.path.exists(os.path.join(d, "previews", "frame.png")),
                "version": meta.get("version") or 0, "missing": missing,
            })
    q = _queues.get(p)
    music = music_file(p)
    return {"shots": out, "fps": read_project(p).get("fps") or 24, "music": os.path.basename(music) if music else None,
            "queue": {k: q[k] for k in ("current", "done", "total", "stopping")} if q else None}


def _tell(p, **extra):
    emit({"type": "animate", "project": p, "animate": read_animate(p), "stages": stage_status(p), **extra})


def _shot_of(p, sid):
    s = next((x for x in read_animate(p)["shots"] if x["id"] == sid), None)
    if not s:
        raise ValueError(f"{sid} isn't one of the story's shots")
    return s


def make_shot(p, sid, again=False):
    """Assemble a shot from its card. A shot already made is left alone unless `again`."""
    s = _shot_of(p, sid)
    if s["made"] and not again:
        return {"made": True, "kept": True}
    if s["missing"]:
        raise ValueError(f"{sid} needs {' and '.join(s['missing'])} first.")
    key = f"{p}/{sid}"
    if key in _making:
        raise ValueError(f"{sid} is being made already.")
    _making.add(key)
    _tell(p, phase="making", shot=sid)
    try:
        d = shot_path(p, sid)
        shots.release(p, sid)
        if again:
            for f in ("shot.blend", "shot.blend1", "manifest.json"):
                try:
                    os.remove(os.path.join(d, f))
                except FileNotFoundError:
                    pass
        project = read_project(p)
        fps = project.get("fps") or 24
        timing = read_json(os.path.join(project_path(p), "audio", "timing.json"), {"lines": {}}) or {}

        def name_of(c):
            use = use_of(p, "character", c["id"])
            item = use and read_item("character", use["id"], p if use.get("from") == "project" else None)
            return (item or {}).get("name") or c["name"]
        spec = {
            "id": sid, "what": s["what"], "fps": fps, "frames": max(1, js.rnd(s["seconds"] * fps)),
            "set": {"file": _file_of(p, "set", s["set"])} if s["set"] else None,
            "cast": [{"id": c["id"], "name": name_of(c), "file": _file_of(p, "character", c["id"])} for c in s["cast"]],
            "lines": [{"file": os.path.join(project_path(p), "audio", "lines", f"{l['id']}.mp3"), "start": l["start"]}
                      for l in s["lines"] if l["seconds"] is not None and (timing.get("lines") or {}).get(l["id"])],
        }
        write_json(os.path.join(d, "assemble.json"), spec)
        build_item(d, project.get("style"), "assemble_shot.py")
        write_json(os.path.join(d, "shot.json"), {"what": s["what"], "made": now_iso(), "from": "card", "animated": False, "version": 1})
        _making.discard(key)
        _tell(p, phase="made", shot=sid)
        return {"made": True}
    except Exception as e:
        _making.discard(key)
        _tell(p, phase="error", shot=sid, message=str(e))
        raise


def music_file(p):
    d = os.path.join(project_path(p), "audio")
    for ext in ("mp3", "m4a", "wav", "ogg", "aac", "flac"):
        f = os.path.join(d, f"music.{ext}")
        if os.path.exists(f):
            return f
    return None


def shot_sound(p, sid):
    """A story shot's sound as it is now: its recorded lines and the music from where the shot starts. None: not a story shot."""
    try:
        all_shots = read_animate(p)["shots"]
    except Exception:
        return None
    offset = 0
    s = None
    for x in all_shots:
        if x["id"] == sid:
            s = x
            break
        offset += x["seconds"]
    if not s:
        return None
    lines = [{"file": os.path.join(project_path(p), "audio", "lines", f"{l['id']}.mp3"), "start": l["start"]} for l in s["lines"] if l["seconds"] is not None]
    lines = [l for l in lines if os.path.exists(l["file"])]
    music = music_file(p)
    return {"lines": lines, "music": {"file": music, "offset": js.clean_num(js.rnd(offset * 1000) / 1000), "volume": 0.35} if music else None}


def make_shots(p):
    time_shots(p)   # each shot as long as its recorded lines take
    todo = [s["id"] for s in read_animate(p)["shots"] if not s["made"] and not s["missing"]]

    def run():
        for sid in todo:
            try:
                make_shot(p, sid)
            except Exception:
                pass
    threading.Thread(target=run, daemon=True).start()
    return {"started": len(todo)}


def open_shot(p, sid):
    make_shot(p, sid)
    return shots.open_view(project=p, shot=sid)


ACTING = """Act it the way this project's style says (its brief: the acting, the camera and life rules, and the
style's kit when it has one). The characters are library characters linked into this shot as overrides: move, pose
and keyframe them freely, but don't edit their meshes or materials."""

FRAMING = """Framing and light: the style's rules say how shots are framed and lit; follow them. Whatever the style,
the card must read (check it with look before you finish; fix and look again if it fails):
- The card's action reads in the frame: the object it's about (the lock, the chest, the screen) is in frame when it
  matters, and the action happens to it as written (a lock "snapped shut on the chest" is on the chest, not held).
  Render the key frame and say plainly, in one line per beat, what the picture shows; if it isn't the card, fix it.
- Light you add for one shot only is named "Shot fill" (or "Shot …"). Don't change the set itself."""


def _f2(x):
    return fixed_str(x, 2)


def animate_shot(p, sid, ask=""):
    """Loranze Agent acts the shot out in Blender's window (one AI turn, one undo), from its card and the voice."""
    time_shots(p)   # the voice is the clock
    open_shot(p, sid)
    s = _shot_of(p, sid)
    fps = read_animate(p)["fps"]
    frames = max(1, js.rnd(s["seconds"] * fps))
    shots.edit(p, sid, "set_range", {"start": 1, "end": frames})
    project = read_project(p)
    typed = type_note(project.get("videoType"), "animate")

    def line(l):
        t = f"- {_f2(l['start'])} s, {js.string(l.get('who', js.MISSING))}: \"{js.string(l.get('text', js.MISSING))}\""
        t += f" ({_f2(l['seconds'])} s)" if l["seconds"] else " (not recorded yet: allow ~2.5 words a second)"
        if l.get("words"):
            t += "\n  word by word (s → frame): " + ", ".join(f"{w['text']} {_f2(w['start'])}→{js.rnd(w['start'] * fps) + 1}" for w in l["words"])
        return t
    default_camera = "the style's default"
    cast = " and ".join(c["name"] for c in s["cast"]) if s["cast"] else "no characters"
    parts = [
        f"Animate this shot ({sid}, {js.num_str(s['seconds'])} s = frames 1-{frames} at {js.num_str(fps)} fps) from its card. It is already assembled: the set \"{s['setName'] or 'none'}\" (linked from the library: don't change it), {cast} standing on the set's mark, and \"Shot camera\" where the set's camera is.",
        f"The card: {s['what'] or '(no description)'}\nThe camera: {s['camera'] or default_camera}",
        f"The storyboard sketch (rough framing from the Story stage: where everyone stands, how big they are in the frame, which way they face, their moods and the movement. Use it for the composition, in the style's look, with the real set and characters; if it disagrees with the card, follow the card):\n{s['storyboard']}" if s["storyboard"] else "",
        f"What we hear besides the words (for the timing of the action: a gesture or a move lands on the sound): {s['sound']}" if s["sound"] else "",
        ("What's said (times from the shot's start):\n" + "\n".join(line(l) for l in s["lines"])) if s["lines"] else "Nothing is said in this shot.",
        "Do it in this order: first plan the action beats and land each on its word or sound (who does what, when); then stage the characters' movement through the set (where they start, where they go: they arrive, step, walk, lean, they don't wait on their marks); then the shot camera that serves that action (the style's camera rules); then the faces, gestures and life on top. Check with look (frames mode) and fix what's wrong.",
        FRAMING, ACTING, typed,
        f"The user adds: {ask}" if ask else "",
    ]
    r = shots.ai_start(p, sid, "\n\n".join(x for x in parts if x), label=f"Act it out. {ask}" if ask else "Act it out from its card and the voice")
    _tell(p, phase="animating", shot=sid)
    return r


def animate_all(p):
    """Act out every shot not acted yet (and that can be), in story order, one AI turn after another."""
    if p in _queues:
        raise ValueError("Loranze is already animating every shot.")
    todo = [s["id"] for s in read_animate(p)["shots"] if not s["animated"] and not s["missing"]]
    if not todo:
        return {"started": 0}
    q = {"current": None, "done": 0, "total": len(todo), "stopping": False}
    _queues[p] = q
    _tell(p, phase="queue")

    def run():
        problem = None
        for sid in todo:
            if q["stopping"]:
                break
            q["current"] = sid
            _tell(p, phase="queue")
            ended = turn_ended(p, sid)
            try:
                try:
                    animate_shot(p, sid)
                except Exception as e:
                    if "already working" not in str(e):
                        problem = f"{sid}: {e}"
                        break
                ended.wait()
            finally:
                ended.stop()
            if ended.ev["phase"] == "error" and ended.ev.get("limit"):
                problem = f"Your Claude plan's limit is reached for now ({sid}). Animate everything again later to go on."
                break
            q["done"] += 1
        _queues.pop(p, None)
        if problem:
            _tell(p, phase="error", shot=q["current"], message=problem)
        else:
            _tell(p, phase="queue-done")
    threading.Thread(target=run, daemon=True).start()
    return {"started": len(todo)}


def stop_animate_all(p):
    q = _queues.get(p)
    if not q:
        return {"stopping": False}
    q["stopping"] = True
    _tell(p, phase="queue")
    return {"stopping": True}


def _after_turn(ev):
    """After an AI turn on a story shot: it's acted, and its picture is a frame from the middle."""
    if ev.get("type") != "ai" or ev.get("phase") not in ("done", "error") or not ev.get("project") or not ev.get("shot") or "--" in ev["shot"]:
        return

    def run():
        p, sid = ev["project"], ev["shot"]
        try:
            s = _shot_of(p, sid)
        except Exception:
            return
        f = os.path.join(shot_path(p, sid), "shot.json")
        meta = read_json(f, {}) or {}
        if ev["phase"] == "done" and (ev.get("changed") or ev.get("undo")):
            write_json(f, {**meta, "animated": True, "version": (meta.get("version") or 0) + 1})
        try:
            shots.preview(p, sid, frame=max(1, js.rnd(s["seconds"] * read_animate(p)["fps"] / 2)), size=540)
        except Exception:
            pass
        _tell(p, phase="animated", shot=sid)
    threading.Thread(target=run, daemon=True).start()


listen(_after_turn)
