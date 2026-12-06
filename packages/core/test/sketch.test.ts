// SPDX-License-Identifier: GPL-3.0-or-later
// Director mode: a shot's sketch and sound kept through the story's checks, and nothing unsafe let into a sketch.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const home = mkdtempSync(path.join(tmpdir(), "loranze-sketch-"));
process.env.LORANZE_HOME = home;
const { cleanSketch, cleanStory, sketchWords, writeStory } = await import("../src/story.ts");
const { createProject } = await import("../src/projects.ts");
const { readAnimate, shotSound } = await import("../src/animate.ts");
const { projectPath, writeJson } = await import("../src/projects.ts");
const { mkdirSync, writeFileSync } = await import("node:fs");
after(() => rmSync(home, { recursive: true, force: true }));

describe("shot sketches", () => {
  it("keeps known shapes, clamps numbers, drops the rest", () => {
    const k = cleanSketch([
      { t: "figure", x: 50, y: 80, h: 400, label: "Pip", pose: "run", face: "left" },
      { t: "head", x: 50, y: 50, r: 20, mood: "giggly" },
      { t: "box", x: 0, y: 0, w: 10, h: 10, fill: "url(javascript:x)" },
      { t: "path", d: "M0 0 L100 100" },
      { t: "path", d: "M0 0 <script>" },
      { t: "image", href: "https://x.example/a.png" },
      { t: "text", x: 50, y: 10, text: "x".repeat(99) },
    ])!;
    assert.deepEqual(k.map((s) => s.t), ["figure", "head", "box", "path", "text"]);
    assert.equal((k[0] as { h: number }).h, 100);
    assert.equal((k[1] as { mood?: string }).mood, undefined);
    assert.equal((k[2] as { fill?: string }).fill, undefined);
    assert.equal((k[4] as { text: string }).text.length, 40);
  });
  it("nothing usable: no sketch", () => {
    assert.equal(cleanSketch("a drawing"), undefined);
    assert.equal(cleanSketch([{ t: "figure" }]), undefined);
  });
  it("at most 16 shapes", () => {
    assert.equal(cleanSketch(Array.from({ length: 30 }, () => ({ t: "sun", x: 5, y: 5 })))!.length, 16);
  });
  it("a shot keeps its sketch and its sound through the story's checks", () => {
    const u = cleanStory({ storyboard: { scenes: [{ id: "s1", shots: [{ id: "s1-01", seconds: 3, what: "Pip runs", sound: "wind; drum starts",
      sketch: [{ t: "ground", y: 80 }, { t: "figure", x: 40, y: 80, h: 50 }] }] }], lines: [] } });
    const sh = u.storyboard!.scenes[0]!.shots[0]!;
    assert.equal(sh.sound, "wind; drum starts");
    assert.equal(sh.sketch!.length, 2);
  });
});

describe("the storyboard, for the builders", () => {
  it("says a sketch in plain words: who's where, how big, facing, moods, movement, words on screen", () => {
    const w = sketchWords([
      { t: "ground", y: 80 }, { t: "figure", x: 20, y: 80, h: 18, label: "pip", pose: "run", face: "right" },
      { t: "head", x: 75, y: 40, r: 20, label: "Mo", mood: "scared" }, { t: "arrow", x1: 20, y1: 90, x2: 80, y2: 90 },
      { t: "text", x: 50, y: 10, text: "1/1000 mm" },
    ], { pip: "Pip" });
    assert.match(w, /horizon low/);
    assert.match(w, /Pip running at the bottom left, facing right, about 18% of the frame's height \(small: a wide view\)/);
    assert.match(w, /close-up of Mo at the middle right, scared/);
    assert.match(w, /movement right/);
    assert.match(w, /words on screen: “1\/1000 mm”/);
    assert.equal(sketchWords(undefined), "");
  });
  it("every shot card for Animate carries its storyboard and its sound", () => {
    const p = createProject({ title: "Builders" }).id;
    writeStory(p, { storyboard: { cast: [{ id: "pip", name: "Pip", about: "a kid" }], scenes: [{ id: "s1", shots: [{ id: "s1-01", seconds: 3, what: "Pip runs", cast: ["pip"],
      sound: "wind", sketch: [{ t: "figure", x: 50, y: 80, h: 40, label: "pip", pose: "run" }] }] }], lines: [] } });
    const sh = readAnimate(p).shots[0]!;
    assert.match(sh.storyboard, /Pip running at the bottom centre/);
    assert.equal(sh.sound, "wind");
  });
  it("the words win: a shot changed by hand has an outdated sketch until the AI draws it again", () => {
    const p = createProject({ title: "Words win" }).id;
    const board = (what: string, stale?: boolean) => ({ storyboard: { scenes: [{ id: "s1", shots: [{ id: "s1-01", seconds: 3, what, cast: [],
      sketch: [{ t: "figure", x: 50, y: 80, h: 40, label: "pip" }], ...(stale ? { sketchStale: true } : {}) }] }], lines: [] } });
    writeStory(p, board("Pip runs"), { by: "ai" });
    assert.equal(readAnimate(p).shots[0]!.storyboard.length > 0, true);
    writeStory(p, board("Pip sits on a bench"));   // by hand
    assert.equal(readAnimate(p).shots[0]!.storyboard, "");
    writeStory(p, board("Pip sits on a bench", true));   // another hand change keeps it outdated
    assert.equal(readAnimate(p).shots[0]!.storyboard, "");
    writeStory(p, board("Pip sits on a bench"), { by: "ai" });   // redrawn
    assert.match(readAnimate(p).shots[0]!.storyboard, /standing at the bottom centre/);
  });
  it("a shot plays with its sound as it is now: the recorded lines, and the music from where the shot starts", () => {
    const p = createProject({ title: "Sound" }).id;
    writeStory(p, { storyboard: { cast: [], scenes: [{ id: "s1", shots: [
      { id: "a", seconds: 3, what: "one", cast: [], lines: ["l1"] },
      { id: "b", seconds: 4.5, what: "two", cast: [], lines: ["l2", "l3"] },
    ] }], lines: [{ id: "l1", who: "narrator", text: "Hi" }, { id: "l2", who: "narrator", text: "There" }, { id: "l3", who: "narrator", text: "Again" }] } });
    const audio = path.join(projectPath(p), "audio");
    mkdirSync(path.join(audio, "lines"), { recursive: true });
    for (const l of ["l1", "l2", "l3"]) writeFileSync(path.join(audio, "lines", `${l}.mp3`), "x");
    writeJson(path.join(audio, "timing.json"), { lines: { l1: { seconds: 2 }, l2: { seconds: 1.5 } } });   // l3 not recorded yet
    let b = shotSound(p, "b")!;
    assert.deepEqual(b.lines.map((l) => [path.basename(l.file), l.start]), [["l2.mp3", 0]]);
    assert.equal(b.music, null);
    assert.equal(readAnimate(p).music, null);
    writeFileSync(path.join(audio, "music.mp3"), "x");
    b = shotSound(p, "b")!;
    assert.equal(b.music!.offset, 3);   // shot b starts 3 s into the video
    assert.equal(shotSound(p, "a")!.music!.offset, 0);
    assert.equal(readAnimate(p).music, "music.mp3");
    assert.equal(shotSound(p, "nope"), null);
  });
});
