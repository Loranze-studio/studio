# SPDX-License-Identifier: GPL-3.0-or-later
"""Projects on disk: folders ending in .loranze under the Loranze home (docs/PROJECT_FORMAT.md)."""
import json
import math
import os
import re
import secrets
import shutil
from datetime import datetime, timezone

from .server import ROOT

FORMAT = 2
STAGES = ("story", "characters", "world", "animate", "studio")
FRAMES = ("9:16", "16:9", "1:1")
DEFAULT_STYLE = "toon-shorts"
_ID = re.compile(r"^[a-z0-9-]+$")


def is_stage(s):
    return s in STAGES


def home():
    return os.environ.get("LORANZE_HOME") or os.path.join(os.path.expanduser("~"), "Loranze")


def projects_dir():
    return os.path.join(home(), "projects")


def styles_dir():
    return os.path.join(ROOT, "styles")


def formats_dir():
    return os.path.join(ROOT, "formats")


def now_iso():
    """Like JavaScript's toISOString: UTC, milliseconds, Z."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.") + f"{datetime.now(timezone.utc).microsecond // 1000:03d}Z"


def js_round(x):
    """Math.round: halves go up (Python's round goes to even)."""
    return math.floor(x + 0.5)


def slug(s):
    from .js import string
    out = re.sub(r"[^a-z0-9]+", "-", string(s).lower())
    out = re.sub(r"^-|-$", "", out)[:40]
    return out or "untitled"


def read_text(p):
    with open(p, encoding="utf-8") as f:
        return f.read()


def read_json(p, fallback=None):
    """A JSON file, or `fallback` if it's missing or broken."""
    try:
        with open(p, encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return fallback


def write_json(p, v):
    os.makedirs(os.path.dirname(p), exist_ok=True)
    tmp = f"{p}.{secrets.token_hex(3)}.tmp"
    with open(tmp, "w", encoding="utf-8") as f:
        f.write(json.dumps(v, indent=2, ensure_ascii=False) + "\n")
    os.replace(tmp, p)   # never half-written


def project_path(pid):
    """A project's folder from its slug; refuses anything that would leave the projects folder."""
    if not isinstance(pid, str) or not _ID.match(pid):
        raise ValueError("bad project id")
    return os.path.join(projects_dir(), f"{pid}.loranze")


def shot_path(project, shot):
    if not isinstance(shot, str) or not _ID.match(shot):
        raise ValueError("bad shot id")
    return os.path.join(project_path(project), "shots", shot)


def list_projects():
    d = projects_dir()
    if not os.path.isdir(d):
        return []
    out = []
    for name in os.listdir(d):
        if not name.endswith(".loranze"):
            continue
        meta = read_json(os.path.join(d, name, "loranze.json"), {}) or {}
        out.append({**meta, "uid": meta.get("id"), "id": name[:-len(".loranze")]})
    out.sort(key=lambda p: str(p.get("created")), reverse=True)
    return out


def list_styles():
    d = styles_dir()
    if not os.path.isdir(d):
        return []
    out = []
    for name in os.listdir(d):
        if name.startswith("_") or not os.path.exists(os.path.join(d, name, "style.json")):
            continue
        j = read_json(os.path.join(d, name, "style.json"), {}) or {}
        dims = [x for x in (j.get("dims") if isinstance(j.get("dims"), list) else []) if x in ("2d", "3d")]
        cols = j.get("colours") if isinstance(j.get("colours"), list) else []
        out.append({"id": name, "name": str(j.get("name", name)), "about": str(j.get("about", "")),
                    "dims": dims or ["3d"], "colours": [str(c) for c in cols][:4]})
    out.sort(key=lambda s: s["name"].casefold())   # like localeCompare
    return out


def _num(v, d, lo, hi):
    try:
        n = float(v)
    except (TypeError, ValueError):
        return d
    if not math.isfinite(n) or n < lo or n > hi:
        return d
    return int(n) if n == int(n) else n


def read_video_type(tid):
    """A type, read and checked: anything odd falls back to a sensible value. None: no such type."""
    if not tid or not isinstance(tid, str) or not _ID.match(tid):
        return None
    f = os.path.join(formats_dir(), tid, "format.json")
    if not os.path.exists(f):
        return None
    j = read_json(f, {}) or {}
    pace = j.get("pace") or {}
    wps = j.get("wordsPerSecond") if isinstance(j.get("wordsPerSecond"), list) else []
    shortest = _num(pace.get("shortest"), 1, 0.5, 30)
    longest = max(shortest, _num(pace.get("longest"), 6, 0.5, 60))
    lo = _num(wps[0] if wps else None, 2.3, 0.5, 5)
    hi = max(lo, _num(wps[1] if len(wps) > 1 else None, 2.7, 0.5, 5))
    length = js_round(_num(j.get("length"), 60, 5, 600))
    lengths = []
    for n in (j.get("lengths") if isinstance(j.get("lengths"), list) else [length]):
        try:
            n = float(n)
        except (TypeError, ValueError):
            continue
        if 5 <= n <= 600:
            lengths.append(int(n) if n == int(n) else n)
    checks_in = j.get("checks") if isinstance(j.get("checks"), dict) else {}
    return {
        "id": tid, "name": str(j.get("name", tid)), "about": str(j.get("about", "")),
        "voice": j.get("voice") if j.get("voice") in ("characters", "both") else "narrator",
        "length": length, "lengths": lengths[:6],
        "frame": str(j.get("frame")) if str(j.get("frame")) in FRAMES else "9:16",
        "pace": {"every": _num(pace.get("every"), 3, 0.5, 30), "shortest": shortest, "longest": longest},
        "wordsPerSecond": [lo, hi],
        "heroFrames": [h for h in (re.sub(r"[^A-Z ]", "", str(h).upper()).strip()
                                   for h in (j.get("heroFrames") if isinstance(j.get("heroFrames"), list) else [])) if h][:6],
        "approval": [s for s in (j.get("approval") if isinstance(j.get("approval"), list) else []) if s in STAGES],
        "checks": {s: [str(x) for x in checks_in[s]][:12] for s in STAGES if isinstance(checks_in.get(s), list)},
    }


def type_note(tid, name):
    """One of the type's prompts (formats/<id>/<name>.md). "" if none."""
    if not tid or not _ID.match(tid):
        return ""
    f = os.path.join(formats_dir(), tid, f"{name}.md")
    return read_text(f).strip() if os.path.exists(f) else ""


def list_video_types():
    d = formats_dir()
    if not os.path.isdir(d):
        return []

    def order(tid):
        return _num((read_json(os.path.join(d, tid, "format.json"), {}) or {}).get("order"), 99, 0, 999)
    ids = sorted((x for x in os.listdir(d) if not x.startswith("_")), key=lambda t: (order(t), t))
    return [t for t in map(read_video_type, ids) if t]


def clean_options(o):
    """The new-video form's choices, checked: anything odd falls back to the default."""
    if not isinstance(o, dict):
        return None
    sound = o.get("sound") if isinstance(o.get("sound"), dict) else {}
    try:
        length = js_round(float(o.get("length") or 0))
    except (TypeError, ValueError):
        length = 0
    s = {"voiceover": sound.get("voiceover") is not False, "music": bool(sound.get("music")), "sfx": sound.get("sfx") is not False}
    mood = sound.get("musicMood")
    if isinstance(mood, str) and mood and mood != "auto":
        s["musicMood"] = mood[:40]
    rules = [str(r).strip()[:2000] for r in (o.get("rules") if isinstance(o.get("rules"), list) else [])]
    return {"idea": str(o.get("idea") or "").strip()[:20000], "dim": "2d" if o.get("dim") == "2d" else "3d",
            "length": min(length, 600) if length > 0 else 0, "sound": s, "rules": [r for r in rules if r][:20]}


def title_from(idea):
    """A title from an idea: its first sentence, at most 70 characters, cut at a word (with "…") when longer."""
    line = next((l.strip() for l in idea.split("\n") if l.strip()), "")
    m = re.match(r"^.+?[.!?](?=\s|$)", line)
    first = (m.group(0) if m else line).strip()
    if len(first) <= 70:
        return re.sub(r"[.]$", "", first)
    cut = re.sub(r"[,;:\s-]+$", "", re.sub(r"\s+\S*$", "", first[:70]))
    return f"{cut}…"


def create_project(title=None, style=DEFAULT_STYLE, frame="9:16", fps=24, options=None, videoType=None, **_):
    from .js import string
    opts = clean_options(options)
    # no title: the idea's first sentence, never cut mid-word (the story AI names the video once it has written it)
    title = "" if title is None else string(title).strip()
    auto = not title
    title = title or (title_from(opts["idea"]) if opts and opts["idea"] else "") or "Untitled video"
    if not isinstance(style, str) or not _ID.match(style):
        style = DEFAULT_STYLE
    if frame not in FRAMES:
        frame = "9:16"
    vt = read_video_type(videoType if isinstance(videoType, str) else None) or next(iter(list_video_types()), None)
    pid = slug(title)
    while os.path.exists(project_path(pid)):
        pid = f"{slug(title)}-{secrets.token_hex(2)}"
    d = project_path(pid)
    for sub in ("story", "cast", "sets", "shots", "audio", "memory", "agent", "renders"):
        os.makedirs(os.path.join(d, sub), exist_ok=True)
    meta = {"format": FORMAT, "id": f"p_{secrets.token_hex(6)}", "title": title, "style": style, "frame": frame, "fps": fps,
            "stage": "story", "uses": [], "created": now_iso()}
    if opts:
        meta["options"] = opts
    if vt:
        meta["videoType"] = vt["id"]
    if auto:
        meta["titleAuto"] = True
    write_json(os.path.join(d, "loranze.json"), meta)
    write_json(os.path.join(d, "story", "storyboard.json"), {"scenes": [], "lines": []})
    return {**meta, "uid": meta["id"], "id": pid}


def read_project(pid):
    d = project_path(pid)
    meta = read_json(os.path.join(d, "loranze.json"))
    if not meta:
        raise ValueError(f"no project {pid}")
    sd = os.path.join(d, "shots")
    shots = []
    if os.path.isdir(sd):
        for s in sorted(os.listdir(sd)):
            if os.path.exists(os.path.join(sd, s, "shot.blend")):
                shots.append({"id": s, **(read_json(os.path.join(sd, s, "shot.json"), {}) or {}),
                              "hasPreview": os.path.exists(os.path.join(sd, s, "previews", "frame.png"))})
    stage = meta.get("stage") if is_stage(meta.get("stage")) else ("animate" if shots else "story")
    board = read_json(os.path.join(d, "story", "storyboard.json"), {"cast": [], "sets": [], "scenes": [], "lines": []})
    return {**meta, "uid": meta.get("id"), "id": pid, "stage": stage, "uses": meta.get("uses") or [], "storyboard": board, "shots": shots}


def import_shot(project, frm, sid=None, what=""):
    """Make a shot from an existing .blend file (copied in; the original is never changed)."""
    if not os.path.exists(frm):
        raise ValueError(f"no file {frm}")
    existing = [s["id"] for s in read_project(project)["shots"]]
    sid = slug(sid) if sid else f"shot-{len(existing) + 1:02d}"
    while sid in existing:
        sid = f"{sid}-{secrets.token_hex(1)}"
    d = shot_path(project, sid)
    os.makedirs(d, exist_ok=True)
    shutil.copyfile(frm, os.path.join(d, "shot.blend"))
    write_json(os.path.join(d, "shot.json"), {"what": what, "imported": os.path.basename(frm), "created": now_iso()})
    return sid


def write_stage(pid, stage):
    if not is_stage(stage):
        raise ValueError(f"no stage {stage}")
    f = os.path.join(project_path(pid), "loranze.json")
    meta = read_json(f)
    if not meta:
        raise ValueError(f"no project {pid}")
    write_json(f, {**meta, "stage": stage})
    return stage


def ai_title(pid, title):
    """The story AI names a video whose title was only made from its idea; a title the user chose is never changed."""
    f = os.path.join(project_path(pid), "loranze.json")
    meta = read_json(f)
    t = re.sub(r"\s+", " ", str(title or "")).strip()[:80]
    if not meta or not meta.get("titleAuto") or not t or t == meta.get("title"):
        return False
    write_json(f, {**meta, "title": t})
    return True


def write_title(pid, title, by_user=True):
    t = str(title or "").strip()[:160]
    if not t:
        raise ValueError("a title can't be empty")
    f = os.path.join(project_path(pid), "loranze.json")
    meta = read_json(f)
    if not meta:
        raise ValueError(f"no project {pid}")
    if by_user:
        meta = {k: v for k, v in meta.items() if k != "titleAuto"}
    write_json(f, {**meta, "title": t})
    return t
