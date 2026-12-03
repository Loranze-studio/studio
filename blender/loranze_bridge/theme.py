# SPDX-License-Identifier: GPL-3.0-or-later
"""Loranze's look for Blender's window: the studio's colours (Sky: day and night, following the Mac's setting), the
studio's font (the system's), rounder widgets, and a Loranze top bar in the Loranze workspace.

All of it is Blender's own theme and Python UI, set for Loranze's Blender only (its preferences live in
~/Loranze/blender-config and are never saved back). Full Blender keeps Blender's usual top bar.
"""
import os
import subprocess
import sys

import bpy

WS = "Loranze"

# the studio's palette (apps/studio/src/styles.css)
SKY = {
    "light": dict(ground="#f3f8fe", panel="#ffffff", soft="#eaf3fc", ink="#0f2a44", ink_soft="#34495e", muted="#5f7790",
                  line="#d4e6f7", accent="#1f74c7", on_accent="#ffffff", selection="#d9eafb", view="#dfe9f4"),
    "dark": dict(ground="#0f0619", panel="#1a1030", soft="#22163d", ink="#f4f0fd", ink_soft="#d8cef0", muted="#a598c9",
                 line="#352860", accent="#7458d0", on_accent="#ffffff", selection="#2e2155", view="#1c1430"),
}


def _rgb(h):
    """'#rrggbb' → linear-free 0-1 floats (Blender's theme colours are plain sRGB values)."""
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) / 255 for i in (0, 2, 4))


def _put(obj, name, hexcol, alpha=None):
    if not hasattr(obj, name):
        return
    cur = getattr(obj, name)
    try:
        n = len(cur)
    except TypeError:
        return
    rgb = _rgb(hexcol)
    try:
        setattr(obj, name, rgb if n == 3 else (*rgb, cur[3] if alpha is None else alpha))
    except (AttributeError, TypeError, ValueError):
        pass


def dark_mode():
    if sys.platform != "darwin":
        return True
    try:
        out = subprocess.run(["defaults", "read", "-g", "AppleInterfaceStyle"], capture_output=True, text=True, timeout=2)
        return "Dark" in out.stdout
    except Exception:
        return True


def apply_theme(mode=None):
    """Recolour Blender in Loranze's palette. `mode`: "light", "dark", or None (follow the Mac)."""
    c = SKY[mode or ("dark" if dark_mode() else "light")]
    prefs = bpy.context.preferences
    th = prefs.themes[0]
    ui = th.user_interface

    # every widget kind: soft fill, accent when on, the studio's ink
    for name in dir(ui):
        if not name.startswith("wcol_"):
            continue
        w = getattr(ui, name)
        _put(w, "outline", c["line"])
        _put(w, "inner", c["soft"], 1.0)
        _put(w, "inner_sel", c["accent"], 1.0)
        _put(w, "item", c["accent"], 1.0)
        _put(w, "text", c["ink"])
        _put(w, "text_sel", c["on_accent"])
        if hasattr(w, "roundness"):
            w.roundness = 0.45
        if hasattr(w, "show_shaded"):
            w.show_shaded = False
    for name in ("wcol_menu_back", "wcol_tooltip", "wcol_pie_menu", "wcol_regular", "wcol_box"):
        _put(getattr(ui, name, None), "inner", c["panel"], 1.0)
    for name in ("wcol_text", "wcol_num", "wcol_numslider"):
        _put(getattr(ui, name, None), "inner", c["ground"], 1.0)
    _put(ui.wcol_menu_item, "inner_sel", c["selection"], 1.0)
    _put(ui.wcol_menu_item, "text_sel", c["ink"])
    for name in ("editor_outline", "editor_border", "widget_text_cursor"):
        _put(ui, name, c["ground"] if name != "widget_text_cursor" else c["accent"])
    _put(ui, "editor_outline_active", c["accent"])

    # every editor: the studio's surfaces
    for prop in th.bl_rna.properties:
        sp = getattr(getattr(th, prop.identifier, None), "space", None)
        if sp is None:
            continue
        _put(sp, "back", c["ground"])
        _put(sp, "header", c["panel"], 1.0)
        _put(sp, "header_text", c["ink"])
        _put(sp, "header_text_hi", c["accent"])
        _put(sp, "text", c["ink"])
        _put(sp, "text_hi", c["accent"])
        _put(sp, "title", c["ink"])
        _put(sp, "button", c["panel"], 1.0)
        _put(sp, "button_text", c["ink"])
        _put(sp, "button_title", c["ink"])
        _put(sp, "button_text_hi", c["accent"])
        _put(sp, "navigation_bar", c["panel"], 1.0)
        _put(sp, "execution_buts", c["panel"], 1.0)
        _put(sp, "tab_active", c["soft"])
        _put(sp, "tab_inactive", c["ground"])
        _put(sp, "tab_back", c["panel"], 1.0)
        _put(sp, "tab_outline", c["line"])
        pc = getattr(sp, "panelcolors", None)
        if pc is not None:
            _put(pc, "header", c["panel"], 1.0)
            _put(pc, "back", c["panel"], 1.0)
            _put(pc, "sub_back", c["soft"], 1.0)

    # the 3D view: a calm backdrop in the studio's colours; the selection in its accent
    v = th.view_3d
    g = v.space.gradients
    g.background_type = "LINEAR"
    _put(g, "high_gradient", c["view"])
    _put(g, "gradient", c["ground"])
    _put(v, "grid", c["line"], 0.5)
    _put(v, "object_active", c["accent"])
    _put(v, "object_selected", c["accent"])
    _put(th.topbar.space, "header", c["panel"], 1.0)
    _put(th.statusbar.space, "header", c["panel"], 1.0)

    # the studio's font: the Mac's own (San Francisco), as the studio uses
    font = "/System/Library/Fonts/SFNS.ttf"
    if sys.platform == "darwin" and os.path.exists(font) and prefs.view.font_path_ui != font:
        prefs.view.font_path_ui = font
    return {"mode": mode or ("dark" if dark_mode() else "light")}


# ---------- the top bar: Loranze's in the Loranze workspace, Blender's everywhere else ----------

class LORANZE_OT_full_blender(bpy.types.Operator):
    """All of Blender: its menus, editors and workspaces. The Loranze tab brings Loranze back"""
    bl_idname = "loranze.full_blender"
    bl_label = "Full Blender"

    def execute(self, context):
        from . import window
        window.ui(simple=False)
        return {"FINISHED"}


_orig = {}


def _in_loranze(context):
    return context.workspace is not None and context.workspace.name == WS


def _draw_left(self, context):
    if not _in_loranze(context):
        return _orig["left"](self, context)
    row = self.layout.row(align=True)
    row.label(text="Loranze")


def _draw_right(self, context):
    if not _in_loranze(context):
        return _orig["right"](self, context)
    self.layout.operator("loranze.full_blender", text="Full Blender", icon="BLENDER")


# ---------- the 3D view's header: Loranze's tool bar in the Loranze workspace ----------

TOOLS = (("builtin.select_box", "Select", "RESTRICT_SELECT_OFF"), ("builtin.move", "Move", "EMPTY_ARROWS"),
         ("builtin.rotate", "Rotate", "FILE_REFRESH"), ("builtin.scale", "Resize", "FULLSCREEN_ENTER"))


def _draw_view3d_header(self, context):
    if not _in_loranze(context):
        return _orig["v3d"](self, context)
    layout = self.layout
    if context.mode != "OBJECT":   # someone went into Edit mode (full Blender's tools): show Blender's own header
        return _orig["v3d"](self, context)
    tool = context.workspace.tools.from_space_view3d_mode(context.mode, create=False)
    now = tool.idname if tool else ""
    row = layout.row(align=True)
    for idname, label, icon in TOOLS:
        cell = row.row(align=True)
        cell.ui_units_x = 2.4 + 0.5 * len(label)   # room for the word, not only the icon
        cell.operator("wm.tool_set_by_id", text=label, icon=icon, depress=(now == idname)).name = idname
    layout.separator()
    layout.menu("VIEW3D_MT_add", text="Add")
    layout.separator_spacer()
    row = layout.row(align=True)
    row.operator("view3d.view_camera", text="Camera", icon="VIEW_CAMERA")
    for t, label in (("FRONT", "Front"), ("RIGHT", "Side"), ("TOP", "Top")):
        row.operator("view3d.view_axis", text=label).type = t
    row.operator("view3d.view_selected", text="Focus")
    layout.separator_spacer()
    sh = context.space_data.shading
    row = layout.row(align=True)
    # Blender's four ways to show the 3D view, in plain words (the one in use is lit):
    # Lines: only the edges (see through everything); Simple: plain colours, fastest; Real look: materials and
    # textures under a neutral studio light; Final: the shot's own lights, sky and shadows, as it will render
    for kind, label in (("WIREFRAME", "Lines"), ("SOLID", "Simple"), ("MATERIAL", "Real look"), ("RENDERED", "Final")):
        row.prop_enum(sh, "type", kind, text=label)


def install():
    """The operator, the top bar and the 3D view's header. Safe to call more than once."""
    if not hasattr(bpy.types, "LORANZE_OT_full_blender"):
        bpy.utils.register_class(LORANZE_OT_full_blender)
    bar = bpy.types.TOPBAR_HT_upper_bar
    if "left" not in _orig:
        _orig["left"], _orig["right"] = bar.draw_left, bar.draw_right
        bar.draw_left, bar.draw_right = _draw_left, _draw_right
    head = bpy.types.VIEW3D_HT_header
    if "v3d" not in _orig:
        _orig["v3d"] = head.draw
        head.draw = _draw_view3d_header


def uninstall():
    bar = bpy.types.TOPBAR_HT_upper_bar
    if "left" in _orig:
        bar.draw_left, bar.draw_right = _orig.pop("left"), _orig.pop("right")
    if "v3d" in _orig:
        bpy.types.VIEW3D_HT_header.draw = _orig.pop("v3d")
    if hasattr(bpy.types, "LORANZE_OT_full_blender"):
        bpy.utils.unregister_class(LORANZE_OT_full_blender)
