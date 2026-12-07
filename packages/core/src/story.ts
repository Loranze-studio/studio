// SPDX-License-Identifier: GPL-3.0-or-later
// The Story stage (docs/PIPELINE.md), a wizard of two steps. First the topic: Loranze AI researches what's doing
// well (web search) and puts scored topic cards on the board; picking one names the video. Then the story: the
// brief, the hook, the script and the storyboard, made in a conversation with Loranze AI and edited by hand on the
// board. The AI has no other tools here. It answers in words plus a
// `loranze-story` block, which Loranze checks and writes. Every change (the AI's or the user's) is snapshotted first,
// so the Story has its own undo. And the stage bar's ticks: what each stage still needs.
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { runTurn, type Turn, type TurnEvent } from "@loranze/agent";
import { STAGES, aiTitle, projectPath, readJson, readProject, slug, writeJson, writeStage, writeTitle } from "./projects.ts";
import { readItem } from "./library.ts";
import { broadcast, currentView, showFrame } from "./shots.ts";
import type { Brief, Entry, Line, Scene, SketchShape, Stage, StageState, Story, StoryChatTurn, StoryShot, StoryStep, Storyboard, TopicCard } from "./types.ts";

/** JSON from outside (the AI's block, the board): checked field by field before anything is written. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = any;

const storyDir = (p: string) => path.join(projectPath(p), "story");
const historyDir = (p: string) => path.join(storyDir(p), ".history");
const KEEP = 30;   // story undo steps kept
const EMPTY_BRIEF: Omit<Brief, "step"> = { topic: "", audience: "", catch: "", seconds: null, notes: "", hooks: [], hook: "", topics: [] };
/** The wizard's steps, in order: find the topic, then write the story. */
export const STORY_STEPS: readonly StoryStep[] = ["topic", "story", "voice"];
const isStep = (s: unknown): s is StoryStep => STORY_STEPS.includes(s as StoryStep);

/** A checked change to the story (cleanStory's answer). */
export interface StoryUpdate {
  brief?: Partial<Pick<Brief, "topic" | "audience" | "catch" | "notes" | "seconds" | "research">>;
  hooks?: string[];
  hook?: string;
  storyboard?: CleanStoryboard;
  topics?: TopicCard[];
  star?: { id: string; on: boolean };
  step?: StoryStep;
}
/** A checked storyboard: `cast` / `sets` null when the update left them out (the board keeps the ones it has). */
type CleanStoryboard = Omit<Storyboard, "cast" | "sets"> & { cast: Entry[] | null; sets: Entry[] | null };

// ---------- reading and writing ----------

export function readStory(p: string): Story {
  const dir = storyDir(p);
  const saved = readJson<Partial<Brief>>(path.join(dir, "brief.json"), {});
  // a story from before the wizard: past the topic step if it has a topic
  const step: StoryStep = isStep(saved.step) ? saved.step : saved.topic ? "story" : "topic";
  return {
    brief: { ...EMPTY_BRIEF, ...saved, step },
    storyboard: { cast: [], sets: [], scenes: [], lines: [], ...readJson(path.join(dir, "storyboard.json"), {}) },
    undo: history(p).length,
  };
}

const history = (p: string): number[] => existsSync(historyDir(p))
  ? readdirSync(historyDir(p)).filter((n) => /^\d+$/.test(n)).map(Number).sort((a, b) => a - b) : [];

function snapshot(p: string) {
  const all = history(p);
  const n = (all.at(-1) ?? 0) + 1;
  const to = path.join(historyDir(p), String(n));
  mkdirSync(to, { recursive: true });
  for (const f of ["brief.json", "storyboard.json"]) {
    const from = path.join(storyDir(p), f);
    if (existsSync(from)) cpSync(from, path.join(to, f));
  }
  for (const old of all.slice(0, Math.max(0, all.length + 1 - KEEP))) rmSync(path.join(historyDir(p), String(old)), { recursive: true, force: true });
}

/** The readable copies, for people and for git: story/brief.md and story/script.md. */
function writeReadable(p: string, brief: Brief, sb: Storyboard) {
  const dir = storyDir(p);
  const b = [`# ${readProject(p).title}`, "",
    `- **Topic:** ${brief.topic || "…"}`, `- **For:** ${brief.audience || "…"}`, `- **The catch:** ${brief.catch || "…"}`,
    `- **Length:** ${brief.seconds ? `${brief.seconds} s` : "…"}`, ...(brief.notes ? [`- **Requirements:** ${brief.notes}`] : []), "", "## The hook", "", brief.hook || "(not picked yet)", ""];
  if (brief.hooks.length) b.push("## Hook options", "", ...brief.hooks.map((h) => `- ${h}`), "");
  if (brief.topics.length) {
    b.push("## Topic ideas", "");
    for (const t of brief.topics) {
      b.push(`- ${t.starred ? "★ " : ""}**${t.title}** (hook ${t.scores.hook}, style ${t.scores.style}, demand ${t.scores.demand}): ${t.angle}`);
      if (t.why) b.push(`  ${t.why}`);
      for (const u of t.sources) b.push(`  - ${u}`);
    }
    b.push("");
  }
  writeFileSync(path.join(dir, "brief.md"), b.join("\n"));
  const lines: Record<string, Line> = Object.fromEntries(sb.lines.map((l) => [l.id, l]));
  const s = ["# Script", ""];
  for (const sc of sb.scenes) {
    s.push(`## ${sc.title || sc.id}${sc.set ? ` (set: ${sc.set})` : ""}`, "");
    for (const sh of sc.shots) {
      s.push(`**${sh.id}** · ${sh.seconds} s · ${sh.what}${sh.camera ? ` _(${sh.camera})_` : ""}`, "");
      const drawn = sketchWords(sh.sketch, Object.fromEntries(sb.cast.map((c) => [c.id, c.name])), sh.sketchStale);
      if (drawn) s.push(`- Storyboard: ${drawn}`);
      if (sh.sound) s.push(`- Sound: ${sh.sound}`);
      if (drawn || sh.sound) s.push("");
      for (const id of sh.lines) if (lines[id]) s.push(`> **${lines[id].who}:** ${lines[id].text}`, "");
    }
  }
  writeFileSync(path.join(dir, "script.md"), s.join("\n"));
}

/**
 * Change the story: `update` holds any of { brief (merged field by field), hooks, hook, storyboard (replaced),
 * topics (replaced; a card keeps its star), star: {id, on}, step }.
 * Checked first (cleanStory), snapshotted, written, and every panel told.
 */
export function writeStory(p: string, update: unknown, { by = "user" }: { by?: string } = {}): Story {
  const now = readStory(p);
  const clean = cleanStory(update, { cast: now.storyboard.cast });
  // the AI names the video (a short title for the board), unless the user has chosen its title
  if (by === "ai" && update && typeof update === "object" && typeof (update as Raw).title === "string") aiTitle(p, (update as Raw).title);
  const brief: Brief = { ...now.brief, ...clean.brief };
  if (clean.hooks) {
    // hooks with their own version of the story stay (they're storyboards of their own); new ones are added
    const kept = by !== "ai" ? [] : now.brief.hooks.filter((h) => !clean.hooks!.includes(h) && (h === now.brief.hook || existsSync(hookFile(p, h))));
    brief.hooks = [...kept, ...clean.hooks].slice(-10);
  }
  if (clean.hook !== undefined) brief.hook = clean.hook;
  if (brief.hook && !brief.hooks.includes(brief.hook)) brief.hooks = [...brief.hooks, brief.hook].slice(-10);
  if (clean.topics) {
    const starred = new Set(now.brief.topics.filter((t) => t.starred).map((t) => t.id));
    brief.topics = clean.topics.map((t) => ({ ...t, starred: t.starred ?? starred.has(t.id) }));
  }
  const star = clean.star;
  if (star) brief.topics = brief.topics.map((t) => (t.id === star.id ? { ...t, starred: star.on } : t));
  if (clean.step) brief.step = clean.step;
  // the cast and the sets stay unless the update has its own lists; one named in a shot but not listed is added
  const storyboard: Storyboard = clean.storyboard ? { ...clean.storyboard, cast: clean.storyboard.cast ?? now.storyboard.cast, sets: clean.storyboard.sets ?? now.storyboard.sets } : now.storyboard;
  const listed = (list: Entry[], ids: Set<string | null | undefined>): Entry[] => { const have = new Set(list.map((x) => x.id)); return [...list, ...cleanList([...ids].filter((x) => x && !have.has(x)), 12)]; };
  storyboard.cast = listed(storyboard.cast ?? [], new Set(storyboard.scenes.flatMap((sc) => sc.shots.flatMap((sh) => sh.cast))));
  storyboard.sets = listed(storyboard.sets ?? [], new Set(storyboard.scenes.flatMap((sc) => [sc.set, ...sc.shots.map((sh) => sh.set)]).filter(Boolean)));
  for (const sc of storyboard.scenes) for (const sh of sc.shots) if (sh.set === null || sh.set === sc.set) delete sh.set;
  // the shot's words win: a sketch whose shot was changed by hand is out of date until Loranze AI draws it again
  if (clean.storyboard) {
    const before = new Map(now.storyboard.scenes.flatMap((sc) => sc.shots).map((sh) => [sh.id, sh]));
    for (const sh of storyboard.scenes.flatMap((sc) => sc.shots)) {
      if (!sh.sketch) { delete sh.sketchStale; continue; }
      if (by === "ai") { delete sh.sketchStale; continue; }
      const old = before.get(sh.id);
      if (by === "user" && old && (old.what !== sh.what || old.camera !== sh.camera)) sh.sketchStale = true;
    }
  }
  snapshot(p);
  writeJson(path.join(storyDir(p), "brief.json"), brief);
  writeJson(path.join(storyDir(p), "storyboard.json"), storyboard);
  // the active hook's version is always the story as it is: every change lands on that hook
  if (brief.hook.trim() && (storyboard.scenes.length || storyboard.lines.length)) {
    mkdirSync(hooksDir(p), { recursive: true });
    writeJson(hookFile(p, brief.hook), { hook: brief.hook, at: new Date().toISOString(), storyboard });
  }
  writeReadable(p, brief, storyboard);
  const out = readStory(p);
  broadcast({ type: "story", project: p, by, story: out, stages: stageStatus(p), title: readProject(p).title });
  return out;
}

/**
 * The user picked a topic card: it becomes the video's topic (and, where they are still empty, its catch and
 * audience), the video is named after it, and the wizard moves on to the story.
 */
export function chooseTopic(p: string, topicId: string): Story {
  const { brief } = readStory(p);
  const t = brief.topics.find((x) => x.id === topicId);
  if (!t) throw new Error("That topic isn't on the board any more.");
  writeTitle(p, t.title, { byUser: false });
  return writeStory(p, {
    brief: { topic: t.title, catch: brief.catch || t.angle, audience: brief.audience || t.audience },
    step: "story",
  });
}

/** What Loranze AI is asked when it drafts the whole story at once (after a topic is picked, or from the board). */
const DRAFT = "Draft the whole story now, in this one answer, without asking anything first: three hooks (set `hook` " +
  "to the strongest), the script, and every scene and shot. Build it on the brief's topic, catch and audience, follow " +
  "its requirements (notes) and length if set (else the type's usual length), and the video type's rules: who speaks, the " +
  "pace, the word budget. Then say in a sentence what you made " +
  "and what I might want to change.";

/** Pick a topic and have Loranze AI draft the whole story from it straight away (the one-click script). */
export async function useTopic(p: string, topicId: string): Promise<Story> {
  const out = chooseTopic(p, topicId);
  await storyAiStart(p, { message: DRAFT, say: "Draft the story from this topic" }).catch(() => {});   // already busy: the user can ask again
  return out;
}

/** What Loranze AI is asked first when a project arrives with its topic (from Surprise me or the form): get to know
 * it, write that down, then draft. */
const KICKOFF = "This project arrived with its topic. First get to know it: a few quick web searches to understand " +
  "what it is, the real facts (the why and the how), why people are looking at it right now, and who is. Put what " +
  "you found in the brief's `research` as plain text under these headings: What it is, Why now, Who's watching, The " +
  "facts (each with its source link), The angle. Set the brief's `catch` and `audience` from it. Then, in this same " +
  "answer: " + DRAFT.charAt(0).toLowerCase() + DRAFT.slice(1);

/**
 * The first turn of a project that came with its topic: Loranze AI researches it and drafts the story, by itself.
 * Only once: not when the story already has something, the conversation has started, or Loranze AI is busy.
 */
export async function kickoffStory(p: string): Promise<{ started: boolean }> {
  const { brief, storyboard } = readStory(p);
  if (!brief.topic || storyboard.scenes.length || storyboard.lines.length || running.has(p) || readStoryChat(p).length) return { started: false };
  if (brief.step === "topic") writeStory(p, { step: "story" });
  await storyAiStart(p, { message: KICKOFF, say: "Get to know the topic, then draft the story" });
  return { started: true };
}

// ---------- hooks: each one keeps its own version of the story ----------

/** story/hooks/<key>.json: the storyboard as it was with that hook, so going back to a hook brings its version back. */
const hooksDir = (p: string) => path.join(storyDir(p), "hooks");
const hookKey = (h: string) => createHash("sha1").update(h.trim()).digest("hex").slice(0, 12);
const hookFile = (p: string, h: string) => path.join(hooksDir(p), `${hookKey(h)}.json`);
const REWORK = (hook: string) => `The hook is now: “${hook}”. Rework the opening so it matches: shot 1 (what we see, the camera, its sketch, ` +
  "its sound) and its line, and the next shot or two only as much as needed so it flows on. Keep everything else as it is, " +
  "and keep the length. Don't change the hook or the list of hooks.";

/**
 * Hooks are versions of the story, each with its own opening. `hook` alone: make it the active one (one chosen
 * before brings its version back, no AI; a new one starts from the story as it is, and Loranze AI reworks the
 * opening). With `from` (the active hook): its words changed; the same version, its opening reworked to match.
 */
export async function chooseHook(p: string, b: { hook?: unknown; from?: unknown }): Promise<{ story: Story; restored: boolean; reworking: boolean }> {
  const hook = text(b.hook, 600), from = typeof b.from === "string" ? b.from : null;
  if (!hook) throw new Error("Which hook?");
  if (running.has(p)) throw new Error("Loranze AI is still working on the story: wait for it, or press Stop, then change the hook.");
  const now = readStory(p);
  if (hook === now.brief.hook) return { story: now, restored: false, reworking: false };
  // the active hook's version, as it is (a story from before versions has none yet)
  if (now.brief.hook.trim() && (now.storyboard.scenes.length || now.storyboard.lines.length) && from !== now.brief.hook) {
    mkdirSync(hooksDir(p), { recursive: true });
    writeJson(hookFile(p, now.brief.hook), { hook: now.brief.hook, at: new Date().toISOString(), storyboard: now.storyboard });
  }
  let story: Story;
  if (from && from === now.brief.hook) {
    rmSync(hookFile(p, from), { force: true });
    story = writeStory(p, { hook, hooks: now.brief.hooks.map((h) => (h === from ? hook : h)) }, { by: "hook" });
  } else {
    const kept = readJson<{ storyboard?: unknown } | null>(hookFile(p, hook), null);
    if (kept?.storyboard) return { story: writeStory(p, { hook, storyboard: kept.storyboard }, { by: "hook" }), restored: true, reworking: false };
    story = writeStory(p, { hook }, { by: "hook" });
  }
  if (!story.storyboard.scenes.length) return { story, restored: false, reworking: false };
  await storyAiStart(p, { message: REWORK(hook), say: `${from ? "Changed the hook" : "New hook"}: “${hook.slice(0, 120)}”` });
  return { story, restored: false, reworking: true };
}

/** The hooks as versions: each one's first shot (to show it), its length, and which is active. */
export function hookVersions(p: string) {
  const { brief, storyboard } = readStory(p);
  return brief.hooks.map((hook) => {
    const sb = hook === brief.hook ? storyboard : readJson<{ storyboard?: Storyboard } | null>(hookFile(p, hook), null)?.storyboard;
    const shots = sb?.scenes.flatMap((sc) => sc.shots) ?? [];
    return { hook, active: hook === brief.hook, version: !!sb, first: shots[0] ?? null, shots: shots.length, seconds: Math.round(shots.reduce((t, x) => t + x.seconds, 0)) };
  });
}

/** Draft (or redraft) the whole story from the brief. */
export const draftStory = (p: string) => storyAiStart(p, { message: DRAFT, say: "Draft the whole story" });

/** Put the story back as it was before its last change. */
export function storyUndo(p: string): Story {
  const all = history(p);
  if (!all.length) return readStory(p);
  const from = path.join(historyDir(p), String(all.at(-1)!));
  for (const f of ["brief.json", "storyboard.json"]) {
    const src = path.join(from, f), dst = path.join(storyDir(p), f);
    if (existsSync(src)) cpSync(src, dst); else rmSync(dst, { force: true });
  }
  rmSync(from, { recursive: true, force: true });
  const out = readStory(p);
  writeReadable(p, out.brief, out.storyboard);
  broadcast({ type: "story", project: p, by: "undo", story: out, stages: stageStatus(p) });
  return out;
}

// ---------- checking what the AI (or the board) sends ----------

const text = (v: unknown, max = 2000) => (typeof v === "string" ? v.trim().slice(0, max) : "");
function id(v: unknown, fallback: string): string;
function id(v: unknown, fallback: null): string | null;
function id(v: unknown, fallback: string | null): string | null { const s = slug(v ?? ""); return s === "untitled" ? fallback : s; }

// ---------- sketches: a few rough shapes per shot ----------

/**
 * A shot's sketch in plain words, for whoever builds the shot (the set, the characters' poses, the camera and the
 * acting): who stands where and how big, which way they face, their moods, the main objects, the horizon, the
 * movement, the words on screen. The storyboard is the director's framing; the builders follow it in the style's look.
 */
const POSE_WORDS: Record<string, string> = { stand: "standing", walk: "walking", run: "running", point: "pointing", cheer: "cheering, arms up", sit: "sitting", fall: "falling" };
export function sketchWords(shapes: SketchShape[] | undefined, names: Record<string, string> = {}, stale = false): string {
  if (!shapes?.length || stale) return "";
  const at = (x: number, y: number) => `${y < 34 ? "top" : y < 67 ? "middle" : "bottom"} ${x < 34 ? "left" : x < 67 ? "centre" : "right"}`;
  const who = (l?: string) => (l ? names[l.toLowerCase()] ?? l : null);
  const dir = (dx: number, dy: number) => [dy < -8 ? "up" : dy > 8 ? "down" : "", dx < -8 ? "left" : dx > 8 ? "right" : ""].filter(Boolean).join(" and ") || "in place";
  const out = shapes.map((k): string => {
    switch (k.t) {
      case "ground": return `the ground/horizon ${k.y < 45 ? "high" : k.y < 70 ? "across the middle" : "low"} in the frame`;
      case "figure": return `${who(k.label) ?? "a figure"} ${POSE_WORDS[k.pose ?? "stand"]} at the ${at(k.x, k.y)}, ${k.face === "left" ? "facing left" : k.face === "right" ? "facing right" : "facing us"}, about ${Math.round(k.h)}% of the frame's height${k.h >= 60 ? " (full figure, close)" : k.h <= 25 ? " (small: a wide view)" : ""}`;
      case "head": return `close-up of ${who(k.label) ?? "a face"} at the ${at(k.x, k.y)}, ${k.mood ?? "neutral"}, the face about ${Math.round(k.r * 2)}% of the frame`;
      case "box": return `${k.label ? `“${who(k.label)}”` : "a block"} (a ${k.w > 50 || k.h > 50 ? "large" : "small"} shape${k.fill && k.fill !== "none" ? `, ${k.fill === "mark" ? "yellow" : k.fill === "fresh" ? "green" : k.fill === "warm" ? "orange" : k.fill === "accent" ? "blue" : "dark"}` : ""}) at the ${at(k.x + k.w / 2, k.y + k.h / 2)}`;
      case "circle": return `${k.label ? `“${who(k.label)}”` : "a round thing"}${k.fill && k.fill !== "none" ? ` (${k.fill === "mark" ? "yellow" : k.fill === "fresh" ? "green" : k.fill === "warm" ? "orange" : k.fill === "accent" ? "blue" : "dark"})` : ""} at the ${at(k.x, k.y)}`;
      case "arrow": return at(k.x1, k.y1) === at(k.x2, k.y2) ? `a short movement ${dir(k.x2 - k.x1, k.y2 - k.y1)} at the ${at(k.x1, k.y1)}` : `movement ${dir(k.x2 - k.x1, k.y2 - k.y1)} (from the ${at(k.x1, k.y1)} to the ${at(k.x2, k.y2)})`;
      case "line": return at(k.x1, k.y1) === at(k.x2, k.y2) ? "a drawn shape" : `a line from the ${at(k.x1, k.y1)} to the ${at(k.x2, k.y2)}`;
      case "text": return `words on screen: “${k.text}” at the ${at(k.x, k.y)}`;
      case "sun": return `the sun/a light at the ${at(k.x, k.y)}`;
      case "cloud": return `a cloud at the ${at(k.x, k.y)}`;
      case "path": return "a drawn shape";
    }
  });
  return out.filter((x, i) => x !== "a drawn shape" || out.indexOf(x) === i).join("; ");
}

const POSES = ["stand", "walk", "run", "point", "cheer", "sit", "fall"], FACES = ["left", "right", "front"];
const MOODS = ["happy", "sad", "surprised", "neutral", "angry", "scared"], FILLS = ["none", "accent", "mark", "warm", "fresh", "ink"];
/** A shot's sketch, checked: known shapes only, numbers in reach, short words, at most 16 shapes; a path only of
 * drawing commands and numbers. Nothing if there's nothing usable. */
export function cleanSketch(v: unknown): SketchShape[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const n = (x: unknown, lo = -20, hi = 120) => { const k = Number(x); return Number.isFinite(k) ? Math.max(lo, Math.min(hi, Math.round(k * 10) / 10)) : null; };
  const label = (x: unknown) => (typeof x === "string" && x.trim() ? { label: x.trim().slice(0, 30) } : {});
  const pick = <T extends string>(x: unknown, from: string[]) => (from.includes(x as string) ? (x as T) : undefined);
  const fill = (x: unknown) => { const f = pick<NonNullable<Extract<SketchShape, { t: "box" }>["fill"]>>(x, FILLS); return f ? { fill: f } : {}; };
  const out: SketchShape[] = [];
  for (const raw of v.slice(0, 24)) {
    const r = (raw ?? {}) as Record<string, unknown>;
    const t = r.t ?? r.type;
    let shape: SketchShape | null = null;
    if (t === "ground") { const y = n(r.y, 0, 100); if (y != null) shape = { t, y }; }
    else if (t === "figure") {
      const x = n(r.x), y = n(r.y), h = n(r.h ?? r.size, 4, 100);
      if (x != null && y != null && h != null) { const pose = pick<"stand">(r.pose, POSES), face = pick<"left">(r.face, FACES); shape = { t, x, y, h, ...label(r.label), ...(pose ? { pose } : {}), ...(face ? { face } : {}) }; }
    } else if (t === "head") {
      const x = n(r.x), y = n(r.y), rr = n(r.r ?? r.size, 2, 60);
      if (x != null && y != null && rr != null) { const mood = pick<"happy">(r.mood, MOODS); shape = { t, x, y, r: rr, ...label(r.label), ...(mood ? { mood } : {}) }; }
    } else if (t === "box") {
      const x = n(r.x), y = n(r.y), w = n(r.w, 1, 140), h = n(r.h, 1, 140);
      if (x != null && y != null && w != null && h != null) shape = { t, x, y, w, h, ...label(r.label), ...fill(r.fill) };
    } else if (t === "circle") {
      const x = n(r.x), y = n(r.y), rr = n(r.r, 1, 80);
      if (x != null && y != null && rr != null) shape = { t, x, y, r: rr, ...label(r.label), ...fill(r.fill) };
    } else if (t === "line" || t === "arrow") {
      const x1 = n(r.x1), y1 = n(r.y1), x2 = n(r.x2), y2 = n(r.y2);
      if (x1 != null && y1 != null && x2 != null && y2 != null) shape = { t, x1, y1, x2, y2 };
    } else if (t === "text") {
      const x = n(r.x), y = n(r.y), words = typeof r.text === "string" ? r.text.trim().slice(0, 40) : "";
      if (x != null && y != null && words) shape = { t, x, y, text: words };
    } else if (t === "sun") { const x = n(r.x), y = n(r.y); if (x != null && y != null) shape = { t, x, y }; }
    else if (t === "cloud") { const x = n(r.x), y = n(r.y), w = n(r.w ?? 18, 4, 80); if (x != null && y != null && w != null) shape = { t, x, y, w }; }
    else if (t === "path" && typeof r.d === "string" && /^[MLHVCSQTAZmlhvcsqtaz0-9.,\s-]{1,600}$/.test(r.d)) shape = { t, d: r.d.trim(), ...fill(r.fill) };
    if (shape) out.push(shape);
    if (out.length >= 16) break;
  }
  return out.length ? out : undefined;
}

/** Make a story update safe to write: ids are slugs, numbers are numbers, nothing unexpected. Throws if it isn't a story. */
export function cleanStory(input: unknown, { cast = [] }: { cast?: Entry[] } = {}): StoryUpdate {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw new Error("a story update is an object");
  const u: Raw = input;
  const out: StoryUpdate = {};
  if (u.brief !== undefined) {
    if (typeof u.brief !== "object" || !u.brief) throw new Error("brief is an object");
    const b: NonNullable<StoryUpdate["brief"]> = out.brief = {};
    for (const k of ["topic", "audience", "catch"] as const) if (u.brief[k] !== undefined) b[k] = text(u.brief[k], 500);
    if (u.brief.notes !== undefined) b.notes = text(u.brief.notes, 1500);   // the user's requirements: tone, style, must-haves
    if (u.brief.research !== undefined) b.research = text(u.brief.research, 10000);   // found before the project: direction, facts, sources
    if (u.brief.seconds !== undefined) {
      const n = Number(u.brief.seconds);
      b.seconds = Number.isFinite(n) && n > 0 ? Math.min(600, Math.round(n)) : null;
    }
  }
  if (u.hooks !== undefined) {
    if (!Array.isArray(u.hooks)) throw new Error("hooks is a list");
    out.hooks = u.hooks.map((h: unknown) => text(h, 400)).filter(Boolean).slice(0, 6);
  }
  if (u.hook !== undefined) out.hook = text(u.hook, 400);
  if (u.storyboard !== undefined) out.storyboard = cleanStoryboard(u.storyboard, cast);
  if (u.topics !== undefined) {
    if (!Array.isArray(u.topics)) throw new Error("topics is a list");
    const seen = new Set<string>();
    out.topics = u.topics.filter((t: Raw) => t && typeof t === "object" && text(t.title)).slice(0, 12).map((t: Raw, i: number) => {
      let tid = id(t.id ?? t.title, `t${i + 1}`);
      while (seen.has(tid)) tid = `${tid}-b`;
      seen.add(tid);
      const score = (v: unknown) => { const n = v == null || v === "" ? NaN : Math.round(Number(v)); return Number.isFinite(n) ? Math.max(1, Math.min(5, n)) : 3; };
      const sc = t.scores && typeof t.scores === "object" ? t.scores : {};
      const topic: TopicCard = {
        id: tid, title: text(t.title, 160), angle: text(t.angle, 400), audience: text(t.audience, 160), why: text(t.why, 500),
        scores: { hook: score(sc.hook), style: score(sc.style), demand: score(sc.demand) },
        // only real web addresses: they are shown as links
        sources: (Array.isArray(t.sources) ? t.sources : []).map((x: unknown) => text(x, 500)).filter((x: string) => /^https?:\/\/[^\s]+$/.test(x)).slice(0, 5),
      };
      if (typeof t.starred === "boolean") topic.starred = t.starred;
      return topic;
    });
  }
  if (u.star !== undefined) {
    if (!u.star || typeof u.star !== "object") throw new Error("star is {id, on}");
    out.star = { id: slug(u.star.id ?? ""), on: !!u.star.on };
  }
  if (u.step !== undefined) {
    if (!isStep(u.step)) throw new Error(`no story step ${u.step}`);
    out.step = u.step;
  }
  return out;
}

/** A list of who or what (the cast, the sets): [{id, name, about}], from ids, names or objects. */
function cleanList(list: unknown, max: number): Entry[] {
  const seen = new Set<string>();
  return (Array.isArray(list) ? list : []).map((x: Raw): Entry | null => {
    const o: Raw = typeof x === "string" ? { id: x } : x && typeof x === "object" ? x : {};
    const xid = id(o.id ?? o.name, null);
    if (!xid || seen.has(xid)) return null;
    seen.add(xid);
    return { id: xid, name: text(o.name, 80) || xid.replace(/-/g, " ").replace(/^./, (c) => c.toUpperCase()),
      about: text(o.about ?? o.description ?? o.look, 400) };
  }).filter((e): e is Entry => !!e).slice(0, max);
}

/**
 * The storyboard: { cast: [{id, name, about}], sets: [{id, name, about}], scenes: [{id, title, set, shots}], lines }.
 * The AI doesn't always use the board's words, so the usual variants are understood rather than dropped: a shot's
 * `action` or `description` is its `what`, `characters` is its `cast`, a scene's `place` is its set, and a line's
 * `shot` puts it in that shot. A shot's cast left out is found from the names in its `what`.
 * `cast` / `sets` left out: null (the board keeps the ones it has).
 */
function cleanStoryboard(sb: Raw, knownCast: Entry[] = []): CleanStoryboard {
  if (!sb || typeof sb !== "object" || !Array.isArray(sb.scenes)) throw new Error("the storyboard has a list of scenes");
  const given = (v: unknown) => (Array.isArray(v) ? v : null);
  const castIn = given(sb.cast) ?? given(sb.characters);
  const cast = castIn ? cleanList(castIn, 12) : null;
  const setsIn = given(sb.sets) ?? given(sb.places);
  let sets = setsIn ? cleanList(setsIn, 12) : null;
  const lineIds = new Set<string>();
  const lineShot = new Map<string, string>();   // line id -> the shot it says it's in
  const lines: Line[] = (Array.isArray(sb.lines) ? sb.lines : []).map((l: Raw, i: number): Line => {
    let lid = id(l?.id, `n${i + 1}`);
    while (lineIds.has(lid)) lid = `${lid}-b`;
    lineIds.add(lid);
    if (typeof l?.shot === "string") lineShot.set(lid, slug(l.shot));
    return { id: lid, who: text(l?.who ?? l?.speaker, 60) || "narrator", text: text(l?.text) };
  }).filter((l: Line) => l.text);
  const known = new Set(lines.map((l) => l.id));
  // who's who, to find a shot's cast from its words
  const names = (cast ?? knownCast).map((c) => ({ id: c.id, re: new RegExp(`\\b(${[c.name, c.id].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`, "i") }));
  const sceneIds = new Set<string>(), shotIds = new Set<string>();
  const scenes: Scene[] = sb.scenes.map((sc: Raw, i: number): Scene => {
    let sid = id(sc?.id, `s${i + 1}`);
    while (sceneIds.has(sid)) sid = `${sid}-b`;
    sceneIds.add(sid);
    const shots = (Array.isArray(sc?.shots) ? sc.shots : []).map((sh: Raw, j: number): StoryShot => {
      let hid = id(sh?.id, `${sid}-${String(j + 1).padStart(2, "0")}`);
      while (shotIds.has(hid)) hid = `${hid}-b`;
      shotIds.add(hid);
      const secs = Number(sh?.seconds);
      const what = text(sh?.what ?? sh?.action ?? sh?.description, 600);
      const castOf = Array.isArray(sh?.cast) ? sh.cast : Array.isArray(sh?.characters) ? sh.characters : null;
      const shotCast: string[] = castOf
        ? castOf.map((c: Raw) => id(typeof c === "object" && c ? c.id ?? c.name : c, null)).filter(Boolean)
        : names.filter((n) => n.re.test(what)).map((n) => n.id);
      const own: string[] = (Array.isArray(sh?.lines) ? sh.lines : []).map((x: unknown) => slug(x ?? "")).filter((x: string) => known.has(x));
      const told = [...lineShot].filter(([, s]) => s === hid || s === slug(sh?.id ?? "")).map(([l]) => l).filter((x) => known.has(x));
      return {
        id: hid,
        seconds: Number.isFinite(secs) && secs > 0 ? Math.min(30, Math.round(secs * 10) / 10) : 3,
        what,
        cast: [...new Set(shotCast)],
        camera: text(sh?.camera ?? [sh?.size, sh?.move].filter(Boolean).join(", "), 200),
        lines: [...new Set([...own, ...told])],
        // a shot somewhere other than its scene's set (the scene cuts between places)
        ...(sh?.set ? { set: id(typeof sh.set === "object" ? sh.set.id ?? sh.set.name : sh.set, null) } : {}),
        ...(() => { const k = cleanSketch(sh?.sketch); return k ? { sketch: k, ...(sh?.sketchStale === true ? { sketchStale: true } : {}) } : {}; })(),
        ...(text(sh?.sound, 200) ? { sound: text(sh?.sound, 200) } : {}),
      };
    });
    const out: Scene = { id: sid, title: text(sc?.title ?? sc?.name, 120), shots };
    let set = sc?.set ? id(typeof sc.set === "object" ? sc.set.id ?? sc.set.name : sc.set, null) : null;
    if (!set && typeof sc?.place === "string" && sc.place.trim()) {   // a place described, not named: it becomes a set
      const named = (sets ?? []).find((x) => x.id === slug(sc.place) || x.name.toLowerCase() === sc.place.trim().toLowerCase());
      set = named?.id ?? sid;
      if (!named) (sets ??= []).push({ id: sid, name: out.title || sid, about: text(sc.place, 400) });
    }
    if (set) out.set = set;
    return out;
  });
  return { cast, sets, scenes, lines };
}

/** The `loranze-story` block in the AI's answer (the last one, if it wrote more than one), or null. */
export function parseStoryBlock(answer: unknown): unknown {
  const blocks = [...String(answer ?? "").matchAll(/```loranze-story\s*\n([\s\S]*?)```/g)];
  if (!blocks.length) return null;
  return JSON.parse(blocks.at(-1)![1]);
}
/** The answer without its block, for the screen (also while it is still being written). */
export const withoutBlock = (answer: unknown) => String(answer ?? "").replace(/```loranze-story[\s\S]*?(```|$)/g, "").trim();

// ---------- the stages: what each still needs ----------

/**
 * For the stage bar: each stage's { stage, done, needs: [plain words] }. A stage is done when the next one has what
 * it needs from it. Characters are the storyboard's cast, sets are its scenes' sets, shots are its shots.
 */
export function stageStatus(p: string): StageState[] {
  const dir = projectPath(p);
  const { brief, storyboard } = readStory(p);
  const shots = storyboard.scenes.flatMap((s) => s.shots);
  const cast = [...new Set([...storyboard.cast.map((c) => c.id), ...shots.flatMap((s) => s.cast)])];
  const sets = [...new Set([...storyboard.sets.map((s) => s.id), ...storyboard.scenes.flatMap((s) => [s.set, ...s.shots.map((sh) => sh.set)]).filter((x): x is string => !!x)])];
  const project = readProject(p);
  const uses = project.uses;
  const story: string[] = [];
  if (!brief.topic) story.push("a topic");
  if (!brief.hook) story.push("a hook");
  if (!storyboard.lines.length) story.push("a script");
  if (!shots.length) story.push("shots");
  const needs: Record<Stage, string[]> = {
    story,
    characters: cast.filter((c) => {   // made: its look is built (in the library, or this video's own copy)
      const u = uses.find((x) => x.kind === "character" && (x.as ?? x.id) === c);
      return !(u ? readItem("character", u.id, u.from === "project" ? p : null)?.built : existsSync(path.join(dir, "cast", c, "character.json")));
    }),
    world: sets.filter((s) => {   // built: Loranze AI has built it (its picture is taken after each turn)
      const u = uses.find((x) => x.kind === "set" && (x.as ?? x.id) === s);
      return !(u ? readItem("set", u.id, u.from === "project" ? p : null)?.thumb : existsSync(path.join(dir, "sets", s, "set.json")));
    }),
    animate: shots.map((s) => s.id).filter((s) => !existsSync(path.join(dir, "shots", s, "shot.blend"))),
    studio: existsSync(path.join(dir, "renders", "final.mp4")) ? [] : ["the final render"],
  };
  // a stage with nothing to do yet isn't done: the story must come first
  // (a format 1 project has shots but no storyboard: its shots count)
  const empty = { characters: !cast.length, world: !sets.length, animate: !shots.length && !project.shots.length };
  const first = { characters: "who's in each shot (Story)", world: "a set for each scene (Story)", animate: "shot cards (Story)" };
  for (const k of Object.keys(empty) as (keyof typeof empty)[]) if (empty[k]) needs[k] = [first[k]];
  // step by step: a stage opens once every stage before it is done
  let waits: Stage | undefined;
  const out = STAGES.map((stage) => {
    const st: StageState = { stage, done: !needs[stage].length, needs: needs[stage], open: !waits, ...(waits ? { waitsFor: waits } : {}) };
    if (!st.done && !waits) waits = stage;
    return st;
  });
  // a project left on a stage that isn't open yet (from before the rule, or its story was undone) goes back to the
  // first one still to finish
  const here = out.find((x) => x.stage === project.stage);
  if (here && !here.open && here.waitsFor) try { writeStage(p, here.waitsFor); } catch { /* read only: shown as it is */ }
  return out;
}

const STAGE_SAY: Record<Stage, string> = { story: "the Story", characters: "the Characters", world: "the World", animate: "Animate", studio: "the Studio" };

/** Move a project to another stage: the stage bar, and Blender's window (the board covers the 3D view in Story). */
export async function setStage(p: string, stage: unknown): Promise<{ stage: Stage; stages: StageState[] }> {
  // step by step: no going on to a stage before the ones before it are done (going back is always fine)
  const want = stageStatus(p).find((x) => x.stage === stage);
  if (want && !want.open) {
    const first = stageStatus(p).find((x) => x.stage === want.waitsFor)!;
    throw new Error(`Finish ${STAGE_SAY[first.stage]} first: it still needs ${first.needs.slice(0, 3).join(", ")}${first.needs.length > 3 ? ` and ${first.needs.length - 3} more` : ""}.`);
  }
  const st = writeStage(p, stage);
  const view = currentView();
  if (view.project === p) await showFrame(st).catch(() => {});
  broadcast({ type: "stage", project: p, stage: st, stages: stageStatus(p) });
  return { stage: st, stages: stageStatus(p) };
}

// ---------- the story turn: a conversation with Loranze AI ----------

const running = new Map<string, { run: Turn | null }>();

// ---------- the conversation, kept: story/chat.json ----------

const chatFile = (p: string) => path.join(storyDir(p), "chat.json");
const CHAT_KEEP = 200;
/** The Story page's conversation with Loranze AI, oldest first. A turn left running by a stopped Loranze is ended. */
export function readStoryChat(p: string): StoryChatTurn[] {
  const turns = readJson<StoryChatTurn[]>(chatFile(p), []);
  const last = turns.at(-1);
  if (last && !last.done && !running.has(p)) { last.done = true; last.error ??= "Stopped when Loranze closed."; }
  return turns;
}
function chat(p: string, change: (turns: StoryChatTurn[]) => void) {
  try { const turns = readStoryChat(p); change(turns); writeJson(chatFile(p), turns.slice(-CHAT_KEEP)); } catch { /* the conversation is a record only */ }
}

/** A turn. `say`: what the chat shows for it, when the message itself is Loranze's own (a draft). */
export async function storyAiStart(p: string, { message, say = null }: { message?: unknown; say?: string | null }) {
  if (running.has(p)) throw new Error("Loranze AI is already working on this story.");
  const msg = text(message, 8000);
  if (!msg) throw new Error("Say something to Loranze AI.");
  const project = readProject(p);
  const { brief, storyboard } = readStory(p);
  const mode = brief.step === "topic" ? "topic" : "story";
  // past the topic step, the other topic ideas are only noise
  const board = mode === "topic" ? { title: project.title, brief, storyboard } : { title: project.title, brief: { ...brief, topics: undefined }, storyboard };
  const prompt = `The story so far (the board; the user may have changed it by hand since your last answer):\n` +
    "```json\n" + JSON.stringify(board, null, 2) + "\n```\n\nThe user says: " + msg;
  const turn: { run: Turn | null } = { run: null };
  running.set(p, turn);
  const shown = say ? text(say, 200) : msg;
  chat(p, (t) => t.push({ message: shown, at: new Date().toISOString(), steps: [], reply: "", ...(brief.hook ? { hook: brief.hook } : {}) }));
  broadcast({ type: "story-ai", project: p, phase: "start", message: shown });
  try {
    turn.run = runTurn({
      cwd: projectPath(p), prompt, style: project.style, videoType: project.videoType, mode,
      onEvent: (ev) => {
        if (ev.type === "step") { chat(p, (t) => { const l = t.at(-1); if (l) l.steps = [...l.steps, ev.say].slice(-80); }); broadcast({ type: "story-ai", project: p, phase: "step", say: ev.say }); }
        else if (ev.type === "text") broadcast({ type: "story-ai", project: p, phase: "text", text: withoutBlock(ev.text) });
        else if (ev.type === "done" || ev.type === "error") finishStory(p, ev);
      },
    });
  } catch (e) { running.delete(p); throw e; }
  return { started: true };
}

function finishStory(p: string, ev: Extract<TurnEvent, { type: "done" | "error" }>) {
  running.delete(p);
  if (ev.type === "error") {
    chat(p, (t) => { const l = t.at(-1); if (l) Object.assign(l, { done: true, error: ev.stopped ? "Stopped." : ev.message }); });
    broadcast({ type: "story-ai", project: p, phase: "error", message: ev.message, limit: ev.limit, stopped: ev.stopped });
    return;
  }
  let updated = false, problem: string | null = null;
  try {
    const block = parseStoryBlock(ev.text);
    if (block) { writeStory(p, block, { by: "ai" }); updated = true; }
  } catch (e) { problem = `Loranze couldn't use the AI's change to the board (${(e as Error).message}). Ask it to try again.`; }
  chat(p, (t) => { const l = t.at(-1); if (l) Object.assign(l, { done: true, reply: withoutBlock(ev.text), updated, error: problem, ms: ev.ms }); });
  broadcast({ type: "story-ai", project: p, phase: "done", text: withoutBlock(ev.text), updated, problem, ms: ev.ms, cost: ev.cost, usage: ev.usage });
}

export function storyAiStop(p: string) {
  const t = running.get(p);
  if (!t) return { stopped: false };
  t.run?.stop();
  return { stopped: true };
}
