// SPDX-License-Identifier: GPL-3.0-or-later
// Projects on disk: folders ending in .loranze under the Loranze home (docs/PROJECT_FORMAT.md).
import { randomBytes } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

export const FORMAT = 1;
export const home = () => process.env.LORANZE_HOME || path.join(homedir(), "Loranze");
export const projectsDir = () => path.join(home(), "projects");

const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "untitled";
const readJson = (p, fallback = null) => { try { return JSON.parse(readFileSync(p, "utf8")); } catch { return fallback; } };
const writeJson = (p, v) => { mkdirSync(path.dirname(p), { recursive: true }); writeFileSync(p, JSON.stringify(v, null, 2) + "\n"); };

/** A project's folder from its slug; refuses anything that would leave the projects folder. */
export function projectPath(id) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error("bad project id");
  return path.join(projectsDir(), `${id}.loranze`);
}
export function shotPath(project, shot) {
  if (!/^[a-z0-9-]+$/.test(shot)) throw new Error("bad shot id");
  return path.join(projectPath(project), "shots", shot);
}

export function listProjects() {
  if (!existsSync(projectsDir())) return [];
  return readdirSync(projectsDir())
    .filter((d) => d.endsWith(".loranze"))
    .map((d) => { const meta = readJson(path.join(projectsDir(), d, "loranze.json"), {}); return { ...meta, uid: meta.id, id: d.slice(0, -".loranze".length) }; })
    .sort((a, b) => String(b.created).localeCompare(String(a.created)));
}

export function createProject({ title, style = "toon-shorts", frame = "9:16", fps = 24 }) {
  let id = slug(title);
  while (existsSync(projectPath(id))) id = `${slug(title)}-${randomBytes(2).toString("hex")}`;
  const dir = projectPath(id);
  for (const sub of ["story", "cast", "sets", "shots", "audio", "memory", "agent", "renders"]) mkdirSync(path.join(dir, sub), { recursive: true });
  const meta = { format: FORMAT, id: `p_${randomBytes(6).toString("hex")}`, title, style, frame, fps, created: new Date().toISOString() };
  writeJson(path.join(dir, "loranze.json"), meta);
  writeJson(path.join(dir, "story", "storyboard.json"), { scenes: [], lines: [] });
  return { ...meta, uid: meta.id, id };
}

export function readProject(id) {
  const dir = projectPath(id);
  const meta = readJson(path.join(dir, "loranze.json"));
  if (!meta) throw new Error(`no project ${id}`);
  const shotsDir = path.join(dir, "shots");
  const shots = existsSync(shotsDir)
    ? readdirSync(shotsDir).filter((s) => existsSync(path.join(shotsDir, s, "shot.blend"))).sort()
        .map((s) => ({ id: s, ...readJson(path.join(shotsDir, s, "shot.json"), {}), hasPreview: existsSync(path.join(shotsDir, s, "previews", "frame.png")) }))
    : [];
  return { ...meta, uid: meta.id, id, storyboard: readJson(path.join(dir, "story", "storyboard.json"), { scenes: [], lines: [] }), shots };
}

/** Make a shot from an existing .blend file (copied in; the original is never changed). */
export function importShot(project, { from, id, what = "" }) {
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
