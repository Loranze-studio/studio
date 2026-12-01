// SPDX-License-Identifier: GPL-3.0-or-later
// Start Blender with the Loranze bridge, hidden (no window, the default) or shown (Blender's own window), and connect.
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BridgeClient } from "./client.mjs";
import { findBlender } from "./find.mjs";

/** The repo's blender/ folder: the add-on and the hidden-mode start script. */
export const BLENDER_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../blender");

/**
 * @param {{ file?: string, mode?: "hidden" | "shown", blender?: string, log?: (line: string) => void }} opts
 * @returns {Promise<{ client: BridgeClient, mode: string, port: number, pid: number, stop: () => Promise<void> }>}
 */
export async function launch({ file, mode = "hidden", blender, log } = {}) {
  const bin = blender ?? (await findBlender())?.bin;
  if (!bin) throw new Error("Blender wasn't found. Install Blender 4.5 LTS, or set LORANZE_BLENDER.");
  const token = randomBytes(24).toString("hex");
  const args = mode === "hidden"
    ? ["--background", ...(file ? [file] : []), "--factory-startup", "--python", path.join(BLENDER_DIR, "bridge_main.py"), "--", "--port", "0", "--token", token]
    // shown: the user's own Blender window; the add-on is loaded from this repo for this session only
    : [...(file ? [file] : []), "--python-expr",
       `import sys; sys.path.insert(0, ${JSON.stringify(BLENDER_DIR)}); import loranze_bridge; loranze_bridge.register()`];
  const env = { ...process.env, LORANZE_BRIDGE_PORT: "0", LORANZE_BRIDGE_TOKEN: token };
  const proc = spawn(bin, args, { env, stdio: ["ignore", "pipe", "pipe"] });
  let timer;
  const port = await new Promise((res, rej) => {
    let out = "";
    const onData = (d) => {
      out += d;
      for (const line of String(d).split("\n")) if (line.trim()) log?.(line);
      const m = /LORANZE_BRIDGE_READY port=(\d+)/.exec(out);
      if (m) res(Number(m[1]));
    };
    proc.stdout.on("data", onData);
    proc.stderr.on("data", (d) => log?.(String(d)));
    proc.once("exit", (code) => rej(new Error(`Blender exited (${code}) before the bridge started:\n${out.slice(-800)}`)));
    timer = setTimeout(() => rej(new Error("Blender took too long to start the bridge")), 120_000);
  }).finally(() => clearTimeout(timer));
  const client = await BridgeClient.open(port, token);
  return {
    client, mode, port, pid: proc.pid,
    async stop() {
      try { await client.call("shutdown", {}, 10_000); } catch { /* already gone */ }
      client.close();
      if (mode === "shown") proc.kill("SIGTERM");   // the window has its own loop: close it
      await new Promise((r) => (proc.exitCode !== null ? r() : proc.once("exit", r)));
    },
  };
}
