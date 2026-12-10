# SPDX-License-Identifier: GPL-3.0-or-later
"""Loranze's core, inside Blender (one process: Blender is the app).
- server.py: the studio's front door (its pages, the token, the live event stream, the API, media), on 127.0.0.1.
- routes.py: the API. shots.py: Blender's window (one thing at a time, every change undoable, the AI's turns).
- main.py: running work on Blender's main thread (the only thread that may touch Blender's data).

Rules (measured, see plans.md): nothing CPU-heavy in pure Python on a background thread (it shares Python's lock
with Blender's drawing: playback fell from 20 to 5 fps); slow work waits on I/O or runs as a process.
"""
from .server import Front, emit, listen, route  # noqa: F401
from . import routes  # noqa: F401  (registers the moved routes)

_front = None


def start(token):
    """Open the front door (once)."""
    global _front
    if _front is None:
        from . import production
        production.recover()            # work that was running when Loranze stopped: interrupted
        listen(production.on_event)     # from now on, what happens is written down here
        _front = Front(token)
        _front.start()
    return _front


def front():
    return _front
