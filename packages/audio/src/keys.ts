// SPDX-License-Identifier: GPL-3.0-or-later
// Keys for outside services. Never in a project or the repo: from the environment, or ~/Loranze/.env (KEY=value
// lines, readable only by the user). The desktop app will keep them in the system keychain instead.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const home = () => process.env.LORANZE_HOME || path.join(homedir(), "Loranze");

/** A key's value, or "" if it isn't set. Read each time, so adding one to ~/Loranze/.env needs no restart. */
export function key(name: string): string {
  if (process.env[name]) return process.env[name];
  const f = path.join(home(), ".env");
  if (!existsSync(f)) return "";
  for (const line of readFileSync(f, "utf8").split("\n")) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && m[1] === name) return m[2].replace(/^(["'])(.*)\1$/, "$2");
  }
  return "";
}
