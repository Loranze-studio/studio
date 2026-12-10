// SPDX-License-Identifier: GPL-3.0-or-later
// The Animate stage (docs/PIPELINE.md): each shot card becomes a Blender shot. Loranze assembles it (a Blender with
// no window: the scene's set linked from the library, the shot's characters as library overrides, a shot camera,
// the length, the recorded voice), then Loranze AI acts it out in Blender's window (camera moves, faces, gestures,
// timed to the voice), watched live, one undo, changed afterwards like any shot.
import { existsSync, rmSync } from "node:fs";
import path from "node:path";
import { buildItem } from "./characters.ts";
import { itemDir, readItem, useOf } from "./library.ts";
import { projectPath, readJson, readProject, shotPath, typeNote, writeJson } from "./projects.ts";
import { aiStart, broadcast, edit, followAll, openView, preview, release } from "./shots.ts";
import { readStory, sketchWords, stageStatus } from "./story.ts";
import { GAP, timeShots } from "./voice.ts";
import type { AiEvent } from "./shots.ts";
import type { AnimateLine, AnimateQueue, AnimateShot, AnimateState, Kind, Line, ShotMeta, StudioEvent, Timing } from "./types.ts";

const fileOf = (p: string, kind: Kind, as: string): string | null => {
  const use = useOf(p, kind, as);
  if (!use) return null;
  const f = path.join(itemDir(kind, use.id, use.from === "project" ? p : null), "item.blend");
  const item = readItem(kind, use.id, use.from === "project" ? p : null);
  return existsSync(f) && (kind !== "set" || item?.thumb) ? f : null;   // a set counts once it's built
};
const making = new Set<string>();   // "project/shot" while it's assembled

/** The Animate stage's state: every shot card, in order, with what it needs and whether it's made and acted. */
export function readAnimate(p: string): AnimateState {
  const { storyboard: sb } = readStory(p);
  const timing = readJson<Partial<Timing>>(path.join(projectPath(p), "audio", "timing.json"), { lines: {} });
  const byLine: Record<string, Line> = Object.fromEntries(sb.lines.map((l) => [l.id, l]));
  const names: Record<string, string> = Object.fromEntries([...sb.cast, ...sb.sets].map((x) => [x.id, x.name]));
  const shots = sb.scenes.flatMap((sc) => sc.shots.map((sh): AnimateShot => {
    const set = sh.set ?? sc.set ?? null;   // a shot may be somewhere other than its scene's set
    const dir = shotPath(p, sh.id);
    const meta = readJson<ShotMeta>(path.join(dir, "shot.json"), {});
    let t = 0;
    const lines = sh.lines.map((id): AnimateLine => {
      const rec = timing.lines?.[id];
      const at = Math.round(t * 100) / 100;
      const words = rec?.words?.map((w) => ({ text: w.text, start: Math.round((t + w.start) * 100) / 100, end: Math.round((t + w.end) * 100) / 100 }));
      const out = { id, who: byLine[id]?.who, text: byLine[id]?.text, start: at, seconds: rec?.seconds ?? null, ...(words?.length ? { words } : {}) };
      if (rec) t += rec.seconds + GAP;
      return out;
    });
    const missing = [
      ...(set && !fileOf(p, "set", set) ? [`the set ${names[set] ?? set} (World)`] : []),
      ...sh.cast.filter((c) => !fileOf(p, "character", c)).map((c) => `${names[c] ?? c} (Characters)`),
    ];
    return {
      id: sh.id, scene: sc.id, sceneTitle: sc.title, set, setName: set ? names[set] ?? null : null,
      cast: sh.cast.map((c) => ({ id: c, name: names[c] ?? c })), what: sh.what, camera: sh.camera, seconds: sh.seconds, lines,
      storyboard: sketchWords(sh.sketch, names, sh.sketchStale), sound: sh.sound ?? "",
      made: existsSync(path.join(dir, "shot.blend")), making: making.has(`${p}/${sh.id}`),
      animated: !!meta.animated, preview: existsSync(path.join(dir, "previews", "frame.png")), version: meta.version ?? 0,
      missing,
    };
  }));
  const q = queues.get(p);
  const music = musicFile(p);
  return { shots, fps: readProject(p).fps ?? 24, music: music ? path.basename(music) : null, queue: q ? { current: q.current, done: q.done, total: q.total, stopping: q.stopping } : null };
}

const tellAnimate = (p: string, extra: Partial<Pick<Extract<StudioEvent, { type: "animate" }>, "phase" | "shot" | "message">> = {}) => broadcast({ type: "animate", project: p, animate: readAnimate(p), stages: stageStatus(p), ...extra });
const shotOf = (p: string, id: string) => {
  const s = readAnimate(p).shots.find((x) => x.id === id);
  if (!s) throw new Error(`${id} isn't one of the story's shots`);
  return s;
};

/**
 * Assemble a shot from its card. A shot already made is left alone unless `again` (that throws away what was
 * done in it). The set and the characters must be built first.
 */
export async function makeShot(p: string, id: string, { again = false }: { again?: boolean } = {}) {
  const s = shotOf(p, id);
  if (s.made && !again) return { made: true, kept: true };
  if (s.missing.length) throw new Error(`${id} needs ${s.missing.join(" and ")} first.`);
  const key = `${p}/${id}`;
  if (making.has(key)) throw new Error(`${id} is being made already.`);
  making.add(key);
  tellAnimate(p, { phase: "making", shot: id });
  try {
    const dir = shotPath(p, id);
    await release(p, id);
    if (again) for (const f of ["shot.blend", "shot.blend1", "manifest.json"]) rmSync(path.join(dir, f), { force: true });
    const project = readProject(p);
    const fps = project.fps ?? 24;
    const timing = readJson<Partial<Timing>>(path.join(projectPath(p), "audio", "timing.json"), { lines: {} });
    const nameOf = (c: { id: string; name: string }) => {
      const use = useOf(p, "character", c.id);
      return (use && readItem("character", use.id, use.from === "project" ? p : null)?.name) ?? c.name;
    };
    const spec = {
      id, what: s.what, fps, frames: Math.max(1, Math.round(s.seconds * fps)),
      set: s.set ? { file: fileOf(p, "set", s.set) } : null,
      cast: s.cast.map((c) => ({ id: c.id, name: nameOf(c), file: fileOf(p, "character", c.id) })),
      lines: s.lines.filter((l) => l.seconds != null && timing.lines?.[l.id]).map((l) => ({ file: path.join(projectPath(p), "audio", "lines", `${l.id}.mp3`), start: l.start })),
    };
    writeJson(path.join(dir, "assemble.json"), spec);
    await buildItem(dir, project.style, "assemble_shot.py");
    writeJson(path.join(dir, "shot.json"), { what: s.what, made: new Date().toISOString(), from: "card", animated: false, version: 1 });
    making.delete(key);
    tellAnimate(p, { phase: "made", shot: id });
    return { made: true };
  } catch (e) {
    making.delete(key);
    tellAnimate(p, { phase: "error", shot: id, message: (e as Error).message });
    throw e;
  }
}

/** The video's music, if it has one: audio/music.* (mp3, m4a, wav, ogg, aac, flac). */
export function musicFile(p: string): string | null {
  const dir = path.join(projectPath(p), "audio");
  for (const ext of ["mp3", "m4a", "wav", "ogg", "aac", "flac"]) {
    const f = path.join(dir, `music.${ext}`);
    if (existsSync(f)) return f;
  }
  return null;
}

/**
 * A story shot's sound as it is now: its recorded lines (from the voice step's timing, so a line recorded or
 * changed after the shot was made is heard too) and the music from where the shot starts in the video. null: not
 * a story shot.
 */
export function shotSound(p: string, id: string) {
  let shots: AnimateShot[];
  try { shots = readAnimate(p).shots; } catch { return null; }
  let offset = 0;
  const s = shots.find((x) => x.id === id || ((offset += x.seconds), false));
  if (!s) return null;
  const lines = s.lines.filter((l) => l.seconds != null)
    .map((l) => ({ file: path.join(projectPath(p), "audio", "lines", `${l.id}.mp3`), start: l.start }))
    .filter((l) => existsSync(l.file));
  const music = musicFile(p);
  return { lines, music: music ? { file: music, offset: Math.round(offset * 1000) / 1000, volume: 0.35 } : null };
}

/** Assemble every shot that isn't made yet and can be, one after another. Returns at once. */
export function makeShots(p: string) {
  timeShots(p);   // each shot as long as its recorded lines take
  const todo = readAnimate(p).shots.filter((s) => !s.made && !s.missing.length).map((s) => s.id);
  (async () => { for (const id of todo) await makeShot(p, id).catch(() => {}); })();
  return { started: todo.length };
}

/** Open a shot in Blender's window (made first if it isn't). */
export async function openShot(p: string, id: string) {
  await makeShot(p, id);
  return openView({ project: p, shot: id });
}

// How characters act, how the camera moves and how the place lives are the style's (styles/<style>/director.md, with
// its kit): this only points there, so any style brings its own.
const ACTING = `Act it the way this project's style says (its brief: the acting, the camera and life rules, and the
style's kit when it has one). The characters are library characters linked into this shot as overrides: move, pose
and keyframe them freely, but don't edit their meshes or materials. Nothing is ever frozen: every character keeps
moving and reacting for the whole shot, and the camera keeps moving.`;

const FRAMING = `Framing and light (check every one with look before you finish; fix and look again if any fails):
- Every character on the card is clearly in frame for the whole shot: at least the whole head and face and the
  shoulders, never cut by the frame edge. A close-up on hands or an object still keeps the face of whoever acts in
  frame (go wider or lower).
- With two characters, both read: neither is mostly off the edge of the frame or hidden behind the other.
- The card's action reads in the frame: the object it's about (the lock, the chest, the screen) is in frame when it
  matters, and the action happens to it as written (a lock "snapped shut on the chest" is on the chest, not held).
  Render the key frame and say plainly, in one line per beat, what the picture shows; if it isn't the card, fix it.
- Faces read at phone size: the face marks sit on the front of the head toward the lens (the style's cheat), big
  enough for the card's emotion ("eyes huge" means visibly big eyes).
- The characters read clearly against the set: if they look dark or muddy (clothes merging into the background),
  add a soft fill light for this shot only (an area light near the camera aimed at them, named "Shot fill"), or move
  them into the light. Don't change the set itself.`;

/** Loranze AI acts the shot out in Blender's window (one AI turn, one undo), from its card and the voice. */
export async function animateShot(p: string, id: string, { ask = "" }: { ask?: string } = {}) {
  timeShots(p);   // the voice is the clock: the card's length follows the recorded lines
  await openShot(p, id);
  const s = shotOf(p, id);
  const fps = readAnimate(p).fps;
  const frames = Math.max(1, Math.round(s.seconds * fps));
  await edit(p, id, "set_range", { start: 1, end: frames });   // a shot made before the voice was timed gets the right length
  // the video's type: how its shots are acted out (pace, who leads, reactions, hero frames)
  const project = readProject(p);
  const typed = typeNote(project.videoType, "animate");
  const message = [
    `Animate this shot (${id}, ${s.seconds} s = frames 1-${frames} at ${fps} fps) from its card. It is already assembled: the set "${s.setName ?? "none"}" (linked from the library: don't change it), ${s.cast.length ? s.cast.map((c) => c.name).join(" and ") : "no characters"} standing on the set's mark, and "Shot camera" where the set's camera is.`,
    `The card: ${s.what || "(no description)"}\nThe camera: ${s.camera || "the style's default"}`,
    s.storyboard ? `The storyboard sketch (rough framing from the Story stage: where everyone stands, how big they are in the frame, which way they face, their moods and the movement. Use it for the composition, in the style's look, with the real set and characters; if it disagrees with the card, follow the card):\n${s.storyboard}` : "",
    s.sound ? `What we hear besides the words (for the timing of the action: a gesture or a move lands on the sound): ${s.sound}` : "",
    s.lines.length ? `What's said (times from the shot's start):\n${s.lines.map((l) => `- ${l.start.toFixed(2)} s, ${l.who}: "${l.text}"${l.seconds ? ` (${l.seconds.toFixed(2)} s)` : " (not recorded yet: allow ~2.5 words a second)"}${l.words?.length ? `\n  word by word (s → frame): ${l.words.map((w) => `${w.text} ${w.start.toFixed(2)}→${Math.round(w.start * fps) + 1}`).join(", ")}` : ""}`).join("\n")}` : "Nothing is said in this shot.",
    "Do it in this order: first plan the action beats and land each on its word or sound (who does what, when); then stage the characters' movement through the set (where they start, where they go: they arrive, step, walk, lean, they don't wait on their marks); then the shot camera that serves that action (the style's camera rules); then the faces, gestures and life on top. Check with look (frames mode) and fix what's wrong.",
    FRAMING,
    ACTING,
    typed,
    ask ? `The user adds: ${ask}` : "",
  ].filter(Boolean).join("\n\n");
  const r = await aiStart(p, id, { message, label: ask ? `Act it out. ${ask}` : "Act it out from its card and the voice" });
  tellAnimate(p, { phase: "animating", shot: id });
  return r;
}

// ---------- animate everything: every shot not acted yet, one after another ----------

const queues = new Map<string, AnimateQueue>();

/** The end of the AI turn on a shot (done or error). */
const turnEnded = (p: string, id: string) => new Promise<AiEvent>((res) => {
  const stop = followAll((ev) => {
    if (ev.type === "ai" && ev.project === p && ev.shot === id && (ev.phase === "done" || ev.phase === "error")) { stop(); res(ev as AiEvent); }
  });
});

/**
 * Act out every shot that isn't acted yet (and can be: its set and characters are built), in story order, one
 * AI turn after another, each watched live in Blender's window. Returns at once; the studio is told as it goes.
 */
export function animateAll(p: string) {
  if (queues.has(p)) throw new Error("Loranze is already animating every shot.");
  const todo = readAnimate(p).shots.filter((s) => !s.animated && !s.missing.length).map((s) => s.id);
  if (!todo.length) return { started: 0 };
  const q: AnimateQueue = { current: null, done: 0, total: todo.length, stopping: false };
  queues.set(p, q);
  tellAnimate(p, { phase: "queue" });
  (async () => {
    let problem: string | null = null;
    for (const id of todo) {
      if (q.stopping) break;
      q.current = id;
      tellAnimate(p, { phase: "queue" });
      const ended = turnEnded(p, id);
      try {
        await animateShot(p, id);
      } catch (e) {
        const msg = (e as Error).message;
        if (/already working/.test(msg)) { /* a turn on it is running: wait for that one */ }
        else { problem = `${id}: ${msg}`; break; }
      }
      const ev = await ended;
      if (ev.phase === "error" && ev.limit) { problem = `Your Claude plan's limit is reached for now (${id}). Animate everything again later to go on.`; break; }
      q.done++;
    }
    queues.delete(p);
    tellAnimate(p, { phase: problem ? "error" : "queue-done", ...(problem ? { shot: q.current, message: problem } : {}) });
  })();
  return { started: todo.length };
}

/** Stop animating everything after the shot being acted now. */
export function stopAnimateAll(p: string) {
  const q = queues.get(p);
  if (!q) return { stopping: false };
  q.stopping = true;
  tellAnimate(p, { phase: "queue" });
  return { stopping: true };
}

// after an AI turn on a story shot: it's acted, and its picture is a frame from the middle
followAll(async (event) => {
  if (event.type !== "ai" || (event.phase !== "done" && event.phase !== "error") || !event.project || !event.shot || event.shot.includes("--")) return;
  const ev = event as AiEvent;
  let s: AnimateShot;
  try { s = shotOf(ev.project, ev.shot); } catch { return; }
  const f = path.join(shotPath(ev.project, ev.shot), "shot.json");
  const meta = readJson<ShotMeta>(f, {});
  if (ev.phase === "done" && (ev.changed?.length || ev.undo)) writeJson(f, { ...meta, animated: true, version: (meta.version ?? 0) + 1 });
  await preview(ev.project, ev.shot, { frame: Math.max(1, Math.round((s.seconds * readAnimate(ev.project).fps) / 2)), size: 540 }).catch(() => {});
  tellAnimate(ev.project, { phase: "animated", shot: ev.shot });
});
