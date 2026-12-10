# SPDX-License-Identifier: GPL-3.0-or-later
"""Blender's own window is Loranze: the 3D view, with Loranze's studio inside the same window.

Loranze doesn't copy the scene into a view of its own: Blender draws it. This module lays out Blender's window (a
Loranze workspace: the 3D view, and the studio beside it), keeps the selection the same in Blender and in Loranze, and
tells Loranze what the user did in the window (`state`: selection, frame, playing, and a revision that goes up on
every change).

Everything here also works in a hidden Blender (no window): it then does nothing, or only the data part.
"""
import bpy

from .commands import _by_id, tag

_rev = {"n": 0}            # goes up whenever the scene changes (edits in the window, Loranze's own changes)


# ---------- watching ----------

@bpy.app.handlers.persistent   # kept when another shot's file opens (Blender drops plain handlers on load)
def _on_change(scene, depsgraph):
    if bpy.context.screen and bpy.context.screen.is_animation_playing:
        return   # playback changes every frame: the frame is reported on its own, not as an edit
    _rev["n"] += 1


@bpy.app.handlers.persistent
def _on_load(*_):
    _rev["n"] += 1


def watch():
    if _on_change not in bpy.app.handlers.depsgraph_update_post:
        bpy.app.handlers.depsgraph_update_post.append(_on_change)
    if _on_load not in bpy.app.handlers.load_post:
        bpy.app.handlers.load_post.append(_on_load)


def unwatch():
    for hs, fn in ((bpy.app.handlers.depsgraph_update_post, _on_change), (bpy.app.handlers.load_post, _on_load)):
        if fn in hs:
            hs.remove(fn)


def redraw():
    """Changes made by the bridge show in the window straight away."""
    wm = bpy.context.window_manager
    for win in wm.windows if wm else ():
        for area in win.screen.areas:
            area.tag_redraw()


# ---------- the window ----------

def _window():
    wm = bpy.context.window_manager
    return wm.windows[0] if wm and wm.windows else None


def _view3d(win=None):
    """The biggest 3D view in the window: (window, area, region) or None."""
    win = win or _window()
    if not win:
        return None
    areas = [a for a in win.screen.areas if a.type == "VIEW_3D"]
    if not areas:
        return None
    area = max(areas, key=lambda a: a.width * a.height)
    region = next((r for r in area.regions if r.type == "WINDOW"), None)
    return (win, area, region) if region else None


def _override():
    v = _view3d()
    if not v:
        return None
    win, area, region = v
    return bpy.context.temp_override(window=win, screen=win.screen, area=area, region=region)


# ---------- the Loranze workspace: Blender's 3D view in the middle, the studio around it ----------
#
# One window. A workspace called "Loranze" holds Blender's 3D view, and around it areas Blender keeps free for the
# studio: left (projects, shots, what's in the shot), right (inspector, AI) and bottom (the timeline, under the 3D view
# only). A web view inside Blender's window covers each one exactly (webpanel_mac.py). Blender's other workspace tabs
# are "full Blender"; the Loranze tab (or the studio's button) brings Loranze back. A timer (`_ui_tick`) does this a
# step at a time, since Blender applies layout changes between redraws.

WS = "Loranze"
PANEL_AREA = "TEXT_EDITOR"   # what Blender has under a panel (never seen: the web view covers it)
SIDES = ("left", "right", "bottom", "center", "frame")
# center: a page over the 3D view itself, when shown. frame: Loranze's app page: the whole window when `full` (the
# projects, a project's overview, the pages that don't need the 3D view), else only the strip over Blender's top bar
# (the page bar above the 3D editor)
_ui = {"want": "simple", "panels": {}, "views": {}, "error": None, "fresh": False, "cover": None, "ready_at": None}
# panels: side -> {"url", "size"} (points: width for left/right, height for bottom); views: side -> WebPanel


def _is_loranze(win):
    return win is not None and win.workspace is not None and win.workspace.name == WS


def _main_view(screen):
    views = [a for a in screen.areas if a.type == "VIEW_3D"]
    return max(views, key=lambda a: a.width * a.height) if views else None


def _sides(screen, v3d):
    """Which panel area is on which side of the 3D view."""
    out = {}
    for a in screen.areas:
        if a.type != PANEL_AREA:
            continue
        if a.x + a.width <= v3d.x + 2 and "left" not in out:
            out["left"] = a
        elif a.x >= v3d.x + v3d.width - 2 and "right" not in out:
            out["right"] = a
        elif a.y + a.height <= v3d.y + 2 and a.x >= v3d.x - 2 and a.x + a.width <= v3d.x + v3d.width + 2 and "bottom" not in out:
            out["bottom"] = a
    return out


def _split(win, v3d, side):
    """Split the 3D view, and make the new part on `side` a panel area."""
    k = _px(win)
    size = _ui["panels"][side]["size"] * k
    if side == "bottom":
        direction, factor = "HORIZONTAL", size / max(1, v3d.height)
    elif side == "left":
        direction, factor = "VERTICAL", size / max(1, v3d.width)
    else:
        direction, factor = "VERTICAL", 1 - size / max(1, v3d.width)
    factor = max(0.08, min(0.92, factor))
    region = next(r for r in v3d.regions if r.type == "WINDOW")
    with bpy.context.temp_override(window=win, screen=win.screen, area=v3d, region=region):
        bpy.ops.screen.area_split(direction=direction, factor=factor)
    _ui["pending"] = side   # Blender sizes the two halves at its next redraw: the panel half is picked then
    redraw()


def _settled(screen):
    return all(a.width > 0 and a.height > 0 for a in screen.areas)


def _finish_split(screen):
    """The split has been drawn: the half on the pending side becomes the panel area."""
    side = _ui.pop("pending")
    views = [a for a in screen.areas if a.type == "VIEW_3D"]
    if len(views) < 2:
        return
    if side == "left":
        new = min(views, key=lambda a: a.x)
    elif side == "right":
        new = max(views, key=lambda a: a.x)
    else:
        new = min(views, key=lambda a: a.y)
    new.type = PANEL_AREA


def _layout(win):
    """One step towards the Loranze layout. True when it is there."""
    screen = win.screen
    if not _settled(screen):     # Blender hasn't drawn the last change yet
        redraw()
        return False
    if _ui.get("pending"):
        _finish_split(screen)
        return False
    if screen.show_fullscreen:   # an area maximized (Ctrl+Space, or a file saved that way): back to normal first
        area = max(screen.areas, key=lambda a: a.width * a.height)
        with bpy.context.temp_override(window=win, screen=screen, area=area):
            bpy.ops.screen.back_to_previous()
        return False
    v3d = _main_view(screen)
    if v3d is None:
        max(screen.areas, key=lambda a: a.width * a.height).type = "VIEW_3D"
        return False
    have = _sides(screen, v3d)
    keep = {v3d, *(a for side, a in have.items() if side in _ui["panels"])}
    extra = [a for a in screen.areas if a not in keep]
    if extra:
        with bpy.context.temp_override(window=win, screen=screen, area=extra[0]):
            bpy.ops.screen.area_close()
        redraw()
        return False
    # left and right first (full height), then the timeline under the 3D view
    for side in ("left", "right", "bottom"):
        if side in _ui["panels"] and side not in have:
            _split(win, v3d, side)
            _ui["fresh"] = True
            return False
    if _ui["fresh"]:   # just made: the 3D view as the shot will look, through its camera
        _ui["fresh"] = False
        space = v3d.spaces.active
        space.shading.type = "MATERIAL"     # the real materials and light, quick enough to work in
        if bpy.context.scene.camera:
            space.region_3d.view_perspective = "CAMERA"
    if v3d.as_pointer() not in _ui.setdefault("styled", set()):   # once per session: Loranze's calm 3D view
        _ui["styled"].add(v3d.as_pointer())
        screen.show_statusbar = False
        space = v3d.spaces.active
        space.show_region_ui = False            # the N panel: Loranze's inspector does this job
        space.show_region_toolbar = False       # the tools are in Loranze's header
        space.show_region_tool_header = False
        ov = space.overlay
        ov.show_extras = False                  # the lines of lights, cameras and helpers (still in the object list)
        ov.show_text = False                    # "Camera Perspective (39) Scene Collection | …"
        ov.show_relationship_lines = False
    return True


def _px(win):
    """Blender's area pixels per screen point (2 on a Retina screen): areas are counted in pixels, the window in
    points."""
    right = max((a.x + a.width for a in win.screen.areas), default=0)
    return right / win.width if win.width and right else 1.0


def _ui_tick():
    try:
        win = _window()
        if win is None:
            return 0.2
        if _ui.get("covering") and _ui["cover"] is None and not _ui.get("uncovered"):
            cover()
        brand()
        want = _ui["want"]
        if want == "simple" and not _is_loranze(win):
            ws = bpy.data.workspaces.get(WS)
            if ws is None:
                before = {w.name for w in bpy.data.workspaces}
                with bpy.context.temp_override(window=win):
                    bpy.ops.workspace.duplicate()   # a copy of the open one ("Layout.001"); the original stays
                ws = next(w for w in bpy.data.workspaces if w.name not in before)
                ws.name = WS
                _ui["fresh"] = True
            win.workspace = ws
            return 0.05
        if want == "full" and _is_loranze(win):
            others = [w for w in bpy.data.workspaces if w.name != WS]
            if others:
                win.workspace = bpy.data.workspaces.get("Layout") or others[0]
            return 0.05
        _ui["want"] = None   # reached: from now on the user's own tab clicks decide
        if _is_loranze(win) and not _layout(win):
            return 0.05
        _place_panels(win)
    except Exception as e:   # the layout is a convenience: never let it stop Blender
        _ui["error"] = str(e)
        print("loranze: window layout:", e, flush=True)
    return 0.1


def _place_panels(win):
    if not _ui["panels"]:
        return
    import sys
    if sys.platform != "darwin":
        _ui["error"] = "the studio inside Blender's window is Mac-only for now"
        return
    from .webpanel_mac import GROW_BOTTOM, GROW_HEIGHT, GROW_LEFT, GROW_RIGHT, GROW_TOP, GROW_WIDTH, WebPanel, brand_window
    # while the window is resized, AppKit stretches each panel the way its side does (Blender's layout catches up a
    # moment later): nothing of Blender's own window shows between them
    grow = {"left": GROW_HEIGHT | GROW_RIGHT, "right": GROW_HEIGHT | GROW_LEFT, "bottom": GROW_WIDTH | GROW_TOP,
            "center": GROW_WIDTH | GROW_HEIGHT}
    if _is_loranze(win):
        brand_window()
    areas, v3d = {}, None
    if _is_loranze(win):
        v3d = _main_view(win.screen)
        if v3d is not None:
            areas = _sides(win.screen, v3d)
    k = _px(win)
    shown = []
    frame = _ui["panels"].get("frame")
    whole = bool(frame and frame["show"] and frame.get("full") and _is_loranze(win))
    for side, spec in sorted(_ui["panels"].items(), key=lambda kv: kv[0] == "frame"):   # the frame last: on top
        view = _ui["views"].get(side)
        if view is None:
            if side in ("center", "frame") and not spec["show"]:
                continue   # made the first time it is shown
            view = _ui["views"][side] = WebPanel(spec["url"])
        if side == "frame":
            if not (spec["show"] and _is_loranze(win)):
                view.show(False)
                continue
            if whole:
                w, h = view.content_size()
                view.place(0, 0, w, h, GROW_WIDTH | GROW_HEIGHT)
            else:   # the strip over Blender's top bar: what lies above the screen's own areas (the top bar is a
                # window-wide area, not one of the screen's)
                w, h = view.content_size()
                below = max((a.y + a.height for a in win.screen.areas), default=0) / k
                top = h - below if 12 <= h - below <= 80 else spec["size"]
                view.place(0, h - top, w, top, GROW_WIDTH | GROW_BOTTOM)
            view.show(True)
            shown.append(view)
            continue
        if whole:   # the app page covers the window: nothing shows through it
            view.show(False)
            continue
        a = (v3d if spec["show"] else None) if side == "center" else areas.get(side)
        if a is None:
            view.show(False)
            continue
        view.place(a.x / k, a.y / k, a.width / k, a.height / k, grow.get(side, 0))
        view.show(True)
        shown.append(view)
    _uncover_when_ready(shown)


import time as _time
_T0 = _time.monotonic()
_PETALS = ("#ff78c5", "#ffd05b", "#8fd06a", "#9bf1cd", "#bfe1fb", "#7458d0")


def _cover_html(c):
    petals = "".join(f'<ellipse cx="20" cy="12.5" rx="4.6" ry="6.4" fill="{f}" stroke="#fff" stroke-width="1.2" '
                     f'transform="rotate({i * 60} 20 20)"/>' for i, f in enumerate(_PETALS))
    return f"""<!doctype html><html><head><meta charset="utf-8"><style>
html,body{{margin:0;height:100%;background:transparent;overflow:hidden;cursor:default;-webkit-user-select:none}}
body{{display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;
  font:500 14px -apple-system,system-ui,sans-serif;color:{c["muted"]}}}
svg{{width:76px;height:76px;filter:drop-shadow(0 10px 30px rgba(0,0,0,.25))}}
.spin{{transform-origin:20px 20px;animation:t 2.4s linear infinite}}
@keyframes t{{to{{transform:rotate(360deg)}}}}
.slow{{opacity:0;transition:opacity .4s;max-width:420px;text-align:center;line-height:1.5}}
.late .slow{{opacity:1}}
</style></head><body>
<svg viewBox="0 0 40 40"><defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#3195e0"/>
<stop offset="1" stop-color="#49a9f3"/></linearGradient><mask id="m"><rect width="40" height="40" fill="#fff"/>
<circle cx="20" cy="20" r="3.8" fill="#000"/></mask></defs><rect x="1" y="1" width="38" height="38" rx="12" fill="url(#g)"/>
<g mask="url(#m)"><g class="spin">{petals}</g></g><circle cx="20" cy="20" r="3.8" fill="none" stroke="#fff" stroke-width="1.2"/></svg>
<div class="slow">Loranze is taking longer than usual to start.<br>If it stays like this, quit and open it again
(what happened is in ~/Loranze/logs/core.log).</div>
<script>setTimeout(()=>document.body.classList.add("late"),25000)</script></body></html>"""


def cover():
    """Loranze as one app: its start screen over the window at once, before Blender draws anything of its own.
    Taken away by _place_panels once the studio's pages have loaded. True when it is up."""
    import sys
    if sys.platform != "darwin" or _ui["cover"] is not None:
        return _ui["cover"] is not None
    _ui["covering"] = True
    from . import theme as t
    from .webpanel_mac import Cover
    c = t.SKY["dark" if t.dark_mode() else "light"]
    try:
        _ui["cover"] = Cover(c["ground"], _cover_html(c))
        from .webpanel_mac import brand_window, own_title
        if not own_title():
            brand_window()
    except Exception as e:   # no window yet: the layout timer tries again
        _ui["error"] = str(e)
        return False
    return True


def _uncover_when_ready(shown):
    """The studio's visible pages have loaded (and had a moment to paint): the start screen goes."""
    cov = _ui["cover"]
    if cov is None:
        return
    import time
    from .webpanel_mac import loading
    if not shown or any(loading(v.view) for v in shown):
        _ui["ready_at"] = None
        cov.front()
        return
    if _ui["ready_at"] is None:
        _ui["ready_at"] = time.monotonic()
        cov.front()
    elif time.monotonic() - _ui["ready_at"] > 0.6:
        cov.close()
        _ui["cover"], _ui["uncovered"] = None, True
        print(f"Loranze: the studio is on screen ({time.monotonic() - _T0:.1f} s after Blender's window)", flush=True)


def brand():
    """The window's title says Loranze (Blender writes "shot.blend - Blender 4.5" there on every open and save)."""
    import sys
    if sys.platform == "darwin" and not bpy.app.background and _ui["panels"]:
        try:
            from .webpanel_mac import brand_window, own_title
            if not own_title():
                brand_window()
        except Exception:
            pass


def start_ui():
    """Called once Blender's window is open (shown mode): Loranze's look, and the layout timer."""
    from . import theme
    theme.install()
    theme.apply_theme()
    if not bpy.app.timers.is_registered(_ui_tick):
        bpy.app.timers.register(_ui_tick, first_interval=0.2, persistent=True)


def ui(simple=True):
    """Simple: the Loranze workspace (the studio around the 3D view). Full: Blender's own Layout workspace."""
    _ui["want"] = "simple" if simple else "full"
    return {"simple": bool(simple)}


def panels(panels):
    """Put Loranze's studio inside Blender's window: `panels` is {side: {"url", "size"}} for left / right / bottom
    (size in points: the width, or the bottom's height), and center: {"url", "show"}, a page over the whole 3D view,
    shown only while `show` is true."""
    if bpy.app.background:
        raise ValueError("the studio panels need Blender's window")
    for side, spec in panels.items():
        if side not in SIDES:
            raise ValueError(f"a panel goes left, right, bottom or center, not {side!r}")
        old = _ui["panels"].get(side)
        _ui["panels"][side] = {"url": spec["url"], "size": int(spec.get("size", 300)), "show": bool(spec.get("show", True)), "full": bool(spec.get("full", False))}
        view = _ui["views"].get(side)
        if view is not None and old and old["url"] != spec["url"]:
            view.load(spec["url"])
    win = _window()
    if not _is_loranze(win):
        _ui["want"] = "simple"
    return {"panels": sorted(_ui["panels"]), "error": _ui["error"]}


def theme(mode=None):
    """Loranze's colours for Blender: "light", "dark", or None (follow the Mac)."""
    from . import theme as t
    return t.apply_theme(mode)


# ---------- selection ----------

def _ensure_object_mode():
    """Loranze's changes need Object mode (an object being edited in Edit mode keeps its old shape otherwise)."""
    ob = bpy.context.view_layer.objects.active
    if ob is None or ob.mode == "OBJECT":
        return
    ctx = _override()
    if ctx:
        with ctx:
            bpy.ops.object.mode_set(mode="OBJECT")
    else:
        bpy.ops.object.mode_set(mode="OBJECT")


def select(ids=(), active=None, focus=False):
    """Select these objects in Blender (and nothing else); `active` is the one the inspector shows. `focus`: the
    3D view zooms to them (Blender: numpad .)."""
    vl = bpy.context.view_layer
    want = [_by_id(i) for i in ids]
    if active and active not in ids:
        want.append(_by_id(active))
    for ob in vl.objects:
        if ob.select_get() != (ob in want):
            ob.select_set(ob in want)
    if active:
        vl.objects.active = _by_id(active)
    elif not want:
        vl.objects.active = None
    if focus and want:
        ctx = _override()
        if ctx:
            with ctx:
                bpy.ops.view3d.view_selected()
    redraw()
    return selection()


def selection():
    vl = bpy.context.view_layer
    act = vl.objects.active
    return {
        "selected": [ob["loranze_id"] for ob in vl.objects if ob.select_get() and ob.get("loranze_id")],
        "active": act.get("loranze_id") if act is not None and act.select_get() else None,
    }


# ---------- what the user is doing in the window ----------

def state():
    """Cheap, asked several times a second: the selection, the frame, playing or not, the mode, and `rev`."""
    if any(not ob.get("loranze_id") for ob in bpy.data.objects):
        tag()   # something new made in the window: give it an ID, so Loranze can show and select it
    sc = bpy.context.scene
    screen = bpy.context.screen
    act = bpy.context.view_layer.objects.active
    return {
        "rev": _rev["n"], "frame": sc.frame_current,
        "playing": bool(screen and screen.is_animation_playing),
        "mode": act.mode if act is not None else "OBJECT",
        "simple": bool(_window() and _is_loranze(_window())), **selection(),
    }


def play(on=None):
    """Play or pause in Blender (the window plays at the shot's real speed). `on` None: toggle."""
    screen = bpy.context.screen
    playing = bool(screen and screen.is_animation_playing)
    if on is None or bool(on) != playing:
        ctx = _override()
        if ctx is None:
            raise ValueError("playing needs Blender's window")
        sc = bpy.context.scene
        if not playing and sc.frame_current >= sc.frame_end:
            sc.frame_set(sc.frame_start)   # played to the end: play from the start
        with ctx:
            bpy.ops.screen.animation_play()
    return not playing if on is None else bool(on)


def undo_push(message="Loranze change"):
    """Make Loranze's last change one step in Blender's own undo (Ctrl+Z in the window), so undoing by hand there
    never skips over it."""
    win = _window()
    if not win:
        return False
    with bpy.context.temp_override(window=win, screen=win.screen):
        bpy.ops.ed.undo_push(message=str(message)[:60])
    return True


def camera_to_view():
    """Move the shot's camera to where the user is looking in Blender's 3D view (Blender: Ctrl+Alt+Numpad 0)."""
    sc = bpy.context.scene
    if sc.camera is None:
        raise ValueError("the shot has no camera")
    v = _view3d()
    if not v:
        raise ValueError("this needs Blender's window")
    win, area, region = v
    r3d = area.spaces.active.region_3d
    if r3d.view_perspective == "CAMERA":
        return {"camera": sc.camera.get("loranze_id"), "note": "The view is already the shot camera's."}
    with bpy.context.temp_override(window=win, screen=win.screen, area=area, region=region):
        bpy.ops.view3d.camera_to_view()
    from .commands import _keyframes
    note = "This camera is animated: its keyframes still move it during the shot." if _keyframes(sc.camera) else None
    return {"camera": sc.camera.get("loranze_id"), "note": note}


def view_camera():
    """Look through the shot camera in Blender's 3D view (Blender: Numpad 0)."""
    v = _view3d()
    if not v:
        return False
    _, area, _ = v
    area.spaces.active.region_3d.view_perspective = "CAMERA"
    redraw()
    return True


def view():
    """Where the user is looking in Blender's 3D view (for the AI's context)."""
    v = _view3d()
    if not v:
        return None
    _, area, _ = v
    space = area.spaces.active
    r3d = space.region_3d
    r = lambda vec: [round(x, 3) for x in vec]
    return {
        "through_shot_camera": r3d.view_perspective == "CAMERA",
        "looking_at": r(r3d.view_location), "distance": round(r3d.view_distance, 3),
        "perspective": r3d.view_perspective.lower(), "shading": space.shading.type.lower(),
    }


# ---------- the whole picture, for the AI ----------

def _material_summary(mat):
    if mat is None:
        return None
    out = {"name": mat.name}
    if mat.use_nodes and mat.node_tree:
        kinds = sorted({n.bl_idname.replace("ShaderNode", "") for n in mat.node_tree.nodes if n.type not in ("OUTPUT_MATERIAL", "REROUTE", "FRAME")})
        out["nodes"] = kinds
        imgs = sorted({n.image.name for n in mat.node_tree.nodes if n.type == "TEX_IMAGE" and n.image})
        if imgs:
            out["images"] = imgs
    return out


def _extras(ob):
    e = {}
    if ob.modifiers:
        e["modifiers"] = [{"name": m.name, "type": m.type.lower(), **({} if m.show_viewport else {"off": True})} for m in ob.modifiers]
    if ob.constraints:
        e["constraints"] = [{"name": c.name, "type": c.type.lower(), **({"target": c.target.get("loranze_id") or c.target.name} if getattr(c, "target", None) else {})} for c in ob.constraints]
    if ob.type == "MESH":
        e["vertices"] = len(ob.data.vertices)
    if ob.material_slots:
        e["materials"] = [_material_summary(s.material) for s in ob.material_slots if s.material]
    if ob.library or (ob.data is not None and getattr(ob.data, "library", None)):
        e["linked_from"] = (ob.library or ob.data.library).filepath
    if not ob.visible_get():
        e["not_in_view"] = True
    return e


def context():
    """Everything Loranze knows about the shot and what the user is doing in Blender: the manifest, plus the
    selection, the frame, the mode, where the 3D view looks, the collections, the world, and per object its
    modifiers, constraints, collections and materials (with their node kinds)."""
    from .commands import manifest
    m = manifest()
    sc = bpy.context.scene
    extras = {ob["loranze_id"]: _extras(ob) for ob in bpy.data.objects if ob.get("loranze_id")}
    for o in m["objects"]:
        ex = extras.get(o["id"], {})
        mats = ex.pop("materials", None)
        if mats and o.get("materials"):
            for slot, summary in zip(o["materials"], mats):   # the same slots, in the same order
                slot.update(summary)
        elif mats:
            o["materials"] = mats
        o.update(ex)

    world = sc.world
    m["user"] = {**state(), "view": view()}
    m["world"] = {"name": world.name, "nodes": _material_summary(world).get("nodes")} if world else None
    m["markers"] = [{"name": mk.name, "frame": mk.frame} for mk in sc.timeline_markers]
    return m
