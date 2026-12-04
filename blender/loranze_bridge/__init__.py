# SPDX-License-Identifier: GPL-3.0-or-later
"""Loranze bridge: lets the Loranze app open, read, change and render shots in Blender.

Hidden: Loranze starts `blender --background --python blender/bridge_main.py -- --port P --token T`.
Shown (the app's normal way): Loranze starts Blender's window with this add-on and LORANZE_BRIDGE_PORT /
LORANZE_BRIDGE_TOKEN set; the server then runs on a timer, so the window stays responsive. Blender's window is
Loranze's 3D view: window.py keeps it simple and tells Loranze what the user does in it.
"""
bl_info = {
    "name": "Loranze Bridge",
    "author": "Loranze contributors",
    "version": (0, 1, 0),
    "blender": (4, 1, 0),
    "description": "Connects Blender to the Loranze app",
    "category": "System",
}

import os

_server = None


def _tick():
    if _server is None or not _server.running:
        return None
    _server.poll()
    return 0.01   # quick: scrubbing the timeline asks for a new frame many times a second


def start(port: int, token: str):
    """Start the server; returns it. In window mode it is polled by a timer; in hidden mode bridge_main polls it."""
    global _server
    from .server import BridgeServer
    from . import window
    _server = BridgeServer(port, token)
    window.watch()
    return _server


def register():
    import bpy
    port, token = os.environ.get("LORANZE_BRIDGE_PORT"), os.environ.get("LORANZE_BRIDGE_TOKEN")
    if port and token and not bpy.app.background and _server is None:
        start(int(port), token)
        bpy.app.timers.register(_tick, persistent=True)
        from . import window
        window.start_ui()
        try:   # BlenderMCP's add-on: the AI's tools (vendor/blender-mcp)
            from . import blendermcp
            blendermcp.enable()
        except Exception as e:   # Loranze still works without the AI
            print(f"Loranze: BlenderMCP's add-on couldn't start: {e}", flush=True)
        print(f"LORANZE_BRIDGE_READY port={_server.port}", flush=True)


def unregister():
    global _server
    if _server is not None:
        from . import theme, window
        window.unwatch()
        theme.uninstall()
        _server.close()
        _server = None
