// SPDX-License-Identifier: GPL-3.0-or-later
// Projects on disk: folders ending in .loranze under the Loranze home (docs/PROJECT_FORMAT.md).
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { Dim, Project, ProjectMeta, ProjectSummary, ShotMeta, Stage, Storyboard, StyleCard, VideoOptions } from "./types.ts";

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
      return { id: d, name: String(j.name ?? d), about: String(j.about ?? ""), dims: dims.length ? dims : ["3d" as Dim], frame: FRAMES.includes(String(j.frame)) ? String(j.frame) : "9:16",
        colours: (Array.isArray(j.colours) ? j.colours : []).map(String).slice(0, 4) };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}
export const FRAMES = ["9:16", "16:9", "1:1"];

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

export function createProject({ title, style = "toon-shorts", frame = "9:16", fps = 24, options }: { title?: string; style?: string; frame?: string; fps?: number; options?: unknown }) {
  const opts = cleanOptions(options);
  // no title: the first line of the idea (the story's wizard renames it after its topic)
  title = String(title ?? "").trim() || opts?.idea.split("\n")[0]!.trim().slice(0, 80) || "Untitled video";
  if (!/^[a-z0-9-]+$/.test(style)) style = "toon-shorts";
  if (!FRAMES.includes(frame)) frame = "9:16";
  let id = slug(title);
  while (existsSync(projectPath(id))) id = `${slug(title)}-${randomBytes(2).toString("hex")}`;
  const dir = projectPath(id);
  for (const sub of ["story", "cast", "sets", "shots", "audio", "memory", "agent", "renders"]) mkdirSync(path.join(dir, sub), { recursive: true });
  const meta: ProjectMeta = { format: FORMAT, id: `p_${randomBytes(6).toString("hex")}`, title, style, frame, fps, stage: "story", uses: [], created: new Date().toISOString(), ...(opts ? { options: opts } : {}) };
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

/** Rename a project (its title; the folder and id never change). */
export function writeTitle(id: string, title: unknown): string {
  const t = String(title ?? "").trim().slice(0, 160);
  if (!t) throw new Error("a title can't be empty");
  const f = path.join(projectPath(id), "loranze.json");
  const meta = readJson<ProjectMeta>(f);
  if (!meta) throw new Error(`no project ${id}`);
  writeJson(f, { ...meta, title: t });
  return t;
}
