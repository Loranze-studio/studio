// SPDX-License-Identifier: GPL-3.0-or-later
// production/: what is being made for a project, kept in the project folder (docs/PROJECT_FORMAT.md), so it is true
// after a restart and the same for every panel. Nothing here drives the work: it listens to what the stages already
// tell the studio and writes it down.
//   production/state.json    what's running now (with its progress), the last finished work, and the totals: the AI's
//                            tokens, turns, time and money (all, per stage, per model), the voice's characters,
//                            Blender's render time
//   production/events.jsonl  one line per thing that happened, oldest first: each AI step with its tool, and each end
//                            with how it ended, how long it took and what the AI used
// Observability must never break production: every write here swallows its own errors.
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readFileSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { listProjects, projectPath, readJson, readProject, writeJson } from "./projects.ts";
import { broadcast, currentView, followAll, heldBy } from "./shots.ts";
import { stageStatus } from "./story.ts";
import type { ActivityPage, AiUsage, DashboardProject, Production, ProductionEvent, ProductionState, Spent, Stage, StudioEvent, Work, WorkKind, WorkStatus } from "./types.ts";

const RECENT = 30;      // finished work kept in state.json
const EVENTS = 80;      // events returned to the board
const dirOf = (p: string) => path.join(projectPath(p), "production");
const stateFile = (p: string) => path.join(dirOf(p), "state.json");
const eventsFile = (p: string) => path.join(dirOf(p), "events.jsonl");
const now = () => new Date().toISOString();
const mtime = (f: string) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
const noSpend = (): Spent => ({
  ai_usd: 0, ai: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, webSearches: 0, turns: 0, apiMs: 0, usd: 0, aiTurns: 0, ms: 0 },
  byStage: {}, byModel: {}, tools: {}, voice: { characters: 0, lines: 0 }, render: { runs: 0, shots: 0, ms: 0 },
});
const empty = (): ProductionState => ({ updated: now(), running: [], recent: [], spent: noSpend() });

export function readState(p: string): ProductionState {
  const s = readJson<Partial<ProductionState>>(stateFile(p), {});
  // older state.json files kept only ai_usd: the rest starts at zero
  const sp = { ...noSpend(), ...(s.spent ?? {}) } as Spent;
  sp.ai = { ...noSpend().ai, ...(s.spent?.ai ?? {}) };
  sp.voice = { ...noSpend().voice, ...(s.spent?.voice ?? {}) };
  sp.render = { ...noSpend().render, ...(s.spent?.render ?? {}) };
  return { ...empty(), ...s, running: s.running ?? [], recent: s.recent ?? [], spent: sp };
}

const r4 = (n: number) => Math.round(n * 10000) / 10000;
/** Add one AI turn's use to the totals (all, its stage, each model, each tool). */
function addUsage(sp: Spent, stage: Stage, u: AiUsage, ms: number) {
  const a = sp.ai;
  a.input += u.input; a.output += u.output; a.cacheRead += u.cacheRead; a.cacheWrite += u.cacheWrite;
  a.webSearches += u.webSearches; a.turns += u.turns; a.apiMs += u.apiMs; a.usd = r4(a.usd + u.usd); a.aiTurns += 1; a.ms += ms;
  const st = (sp.byStage[stage] ??= { usd: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0, aiTurns: 0, ms: 0 });
  st.usd = r4(st.usd + u.usd); st.input += u.input; st.output += u.output; st.cacheRead += u.cacheRead; st.cacheWrite += u.cacheWrite; st.aiTurns += 1; st.ms += ms;
  for (const [name, m] of Object.entries(u.models)) {
    const x = (sp.byModel[name] ??= { usd: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 });
    x.usd = r4(x.usd + m.usd); x.input += m.input; x.output += m.output; x.cacheRead += m.cacheRead; x.cacheWrite += m.cacheWrite;
  }
  for (const [t, n] of Object.entries(u.tools)) sp.tools[t] = (sp.tools[t] ?? 0) + n;
}
let touched = false;   // record() wrote something: the panels are told once it's done
function save(p: string, s: ProductionState) {
  touched = true;
  try { s.updated = now(); writeJson(stateFile(p), s); } catch { /* never breaks the work */ }
}
function log(p: string, e: Omit<ProductionEvent, "t">) {
  touched = true;
  try {
    mkdirSync(dirOf(p), { recursive: true });
    appendFileSync(eventsFile(p), JSON.stringify({ t: now(), ...e }) + "\n");
  } catch { /* never breaks the work */ }
}

/** The last `n` events (read from the end of the file: it only grows). */
export function readEvents(p: string, n = EVENTS): ProductionEvent[] {
  const f = eventsFile(p);
  if (!existsSync(f)) return [];
  const fd = openSync(f, "r");
  try {
    const size = fstatSync(fd).size, want = Math.min(size, 256 * 1024), buf = Buffer.alloc(want);
    readSync(fd, buf, 0, want, size - want);
    const lines = buf.toString("utf8").split("\n").filter(Boolean);
    if (want < size) lines.shift();   // the first one may be cut
    const out: ProductionEvent[] = [];
    for (const l of lines.slice(-n)) { try { out.push(JSON.parse(l)); } catch { /* a torn line */ } }
    return out;
  } finally { closeSync(fd); }
}

/**
 * The whole log, newest first, a page at a time: `before` skips that many of the newest; `stage` and `kind` filter;
 * `q` finds words in the text. The file only grows, and a long video's log is a few MB at most.
 */
export function readActivity(p: string, { before = 0, limit = 200, stage, kind, q }: { before?: number; limit?: number; stage?: string; kind?: string; q?: string } = {}): ActivityPage {
  const f = eventsFile(p);
  if (!existsSync(f)) return { events: [], total: 0, more: false };
  const words = q?.trim().toLowerCase();
  const all: ProductionEvent[] = [];
  for (const l of readFileSync(f, "utf8").split("\n")) {
    if (!l) continue;
    try {
      const e: ProductionEvent = JSON.parse(l);
      if (stage && e.stage !== stage) continue;
      if (kind && e.kind !== kind) continue;
      if (words && !`${e.text} ${e.tool ?? ""} ${e.error ?? ""}`.toLowerCase().includes(words)) continue;
      all.push(e);
    } catch { /* a torn line */ }
  }
  all.reverse();
  const n = Math.max(1, Math.min(1000, limit)), from = Math.max(0, before);
  return { events: all.slice(from, from + n), total: all.length, more: from + n < all.length };
}

/** Everything Mission Control shows for a project. */
export function readProduction(p: string): Production {
  const s = readState(p);
  return { ...s, stage: readProject(p).stage, stages: stageStatus(p), events: readEvents(p), blender: { open: currentView(), held: heldBy() } };
}

/** Every project, for the home page: its stages, what runs in it, a picture, when it last changed. Newest first. */
export function dashboard(): DashboardProject[] {
  const out: DashboardProject[] = [];
  for (const sum of listProjects()) {
    try {
      const p = readProject(sum.id), s = readState(sum.id);
      // its picture: the preview of the shot worked on last
      const pic = p.shots.filter((x) => x.hasPreview).map((x) => ({ x, t: mtime(path.join(projectPath(sum.id), "shots", x.id, "previews", "frame.png")) })).sort((a, b) => b.t - a.t)[0]?.x;
      const shots = p.storyboard?.scenes?.reduce((n, sc) => n + sc.shots.length, 0) || p.shots.length;
      out.push({
        id: sum.id, title: p.title, style: p.style, frame: p.frame, stage: p.stage, stages: stageStatus(sum.id), shots,
        running: s.running.map((w) => ({ label: w.label, stage: w.stage })),
        last: s.recent[0] ? { label: s.recent[0].label, status: s.recent[0].status } : null,
        poster: pic ? `/files/${sum.id}/${pic.id}/previews/frame.png` : null,
        updated: s.running.length || s.recent.length ? s.updated : p.created,
        spent: s.spent.ai_usd,
      });
    } catch { /* a broken project: not listed */ }
  }
  return out.sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
}

// ---------- work: begun, moved on, ended ----------

function begin(p: string, w: { id: string; kind: WorkKind; stage: Stage; label: string; note?: string; progress?: Work["progress"] }) {
  const s = readState(p);
  const was = s.running.find((x) => x.id === w.id);
  if (was) { Object.assign(was, w); save(p, s); return; }   // already running: just what it's doing now
  s.running.push({ ...w, status: "running", started: now() });
  save(p, s);
  log(p, { kind: "start", stage: w.stage, work: w.id, text: w.label + (w.note ? `: ${w.note}` : "") });
}
function update(p: string, id: string, change: Partial<Pick<Work, "note" | "progress">>, step?: string, tool?: string) {
  const s = readState(p);
  const w = s.running.find((x) => x.id === id);
  if (!w) return;
  Object.assign(w, change);
  if (step) w.steps = (w.steps ?? 0) + 1;
  save(p, s);
  if (step) log(p, { kind: "step", stage: w.stage, work: id, text: step, ...(tool ? { tool } : {}) });
}
type EndExtra = Partial<Pick<Work, "error" | "cost" | "note" | "progress" | "usage">>;
/** Work ended. Returns it (with how long it ran), or null if it wasn't running. */
function end(p: string, id: string, status: Exclude<WorkStatus, "running">, extra: EndExtra = {}): Work | null {
  const s = readState(p);
  const i = s.running.findIndex((x) => x.id === id);
  if (i < 0) return null;
  const [w] = s.running.splice(i, 1);
  const ended = now(), ms = Math.max(0, Date.parse(ended) - Date.parse(w.started)) || 0;
  for (const [k, v] of Object.entries(extra)) if (v !== undefined) (w as any)[k] = v;
  Object.assign(w, { status, ended, ms });
  const cost = extra.usage?.usd || extra.cost || 0;
  if (cost) s.spent.ai_usd = r4(s.spent.ai_usd + cost);
  if (extra.usage) addUsage(s.spent, w.stage, { ...extra.usage, usd: cost }, ms);
  if (w.kind === "voice" && w.progress) s.spent.voice.lines += w.progress.done;
  if (w.kind === "render") { s.spent.render.runs += status === "done" ? 1 : 0; s.spent.render.ms += ms; s.spent.render.shots += w.progress?.done ?? 0; }
  s.recent = [w, ...s.recent].slice(0, RECENT);
  save(p, s);
  const how = { done: "finished", failed: "failed", stopped: "was stopped", interrupted: "was interrupted" }[status];
  log(p, { kind: "end", stage: w.stage, work: id, text: `${w.label} ${how}${extra.error ? `: ${extra.error}` : ""}`, status, ms,
    ...(extra.usage ? { usage: { ...extra.usage, usd: cost } } : {}), ...(extra.error ? { error: extra.error } : {}) });
  return w;
}
/** The voice's characters, once its recording ends. */
function addVoiceChars(p: string, n: number) {
  if (!n) return;
  const s = readState(p);
  s.spent.voice.characters += n;
  save(p, s);
}
const isRunning = (p: string, id: string) => readState(p).running.some((x) => x.id === id);

/**
 * Loranze stopped while some work ran (a crash, a quit): nothing will finish it, so say so. Called once when the
 * core starts, before anything new begins.
 */
export function recoverProduction() {
  for (const { id: p } of listProjects()) {
    try {
      const s = readState(p);
      if (!s.running.length) continue;
      for (const w of [...s.running]) end(p, w.id, "interrupted", { note: "Loranze stopped while this was running." });
    } catch { /* a broken project: skip it */ }
  }
}

// ---------- what the stages tell the studio, written down ----------

const where = (shot: string): { stage: Stage; what: string } =>
  shot.startsWith("set--") ? { stage: "world", what: `the set ${shot.slice(5)}` }
    : shot.includes("--") ? { stage: "characters", what: shot.split("--")[1] }
      : { stage: "animate", what: `shot ${shot}` };
const short = (s: string, n = 140) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

export function record(ev: StudioEvent) {
  if (!("project" in ev) || !ev.project) return;
  const p = ev.project;
  switch (ev.type) {
    case "ai": {
      if (!("shot" in ev)) return;
      const { stage, what } = where(ev.shot), id = `shot-ai:${ev.shot}`;
      if (ev.phase === "start") begin(p, { id, kind: "shot-ai", stage, label: `Loranze AI on ${what}`, note: short(ev.message) });
      else if (ev.phase === "step") update(p, id, { note: ev.say }, ev.say, ev.tool);
      else if (ev.phase === "done") end(p, id, "done", { cost: ev.cost, usage: ev.usage, note: ev.reverted ? "undone: it changed things outside the selection" : `${ev.changed.length} things changed` });
      else if (ev.phase === "error") end(p, id, ev.stopped ? "stopped" : "failed", { error: ev.stopped ? undefined : ev.message });
      return;
    }
    case "story-ai":
    case "cast-ai": {
      const stage: Stage = ev.type === "story-ai" ? "story" : "characters", id = ev.type;
      const label = ev.type === "story-ai" ? "Loranze AI on the story" : "Loranze AI on the characters";
      if (ev.phase === "start") begin(p, { id, kind: ev.type, stage, label, note: short(ev.message) });
      else if (ev.phase === "step") update(p, id, { note: ev.say }, ev.say);
      else if (ev.phase === "done") end(p, id, "done", { cost: ev.cost, usage: ev.usage, error: ev.problem ?? undefined });
      else if (ev.phase === "error") end(p, id, ev.stopped ? "stopped" : "failed", { error: ev.stopped ? undefined : ev.message });
      return;
    }
    case "cast":
    case "sets": {
      if (!ev.as || !ev.phase) return;
      const character = ev.type === "cast", id = `${character ? "build-character" : "build-set"}:${ev.as}`;
      if (ev.phase === "building") begin(p, { id, kind: character ? "build-character" : "build-set", stage: character ? "characters" : "world", label: `Building ${character ? "" : "the set "}${ev.as}` });
      else if (ev.phase === "built") end(p, id, "done");
      else if (ev.phase === "error") end(p, id, "failed", { error: "message" in ev ? ev.message : undefined });
      return;
    }
    case "animate": {
      const q = ev.animate.queue;
      if (ev.phase === "making" && ev.shot) begin(p, { id: `make-shot:${ev.shot}`, kind: "make-shot", stage: "animate", label: `Assembling shot ${ev.shot}` });
      else if (ev.phase === "made" && ev.shot) end(p, `make-shot:${ev.shot}`, "done");
      else if (ev.phase === "queue" && q) begin(p, { id: "animate-all", kind: "animate-all", stage: "animate", label: "Animating every shot", progress: { done: q.done, total: q.total }, note: q.stopping ? "stopping after this shot" : q.current ? `shot ${q.current}` : undefined });
      else if (ev.phase === "queue-done") end(p, "animate-all", "done");
      else if (ev.phase === "error") {
        if (ev.shot && isRunning(p, `make-shot:${ev.shot}`)) end(p, `make-shot:${ev.shot}`, "failed", { error: ev.message });
        else if (!q) end(p, "animate-all", "failed", { error: ev.message });
      }
      return;
    }
    case "render": {
      const r = ev.render;
      const done = r.shots.filter((s) => s.status === "done" || s.status === "reused").length;
      if (r.running) begin(p, { id: "render", kind: "render", stage: "studio", label: `Rendering the video (${r.engine}, ${r.quality})`, progress: { done, total: r.shots.length }, note: r.current ? `shot ${r.current}` : undefined });
      else if (isRunning(p, "render")) end(p, "render", r.stopped ? "stopped" : r.error ? "failed" : "done", { error: r.stopped ? undefined : r.error ?? undefined, progress: { done, total: r.shots.length } });
      return;
    }
    case "voice-record": {
      if (ev.phase === "start") begin(p, { id: "voice", kind: "voice", stage: "story", label: "Recording the voice", progress: { done: 0, total: ev.total } });
      else if (ev.phase === "line") update(p, "voice", { progress: { done: ev.done ?? 0, total: ev.total }, note: ev.line ? `line ${ev.line}` : undefined });
      else if (ev.phase === "done") { end(p, "voice", ev.stopped ? "stopped" : "done", { progress: { done: ev.done ?? 0, total: ev.total } }); addVoiceChars(p, ev.characters ?? 0); }
      else if (ev.phase === "error") { end(p, "voice", "failed", { error: ev.message, progress: { done: ev.done ?? 0, total: ev.total } }); addVoiceChars(p, ev.characters ?? 0); }
      return;
    }
    case "stage":
      if (ev.stage) log(p, { kind: "stage", stage: ev.stage, text: `Moved to ${ev.stage}` });
      return;
    case "story":
      log(p, { kind: "story", stage: "story", text: ev.by === "undo" ? "The story was put back one step" : `The story was changed (${({ ai: "by Loranze AI", voice: "shot lengths timed to the voice" } as Record<string, string>)[ev.by] ?? "by you"})` });
      return;
  }
}

followAll((ev) => {
  if (ev.type === "production") return;
  touched = false;
  try { record(ev); } catch { /* never breaks the work */ }
  // after the event itself has reached every panel
  if (touched && "project" in ev && ev.project) { const project = ev.project; queueMicrotask(() => broadcast({ type: "production", project })); }
});
