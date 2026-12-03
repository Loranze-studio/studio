// SPDX-License-Identifier: GPL-3.0-or-later
// ElevenLabs: the voices, and one script line spoken with the time of every word. Needs ELEVENLABS_API_KEY
// (keys.ts). Listing voices is free; speaking costs the account characters.
import { key } from "./keys.ts";

const API = process.env.LORANZE_ELEVENLABS_URL || "https://api.elevenlabs.io";
export const voiceConfigured = () => Boolean(key("ELEVENLABS_API_KEY"));

/** A voice as ElevenLabs lists it (the fields Loranze reads). */
interface ApiVoice {
  voice_id: string;
  name: string;
  category?: string;
  labels?: Record<string, string>;
  preview_url?: string;
}
/** Character timings, as ElevenLabs gives them with speech. */
export interface Alignment {
  characters: string[];
  character_start_times_seconds: number[];
  character_end_times_seconds: number[];
}
/** A voice for the picker. `auto`: the narrator Loranze picks when none was chosen. */
export interface Voice { id: string; name: string; about: string; preview?: string; auto?: boolean }
export interface Word { text: string; start: number; end: number }
export interface SpokenLine { mp3: Buffer; seconds: number; words: Word[]; model: string; characters: number }

async function call(p: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
  const k = key("ELEVENLABS_API_KEY");
  if (!k) throw new Error("No ElevenLabs key: add ELEVENLABS_API_KEY to ~/Loranze/.env.");
  const r = await fetch(`${API}${p}`, { ...init, headers: { "xi-api-key": k, "content-type": "application/json", ...init.headers } });
  if (!r.ok) {
    const body = await r.text().catch(() => "");
    let why = body.slice(0, 300);
    try { const d = JSON.parse(body).detail; why = typeof d === "string" ? d : (d?.message ?? JSON.stringify(d)).slice(0, 300); } catch { /* not JSON */ }
    throw new Error(`ElevenLabs ${r.status}: ${why || r.statusText}`);
  }
  return r;
}

/**
 * The narrator when none was chosen: ElevenLabs' studio-recorded explainer voices, in this order (Matilda, Alice,
 * Daniel, George), else a ready-made voice made for education or narration. Never simply the first voice: that can
 * be a community voice recorded for social media, which sounds boxy.
 */
const NARRATORS = ["XrExE9yKIg1WjnnlVkGX", "Xb7hH8MSUJpSbSDYk0k2", "onwK4e9ZLuTAKqWW03F9", "JBFqnCBsd6RMkjVDRZzb"];
const narratorOf = (list: ApiVoice[]): ApiVoice | undefined =>
  NARRATORS.map((id) => list.find((x) => x.voice_id === id)).find(Boolean) ??
  list.find((x) => x.category === "premade" && x.labels?.use_case === "informative_educational") ??
  list.find((x) => x.category === "premade" && x.labels?.use_case === "narrative_story") ??
  list.find((x) => x.category === "premade") ?? list[0];

let cached: { at: number; voices: Voice[] } | null = null;
/** The account's voices (ready-made and the user's own), each { id, name, about, preview?, auto? }. Cached 10 min. */
export async function listVoices(): Promise<Voice[]> {
  if (cached && Date.now() - cached.at < 10 * 60 * 1000) return cached.voices;
  const list: ApiVoice[] = ((await (await call("/v2/voices?page_size=100&include_total_count=false")).json()) as { voices?: ApiVoice[] }).voices ?? [];
  const auto = list.length ? narratorOf(list)?.voice_id : null;
  const voices = list.map((v): Voice => ({
    id: v.voice_id, name: v.name,
    about: ["gender", "age", "accent", "descriptive", "use_case"].flatMap((k) => (v.labels?.[k] ? [v.labels[k].replace(/_/g, " ")] : [])).join(" · "),
    ...(v.preview_url ? { preview: v.preview_url } : {}),
    ...(v.voice_id === auto ? { auto: true } : {}),
  }));
  cached = { at: Date.now(), voices };
  return voices;
}
export async function defaultVoice(): Promise<string> {
  const v = (await listVoices()).find((x) => x.auto);
  if (!v) throw new Error("This ElevenLabs account has no voices.");
  return v.id;
}

/** The speech models, best first; a voice that can't use the first falls back to the next. */
export const SPEECH_MODELS = ["eleven_v4", "eleven_multilingual_v2"];

/** Words and their times from ElevenLabs' character timings (a word: a run of characters between spaces). */
export function wordsOf(text: string, a: Pick<Alignment, "character_start_times_seconds" | "character_end_times_seconds">): Word[] {
  const words: Word[] = [];
  let cur: Word | null = null;
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i])) { if (cur) { words.push(cur); cur = null; } continue; }
    if (!cur) cur = { text: "", start: a.character_start_times_seconds[i], end: 0 };
    cur.text += text[i];
    cur.end = a.character_end_times_seconds[i];
  }
  if (cur) words.push(cur);
  return words.map((w) => ({ text: w.text, start: Math.round(w.start * 1000) / 1000, end: Math.round(w.end * 1000) / 1000 }));
}

/**
 * Speak one line. `before` / `after` are the neighbouring lines, so the delivery flows as if read together (they
 * aren't spoken). Returns { mp3 (bytes), seconds, words: [{text, start, end}], model, characters (billed) }.
 */
export async function speakLine(text: string, voiceId: string, { before = "", after = "", model = SPEECH_MODELS[0] }: { before?: string; after?: string; model?: string } = {}): Promise<SpokenLine> {
  const p = `/v1/text-to-speech/${encodeURIComponent(voiceId)}/with-timestamps?output_format=mp3_44100_128`;
  const body = (m: string) => JSON.stringify({ text, model_id: m, ...(before ? { previous_text: before.slice(-1000) } : {}), ...(after ? { next_text: after.slice(0, 1000) } : {}) });
  let r, used = model;
  try { r = await call(p, { method: "POST", body: body(model) }); }
  catch (e) {
    const next = SPEECH_MODELS[SPEECH_MODELS.indexOf(model) + 1];
    if (!next) throw e;
    used = next;
    r = await call(p, { method: "POST", body: body(next) });
  }
  const characters = Number(r.headers.get("character-cost")) || text.length;
  const j = (await r.json()) as { alignment?: Alignment; normalized_alignment?: Alignment; audio_base64?: string };
  const a = j.alignment ?? j.normalized_alignment;
  if (!a || !j.audio_base64) throw new Error("ElevenLabs returned no audio or timings for the line.");
  // the alignment follows the text it was given; if it was normalised (numbers spelled out), time the words from it
  const timed = a.characters.join("");
  const words = wordsOf(timed.length === a.character_start_times_seconds.length ? timed : text, a);
  return { mp3: Buffer.from(j.audio_base64, "base64"), seconds: a.character_end_times_seconds.at(-1) ?? 0, words, model: used, characters };
}
