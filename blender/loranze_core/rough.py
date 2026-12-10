# SPDX-License-Identifier: GPL-3.0-or-later
"""The rough read: the script said out loud with the Mac's own voices (`say`), free and offline. One line at a time;
a new line or Stop cuts the one playing."""
import re
import subprocess
import sys
import threading

LIKED = ["Samantha", "Daniel", "Karen", "Moira", "Rishi", "Tessa", "Fred", "Albert", "Aman"]
_voices = {"list": None}
_playing = {"p": None}
_lock = threading.Lock()


def _installed():
    if _voices["list"] is None:
        try:
            out = subprocess.run(["say", "-v", "?"], capture_output=True, text=True, timeout=10).stdout
            have = {re.split(r"\s{2,}", l)[0].strip() for l in out.split("\n") if l.strip()}
            _voices["list"] = [v for v in LIKED if v in have]
        except Exception:
            _voices["list"] = []
    return _voices["list"]


def say_line(b):
    """Say one line; returns when it's said (or cut). `speakers`: every speaker but the narrator, in a fixed order."""
    if sys.platform != "darwin":
        raise ValueError("The rough read uses the Mac's voices.")
    text = b.get("text").strip()[:600] if isinstance(b.get("text"), str) else ""
    if not text:
        return {"said": False}
    who = b.get("who") if isinstance(b.get("who"), str) else "narrator"
    speakers = [x for x in (b.get("speakers") if isinstance(b.get("speakers"), list) else []) if isinstance(x, str)][:12]
    voices = _installed()
    i = 0 if re.search(r"narrat", who, re.I) else 1 + max(0, speakers.index(who) if who in speakers else -1)
    voice = voices[i % len(voices)] if voices else None
    stop_say()
    p = subprocess.Popen(["say", *(["-v", voice] if voice else []), "-r", "180", "--", text])
    with _lock:
        _playing["p"] = p
    p.wait()
    with _lock:
        if _playing["p"] is p:
            _playing["p"] = None
    return {"said": True}


def stop_say():
    with _lock:
        p, _playing["p"] = _playing["p"], None
    if p and p.poll() is None:
        p.kill()
        return {"stopped": True}
    return {"stopped": False}
