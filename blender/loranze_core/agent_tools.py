# SPDX-License-Identifier: GPL-3.0-or-later
"""Loranze's actions as tools for Loranze Agent (plans.md "Loranze Agent"): one Claude Code session that directs a
whole video. The tools live here, in the core; blender/loranze_mcp.py only relays them to Claude Code over MCP
(through the front door: GET /api/agent/tools, POST /api/projects/<p>/agent/tools/<name>).

Every tool returns plain text, short: the director holds only summaries, so it stays small and cheap. Style-agnostic:
what a style wants is read from the style's own files, never written here.

Step 2 of the plan: reading only (nothing here changes a video)."""
import os
import re

from . import js
from .projects import project_path, read_json, read_project, read_text

TOOLS = {}


def tool(name, about, params=None, kind="read"):
    """Register a tool. params: {name: (json type, what it is, required)}."""
    def add(fn):
        TOOLS[name] = {"name": name, "about": about, "params": params or {}, "kind": kind, "fn": fn}
        return fn
    return add


def schema():
    """The tools as MCP describes them."""
    out = []
    for t in TOOLS.values():
        props = {k: {"type": ty, "description": d} for k, (ty, d, _) in t["params"].items()}
        out.append({"name": t["name"], "description": t["about"],
                    "inputSchema": {"type": "object", "properties": props, "required": [k for k, (_, _, req) in t["params"].items() if req]}})
    return out


def call(p, name, args):
    t = TOOLS.get(name)
    if not t:
        raise ValueError(f"There's no tool {name!r}.")
    for k, (_, _, req) in t["params"].items():
        if req and args.get(k) in (None, ""):
            raise ValueError(f"{name} needs {k}.")
    return t["fn"](p, args or {})


def _money(x):
    return f"${x:.2f}" if isinstance(x, (int, float)) else "-"


# ---------- reading ----------

@tool("video_status", "Where the whole video stands: its style and type, each stage (done, or what it still needs), "
      "every scene and shot (built, acted, stale), renders, and what the AI has cost so far. Start here.")
def video_status(p, a):
    from .production import read_state
    from .story import read_story, stage_status
    pj = read_project(p)
    sb = read_story(p)["storyboard"]
    out = [f"Video \"{pj['title']}\" · style {pj.get('style') or '-'} · type {pj.get('videoType') or '-'} · now in stage {pj.get('stage')}"]
    out.append("Stages:")
    for s in stage_status(p):
        out.append(f"- {s['stage']}: " + ("done" if s.get("done") else "needs " + ", ".join(s.get("needs") or ["?"])))
    out.append("Scenes:")
    for sc in sb["scenes"]:
        d = os.path.join(project_path(p), "scenes", sc["id"])
        info = read_json(os.path.join(d, "scene.json"), {}) or {}
        made = os.path.exists(os.path.join(d, "scene.blend"))
        acted, stale = set(info.get("acted") or []), info.get("stale") or {}
        out.append(f"- {sc['id']} \"{sc.get('title') or ''}\" · set {sc.get('set') or '-'} · "
                   + (f"scene file made, {len(acted)}/{len(sc['shots'])} shots acted" if made else "no scene file yet"))
        for sh in sc["shots"]:
            flag = "acted" if sh["id"] in acted else ("shot file" if os.path.exists(os.path.join(project_path(p), "shots", sh["id"], "shot.blend")) else "not started")
            out.append(f"  - {sh['id']} · {js.num_str(sh.get('seconds'))} s · {flag}" + (f" · STALE: {stale[sh['id']]}" if sh["id"] in stale else ""))
    r = os.path.join(project_path(p), "renders")
    vids = [f"scenes/{f}" for f in sorted(os.listdir(os.path.join(r, "scenes")))] if os.path.isdir(os.path.join(r, "scenes")) else []
    vids = [v for v in vids if v.endswith(".mp4") and ".part" not in v]
    if os.path.exists(os.path.join(r, "final.mp4")):
        vids.append("final.mp4")
    out.append("Renders: " + (", ".join(vids) or "none"))
    st = read_state(p)
    usd = sum(((x.get("usage") or {}).get("usd") or 0) for x in st.get("recent") or [])
    out.append(f"AI cost of recent work: {_money(usd)}")
    return "\n".join(out)


@tool("story", "The story: the brief (topic, audience, hook, length) and the script, scene by scene and shot by shot "
      "(each card: what happens, camera note, storyboard, sound, the lines spoken), plus the cast and the sets.")
def story(p, a):
    from .story import read_story
    d = os.path.join(project_path(p), "story")
    parts = [read_text(os.path.join(d, f)) for f in ("brief.md", "script.md") if os.path.exists(os.path.join(d, f))]
    sb = read_story(p)["storyboard"]
    parts.append("Cast: " + "; ".join(f"{c['id']} = {c['name']}" + (f" ({c['about']})" if c.get("about") else "") for c in sb["cast"]))
    parts.append("Sets: " + "; ".join(f"{x['id']} = {x.get('name')}" + (f" (areas: {', '.join(ar.get('id', '') for ar in x['areas'])})" if x.get("areas") else "")
                                      for x in sb["sets"]))
    return "\n\n".join(parts)


@tool("cast_and_sets", "Each character and set: whether it's built, where it comes from (the shared library or this "
      "video's own copy), its version, and which shots use it.")
def cast_and_sets(p, a):
    from .characters import read_cast
    from .sets import read_sets
    out = ["Characters:"]
    for c in read_cast(p)["cast"]:
        item = c.get("item") or {}
        out.append(f"- {c['id']} {c.get('name')}: " + ("built" if item.get("built") else "not built")
                   + (f", from the {c['use'].get('from')} v{item.get('version')}" if c.get("use") else ", not chosen yet")
                   + (" (a newer library version exists)" if c.get("newer") else "") + f"; in {', '.join(c.get('shots') or []) or 'no shots'}")
    out.append("Sets:")
    for x in read_sets(p)["sets"]:
        item = x.get("item") or {}
        out.append(f"- {x['id']} {x.get('name')}: " + ("built" if item.get("thumb") else "not built")
                   + (f", from the {x['use'].get('from')} v{item.get('version')}" if x.get("use") else ", not chosen yet")
                   + (f", areas: {', '.join(ar.get('id', '') if isinstance(ar, dict) else str(ar) for ar in item.get('areas') or [])}" if item.get("areas") else "")
                   + f"; in {', '.join(x.get('shots') or []) or 'no shots'}")
    return "\n".join(out)


@tool("style", "This video's style, from its own files: what it is about, and its brief (how it acts, frames, moves "
      "the camera, lights, builds). With no section: the list of sections. With section: that section's text.",
      {"section": ("string", "A section heading (or part of one) from the list", False)})
def style(p, a):
    from .agent import STYLES_DIR, _FILE_FOR
    sid = read_project(p).get("style")
    if not sid or not re.match(r"^[a-z0-9-]+$", sid):
        return "This video has no style."
    meta = read_json(os.path.join(STYLES_DIR, sid, "style.json"), {}) or {}
    f = os.path.join(STYLES_DIR, sid, _FILE_FOR["blender"])
    text = read_text(f) if os.path.exists(f) else ""
    sections = re.split(r"(?m)^(?=## )", text)
    want = (a.get("section") or "").strip().lower()
    if not want:
        heads = [s.splitlines()[0][3:] for s in sections if s.startswith("## ")]
        return f"Style \"{meta.get('name', sid)}\": {meta.get('about', '')}\nSections of its brief:\n" + "\n".join(f"- {h}" for h in heads)
    hit = next((s for s in sections if s.startswith("## ") and want in s.splitlines()[0].lower()), None)
    return hit.strip() if hit else f"No section like {want!r}; call style with no section for the list."


@tool("scene", "One scene: its shots (frames, area, acted, stale), the areas of its world, the checks Loranze measured "
      "after each shot's turn, what each turn cost, and the scene's handover (done / left / don't break).",
      {"scene": ("string", "The scene's id, e.g. s1", True)})
def scene(p, a):
    from . import scenes, shots
    sc = a["scene"]
    try:
        info = scenes.read_scene(p, sc)
    except ValueError as e:
        return str(e)
    out = [f"Scene {sc}: {info['frames']} frames at {info['fps']} fps; file {'made' if info['made'] else 'not made'}."]
    for r in info["shots"]:
        ch = info["checks"].get(r["id"]) or {}
        cost = sum((c.get("usd") or 0) for c in info["costs"].get(r["id"]) or [])
        out.append(f"- {r['id']} frames {r['frames'][0]}–{r['frames'][1]} · area {r.get('area')} · "
                   + ("acted" if r["acted"] else "not acted") + (f" · STALE: {r['stale']}" if r.get("stale") else "")
                   + (f" · cost {_money(cost)}" if cost else ""))
        for line in (ch.get("camera") or [])[:4]:
            out.append(f"    {line}")
        for name, v in (ch.get("frame") or {}).items():
            out.append(f"    {name} wholly in frame {int(v['whole'] * 100)}%" + (f", cut at {v['cut']}" if v.get("cut") else ""))
        if ch.get("outside"):
            out.append(f"    changed outside its frames: {'; '.join(ch['outside'][:5])}")
    if info["areas"]:
        out.append("Areas: " + "; ".join(f"{k} = {v['name']}" for k, v in info["areas"].items()))
    h = shots.read_handover(p, scenes.slot(sc))
    out.append("Handover:\n" + (re.sub(r"^<!--.*?-->\n", "", h) if h else "(none yet)"))
    return "\n".join(out)


@tool("activity", "What happened lately in this video (the last events: work started and finished, its cost, "
      "errors), newest last.", {"count": ("integer", "How many events (default 20, at most 60)", False)})
def activity(p, a):
    from .production import read_events
    n = max(1, min(60, int(a.get("count") or 20)))
    out = []
    for e in read_events(p)[-n:]:
        u = e.get("usage") or {}
        out.append(f"{e.get('t', '')[:19]} {e.get('stage', '')}: {e.get('text', '')}" + (f" ({_money(u.get('usd'))})" if u.get("usd") else ""))
    return "\n".join(out) or "Nothing yet."
