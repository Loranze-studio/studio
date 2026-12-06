// SPDX-License-Identifier: GPL-3.0-or-later
// The Characters stage with a stand-in Blender (LORANZE_BLENDER_BUILD): looks checked against the template, built
// into the shared library, reused by a second video, and "everywhere or just this video" when a shared one changes.
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { StudioEvent, Use } from "../src/types.ts";

const home = mkdtempSync(path.join(tmpdir(), "loranze-cast-"));
process.env.LORANZE_HOME = home;
process.env.LORANZE_BLENDER_MODE = "hidden";
// the stand-in Blender: writes the files a build makes, and says what it built
const fake = path.join(home, "blender.cjs");
writeFileSync(fake, `#!/usr/bin/env node
const fs = require("node:fs"), path = require("node:path");
const dir = process.argv[process.argv.indexOf("--") + 1];
if (fs.existsSync(path.join(dir, "assemble.json"))) {   // a shot
  const spec = JSON.parse(fs.readFileSync(path.join(dir, "assemble.json"), "utf8"));
  fs.writeFileSync(path.join(dir, "shot.blend"), JSON.stringify(spec));
  console.log("LORANZE_BUILT {}"); process.exit(0);
}
const item = JSON.parse(fs.readFileSync(path.join(dir, "item.json"), "utf8"));
if (item.look && item.look.hair.colour === "#000001") { console.error("Error: the template broke"); process.exit(1); }
fs.writeFileSync(path.join(dir, "item.blend"), "blend v" + item.version);
fs.writeFileSync(path.join(dir, "thumb.png"), "png");
console.log("LORANZE_BUILT " + JSON.stringify({ collection: item.name, parts: 40 }));
`);
chmodSync(fake, 0o755);
process.env.LORANZE_BLENDER_BUILD = fake;

const core = await import("../src/index.ts");
const { cleanLook, createProject, followAll, itemDir, readCast, readProject, setLook, resolvePending, stageStatus, useFromLibrary, vocabulary, writeStory } = core;
after(() => rmSync(home, { recursive: true, force: true }));
type LookResult = ReturnType<typeof setLook>;
type CastEvent = Extract<StudioEvent, { type: "cast" }>;
/** The look was written and is building (not a question). */
const started = (r: LookResult) => { assert.ok("started" in r, "expected the look to start building"); return r; };
/** The look waits for "everywhere or just this video?": the other videos' titles. */
const asked = (r: LookResult) => { assert.ok("ask" in r, "expected a question"); return r.ask; };

const STORY = { storyboard: {
  sets: [{ id: "trench", name: "The trench", about: "Muddy, sandbags" }],
  cast: [{ id: "alfie", name: "Alfie", about: "British private, jumpy" }, { id: "karl", name: "Karl", about: "German soldier" }],
  scenes: [{ id: "eve", title: "Eve", set: "trench", shots: [{ id: "s1", what: "Alfie waves at Karl", cast: ["alfie", "karl"], lines: [] }] }], lines: [] } };
const built = (p: string, as: string) => new Promise<CastEvent>((res) => {
  const stop = followAll((ev) => { if (ev.type === "cast" && ev.project === p && ev.as === as && (ev.phase === "built" || ev.phase === "error")) { stop(); res(ev); } });
});

describe("a look", () => {
  it("is found in the AI's answer, whichever block it used", () => {
    const look = { hair: { style: "side" } };
    assert.deepEqual(core.parseCastBlock("x\n```loranze-cast\n" + JSON.stringify({ characters: [{ id: "a", look }] }) + "\n```"), { characters: [{ id: "a", look }] });
    assert.deepEqual(core.parseCastBlock("x\n```loranze-story\n" + JSON.stringify({ cast: [{ id: "a", look }] }) + "\n```"), { characters: [{ id: "a", look }] });
    assert.equal(core.parseCastBlock("```loranze-story\n" + JSON.stringify({ cast: [{ id: "a", about: "no look" }] }) + "\n```"), null);
  });
  it("keeps only what the template can build", () => {
    const v = vocabulary("toon-shorts");
    const l: any = cleanLook({ build: "huge", height: 3, hair: { style: "spiky", colour: "D9532B" }, shirt: "#123456",
      extras: ["glasses", "jetpack", "glasses"], face: { eyes: "lasers", mouth: "grin" }, pose: "wave" }, v, "pip");
    assert.equal(l.build, "regular");
    assert.equal(l.height, 1.2);
    assert.deepEqual(l.hair, { style: "spiky", colour: "#d9532b" });
    assert.equal(l.shirt.colour, "#123456");
    assert.deepEqual(l.extras, ["glasses"]);
    assert.deepEqual(l.face, { eyes: "dots", brows: "flat", mouth: "grin" });
    assert.equal(l.pose, "wave");
  });
  it("checks a look against any style's declared fields, knowing nothing of what they mean", () => {
    // a made-up style: a furry puppet with ears and a scarf
    const v = { style: "puppets", palette: ["#112233"], aliases: { "fur": "fur.colour", "colours.scarf": "scarf" },
      fields: [
        { path: "ears", kind: "one", list: ["floppy", "pointy"], default: "pointy", group: "Head" },
        { path: "fur.colour", kind: "colour", default: "palette", group: "Body" },
        { path: "scarf", kind: "colour", optional: true, group: "Body" },
        { path: "size", kind: "range", min: 0.5, max: 2, default: 1, group: "Body" },
        { path: "mood", kind: "one", list: "moods", default: "calm", group: "Face" },
      ], moods: ["calm", "grumpy"] } as never;
    assert.deepEqual(cleanLook({ ears: "floppy", fur: "#AABBCC", colours: { scarf: "#ff0000" }, size: 9, mood: "grumpy", wings: true }, v),
      { ears: "floppy", fur: { colour: "#aabbcc" }, scarf: "#ff0000", size: 2, mood: "grumpy" });
    assert.deepEqual(cleanLook({}, v, "x"), { ears: "pointy", fur: { colour: "#112233" }, size: 1, mood: "calm" });
  });
  it("checks a list field item by item against its own fields, keeping at most its max", () => {
    const v = { style: "puppets", fields: [
      { path: "badges", kind: "list", max: 2, group: "Body", fields: [
        { path: "shape", kind: "one", list: ["star", "dot"], default: "dot", group: "" },
        { path: "colour", kind: "colour", default: "#ffffff", group: "" },
        { path: "size", kind: "range", min: 0.5, max: 2, default: 1, group: "" },
      ] },
    ] } as never;
    assert.deepEqual(cleanLook({ badges: [{ shape: "star", colour: "#FF0000", size: 9, glitter: true }, "nonsense", { shape: "cube" }, { shape: "star" }] }, v),
      { badges: [{ shape: "star", colour: "#ff0000", size: 2 }, { shape: "dot", colour: "#ffffff", size: 1 }] });
    assert.deepEqual(cleanLook({}, v), { badges: [] });
  });
  it("reads colours written as one map, and the style shows the AI a whole look", () => {
    const v = vocabulary("toon-shorts");
    const l: any = cleanLook({ hair: "curly", sleeves: "long", details: ["pocket"], lower: "trousers", extras: ["cap"],
      colors: { hair: "#6B3E1F", top: "#2F6FD6", lower: "#2a2a2a", cap: "#D62B2B" } }, v, "tess");
    assert.deepEqual([l.hair.style, l.hair.colour, l.shirt.colour, l.shirt.sleeves, l.lower.kind, l.lower.colour, l.extra_colour],
      ["curly", "#6b3e1f", "#2f6fd6", "long", "trousers", "#2a2a2a", "#d62b2b"]);
    assert.deepEqual(l.shirt.details, ["pocket"]);
    const ex: any = cleanLook(v.example, v, "x");
    assert.equal(ex.shirt.colour, "#2f6fd6");   // the example is a look the template builds as it is
  });
});

describe("the cast", () => {
  let a = "", b = "";
  before(() => {
    a = createProject({ title: "Truce" }).id;
    writeStory(a, STORY);
    b = createProject({ title: "Truce part 2" }).id;
    writeStory(b, STORY);
  });

  it("lists the story's characters, none made yet", () => {
    const c = readCast(a);
    assert.deepEqual(c.cast.map((x) => [x.id, x.shots, x.use]), [["alfie", ["s1"], null], ["karl", ["s1"], null]]);
    assert.deepEqual(stageStatus(a).find((s) => s.stage === "characters")!.needs, ["alfie", "karl"]);
  });

  it("builds a look into the shared library and records that the video uses it", async () => {
    const done = built(a, "alfie");
    const r = started(setLook(a, "alfie", { hair: { style: "side", colour: "#5a3a1e" }, shirt: { colour: "#6b7a3a" } }));
    assert.equal(r.started, true);
    assert.equal((await done).phase, "built");
    assert.ok(existsSync(path.join(itemDir("character", "alfie"), "item.blend")));
    const alfie = readCast(a).cast[0];
    assert.deepEqual(alfie.use, { kind: "character", as: "alfie", id: "alfie", from: "library", version: 1 });
    assert.equal((alfie.item!.look as any).hair.style, "side");
    assert.equal(alfie.item!.thumb, true);
    assert.deepEqual(readProject(a).uses.map((u) => u.as), ["alfie"]);
  });

  it("lets another video use the same character from the library", async () => {
    assert.deepEqual(readCast(b).library.map((i) => i.id), ["alfie"]);
    useFromLibrary(b, "alfie", "alfie");
    assert.equal(readCast(b).cast[0].use!.id, "alfie");
    assert.deepEqual(readCast(b).library, []);
  });

  it("asks before changing a character another video uses: everywhere…", async () => {
    assert.deepEqual(asked(setLook(a, "alfie", { hair: { style: "spiky" } })), ["Truce part 2"]);
    assert.equal((readCast(a).cast[0].pending as any).hair.style, "spiky");
    const done = built(a, "alfie");
    resolvePending(a, "alfie", "everywhere");
    await done;
    assert.equal(readCast(a).cast[0].item!.version, 2);
    const inB = readCast(b).cast[0];
    assert.equal((inB.item!.look as any).hair.style, "spiky");   // the other video sees the change…
    assert.equal(inB.newer, true);                    // …and is told it changed
  });

  it("…or just this video: a copy in the project, the library left alone", async () => {
    const done = built(b, "alfie");
    assert.ok(asked(setLook(b, "alfie", { hair: { style: "bald" } })));
    resolvePending(b, "alfie", "here");
    await done;
    const inB = readCast(b).cast[0];
    assert.equal(inB.use!.from, "project");
    assert.equal((inB.item!.look as any).hair.style, "bald");
    assert.ok(existsSync(path.join(itemDir("character", "alfie", b), "item.blend")));
    assert.equal((readCast(a).cast[0].item!.look as any).hair.style, "spiky");
    // no one else uses the library's Alfie now: changing it there doesn't ask
    assert.equal(started(setLook(a, "alfie", { hair: { style: "bowl" } })).started, true);
    await built(a, "alfie");
  });

  it("gives a new character its own library id when the name is taken", async () => {
    const c = createProject({ title: "Other" }).id;
    writeStory(c, STORY);
    const done = built(c, "alfie");
    assert.equal(started(setLook(c, "alfie", {})).id, "alfie-2");
    await done;
  });

  it("tells the studio when a build fails, and the stage still needs the character", async () => {
    const done = built(a, "karl");
    setLook(a, "karl", { hair: { colour: "#000001" } });
    const ev = await done;
    assert.equal(ev.phase, "error");
    assert.match(ev.message ?? "", /the template broke/);
    assert.equal(readCast(a).cast[1].item!.built, false);
    assert.deepEqual(stageStatus(a).find((s) => s.stage === "characters")!.needs, ["karl"]);
  });
});

describe("the sets", () => {
  it("lists the story's places, where they're used, and that none is built yet", () => {
    const p = createProject({ title: "Sets" }).id;
    writeStory(p, STORY);
    const s = core.readSets(p);
    assert.deepEqual(s.sets.map((x) => [x.id, x.name, x.scenes.map((c) => c.id), x.shots, x.use]), [["trench", "The trench", ["eve"], ["s1"], null]]);
    assert.equal(s.selected, "trench");
    assert.deepEqual(stageStatus(p).find((x) => x.stage === "world")!.needs, ["trench"]);
    assert.throws(() => core.slotDir(p, "set--trench"), /isn't started/);
    assert.match(core.slotDir(p, "s1"), /shots\/s1$/);
  });
});

describe("the shots", () => {
  it("are assembled from their cards once their set and characters are built, with the voice's timing", async () => {
    const p = createProject({ title: "Shots" }).id;
    writeStory(p, STORY);
    let s = core.readAnimate(p).shots[0];
    assert.deepEqual([s.id, s.made, s.set, s.cast.map((c) => c.id)], ["s1", false, "trench", ["alfie", "karl"]]);
    assert.deepEqual(s.missing, ["the set The trench (World)", "Alfie (Characters)", "Karl (Characters)"]);
    await assert.rejects(() => core.makeShot(p, "s1"), /needs the set/);
    // build both characters and the set (a set counts once Loranze AI has built it: it has a picture)
    for (const c of ["alfie", "karl"]) { const d = built(p, c); setLook(p, c, {}); await d; }
    const use: Use = { kind: "set", as: "trench", id: core.freeId("set", "trench"), from: "library" };
    core.writeItem("set", use.id, { name: "The trench" });
    core.setUse(p, use);
    writeFileSync(path.join(itemDir("set", use.id), "item.blend"), "set");
    writeFileSync(path.join(itemDir("set", use.id), "thumb.png"), "png");
    assert.deepEqual(core.readAnimate(p).shots[0].missing, []);
    await core.makeShot(p, "s1");
    s = core.readAnimate(p).shots[0];
    assert.equal(s.made, true);
    const spec = JSON.parse(readFileSync(path.join(core.shotPath(p, "s1"), "shot.blend"), "utf8"));
    assert.equal(spec.frames, 72);   // 3 s at 24 fps
    assert.match(spec.set.file, /library\/sets\/trench(-\d)?\/item\.blend$/);
    assert.deepEqual(spec.cast.map((c: { name: string }) => c.name), ["Alfie", "Karl"]);
    assert.deepEqual(stageStatus(p).find((x) => x.stage === "animate")!.needs, []);
    assert.deepEqual(await core.makeShot(p, "s1"), { made: true, kept: true });   // made: left alone
  });
});
