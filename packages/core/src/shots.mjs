// SPDX-License-Identifier: GPL-3.0-or-later
// Shots in Blender: ONE Blender for the whole app (hidden, or its window when shown). Opening another shot saves
// the current one and opens the next file in the same Blender. Everything goes through one queue, so Blender does
// one thing at a time, in order. Every change is snapshotted first so it can be undone.
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { launch } from "@loranze/blender";
import { runTurn } from "@loranze/agent";
import { projectPath, readProject, shotPath } from "./projects.mjs";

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
  try {
    const c = await engine.bridge.client.call("live_changes", { out_dir: liveDir(project, shot) });
    if (c.changed.length || c.removed.length || Object.keys(c.materials).length || c.world || c.camera) tell(key, { type: "changes", ...c });
  } catch (e) {
    // the live view is a convenience: a problem there never fails the change itself (the view reloads instead)
    tell(key, { type: "reset", why: String(e.message ?? e).slice(0, 200) });
  }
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

// ---------- the AI: one turn of the user's Claude Code, scoped, watched live, one undo ----------

const ai = { url: null, token: null, turns: new Map(), running: new Map() };   // running: "project/shot" -> turn id
export const configureAi = ({ url, token }) => Object.assign(ai, { url, token });

/** An object and all its parts (what a turn about that object may change). */
function family(manifest, id) {
  const kids = {};
  for (const o of manifest.objects) if (o.parent) (kids[o.parent] ??= []).push(o.id);
  const out = new Set(), todo = [id];
  while (todo.length) { const x = todo.pop(); if (!out.has(x)) { out.add(x); todo.push(...(kids[x] ?? [])); } }
  return out;
}
const R2D = 180 / Math.PI;
/** What the AI reads: the scene, with rotations in degrees and what it may change. */
function sceneFor(m, allowed) {
  return {
    frames: { start: m.scene.frame_start, end: m.scene.frame_end, fps: m.scene.fps, current: m.scene.frame },
    camera: m.scene.camera,
    you_may_change: allowed ? [...allowed] : "anything in the shot",
    objects: m.objects.map((o) => ({
      id: o.id, name: o.name, role: o.role, type: o.type, parent: o.parent, position: o.location,
      rotation: o.rotation.map((r) => Math.round(r * R2D * 10) / 10), size: o.scale, hidden: o.hidden,
      ...(o.materials?.length ? { color: o.materials[0].color } : {}),
      ...(o.animation ? { keys: o.animation.groups } : {}),
    })),
  };
}

/** Start a turn. `scope`: the clicked object's id (only it and its parts may change), or null for the whole shot. */
export async function aiStart(project, shot, { message, scope = null }) {
  const key = keyOf(project, shot);
  if (ai.running.has(key)) throw new Error("Loranze AI is already working on this shot.");
  if (!ai.url) throw new Error("the AI isn't set up (no service address)");
  const turn = randomBytes(8).toString("hex");
  ai.running.set(key, turn);
  let prep;
  try {
    prep = await use(project, shot, async ({ bridge, state }) => {
      await bridge.client.call("save");
      const n = await bridge.client.call("snapshot");
      state.undo.push(n);   // the whole turn is one undo
      return { n, before: await bridge.client.call("manifest") };
    });
  } catch (e) { ai.running.delete(key); throw e; }
  const allowed = scope ? family(prep.before, scope) : null;
  const t = { project, shot, key, allowed, scope, n: prep.n, before: prep.before, steps: 0 };
  ai.turns.set(turn, t);
  const name = (id) => prep.before.objects.find((o) => o.id === id)?.name ?? id;
  const prompt = scope
    ? `The user clicked "${name(scope)}" (id ${scope}) at frame ${prep.before.scene.frame}. Change ONLY it (and its parts: ${[...allowed].join(", ")}).\n\nTheir request: ${message}`
    : `Frame ${prep.before.scene.frame}. The request is about the whole shot.\n\nTheir request: ${message}`;
  tell(key, { type: "ai", phase: "start", turn, scope, message });
  let style = null;
  try { style = readProject(project).style; } catch { /* no style */ }
  t.run = runTurn({
    cwd: projectPath(project), prompt, style,
    mcpEnv: { LORANZE_URL: ai.url, LORANZE_TOKEN: ai.token, LORANZE_PROJECT: project, LORANZE_SHOT: shot, LORANZE_TURN: turn },
    onEvent: (ev) => {
      if (ev.type === "step") { t.steps++; tell(key, { type: "ai", phase: "step", turn, say: ev.say, tool: ev.tool }); }
      else if (ev.type === "text") tell(key, { type: "ai", phase: "text", turn, text: ev.text });
      else finish(turn, ev).catch((e) => tell(key, { type: "ai", phase: "error", turn, message: e.message }));
    },
  });
  return { turn };
}

/** The end of a turn: check nothing outside the selection changed (else undo it all), tidy the undo list. */
async function finish(turn, ev) {
  const t = ai.turns.get(turn);
  if (!t || t.done) return;
  t.done = true;
  const outcome = await use(t.project, t.shot, async ({ bridge, state }) => {
    const after = await bridge.client.call("manifest");
    const was = new Map(t.before.objects.map((o) => [o.id, JSON.stringify(o)]));
    const now = new Map(after.objects.map((o) => [o.id, JSON.stringify(o)]));
    const changed = [...new Set([...was.keys(), ...now.keys()])].filter((id) => was.get(id) !== now.get(id));
    const outside = t.allowed ? changed.filter((id) => !t.allowed.has(id)) : [];
    let reverted = false;
    if (outside.length) {
      await bridge.client.call("restore", { n: t.n });   // the fence: put the whole turn back
      state.undo = state.undo.filter((x) => x !== t.n);
      reverted = true;
    } else if (!changed.length) {
      state.undo = state.undo.filter((x) => x !== t.n);   // nothing changed: nothing to undo
    }
    await bridge.client.call("save");
    await writeManifest(t.project, t.shot);
    await pushChanges(t.project, t.shot);
    return { changed: reverted ? [] : changed, outside, reverted, undo: state.undo.length };
  });
  ai.running.delete(t.key);
  ai.turns.delete(turn);
  if (ev.type === "error") tell(t.key, { type: "ai", phase: "error", turn, message: ev.message, limit: ev.limit, ...outcome });
  else tell(t.key, { type: "ai", phase: "done", turn, text: ev.text, cost: ev.cost, ms: ev.ms, ...outcome });
}

export function aiStop(project, shot) {
  const turn = ai.running.get(keyOf(project, shot));
  const t = turn && ai.turns.get(turn);
  if (!t) return { stopped: false };
  t.run?.stop();
  return { stopped: true };
}

const SCOPED_OPS = new Set(["scene", "look", "set", "frame", "key_insert", "key_delete", "key_move"]);
const CHANGES = new Set(["set", "key_insert", "key_delete", "key_move", "add", "duplicate", "delete", "set_range", "python"]);

/** One tool call from the AI (packages/mcp), checked against its turn's scope. */
export async function aiOp(project, shot, { turn, op, params = {} }) {
  const t = ai.turns.get(turn);
  if (!t || t.done || t.project !== project || t.shot !== shot) throw new Error("This AI turn is over.");
  if (t.allowed) {
    if (!SCOPED_OPS.has(op)) throw new Error(`"${op}" isn't allowed in this turn: the user asked about one object. Only change it and its parts.`);
    if (params.id && !t.allowed.has(params.id)) throw new Error(`${params.id} is outside what the user selected. You may only change: ${[...t.allowed].join(", ")}.`);
  }
  return use(project, shot, async ({ bridge }) => {
    const call = (m, p) => bridge.client.call(m, p);
    let result;
    switch (op) {
      case "scene": return sceneFor(await call("manifest"), t.allowed);
      case "look": {
        const f = params.frame ?? (await call("manifest")).scene.frame;
        const out = path.join(previewDir(project, shot), "ai");
        await call("render_preview", { out_dir: out, frame: f, size: 640, samples: 8 });
        return { file: path.join(out, "frame.png"), frame: f };
      }
      case "frame": result = await call("frame", { n: params.n }); await pushChanges(project, shot); return { frame: result };
      case "set": result = await call("set", { id: params.id, ...params.props }); break;
      case "python": result = await call("run_python", { code: params.code }); break;
      default:
        if (!CHANGES.has(op)) throw new Error(`unknown tool ${op}`);
        result = await call(op, params);
    }
    // a change: save it and show it in the live view straight away
    await call("save");
    await writeManifest(project, shot);
    await pushChanges(project, shot);
    return result;
  });
}
