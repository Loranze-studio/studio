// SPDX-License-Identifier: GPL-3.0-or-later
// The Characters stage (docs/PIPELINE.md): every on-screen character in the story gets a look, and Loranze builds
// it in Blender from the style's character template (styles/<style>/character.py), in a Blender with no window,
// into the shared library. Looks come from Loranze AI (a `loranze-cast` block) or from the editor by hand.
// Changing a character other videos use asks first: change it everywhere, or keep a copy just for this video.
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BLENDER_DIR, findBlender } from "@loranze/blender";
import { runTurn, type Turn, type TurnEvent } from "@loranze/agent";
import type { CastMember, CastState, Look, LookField, StudioEvent, Use, Vocabulary } from "./types.ts";

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = any;   // a look from outside (the AI, the editor): checked by cleanLook
import { freeId, itemDir, keepInProject, listItems, readItem, setUse, usedBy, useOf, writeItem } from "./library.ts";
import { DEFAULT_STYLE, projectPath, readProject } from "./projects.ts";
import { broadcast, showFile } from "./shots.ts";
import { readStory, sketchWords, stageStatus } from "./story.ts";

const STYLES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../styles");
const KIND = "character";

/** The style's character vocabulary (styles/<style>/character.json): the fields its template reads. A project with no
 *  style uses Loranze's default style. */
export function vocabulary(style: string | null | undefined): Vocabulary {
  const s = style || DEFAULT_STYLE;
  const f = /^[a-z0-9-]+$/.test(s) ? path.join(STYLES, s, "character.json") : null;
  if (!f || !existsSync(f)) throw new Error(`The style "${s}" has no character template (styles/${s}/character.json).`);
  return { style: s, ...JSON.parse(readFileSync(f, "utf8")) };
}

// ---------- checking a look (against the style's declared fields; Loranze never knows what they mean) ----------

function colour(v: unknown): string | null { return (typeof v === "string" && /^#?[0-9a-f]{6}$/i.test(v.trim()) ? `#${v.trim().replace("#", "").toLowerCase()}` : null); }
const hash = (s: unknown) => [...String(s)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);
/** A field's choices: its own list, or one of the vocabulary's named lists. */
export const choices = (f: LookField, vocab: Vocabulary): string[] => {
  const l = typeof f.list === "string" ? vocab[f.list] : f.list;
  return Array.isArray(l) ? l.map(String) : [];
};
const setAt = (o: Raw, dotted: string, v: unknown) => {
  const keys = dotted.split(".");
  for (const k of keys.slice(0, -1)) o = (o[k] && typeof o[k] === "object" ? o[k] : (o[k] = {}));
  o[keys.at(-1)!] = v;
};

/** A look the template can build: every declared field, checked (a choice from its list, a hex colour, a number in
 *  range); anything else is dropped. Written another way (the style's aliases: "colours.top", "hair": "curly"), it
 *  still counts. `seed` gives a character its own colour where the style says "palette". */
export function cleanLook(look: unknown, vocab: Vocabulary, seed = ""): Look {
  const flat: Record<string, unknown> = {};
  const walk = (o: Raw, pre: string) => {
    for (const [k, v] of Object.entries(o)) {
      const at = pre ? `${pre}.${k}` : k;
      if (v && typeof v === "object" && !Array.isArray(v)) walk(v, at);
      else flat[at] = v;
    }
  };
  if (look && typeof look === "object") walk(look, "");
  for (const [from, to] of Object.entries(vocab.aliases ?? {})) if (flat[from] !== undefined && flat[to] === undefined) flat[to] = flat[from];
  const out: Raw = {};
  for (const f of vocab.fields) {
    const v = flat[f.path];
    let ok: unknown;
    if (f.kind === "one") { const l = choices(f, vocab); ok = l.includes(v as string) ? v : (l.includes(f.default as string) ? f.default : l[0]); }
    else if (f.kind === "many") { const l = choices(f, vocab); ok = [...new Set((Array.isArray(v) ? v : []).filter((x) => l.includes(x)))]; }
    else if (f.kind === "range") {
      const n = Number(v), lo = f.min ?? 0, hi = f.max ?? 1;
      ok = Number.isFinite(n) && v !== null && v !== "" ? Math.round(Math.max(lo, Math.min(hi, n)) * 100) / 100 : (f.default ?? lo);
    } else if (f.kind === "colour") {
      const pal = vocab.palette ?? [];
      ok = colour(v) ?? (f.optional ? undefined : f.default === "palette" && pal.length ? pal[hash(seed) % pal.length] : colour(f.default) ?? "#808080");
    } else if (f.kind === "list") {   // items, each checked against the list's own fields
      const items = Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : [];
      ok = items.slice(0, f.max ?? 12).map((x, i) => cleanLook(x, { ...vocab, fields: f.fields ?? [], aliases: {} }, `${seed}-${f.path}-${i}`));
    } else continue;   // presets only set other fields
    if (ok !== undefined) setAt(out, f.path, ok);
  }
  return out;
}

/** The fields as the AI is shown them: each path and what it can be (and what it is for, when the style says). */
export function describeFields(fields: LookField[], vocab: Vocabulary): Record<string, unknown> {
  return Object.fromEntries(fields.filter((f) => f.kind !== "preset").map((f) => {
    const can = f.kind === "range" ? `a number from ${f.min} to ${f.max}` : f.kind === "colour" ? `a hex colour${f.optional ? " (optional)" : ""}` :
      f.kind === "many" ? { any_of: choices(f, vocab) } : f.kind === "list" ? { list_of: describeFields(f.fields ?? [], vocab), at_most: f.max ?? 12 } :
      { one_of: choices(f, vocab) };
    return [f.path, f.about ? { can, for: f.about } : can];
  }));
}

/** A starting look for a character not made yet: the n-th character of a story gets the style's n-th starter, so two
 *  characters never start out the same. (Loranze AI designs the real look from the story.) */
export function starterLook(vocab: Vocabulary, n: number): Look {
  const s = vocab.starters ?? [];
  return cleanLook(s.length ? s[n % s.length] : {}, vocab, `starter-${n}`);
}

// ---------- building (a Blender with no window, one character at a time) ----------

let blender: string | undefined;   // the Blender binary, found once
let queue: Promise<unknown> = Promise.resolve();
const building = new Map<string, true>();   // "project/as" -> true while it builds

/** Build an item's .blend (and thumbnail) from its record with one of blender/'s scripts, in a Blender with no window.
 *  One at a time; resolves when done; throws with Blender's last words. */
export function buildItem(dir: string, style: string | null | undefined, script = "build_character.py"): Promise<unknown> {
  const run = async () => {
    blender ??= process.env.LORANZE_BLENDER_BUILD || (await findBlender())?.bin;
    if (!blender) throw new Error("Loranze can't find Blender to build the character.");
    const bin = blender;
    const styleDir = path.join(STYLES, vocabulary(style).style);
    const out = await new Promise<unknown>((res, rej) => {
      const child = spawn(bin, ["-b", "--factory-startup", "--python", path.join(BLENDER_DIR, script), "--", dir, styleDir],
        { stdio: ["ignore", "pipe", "pipe"] });
      let log = "";
      child.stdout.on("data", (d: Buffer) => { log = (log + d).slice(-8000); });
      child.stderr.on("data", (d: Buffer) => { log = (log + d).slice(-8000); });
      child.on("error", rej);
      child.on("close", (code) => {
        const m = /LORANZE_BUILT (.*)/.exec(log);
        if (code === 0 && m) res(JSON.parse(m[1]));
        else rej(new Error(`Blender couldn't build it: ${log.split("\n").filter((l) => /Error|Traceback|line \d+/.test(l)).slice(-3).join(" ") || `exit ${code}`}`));
      });
    });
    return out;
  };
  const next = queue.then(run, run);
  queue = next.catch(() => {});
  return next;
}

// ---------- the cast ----------

const projectOf = (use: Use | null) => (use?.from === "project" ? use : null);

/** The Characters stage's state: each story character with its look and build, and the library to reuse from. */
export function readCast(p: string): CastState {
  const project = readProject(p);
  const { storyboard } = readStory(p);
  const shots = storyboard.scenes.flatMap((sc) => sc.shots);
  const vocab = vocabulary(project.style);
  const cast = storyboard.cast.map((c, n): CastMember => {
    const use = useOf(p, KIND, c.id);
    const item = use ? readItem(KIND, use.id, projectOf(use) ? p : null) : null;
    const lib = use?.from === "library" ? item : use ? readItem(KIND, use.id) : null;
    return {
      ...c,
      shots: shots.filter((s) => s.cast.includes(c.id)).map((s) => s.id),
      use, item,
      // a library character changed by another video since this one last saw it
      newer: !!(use?.from === "library" && item && item.version > (use.version ?? 0)),
      others: use?.from === "library" ? usedBy(KIND, use.id, p) : [],
      libraryVersion: lib?.version ?? null,
      building: building.has(`${p}/${c.id}`),
      pending: pending.get(`${p}/${c.id}`) ?? null,
      ...(item ? {} : { starter: starterLook(vocab, n) }),
    };
  });
  const mine = new Set(cast.map((c) => c.use?.from === "library" && c.use.id).filter(Boolean));
  const sel = selected.get(p);
  return {
    cast, vocab: (({ style: _s, starters: _st, example: _e, aliases: _a, ...v }) => v)(vocab),
    library: listItems(KIND).filter((i) => !mine.has(i.id)).map(({ id, name, about, version, thumb, built }) => ({ id, name, about, version, thumb, built, usedBy: usedBy(KIND, id, p) })),
    selected: sel && cast.some((c) => c.id === sel) ? sel : cast[0]?.id ?? null,
    ai: running.has(p),
  };
}

const tellCast = (p: string, extra: Partial<Pick<Extract<StudioEvent, { type: "cast" }>, "phase" | "as" | "message">> = {}) => broadcast({ type: "cast", project: p, cast: readCast(p), stages: stageStatus(p), ...extra });
const castEntry = (p: string, as: string) => {
  const c = readStory(p).storyboard.cast.find((x) => x.id === as);
  if (!c) throw new Error(`${as} isn't in the story's cast`);
  return c;
};

const pending = new Map<string, Look>();   // "project/as" -> a look waiting for "everywhere or just this video?"
const selected = new Map<string, string>();  // project -> the character being worked on (the panels are separate pages: they ask here)
const fileOf = (p: string, use: Use) => path.join(itemDir(KIND, use.id, use.from === "project" ? p : null), "item.blend");

/**
 * Give a character a look and build it. A character other videos use from the library needs `scope`:
 * "everywhere" (the library's, so those videos change too) or "here" (a copy just for this video). Without it the
 * look is kept as pending and { ask: [the other videos] } comes back. Otherwise the look is written and
 * { started, done } comes back at once: `done` resolves when it's built (the studio is told as it goes).
 */
/** "everywhere": the library's copy (other videos change too); "here": a copy just for this video. */
export type Scope = "everywhere" | "here";
export type LookResult = { ask: string[] } | { started: true; id: string; version: number; done: Promise<void> };

export function setLook(p: string, as: string, look: unknown, { scope = null, by = "user" }: { scope?: Scope | null; by?: string } = {}): LookResult {
  const c = castEntry(p, as);
  const project = readProject(p);
  const clean = cleanLook(look, vocabulary(project.style), as);
  let use = useOf(p, KIND, as);
  if (use?.from === "library") {
    const others = usedBy(KIND, use.id, p);
    if (others.length && !scope) {
      pending.set(`${p}/${as}`, clean);
      tellCast(p);
      return { ask: others.map((o) => o.title ?? o.id) };
    }
    if (scope === "here") use = keepInProject(p, KIND, as);
  }
  pending.delete(`${p}/${as}`);
  use ??= { kind: KIND, as, id: freeId(KIND, as), from: "library" };
  const own = use.from === "project" ? p : null;
  const item = writeItem(KIND, use.id, { name: c.name, about: c.about, style: project.style, look: clean, by }, own);
  setUse(p, { ...use, version: item.version });
  const done = build(p, as, itemDir(KIND, use.id, own), project.style);
  done.catch(() => {});   // told to the studio already
  return { started: true, id: use.id, version: item.version, done };
}

async function build(p: string, as: string, dir: string, style: string | null | undefined): Promise<void> {
  const key = `${p}/${as}`;
  building.set(key, true);
  tellCast(p, { phase: "building", as });
  try {
    await buildItem(dir, style);
    building.delete(key);
    if ((readCast(p).selected ?? as) === as) await showFile(path.join(dir, "item.blend")).catch(() => {});   // the view shows the new look
    tellCast(p, { phase: "built", as });
  } catch (e) {
    building.delete(key);
    tellCast(p, { phase: "error", as, message: (e as Error).message });
    throw e;
  }
}

/** Answer the "everywhere or just this video?" question for a pending look. */
export function resolvePending(p: string, as: string, scope: unknown): LookResult | { cancelled: true } {
  const look = pending.get(`${p}/${as}`);
  if (!look) throw new Error(`no change to ${as} is waiting`);
  if (scope === "cancel") { pending.delete(`${p}/${as}`); tellCast(p); return { cancelled: true }; }
  if (scope !== "everywhere" && scope !== "here") throw new Error("everywhere, here or cancel");
  return setLook(p, as, look, { scope });
}

/** Use a character already in the library as one of this story's characters. */
export function useFromLibrary(p: string, as: string, id: string) {
  castEntry(p, as);
  const item = readItem(KIND, id);
  if (!item) throw new Error(`no character ${id} in the library`);
  setUse(p, { kind: KIND, as, id, from: "library", version: item.version });
  if (!item.built) build(p, as, itemDir(KIND, id), item.style).catch(() => {});
  else { showFile(path.join(itemDir(KIND, id), "item.blend")).catch(() => {}); tellCast(p); }
  return readCast(p);
}

/** Accept a library character's newer version (changed by another video). */
export function acceptNewer(p: string, as: string) {
  const use = useOf(p, KIND, as);
  if (use?.from !== "library") throw new Error(`${as} isn't from the library`);
  setUse(p, { ...use, version: readItem(KIND, use.id)?.version });
  tellCast(p);
  return readCast(p);
}

/** Work on one character: it's selected in every panel, and Blender's window shows it if it's built. */
export function selectCharacter(p: string, as: string) {
  castEntry(p, as);
  selected.set(p, as);
  showSelected(p);
  tellCast(p);
  return readCast(p);
}
/** Blender's window shows the selected character (on entering the stage, or opening the project in it). */
export function showSelected(p: string) {
  const { cast, selected: as } = readCast(p);
  const c = cast.find((x) => x.id === as);
  if (c?.use && c.item?.built) showFile(fileOf(p, c.use)).catch(() => {});
  return { showing: c?.item?.built ? as : null };
}

/** A character's thumbnail file (the library's or the project's copy), for the studio. */
export function thumbFile(p: string, as: string) {
  const use = useOf(p, KIND, as);
  if (!use) return null;
  const f = path.join(itemDir(KIND, use.id, use.from === "project" ? p : null), "thumb.png");
  return existsSync(f) ? f : null;
}
export function libraryThumb(id: string) {
  const f = path.join(itemDir(KIND, id), "thumb.png");
  return existsSync(f) ? f : null;
}

// ---------- Loranze AI designs the looks ----------

const running = new Map<string, { run: Turn | null }>();

/**
 * The looks in the AI's answer: its last `loranze-cast` block. The AI shares one conversation with the Story stage
 * and sometimes answers in a `loranze-story` (or plain json) block, or calls the list `cast`: all understood.
 */
export function parseCastBlock(answer: unknown): { characters: Raw[] } | null {
  const blocks = [...String(answer ?? "").matchAll(/```(loranze-cast|loranze-story|json)\s*\n([\s\S]*?)```/g)]
    .map((m): Raw => { try { return JSON.parse(m[2]); } catch (e) { if (m[1] === "loranze-cast") throw e; return null; } })
    .map((b): unknown => (b && typeof b === "object" ? b.characters ?? b.cast ?? b.storyboard?.cast : null))
    .filter((list): list is Raw[] => Array.isArray(list) && list.some((c) => c?.look));
  return blocks.length ? { characters: blocks.at(-1)! } : null;
}
const withoutCastBlock = (t: unknown) => String(t ?? "").replace(/```(loranze-cast|loranze-story|json)[\s\S]*?(```|$)/g, "").trim();

export function castAiStart(p: string, { message, say = null }: { message?: unknown; say?: string | null }) {
  if (running.has(p)) throw new Error("Loranze AI is already working on the characters.");
  const msg = String(message ?? "").trim().slice(0, 8000);
  if (!msg) throw new Error("Say something to Loranze AI.");
  const project = readProject(p);
  const { brief, storyboard } = readStory(p);
  const state = readCast(p);
  const vocab = vocabulary(project.style);
  const board = {
    title: project.title, topic: brief.topic, catch: brief.catch, hook: brief.hook,
    cast: state.cast.map((c) => ({ id: c.id, name: c.name, about: c.about, look: c.item?.look ?? null,
      in_shots: storyboard.scenes.flatMap((sc) => sc.shots).filter((s) => s.cast.includes(c.id))
        .map((s) => ({ shot: s.id, what: s.what, ...(s.sketch?.length && !s.sketchStale ? { storyboard: sketchWords(s.sketch, Object.fromEntries(storyboard.cast.map((k) => [k.id, k.name]))) } : {}) })) })),
  };
  const prompt = "The characters so far (looks the user may have changed by hand since your last answer; null: not made yet):\n```json\n" +
    JSON.stringify(board, null, 2) + "\n```\n\nThe style's look fields (each field, and what it can be):\n```json\n" +
    JSON.stringify(describeFields(vocab.fields, vocab), null, 1) +
    (vocab.example ? "\n```\n\nEvery look has exactly this shape (the style's template reads only these fields; colours are hex):\n```json\n" + JSON.stringify(vocab.example, null, 2) : "") +
    "\n```\n\nThe user says: " + msg + "\n\n(Answer with looks in a `loranze-cast` block, as your Characters brief says.)";
  const turn: { run: Turn | null } = { run: null };
  running.set(p, turn);
  broadcast({ type: "cast-ai", project: p, phase: "start", message: say ?? msg });
  try {
    turn.run = runTurn({
      cwd: projectPath(p), prompt, style: project.style, videoType: project.videoType, mode: "cast",
      onEvent: (ev) => {
        if (ev.type === "text") broadcast({ type: "cast-ai", project: p, phase: "text", text: withoutCastBlock(ev.text) });
        else if (ev.type === "done" || ev.type === "error") finishCast(p, ev);
      },
    });
  } catch (e) { running.delete(p); throw e; }
  return { started: true };
}

async function finishCast(p: string, ev: Extract<TurnEvent, { type: "done" | "error" }>) {
  running.delete(p);
  if (ev.type === "error") {
    broadcast({ type: "cast-ai", project: p, phase: "error", message: ev.message, limit: ev.limit, stopped: ev.stopped });
    return;
  }
  const reply = withoutCastBlock(ev.text);
  let block: { characters: Raw[] } | null = null, problem: string | null = null;
  try { block = parseCastBlock(ev.text); } catch (e) { problem = `Loranze couldn't read the AI's looks (${(e as Error).message}). Ask it to try again.`; }
  const known = new Set(readStory(p).storyboard.cast.map((c) => c.id));
  const looks = (Array.isArray(block?.characters) ? block.characters : []).filter((c) => known.has(c?.id) && c.look);
  broadcast({ type: "cast-ai", project: p, phase: "done", text: reply, made: looks.map((c) => c.id), problem, ms: ev.ms, cost: ev.cost, usage: ev.usage });
  for (const c of looks) {   // one after another: each appears as it's built
    try {
      // look fields written next to the look (not inside it) still count
      const { id: _id, name: _n, look, ...beside } = c;
      const r = setLook(p, c.id, { ...beside, ...look }, { by: "ai" });
      if ("done" in r) await r.done.catch(() => {});   // a build error is told with the character
    } catch (e) { broadcast({ type: "cast-ai", project: p, phase: "error", message: `${c.id}: ${(e as Error).message}` }); }
  }
}

export function castAiStop(p: string) {
  const t = running.get(p);
  if (!t) return { stopped: false };
  t.run?.stop();
  return { stopped: true };
}

/** For the API: a look change, without the build's promise. */
const withoutDone = <T extends object>(r: T) => { if ("done" in r) { const { done: _, ...rest } = r; return rest; } return r; };
export const changeLook = (p: string, as: string, look: unknown, scope: Scope | null) => withoutDone(setLook(p, as, look, { scope }));
export const answerPending = (p: string, as: string, scope: unknown) => withoutDone(resolvePending(p, as, scope));
