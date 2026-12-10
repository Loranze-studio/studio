# SPDX-License-Identifier: GPL-3.0-or-later
"""What is doing well right now, for "Surprise me": a few public sources searched together, each thing scored within
its own source (by its number, how fresh it is, how near it is to what the user asked), and the same story seen in
several places merged into one cluster. The idea comes from mvanhorn/last30days-skill (MIT); the code is Loranze's.

  YouTube        this month's most viewed for a search: the YouTube Data API with YOUTUBE_API_KEY (~/Loranze/.env),
                 else yt-dlp if it is installed; most popular by category with the key and no direction
  Google Trends  the public "Trending now" feed for the country
  Wikipedia      yesterday's most read articles (Wikimedia's pageviews API)
  Hacker News    the last 30 days' stories on the direction (Algolia), when there is a direction

Requests carry only the search words, the country and a generic client name: nothing about the user. Answers are
kept 6 hours in ~/Loranze/trends/. A source that fails is reported, never fatal. Each source waits on the network in
its own thread."""
import hashlib
import json
import math
import os
import re
import subprocess
import threading
import time
import unicodedata
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from decimal import ROUND_HALF_UP, Decimal
from email.utils import parsedate_to_datetime
from urllib.parse import quote, urlsplit

from .keys import key
from .projects import home, read_json, write_json

UA = "Loranze/0.1 (open-source animation studio)"
KEEP_MS = 6 * 3600_000
DAY = 86_400_000
SOURCES = [{"id": "youtube", "name": "YouTube"}, {"id": "google-trends", "name": "Google Trends"},
           {"id": "wikipedia", "name": "Wikipedia"}, {"id": "hacker-news", "name": "Hacker News"}]


# ---------- small helpers ----------

def to_fixed(x, n):
    """Number(x.toFixed(n)): JavaScript rounds the exact value, halves up."""
    if not math.isfinite(x):
        return None
    v = float(Decimal(x).quantize(Decimal(1).scaleb(-n), rounding=ROUND_HALF_UP))
    return int(v) if v.is_integer() else v


def fixed_str(x, n):
    """x.toFixed(n), as text."""
    return str(Decimal(x).quantize(Decimal(1).scaleb(-n), rounding=ROUND_HALF_UP))


def _js_num(v):
    return str(int(v)) if float(v).is_integer() else repr(float(v))


def short(n):
    """8 500 000 → "8.5M" """
    def f(x, u):
        return f"{math.floor(x + 0.5) if x >= 100 else _js_num(to_fixed(x, 1))}{u}"
    if n >= 1e9:
        return f(n / 1e9, "B")
    if n >= 1e6:
        return f(n / 1e6, "M")
    if n >= 1e3:
        return f(n / 1e3, "K")
    return str(math.floor(n + 0.5))


STOP = set("the and for with that this from what why how who are was were will your you about into than then them they their there these those have has had not but can all any its it's our out over under more most very just like when where which while been being also only some such each other after before because explained explain video videos shorts short".split(" "))


def words(s):
    """The words that carry meaning, for matching: lowercase, 4+ letters (or numbers), no filler. In order, once each."""
    t = re.sub("[̀-ͯ]", "", unicodedata.normalize("NFKD", s.lower()))
    return dict.fromkeys(w for w in re.split(r"[^a-z0-9]+", t) if (len(w) >= 4 or re.fullmatch(r"\d{2,}", w)) and w not in STOP)


def relevance(title, direction):
    """How much of the direction a title touches: 0..1"""
    d = words(direction)
    if not d:
        return 0
    t = words(title)
    hit = sum(1 for w in d if w in t or any(x.startswith(w) or w.startswith(x) for x in t))
    return hit / len(d)


def _decode(s):
    s = re.sub(r"<!\[CDATA\[([\s\S]*?)\]\]>", r"\1", s)
    for a, b in (("&apos;", "'"), ("&quot;", '"'), ("&#39;", "'"), ("&lt;", "<"), ("&gt;", ">"), ("&amp;", "&")):
        s = s.replace(a, b)
    return s.strip()


def _tag(xml, name):
    m = re.search(f"<{re.escape(name)}>([\\s\\S]*?)</{re.escape(name)}>", xml)
    return _decode(m.group(1)) if m else ""


def _get(url, ms=9000):
    req = urllib.request.Request(url, headers={"user-agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=ms / 1000) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        raise RuntimeError(f"answered {e.code}") from None
    except TimeoutError:
        raise RuntimeError("The operation was aborted due to timeout") from None


def _iso(ms):
    d = datetime.fromtimestamp(ms / 1000, timezone.utc)
    return d.strftime("%Y-%m-%dT%H:%M:%S.") + f"{d.microsecond // 1000:03d}Z"


def _now_ms():
    return time.time() * 1000


def _parse_ms(s):
    """Date.parse for the dates the sources give (ISO, or RFC 2822 in RSS). None if it isn't one."""
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp() * 1000
    except ValueError:
        pass
    try:
        return parsedate_to_datetime(s).timestamp() * 1000
    except (TypeError, ValueError):
        return None


def _kept(name, params, fetcher):
    """A source's answer, kept 6 hours: ~/Loranze/trends/<day>/<name>-<hash>.json"""
    day = _iso(_now_ms())[:10]
    h = hashlib.sha1(json.dumps(params, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()[:12]
    f = os.path.join(home(), "trends", day, f"{name}-{h}.json")
    k = read_json(f)
    if k and _now_ms() - k["at"] < KEEP_MS:
        return k["value"]
    value = fetcher()
    try:
        write_json(f, {"at": int(_now_ms()), "value": value})
    except OSError:
        pass
    return value


def _run(args, timeout):
    try:
        return subprocess.run(args, capture_output=True, text=True, timeout=timeout / 1000, check=True).stdout
    except subprocess.TimeoutExpired:
        raise RuntimeError("took too long") from None
    except (subprocess.CalledProcessError, OSError):
        raise RuntimeError("failed") from None


YTDLP = next((p for p in (os.environ.get("LORANZE_YTDLP"), "/opt/homebrew/bin/yt-dlp", "/usr/local/bin/yt-dlp") if p and os.path.exists(p)), None)


def default_region():
    """The Mac's country (AppleLocale "en_IN" → "IN"), else the locale's, else US."""
    try:
        m = re.search(r"_([A-Z]{2})", _run(["defaults", "read", "-g", "AppleLocale"], 2000))
        if m:
            return m.group(1)
    except RuntimeError:
        pass
    m = re.search(r"[-_]([A-Z]{2})\b", os.environ.get("LANG", ""))
    return m.group(1) if m else "US"


# ---------- the sources: each returns its signals, best first, unscored ----------

TYPE_QUERIES = {"explainer": ["explained", "how does it work"], "story-short": ["animated story", "true story"],
                "character-comedy": ["funny animation", "comedy sketch"], "documentary": ["documentary", "untold story"],
                "cinematic": ["short film", "animated short film"], "product-promo": ["product launch", "unboxing"],
                "animation": ["animation", "2d animation"]}
ANY_QUERIES = ["explained", "true story", "animation"]
TYPE_CATEGORIES = {"explainer": ["27", "28"], "story-short": ["24", "1"], "character-comedy": ["23", "1"], "documentary": ["27", "22"],
                   "cinematic": ["1"], "product-promo": ["28", "26"], "animation": ["1"]}
THIS_MONTH_BY_VIEWS = "CAMSAggE"


def _dur(s):
    return "a Short" if s and s <= 60 else f"{math.floor(s / 60 + 0.5)} min" if s else ""


def _youtube_by_ytdlp(q):
    url = f"https://www.youtube.com/results?search_query={quote(q, safe='')}&sp={THIS_MONTH_BY_VIEWS}"
    j = json.loads(_run([YTDLP, "-J", "--flat-playlist", "--no-warnings", "--playlist-end", "20", url], 30_000))
    out = []
    for e in j.get("entries") or []:
        if e.get("title") and (e.get("view_count") or 0) > 0:
            out.append({"source": "youtube", "title": e["title"], "url": e.get("url") or f"https://www.youtube.com/watch?v={e.get('id')}",
                        "metric": e["view_count"], "label": f"{short(e['view_count'])} views this month",
                        "note": " · ".join(x for x in (e.get("channel"), _dur(e.get("duration"))) if x)})
    return out


def _iso_secs(d=""):
    m = re.search(r"PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?", d or "")
    return int(m.group(1) or 0) * 3600 + int(m.group(2) or 0) * 60 + int(m.group(3) or 0) if m else 0


def _yt_raw(v, when):
    try:
        views = float((v.get("statistics") or {}).get("viewCount") or 0)
    except ValueError:
        views = 0
    sn = v.get("snippet") or {}
    if not sn.get("title") or not views:
        return None
    views = int(views) if views.is_integer() else views
    r = {"source": "youtube", "title": sn["title"], "url": f"https://www.youtube.com/watch?v={v.get('id')}"}
    if sn.get("publishedAt") is not None:
        r["published"] = sn["publishedAt"]
    r.update({"metric": views, "label": f"{short(views)} views{when}",
              "note": " · ".join(x for x in (sn.get("channelTitle"), _dur(_iso_secs((v.get("contentDetails") or {}).get("duration")))) if x)})
    return r


def _youtube_by_api(k, ask):
    api = "https://www.googleapis.com/youtube/v3"
    region = quote(ask["region"], safe="")
    if not ask["direction"].strip():
        cats = TYPE_CATEGORIES.get(ask["type"], ["27"]) if ask["type"] else ["27", "24"]

        def chart(c):
            try:
                return json.loads(_get(f"{api}/videos?part=snippet,statistics,contentDetails&chart=mostPopular&regionCode={region}&videoCategoryId={c}&maxResults=25&key={k}")).get("items") or []
            except Exception:
                return []   # some categories have no chart in some countries
        with ThreadPoolExecutor(len(cats)) as ex:
            lists = list(ex.map(chart, cats))
        return [x for x in (_yt_raw(v, " · most popular now") for l in lists for v in l) if x]
    after = _iso(_now_ms() - 30 * DAY)
    s = json.loads(_get(f"{api}/search?part=id&type=video&order=viewCount&maxResults=25&publishedAfter={after}&regionCode={region}&q={quote(ask['direction'], safe='')}&key={k}"))
    ids = [i.get("id", {}).get("videoId") for i in s.get("items") or [] if (i.get("id") or {}).get("videoId")]
    if not ids:
        return []
    v = json.loads(_get(f"{api}/videos?part=snippet,statistics,contentDetails&id={','.join(ids)}&key={k}"))
    return [x for x in (_yt_raw(i, " this month") for i in v.get("items") or []) if x]


def _youtube(ask):
    k = key("YOUTUBE_API_KEY")
    if k:
        return {"items": _kept("youtube-api", ask, lambda: _youtube_by_api(k, ask)), "note": "YouTube Data API"}
    if not YTDLP:
        raise RuntimeError("no YOUTUBE_API_KEY and no yt-dlp")
    qs = [ask["direction"].strip()] if ask["direction"].strip() else TYPE_QUERIES.get(ask["type"], ANY_QUERIES) if ask["type"] else ANY_QUERIES

    def one(q):
        try:
            return _kept("youtube-ytdlp", q, lambda: _youtube_by_ytdlp(q))
        except Exception:
            return []
    with ThreadPoolExecutor(len(qs)) as ex:
        lists = list(ex.map(one, qs))
    seen, items = set(), []
    for x in (x for l in lists for x in l):
        if x["url"] not in seen:
            seen.add(x["url"])
            items.append(x)
    return {"items": items, "note": "yt-dlp, no key"}


def _traffic(s):
    d = re.sub(r"[^\d]", "", s)
    return int(d) if d else 0


def parse_google_trends(xml, region):
    out = []
    for it in re.findall(r"<item>([\s\S]*?)</item>", xml):
        title, n = _tag(it, "title"), _traffic(_tag(it, "ht:approx_traffic"))
        news, link = _tag(it, "ht:news_item_title"), _tag(it, "ht:news_item_url")
        pub = _parse_ms(_tag(it, "pubDate"))
        r = {"source": "google-trends", "title": title,
             "url": link or f"https://trends.google.com/trends/explore?q={quote(title, safe='')}&geo={region}"}
        if pub is not None:
            r["published"] = _iso(pub)
        r.update({"metric": n, "label": f"{_tag(it, 'ht:approx_traffic') or '?'} searches today"})
        if news:
            r["note"] = news
        if title:
            out.append(r)
    return out


def _google_trends(ask):
    return _kept("google-trends", ask["region"], lambda: parse_google_trends(
        _get(f"https://trends.google.com/trending/rss?geo={quote(ask['region'], safe='')}").decode("utf-8", "replace"), ask["region"]))


WIKI_NOISE = re.compile(r"^(Main_Page|Special:|Wikipedia:|Portal:|File:|Help:|Talk:|Category:|Template:|User:|-$|Undefined$|XXX|Pornhub|XHamster|Xvideos|Cleopatra_\(film\))", re.I)
_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sept", "Oct", "Nov", "Dec"]   # en-GB's short months


def _day_label(day):
    """new Date(day).toLocaleDateString("en-GB", {day: "numeric", month: "short"}): midnight UTC, shown in local time."""
    d = datetime.fromisoformat(day).replace(tzinfo=timezone.utc).astimezone()
    return f"{d.day} {_MONTHS[d.month - 1]}"


def parse_wikipedia(j, day):
    items = (j or {}).get("items") or [{}]
    arts = (items[0] or {}).get("articles") or []
    return [{"source": "wikipedia", "title": a["article"].replace("_", " "), "url": f"https://en.wikipedia.org/wiki/{quote(a['article'], safe='')}",
             "published": f"{day}T12:00:00Z", "metric": a["views"], "label": f"{short(a['views'])} reads on {_day_label(day)}"}
            for a in arts if not WIKI_NOISE.match(a["article"])][:60]


def _wikipedia():
    # yesterday's list appears during the day; fall back a day if it isn't out yet
    for back in (1, 2):
        day = _iso(_now_ms() - back * DAY)[:10]
        try:
            return _kept("wikipedia", day, lambda: parse_wikipedia(json.loads(_get(
                f"https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access/{day.replace('-', '/')}")), day))
        except Exception:
            if back == 2:
                raise
    return []


def _hacker_news(ask):
    since = math.floor((_now_ms() - 30 * DAY) / 1000)

    def fetch():
        j = json.loads(_get(f"https://hn.algolia.com/api/v1/search?query={quote(ask['direction'], safe='')}&tags=story&hitsPerPage=25&numericFilters=created_at_i>{since}"))
        out = []
        for h in j.get("hits") or []:
            if h.get("title") and (h.get("points") or 0) > 5:
                r = {"source": "hacker-news", "title": h["title"], "url": f"https://news.ycombinator.com/item?id={h['objectID']}"}
                if h.get("created_at") is not None:
                    r["published"] = h["created_at"]
                r.update({"metric": h.get("points") or 0, "label": f"{h.get('points')} points, {h.get('num_comments') or 0} comments"})
                if h.get("url"):
                    r["note"] = re.sub(r"^www\.", "", urlsplit(h["url"]).hostname or "")
                out.append(r)
        return out
    return _kept("hacker-news", ask["direction"], fetch)


# ---------- scoring and clusters ----------

def score_signals(raw, direction, now=None):
    """Score each signal within its own source: its rank by number, how fresh it is (half-life ~3 weeks), and, when
    there's a direction, how near it is to it."""
    now = _now_ms() if now is None else now
    by = {}
    for r in raw:
        by.setdefault(r["source"], []).append(r)
    out = []
    for lst in by.values():
        srt = sorted(lst, key=lambda r: -r["metric"])
        for i, r in enumerate(srt):
            rank = 1 - i / max(1, len(srt))
            pub = _parse_ms(r.get("published")) if r.get("published") else None
            age = max(0, (now - pub) / DAY) if pub is not None else 7
            fresh = 0.5 ** (age / 21)
            near = 0.35 + relevance(f"{r['title']} {r.get('note') or ''}", direction) if direction.strip() else 1
            out.append({**r, "score": to_fixed(rank * (0.25 + 0.75 * fresh) * min(1, near), 4)})
    out.sort(key=lambda s: -s["score"])
    return out


def cluster(signals, mx=45):
    """The same story in several places becomes one cluster: two titles match when they share at least two meaningful
    words, and those are at least half of the shorter title's. A cluster matches on its first title only."""
    groups = []

    def same(a, b):
        shared = sum(1 for x in a if x in b)
        small = min(len(a), len(b))
        return shared >= 2 and shared / small >= 0.5
    for s in signals:
        w = words(s["title"])
        g = next((g for g in groups if same(w, g["w"])), None)
        if g:
            g["signals"].append(s)
        else:
            groups.append({"w": w, "signals": [s]})
    out = []
    for i, g in enumerate(groups):
        sources = list(dict.fromkeys(s["source"] for s in g["signals"]))
        best = max(s["score"] for s in g["signals"])
        score = best * (1 + 0.35 * (len(sources) - 1)) + 0.05 * min(4, len(g["signals"]) - 1)
        out.append({"id": f"c{i + 1}", "title": g["signals"][0]["title"], "score": to_fixed(score, 4), "sources": sources, "signals": g["signals"][:5]})
    out.sort(key=lambda c: -c["score"])
    return out[:mx]


# ---------- all together ----------

def gather_trends(ask, on_status=lambda s: None):
    """Ask every source at once. on_status hears each source start, finish, fail or be skipped."""
    status = [{**s, "state": "waiting"} for s in SOURCES]
    lock = threading.Lock()

    def set_(sid, change):
        with lock:
            next(s for s in status if s["id"] == sid).update(change)
            snap = [dict(s) for s in status]
        on_status(snap)
    jobs = {
        "youtube": lambda: _youtube(ask),
        "google-trends": lambda: {"items": _google_trends(ask), "note": ask["region"]},
        "wikipedia": lambda: {"items": _wikipedia(), "note": "English Wikipedia"},
        "hacker-news": (lambda: {"items": _hacker_news(ask)}) if ask["direction"].strip() else "only with a direction",
    }
    found = {}

    def one(sid):
        job = jobs[sid]
        if isinstance(job, str):
            return set_(sid, {"state": "skipped", "note": job})
        t0 = time.monotonic()
        set_(sid, {"state": "running"})
        try:
            r = job()
            found[sid] = r["items"]
            set_(sid, {"state": "done", "count": len(r["items"]), "ms": int((time.monotonic() - t0) * 1000), **({"note": r["note"]} if r.get("note") else {})})
        except Exception as x:
            set_(sid, {"state": "failed", "ms": int((time.monotonic() - t0) * 1000), "note": str(x)[:120]})
    with ThreadPoolExecutor(len(SOURCES)) as ex:
        list(ex.map(one, [s["id"] for s in SOURCES]))
    raw = [x for s in SOURCES for x in found.get(s["id"], [])]
    return {"clusters": cluster(score_signals(raw, ask["direction"])), "sources": status}


def clusters_for_prompt(clusters):
    """The clusters in a few lines each, for the AI's prompt."""
    return "\n".join(f"{c['id']} ({' + '.join(c['sources'])}, score {fixed_str(c['score'], 2)})\n" +
                     "\n".join(f"  - [{s['source']}] {s['title']} — {s['label']}{' — ' + s['note'] if s.get('note') else ''} — {s['url']}" for s in c["signals"][:3])
                     for c in clusters)
