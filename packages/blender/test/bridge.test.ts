// SPDX-License-Identifier: GPL-3.0-or-later
// The bridge end to end: a hidden Blender, a tiny scene built in the test, every command checked.
// Skipped (not failed) when no Blender is installed.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import { inflateSync } from "node:zlib";
import { BridgeClient, findBlender, launch, type Bridge } from "../src/index.ts";
import type { Manifest } from "../../core/src/types.ts";

const found = await findBlender();
const dir = mkdtempSync(path.join(tmpdir(), "loranze-bridge-"));
const shot = path.join(dir, "shot.blend");

// a camera looking at a red cube (left) and a blue sphere (right) on a ground plane
const BUILD = `
import bpy
bpy.ops.wm.read_factory_settings(use_empty=True)
sc = bpy.context.scene
sc.render.resolution_x, sc.render.resolution_y = 320, 180
def mat(name, rgba):
    m = bpy.data.materials.new(name); m.use_nodes = True
    m.node_tree.nodes["Principled BSDF"].inputs["Base Color"].default_value = rgba
    return m
bpy.ops.mesh.primitive_plane_add(size=20); g = bpy.context.object; g.name = "Ground"
bpy.ops.mesh.primitive_cube_add(location=(-1.6, 0, 1)); c = bpy.context.object; c.name = "Crate"; c.data.materials.append(mat("Red", (1, 0, 0, 1)))
bpy.ops.mesh.primitive_uv_sphere_add(location=(1.6, 0, 1)); s = bpy.context.object; s.name = "Ball"; s.data.materials.append(mat("Blue", (0, 0, 1, 1)))
bpy.ops.object.camera_add(location=(0, -9, 2.2), rotation=(1.45, 0, 0)); sc.camera = bpy.context.object
bpy.ops.object.light_add(type="SUN", location=(0, 0, 10))
bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(shot)})
`;

/** RGBA pixels of a PNG written by Blender (8-bit RGBA, filters 0-4). */
function readPng(file: string) {
  const d = readFileSync(file);
  let i = 8, w = 0, h = 0;
  const idat: Buffer[] = [];
  while (i < d.length) {
    const n = d.readUInt32BE(i), t = d.toString("ascii", i + 4, i + 8), c = d.subarray(i + 8, i + 8 + n);
    if (t === "IHDR") { w = c.readUInt32BE(0); h = c.readUInt32BE(4); }
    if (t === "IDAT") idat.push(c);
    i += 12 + n;
  }
  const raw = inflateSync(Buffer.concat(idat)), bpp = 4, stride = w * bpp, px = Buffer.alloc(h * stride);
  for (let y = 0; y < h; y++) {
    const f = raw[y * (stride + 1)], row = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    for (let x = 0; x < stride; x++) {
      const a = x >= bpp ? px[y * stride + x - bpp] : 0, b = y ? px[(y - 1) * stride + x] : 0, c = x >= bpp && y ? px[(y - 1) * stride + x - bpp] : 0;
      const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
      const pred = [0, a, b, (a + b) >> 1, pa <= pb && pa <= pc ? a : pb <= pc ? b : c][f];
      px[y * stride + x] = (row[x] + pred) & 255;
    }
  }
  return { w, h, at: (x: number, y: number) => { const o = (y * w + x) * 4; return px[o + 3] === 0 ? null : px.subarray(o, o + 3).toString("hex"); } };
}

describe("bridge", { skip: !found && "Blender isn't installed" }, () => {
  let b: Bridge;
  const manifest = () => b.client.call<Manifest>("manifest");
  /** An object in the manifest, by id (the test fails if it isn't there). */
  const obj = (m: Manifest, id: string) => { const o = m.objects.find((x) => x.id === id); assert.ok(o, `no ${id}`); return o; };
  before(async () => {
    b = await launch({ mode: "hidden" });
    await b.client.call("run_python", { code: BUILD });
    await b.client.call("open", { path: shot });
  });
  after(async () => { await b?.stop(); rmSync(dir, { recursive: true, force: true }); });

  it("refuses a connection without the token", async () => {
    await assert.rejects(BridgeClient.open(b.port, "wrong"), /token|closed/);
  });

  it("tags every object with a stable id and a role", async () => {
    const m = await manifest();
    const byName = Object.fromEntries(m.objects.map((o) => [o.name, o]));
    assert.equal(byName.Crate.id, "crate");
    assert.equal(byName.Crate.role, "prop");
    assert.equal(byName.Camera.role, "camera");
    assert.equal(m.scene.camera, byName.Camera.id);
    assert.deepEqual(byName.Crate.materials![0].color, [1, 0, 0, 1]);
  });

  it("works out what each object is, and Blender's layers", async () => {
    const m = await manifest();
    const byName = Object.fromEntries(m.objects.map((o) => [o.name, o]));
    assert.equal(byName.Ground.role, "set");          // a 20 m plane named like ground
    assert.equal(byName.Crate.role, "prop");
    assert.equal(byName.Sun.role, "light");
    assert.equal(byName.Crate.role_source, "guess");
    assert.equal(m.collections.name, "Scene Collection");
    assert.ok(m.collections.objects.includes("crate"));
    // a role given on purpose stays, and is never guessed again
    await b.client.call("set", { id: "crate", role: "set" });
    const again = obj(await manifest(), "crate");
    assert.equal(again.role, "set");
    assert.equal(again.role_source, "set");
    await b.client.call("set", { id: "crate", role: "prop" });
  });

  it("keeps the id when the object is renamed", async () => {
    await b.client.call("set", { id: "crate", name: "Wooden crate" });
    assert.equal(obj(await manifest(), "crate").name, "Wooden crate");
  });

  it("changes only the object asked for", async () => {
    const before = await manifest();
    await b.client.call("set", { id: "ball", color: [0, 1, 0] });
    const afterM = await manifest();
    const changed = afterM.objects.filter((o) => JSON.stringify(o) !== JSON.stringify(before.objects.find((p) => p.id === o.id)));
    assert.deepEqual(changed.map((o) => o.id), ["ball"]);
    assert.deepEqual(changed[0].materials![0].color, [0, 1, 0, 1]);
  });

  it("undoes to a snapshot", async () => {
    await b.client.call("save");
    const n = await b.client.call<number>("snapshot");
    await b.client.call("set", { id: "crate", location: [0, 0, 5] });
    const back = await b.client.call<Manifest>("restore", { n });
    assert.deepEqual(obj(back, "crate").location, [-1.6, 0, 1]);
  });

  it("adds, moves and deletes keyframes, and sets the shot's length", async () => {
    await b.client.call("set_range", { start: 1, end: 48 });
    await b.client.call("frame", { n: 1 });
    await b.client.call("key_insert", { id: "ball", what: ["position"] });
    await b.client.call("set", { id: "ball", location: [1.6, 0, 3] });
    await b.client.call("key_insert", { id: "ball", frame: 24, what: ["position"] });
    let anim = obj(await manifest(), "ball").animation!;
    assert.deepEqual(anim.frames, [1, 24]);
    assert.deepEqual(Object.keys(anim.groups), ["position"]);
    await b.client.call("key_move", { id: "ball", frame: 24, to: 36 });
    anim = obj(await manifest(), "ball").animation!;
    assert.deepEqual(anim.frames, [1, 36]);
    await b.client.call("frame", { n: 18 });   // halfway between the keys: halfway up
    const z = obj(await manifest(), "ball").location[2];
    assert.ok(z > 1.2 && z < 2.8, `ball at z=${z}`);
    await b.client.call("key_delete", { id: "ball", frame: 36 });
    anim = obj(await manifest(), "ball").animation!;
    assert.deepEqual(anim.frames, [1]);
    const m = await manifest();
    assert.equal(m.scene.frame_end, 48);
  });

  it("knows what was clicked in the preview", async () => {
    const out = path.join(dir, "prev");
    await b.client.call("render_preview", { out_dir: out, size: 320 });
    const table: Record<string, string> = JSON.parse(readFileSync(path.join(out, "ids.json"), "utf8"));
    const ids = readPng(path.join(out, "ids.png"));
    const pick = (x: number, y: number) => { const c = ids.at(x, y); return c === null ? null : table[c] ?? null; };
    // the crate is left of centre, the ball right of centre, the sky above is nothing
    assert.equal(pick(Math.round(ids.w * 0.36), Math.round(ids.h * 0.5)), "crate");
    assert.equal(pick(Math.round(ids.w * 0.64), Math.round(ids.h * 0.5)), "ball");
    assert.equal(pick(Math.round(ids.w * 0.5), 2), null);
  });
});
