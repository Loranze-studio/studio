#!/usr/bin/env -S node --experimental-strip-types --no-warnings=ExperimentalWarning
// SPDX-License-Identifier: GPL-3.0-or-later
// The local Loranze service: a small HTTP API on 127.0.0.1 for the studio UI, plus the studio's own files and each
// project's previews. A token made at start is required on every request (the desktop app sends it as a header; in
// a browser, open the printed link once and it is kept as a cookie), so other web pages can't use it.
import { execFile, execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { createReadStream, existsSync, readdirSync, statSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProject, importShot, listProjects, listStyles, listVideoTypes, projectPath, readProject, readVideoType, shotPath } from "./projects.ts";
import { typeReport } from "./videotypes.ts";
import { ideasDefaults, latestIdeas, moreIdeas, startIdeas, stopIdeas } from "./ideas.ts";
import { prepareBlenderMcp } from "@loranze/agent";
import { sayLine, stopSay } from "./rough.ts";
import { chooseHook, draftStory, hookVersions, kickoffStory, readStory, readStoryChat, useTopic, setStage, stageStatus, storyAiStart, storyAiStop, storyUndo, writeStory } from "./story.ts";
import { acceptNewer, answerPending, castAiStart, castAiStop, changeLook, libraryThumb, readCast, selectCharacter, showSelected, thumbFile, useFromLibrary } from "./characters.ts";
import { animateAll, animateShot, makeShot, makeShots, openShot, readAnimate, shotSound, stopAnimateAll } from "./animate.ts";
import { buildAllSets, buildSet, keepSetHere, librarySetThumb, readSets, selectSet, setThumb, showSelectedSet, useSet } from "./sets.ts";
import { readRender, renderAll, stopRender } from "./render.ts";
import { lineFile, readVoice, recordVoice, setVoice, stopRecording, voices } from "./voice.ts";
import { dashboard, readActivity, readProduction, recoverProduction } from "./production.ts";
import { connections } from "./connections.ts";
import { keepCoreLog, revealLog, tailLog } from "./logs.ts";
import { lastView, setTheme, showOverview, slotDir, theme, aiStart, aiStop, cameraToView, closeAll, currentView, edit, follow, followAll, goToFrame, manifest, openView, placeWindow, play, preview, setSound, select, setObject, startHub, status, undo, windowUi } from "./shots.ts";

const STUDIO = process.env.LORANZE_STUDIO_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../apps/studio/dist");
freshStudio();
/** The studio is served from its build (dist/). A build older than the studio's source would show a stale UI that no
 * longer matches the service (it crashed on the Characters stage once), so rebuild it before serving when the source
 * is newer. Only for the repo's own studio (not a LORANZE_STUDIO_DIR), and only when its build tool is installed. */
function freshStudio() {
  if (process.env.LORANZE_STUDIO_DIR) return;
  const app = path.dirname(STUDIO), src = path.join(app, "src"), vite = path.join(app, "node_modules", ".bin", "vite");
  if (!existsSync(src) || !existsSync(vite)) return;
  const newest = (dir: string): number => readdirSync(dir, { withFileTypes: true }).reduce((m, e) => {
    const f = path.join(dir, e.name);
    return Math.max(m, e.isDirectory() ? newest(f) : statSync(f).mtimeMs);
  }, 0);
  const built = existsSync(path.join(STUDIO, "index.html")) ? statSync(path.join(STUDIO, "index.html")).mtimeMs : 0;
  const changed = Math.max(newest(src), ...["index.html", "vite.config.ts", "package.json"].map((f) => existsSync(path.join(app, f)) ? statSync(path.join(app, f)).mtimeMs : 0));
  if (built >= changed) return;
  try {
    console.log("Loranze: the studio's source is newer than its build, rebuilding it…");
    execFileSync(vite, ["build", "--logLevel", "error"], { cwd: app, stdio: "inherit", timeout: 120_000 });
  } catch (e) {
    console.error(`Loranze: couldn't rebuild the studio (${(e as Error).message}); serving the old build.`);
  }
}
const TOKEN = process.env.LORANZE_TOKEN || randomBytes(24).toString("hex");
keepCoreLog();   // what Loranze prints is kept in ~/Loranze/logs/core.log too (Mission Control › Connections › Logs)
const TYPES: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".mp4": "video/mp4", ".woff2": "font/woff2", ".jpg": "image/jpeg", ".mp3": "audio/mpeg" };

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Raw = any;   // a request's JSON body: each module checks what it takes

const json = (res: ServerResponse, code: number, body: unknown) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
async function body(req: IncomingMessage): Promise<Raw> {
  let s = "";
  for await (const c of req) { s += c; if (s.length > 1 << 20) throw new Error("too large"); }
  return s ? JSON.parse(s) : {};
}
function file(res: ServerResponse, p: string, root: string, req: IncomingMessage | null = null) {
  const real = path.resolve(p);
  if (!real.startsWith(path.resolve(root) + path.sep) || !existsSync(real) || !statSync(real).isFile()) return json(res, 404, { error: "not found" });
  const type = TYPES[path.extname(real)] ?? "application/octet-stream", size = statSync(real).size;
  // byte ranges: video players (Safari's and the Mac's web views above all) ask for parts of the file
  const m = /^bytes=(\d*)-(\d*)$/.exec(req?.headers.range ?? "");
  if (m && size) {
    let start = m[1] === "" ? Math.max(0, size - Number(m[2])) : Number(m[1]);
    let end = m[1] !== "" && m[2] !== "" ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end || start >= size) { res.writeHead(416, { "content-range": `bytes */${size}` }); return res.end(); }
    res.writeHead(206, { "content-type": type, "cache-control": "no-store", "accept-ranges": "bytes", "content-range": `bytes ${start}-${end}/${size}`, "content-length": end - start + 1 });
    return createReadStream(real, { start, end }).pipe(res);
  }
  res.writeHead(200, { "content-type": type, "cache-control": "no-store", "accept-ranges": "bytes", "content-length": size });
  createReadStream(real).pipe(res);
}
const cookieToken = (req: IncomingMessage) => /(?:^|;\s*)loranze_token=([a-f0-9]+)/.exec(req.headers.cookie ?? "")?.[1];

/** Open a project (or a shot of it); with no shot, Blender's window shows what the project's stage works on. */
async function openAndShow(b: { project?: string | null; shot?: string | null; overview?: boolean }) {
  const v = await openView({ project: b.project, shot: b.shot, overview: typeof b.overview === "boolean" ? b.overview : undefined });
  if (v.project && !b.shot) {
    const st = readProject(v.project).stage;
    if (st === "characters") showSelected(v.project);
    if (st === "world") await showSelectedSet(v.project);
  }
  return v;
}

/** A new project; the new-video form's idea, length, rules and sound become the story's brief. */
function newVideo(b: Raw) {
  const p = createProject(b);
  const o = p.options;
  if (o?.idea) {
    const sound = [o.sound.voiceover && "a narrator", o.sound.music && `a music track${o.sound.musicMood ? ` (${o.sound.musicMood})` : ""}`, o.sound.sfx && "sound effects"].filter(Boolean);
    const notes = [o.rules.length ? `Rules: ${o.rules.join("; ")}.` : "", `Sound: ${sound.length ? sound.join(", ") : "none"}.`, `Made in ${o.dim.toUpperCase()}.`].filter(Boolean).join("\n");
    // a long idea (notes or a pasted script): its first paragraph is the topic, all of it the research
    const long = o.idea.length > 500;
    const topic = long ? o.idea.split(/\n\s*\n/)[0]!.replace(/\s+/g, " ").trim().slice(0, 500) : o.idea.slice(0, 500);
    // no length asked for: the type's usual one
    // the idea is the topic: straight to writing the story, no "Find the topic"
    writeStory(p.id, { step: "story", brief: { topic, seconds: o.length || readVideoType(p.videoType)?.length || null, notes: notes.slice(0, 1500), ...(long ? { research: o.idea.slice(0, 10000) } : {}) } });
  }
  return p;
}

/** A web link from a page (an idea's evidence, a source): opened in the person's own browser, since Blender's window
 * can't show other sites. Only http and https links. */
function openUrl(raw: unknown): Promise<{ opened: boolean }> {
  let u: URL;
  try { u = new URL(String(raw ?? "")); } catch { throw new Error("not a link"); }
  if (!/^https?:$/.test(u.protocol) || u.href.length > 4096) throw new Error("only web links open");
  const [bin, args] = process.platform === "darwin" ? ["open", [u.href]] : process.platform === "win32" ? ["rundll32", ["url.dll,FileProtocolHandler", u.href]] : ["xdg-open", [u.href]];
  return new Promise((res) => execFile(bin, args as string[], (err) => res({ opened: !err })));
}

/** [method, path, handler]: the path's captures (project, shot…) and the POST body; the answer is sent as JSON. */
type Route = ["GET" | "POST", RegExp, (m: string[], b: Raw) => unknown];
const routes: Route[] = [
  ["GET", /^\/api\/projects$/, () => listProjects()],
  ["GET", /^\/api\/view$/, () => currentView()],
  ["GET", /^\/api\/dashboard$/, () => dashboard()],
  ["POST", /^\/api\/overview$/, (_m, b) => showOverview(!!b.open)],
  ["GET", /^\/api\/theme$/, () => ({ mode: theme() })],
  ["POST", /^\/api\/theme$/, (_m, b) => setTheme(b.mode)],
  ["POST", /^\/api\/view$/, (_m, b) => openAndShow(b)],
  ["GET", /^\/api\/formats$/, () => listVideoTypes()],
  ["GET", /^\/api\/projects\/([^/]+)\/type$/, ([p]) => typeReport(p)],
  ["GET", /^\/api\/styles$/, () => listStyles()],
  ["POST", /^\/api\/open-url$/, (_m, b) => openUrl(b.url)],
  // "Surprise me": ideas from what's trending, before a project exists
  ["GET", /^\/api\/ideas$/, async () => ({ run: latestIdeas(), ...(await ideasDefaults()) })],
  ["POST", /^\/api\/ideas$/, (_m, b) => startIdeas(b)],
  ["POST", /^\/api\/ideas\/(i[0-9a-z-]+)\/more$/, ([id], b) => moreIdeas(id, b)],
  ["POST", /^\/api\/ideas\/(i[0-9a-z-]+)\/stop$/, ([id]) => stopIdeas(id)],
  ["GET", /^\/api\/connections$/, () => connections((server.address() as AddressInfo).port)],
  ["GET", /^\/api\/logs\/([a-z]+)$/, ([name], q) => tailLog(name, Number(q.lines) || 400)],
  ["POST", /^\/api\/logs\/([a-z]+)\/reveal$/, ([name]) => revealLog(name)],
  ["POST", /^\/api\/projects$/, (_m, b) => newVideo(b)],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)$/, ([p]) => ({ ...readProject(p), stages: stageStatus(p) })],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/stage$/, async ([p], b) => { const r = await setStage(p, b.stage); if (b.stage === "characters") showSelected(p); if (b.stage === "world") await showSelectedSet(p).catch(() => {}); return r; }],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/production$/, ([p]) => readProduction(p)],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/activity$/, ([p], q) => readActivity(p, { before: Number(q.before) || 0, limit: Number(q.limit) || 200, stage: q.stage || undefined, kind: q.kind || undefined, q: q.q || undefined })],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/story$/, ([p]) => readStory(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/story$/, ([p], b) => writeStory(p, b)],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/story\/chat$/, ([p]) => readStoryChat(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/story\/undo$/, ([p]) => storyUndo(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/story\/topic$/, ([p], b) => useTopic(p, b.id)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/story\/draft$/, ([p]) => draftStory(p)],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/story\/hooks$/, ([p]) => hookVersions(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/story\/hook$/, ([p], b) => chooseHook(p, b)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/story\/kickoff$/, ([p]) => kickoffStory(p)],
  ["POST", /^\/api\/say$/, (_m, b) => sayLine(b)],
  ["POST", /^\/api\/say\/stop$/, () => stopSay()],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/story\/ai$/, ([p], b) => storyAiStart(p, b)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/story\/ai\/stop$/, ([p]) => storyAiStop(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots$/, ([p], b) => ({ shot: importShot(p, b) })],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)$/, ([p, s]) => status(p, s)],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/manifest$/, ([p, s]) => manifest(p, s)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/preview$/, ([p, s], b) => preview(p, s, b)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/set$/, ([p, s], b) => setObject(p, s, b.id, b.props ?? {})],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/undo$/, ([p, s]) => undo(p, s)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/window$/, ([p, s], b) => windowUi(p, s, b)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/select$/, ([p, s], b) => select(p, s, b)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/play$/, async ([p, s], b) => {
    // starting to play: the shot's sound first (lines recorded since it was made, the music), so it plays as it renders
    const sound = b.on === false ? null : shotSound(p, s);
    if (sound) await setSound(p, s, sound).catch((e) => console.log(`sound for ${p}/${s}: ${(e as Error).message}`));
    return play(p, s, b.on);
  }],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/edit$/, ([p, s], b) => edit(p, s, b.op, b.params)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/frame$/, ([p, s], b) => goToFrame(p, s, b.frame)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/ai$/, ([p, s], b) => aiStart(p, s, b)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/ai\/stop$/, ([p, s]) => aiStop(p, s)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/camera-to-view$/, ([p, s]) => cameraToView(p, s)],
  ["POST", /^\/api\/blender-window$/, (_m, b) => placeWindow(b)],
  ["GET", /^\/api\/voices$/, () => voices()],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/voice$/, ([p]) => readVoice(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/voice\/cast$/, ([p], b) => setVoice(p, b.who, b.voice)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/voice\/record$/, ([p]) => recordVoice(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/voice\/stop$/, ([p]) => stopRecording(p)],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/render$/, ([p]) => readRender(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/render$/, ([p], b) => renderAll(p, b)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/render\/stop$/, ([p]) => stopRender(p)],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/animate$/, ([p]) => readAnimate(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/animate\/make$/, ([p]) => makeShots(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/animate\/all$/, ([p]) => animateAll(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/animate\/all\/stop$/, ([p]) => stopAnimateAll(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/animate\/([a-z0-9-]+)\/make$/, ([p, s], b) => makeShot(p, s, { again: !!b.again })],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/animate\/([a-z0-9-]+)\/open$/, ([p, s]) => openShot(p, s)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/animate\/([a-z0-9-]+)\/ai$/, ([p, s], b) => animateShot(p, s, { ask: String(b.ask ?? "").slice(0, 4000) })],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/sets$/, ([p]) => readSets(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/sets\/([a-z0-9-]+)\/select$/, ([p, x]) => selectSet(p, x)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/sets\/build-all$/, ([p]) => buildAllSets(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/sets\/([a-z0-9-]+)\/build$/, ([p, x], b) => buildSet(p, x, { ask: String(b.ask ?? "").slice(0, 4000) })],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/sets\/([a-z0-9-]+)\/keep$/, ([p, x]) => keepSetHere(p, x)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/sets\/([a-z0-9-]+)\/use$/, ([p, x], b) => useSet(p, x, b.id)],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/cast$/, ([p]) => readCast(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/cast\/([a-z0-9-]+)\/look$/, ([p, c], b) => changeLook(p, c, b.look, b.scope ?? null)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/cast\/([a-z0-9-]+)\/answer$/, ([p, c], b) => answerPending(p, c, b.scope)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/cast\/([a-z0-9-]+)\/use$/, ([p, c], b) => useFromLibrary(p, c, b.id)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/cast\/([a-z0-9-]+)\/accept$/, ([p, c]) => acceptNewer(p, c)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/cast\/([a-z0-9-]+)\/select$/, ([p, c]) => selectCharacter(p, c)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/cast\/ai$/, ([p], b) => castAiStart(p, b)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/cast\/ai\/stop$/, ([p]) => castAiStop(p)],
];

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  // the one-time link sets the cookie
  if (url.searchParams.get("t") === TOKEN) {
    url.searchParams.delete("t");   // keep the rest (?embed=1, ?p=…)
    res.writeHead(302, { "set-cookie": `loranze_token=${TOKEN}; HttpOnly; SameSite=Strict; Path=/`, location: url.pathname + url.search });
    return res.end();
  }
  if (req.headers["x-loranze-token"] !== TOKEN && cookieToken(req) !== TOKEN) return json(res, 403, { error: "Open Loranze from the app (or the link it printed)." });
  try {
    // the event streams (server-sent events): what happens in Blender's window, and the AI's steps; one shot's, or
    // everything (the studio's panels: also which project and shot is open)
    const ev = /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/events$/.exec(url.pathname);
    if ((ev || url.pathname === "/api/events") && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": hello\n\n");
      const send = (e: unknown) => res.write(`data: ${JSON.stringify(e)}\n\n`);
      const stop = ev ? follow(ev[1], ev[2], send) : followAll(send);
      const ping = setInterval(() => res.write(": ping\n\n"), 20000);
      req.on("close", () => { stop(); clearInterval(ping); });
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      for (const [method, re, fn] of routes) {
        const m = re.exec(url.pathname);
        // a GET's query (?limit=…) comes in as its body
        if (m && req.method === method) return json(res, 200, await fn(m.slice(1), method === "POST" ? await body(req) : Object.fromEntries(url.searchParams)));
      }
      return json(res, 404, { error: "no such API" });
    }
    // the voice: a line's recording
    const af = /^\/audio\/([a-z0-9-]+)\/([a-z0-9-]+)\.mp3$/.exec(url.pathname);
    if (af) return file(res, lineFile(af[1], af[2]), projectPath(af[1]));
    // a character's thumbnail: this video's, or one in the library
    const tf = /^\/thumbs\/([a-z0-9-]+)\/([a-z0-9-]+)\.png$/.exec(url.pathname);
    if (tf) { const f = thumbFile(tf[1], tf[2]); return f ? file(res, f, path.dirname(path.dirname(path.dirname(f)))) : json(res, 404, { error: "not built" }); }
    const st = /^\/set-thumbs\/([a-z0-9-]+)\/([a-z0-9-]+)\.png$/.exec(url.pathname);
    if (st) { const f = setThumb(st[1], st[2]); return f ? file(res, f, path.dirname(f)) : json(res, 404, { error: "not built" }); }
    const ls = /^\/library\/sets\/([a-z0-9-]+)\/thumb\.png$/.exec(url.pathname);
    if (ls) { const f = librarySetThumb(ls[1]); return f ? file(res, f, path.dirname(f)) : json(res, 404, { error: "not built" }); }
    const lt = /^\/library\/characters\/([a-z0-9-]+)\/thumb\.png$/.exec(url.pathname);
    if (lt) { const f = libraryThumb(lt[1]); return f ? file(res, f, path.dirname(path.dirname(f))) : json(res, 404, { error: "not built" }); }
    // project files: previews only (never the .blend files or anything else)
    const pf = /^\/files\/([a-z0-9-]+)\/([a-z0-9-]+)\/previews\/([\w.-]+)$/.exec(url.pathname);
    if (pf) { const dir = slotDir(pf[1], pf[2]); return file(res, path.join(dir, "previews", pf[3]), dir); }
    // the rendered video (renders/final.mp4 only)
    const rf = /^\/files\/([a-z0-9-]+)\/renders\/final\.mp4$/.exec(url.pathname);
    if (rf) { const dir = path.join(projectPath(rf[1]), "renders"); return file(res, path.join(dir, "final.mp4"), dir, req); }
    // the studio UI
    const p = url.pathname === "/" || !path.extname(url.pathname) ? "/index.html" : url.pathname;
    return file(res, path.join(STUDIO, p), STUDIO);
  } catch (e) {
    return json(res, 500, { error: String((e as Error).message ?? e) });
  }
});

// work that was running when Loranze last stopped won't finish now: the projects' records say so
recoverProduction();

const port = Number(process.env.LORANZE_PORT) || 0;
server.listen(port, "127.0.0.1", () => {
  const p = (server.address() as AddressInfo).port;
  console.log(`LORANZE_CORE_READY port=${p}`);
  console.log(`Open: http://127.0.0.1:${p}/?t=${TOKEN}`);
  // BlenderMCP's server (the AI's tools): its Python packages, installed once, ahead of the first turn
  prepareBlenderMcp().then((ok) => { if (!ok) console.error("BlenderMCP's server couldn't be set up (is uv installed?): Loranze AI won't work."); });
  // the hub: Loranze opens as one window, Blender's, with the studio inside it (LORANZE_HUB=0: the studio in a browser)
  if (process.env.LORANZE_HUB !== "0" && process.env.LORANZE_BLENDER_MODE !== "hidden") {
    startHub(`http://127.0.0.1:${p}/?t=${TOKEN}`)
      .then(async () => {   // back to the video (and shot) that was open when Loranze last ran
        const v = lastView();
        if (v) await openAndShow(v).catch(() => openAndShow({ project: v.project }).catch(() => {}));
      })
      .catch((e) => { console.error(`Couldn't open Blender: ${e.message}`); process.exit(1); });
  }
});
const quit = async () => { await closeAll(); process.exit(0); };
process.on("SIGINT", quit);
process.on("SIGTERM", quit);
