// How a shot is built, for the studio: roles, parents and "families" (several copies of one thing: Steam_Puff_0…8,
// food_apple_01.001…), shared by the object list and the timeline.
import type { ManifestObject } from "@loranze/core/types";

export const ROLES: [string, string][] = [
  ["character", "Characters"], ["set", "Set"], ["prop", "Props"], ["camera", "Cameras"], ["light", "Lights"], ["helper", "Helpers"],
];
export const ROLE_NAMES: Record<string, string> = { character: "character", part: "part of a character", set: "set", prop: "prop", camera: "camera", light: "light", helper: "helper" };

/** "Steam_Puff_3" → "Steam_Puff", "food_apple_01.002" → "food_apple_01", "Rock1" → "Rock" */
export const baseName = (name: string) => name.replace(/\.\d{3}$/, "").replace(/[_\-\s]?\d+$/, "") || name;

/**
 * Fold three or more objects of one family into one item. Returns [{ o }] for single objects and
 * [{ family: base, members: [o…] }] for families, in the original order (a family where its first member was).
 */
/** One row of a folded list: an object on its own, or a family of copies. */
export type Folded<T> = { o: T; family?: undefined; members?: undefined } | { family: string; members: T[]; o?: undefined };

export function fold<T extends { name: string }>(objs: T[], min = 3): Folded<T>[] {
  const byBase = new Map<string, T[]>();
  for (const o of objs) {
    const b = baseName(o.name);
    let list = byBase.get(b);
    if (!list) byBase.set(b, list = []);
    list.push(o);
  }
  const out: Folded<T>[] = [], seen = new Set<string>();
  for (const o of objs) {
    const b = baseName(o.name), members = byBase.get(b)!;
    if (members.length >= min) {
      if (!seen.has(b)) { seen.add(b); out.push({ family: b, members }); }
    } else out.push({ o });
  }
  return out;
}

/** The scene list as a tree: children by parent id, and the object's top character (if it's a part). */
export function shape(objects: ManifestObject[]) {
  const byId: Record<string, ManifestObject> = Object.fromEntries(objects.map((o) => [o.id, o]));
  const kids: Record<string, ManifestObject[]> = {};
  for (const o of objects) if (o.parent && byId[o.parent]) (kids[o.parent] ??= []).push(o);
  const characterOf = (o: ManifestObject) => {
    let top: ManifestObject | null = null;
    for (let x: ManifestObject | undefined = o; x; x = x.parent ? byId[x.parent] : undefined) if (x.role === "character") top = x;
    return top;
  };
  return { byId, kids, characterOf };
}
