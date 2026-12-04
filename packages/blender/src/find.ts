// SPDX-License-Identifier: GPL-3.0-or-later
// Where Blender is, and which version. LORANZE_BLENDER wins; then the usual install places per OS.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir, platform } from "node:os";
import path from "node:path";
import { installedBin } from "./install.ts";

/** The lowest Blender the bridge supports, and the version Loranze installs. */
export const MIN_VERSION = [4, 1];
export const RECOMMENDED = "4.5 LTS";

function candidates() {
  // Loranze's own Blender (the tested version) first, then one the user installed
  const env = [...(process.env.LORANZE_BLENDER ? [process.env.LORANZE_BLENDER] : []), installedBin()];
  if (platform() === "darwin") {
    return [...env, "/Applications/Blender.app/Contents/MacOS/Blender", path.join(homedir(), "Applications/Blender.app/Contents/MacOS/Blender")];
  }
  if (platform() === "win32") {
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    return [...env, ...["4.5", "4.4", "4.3", "4.2"].map((v) => path.join(pf, "Blender Foundation", `Blender ${v}`, "blender.exe"))];
  }
  return [...env, "/usr/bin/blender", "/usr/local/bin/blender", "/snap/bin/blender"];
}

export interface BlenderVersion { major: number; minor: number; patch: number; text: string }

export function blenderVersion(bin: string): Promise<BlenderVersion | null> {
  return new Promise((res) =>
    execFile(bin, ["--version"], { timeout: 30_000 }, (err, out) => {
      const m = !err && /Blender (\d+)\.(\d+)(?:\.(\d+))?/.exec(String(out));
      res(m ? { major: +m[1], minor: +m[2], patch: +(m[3] ?? 0), text: m[0] } : null);
    }));
}

/** The first Blender that runs and is new enough, or null. */
export async function findBlender(): Promise<{ bin: string; version: BlenderVersion } | null> {
  for (const bin of candidates()) {
    if (!existsSync(bin)) continue;
    const v = await blenderVersion(bin);
    if (v && (v.major > MIN_VERSION[0] || (v.major === MIN_VERSION[0] && v.minor >= MIN_VERSION[1]))) return { bin, version: v };
  }
  return null;
}
