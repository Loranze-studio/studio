// SPDX-License-Identifier: GPL-3.0-or-later
// Connections: is everything Loranze works with there and working? Each check says ok / warn / error / off, in a
// line a person can act on, with the details behind it. Checked when asked (Mission Control's Connections page),
// never in the background. Nothing private leaves the machine: Claude Code's account shows its plan and sign-in
// method, never the email; ElevenLabs' key is never shown, only whether it is set.
import { execFile } from "node:child_process";
import { existsSync, readFileSync, statSync, statfsSync } from "node:fs";
import { connect } from "node:net";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { BLENDERMCP_DIR } from "@loranze/agent";
import { key, voiceConfigured } from "@loranze/audio";
import { findBlender, RECOMMENDED } from "@loranze/blender";
import { home } from "./projects.ts";
import { engineInfo } from "./shots.ts";
import { ytdlp } from "./trends.ts";
import type { Check, CheckState, Connections } from "./types.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const started = Date.now();

/** Run a program, its output or null (never throws). */
function run(bin: string, args: string[], timeout = 8000): Promise<string | null> {
  return new Promise((res) => {
    execFile(bin, args, { timeout, env: { ...process.env, NO_COLOR: "1" } }, (err, out) => res(err ? null : String(out)));
  });
}
const check = (id: string, name: string, state: CheckState, summary: string, details: [string, string][], fix?: string): Check =>
  ({ id, name, state, summary, details: details.filter(([, v]) => v !== ""), ...(fix ? { fix } : {}) });
const ago = (ms: number) => { const s = Math.round(ms / 1000); return s < 90 ? `${s} s` : s < 5400 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`; };
const size = (b: number) => (b > 1e9 ? `${(b / 1e9).toFixed(1)} GB` : `${Math.round(b / 1e6)} MB`);
const fileSize = (f: string) => { try { return size(statSync(f).size); } catch { return "none yet"; } };
const version = (f: string, re: RegExp) => { try { return re.exec(readFileSync(f, "utf8"))?.[1] ?? ""; } catch { return ""; } };
/** Is something listening on this port (BlenderMCP's add-on)? */
function listening(port: number): Promise<boolean> {
  return new Promise((res) => {
    const s = connect({ host: "127.0.0.1", port }, () => { s.end(); res(true); });
    s.setTimeout(1500, () => { s.destroy(); res(false); });
    s.on("error", () => res(false));
  });
}

async function claudeCode(): Promise<Check> {
  const bin = process.env.LORANZE_CC_BIN || "claude", model = process.env.LORANZE_MODEL || "opus";
  const v = await run(bin, ["--version"]);
  if (!v) return check("claude", "Claude Code", "error", "Not found: Loranze AI can't run.", [["Looked for", bin]], "Install Claude Code (claude.com/claude-code), then sign in with `claude`.");
  let auth: Record<string, unknown> = {};
  try { auth = JSON.parse((await run(bin, ["auth", "status", "--json"])) ?? "{}"); } catch { /* an older Claude Code */ }
  const signedIn = auth.loggedIn === true;
  // the plan's limits, as the last AI turn's stream reported them (Loranze doesn't ask: it only keeps what was said)
  let limits = "";
  try {
    const l = JSON.parse(readFileSync(path.join(home(), ".state", "claude-limits.json"), "utf8")) as { at: string; said: { rate_limit_info?: Record<string, unknown> } };
    const i = l.said?.rate_limit_info ?? {};
    const u = typeof i.utilization === "number" ? i.utilization : null;   // a share (0–1) or a percentage
    const pct = u === null ? "" : ` · ${Math.round(u <= 1 ? u * 100 : u)}% used`;
    const resets = typeof i.resetsAt === "number" ? ` · resets ${new Date((i.resetsAt as number) * 1000).toLocaleString("en-GB")}` : "";
    limits = `${String(i.status ?? "reported")}${i.rateLimitType ? ` (${String(i.rateLimitType).replace(/_/g, " ")})` : ""}${pct}${resets} · as of ${new Date(l.at).toLocaleString("en-GB")}`;
  } catch { /* no AI turn has reported its limits yet */ }
  const expires = typeof auth.loginExpiresAt === "string" || typeof auth.loginExpiresAt === "number" ? new Date(auth.loginExpiresAt as string).toLocaleString("en-GB") : "";
  const plan = [...new Set([auth.subscriptionType, auth.planTier].filter((x): x is string => typeof x === "string" && !!x).map((x) => x[0]!.toUpperCase() + x.slice(1)))].join(" · ");
  return check("claude", "Claude Code", signedIn ? "ok" : "error", signedIn ? `Signed in${plan ? ` (${plan})` : ""}: Loranze AI runs on your subscription.` : "Not signed in: Loranze AI can't run.", [
    ["Version", v.trim().split("\n")[0]!],
    ["Signed in with", String(auth.authMethod ?? "")],
    ["Plan", plan],
    ["Sign-in expires", expires],
    ["Model Loranze uses", model],
    ["Plan limits", limits || "shown after the next AI turn"],
    ["API key", "never used: Loranze removes ANTHROPIC_* from the AI's environment"],
    ["Where", bin],
  ], signedIn ? undefined : "Run `claude` in Terminal and sign in, then check again.");
}

async function blender(): Promise<Check[]> {
  const e = engineInfo();
  const found = await findBlender().catch(() => null);
  const installed = found ? [["Installed", `${found.version.text} (Loranze is tested on ${RECOMMENDED})`], ["Where", found.bin]] as [string, string][] : [];
  if (!e.bridge) {
    const b = check("blender", "Blender", found ? "off" : "error", found ? "Installed, not running." : "Not found.", installed, found ? undefined : `Install Blender ${RECOMMENDED}, or set LORANZE_BLENDER to where it is.`);
    return [b, check("bridge", "Loranze bridge", "off", "Not connected: Blender isn't running.", [])];
  }
  const t0 = Date.now();
  let ping: { bridge?: unknown; blender?: string; background?: boolean } | null = null, err = "";
  try { ping = await e.bridge.client.call("ping", {}, 4000); } catch (x) { err = (x as Error).message; }
  const ms = Date.now() - t0;
  const open = e.view?.project ? `${e.view.project}${e.view.shot ? ` / ${e.view.shot}` : ""}` : "your projects";
  const b = check("blender", "Blender", ping ? "ok" : "warn", ping ? `Blender ${ping.blender} is running.` : "Running, but not answering.", [
    ["Version", ping?.blender ?? found?.version.text ?? ""],
    ["Running for", e.since ? ago(Date.now() - e.since) : ""],
    ["Window", e.mode === "hidden" ? "none (rendering in the background)" : e.hub ? "Loranze's window" : "its own window"],
    ["Showing", open],
    ["Held by", e.held ?? "nothing"],
    ["Process", String(e.bridge.pid ?? "")],
    ...installed.filter(([k]) => k === "Where"),
  ]);
  const ver = Array.isArray(ping?.bridge) ? (ping!.bridge as number[]).join(".") : String(ping?.bridge ?? "");
  const br = check("bridge", "Loranze bridge", !ping ? "error" : ms > 1500 ? "warn" : "ok",
    !ping ? `Not answering${err ? `: ${err}` : ""}.` : ms > 1500 ? `Slow: ${ms} ms to answer (Blender is busy).` : `Answering in ${ms} ms.`, [
      ["Answer time", ping ? `${ms} ms` : ""],
      ["Protocol", ver ? `version ${ver}` : ""],
      ["Port", `${e.bridge.port} (this Mac only, with a token)`],
      ["Studio panels listening", String(e.listeners)],
    ], ping ? undefined : "Blender may be busy (a render or a big file). If it stays like this, quit Loranze and start it again.");
  return [b, br];
}

async function blenderMcp(): Promise<Check> {
  const e = engineInfo(), port = e.bridge?.mcpPort ?? null;
  const ver = version(path.join(BLENDERMCP_DIR, "pyproject.toml"), /^version\s*=\s*"([^"]+)"/m);
  const env = path.join(home(), ".runtime", "blender-mcp-env");
  const uv = [process.env.LORANZE_UV, path.join(homedir(), ".local/bin/uv"), "/opt/homebrew/bin/uv", "/usr/local/bin/uv"].find((p) => p && existsSync(p)) ?? "";
  const ready = existsSync(env);
  const up = port ? await listening(port) : false;
  const state: CheckState = !e.bridge ? "off" : !uv ? "error" : !up ? "warn" : "ok";
  return check("blendermcp", "BlenderMCP (Loranze AI's hands)", state,
    !e.bridge ? "Waits for Blender." : !uv ? "uv isn't installed: the AI's tools can't start." : !up ? "Its add-on isn't listening in Blender." : "Ready: the AI can work in Blender.", [
      ["Version", ver ? `${ver} (pinned, its self-update off)` : ""],
      ["Add-on port", port ? `${port}${up ? "" : " (not listening)"}` : ""],
      ["Its Python packages", ready ? "installed" : "not yet (installed before the first AI turn)"],
      ["uv", uv || "not found"],
      ["Telemetry", "off"],
    ], !uv ? "Install uv (docs.astral.sh/uv), then start Loranze again." : undefined);
}

async function elevenLabs(): Promise<Check> {
  if (!voiceConfigured()) return check("elevenlabs", "ElevenLabs (voices)", "off", "Not set up: voices can't be recorded.", [], "Add ELEVENLABS_API_KEY to ~/Loranze/.env (no restart needed).");
  try {
    const ctl = AbortSignal.timeout(6000);
    const r = await fetch("https://api.elevenlabs.io/v1/user/subscription", { headers: { "xi-api-key": key("ELEVENLABS_API_KEY") }, signal: ctl });
    if (r.status === 401) return check("elevenlabs", "ElevenLabs (voices)", "error", "The key was refused.", [["Key", "set, but not accepted"]], "Check ELEVENLABS_API_KEY in ~/Loranze/.env.");
    if (!r.ok) return check("elevenlabs", "ElevenLabs (voices)", "warn", `Set up, but it answered ${r.status}.`, [["Key", "set (not shown)"]]);
    const j = await r.json() as { tier?: string; character_count?: number; character_limit?: number; next_character_count_reset_unix?: number; status?: string };
    const used = j.character_count ?? 0, limit = j.character_limit ?? 0, left = Math.max(0, limit - used);
    const low = limit > 0 && left / limit < 0.1;
    return check("elevenlabs", "ElevenLabs (voices)", low ? "warn" : "ok", low ? `Nearly out: ${left.toLocaleString("en-GB")} characters left this month.` : `Connected: ${left.toLocaleString("en-GB")} characters left.`, [
      ["Plan", String(j.tier ?? "")],
      ["Characters used", limit ? `${used.toLocaleString("en-GB")} of ${limit.toLocaleString("en-GB")}` : ""],
      ["Resets", j.next_character_count_reset_unix ? new Date(j.next_character_count_reset_unix * 1000).toLocaleDateString("en-GB") : ""],
      ["Key", "set (not shown)"],
    ]);
  } catch (x) {
    return check("elevenlabs", "ElevenLabs (voices)", "warn", "Set up, but couldn't be reached.", [["Key", "set (not shown)"], ["Error", (x as Error).message]], "Check the internet connection.");
  }
}

function core(port: number): Check {
  let free = "";
  try { const s = statfsSync(home()); free = size(s.bavail * s.bsize); } catch { /* not on this system */ }
  const lowDisk = (() => { try { const s = statfsSync(home()); return s.bavail * s.bsize < 5e9; } catch { return false; } })();
  return check("core", "Loranze", lowDisk ? "warn" : "ok", lowDisk ? `Running, but the disk is nearly full (${free} free).` : `Running for ${ago(Date.now() - started)}.`, [
    ["Version", version(path.join(ROOT, "packages", "core", "package.json"), /"version":\s*"([^"]+)"/)],
    ["Node", process.version],
    ["Port", `${port} (this Mac only)`],
    ["Projects and logs", home()],
    ["Free disk", free],
    ["Blender's log", `${path.join(home(), "logs", "blender.log")} (${fileSize(path.join(home(), "logs", "blender.log"))})`],
    ["The AI's log", `${path.join(home(), "logs", "ai.log")} (${fileSize(path.join(home(), "logs", "ai.log"))})`],
  ], lowDisk ? "Free some space: renders and Blender files need room." : undefined);
}

/** Surprise me's sources: YouTube needs a key or yt-dlp; the others are open. Keys are never shown. */
async function trends(): Promise<Check> {
  const k = !!key("YOUTUBE_API_KEY"), bin = ytdlp();
  const v = bin ? (await run(bin, ["--version"], 5000))?.trim() ?? "" : "";
  const yt = k ? "YouTube Data API (key set, not shown)" : bin ? `yt-dlp ${v} (no key: this month's most viewed by search)` : "not available";
  return check("trends", "Trends (Surprise me)", k || bin ? "ok" : "warn", k || bin ? "YouTube, Google Trends, Wikipedia and Hacker News are ready." : "YouTube is off: no key and no yt-dlp.", [
    ["YouTube", yt],
    ["Google Trends", "open feed, by country"],
    ["Wikipedia", "open, most read yesterday"],
    ["Hacker News", "open, with a direction"],
    ["Facebook, Instagram, TikTok", "no open trends: Loranze AI searches the web"],
    ["Kept", `${path.join(home(), "trends")} (6 hours)`],
  ], k || bin ? undefined : "Install yt-dlp (brew install yt-dlp), or add YOUTUBE_API_KEY to ~/Loranze/.env.");
}

/** Every check, at once. */
export async function connections(port: number): Promise<Connections> {
  const [cc, bl, mcp, el, tr] = await Promise.all([claudeCode(), blender(), blenderMcp(), elevenLabs(), trends()]);
  return { checked: new Date().toISOString(), checks: [core(port), cc, ...bl, mcp, el, tr] };
}
