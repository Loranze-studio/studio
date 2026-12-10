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
/** The Story stage's brief: a conversation about the video, with no tools (Loranze writes the board from its answer). */
export const STORY_BRIEF = readFileSync(path.join(HERE, "story-brief.md"), "utf8");
/** The wizard's first step: finding the topic, with web search. */
export const TOPIC_BRIEF = readFileSync(path.join(HERE, "topic-brief.md"), "utf8");
/** "Surprise me": ideas for a new project from what's trending, with web search; no project yet. */
export const IDEAS_BRIEF = readFileSync(path.join(HERE, "ideas-brief.md"), "utf8");
/** The Characters stage's brief: designing each cast member's look (Loranze builds them from the answer). */
export const CAST_BRIEF = readFileSync(path.join(HERE, "cast-brief.md"), "utf8");
/** What a turn is for: the shot (BlenderMCP's tools), the story, the topic search, the characters' looks, or ideas for a new project. */
export type Mode = "blender" | "story" | "topic" | "cast" | "ideas";
const BRIEFS: Record<Mode, string> = { blender: BRIEF, story: STORY_BRIEF, topic: TOPIC_BRIEF, cast: CAST_BRIEF, ideas: IDEAS_BRIEF };
/** The only tools a topic turn has: searching and reading the web. */
const WEB_TOOLS = ["WebSearch", "WebFetch"];
export const BLENDERMCP_DIR = path.resolve(HERE, "../../vendor/blender-mcp");
/** uv runs BlenderMCP's server from its own locked project; its environment lives in ~/Loranze/.runtime. */
const UV = [process.env.LORANZE_UV, path.join(homedir(), ".local/bin/uv"), "/opt/homebrew/bin/uv", "/usr/local/bin/uv"].find((p) => p && existsSync(p)) ?? "uv";
export const blenderMcpEnv = (port: number) => ({
  BLENDER_HOST: "localhost", BLENDER_PORT: String(port),
  DISABLE_TELEMETRY: "true",   // BlenderMCP's anonymous usage record: off in Loranze
  UV_PROJECT_ENVIRONMENT: path.join(process.env.LORANZE_HOME || path.join(homedir(), "Loranze"), ".runtime", "blender-mcp-env"),
  PATH: process.env.PATH ?? "",
});
export const blenderMcpServer = (port: number) => ({ command: UV, args: ["run", "--quiet", "--frozen", "--project", BLENDERMCP_DIR, "mcp-for-blender"], env: blenderMcpEnv(port) });

/** Install BlenderMCP's server's few Python packages ahead of the first turn (quick when already done). */
export function prepareBlenderMcp(): Promise<boolean> {
  return new Promise((res) => {
    const p = spawn(UV, ["sync", "--quiet", "--frozen", "--project", BLENDERMCP_DIR], { env: { ...process.env, ...blenderMcpEnv(0) }, stdio: "ignore" });
    p.on("error", () => res(false));
    p.on("close", (code) => res(code === 0));
  });
}

/**
 * What a piece of Blender code does, in a few words: its first comment if it has one ("# Wat walks to the chest"),
 * else a guess from what it calls; "Working in Blender" when it can't tell.
 */
export function blenderStep(code: string): string {
  const said = /^[ \t]*#[ \t]*([A-Za-z][^\n]{3,})$/m.exec(code)?.[1]?.trim().replace(/[-=#:.\s]+$/, "");
  if (said && !/^(-\*-|!|noqa|type:|pylint)/.test(said)) return said.length > 70 ? `${said.slice(0, 69)}…` : said[0]!.toUpperCase() + said.slice(1);
  const guess: [RegExp, string][] = [
    [/\.tour\(|camera.*(keyframe|location)|lens\s*=/i, "Moving the camera"],
    [/\.walk\(|\.reach\(|\.gesture|\.pose\(/, "Acting the characters"],
    [/face|mouth|blink|eyes?\b/i, "Animating faces"],
    [/render\.(render|filepath)|\.look\(/, "Looking at the shot"],
    [/light|world\.node|sun\b/i, "Lighting the shot"],
    [/keyframe_insert|fcurve|animation_data/, "Setting keyframes"],
    [/primitive_|bmesh|modifiers\.new|materials\.new/, "Building something"],
  ];
  return guess.find(([re]) => re.test(code))?.[1] ?? "Working in Blender";
}

/** Steps in plain words, for the screen (BlenderMCP's tools). */
type ToolInput = { query?: string; url?: string; [k: string]: unknown };
const SAY: Record<string, (a: ToolInput) => string> = {
  get_scene_info: () => "Reading the scene", look: () => "Looking at the shot", execute_blender_code: (a) => blenderStep(String(a.code ?? "")),
  search_assets: (a) => `Looking for ${a.query ?? "assets"}`, import_asset: () => "Bringing in an asset", generate_3d: () => "Making a 3D model",
  generate_image: () => "Making an image", generate_video: () => "Making a video", generate_gaussian_world: () => "Making a world",
  get_addon_status: () => "Checking Blender",
  WebSearch: (a) => `Searching the web: ${a.query ?? ""}`,
  WebFetch: (a) => { try { return `Reading ${new URL(String(a.url)).hostname.replace(/^www\./, "")}`; } catch { return "Reading a page"; } },
};

/** The style's own brief (styles/<style>/director.md), added after Loranze's, if the project has a style. */
export const STYLES_DIR = path.resolve(HERE, "../../styles");
/** The video type's brief (formats/<type>/story.md, director.md…), added after the style's: the type shapes the
 * story and the shots, the style the look. */
export const FORMATS_DIR = path.resolve(HERE, "../../formats");
export function formatBrief(type: string | null | undefined, mode: Mode = "blender") {
  if (!type || !/^[a-z0-9-]+$/.test(type)) return "";
  const f = path.join(FORMATS_DIR, type, ({ blender: "director.md", cast: "characters.md" } as Partial<Record<Mode, string>>)[mode] ?? "story.md");
  return existsSync(f) ? `\n\n# This video's type\n\n${readFileSync(f, "utf8")}` : "";
}
export function styleBrief(style: string | null | undefined, mode: Mode = "blender") {
  if (!style || !/^[a-z0-9-]+$/.test(style)) return "";
  const f = path.join(STYLES_DIR, style, ({ blender: "director.md", cast: "characters.md" } as Partial<Record<Mode, string>>)[mode] ?? "story.md");
  // {{style_dir}}: where the style's own files are (its kit, its templates), so the brief can tell the AI to load them
  const brief = existsSync(f) ? `\n\n# This project's style\n\n${readFileSync(f, "utf8").replaceAll("{{style_dir}}", path.join(STYLES_DIR, style))}` : "";
  return brief + designBrief(style);
}

/** A style's design language (styles/<style>/design.json): what every video in it is made of, as measured numbers
 *  (voice pace, edit, camera, captions, look, sound, characters, world). Every stage sees it, so a style is absorbed
 *  by dropping its files in, never by changing Loranze. */
export function designBrief(style: string) {
  const f = path.join(STYLES_DIR, style, "design.json");
  if (!existsSync(f)) return "";
  try {
    const d = JSON.parse(readFileSync(f, "utf8"));
    delete d.about;
    delete d.references;
    return `\n\n# This style's design language (measured from its reference videos: match these numbers)\n\n${JSON.stringify(d, null, 1)}`;
  } catch { return ""; }
}

/** What went wrong in a turn, for later: ~/Loranze/logs/ai.log */
function logAi(cwd: string, text: string) {
  try {
    const dir = path.join(process.env.LORANZE_HOME || path.join(homedir(), "Loranze"), "logs");
    mkdirSync(dir, { recursive: true });
    appendFileSync(path.join(dir, "ai.log"), `\n=== ${new Date().toISOString()} ${path.basename(cwd)} ===\n${text}\n`);
  } catch { /* logging only */ }
}

/**
 * `mode`: "blender" (the shot, with BlenderMCP's tools), "story" (the Story stage: only web search and reading pages,
 * to get the facts right; it answers in words and a `loranze-story` block) or "topic" (the new-video wizard's first
 * step: the same, plus web search and reading pages, to find what's doing well) or "cast" (the Characters stage: no
 * tools; it answers in words and a `loranze-cast` block of looks, which Loranze builds). Both resume the project's one session, so
 * what was decided in the story is remembered when the shots are built.
 */
/**
 * Claude Code's word on the plan's limits (the 5-hour and weekly windows), when its stream carries one: the latest
 * is kept in ~/Loranze/.state/claude-limits.json for Connections. Only what the stream said; nothing is asked for.
 */
function keepLimits(j: unknown) {
  try {
    const dir = path.join(process.env.LORANZE_HOME || path.join(homedir(), "Loranze"), ".state");
    mkdirSync(dir, { recursive: true });
    writeFileSync(path.join(dir, "claude-limits.json"), JSON.stringify({ at: new Date().toISOString(), said: j }, null, 2));
  } catch { /* only a note */ }
}

/** What a turn used (the same shape as @loranze/core's AiUsage): from Claude Code's final `result`. */
export interface Usage {
  input: number; output: number; cacheRead: number; cacheWrite: number; webSearches: number; turns: number; apiMs: number; usd: number;
  models: Record<string, { input: number; output: number; cacheRead: number; cacheWrite: number; usd: number }>;
  tools: Record<string, number>;
}
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
/** Claude Code's `result` line → Usage. `usage` is the main model's; `modelUsage` has every model it used. */
export function usageOf(j: any, tools: Record<string, number>): Usage {
  const u = j?.usage ?? {}, models: Usage["models"] = {};
  for (const [name, m] of Object.entries<any>(j?.modelUsage ?? {})) {
    models[name] = { input: num(m?.inputTokens), output: num(m?.outputTokens), cacheRead: num(m?.cacheReadInputTokens), cacheWrite: num(m?.cacheCreationInputTokens), usd: num(m?.costUSD) };
  }
  const all = Object.values(models);
  const sum = (k: "input" | "output" | "cacheRead" | "cacheWrite") => all.reduce((a, m) => a + m[k], 0);
  return {
    // every model's tokens when Claude Code lists them (the main model's `usage` undercounts helpers), else `usage`
    input: all.length ? sum("input") : num(u.input_tokens),
    output: all.length ? sum("output") : num(u.output_tokens),
    cacheRead: all.length ? sum("cacheRead") : num(u.cache_read_input_tokens),
    cacheWrite: all.length ? sum("cacheWrite") : num(u.cache_creation_input_tokens),
    webSearches: num(u.server_tool_use?.web_search_requests) || Object.values<any>(j?.modelUsage ?? {}).reduce((a, m) => a + num(m?.webSearchRequests), 0),
    turns: num(j?.num_turns), apiMs: num(j?.duration_api_ms), usd: num(j?.total_cost_usd), models, tools: { ...tools },
  };
}

/** What one turn tells as it goes. */
export type TurnEvent =
  | { type: "step"; tool: string; input: unknown; say: string }
  | { type: "text"; text: string }
  | { type: "done"; text: string; cost?: number; ms: number; turns?: number; usage?: Usage }
  | { type: "error"; message: string; limit?: boolean; stopped?: boolean };

export interface TurnOptions {
  cwd: string;
  prompt: string;
  /** BlenderMCP's add-on port (blender mode only) */
  blenderPort?: number;
  onEvent: (ev: TurnEvent) => void;
  style?: string | null;
  /** the video's type (formats/<id>): its rules for the story and the shots */
  videoType?: string | null;
  mode?: Mode;
  claude?: string;
  model?: string;
}
/** A running turn: `stop` ends it early. */
export interface Turn { stop(): void }

/**
 * Run a turn. `onEvent` hears its steps, its words as they come, and then one `done` or `error`.
 */
export function runTurn({ cwd, prompt, blenderPort, onEvent, style, videoType, mode = "blender", claude = process.env.LORANZE_CC_BIN || "claude", model = process.env.LORANZE_MODEL || "opus" }: TurnOptions): Turn {
  const agentDir = path.join(cwd, "agent");
  mkdirSync(agentDir, { recursive: true });
  const sessionFile = path.join(agentDir, "session");
  const session = existsSync(sessionFile) ? readFileSync(sessionFile, "utf8").trim() : null;
  const sessionId = session || randomUUID();
  if (!session) writeFileSync(sessionFile, sessionId);
  if (!BRIEFS[mode]) throw new Error(`no AI mode ${mode}`);
  const blender = mode === "blender", web = mode === "topic" || mode === "ideas" || mode === "story";
  const mcp = JSON.stringify({ mcpServers: blender ? { blender: blenderMcpServer(blenderPort ?? 0) } : {} });
  const args = ["-p", "--output-format", "stream-json", "--verbose", "--model", model,
    "--mcp-config", mcp, "--strict-mcp-config", "--tools", web ? WEB_TOOLS.join(",") : "",
    ...(blender ? ["--allowedTools", "mcp__blender"] : web ? ["--allowedTools", ...WEB_TOOLS] : []),
    "--permission-mode", "dontAsk", "--setting-sources", "", "--append-system-prompt", BRIEFS[mode] + styleBrief(style, mode) + formatBrief(videoType, mode),
    ...(session ? ["--resume", sessionId] : ["--session-id", sessionId])];
  const env = { ...process.env };
  for (const k of Object.keys(env)) if (k.startsWith("ANTHROPIC_")) delete env[k];   // the subscription, never a key
  const t0 = Date.now();
  const child = spawn(claude, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
  child.stdin.end(prompt);
  let buf = "", err = "", ended = false, said = "", stopped = false;
  const tools: Record<string, number> = {};
  const end = (ev: TurnEvent) => { if (!ended) { ended = true; onEvent(ev); } };
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    buf += d;
    for (let i = buf.indexOf("\n"); i >= 0; i = buf.indexOf("\n")) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1);
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (typeof j.type === "string" && j.type.includes("rate_limit")) keepLimits(j);
      if (j.type === "assistant") {
        for (const b of j.message?.content ?? []) {
          if (b.type === "tool_use") {
            const tool = String(b.name).replace(/^mcp__blender__/, "");
            tools[tool] = (tools[tool] ?? 0) + 1;
            onEvent({ type: "step", tool, input: b.input, say: (SAY[tool] ?? (() => tool))(b.input ?? {}) });
          } else if (b.type === "text" && b.text.trim()) { said = b.text; onEvent({ type: "text", text: b.text }); }
        }
      } else if (j.type === "result") {
        const text = String(j.result ?? "");
        if (j.is_error) end({ type: "error", message: text || "Claude Code stopped.", limit: /limit|quota|resets/i.test(text) });
        else end({ type: "done", text, cost: j.total_cost_usd, ms: Date.now() - t0, turns: j.num_turns, usage: usageOf(j, tools) });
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
