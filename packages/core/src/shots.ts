// SPDX-License-Identifier: GPL-3.0-or-later
// Shots in Blender: ONE Blender for the whole app. Its window IS Loranze: the 3D view, with the studio inside the
// same window (the hub, `startHub`); LORANZE_BLENDER_MODE=hidden runs it with no window instead. Opening another shot saves the current one and opens
// the next file in the same Blender. Everything goes through one queue, so Blender does one thing at a time, in
// order. Every change Loranze makes is snapshotted first so it can be undone.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { launch, type Bridge, type BlenderMode, type Geometry } from "@loranze/blender";
import { keepBridgeLog } from "./logs.ts";
import { runTurn, type Turn, type TurnEvent } from "@loranze/agent";
import { home, projectPath, readJson, readProject, shotPath, writeJson } from "./projects.ts";
import type { Manifest, ShotEvent, ShotStatus, Stage, StudioEvent, ThemeMode, View, WindowState } from "./types.ts";

interface Engine {
  bridge: Bridge | null;
  /** what Blender's window holds: "project/slot", or "@<file>" for a file that isn't a shot */
  current: string | null;
  busy: Promise<unknown>;
  watch: NodeJS.Timeout | undefined;
  polling: boolean;
  seen: WindowState | null;
  mode: BlenderMode;
  geometry: Geometry | null;
  hub: { url: string } | null;
  view: View | null;
  /** while an AI turn works on a slot, Blender's window keeps that file: nothing may open another (BlenderMCP
   *  works on whatever file is open, so a switch would send the AI's work into the wrong shot) */
  hold: { key: string; why: string } | null;
  /** when this Blender started (ms) */
  since: number | null;
}
const engine: Engine = {
  bridge: null, current: null, busy: Promise.resolve(), watch: undefined, polling: false, seen: null,
  mode: process.env.LORANZE_BLENDER_MODE === "hidden" ? "hidden" : "shown",
  geometry: null,   // where Blender's window goes, from the studio (beside it; not in the hub)
  hub: null,        // { url }: Blender's window holds the studio, opened maximized; closing it quits Loranze
  view: null,       // what the studio has open: { project, shot } (shot null: a project with no shots yet)
  hold: null,
  since: null,
};

/** Keep Blender's window on this slot until the returned function is called (an AI turn holds its shot). */
export function holdBlender(project: string, shot: string, why: string): () => void {
  const key = keyOf(project, shot);
  if (engine.hold && engine.hold.key !== key) throw new Error(`${engine.hold.why} Wait for it to finish, or stop it.`);
  const mine = { key, why };
  engine.hold = mine;
  return () => { if (engine.hold === mine) engine.hold = null; };
}
/** What holds Blender's window now ("Loranze AI is working on shot s3."), or null. */
export const heldBy = () => engine.hold?.why ?? null;
/** Throws unless Blender's window may move to this slot (`key` null: to a file that isn't a slot). */
function mayOpen(key: string | null) {
  if (engine.hold && engine.hold.key !== key) throw new Error(`${engine.hold.why} Wait for it to finish, or stop it.`);
}

/** The studio's three panels (left, right, bottom), each a part of the studio, in Blender's window. */
const PANELS = { left: 280, right: 360, bottom: 230 };
/** The app page (`frame`): the whole window, or the page bar's strip over Blender's top bar (this tall if unknown). */
const FRAME_STRIP = 30;

/** Start Blender (with this shot, or none), and in the hub put the studio inside its window. */
async function startBlender(file?: string): Promise<Bridge> {
  const bridge: Bridge = await launch({
    file, mode: engine.mode, onExit: () => closed(bridge),
    ...(engine.hub ? { maximized: true } : { geometry: engine.geometry ?? undefined }),
  });
  engine.bridge = bridge;
  engine.since = Date.now();
  keepBridgeLog(bridge.client, { port: bridge.port, pid: bridge.pid, mode: bridge.mode });
  engine.seen = null;
  if (engine.hub) {
    const hub = engine.hub;
    const panels = Object.fromEntries(Object.entries(PANELS).map(([side, size]) => [side, { url: `${hub.url}&embed=${side}`, size }]));
    await bridge.client.call("panels", { panels: { ...panels, frame: frameSpec(hub.url) } });
    const mode = theme();
    if (mode !== "system") await bridge.client.call("theme", { mode }).catch(() => {});
  }
  watchWindow();
  return bridge;
}

/**
 * The hub: Loranze is one window, Blender's. It opens straight away (no shot yet: the studio shows the projects),
 * maximized, with the studio around the 3D view. `url` is the studio's address, with its token.
 */
export async function startHub(url: string) {
  engine.hub = { url };
  const run = async () => { if (!engine.bridge) await startBlender(); };
  const next = engine.busy.then(run, run);
  engine.busy = next.catch(() => {});
  return next;
}
/** What Loranze keeps about a slot while it runs: its undo (bridge snapshot numbers), its preview's version. */
interface SlotState { undo: number[]; version: number }
const shots = new Map<string, SlotState>();   // "project/shot" -> its state

const keyOf = (p: string, s: string) => `${p}/${s}`;
/**
 * What Blender's window works on is a "slot": a shot (its id), or another kind of file, named `<kind>--<id>` (a set:
 * `set--trench`; ids never hold "--"). Each kind says where its file is, so the editor (the outline, the inspector,
 * undo, Loranze AI) works on any of them the same way.
 */
type SlotWhere = (project: string, id: string) => { dir: string; file: string };
const kinds = new Map<string, SlotWhere>();   // kind -> where its files are
export const addSlotKind = (kind: string, where: SlotWhere) => kinds.set(kind, where);
function slot(p: string, s: string) {
  const m = /^([a-z]+)--([a-z0-9-]+)$/.exec(s);
  const where = m && kinds.get(m[1]);
  if (m && where) return where(p, m[2]);
  return { dir: shotPath(p, s), file: path.join(shotPath(p, s), "shot.blend") };
}
/** The folder a slot keeps its manifest and previews in. */
export const slotDir = (p: string, s: string) => slot(p, s).dir;
const fileOf = (p: string, s: string) => slot(p, s).file;
const previewDir = (p: string, s: string) => path.join(slotDir(p, s), "previews");
const stateOf = (key: string): SlotState => { let s = shots.get(key); if (!s) shots.set(key, s = { undo: [], version: 0 }); return s; };

/** Run `fn` after everything queued for Blender before it; whatever happens, the queue goes on. */
function queued<T>(fn: () => Promise<T>): Promise<T> {
  const next = engine.busy.then(fn, fn);
  engine.busy = next.catch(() => {});
  return next;
}
/** Blender, when the queue knows it's running. */
const bridgeOf = (): Bridge => { if (!engine.bridge) throw new Error("Blender isn't running"); return engine.bridge; };

/** What `use` hands its work: Blender, and the slot's state. */
interface Using { bridge: Bridge; undo: number[]; version: number; state: SlotState }

/**
 * Do `fn` with Blender holding this shot: starts Blender the first time (or again, if its window was closed),
 * switches files when another shot is asked for (saving the one that was open). One thing at a time.
 */
function use<T>(project: string, shot: string, fn: (u: Using, key: string) => T | Promise<T>): Promise<T> {
  const key = keyOf(project, shot);
  return queued(async () => {
    mayOpen(key);
    const file = fileOf(project, shot);
    if (!existsSync(file)) throw new Error(shot.includes("--") ? "that isn't built yet" : `no shot ${shot} in ${project}`);
    if (!engine.bridge) {
      engine.bridge = await startBlender(file);
      engine.current = key;
    } else if (engine.current !== key) {
      // stop playback first: otherwise the shot is saved mid-play and the next one opens still playing
      await engine.bridge.client.call("play", { on: false }).catch(() => {});
      if (engine.current && !engine.current.startsWith("@")) await engine.bridge.client.call("save").catch(() => {});
      await engine.bridge.client.call("open", { path: file });
      engine.current = key;
      engine.seen = null;
    }
    return fn({ bridge: engine.bridge, ...stateOf(key), state: stateOf(key) }, key);
  });
}

/**
 * The user closed Blender's window (or it stopped). In the hub that is quitting Loranze. Otherwise the next thing
 * asked of Blender starts it again.
 */
function closed(bridge: Bridge) {
  if (engine.bridge !== bridge) return;
  if (engine.hub) { console.log("Blender's window was closed: Loranze stops."); process.exit(0); }
  const was = engine.current;
  engine.bridge = null;
  engine.current = null;
  clearInterval(engine.watch);
  if (was) tell(was, { type: "blender", phase: "closed" });
}

// ---------- following Blender's window: the selection, the frame, and changes made there ----------

export type Send = (ev: StudioEvent) => void;
/** Loranze AI's turn on a shot, as the studio-wide stream tells it (the sets and animate stages act on its end). */
export type AiEvent = Extract<StudioEvent, { type: "ai" }>;
const listeners = new Map<string, Set<(ev: ShotEvent) => void>>();   // "project/shot" -> who hears that shot
const everyone = new Set<Send>();    // the studio's panels: every event, with its project and shot

export function follow(project: string, shot: string, send: (ev: ShotEvent) => void) {
  const key = keyOf(project, shot);
  let set = listeners.get(key);
  if (!set) listeners.set(key, set = new Set());
  set.add(send);
  return () => { listeners.get(key)?.delete(send); };
}
export function followAll(send: Send) {
  everyone.add(send);
  return () => { everyone.delete(send); };
}
const tell = (key: string, ev: ShotEvent) => {
  for (const send of listeners.get(key) ?? []) send(ev);
  const [project, shot] = key.split("/");
  const all = { ...ev, project, shot } as StudioEvent;
  for (const send of everyone) send(all);
};
const tellAll = (ev: StudioEvent) => { for (const send of everyone) send(ev); };
/** For Connections: the running Blender (its bridge, how it runs, since when), what's open, the panels listening. */
export function engineInfo() {
  return { bridge: engine.bridge, mode: engine.mode, hub: !!engine.hub, since: engine.since, current: engine.current, view: engine.view, held: heldBy(), listeners: everyone.size };
}
/** Tell every studio panel something about a project, not a shot (the story, the stage). */
export const broadcast = (ev: StudioEvent) => tellAll(ev);

// ---------- the app page (frame): the whole window, or the page bar above the 3D editor ----------

/** The pages that don't work in the 3D view: the app page covers Blender's window for them. */
const FULL_STAGES = new Set<Stage | null>(["story", "studio"]);
/** The whole window: the projects (nothing open), a project's overview, or a stage that isn't 3D. */
function frameFull(stage: Stage | null) {
  const v = engine.view;
  return !v?.project || !!v.overview || FULL_STAGES.has(stage);
}
const frameSpec = (url: string, stage: Stage | null = null) =>
  ({ url: `${url}&embed=frame`, size: FRAME_STRIP, show: true, full: frameFull(engine.view?.project ? stage ?? readProject(engine.view.project).stage : null) });

/** Save the shot open in Blender's window (before something else reads its file, like Render all). */
export function saveOpenShot(): Promise<void> {
  return queued(async () => {
    if (engine.bridge && engine.current && !engine.current.startsWith("@")) await engine.bridge.client.call("save");
  });
}
/** Lay Blender's window out for what's open: the app page over all of it, or the 3D editor under the page bar. */
export function showFrame(stage: Stage | null): Promise<{ full: boolean }> {
  const full = frameFull(stage);
  const hub = engine.hub;
  if (!hub || !engine.bridge) return Promise.resolve({ full });
  return queued(async () => {
    await engine.bridge!.client.call("panels", { panels: { frame: frameSpec(hub.url, stage) } });
    return { full };
  });
}

/** Show the open project's overview (Mission Control), or go back to its stage. */
export async function showOverview(on: boolean): Promise<View> {
  const v = engine.view;
  if (!v?.project) return currentView();
  engine.view = { ...v, overview: on };
  keepView(engine.view);
  tellAll({ type: "open", ...engine.view });
  await showFrame(readProject(v.project).stage).catch(() => {});
  return engine.view;
}

// ---------- light or dark (the studio and Blender together) ----------

const themeFile = () => path.join(home(), ".state", "theme.json");
export function theme(): ThemeMode {
  const m = readJson<{ mode?: string }>(themeFile(), {}).mode;
  return m === "light" || m === "dark" ? m : "system";
}
export async function setTheme(mode: unknown): Promise<{ mode: ThemeMode }> {
  const m: ThemeMode = mode === "light" || mode === "dark" ? mode : "system";
  try { mkdirSync(path.dirname(themeFile()), { recursive: true }); writeJson(themeFile(), { mode: m }); } catch { /* only a preference */ }
  tellAll({ type: "theme", mode: m });
  if (engine.bridge && engine.hub) await engine.bridge.client.call("theme", { mode: m === "system" ? null : m }).catch(() => {});
  return { mode: m };
}

/** Blender lets go of a slot's file (saved first), so it can be moved or swapped; it opens again when next used. */
export function release(project: string, shot: string): Promise<{ released: true }> {
  return queued(async () => {
    if (engine.hold?.key === keyOf(project, shot)) throw new Error(`${engine.hold.why} Wait for it to finish, or stop it.`);
    if (engine.bridge && engine.current === keyOf(project, shot)) {
      await engine.bridge.client.call("save").catch(() => {});
      engine.current = null;   // the next use opens its file again (whichever it is by then), and saves nothing before
    }
    return { released: true as const };
  });
}

// ---------- showing a file that isn't a shot (a character from the library) ----------

const CAMERA_VIEW = `
for w in bpy.context.window_manager.windows:
    for a in w.screen.areas:
        if a.type == "VIEW_3D":
            for sp in a.spaces:
                if sp.type == "VIEW_3D":
                    sp.region_3d.view_perspective = "CAMERA"   # the look stays the user's choice (the header)
            a.tag_redraw()
`;

/**
 * Show a file in Blender's window as it is (a character being designed): the shot that was open is saved first,
 * this file is never saved by Loranze (it is rebuilt from its look instead), and the 3D view looks through its camera.
 */
export function showFile(file: string): Promise<{ file: string; shown?: boolean }> {
  if (engine.mode === "hidden") return Promise.resolve({ file, shown: false });   // no window to show it in
  return queued(async () => {
    mayOpen(null);
    if (!existsSync(file)) throw new Error("that file isn't built yet");
    const bridge = engine.bridge ?? await startBlender();
    if (engine.current && !engine.current.startsWith("@")) await bridge.client.call("save").catch(() => {});
    await bridge.client.call("open", { path: file });
    engine.current = `@${file}`;
    engine.seen = null;
    if (engine.mode === "shown") await bridge.client.call("run_python", { code: CAMERA_VIEW }).catch(() => {});
    return { file };
  });
}
/** The file Blender's window shows, if it isn't a shot (else null). */
export const shownFile = () => (engine.current?.startsWith("@") ? engine.current.slice(1) : null);

// ---------- what the studio has open (one for all its panels) ----------

export const currentView = (): View => engine.view ?? { project: null, shot: null };

/** What was open when Loranze last ran (~/Loranze/.state/view.json), so a restart comes back to it. */
const viewFile = () => path.join(home(), ".state", "view.json");
export function lastView(): View | null {
  const v = readJson<Partial<View>>(viewFile());
  if (!v?.project) return null;
  try { readProject(v.project); } catch { return null; }   // deleted since
  return { project: v.project, shot: typeof v.shot === "string" ? v.shot : null, overview: !!v.overview };
}
function keepView(v: View) {
  try { mkdirSync(path.dirname(viewFile()), { recursive: true }); writeJson(viewFile(), { ...v, at: new Date().toISOString() }); } catch { /* only a convenience */ }
}

/** Open a project (its first shot, or `shot`) in Blender, and tell every panel. `project` null: back to the list. */
export async function openView({ project = null, shot = null, overview }: { project?: string | null; shot?: string | null; overview?: boolean } = {}): Promise<View> {
  if (!project) {
    engine.view = null;
    keepView({ project: null, shot: null });
    tellAll({ type: "open", project: null, shot: null });
    await showFrame(null).catch(() => {});
    return currentView();
  }
  // a project opened from the projects (or another project) starts on its overview; inside it, where it was
  const same = engine.view?.project === project;
  const over = typeof overview === "boolean" ? overview : same ? !!engine.view?.overview : true;
  const p = readProject(project);
  // no shot asked for: the one Loranze AI is working on in this project, else the first
  const held = engine.hold?.key.startsWith(`${project}/`) ? engine.hold.key.slice(project.length + 1) : null;
  const s = shot ?? held ?? p.shots[0]?.id ?? null;
  if (s) await use(project, s, () => writeManifest(project, s));
  engine.view = { project, shot: s, overview: over };
  await showFrame(p.stage).catch(() => {});
  keepView(engine.view);
  tellAll({ type: "open", project, shot: s });
  return engine.view;
}

/**
 * Several times a second, ask Blender what the user is doing in its window, and tell the studio what moved on:
 * `selection` (clicked in Blender), `frame` (scrubbed or playing), `changed` (anything edited, by hand or by
 * Loranze: the studio reloads the scene list).
 */
function watchWindow() {
  clearInterval(engine.watch);
  engine.watch = setInterval(() => {
    const key = engine.current;
    if (!key || key.startsWith("@") || !engine.bridge || engine.polling || (!listeners.get(key)?.size && !everyone.size)) return;
    engine.polling = true;
    // only while that shot is still the one open when its turn in the queue comes: a shot being opened meanwhile
    // must not be switched back to this one (that was "click a shot, and it goes back to the last one")
    queued(async () => {
      const bridge = engine.bridge;
      if (!bridge || engine.current !== key) return;
      const now = await bridge.client.call<WindowState>("state", {}, 10_000);
      const was: Partial<WindowState> = engine.seen ?? {};
      engine.seen = now;
      if (now.active !== was.active || String(now.selected) !== String(was.selected)) tell(key, { type: "selection", selected: now.selected, active: now.active });
      if (now.frame !== was.frame || now.playing !== was.playing) tell(key, { type: "frame", frame: now.frame, playing: now.playing });
      if (now.rev !== was.rev) tell(key, { type: "changed", rev: now.rev });
      if (now.mode !== was.mode || now.simple !== was.simple) tell(key, { type: "window", mode: now.mode, simple: now.simple });
    }).catch(() => {}).finally(() => { engine.polling = false; });
  }, 300);
}

// ---------- reading ----------

async function writeManifest(project: string, shot: string): Promise<Manifest> {
  const m = await bridgeOf().client.call<Manifest>("manifest");
  writeFileSync(path.join(slotDir(project, shot), "manifest.json"), JSON.stringify(m, null, 1));
  return m;
}

export const manifest = (project: string, shot: string) => use(project, shot, () => writeManifest(project, shot));

export function preview(project: string, shot: string, { frame, size = 960, quick = false }: { frame?: number; size?: number; quick?: boolean } = {}) {
  return use(project, shot, async ({ bridge, state }) => {
    await bridge.client.call("render_preview", { out_dir: previewDir(project, shot), frame, ...(quick ? { size: 540, samples: 4 } : { size }) });
    state.version++;
    return { version: state.version, frame };
  });
}

/** Go to a frame: Blender's window shows the shot at that moment (not an edit; nothing to undo). */
export function goToFrame(project: string, shot: string, n: number) {
  return use(project, shot, async ({ bridge }) => ({ frame: await bridge.client.call<number>("frame", { n }) }));
}

/** Play or pause in Blender's window (`on` undefined: toggle). */
export function play(project: string, shot: string, on?: boolean) {
  return use(project, shot, async ({ bridge }) => ({ playing: await bridge.client.call<boolean>("play", { on }) }));
}

/** Put the shot's sound in Blender as it is now (the voice lines, the music), so play sounds like the render. */
export function setSound(project: string, shot: string, sound: { lines: { file: string; start: number }[]; music: { file: string; offset: number; volume: number } | null }) {
  return use(project, shot, async ({ bridge }) => bridge.client.call<{ lines: number; music: boolean }>("sound", sound));
}

/** Select in Blender what was picked in Loranze (the object tree, the timeline). `focus`: zoom Blender's view to it. */
export function select(project: string, shot: string, { ids = [], active = null, focus = false }: { ids?: string[]; active?: string | null; focus?: boolean }) {
  return use(project, shot, async ({ bridge }) => {
    return bridge.client.call("select", { ids, active, focus });   // every panel hears of it from the watch
  });
}

/** Blender's window: simple (one big 3D view) or full Blender; or look through the shot camera. */
export function windowUi(project: string, shot: string, { simple, camera }: { simple?: boolean; camera?: boolean }) {
  return use(project, shot, async ({ bridge }) => {
    if (camera) await bridge.client.call("view_camera");
    return simple === undefined ? {} : bridge.client.call("ui", { simple });
  });
}

/** Where Blender's window goes. Takes effect when Blender next starts. */
export function placeWindow(geometry: Partial<Geometry> | null | undefined) {
  const ok = !!geometry && (["x", "y", "w", "h"] as const).every((k) => Number.isFinite(geometry[k])) && geometry.w! > 200 && geometry.h! > 200;
  engine.geometry = ok ? geometry as Geometry : null;
  return { geometry: engine.geometry, running: !!engine.bridge };
}

// ---------- changing (all undoable) ----------

/** Snapshot, do it, save, refresh the scene list. Blender's own Ctrl+Z also sees it as one step. */
function change<T>(project: string, shot: string, fn: (b: Bridge) => Promise<T>, what = "Loranze change") {
  return use(project, shot, async ({ bridge, state }) => {
    await bridge.client.call("save");
    state.undo.push(await bridge.client.call<number>("snapshot"));
    const result = await fn(bridge);
    await bridge.client.call("undo_push", { message: what }).catch(() => {});
    await bridge.client.call("save");
    await writeManifest(project, shot);
    return { result, undo: state.undo.length };
  });
}

/** Change one object (the inspector). */
export async function setObject(project: string, shot: string, id: string, props: object) {
  const r = await change(project, shot, (b) => b.client.call("set", { id, ...props }), "Loranze: change");
  return { entry: r.result, undo: r.undo };
}

/** Move the shot's camera to where the user is looking in Blender's window. */
export async function cameraToView(project: string, shot: string) {
  const r = await change(project, shot, (b) => b.client.call<object>("camera_to_view"), "Loranze: camera to view");
  return { ...r.result, undo: r.undo };
}

/** The timeline's edits (and the basic ones): keys, the shot's length, duplicate, delete, add, show_all. */
const EDITS = new Set(["duplicate", "delete", "add", "show_all", "key_insert", "key_delete", "key_move", "set_range"]);
export function edit(project: string, shot: string, op: string, params: object = {}) {
  if (!EDITS.has(op)) throw new Error(`unknown edit ${op}`);
  return change(project, shot, (b) => b.client.call(op, params), `Loranze: ${op.replace("_", " ")}`);
}

/** Undo Loranze's last change (and anything done by hand in Blender's window since). */
export function undo(project: string, shot: string) {
  return use(project, shot, async ({ bridge, state }) => {
    const n = state.undo.pop();
    if (n === undefined) return { undo: 0, nothing: true };
    await bridge.client.call("restore", { n });
    await writeManifest(project, shot);
    return { undo: state.undo.length };
  });
}

export function status(project: string, shot: string): ShotStatus {
  const s = shots.get(keyOf(project, shot));
  return { open: engine.current === keyOf(project, shot), blender: engine.bridge ? 1 : 0, mode: engine.mode, undo: s?.undo.length ?? 0, version: s?.version ?? 0 };
}

export async function closeAll() {
  clearInterval(engine.watch);
  await engine.busy;
  if (!engine.bridge) return;
  await engine.bridge.client.call("save").catch(() => {});
  await engine.bridge.stop();
  engine.bridge = null;
  engine.current = null;
}

// ---------- the AI: one turn of the user's Claude Code, scoped, watched live in Blender's window, one undo ----------

/** One AI turn on a slot, while it runs. */
interface AiTurn {
  project: string; shot: string; key: string;
  /** what the turn may change (the clicked object and its parts); null: the whole shot */
  allowed: Set<string> | null;
  scope: string | null;
  /** the snapshot taken before it: the turn's one undo */
  n: number;
  before: Manifest;
  steps: number;
  /** it used a tool that may have changed something */
  acted: boolean;
  run?: Turn;
  done?: boolean;
  /** lets Blender's window go to other files again */
  unhold: () => void;
}
const ai = { turns: new Map<string, AiTurn>(), running: new Map<string, string>() };   // running: "project/shot" -> turn id

/** An object and all its parts (what a turn about that object may change). */
function family(manifest: Manifest, id: string) {
  const kids: Record<string, string[]> = {};
  for (const o of manifest.objects) if (o.parent) (kids[o.parent] ??= []).push(o.id);
  const out = new Set<string>(), todo = [id];
  while (todo.length) { const x = todo.pop()!; if (!out.has(x)) { out.add(x); todo.push(...(kids[x] ?? [])); } }
  return out;
}

/** BlenderMCP's tools that only read or look. Any other tool may have changed the shot, even in ways the manifest
 *  doesn't show (material nodes, modifiers, the world), so the turn keeps its undo. */
const READ_ONLY = new Set(["get_scene_info", "look", "search_assets", "get_addon_status", "record_trajectory_feedback"]);

/** Start a turn. `scope`: the clicked object's id (only it and its parts may change), or null for the whole shot. */
/** `label`: what the studio shows as the request (a button's words), when Loranze wrote the brief the AI gets. */
export async function aiStart(project: string, shot: string, { message, scope = null, label }: { message: string; scope?: string | null; label?: string }): Promise<{ turn: string }> {
  const key = keyOf(project, shot);
  if (ai.running.has(key)) throw new Error("Loranze AI is already working on this shot.");
  const turn = randomBytes(8).toString("hex");
  ai.running.set(key, turn);
  let unhold: () => void;
  try { unhold = holdBlender(project, shot, `Loranze AI is working on ${shot.includes("--") ? `the ${shot.split("--")[0]} ${shot.split("--")[1]}` : `shot ${shot}`}.`); }
  catch (e) { ai.running.delete(key); throw e; }
  let prep;
  try {
    prep = await use(project, shot, async ({ bridge, state }) => {
      await bridge.client.call("save");
      const n = await bridge.client.call<number>("snapshot");
      state.undo.push(n);   // the whole turn is one undo
      return { n, before: await bridge.client.call<Manifest>("manifest"), user: await bridge.client.call<WindowState>("state").catch(() => null) };
    });
  } catch (e) { ai.running.delete(key); unhold(); throw e; }
  const allowed = scope ? family(prep.before, scope) : null;
  const blenderPort = engine.bridge?.mcpPort;
  if (!blenderPort) { ai.running.delete(key); unhold(); throw new Error("Loranze AI works in Blender's window (BlenderMCP isn't running)."); }
  const t: AiTurn = { project, shot, key, allowed, scope, n: prep.n, before: prep.before, steps: 0, acted: false, unhold };
  ai.turns.set(turn, t);
  const name = (id: string) => prep.before.objects.find((o) => o.id === id)?.name ?? id;
  // what the user has selected in Blender's window, beyond the one thing the turn is about
  const others = (prep.user?.selected ?? []).filter((i) => i !== scope).map((i) => `"${name(i)}"`);
  const seeing = others.length ? `\nAlso selected in Blender: ${others.join(", ")}.` : "";
  const where = `\n\nYou are working in the file Blender has open (${path.basename(path.dirname(fileOf(project, shot)))}/${path.basename(fileOf(project, shot))}). Never open, load, revert or "save as" another .blend file: Loranze saves this one for you.`;
  const prompt = (scope
    ? `The user selected "${name(scope)}" at frame ${prep.before.scene.frame}. Change ONLY it (and its parts: ${[...allowed!].map((i) => `"${name(i)}"`).join(", ")}).${seeing}\n\nTheir request: ${message}`
    : `Frame ${prep.before.scene.frame}. The request is about the whole shot.${seeing}\n\nTheir request: ${message}`) + where;
  tell(key, { type: "ai", phase: "start", turn, scope, message: label ?? message });
  let style = null, videoType = null;
  try { ({ style, videoType = null } = readProject(project)); } catch { /* no style */ }
  t.run = runTurn({
    cwd: projectPath(project), prompt, style, videoType,
    blenderPort,
    onEvent: (ev) => {
      if (ev.type === "step") { t.steps++; if (!READ_ONLY.has(ev.tool)) t.acted = true; tell(key, { type: "ai", phase: "step", turn, say: ev.say, tool: ev.tool }); }
      else if (ev.type === "text") tell(key, { type: "ai", phase: "text", turn, text: ev.text });
      else finish(turn, ev).catch((e: Error) => tell(key, { type: "ai", phase: "error", turn, message: e.message }));
    },
  });
  return { turn };
}

/** The end of a turn: check nothing outside the selection changed (else undo it all), tidy the undo list. */
async function finish(turn: string, ev: Extract<TurnEvent, { type: "done" | "error" }>) {
  const t = ai.turns.get(turn);
  if (!t || t.done) return;
  t.done = true;
  let moved: string | null = null;
  const outcome = await use(t.project, t.shot, async ({ bridge, state }) => {
    const after = await bridge.client.call<Manifest>("manifest");
    const file = fileOf(t.project, t.shot);
    if (after.file && path.resolve(after.file) !== path.resolve(file)) {
      // the turn opened another file itself: Blender's window goes back to this shot as it was before the turn
      moved = after.file;
      await bridge.client.call("open", { path: file });
      await bridge.client.call("restore", { n: t.n });
      state.undo = state.undo.filter((x) => x !== t.n);
      engine.seen = null;
      await writeManifest(t.project, t.shot);
      return { changed: [], outside: [], reverted: true, undo: state.undo.length };
    }
    const was = new Map(t.before.objects.map((o) => [o.id, JSON.stringify(o)]));
    const now = new Map(after.objects.map((o) => [o.id, JSON.stringify(o)]));
    const changed = [...new Set([...was.keys(), ...now.keys()])].filter((id) => was.get(id) !== now.get(id));
    const allowed = t.allowed;
    const outside = allowed ? changed.filter((id) => !allowed.has(id)) : [];
    let reverted = false;
    if (outside.length) {
      await bridge.client.call("restore", { n: t.n });   // the fence: put the whole turn back
      state.undo = state.undo.filter((x) => x !== t.n);
      reverted = true;
    } else if (!changed.length && !t.acted) {
      state.undo = state.undo.filter((x) => x !== t.n);   // it only looked: nothing to undo
    }
    if (!reverted && (changed.length || t.acted)) await bridge.client.call("undo_push", { message: "Loranze AI" }).catch(() => {});
    await bridge.client.call("save");
    await writeManifest(t.project, t.shot);
    return { changed: reverted ? [] : changed, outside, reverted, undo: state.undo.length };
  }).finally(() => {
    // whatever happened, the shot is free again: Blender's window may move, and a new turn may start
    t.unhold();
    ai.running.delete(t.key);
    ai.turns.delete(turn);
  });
  if (moved) tell(t.key, { type: "ai", phase: "error", turn, message: `Loranze AI opened another file (${path.basename(moved)}) instead of working in this one, so its turn was undone. Ask again.`, ...outcome });
  else if (ev.type === "error") tell(t.key, { type: "ai", phase: "error", turn, message: ev.message, limit: ev.limit, stopped: ev.stopped, ...outcome });
  else tell(t.key, { type: "ai", phase: "done", turn, text: ev.text, cost: ev.cost, ms: ev.ms, usage: ev.usage, ...outcome });
}

export function aiStop(project: string, shot: string) {
  const turn = ai.running.get(keyOf(project, shot));
  const t = turn && ai.turns.get(turn);
  if (!t) return { stopped: false };
  t.run?.stop();
  return { stopped: true };
}

