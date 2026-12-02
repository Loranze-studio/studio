// SPDX-License-Identifier: GPL-3.0-or-later
// One AI turn: the user's own Claude Code (claude -p, on their subscription: no API key is passed), with only
// BlenderMCP's tools (vendor/blender-mcp: its MCP server, talking to its add-on in Loranze's Blender) and Loranze's
// brief. One Claude session per project, resumed every turn, so it remembers.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BRIEF = readFileSync(path.join(HERE, "brief.md"), "utf8");
export const BLENDERMCP_DIR = path.resolve(HERE, "../../vendor/blender-mcp");
/** uv runs BlenderMCP's server from its own locked project; its environment lives in ~/Loranze/.runtime. */
const UV = [process.env.LORANZE_UV, path.join(homedir(), ".local/bin/uv"), "/opt/homebrew/bin/uv", "/usr/local/bin/uv"].find((p) => p && existsSync(p)) ?? "uv";
export const blenderMcpEnv = (port) => ({
  BLENDER_HOST: "localhost", BLENDER_PORT: String(port),
  DISABLE_TELEMETRY: "true",   // BlenderMCP's anonymous usage record: off in Loranze
  UV_PROJECT_ENVIRONMENT: path.join(process.env.LORANZE_HOME || path.join(homedir(), "Loranze"), ".runtime", "blender-mcp-env"),
  PATH: process.env.PATH ?? "",
});
export const blenderMcpServer = (port) => ({ command: UV, args: ["run", "--quiet", "--frozen", "--project", BLENDERMCP_DIR, "mcp-for-blender"], env: blenderMcpEnv(port) });

/** Install BlenderMCP's server's few Python packages ahead of the first turn (quick when already done). */
export function prepareBlenderMcp() {
  return new Promise((res) => {
    const p = spawn(UV, ["sync", "--quiet", "--frozen", "--project", BLENDERMCP_DIR], { env: { ...process.env, ...blenderMcpEnv(0) }, stdio: "ignore" });
    p.on("error", () => res(false));
    p.on("close", (code) => res(code === 0));
  });
}

/** Steps in plain words, for the screen (BlenderMCP's tools). */
const SAY = {
  get_scene_info: () => "Reading the scene", look: () => "Looking at the shot", execute_blender_code: () => "Working in Blender",
  search_assets: (a) => `Looking for ${a.query ?? "assets"}`, import_asset: () => "Bringing in an asset", generate_3d: () => "Making a 3D model",
  generate_image: () => "Making an image", generate_video: () => "Making a video", generate_gaussian_world: () => "Making a world",
  get_addon_status: () => "Checking Blender",
};

/**
 * Run a turn. `onEvent` hears {type: "step", tool, input, say} | {type: "text", text} | {type: "done", text, cost, ms}
 * | {type: "error", message, limit}. Returns { stop } to end it early.
 */
/** The style's own brief (styles/<style>/director.md), added after Loranze's, if the project has a style. */
export const STYLES_DIR = path.resolve(HERE, "../../styles");
export function styleBrief(style) {
  if (!style || !/^[a-z0-9-]+$/.test(style)) return "";
  const f = path.join(STYLES_DIR, style, "director.md");
  return existsSync(f) ? `\n\n# This project's style\n\n${readFileSync(f, "utf8")}` : "";
}

/** What went wrong in a turn, for later: ~/Loranze/logs/ai.log */
function logAi(cwd, text) {
  try {
    const dir = path.join(process.env.LORANZE_HOME || path.join(homedir(), "Loranze"), "logs");
    mkdirSync(dir, { recursive: true });
    appendFileSync(path.join(dir, "ai.log"), `\n=== ${new Date().toISOString()} ${path.basename(cwd)} ===\n${text}\n`);
  } catch { /* logging only */ }
}

export function runTurn({ cwd, prompt, blenderPort, onEvent, style, claude = process.env.LORANZE_CC_BIN || "claude", model = process.env.LORANZE_MODEL || "opus" }) {
  const agentDir = path.join(cwd, "agent");
  mkdirSync(agentDir, { recursive: true });
  const sessionFile = path.join(agentDir, "session");
  const session = existsSync(sessionFile) ? readFileSync(sessionFile, "utf8").trim() : null;
  const sessionId = session || randomUUID();
  if (!session) writeFileSync(sessionFile, sessionId);
  const mcp = JSON.stringify({ mcpServers: { blender: blenderMcpServer(blenderPort) } });
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--model", model,
    "--mcp-config", mcp, "--strict-mcp-config", "--tools", "", "--allowedTools", "mcp__blender",
    "--permission-mode", "dontAsk", "--setting-sources", "", "--append-system-prompt", BRIEF + styleBrief(style),
    ...(session ? ["--resume", sessionId] : ["--session-id", sessionId])];
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("ANTHROPIC_")) delete env[k];   // the subscription, never a key
  const t0 = Date.now();
  const child = spawn(claude, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.end(prompt);
  let buf = "", err = "", ended = false, said = "", stopped = false;
  const end = (ev) => { if (!ended) { ended = true; onEvent(ev); } };
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    buf += d;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (j.type === "assistant") {
        for (const b of j.message?.content ?? []) {
          if (b.type === "tool_use") {
            const tool = String(b.name).replace(/^mcp__blender__/, "");
            onEvent({ type: "step", tool, input: b.input, say: (SAY[tool] ?? (() => tool))(b.input ?? {}) });
          } else if (b.type === "text" && b.text.trim()) { said = b.text; onEvent({ type: "text", text: b.text }); }
        }
      } else if (j.type === "result") {
        const text = String(j.result ?? "");
        if (j.is_error) end({ type: "error", message: text || "Claude Code stopped.", limit: /limit|quota|resets/i.test(text) });
        else end({ type: "done", text, cost: j.total_cost_usd, ms: Date.now() - t0, turns: j.num_turns });
      }
    }
  });
  child.stderr.setEncoding("utf8");
  child.stderr.on("data", (d) => { err += d; });
  child.on("error", () => end({ type: "error", message: "Claude Code couldn't be started. Is it installed and signed in?" }));
  child.on("close", (code, signal) => {
    if (stopped && !said) return end({ type: "error", stopped: true, message: "Stopped. Anything it had already changed is kept: Undo puts it back." });
    if (!ended && !stopped && (code !== 0 || signal)) logAi(cwd, `Claude Code ended (code ${code}, signal ${signal}) without its final result.\n${err.trim()}`);
    if (code === 0 || said) return end({ type: "done", text: said, ms: Date.now() - t0 });   // it had answered: the turn is done
    end({ type: "error", message: err.trim().slice(0, 400) || `Claude Code stopped unexpectedly${signal ? ` (${signal})` : code != null ? ` (exit ${code})` : ""}. Your change, if any, was kept: Undo puts it back.` });
  });
  return { stop: () => { stopped = true; child.kill("SIGTERM"); } };
}
