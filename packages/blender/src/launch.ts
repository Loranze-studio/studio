// SPDX-License-Identifier: GPL-3.0-or-later
// Start Blender with the Loranze bridge and connect. Shown: Blender's own window, which is Loranze's 3D view (the
// app's normal way). Hidden: no window at all (the CLI, tests, renders on a machine with no screen).
import { spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { homedir } from "node:os";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BridgeClient } from "./client.ts";
import { findBlender } from "./find.ts";

/** The repo's blender/ folder: the add-on and the hidden-mode start script. */
export const BLENDER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../blender");
/** BlenderMCP (vendored, GPL-3.0-or-later): its MCP server's project, and its Blender add-on. */
export const BLENDERMCP_DIR = path.resolve(BLENDER_DIR, "../vendor/blender-mcp");
export const BLENDERMCP_ADDON = path.join(BLENDERMCP_DIR, "src/blender_mcp/bundled/addon.py");

/** A free TCP port on this computer. */
const freePort = () => new Promise<number>((res, rej) => {
  const srv = createServer();
  srv.once("error", rej);
  srv.listen(0, "127.0.0.1", () => { const { port } = srv.address() as AddressInfo; srv.close(() => res(port)); });
});

const loranzeHome = () => process.env.LORANZE_HOME || path.join(homedir(), "Loranze");

/**
 * Loranze's Blender keeps its own preferences (~/Loranze/blender-config), so its window never opens on Blender's
 * first-run setup, and nothing Loranze sets leaks into the user's own Blender. Made once, by a hidden Blender.
 */
async function ensureConfig(bin: string) {
  const dir = path.join(loranzeHome(), "blender-config");
  if (existsSync(path.join(dir, "userpref.blend"))) return dir;
  mkdirSync(dir, { recursive: true });
  const code = [
    "import bpy",
    "p = bpy.context.preferences",
    "p.view.show_splash = False",            // straight to the shot
    "p.view.show_developer_ui = False",
    "p.use_preferences_save = False",        // what the user toggles in a session isn't kept
    "bpy.ops.wm.save_userpref()",
  ].join("\n");
  await new Promise<void>((res, rej) => {
    const p = spawn(bin, ["--background", "--python-expr", code], { env: { ...process.env, BLENDER_USER_CONFIG: dir }, stdio: "ignore" });
    p.once("error", rej);
    p.once("exit", (c) => (c === 0 && existsSync(path.join(dir, "userpref.blend")) ? res() : rej(new Error("couldn't set up Blender's preferences for Loranze"))));
  });
  return dir;
}

export interface Geometry { x: number; y: number; w: number; h: number }
export type BlenderMode = "hidden" | "shown";

export interface LaunchOptions {
  file?: string;
  mode?: BlenderMode;
  blender?: string;
  log?: (line: string) => void;
  /** where Blender's window goes (screen points; x, y is its lower-left corner, as Blender counts) */
  geometry?: Geometry;
  maximized?: boolean;
  /** Blender stopped by itself (the user closed its window, or it crashed), not through `stop()` */
  onExit?: (code: number | null) => void;
}

/** A running Blender. `mcpPort`: where BlenderMCP's add-on listens (shown mode), for the AI's server (BLENDER_PORT). */
export interface Bridge {
  client: BridgeClient;
  mode: BlenderMode;
  port: number;
  pid: number | undefined;
  mcpPort: number | null;
  stop(): Promise<void>;
}

export async function launch({ file, mode = "hidden", blender, log, geometry, maximized, onExit }: LaunchOptions = {}): Promise<Bridge> {
  const bin = blender ?? (await findBlender())?.bin;
  if (!bin) throw new Error("Blender wasn't found. Install Blender 4.5 LTS, or set LORANZE_BLENDER.");
  const token = randomBytes(24).toString("hex");
  const args = mode === "hidden"
    ? ["--background", ...(file ? [file] : []), "--factory-startup", "--python", path.join(BLENDER_DIR, "bridge_main.py"), "--", "--port", "0", "--token", token]
    // shown: the user's own Blender window; the add-on is loaded from this repo for this session only
    : [...(maximized ? ["--window-maximized"] : []),
       ...(geometry ? ["--window-geometry", ...[geometry.x, geometry.y, geometry.w, geometry.h].map((n) => String(Math.round(n)))] : []),
       ...(file ? [file] : []), "--python-expr",
       `import sys; sys.path.insert(0, ${JSON.stringify(BLENDER_DIR)}); import loranze_bridge; loranze_bridge.register()`];
  const env: NodeJS.ProcessEnv = { ...process.env, LORANZE_BRIDGE_PORT: "0", LORANZE_BRIDGE_TOKEN: token };
  let mcpPort: number | null = null;
  if (mode === "shown") {
    env.BLENDER_USER_CONFIG = await ensureConfig(bin);
    // BlenderMCP's add-on (the AI's tools), on a port of Loranze's own; its self-update stays off (the version is pinned)
    mcpPort = await freePort();
    Object.assign(env, { LORANZE_BLENDERMCP_ADDON: BLENDERMCP_ADDON, LORANZE_BLENDERMCP_PORT: String(mcpPort), BLENDERMCP_NO_UPDATE_CHECK: "1" });
  }
  const proc = spawn(bin, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  // Blender's own output (render progress "Fra:312 … Time:…", warnings, errors) always goes to a log you can open:
  // ~/Loranze/logs/blender.log
  const logDir = path.join(loranzeHome(), "logs");
  mkdirSync(logDir, { recursive: true });
  const logFile = path.join(logDir, "blender.log");
  appendFileSync(logFile, `\n=== ${new Date().toISOString()} Blender ${mode}${file ? ` ${file}` : ""} ===\n`);
  const keep = (d: Buffer) => { try { appendFileSync(logFile, d); } catch { /* logging only */ } };
  proc.stdout.on("data", keep);
  proc.stderr.on("data", keep);
  let timer: NodeJS.Timeout | undefined;
  const port = await new Promise<number>((res, rej) => {
    let out = "";
    const onData = (d: Buffer) => {
      out += d;
      for (const line of String(d).split("\n")) if (line.trim()) log?.(line);
      const m = /LORANZE_BRIDGE_READY port=(\d+)/.exec(out);
      if (m) res(Number(m[1]));
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", (d: Buffer) => log?.(String(d)));
    proc.once("exit", (code) => rej(new Error(`Blender exited (${code}) before the bridge started:\n${out.slice(-800)}`)));
    timer = setTimeout(() => rej(new Error("Blender took too long to start the bridge")), 120_000);
  }).finally(() => clearTimeout(timer));
  const client = await BridgeClient.open(port, token);
  let stopping = false;
  proc.once("exit", (code) => { client.close(); if (!stopping) onExit?.(code); });
  return {
    client, mode, port, pid: proc.pid, mcpPort,
    async stop() {
      stopping = true;
      try { await client.call("shutdown", {}, 10_000); } catch { /* already gone */ }
      client.close();
      if (mode === "shown") proc.kill("SIGTERM");   // the window has its own loop: close it
      await new Promise<void>((r) => { if (proc.exitCode !== null) r(); else proc.once("exit", () => r()); });
    },
  };
}
