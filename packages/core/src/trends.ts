// SPDX-License-Identifier: GPL-3.0-or-later
// What is doing well right now, for "Surprise me": a few public sources searched together, each thing scored within
// its own source (by its number, how fresh it is, how near it is to what the user asked), and the same story seen in
// several places merged into one cluster. The idea comes from mvanhorn/last30days-skill (MIT); the code is Loranze's.
//
//   YouTube        this month's most viewed for a search: the YouTube Data API with YOUTUBE_API_KEY (~/Loranze/.env),
//                  else yt-dlp if it is installed; most popular by category with the key and no direction
//   Google Trends  the public "Trending now" feed for the country
//   Wikipedia      yesterday's most read articles (Wikimedia's pageviews API)
//   Hacker News    the last 30 days' stories on the direction (Algolia), when there is a direction
//
// Requests carry only the search words, the country and a generic client name: nothing about the user. Answers are
// kept 6 hours in ~/Loranze/trends/, so asking again is quick and free. A source that fails is reported, never fatal.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import { key } from "@loranze/audio";
import { home, readJson, writeJson } from "./projects.ts";
import type { IdeasAsk, SourceStatus, TrendCluster, TrendSignal, TrendSourceId } from "./types.ts";

const UA = "Loranze/0.1 (open-source animation studio)";
const KEEP_MS = 6 * 3600_000;
const DAY = 86_400_000;

export const SOURCES: { id: TrendSourceId; name: string }[] = [
  { id: "youtube", name: "YouTube" },
  { id: "google-trends", name: "Google Trends" },
  { id: "wikipedia", name: "Wikipedia" },
  { id: "hacker-news", name: "Hacker News" },
];

// ---------- small helpers ----------

/** 8 500 000 → "8.5M" */
export function short(n: number): string {
  const f = (x: number, u: string) => `${x >= 100 ? Math.round(x) : Number(x.toFixed(1))}${u}`;
  return n >= 1e9 ? f(n / 1e9, "B") : n >= 1e6 ? f(n / 1e6, "M") : n >= 1e3 ? f(n / 1e3, "K") : String(Math.round(n));
}
const STOP = new Set("the and for with that this from what why how who are was were will your you about into than then them they their there these those have has had not but can all any its it's our out over under more most very just like when where which while been being also only some such each other after before because explained explain video videos shorts short".split(" "));
/** The words that carry meaning, for matching: lowercase, 4+ letters (or numbers), no filler. */
export function words(s: string): Set<string> {
  return new Set(s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "").split(/[^a-z0-9]+/).filter((w) => (w.length >= 4 || /^\d{2,}$/.test(w)) && !STOP.has(w)));
}
/** How much of the direction a title touches: 0..1 */
export function relevance(title: string, direction: string): number {
  const d = words(direction);
  if (!d.size) return 0;
  const t = words(title);
  let hit = 0;
  for (const w of d) if (t.has(w) || [...t].some((x) => x.startsWith(w) || w.startsWith(x))) hit++;
  return hit / d.size;
}
const decode = (s: string) => s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1").replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&").trim();
const tag = (xml: string, name: string) => { const m = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(xml); return m ? decode(m[1]) : ""; };

async function get(url: string, { ms = 9000, headers = {} as Record<string, string> } = {}): Promise<Response> {
  const r = await fetch(url, { headers: { "user-agent": UA, ...headers }, signal: AbortSignal.timeout(ms) });
  if (!r.ok) throw new Error(`answered ${r.status}`);
  return r;
}
/** A source's answer, kept 6 hours: ~/Loranze/trends/<day>/<name>-<hash>.json */
async function kept<T>(name: string, params: unknown, fetcher: () => Promise<T>): Promise<T> {
  const day = new Date().toISOString().slice(0, 10);
  const f = path.join(home(), "trends", day, `${name}-${createHash("sha1").update(JSON.stringify(params)).digest("hex").slice(0, 12)}.json`);
  const k = readJson<{ at: number; value: T }>(f);
  if (k && Date.now() - k.at < KEEP_MS) return k.value;
  const value = await fetcher();
  try { writeJson(f, { at: Date.now(), value }); } catch { /* only a cache */ }
  return value;
}
function run(bin: string, args: string[], timeout: number): Promise<string> {
  return new Promise((res, rej) => execFile(bin, args, { timeout, maxBuffer: 32 << 20 }, (e, out) => (e ? rej(new Error(e.killed ? "took too long" : "failed")) : res(String(out)))));
}
const YTDLP = [process.env.LORANZE_YTDLP, "/opt/homebrew/bin/yt-dlp", "/usr/local/bin/yt-dlp"].find((p) => p && existsSync(p)) ?? null;
export const ytdlp = () => YTDLP;

/** The Mac's country (AppleLocale "en_IN" → "IN"), else the locale's, else US. */
export async function defaultRegion(): Promise<string> {
  try {
    const out = await run("defaults", ["read", "-g", "AppleLocale"], 2000);
    const m = /_([A-Z]{2})/.exec(out);
    if (m) return m[1]!;
  } catch { /* not a Mac */ }
  const m = /-([A-Z]{2})\b/.exec(Intl.DateTimeFormat().resolvedOptions().locale);
  return m?.[1] ?? "US";
}

// ---------- the sources: each returns its signals, best first, unscored ----------

type Raw = Omit<TrendSignal, "score">;
/** What to search YouTube for when the user gave no direction: what each type of video looks like on YouTube. */
const TYPE_QUERIES: Record<string, string[]> = {
  explainer: ["explained", "how does it work"],
  "story-short": ["animated story", "true story"],
  "character-comedy": ["funny animation", "comedy sketch"],
  documentary: ["documentary", "untold story"],
  cinematic: ["short film", "animated short film"],
  "product-promo": ["product launch", "unboxing"],
  animation: ["animation", "2d animation"],
};
const anyQueries = ["explained", "true story", "animation"];
/** YouTube category ids for "most popular", per type (with the key). */
const TYPE_CATEGORIES: Record<string, string[]> = {
  explainer: ["27", "28"], "story-short": ["24", "1"], "character-comedy": ["23", "1"], documentary: ["27", "22"],
  cinematic: ["1"], "product-promo": ["28", "26"], animation: ["1"],
};
/** YouTube's search filter: uploaded this month, sorted by views. */
const THIS_MONTH_BY_VIEWS = "CAMSAggE";

const dur = (s: number | undefined) => (s && s <= 60 ? "a Short" : s ? `${Math.round(s / 60)} min` : "");

async function youtubeByYtdlp(q: string): Promise<Raw[]> {
  const url = `https://www.youtube.com/results?search_query=${encodeURIComponent(q)}&sp=${THIS_MONTH_BY_VIEWS}`;
  const out = await run(YTDLP!, ["-J", "--flat-playlist", "--no-warnings", "--playlist-end", "20", url], 30_000);
  const j = JSON.parse(out) as { entries?: { title?: string; url?: string; id?: string; view_count?: number; duration?: number; channel?: string }[] };
  return (j.entries ?? []).filter((e) => e.title && (e.view_count ?? 0) > 0).map((e) => ({
    source: "youtube", title: e.title!, url: e.url || `https://www.youtube.com/watch?v=${e.id}`, metric: e.view_count!,
    label: `${short(e.view_count!)} views this month`, note: [e.channel, dur(e.duration)].filter(Boolean).join(" · "),
  }));
}

type YtVideo = { id: string; snippet?: { title?: string; channelTitle?: string; publishedAt?: string }; statistics?: { viewCount?: string }; contentDetails?: { duration?: string } };
const isoSecs = (d = "") => { const m = /PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?/.exec(d); return m ? (+(m[1] ?? 0)) * 3600 + (+(m[2] ?? 0)) * 60 + (+(m[3] ?? 0)) : 0; };
function ytRaw(v: YtVideo, when: string): Raw | null {
  const views = Number(v.statistics?.viewCount ?? 0);
  if (!v.snippet?.title || !views) return null;
  return { source: "youtube", title: v.snippet.title, url: `https://www.youtube.com/watch?v=${v.id}`, published: v.snippet.publishedAt, metric: views,
    label: `${short(views)} views${when}`, note: [v.snippet.channelTitle, dur(isoSecs(v.contentDetails?.duration))].filter(Boolean).join(" · ") };
}
async function youtubeByApi(k: string, ask: IdeasAsk): Promise<Raw[]> {
  const api = "https://www.googleapis.com/youtube/v3";
  const region = encodeURIComponent(ask.region);
  if (!ask.direction.trim()) {
    // what is most popular in the country now, in the categories that suit the type
    const cats = ask.type ? TYPE_CATEGORIES[ask.type] ?? ["27"] : ["27", "24"];
    const lists = await Promise.all(cats.map(async (c) => {
      try {
        const r = await get(`${api}/videos?part=snippet,statistics,contentDetails&chart=mostPopular&regionCode=${region}&videoCategoryId=${c}&maxResults=25&key=${k}`);
        return ((await r.json()) as { items?: YtVideo[] }).items ?? [];
      } catch { return []; }   // some categories have no chart in some countries
    }));
    return lists.flat().map((v) => ytRaw(v, " · most popular now")).filter((x): x is Raw => !!x);
  }
  const after = new Date(Date.now() - 30 * DAY).toISOString();
  const s = await get(`${api}/search?part=id&type=video&order=viewCount&maxResults=25&publishedAfter=${after}&regionCode=${region}&q=${encodeURIComponent(ask.direction)}&key=${k}`);
  const ids = (((await s.json()) as { items?: { id?: { videoId?: string } }[] }).items ?? []).map((i) => i.id?.videoId).filter(Boolean);
  if (!ids.length) return [];
  const v = await get(`${api}/videos?part=snippet,statistics,contentDetails&id=${ids.join(",")}&key=${k}`);
  return (((await v.json()) as { items?: YtVideo[] }).items ?? []).map((x) => ytRaw(x, " this month")).filter((x): x is Raw => !!x);
}

async function youtube(ask: IdeasAsk): Promise<{ items: Raw[]; note: string }> {
  const k = key("YOUTUBE_API_KEY");
  if (k) return { items: await kept("youtube-api", ask, () => youtubeByApi(k, ask)), note: "YouTube Data API" };
  if (!YTDLP) throw new Error("no YOUTUBE_API_KEY and no yt-dlp");
  const qs = ask.direction.trim() ? [ask.direction.trim()] : ask.type ? TYPE_QUERIES[ask.type] ?? anyQueries : anyQueries;
  const lists = await Promise.all(qs.map((q) => kept("youtube-ytdlp", q, () => youtubeByYtdlp(q)).catch(() => [] as Raw[])));
  const seen = new Set<string>();
  return { items: lists.flat().filter((x) => !seen.has(x.url) && !!seen.add(x.url)), note: "yt-dlp, no key" };
}

/** "200,000+" → 200000 */
const traffic = (s: string) => Number(s.replace(/[^\d]/g, "")) || 0;
export function parseGoogleTrends(xml: string, region: string): Raw[] {
  return [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(([, it]) => {
    const title = tag(it!, "title"), n = traffic(tag(it!, "ht:approx_traffic"));
    const news = tag(it!, "ht:news_item_title"), link = tag(it!, "ht:news_item_url");
    const pub = Date.parse(tag(it!, "pubDate"));
    return { source: "google-trends" as const, title, url: link || `https://trends.google.com/trends/explore?q=${encodeURIComponent(title)}&geo=${region}`,
      ...(Number.isFinite(pub) ? { published: new Date(pub).toISOString() } : {}), metric: n, label: `${tag(it!, "ht:approx_traffic") || "?"} searches today`, ...(news ? { note: news } : {}) };
  }).filter((x) => x.title);
}
async function googleTrends(ask: IdeasAsk): Promise<Raw[]> {
  return kept("google-trends", ask.region, async () => parseGoogleTrends(await (await get(`https://trends.google.com/trending/rss?geo=${encodeURIComponent(ask.region)}`)).text(), ask.region));
}

/** Pages that are always on top and say nothing about what people care about. */
const WIKI_NOISE = /^(Main_Page|Special:|Wikipedia:|Portal:|File:|Help:|Talk:|Category:|Template:|User:|-$|Undefined$|XXX|Pornhub|XHamster|Xvideos|Cleopatra_\(film\))/i;
export function parseWikipedia(j: unknown, day: string): Raw[] {
  const arts = (j as { items?: { articles?: { article: string; views: number }[] }[] })?.items?.[0]?.articles ?? [];
  return arts.filter((a) => !WIKI_NOISE.test(a.article)).slice(0, 60).map((a) => ({
    source: "wikipedia" as const, title: a.article.replace(/_/g, " "), url: `https://en.wikipedia.org/wiki/${encodeURIComponent(a.article)}`,
    published: `${day}T12:00:00Z`, metric: a.views, label: `${short(a.views)} reads on ${new Date(day).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`,
  }));
}
async function wikipedia(): Promise<Raw[]> {
  // yesterday's list appears during the day; fall back a day if it isn't out yet
  for (const back of [1, 2]) {
    const d = new Date(Date.now() - back * DAY), day = d.toISOString().slice(0, 10);
    try {
      return await kept("wikipedia", day, async () => parseWikipedia(await (await get(`https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access/${day.replace(/-/g, "/")}`)).json(), day));
    } catch (x) { if (back === 2) throw x; }
  }
  return [];
}

async function hackerNews(ask: IdeasAsk): Promise<Raw[]> {
  const since = Math.floor((Date.now() - 30 * DAY) / 1000);
  return kept("hacker-news", ask.direction, async () => {
    const r = await get(`https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(ask.direction)}&tags=story&hitsPerPage=25&numericFilters=created_at_i>${since}`);
    const j = (await r.json()) as { hits?: { objectID: string; title?: string; url?: string; points?: number; num_comments?: number; created_at?: string }[] };
    return (j.hits ?? []).filter((h) => h.title && (h.points ?? 0) > 5).map((h) => ({
      source: "hacker-news" as const, title: h.title!, url: `https://news.ycombinator.com/item?id=${h.objectID}`, published: h.created_at,
      metric: h.points ?? 0, label: `${h.points} points, ${h.num_comments ?? 0} comments`, ...(h.url ? { note: new URL(h.url).hostname.replace(/^www\./, "") } : {}),
    }));
  });
}

// ---------- scoring and clusters ----------

/**
 * Score each signal within its own source: its rank by number (a source's numbers aren't comparable with
 * another's), how fresh it is (half-life ~3 weeks), and, when there's a direction, how near it is to it.
 */
export function scoreSignals(raw: Raw[], direction: string, now = Date.now()): TrendSignal[] {
  const by = new Map<TrendSourceId, Raw[]>();
  for (const r of raw) by.set(r.source, [...(by.get(r.source) ?? []), r]);
  const out: TrendSignal[] = [];
  for (const list of by.values()) {
    const sorted = [...list].sort((a, b) => b.metric - a.metric);
    sorted.forEach((r, i) => {
      const rank = 1 - i / Math.max(1, sorted.length);
      const age = r.published ? Math.max(0, (now - Date.parse(r.published)) / DAY) : 7;
      const fresh = Math.pow(0.5, age / 21);
      const near = direction.trim() ? 0.35 + relevance(`${r.title} ${r.note ?? ""}`, direction) : 1;
      out.push({ ...r, score: Number((rank * (0.25 + 0.75 * fresh) * Math.min(1, near)).toFixed(4)) });
    });
  }
  return out.sort((a, b) => b.score - a.score);
}

/**
 * The same story in several places becomes one cluster: two titles match when they share at least two meaningful
 * words, and those are at least half of the shorter title's ("Michael Caine" and "Michael Caine dies at 93").
 * A cluster matches on its first title only, so it can't drift from story to story.
 */
export function cluster(signals: TrendSignal[], max = 45): TrendCluster[] {
  const groups: { w: Set<string>; signals: TrendSignal[] }[] = [];
  const same = (a: Set<string>, b: Set<string>) => {
    let shared = 0;
    for (const x of a) if (b.has(x)) shared++;
    const small = Math.min(a.size, b.size);
    return shared >= 2 && shared / small >= 0.5;
  };
  for (const s of signals) {
    const w = words(s.title);
    const g = groups.find((g) => same(w, g.w));
    if (g) g.signals.push(s); else groups.push({ w, signals: [s] });
  }
  return groups.map((g, i) => {
    const sources = [...new Set(g.signals.map((s) => s.source))];
    const best = Math.max(...g.signals.map((s) => s.score));
    // seen in more places, more demand
    const score = best * (1 + 0.35 * (sources.length - 1)) + 0.05 * Math.min(4, g.signals.length - 1);
    return { id: `c${i + 1}`, title: g.signals[0]!.title, score: Number(score.toFixed(4)), sources, signals: g.signals.slice(0, 5) };
  }).sort((a, b) => b.score - a.score).slice(0, max);
}

// ---------- all together ----------

/**
 * Ask every source at once. `onStatus` hears each source start, finish, fail or be skipped. A source that fails or
 * has nothing doesn't stop the others.
 */
export async function gatherTrends(ask: IdeasAsk, onStatus: (s: SourceStatus[]) => void = () => {}): Promise<{ clusters: TrendCluster[]; sources: SourceStatus[] }> {
  const status: SourceStatus[] = SOURCES.map((s) => ({ ...s, state: "waiting" }));
  const set = (id: TrendSourceId, p: Partial<SourceStatus>) => { Object.assign(status.find((s) => s.id === id)!, p); onStatus(status.map((s) => ({ ...s }))); };
  const jobs: Record<TrendSourceId, (() => Promise<{ items: Raw[]; note?: string }>) | string> = {
    youtube: () => youtube(ask),
    "google-trends": async () => ({ items: await googleTrends(ask), note: ask.region }),
    wikipedia: async () => ({ items: await wikipedia(), note: "English Wikipedia" }),
    "hacker-news": ask.direction.trim() ? async () => ({ items: await hackerNews(ask) }) : "only with a direction",
  };
  const all: Raw[] = [];
  await Promise.all(SOURCES.map(async ({ id }) => {
    const job = jobs[id];
    if (typeof job === "string") return set(id, { state: "skipped", note: job });
    const t0 = Date.now();
    set(id, { state: "running" });
    try {
      const { items, note } = await job();
      all.push(...items);
      set(id, { state: "done", count: items.length, ms: Date.now() - t0, ...(note ? { note } : {}) });
    } catch (x) {
      set(id, { state: "failed", ms: Date.now() - t0, note: (x as Error).message.slice(0, 120) });
    }
  }));
  return { clusters: cluster(scoreSignals(all, ask.direction)), sources: status };
}

/** The clusters in a few lines each, for the AI's prompt. */
export function clustersForPrompt(clusters: TrendCluster[]): string {
  return clusters.map((c) => `${c.id} (${c.sources.join(" + ")}, score ${c.score.toFixed(2)})\n` +
    c.signals.slice(0, 3).map((s) => `  - [${s.source}] ${s.title} — ${s.label}${s.note ? ` — ${s.note}` : ""} — ${s.url}`).join("\n")).join("\n");
}
