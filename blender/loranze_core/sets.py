# SPDX-License-Identifier: GPL-3.0-or-later
"""The World stage (docs/PIPELINE.md): every place in the story becomes a set, built by Loranze Agent in Blender's window
with BlenderMCP's tools, watched live, and changed afterwards like a shot. Sets live in the shared library like
characters. A set's file is a "slot" of the editor: `set--<id>` opens it the way a shot opens."""
import os
import shutil
import threading

from . import shots
from .characters import build_item
from .library import free_id, item_dir, keep_in_project, list_items, read_item, set_use, use_of, used_by, write_item
from .projects import read_project
from .server import emit, listen
from .story import read_story, sketch_words, stage_status

KIND = "set"


def set_slot(as_):
    return f"{KIND}--{as_}"


def _dir_of(p, use):
    return item_dir(KIND, use["id"], p if use.get("from") == "project" else None)


def _where(p, as_):
    use = use_of(p, KIND, as_)
    if not use:
        raise ValueError(f"the set {as_} isn't started yet")
    d = _dir_of(p, use)
    return d, os.path.join(d, "item.blend")


shots.add_slot_kind(KIND, _where)

_selected = {}     # project -> the set being worked on
_starting = set()  # "project/as" while its empty file is made
_building_all = set()


def _place(p, as_):
    x = next((s for s in read_story(p)["storyboard"]["sets"] if s["id"] == as_), None)
    if not x:
        raise ValueError(f"{as_} isn't one of the story's places")
    return x


def read_sets(p):
    sb = read_story(p)["storyboard"]
    out = []
    for x in sb["sets"]:
        use = use_of(p, KIND, x["id"])
        item = read_item(KIND, use["id"], p if use.get("from") == "project" else None) if use else None
        scenes = [sc for sc in sb["scenes"] if sc.get("set") == x["id"] or any(sh.get("set") == x["id"] for sh in sc["shots"])]
        here = [sh for sc in sb["scenes"] for sh in sc["shots"] if (sh.get("set") or sc.get("set")) == x["id"]]
        st = shots.status(p, set_slot(x["id"])) if use else None
        out.append({**x, "use": use, "item": item,
                    "scenes": [{"id": sc["id"], "title": sc.get("title")} for sc in scenes],
                    "shots": [s["id"] for s in here],
                    "others": used_by(KIND, use["id"], p) if use and use.get("from") == "library" else [],
                    "starting": f"{p}/{x['id']}" in _starting,
                    "open": bool(st and st["open"])})
    mine = {s["use"]["id"] for s in out if s["use"] and s["use"].get("from") == "library"}
    sel = _selected.get(p)
    return {
        "sets": out,
        "selected": sel if sel and any(s["id"] == sel for s in out) else (out[0]["id"] if out else None),
        "library": [{"id": i["id"], "name": i.get("name"), "about": i.get("about"), "version": i.get("version"), "thumb": i.get("thumb"),
                     "usedBy": used_by(KIND, i["id"], p)} for i in list_items(KIND) if i["id"] not in mine],
    }


def _tell(p, **extra):
    emit({"type": "sets", "project": p, "sets": read_sets(p), "stages": stage_status(p), **extra})


def _start(p, as_):
    """Make the set's empty file (a camera, a sun, a sky, a ground) if it has none yet."""
    x = _place(p, as_)
    use = use_of(p, KIND, as_)
    if use and os.path.exists(os.path.join(_dir_of(p, use), "item.blend")):
        return use
    project = read_project(p)
    if not use:
        iid = free_id(KIND, as_)
        item = write_item(KIND, iid, {"name": x["name"], "about": x.get("about"), "style": project.get("style")})
        use = {"kind": KIND, "as": as_, "id": iid, "from": "library", "version": item["version"]}
        set_use(p, use)
    _starting.add(f"{p}/{as_}")
    _tell(p)
    try:
        build_item(_dir_of(p, use), project.get("style"), "new_set.py")
    finally:
        _starting.discard(f"{p}/{as_}")
    return use


def select_set(p, as_):
    _place(p, as_)
    _selected[p] = as_
    _tell(p)
    _start(p, as_)
    show_selected_set(p)
    _tell(p)
    return read_sets(p)


def show_selected_set(p):
    st = read_sets(p)
    as_ = st["selected"]
    x = next((s for s in st["sets"] if s["id"] == as_), None)
    if as_ and x and x["use"] and (x["item"] or {}).get("built") is not False and os.path.exists(os.path.join(_dir_of(p, x["use"]), "item.blend")):
        shots.open_view(project=p, shot=set_slot(as_))
    return {"showing": as_ if x and x["use"] else None}


def build_set(p, as_, ask=""):
    """Loranze Agent builds the place: the set's file opens in Blender's window, and one AI turn builds it from the story."""
    x = _place(p, as_)
    _start(p, as_)
    _selected[p] = as_
    shots.open_view(project=p, shot=set_slot(as_))
    _tell(p)
    story = read_story(p)
    sb, brief = story["storyboard"], story["brief"]
    here = [sh for sc in sb["scenes"] for sh in sc["shots"] if (sh.get("set") or sc.get("set")) == as_]
    cast_in = list(dict.fromkeys(c for s in here for c in s["cast"]))
    cast_in = [next((k["name"] for k in sb["cast"] if k["id"] == c), c) for c in cast_in]
    names = {c["id"]: c["name"] for c in sb["cast"]}
    project = read_project(p)

    def line(s):
        t = f"- {s['id']}: {s.get('what') or '(no description)'}" + (f" [{s['camera']}]" if s.get("camera") else "")
        if s.get("sketch") and not s.get("sketchStale"):
            t += f"\n  storyboard: {sketch_words(s['sketch'], names)}"
        return t
    parts = [
        f'This file is a SET, not a shot: build the place "{x["name"]}"' + (f" ({x['about']})" if x.get("about") else "")
        + f' for the video "{project["title"]}"' + (f" ({brief['topic']})" if brief.get("topic") else "") + ".",
        "Build the place only: no characters (they are made separately and put in later). Keep the empty \"Character size (not rendered)\": it shows how tall this style's characters are: build the place to their scale. Keep the camera, the sun and the sky, and change them to suit the place.",
        "What happens here, shot by shot (the set must give every one of these a good background). The storyboard is rough framing from the Story stage: use it for the horizon and where the big objects stand, in the style's look; if it disagrees with the shot's words, follow the words:\n"
        + "\n".join(line(s) for s in here),
        f"Characters who act here: {', '.join(cast_in)}." if cast_in else "",
        f"Frame the camera on the place's most telling view ({project.get('frame') or 'the project' + chr(39) + 's'} frame). Finish with a look through the camera.",
        f"The user adds: {ask}" if ask else "",
    ]
    r = shots.ai_start(p, set_slot(as_), "\n\n".join(x for x in parts if x), label=f"Build {x['name']}. {ask}" if ask else f"Build {x['name']}")
    _tell(p, phase="building", **{"as": as_})
    return r


def turn_ended(p, slot):
    """An Event set when the AI turn on this slot ends; .ok says whether it was done (not stopped or failed)."""
    ended = threading.Event()

    def hear(e):
        if e.get("type") == "ai" and e.get("project") == p and e.get("shot") == slot and e.get("phase") in ("done", "error") and not ended.is_set():
            ended.ev = e
            ended.set()
    ended.ev = None
    ended.stop = lambda: _unlisten(hear)
    listen(hear)
    return ended


def _unlisten(fn):
    from . import server
    if fn in server._listeners:
        server._listeners.remove(fn)


def build_all_sets(p):
    """Every place not built yet, one after the other, each as its own Build button would. Stops at the first that fails."""
    if p in _building_all:
        return {"queued": []}
    todo = [x["id"] for x in read_sets(p)["sets"] if not (x["item"] or {}).get("thumb")]
    if not todo:
        return {"queued": todo}
    _building_all.add(p)

    def run():
        try:
            for as_ in todo:
                ended = turn_ended(p, set_slot(as_))
                try:
                    build_set(p, as_)
                    ended.wait()
                finally:
                    ended.stop()
                if ended.ev["phase"] != "done":
                    break
        except Exception as e:
            print(f"Loranze: building all the sets stopped: {e}", flush=True)
        finally:
            _building_all.discard(p)
    threading.Thread(target=run, daemon=True).start()
    return {"queued": todo}


def keep_set_here(p, as_):
    shots.release(p, set_slot(as_))   # Blender lets go of the library's file first
    keep_in_project(p, KIND, as_)
    if _selected.get(p) == as_:
        show_selected_set(p)
    _tell(p)
    return read_sets(p)


def use_set(p, as_, iid):
    _place(p, as_)
    item = read_item(KIND, iid)
    if not item:
        raise ValueError(f"no set {iid} in the library")
    shots.release(p, set_slot(as_))
    set_use(p, {"kind": KIND, "as": as_, "id": iid, "from": "library", "version": item["version"]})
    return select_set(p, as_)


def set_thumb(p, as_):
    use = use_of(p, KIND, as_)
    f = use and os.path.join(_dir_of(p, use), "thumb.png")
    return f if f and os.path.exists(f) else None


def library_set_thumb(iid):
    f = os.path.join(item_dir(KIND, iid), "thumb.png")
    return f if os.path.exists(f) else None


def _after_turn(ev):
    """After an AI turn on a set: the library's picture of it is the camera's view (on a thread: it renders)."""
    if ev.get("type") != "ai" or not str(ev.get("shot")).startswith(f"{KIND}--") or ev.get("phase") not in ("done", "error"):
        return

    def run():
        p, as_ = ev["project"], ev["shot"][len(KIND) + 2:]
        if ev["phase"] == "done":
            _tell(p, phase="picturing", **{"as": as_})   # built: say so now, the picture follows
        try:
            shots.preview(p, ev["shot"], size=540)
            use = use_of(p, KIND, as_)
            if use:
                d = _dir_of(p, use)
                shutil.copyfile(os.path.join(d, "previews", "frame.png"), os.path.join(d, "thumb.png"))
                own = p if use.get("from") == "project" else None
                item = read_item(KIND, use["id"], own) or {}
                nxt = write_item(KIND, use["id"], {"name": item.get("name"), "about": item.get("about"), "style": item.get("style")}, own)
                set_use(p, {**use, "version": nxt["version"]})   # a new version, and this video has seen it
        except Exception:
            pass   # the picture is a nicety
        _tell(p, phase="built", **{"as": as_})
    threading.Thread(target=run, daemon=True).start()


listen(_after_turn)
