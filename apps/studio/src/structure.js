// How a shot is built, for the studio: roles, parents and "families" (several copies of one thing: Steam_Puff_0…8,
// food_apple_01.001…), shared by the object list and the timeline.

export const ROLES = [
  ["character", "Characters"], ["set", "Set"], ["prop", "Props"], ["camera", "Cameras"], ["light", "Lights"], ["helper", "Helpers"],
];
export const ROLE_NAMES = { character: "character", part: "part of a character", set: "set", prop: "prop", camera: "camera", light: "light", helper: "helper" };

/** "Steam_Puff_3" → "Steam_Puff", "food_apple_01.002" → "food_apple_01", "Rock1" → "Rock" */
export const baseName = (name) => name.replace(/\.\d{3}$/, "").replace(/[_\-\s]?\d+$/, "") || name;

/**
 * Fold three or more objects of one family into one item. Returns [{ o }] for single objects and
 * [{ family: base, members: [o…] }] for families, in the original order (a family where its first member was).
 */
export function fold(objs, min = 3) {
  const byBase = new Map();
  for (const o of objs) {
    const b = baseName(o.name);
    if (!byBase.has(b)) byBase.set(b, []);
    byBase.get(b).push(o);
  }
  const out = [], seen = new Set();
  for (const o of objs) {
    const b = baseName(o.name), members = byBase.get(b);
    if (members.length >= min) {
      if (!seen.has(b)) { seen.add(b); out.push({ family: b, members }); }
    } else out.push({ o });
  }
  return out;
}

/** The scene list as a tree: children by parent id, and the object's top character (if it's a part). */
export function shape(objects) {
  const byId = Object.fromEntries(objects.map((o) => [o.id, o]));
  const kids = {};
  for (const o of objects) if (o.parent && byId[o.parent]) (kids[o.parent] ??= []).push(o);
  const characterOf = (o) => {
    let top = null;
    for (let x = o; x; x = byId[x.parent]) if (x.role === "character") top = x;
    return top;
  };
  return { byId, kids, characterOf };
}
