# SPDX-License-Identifier: GPL-3.0-or-later
"""The Voice step (docs/PIPELINE.md): every script line spoken by its speaker's voice (ElevenLabs), with the time of
every word. Each line is its own file, so changing one line re-records only that line. The voice is the clock: once
recorded, each shot lasts as long as its lines.
  audio/lines/<line id>.mp3
  audio/timing.json   {cast: {who: voice id}, lines: {id: {key, voice, model, seconds, words: [{text, start, end}]}}} Recording runs on its own thread: it waits on ElevenLabs, line by line."""
import hashlib
import os
import re
import threading

from . import elevenlabs
from .js import rnd, string
from .projects import project_path, read_json, write_json
from .server import emit
from .story import read_story, write_story

GAP = 0.25   # the breath between two lines, in the play-through and in a shot's length (seconds)
_recording = {}
_lock = threading.RLock()


def _audio_dir(p):
    return os.path.join(project_path(p), "audio")


def _timing_file(p):
    return os.path.join(_audio_dir(p), "timing.json")


def line_file(p, lid):
    if not isinstance(lid, str) or not re.match(r"^[a-z0-9-]+$", lid):
        raise ValueError("bad line id")
    return os.path.join(_audio_dir(p), "lines", f"{lid}.mp3")


def read_timing(p):
    return {"cast": {}, "lines": {}, **(read_json(_timing_file(p), {}) or {})}


def write_timing(p, t):
    write_json(_timing_file(p), t)


def _key(text, voice):
    """What a recording depends on: the words and the voice."""
    return hashlib.sha256(f"{voice}\n{text}".encode()).hexdigest()[:16]


def _r1(x):
    v = rnd(x * 10) / 10
    return int(v) if float(v).is_integer() else v


def voice_hints(about):
    """What a character's description says about their voice: man or woman, young or old (None when it doesn't say)."""
    s = f" {about.lower()} "
    m = len(re.findall(r"\b(he|his|him|man|men|boy|male|father|dad|grandfather|grandpa|king|sir|lord|monk|uncle|brother|son|gentleman|husband|beard(ed)?|moustache)\b", s))
    f = len(re.findall(r"\b(she|her|hers|woman|women|girl|female|mother|mum|mom|grandmother|grandma|queen|lady|aunt|sister|daughter|wife|nun)\b", s))
    old = re.search(r"\b(old|elderly|aged|grey-haired|gray-haired|white-haired|grandfather|grandmother|grandpa|grandma|(fift|sixt|sevent|eight|ninet)ies)\b", s)
    young = re.search(r"\b(young|teen|teenage|child|kid|little|boy|girl|twenties|student)\b", s)
    return {"gender": "male" if m > f else "female" if f > m else None, "age": "old" if old else "young" if young else None}


def _cast_voices(p, t, who, cast_list, fallback):
    """Speakers without a voice get one: each a different voice, a man's or a woman's and young or old as their
    description says (the narrator: the account's narrator voice). Kept until the user changes it."""
    try:
        allv = elevenlabs.list_voices()
    except Exception:
        return
    if not allv:
        return
    used = {v for v in t["cast"].values() if v}
    for w in who:
        if t["cast"].get(w):
            continue
        if w == "narrator" and fallback and fallback not in used:
            t["cast"][w] = fallback
            used.add(fallback)
            continue
        c = next((k for k in cast_list if k["id"] == w or k["name"].lower() == w.lower() or re.sub(r"^the\s+", "", k["name"].lower()) == w.lower()), None)
        h = voice_hints(f"{(c or {}).get('name', '')} {(c or {}).get('about') or ''}")

        def score(v):
            a = f" {v['about'].lower()} "
            g = (4 if f" {h['gender']} " in a else -4) if h["gender"] else 0
            if h["age"] == "old":
                g += 2 if " old " in a else 1 if " middle aged " in a else 0
            elif h["age"] == "young":
                g += 2 if " young " in a else 0
            else:
                g += 1 if " middle aged " in a else 0
            return g
        free = sorted((v for v in allv if v["id"] not in used), key=lambda v: -score(v))
        if not free:
            break
        t["cast"][w] = free[0]["id"]
        used.add(free[0]["id"])
    write_timing(p, t)


def read_voice(p):
    """The Voice step's state: the speakers, every line and whether its recording is current, what's left to record."""
    sb = read_story(p)["storyboard"]
    t = read_timing(p)
    conf = elevenlabs.configured()
    fallback = None
    if conf:
        try:
            from .sound import style_sound
            fallback = elevenlabs.default_voice((style_sound(p).get("voice") or {}).get("prefer"))   # the style's kind of narrator
        except Exception:
            fallback = None
    who = list(dict.fromkeys(l["who"] for l in sb["lines"]))
    if conf and any(not t["cast"].get(w) for w in who):
        _cast_voices(p, t, who, sb["cast"], fallback)

    def nn(*v):
        return next((x for x in v if x is not None), None)
    cast = {w: nn(t["cast"].get(w), t["cast"].get("narrator"), fallback) for w in who}
    lines = []
    for l in sb["lines"]:
        rec = t["lines"].get(l["id"])
        voice = cast.get(l["who"])
        current = bool(rec and voice and rec.get("key") == _key(l["text"], voice) and os.path.exists(line_file(p, l["id"])))
        x = {"id": l["id"], "who": l["who"], "text": l["text"], "status": "recorded" if current else "changed" if rec else "new"}
        if current:
            x.update(seconds=rec.get("seconds"), words=rec.get("words"))
        lines.append(x)
    todo = [l for l in lines if l["status"] != "recorded"]
    r = _recording.get(p)
    return {"configured": conf, "cast": cast, "lines": lines, "toRecord": len(todo), "characters": sum(len(l["text"]) for l in todo),
            "seconds": _r1(sum(l.get("seconds") or 0 for l in lines)), "recording": {"done": r["done"], "total": r["total"]} if r else None}


def set_voice(p, who, voice):
    """Give a speaker a voice. Their lines will need recording again."""
    w = ("" if who is None else string(who)).strip()
    if not w:
        raise ValueError("who speaks?")
    if not any(v["id"] == voice for v in elevenlabs.list_voices()):
        raise ValueError("That voice isn't in this ElevenLabs account.")
    t = read_timing(p)
    t["cast"][w] = voice
    write_timing(p, t)
    out = read_voice(p)
    emit({"type": "voice", "project": p, "voice": out})
    return out


def record_voice(p):
    """Record every line that isn't current, one after another, telling the studio as it goes; then time the shots
    from the voice. Returns at once; the work goes on in the background."""
    with _lock:
        if p in _recording:
            raise ValueError("The voice is already being recorded.")
        state = read_voice(p)
        if not state["configured"]:
            raise ValueError("No ElevenLabs key: add ELEVENLABS_API_KEY to ~/Loranze/.env.")
        todo = [l for l in state["lines"] if l["status"] != "recorded"]
        job = {"done": 0, "total": len(todo), "stopped": False}
        _recording[p] = job
    emit({"type": "voice-record", "project": p, "phase": "start", "total": job["total"]})

    def work():
        from .sound import voice_settings
        model, settings = voice_settings(p)   # the style's voice: its model (delivery tags) and settings
        all_lines = read_story(p)["storyboard"]["lines"]
        characters = 0
        try:
            for l in todo:
                if job["stopped"]:
                    break
                i = next((n for n, x in enumerate(all_lines) if x["id"] == l["id"]), -1)
                voice = state["cast"].get(l["who"])
                if not voice:
                    raise RuntimeError(f"no voice for {l['who']}")
                r = elevenlabs.speak_line(l["text"], voice, before=all_lines[i - 1]["text"] if i > 0 else "",
                                          after=all_lines[i + 1]["text"] if 0 <= i < len(all_lines) - 1 else "",
                                          model=model, settings=settings)
                f = line_file(p, l["id"])
                os.makedirs(os.path.dirname(f), exist_ok=True)
                with open(f, "wb") as fh:
                    fh.write(r["mp3"])
                t = read_timing(p)
                secs = rnd(r["seconds"] * 1000) / 1000
                t["lines"][l["id"]] = {"key": _key(l["text"], voice), "voice": voice, "model": r["model"],
                                       "seconds": int(secs) if float(secs).is_integer() else secs, "words": r["words"]}
                write_timing(p, t)
                characters += r["characters"]
                job["done"] += 1
                emit({"type": "voice-record", "project": p, "phase": "line", "line": l["id"], "done": job["done"], "total": job["total"]})
            _forget_removed(p)
            timed = time_shots(p)
            emit({"type": "voice-record", "project": p, "phase": "done", "done": job["done"], "total": job["total"], "characters": characters,
                  "timed": timed, "stopped": job["stopped"]})
        except Exception as e:
            emit({"type": "voice-record", "project": p, "phase": "error", "message": str(e), "done": job["done"], "total": job["total"], "characters": characters})
        finally:
            _recording.pop(p, None)
            try:
                v = read_voice(p)
            except Exception:
                v = None
            emit({"type": "voice", "project": p, "voice": v})
    threading.Thread(target=work, name="loranze-voice", daemon=True).start()
    return {"started": True, "total": job["total"], "characters": state["characters"]}


def stop_recording(p):
    job = _recording.get(p)
    if not job:
        return {"stopped": False}
    job["stopped"] = True   # after the line being spoken now
    return {"stopped": True}


def _forget_removed(p):
    """Lines no longer in the script: their recordings go."""
    ids = {l["id"] for l in read_story(p)["storyboard"]["lines"]}
    t = read_timing(p)
    for lid in list(t["lines"]):
        if lid in ids:
            continue
        del t["lines"][lid]
        if re.match(r"^[a-z0-9-]+$", lid):
            try:
                os.remove(line_file(p, lid))
            except OSError:
                pass
    write_timing(p, t)


def time_shots(p):
    """The voice is the clock: a shot with lines lasts as long as they take to say (plus a breath each). Shots with
    no lines keep their length. Returns how many shots changed (one Story undo step, if any)."""
    sb = read_story(p)["storyboard"]
    t = read_timing(p)
    changed = 0
    scenes = []
    for sc in sb["scenes"]:
        shots = []
        for sh in sc["shots"]:
            recs = [t["lines"][i] for i in sh.get("lines") or [] if t["lines"].get(i)]
            if not recs or len(recs) != len(sh.get("lines") or []):
                shots.append(sh)
                continue
            secs = max(1, _r1(sum(r["seconds"] + GAP for r in recs)))
            if secs == sh.get("seconds"):
                shots.append(sh)
                continue
            changed += 1
            shots.append({**sh, "seconds": secs})
        scenes.append({**sc, "shots": shots})
    if changed:
        write_story(p, {"storyboard": {**sb, "scenes": scenes}}, by="voice")
    return changed


def voices():
    """The account's voices, for the picker (none without a key)."""
    conf = elevenlabs.configured()
    return {"configured": conf, "voices": elevenlabs.list_voices() if conf else []}
