// SPDX-License-Identifier: GPL-3.0-or-later
// "Surprise me": ideas for a new project from what's trending. A run asks the trend sources (trends.ts), then gives
// Loranze AI what the user is after, the types of video, and the clusters; it answers with idea cards in a
// `loranze-ideas` block. Asking again ("more like the second", "for kids") resumes the same AI session.
//
//   ~/Loranze/ideas/<run>/run.json       the run as the studio shows it (IdeasRun)
//   ~/Loranze/ideas/<run>/trends.json    the clusters the AI was given
//   ~/Loranze/ideas/<run>/agent/session  the AI's session
//
// Runs happen before any project exists, so they live in the studio's own folder, not a project's.
import { randomBytes } from "node:crypto";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { runTurn, type Turn } from "@loranze/agent";
import { home, listVideoTypes, readJson, writeJson } from "./projects.ts";
import { broadcast } from "./shots.ts";
import { clustersForPrompt, defaultRegion, gatherTrends, SOURCES } from "./trends.ts";
import type { IdeaCard, IdeasAsk, IdeasRun, TrendCluster } from "./types.ts";

export const ideasDir = () => path.join(home(), "ideas");
const runDir = (id: string) => {
  if (!/^i[0-9a-z-]+$/.test(id)) throw new Error("bad ideas run");
  return path.join(ideasDir(), id);
};
const save = (r: IdeasRun) => { writeJson(path.join(runDir(r.id), "run.json"), r); broadcast({ type: "ideas", run: r }); };
/** The runs at work: the run itself (so a stop and the work change the same one), its AI turn, and whether it was stopped. */
const running = new Map<string, { run: IdeasRun; turn: Turn | null; stopped: boolean }>();

const text = (v: unknown, n: number) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const PLATFORMS = ["YouTube", "Shorts", "TikTok", "Instagram", "Facebook", "LinkedIn"];

/** What the user asked, cleaned: a known type or none, short text, known platforms, a two-letter country. */
export async function cleanAsk(a: unknown): Promise<IdeasAsk> {
  const x = (a && typeof a === "object" ? a : {}) as Record<string, unknown>;
  const types = new Set(listVideoTypes().map((t) => t.id));
  const region = typeof x.region === "string" && /^[A-Z]{2}$/.test(x.region) ? x.region : await defaultRegion();
  return {
    type: typeof x.type === "string" && types.has(x.type) ? x.type : null,
    audience: text(x.audience, 80) || null,
    direction: text(x.direction, 200),
    platforms: (Array.isArray(x.platforms) ? x.platforms : []).filter((p): p is string => PLATFORMS.includes(p as string)),
    region,
  };
}

/** What they asked, in a line, for the conversation: "Explainers · for kids · on space · for Shorts, Facebook · trends in IN" */
export function askLine(a: IdeasAsk, typeName?: string): string {
  return [typeName ? `${typeName} ideas` : "Ideas of any type", a.audience && `for ${a.audience.toLowerCase()}`, a.direction && `about ${a.direction}`,
    a.platforms.length && `for ${a.platforms.join(", ")}`, `trends in ${a.region}`].filter(Boolean).join(" · ");
}

/** The ideas in the AI's answer (its last `loranze-ideas` block), checked; null if it wrote none. */
export function ideasFrom(answer: string, types: { id: string; length: number }[]): IdeaCard[] | null {
  const blocks = [...answer.matchAll(/```loranze-ideas\s*\n([\s\S]*?)```/g)];
  if (!blocks.length) return null;
  let j: { ideas?: unknown[] };
  try { j = JSON.parse(blocks.at(-1)![1]!); } catch { return null; }
  const known = new Map(types.map((t) => [t.id, t]));
  const n = (v: unknown) => Math.max(1, Math.min(5, Math.round(Number(v) || 3)));
  const seen = new Set<string>();
  return (Array.isArray(j.ideas) ? j.ideas : []).slice(0, 16).flatMap((raw, i): IdeaCard[] => {
    const c = (raw ?? {}) as Record<string, any>;
    const title = text(c.title, 140), idea = String(c.idea ?? "").trim().slice(0, 2000);
    if (!title || !idea) return [];
    const type = known.has(c.type) ? String(c.type) : types[0]?.id ?? "explainer";
    let id = String(c.id ?? "").toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || `idea-${i + 1}`;
    while (seen.has(id)) id += "-2";
    seen.add(id);
    const secs = Math.round(Number(c.seconds) || known.get(type)?.length || 60);
    return [{
      id, title, idea, type, seconds: Math.max(15, Math.min(600, secs)),
      angle: text(c.angle, 300), audience: text(c.audience, 120), why: text(c.why, 400),
      scores: { hook: n(c.scores?.hook), fit: n(c.scores?.fit ?? c.scores?.style), demand: n(c.scores?.demand) },
      evidence: (Array.isArray(c.evidence) ? c.evidence : []).slice(0, 4).flatMap((e: any) => {
        const url = String(e?.url ?? "");
        return /^https?:\/\/[^\s]+$/.test(url) ? [{ source: text(e.source, 30) || "Web", label: text(e.label, 160), url }] : [];
      }),
    }];
  });
}
/** The AI's words without the block, as plain text: links become their words, no bold or headings. */
export const plainSay = (s: string) => s.replace(/```loranze-ideas[\s\S]*?(```|$)/g, "")
  // a list of sources or checks after its words: the cards carry them already
  .replace(/\n\s*(?:\*\*)?(?:sources|what i checked|references)[^\n]*:[\s\S]*$/i, "")
  .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").replace(/\*\*|__|^#+\s*/gm, "").replace(/\*([^*\n]+)\*/g, "$1").replace(/^\s*[-*]\s+/gm, "").replace(/\n{3,}/g, "\n\n").trim();

function prompt(ask: IdeasAsk, clusters: TrendCluster[], message: string | null): string {
  if (message) return `The user says: ${message}`;
  const types = listVideoTypes().map((t) => `- ${t.id}: ${t.name} (${t.length} s usually): ${t.about}`).join("\n");
  const want = [
    `Type of video: ${ask.type ?? "any (choose the best type for each idea)"}`,
    `Who it's for: ${ask.audience ?? "not said"}`,
    `Direction: ${ask.direction || "none: surprise them"}`,
    `Where it will go: ${ask.platforms.join(", ") || "not said"}`,
    `Their country: ${ask.region}`,
    `Today: ${new Date().toISOString().slice(0, 10)}`,
  ].join("\n");
  return `What they're after:\n${want}\n\nThe types of video:\n${types}\n\nWhat's doing well right now (${clusters.length} clusters, best first):\n` +
    (clusters.length ? clustersForPrompt(clusters) : "(no source answered: rely on your own searches)") +
    "\n\nSuggest the ideas.";
}

/** One AI turn on a run: its steps go to the screen; its ideas replace the cards. */
/** How many ideas a run can hold, all "more" added up. */
export const MAX_IDEAS = 60;
/** Add new ideas after the old: ids made unique, nothing past MAX_IDEAS. */
export function appendIdeas(old: IdeaCard[], add: IdeaCard[]): IdeaCard[] {
  const ids = new Set(old.map((c) => c.id)), titles = new Set(old.map((c) => c.title.toLowerCase()));
  const fresh = add.filter((c) => !titles.has(c.title.toLowerCase())).map((c) => {
    let id = c.id;
    while (ids.has(id)) id += "-2";
    ids.add(id);
    return { ...c, id };
  });
  return [...old, ...fresh].slice(0, MAX_IDEAS);
}

/** `add`: the answer's ideas go after the ones shown (More ideas) instead of replacing them. */
function think(r: IdeasRun, clusters: TrendCluster[], message: string | null, add = false) {
  const job = running.get(r.id);
  if (!job || job.stopped) { r.phase = "stopped"; save(r); running.delete(r.id); return; }
  r.phase = "thinking"; r.steps = []; r.error = undefined; save(r);
  const types = listVideoTypes();
  job.turn = runTurn({
    cwd: runDir(r.id), prompt: prompt(r.ask, clusters, message), mode: "ideas", videoType: r.ask.type,
    onEvent: (ev) => {
      if (ev.type === "step") {
        r.steps = [...r.steps, ev.say].slice(-30);
        const last = r.log.at(-1);
        if (last) last.steps = [...(last.steps ?? []), ev.say].slice(-80);
        save(r);
      }
      else if (ev.type === "done") {
        running.delete(r.id);
        if (ev.usage) { r.spent.input += ev.usage.input + ev.usage.cacheRead + ev.usage.cacheWrite; r.spent.output += ev.usage.output; r.spent.turns += ev.usage.turns; }
        r.spent.usd += ev.cost ?? 0; r.spent.ms += ev.ms;
        const turn = r.log.at(-1);
        if (turn) turn.ms = ev.ms;
        const ideas = ideasFrom(ev.text, types);
        r.say = plainSay(ev.text).slice(0, 1200);
        const last = r.log.at(-1);
        if (last && !last.ai) last.ai = r.say || (ideas?.length ? `Here are ${ideas.length} ideas.` : "");
        if (ideas?.length) { r.ideas = add ? appendIdeas(r.ideas, ideas) : ideas; r.phase = "done"; }
        else { r.phase = r.ideas.length ? "done" : "error"; if (!r.ideas.length) r.error = "Loranze AI answered without ideas. Try again."; }
        save(r);
      } else if (ev.type === "error") {
        running.delete(r.id);
        r.phase = ev.stopped ? "stopped" : "error";
        r.error = ev.stopped ? undefined : ev.message;
        save(r);
      }
    },
  });
}

/** Start a run: the sources first (each one's progress shown), then Loranze AI. Answers at once with the run. */
export async function startIdeas(b: { ask?: unknown }): Promise<IdeasRun> {
  const ask = await cleanAsk(b.ask);
  const id = `i${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${randomBytes(3).toString("hex")}`;
  const r: IdeasRun = { id, created: new Date().toISOString(), ask, phase: "sources", sources: SOURCES.map((s) => ({ ...s, state: "waiting" })),
    clusters: 0, steps: [], ideas: [], say: "", log: [{ you: askLine(ask, listVideoTypes().find((t) => t.id === ask.type)?.name), at: new Date().toISOString() }], spent: { usd: 0, ms: 0, input: 0, output: 0, turns: 0 } };
  running.set(id, { run: r, turn: null, stopped: false });
  save(r);
  void (async () => {
    try {
      const { clusters, sources } = await gatherTrends(ask, (s) => { r.sources = s; if (r.phase === "sources") save(r); });
      r.sources = sources; r.clusters = clusters.length;
      r.top = clusters.slice(0, 15).map((c) => { const s = c.signals[0]!; return { title: s.title, source: SOURCES.find((x) => x.id === s.source)?.name ?? s.source, label: s.label, url: s.url, also: c.sources.length - 1 }; });
      writeJson(path.join(runDir(id), "trends.json"), clusters);
      think(r, clusters, null);
    } catch (x) {
      running.delete(id); r.phase = "error"; r.error = (x as Error).message; save(r);
    }
  })();
  return r;
}

/** Ask again on a run: more like one, another angle… (the same AI session, the same trends). */
/** Ask again on a run. `add`: n more ideas, new ones only, added after the ones shown (the More ideas tile). */
export function moreIdeas(id: string, b: { message?: unknown; add?: unknown }): IdeasRun {
  const r = readJson<IdeasRun>(path.join(runDir(id), "run.json"));
  if (!r) throw new Error("no such ideas run");
  if (running.has(id)) throw new Error("Loranze AI is still working on these ideas.");
  const add = Math.max(0, Math.min(10, Math.round(Number(b.add) || 0)));
  if (add && r.ideas.length >= MAX_IDEAS) throw new Error(`That's ${MAX_IDEAS} ideas already: start a new search for others.`);
  const message = add
    ? `Suggest ${add} MORE ideas, new ones: different from every idea so far (other trends, other angles, other types where it fits). ` +
      `In the loranze-ideas block send ONLY the ${add} new ideas; Loranze adds them after the others.`
    : String(b.message ?? "").trim().slice(0, 2000);
  if (!message) throw new Error("Say what you'd like instead.");
  r.log = [...(r.log ?? []), { you: add ? `${add} more ideas, please` : message, at: new Date().toISOString() }];
  running.set(id, { run: r, turn: null, stopped: false });
  think(r, readJson<TrendCluster[]>(path.join(runDir(id), "trends.json"), []), message, add > 0);
  return r;
}

export function stopIdeas(id: string) {
  const job = running.get(id);
  if (!job) return { ok: true };
  job.stopped = true;
  if (job.turn) job.turn.stop();
  // still asking the sources: show it stopped now; the AI won't start
  else { job.run.phase = "stopped"; save(job.run); }
  return { ok: true };
}

/** The newest run (to show again when the panel opens), or null. A run left running by a stopped Loranze is marked stopped. */
export function latestIdeas(): IdeasRun | null {
  if (!existsSync(ideasDir())) return null;
  const last = readdirSync(ideasDir()).filter((d) => /^i\d{8}-/.test(d)).sort((a, b) => {
    const ra = readJson<IdeasRun>(path.join(ideasDir(), a, "run.json")), rb = readJson<IdeasRun>(path.join(ideasDir(), b, "run.json"));
    return String(rb?.created).localeCompare(String(ra?.created));
  })[0];
  const r = last ? readJson<IdeasRun>(path.join(ideasDir(), last, "run.json")) : null;
  if (r && (r.phase === "sources" || r.phase === "thinking") && !running.has(r.id)) { r.phase = "stopped"; writeJson(path.join(runDir(r.id), "run.json"), r); }
  // runs from before the research log kept its top trends: from the trends it was given
  if (r && !r.top) r.top = readJson<TrendCluster[]>(path.join(runDir(r.id), "trends.json"), []).slice(0, 15).map((c) => { const s = c.signals[0]!; return { title: s.title, source: SOURCES.find((x) => x.id === s.source)?.name ?? s.source, label: s.label, url: s.url, also: c.sources.length - 1 }; });
  if (r) { r.say = plainSay(r.say); r.log = (r.log ?? []).map((t) => (t.ai ? { ...t, ai: plainSay(t.ai) } : t)); }
  return running.get(r?.id ?? "")?.run ?? r;
}

/** For the questions: the default country. */
export async function ideasDefaults() { return { region: await defaultRegion() }; }
