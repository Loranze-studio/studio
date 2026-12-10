# SPDX-License-Identifier: GPL-3.0-or-later
"""ElevenLabs: the voices, and one script line spoken with the time of every word. Needs ELEVENLABS_API_KEY
(keys.py). Listing voices is free; speaking costs the account characters."""
import base64
import json
import os
import re
import time
import urllib.error
import urllib.request
from urllib.parse import quote

from .js import number, rnd, truthy
from .keys import key

SPEECH_MODELS = ["eleven_v4", "eleven_multilingual_v2"]   # best first; a voice that can't use one falls back
NARRATORS = ["XrExE9yKIg1WjnnlVkGX", "Xb7hH8MSUJpSbSDYk0k2", "onwK4e9ZLuTAKqWW03F9", "JBFqnCBsd6RMkjVDRZzb"]
_cached = {"at": 0, "voices": None}


def configured():
    return bool(key("ELEVENLABS_API_KEY"))


def _call(path, body=None):
    k = key("ELEVENLABS_API_KEY")
    if not k:
        raise ValueError("No ElevenLabs key: add ELEVENLABS_API_KEY to ~/Loranze/.env.")
    req = urllib.request.Request(f"{os.environ.get('LORANZE_ELEVENLABS_URL') or 'https://api.elevenlabs.io'}{path}", data=None if body is None else json.dumps(body, ensure_ascii=False).encode(),
                                 headers={"xi-api-key": k, "content-type": "application/json"}, method="GET" if body is None else "POST")
    try:
        return urllib.request.urlopen(req, timeout=120)
    except urllib.error.HTTPError as e:
        text = e.read().decode("utf-8", "replace")
        why = text[:300]
        try:
            d = json.loads(text)["detail"]
            why = d if isinstance(d, str) else ((d or {}).get("message") if isinstance(d, dict) and d.get("message") is not None else json.dumps(d))[:300]
        except Exception:
            pass
        raise RuntimeError(f"ElevenLabs {e.code}: {why or e.reason}") from None


def _narrator(lst):
    """The narrator when none was chosen: ElevenLabs' studio-recorded explainer voices, else a ready-made voice made
    for education or narration. Never simply the first voice (that can sound boxy)."""
    for vid in NARRATORS:
        v = next((x for x in lst if x.get("voice_id") == vid), None)
        if v:
            return v
    for use in ("informative_educational", "narrative_story"):
        v = next((x for x in lst if x.get("category") == "premade" and (x.get("labels") or {}).get("use_case") == use), None)
        if v:
            return v
    return next((x for x in lst if x.get("category") == "premade"), None) or (lst[0] if lst else None)


def list_voices():
    """The account's voices (ready-made and the user's own), each {id, name, about, preview?, auto?}. Cached 10 min."""
    if _cached["voices"] is not None and time.time() - _cached["at"] < 600:
        return _cached["voices"]
    with _call("/v2/voices?page_size=100&include_total_count=false") as r:
        lst = json.load(r).get("voices") or []
    auto = (_narrator(lst) or {}).get("voice_id") if lst else None
    voices = []
    for v in lst:
        labels = v.get("labels") or {}
        x = {"id": v["voice_id"], "name": v.get("name"),
             "about": " · ".join(labels[k].replace("_", " ") for k in ("gender", "age", "accent", "descriptive", "use_case") if labels.get(k))}
        if v.get("preview_url"):
            x["preview"] = v["preview_url"]
        if v["voice_id"] == auto:
            x["auto"] = True
        voices.append(x)
    _cached.update(at=time.time(), voices=voices)
    return voices


def default_voice():
    v = next((x for x in list_voices() if x.get("auto")), None)
    if not v:
        raise RuntimeError("This ElevenLabs account has no voices.")
    return v["id"]


def _r3(x):
    v = rnd(x * 1000) / 1000
    return int(v) if float(v).is_integer() else v


def words_of(text, a):
    """Words and their times from ElevenLabs' character timings (a word: a run of characters between spaces)."""
    words, cur = [], None
    starts, ends = a["character_start_times_seconds"], a["character_end_times_seconds"]
    for i, ch in enumerate(text):
        if re.match(r"\s", ch):
            if cur:
                words.append(cur)
                cur = None
            continue
        if not cur:
            cur = {"text": "", "start": starts[i], "end": 0}
        cur["text"] += ch
        cur["end"] = ends[i]
    if cur:
        words.append(cur)
    return [{"text": w["text"], "start": _r3(w["start"]), "end": _r3(w["end"])} for w in words]


def speak_line(text, voice_id, before="", after="", model=SPEECH_MODELS[0]):
    """Speak one line. before/after: the neighbouring lines, so the delivery flows (they aren't spoken).
    Returns {mp3 (bytes), seconds, words, model, characters (billed)}."""
    p = f"/v1/text-to-speech/{quote(voice_id, safe='')}/with-timestamps?output_format=mp3_44100_128"

    def body(m):
        b = {"text": text, "model_id": m}
        if before:
            b["previous_text"] = before[-1000:]
        if after:
            b["next_text"] = after[:1000]
        return b
    used = model
    try:
        r = _call(p, body(model))
    except Exception:
        i = SPEECH_MODELS.index(model) if model in SPEECH_MODELS else -1
        if i + 1 >= len(SPEECH_MODELS):
            raise
        used = SPEECH_MODELS[i + 1]
        r = _call(p, body(used))
    with r:
        cost = number(r.headers.get("character-cost"))
        characters = cost if truthy(cost) else len(text)
        j = json.load(r)
    a = j.get("alignment") or j.get("normalized_alignment")
    if not a or not j.get("audio_base64"):
        raise RuntimeError("ElevenLabs returned no audio or timings for the line.")
    # the alignment follows the text it was given; if it was normalised (numbers spelled out), time the words from it
    timed = "".join(a["characters"])
    words = words_of(timed if len(timed) == len(a["character_start_times_seconds"]) else text, a)
    ends = a["character_end_times_seconds"]
    return {"mp3": base64.b64decode(j["audio_base64"]), "seconds": ends[-1] if ends else 0, "words": words, "model": used,
            "characters": int(characters) if float(characters).is_integer() else characters}
