# SPDX-License-Identifier: GPL-3.0-or-later
"""Connections: is everything Loranze works with there and working? Each check says ok / warn / error / off, in a
line a person can act on, with the details behind it. Checked when asked, never in the background. Nothing private
leaves the machine: Claude Code's account shows its plan and sign-in method, never the email; keys are never shown."""
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime

from . import main, shots
from .agent import BLENDERMCP_DIR, _uv
from .keys import key
from .projects import home, now_iso, read_text
from .server import ROOT, subscribers
from .trends import YTDLP

_started = time.time()


def _run(args, timeout=8):
    try:
        r = subprocess.run(args, capture_output=True, timeout=timeout, env={**os.environ, "NO_COLOR": "1"}, stdin=subprocess.DEVNULL)
        return r.stdout.decode("utf-8", "replace") if r.returncode == 0 else None
    except (OSError, subprocess.TimeoutExpired):
        return None


def _check(cid, name, state, summary, details, fix=None):
    out = {"id": cid, "name": name, "state": state, "summary": summary, "details": [[k, v] for k, v in details if v != ""]}
    if fix:
        out["fix"] = fix
    return out


def _ago(secs):
    s = round(secs)
    return f"{s} s" if s < 90 else f"{round(s / 60)} min" if s < 5400 else f"{s / 3600:.1f} h"


def _size(b):
    return f"{b / 1e9:.1f} GB" if b > 1e9 else f"{round(b / 1e6)} MB"


def _file_size(f):
    try:
        return _size(os.path.getsize(f))
    except OSError:
        return "none yet"


def _version(f, pat):
    try:
        m = re.search(pat, read_text(f), re.M)
        return m.group(1) if m else ""
    except OSError:
        return ""


def _gb(ts):
    """toLocaleString("en-GB")."""
    return ts.strftime("%d/%m/%Y, %H:%M:%S")


def _listening(port):
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=1.5):
            return True
    except OSError:
        return False


def claude_code():
    b, model = os.environ.get("LORANZE_CC_BIN") or "claude", os.environ.get("LORANZE_MODEL") or "opus"
    v = _run([b, "--version"])
    if not v:
        return _check("claude", "Claude Code", "error", "Not found: Loranze Agent can't run.", [["Looked for", b]],
                      "Install Claude Code (claude.com/claude-code), then sign in with `claude`.")
    try:
        auth = json.loads(_run([b, "auth", "status", "--json"]) or "{}")
    except ValueError:
        auth = {}
    signed = auth.get("loggedIn") is True
    limits = ""
    try:
        lim = json.loads(read_text(os.path.join(home(), ".state", "claude-limits.json")))
        i = (lim.get("said") or {}).get("rate_limit_info") or {}
        u = i.get("utilization") if isinstance(i.get("utilization"), (int, float)) else None
        pct = "" if u is None else f" · {round(u * 100 if u <= 1 else u)}% used"
        resets = f" · resets {_gb(datetime.fromtimestamp(i['resetsAt']))}" if isinstance(i.get("resetsAt"), (int, float)) else ""
        kind = f" ({str(i['rateLimitType']).replace('_', ' ')})" if i.get("rateLimitType") else ""
        at = _gb(datetime.fromisoformat(lim["at"].replace("Z", "+00:00")).astimezone())
        limits = f"{i.get('status') or 'reported'}{kind}{pct}{resets} · as of {at}"
    except (OSError, ValueError, KeyError, TypeError):
        pass
    expires = ""
    e = auth.get("loginExpiresAt")
    try:
        if isinstance(e, (int, float)):
            expires = _gb(datetime.fromtimestamp(e / 1000))
        elif isinstance(e, str):
            expires = _gb(datetime.fromisoformat(e.replace("Z", "+00:00")).astimezone())
    except ValueError:
        pass
    plan = " · ".join(dict.fromkeys(x[0].upper() + x[1:] for x in (auth.get("subscriptionType"), auth.get("planTier")) if isinstance(x, str) and x))
    return _check("claude", "Claude Code", "ok" if signed else "error",
                  f"Signed in{f' ({plan})' if plan else ''}: Loranze Agent runs on your subscription." if signed else "Not signed in: Loranze Agent can't run.", [
                      ["Version", v.strip().split("\n")[0]],
                      ["Signed in with", str(auth.get("authMethod") or "")],
                      ["Plan", plan], ["Sign-in expires", expires], ["Model Loranze uses", model],
                      ["Plan limits", limits or "shown after the next AI turn"],
                      ["API key", "never used: Loranze removes ANTHROPIC_* from the AI's environment"],
                      ["Where", b]], None if signed else "Run `claude` in Terminal and sign in, then check again.")


def blender():
    """Blender is Loranze's own window now: its version, and how quickly its main thread answers."""
    import bpy
    e = shots.engine_info()
    t0 = time.time()
    try:
        main.call(lambda: None, timeout=4)
        ms = round((time.time() - t0) * 1000)
    except Exception:
        ms = None
    v = e.get("view") or {}
    showing = f"{v['project']}{f' / ' + v['shot'] if v.get('shot') else ''}" if v.get("project") else "your projects"
    b = _check("blender", "Blender", "ok", f"Blender {bpy.app.version_string} is running.", [
        ["Version", bpy.app.version_string], ["Running for", _ago(time.time() - e["since"] / 1000)],
        ["Window", "Loranze's window"], ["Showing", showing], ["Held by", e.get("held") or "nothing"],
        ["Process", str(os.getpid())], ["Where", bpy.app.binary_path]])
    br = _check("bridge", "Loranze in Blender", "error" if ms is None else "warn" if ms > 1500 else "ok",
                "Not answering: Blender is busy." if ms is None else f"Slow: {ms} ms to answer (Blender is busy)." if ms > 1500 else f"Answering in {ms} ms.", [
                    ["Answer time", f"{ms} ms" if ms is not None else ""],
                    ["Studio panels listening", str(subscribers())]],
                None if ms is not None else "Blender may be busy (a render or a big file). If it stays like this, quit Loranze and start it again.")
    return [b, br]


def blender_mcp():
    port = int(os.environ.get("LORANZE_BLENDERMCP_PORT") or 0) or None
    ver = _version(os.path.join(BLENDERMCP_DIR, "pyproject.toml"), r'^version\s*=\s*"([^"]+)"')
    ready = os.path.exists(os.path.join(home(), ".runtime", "blender-mcp-env"))
    uv = _uv()
    uv = uv if os.path.exists(uv) else ""
    up = _listening(port) if port else False
    state = "error" if not uv else "warn" if not up else "ok"
    return _check("blendermcp", "BlenderMCP (Loranze Agent's hands)", state,
                  "uv isn't installed: the AI's tools can't start." if not uv else "Its add-on isn't listening in Blender." if not up else "Ready: the AI can work in Blender.", [
                      ["Version", f"{ver} (pinned, its self-update off)" if ver else ""],
                      ["Add-on port", f"{port}{'' if up else ' (not listening)'}" if port else ""],
                      ["Its Python packages", "installed" if ready else "not yet (installed before the first AI turn)"],
                      ["uv", uv or "not found"], ["Telemetry", "off"]],
                  "Install uv (docs.astral.sh/uv), then start Loranze again." if not uv else None)


def eleven_labs():
    k = key("ELEVENLABS_API_KEY")
    name = "ElevenLabs (voices)"
    if not k:
        return _check("elevenlabs", name, "off", "Not set up: voices can't be recorded.", [], "Add ELEVENLABS_API_KEY to ~/Loranze/.env (no restart needed).")
    base = os.environ.get("LORANZE_ELEVENLABS_URL") or "https://api.elevenlabs.io"
    try:
        req = urllib.request.Request(f"{base}/v1/user/subscription", headers={"xi-api-key": k})
        with urllib.request.urlopen(req, timeout=6) as r:
            j = json.loads(r.read())
    except urllib.error.HTTPError as e:
        if e.code == 401:
            return _check("elevenlabs", name, "error", "The key was refused.", [["Key", "set, but not accepted"]], "Check ELEVENLABS_API_KEY in ~/Loranze/.env.")
        return _check("elevenlabs", name, "warn", f"Set up, but it answered {e.code}.", [["Key", "set (not shown)"]])
    except (OSError, ValueError) as e:
        return _check("elevenlabs", name, "warn", "Set up, but couldn't be reached.", [["Key", "set (not shown)"], ["Error", str(e)]], "Check the internet connection.")
    used, limit = j.get("character_count") or 0, j.get("character_limit") or 0
    left = max(0, limit - used)
    low = limit > 0 and left / limit < 0.1
    reset = j.get("next_character_count_reset_unix")
    return _check("elevenlabs", name, "warn" if low else "ok",
                  f"Nearly out: {left:,} characters left this month." if low else f"Connected: {left:,} characters left.", [
                      ["Plan", str(j.get("tier") or "")],
                      ["Characters used", f"{used:,} of {limit:,}" if limit else ""],
                      ["Resets", datetime.fromtimestamp(reset).strftime("%d/%m/%Y") if reset else ""],
                      ["Key", "set (not shown)"]])


def core(port):
    try:
        free_b = shutil.disk_usage(home()).free
        free = _size(free_b)
    except OSError:
        free_b, free = None, ""
    low = free_b is not None and free_b < 5e9
    logs = os.path.join(home(), "logs")
    return _check("core", "Loranze", "warn" if low else "ok",
                  f"Running, but the disk is nearly full ({free} free)." if low else f"Running for {_ago(time.time() - _started)}.", [
                      ["Version", _version(os.path.join(ROOT, "package.json"), r'"version":\s*"([^"]+)"')],
                      ["Python", sys.version.split()[0]],
                      ["Port", f"{port} (this Mac only)"],
                      ["Projects and logs", home()], ["Free disk", free],
                      ["Blender's log", f"{os.path.join(logs, 'blender.log')} ({_file_size(os.path.join(logs, 'blender.log'))})"],
                      ["The AI's log", f"{os.path.join(logs, 'ai.log')} ({_file_size(os.path.join(logs, 'ai.log'))})"]],
                  "Free some space: renders and Blender files need room." if low else None)


def trends():
    k = bool(key("YOUTUBE_API_KEY"))
    v = ((_run([YTDLP, "--version"], 5) or "").strip()) if YTDLP else ""
    yt = "YouTube Data API (key set, not shown)" if k else f"yt-dlp {v} (no key: this month's most viewed by search)" if YTDLP else "not available"
    ok = k or bool(YTDLP)
    return _check("trends", "Trends (Surprise me)", "ok" if ok else "warn",
                  "YouTube, Google Trends, Wikipedia and Hacker News are ready." if ok else "YouTube is off: no key and no yt-dlp.", [
                      ["YouTube", yt], ["Google Trends", "open feed, by country"], ["Wikipedia", "open, most read yesterday"],
                      ["Hacker News", "open, with a direction"], ["Facebook, Instagram, TikTok", "no open trends: Loranze Agent searches the web"],
                      ["Kept", f"{os.path.join(home(), 'trends')} (6 hours)"]],
                  None if ok else "Install yt-dlp (brew install yt-dlp), or add YOUTUBE_API_KEY to ~/Loranze/.env.")


def connections(port):
    with ThreadPoolExecutor(5) as ex:
        cc, bl, mcp, el, tr = [f.result() for f in [ex.submit(claude_code), ex.submit(blender), ex.submit(blender_mcp), ex.submit(eleven_labs), ex.submit(trends)]]
    return {"checked": now_iso(), "checks": [core(port), cc, *bl, mcp, el, tr]}
