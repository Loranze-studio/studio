// SPDX-License-Identifier: GPL-3.0-or-later
// One AI turn: the user's own Claude Code (claude -p, on their subscription: no API key is passed), with only the
// Loranze tools (MCP) and Loranze's brief. One Claude session per project, resumed every turn, so it remembers.
import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const BRIEF = readFileSync(path.join(HERE, "brief.md"), "utf8");
export const MCP_SERVER = path.resolve(HERE, "../mcp/server.mjs");

/** Steps in plain words, for the screen. */
const SAY = {
  scene: () => "Reading the scene", look: () => "Looking at the shot", set: (a) => `Changing ${a.id}`, frame: (a) => `Going to frame ${a.frame}`,
  key: (a) => `Keying ${a.id} at frame ${a.frame}`, unkey: (a) => `Removing ${a.id}'s keys at frame ${a.frame}`, move_key: (a) => `Moving ${a.id}'s keys`,
  add: (a) => `Adding a ${a.kind}`, duplicate: (a) => `Duplicating ${a.id}`, delete: (a) => `Deleting ${a.id}`, length: () => "Changing the shot's length",
  python: () => "Working in Blender",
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

export function runTurn({ cwd, prompt, mcpEnv, onEvent, style, claude = process.env.LORANZE_CC_BIN || "claude", model = process.env.LORANZE_MODEL || "opus" }) {
  const agentDir = path.join(cwd, "agent");
  mkdirSync(agentDir, { recursive: true });
  const sessionFile = path.join(agentDir, "session");
  const session = existsSync(sessionFile) ? readFileSync(sessionFile, "utf8").trim() : null;
  const sessionId = session || randomUUID();
  if (!session) writeFileSync(sessionFile, sessionId);
  const mcp = JSON.stringify({ mcpServers: { loranze: { command: process.execPath, args: [MCP_SERVER], env: mcpEnv } } });
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--model", model,
    "--mcp-config", mcp, "--strict-mcp-config", "--tools", "", "--allowedTools", "mcp__loranze",
    "--permission-mode", "dontAsk", "--setting-sources", "", "--append-system-prompt", BRIEF + styleBrief(style),
    ...(session ? ["--resume", sessionId] : ["--session-id", sessionId])];
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("ANTHROPIC_")) delete env[k];   // the subscription, never a key
  const t0 = Date.now();
  const child = spawn(claude, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.end(prompt);
  let buf = "", err = "", ended = false;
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
            const tool = String(b.name).replace(/^mcp__loranze__/, "");
            onEvent({ type: "step", tool, input: b.input, say: (SAY[tool] ?? (() => tool))(b.input ?? {}) });
          } else if (b.type === "text" && b.text.trim()) onEvent({ type: "text", text: b.text });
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
  child.on("close", (code) => end(code === 0 ? { type: "done", text: "", ms: Date.now() - t0 } : { type: "error", message: err.trim().slice(0, 400) || `Claude Code stopped (${code}).` }));
  return { stop: () => child.kill("SIGTERM") };
}
