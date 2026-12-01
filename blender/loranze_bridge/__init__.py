# SPDX-License-Identifier: GPL-3.0-or-later
"""Loranze bridge: lets the Loranze app open, read, change and render shots in Blender.

Hidden: Loranze starts `blender --background --python blender/bridge_main.py -- --port P --token T`.
Shown: Loranze starts Blender's window with this add-on and LORANZE_BRIDGE_PORT / LORANZE_BRIDGE_TOKEN set; the
server then runs on a timer, so the window stays responsive.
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
    return 0.05


def start(port: int, token: str):
    """Start the server; returns it. In window mode it is polled by a timer; in hidden mode bridge_main polls it."""
    global _server
    from .server import BridgeServer
    _server = BridgeServer(port, token)
    return _server


def register():
    import bpy
    port, token = os.environ.get("LORANZE_BRIDGE_PORT"), os.environ.get("LORANZE_BRIDGE_TOKEN")
    if port and token and not bpy.app.background and _server is None:
        start(int(port), token)
        bpy.app.timers.register(_tick, persistent=True)
        print(f"LORANZE_BRIDGE_READY port={_server.port}", flush=True)


def unregister():
    global _server
    if _server is not None:
        _server.close()
        _server = None
