# SPDX-License-Identifier: GPL-3.0-or-later
"""Loranze as one app: Blender starts first, and Loranze's core runs inside it (blender/loranze_core).

Loranze.app (or `scripts/loranze-app` from a checkout) opens Blender with LORANZE_APP=1. The bridge then:
- makes BlenderMCP's port (nobody started it),
- opens the studio's front door (loranze_core: its pages, the API, the live events) on 127.0.0.1 with a token,
- and puts the studio in this window, back on what was open when Loranze last ran. Closing the window is quitting
  Loranze.

Where things are: LORANZE_ROOT (the app's Resources/loranze, or the checkout).
"""
import os
import secrets
import socket

ROOT = os.environ.get("LORANZE_ROOT") or os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
def wanted():
    return os.environ.get("LORANZE_APP") == "1"


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    port = s.getsockname()[1]
    s.close()
    return port


def prepare():
    """Before BlenderMCP's add-on starts: where it is, and a free port for it (Blender came first)."""
    os.environ.setdefault("LORANZE_BLENDERMCP_ADDON", os.path.join(ROOT, "vendor", "blender-mcp", "src", "blender_mcp", "bundled", "addon.py"))
    os.environ.setdefault("LORANZE_BLENDERMCP_PORT", str(free_port()))
    os.environ.setdefault("BLENDERMCP_NO_UPDATE_CHECK", "1")


def start_core():
    """Start Loranze's core in this Blender (once): the front door now, the studio in the window as soon as it can."""
    import threading
    import loranze_core
    from loranze_core import main
    main.start()
    front = loranze_core.start(os.environ.get("LORANZE_TOKEN") or secrets.token_hex(24))
    print(f"Loranze: the studio's front door is on port {front.port}", flush=True)
    # the tools Loranze runs (uv for BlenderMCP's server, claude, ffmpeg) live where installers put them: Finder gives
    # apps almost no PATH
    extra = ["/opt/homebrew/bin", "/usr/local/bin", os.path.join(os.path.expanduser("~"), ".local", "bin")]
    os.environ["PATH"] = os.pathsep.join([p for p in extra if p not in os.environ.get("PATH", "").split(os.pathsep)] + [os.environ.get("PATH", "")])
    threading.Thread(target=_open_studio, args=(front.url(),), name="loranze-studio", daemon=True).start()


def _open_studio(url):
    from loranze_core import agent, shots
    from loranze_core.routes import open_and_show
    try:
        shots.start_hub(url)
    except Exception as e:
        print(f"Loranze: the studio couldn't be put in the window: {e}", flush=True)
        return
    v = shots.last_view()   # back to the video (and shot) that was open when Loranze last ran
    if v:
        try:
            open_and_show(v)
        except Exception:
            try:
                open_and_show({"project": v["project"]})
            except Exception as e:
                print(f"Loranze: couldn't open {v['project']} again: {e}", flush=True)
    # BlenderMCP's server (the AI's tools): its Python packages, installed once, ahead of the first turn
    if not agent.prepare_blender_mcp():
        print("Loranze: BlenderMCP's server couldn't be set up (is uv installed?): Loranze Agent won't work.", flush=True)
