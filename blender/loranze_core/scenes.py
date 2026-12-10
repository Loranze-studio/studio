# SPDX-License-Identifier: GPL-3.0-or-later
"""One Blender file per scene: PROTOTYPE (plans.md "One Blender file per scene"). Not in the studio yet.

A scene's file (scenes/<id>/scene.blend, made by blender/assemble_scene.py) is a slot of Blender's window,
`scene--<id>`, so it opens, saves, undoes and takes AI turns like a shot does. Acting runs ONE TURN PER SHOT, in story
order, inside the scene's file: each turn starts from the world exactly as the previous shot left it.

What keeps it cheap, and lets each turn know what was done and what's left:
- Each shot turn is a NEW AI session (a resumed one re-reads every earlier turn on every step: the 4th shot of the
  first test cost 4x the first). It reads the scene's HANDOVER first (scenes/<id>/handover.md: done, left, don't
  break) and rewrites it at the end (shots.py). The brief adds where everything stands at the shot's first frame,
  measured here. The AI's tools (blender/scene_state.py, through execute_blender_code): summary() for what's been
  done per shot, check() for camera speed, framing and the join.
- A quiet guard, not a rule: before a turn, every curve gets a key at the edges of the shot's frames (+ a handle),
  so keys added inside don't bend the animation of other shots; after it, something still that it keyed holds
  where it was outside. Anything that still changed outside is reported in the handover, never undone.
- After a turn, every shot's frames are fingerprinted. A later shot whose frames changed is marked "starts
  differently now" (act it again, or keep it). Renders reuse a shot's clip by the same fingerprint.
- Loranze is style-agnostic: how shots join, how things act and look is the style's brief. Loranze's own no-AI
  helpers (steadying a jittering lens, smoothing the camera through the joins) run only when the style's
  style.json asks for them ("scene": {...}).

  scenes/<id>/assemble.json   what the scene is built from (assemble_scene.py), including each shot's start/end
  scenes/<id>/scene.json      areas, which shots are acted, their fingerprints, which are stale, checks, costs
"""
import json
import os
import re
import subprocess
import threading
import time

from . import js, main, shots
from .characters import BLENDER_DIR, blender_bin, blender_says, child_env
from .projects import now_iso, project_path, read_json, read_project, type_note, write_json
from .server import emit
from .sets import turn_ended
from .story import read_story

KIND = "scene"
HANDLE = 12        # frames either side of a shot that its turn may key, to blend into its neighbours
WATCH_STEP = 3     # what changed outside a turn's frames is looked for at every 3rd frame
_queues = {}       # project -> the running "act out the scene" queue


def scene_dir(p, sc):
    return os.path.join(project_path(p), "scenes", sc)


def _where(p, sc):
    d = scene_dir(p, sc)
    return d, os.path.join(d, "scene.blend")


shots.add_slot_kind(KIND, _where)


def slot(sc):
    return f"{KIND}--{sc}"


def style_scene(p):
    """What this project's style asks of Loranze's own (no-AI) helpers in a scene, from styles/<id>/style.json
    "scene": {"steady_lens": bool, "lens_flips_max": n, "smooth_joins": bool, "join_floors": {...}}. Nothing on unless the style says so:
    Loranze doesn't know what a style wants (a jittery handheld lens, or hard cuts at the joins, may be the point)."""
    from .agent import STYLES_DIR
    style = (read_project(p) or {}).get("style")
    if not style or not re.match(r"^[a-z0-9-]+$", style):
        return {}
    return (read_json(os.path.join(STYLES_DIR, style, "style.json"), {}) or {}).get("scene") or {}


def act_model():
    """The model shot turns use: LORANZE_ACT_MODEL (e.g. sonnet: cheaper), else the one every turn uses."""
    return os.environ.get("LORANZE_ACT_MODEL") or None


def read_scene(p, sc):
    spec = read_json(os.path.join(scene_dir(p, sc), "assemble.json"))
    if not spec:
        raise ValueError(f"scene {sc} isn't assembled yet")
    info = read_json(os.path.join(scene_dir(p, sc), "scene.json"), {}) or {}
    fps = int(spec.get("fps", 24))
    rows = []
    for s in spec["shots"]:
        a, b = 1 + js.rnd(s["start"] * fps), js.rnd(s["end"] * fps)
        rows.append({**s, "frames": [a, b], "acted": s["id"] in (info.get("acted") or []),
                     "stale": (info.get("stale") or {}).get(s["id"])})
    return {"id": sc, "fps": fps, "frames": spec["frames"], "shots": rows, "areas": info.get("areas") or {},
            "checks": info.get("checks") or {}, "costs": info.get("costs") or {}, "joins": info.get("joins"),
            "made": os.path.exists(_where(p, sc)[1])}


def _info(p, sc):
    return read_json(os.path.join(scene_dir(p, sc), "scene.json"), {}) or {}


def _write_info(p, sc, **kv):
    f = os.path.join(scene_dir(p, sc), "scene.json")
    info = read_json(f, {}) or {}
    info.update(kv)
    write_json(f, info)


def assemble(p, sc):
    """Build the scene's file from its assemble.json, in a Blender with no window. Returns what it found."""
    d = scene_dir(p, sc)
    b = blender_bin()
    if not b:
        raise ValueError("Loranze can't find Blender.")
    r = subprocess.run([b, "-b", "--factory-startup", "--python", os.path.join(BLENDER_DIR, "assemble_scene.py"), "--", d],
                       stdin=subprocess.DEVNULL, capture_output=True, env=child_env())
    log = r.stdout.decode("utf-8", "replace") + r.stderr.decode("utf-8", "replace")
    line = next((l for l in log.splitlines() if l.startswith("LORANZE_BUILT ")), None)
    if r.returncode != 0 or not line:
        raise ValueError(blender_says(log, r.returncode))
    built = json.loads(line[len("LORANZE_BUILT "):])
    _write_info(p, sc, areas=built["areas"], acted=[], checks={}, stale={}, prints={}, costs={})
    return built


# ---------- measuring the file (on Blender's main thread) ----------

def _ss():
    import scene_state   # blender/scene_state.py (bpy only; also the render Blender's and the AI's)
    return scene_state


def _guard_before(lo, hi, done):
    """On Blender's main thread, before a turn on frames lo..hi: protect the frames of other shots already acted
    (`done`: their [first, last] frames) by pinning the curves at that edge; note how those frames look now. Frames
    of shots not acted yet aren't protected: this turn's ending carries on into them."""
    ss = _ss()
    before = any(b < lo for a, b in done)
    after = any(a > hi for a, b in done)
    frames = _watched(lo, hi, done)
    return {"pinned": ss.pin(lo, hi, before=before, after=after), "frames": frames,
            "world": ss.sample(frames), "still": ss.still()}


def _guard_after(g, lo, hi):
    """After it: hold what it newly keyed (on the protected sides), then what still changed in other acted shots'
    frames, or in what shows in every frame (for the handover)."""
    ss = _ss()
    ss.hold(g["pinned"], lo, hi)
    out = [f"\"{d['what']}\" {d['how']} from frame {d['frame']}" for d in ss.diff(g["world"], ss.sample(g["frames"]))]
    new_ok = [k for k in ss.still_diff(g["still"], ss.still()) if k in g["still"]]   # things made in the turn are fine
    return out + [f"{k} changed (it shows in every shot)" for k in new_ok]


def _watched(lo, hi, done):
    """Every 3rd frame of the other acted shots, outside lo..hi."""
    return sorted({f for a, b in done for f in range(a, b + 1, WATCH_STEP) if f < lo or f > hi})


def _prints(rows):
    """Each shot's fingerprint (its frames, every 2nd one) and the frame-independent one."""
    ss = _ss()
    out = {r["id"]: ss.digest(range(r["frames"][0], r["frames"][1] + 1, 2), with_still=False) for r in rows}
    out["_still"] = ss.digest([], with_still=True)
    return out


def _vec(v):
    return "(" + ", ".join(js.num_str(round(x, 2)) for x in v) + ")"


def _start_state(a, cast_names):
    """Where everything stands at frame a and how it's moving (from frame a-4): text for the brief."""
    import math
    import bpy
    from mathutils import Vector
    sc = bpy.context.scene
    fps = sc.render.fps / (sc.render.fps_base or 1)
    now = sc.frame_current
    who = [o for o in sc.objects if o == sc.camera or o.name in cast_names or o.get("loranze_role") == "character"
           or o.name.startswith("Set:")]
    seen = {}
    try:
        for f in (max(sc.frame_start, a - 4), a):
            sc.frame_set(f)
            for o in who:
                m = o.matrix_world
                ahead = Vector((0, 0, -1)) if o.type == "CAMERA" else Vector((0, -1, 0))   # a camera looks down -Z; a character faces -Y
                seen.setdefault(o.name, []).append((m.translation.copy(), m.to_quaternion() @ ahead,
                                                    o.data.lens if o.type == "CAMERA" else None, o.hide_render, m.to_euler()))
    finally:
        sc.frame_set(now)
    lines = []
    dt = max(1, a - max(sc.frame_start, a - 4)) / fps
    for name, s in seen.items():
        (p0, _, l0, _, _), (p1, d1, l1, hid, eu) = s[0], s[-1]
        v = (p1 - p0) / dt
        moving = f"moving {_vec(v)} m/s" if v.length > 0.05 else "still"
        if name == (sc.camera.name if sc.camera else None):
            lines.append(f"- camera \"{name}\": at {_vec(p1)}, looking along {_vec(d1)}, lens {l1:.0f} mm"
                         + (f" (changing {((l1 - l0) / dt):+.1f} mm/s)" if abs(l1 - l0) > 0.05 else "") + f", {moving}")
        elif name.startswith("Set:"):
            lines.append(f"- \"{name}\": at {_vec(p1)}, tilted {_vec([round(math.degrees(x), 1) for x in eu])}°, {moving}")
        else:
            lines.append(f"- \"{name}\": at {_vec(p1)}, facing {_vec(d1)}, {moving}" + (" (hidden)" if hid else ""))
    return "\n".join(lines)


# ---------- one shot's turn ----------

def _words(p, line_id, start, fps):
    t = (read_json(os.path.join(project_path(p), "audio", "timing.json"), {}) or {}).get("lines", {}).get(line_id) or {}
    return ", ".join(f"{w['text']} {js.rnd((start + w['start']) * fps) + 1}" for w in t.get("words") or [])


WORK_CHEAPLY = """Work in few, large steps (every step re-reads this whole conversation, so steps and pictures are
what a turn costs):
- One execute_blender_code per beat that does the whole beat (all its keys), not one per key or per object.
- Your tools, with text answers (one execute_blender_code each): `import scene_state` then
  `print(scene_state.summary())`: what has been done so far, shot by shot (what's animated, what was made for each
  shot and when it shows, the camera's keys): read it FIRST, with the handover;
  `print(scene_state.check({a}, {b}, cast={cast}, before={before}))`: camera turning and zoom against the limits,
  who is cut by the frame's edge, the join's speed. Fix what it says.
- Look with pictures at most 3 times: look(mode="frames", view="camera", frame_count=6, max_size=384) across your
  stretch; a single frame at max_size=512 only to read a detail. Don't look at the set from outside.
- Your style's own tools and checks (its kit) work here too: use them as the style says.
- Don't read what this brief already tells you (where things stand at your first frame, the areas, the words)."""


def _brief(p, sc, sid, ask="", start=""):
    info = read_scene(p, sc)
    sb = read_story(p)["storyboard"]
    scene = next(x for x in sb["scenes"] if x["id"] == sc)
    cards = {s["id"]: s for s in scene["shots"]}
    names = {x["id"]: x["name"] for x in [*sb["cast"], *sb["sets"]]}
    lines = {l["id"]: l for l in sb["lines"]}
    spec = read_json(os.path.join(scene_dir(p, sc), "assemble.json"))
    fps, rows = info["fps"], info["shots"]
    i = next(k for k, r in enumerate(rows) if r["id"] == sid)
    me, nxt = rows[i], rows[i + 1] if i + 1 < len(rows) else None
    a, b = me["frames"]
    lo, hi = max(1, a - HANDLE), min(info["frames"], b + HANDLE)

    def row(r):
        c = cards.get(r["id"], {})
        state = "THIS TURN" if r["id"] == sid else ("acted" if r["acted"] else "later")
        return (f"- {r['id']} · frames {r['frames'][0]}–{r['frames'][1]} · area: {r.get('area')} · [{state}]\n"
                f"  card: {c.get('what') or '-'}\n  camera note: {c.get('camera') or '-'}"
                + (f"\n  sound: {c['sound']}" if c.get("sound") else ""))
    areas = "\n".join(f"- {k}: \"{v['name']}\" at ({', '.join(js.num_str(x) for x in v['at'])}), about {js.num_str(v['size'])} m across: {v['about']}"
                      for k, v in info["areas"].items())
    said = []
    for l in spec.get("lines") or []:
        lid = os.path.splitext(os.path.basename(l["file"]))[0]
        ln = lines.get(lid) or {}
        said.append(f"- from frame {1 + js.rnd(l['start'] * fps)}: {ln.get('who', '?')}: \"{ln.get('text', '')}\"\n  word → frame: {_words(p, lid, l['start'], fps)}")
    c = cards.get(sid, {})
    cast_ids = c.get("cast") or []
    cast = ", ".join(names.get(x, x) for x in cast_ids) or "no characters"
    pj = read_project(p)
    parts = [
        f"Act out shot {sid} of scene {sc} (\"{scene.get('title')}\"). This scene is ONE Blender file with ONE timeline "
        f"({info['frames']} frames at {fps} fps) in one world: every shot is a stretch of it. How one shot passes to the "
        "next (a camera move, a cut, a dissolve), how things act and how it all looks are this project's style's "
        "call: follow its brief.",
        "The whole scene (so you know where things are coming from and going to):\n" + "\n".join(row(r) for r in rows),
        f"THIS TURN: {sid}, frames {a}–{b} ({js.num_str(round((b - a + 1) / fps, 2))} s), in the area \"{me.get('area')}\". "
        f"Its card: {c.get('what') or '-'}\nCamera note: {c.get('camera') or '-'}\nOn screen: {cast}.",
        f"Your frames: key ONLY between frames {lo} and {hi} (half a second either side of this shot, to blend into "
        "its neighbours). Other frames belong to other shots: no 'clear animation', no new actions replacing old "
        "ones, no changing existing materials, no parenting (it moves things in every shot: a Child Of constraint "
        "keyed on only inside your frames instead). Where the frames next to yours belong to a shot already acted, "
        "Loranze has put a key on every curve at that edge: leave it alone. Where the next shot isn't acted yet, how "
        "you leave things carries on into it (it continues from your last frame). Whatever you still change in "
        "other acted shots' frames, Loranze writes in the handover for the next turn.",
        (f"Continuity: frame {a} is exactly how shot {rows[i - 1]['id']} left everything; continue from there, with no "
         f"jump at frame {a}." if i else f"This is the scene's first shot: it starts the scene at frame {a}.")
        + (f" At frame {a} (measured by Loranze; position in metres, Z up):\n{start}" if start else ""),
        ("The camera: there is ONE camera, \"Scene camera\" (the scene's active camera). Never add another camera, "
         "never switch the active camera, never bind cameras to markers. Its rough keys at each shot's start are "
         "placeholders: replace the ones in your stretch (a cut, if the style wants one, is a jump in its keys). "
         + (f"The next shot ({nxt['id']}) is in the area \"{nxt.get('area')}\": {cards.get(nxt['id'], {}).get('what', '')}" if nxt else
            "This is the scene's last shot.")),
        "The world: the set is linked from the library (don't change what's inside it). A whole part of it can move "
        "by its instance object in this file (\"Set: …\" objects); when it moves, whatever stands on it (characters, "
        "your own things) must move with it: a Child Of constraint to it, its influence keyed 1 inside your frames and 0 "
        "outside, so they stay on it. Its areas, where things happen (Blender coordinates, metres, Z up):\n" + areas
        + "\nThings this shot needs that the set can't move (a lock that falls, splashing water, sand) are your own "
        f"objects: make them in a collection named \"{sid} things\", where the set's own one is, and show them only "
        "while they matter (keyframe hide_render and hide_viewport: hidden outside your frames). Something another "
        "shot already made (look for other \"… things\" collections) is the same object: continue it, don't make a "
        "second one.",
        "What's said (frames are the scene's):\n" + "\n".join(said) if said else "",
        WORK_CHEAPLY.format(a=a, b=b, cast=json.dumps([names.get(x, x) for x in cast_ids]), before="True" if i else "None"),
        type_note(pj.get("videoType"), "animate") or "",
        f"The user adds: {ask}" if ask else "",
    ]
    from .animate import ACTING, FRAMING
    framing = FRAMING.replace("(check it with look before you finish; fix and look again if it fails)",
                              "(measure with scene_state.check, then look once)").replace(
        "for one shot only", "for one shot only (keyed on only while that shot is on screen)")
    parts[-2:-2] = [framing, ACTING]   # both generic: the style's own rules come in its brief
    return "\n\n".join(x for x in parts if x), (lo, hi)


def act_shot(p, sc, sid, ask=""):
    """One AI turn on one shot inside the scene's file (a fresh session with the scene's handover). Returns the
    turn's start; the checks run when it ends."""
    info = read_scene(p, sc)
    row = next((r for r in info["shots"] if r["id"] == sid), None)
    if not row:
        raise ValueError(f"There's no shot {sid} in scene {sc}.")
    key = slot(sc)
    shots.open_view(project=p, shot=key, overview=False)
    sb = read_story(p)["storyboard"]
    names = {x["id"]: x["name"] for x in sb["cast"]}
    card = next((s for x in sb["scenes"] if x["id"] == sc for s in x["shots"] if s["id"] == sid), {})
    cast_names = [names.get(x, x) for x in card.get("cast") or []]
    start = shots.use(p, key, lambda st: main.call(lambda: _start_state(row["frames"][0], cast_names)))
    msg, (lo, hi) = _brief(p, sc, sid, ask, start)
    done = [r["frames"] for r in info["shots"] if r["acted"] and r["id"] != sid]
    guard = shots.use(p, key, lambda st: main.call(lambda: _guard_before(lo, hi, done)))
    ended = turn_ended(p, key)

    def after():
        ended.wait()
        ended.stop()
        ev = ended.ev or {}
        try:
            outside = shots.change(p, key, lambda: main.call(lambda: _guard_after(guard, lo, hi)), "Loranze: hold the other shots")["result"]
        except Exception as e:
            outside = [f"(couldn't be checked: {e})"]
        if outside and ev.get("phase") == "done" and not ev.get("reverted"):
            h = shots.read_handover(p, key)
            shots.keep_handover(p, key, (h.split("-->", 1)[-1] if h.startswith("<!--") else h).strip()
                                + f"\n\nLoranze noticed: {sid}'s turn also changed other acted shots' frames:\n- "
                                + "\n- ".join(outside[:12]), f"{sid} + Loranze")
        try:
            _after_turn(p, sc, sid, ev, cast_names, outside)
        except Exception as e:
            print(f"Loranze: scene {sc} shot {sid}: the checks after its turn failed: {e}", flush=True)
    threading.Thread(target=after, daemon=True).start()
    return shots.ai_start(p, key, msg, label=f"Act out {sid} in scene {sc}", fresh=True, model=act_model())


def _steady(a, b, most):
    """On Blender's main thread: a lens that changes direction more than `most` times inside frames a..b is evened
    out (its keys there averaged with their neighbours, three times). Returns how many keys moved."""
    import bpy
    cam = bpy.context.scene.camera
    ss = _ss()
    if not cam or ss.lens_flips(a, b) <= most:
        return 0
    ad = cam.data.animation_data
    fc = ad and ad.action and next((f for f in getattr(ad.action, "fcurves", []) if f.data_path == "lens"), None)
    if not fc:
        return 0
    ks = [k for k in fc.keyframe_points if a <= k.co.x <= b]
    for _ in range(3):
        vals = [k.co.y for k in ks]
        for j in range(1, len(ks) - 1):
            ks[j].co.y = (vals[j - 1] + 2 * vals[j] + vals[j + 1]) / 4
    for k in ks:
        k.interpolation = "BEZIER"
        k.handle_left_type = k.handle_right_type = "AUTO_CLAMPED"
    fc.update()
    return len(ks)


def _after_turn(p, sc, sid, ev, cast_names, outside=()):
    """After a shot's turn: steady the lens, measure the shot, fingerprint every shot, mark later shots whose frames
    changed, and note what it cost."""
    info = read_scene(p, sc)
    rows = info["shots"]
    row = next(r for r in rows if r["id"] == sid)
    a, b = row["frames"]
    done = ev.get("phase") == "done" and not ev.get("reverted")
    key = slot(sc)
    steadied = 0
    opts = style_scene(p)
    if done and opts.get("steady_lens"):
        most = int(opts.get("lens_flips_max", 2))
        steadied = shots.change(p, key, lambda: main.call(lambda: _steady(a, b, most)), "Loranze: steady the lens")["result"]
    measured = shots.use(p, key, lambda st: main.call(lambda: {
        "camera": _ss().camera_report(a, b), "frame": _ss().in_frame(cast_names, a, b), "prints": _prints(rows)}))
    old = _info(p, sc)
    prints, stale = old.get("prints") or {}, dict(old.get("stale") or {})
    acted = set(old.get("acted") or [])
    if done:
        acted.add(sid)
        stale.pop(sid, None)
        mine = [r["id"] for r in rows].index(sid)
        for r in rows[mine + 1:]:
            if r["id"] in acted and prints.get(r["id"]) and prints[r["id"]] != measured["prints"][r["id"]]:
                stale[r["id"]] = f"starts differently now: {sid} was acted again"
    checks = {**(old.get("checks") or {}), sid: {
        "phase": ev.get("phase"), "reverted": bool(ev.get("reverted")), "outside": list(outside)[:20],
        "camera": measured["camera"], "frame": measured["frame"], "steadied": steadied}}
    costs = {**(old.get("costs") or {}), sid: [*((old.get("costs") or {}).get(sid) or []), {
        "usd": ev.get("cost"), "ms": ev.get("ms"), "steps": ((ev.get("usage") or {}).get("turns")), "phase": ev.get("phase"),
        "reverted": bool(ev.get("reverted")), "at": now_iso()}]}
    _write_info(p, sc, acted=[r["id"] for r in rows if r["id"] in acted], checks=checks, costs=costs, stale=stale,
                prints=measured["prints"] if done else prints)
    emit({"type": "scene", "project": p, "scene": sc, "shot": sid, "phase": ev.get("phase"), "reverted": bool(ev.get("reverted")),
          "stale": stale, "checks": checks[sid]})
    print(f"Loranze: scene {sc} shot {sid} turn {ev.get('phase')}; ${ev.get('cost')}; outside its frames: {len(outside)}; "
          f"stale later shots: {sorted(stale)}", flush=True)


def act_scene(p, sc, ask="", start_at=None, stale_only=False):
    """The scene's shots, in order, one turn each, in the scene's one file. stale_only: only those marked "starts
    differently now" (and whichever become so on the way). Stops at the first turn that fails."""
    if p in _queues:
        raise ValueError("This project is already acting a scene.")
    rows = read_scene(p, sc)["shots"]
    order = [r["id"] for r in rows]
    todo = order[order.index(start_at):] if start_at else order
    q = {"scene": sc, "todo": todo, "done": [], "current": None, "stop": False}
    _queues[p] = q

    def run():
        try:
            for sid in todo:
                if q["stop"]:
                    break
                if stale_only and not (_info(p, sc).get("stale") or {}).get(sid):
                    continue
                q["current"] = sid
                ended = turn_ended(p, slot(sc))
                try:
                    act_shot(p, sc, sid, ask)
                except Exception as e:
                    ended.stop()
                    emit({"type": "scene", "project": p, "scene": sc, "shot": sid, "phase": "error", "message": str(e)})
                    break
                ended.wait()
                ended.stop()
                time.sleep(3)   # act_shot's own listener writes its checks first
                ev = ended.ev or {}
                if ev.get("phase") != "done" or ev.get("reverted"):
                    break
                q["done"].append(sid)
            else:
                if not q["stop"]:
                    joins = smooth_joins(p, sc) if style_scene(p).get("smooth_joins") else None
                    emit({"type": "scene", "project": p, "scene": sc, "phase": "acted", "joins": joins})
        finally:
            _queues.pop(p, None)
    threading.Thread(target=run, daemon=True).start()
    return {"queued": todo, "staleOnly": stale_only}


def stop_scene(p):
    q = _queues.get(p)
    if q:
        q["stop"] = True
        try:
            shots.ai_stop(p, slot(q["scene"]))
        except Exception:
            pass
    return {"stopping": bool(q)}


# ---------- smoothing the joins (no AI) ----------

def _smooth(joins, fps, floors=None):
    """On Blender's main thread: the scene camera's keys near each join get smooth automatic handles; then the camera
    and every character are sampled frame by frame and any jump at a join (in where it is, which way it turns, or the
    camera's zoom) is reported. `floors`: the speeds below which a change at a join isn't a jump (the style's
    "join_floors": {"position": m/s, "turning": °/s, "zoom": ×/s})."""
    import bpy
    sc = bpy.context.scene
    cam = sc.camera
    fixed = 0
    for idb in (cam, cam and cam.data):
        if idb and idb.animation_data and idb.animation_data.action:
            for fc in getattr(idb.animation_data.action, "fcurves", []):
                for k in fc.keyframe_points:
                    if any(abs(k.co.x - j) <= HANDLE for j in joins):
                        k.interpolation = "BEZIER"
                        k.handle_left_type = k.handle_right_type = "AUTO_CLAMPED"
                        fixed += 1
                fc.update()
    movers = [o for o in sc.objects if o.get("loranze_role") == "character" or o == cam]
    now = sc.frame_current
    track = {o.name: [] for o in movers}
    try:
        for f in range(sc.frame_start, sc.frame_end + 1):
            sc.frame_set(f)
            for o in movers:
                m = o.matrix_world
                track[o.name].append((m.translation.copy(), m.to_quaternion(), o.data.lens if o.type == "CAMERA" else 0.0))
    finally:
        sc.frame_set(now)
    ss = _ss()
    fl = floors or {}
    report = []
    for name, pts in track.items():
        speeds = {
            "position": ([(pts[i + 1][0] - pts[i][0]).length * fps for i in range(len(pts) - 1)], fl.get("position", 4.0), "m/s"),
            "turning": ([ss._angle(pts[i][1], pts[i + 1][1]) * fps for i in range(len(pts) - 1)], fl.get("turning", 60.0), "°/s"),
            "zoom": ([abs(pts[i + 1][2] - pts[i][2]) / max(1.0, pts[i][2]) * fps for i in range(len(pts) - 1)], fl.get("zoom", 0.2), "×/s"),
        }
        for kind, (speed, floor, unit) in speeds.items():
            for j in joins:
                i = j - sc.frame_start
                if 2 <= i < len(speed) - 2:
                    around = sorted(speed[max(0, i - 6):i - 1] + speed[i + 2:i + 7])
                    typical = around[len(around) // 2] if around else 0
                    peak = max(speed[i - 1:i + 2])
                    if peak > max(floor, typical * 3):
                        report.append({"what": name, "kind": kind, "frame": j, "speed": round(peak, 2), "usual": round(typical, 2), "unit": unit})
    return {"keys_smoothed": fixed, "jumps": report}


def smooth_joins(p, sc):
    info = read_scene(p, sc)
    joins = [r["frames"][0] for r in info["shots"][1:]]
    res = shots.change(p, slot(sc), lambda: main.call(lambda: _smooth(joins, info["fps"], style_scene(p).get("join_floors"))), "Loranze: smooth the joins")["result"]
    _write_info(p, sc, joins=res)
    return res


# ---------- rendering a scene: one clip per shot's frames, reused while its frames look the same ----------

_renders = {}   # project -> the running scene render


def _render_dir(p, sc):
    return os.path.join(project_path(p), "renders", "scenes", sc)


def render_scene(p, sc, engine="eevee", quality="draft", fresh=False):
    """Render the scene (blender/render_scene.py in a Blender with no window): each shot's frames as their own clip,
    re-rendered only when that shot's frames changed; then the clips joined, with the scene's voice, into
    renders/scenes/<sc>.mp4. Runs in the background; returns at once."""
    if p in _renders:
        raise ValueError("This project is already rendering a scene.")
    info = read_scene(p, sc)
    if not info["made"]:
        raise ValueError(f"Scene {sc} isn't assembled yet.")
    b = blender_bin()
    if not b:
        raise ValueError("Loranze can't find Blender to render with.")
    try:
        shots.save_open_shot()
    except Exception:
        pass
    d = _render_dir(p, sc)
    os.makedirs(d, exist_ok=True)
    job = {"child": None, "state": {"scene": sc, "engine": engine, "quality": quality, "shots": {}, "startedAt": now_iso()}}
    _renders[p] = job
    spec = os.path.join(d, "render.json")
    write_json(spec, {"dir": d, "engine": engine, "quality": quality, "fresh": bool(fresh),
                      "shots": [{"id": r["id"], "frames": r["frames"]} for r in info["shots"]]})

    def run():
        t0 = time.time()
        try:
            child = subprocess.Popen([b, "-b", _where(p, sc)[1], "--factory-startup", "--python", os.path.join(BLENDER_DIR, "render_scene.py"), "--", spec],
                                     stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=child_env())
            job["child"] = child
            log, done = "", None
            for raw in child.stdout:
                line = raw.decode("utf-8", "replace").rstrip("\n")
                log = (log + line + "\n")[-8000:]
                m = re.match(r"^LORANZE_SHOT (\S+) (\w+)", line)
                if m:
                    job["state"]["shots"][m.group(1)] = m.group(2)
                    emit({"type": "scene-render", "project": p, "scene": sc, "shot": m.group(1), "status": m.group(2)})
                if line.startswith("LORANZE_RENDERED "):
                    done = json.loads(line[len("LORANZE_RENDERED "):])
            code = child.wait()
            if code != 0 or not done:
                raise ValueError(blender_says(log, code))
            out = os.path.join(project_path(p), "renders", "scenes", f"{sc}.mp4")
            _join_scene(p, sc, done["clips"], out)
            result = {"engine": engine, "quality": quality, "at": now_iso(), "seconds": round(time.time() - t0),
                      "rendered": done["rendered"], "reused": done["reused"]}
            write_json(os.path.join(project_path(p), "renders", "scenes", f"{sc}.json"), result)
            emit({"type": "scene-render", "project": p, "scene": sc, "phase": "done", **result})
            print(f"Loranze: scene {sc} rendered in {result['seconds']} s; rendered {done['rendered']}, reused {done['reused']}", flush=True)
        except Exception as e:
            emit({"type": "scene-render", "project": p, "scene": sc, "phase": "error", "message": str(e)})
            print(f"Loranze: scene {sc} render failed: {e}", flush=True)
        finally:
            _renders.pop(p, None)
    threading.Thread(target=run, daemon=True).start()
    return {"rendering": sc}


def _join_scene(p, sc, clips, out):
    """The shots' clips (pictures only, same settings) joined without re-encoding, with the scene's voice and the
    video's music mixed in the style's way (sound.py)."""
    from .render import _ffmpeg
    ff = _ffmpeg()
    if not ff:
        raise ValueError("Joining a scene's clips needs ffmpeg (brew install ffmpeg).")
    spec = read_json(os.path.join(scene_dir(p, sc), "assemble.json"))
    d = _render_dir(p, sc)
    lst = os.path.join(d, "list.txt")
    with open(lst, "w", encoding="utf-8") as f:
        f.write("\n".join("file '" + c.replace("'", "'\\''") + "'" for c in clips) + "\n")
    lines = [l for l in spec.get("lines") or [] if os.path.exists(l["file"])]
    from .sound import mix_filter, mix_of, music_file, scene_offset
    music = music_file(p)
    args = [ff, "-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", lst]
    for l in lines:
        args += ["-i", l["file"]]
    if music:
        args += ["-i", music]
    # the voice on top, the music (from where this scene starts in the video) dipping under it, the style's loudness;
    # silence pads the end: the pictures set the length
    mix = mix_filter([(k + 1, l["start"]) for k, l in enumerate(lines)], len(lines) + 1 if music else None, mix_of(p),
                     music_offset=scene_offset(p, sc) if music else 0.0)
    if mix:
        args += ["-filter_complex", mix, "-map", "0:v", "-map", "[aout]", "-c:v", "copy", "-c:a", "aac", "-b:a", "192k", "-shortest"]
    else:
        args += ["-c", "copy"]
    tmp = out[:-4] + ".part.mp4"
    r = subprocess.run([*args, "-movflags", "+faststart", tmp], stdin=subprocess.DEVNULL, capture_output=True)
    if r.returncode != 0:
        raise ValueError(f"joining the scene failed: {r.stderr.decode('utf-8', 'replace')[-300:]}")
    os.replace(tmp, out)
