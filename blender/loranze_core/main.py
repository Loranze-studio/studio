# SPDX-License-Identifier: GPL-3.0-or-later
"""Run work on Blender's main thread from the server's threads, and wait for its answer."""
import queue
import threading

_jobs = queue.Queue()
_started = {"on": False}


def _pump():
    for _ in range(16):
        try:
            fn, done, box = _jobs.get_nowait()
        except queue.Empty:
            break
        try:
            box["value"] = fn()
        except Exception as e:  # handed back to the caller
            box["error"] = e
        done.set()
    return 0.005


def start():
    if _started["on"]:
        return
    import bpy
    bpy.app.timers.register(_pump, persistent=True)
    _started["on"] = True


def call(fn, timeout=60.0):
    """fn() on Blender's main thread; its result (or its exception) here."""
    if threading.current_thread() is threading.main_thread():
        return fn()
    if not _started["on"]:
        raise RuntimeError("Blender isn't running")   # no main loop to run it (the core outside Blender: tests)
    done, box = threading.Event(), {}
    _jobs.put((fn, done, box))
    if not done.wait(timeout):
        raise TimeoutError("Blender is busy")
    if "error" in box:
        raise box["error"]
    return box.get("value")
