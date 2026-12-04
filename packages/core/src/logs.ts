// SPDX-License-Identifier: GPL-3.0-or-later
// The logs, for Mission Control's log viewer: Loranze's own (core.log: everything the core prints, kept from now on),
// the bridge's (bridge.log: each command Loranze sends Blender, its time, any error), Blender's (blender.log: its
// output, render progress, warnings) and the AI's (ai.log: turns that ended badly).
// All in ~/Loranze/logs. Only their last lines are read, and anything that looks like a token or a key is blanked
// before it leaves, so a log can be copied into a bug report safely.
import { execFile } from "node:child_process";
import { appendFileSync, closeSync, existsSync, fstatSync, mkdirSync, openSync, readSync, renameSync, statSync } from "node:fs";
import type { BridgeNote } from "@loranze/blender";
import path from "node:path";
import { format } from "node:util";
import { home } from "./projects.ts";
import type { LogName, LogTail } from "./types.ts";

export const LOGS: Record<LogName, { file: string; about: string }> = {
  core: { file: "core.log", about: "Loranze: starting, Blender's window, errors" },
  blender: { file: "blender.log", about: "Blender's own output: render progress, warnings, Python errors" },
  ai: { file: "ai.log", about: "Loranze AI turns that ended badly, with Claude Code's own words" },
  bridge: { file: "bridge.log", about: "Every command Loranze sent Blender: how long it took, and any error with Blender's traceback" },
};
const fileOf = (name: LogName) => path.join(home(), "logs", LOGS[name].file);
const isLog = (n: unknown): n is LogName => typeof n === "string" && n in LOGS;

/** Tokens (long hex), API keys (sk-…, xi-…), and ?t= in addresses: blanked. */
const secret = /([?&]t=)[^\s&]+|\b(sk-[A-Za-z0-9_-]{16,}|[a-f0-9]{32,})\b/g;
const clean = (line: string) => line.replace(secret, (_m, q?: string) => (q ? `${q}•••` : "•••"));

/** A log past 5 MB is moved aside (<name>.1.log, replacing the last one) when Loranze starts, so none grows forever. */
function rotate(f: string) {
  try { if (statSync(f).size > 5e6) renameSync(f, f.replace(/\.log$/, ".1.log")); } catch { /* none yet */ }
}

/** From now on, everything the core prints also goes to core.log, each line with its time. */
export function keepCoreLog() {
  const f = fileOf("core");
  rotate(f);
  try { mkdirSync(path.dirname(f), { recursive: true }); appendFileSync(f, `\n=== ${new Date().toISOString()} Loranze started ===\n`); } catch { return; }
  for (const level of ["log", "warn", "error"] as const) {
    const was = console[level].bind(console);
    console[level] = (...args: unknown[]) => {
      was(...args);
      // blanked before it's written: the file never holds the session's token
      try { appendFileSync(f, `${new Date().toISOString()} ${level === "log" ? "" : `${level.toUpperCase()} `}${clean(format(...args))}\n`); } catch { /* logging only */ }
    };
  }
}

/** The last `lines` lines of a log (at most 2 MB back from its end). */
export function tailLog(name: unknown, lines = 400): LogTail {
  if (!isLog(name)) throw new Error("no such log");
  const f = fileOf(name), n = Math.max(20, Math.min(5000, Math.round(lines) || 400));
  if (!existsSync(f)) return { name, file: f, about: LOGS[name].about, size: 0, modified: null, lines: [], cut: false };
  const fd = openSync(f, "r");
  try {
    const size = fstatSync(fd).size, want = Math.min(size, 2 * 1024 * 1024), buf = Buffer.alloc(want);
    readSync(fd, buf, 0, want, size - want);
    const all = buf.toString("utf8").split(/\r?\n/);
    if (want < size) all.shift();   // the first may be cut
    while (all.length && !all.at(-1)!.trim()) all.pop();
    return { name, file: f, about: LOGS[name].about, size, modified: statSync(f).mtime.toISOString(), lines: all.slice(-n).map(clean), cut: all.length > n || want < size };
  } finally { closeSync(fd); }
}

/** Show a log in Finder (macOS). */
export function revealLog(name: unknown): Promise<{ shown: boolean }> {
  if (!isLog(name)) throw new Error("no such log");
  const f = fileOf(name);
  return new Promise((res) => {
    if (process.platform !== "darwin") return res({ shown: false });
    execFile("open", existsSync(f) ? ["-R", f] : [path.dirname(f)], (err) => res({ shown: !err }));
  });
}

// ---------- the bridge: every command Loranze sends Blender ----------

/** Asked every second or so (what Blender's window shows; Connections' check): noted only when slow or failed. */
const QUIET = new Set(["state", "ping"]);
const SLOW_MS = 2000;
/** A command's settings in a few words: names and short values; never code, a token, or a long text. */
function brief(params: object): string {
  const out: string[] = [];
  for (const [k, v] of Object.entries(params ?? {})) {
    if (/token|key|secret|password/i.test(k)) continue;
    if (k === "code" && typeof v === "string") { out.push(`code: ${v.length} chars`); continue; }
    if (typeof v === "string") out.push(`${k}: ${v.includes("/") ? path.basename(v) : v.length > 40 ? `${v.slice(0, 39)}…` : v}`);
    else if (typeof v === "number" || typeof v === "boolean" || v === null) out.push(`${k}: ${v}`);
    else if (Array.isArray(v)) out.push(`${k}: ${v.length} items`);
    else if (typeof v === "object") out.push(`${k}: {${Object.keys(v).slice(0, 6).join(", ")}}`);
  }
  const s = out.join(", ");
  return s.length > 160 ? `${s.slice(0, 159)}…` : s;
}

/** Keep the bridge's log for one Blender: what it connected to, each command, and how it ended. */
export function keepBridgeLog(client: { observe(fn: (n: BridgeNote) => void): () => void }, what: { port: number; pid?: number; mode: string }) {
  const f = fileOf("bridge");
  rotate(f);
  const write = (line: string) => { try { mkdirSync(path.dirname(f), { recursive: true }); appendFileSync(f, `${new Date().toISOString()} ${clean(line)}\n`); } catch { /* logging only */ } };
  write(`=== connected to Blender (${what.mode}, process ${what.pid ?? "?"}) on port ${what.port}`);
  let calls = 0, failed = 0;
  return client.observe((n) => {
    if (n.kind === "closed") { write(`=== the connection closed${n.waiting ? ` with ${n.waiting} commands unanswered` : ""} · ${calls} commands, ${failed} failed`); return; }
    if (n.kind !== "call") return;
    calls++;
    if (!n.ok) failed++;
    const slow = n.ms >= SLOW_MS;
    if (n.ok && !slow && QUIET.has(n.method)) return;
    const head = `${n.ok ? (slow ? "SLOW" : "ok  ") : "FAIL"} ${n.method.padEnd(16)} ${String(n.ms).padStart(6)} ms`;
    const args = brief(n.params);
    write(`${head}${args ? `  ${args}` : ""}${n.ok ? "" : `  · ${n.error}`}`);
    if (!n.ok && n.trace) for (const l of n.trace.trim().split("\n").slice(-6)) write(`       ${l}`);
  });
}
