# SPDX-License-Identifier: GPL-3.0-or-later
"""The Characters stage (docs/PIPELINE.md): every on-screen character in the story gets a look, and Loranze builds
it in Blender from the style's character template (styles/<style>/character.py), in a Blender with no window,
into the shared library. Looks come from Loranze Agent (a `loranze-cast` block) or from the editor by hand. Changing a
character other videos use asks first: change it everywhere, or keep a copy just for this video."""
import json
import math
import os
import re
import subprocess
import threading

from . import agent, js
from .library import free_id, item_dir, keep_in_project, list_items, read_item, set_use, use_of, used_by, write_item
from .projects import DEFAULT_STYLE, project_path, read_project, styles_dir
from .server import emit
from .shots import show_file
from .story import read_story, sketch_words, stage_status

KIND = "character"
BLENDER_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))   # blender/: the build scripts


def vocabulary(style):
    """The style's character vocabulary (styles/<style>/character.json): the fields its template reads."""
    s = style or DEFAULT_STYLE
    f = os.path.join(styles_dir(), s, "character.json") if re.match(r"^[a-z0-9-]+$", s) else None
    if not f or not os.path.exists(f):
        raise ValueError(f'The style "{s}" has no character template (styles/{s}/character.json).')
    with open(f, encoding="utf-8") as fh:
        return {"style": s, **json.load(fh)}


# ---------- checking a look ----------

def _colour(v):
    if isinstance(v, str) and re.match(r"^#?[0-9a-f]{6}$", v.strip(), re.I):
        return "#" + v.strip().replace("#", "", 1).lower()
    return None


def _hash(s):
    """[...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7): each character's first UTF-16 unit."""
    h = 7
    for ch in js.string(s):
        h = (h * 31 + int.from_bytes(ch.encode("utf-16-le")[:2], "little")) & 0xFFFFFFFF
    return h


def choices(f, vocab):
    lst = vocab.get(f["list"]) if isinstance(f.get("list"), str) else f.get("list")
    return [js.string(x) for x in lst] if isinstance(lst, list) else []


def _set_at(o, dotted, v):
    keys = dotted.split(".")
    for k in keys[:-1]:
        if not isinstance(o.get(k), dict):
            o[k] = {}
        o = o[k]
    o[keys[-1]] = v


def clean_look(look, vocab, seed=""):
    """A look the template can build: every declared field checked; anything else dropped."""
    flat = {}

    def walk(o, pre):
        for k, v in o.items():
            at = f"{pre}.{k}" if pre else k
            if isinstance(v, dict):
                walk(v, at)
            else:
                flat[at] = v
    if isinstance(look, dict):
        walk(look, "")
    for frm, to in (vocab.get("aliases") or {}).items():
        if frm in flat and to not in flat:
            flat[to] = flat[frm]
    out = {}
    for f in vocab["fields"]:
        v = flat.get(f["path"], js.MISSING)
        kind = f.get("kind")
        if kind == "one":
            lst = choices(f, vocab)
            ok = v if isinstance(v, str) and v in lst else (f.get("default") if f.get("default") in lst else (lst[0] if lst else js.MISSING))
        elif kind == "many":
            lst = choices(f, vocab)
            ok = list(dict.fromkeys(x for x in (v if isinstance(v, list) else []) if isinstance(x, str) and x in lst))
        elif kind == "range":
            lo = f.get("min", 0) if f.get("min") is not None else 0
            hi = f.get("max", 1) if f.get("max") is not None else 1
            n = js.number(v)
            if math.isfinite(n) and v is not None and v != "":
                ok = js.clean_num(js.rnd(max(lo, min(hi, n)) * 100) / 100)
            else:
                ok = f["default"] if f.get("default") is not None else lo
        elif kind == "colour":
            pal = vocab.get("palette") or []
            c = _colour(v)
            if c:
                ok = c
            elif f.get("optional"):
                ok = js.MISSING
            elif f.get("default") == "palette" and pal:
                ok = pal[_hash(seed) % len(pal)]
            else:
                ok = _colour(f.get("default")) or "#808080"
        elif kind == "list":
            items = [x for x in v if isinstance(x, dict)] if isinstance(v, list) else []
            mx = f["max"] if f.get("max") is not None else 12
            ok = [clean_look(x, {**vocab, "fields": f.get("fields") or [], "aliases": {}}, f"{seed}-{f['path']}-{i}") for i, x in enumerate(items[:mx])]
        else:
            continue   # presets only set other fields
        if ok is not js.MISSING:
            _set_at(out, f["path"], ok)
    return out


def describe_fields(fields, vocab):
    out = {}
    for f in fields:
        if f.get("kind") == "preset":
            continue
        k = f.get("kind")
        if k == "range":
            can = f"a number from {js.num_str(f.get('min', js.MISSING))} to {js.num_str(f.get('max', js.MISSING))}"
        elif k == "colour":
            can = "a hex colour" + (" (optional)" if f.get("optional") else "")
        elif k == "many":
            can = {"any_of": choices(f, vocab)}
        elif k == "list":
            can = {"list_of": describe_fields(f.get("fields") or [], vocab), "at_most": f["max"] if f.get("max") is not None else 12}
        else:
            can = {"one_of": choices(f, vocab)}
        out[f["path"]] = {"can": can, "for": f["about"]} if f.get("about") else can
    return out


def starter_look(vocab, n):
    s = vocab.get("starters") or []
    return clean_look(s[n % len(s)] if s else {}, vocab, f"starter-{n}")


# ---------- building (a Blender with no window, one at a time) ----------

_build_lock = threading.Lock()
_building = set()   # "project/as" while it builds


def blender_bin():
    if os.environ.get("LORANZE_BLENDER_BUILD"):
        return os.environ["LORANZE_BLENDER_BUILD"]
    try:
        import bpy
        return bpy.app.binary_path
    except ImportError:
        return None


def child_env():
    """A Blender with no window must not take this one's place: no app, no bridge."""
    env = dict(os.environ)
    for k in ("LORANZE_APP", "LORANZE_BRIDGE_PORT", "LORANZE_BRIDGE_TOKEN", "LORANZE_BLENDERMCP_ADDON", "LORANZE_BLENDERMCP_PORT"):
        env.pop(k, None)
    return env


def blender_says(log, code):
    return " ".join([l for l in log.split("\n") if re.search(r"Error|Traceback|line \d+", l)][-3:]) or f"exit {code}"


def build_item(d, style, script="build_character.py"):
    """Build an item's .blend (and thumbnail) with one of blender/'s scripts, in a Blender with no window. One at a
    time; returns when done; raises with Blender's last words."""
    with _build_lock:
        b = blender_bin()
        if not b:
            raise ValueError("Loranze can't find Blender to build the character.")
        style_dir = os.path.join(styles_dir(), vocabulary(style)["style"])
        r = subprocess.run([b, "-b", "--factory-startup", "--python", os.path.join(BLENDER_DIR, script), "--", d, style_dir],
                           stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, env=child_env())
        log = r.stdout.decode("utf-8", "replace")[-8000:]
        m = re.search(r"LORANZE_BUILT (.*)", log)
        if r.returncode == 0 and m:
            return json.loads(m.group(1))
        raise ValueError(f"Blender couldn't build it: {blender_says(log, r.returncode)}")


# ---------- the cast ----------

_pending = {}    # "project/as" -> a look waiting for "everywhere or just this video?"
_selected = {}   # project -> the character being worked on
_running = {}    # project -> {"run": turn}


def _own(p, use):
    return p if use and use.get("from") == "project" else None


def read_cast(p):
    project = read_project(p)
    sb = read_story(p)["storyboard"]
    shots = [s for sc in sb["scenes"] for s in sc["shots"]]
    vocab = vocabulary(project.get("style"))
    cast = []
    for n, c in enumerate(sb["cast"]):
        use = use_of(p, KIND, c["id"])
        item = read_item(KIND, use["id"], _own(p, use)) if use else None
        lib = item if use and use.get("from") == "library" else read_item(KIND, use["id"]) if use else None
        m = {**c, "shots": [s["id"] for s in shots if c["id"] in s["cast"]], "use": use, "item": item,
             "newer": bool(use and use.get("from") == "library" and item and item["version"] > (use.get("version") or 0)),
             "others": used_by(KIND, use["id"], p) if use and use.get("from") == "library" else [],
             "libraryVersion": lib["version"] if lib else None,
             "building": f"{p}/{c['id']}" in _building,
             "pending": _pending.get(f"{p}/{c['id']}")}
        if not item:
            m["starter"] = starter_look(vocab, n)
        cast.append(m)
    mine = {c["use"]["id"] for c in cast if c["use"] and c["use"].get("from") == "library"}
    sel = _selected.get(p)
    v = {k: x for k, x in vocab.items() if k not in ("style", "starters", "example", "aliases")}
    return {
        "cast": cast, "vocab": v,
        "library": [{"id": i["id"], "name": i.get("name"), "about": i.get("about"), "version": i.get("version"), "thumb": i.get("thumb"),
                     "built": i.get("built"), "usedBy": used_by(KIND, i["id"], p)} for i in list_items(KIND) if i["id"] not in mine],
        "selected": sel if sel and any(c["id"] == sel for c in cast) else (cast[0]["id"] if cast else None),
        "ai": p in _running,
    }


def _tell(p, **extra):
    emit({"type": "cast", "project": p, "cast": read_cast(p), "stages": stage_status(p), **extra})


def _entry(p, as_):
    c = next((x for x in read_story(p)["storyboard"]["cast"] if x["id"] == as_), None)
    if not c:
        raise ValueError(f"{as_} isn't in the story's cast")
    return c


def _file_of(p, use):
    return os.path.join(item_dir(KIND, use["id"], _own(p, use)), "item.blend")


def set_look(p, as_, look, scope=None, by="user"):
    """Give a character a look and build it (on a thread). A character other videos use needs `scope`
    ("everywhere" or "here"); without it the look waits and {ask: [the other videos]} comes back."""
    c = _entry(p, as_)
    project = read_project(p)
    clean = clean_look(look, vocabulary(project.get("style")), as_)
    use = use_of(p, KIND, as_)
    if use and use.get("from") == "library":
        others = used_by(KIND, use["id"], p)
        if others and not scope:
            _pending[f"{p}/{as_}"] = clean
            _tell(p)
            return {"ask": [o.get("title") or o["id"] for o in others]}
        if scope == "here":
            use = keep_in_project(p, KIND, as_)
    _pending.pop(f"{p}/{as_}", None)
    use = use or {"kind": KIND, "as": as_, "id": free_id(KIND, as_), "from": "library"}
    own = _own(p, use)
    item = write_item(KIND, use["id"], {"name": c["name"], "about": c.get("about"), "style": project.get("style"), "look": clean, "by": by}, own)
    set_use(p, {**use, "version": item["version"]})
    done = threading.Event()
    threading.Thread(target=_build, args=(p, as_, item_dir(KIND, use["id"], own), project.get("style"), done), daemon=True).start()
    return {"started": True, "id": use["id"], "version": item["version"], "_done": done}


def _build(p, as_, d, style, done=None):
    key = f"{p}/{as_}"
    _building.add(key)
    _tell(p, phase="building", **{"as": as_})
    try:
        build_item(d, style)
        _building.discard(key)
        if (read_cast(p)["selected"] or as_) == as_:
            try:
                show_file(os.path.join(d, "item.blend"))   # the view shows the new look
            except Exception:
                pass
        _tell(p, phase="built", **{"as": as_})
    except Exception as e:
        _building.discard(key)
        _tell(p, phase="error", message=str(e), **{"as": as_})
    finally:
        if done:
            done.set()


def resolve_pending(p, as_, scope):
    look = _pending.get(f"{p}/{as_}")
    if look is None:
        raise ValueError(f"no change to {as_} is waiting")
    if scope == "cancel":
        _pending.pop(f"{p}/{as_}", None)
        _tell(p)
        return {"cancelled": True}
    if scope not in ("everywhere", "here"):
        raise ValueError("everywhere, here or cancel")
    return set_look(p, as_, look, scope=scope)


def use_from_library(p, as_, iid):
    _entry(p, as_)
    item = read_item(KIND, iid)
    if not item:
        raise ValueError(f"no character {iid} in the library")
    set_use(p, {"kind": KIND, "as": as_, "id": iid, "from": "library", "version": item["version"]})
    if not item.get("built"):
        threading.Thread(target=_build, args=(p, as_, item_dir(KIND, iid), item.get("style")), daemon=True).start()
    else:
        _bg(show_file, os.path.join(item_dir(KIND, iid), "item.blend"))
        _tell(p)
    return read_cast(p)


def accept_newer(p, as_):
    use = use_of(p, KIND, as_)
    if not use or use.get("from") != "library":
        raise ValueError(f"{as_} isn't from the library")
    item = read_item(KIND, use["id"])
    nxt = {**use}
    if item and item.get("version") is not None:
        nxt["version"] = item["version"]
    else:
        nxt.pop("version", None)
    set_use(p, nxt)
    _tell(p)
    return read_cast(p)


def select_character(p, as_):
    _entry(p, as_)
    _selected[p] = as_
    show_selected(p)
    _tell(p)
    return read_cast(p)


def _bg(fn, *a):
    def run():
        try:
            fn(*a)
        except Exception:
            pass
    threading.Thread(target=run, daemon=True).start()


def show_selected(p):
    """Blender's window shows the selected character (on entering the stage, or opening the project in it)."""
    st = read_cast(p)
    c = next((x for x in st["cast"] if x["id"] == st["selected"]), None)
    built = bool(c and c["item"] and c["item"].get("built"))
    if c and c["use"] and built:
        _bg(show_file, _file_of(p, c["use"]))
    return {"showing": st["selected"] if built else None}


def thumb_file(p, as_):
    use = use_of(p, KIND, as_)
    if not use:
        return None
    f = os.path.join(item_dir(KIND, use["id"], _own(p, use)), "thumb.png")
    return f if os.path.exists(f) else None


def library_thumb(iid):
    f = os.path.join(item_dir(KIND, iid), "thumb.png")
    return f if os.path.exists(f) else None


# ---------- Loranze Agent designs the looks ----------

_BLOCK = re.compile(r"```(loranze-cast|loranze-story|json)\s*\n([\s\S]*?)```")


def parse_cast_block(answer):
    lists = []
    for m in _BLOCK.finditer(js.string(answer) if answer is not None else ""):
        try:
            b = json.loads(m.group(2))
        except ValueError:
            if m.group(1) == "loranze-cast":
                raise
            b = None
        lst = None
        if isinstance(b, dict):
            lst = b.get("characters")
            if lst is None:
                lst = b.get("cast")
            if lst is None and isinstance(b.get("storyboard"), dict):
                lst = b["storyboard"].get("cast")
        if isinstance(lst, list) and any(isinstance(c, dict) and js.truthy(c.get("look")) for c in lst):
            lists.append(lst)
    return {"characters": lists[-1]} if lists else None


def without_cast_block(t):
    return re.sub(r"```(loranze-cast|loranze-story|json)[\s\S]*?(```|$)", "", js.string(t) if t is not None else "").strip()


def cast_ai_start(p, b):
    if p in _running:
        raise ValueError("Loranze Agent is already working on the characters.")
    msg = (js.string(b.get("message")) if b.get("message") is not None else "").strip()[:8000]
    if not msg:
        raise ValueError("Say something to Loranze Agent.")
    say = b.get("say")
    project = read_project(p)
    story = read_story(p)
    brief, sb = story["brief"], story["storyboard"]
    state = read_cast(p)
    vocab = vocabulary(project.get("style"))
    names = {k["id"]: k["name"] for k in sb["cast"]}
    shots = [s for sc in sb["scenes"] for s in sc["shots"]]
    board = {
        "title": project["title"], "topic": brief.get("topic"), "catch": brief.get("catch"), "hook": brief.get("hook"),
        "cast": [{"id": c["id"], "name": c["name"], "about": c.get("about"), "look": (c["item"] or {}).get("look"),
                  "in_shots": [{"shot": s["id"], "what": s.get("what"),
                                **({"storyboard": sketch_words(s["sketch"], names)} if s.get("sketch") and not s.get("sketchStale") else {})}
                               for s in shots if c["id"] in s["cast"]]} for c in state["cast"]],
    }
    prompt = ("The characters so far (looks the user may have changed by hand since your last answer; null: not made yet):\n```json\n"
              + json.dumps(board, indent=2, ensure_ascii=False) + "\n```\n\nThe style's look fields (each field, and what it can be):\n```json\n"
              + json.dumps(describe_fields(vocab["fields"], vocab), indent=1, ensure_ascii=False)
              + ("\n```\n\nEvery look has exactly this shape (the style's template reads only these fields; colours are hex):\n```json\n"
                 + json.dumps(vocab["example"], indent=2, ensure_ascii=False) if vocab.get("example") else "")
              + "\n```\n\nThe user says: " + msg + "\n\n(Answer with looks in a `loranze-cast` block, as your Characters brief says.)")
    turn = {"run": None}
    _running[p] = turn
    emit({"type": "cast-ai", "project": p, "phase": "start", "message": say if say is not None else msg})

    def on_event(ev):
        if ev["type"] == "text":
            emit({"type": "cast-ai", "project": p, "phase": "text", "text": without_cast_block(ev["text"])})
        elif ev["type"] in ("done", "error"):
            threading.Thread(target=_finish_cast, args=(p, ev), daemon=True).start()
    try:
        turn["run"] = agent.run_turn(project_path(p), prompt, on_event, style=project.get("style"), video_type=project.get("videoType"), mode="cast")
    except Exception:
        _running.pop(p, None)
        raise
    return {"started": True}


def _finish_cast(p, ev):
    _running.pop(p, None)
    if ev["type"] == "error":
        emit({"type": "cast-ai", "project": p, "phase": "error", "message": ev.get("message"), "limit": ev.get("limit"), "stopped": ev.get("stopped")})
        return
    reply = without_cast_block(ev.get("text"))
    block, problem = None, None
    try:
        block = parse_cast_block(ev.get("text"))
    except ValueError as e:
        problem = f"Loranze couldn't read the AI's looks ({e}). Ask it to try again."
    known = {c["id"] for c in read_story(p)["storyboard"]["cast"]}
    chars = block["characters"] if block and isinstance(block.get("characters"), list) else []
    looks = [c for c in chars if isinstance(c, dict) and c.get("id") in known and js.truthy(c.get("look"))]
    emit({"type": "cast-ai", "project": p, "phase": "done", "text": reply, "made": [c["id"] for c in looks], "problem": problem,
          "ms": ev.get("ms"), "cost": ev.get("cost"), "usage": ev.get("usage")})
    for c in looks:   # one after another: each appears as it's built
        try:
            beside = {k: v for k, v in c.items() if k not in ("id", "name", "look")}
            look = c["look"] if isinstance(c["look"], dict) else {}
            r = set_look(p, c["id"], {**beside, **look}, by="ai")
            if "_done" in r:
                r["_done"].wait()
        except Exception as e:
            emit({"type": "cast-ai", "project": p, "phase": "error", "message": f"{c['id']}: {e}"})


def cast_ai_stop(p):
    t = _running.get(p)
    if not t:
        return {"stopped": False}
    if t["run"]:
        t["run"].stop()
    return {"stopped": True}


def _without_done(r):
    return {k: v for k, v in r.items() if k != "_done"}


def change_look(p, as_, look, scope):
    return _without_done(set_look(p, as_, look, scope=scope))


def answer_pending(p, as_, scope):
    return _without_done(resolve_pending(p, as_, scope))

