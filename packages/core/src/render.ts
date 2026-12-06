// SPDX-License-Identifier: GPL-3.0-or-later
// The Studio stage's "Render all": every shot, in the story's order, rendered by a Blender with no window
// (blender/render_shot.py: the picture and the recorded voice), then joined into renders/final.mp4.
// A shot whose file hasn't changed since its last render at the same settings is reused, so after a small change
// only that shot renders again.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { BLENDER_DIR, findBlender } from "@loranze/blender";
import { readAnimate, shotSound } from "./animate.ts";
import { stageStatus } from "./story.ts";
import { projectPath, readJson, shotPath, writeJson } from "./projects.ts";
import { broadcast, saveOpenShot } from "./shots.ts";
import type { ChildProcess } from "node:child_process";
import type { FinalInfo, RenderEngine, RenderJobState, RenderQuality, RenderState } from "./types.ts";

export const ENGINES: readonly RenderEngine[] = ["eevee", "cycles", "workbench"];
export const QUALITIES: readonly RenderQuality[] = ["draft", "normal", "best"];

/** A running render: what the studio is shown, the Blender working now, and whether Stop was pressed. */
interface Job { state: RenderJobState; child: ChildProcess | null; stop: boolean }
const jobs = new Map<string, Job>();   // project -> its running render
const rendersDir = (p: string) => path.join(projectPath(p), "renders");
const clipOf = (p: string, id: string, engine: RenderEngine, quality: RenderQuality) => path.join(rendersDir(p), "shots", `${id}.${engine}-${quality}.mp4`);
const FINAL = (p: string) => path.join(rendersDir(p), "final.mp4");

let blender: string | undefined;
const blenderBin = async () => (blender ??= process.env.LORANZE_BLENDER_BUILD || (await findBlender())?.bin);
const ffmpeg = (() => { let f: string | undefined; return () => (f ??= spawnSync("ffmpeg", ["-version"]).status === 0 ? "ffmpeg" : ""); })();

/** What the Studio stage shows: the last or running render, and the finished video if there is one. */
export function readRender(p: string): RenderState {
  const job = jobs.get(p);
  const f = FINAL(p);
  const last = readJson<FinalInfo>(path.join(rendersDir(p), "final.json"));
  return {
    running: !!job,
    ...(job ? job.state : { engine: last?.engine ?? "eevee", quality: last?.quality ?? "draft", shots: [] }),
    final: existsSync(f) ? { url: `/files/${p}/renders/final.mp4?v=${Math.round(statSync(f).mtimeMs)}`, ...last } : null,
    engines: [...ENGINES], qualities: [...QUALITIES],
  };
}

const tell = (p: string) => broadcast({ type: "render", project: p, render: readRender(p) });

/** Run one Blender with no window; `onLine` hears its output. Resolves with its last words; rejects on failure. */
function runBlender(job: Job, args: string[], onLine?: (line: string) => void): Promise<string> {
  return new Promise((res, rej) => {
    if (!blender) return rej(new Error("Loranze can't find Blender to render with."));
    const child = spawn(blender, args, { stdio: ["ignore", "pipe", "pipe"] });
    job.child = child;
    let log = "", buf = "";
    const hear = (d: Buffer) => {
      log = (log + d).slice(-8000);
      buf += d;
      const lines = buf.split("\n");
      buf = lines.pop() ?? "";
      for (const l of lines) onLine?.(l);
    };
    child.stdout.on("data", hear);
    child.stderr.on("data", hear);
    child.on("error", rej);
    child.on("close", (code) => {
      job.child = null;
      if (job.stop) return rej(new Error("stopped"));
      if (code === 0) return res(log);
      rej(new Error(log.split("\n").filter((l) => /Error|Traceback|line \d+/.test(l)).slice(-3).join(" ") || `Blender stopped (exit ${code})`));
    });
  });
}

/** Join the shots' clips into one MP4: ffmpeg without re-encoding when it's installed, else Blender's sequencer. */
async function join(p: string, job: Job, clips: string[], out: string) {
  const tmp = out.replace(/\.mp4$/, ".part.mp4");
  rmSync(tmp, { force: true });
  if (ffmpeg()) {
    const list = path.join(rendersDir(p), "shots", "list.txt");
    writeFileSync(list, clips.map((c) => `file '${c.replace(/'/g, "'\\''")}'`).join("\n") + "\n");
    const r = spawnSync("ffmpeg", ["-v", "error", "-y", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", "-movflags", "+faststart", tmp]);
    if (r.status !== 0) throw new Error(`joining the shots failed: ${String(r.stderr).slice(-300)}`);
  } else {
    const spec = path.join(rendersDir(p), "shots", "join.json");
    writeJson(spec, { clips, out: tmp });
    await runBlender(job, ["-b", "--factory-startup", "--python", path.join(BLENDER_DIR, "join_shots.py"), "--", spec]);
  }
  renameSync(tmp, out);
}

/** Render every shot in order and join them. Returns at once; progress comes as `render` events. */
export async function renderAll(p: string, { engine = "eevee", quality = "draft", fresh = false }: { engine?: string; quality?: string; fresh?: boolean } = {}): Promise<RenderState> {
  if (jobs.has(p)) throw new Error("This video is already rendering.");
  if (!ENGINES.includes(engine as RenderEngine)) throw new Error(`engine is one of ${ENGINES.join(", ")}`);
  if (!QUALITIES.includes(quality as RenderQuality)) throw new Error(`quality is one of ${QUALITIES.join(", ")}`);
  const eng = engine as RenderEngine, qual = quality as RenderQuality;
  if (!(await blenderBin())) throw new Error("Loranze can't find Blender to render with.");
  const story = readAnimate(p).shots;
  const shots = story.filter((s) => existsSync(path.join(shotPath(p, s.id), "shot.blend")));
  if (!shots.length) throw new Error("There are no shots to render yet: make them in Animate first.");
  const job: Job = {
    child: null, stop: false,
    state: {
      engine: eng, quality: qual, startedAt: Date.now(), current: null, eta: null, error: null,
      skipped: story.filter((s) => !shots.includes(s)).map((s) => s.id),
      shots: shots.map((s) => ({ id: s.id, what: s.what, status: "waiting" as const, frame: 0, frames: null })),
    },
  };
  jobs.set(p, job);
  await saveOpenShot().catch(() => {});   // what's open in Blender's window, saved, so the render sees it
  tell(p);

  (async () => {
    mkdirSync(path.join(rendersDir(p), "shots"), { recursive: true });
    const clips: string[] = [];
    let framesDone = 0, secondsRendering = 0;
    try {
      for (const row of job.state.shots) {
        const blend = path.join(shotPath(p, row.id), "shot.blend");
        const clip = clipOf(p, row.id, eng, qual);
        clips.push(clip);
        // the shot's sound as it is now (lines recorded since it was made, the music): same as playing it
        const sound = shotSound(p, row.id);
        const soundSpec = path.join(rendersDir(p), "shots", `${row.id}.sound.json`);
        if (sound) writeJson(soundSpec, sound);
        // what the clip is made of: the shot, the set and characters it links (changed in World or Characters), the sound
        const parts = readJson<{ set?: { file: string } | null; cast?: { file: string | null }[] }>(path.join(shotPath(p, row.id), "assemble.json"), {});
        const used = [parts.set?.file, ...(parts.cast ?? []).map((c) => c.file), ...(sound ? [...sound.lines.map((l) => l.file), ...(sound.music ? [sound.music.file] : [])] : [])];
        const newest = Math.max(statSync(blend).mtimeMs, ...used.filter((f): f is string => !!f && existsSync(f)).map((f) => statSync(f).mtimeMs));
        if (!fresh && existsSync(clip) && statSync(clip).mtimeMs > newest) {
          row.status = "reused";
          tell(p);
          continue;
        }
        row.status = "rendering";
        job.state.current = row.id;
        tell(p);
        const t0 = Date.now();
        let lastTell = 0;
        await runBlender(job, ["-b", blend, "--factory-startup", "--python", path.join(BLENDER_DIR, "render_shot.py"), "--", clip + ".part", eng, qual, ...(sound ? [soundSpec] : [])], (l) => {
          const m = /^LORANZE_FRAME (\d+) (\d+)/.exec(l);
          if (!m) return;
          row.frame = +m[1];
          row.frames = +m[2];
          if (Date.now() - lastTell > 500) { lastTell = Date.now(); tell(p); }
        });
        renameSync(clip + ".part", clip);
        secondsRendering += (Date.now() - t0) / 1000;
        framesDone += row.frames ?? 0;
        row.status = "done";
        // the time left: this render's own speed so far, over the frames still to do
        const left = job.state.shots.filter((r) => r.status === "waiting").length;
        const perShot = secondsRendering / Math.max(1, job.state.shots.filter((r) => r.status === "done").length);
        job.state.eta = Math.round(left * perShot);
        tell(p);
      }
      job.state.current = "joining";
      tell(p);
      await join(p, job, clips, FINAL(p));
      writeJson(path.join(rendersDir(p), "final.json"), {
        engine: eng, quality: qual, at: new Date().toISOString(), shots: clips.length, skipped: job.state.skipped,
        seconds: Math.round((Date.now() - job.state.startedAt) / 1000),
      });
      jobs.delete(p);
      broadcast({ type: "stage", project: p, stages: stageStatus(p) });   // Studio's tick: the final render exists now
      tell(p);
    } catch (e) {
      for (const c of clips) rmSync(c + ".part", { force: true });
      jobs.delete(p);
      const msg = job.stop ? null : String((e as Error).message ?? e);
      broadcast({ type: "render", project: p, render: { ...readRender(p), error: msg, stopped: job.stop } });
    }
  })();
  return readRender(p);
}

export function stopRender(p: string) {
  const job = jobs.get(p);
  if (!job) return readRender(p);
  job.stop = true;
  job.child?.kill("SIGTERM");
  return { stopping: true };
}
