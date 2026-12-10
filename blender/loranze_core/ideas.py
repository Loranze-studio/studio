# SPDX-License-Identifier: GPL-3.0-or-later
""""Surprise me": ideas for a new project from what's trending. A run asks the trend sources (trends.py), then gives
Loranze Agent what the user is after, the types of video, and the clusters; it answers with idea cards in a
`loranze-ideas` block. Asking again ("more like the second", "for kids") resumes the same AI session.

  ~/Loranze/ideas/<run>/run.json       the run as the studio shows it
  ~/Loranze/ideas/<run>/trends.json    the clusters the AI was given
  ~/Loranze/ideas/<run>/agent/session  the AI's session
"""
import json
import os
import re
import secrets
import threading

from . import agent, trends
from .js import number, rnd, string, truthy
from .projects import home, list_video_types, now_iso, read_json, write_json
from .server import emit

MAX_IDEAS = 60
PLATFORMS = ["YouTube", "Shorts", "TikTok", "Instagram", "Facebook", "LinkedIn"]
_running = {}   # run id -> {"run", "turn", "stopped"}
_lock = threading.RLock()


def ideas_dir():
    return os.path.join(home(), "ideas")


def _run_dir(rid):
    if not isinstance(rid, str) or not re.match(r"^i[0-9a-z-]+$", rid):
        raise ValueError("bad ideas run")
    return os.path.join(ideas_dir(), rid)


def _save(r):
    with _lock:
        if r.get("error") is None:
            r.pop("error", None)   # undefined in JavaScript: not written
        write_json(os.path.join(_run_dir(r["id"]), "run.json"), r)
        snap = json.loads(json.dumps(r))
    emit({"type": "ideas", "run": snap})


def _text(v, n):
    return re.sub(r"\s+", " ", "" if v is None else string(v)).strip()[:n]


def clean_ask(a):
    """What the user asked, cleaned: a known type or none, short text, known platforms, a two-letter country."""
    x = a if isinstance(a, dict) else {}
    types = {t["id"] for t in list_video_types()}
    region = x["region"] if isinstance(x.get("region"), str) and re.fullmatch(r"[A-Z]{2}", x["region"]) else trends.default_region()
    return {"type": x["type"] if isinstance(x.get("type"), str) and x["type"] in types else None,
            "audience": _text(x.get("audience"), 80) or None, "direction": _text(x.get("direction"), 200),
            "platforms": [p for p in (x.get("platforms") if isinstance(x.get("platforms"), list) else []) if isinstance(p, str) and p in PLATFORMS],
            "region": region}


def ask_line(a, type_name=None):
    """What they asked, in a line: "Explainers · for kids · on space · for Shorts, Facebook · trends in IN" """
    parts = [f"{type_name} ideas" if type_name else "Ideas of any type", a["audience"] and f"for {a['audience'].lower()}",
             a["direction"] and f"about {a['direction']}", a["platforms"] and f"for {', '.join(a['platforms'])}", f"trends in {a['region']}"]
    return " · ".join(p for p in parts if p)


def ideas_from(answer, types):
    """The ideas in the AI's answer (its last `loranze-ideas` block), checked; None if it wrote none."""
    blocks = re.findall(r"```loranze-ideas\s*\n([\s\S]*?)```", answer)
    if not blocks:
        return None
    try:
        j = json.loads(blocks[-1])
    except ValueError:
        return None
    known = {t["id"]: t for t in types}

    def n(v):
        k = number(v)
        return max(1, min(5, rnd(k if truthy(k) else 3)))
    seen, out = set(), []
    for i, raw in enumerate((j.get("ideas") if isinstance(j, dict) and isinstance(j.get("ideas"), list) else [])[:16]):
        c = raw if isinstance(raw, dict) else {}
        title = _text(c.get("title"), 140)
        idea = ("" if c.get("idea") is None else string(c["idea"])).strip()[:2000]
        if not title or not idea:
            continue
        typ = string(c["type"]) if isinstance(c.get("type"), str) and c["type"] in known else (types[0]["id"] if types else "explainer")
        iid = re.sub(r"^-|-$", "", re.sub(r"[^a-z0-9-]+", "-", ("" if c.get("id") is None else string(c["id"])).lower()))[:40] or f"idea-{i + 1}"
        while iid in seen:
            iid += "-2"
        seen.add(iid)
        secs = number(c.get("seconds"))
        secs = rnd(secs if truthy(secs) else (known.get(typ) or {}).get("length") or 60)
        sc = c.get("scores") if isinstance(c.get("scores"), dict) else {}
        fit = sc.get("fit") if sc.get("fit") is not None else sc.get("style")
        evidence = []
        for e in (c.get("evidence") if isinstance(c.get("evidence"), list) else [])[:4]:
            url = "" if not isinstance(e, dict) or e.get("url") is None else string(e["url"])
            if re.fullmatch(r"https?://\S+", url):
                evidence.append({"source": _text(e.get("source"), 30) or "Web", "label": _text(e.get("label"), 160), "url": url})
        out.append({"id": iid, "title": title, "idea": idea, "type": typ, "seconds": max(15, min(600, secs)),
                    "angle": _text(c.get("angle"), 300), "audience": _text(c.get("audience"), 120), "why": _text(c.get("why"), 400),
                    "scores": {"hook": n(sc.get("hook")), "fit": n(fit), "demand": n(sc.get("demand"))}, "evidence": evidence})
    return out


def plain_say(s):
    """The AI's words without the block, as plain text: links become their words, no bold or headings."""
    s = re.sub(r"```loranze-ideas[\s\S]*?(```|$)", "", s)
    s = re.sub(r"\n\s*(?:\*\*)?(?:sources|what i checked|references)[^\n]*:[\s\S]*$", "", s, count=1, flags=re.I)
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
    s = re.sub(r"\*\*|__|^#+\s*", "", s, flags=re.M)
    s = re.sub(r"\*([^*\n]+)\*", r"\1", s)
    s = re.sub(r"^\s*[-*]\s+", "", s, flags=re.M)
    return re.sub(r"\n{3,}", "\n\n", s).strip()


def _prompt(ask, clusters, message):
    if message:
        return f"The user says: {message}"
    types = "\n".join(f"- {t['id']}: {t['name']} ({t['length']} s usually): {t['about']}" for t in list_video_types())
    want = "\n".join([f"Type of video: {ask['type'] or 'any (choose the best type for each idea)'}", f"Who it's for: {ask['audience'] or 'not said'}",
                      f"Direction: {ask['direction'] or 'none: surprise them'}", f"Where it will go: {', '.join(ask['platforms']) or 'not said'}",
                      f"Their country: {ask['region']}", f"Today: {now_iso()[:10]}"])
    return (f"What they're after:\n{want}\n\nThe types of video:\n{types}\n\nWhat's doing well right now ({len(clusters)} clusters, best first):\n"
            + (trends.clusters_for_prompt(clusters) if clusters else "(no source answered: rely on your own searches)") + "\n\nSuggest the ideas.")


def append_ideas(old, add):
    """Add new ideas after the old: ids made unique, nothing past MAX_IDEAS."""
    ids, titles = {c["id"] for c in old}, {c["title"].lower() for c in old}
    fresh = []
    for c in add:
        if c["title"].lower() in titles:
            continue
        iid = c["id"]
        while iid in ids:
            iid += "-2"
        ids.add(iid)
        fresh.append({**c, "id": iid})
    return [*old, *fresh][:MAX_IDEAS]


def _top(clusters):
    names = {s["id"]: s["name"] for s in trends.SOURCES}
    return [{"title": c["signals"][0]["title"], "source": names.get(c["signals"][0]["source"], c["signals"][0]["source"]), "label": c["signals"][0]["label"],
             "url": c["signals"][0]["url"], "also": len(c["sources"]) - 1} for c in clusters[:15]]


def _think(r, clusters, message, add=False):
    job = _running.get(r["id"])
    if not job or job["stopped"]:
        r["phase"] = "stopped"
        _save(r)
        _running.pop(r["id"], None)
        return
    r["phase"], r["steps"], r["error"] = "thinking", [], None
    _save(r)
    types = list_video_types()

    def on_event(ev):
        with _lock:
            if ev["type"] == "step":
                r["steps"] = [*r["steps"], ev["say"]][-30:]
                if r["log"]:
                    r["log"][-1]["steps"] = [*(r["log"][-1].get("steps") or []), ev["say"]][-80:]
            elif ev["type"] == "done":
                _running.pop(r["id"], None)
                u = ev.get("usage")
                if u:
                    r["spent"]["input"] += u["input"] + u["cacheRead"] + u["cacheWrite"]
                    r["spent"]["output"] += u["output"]
                    r["spent"]["turns"] += u["turns"]
                r["spent"]["usd"] += ev.get("cost") or 0
                r["spent"]["ms"] += ev["ms"]
                if r["log"]:
                    r["log"][-1]["ms"] = ev["ms"]
                ideas = ideas_from(ev["text"], types)
                r["say"] = plain_say(ev["text"])[:1200]
                if ideas:
                    r["ideas"] = append_ideas(r["ideas"], ideas) if add else ideas
                    r["phase"] = "done"
                else:
                    r["phase"] = "done" if r["ideas"] else "error"
                    if not r["ideas"]:
                        r["error"] = "Loranze Agent answered without ideas. Try again."
            elif ev["type"] == "error":
                _running.pop(r["id"], None)
                r["phase"] = "stopped" if ev.get("stopped") else "error"
                r["error"] = None if ev.get("stopped") else ev.get("message")
            else:
                return
        _save(r)
    job["turn"] = agent.run_turn(_run_dir(r["id"]), _prompt(r["ask"], clusters, message), on_event, mode="ideas", video_type=r["ask"]["type"])


def start_ideas(b):
    """Start a run: the sources first (each one's progress shown), then Loranze Agent. Answers at once with the run."""
    ask = clean_ask(b.get("ask"))
    rid = f"i{now_iso()[:10].replace('-', '')}-{secrets.token_hex(3)}"
    tname = next((t["name"] for t in list_video_types() if t["id"] == ask["type"]), None)
    r = {"id": rid, "created": now_iso(), "ask": ask, "phase": "sources", "sources": [{**s, "state": "waiting"} for s in trends.SOURCES],
         "clusters": 0, "steps": [], "ideas": [], "say": "", "log": [{"you": ask_line(ask, tname), "at": now_iso()}],
         "spent": {"usd": 0, "ms": 0, "input": 0, "output": 0, "turns": 0}}
    _running[rid] = {"run": r, "turn": None, "stopped": False}
    _save(r)

    def work():
        try:
            def status(s):
                r["sources"] = s
                if r["phase"] == "sources":
                    _save(r)
            got = trends.gather_trends(ask, status)
            clusters = got["clusters"]
            r["sources"], r["clusters"], r["top"] = got["sources"], len(clusters), _top(clusters)
            write_json(os.path.join(_run_dir(rid), "trends.json"), clusters)
            _think(r, clusters, None)
        except Exception as x:
            _running.pop(rid, None)
            r["phase"], r["error"] = "error", str(x)
            _save(r)
    threading.Thread(target=work, name="loranze-ideas", daemon=True).start()
    return r


def more_ideas(rid, b):
    """Ask again on a run. `add`: n more ideas, new ones only, added after the ones shown."""
    r = read_json(os.path.join(_run_dir(rid), "run.json"))
    if not r:
        raise ValueError("no such ideas run")
    if rid in _running:
        raise ValueError("Loranze Agent is still working on these ideas.")
    k = number(b.get("add", None) if "add" in b else None)
    add = max(0, min(10, rnd(k if truthy(k) else 0)))
    if add and len(r["ideas"]) >= MAX_IDEAS:
        raise ValueError(f"That's {MAX_IDEAS} ideas already: start a new search for others.")
    message = ((f"Suggest {add} MORE ideas, new ones: different from every idea so far (other trends, other angles, other types where it fits). "
                f"In the loranze-ideas block send ONLY the {add} new ideas; Loranze adds them after the others.") if add
               else ("" if b.get("message") is None else string(b["message"])).strip()[:2000])
    if not message:
        raise ValueError("Say what you'd like instead.")
    r["log"] = [*(r.get("log") or []), {"you": f"{add} more ideas, please" if add else message, "at": now_iso()}]
    _running[rid] = {"run": r, "turn": None, "stopped": False}
    _think(r, read_json(os.path.join(_run_dir(rid), "trends.json"), []) or [], message, add > 0)
    return r


def stop_ideas(rid):
    job = _running.get(rid)
    if not job:
        return {"ok": True}
    job["stopped"] = True
    if job["turn"]:
        job["turn"].stop()
    else:   # still asking the sources: show it stopped now; the AI won't start
        job["run"]["phase"] = "stopped"
        _save(job["run"])
    return {"ok": True}


def latest_ideas():
    """The newest run (to show again when the panel opens), or None. One left running by a stopped Loranze: stopped."""
    d = ideas_dir()
    if not os.path.isdir(d):
        return None
    runs = [x for x in os.listdir(d) if re.match(r"^i\d{8}-", x)]
    runs.sort(key=lambda x: string((read_json(os.path.join(d, x, "run.json")) or {}).get("created", "undefined")), reverse=True)
    r = read_json(os.path.join(d, runs[0], "run.json")) if runs else None
    if r and r.get("phase") in ("sources", "thinking") and r["id"] not in _running:
        r["phase"] = "stopped"
        write_json(os.path.join(_run_dir(r["id"]), "run.json"), r)
    if r and not r.get("top"):   # runs from before the research log kept its top trends: from the trends it was given
        r["top"] = _top(read_json(os.path.join(_run_dir(r["id"]), "trends.json"), []) or [])
    if r:
        r["say"] = plain_say(r.get("say") or "")
        r["log"] = [{**t, "ai": plain_say(t["ai"])} if t.get("ai") else t for t in (r.get("log") or [])]
    job = _running.get((r or {}).get("id", ""))
    return job["run"] if job else r
