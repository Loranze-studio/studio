# SPDX-License-Identifier: GPL-3.0-or-later
"""The logs, for Mission Control's log viewer, all in ~/Loranze/logs: core.log (Loranze), blender.log (Blender's
output), ai.log (AI turns that ended badly), bridge.log (commands sent to Blender). Only their last lines are read,
and anything that looks like a token or key is blanked first."""
import os
import re
import subprocess
import sys
import threading
from datetime import datetime, timezone

from .projects import home

LOGS = {
    "core": {"file": "core.log", "about": "Loranze: starting, Blender's window, errors"},
    "blender": {"file": "blender.log", "about": "Blender's own output: render progress, warnings, Python errors"},
    "ai": {"file": "ai.log", "about": "Loranze Agent turns that ended badly, with Claude Code's own words"},
    "bridge": {"file": "bridge.log", "about": "Every command Loranze sent Blender: how long it took, and any error with Blender's traceback"},
}
_SECRET = re.compile(r"([?&]t=)[^\s&]+|\b(sk-[A-Za-z0-9_-]{16,}|[a-f0-9]{32,})\b")
_lock = threading.Lock()


def clean(line):
    """Tokens (long hex), API keys (sk-…) and ?t= in addresses: blanked."""
    return _SECRET.sub(lambda m: f"{m.group(1)}•••" if m.group(1) else "•••", line)


def file_of(name):
    return os.path.join(home(), "logs", LOGS[name]["file"])


def _iso(ts=None):
    d = datetime.fromtimestamp(ts, timezone.utc) if ts is not None else datetime.now(timezone.utc)
    return d.strftime("%Y-%m-%dT%H:%M:%S.") + f"{d.microsecond // 1000:03d}Z"


def rotate(f):
    """A log past 5 MB is moved aside (<name>.1.log) when Loranze starts, so none grows forever."""
    try:
        if os.path.getsize(f) > 5e6:
            os.replace(f, re.sub(r"\.log$", ".1.log", f))
    except OSError:
        pass


def say(msg, level="log"):
    """Print and keep in core.log, with its time (blanked of secrets)."""
    print(f"Loranze: {msg}", file=sys.stderr if level != "log" else sys.stdout, flush=True)
    f = file_of("core")
    try:
        with _lock:
            os.makedirs(os.path.dirname(f), exist_ok=True)
            with open(f, "a", encoding="utf-8") as fh:
                fh.write(f"{_iso()} {'' if level == 'log' else level.upper() + ' '}{clean(str(msg))}\n")
    except OSError:
        pass


def tail_log(name, lines=400):
    """The last `lines` lines of a log (at most 2 MB back from its end)."""
    if name not in LOGS:
        raise ValueError("no such log")
    f = file_of(name)
    try:
        n = max(20, min(5000, int(round(float(lines))) or 400))
    except (TypeError, ValueError):
        n = 400
    about = LOGS[name]["about"]
    if not os.path.exists(f):
        return {"name": name, "file": f, "about": about, "size": 0, "modified": None, "lines": [], "cut": False}
    size = os.path.getsize(f)
    want = min(size, 2 * 1024 * 1024)
    with open(f, "rb") as fh:
        fh.seek(size - want)
        all_ = fh.read(want).decode("utf-8", "replace").split("\n")
    all_ = [l.rstrip("\r") for l in all_]
    if want < size:
        all_.pop(0)   # the first may be cut
    while all_ and not all_[-1].strip():
        all_.pop()
    return {"name": name, "file": f, "about": about, "size": size, "modified": _iso(os.path.getmtime(f)),
            "lines": [clean(l) for l in all_[-n:]], "cut": len(all_) > n or want < size}


def reveal_log(name):
    """Show a log in Finder (macOS)."""
    if name not in LOGS:
        raise ValueError("no such log")
    if sys.platform != "darwin":
        return {"shown": False}
    f = file_of(name)
    r = subprocess.run(["open", "-R", f] if os.path.exists(f) else ["open", os.path.dirname(f)], capture_output=True)
    return {"shown": r.returncode == 0}
