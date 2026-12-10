// SPDX-License-Identifier: GPL-3.0-or-later
// The World stage (docs/PIPELINE.md): every place in the story becomes a set, built by Loranze AI in Blender's window
// with its Blender tools (BlenderMCP: models, Poly Haven textures, light, sky), watched live, and changed afterwards
// like a shot (click anything, change it by hand or by asking; undo). Sets live in the shared library like characters.
// A set's file is a "slot" of the editor: `set--<id>` opens it the way a shot opens.
import { copyFileSync, existsSync } from "node:fs";
import path from "node:path";
import { buildItem } from "./characters.ts";
import { freeId, itemDir, keepInProject, listItems, readItem, setUse, usedBy, useOf, writeItem } from "./library.ts";
import { readProject } from "./projects.ts";
import { addSlotKind, aiStart, broadcast, followAll, openView, preview, release, status } from "./shots.ts";
import { readStory, sketchWords, stageStatus } from "./story.ts";
import type { AiEvent } from "./shots.ts";
import type { SetPlace, SetsState, StudioEvent, Use } from "./types.ts";

const KIND = "set";
export const setSlot = (as: string) => `${KIND}--${as}`;
const dirOf = (p: string, use: Use) => itemDir(KIND, use.id, use.from === "project" ? p : null);
addSlotKind(KIND, (p: string, as: string) => {
  const use = useOf(p, KIND, as);
  if (!use) throw new Error(`the set ${as} isn't started yet`);
  const dir = dirOf(p, use);
  return { dir, file: path.join(dir, "item.blend") };
});

const selected = new Map<string, string>();   // project -> the set being worked on
const starting = new Set<string>();   // "project/as" while its empty file is made

function placeOf(p: string, as: string) {
  const x = readStory(p).storyboard.sets.find((s) => s.id === as);
  if (!x) throw new Error(`${as} isn't one of the story's places`);
  return x;
}

/** The World stage's state: each place in the story, where it's used, and whether it's built. */
export function readSets(p: string): SetsState {
  const { storyboard } = readStory(p);
  const sets = storyboard.sets.map((x): SetPlace => {
    const use = useOf(p, KIND, x.id);
    const item = use ? readItem(KIND, use.id, use.from === "project" ? p : null) : null;
    const scenes = storyboard.scenes.filter((sc) => sc.set === x.id || sc.shots.some((sh) => sh.set === x.id));
    const here = storyboard.scenes.flatMap((sc) => sc.shots.filter((sh) => (sh.set ?? sc.set) === x.id));
    const st = use ? status(p, setSlot(x.id)) : null;
    return {
      ...x, use, item,
      scenes: scenes.map((sc) => ({ id: sc.id, title: sc.title })),
      shots: here.map((s) => s.id),
      others: use?.from === "library" ? usedBy(KIND, use.id, p) : [],
      starting: starting.has(`${p}/${x.id}`),
      open: !!st?.open,
    };
  });
  const mine = new Set(sets.map((s) => s.use?.from === "library" && s.use.id).filter(Boolean));
  const sel = selected.get(p);
  return {
    sets,
    selected: sel && sets.some((s) => s.id === sel) ? sel : sets[0]?.id ?? null,
    library: listItems(KIND).filter((i) => !mine.has(i.id)).map(({ id, name, about, version, thumb }) => ({ id, name, about, version, thumb, usedBy: usedBy(KIND, id, p) })),
  };
}

const tellSets = (p: string, extra: Partial<Pick<Extract<StudioEvent, { type: "sets" }>, "phase" | "as">> = {}) => broadcast({ type: "sets", project: p, sets: readSets(p), stages: stageStatus(p), ...extra });

/** Make the set's empty file (a camera, a sun, a sky, a ground) if it has none yet. */
async function start(p: string, as: string): Promise<Use> {
  const x = placeOf(p, as);
  let use = useOf(p, KIND, as);
  if (use && existsSync(path.join(dirOf(p, use), "item.blend"))) return use;
  const project = readProject(p);
  if (!use) {
    const id = freeId(KIND, as);
    const item = writeItem(KIND, id, { name: x.name, about: x.about, style: project.style });
    use = { kind: KIND, as, id, from: "library", version: item.version };
    setUse(p, use);
  }
  const made = use;
  starting.add(`${p}/${as}`);
  tellSets(p);
  try { await buildItem(dirOf(p, made), project.style, "new_set.py"); }
  finally { starting.delete(`${p}/${as}`); }
  return made;
}

/** Work on one set: every panel shows it, and Blender's window opens it (a place not started yet gets its empty
 *  file first, so the window and the panels always show the place picked). */
export async function selectSet(p: string, as: string) {
  placeOf(p, as);
  selected.set(p, as);
  tellSets(p);
  await start(p, as);
  await showSelectedSet(p);
  tellSets(p);
  return readSets(p);
}
export async function showSelectedSet(p: string) {
  const { sets, selected: as } = readSets(p);
  const x = sets.find((s) => s.id === as);
  if (as && x?.use && x.item?.built !== false && existsSync(path.join(dirOf(p, x.use), "item.blend"))) await openView({ project: p, shot: setSlot(as) });
  return { showing: x?.use ? as : null };
}

/**
 * Loranze AI builds the place: the set's empty file opens in Blender's window, and one AI turn (BlenderMCP's tools)
 * builds it from the story, watched live. `ask`: the user's own words, if any. The turn is one undo, like a shot's.
 */
export async function buildSet(p: string, as: string, { ask = "" }: { ask?: string } = {}) {
  const x = placeOf(p, as);
  await start(p, as);
  selected.set(p, as);
  await openView({ project: p, shot: setSlot(as) });
  tellSets(p);
  const { storyboard, brief } = readStory(p);
  const shots = storyboard.scenes.flatMap((sc) => sc.shots.filter((sh) => (sh.set ?? sc.set) === as));
  const castIn = [...new Set(shots.flatMap((s) => s.cast))].map((c) => storyboard.cast.find((k) => k.id === c)?.name ?? c);
  const names = Object.fromEntries(storyboard.cast.map((c) => [c.id, c.name]));
  const message = [
    `This file is a SET, not a shot: build the place "${x.name}"${x.about ? ` (${x.about})` : ""} for the video "${readProject(p).title}"${brief.topic ? ` (${brief.topic})` : ""}.`,
    "Build the place only: no characters (they are made separately and put in later). Keep the empty \"Character size (not rendered)\": it shows how tall this style's characters are: build the place to their scale. Keep the camera, the sun and the sky, and change them to suit the place.",
    `What happens here, shot by shot (the set must give every one of these a good background). The storyboard is rough framing from the Story stage: use it for the horizon and where the big objects stand, in the style's look; if it disagrees with the shot's words, follow the words:\n${shots.map((s) => `- ${s.id}: ${s.what || "(no description)"}${s.camera ? ` [${s.camera}]` : ""}${s.sketch?.length && !s.sketchStale ? `\n  storyboard: ${sketchWords(s.sketch, names)}` : ""}`).join("\n")}`,
    castIn.length ? `Characters who act here: ${castIn.join(", ")}.` : "",
    `Frame the camera on the place's most telling view (${readProject(p).frame ?? "the project's"} frame). Finish with a look through the camera.`,
    ask ? `The user adds: ${ask}` : "",
  ].filter(Boolean).join("\n\n");
  const r = await aiStart(p, setSlot(as), { message, label: ask ? `Build ${x.name}. ${ask}` : `Build ${x.name}` });
  tellSets(p, { phase: "building", as });
  return r;
}

/** One AI turn on a set has ended (done or stopped/failed). */
const turnEnded = (p: string, as: string) => new Promise<boolean>((resolve) => {
  const stop = followAll((e) => {
    if (e.type !== "ai" || e.project !== p || e.shot !== setSlot(as) || (e.phase !== "done" && e.phase !== "error")) return;
    stop();
    resolve(e.phase === "done");
  });
});
const buildingAll = new Set<string>();
/**
 * "Build them all": every place the story has that isn't built yet, one after the other (one Blender, one AI turn at
 * a time), each exactly as its own Build button would. Stops at the first that fails or is stopped.
 */
export function buildAllSets(p: string) {
  if (buildingAll.has(p)) return { queued: [] as string[] };
  const todo = readSets(p).sets.filter((x) => !x.item?.thumb).map((x) => x.id);
  if (!todo.length) return { queued: todo };
  buildingAll.add(p);
  (async () => {
    try {
      for (const as of todo) {
        const ended = turnEnded(p, as);
        await buildSet(p, as);
        if (!(await ended)) break;
      }
    } catch (e) {
      console.error(`Loranze: building all the sets stopped: ${(e as Error).message}`);
    } finally {
      buildingAll.delete(p);
    }
  })();
  return { queued: todo };
}

/** "Just this video": a copy of the set in the project; the library's and the other videos' stay as they were. */
export async function keepSetHere(p: string, as: string) {
  await release(p, setSlot(as));   // Blender lets go of the library's file first
  keepInProject(p, KIND, as);
  if (selected.get(p) === as) await showSelectedSet(p);
  tellSets(p);
  return readSets(p);
}

/** Use a set already in the library as one of this story's places. */
export async function useSet(p: string, as: string, id: string) {
  placeOf(p, as);
  const item = readItem(KIND, id);
  if (!item) throw new Error(`no set ${id} in the library`);
  await release(p, setSlot(as));
  setUse(p, { kind: KIND, as, id, from: "library", version: item.version });
  return selectSet(p, as);
}

export function setThumb(p: string, as: string) {
  const use = useOf(p, KIND, as);
  const f = use && path.join(dirOf(p, use), "thumb.png");
  return f && existsSync(f) ? f : null;
}
export function librarySetThumb(id: string) {
  const f = path.join(itemDir(KIND, id), "thumb.png");
  return existsSync(f) ? f : null;
}

// after an AI turn on a set (or a render of it): the library's picture of it is the camera's view
followAll(async (event) => {
  if (event.type !== "ai" || !String(event.shot).startsWith(`${KIND}--`) || (event.phase !== "done" && event.phase !== "error")) return;
  const ev = event as AiEvent;
  const as = ev.shot.slice(KIND.length + 2);
  if (ev.phase === "done") tellSets(ev.project, { phase: "picturing", as });   // built: say so now, the picture follows
  try {
    await preview(ev.project, ev.shot, { size: 540 });
    const use = useOf(ev.project, KIND, as);
    if (!use) return;
    copyFileSync(path.join(dirOf(ev.project, use), "previews", "frame.png"), path.join(dirOf(ev.project, use), "thumb.png"));
    const item = readItem(KIND, use.id, use.from === "project" ? ev.project : null);
    const next = writeItem(KIND, use.id, { name: item?.name, about: item?.about, style: item?.style }, use.from === "project" ? ev.project : null);
    setUse(ev.project, { ...use, version: next.version });   // a new version, and this video has seen it
  } catch { /* the picture is a nicety */ }
  tellSets(ev.project, { phase: "built", as });
});
