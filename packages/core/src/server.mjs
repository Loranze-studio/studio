#!/usr/bin/env node
// SPDX-License-Identifier: GPL-3.0-or-later
// The local Loranze service: a small HTTP API on 127.0.0.1 for the studio UI, plus the studio's own files and each
// project's previews. A token made at start is required on every request (the desktop app sends it as a header; in
// a browser, open the printed link once and it is kept as a cookie), so other web pages can't use it.
import { randomBytes } from "node:crypto";
import { createReadStream, existsSync, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createProject, importShot, listProjects, projectPath, readProject, shotPath } from "./projects.mjs";
import { aiOp, aiStart, aiStop, cameraHere, closeAll, configureAi, edit, follow, goToFrame, liveScene, manifest, preview, renderView, setMode, setObject, status, undo } from "./shots.mjs";

const STUDIO = process.env.LORANZE_STUDIO_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../apps/studio/dist");
const TOKEN = process.env.LORANZE_TOKEN || randomBytes(24).toString("hex");
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json", ".mp4": "video/mp4", ".woff2": "font/woff2", ".glb": "model/gltf-binary", ".jpg": "image/jpeg", ".bin": "application/octet-stream" };

const json = (res, code, body) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
async function body(req) {
  let s = "";
  for await (const c of req) { s += c; if (s.length > 1 << 20) throw new Error("too large"); }
  return s ? JSON.parse(s) : {};
}
function file(res, p, root) {
  const real = path.resolve(p);
  if (!real.startsWith(path.resolve(root) + path.sep) || !existsSync(real) || !statSync(real).isFile()) return json(res, 404, { error: "not found" });
  res.writeHead(200, { "content-type": TYPES[path.extname(real)] ?? "application/octet-stream", "cache-control": "no-store" });
  createReadStream(real).pipe(res);
}
const cookieToken = (req) => /(?:^|;\s*)loranze_token=([a-f0-9]+)/.exec(req.headers.cookie ?? "")?.[1];

const routes = [
  ["GET", /^\/api\/projects$/, () => listProjects()],
  ["POST", /^\/api\/projects$/, (_m, b) => createProject(b)],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)$/, ([p]) => readProject(p)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots$/, ([p], b) => ({ shot: importShot(p, b) })],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)$/, ([p, s]) => status(p, s)],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/manifest$/, ([p, s]) => manifest(p, s)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/preview$/, ([p, s], b) => preview(p, s, b)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/set$/, ([p, s], b) => setObject(p, s, b.id, b.props ?? {})],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/undo$/, ([p, s]) => undo(p, s)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/mode$/, ([p, s], b) => setMode(p, s, b.mode)],
  ["GET", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/live$/, ([p, s]) => liveScene(p, s)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/edit$/, ([p, s], b) => edit(p, s, b.op, b.params)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/frame$/, ([p, s], b) => goToFrame(p, s, b.frame)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/ai$/, ([p, s], b) => aiStart(p, s, b)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/ai\/op$/, ([p, s], b) => aiOp(p, s, b).then((result) => ({ result }))],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/ai\/stop$/, ([p, s]) => aiStop(p, s)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/render-view$/, ([p, s], b) => renderView(p, s, b)],
  ["POST", /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/camera-here$/, ([p, s], b) => cameraHere(p, s, b)],
];

const server = createServer(async (req, res) => {
  const url = new URL(req.url, "http://127.0.0.1");
  // the one-time link sets the cookie
  if (url.searchParams.get("t") === TOKEN) {
    res.writeHead(302, { "set-cookie": `loranze_token=${TOKEN}; HttpOnly; SameSite=Strict; Path=/`, location: url.pathname });
    return res.end();
  }
  if (req.headers["x-loranze-token"] !== TOKEN && cookieToken(req) !== TOKEN) return json(res, 403, { error: "Open Loranze from the app (or the link it printed)." });
  try {
    // the live stream (server-sent events): changes from Blender as they happen
    const ev = /^\/api\/projects\/([a-z0-9-]+)\/shots\/([a-z0-9-]+)\/live\/events$/.exec(url.pathname);
    if (ev && req.method === "GET") {
      res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store", connection: "keep-alive" });
      res.write(": hello\n\n");
      const stop = follow(ev[1], ev[2], (e) => res.write(`data: ${JSON.stringify(e)}\n\n`));
      const ping = setInterval(() => res.write(": ping\n\n"), 20000);
      req.on("close", () => { stop(); clearInterval(ping); });
      return;
    }
    if (url.pathname.startsWith("/api/")) {
      for (const [method, re, fn] of routes) {
        const m = re.exec(url.pathname);
        if (m && req.method === method) return json(res, 200, await fn(m.slice(1), method === "POST" ? await body(req) : {}));
      }
      return json(res, 404, { error: "no such API" });
    }
    // project files: previews only (never the .blend files or anything else)
    const pf = /^\/files\/([a-z0-9-]+)\/([a-z0-9-]+)\/previews\/((?:view\/)?[\w.-]+)$/.exec(url.pathname);
    if (pf) return file(res, path.join(shotPath(pf[1], pf[2]), "previews", pf[3]), projectPath(pf[1]));
    const lf = /^\/files\/([a-z0-9-]+)\/([a-z0-9-]+)\/live\/((?:geo|tex)\/[\w.-]+)$/.exec(url.pathname);
    if (lf) return file(res, path.join(shotPath(lf[1], lf[2]), "live", lf[3]), projectPath(lf[1]));
    // the studio UI
    const p = url.pathname === "/" || !path.extname(url.pathname) ? "/index.html" : url.pathname;
    return file(res, path.join(STUDIO, p), STUDIO);
  } catch (e) {
    return json(res, 500, { error: String(e.message ?? e) });
  }
});

const port = Number(process.env.LORANZE_PORT) || 0;
server.listen(port, "127.0.0.1", () => {
  const p = server.address().port;
  configureAi({ url: `http://127.0.0.1:${p}`, token: TOKEN });   // the AI's tools call back here
  console.log(`LORANZE_CORE_READY port=${p}`);
  console.log(`Open: http://127.0.0.1:${p}/?t=${TOKEN}`);
});
const quit = async () => { await closeAll(); process.exit(0); };
process.on("SIGINT", quit);
process.on("SIGTERM", quit);
