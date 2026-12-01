// SPDX-License-Identifier: GPL-3.0-or-later
// Shots in Blender: ONE Blender for the whole app (hidden, or its window when shown). Opening another shot saves
// the current one and opens the next file in the same Blender. Everything goes through one queue, so Blender does
// one thing at a time, in order. Every change is snapshotted first so it can be undone.
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { launch } from "@loranze/blender";
import { shotPath } from "./projects.mjs";

const engine = { bridge: null, mode: "hidden", current: null, busy: Promise.resolve(), watch: null, polling: false };
const shots = new Map();   // "project/shot" -> { undo: [snapshot numbers], version }

const keyOf = (p, s) => `${p}/${s}`;
const fileOf = (p, s) => path.join(shotPath(p, s), "shot.blend");
const previewDir = (p, s) => path.join(shotPath(p, s), "previews");
const liveDir = (p, s) => path.join(shotPath(p, s), "live");
const stateOf = (key) => { if (!shots.has(key)) shots.set(key, { undo: [], version: 0 }); return shots.get(key); };

/**
 * Do `fn` with Blender holding this shot: starts Blender the first time, switches files when another shot is asked
 * for (saving the one that was open). One thing at a time.
 */
function use(project, shot, fn) {
  const key = keyOf(project, shot);
  const run = async () => {
    const file = fileOf(project, shot);
    if (!existsSync(file)) throw new Error(`no shot ${shot} in ${project}`);
    if (!engine.bridge) {
      engine.bridge = await launch({ file, mode: engine.mode });
      engine.current = key;
    } else if (engine.current !== key) {
      if (engine.current) await engine.bridge.client.call("save").catch(() => {});
      await engine.bridge.client.call("open", { path: file });
      engine.current = key;
    }
    return fn({ bridge: engine.bridge, ...stateOf(key), state: stateOf(key) }, key);
  };
  const next = engine.busy.then(run, run);
  engine.busy = next.catch(() => {});
  return next;
}

// ---------- live sync: the screen's 3D view follows Blender as it changes ----------

const listeners = new Map();   // "project/shot" -> Set of send(event)

export function follow(project, shot, send) {
  const key = keyOf(project, shot);
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key).add(send);
  return () => { listeners.get(key)?.delete(send); };
}
const tell = (key, ev) => { for (const send of listeners.get(key) ?? []) send(ev); };

/** Ask Blender what changed and pass it on (called inside the queue, with the shot open). */
async function pushChanges(project, shot) {
  const key = keyOf(project, shot);
  if (!listeners.get(key)?.size) return;
  const c = await engine.bridge.client.call("live_changes", { out_dir: liveDir(project, shot) });
  if (c.changed.length || c.removed.length || Object.keys(c.materials).length || c.world || c.camera) tell(key, { type: "changes", ...c });
}

export function liveScene(project, shot) {
  return use(project, shot, ({ bridge }) => bridge.client.call("live_scene", { out_dir: liveDir(project, shot) }));
}

/** While Blender's window is open, the user may change anything there: look for changes several times a second. */
function watchWindow() {
  clearInterval(engine.watch);
  if (engine.mode !== "shown") return;
  engine.watch = setInterval(() => {
    if (!engine.current || engine.polling || !listeners.get(engine.current)?.size) return;
    const [p, s] = engine.current.split("/");
    engine.polling = true;
    use(p, s, () => pushChanges(p, s)).catch(() => {}).finally(() => { engine.polling = false; });
  }, 400);
}

// ---------- reading ----------

async function writeManifest(project, shot) {
  const m = await engine.bridge.client.call("manifest");
  writeFileSync(path.join(shotPath(project, shot), "manifest.json"), JSON.stringify(m, null, 1));
  return m;
}

export const manifest = (project, shot) => use(project, shot, () => writeManifest(project, shot));

export function preview(project, shot, { frame, size = 960, quick = false } = {}) {
  return use(project, shot, async ({ bridge, state }) => {
    await bridge.client.call("render_preview", { out_dir: previewDir(project, shot), frame, ...(quick ? { size: 540, samples: 4 } : { size }) });
    state.version++;
    return { version: state.version, frame };
  });
}

/** A real Blender render from wherever the user is looking in Explore (Blender coordinates). */
export function renderView(project, shot, { position, target, fov, frame }) {
  return use(project, shot, async ({ bridge, state }) => {
    await bridge.client.call("render_view", { out_dir: path.join(previewDir(project, shot), "view"), position, target, fov, frame, size: 960 });
    state.version++;
    return { version: state.version };
  });
}

/** Go to a frame: the live view shows the animation at that moment (not an edit; nothing to undo). */
export function goToFrame(project, shot, n) {
  return use(project, shot, async ({ bridge }) => {
    const f = await bridge.client.call("frame", { n });
    await pushChanges(project, shot);
    return { frame: f };
  });
}

// ---------- changing (all undoable) ----------

/** Snapshot, do it, save, refresh the scene list, tell the live view. */
function change(project, shot, fn) {
  return use(project, shot, async ({ bridge, state }) => {
    await bridge.client.call("save");
    state.undo.push(await bridge.client.call("snapshot"));
    const result = await fn(bridge);
    await bridge.client.call("save");
    await writeManifest(project, shot);
    await pushChanges(project, shot);
    return { result, undo: state.undo.length };
  });
}

/** Change one object (inspector, handles). */
export async function setObject(project, shot, id, props) {
  const r = await change(project, shot, (b) => b.client.call("set", { id, ...props }));
  return { entry: r.result, undo: r.undo };
}

/** Move the shot's camera to this viewpoint. */
export async function cameraHere(project, shot, view) {
  const r = await change(project, shot, (b) => b.client.call("camera_here", view));
  return { ...r.result, undo: r.undo };
}

/** The basic Blender edits and the timeline's: duplicate, delete, add, show_all, keys, the shot's length. */
const EDITS = new Set(["duplicate", "delete", "add", "show_all", "key_insert", "key_delete", "key_move", "set_range"]);
export function edit(project, shot, op, params = {}) {
  if (!EDITS.has(op)) throw new Error(`unknown edit ${op}`);
  return change(project, shot, (b) => b.client.call(op, params));
}

export function undo(project, shot) {
  return use(project, shot, async ({ bridge, state }) => {
    const n = state.undo.pop();
    if (n === undefined) return { undo: 0, nothing: true };
    await bridge.client.call("restore", { n });
    await writeManifest(project, shot);
    await pushChanges(project, shot);
    return { undo: state.undo.length };
  });
}

// ---------- hidden / shown ----------

/**
 * Show Blender's own window, or hide it again (the app's one Blender changes kind). The shot is saved, the running
 * Blender stops, the other kind starts on the same file. Hand changes made in the window are saved when it is hidden.
 */
export function setMode(project, shot, mode) {
  if (mode !== "hidden" && mode !== "shown") throw new Error("mode is hidden or shown");
  return use(project, shot, async ({ bridge }, key) => {
    if (engine.mode === mode) return { mode };
    await bridge.client.call("save").catch(() => {});
    await bridge.stop();
    engine.bridge = await launch({ file: fileOf(project, shot), mode });
    engine.mode = mode;
    await writeManifest(project, shot);
    tell(key, { type: "reset", mode });   // a new Blender: the live view reloads from it
    watchWindow();
    return { mode };
  });
}

export function status(project, shot) {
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
