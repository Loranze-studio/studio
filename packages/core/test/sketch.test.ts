// SPDX-License-Identifier: GPL-3.0-or-later
// Director mode: a shot's sketch and sound kept through the story's checks, and nothing unsafe let into a sketch.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const home = mkdtempSync(path.join(tmpdir(), "loranze-sketch-"));
process.env.LORANZE_HOME = home;
const { cleanSketch, cleanStory } = await import("../src/story.ts");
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
