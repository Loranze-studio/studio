// SPDX-License-Identifier: GPL-3.0-or-later
// A video's type (formats/<id>/format.json) against the work so far: the checks Loranze can make itself, from the
// story's words and shots. The type's other checklist items (the hook lands, the beats build…) are judged later, by
// the reviewer (piece 5); here they are listed as still to look at.
import { readProject, readVideoType } from "./projects.ts";
import { readStory } from "./story.ts";
import type { Stage, TypeCheck, TypeReport, VideoType } from "./types.ts";

const words = (t: string) => (t.match(/[\p{L}\p{N}'’-]+/gu) ?? []).length;
const r1 = (n: number) => Math.round(n * 10) / 10;

export function typeReport(p: string): TypeReport {
  const project = readProject(p);
  const type = readVideoType(project.videoType);
  if (!type) return { type: null, checks: [] };
  return { type, checks: storyChecks(p, type) };
}

/** The story measured against its type. Exported for tests. */
export function storyChecks(p: string, type: VideoType): TypeCheck[] {
  const { brief, storyboard } = readStory(p);
  const target = brief.seconds || type.length;
  const shots = storyboard.scenes.flatMap((s) => s.shots);
  const lines = storyboard.lines.filter((l) => l.text.trim());
  const out: TypeCheck[] = [];
  const add = (name: string, state: TypeCheck["state"], say: string, stage: Stage = "story") => out.push({ stage, name, state, say });

  // the script fits the length
  const total = lines.reduce((n, l) => n + words(l.text), 0);
  const [lo, hi] = [Math.round(type.wordsPerSecond[0] * target), Math.round(type.wordsPerSecond[1] * target)];
  if (!lines.length) add("Script length", "todo", `No script yet. For ${target} s, aim for ${lo}–${hi} spoken words.`);
  else if (total < lo * 0.9) add("Script length", "warn", `${total} words: short for ${target} s (aim for ${lo}–${hi}). Shots will feel empty or the video will end early.`);
  else if (total > hi * 1.1) add("Script length", "warn", `${total} words: too many for ${target} s (aim for ${lo}–${hi}). It will be rushed or run long.`);
  else add("Script length", "ok", `${total} words for ${target} s (aim for ${lo}–${hi}).`);

  // the shots add up to the length
  const secs = shots.reduce((n, s) => n + (s.seconds || 0), 0);
  if (!shots.length) add("Video length", "todo", `No shots yet. For ${target} s, about ${Math.round(target / type.pace.every)} shots.`);
  else if (Math.abs(secs - target) > target * 0.15) add("Video length", "warn", `The shots add up to ${r1(secs)} s; the video is meant to be ${target} s.`);
  else add("Video length", "ok", `The shots add up to ${r1(secs)} s of ${target} s.`);

  // the pace
  if (shots.length) {
    const avg = secs / shots.length;
    const out_ = shots.filter((s) => s.seconds < type.pace.shortest || s.seconds > type.pace.longest);
    const near = avg >= type.pace.every * 0.6 && avg <= type.pace.every * 1.5;
    add("Pace", near && !out_.length ? "ok" : "warn",
      `A new picture every ${r1(avg)} s on average (this type: about ${type.pace.every} s, each ${type.pace.shortest}–${type.pace.longest} s).` +
      (out_.length ? ` Outside that: ${out_.slice(0, 5).map((s) => `${s.id} (${s.seconds} s)`).join(", ")}${out_.length > 5 ? "…" : ""}.` : ""));
  }

  // who speaks
  if (lines.length) {
    const byNarrator = lines.filter((l) => l.who === "narrator").reduce((n, l) => n + words(l.text), 0);
    const share = total ? byNarrator / total : 0, pct = Math.round(share * 100);
    if (type.voice === "narrator") add("Who speaks", share >= 0.6 ? "ok" : "warn", `The narrator says ${pct}% of the words${share >= 0.6 ? "" : "; in this type the narrator leads (60% or more)"}.`);
    else if (type.voice === "characters") add("Who speaks", share <= 0.25 ? "ok" : "warn", `The narrator says ${pct}% of the words${share <= 0.25 ? "" : "; in this type the characters carry it (the narrator 25% at most)"}.`);
    else add("Who speaks", "ok", `The narrator says ${pct}% of the words; the characters the rest.`);
  }

  // hero frames
  if (type.heroFrames.length) {
    const named = (h: string) => shots.some((s) => new RegExp(`^\\s*${h}\\b`, "i").test(s.what));
    const missing = type.heroFrames.filter((h) => !named(h));
    if (!shots.length) add("Hero frames", "todo", `Name ${type.heroFrames.join(", ")} in the shots.`);
    else add("Hero frames", missing.length ? "warn" : "ok", missing.length ? `Not named yet: ${missing.join(", ")} (start a shot's description with it).` : `${type.heroFrames.join(", ")} are named.`);
  }

  // the rest of the checklist: for the reviewer, later
  for (const [stage, list] of Object.entries(type.checks) as [Stage, string[]][]) for (const item of list) out.push({ stage, name: item, state: "todo", say: "To be looked at in review." });
  return out;
}
