# SPDX-License-Identifier: GPL-3.0-or-later
"""Run the Loranze bridge in a hidden Blender:
    blender --background [shot.blend] --python blender/bridge_main.py -- --port 0 --token T
Prints `LORANZE_BRIDGE_READY port=<n>` when it is listening (port 0 = any free port), then serves until `shutdown`.
"""
import argparse
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import loranze_bridge  # noqa: E402

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []
ap = argparse.ArgumentParser()
ap.add_argument("--port", type=int, default=0)
ap.add_argument("--token", required=True)
args = ap.parse_args(argv)

server = loranze_bridge.start(args.port, args.token)
print(f"LORANZE_BRIDGE_READY port={server.port}", flush=True)
idle = 0.0
while server.running:
    if server.poll():
        idle = 0.0
    else:
        idle = min(0.05, idle + 0.005)   # quick when busy, light when idle
        time.sleep(idle)
server.close()
