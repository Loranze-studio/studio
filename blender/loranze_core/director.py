# SPDX-License-Identifier: GPL-3.0-or-later
"""Loranze Agent: one Claude Code session that directs a whole video (plans.md "Loranze Agent"), with Loranze's
own tools (agent_tools.py, relayed by blender/loranze_mcp.py) and no Blender tools of its own.

Step 2 of the plan: it reads the video and writes its PLAN (production/agent-plan.md); it builds nothing yet."""
import os

from . import agent
from .projects import now_iso, project_path, read_project
from .server import emit

_running = {}   # project -> its director turn

PLAN_ASK = """Read where this video stands (start with video_status; then whatever else you need) and write the plan
to finish it: the jobs still to do, in order, each with who does it (a worker turn, Loranze itself, or the user),
what it needs first, and how you'll know it's done well (judged against the cards and the style). Note what you'd
check or ask the user before going on, and any risk you see (something stale, a set or character that's missing or
shared, a cost that looks high). Don't do any of it: only the plan, in plain words, at most 60 lines."""


def plan_file(p):
    return os.path.join(project_path(p), "production", "agent-plan.md")


def make_plan(p):
    """Start the director on this video's plan. Returns at once; emits {"type": "agent", ...} as it goes."""
    from . import front
    if p in _running:
        raise ValueError("Loranze Agent is already working on this video.")
    door = front()
    if not door:
        raise ValueError("Loranze's front door isn't open.")
    read_project(p)   # it exists
    loranze = {"url": f"http://127.0.0.1:{door.port}", "token": door.token, "project": p}
    _running[p] = True

    def on_event(ev):
        if ev["type"] == "step":
            emit({"type": "agent", "project": p, "phase": "step", "say": ev.get("say"), "tool": ev.get("tool")})
        elif ev["type"] in ("done", "error"):
            _running.pop(p, None)
            if ev["type"] == "done":
                os.makedirs(os.path.dirname(plan_file(p)), exist_ok=True)
                cost = ev.get("cost")
                with open(plan_file(p), "w", encoding="utf-8") as f:
                    f.write(f"<!-- Loranze Agent's plan, {now_iso()}, ${cost if cost is not None else '?'} -->\n{ev.get('text') or ''}\n")
            emit({"type": "agent", "project": p, "phase": ev["type"], "cost": ev.get("cost"), "usage": ev.get("usage"),
                  "message": ev.get("message")})
            print(f"Loranze: Loranze Agent's plan for {p}: {ev['type']}, ${ev.get('cost')}", flush=True)
    try:
        agent.run_turn(project_path(p), PLAN_ASK, on_event, mode="director", fresh=True, loranze=loranze)
    except Exception:
        _running.pop(p, None)
        raise
    return {"planning": True}
