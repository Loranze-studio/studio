// SPDX-License-Identifier: GPL-3.0-or-later
// Types of video (formats/): read and checked, a new video always gets one, and the story is measured against it
// (words for the length, the pace, who speaks, the hero frames).
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";
import { formatBrief } from "@loranze/agent";

const home = mkdtempSync(path.join(tmpdir(), "loranze-types-"));
process.env.LORANZE_HOME = home;
const { createProject, listVideoTypes, readProject, readVideoType, typeNote } = await import("../src/projects.ts");
const { writeStory } = await import("../src/story.ts");
const { typeReport } = await import("../src/videotypes.ts");
after(() => rmSync(home, { recursive: true, force: true }));

const say = (n: number) => Array.from({ length: n }, (_, i) => `word${i}`).join(" ");
const shot = (id: string, seconds: number, what = "a shot") => ({ id, seconds, what, cast: [], camera: "", lines: [] });
const check = (p: string, name: string) => typeReport(p).checks.find((c) => c.name === name)!;

describe("types of video", () => {
  it("lists Explainer first, then Story short, read and checked", () => {
    const all = listVideoTypes();
    assert.deepEqual(all.map((t) => t.id).slice(0, 2), ["explainer", "story-short"]);
    const ss = readVideoType("story-short")!;
    assert.equal(ss.voice, "characters");
    assert.deepEqual(ss.heroFrames, ["OPENING", "REVEAL", "FINAL"]);
    assert.ok(ss.checks.story!.length > 0);
    assert.equal(readVideoType("../styles"), null);
    assert.equal(readVideoType("nope"), null);
  });

  it("gives a new video the type asked for, else the first; older videos have none", () => {
    assert.equal(readProject(createProject({ title: "A", videoType: "story-short" }).id).videoType, "story-short");
    assert.equal(readProject(createProject({ title: "B", videoType: "bogus" }).id).videoType, "explainer");
  });

  it("hands the AI the type's brief for each kind of turn", () => {
    assert.match(formatBrief("story-short", "story"), /This video's type: Story short/);
    assert.match(formatBrief("explainer", "blender"), /narrator is talking over this shot/);
    assert.equal(formatBrief("../x", "story"), "");
    assert.equal(formatBrief(null, "story"), "");
    assert.match(formatBrief("story-short", "cast"), /want/);
  });

  it("has an animation prompt for every type, used when a shot is animated", () => {
    const all = listVideoTypes();
    assert.deepEqual(all.map((t) => t.id), ["explainer", "story-short", "character-comedy", "documentary", "cinematic", "product", "animation"]);
    for (const t of all) {
      assert.ok(typeNote(t.id, "animate").length > 200, `${t.id} has no animate.md`);
      for (const n of ["story", "characters", "director"] as const) assert.ok(typeNote(t.id, n), `${t.id} has no ${n}.md`);
      for (const h of t.heroFrames) assert.match(typeNote(t.id, "story"), new RegExp(`"${h}:"`), `${t.id}'s story.md doesn't ask for ${h}`);
    }
    assert.match(typeNote("story-short", "animate"), /OPENING, REVEAL or FINAL/);
    assert.match(typeNote("explainer", "animate"), /picture follows the words/);
    assert.equal(typeNote("../styles/toon-shorts", "animate"), "");
    assert.equal(typeNote(null, "animate"), "");
  });

  it("measures an explainer's story: words for the length, the pace, the narrator leading", () => {
    const p = createProject({ title: "Sky", videoType: "explainer" }).id;
    writeStory(p, { brief: { seconds: 60 } });
    assert.equal(check(p, "Script length").state, "todo");
    // 60 s × 2.3–2.7 words a second = 138–162 words; 20 shots of 3 s
    writeStory(p, { storyboard: {
      cast: [{ id: "kid", name: "Kid" }], sets: [],
      scenes: [{ id: "sc1", title: "One", shots: Array.from({ length: 20 }, (_, i) => shot(`s${i + 1}`, 3)) }],
      lines: [{ id: "l1", who: "narrator", text: say(130) }, { id: "l2", who: "kid", text: say(20) }],
    } });
    assert.equal(check(p, "Script length").state, "ok");
    assert.equal(check(p, "Video length").state, "ok");
    assert.equal(check(p, "Pace").state, "ok");
    assert.equal(check(p, "Who speaks").state, "ok");
    // too many words, a 12 s shot, and the kid talking most
    writeStory(p, { storyboard: {
      cast: [{ id: "kid", name: "Kid" }], sets: [],
      scenes: [{ id: "sc1", title: "One", shots: [...Array.from({ length: 16 }, (_, i) => shot(`s${i + 1}`, 3)), shot("s17", 12)] }],
      lines: [{ id: "l1", who: "narrator", text: say(40) }, { id: "l2", who: "kid", text: say(200) }],
    } });
    assert.equal(check(p, "Script length").state, "warn");
    assert.equal(check(p, "Pace").state, "warn");
    assert.match(check(p, "Pace").say, /s17 \(12 s\)/);
    assert.equal(check(p, "Who speaks").state, "warn");
    // the checklist the reviewer will judge is listed too
    assert.ok(typeReport(p).checks.some((c) => c.stage === "animate" && c.state === "todo"));
  });

  it("asks a story short for its hero frames", () => {
    const p = createProject({ title: "Heist", videoType: "story-short" }).id;
    writeStory(p, { storyboard: { cast: [], sets: [], lines: [],
      scenes: [{ id: "sc1", title: "One", shots: [shot("s1", 4, "OPENING: the vault door"), shot("s2", 4, "Reveal: it's empty")] }] } });
    assert.equal(check(p, "Hero frames").state, "warn");
    assert.match(check(p, "Hero frames").say, /FINAL/);
    assert.doesNotMatch(check(p, "Hero frames").say, /REVEAL/);
  });
});
