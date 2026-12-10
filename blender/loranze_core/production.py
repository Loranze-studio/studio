# SPDX-License-Identifier: GPL-3.0-or-later
"""production/: what is being made for a project, kept in the project folder, so it is true after a restart and the
same for every panel. Nothing here drives the work: it listens to what happens (the event hub) and writes it down.
  production/state.json    what's running now (with progress), the last finished work, and the totals: the AI's
                           tokens, turns, time and money (all, per stage, per model), the voice's characters, renders
  production/events.jsonl  one line per thing that happened, oldest first
Observability must never break production: every write here swallows its own errors."""
import json
import os
import threading
from datetime import datetime

from .projects import js_round, list_projects, now_iso, project_path, read_json, read_project, write_json

RECENT, EVENTS = 30, 80
_lock = threading.RLock()   # events arrive on the hub's threads: one change at a time


def _dir(p):
    return os.path.join(project_path(p), "production")


def _state_file(p):
    return os.path.join(_dir(p), "state.json")


def _events_file(p):
    return os.path.join(_dir(p), "events.jsonl")


def _no_spend():
    return {"ai_usd": 0, "ai": {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "webSearches": 0, "turns": 0,
                                "apiMs": 0, "usd": 0, "aiTurns": 0, "ms": 0},
            "byStage": {}, "byModel": {}, "tools": {}, "voice": {"characters": 0, "lines": 0}, "render": {"runs": 0, "shots": 0, "ms": 0}}


def r4(n):
    v = js_round(n * 10000) / 10000
    return int(v) if v == int(v) else v


def _ms(iso):
    try:
        return datetime.fromisoformat(iso.replace("Z", "+00:00")).timestamp() * 1000
    except Exception:
        return None


def read_state(p):
    s = read_json(_state_file(p), {}) or {}
    sp = {**_no_spend(), **(s.get("spent") or {})}
    for k in ("ai", "voice", "render"):
        sp[k] = {**_no_spend()[k], **((s.get("spent") or {}).get(k) or {})}
    return {"updated": now_iso(), **s, "running": s.get("running") or [],
            "recent": s.get("recent") or [], "spent": sp}


def _add_usage(sp, stage, u, ms):
    a = sp["ai"]
    for k in ("input", "output", "cacheRead", "cacheWrite", "webSearches", "turns", "apiMs"):
        a[k] += u.get(k, 0)
    a["usd"] = r4(a["usd"] + u.get("usd", 0))
    a["aiTurns"] += 1
    a["ms"] += ms
    st = sp["byStage"].setdefault(stage, {"usd": 0, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0, "aiTurns": 0, "ms": 0})
    st["usd"] = r4(st["usd"] + u.get("usd", 0))
    for k in ("input", "output", "cacheRead", "cacheWrite"):
        st[k] += u.get(k, 0)
    st["aiTurns"] += 1
    st["ms"] += ms
    for name, m in (u.get("models") or {}).items():
        x = sp["byModel"].setdefault(name, {"usd": 0, "input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0})
        x["usd"] = r4(x["usd"] + m.get("usd", 0))
        for k in ("input", "output", "cacheRead", "cacheWrite"):
            x[k] += m.get(k, 0)
    for t, n in (u.get("tools") or {}).items():
        sp["tools"][t] = sp["tools"].get(t, 0) + n


_touched = {"v": False}


def _save(p, s):
    _touched["v"] = True
    try:
        s["updated"] = now_iso()
        write_json(_state_file(p), s)
    except Exception:
        pass


def _log(p, e):
    _touched["v"] = True
    try:
        os.makedirs(_dir(p), exist_ok=True)
        with open(_events_file(p), "a", encoding="utf-8") as f:
            f.write(json.dumps({"t": now_iso(), **e}, ensure_ascii=False, separators=(",", ":")) + "\n")
    except Exception:
        pass


def read_events(p, n=EVENTS):
    """The last `n` events (read from the end of the file: it only grows)."""
    f = _events_file(p)
    if not os.path.exists(f):
        return []
    size = os.path.getsize(f)
    want = min(size, 256 * 1024)
    with open(f, "rb") as fh:
        fh.seek(size - want)
        lines = [l for l in fh.read(want).decode("utf-8", "replace").split("\n") if l]
    if want < size:
        lines.pop(0)
    out = []
    for l in lines[-n:]:
        try:
            out.append(json.loads(l))
        except ValueError:
            pass
    return out


def read_activity(p, before=0, limit=200, stage=None, kind=None, q=None):
    """The whole log, newest first, a page at a time."""
    f = _events_file(p)
    if not os.path.exists(f):
        return {"events": [], "total": 0, "more": False}
    words = (q or "").strip().lower()
    out = []
    with open(f, encoding="utf-8", errors="replace") as fh:
        for l in fh.read().split("\n"):
            if not l:
                continue
            try:
                e = json.loads(l)
            except ValueError:
                continue
            if stage and e.get("stage") != stage:
                continue
            if kind and e.get("kind") != kind:
                continue
            if words and words not in f"{e.get('text')} {e.get('tool') or ''} {e.get('error') or ''}".lower():
                continue
            out.append(e)
    out.reverse()
    n, frm = max(1, min(1000, limit)), max(0, before)
    return {"events": out[frm:frm + n], "total": len(out), "more": frm + n < len(out)}


# ---------- work: begun, moved on, ended ----------

def _begin(p, w):
    s = read_state(p)
    was = next((x for x in s["running"] if x["id"] == w["id"]), None)
    if was:
        was.update({k: v for k, v in w.items()})
        _save(p, s)
        return
    s["running"].append({**w, "status": "running", "started": now_iso()})
    _save(p, s)
    _log(p, {"kind": "start", "stage": w["stage"], "work": w["id"], "text": w["label"] + (f": {w['note']}" if w.get("note") else "")})


def _update(p, wid, change, step=None, tool=None):
    s = read_state(p)
    w = next((x for x in s["running"] if x["id"] == wid), None)
    if not w:
        return
    w.update({k: v for k, v in change.items() if v is not None or k in w})
    if step:
        w["steps"] = (w.get("steps") or 0) + 1
    _save(p, s)
    if step:
        _log(p, {"kind": "step", "stage": w["stage"], "work": wid, "text": step, **({"tool": tool} if tool else {})})


def _end(p, wid, status, extra=None):
    """Work ended. Returns it (with how long it ran), or None if it wasn't running."""
    extra = extra or {}
    s = read_state(p)
    i = next((n for n, x in enumerate(s["running"]) if x["id"] == wid), -1)
    if i < 0:
        return None
    w = s["running"].pop(i)
    ended = now_iso()
    a, b = _ms(ended), _ms(w.get("started") or "")
    ms = max(0, int(a - b)) if a is not None and b is not None else 0
    for k, v in extra.items():
        if v is not None:
            w[k] = v
    w.update({"status": status, "ended": ended, "ms": ms})
    usage = extra.get("usage")
    cost = (usage or {}).get("usd") or extra.get("cost") or 0
    if cost:
        s["spent"]["ai_usd"] = r4(s["spent"]["ai_usd"] + cost)
    if usage:
        _add_usage(s["spent"], w["stage"], {**usage, "usd": cost}, ms)
    if w.get("kind") == "voice" and w.get("progress"):
        s["spent"]["voice"]["lines"] += w["progress"].get("done", 0)
    if w.get("kind") == "render":
        s["spent"]["render"]["runs"] += 1 if status == "done" else 0
        s["spent"]["render"]["ms"] += ms
        s["spent"]["render"]["shots"] += (w.get("progress") or {}).get("done", 0)
    s["recent"] = [w, *s["recent"]][:RECENT]
    _save(p, s)
    how = {"done": "finished", "failed": "failed", "stopped": "was stopped", "interrupted": "was interrupted"}[status]
    e = {"kind": "end", "stage": w["stage"], "work": wid, "text": f"{w['label']} {how}{': ' + extra['error'] if extra.get('error') else ''}",
         "status": status, "ms": ms}
    if usage:
        e["usage"] = {**usage, "usd": cost}
    if extra.get("error"):
        e["error"] = extra["error"]
    _log(p, e)
    return w


def _add_voice_chars(p, n):
    if not n:
        return
    s = read_state(p)
    s["spent"]["voice"]["characters"] += n
    _save(p, s)


def _is_running(p, wid):
    return any(x["id"] == wid for x in read_state(p)["running"])


def recover():
    """Loranze stopped while some work ran (a crash, a quit): nothing will finish it, so say so. Once, at start."""
    for proj in list_projects():
        try:
            s = read_state(proj["id"])
            for w in list(s["running"]):
                _end(proj["id"], w["id"], "interrupted", {"note": "Loranze stopped while this was running."})
        except Exception:
            pass


# ---------- what the stages tell the studio, written down ----------

def _where(shot):
    if shot.startswith("set--"):
        return "world", f"the set {shot[5:]}"
    if shot.startswith("scene--"):
        return "animate", f"scene {shot[7:]}"
    if "--" in shot:
        return "characters", shot.split("--")[1]
    return "animate", f"shot {shot}"


def _short(s, n=140):
    s = str(s or "")
    return s[:n - 1] + "…" if len(s) > n else s


def record(ev):
    p = ev.get("project")
    if not p:
        return
    t, ph = ev.get("type"), ev.get("phase")
    if t == "ai":
        if "shot" not in ev:
            return
        stage, what = _where(ev["shot"])
        wid = f"shot-ai:{ev['shot']}"
        if ph == "start":
            _begin(p, {"id": wid, "kind": "shot-ai", "stage": stage, "label": f"Loranze Agent on {what}", "note": _short(ev.get("message"))})
        elif ph == "step":
            _update(p, wid, {"note": ev.get("say")}, ev.get("say"), ev.get("tool"))
        elif ph == "done":
            _end(p, wid, "done", {"cost": ev.get("cost"), "usage": ev.get("usage"),
                                  "note": "undone: it changed things outside the selection" if ev.get("reverted") else f"{len(ev.get('changed') or [])} things changed"})
        elif ph == "error":
            _end(p, wid, "stopped" if ev.get("stopped") else "failed", {"error": None if ev.get("stopped") else ev.get("message")})
    elif t in ("story-ai", "cast-ai"):
        stage = "story" if t == "story-ai" else "characters"
        label = "Loranze Agent on the story" if t == "story-ai" else "Loranze Agent on the characters"
        if ph == "start":
            _begin(p, {"id": t, "kind": t, "stage": stage, "label": label, "note": _short(ev.get("message"))})
        elif ph == "step":
            _update(p, t, {"note": ev.get("say")}, ev.get("say"))
        elif ph == "done":
            _end(p, t, "done", {"cost": ev.get("cost"), "usage": ev.get("usage"), "error": ev.get("problem")})
        elif ph == "error":
            _end(p, t, "stopped" if ev.get("stopped") else "failed", {"error": None if ev.get("stopped") else ev.get("message")})
    elif t in ("cast", "sets"):
        if not ev.get("as") or not ph:
            return
        character = t == "cast"
        wid = f"{'build-character' if character else 'build-set'}:{ev['as']}"
        if ph == "building":
            _begin(p, {"id": wid, "kind": "build-character" if character else "build-set", "stage": "characters" if character else "world",
                       "label": f"Building {'' if character else 'the set '}{ev['as']}"})
        elif ph == "built":
            _end(p, wid, "done")
        elif ph == "error":
            _end(p, wid, "failed", {"error": ev.get("message")})
    elif t == "animate":
        q = (ev.get("animate") or {}).get("queue")
        shot = ev.get("shot")
        if ph == "making" and shot:
            _begin(p, {"id": f"make-shot:{shot}", "kind": "make-shot", "stage": "animate", "label": f"Assembling shot {shot}"})
        elif ph == "made" and shot:
            _end(p, f"make-shot:{shot}", "done")
        elif ph == "queue" and q:
            note = "stopping after this shot" if q.get("stopping") else f"shot {q['current']}" if q.get("current") else None
            w = {"id": "animate-all", "kind": "animate-all", "stage": "animate", "label": "Animating every shot",
                 "progress": {"done": q.get("done"), "total": q.get("total")}}
            if note:
                w["note"] = note
            _begin(p, w)
        elif ph == "queue-done":
            _end(p, "animate-all", "done")
        elif ph == "error":
            if shot and _is_running(p, f"make-shot:{shot}"):
                _end(p, f"make-shot:{shot}", "failed", {"error": ev.get("message")})
            elif not q:
                _end(p, "animate-all", "failed", {"error": ev.get("message")})
    elif t == "render":
        r = ev.get("render") or {}
        shots = r.get("shots") or []
        done = sum(1 for s in shots if s.get("status") in ("done", "reused"))
        if r.get("running"):
            what = f"scene \u201c{r.get('sceneTitle') or r['scene']}\u201d" if r.get("scene") else "the video"
            w = {"id": "render", "kind": "render", "stage": "studio", "label": f"Rendering {what} ({r.get('engine')}, {r.get('quality')})",
                 "progress": {"done": done, "total": len(shots)}}
            if r.get("current"):
                w["note"] = f"shot {r['current']}"
            _begin(p, w)
        elif _is_running(p, "render"):
            _end(p, "render", "stopped" if r.get("stopped") else "failed" if r.get("error") else "done",
                 {"error": None if r.get("stopped") else r.get("error"), "progress": {"done": done, "total": len(shots)}})
    elif t == "voice-record":
        prog = {"done": ev.get("done") or 0, "total": ev.get("total")}
        if ph == "start":
            _begin(p, {"id": "voice", "kind": "voice", "stage": "story", "label": "Recording the voice", "progress": {"done": 0, "total": ev.get("total")}})
        elif ph == "line":
            _update(p, "voice", {"progress": prog, "note": f"line {ev['line']}" if ev.get("line") else None})
        elif ph == "done":
            _end(p, "voice", "stopped" if ev.get("stopped") else "done", {"progress": prog})
            _add_voice_chars(p, ev.get("characters") or 0)
        elif ph == "error":
            _end(p, "voice", "failed", {"error": ev.get("message"), "progress": prog})
            _add_voice_chars(p, ev.get("characters") or 0)
    elif t == "stage":
        if ev.get("stage"):
            _log(p, {"kind": "stage", "stage": ev["stage"], "text": f"Moved to {ev['stage']}"})
    elif t == "story":
        by = {"ai": "by Loranze Agent", "voice": "shot lengths timed to the voice"}.get(ev.get("by"), "by you")
        _log(p, {"kind": "story", "stage": "story", "text": "The story was put back one step" if ev.get("by") == "undo" else f"The story was changed ({by})"})


def on_event(ev):
    """The hub's listener: write it down; then, once, tell the panels the production changed."""
    if ev.get("type") == "production":
        return
    with _lock:
        _touched["v"] = False
        try:
            record(ev)
        except Exception:
            pass
        touched = _touched["v"]
    if touched and ev.get("project"):
        from .server import emit
        threading.Thread(target=emit, args=({"type": "production", "project": ev["project"]},), daemon=True).start()


def _mtime(f):
    try:
        return os.path.getmtime(f)
    except OSError:
        return 0


def dashboard():
    """Every project, for the home page: its stages, what runs in it, a picture, when it last changed. Newest first."""
    from .projects import read_project
    from .story import stage_status
    out = []
    for summ in list_projects():
        try:
            pid = summ["id"]
            p, s = read_project(pid), read_state(pid)
            # its picture: the preview of the shot worked on last
            withp = [(x, _mtime(os.path.join(project_path(pid), "shots", x["id"], "previews", "frame.png"))) for x in p["shots"] if x.get("hasPreview")]
            pic = max(withp, key=lambda xt: xt[1])[0] if withp else None   # the first of equals, as a stable sort would
            shots = sum(len(sc.get("shots") or []) for sc in ((p.get("storyboard") or {}).get("scenes") or [])) or len(p["shots"])
            out.append({
                "id": pid, "title": p.get("title"), "style": p.get("style"), "frame": p.get("frame"), "stage": p["stage"], "stages": stage_status(pid), "shots": shots,
                "running": [{"label": w.get("label"), "stage": w.get("stage")} for w in s["running"]],
                "last": {"label": s["recent"][0].get("label"), "status": s["recent"][0].get("status")} if s["recent"] else None,
                "poster": f"/files/{pid}/{pic['id']}/previews/frame.png" if pic else None,
                "updated": s["updated"] if s["running"] or s["recent"] else p.get("created"),
                "spent": s["spent"]["ai_usd"],
            })
        except Exception:
            pass   # a broken project: not listed
    out.sort(key=lambda d: str(d["updated"]), reverse=True)
    return out


def read_production(p):
    from . import shots
    from .story import stage_status
    return {**read_state(p), "stage": read_project(p)["stage"], "stages": stage_status(p), "events": read_events(p),
            "blender": {"open": shots.current_view(), "held": shots.held_by()}}
