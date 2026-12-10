# SPDX-License-Identifier: GPL-3.0-or-later
"""Loranze bridge: Loranze inside Blender: the window, its look and the studio's panels, and the commands that read and
change a shot (commands.py).

The app: Loranze.app starts Blender with LORANZE_APP=1 and this add-on; register() makes the window Loranze's and
starts Loranze's core (blender/loranze_core) in this same Blender, which calls the commands directly.
Hidden (tests): `blender --background --python blender/bridge_main.py -- --port 0 --token T` serves the same commands
over a local socket with a token (docs/BRIDGE_PROTOCOL.md).
"""
bl_info = {
    "name": "Loranze Bridge",
    "author": "Loranze contributors",
    "version": (0, 1, 0),
    "blender": (4, 1, 0),
    "description": "Connects Blender to the Loranze app",
    "category": "System",
}


_server = None   # hidden mode's socket server
_app = False     # the app has started in this Blender


def _keep_saved():
    """The open file, saved once it has changes (a save is ~20 ms): never while something is being dragged or edited
    (a modal operator), played, or in Edit mode; then it waits for the next quiet moment."""
    import bpy
    try:
        wm = bpy.context.window_manager
        if not bpy.data.filepath or not bpy.data.is_dirty or not wm.windows:
            return 3.0
        win = wm.windows[0]
        if getattr(win, "modal_operators", None) or bpy.context.screen and bpy.context.screen.is_animation_playing:
            return 1.0
        if bpy.context.mode != "OBJECT":
            return 3.0
        from . import commands
        with bpy.context.temp_override(window=win):
            commands.save()
    except Exception as e:
        print(f"Loranze: keeping the shot saved failed: {e}", flush=True)
        return 10.0
    return 3.0


def start(port: int, token: str):
    """Hidden mode: serve the commands on a socket (bridge_main.py polls it). Returns the server."""
    global _server
    from .server import BridgeServer
    from . import window
    _server = BridgeServer(port, token)
    window.watch()
    return _server


def register():
    """The app: Blender's window becomes Loranze, and Loranze's core starts in this Blender."""
    global _app
    import bpy
    from . import app
    if not app.wanted() or bpy.app.background or _app:
        return
    _app = True
    app.prepare()   # BlenderMCP's port, made here: Blender came first
    try:   # Loranze's start screen before Blender draws anything (else the layout timer puts it up)
        from . import commands, window   # commands first: it and window import each other
        window.cover()
    except Exception as e:   # only a look: Loranze still starts without it
        print(f"Loranze: the start screen couldn't be shown: {e}", flush=True)
    # saving a shot drew a thumbnail of the 3D view first (3 s in Real look): Loranze makes its own previews
    bpy.context.preferences.filepaths.file_preview_type = "NONE"
    # Blender's "save changes?" on quit is drawn under the studio's panels, where no one sees it: quitting just
    # seemed not to work. Loranze keeps the open file saved instead (_keep_saved), so quitting is safe.
    bpy.context.preferences.view.use_save_prompt = False
    bpy.app.timers.register(_keep_saved, first_interval=3.0, persistent=True)
    from . import window
    window.watch()
    window.start_ui()
    try:   # BlenderMCP's add-on: the AI's tools (vendor/blender-mcp)
        from . import blendermcp
        blendermcp.enable()
    except Exception as e:   # Loranze still works without the AI
        print(f"Loranze: BlenderMCP's add-on couldn't start: {e}", flush=True)
    app.start_core()   # the studio: Loranze's core, in this Blender


def unregister():
    global _server, _app
    from . import theme, window
    window.unwatch()
    theme.uninstall()
    if _server is not None:
        _server.close()
        _server = None
    _app = False
