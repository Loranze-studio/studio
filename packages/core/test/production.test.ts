// SPDX-License-Identifier: GPL-3.0-or-later
// production/: what the stages tell the studio is written into the project folder, survives a restart (running work
// becomes "interrupted"), and while Loranze AI works on a shot Blender's window can't be moved to another file.
// The last part drives a real, hidden Blender (skipped when none is installed).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { findBlender } from "@loranze/blender";
import type { RenderState, StudioEvent } from "../src/types.ts";

const home = mkdtempSync(path.join(tmpdir(), "loranze-production-"));
process.env.LORANZE_HOME = home;
process.env.LORANZE_BLENDER_MODE = "hidden";
const core = await import("../src/index.ts");
const { createProject, readProduction, readState, recoverProduction, record } = core;
after(() => rmSync(home, { recursive: true, force: true }));

const render = (over: Partial<RenderState>): RenderState => ({
  running: true, engine: "eevee", quality: "draft", final: null, engines: [], qualities: [],
  shots: [{ id: "s1", what: "", status: "done", frame: 0, frames: 10 }, { id: "s2", what: "", status: "rendering", frame: 3, frames: 10 }],
  current: "s2", ...over,
});
const send = (ev: StudioEvent) => record(ev);

describe("the production record", () => {
  it("follows an AI turn on a shot from start to end, with its cost", () => {
    const { id: p } = createProject({ title: "Turns" });
    send({ type: "ai", project: p, shot: "s1", turn: "t", phase: "start", scope: null, message: "wave" });
    let s = readState(p);
    assert.equal(s.running.length, 1);
    assert.deepEqual([s.running[0].id, s.running[0].stage, s.running[0].status], ["shot-ai:s1", "animate", "running"]);
    send({ type: "ai", project: p, shot: "s1", turn: "t", phase: "step", say: "Working in Blender", tool: "execute_blender_code" });
    assert.equal(readState(p).running[0].note, "Working in Blender");
    send({ type: "ai", project: p, shot: "s1", turn: "t", phase: "done", text: "ok", cost: 0.25, ms: 10, changed: ["a"], outside: [], reverted: false, undo: 1 });
    s = readState(p);
    assert.equal(s.running.length, 0);
    assert.equal(s.recent[0].status, "done");
    assert.equal(s.spent.ai_usd, 0.25);
    assert.deepEqual(readProduction(p).events.map((e) => e.kind), ["start", "step", "end"]);
  });

  it("tells a set's turn from a shot's, and a stopped turn from a failed one", () => {
    const { id: p } = createProject({ title: "Sets" });
    send({ type: "ai", project: p, shot: "set--trench", turn: "t", phase: "start", scope: null, message: "build" });
    assert.equal(readState(p).running[0].stage, "world");
    send({ type: "ai", project: p, shot: "set--trench", turn: "t", phase: "error", message: "stopped", stopped: true });
    assert.equal(readState(p).recent[0].status, "stopped");
  });

  it("keeps a render's progress, and its end", () => {
    const { id: p } = createProject({ title: "Render" });
    send({ type: "render", project: p, render: render({}) });
    assert.deepEqual(readState(p).running[0].progress, { done: 1, total: 2 });
    assert.equal(readState(p).running[0].note, "shot s2");
    send({ type: "render", project: p, render: render({ running: false, error: "Blender crashed" }) });
    const w = readState(p).recent[0];
    assert.deepEqual([w.id, w.status, w.error], ["render", "failed", "Blender crashed"]);
  });

  it("counts the voice's lines as they're recorded", () => {
    const { id: p } = createProject({ title: "Voice" });
    send({ type: "voice-record", project: p, phase: "start", total: 3 });
    send({ type: "voice-record", project: p, phase: "line", total: 3, done: 2, line: "l2" });
    assert.deepEqual(readState(p).running[0].progress, { done: 2, total: 3 });
    send({ type: "voice-record", project: p, phase: "done", total: 3, done: 3 });
    assert.equal(readState(p).recent[0].status, "done");
  });

  it("tells the panels when the record changed, and only then", async () => {
    const { id: p } = createProject({ title: "Told" });
    const heard: StudioEvent[] = [];
    const stop = core.followAll((ev) => heard.push(ev));
    core.broadcast({ type: "voice-record", project: p, phase: "start", total: 2 });
    await Promise.resolve();
    core.broadcast({ type: "voice", project: p, voice: null });   // not production work: nothing written
    await Promise.resolve();
    stop();
    assert.deepEqual(heard.map((e) => e.type), ["voice-record", "production", "voice"]);
    assert.equal((heard[1] as { project: string }).project, p);
  });

  it("lists every project for the home page, with what runs in it", () => {
    const { id: p } = createProject({ title: "Home card" });
    send({ type: "story-ai", project: p, phase: "start", message: "draft it" });
    const card = core.dashboard().find((x) => x.id === p)!;
    assert.equal(card.title, "Home card");
    assert.deepEqual(card.running, [{ label: "Loranze AI on the story", stage: "story" }]);
    assert.equal(card.stages.length, 5);
    assert.equal(core.dashboard()[0].id, p);   // the one that changed last comes first
    send({ type: "story-ai", project: p, phase: "error", message: "stopped", stopped: true });
  });

  it("keeps light or dark for every panel, and after a restart", async () => {
    const heard: StudioEvent[] = [];
    const stop = core.followAll((ev) => heard.push(ev));
    assert.equal(core.theme(), "system");
    assert.deepEqual(await core.setTheme("dark"), { mode: "dark" });
    assert.equal(core.theme(), "dark");
    assert.deepEqual(await core.setTheme("nonsense"), { mode: "system" });
    stop();
    assert.deepEqual(heard, [{ type: "theme", mode: "dark" }, { type: "theme", mode: "system" }]);
  });

  it("marks what was running as interrupted when Loranze starts again", () => {
    const { id: p } = createProject({ title: "Crash" });
    send({ type: "story-ai", project: p, phase: "start", message: "draft it" });
    assert.equal(readState(p).running.length, 1);
    recoverProduction();   // what the core does when it starts
    const s = readState(p);
    assert.equal(s.running.length, 0);
    assert.equal(s.recent[0].status, "interrupted");
    assert.match(readFileSync(path.join(home, "projects", `${p}.loranze`, "production", "events.jsonl"), "utf8"), /was interrupted/);
  });
});

const blender = await findBlender();
describe("Blender's window during an AI turn", { skip: !blender && "no Blender installed" }, () => {
  // here, not at the file's end: a running Blender keeps the process alive, and the file's own hooks wait for that
  after(() => core.closeAll());
  it("stays on the shot being worked on, and comes back to the last view after a restart", async () => {
    const { id: p } = createProject({ title: "Hold" });
    const src = path.join(home, "src.blend");
    const r = spawnSync(blender!.bin, ["-b", "--factory-startup", "--python-expr", `import bpy; bpy.ops.wm.save_as_mainfile(filepath=${JSON.stringify(src)})`], { encoding: "utf8" });
    assert.ok(existsSync(src), r.stderr);
    const a = core.importShot(p, { from: src, id: "a" });
    const b = core.importShot(p, { from: src, id: "b" });

    await core.openView({ project: p, shot: a });
    const unhold = core.holdBlender(p, a, "Loranze AI is working on shot a.");
    assert.equal(core.heldBy(), "Loranze AI is working on shot a.");
    assert.equal(readProduction(p).blender.held, "Loranze AI is working on shot a.");
    await assert.rejects(core.openView({ project: p, shot: b }), /working on shot a\. Wait for it/);
    await assert.rejects(core.release(p, a), /working on shot a/);
    assert.throws(() => core.holdBlender(p, b, "another turn"), /working on shot a/);
    assert.deepEqual(await core.openView({ project: p }), { project: p, shot: a, overview: true });   // no shot asked for: the one being worked on; a project opens on its overview
    assert.equal(core.status(p, a).open, true);

    unhold();
    assert.equal(core.heldBy(), null);
    assert.deepEqual(await core.showOverview(false), { project: p, shot: a, overview: false });
    assert.deepEqual(await core.openView({ project: p, shot: b }), { project: p, shot: b, overview: false });   // inside the project: stays on the stage
    assert.equal(core.status(p, b).open, true);
    assert.deepEqual(core.lastView(), { project: p, shot: b, overview: false });
  });
});
