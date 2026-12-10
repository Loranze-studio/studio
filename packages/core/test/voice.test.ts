// SPDX-License-Identifier: GPL-3.0-or-later
// The Voice step against a stand-in ElevenLabs (a local server): recording only what changed, word timings, the
// shots timed from the voice. No real key, no real characters spent.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, before, describe, it } from "node:test";
import type { AddressInfo } from "node:net";
import type { StudioEvent } from "../src/types.ts";

const home = mkdtempSync(path.join(tmpdir(), "loranze-voice-"));
process.env.LORANZE_HOME = home;
process.env.ELEVENLABS_API_KEY = "test-key";
const spoken: { voice: string; text: string; previous_text?: string; next_text?: string }[] = [];
const server = createServer(async (req, res) => {
  assert.equal(req.headers["xi-api-key"], "test-key");
  const url = req.url ?? "";
  if (url.startsWith("/v2/voices")) {
    res.writeHead(200, { "content-type": "application/json" });
    return res.end(JSON.stringify({ voices: [
      { voice_id: "XrExE9yKIg1WjnnlVkGX", name: "Matilda", category: "premade", labels: { gender: "female" }, preview_url: "https://x/m.mp3" },
      { voice_id: "pip-voice", name: "Squeaky", category: "premade" },
    ] }));
  }
  const m = /^\/v1\/text-to-speech\/([^/]+)\/with-timestamps/.exec(url);
  if (m) {
    let body = ""; for await (const c of req) body += c;
    const b = JSON.parse(body);
    spoken.push({ voice: m[1], ...b });
    // 0.1 s per character
    const chars: string[] = [...b.text];
    res.writeHead(200, { "content-type": "application/json", "character-cost": String(chars.length) });
    return res.end(JSON.stringify({ audio_base64: Buffer.from(`mp3:${b.text}`).toString("base64"),
      alignment: { characters: chars, character_start_times_seconds: chars.map((_, i) => i / 10), character_end_times_seconds: chars.map((_, i) => (i + 1) / 10) } }));
  }
  res.writeHead(404); res.end("{}");
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
process.env.LORANZE_ELEVENLABS_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

const { createProject, followAll, projectPath, readStory, readVoice, recordVoice, setVoice, writeStory } = await import("../src/index.ts");
const { wordsOf } = await import("@loranze/audio");
after(() => { server.close(); rmSync(home, { recursive: true, force: true }); });

const recorded = (p: string) => new Promise<Extract<StudioEvent, { type: "voice-record" }>>((res) => {
  const stop = followAll((ev) => { if (ev.type === "voice-record" && ev.project === p && (ev.phase === "done" || ev.phase === "error")) { stop(); res(ev); } });
});
const SB = { scenes: [{ id: "s1", shots: [
  { id: "s1-01", seconds: 3, what: "Hook.", lines: ["n1"] },
  { id: "s1-02", seconds: 3, what: "Pip squeaks.", lines: ["p1", "n2"] },
  { id: "s1-03", seconds: 2, what: "A silent beat.", lines: [] }] }],
  lines: [{ id: "n1", who: "narrator", text: "Stuck in a bank." }, { id: "p1", who: "pip", text: "Oops." }, { id: "n2", who: "narrator", text: "Very stuck." }] };

describe("the voice", () => {
  let p = "";
  before(() => { p = createProject({ title: "Voice" }).id; writeStory(p, { storyboard: SB }); });

  it("knows what needs recording, and who speaks with which voice", async () => {
    const v = await readVoice(p);
    assert.equal(v.configured, true);
    // the narrator gets the account's narrator voice; every other speaker a different voice of their own
    assert.deepEqual(v.cast, { narrator: "XrExE9yKIg1WjnnlVkGX", pip: "pip-voice" });
    assert.equal(v.toRecord, 3);
    assert.equal(v.characters, "Stuck in a bank.".length + "Oops.".length + "Very stuck.".length);
  });

  it("records each line with its words' times, then times the shots from the voice", async () => {
    await setVoice(p, "pip", "pip-voice");
    await assert.rejects(() => setVoice(p, "pip", "not-a-voice"));
    const done = recorded(p);
    await recordVoice(p);
    const ev = await done;
    assert.equal(ev.phase, "done");
    assert.equal(ev.done, 3);
    assert.equal(spoken.find((s) => s.text === "Oops.")!.voice, "pip-voice");
    assert.equal(spoken.find((s) => s.text === "Oops.")!.previous_text, "Stuck in a bank.");   // read in context
    assert.equal(readFileSync(path.join(projectPath(p), "audio", "lines", "n1.mp3"), "utf8"), "mp3:Stuck in a bank.");
    const v = await readVoice(p);
    assert.equal(v.toRecord, 0);
    const n1 = v.lines.find((l) => l.id === "n1")!;
    assert.equal(n1.seconds, 1.6);
    assert.deepEqual(n1.words!.map((w) => w.text), ["Stuck", "in", "a", "bank."]);
    assert.deepEqual(n1.words![1], { text: "in", start: 0.6, end: 0.8 });
    // the voice is the clock: 1.6 s + a breath; 0.5 + 1.1 s + two breaths; the silent shot keeps its 2 s
    const shots = readStory(p).storyboard.scenes[0].shots.map((s) => s.seconds);
    assert.deepEqual(shots, [1.9, 2.1, 2]);
  });

  it("re-records only a changed line, and a speaker's lines when their voice changes", async () => {
    spoken.length = 0;
    const sb = readStory(p).storyboard;
    writeStory(p, { storyboard: { ...sb, lines: sb.lines.map((l) => (l.id === "n2" ? { ...l, text: "Totally stuck." } : l)) } });
    let v = await readVoice(p);
    assert.deepEqual(v.lines.filter((l) => l.status !== "recorded").map((l) => [l.id, l.status]), [["n2", "changed"]]);
    let done = recorded(p);
    await recordVoice(p);
    await done;
    assert.deepEqual(spoken.map((s) => s.text), ["Totally stuck."]);
    await setVoice(p, "pip", "XrExE9yKIg1WjnnlVkGX");
    v = await readVoice(p);
    assert.deepEqual(v.lines.filter((l) => l.status !== "recorded").map((l) => l.id), ["p1"]);
  });

  it("forgets the recordings of lines taken out of the script", async () => {
    const sb = readStory(p).storyboard;
    writeStory(p, { storyboard: { scenes: sb.scenes.map((sc) => ({ ...sc, shots: sc.shots.map((s) => ({ ...s, lines: s.lines.filter((x) => x !== "p1") })) })), lines: sb.lines.filter((l) => l.id !== "p1") } });
    const done = recorded(p);
    await recordVoice(p);
    await done;
    assert.equal(existsSync(path.join(projectPath(p), "audio", "lines", "p1.mp3")), false);
    assert.equal(JSON.parse(readFileSync(path.join(projectPath(p), "audio", "timing.json"), "utf8")).lines.p1, undefined);
  });

  it("splits character timings into words", () => {
    const text = "Hi  there";
    const a = { character_start_times_seconds: [0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8], character_end_times_seconds: [0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9] };
    assert.deepEqual(wordsOf(text, a), [{ text: "Hi", start: 0, end: 0.2 }, { text: "there", start: 0.4, end: 0.9 }]);
  });
});
