# SPDX-License-Identifier: GPL-3.0-or-later
"""The shared library (docs/PIPELINE.md): characters and sets every video can use.
  ~/Loranze/library/<kind>/<id>/  item.json  item.blend  thumb.png
A project records what it uses in loranze.json `uses`: [{kind, as, id, from: "library" | "project", version}]."""
import os
import re
import shutil

from .projects import home, list_projects, now_iso, project_path, read_json, read_project, slug, write_json

KINDS = {"character": {"folder": "characters", "own": "cast"}, "set": {"folder": "sets", "own": "sets"}}


def _kind(kind):
    if kind not in KINDS:
        raise ValueError(f"no library kind {kind}")
    return KINDS[kind]


def _safe(i):
    if not re.match(r"^[a-z0-9-]+$", str(i)):
        raise ValueError("bad item id")
    return i


def library_dir():
    return os.path.join(home(), "library")


def item_dir(kind, iid, project=None):
    """Where an item's files are: the library's, or a project's own copy."""
    k = _kind(kind)
    if project:
        return os.path.join(project_path(project), k["own"], _safe(iid))
    return os.path.join(library_dir(), k["folder"], _safe(iid))


def _files(d):
    return {"built": os.path.exists(os.path.join(d, "item.blend")), "thumb": os.path.exists(os.path.join(d, "thumb.png"))}


def read_item(kind, iid, project=None):
    """An item, with whether it has been built (item.blend) and a thumbnail; None if there is none."""
    d = item_dir(kind, iid, project)
    item = read_json(os.path.join(d, "item.json"))
    if not item:
        return None
    return {**item, **_files(d)}


def list_items(kind):
    d = os.path.join(library_dir(), _kind(kind)["folder"])
    if not os.path.isdir(d):
        return []
    items = [read_item(kind, x) for x in os.listdir(d) if re.match(r"^[a-z0-9-]+$", x)]
    items = [i for i in items if i]
    items.sort(key=lambda i: str(i.get("updated")), reverse=True)
    return items


def write_item(kind, iid, fields, project=None):
    """Write an item's record (a new version of it). Returns the item."""
    d = item_dir(kind, iid, project)
    old = read_json(os.path.join(d, "item.json")) or {}
    item = {"kind": kind, "id": iid, **old, **fields, "version": (old.get("version") or 0) + 1, "updated": now_iso()}
    write_json(os.path.join(d, "item.json"), item)
    return {**item, **_files(d)}


def free_id(kind, want):
    """A library id for a new item: `want`, or `want-2`… if the library already has that one."""
    base = slug(want)
    iid, n = base, 1
    while os.path.exists(item_dir(kind, iid)):
        n += 1
        iid = f"{base}-{n}"
    return iid


# ---------- what projects use ----------

def read_uses(p):
    return read_project(p)["uses"]


def write_uses(p, uses):
    f = os.path.join(project_path(p), "loranze.json")
    write_json(f, {**(read_json(f, {}) or {}), "uses": uses})
    return uses


def use_of(p, kind, as_):
    """The record of the item a project uses as `as_` (a cast id), or None."""
    return next((u for u in read_uses(p) if u.get("kind") == kind and (u.get("as") or u.get("id")) == as_), None)


def set_use(p, use):
    """Record that project `p` uses an item as use["as"] (replacing what it used as that before)."""
    uses = [u for u in read_uses(p) if not (u.get("kind") == use["kind"] and (u.get("as") or u.get("id")) == use["as"])]
    uses.append(use)
    return write_uses(p, uses)


def used_by(kind, iid, except_=None):
    """The other projects that use a library item (so changing it changes them too)."""
    return [{"id": p["id"], "title": p.get("title")} for p in list_projects()
            if p["id"] != except_ and any(u.get("kind") == kind and u.get("id") == iid and u.get("from") == "library"
                                          for u in (p.get("uses") or []))]


def keep_in_project(p, kind, as_):
    """"Just this video": copy a library item into the project and use the copy from now on."""
    use = use_of(p, kind, as_)
    if not use:
        raise ValueError(f"this video doesn't use {as_}")
    if use.get("from") == "project":
        return use
    to = item_dir(kind, use["id"], p)
    shutil.rmtree(to, ignore_errors=True)
    os.makedirs(os.path.dirname(to), exist_ok=True)
    shutil.copytree(item_dir(kind, use["id"]), to)
    nxt = {**use, "from": "project"}
    set_use(p, nxt)
    return nxt
