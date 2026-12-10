# SPDX-License-Identifier: GPL-3.0-or-later
"""A video's type (formats/<id>/format.json) against the work so far: the checks Loranze can make itself, from the
story's words and shots. The type's other checklist items are judged later, by the reviewer: listed as still to look
at."""
import re

from .js import num_str, rnd
from .projects import read_project, read_video_type
from .story import read_story

_WORD = re.compile(r"(?:[^\W_]|['’-])+")


def _words(t):
    return len(_WORD.findall(t))


def _r1(n):
    return num_str(rnd(n * 10) / 10)


def type_report(p):
    t = read_video_type(read_project(p).get("videoType"))
    if not t:
        return {"type": None, "checks": []}
    return {"type": t, "checks": story_checks(p, t)}


def story_checks(p, vt):
    """The story measured against its type."""
    s = read_story(p)
    brief, sb = s["brief"], s["storyboard"]
    target = brief.get("seconds") or vt["length"]
    shots = [sh for sc in sb["scenes"] for sh in sc["shots"]]
    lines = [l for l in sb["lines"] if l["text"].strip()]
    out = []

    def add(name, state, say, stage="story"):
        out.append({"stage": stage, "name": name, "state": state, "say": say})
    T = num_str(target)
    total = sum(_words(l["text"]) for l in lines)
    lo, hi = rnd(vt["wordsPerSecond"][0] * target), rnd(vt["wordsPerSecond"][1] * target)
    if not lines:
        add("Script length", "todo", f"No script yet. For {T} s, aim for {lo}–{hi} spoken words.")
    elif total < lo * 0.9:
        add("Script length", "warn", f"{total} words: short for {T} s (aim for {lo}–{hi}). Shots will feel empty or the video will end early.")
    elif total > hi * 1.1:
        add("Script length", "warn", f"{total} words: too many for {T} s (aim for {lo}–{hi}). It will be rushed or run long.")
    else:
        add("Script length", "ok", f"{total} words for {T} s (aim for {lo}–{hi}).")
    secs = sum(sh.get("seconds") or 0 for sh in shots)
    if not shots:
        add("Video length", "todo", f"No shots yet. For {T} s, about {rnd(target / vt['pace']['every'])} shots.")
    elif abs(secs - target) > target * 0.15:
        add("Video length", "warn", f"The shots add up to {_r1(secs)} s; the video is meant to be {T} s.")
    else:
        add("Video length", "ok", f"The shots add up to {_r1(secs)} s of {T} s.")
    pace = vt["pace"]
    if shots:
        avg = secs / len(shots)
        outside = [sh for sh in shots if sh["seconds"] < pace["shortest"] or sh["seconds"] > pace["longest"]]
        near = pace["every"] * 0.6 <= avg <= pace["every"] * 1.5
        more = ""
        if outside:
            more = f" Outside that: {', '.join(sh['id'] + ' (' + num_str(sh['seconds']) + ' s)' for sh in outside[:5])}{'…' if len(outside) > 5 else ''}."
        add("Pace", "ok" if near and not outside else "warn",
            f"A new picture every {_r1(avg)} s on average (this type: about {num_str(pace['every'])} s, each {num_str(pace['shortest'])}–{num_str(pace['longest'])} s)." + more)
    if lines:
        by_narrator = sum(_words(l["text"]) for l in lines if l["who"] == "narrator")
        share = by_narrator / total if total else 0
        pct = rnd(share * 100)
        if vt["voice"] == "narrator":
            add("Who speaks", "ok" if share >= 0.6 else "warn", f"The narrator says {pct}% of the words{'' if share >= 0.6 else '; in this type the narrator leads (60% or more)'}.")
        elif vt["voice"] == "characters":
            add("Who speaks", "ok" if share <= 0.25 else "warn", f"The narrator says {pct}% of the words{'' if share <= 0.25 else '; in this type the characters carry it (the narrator 25% at most)'}.")
        else:
            add("Who speaks", "ok", f"The narrator says {pct}% of the words; the characters the rest.")
    if vt["heroFrames"]:
        def named(h):
            return any(re.match(rf"^\s*{h}\b", sh.get("what") or "", re.I) for sh in shots)
        missing = [h for h in vt["heroFrames"] if not named(h)]
        if not shots:
            add("Hero frames", "todo", f"Name {', '.join(vt['heroFrames'])} in the shots.")
        else:
            add("Hero frames", "warn" if missing else "ok",
                f"Not named yet: {', '.join(missing)} (start a shot's description with it)." if missing else f"{', '.join(vt['heroFrames'])} are named.")
    for stage, lst in vt["checks"].items():
        for item in lst:
            out.append({"stage": stage, "name": item, "state": "todo", "say": "To be looked at in review."})
    return out
