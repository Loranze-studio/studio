// SPDX-License-Identifier: GPL-3.0-or-later
// The Voice step (docs/PIPELINE.md): every script line spoken by its speaker's voice (ElevenLabs), with the time of
// every word. Each line is its own file, so changing one line re-records only that line. The voice is the clock:
// once recorded, each shot lasts as long as its lines.
//   audio/lines/<line id>.mp3
//   audio/timing.json   { cast: {who: voice id}, lines: {id: {key, voice, model, seconds, words: [{text, start, end}]}} }
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { defaultVoice, listVoices, speakLine, voiceConfigured } from "@loranze/audio";
import { projectPath, readJson, writeJson } from "./projects.ts";
import { broadcast } from "./shots.ts";
import { readStory, writeStory } from "./story.ts";
import type { Timing, VoiceLine, VoiceState } from "./types.ts";

const audioDir = (p: string) => path.join(projectPath(p), "audio");
const timingFile = (p: string) => path.join(audioDir(p), "timing.json");
export const lineFile = (p: string, id: string) => {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error("bad line id");
  return path.join(audioDir(p), "lines", `${id}.mp3`);
};
/** The breath between two lines, in the play-through and in a shot's length (seconds). */
export const GAP = 0.25;

const readTiming = (p: string): Timing => ({ cast: {}, lines: {}, ...readJson<Partial<Timing>>(timingFile(p), {}) });
const writeTiming = (p: string, t: Timing) => writeJson(timingFile(p), t);
/** What a recording depends on: the words and the voice. Neighbouring lines only colour the delivery. */
const keyOf = (text: string, voice: string) => createHash("sha256").update(`${voice}\n${text}`).digest("hex").slice(0, 16);

const recording = new Map<string, { done: number; total: number; stopped: boolean }>();

/** What a character's description says about their voice: man or woman, young or old (null when it doesn't say). */
export function voiceHints(about: string): { gender: "male" | "female" | null; age: "young" | "old" | null } {
  const s = ` ${about.toLowerCase()} `;
  const count = (re: RegExp) => (s.match(re) ?? []).length;
  const m = count(/\b(he|his|him|man|men|boy|male|father|dad|grandfather|grandpa|king|sir|lord|monk|uncle|brother|son|gentleman|husband|beard(ed)?|moustache)\b/g);
  const f = count(/\b(she|her|hers|woman|women|girl|female|mother|mum|mom|grandmother|grandma|queen|lady|aunt|sister|daughter|wife|nun)\b/g);
  const old = /\b(old|elderly|aged|grey-haired|gray-haired|white-haired|grandfather|grandmother|grandpa|grandma|(fift|sixt|sevent|eight|ninet)ies)\b/.test(s);
  const young = /\b(young|teen|teenage|child|kid|little|boy|girl|twenties|student)\b/.test(s);
  return { gender: m > f ? "male" : f > m ? "female" : null, age: old ? "old" : young ? "young" : null };
}

/**
 * Speakers without a voice get one: each a different voice, a man's or a woman's and young or old as their
 * description says (the narrator: the account's narrator voice). Kept, so it doesn't change until the user changes it.
 */
async function castVoices(p: string, t: Timing, who: string[], castList: { id: string; name: string; about?: string }[], fallback: string | null) {
  let all: Awaited<ReturnType<typeof listVoices>>;
  try { all = await listVoices(); } catch { return; }
  if (!all.length) return;
  const used = new Set(Object.values(t.cast).filter(Boolean));
  for (const w of who) {
    if (t.cast[w]) continue;
    if (w === "narrator" && fallback && !used.has(fallback)) { t.cast[w] = fallback; used.add(fallback); continue; }
    const c = castList.find((k) => k.id === w || k.name.toLowerCase() === w.toLowerCase() || k.name.toLowerCase().replace(/^the\s+/, "") === w.toLowerCase());
    const h = voiceHints(`${c?.name ?? ""} ${c?.about ?? ""}`);
    const score = (v: { about: string }) => {
      const a = ` ${v.about.toLowerCase()} `;
      return (h.gender ? (a.includes(` ${h.gender} `) ? 4 : -4) : 0)
        + (h.age === "old" ? (a.includes(" old ") ? 2 : a.includes(" middle aged ") ? 1 : 0) : h.age === "young" ? (a.includes(" young ") ? 2 : 0) : (a.includes(" middle aged ") ? 1 : 0));
    };
    const pick = all.filter((v) => !used.has(v.id)).sort((x, y) => score(y) - score(x))[0];
    if (!pick) break;
    t.cast[w] = pick.id;
    used.add(pick.id);
  }
  writeTiming(p, t);
}

/** The Voice step's state: the speakers, every line and whether its recording is current, what's left to record. */
export async function readVoice(p: string): Promise<VoiceState> {
  const { storyboard } = readStory(p);
  const t = readTiming(p);
  const configured = voiceConfigured();
  let fallback: string | null = null;
  if (configured) fallback = await defaultVoice().catch(() => null);
  const who = [...new Set(storyboard.lines.map((l) => l.who))];
  if (configured && who.some((w) => !t.cast[w])) await castVoices(p, t, who, storyboard.cast, fallback);
  const cast: Record<string, string | null> = Object.fromEntries(who.map((w) => [w, t.cast[w] ?? t.cast.narrator ?? fallback]));
  const lines = storyboard.lines.map((l): VoiceLine => {
    const rec = t.lines[l.id];
    const voice = cast[l.who];
    const current = !!(rec && voice && rec.key === keyOf(l.text, voice) && existsSync(lineFile(p, l.id)));
    return { id: l.id, who: l.who, text: l.text, status: current ? "recorded" : rec ? "changed" : "new",
      ...(current && rec ? { seconds: rec.seconds, words: rec.words } : {}) };
  });
  const todo = lines.filter((l) => l.status !== "recorded");
  const r = recording.get(p);
  return {
    configured, cast, lines,
    toRecord: todo.length, characters: todo.reduce((n, l) => n + l.text.length, 0),
    seconds: Math.round(lines.reduce((s, l) => s + (l.seconds ?? 0), 0) * 10) / 10,
    recording: r ? { done: r.done, total: r.total } : null,
  };
}

/** Give a speaker a voice. Their lines will need recording again. */
export async function setVoice(p: string, who: unknown, voice: unknown) {
  const w = String(who ?? "").trim();
  if (!w) throw new Error("who speaks?");
  if (!(await listVoices()).some((v) => v.id === voice)) throw new Error("That voice isn't in this ElevenLabs account.");
  const t = readTiming(p);
  t.cast[w] = voice as string;
  writeTiming(p, t);
  const out = await readVoice(p);
  broadcast({ type: "voice", project: p, voice: out });
  return out;
}

/**
 * Record every line that isn't current (new, changed, or a new voice), one after another, telling the studio as
 * it goes. Then time the shots from the voice. Returns at once; the work goes on in the background.
 */
export async function recordVoice(p: string) {
  if (recording.has(p)) throw new Error("The voice is already being recorded.");
  const state = await readVoice(p);
  if (!state.configured) throw new Error("No ElevenLabs key: add ELEVENLABS_API_KEY to ~/Loranze/.env.");
  const todo = state.lines.filter((l) => l.status !== "recorded");
  const job = { done: 0, total: todo.length, stopped: false };
  recording.set(p, job);
  broadcast({ type: "voice-record", project: p, phase: "start", total: job.total });
  (async () => {
    const all = readStory(p).storyboard.lines;
    let characters = 0;
    try {
      for (const l of todo) {
        if (job.stopped) break;
        const i = all.findIndex((x) => x.id === l.id);
        const voice = state.cast[l.who];
        if (!voice) throw new Error(`no voice for ${l.who}`);
        const r = await speakLine(l.text, voice, { before: all[i - 1]?.text ?? "", after: all[i + 1]?.text ?? "" });
        mkdirSync(path.dirname(lineFile(p, l.id)), { recursive: true });
        writeFileSync(lineFile(p, l.id), r.mp3);
        const t = readTiming(p);
        t.lines[l.id] = { key: keyOf(l.text, voice), voice, model: r.model, seconds: Math.round(r.seconds * 1000) / 1000, words: r.words };
        writeTiming(p, t);
        characters += r.characters;
        job.done++;
        broadcast({ type: "voice-record", project: p, phase: "line", line: l.id, done: job.done, total: job.total });
      }
      forgetRemoved(p);
      const timed = timeShots(p);
      broadcast({ type: "voice-record", project: p, phase: "done", done: job.done, total: job.total, characters, timed, stopped: job.stopped });
    } catch (e) {
      broadcast({ type: "voice-record", project: p, phase: "error", message: (e as Error).message, done: job.done, total: job.total, characters });
    } finally {
      recording.delete(p);
      broadcast({ type: "voice", project: p, voice: await readVoice(p).catch(() => null) });
    }
  })();
  return { started: true, total: job.total, characters: state.characters };
}

export function stopRecording(p: string) {
  const job = recording.get(p);
  if (!job) return { stopped: false };
  job.stopped = true;   // after the line being spoken now
  return { stopped: true };
}

/** Lines no longer in the script: their recordings go. */
function forgetRemoved(p: string) {
  const ids = new Set(readStory(p).storyboard.lines.map((l) => l.id));
  const t = readTiming(p);
  for (const id of Object.keys(t.lines)) {
    if (ids.has(id)) continue;
    delete t.lines[id];
    if (/^[a-z0-9-]+$/.test(id)) rmSync(lineFile(p, id), { force: true });
  }
  writeTiming(p, t);
}

/**
 * The voice is the clock: a shot with lines lasts as long as they take to say (plus a breath each). Shots with no
 * lines keep their length. Returns how many shots changed (one Story undo step, if any).
 */
export function timeShots(p: string) {
  const { storyboard: sb } = readStory(p);
  const t = readTiming(p);
  let changed = 0;
  const scenes = sb.scenes.map((sc) => ({
    ...sc,
    shots: sc.shots.map((sh) => {
      const recs = sh.lines.map((id) => t.lines[id]).filter(Boolean);
      if (!recs.length || recs.length !== sh.lines.length) return sh;
      const seconds = Math.max(1, Math.round((recs.reduce((s, r) => s + r.seconds + GAP, 0)) * 10) / 10);
      if (seconds === sh.seconds) return sh;
      changed++;
      return { ...sh, seconds };
    }),
  }));
  if (changed) writeStory(p, { storyboard: { ...sb, scenes } }, { by: "voice" });
  return changed;
}

/** The account's voices, for the picker (none without a key). */
export const voices = async () => ({ configured: voiceConfigured(), voices: voiceConfigured() ? await listVoices() : [] });
