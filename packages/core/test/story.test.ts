// SPDX-License-Identifier: GPL-3.0-or-later
// The Story stage without Blender or a real Claude: checking what the AI sends, writing and undoing the board,
// the stage ticks, and a whole story turn with a stand-in `claude` (LORANZE_CC_BIN).
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import type { StudioEvent } from "../src/types.ts";

const home = mkdtempSync(path.join(tmpdir(), "loranze-story-"));
process.env.LORANZE_HOME = home;
const core = await import("../src/index.ts");
const { writeStage } = await import("../src/projects.ts");
const { chooseHook, hookVersions, readStoryChat } = await import("../src/story.ts");
const { chooseTopic, cleanStory, createProject, useTopic, followAll, parseStoryBlock, projectPath, readProject, readStory, setStage, stageStatus,
  storyAiStart, storyUndo, withoutBlock, writeStory } = core;
after(() => rmSync(home, { recursive: true, force: true }));

const BOARD = {
  brief: { topic: "Why bridges sway", audience: "teens", catch: "A stiff bridge would snap.", seconds: "45" },
  hooks: ["A bridge bending like rubber.", "Pip on a wobbly bridge.", "A bridge that dances."],
  hook: "A bridge bending like rubber.",
  storyboard: {
    scenes: [{ id: "S1", title: "The bridge", set: "Rope Bridge", shots: [
      { id: "s1-01", seconds: 3, what: "Pip clings on.", cast: ["Pip", "pip"], camera: "low wide", lines: ["n1", "nope"] },
      { id: "s1-01", seconds: "x", what: "Again.", cast: [], camera: "", lines: [] }] }],
    lines: [{ id: "n1", who: "narrator", text: "This bridge is supposed to move." }, { id: "n2", text: "" }],
  },
};

describe("checking a story update", () => {
  it("makes ids slugs, numbers numbers, and drops what doesn't fit", () => {
    const c = cleanStory(BOARD);
    assert.equal(c.brief!.seconds, 45);
    const [sc] = c.storyboard!.scenes;
    assert.equal(sc.id, "s1");
    assert.equal(sc.set, "rope-bridge");
    assert.deepEqual(sc.shots[0].cast, ["pip"]);
    assert.deepEqual(sc.shots[0].lines, ["n1"]);          // unknown line dropped
    assert.equal(sc.shots[1].id, "s1-01-b");              // duplicate id made unique
    assert.equal(sc.shots[1].seconds, 3);                 // not a number: the default
    assert.equal(c.storyboard!.lines.length, 1);           // empty line dropped
  });
  it("understands the AI's other words for the board's fields, instead of dropping them", () => {
    // what a real draft sent: `action` for what, `place` for the set, lines that name their shot, no shot cast
    const c = cleanStory({ storyboard: {
      characters: [{ id: "alfie", name: "Alfie", description: "British private, jumpy" }, { id: "karl", name: "Karl" }],
      scenes: [{ id: "eve", title: "Christmas Eve", place: "No man's land at night", shots: [
        { id: "s1", seconds: 4, camera: "wide, slow push-in", action: "Alfie peeks over the sandbags at Karl" },
        { id: "s2", size: "close-up", move: "creep", description: "A candle-lit tree" }] }],
      lines: [{ id: "l1", scene: "eve", shot: "s1", text: "Two men." }, { id: "l2", shot: "s2", text: "A tree." }] } });
    const sb = c.storyboard!;
    assert.deepEqual(sb.cast, [{ id: "alfie", name: "Alfie", about: "British private, jumpy" }, { id: "karl", name: "Karl", about: "" }]);
    assert.deepEqual(sb.sets, [{ id: "eve", name: "Christmas Eve", about: "No man's land at night" }]);
    const [s1, s2] = sb.scenes[0].shots;
    assert.equal(sb.scenes[0].set, "eve");
    assert.equal(s1.what, "Alfie peeks over the sandbags at Karl");
    assert.deepEqual(s1.cast, ["alfie", "karl"]);   // found from the names
    assert.deepEqual(s1.lines, ["l1"]);
    assert.equal(s2.what, "A candle-lit tree");
    assert.equal(s2.camera, "close-up, creep");
    assert.deepEqual(s2.lines, ["l2"]);
  });
  it("refuses what isn't a story", () => {
    assert.throws(() => cleanStory([]));
    assert.throws(() => cleanStory({ storyboard: { scenes: "no" } }));
    assert.throws(() => cleanStory({ hooks: "one" }));
  });
  it("finds the block in an answer, and hides it from the screen", () => {
    const answer = 'Here are three hooks.\n```loranze-story\n{"hooks": ["a", "b", "c"]}\n```';
    assert.deepEqual(parseStoryBlock(answer), { hooks: ["a", "b", "c"] });
    assert.equal(withoutBlock(answer), "Here are three hooks.");
    assert.equal(withoutBlock("Writing…\n```loranze-story\n{\"hoo"), "Writing…");   // still being written
    assert.equal(parseStoryBlock("Just a question?"), null);
  });
});

describe("the board on disk", () => {
  it("writes, keeps the readable copies, and undoes", () => {
    const p = createProject({ title: "Bridges" }).id;
    assert.equal(readProject(p).stage, "story");
    assert.equal(readProject(p).format, 2);
    writeStory(p, { brief: { topic: "Bridges" } });
    writeStory(p, BOARD);
    const s = readStory(p);
    assert.equal(s.brief.topic, "Why bridges sway");
    assert.equal(s.storyboard.scenes[0].shots.length, 2);
    assert.match(readFileSync(path.join(projectPath(p), "story", "script.md"), "utf8"), /supposed to move/);
    assert.match(readFileSync(path.join(projectPath(p), "story", "brief.md"), "utf8"), /bending like rubber/);
    writeStory(p, { brief: { audience: "kids" } });        // merged, the rest kept
    assert.equal(readStory(p).brief.topic, "Why bridges sway");
    assert.equal(storyUndo(p).brief.audience, "teens");
    assert.equal(storyUndo(p).brief.topic, "Bridges");
    assert.equal(storyUndo(p).brief.topic, "");
    assert.equal(readStory(p).undo, 0);
  });
});

describe("the stages", () => {
  it("say what each still needs", async () => {
    const p = createProject({ title: "Stages" }).id;
    let st = Object.fromEntries(stageStatus(p).map((s) => [s.stage, s]));
    assert.equal(st.story.done, false);
    assert.deepEqual(st.story.needs, ["a topic", "a hook", "a script", "shots"]);
    assert.equal(st.characters.done, false);
    writeStory(p, BOARD);
    st = Object.fromEntries(stageStatus(p).map((s) => [s.stage, s]));
    assert.equal(st.story.done, true);
    assert.deepEqual(st.characters.needs, ["pip"]);
    assert.deepEqual(st.world.needs, ["rope-bridge"]);
    mkdirSync(path.join(projectPath(p), "cast", "pip"), { recursive: true });
    writeFileSync(path.join(projectPath(p), "cast", "pip", "character.json"), "{}");
    assert.equal(stageStatus(p).find((s) => s.stage === "characters")!.done, true);
    const r = await setStage(p, "characters");
    assert.equal(r.stage, "characters");
    assert.equal(readProject(p).stage, "characters");
    await assert.rejects(() => setStage(p, "nope"));
  });
  it("treats a format 1 project with shots as being animated", () => {
    const dir = path.join(home, "projects", "old.loranze");
    mkdirSync(path.join(dir, "shots", "shot-01"), { recursive: true });
    writeFileSync(path.join(dir, "loranze.json"), JSON.stringify({ format: 1, id: "p_old", title: "Old", style: "toon-shorts" }));
    writeFileSync(path.join(dir, "shots", "shot-01", "shot.blend"), "");
    const p = readProject("old");
    assert.equal(p.stage, "animate");
    assert.deepEqual(p.uses, []);
    assert.equal(stageStatus("old").find((s) => s.stage === "animate")!.done, true);
  });
});

describe("the wizard", () => {
  it("starts on the topic step, scores topics, keeps stars, and moves on when one is chosen", () => {
    const p = createProject({ title: "" }).id;
    assert.equal(readProject(p).title, "Untitled video");
    assert.equal(readStory(p).brief.step, "topic");
    writeStory(p, { topics: [
      { id: "Bank Tunnel", title: "The bank tunnel", angle: "He got stuck.", scores: { hook: 9, style: "4", demand: null }, sources: ["https://a.example/x", "javascript:alert(1)"] },
      { title: "Bridges that dance", angle: "They're meant to." },
    ] });
    let t = readStory(p).brief.topics;
    assert.deepEqual(t.map((x) => x.id), ["bank-tunnel", "bridges-that-dance"]);
    assert.deepEqual(t[0].scores, { hook: 5, style: 4, demand: 3 });     // clamped, defaulted
    assert.deepEqual(t[0].sources, ["https://a.example/x"]);             // only web addresses
    writeStory(p, { star: { id: "bank-tunnel", on: true } });
    writeStory(p, { topics: [{ id: "bank-tunnel", title: "The bank tunnel, again" }, { title: "Something new" }] });
    t = readStory(p).brief.topics;
    assert.equal(t[0].starred, true);                                    // a new list keeps the star
    assert.equal(t[1].starred, false);
    chooseTopic(p, "bank-tunnel");
    const s = readStory(p);
    assert.equal(s.brief.step, "story");
    assert.equal(s.brief.topic, "The bank tunnel, again");
    assert.equal(readProject(p).title, "The bank tunnel, again");
    assert.throws(() => chooseTopic(p, "nope"));
    assert.throws(() => cleanStory({ step: "later" }));
  });
  it("treats an older story with a topic as past the topic step", () => {
    const p = createProject({ title: "Older" }).id;
    writeFileSync(path.join(projectPath(p), "story", "brief.json"), JSON.stringify({ topic: "Pots" }));
    assert.equal(readStory(p).brief.step, "story");
  });
});

describe("AI turns", () => {
  const fake = (answer: string) => {
    const bin = path.join(home, "fake-claude.mjs");
    writeFileSync(bin, `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
let input = ""; process.stdin.on("data", (d) => (input += d)); process.stdin.on("end", () => {
  writeFileSync(${JSON.stringify(path.join(home, "args.json"))}, JSON.stringify({ args: process.argv.slice(2), input }));
  const text = ${JSON.stringify(answer)};
  console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "WebSearch", input: { query: "heist shorts" } }] } }));
  console.log(JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text }] } }));
  console.log(JSON.stringify({ type: "result", result: text, total_cost_usd: 0 }));
});`);
    chmodSync(bin, 0o755);
    process.env.LORANZE_CC_BIN = bin;
  };
  const turn = async (p: string, message: string) => {
    const steps: unknown[] = [];
    const done = new Promise<Extract<StudioEvent, { type: "story-ai" }>>((res) => {
      const stop = followAll((ev) => {
        if (ev.type !== "story-ai" || ev.project !== p) return;
        if (ev.phase === "step") steps.push(ev.say);
        if (ev.phase === "done" || ev.phase === "error") { stop(); res(ev); }
      });
    });
    await storyAiStart(p, { message });
    const ev = await done;
    const { args, input }: { args: string[]; input: string } = JSON.parse(readFileSync(path.join(home, "args.json"), "utf8"));
    return { ev, steps, args, input };
  };
  const sys = (args: string[]) => args[args.indexOf("--append-system-prompt") + 1];

  it("each hook keeps its own opening: a new hook is reworked, going back brings the old one back without the AI", async () => {
    const shot = (what: string) => ({ storyboard: { scenes: [{ id: "s1", shots: [{ id: "s1-01", seconds: 3, what, lines: ["n1"] }] }], lines: [{ id: "n1", who: "narrator", text: what }] } });
    const p = createProject({ title: "Hooks" }).id;
    writeStory(p, { brief: { topic: "Hooks" }, step: "story", hooks: ["A", "B"], hook: "A", ...shot("Opening for A") });
    const done = new Promise<void>((res) => { const stop = followAll((ev) => { if (ev.type === "story-ai" && ev.project === p && (ev.phase === "done" || ev.phase === "error")) { stop(); res(); } }); });
    fake("Reworked.\n```loranze-story\n" + JSON.stringify(shot("Opening for B")) + "\n```");
    const b = await chooseHook(p, { hook: "B" });
    assert.deepEqual([b.restored, b.reworking], [false, true]);
    await done;
    assert.equal(readStory(p).storyboard.scenes[0]!.shots[0]!.what, "Opening for B");
    const back = await chooseHook(p, { hook: "A" });
    assert.deepEqual([back.restored, back.reworking], [true, false]);
    assert.equal(readStory(p).brief.hook, "A");
    assert.equal(readStory(p).storyboard.scenes[0]!.shots[0]!.what, "Opening for A");
    const again = await chooseHook(p, { hook: "B" });   // and B's own version is kept too
    assert.equal(again.restored, true);
    assert.equal(readStory(p).storyboard.scenes[0]!.shots[0]!.what, "Opening for B");
  });

  it("editing the active hook changes that same version; new hooks from the AI keep the ones that have versions", async () => {
    const shot = (what: string) => ({ storyboard: { scenes: [{ id: "s1", shots: [{ id: "s1-01", seconds: 3, what, lines: [] }] }], lines: [] } });
    const p = createProject({ title: "Edit hooks" }).id;
    writeStory(p, { brief: { topic: "x" }, step: "story", hooks: ["A", "B"], hook: "A", ...shot("Opening for A") });
    const done = new Promise<void>((res) => { const stop = followAll((ev) => { if (ev.type === "story-ai" && ev.project === p && (ev.phase === "done" || ev.phase === "error")) { stop(); res(); } }); });
    fake("Reworked.\n```loranze-story\n" + JSON.stringify(shot("Opening for A2")) + "\n```");
    const r = await chooseHook(p, { hook: "A2", from: "A" });
    assert.equal(r.reworking, true);
    await done;
    assert.deepEqual(readStory(p).brief.hooks, ["A2", "B"]);
    assert.deepEqual(hookVersions(p).map((v) => [v.hook, v.active, v.version]), [["A2", true, true], ["B", false, false]]);
    assert.equal(hookVersions(p)[0]!.first!.what, "Opening for A2");
    // three new hooks from the AI: A2 (it has a version) stays, B (no version) makes way
    writeStory(p, { hooks: ["C", "D", "E"] }, { by: "ai" });
    assert.deepEqual(readStory(p).brief.hooks, ["A2", "C", "D", "E"]);
    // the conversation remembers which hook it was under
    assert.equal(readStoryChat(p).at(-1)!.hook, "A2");
  });

  it("on the topic step: web search only, and topic cards on the board", async () => {
    const block = "```loranze-story\n" + JSON.stringify({ topics: [{ title: "The bank tunnel", angle: "He got stuck.", scores: { hook: 5, style: 4, demand: 4 } }] }) + "\n```";
    fake(`I found a good one.\n${block}`);
    const p = createProject({ title: "" }).id;
    const { ev, steps, args, input } = await turn(p, "history heists");
    assert.equal(ev.phase, "done");
    assert.equal(ev.updated, true);
    assert.equal(ev.text, "I found a good one.");
    assert.deepEqual(steps, ["Searching the web: heist shorts"]);
    assert.equal(args[args.indexOf("--tools") + 1], "WebSearch,WebFetch");
    assert.deepEqual(args.slice(args.indexOf("--allowedTools") + 1, args.indexOf("--allowedTools") + 3), ["WebSearch", "WebFetch"]);
    assert.deepEqual(JSON.parse(args[args.indexOf("--mcp-config") + 1]), { mcpServers: {} });
    assert.match(sys(args), /FIRST STEP/);
    assert.match(sys(args), /hook lands in the first 2 seconds/);   // the style's story notes
    assert.match(input, /history heists/);
    assert.equal(readStory(p).brief.topics[0].title, "The bank tunnel");
  });

  it("on the story step: only web search (for the facts), and the story on the board", async () => {
    const block = "```loranze-story\n" + JSON.stringify({ hooks: ["One", "Two", "Three"] }) + "\n```";
    fake(`Here are three hooks.\n${block}`);
    const p = createProject({ title: "Tunnels" }).id;
    writeStory(p, { topics: [{ id: "t", title: "Tunnels" }] });
    chooseTopic(p, "t");
    const { ev, args } = await turn(p, "go on");
    assert.equal(ev.phase, "done");
    assert.equal(ev.updated, true);
    assert.deepEqual(readStory(p).brief.hooks, ["One", "Two", "Three"]);
    assert.equal(args[args.indexOf("--tools") + 1], "WebSearch,WebFetch");
    assert.ok(!args.some((a: string) => a.includes("blender")));
    assert.match(sys(args), /STORY stage/);
    assert.ok(existsSync(path.join(projectPath(p), "agent", "session")));
  });

  it("drafts the whole story as soon as a topic is picked", async () => {
    const sb = { scenes: [{ id: "s1", set: "vault", shots: [{ id: "s1-01", seconds: 3, what: "Digging.", cast: ["max"], lines: ["n1"] }] }],
      lines: [{ id: "n1", who: "narrator", text: "He dug for months." }] };
    fake("Here's a first draft.\n```loranze-story\n" + JSON.stringify({ hooks: ["A", "B", "C"], hook: "A", storyboard: sb }) + "\n```");
    const p = createProject({ title: "" }).id;
    writeStory(p, { topics: [{ id: "t", title: "The bank tunnel", angle: "He got stuck." }], brief: { notes: "funny, no gore" } });
    const done = new Promise<Extract<StudioEvent, { type: "story-ai" }>>((res) => {
      const stop = followAll((ev) => { if (ev.type === "story-ai" && ev.project === p && (ev.phase === "done" || ev.phase === "error")) { stop(); res(ev); } });
    });
    await useTopic(p, "t");
    const ev = await done;
    assert.equal(ev.phase, "done");
    assert.equal(ev.updated, true);
    const s = readStory(p);
    assert.equal(s.brief.step, "story");
    assert.equal(s.brief.hook, "A");
    assert.equal(s.storyboard.lines[0].text, "He dug for months.");
    assert.equal(stageStatus(p).find((x) => x.stage === "story")!.done, true);
    const { input } = JSON.parse(readFileSync(path.join(home, "args.json"), "utf8"));
    assert.match(input, /Draft the whole story now/);
    assert.match(input, /funny, no gore/);
    assert.doesNotMatch(input, /"topics"/);   // the other ideas aren't sent once past the topic step
  });
});

describe("step by step", () => {
  it("a stage opens only once every stage before it is done, and going back is always fine", async () => {
    const p = createProject({ title: "Step by step", style: "cartoon-3d", frame: "9:16" }).id;
    const st = stageStatus(p);
    assert.deepEqual(st.map((s) => s.open), [true, false, false, false, false]);
    assert.equal(st.find((s) => s.stage === "studio")!.waitsFor, "story");
    await assert.rejects(setStage(p, "studio"), /Finish the Story first/);
    await assert.rejects(setStage(p, "characters"), /still needs a topic/);
    assert.equal((await setStage(p, "story")).stage, "story");
  });
  it("a project left on a stage that isn't open goes back to the first one to finish", () => {
    const p = createProject({ title: "Left on studio" }).id;
    writeStage(p, "studio");
    stageStatus(p);
    assert.equal(readProject(p).stage, "story");
  });
});
