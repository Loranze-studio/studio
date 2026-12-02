#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// The Loranze tools for Claude Code (an MCP server over stdio). Every tool goes to the Loranze service, which does it
// in Blender through the bridge and checks it against the turn's scope. The user watches it happen in Blender's window.
//
// Started by packages/agent for one AI turn, with: LORANZE_URL, LORANZE_TOKEN, LORANZE_PROJECT, LORANZE_SHOT,
// LORANZE_TURN (the turn's id). Blender is Z up, metres; rotations here are in degrees.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";

const { LORANZE_URL, LORANZE_TOKEN, LORANZE_PROJECT, LORANZE_SHOT, LORANZE_TURN } = process.env;

async function op(name, params = {}) {
  const res = await fetch(`${LORANZE_URL}/api/projects/${LORANZE_PROJECT}/shots/${LORANZE_SHOT}/ai/op`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-loranze-token": LORANZE_TOKEN },
    body: JSON.stringify({ turn: LORANZE_TURN, op: name, params }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data.result;
}

const deg = (v) => v?.map((x) => (x * Math.PI) / 180);
const vec = (d) => ({ type: "array", items: { type: "number" }, minItems: 3, maxItems: 3, description: d });
const ID = { type: "string", description: "The object's Loranze ID (from scene)" };
const KINDS = { type: "array", items: { enum: ["position", "rotation", "size", "pose", "shape", "visibility", "colour", "settings", "material", "other"] } };

/** name → [description, input schema, handler] */
const TOOLS = {
  scene: ["The whole shot, from Blender: frame range, fps, camera, render engine, the world, the collections, markers, and every object (id, name, role, parent, position, rotation in degrees, size, colour, hidden, keyframes, modifiers, constraints, collections, materials with their node kinds and images). Also what the user is doing in Blender's window: what they selected, the frame, the mode, where they are looking. Read this first. Also says which objects you may change in this turn.",
    { type: "object", properties: {} }, () => op("scene")],
  look: ["See the shot: a quick render through the shot camera at the current frame (or `frame`). Use it to check your work.",
    { type: "object", properties: { frame: { type: "integer" } } }, async (a) => {
      const r = await op("look", a);
      return [{ type: "image", data: readFileSync(r.file).toString("base64"), mimeType: "image/png" }, { type: "text", text: `Frame ${r.frame}` }];
    }],
  set: ["Change one object: position [x,y,z] m, rotation [x,y,z] degrees, size [x,y,z] (1 = as made), color [r,g,b] 0-1 (linear; a texture is tinted), hidden, role (what it is in the shot: character, part, set, prop, helper, camera, light; its pieces follow: a new character's children become parts). Only what you pass changes.",
    { type: "object", required: ["id"], properties: { id: ID, position: vec("metres, Z up"), rotation: vec("degrees"), size: vec("scale factors"), color: { type: "array", items: { type: "number" }, minItems: 3, maxItems: 4 }, hidden: { type: "boolean" }, role: { enum: ["character", "part", "set", "prop", "helper", "camera", "light"] } } },
    (a) => op("set", { id: a.id, props: { ...(a.position && { location: a.position }), ...(a.rotation && { rotation: deg(a.rotation) }), ...(a.size && { scale: a.size }), ...(a.color && { color: a.color }), ...(a.hidden !== undefined && { hidden: a.hidden }), ...(a.role && { role: a.role }) } })],
  frame: ["Go to a frame (the shot as it is at that moment; keys you add go here).",
    { type: "object", required: ["frame"], properties: { frame: { type: "integer" } } }, (a) => op("frame", { n: a.frame })],
  key: ["Keyframe an object at a frame: its position, rotation and/or size as they are now (Blender's I). Set the pose first, then key it.",
    { type: "object", required: ["id", "frame"], properties: { id: ID, frame: { type: "integer" }, what: { type: "array", items: { enum: ["position", "rotation", "size"] } } } },
    (a) => op("key_insert", { id: a.id, frame: a.frame, ...(a.what && { what: a.what }) })],
  unkey: ["Remove an object's keyframes at a frame: all, or only some kinds, or only one bone's (a rig).",
    { type: "object", required: ["id", "frame"], properties: { id: ID, frame: { type: "number" }, what: KINDS, bone: { type: "string" } } },
    (a) => op("key_delete", { id: a.id, frame: a.frame, ...(a.what && { what: a.what }), ...(a.bone && { bone: a.bone }) })],
  move_key: ["Retime an object's keyframes from one frame to another: all, or only some kinds, or only one bone's.",
    { type: "object", required: ["id", "frame", "to"], properties: { id: ID, frame: { type: "number" }, to: { type: "number" }, what: KINDS, bone: { type: "string" } } },
    (a) => op("key_move", a)],
  add: ["Add a shape (cube, sphere, cylinder, cone, plane, torus, monkey) or a light (point, spot, sun) at a position. Whole-shot turns only. Returns its id.",
    { type: "object", required: ["kind"], properties: { kind: { type: "string" }, position: vec("metres"), size: { type: "number", description: "0.25 = 50 cm (default)" } } },
    (a) => op("add", { kind: a.kind, ...(a.position && { location: a.position }), ...(a.size && { size: a.size }) })],
  duplicate: ["Copy an object (and its parts). Whole-shot turns only. Returns the copy's id.",
    { type: "object", required: ["id"], properties: { id: ID } }, (a) => op("duplicate", a)],
  delete: ["Delete an object and its parts. Whole-shot turns only.",
    { type: "object", required: ["id"], properties: { id: ID } }, (a) => op("delete", a)],
  length: ["Set the shot's length (last frame) and/or fps. Whole-shot turns only.",
    { type: "object", properties: { end: { type: "integer" }, fps: { type: "integer" } } }, (a) => op("set_range", a)],
  python: ["Run Blender Python (bpy) for what the other tools can't do: new geometry, materials, modifiers, lights, Poly Haven assets. Whole-shot turns only. Set a variable `result` to return something. Prefer the simple tools when they fit.",
    { type: "object", required: ["code"], properties: { code: { type: "string" } } }, (a) => op("python", a)],
};

// ---- MCP over stdio: newline-delimited JSON-RPC 2.0 ----
const send = (msg) => process.stdout.write(JSON.stringify(msg) + "\n");
const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  const { id, method, params } = msg;
  if (id === undefined) return;   // notifications (initialized, cancelled…) need no answer
  try {
    if (method === "initialize") {
      return send({ id, jsonrpc: "2.0", result: { protocolVersion: params?.protocolVersion ?? "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "loranze", version: "0.1.0" } } });
    }
    if (method === "tools/list") {
      return send({ id, jsonrpc: "2.0", result: { tools: Object.entries(TOOLS).map(([name, [description, inputSchema]]) => ({ name, description, inputSchema })) } });
    }
    if (method === "tools/call") {
      const t = TOOLS[params?.name];
      if (!t) return send({ id, jsonrpc: "2.0", result: { content: [{ type: "text", text: `No tool ${params?.name}` }], isError: true } });
      try {
        const out = await t[2](params.arguments ?? {});
        const content = Array.isArray(out) ? out : [{ type: "text", text: typeof out === "string" ? out : JSON.stringify(out) }];
        return send({ id, jsonrpc: "2.0", result: { content } });
      } catch (e) {
        return send({ id, jsonrpc: "2.0", result: { content: [{ type: "text", text: String(e.message ?? e) }], isError: true } });
      }
    }
    if (method === "ping") return send({ id, jsonrpc: "2.0", result: {} });
    send({ id, jsonrpc: "2.0", error: { code: -32601, message: `no method ${method}` } });
  } catch (e) {
    send({ id, jsonrpc: "2.0", error: { code: -32603, message: String(e.message ?? e) } });
  }
});
