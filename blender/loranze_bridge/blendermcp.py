# SPDX-License-Identifier: GPL-3.0-or-later
"""BlenderMCP's add-on (vendor/blender-mcp), switched on in Loranze's Blender: the AI's tools reach Blender through it.

Loranze passes the add-on's file and a free port (LORANZE_BLENDERMCP_ADDON, LORANZE_BLENDERMCP_PORT). The add-on is
copied next to Loranze's Blender preferences as `blender_mcp.py` (the name its own installer uses) and enabled from
there; its server starts by itself on that port (its auto-start), so Loranze's AI never talks to another Blender
the user may have open with BlenderMCP on its usual port 9876.
"""
import os
import shutil
import sys

import bpy

MODULE = "blender_mcp"


def enable():
    src, port = os.environ.get("LORANZE_BLENDERMCP_ADDON"), os.environ.get("LORANZE_BLENDERMCP_PORT")
    if not src or not port or not os.path.exists(src) or bpy.app.background:
        return None
    config = os.environ.get("BLENDER_USER_CONFIG") or os.path.dirname(src)
    folder = os.path.join(os.path.dirname(config), "blender-addons")
    os.makedirs(folder, exist_ok=True)
    dest = os.path.join(folder, MODULE + ".py")
    if not os.path.exists(dest) or open(dest, "rb").read() != open(src, "rb").read():
        shutil.copyfile(src, dest)
    if folder not in sys.path:
        sys.path.insert(0, folder)
    import addon_utils
    addon_utils.enable(MODULE, default_set=True, handle_error=lambda e: print(f"Loranze: BlenderMCP's add-on failed: {e}", flush=True))
    # its port: Loranze's own, as the default for every scene (files keep no port of their own unless someone set one)
    if hasattr(bpy.types.Scene, "blendermcp_port"):
        bpy.types.Scene.blendermcp_port = bpy.props.IntProperty(name="Port", default=int(port), min=1024, max=65535,
                                                                description="Port for the MCP for Blender server")
    print(f"LORANZE_BLENDERMCP port={port}", flush=True)
    return int(port)
