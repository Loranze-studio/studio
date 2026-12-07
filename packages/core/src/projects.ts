// SPDX-License-Identifier: GPL-3.0-or-later
// Projects on disk: folders ending in .loranze under the Loranze home (docs/PROJECT_FORMAT.md).
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Dim, Project, ProjectMeta, ProjectSummary, ShotMeta, Stage, Storyboard, StyleCard, VideoOptions, VideoType } from "./types.ts";

export const FORMAT = 2;
/** The five stages of a video, in order (docs/PIPELINE.md). */
export const STAGES: readonly Stage[] = ["story", "characters", "world", "animate", "studio"];
export const isStage = (s: unknown): s is Stage => STAGES.includes(s as Stage);
export const home = () => process.env.LORANZE_HOME || path.join(homedir(), "Loranze");
export const projectsDir = () => path.join(home(), "projects");

export const slug = (s: unknown): string => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "untitled";
/** A JSON file, or `fallback` if it's missing or broken. The type is the caller's word for what's in it. */
export function readJson<T = any>(p: string): T | null;
export function readJson<T = any>(p: string, fallback: T): T;
export function readJson<T>(p: string, fallback: T | null = null): T | null { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fallback; } }
export const writeJson = (p: string, v: unknown) => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(v, null, 2) + "\n"); };

/** A project's folder from its slug; refuses anything that would leave the projects folder. */
export function projectPath(id: string): string {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error("bad project id");
  return path.join(projectsDir(), `${id}.loranze`);
}
export function shotPath(project: string, shot: string): string {
  if (!/^[a-z0-9-]+$/.test(shot)) throw new Error("bad shot id");
  return path.join(projectPath(project), "shots", shot);
}

export function listProjects(): ProjectSummary[] {
  if (!existsSync(projectsDir())) return [];
  return readdirSync(projectsDir())
    .filter((d) => d.endsWith(".loranze"))
    .map((d) => { const meta = readJson<Partial<ProjectMeta>>(path.join(projectsDir(), d, "loranze.json"), {}); return { ...meta, uid: meta.id, id: d.slice(0, -".loranze".length) }; })
    .sort((a, b) => String(b.created).localeCompare(String(a.created)));
}

/** The styles a video can be made in: every styles/<id>/style.json (styles/_template is the start of a new one). */
export const stylesDir = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../styles");
export function listStyles(): StyleCard[] {
  if (!existsSync(stylesDir())) return [];
  return readdirSync(stylesDir())
    .filter((d) => !d.startsWith("_") && existsSync(path.join(stylesDir(), d, "style.json")))
    .map((d): StyleCard => {
      const j = readJson<Partial<StyleCard>>(path.join(stylesDir(), d, "style.json"), {});
      const dims = (Array.isArray(j.dims) ? j.dims : []).filter((x): x is Dim => x === "2d" || x === "3d");
      return { id: d, name: String(j.name ?? d), about: String(j.about ?? ""), dims: dims.length ? dims : ["3d" as Dim],
        colours: (Array.isArray(j.colours) ? j.colours : []).map(String).slice(0, 4) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
export const FRAMES = ["9:16", "16:9", "1:1"];
/** The style a project gets when none is chosen. */
export const DEFAULT_STYLE = "toon-shorts";

// ---------- types of video (formats/<id>/format.json) ----------

export const formatsDir = () => path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../formats");
const STAGE_IDS: Stage[] = ["story", "characters", "world", "animate", "studio"];
const num = (v: unknown, d: number, lo: number, hi: number) => { const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : d; };

/** A type, read and checked: anything odd falls back to a sensible value. Null: no such type. */
export function readVideoType(id: string | null | undefined): VideoType | null {
  if (!id || !/^[a-z0-9-]+$/.test(id)) return null;
  const f = path.join(formatsDir(), id, "format.json");
  if (!existsSync(f)) return null;
  const j = readJson<Record<string, any>>(f, {});
  const pace = j.pace ?? {}, wps = Array.isArray(j.wordsPerSecond) ? j.wordsPerSecond : [];
  const shortest = num(pace.shortest, 1, 0.5, 30), longest = Math.max(shortest, num(pace.longest, 6, 0.5, 60));
  const lo = num(wps[0], 2.3, 0.5, 5), hi = Math.max(lo, num(wps[1], 2.7, 0.5, 5));
  const length = Math.round(num(j.length, 60, 5, 600));
  return {
    id, name: String(j.name ?? id), about: String(j.about ?? ""),
    voice: j.voice === "characters" || j.voice === "both" ? j.voice : "narrator",
    length, lengths: (Array.isArray(j.lengths) ? j.lengths : [length]).map(Number).filter((n: number) => n >= 5 && n <= 600).slice(0, 6),
    frame: FRAMES.includes(String(j.frame)) ? String(j.frame) : "9:16",
    pace: { every: num(pace.every, 3, 0.5, 30), shortest, longest },
    wordsPerSecond: [lo, hi],
    heroFrames: (Array.isArray(j.heroFrames) ? j.heroFrames : []).map((h: unknown) => String(h).toUpperCase().replace(/[^A-Z ]/g, "").trim()).filter(Boolean).slice(0, 6),
    approval: (Array.isArray(j.approval) ? j.approval : []).filter((s: unknown): s is Stage => STAGE_IDS.includes(s as Stage)),
    checks: Object.fromEntries(STAGE_IDS.filter((s) => Array.isArray(j.checks?.[s])).map((s) => [s, j.checks[s].map(String).slice(0, 12)])),
  };
}
/** One of the type's prompts (formats/<id>/<name>.md), e.g. "animate": how its shots are acted out. "" if none. */
export function typeNote(id: string | null | undefined, name: "animate" | "story" | "characters" | "director"): string {
  if (!id || !/^[a-z0-9-]+$/.test(id)) return "";
  const f = path.join(formatsDir(), id, `${name}.md`);
  return existsSync(f) ? readFileSync(f, "utf8").trim() : "";
}
/** Every type, in its own order. */
export function listVideoTypes(): VideoType[] {
  if (!existsSync(formatsDir())) return [];
  const order = (id: string) => num(readJson<Record<string, unknown>>(path.join(formatsDir(), id, "format.json"), {}).order, 99, 0, 999);
  return readdirSync(formatsDir()).filter((d) => !d.startsWith("_")).sort((a, b) => order(a) - order(b) || a.localeCompare(b))
    .map(readVideoType).filter((t): t is VideoType => !!t);
}

/** The new-video form's choices, checked: anything odd falls back to the default. */
export function cleanOptions(o: unknown): VideoOptions | undefined {
  if (!o || typeof o !== "object") return undefined;
  const x = o as Record<string, any>, sound = (x.sound ?? {}) as Record<string, unknown>;
  const length = Math.round(Number(x.length) || 0);
  return {
    idea: String(x.idea ?? "").trim().slice(0, 20000),
    dim: x.dim === "2d" ? "2d" : "3d",
    length: length > 0 ? Math.min(length, 600) : 0,
    sound: { voiceover: sound.voiceover !== false, music: !!sound.music, sfx: sound.sfx !== false,
      ...(typeof sound.musicMood === "string" && sound.musicMood && sound.musicMood !== "auto" ? { musicMood: sound.musicMood.slice(0, 40) } : {}) },
    rules: (Array.isArray(x.rules) ? x.rules : []).map((r: unknown) => String(r).trim().slice(0, 2000)).filter(Boolean).slice(0, 20),
  };
}

export function createProject({ title, style = DEFAULT_STYLE, frame = "9:16", fps = 24, options, videoType }: { title?: string; style?: string; frame?: string; fps?: number; options?: unknown; videoType?: unknown }) {
  const opts = cleanOptions(options);
  // no title: the idea's first sentence, never cut mid-word (the story AI names the video once it has written it)
  const auto = !String(title ?? "").trim();
  title = String(title ?? "").trim() || (opts?.idea ? titleFrom(opts.idea) : "") || "Untitled video";
  if (!/^[a-z0-9-]+$/.test(style)) style = DEFAULT_STYLE;
  if (!FRAMES.includes(frame)) frame = "9:16";
  // a new video always has a type: the one asked for, else the first (Explainer)
  const type = readVideoType(typeof videoType === "string" ? videoType : null) ?? listVideoTypes()[0] ?? null;
  let id = slug(title);
  while (existsSync(projectPath(id))) id = `${slug(title)}-${randomBytes(2).toString("hex")}`;
  const dir = projectPath(id);
  for (const sub of ["story", "cast", "sets", "shots", "audio", "memory", "agent", "renders"]) mkdirSync(path.join(dir, sub), { recursive: true });
  const meta: ProjectMeta = { format: FORMAT, id: `p_${randomBytes(6).toString("hex")}`, title, style, frame, fps, stage: "story", uses: [], created: new Date().toISOString(), ...(opts ? { options: opts } : {}), ...(type ? { videoType: type.id } : {}), ...(auto ? { titleAuto: true } : {}) };
  writeJson(path.join(dir, "loranze.json"), meta);
  writeJson(path.join(dir, "story", "storyboard.json"), { scenes: [], lines: [] });
  return { ...meta, uid: meta.id, id };
}

export function readProject(id: string): Project {
  const dir = projectPath(id);
  const meta = readJson<ProjectMeta>(path.join(dir, "loranze.json"));
  if (!meta) throw new Error(`no project ${id}`);
  const shotsDir = path.join(dir, "shots");
  const shots = existsSync(shotsDir)
    ? readdirSync(shotsDir).filter((s) => existsSync(path.join(shotsDir, s, "shot.blend"))).sort()
        .map((s) => ({ id: s, ...readJson<ShotMeta>(path.join(shotsDir, s, "shot.json"), {}), hasPreview: existsSync(path.join(shotsDir, s, "previews", "frame.png")) }))
    : [];
  // format 1 had no stages: a project with shots is being animated, one without is still a story; and everything
  // it uses is its own (no library)
  const stage: Stage = isStage(meta.stage) ? meta.stage : shots.length ? "animate" : "story";
  return { ...meta, uid: meta.id, id, stage, uses: meta.uses ?? [], storyboard: readJson<Storyboard>(path.join(dir, "story", "storyboard.json"), { cast: [], sets: [], scenes: [], lines: [] }), shots };
}

/** Make a shot from an existing .blend file (copied in; the original is never changed). */
export function importShot(project: string, { from, id, what = "" }: { from: string; id?: string; what?: string }): string {
  if (!existsSync(from)) throw new Error(`no file ${from}`);
  const existing = readProject(project).shots.map((s) => s.id);
  let sid = id ? slug(id) : `shot-${String(existing.length + 1).padStart(2, "0")}`;
  while (existing.includes(sid)) sid = `${sid}-${randomBytes(1).toString("hex")}`;
  const dir = shotPath(project, sid);
  mkdirSync(dir, { recursive: true });
  copyFileSync(from, path.join(dir, "shot.blend"));
  writeJson(path.join(dir, "shot.json"), { what, imported: path.basename(from), created: new Date().toISOString() });
  return sid;
}

/** Change a project's stage (which part of the flow it is in). Any stage can be opened at any time. */
export function writeStage(id: string, stage: unknown): Stage {
  if (!isStage(stage)) throw new Error(`no stage ${stage}`);
  const f = path.join(projectPath(id), "loranze.json");
  const meta = readJson<ProjectMeta>(f);
  if (!meta) throw new Error(`no project ${id}`);
  writeJson(f, { ...meta, stage });
  return stage;
}

/** A title from an idea: its first sentence, at most 70 characters, cut at a word (with "…") when longer. */
export function titleFrom(idea: string): string {
  const line = idea.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
  const first = (line.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? line).trim();
  if (first.length <= 70) return first.replace(/[.]$/, "");
  const cut = first.slice(0, 70).replace(/\s+\S*$/, "").replace(/[,;:\s-]+$/, "");
  return `${cut}…`;
}

/** The story AI names a video whose title was only made from its idea; a title the user chose is never changed. */
export function aiTitle(id: string, title: unknown): boolean {
  const f = path.join(projectPath(id), "loranze.json");
  const meta = readJson<ProjectMeta>(f);
  const t = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 80);
  if (!meta?.titleAuto || !t || t === meta.title) return false;
  writeJson(f, { ...meta, title: t });
  return true;
}

/** Rename a project (its title; the folder and id never change). */
export function writeTitle(id: string, title: unknown, { byUser = true }: { byUser?: boolean } = {}): string {
  const t = String(title ?? "").trim().slice(0, 160);
  if (!t) throw new Error("a title can't be empty");
  const f = path.join(projectPath(id), "loranze.json");
  const meta = readJson<ProjectMeta>(f);
  if (!meta) throw new Error(`no project ${id}`);
  const { titleAuto: _auto, ...rest } = meta;
  writeJson(f, byUser ? { ...rest, title: t } : { ...meta, title: t });
  return t;
}
