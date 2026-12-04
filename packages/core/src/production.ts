// SPDX-License-Identifier: GPL-3.0-or-later
// production/: what is being made for a project, kept in the project folder (docs/PROJECT_FORMAT.md), so it is true
// after a restart and the same for every panel. Nothing here drives the work: it listens to what the stages already
// tell the studio and writes it down.
//   production/state.json    what's running now (with its progress), the last finished work, money spent
//   production/events.jsonl  one line per thing that happened, oldest first
// Observability must never break production: every write here swallows its own errors.
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, statSync } from "node:fs";
import path from "node:path";
import { listProjects, projectPath, readJson, readProject, writeJson } from "./projects.ts";
import { broadcast, currentView, followAll, heldBy } from "./shots.ts";
import { stageStatus } from "./story.ts";
import type { DashboardProject, Production, ProductionEvent, ProductionState, Stage, StudioEvent, Work, WorkKind, WorkStatus } from "./types.ts";

const RECENT = 30;      // finished work kept in state.json
const EVENTS = 80;      // events returned to the board
const dirOf = (p: string) => path.join(projectPath(p), "production");
const stateFile = (p: string) => path.join(dirOf(p), "state.json");
const eventsFile = (p: string) => path.join(dirOf(p), "events.jsonl");
const now = () => new Date().toISOString();
const mtime = (f: string) => { try { return statSync(f).mtimeMs; } catch { return 0; } };
const empty = (): ProductionState => ({ updated: now(), running: [], recent: [], spent: { ai_usd: 0 } });

export function readState(p: string): ProductionState {
  const s = readJson<Partial<ProductionState>>(stateFile(p), {});
  return { ...empty(), ...s, running: s.running ?? [], recent: s.recent ?? [], spent: { ai_usd: s.spent?.ai_usd ?? 0 } };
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
function update(p: string, id: string, change: Partial<Pick<Work, "note" | "progress">>, step?: string) {
  const s = readState(p);
  const w = s.running.find((x) => x.id === id);
  if (!w) return;
  Object.assign(w, change);
  save(p, s);
  if (step) log(p, { kind: "step", stage: w.stage, work: id, text: step });
}
function end(p: string, id: string, status: Exclude<WorkStatus, "running">, extra: Partial<Pick<Work, "error" | "cost" | "note" | "progress">> = {}) {
  const s = readState(p);
  const i = s.running.findIndex((x) => x.id === id);
  if (i < 0) return;
  const [w] = s.running.splice(i, 1);
  Object.assign(w, extra, { status, ended: now() });
  if (extra.cost) s.spent.ai_usd = Math.round((s.spent.ai_usd + extra.cost) * 10000) / 10000;
  s.recent = [w, ...s.recent].slice(0, RECENT);
  save(p, s);
  const how = { done: "finished", failed: "failed", stopped: "was stopped", interrupted: "was interrupted" }[status];
  log(p, { kind: "end", stage: w.stage, work: id, text: `${w.label} ${how}${extra.error ? `: ${extra.error}` : ""}` });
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
      else if (ev.phase === "step") update(p, id, { note: ev.say }, ev.say);
      else if (ev.phase === "done") end(p, id, "done", { cost: ev.cost, note: ev.reverted ? "undone: it changed things outside the selection" : `${ev.changed.length} things changed` });
      else if (ev.phase === "error") end(p, id, ev.stopped ? "stopped" : "failed", { error: ev.stopped ? undefined : ev.message });
      return;
    }
    case "story-ai":
    case "cast-ai": {
      const stage: Stage = ev.type === "story-ai" ? "story" : "characters", id = ev.type;
      const label = ev.type === "story-ai" ? "Loranze AI on the story" : "Loranze AI on the characters";
      if (ev.phase === "start") begin(p, { id, kind: ev.type, stage, label, note: short(ev.message) });
      else if (ev.phase === "step") update(p, id, { note: ev.say }, ev.say);
      else if (ev.phase === "done") end(p, id, "done", { cost: "cost" in ev ? ev.cost : undefined, error: ev.problem ?? undefined });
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
      else if (ev.phase === "done") end(p, "voice", ev.stopped ? "stopped" : "done", { progress: { done: ev.done ?? 0, total: ev.total } });
      else if (ev.phase === "error") end(p, "voice", "failed", { error: ev.message });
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
