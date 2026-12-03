// SPDX-License-Identifier: GPL-3.0-or-later
// The shared library (docs/PIPELINE.md): characters (and later sets, props, materials) every video can use.
//   ~/Loranze/library/<kind>/<id>/  item.json  item.blend  thumb.png
// A project records what it uses in loranze.json `uses`: [{ kind, as, id, from: "library" | "project", version }].
// `as` is the id the story knows it by (a cast id), `id` the item's. An item kept "just for this video" lives in the
// project instead (cast/<id>/ for a character), with the same three files.
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { home, listProjects, projectPath, readJson, readProject, slug, writeJson } from "./projects.mjs";

/** The kinds of things in the library, and where a project keeps its own copy of one. */
export const KINDS = { character: { folder: "characters", own: "cast" }, set: { folder: "sets", own: "sets" } };

const kindOf = (kind) => { const k = KINDS[kind]; if (!k) throw new Error(`no library kind ${kind}`); return k; };
const safe = (id) => { if (!/^[a-z0-9-]+$/.test(String(id))) throw new Error("bad item id"); return id; };
export const libraryDir = () => path.join(home(), "library");

/** Where an item's files are: the library's, or a project's own copy. */
export function itemDir(kind, id, project = null) {
  const k = kindOf(kind);
  return project ? path.join(projectPath(project), k.own, safe(id)) : path.join(libraryDir(), k.folder, safe(id));
}

/** An item, with whether it has been built (item.blend) and a thumbnail; null if there is none. */
export function readItem(kind, id, project = null) {
  const dir = itemDir(kind, id, project);
  const item = readJson(path.join(dir, "item.json"));
  if (!item) return null;
  return { ...item, built: existsSync(path.join(dir, "item.blend")), thumb: existsSync(path.join(dir, "thumb.png")) };
}

export function listItems(kind) {
  const dir = path.join(libraryDir(), kindOf(kind).folder);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((d) => /^[a-z0-9-]+$/.test(d)).map((d) => readItem(kind, d)).filter(Boolean)
    .sort((a, b) => String(b.updated).localeCompare(String(a.updated)));
}

/** Write an item's record (a new version of it). Returns the item. */
export function writeItem(kind, id, fields, project = null) {
  const dir = itemDir(kind, id, project);
  const old = readJson(path.join(dir, "item.json"), null);
  const item = { kind, id, ...old, ...fields, version: (old?.version ?? 0) + 1, updated: new Date().toISOString() };
  writeJson(path.join(dir, "item.json"), item);
  return { ...item, built: existsSync(path.join(dir, "item.blend")), thumb: existsSync(path.join(dir, "thumb.png")) };
}

/** A library id for a new item: `want`, or `want-2`… if the library already has that one. */
export function freeId(kind, want) {
  const base = slug(want);
  let id = base, n = 1;
  while (existsSync(itemDir(kind, id))) id = `${base}-${++n}`;
  return id;
}

// ---------- what projects use ----------

export const readUses = (p) => readProject(p).uses;
export function writeUses(p, uses) {
  const f = path.join(projectPath(p), "loranze.json");
  writeJson(f, { ...readJson(f), uses });
  return uses;
}
/** The record of the item a project uses as `as` (a cast id), or null. */
export const useOf = (p, kind, as) => readUses(p).find((u) => u.kind === kind && (u.as ?? u.id) === as) ?? null;

/** Record that project `p` uses an item as `as` (replacing what it used as `as` before). */
export function setUse(p, use) {
  const uses = readUses(p).filter((u) => !(u.kind === use.kind && (u.as ?? u.id) === use.as));
  uses.push(use);
  return writeUses(p, uses);
}

/** The other projects that use a library item (so changing it changes them too). */
export function usedBy(kind, id, except = null) {
  return listProjects().filter((p) => p.id !== except && (p.uses ?? []).some((u) => u.kind === kind && u.id === id && u.from === "library"))
    .map((p) => ({ id: p.id, title: p.title }));
}

/** "Just this video": copy a library item into the project and use the copy from now on. */
export function keepInProject(p, kind, as) {
  const use = useOf(p, kind, as);
  if (!use) throw new Error(`this video doesn't use ${as}`);
  if (use.from === "project") return use;
  const to = itemDir(kind, use.id, p);
  rmSync(to, { recursive: true, force: true });
  mkdirSync(path.dirname(to), { recursive: true });
  cpSync(itemDir(kind, use.id), to, { recursive: true });
  const next = { ...use, from: "project" };
  setUse(p, next);
  return next;
}
