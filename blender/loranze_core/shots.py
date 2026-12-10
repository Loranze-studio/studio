# SPDX-License-Identifier: GPL-3.0-or-later
"""Shots in Blender: Loranze IS this Blender. Its window holds the 3D view with the studio around it; opening another
shot saves the current one and opens the next file here. Everything that touches Blender goes through one lock (one
thing at a time, in order) and runs on Blender's main thread (main.call). Every change Loranze makes is snapshotted
first, so it can be undone. No socket and no polling: the bridge's own command functions are called in place.

A "slot" is what Blender's window works on: a shot (its id), or another kind of file named `<kind>--<id>` (a set:
`set--trench`), each kind saying where its file is, so the editor works on any of them the same way."""
import json
import os
import re
import secrets
import threading
import time

from . import agent, main
from .projects import home, now_iso, project_path, read_json, read_project, read_text, shot_path, write_json
from .server import emit

PANELS = {"left": 280, "right": 360, "bottom": 230}   # the studio's three panels in Blender's window
FRAME_STRIP = 30                                       # the page bar's strip over Blender's top bar
FULL_STAGES = {"story", "studio"}                      # pages that cover the 3D view
READ_ONLY = {"get_scene_info", "look", "search_assets", "get_addon_status", "record_trajectory_feedback"}

_busy = threading.RLock()   # one thing at a time in Blender, in order
engine = {"current": None, "seen": None, "hub": None, "view": None, "hold": None, "since": time.time() * 1000, "watching": False}
_slots = {}                 # "project/slot" -> {"undo": [snapshot numbers], "version": preview version}
_kinds = {}                 # kind -> fn(project, id) -> (dir, file)


# ---------- Blender, called in place ----------

def call(method, timeout=900.0, **params):
    """One of the bridge's commands (blender/loranze_bridge), run on Blender's main thread."""
    def run():
        from loranze_bridge import commands, window
        r = commands.METHODS[method](**params)
        import bpy
        if not bpy.app.background:
            window.redraw()   # the change shows in Blender's window now, not at the next mouse move
        return r
    return main.call(run, timeout)


def _try(method, **params):
    try:
        return call(method, **params)
    except Exception:
        return None


def key_of(p, s):
    return f"{p}/{s}"


def add_slot_kind(kind, where):
    _kinds[kind] = where


def slot(p, s):
    m = re.match(r"^([a-z]+)--([a-z0-9-]+)$", s or "")
    if m and m.group(1) in _kinds:
        return _kinds[m.group(1)](p, m.group(2))
    d = shot_path(p, s)
    return d, os.path.join(d, "shot.blend")


def slot_dir(p, s):
    return slot(p, s)[0]


def file_of(p, s):
    return slot(p, s)[1]


def _state(key):
    return _slots.setdefault(key, {"undo": [], "version": 0})


# ---------- holding Blender's window on one slot (an AI turn holds its shot) ----------

def hold(p, s, why):
    """Keep Blender's window on this slot until the returned function is called."""
    key = key_of(p, s)
    h = engine["hold"]
    if h and h["key"] != key:
        raise ValueError(f"{h['why']} Wait for it to finish, or stop it.")
    mine = {"key": key, "why": why}
    engine["hold"] = mine

    def unhold():
        if engine["hold"] is mine:
            engine["hold"] = None
    return unhold


def held_by():
    return engine["hold"]["why"] if engine["hold"] else None


def _may_open(key):
    h = engine["hold"]
    if h and h["key"] != key:
        raise ValueError(f"{h['why']} Wait for it to finish, or stop it.")


# ---------- events ----------

def tell(key, ev):
    p, s = key.split("/", 1)
    emit({**ev, "project": p, "shot": s})


def broadcast(ev):
    emit(ev)


# ---------- using a slot ----------

def use(p, s, fn):
    """Do fn(state) with Blender holding this slot: switches files when another is asked for (saving the one that
    was open). One thing at a time."""
    key = key_of(p, s)
    with _busy:
        _may_open(key)
        f = file_of(p, s)
        if not os.path.exists(f):
            raise ValueError("that isn't built yet" if "--" in s else f"no shot {s} in {p}")
        if engine["current"] != key:
            _try("play", on=False)   # stop playback first, or the shot is saved mid-play and the next opens playing
            if engine["current"] and not engine["current"].startswith("@"):
                _try("save")
            # nothing known open yet (Loranze just started): keep the file if Blender already has it
            call("open", path=f, **({} if engine["current"] else {"keep": True}))
            engine["current"], engine["seen"] = key, None
        return fn(_state(key))


def release(p, s):
    """Blender lets go of a slot's file (saved first), so it can be moved or swapped; it opens again when next used."""
    with _busy:
        h = engine["hold"]
        if h and h["key"] == key_of(p, s):
            raise ValueError(f"{h['why']} Wait for it to finish, or stop it.")
        if engine["current"] == key_of(p, s):
            _try("save")
            engine["current"] = None
        return {"released": True}


def save_open_shot():
    """Save the shot open in Blender's window (before something else reads its file, like Render all)."""
    with _busy:
        if engine["current"] and not engine["current"].startswith("@"):
            call("save")


# ---------- the app page (frame): the whole window, or the page bar above the 3D editor ----------

def _frame_full(stage):
    v = engine["view"]
    return not (v and v.get("project")) or bool(v.get("overview")) or stage in FULL_STAGES


def _frame_spec(url, stage=None):
    v = engine["view"]
    if stage is None and v and v.get("project"):
        stage = read_project(v["project"])["stage"]
    return {"url": f"{url}&embed=frame", "size": FRAME_STRIP, "show": True, "full": _frame_full(stage if v and v.get("project") else None)}


def show_frame(stage):
    """Lay Blender's window out for what's open: the app page over all of it, or the 3D editor under the page bar."""
    full = _frame_full(stage)
    if not engine["hub"]:
        return {"full": full}
    with _busy:
        call("panels", panels={"frame": _frame_spec(engine["hub"], stage)})
    return {"full": full}


def start_hub(url):
    """Loranze is one window, this Blender's: the studio's panels around the 3D view. `url`: the studio's address."""
    engine["hub"] = url
    with _busy:
        panels = {side: {"url": f"{url}&embed={side}", "size": size} for side, size in PANELS.items()}
        call("panels", panels={**panels, "frame": _frame_spec(url)})
        mode = theme()
        if mode != "system":
            _try("theme", mode=mode)
    _watch()


def show_overview(on):
    """Show the open project's overview (Mission Control), or go back to its stage."""
    v = engine["view"]
    if not (v and v.get("project")):
        return current_view()
    engine["view"] = {**v, "overview": bool(on)}
    _keep_view(engine["view"])
    emit({"type": "open", **engine["view"]})
    try:
        show_frame(read_project(v["project"])["stage"])
    except Exception:
        pass
    return engine["view"]


# ---------- light or dark (the studio and Blender together) ----------

def _theme_file():
    return os.path.join(home(), ".state", "theme.json")


def theme():
    m = (read_json(_theme_file(), {}) or {}).get("mode")
    return m if m in ("light", "dark") else "system"


def set_theme(mode):
    m = mode if mode in ("light", "dark") else "system"
    try:
        write_json(_theme_file(), {"mode": m})
    except OSError:
        pass
    emit({"type": "theme", "mode": m})
    if engine["hub"]:
        _try("theme", mode=None if m == "system" else m)
    return {"mode": m}


# ---------- showing a file that isn't a shot (a character from the library) ----------

CAMERA_VIEW = """
for w in bpy.context.window_manager.windows:
    for a in w.screen.areas:
        if a.type == "VIEW_3D":
            for sp in a.spaces:
                if sp.type == "VIEW_3D":
                    sp.region_3d.view_perspective = "CAMERA"   # the look stays the user's choice (the header)
            a.tag_redraw()
"""


def show_file(f):
    """Show a file in Blender's window as it is (a character being designed): the shot open is saved first, this file
    is never saved by Loranze (it is rebuilt from its look), and the 3D view looks through its camera."""
    with _busy:
        _may_open(None)
        if not os.path.exists(f):
            raise ValueError("that file isn't built yet")
        if engine["current"] and not engine["current"].startswith("@"):
            _try("save")
        call("open", path=f)
        engine["current"], engine["seen"] = f"@{f}", None
        _try("run_python", code=CAMERA_VIEW)
        return {"file": f}


def shown_file():
    c = engine["current"]
    return c[1:] if c and c.startswith("@") else None


# ---------- what the studio has open (one for all its panels) ----------

def current_view():
    return engine["view"] or {"project": None, "shot": None}


def _view_file():
    return os.path.join(home(), ".state", "view.json")


def last_view():
    """What was open when Loranze last ran, so a restart comes back to it."""
    v = read_json(_view_file())
    if not v or not v.get("project"):
        return None
    try:
        read_project(v["project"])
    except Exception:
        return None   # deleted since
    return {"project": v["project"], "shot": v["shot"] if isinstance(v.get("shot"), str) else None, "overview": bool(v.get("overview"))}


def _keep_view(v):
    try:
        write_json(_view_file(), {**v, "at": now_iso()})
    except OSError:
        pass


def open_view(project=None, shot=None, overview=None):
    """Open a project (its first shot, or `shot`) in Blender, and tell every panel. project None: back to the list."""
    if not project:
        engine["view"] = None
        _keep_view({"project": None, "shot": None})
        emit({"type": "open", "project": None, "shot": None, "overview": False})
        try:
            show_frame(None)
        except Exception:
            pass
        return current_view()
    v = engine["view"]
    same = bool(v and v.get("project") == project)
    over = overview if isinstance(overview, bool) else bool(v.get("overview")) if same else True
    p = read_project(project)
    h = engine["hold"]
    held = h["key"][len(project) + 1:] if h and h["key"].startswith(f"{project}/") else None
    s = shot or held or (p["shots"][0]["id"] if p["shots"] else None)
    if s:
        use(project, s, lambda st: write_manifest(project, s))
    engine["view"] = {"project": project, "shot": s, "overview": over}
    try:
        show_frame(p["stage"])
    except Exception:
        pass
    _keep_view(engine["view"])
    emit({"type": "open", **engine["view"]})   # all of it: a panel left without `overview` draws the wrong page
    return engine["view"]


# ---------- following Blender's window: the selection, the frame, and changes made there ----------

def _watch():
    """A few times a second, on Blender's main thread, look at what the user is doing in the window and tell the
    studio what moved on: selection, frame, changed (anything edited), window (mode). Skipped while Loranze itself is
    working in Blender (the file may be changing under it)."""
    if engine["watching"]:
        return
    engine["watching"] = True
    import bpy

    def tick():
        key = engine["current"]
        if not key or key.startswith("@") or not _busy.acquire(blocking=False):
            return 0.2
        try:
            if engine["current"] != key:
                return 0.2
            from loranze_bridge import window
            now = window.state()
            was = engine["seen"] or {}
            engine["seen"] = now
            if now.get("active") != was.get("active") or str(now.get("selected")) != str(was.get("selected")):
                tell(key, {"type": "selection", "selected": now.get("selected"), "active": now.get("active")})
            if now.get("frame") != was.get("frame") or now.get("playing") != was.get("playing"):
                tell(key, {"type": "frame", "frame": now.get("frame"), "playing": now.get("playing")})
            if now.get("rev") != was.get("rev"):
                tell(key, {"type": "changed", "rev": now.get("rev")})
            if now.get("mode") != was.get("mode") or now.get("simple") != was.get("simple"):
                tell(key, {"type": "window", "mode": now.get("mode"), "simple": now.get("simple")})
        except Exception as e:
            print(f"Loranze: watching the window failed: {e}", flush=True)
        finally:
            _busy.release()
        return 0.2
    main.call(lambda: bpy.app.timers.register(tick, first_interval=0.2, persistent=True))


# ---------- reading ----------

def write_manifest(p, s):
    m = call("manifest")
    with open(os.path.join(slot_dir(p, s), "manifest.json"), "w", encoding="utf-8") as f:
        f.write(json.dumps(m, indent=1, ensure_ascii=False))
    return m


def manifest(p, s):
    return use(p, s, lambda st: write_manifest(p, s))


def preview(p, s, frame=None, size=960, quick=False):
    def run(st):
        call("render_preview", out_dir=os.path.join(slot_dir(p, s), "previews"), frame=frame, **({"size": 540, "samples": 4} if quick else {"size": size}))
        st["version"] += 1
        return {"version": st["version"], "frame": frame}
    return use(p, s, run)


def go_to_frame(p, s, n):
    return use(p, s, lambda st: {"frame": call("frame", n=n)})


def play(p, s, on=None):
    return use(p, s, lambda st: {"playing": call("play", on=on)})


def set_sound(p, s, sound):
    return use(p, s, lambda st: call("sound", **sound))


def select(p, s, ids=(), active=None, focus=False):
    return use(p, s, lambda st: call("select", ids=list(ids or []), active=active, focus=bool(focus)))


def window_ui(p, s, simple=None, camera=None):
    def run(st):
        if camera:
            call("view_camera")
        return {} if simple is None else call("ui", simple=simple)
    return use(p, s, run)


# ---------- changing (all undoable) ----------

def change(p, s, fn, what="Loranze change"):
    """Snapshot, do it, save, refresh the scene list. Blender's own Ctrl+Z also sees it as one step."""
    def run(st):
        call("save")
        st["undo"].append(call("snapshot"))
        result = fn()
        _try("undo_push", message=what)
        call("save")
        write_manifest(p, s)
        return {"result": result, "undo": len(st["undo"])}
    return use(p, s, run)


def set_object(p, s, oid, props):
    r = change(p, s, lambda: call("set", id=oid, **(props or {})), "Loranze: change")
    return {"entry": r["result"], "undo": r["undo"]}


def camera_to_view(p, s):
    r = change(p, s, lambda: call("camera_to_view"), "Loranze: camera to view")
    return {**(r["result"] or {}), "undo": r["undo"]}


EDITS = {"duplicate", "delete", "add", "show_all", "key_insert", "key_delete", "key_move", "set_range"}


def edit(p, s, op, params=None):
    """The timeline's edits (and the basic ones): keys, the shot's length, duplicate, delete, add, show_all."""
    if op not in EDITS:
        raise ValueError(f"unknown edit {op}")
    return change(p, s, lambda: call(op, **(params or {})), f"Loranze: {op.replace('_', ' ', 1)}")


def undo(p, s):
    """Undo Loranze's last change (and anything done by hand in Blender's window since)."""
    def run(st):
        if not st["undo"]:
            return {"undo": 0, "nothing": True}
        call("restore", n=st["undo"].pop())
        write_manifest(p, s)
        return {"undo": len(st["undo"])}
    return use(p, s, run)


def status(p, s):
    st = _slots.get(key_of(p, s))
    return {"open": engine["current"] == key_of(p, s), "blender": 1, "mode": "shown", "undo": len(st["undo"]) if st else 0,
            "version": st["version"] if st else 0}


# ---------- the AI: one turn of the user's Claude Code, scoped, watched live in Blender's window, one undo ----------

# ---------- the handover: what a fresh AI session needs from the turns before it ----------
# A turn in a NEW session (fresh=True) remembers nothing, which keeps every turn's cost flat (a resumed session
# re-reads all earlier turns on every step). Each file keeps ONE handover (<slot dir>/handover.md): what's been done,
# what's left, what not to break. A fresh turn reads it first and ends its answer with it rewritten.

HANDOVER_ASK = """When you finish, end your answer with this file's handover rewritten for whoever works on it next
(a new session that won't see this conversation), after a line that says only HANDOVER:
- Done: what this file has now, by exact object/collection names (keep what the old handover said that's still
  true, add what you did);
- Left: what still needs doing, and anything you were setting up for later (a move still under way);
- Don't break: what the next turn must keep.
At most 25 short lines. Facts anyone can read in the file (positions, frames) needn't be repeated."""
HANDOVER_MAX = 4000   # characters kept


def handover_of(text):
    """The HANDOVER block at the end of an answer (or None)."""
    m = re.search(r"(?im)^\W*handover\W*:?\W*$", text or "")
    if not m:
        return None
    note = (text or "")[m.end():].strip()
    return note[:HANDOVER_MAX] or None


def _handover_file(p, s):
    return os.path.join(slot_dir(p, s), "handover.md")


def read_handover(p, s):
    f = _handover_file(p, s)
    return read_text(f).strip() if os.path.exists(f) else ""


def keep_handover(p, s, text, by=None):
    with open(_handover_file(p, s), "w", encoding="utf-8") as fh:
        fh.write(f"<!-- {now_iso()}{' · ' + by if by else ''} -->\n{text.strip()}\n")


def _handover_brief(p, s):
    h = re.sub(r"^<!--.*?-->\n", "", read_handover(p, s))
    return ("This file's handover, left by the turns before you (they can't be asked; the file itself is the truth if "
            "they disagree):\n" + h) if h else "No handover yet: you're the first to work on this file."


_turns = {}     # turn id -> its state
_running = {}   # "project/slot" -> turn id


def _family(manifest, oid):
    """An object and all its parts (what a turn about that object may change)."""
    kids = {}
    for o in manifest["objects"]:
        if o.get("parent"):
            kids.setdefault(o["parent"], []).append(o["id"])
    out, todo = [], [oid]
    while todo:
        x = todo.pop()
        if x not in out:
            out.append(x)
            todo += kids.get(x, [])
    return out


def ai_start(p, s, message, scope=None, label=None, fresh=False, model=None):
    """Start a turn. scope: the clicked object's id (only it and its parts may change), or None for the whole shot.
    label: what the studio shows as the request, when Loranze wrote the brief the AI gets.
    fresh: a new AI session (it remembers no earlier turn): it reads the file's handover first and rewrites it at
    the end. model: another model for it."""
    key = key_of(p, s)
    if key in _running:
        raise ValueError("Loranze Agent is already working on this shot.")
    turn = secrets.token_hex(8)
    _running[key] = turn
    try:
        what = f"the {s.split('--')[0]} {s.split('--')[1]}" if "--" in s else f"shot {s}"
        unhold = hold(p, s, f"Loranze Agent is working on {what}.")
    except Exception:
        _running.pop(key, None)
        raise
    try:
        def prep(st):
            call("save")
            n = call("snapshot")
            st["undo"].append(n)   # the whole turn is one undo
            return {"n": n, "before": call("manifest"), "user": _try("state")}
        pr = use(p, s, prep)
    except Exception:
        _running.pop(key, None)
        unhold()
        raise
    allowed = _family(pr["before"], scope) if scope else None
    port = os.environ.get("LORANZE_BLENDERMCP_PORT")
    if not port:
        _running.pop(key, None)
        unhold()
        raise ValueError("Loranze Agent works in Blender's window (BlenderMCP isn't running).")
    t = {"project": p, "shot": s, "key": key, "allowed": allowed, "n": pr["n"], "before": pr["before"], "acted": False, "unhold": unhold, "done": False, "run": None,
         "fresh": fresh, "label": label}
    _turns[turn] = t

    def name(i):
        return next((o.get("name") for o in pr["before"]["objects"] if o["id"] == i), i)
    others = [f'"{name(i)}"' for i in ((pr["user"] or {}).get("selected") or []) if i != scope]
    seeing = f"\nAlso selected in Blender: {', '.join(others)}." if others else ""
    f = file_of(p, s)
    where = (f"\n\nYou are working in the file Blender has open ({os.path.basename(os.path.dirname(f))}/{os.path.basename(f)}). "
             'Never open, load, revert or "save as" another .blend file: Loranze saves this one for you.')
    frame = pr["before"]["scene"]["frame"]
    if scope:
        prompt = (f'The user selected "{name(scope)}" at frame {frame}. Change ONLY it (and its parts: {", ".join(chr(34) + name(i) + chr(34) for i in allowed)}).'
                  f"{seeing}\n\nTheir request: {message}")
    else:
        prompt = f"Frame {frame}. The request is about the whole shot.{seeing}\n\nTheir request: {message}"
    if fresh:
        prompt = _handover_brief(p, s) + "\n\n" + prompt + "\n\n" + HANDOVER_ASK
    tell(key, {"type": "ai", "phase": "start", "turn": turn, "scope": scope, "message": label or message})
    style = vtype = None
    try:
        pj = read_project(p)
        style, vtype = pj.get("style"), pj.get("videoType")
    except Exception:
        pass

    def on_event(ev):
        if ev["type"] == "step":
            if ev["tool"] not in READ_ONLY:
                t["acted"] = True
            tell(key, {"type": "ai", "phase": "step", "turn": turn, "say": ev["say"], "tool": ev["tool"]})
        elif ev["type"] == "text":
            tell(key, {"type": "ai", "phase": "text", "turn": turn, "text": ev["text"]})
        else:
            try:
                _finish(turn, ev)
            except Exception as e:
                tell(key, {"type": "ai", "phase": "error", "turn": turn, "message": str(e)})
    try:
        t["run"] = agent.run_turn(project_path(p), prompt + where, on_event, style=style, video_type=vtype, mode="blender", blender_port=int(port),
                                  fresh=fresh, model=model)
    except Exception as e:   # it never started: nothing to undo, and the shot is free again
        _turns.pop(turn, None)
        _running.pop(key, None)
        unhold()
        st = _state(key)
        st["undo"] = [x for x in st["undo"] if x != pr["n"]]
        tell(key, {"type": "ai", "phase": "error", "turn": turn, "message": str(e)})
        raise
    return {"turn": turn}


def _finish(turn, ev):
    """The end of a turn: check nothing outside the selection changed (else undo it all), tidy the undo list."""
    t = _turns.get(turn)
    if not t or t["done"]:
        return
    t["done"] = True
    moved = {"file": None}

    def run(st):
        after = call("manifest")
        f = file_of(t["project"], t["shot"])
        if after.get("file") and os.path.realpath(after["file"]) != os.path.realpath(f):
            # the turn opened another file itself: Blender's window goes back to this shot as it was before the turn
            moved["file"] = after["file"]
            call("open", path=f)
            call("restore", n=t["n"])
            st["undo"] = [x for x in st["undo"] if x != t["n"]]
            engine["seen"] = None
            write_manifest(t["project"], t["shot"])
            return {"changed": [], "outside": [], "reverted": True, "undo": len(st["undo"])}
        was = {o["id"]: json.dumps(o, sort_keys=True) for o in t["before"]["objects"]}
        now = {o["id"]: json.dumps(o, sort_keys=True) for o in after["objects"]}
        changed = [i for i in dict.fromkeys([*was, *now]) if was.get(i) != now.get(i)]
        outside = [i for i in changed if i not in t["allowed"]] if t["allowed"] is not None else []
        reverted = False
        if outside:
            call("restore", n=t["n"])   # the fence: put the whole turn back
            st["undo"] = [x for x in st["undo"] if x != t["n"]]
            reverted = True
        elif not changed and not t["acted"]:
            st["undo"] = [x for x in st["undo"] if x != t["n"]]   # it only looked: nothing to undo
        if not reverted and (changed or t["acted"]):
            _try("undo_push", message="Loranze Agent")
        call("save")
        write_manifest(t["project"], t["shot"])
        return {"changed": [] if reverted else changed, "outside": outside, "reverted": reverted, "undo": len(st["undo"])}
    try:
        outcome = use(t["project"], t["shot"], run)
    finally:
        # whatever happened, the shot is free again: Blender's window may move, and a new turn may start
        t["unhold"]()
        _running.pop(t["key"], None)
        _turns.pop(turn, None)
    if t["fresh"] and ev["type"] != "error" and not outcome.get("reverted"):
        note = handover_of(ev.get("text"))
        if note:
            try:
                keep_handover(t["project"], t["shot"], note, t["label"])
            except OSError:
                pass
    if moved["file"]:
        tell(t["key"], {"type": "ai", "phase": "error", "turn": turn, **outcome,
                        "message": f"Loranze Agent opened another file ({os.path.basename(moved['file'])}) instead of working in this one, so its turn was undone. Ask again."})
    elif ev["type"] == "error":
        tell(t["key"], {"type": "ai", "phase": "error", "turn": turn, "message": ev.get("message"), "limit": ev.get("limit"), "stopped": ev.get("stopped"), **outcome})
    else:
        tell(t["key"], {"type": "ai", "phase": "done", "turn": turn, "text": ev.get("text"), "cost": ev.get("cost"), "ms": ev.get("ms"), "usage": ev.get("usage"), **outcome})


def ai_stop(p, s):
    turn = _running.get(key_of(p, s))
    t = turn and _turns.get(turn)
    if not t:
        return {"stopped": False}
    if t["run"]:
        t["run"].stop()
    return {"stopped": True}


def engine_info():
    return {"mode": "shown", "hub": bool(engine["hub"]), "since": engine["since"], "current": engine["current"], "view": engine["view"], "held": held_by()}
