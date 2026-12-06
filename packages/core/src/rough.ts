// SPDX-License-Identifier: GPL-3.0-or-later
// The rough read: the script said out loud with the Mac's own voices (`say`), free and offline, so the story can be
// heard before any real voice is recorded. One line at a time; a new line or Stop cuts the one playing.
import { execFile, type ChildProcess } from "node:child_process";

/** Voices tried in order: the narrator gets the first one found, each other speaker the next. */
const LIKED = ["Samantha", "Daniel", "Karen", "Moira", "Rishi", "Tessa", "Fred", "Albert", "Aman"];
let found: Promise<string[]> | null = null;
const installed = () => (found ??= new Promise((ok) => {
  execFile("say", ["-v", "?"], (err, out) => {
    if (err) return ok([]);
    const have = new Set(out.split("\n").map((l) => l.split(/\s{2,}/)[0]!.trim()).filter(Boolean));
    ok(LIKED.filter((v) => have.has(v)));
  });
}));

let playing: ChildProcess | null = null;

/** Say one line; resolves when it's said (or cut). `speakers`: every speaker but the narrator, in a fixed order. */
export async function sayLine(b: { text?: unknown; who?: unknown; speakers?: unknown }) {
  if (process.platform !== "darwin") throw new Error("The rough read uses the Mac's voices.");
  const text = typeof b.text === "string" ? b.text.trim().slice(0, 600) : "";
  if (!text) return { said: false };
  const who = typeof b.who === "string" ? b.who : "narrator";
  const speakers = Array.isArray(b.speakers) ? b.speakers.filter((x): x is string => typeof x === "string").slice(0, 12) : [];
  const voices = await installed();
  const i = /narrat/i.test(who) ? 0 : 1 + Math.max(0, speakers.indexOf(who));
  const voice = voices.length ? voices[i % voices.length] : null;
  stopSay();
  return new Promise<{ said: boolean }>((ok) => {
    const child = execFile("say", [...(voice ? ["-v", voice] : []), "-r", "180", "--", text], () => { if (playing === child) playing = null; ok({ said: true }); });
    playing = child;
  });
}

export function stopSay() {
  if (playing) { playing.kill(); playing = null; return { stopped: true }; }
  return { stopped: false };
}
