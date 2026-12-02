// SPDX-License-Identifier: MIT
// Shots in Blender: ONE Blender for the whole app. Its window IS Loranze: the 3D view, with the studio inside the
// same window (the hub, `startHub`); LORANZE_BLENDER_MODE=hidden runs it with no window instead. Opening another shot saves the current one and opens
// the next file in the same Blender. Everything goes through one queue, so Blender does one thing at a time, in
// order. Every change Loranze makes is snapshotted first so it can be undone.
import { existsSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { launch } from "@loranze/blender";
import { runTurn } from "@loranze/agent";
import { projectPath, readProject, shotPath } from "./projects.mjs";

const engine = {
  bridge: null, current: null, busy: Promise.resolve(), watch: null, polling: false, seen: null,
  mode: process.env.LORANZE_BLENDER_MODE === "hidden" ? "hidden" : "shown",
  geometry: null,   // where Blender's window goes, from the studio (beside it; not in the hub)
  hub: null,        // { url }: Blender's window holds the studio, opened maximized; closing it quits Loranze
  view: null,       // what the studio has open: { project, shot } (shot null: a project with no shots yet)
};

/** The studio's three panels (left, right, bottom), each a part of the studio, in Blender's window. */
const PANELS = { left: 280, right: 360, bottom: 230 };

/** Start Blender (with this shot, or none), and in the hub put the studio inside its window. */
async function startBlender(file) {
  const bridge = await launch({
    file, mode: engine.mode, onExit: () => closed(bridge),
    ...(engine.hub ? { maximized: true } : { geometry: engine.geometry ?? undefined }),
  });
  engine.bridge = bridge;
  engine.seen = null;
  if (engine.hub) {
    const panels = Object.fromEntries(Object.entries(PANELS).map(([side, size]) => [side, { url: `${engine.hub.url}&embed=${side}`, size }]));
    await bridge.client.call("panels", { panels });
  }
  watchWindow();
  return bridge;
}

/**
 * The hub: Loranze is one window, Blender's. It opens straight away (no shot yet: the studio shows the projects),
 * maximized, with the studio around the 3D view. `url` is the studio's address, with its token.
 */
export async function startHub(url) {
  engine.hub = { url };
  const run = async () => { if (!engine.bridge) await startBlender(); };
  const next = engine.busy.then(run, run);
  engine.busy = next.catch(() => {});
  return next;
}
const shots = new Map();   // "project/shot" -> { undo: [snapshot numbers], version }

const keyOf = (p, s) => `${p}/${s}`;
const fileOf = (p, s) => path.join(shotPath(p, s), "shot.blend");
const previewDir = (p, s) => path.join(shotPath(p, s), "previews");
const stateOf = (key) => { if (!shots.has(key)) shots.set(key, { undo: [], version: 0 }); return shots.get(key); };

/**
 * Do `fn` with Blender holding this shot: starts Blender the first time (or again, if its window was closed),
 * switches files when another shot is asked for (saving the one that was open). One thing at a time.
 */
function use(project, shot, fn) {
  const key = keyOf(project, shot);
  const run = async () => {
    const file = fileOf(project, shot);
    if (!existsSync(file)) throw new Error(`no shot ${shot} in ${project}`);
    if (!engine.bridge) {
      await startBlender(file);
      engine.current = key;
    } else if (engine.current !== key) {
      if (engine.current) await engine.bridge.client.call("save").catch(() => {});
      await engine.bridge.client.call("open", { path: file });
      engine.current = key;
      engine.seen = null;
    }
    return fn({ bridge: engine.bridge, ...stateOf(key), state: stateOf(key) }, key);
  };
  const next = engine.busy.then(run, run);
  engine.busy = next.catch(() => {});
  return next;
}

/**
 * The user closed Blender's window (or it stopped). In the hub that is quitting Loranze. Otherwise the next thing
 * asked of Blender starts it again.
 */
function closed(bridge) {
  if (engine.bridge !== bridge) return;
  if (engine.hub) { console.log("Blender's window was closed: Loranze stops."); process.exit(0); }
  const was = engine.current;
  engine.bridge = null;
  engine.current = null;
  clearInterval(engine.watch);
  if (was) tell(was, { type: "blender", phase: "closed" });
}

// ---------- following Blender's window: the selection, the frame, and changes made there ----------

const listeners = new Map();   // "project/shot" -> Set of send(event)
const everyone = new Set();    // the studio's panels: every event, with its project and shot

export function follow(project, shot, send) {
  const key = keyOf(project, shot);
  if (!listeners.has(key)) listeners.set(key, new Set());
  listeners.get(key).add(send);
  return () => { listeners.get(key)?.delete(send); };
}
export function followAll(send) {
  everyone.add(send);
  return () => { everyone.delete(send); };
}
const tell = (key, ev) => {
  for (const send of listeners.get(key) ?? []) send(ev);
  const [project, shot] = key.split("/");
  for (const send of everyone) send({ ...ev, project, shot });
};
const tellAll = (ev) => { for (const send of everyone) send(ev); };

// ---------- what the studio has open (one for all its panels) ----------

export const currentView = () => engine.view ?? { project: null, shot: null };

/** Open a project (its first shot, or `shot`) in Blender, and tell every panel. `project` null: back to the list. */
export async function openView({ project = null, shot = null } = {}) {
  if (!project) {
    engine.view = null;
    tellAll({ type: "open", project: null, shot: null });
    return currentView();
  }
  const p = readProject(project);
  const s = shot ?? p.shots[0]?.id ?? null;
  if (s) await use(project, s, () => writeManifest(project, s));
  engine.view = { project, shot: s };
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
    if (!key || !engine.bridge || engine.polling || (!listeners.get(key)?.size && !everyone.size)) return;
    const [p, s] = key.split("/");
    engine.polling = true;
    use(p, s, async ({ bridge }) => {
      const now = await bridge.client.call("state", {}, 10_000);
      const was = engine.seen ?? {};
      engine.seen = now;
      if (now.active !== was.active || String(now.selected) !== String(was.selected)) tell(key, { type: "selection", selected: now.selected, active: now.active });
      if (now.frame !== was.frame || now.playing !== was.playing) tell(key, { type: "frame", frame: now.frame, playing: now.playing });
      if (now.rev !== was.rev) tell(key, { type: "changed", rev: now.rev });
      if (now.mode !== was.mode || now.simple !== was.simple) tell(key, { type: "window", mode: now.mode, simple: now.simple });
    }).catch(() => {}).finally(() => { engine.polling = false; });
  }, 300);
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

/** Go to a frame: Blender's window shows the shot at that moment (not an edit; nothing to undo). */
export function goToFrame(project, shot, n) {
  return use(project, shot, async ({ bridge }) => ({ frame: await bridge.client.call("frame", { n }) }));
}

/** Play or pause in Blender's window (`on` undefined: toggle). */
export function play(project, shot, on) {
  return use(project, shot, async ({ bridge }) => ({ playing: await bridge.client.call("play", { on }) }));
}

/** Select in Blender what was picked in Loranze (the object tree, the timeline). `focus`: zoom Blender's view to it. */
export function select(project, shot, { ids = [], active = null, focus = false }) {
  return use(project, shot, async ({ bridge }) => {
    return bridge.client.call("select", { ids, active, focus });   // every panel hears of it from the watch
  });
}

/** Blender's window: simple (one big 3D view) or full Blender; or look through the shot camera. */
export function windowUi(project, shot, { simple, camera }) {
  return use(project, shot, async ({ bridge }) => {
    if (camera) await bridge.client.call("view_camera");
    return simple === undefined ? {} : bridge.client.call("ui", { simple });
  });
}

/** Where Blender's window goes. Takes effect when Blender next starts. */
export function placeWindow(geometry) {
  const ok = geometry && ["x", "y", "w", "h"].every((k) => Number.isFinite(geometry[k])) && geometry.w > 200 && geometry.h > 200;
  engine.geometry = ok ? geometry : null;
  return { geometry: engine.geometry, running: !!engine.bridge };
}

// ---------- changing (all undoable) ----------

/** Snapshot, do it, save, refresh the scene list. Blender's own Ctrl+Z also sees it as one step. */
function change(project, shot, fn, what = "Loranze change") {
  return use(project, shot, async ({ bridge, state }) => {
    await bridge.client.call("save");
    state.undo.push(await bridge.client.call("snapshot"));
    const result = await fn(bridge);
    await bridge.client.call("undo_push", { message: what }).catch(() => {});
    await bridge.client.call("save");
    await writeManifest(project, shot);
    return { result, undo: state.undo.length };
  });
}

/** Change one object (the inspector). */
export async function setObject(project, shot, id, props) {
  const r = await change(project, shot, (b) => b.client.call("set", { id, ...props }), "Loranze: change");
  return { entry: r.result, undo: r.undo };
}

/** Move the shot's camera to where the user is looking in Blender's window. */
export async function cameraToView(project, shot) {
  const r = await change(project, shot, (b) => b.client.call("camera_to_view"), "Loranze: camera to view");
  return { ...r.result, undo: r.undo };
}

/** The timeline's edits (and the basic ones): keys, the shot's length, duplicate, delete, add, show_all. */
const EDITS = new Set(["duplicate", "delete", "add", "show_all", "key_insert", "key_delete", "key_move", "set_range"]);
export function edit(project, shot, op, params = {}) {
  if (!EDITS.has(op)) throw new Error(`unknown edit ${op}`);
  return change(project, shot, (b) => b.client.call(op, params), `Loranze: ${op.replace("_", " ")}`);
}

/** Undo Loranze's last change (and anything done by hand in Blender's window since). */
export function undo(project, shot) {
  return use(project, shot, async ({ bridge, state }) => {
    const n = state.undo.pop();
    if (n === undefined) return { undo: 0, nothing: true };
    await bridge.client.call("restore", { n });
    await writeManifest(project, shot);
    return { undo: state.undo.length };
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

// ---------- the AI: one turn of the user's Claude Code, scoped, watched live in Blender's window, one undo ----------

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
/**
 * What the AI reads: the whole picture from Blender (bridge `context`), rotations in degrees, what it may change,
 * and what the user is doing in Blender's window (selection, frame, mode, where they are looking).
 */
function sceneFor(c, allowed) {
  return {
    frames: { start: c.scene.frame_start, end: c.scene.frame_end, fps: c.scene.fps, current: c.scene.frame },
    camera: c.scene.camera, engine: c.scene.engine, resolution: c.scene.resolution,
    you_may_change: allowed ? [...allowed] : "anything in the shot",
    user: { selected: c.user?.selected, active: c.user?.active, mode: c.user?.mode, playing: c.user?.playing, view: c.user?.view },
    world: c.world, collections: c.collections, markers: c.markers,
    objects: c.objects.map((o) => ({
      id: o.id, name: o.name, role: o.role, role_was: o.role_source, type: o.type, parent: o.parent, collections: o.collections, position: o.location,
      rotation: o.rotation.map((r) => Math.round(r * R2D * 10) / 10), size: o.scale, hidden: o.hidden,
      ...(o.materials?.length ? { color: o.materials[0].color, materials: o.materials } : {}),
      ...(o.animation ? { keys: o.animation.groups, ...(o.animation.bones ? { bone_keys: o.animation.bones } : {}) } : {}),
      ...Object.fromEntries(["camera", "light", "modifiers", "constraints", "vertices", "linked_from", "not_in_view"].filter((k) => o[k] !== undefined).map((k) => [k, o[k]])),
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
      return { n, before: await bridge.client.call("manifest"), user: await bridge.client.call("state").catch(() => null) };
    });
  } catch (e) { ai.running.delete(key); throw e; }
  const allowed = scope ? family(prep.before, scope) : null;
  const t = { project, shot, key, allowed, scope, n: prep.n, before: prep.before, steps: 0 };
  ai.turns.set(turn, t);
  const name = (id) => prep.before.objects.find((o) => o.id === id)?.name ?? id;
  // what the user has selected in Blender's window, beyond the one thing the turn is about
  const others = (prep.user?.selected ?? []).filter((i) => i !== scope).map((i) => `"${name(i)}" (${i})`);
  const seeing = others.length ? `\nAlso selected in Blender: ${others.join(", ")}.` : "";
  const prompt = scope
    ? `The user selected "${name(scope)}" (id ${scope}) at frame ${prep.before.scene.frame}. Change ONLY it (and its parts: ${[...allowed].join(", ")}).${seeing}\n\nTheir request: ${message}`
    : `Frame ${prep.before.scene.frame}. The request is about the whole shot.${seeing}\n\nTheir request: ${message}`;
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
    if (!reverted && changed.length) await bridge.client.call("undo_push", { message: "Loranze AI" }).catch(() => {});
    await bridge.client.call("save");
    await writeManifest(t.project, t.shot);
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
      case "scene": return sceneFor(await call("context"), t.allowed);
      case "look": {
        const f = params.frame ?? (await call("manifest")).scene.frame;
        const out = path.join(previewDir(project, shot), "ai");
        await call("render_preview", { out_dir: out, frame: f, size: 640, samples: 8 });
        return { file: path.join(out, "frame.png"), frame: f };
      }
      case "frame": return { frame: await call("frame", { n: params.n }) };
      case "set": result = await call("set", { id: params.id, ...params.props }); break;
      case "python": result = await call("run_python", { code: params.code }); break;
      default:
        if (!CHANGES.has(op)) throw new Error(`unknown tool ${op}`);
        result = await call(op, params);
    }
    // a change: save it (Blender's window already shows it; the studio hears of it from the watch)
    await call("save");
    await writeManifest(project, shot);
    return result;
  });
}
