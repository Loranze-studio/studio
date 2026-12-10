# SPDX-License-Identifier: GPL-3.0-or-later
"""The Story stage (docs/PIPELINE.md), a wizard: first the topic (Loranze Agent researches what's doing well and puts
scored topic cards on the board; picking one names the video), then the story: brief, hook, script and storyboard,
made in a conversation with Loranze Agent and edited by hand on the board. The AI answers in words plus a
`loranze-story` block, which Loranze checks and writes. Every change is snapshotted first, so the Story has its own
undo. And the stage bar's ticks: what each stage still needs."""
import hashlib
import json
import os
import re
import shutil
import threading

from . import agent
from .js import MISSING, clean_num, finite, num_str, number, rnd, string, truthy
from .library import read_item
from .projects import STAGES, ai_title, now_iso, project_path, read_json, read_project, slug, write_json, write_stage, write_title
from .server import emit

KEEP = 30           # story undo steps kept
CHAT_KEEP = 200
STORY_STEPS = ("topic", "story", "voice")
EMPTY_BRIEF = {"topic": "", "audience": "", "catch": "", "seconds": None, "notes": "", "hooks": [], "hook": "", "topics": []}
_running = {}       # project -> {"run": agent.Turn | None}
_lock = threading.RLock()


def _story_dir(p):
    return os.path.join(project_path(p), "story")


def _history_dir(p):
    return os.path.join(_story_dir(p), ".history")


def _is_step(s):
    return isinstance(s, str) and s in STORY_STEPS


# ---------- reading and writing ----------

def read_story(p):
    d = _story_dir(p)
    saved = read_json(os.path.join(d, "brief.json"), {}) or {}
    # a story from before the wizard: past the topic step if it has a topic
    step = saved["step"] if _is_step(saved.get("step")) else "story" if saved.get("topic") else "topic"
    brief = {**EMPTY_BRIEF, **saved}
    brief["step"] = step
    sb = {"cast": [], "sets": [], "scenes": [], "lines": [], **(read_json(os.path.join(d, "storyboard.json"), {}) or {})}
    return {"brief": brief, "storyboard": sb, "undo": len(_history(p))}


def _history(p):
    d = _history_dir(p)
    if not os.path.isdir(d):
        return []
    return sorted(int(n) for n in os.listdir(d) if re.match(r"^\d+$", n))


def _snapshot(p):
    allv = _history(p)
    n = (allv[-1] if allv else 0) + 1
    to = os.path.join(_history_dir(p), str(n))
    os.makedirs(to, exist_ok=True)
    for f in ("brief.json", "storyboard.json"):
        src = os.path.join(_story_dir(p), f)
        if os.path.exists(src):
            shutil.copyfile(src, os.path.join(to, f))
    for old in allv[:max(0, len(allv) + 1 - KEEP)]:
        shutil.rmtree(os.path.join(_history_dir(p), str(old)), ignore_errors=True)


def _write_readable(p, brief, sb):
    """The readable copies, for people and for git: story/brief.md and story/script.md."""
    d = _story_dir(p)
    b = [f"# {read_project(p)['title']}", "",
         f"- **Topic:** {brief.get('topic') or '…'}", f"- **For:** {brief.get('audience') or '…'}", f"- **The catch:** {brief.get('catch') or '…'}",
         f"- **Length:** {num_str(brief['seconds']) + ' s' if brief.get('seconds') else '…'}",
         *([f"- **Requirements:** {brief['notes']}"] if brief.get("notes") else []), "", "## The hook", "", brief.get("hook") or "(not picked yet)", ""]
    if brief.get("hooks"):
        b += ["## Hook options", "", *[f"- {h}" for h in brief["hooks"]], ""]
    if brief.get("topics"):
        b += ["## Topic ideas", ""]
        for t in brief["topics"]:
            sc = t.get("scores") or {}
            b.append(f"- {'★ ' if t.get('starred') else ''}**{t.get('title')}** (hook {num_str(sc.get('hook'))}, style {num_str(sc.get('style'))}, demand {num_str(sc.get('demand'))}): {t.get('angle')}")
            if t.get("why"):
                b.append(f"  {t['why']}")
            for u in t.get("sources") or []:
                b.append(f"  - {u}")
        b.append("")
    with open(os.path.join(d, "brief.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(b))
    lines = {l["id"]: l for l in sb.get("lines") or []}
    names = {c["id"]: c["name"] for c in sb.get("cast") or []}
    s = ["# Script", ""]
    for sc in sb.get("scenes") or []:
        s += [f"## {sc.get('title') or sc.get('id')}{' (set: ' + sc['set'] + ')' if sc.get('set') else ''}", ""]
        for sh in sc.get("shots") or []:
            s += [f"**{sh['id']}** · {num_str(sh.get('seconds'))} s · {sh.get('what')}{' _(' + sh['camera'] + ')_' if sh.get('camera') else ''}", ""]
            drawn = sketch_words(sh.get("sketch"), names, sh.get("sketchStale"))
            if drawn:
                s.append(f"- Storyboard: {drawn}")
            if sh.get("sound"):
                s.append(f"- Sound: {sh['sound']}")
            if drawn or sh.get("sound"):
                s.append("")
            for lid in sh.get("lines") or []:
                if lid in lines:
                    s += [f"> **{lines[lid]['who']}:** {lines[lid]['text']}", ""]
    with open(os.path.join(d, "script.md"), "w", encoding="utf-8") as f:
        f.write("\n".join(s))


def write_story(p, update, by="user"):
    """Change the story: `update` holds any of {brief (merged field by field), hooks, hook, storyboard (replaced),
    topics (replaced; a card keeps its star), star: {id, on}, step}. Checked, snapshotted, written, every panel told."""
    with _lock:
        now = read_story(p)
        clean = clean_story(update, cast=now["storyboard"]["cast"])
        # the AI names the video (a short title for the board), unless the user has chosen its title
        if by == "ai" and isinstance(update, dict) and isinstance(update.get("title"), str):
            ai_title(p, update["title"])
        brief = {**now["brief"], **clean.get("brief", {})}
        if "hooks" in clean:
            # hooks with their own version of the story stay (they're storyboards of their own); new ones are added
            kept = [] if by != "ai" else [h for h in now["brief"]["hooks"] if h not in clean["hooks"] and (h == now["brief"]["hook"] or os.path.exists(_hook_file(p, h)))]
            brief["hooks"] = [*kept, *clean["hooks"]][-10:]
        if "hook" in clean:
            brief["hook"] = clean["hook"]
        if brief["hook"] and brief["hook"] not in brief["hooks"]:
            brief["hooks"] = [*brief["hooks"], brief["hook"]][-10:]
        if "topics" in clean:
            starred = {t["id"] for t in now["brief"]["topics"] if t.get("starred")}
            brief["topics"] = [{**t, "starred": t["starred"] if t.get("starred") is not None else t["id"] in starred} for t in clean["topics"]]
        star = clean.get("star")
        if star:
            brief["topics"] = [{**t, "starred": star["on"]} if t["id"] == star["id"] else t for t in brief["topics"]]
        if clean.get("step"):
            brief["step"] = clean["step"]
        # the cast and the sets stay unless the update has its own lists; one named in a shot but not listed is added
        if "storyboard" in clean:
            c = clean["storyboard"]
            storyboard = {**c, "cast": c["cast"] if c["cast"] is not None else now["storyboard"]["cast"],
                          "sets": c["sets"] if c["sets"] is not None else now["storyboard"]["sets"]}
        else:
            storyboard = now["storyboard"]

        def listed(lst, ids):
            have = {x["id"] for x in lst}
            return [*lst, *_clean_list([x for x in ids if x and x not in have], 12)]
        shots_all = [sh for sc in storyboard["scenes"] for sh in sc["shots"]]
        storyboard["cast"] = listed(storyboard.get("cast") or [], list(dict.fromkeys(c for sh in shots_all for c in sh.get("cast") or [])))
        storyboard["sets"] = listed(storyboard.get("sets") or [], list(dict.fromkeys(
            x for sc in storyboard["scenes"] for x in [sc.get("set"), *[sh.get("set") for sh in sc["shots"]]] if x)))
        for sc in storyboard["scenes"]:
            for sh in sc["shots"]:
                if "set" in sh and (sh["set"] is None or sh["set"] == sc.get("set")):
                    del sh["set"]
        # the shot's words win: a sketch whose shot was changed by hand is out of date until Loranze Agent draws it again
        if "storyboard" in clean:
            before = {sh["id"]: sh for sc in now["storyboard"]["scenes"] for sh in sc["shots"]}
            for sh in [sh for sc in storyboard["scenes"] for sh in sc["shots"]]:
                if not sh.get("sketch") or by == "ai":
                    sh.pop("sketchStale", None)
                    continue
                old = before.get(sh["id"])
                if by == "user" and old and (old.get("what") != sh.get("what") or old.get("camera") != sh.get("camera")):
                    sh["sketchStale"] = True
        _snapshot(p)
        write_json(os.path.join(_story_dir(p), "brief.json"), brief)
        write_json(os.path.join(_story_dir(p), "storyboard.json"), storyboard)
        # the active hook's version is always the story as it is: every change lands on that hook
        if brief["hook"].strip() and (storyboard["scenes"] or storyboard["lines"]):
            os.makedirs(_hooks_dir(p), exist_ok=True)
            write_json(_hook_file(p, brief["hook"]), {"hook": brief["hook"], "at": now_iso(), "storyboard": storyboard})
        _write_readable(p, brief, storyboard)
        out = read_story(p)
    emit({"type": "story", "project": p, "by": by, "story": out, "stages": stage_status(p), "title": read_project(p)["title"]})
    return out


def choose_topic(p, topic_id):
    """The user picked a topic card: it becomes the video's topic (and its catch and audience where still empty), the
    video is named after it, and the wizard moves on to the story."""
    brief = read_story(p)["brief"]
    t = next((x for x in brief["topics"] if x["id"] == topic_id), None)
    if not t:
        raise ValueError("That topic isn't on the board any more.")
    write_title(p, t["title"], by_user=False)
    return write_story(p, {"brief": {"topic": t["title"], "catch": brief["catch"] or t.get("angle"), "audience": brief["audience"] or t.get("audience")},
                           "step": "story"})


DRAFT = ("Draft the whole story now, in this one answer, without asking anything first: three hooks (set `hook` "
         "to the strongest), the script, and every scene and shot. Build it on the brief's topic, catch and audience, follow "
         "its requirements (notes) and length if set (else the type's usual length), and the video type's rules: who speaks, the "
         "pace, the word budget. Then say in a sentence what you made "
         "and what I might want to change.")
KICKOFF = ("This project arrived with its topic. First get to know it: a few quick web searches to understand "
           "what it is, the real facts (the why and the how), why people are looking at it right now, and who is. Put what "
           "you found in the brief's `research` as plain text under these headings: What it is, Why now, Who's watching, The "
           "facts (each with its source link), The angle. Set the brief's `catch` and `audience` from it. Then, in this same "
           "answer: " + DRAFT[0].lower() + DRAFT[1:])


def use_topic(p, topic_id):
    """Pick a topic and have Loranze Agent draft the whole story from it straight away (the one-click script)."""
    out = choose_topic(p, topic_id)
    try:
        story_ai_start(p, {"message": DRAFT}, say="Draft the story from this topic")
    except Exception:
        pass   # already busy: the user can ask again
    return out


def kickoff_story(p):
    """The first turn of a project that came with its topic: Loranze Agent researches it and drafts the story. Only once."""
    s = read_story(p)
    brief, sb = s["brief"], s["storyboard"]
    if not brief["topic"] or sb["scenes"] or sb["lines"] or p in _running or read_story_chat(p):
        return {"started": False}
    if brief["step"] == "topic":
        write_story(p, {"step": "story"})
    story_ai_start(p, {"message": KICKOFF}, say="Get to know the topic, then draft the story")
    return {"started": True}


# ---------- hooks: each one keeps its own version of the story ----------

def _hooks_dir(p):
    return os.path.join(_story_dir(p), "hooks")


def _hook_file(p, h):
    return os.path.join(_hooks_dir(p), hashlib.sha1(h.strip().encode()).hexdigest()[:12] + ".json")


def _rework(hook):
    return (f"The hook is now: “{hook}”. Rework the opening so it matches: shot 1 (what we see, the camera, its sketch, "
            "its sound) and its line, and the next shot or two only as much as needed so it flows on. Keep everything else as it is, "
            "and keep the length. Don't change the hook or the list of hooks.")


def choose_hook(p, b):
    """Hooks are versions of the story, each with its own opening. `hook` alone: make it the active one; with `from`
    (the active hook): its words changed, the same version, its opening reworked to match."""
    hook = _text(b.get("hook"), 600)
    frm = b.get("from") if isinstance(b.get("from"), str) else None
    if not hook:
        raise ValueError("Which hook?")
    if p in _running:
        raise ValueError("Loranze Agent is still working on the story: wait for it, or press Stop, then change the hook.")
    now = read_story(p)
    if hook == now["brief"]["hook"]:
        return {"story": now, "restored": False, "reworking": False}
    if now["brief"]["hook"].strip() and (now["storyboard"]["scenes"] or now["storyboard"]["lines"]) and frm != now["brief"]["hook"]:
        os.makedirs(_hooks_dir(p), exist_ok=True)
        write_json(_hook_file(p, now["brief"]["hook"]), {"hook": now["brief"]["hook"], "at": now_iso(), "storyboard": now["storyboard"]})
    if frm and frm == now["brief"]["hook"]:
        try:
            os.remove(_hook_file(p, frm))
        except OSError:
            pass
        story = write_story(p, {"hook": hook, "hooks": [hook if h == frm else h for h in now["brief"]["hooks"]]}, by="hook")
    else:
        kept = read_json(_hook_file(p, hook), None)
        if kept and kept.get("storyboard"):
            return {"story": write_story(p, {"hook": hook, "storyboard": kept["storyboard"]}, by="hook"), "restored": True, "reworking": False}
        story = write_story(p, {"hook": hook}, by="hook")
    if not story["storyboard"]["scenes"]:
        return {"story": story, "restored": False, "reworking": False}
    story_ai_start(p, {"message": _rework(hook)}, say=f"{'Changed the hook' if frm else 'New hook'}: “{hook[:120]}”")
    return {"story": story, "restored": False, "reworking": True}


def hook_versions(p):
    """The hooks as versions: each one's first shot (to show it), its length, and which is active."""
    s = read_story(p)
    brief, storyboard = s["brief"], s["storyboard"]
    out = []
    for hook in brief["hooks"]:
        sb = storyboard if hook == brief["hook"] else ((read_json(_hook_file(p, hook), None) or {}).get("storyboard"))
        shots = [sh for sc in sb["scenes"] for sh in sc["shots"]] if sb else []
        out.append({"hook": hook, "active": hook == brief["hook"], "version": bool(sb), "first": shots[0] if shots else None,
                    "shots": len(shots), "seconds": rnd(sum(x.get("seconds") or 0 for x in shots))})
    return out


def draft_story(p):
    return story_ai_start(p, {"message": DRAFT}, say="Draft the whole story")


def story_undo(p):
    """Put the story back as it was before its last change."""
    with _lock:
        allv = _history(p)
        if not allv:
            return read_story(p)
        frm = os.path.join(_history_dir(p), str(allv[-1]))
        for f in ("brief.json", "storyboard.json"):
            src, dst = os.path.join(frm, f), os.path.join(_story_dir(p), f)
            if os.path.exists(src):
                shutil.copyfile(src, dst)
            elif os.path.exists(dst):
                os.remove(dst)
        shutil.rmtree(frm, ignore_errors=True)
        out = read_story(p)
        _write_readable(p, out["brief"], out["storyboard"])
    emit({"type": "story", "project": p, "by": "undo", "story": out, "stages": stage_status(p)})
    return out


# ---------- checking what the AI (or the board) sends ----------

def _text(v, mx=2000):
    return v.strip()[:mx] if isinstance(v, str) else ""


def _id(v, fallback):
    s = slug("" if v is None or v is MISSING else v)
    return fallback if s == "untitled" else s


def _get(o, k):
    return o.get(k, MISSING) if isinstance(o, dict) else MISSING


def _nn(*vals):
    """a ?? b ?? c: the first that isn't null or undefined."""
    for v in vals:
        if v is not None and v is not MISSING:
            return v
    return vals[-1]


# ---------- sketches: a few rough shapes per shot ----------

POSE_WORDS = {"stand": "standing", "walk": "walking", "run": "running", "point": "pointing", "cheer": "cheering, arms up", "sit": "sitting", "fall": "falling"}
_FILL_WORD = {"mark": "yellow", "fresh": "green", "warm": "orange", "accent": "blue"}


def sketch_words(shapes, names=None, stale=False):
    """A shot's sketch in plain words, for whoever builds the shot."""
    names = names or {}
    if not shapes or stale:
        return ""

    def at(x, y):
        return f"{'top' if y < 34 else 'middle' if y < 67 else 'bottom'} {'left' if x < 34 else 'centre' if x < 67 else 'right'}"

    def who(l):
        return names.get(l.lower(), l) if l else None

    def d(dx, dy):
        return " and ".join(x for x in ["up" if dy < -8 else "down" if dy > 8 else "", "left" if dx < -8 else "right" if dx > 8 else ""] if x) or "in place"

    def fill_word(f):
        return _FILL_WORD.get(f, "dark")
    out = []
    for k in shapes:
        t = k.get("t")
        if t == "ground":
            y = k["y"]
            w = f"the ground/horizon {'high' if y < 45 else 'across the middle' if y < 70 else 'low'} in the frame"
        elif t == "figure":
            h = k["h"]
            face = "facing left" if k.get("face") == "left" else "facing right" if k.get("face") == "right" else "facing us"
            w = (f"{who(k.get('label')) or 'a figure'} {POSE_WORDS[k.get('pose') or 'stand']} at the {at(k['x'], k['y'])}, {face}, about {rnd(h)}% of the frame's height"
                 + (" (full figure, close)" if h >= 60 else " (small: a wide view)" if h <= 25 else ""))
        elif t == "head":
            w = f"close-up of {who(k.get('label')) or 'a face'} at the {at(k['x'], k['y'])}, {k.get('mood') or 'neutral'}, the face about {rnd(k['r'] * 2)}% of the frame"
        elif t == "box":
            fl = k.get("fill")
            w = (f"{'“' + who(k['label']) + '”' if k.get('label') else 'a block'} (a {'large' if k['w'] > 50 or k['h'] > 50 else 'small'} shape"
                 f"{', ' + fill_word(fl) if fl and fl != 'none' else ''}) at the {at(k['x'] + k['w'] / 2, k['y'] + k['h'] / 2)}")
        elif t == "circle":
            fl = k.get("fill")
            w = f"{'“' + who(k['label']) + '”' if k.get('label') else 'a round thing'}{' (' + fill_word(fl) + ')' if fl and fl != 'none' else ''} at the {at(k['x'], k['y'])}"
        elif t == "arrow":
            a, b = at(k["x1"], k["y1"]), at(k["x2"], k["y2"])
            mv = d(k["x2"] - k["x1"], k["y2"] - k["y1"])
            w = f"a short movement {mv} at the {a}" if a == b else f"movement {mv} (from the {a} to the {b})"
        elif t == "line":
            a, b = at(k["x1"], k["y1"]), at(k["x2"], k["y2"])
            w = "a drawn shape" if a == b else f"a line from the {a} to the {b}"
        elif t == "text":
            w = f"words on screen: “{k['text']}” at the {at(k['x'], k['y'])}"
        elif t == "sun":
            w = f"the sun/a light at the {at(k['x'], k['y'])}"
        elif t == "cloud":
            w = f"a cloud at the {at(k['x'], k['y'])}"
        elif t == "path":
            w = "a drawn shape"
        else:
            w = None
        out.append(w)
    return "; ".join(string(x) if x is None else x for i, x in enumerate(out) if x != "a drawn shape" or out.index(x) == i)


POSES = ["stand", "walk", "run", "point", "cheer", "sit", "fall"]
FACES = ["left", "right", "front"]
MOODS = ["happy", "sad", "surprised", "neutral", "angry", "scared"]
FILLS = ["none", "accent", "mark", "warm", "fresh", "ink"]


def clean_sketch(v):
    """A shot's sketch, checked: known shapes only, numbers in reach, short words, at most 16 shapes. None if nothing."""
    if not isinstance(v, list):
        return None

    def n(x, lo=-20, hi=120):
        k = number(x)
        return clean_num(max(lo, min(hi, rnd(k * 10) / 10))) if finite(k) else None

    def label(x):
        return {"label": x.strip()[:30]} if isinstance(x, str) and x.strip() else {}

    def pick(x, frm):
        return x if isinstance(x, str) and x in frm else None

    def fill(x):
        f = pick(x, FILLS)
        return {"fill": f} if f else {}
    out = []
    for raw in v[:24]:
        r = raw if isinstance(raw, dict) else {}
        g = lambda k: r.get(k, MISSING)  # noqa: E731
        t = _nn(g("t"), g("type"))
        shape = None
        if t == "ground":
            y = n(g("y"), 0, 100)
            if y is not None:
                shape = {"t": t, "y": y}
        elif t == "figure":
            x, y, h = n(g("x")), n(g("y")), n(_nn(g("h"), g("size")), 4, 100)
            if x is not None and y is not None and h is not None:
                pose, face = pick(g("pose"), POSES), pick(g("face"), FACES)
                shape = {"t": t, "x": x, "y": y, "h": h, **label(g("label")), **({"pose": pose} if pose else {}), **({"face": face} if face else {})}
        elif t == "head":
            x, y, rr = n(g("x")), n(g("y")), n(_nn(g("r"), g("size")), 2, 60)
            if x is not None and y is not None and rr is not None:
                mood = pick(g("mood"), MOODS)
                shape = {"t": t, "x": x, "y": y, "r": rr, **label(g("label")), **({"mood": mood} if mood else {})}
        elif t == "box":
            x, y, w, h = n(g("x")), n(g("y")), n(g("w"), 1, 140), n(g("h"), 1, 140)
            if None not in (x, y, w, h):
                shape = {"t": t, "x": x, "y": y, "w": w, "h": h, **label(g("label")), **fill(g("fill"))}
        elif t == "circle":
            x, y, rr = n(g("x")), n(g("y")), n(g("r"), 1, 80)
            if None not in (x, y, rr):
                shape = {"t": t, "x": x, "y": y, "r": rr, **label(g("label")), **fill(g("fill"))}
        elif t in ("line", "arrow"):
            x1, y1, x2, y2 = n(g("x1")), n(g("y1")), n(g("x2")), n(g("y2"))
            if None not in (x1, y1, x2, y2):
                shape = {"t": t, "x1": x1, "y1": y1, "x2": x2, "y2": y2}
        elif t == "text":
            x, y = n(g("x")), n(g("y"))
            words = g("text").strip()[:40] if isinstance(g("text"), str) else ""
            if x is not None and y is not None and words:
                shape = {"t": t, "x": x, "y": y, "text": words}
        elif t == "sun":
            x, y = n(g("x")), n(g("y"))
            if x is not None and y is not None:
                shape = {"t": t, "x": x, "y": y}
        elif t == "cloud":
            x, y, w = n(g("x")), n(g("y")), n(_nn(g("w"), 18), 4, 80)
            if None not in (x, y, w):
                shape = {"t": t, "x": x, "y": y, "w": w}
        elif t == "path" and isinstance(g("d"), str) and re.fullmatch(r"[MLHVCSQTAZmlhvcsqtaz0-9.,\s-]{1,600}", g("d")):
            shape = {"t": t, "d": g("d").strip(), **fill(g("fill"))}
        if shape:
            out.append(shape)
        if len(out) >= 16:
            break
    return out or None


def clean_story(inp, cast=()):
    """Make a story update safe to write: ids are slugs, numbers are numbers, nothing unexpected."""
    if not isinstance(inp, dict):
        raise ValueError("a story update is an object")
    u, out = inp, {}
    if "brief" in u:
        if not isinstance(u["brief"], dict):
            raise ValueError("brief is an object")
        ub, b = u["brief"], {}
        for k in ("topic", "audience", "catch"):
            if k in ub:
                b[k] = _text(ub[k], 500)
        if "notes" in ub:
            b["notes"] = _text(ub["notes"], 1500)      # the user's requirements: tone, style, must-haves
        if "research" in ub:
            b["research"] = _text(ub["research"], 10000)   # found before the project: direction, facts, sources
        if "seconds" in ub:
            nn = number(ub["seconds"])
            b["seconds"] = min(600, rnd(nn)) if finite(nn) and nn > 0 else None
        out["brief"] = b
    if "hooks" in u:
        if not isinstance(u["hooks"], list):
            raise ValueError("hooks is a list")
        out["hooks"] = [h for h in (_text(x, 400) for x in u["hooks"]) if h][:6]
    if "hook" in u:
        out["hook"] = _text(u["hook"], 400)
    if "storyboard" in u:
        out["storyboard"] = _clean_storyboard(u["storyboard"], list(cast))
    if "topics" in u:
        if not isinstance(u["topics"], list):
            raise ValueError("topics is a list")
        seen, topics = set(), []
        for i, t in enumerate([t for t in u["topics"] if isinstance(t, dict) and _text(t.get("title"))][:12]):
            tid = _id(_nn(_get(t, "id"), _get(t, "title")), f"t{i + 1}")
            while tid in seen:
                tid = f"{tid}-b"
            seen.add(tid)

            def score(v):
                nn = math_nan() if v is None or v is MISSING or v == "" else number(v)
                return max(1, min(5, rnd(nn))) if finite(nn) else 3
            sc = t.get("scores") if isinstance(t.get("scores"), dict) else {}
            topic = {"id": tid, "title": _text(t.get("title"), 160), "angle": _text(t.get("angle"), 400), "audience": _text(t.get("audience"), 160),
                     "why": _text(t.get("why"), 500),
                     "scores": {"hook": score(sc.get("hook", MISSING)), "style": score(sc.get("style", MISSING)), "demand": score(sc.get("demand", MISSING))},
                     "sources": [x for x in (_text(x, 500) for x in (t.get("sources") if isinstance(t.get("sources"), list) else [])) if re.fullmatch(r"https?://\S+", x)][:5]}
            if isinstance(t.get("starred"), bool):
                topic["starred"] = t["starred"]
            topics.append(topic)
        out["topics"] = topics
    if "star" in u:
        if not isinstance(u["star"], dict):
            raise ValueError("star is {id, on}")
        out["star"] = {"id": slug(_nn(u["star"].get("id", MISSING), "")), "on": bool(u["star"].get("on"))}
    if "step" in u:
        if not _is_step(u["step"]):
            raise ValueError(f"no story step {string(u['step'])}")
        out["step"] = u["step"]
    return out


def math_nan():
    return float("nan")


def _clean_list(lst, mx):
    """A list of who or what (the cast, the sets): [{id, name, about}], from ids, names or objects."""
    seen, out = set(), []
    for x in (lst if isinstance(lst, list) else []):
        o = {"id": x} if isinstance(x, str) else x if isinstance(x, dict) else {}
        xid = _id(_nn(o.get("id", MISSING), o.get("name", MISSING)), None)
        if not xid or xid in seen:
            continue
        seen.add(xid)
        name = _text(o.get("name"), 80) or re.sub(r"^.", lambda m: m.group(0).upper(), xid.replace("-", " "))
        out.append({"id": xid, "name": name, "about": _text(_nn(o.get("about", MISSING), o.get("description", MISSING), o.get("look", MISSING)), 400)})
    return out[:mx]


def _clean_storyboard(sb, known_cast):
    """The storyboard: {cast, sets, scenes: [{id, title, set, shots}], lines}. The usual variants the AI uses are
    understood rather than dropped. `cast` / `sets` left out: None (the board keeps the ones it has)."""
    if not isinstance(sb, dict) or not isinstance(sb.get("scenes"), list):
        raise ValueError("the storyboard has a list of scenes")

    def given(v):
        return v if isinstance(v, list) else None
    cast_in = _nn(given(sb.get("cast")), given(sb.get("characters")))
    cast = _clean_list(cast_in, 12) if cast_in is not None else None
    sets_in = _nn(given(sb.get("sets")), given(sb.get("places")))
    sets = _clean_list(sets_in, 12) if sets_in is not None else None
    line_ids, line_shot, lines = set(), {}, []
    for i, l in enumerate(sb.get("lines") if isinstance(sb.get("lines"), list) else []):
        lid = _id(_get(l, "id"), f"n{i + 1}")
        while lid in line_ids:
            lid = f"{lid}-b"
        line_ids.add(lid)
        if isinstance(_get(l, "shot"), str):
            line_shot[lid] = slug(l["shot"])
        line = {"id": lid, "who": _text(_nn(_get(l, "who"), _get(l, "speaker")), 60) or "narrator", "text": _text(_get(l, "text"))}
        if line["text"]:
            lines.append(line)
    known = {l["id"] for l in lines}
    names = [{"id": c["id"], "re": re.compile(r"\b(" + "|".join(re.escape(n) for n in (c["name"], c["id"])) + r")\b", re.I)}
             for c in (cast if cast is not None else known_cast)]
    scene_ids, shot_ids, scenes = set(), set(), []
    for i, sc in enumerate(sb["scenes"]):
        sid = _id(_get(sc, "id"), f"s{i + 1}")
        while sid in scene_ids:
            sid = f"{sid}-b"
        scene_ids.add(sid)
        shots = []
        for j, sh in enumerate(_get(sc, "shots") if isinstance(_get(sc, "shots"), list) else []):
            hid = _id(_get(sh, "id"), f"{sid}-{j + 1:02d}")
            while hid in shot_ids:
                hid = f"{hid}-b"
            shot_ids.add(hid)
            secs = number(_get(sh, "seconds"))
            what = _text(_nn(_get(sh, "what"), _get(sh, "action"), _get(sh, "description")), 600)
            cast_of = _get(sh, "cast") if isinstance(_get(sh, "cast"), list) else _get(sh, "characters") if isinstance(_get(sh, "characters"), list) else None
            if cast_of is not None:
                shot_cast = [x for x in (_id(_nn(_get(c, "id"), _get(c, "name")) if isinstance(c, dict) else c, None) for c in cast_of) if x]
            else:
                shot_cast = [n["id"] for n in names if n["re"].search(what)]
            own = [x for x in (slug(_nn(x, "")) for x in (_get(sh, "lines") if isinstance(_get(sh, "lines"), list) else [])) if x in known]
            sh_id_slug = slug(_nn(_get(sh, "id"), ""))
            told = [l for l, s in line_shot.items() if (s == hid or s == sh_id_slug) and l in known]
            cam = _get(sh, "camera")
            camera = _text(cam if cam is not None and cam is not MISSING else ", ".join(string(x) for x in (_get(sh, "size"), _get(sh, "move")) if truthy(x)), 200)
            shot = {"id": hid, "seconds": clean_num(min(30, rnd(secs * 10) / 10)) if finite(secs) and secs > 0 else 3, "what": what,
                    "cast": list(dict.fromkeys(shot_cast)), "camera": camera, "lines": list(dict.fromkeys([*own, *told]))}
            st = _get(sh, "set")
            if truthy(st):   # a shot somewhere other than its scene's set
                shot["set"] = _id(_nn(st.get("id", MISSING), st.get("name", MISSING)) if isinstance(st, dict) else st, None)
            k = clean_sketch(_get(sh, "sketch"))
            if k:
                shot["sketch"] = k
                if _get(sh, "sketchStale") is True:
                    shot["sketchStale"] = True
            if _text(_get(sh, "sound"), 200):
                shot["sound"] = _text(_get(sh, "sound"), 200)
            shots.append(shot)
        scene = {"id": sid, "title": _text(_nn(_get(sc, "title"), _get(sc, "name")), 120), "shots": shots}
        sst = _get(sc, "set")
        st = _id(_nn(sst.get("id", MISSING), sst.get("name", MISSING)) if isinstance(sst, dict) else sst, None) if truthy(sst) else None
        place = _get(sc, "place")
        if not st and isinstance(place, str) and place.strip():   # a place described, not named: it becomes a set
            named = next((x for x in (sets or []) if x["id"] == slug(place) or x["name"].lower() == place.strip().lower()), None)
            st = named["id"] if named else sid
            if not named:
                sets = sets if sets is not None else []
                sets.append({"id": sid, "name": scene["title"] or sid, "about": _text(place, 400)})
        if st:
            scene["set"] = st
        scenes.append(scene)
    return {"cast": cast, "sets": sets, "scenes": scenes, "lines": lines}


def parse_story_block(answer):
    """The `loranze-story` block in the AI's answer (the last one, if it wrote more than one), or None."""
    blocks = re.findall(r"```loranze-story\s*\n([\s\S]*?)```", string(answer) if answer is not None else "")
    return json.loads(blocks[-1]) if blocks else None


def without_block(answer):
    """The answer without its block, for the screen (also while it is still being written)."""
    return re.sub(r"```loranze-story[\s\S]*?(```|$)", "", string(answer) if answer is not None else "").strip()


# ---------- the stages: what each still needs ----------

def stage_status(p):
    """For the stage bar: each stage's {stage, done, needs, open, waitsFor}. A stage is done when the next one has
    what it needs from it; a stage opens once every stage before it is done."""
    d = project_path(p)
    s = read_story(p)
    brief, sb = s["brief"], s["storyboard"]
    shots = [sh for sc in sb["scenes"] for sh in sc["shots"]]
    cast = list(dict.fromkeys([*[c["id"] for c in sb["cast"]], *[c for sh in shots for c in sh.get("cast") or []]]))
    sets = list(dict.fromkeys([*[x["id"] for x in sb["sets"]],
                               *[x for sc in sb["scenes"] for x in [sc.get("set"), *[sh.get("set") for sh in sc["shots"]]] if x]]))
    project = read_project(p)
    uses = project["uses"]
    story = []
    if not brief["topic"]:
        story.append("a topic")
    if not brief["hook"]:
        story.append("a hook")
    if not sb["lines"]:
        story.append("a script")
    if not shots:
        story.append("shots")

    def used(kind, as_):
        return next((x for x in uses if x.get("kind") == kind and (x.get("as") or x.get("id")) == as_), None)

    def char_missing(c):   # made: its look is built (in the library, or this video's own copy)
        u = used("character", c)
        if u:
            return not (read_item("character", u["id"], p if u.get("from") == "project" else None) or {}).get("built")
        return not os.path.exists(os.path.join(d, "cast", c, "character.json"))

    def set_missing(x):    # built: Loranze Agent has built it (its picture is taken after each turn)
        u = used("set", x)
        if u:
            return not (read_item("set", u["id"], p if u.get("from") == "project" else None) or {}).get("thumb")
        return not os.path.exists(os.path.join(d, "sets", x, "set.json"))
    acted = {}   # a scene file's shots: done when acted in it (a made scene file alone isn't animation)
    for sc in (sb.get("scenes") or []):
        sd = os.path.join(d, "scenes", sc["id"])
        if os.path.exists(os.path.join(sd, "scene.blend")):
            done = set((read_json(os.path.join(sd, "scene.json"), {}) or {}).get("acted") or [])
            acted.update({sh["id"]: sh["id"] in done for sh in sc.get("shots") or []})

    def shot_acted(sid):   # in a scene file: acted there; else the older one-file-per-shot way: its file is made
        return acted[sid] if sid in acted else os.path.exists(os.path.join(d, "shots", sid, "shot.blend"))
    needs = {
        "story": story,
        "characters": [c for c in cast if char_missing(c)],
        "world": [x for x in sets if set_missing(x)],
        "animate": [sh["id"] for sh in shots if not shot_acted(sh["id"])],
        "studio": [] if os.path.exists(os.path.join(d, "renders", "final.mp4")) else ["the final render"],
    }
    # a stage with nothing to do yet isn't done: the story must come first (a format 1 project's shots count)
    empty = {"characters": not cast, "world": not sets, "animate": not shots and not project["shots"]}
    first = {"characters": "who's in each shot (Story)", "world": "a set for each scene (Story)", "animate": "shot cards (Story)"}
    for k, e in empty.items():
        if e:
            needs[k] = [first[k]]
    waits, out = None, []
    for stage in STAGES:
        st = {"stage": stage, "done": not needs[stage], "needs": needs[stage], "open": not waits}
        if waits:
            st["waitsFor"] = waits
        if not st["done"] and not waits:
            waits = stage
        out.append(st)
    # a project left on a stage that isn't open yet goes back to the first one still to finish
    here = next((x for x in out if x["stage"] == project["stage"]), None)
    if here and not here["open"] and here.get("waitsFor"):
        try:
            write_stage(p, here["waitsFor"])
        except Exception:
            pass
    return out


# ---------- the story turn: a conversation with Loranze Agent, kept in story/chat.json ----------

def _chat_file(p):
    return os.path.join(_story_dir(p), "chat.json")


def read_story_chat(p):
    """The Story page's conversation with Loranze Agent, oldest first. A turn left running by a stopped Loranze is ended."""
    turns = read_json(_chat_file(p), []) or []
    last = turns[-1] if turns else None
    if last and not last.get("done") and p not in _running:
        last["done"] = True
        if last.get("error") is None:
            last["error"] = "Stopped when Loranze closed."
    return turns


def _chat(p, change):
    try:
        with _lock:
            turns = read_story_chat(p)
            change(turns)
            write_json(_chat_file(p), turns[-CHAT_KEEP:])
    except Exception:
        pass   # the conversation is a record only


def _last(fn):
    def change(turns):
        if turns:
            fn(turns[-1])
    return change


def story_ai_start(p, b, say=None):
    """A turn. `say`: what the chat shows for it, when the message itself is Loranze's own (a draft)."""
    with _lock:
        if p in _running:
            raise ValueError("Loranze Agent is already working on this story.")
        msg = _text(b.get("message"), 8000)
        if not msg:
            raise ValueError("Say something to Loranze Agent.")
        project = read_project(p)
        s = read_story(p)
        brief, sb = s["brief"], s["storyboard"]
        mode = "topic" if brief["step"] == "topic" else "story"
        # past the topic step, the other topic ideas are only noise
        board = {"title": project["title"], "brief": brief if mode == "topic" else {k: v for k, v in brief.items() if k != "topics"}, "storyboard": sb}
        prompt = ("The story so far (the board; the user may have changed it by hand since your last answer):\n"
                  "```json\n" + json.dumps(board, indent=2, ensure_ascii=False) + "\n```\n\nThe user says: " + msg)
        turn = {"run": None}
        _running[p] = turn
    shown = _text(say, 200) if say else msg
    _chat(p, lambda t: t.append({"message": shown, "at": now_iso(), "steps": [], "reply": "", **({"hook": brief["hook"]} if brief["hook"] else {})}))
    emit({"type": "story-ai", "project": p, "phase": "start", "message": shown})

    def on_event(ev):
        if ev["type"] == "step":
            _chat(p, _last(lambda l: l.__setitem__("steps", [*l.get("steps", []), ev["say"]][-80:])))
            emit({"type": "story-ai", "project": p, "phase": "step", "say": ev["say"]})
        elif ev["type"] == "text":
            emit({"type": "story-ai", "project": p, "phase": "text", "text": without_block(ev["text"])})
        else:
            _finish(p, ev)
    try:
        turn["run"] = agent.run_turn(project_path(p), prompt, on_event, style=project.get("style"), video_type=project.get("videoType"), mode=mode)
    except Exception:
        _running.pop(p, None)
        raise
    return {"started": True}


def _finish(p, ev):
    _running.pop(p, None)
    if ev["type"] == "error":
        _chat(p, _last(lambda l: l.update({"done": True, "error": "Stopped." if ev.get("stopped") else ev.get("message")})))
        emit({"type": "story-ai", "project": p, "phase": "error", "message": ev.get("message"), "limit": ev.get("limit"), "stopped": ev.get("stopped")})
        return
    updated, problem = False, None
    try:
        block = parse_story_block(ev.get("text"))
        if truthy(block):
            write_story(p, block, by="ai")
            updated = True
    except Exception as e:
        problem = f"Loranze couldn't use the AI's change to the board ({e}). Ask it to try again."
    reply = without_block(ev.get("text"))
    _chat(p, _last(lambda l: l.update({"done": True, "reply": reply, "updated": updated, "error": problem, "ms": ev.get("ms")})))
    emit({"type": "story-ai", "project": p, "phase": "done", "text": reply, "updated": updated, "problem": problem,
          "ms": ev.get("ms"), "cost": ev.get("cost"), "usage": ev.get("usage")})


def story_ai_stop(p):
    t = _running.get(p)
    if not t:
        return {"stopped": False}
    if t["run"]:
        t["run"].stop()
    return {"stopped": True}


STAGE_SAY = {"story": "the Story", "characters": "the Characters", "world": "the World", "animate": "Animate", "studio": "the Studio"}


def set_stage(p, stage):
    """Move a project to another stage: the stage bar, and Blender's window (the board covers the 3D view in Story).
    Step by step: no going on before the stages before it are done (going back is always fine)."""
    from . import shots
    from .projects import write_stage
    want = next((x for x in stage_status(p) if x["stage"] == stage), None)
    if want and not want["open"]:
        first = next(x for x in stage_status(p) if x["stage"] == want["waitsFor"])
        more = f" and {len(first['needs']) - 3} more" if len(first["needs"]) > 3 else ""
        raise ValueError(f"Finish {STAGE_SAY[first['stage']]} first: it still needs {', '.join(first['needs'][:3])}{more}.")
    st = write_stage(p, stage)
    if shots.current_view().get("project") == p:
        try:
            shots.show_frame(st)
        except Exception:
            pass
    emit({"type": "stage", "project": p, "stage": st, "stages": stage_status(p)})
    return {"stage": st, "stages": stage_status(p)}
