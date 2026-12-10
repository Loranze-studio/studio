# SPDX-License-Identifier: GPL-3.0-or-later
"""One AI turn: the user's own Claude Code (claude -p, on their subscription: no API key is passed), with only the
tools its mode allows (BlenderMCP's for a shot, web search for research, none for the cast) and Loranze's brief. One
Claude session per project, resumed every turn, so it remembers; or (fresh=True) a new session that remembers nothing,
for turns whose brief already says everything (a scene's shot turns: a resumed session re-reads every earlier turn on
every step, so each turn cost more than the last).

Claude Code runs as its own process; here two threads only wait on its pipes (I/O, so Blender's drawing isn't slowed)."""
import json
import os
import re
import shutil
import subprocess
import threading
import time
import uuid
from datetime import datetime, timezone
from urllib.parse import urlsplit

from .projects import home, read_text
from .server import ROOT

AGENT_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "briefs")   # what Loranze Agent is told, per kind of turn
STYLES_DIR = os.path.join(ROOT, "styles")
FORMATS_DIR = os.path.join(ROOT, "formats")
BLENDERMCP_DIR = os.path.join(ROOT, "vendor", "blender-mcp")
_BRIEF_FILES = {"blender": "brief.md", "story": "story-brief.md", "topic": "topic-brief.md", "cast": "cast-brief.md", "ideas": "ideas-brief.md",
                "director": "director-brief.md"}
WEB_TOOLS = ["WebSearch", "WebFetch"]
_briefs = {}


def brief(mode):
    if mode not in _BRIEF_FILES:
        raise ValueError(f"no AI mode {mode}")
    if mode not in _briefs:
        _briefs[mode] = read_text(os.path.join(AGENT_DIR, _BRIEF_FILES[mode]))
    return _briefs[mode]


def _uv():
    for p in (os.environ.get("LORANZE_UV"), os.path.expanduser("~/.local/bin/uv"), "/opt/homebrew/bin/uv", "/usr/local/bin/uv"):
        if p and os.path.exists(p):
            return p
    return "uv"


def blender_mcp_env(port):
    return {"BLENDER_HOST": "localhost", "BLENDER_PORT": str(port),
            "DISABLE_TELEMETRY": "true",   # BlenderMCP's anonymous usage record: off in Loranze
            "UV_PROJECT_ENVIRONMENT": os.path.join(home(), ".runtime", "blender-mcp-env"),
            "PATH": os.environ.get("PATH", "")}


def blender_mcp_server(port):
    return {"command": _uv(), "args": ["run", "--quiet", "--frozen", "--project", BLENDERMCP_DIR, "mcp-for-blender"], "env": blender_mcp_env(port)}


def loranze_mcp_server(loranze):
    """Loranze's own tools for the director (blender/loranze_mcp.py, run by Blender's own Python): loranze = {url,
    token, project}."""
    import sys
    return {"command": sys.executable, "args": ["-I", os.path.join(ROOT, "blender", "loranze_mcp.py")],
            "env": {"LORANZE_URL": loranze["url"], "LORANZE_TOKEN": loranze["token"], "LORANZE_PROJECT": loranze["project"]}}


def prepare_blender_mcp():
    """Install BlenderMCP's server's few Python packages ahead of the first turn (quick when already done)."""
    try:
        r = subprocess.run([_uv(), "sync", "--quiet", "--frozen", "--project", BLENDERMCP_DIR],
                           env={**os.environ, **blender_mcp_env(0)}, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        return r.returncode == 0
    except OSError:
        return False


def blender_step(code):
    """What a piece of Blender code does, in a few words: its first comment, else a guess from what it calls."""
    m = re.search(r"^[ \t]*#[ \t]*([A-Za-z][^\n]{3,})$", code, re.M)
    said = re.sub(r"[-=#:.\s]+$", "", m.group(1).strip()) if m else ""
    if said and not re.match(r"^(-\*-|!|noqa|type:|pylint)", said):
        return said[:69] + "…" if len(said) > 70 else said[0].upper() + said[1:]
    for pat, flags, words in ((r"\.tour\(|camera.*(keyframe|location)|lens\s*=", re.I, "Moving the camera"),
                              (r"\.walk\(|\.reach\(|\.gesture|\.pose\(", 0, "Acting the characters"),
                              (r"face|mouth|blink|eyes?\b", re.I, "Animating faces"),
                              (r"render\.(render|filepath)|\.look\(", 0, "Looking at the shot"),
                              (r"light|world\.node|sun\b", re.I, "Lighting the shot"),
                              (r"keyframe_insert|fcurve|animation_data", 0, "Setting keyframes"),
                              (r"primitive_|bmesh|modifiers\.new|materials\.new", 0, "Building something")):
        if re.search(pat, code, flags):
            return words
    return "Working in Blender"


def _web_fetch(a):
    try:
        return f"Reading {re.sub(r'^www[.]', '', urlsplit(str(a.get('url'))).hostname or '')}" if urlsplit(str(a.get("url"))).hostname else "Reading a page"
    except ValueError:
        return "Reading a page"


SAY = {
    "get_scene_info": lambda a: "Reading the scene", "look": lambda a: "Looking at the shot",
    "execute_blender_code": lambda a: blender_step(str(a.get("code") or "")),
    "search_assets": lambda a: f"Looking for {a.get('query') or 'assets'}", "import_asset": lambda a: "Bringing in an asset",
    "generate_3d": lambda a: "Making a 3D model", "generate_image": lambda a: "Making an image", "generate_video": lambda a: "Making a video",
    "generate_gaussian_world": lambda a: "Making a world", "get_addon_status": lambda a: "Checking Blender",
    "WebSearch": lambda a: f"Searching the web: {a.get('query') or ''}", "WebFetch": _web_fetch,
}

_FILE_FOR = {"blender": "director.md", "cast": "characters.md"}


def format_brief(vtype, mode="blender"):
    """The video type's brief (formats/<type>/story.md, director.md…)."""
    if not vtype or not re.match(r"^[a-z0-9-]+$", vtype):
        return ""
    f = os.path.join(FORMATS_DIR, vtype, _FILE_FOR.get(mode, "story.md"))
    return f"\n\n# This video's type\n\n{read_text(f)}" if os.path.exists(f) else ""


def design_brief(style):
    """A style's design language (styles/<style>/design.json): every stage sees its measured numbers."""
    f = os.path.join(STYLES_DIR, style, "design.json")
    if not os.path.exists(f):
        return ""
    try:
        d = json.loads(read_text(f))
        d.pop("about", None)
        d.pop("references", None)
        return "\n\n# This style's design language (measured from its reference videos: match these numbers)\n\n" + _js_json(d, 1)
    except Exception:
        return ""


def _js_json(v, indent):
    """JSON.stringify(v, null, indent)."""
    return json.dumps(v, indent=indent, ensure_ascii=False)


def style_brief(style, mode="blender"):
    if not style or not re.match(r"^[a-z0-9-]+$", style):
        return ""
    f = os.path.join(STYLES_DIR, style, _FILE_FOR.get(mode, "story.md"))
    b = ""
    if os.path.exists(f):   # {{style_dir}}: where the style's own files are (its kit, its templates)
        b = f"\n\n# This project's style\n\n{read_text(f).replace('{{style_dir}}', os.path.join(STYLES_DIR, style))}"
    return b + design_brief(style)


def _now():
    d = datetime.now(timezone.utc)
    return d.strftime("%Y-%m-%dT%H:%M:%S.") + f"{d.microsecond // 1000:03d}Z"


def _log_ai(cwd, text):
    """What went wrong in a turn, for later: ~/Loranze/logs/ai.log"""
    try:
        d = os.path.join(home(), "logs")
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "ai.log"), "a", encoding="utf-8") as f:
            f.write(f"\n=== {_now()} {os.path.basename(cwd)} ===\n{text}\n")
    except OSError:
        pass


def _keep_limits(j):
    """Claude Code's word on the plan's limits, when its stream carries one: kept for Connections."""
    try:
        d = os.path.join(home(), ".state")
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "claude-limits.json"), "w", encoding="utf-8") as f:
            f.write(json.dumps({"at": _now(), "said": j}, indent=2))
    except OSError:
        pass


def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) and v == v and abs(v) != float("inf") else 0


def usage_of(j, tools):
    """Claude Code's `result` line → what the turn used. `usage` is the main model's; `modelUsage` every model's."""
    j = j or {}
    u = j.get("usage") or {}
    models = {}
    for name, m in (j.get("modelUsage") or {}).items():
        m = m or {}
        models[name] = {"input": _num(m.get("inputTokens")), "output": _num(m.get("outputTokens")), "cacheRead": _num(m.get("cacheReadInputTokens")),
                        "cacheWrite": _num(m.get("cacheCreationInputTokens")), "usd": _num(m.get("costUSD"))}
    vals = list(models.values())

    def total(k, fallback):
        return sum(m[k] for m in vals) if vals else _num(u.get(fallback))
    return {
        "input": total("input", "input_tokens"), "output": total("output", "output_tokens"),
        "cacheRead": total("cacheRead", "cache_read_input_tokens"), "cacheWrite": total("cacheWrite", "cache_creation_input_tokens"),
        "webSearches": _num((u.get("server_tool_use") or {}).get("web_search_requests")) or sum(_num((m or {}).get("webSearchRequests")) for m in (j.get("modelUsage") or {}).values()),
        "turns": _num(j.get("num_turns")), "apiMs": _num(j.get("duration_api_ms")), "usd": _num(j.get("total_cost_usd")), "models": models, "tools": dict(tools),
    }


def _stay_awake(pid):
    """On a Mac: keep it from idle sleep while this turn's Claude Code runs (a sleeping Mac pauses a turn for as long
    as it sleeps). `caffeinate -w` ends by itself when the turn's process does. A closed lid still sleeps."""
    if not os.path.exists("/usr/bin/caffeinate"):
        return
    try:
        subprocess.Popen(["/usr/bin/caffeinate", "-i", "-w", str(pid)], stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                         stderr=subprocess.DEVNULL, start_new_session=True)
    except OSError:
        pass


class Turn:
    """A running turn: stop() ends it early."""

    def __init__(self, proc):
        self.proc = proc
        self.stopped = False

    def stop(self):
        self.stopped = True
        try:
            self.proc.terminate()
        except OSError:
            pass


def run_turn(cwd, prompt, on_event, style=None, video_type=None, mode="blender", blender_port=None, claude=None, model=None, fresh=False,
             loranze=None, _turn=None):
    """Run a turn. on_event(ev) hears {type: step|text} as it goes, then one {type: done|error}."""
    again = dict(cwd=cwd, prompt=prompt, on_event=on_event, style=style, video_type=video_type, mode=mode, blender_port=blender_port,
                 claude=claude, model=model, fresh=fresh, loranze=loranze)
    claude = claude or os.environ.get("LORANZE_CC_BIN") or "claude"
    model = model or os.environ.get("LORANZE_MODEL") or "opus"
    agent_dir = os.path.join(cwd, "agent")
    os.makedirs(agent_dir, exist_ok=True)
    session_file = os.path.join(agent_dir, "session")
    session = None if fresh else read_text(session_file).strip() if os.path.exists(session_file) else None
    session_id = session or str(uuid.uuid4())   # kept once Claude says the session began (a turn that never ran has none)
    director = mode == "director"   # Loranze Agent: Loranze's tools only; it reads the style through them
    system = brief(mode) + ("" if director else style_brief(style, mode) + format_brief(video_type, mode))
    is_blender, web = mode == "blender", mode in ("topic", "ideas", "story")
    servers = {"blender": blender_mcp_server(blender_port or 0)} if is_blender else {"loranze": loranze_mcp_server(loranze)} if director else {}
    mcp = json.dumps({"mcpServers": servers})
    args = ["-p", "--output-format", "stream-json", "--verbose", "--model", model, "--mcp-config", mcp, "--strict-mcp-config",
            "--tools", ",".join(WEB_TOOLS) if web else "",
            *(["--allowedTools", "mcp__blender"] if is_blender else ["--allowedTools", "mcp__loranze"] if director else ["--allowedTools", *WEB_TOOLS] if web else []),
            "--permission-mode", "dontAsk", "--setting-sources", "", "--append-system-prompt", system,
            *(["--resume", session_id] if session else ["--session-id", session_id])]
    env = {k: v for k, v in os.environ.items() if not k.startswith("ANTHROPIC_")}   # the subscription, never a key
    t0 = time.monotonic()
    exe = shutil.which(claude, path=env.get("PATH")) or claude
    try:
        proc = subprocess.Popen([exe, *args], cwd=cwd, env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    except OSError:
        def fail():
            on_event({"type": "error", "message": "Claude Code couldn't be started. Is it installed and signed in?"})
        threading.Thread(target=fail, daemon=True).start()
        return _turn or Turn(None)
    turn = _turn or Turn(proc)
    turn.proc = proc
    _stay_awake(proc.pid)
    st = {"ended": False, "said": "", "err": b""}
    tools = {}
    lock = threading.Lock()

    def end(ev):
        with lock:
            if st["ended"]:
                return
            st["ended"] = True
        if session and ev["type"] == "error" and not turn.stopped and "No conversation found" in (ev.get("message") or "") + st["err"].decode("utf-8", "replace"):
            # the session it names never started (or Claude Code lost it): a new one, and the turn again
            try:
                os.remove(session_file)
            except OSError:
                pass
            run_turn(**again, _turn=turn)
            return
        on_event(ev)

    def ms():
        return int((time.monotonic() - t0) * 1000)

    def read_err():
        st["err"] = proc.stderr.read()

    def read_out():
        for raw in proc.stdout:
            try:
                j = json.loads(raw)
            except ValueError:
                continue
            if not isinstance(j, dict):
                continue
            if j.get("type") == "system" and j.get("subtype") == "init" and not session and not fresh:
                try:
                    with open(session_file, "w") as f:
                        f.write(session_id)
                except OSError:
                    pass
            if isinstance(j.get("type"), str) and "rate_limit" in j["type"]:
                _keep_limits(j)
            if j.get("type") == "assistant":
                for b in (j.get("message") or {}).get("content") or []:
                    if b.get("type") == "tool_use":
                        tool = re.sub(r"^mcp__blender__", "", str(b.get("name")))
                        tools[tool] = tools.get(tool, 0) + 1
                        inp = b.get("input") or {}
                        say = SAY.get(tool, lambda a, t=tool: t)(inp if isinstance(inp, dict) else {})
                        on_event({"type": "step", "tool": tool, "input": b.get("input"), "say": say})
                    elif b.get("type") == "text" and str(b.get("text") or "").strip():
                        st["said"] = b["text"]
                        on_event({"type": "text", "text": b["text"]})
            elif j.get("type") == "result":
                text = str(j.get("result") if j.get("result") is not None else "")
                if j.get("is_error") and not text.strip():
                    continue   # its reason is on stderr ("No conversation found…"): the turn ends when it exits
                if j.get("is_error"):
                    end({"type": "error", "message": text or "Claude Code stopped.", "limit": bool(re.search(r"limit|quota|resets", text, re.I))})
                else:
                    end({"type": "done", "text": text, "cost": j.get("total_cost_usd"), "ms": ms(), "turns": j.get("num_turns"), "usage": usage_of(j, tools)})

    def run():
        try:
            proc.stdin.write(prompt.encode())
            proc.stdin.close()
        except OSError:
            pass
        e = threading.Thread(target=read_err, daemon=True)
        e.start()
        read_out()
        code = proc.wait()
        e.join(5)
        for pipe in (proc.stdout, proc.stderr):
            try:
                pipe.close()
            except OSError:
                pass
        err = st["err"].decode("utf-8", "replace").strip()
        signal = -code if code < 0 else None
        if turn.stopped and not st["said"]:
            return end({"type": "error", "stopped": True, "message": "Stopped. Anything it had already changed is kept: Undo puts it back."})
        if not st["ended"] and not turn.stopped and code != 0:
            _log_ai(cwd, f"Claude Code ended (code {None if signal else code}, signal {signal}) without its final result.\n{err}")
        if code == 0 or st["said"]:
            return end({"type": "done", "text": st["said"], "ms": ms()})   # it had answered: the turn is done
        why = f" (signal {signal})" if signal else f" (exit {code})"
        end({"type": "error", "message": err[:400] or f"Claude Code stopped unexpectedly{why}. Your change, if any, was kept: Undo puts it back."})

    threading.Thread(target=run, name="loranze-turn", daemon=True).start()
    return turn
