// SPDX-License-Identifier: GPL-3.0-or-later
// Install the Blender Loranze is tested with, from download.blender.org, into Loranze's own folder
// (~/Loranze/.runtime): the user's own Blender, if they have one, is never touched. Every download is checked
// against the official SHA-256 before it is opened.
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { homedir, platform, arch, tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/** The pinned release (Blender 4.5 LTS) and its official checksums (download.blender.org/release/Blender4.5/blender-4.5.16.sha256). */
export const PINNED: { version: string; base: string; files: Record<string, { file: string; sha256: string }> } = {
  version: "4.5.16",
  base: "https://download.blender.org/release/Blender4.5/",
  files: {
    "darwin-arm64": { file: "blender-4.5.16-macos-arm64.dmg", sha256: "c5cd40979f30033bc55ca84fccd00f2c1ddebb1d2f41618f220ef1f596d8b0f6" },
    "darwin-x64": { file: "blender-4.5.16-macos-x64.dmg", sha256: "009e437b33e5e131340b8d91eb9005d69ef6f1c67eff1402953a7d40cf94638f" },
    "win32-x64": { file: "blender-4.5.16-windows-x64.zip", sha256: "e258e90a1ebc14798ad65b3426bc5f11f5e0e013541c61cc7c3ee9bbf4ca0ce6" },
    "linux-x64": { file: "blender-4.5.16-linux-x64.tar.xz", sha256: "23432b064977908beb1ab4b7f32f024e7331105c875c187dce002aff84b10c11" },
  },
};

export const runtimeDir = () => process.env.LORANZE_RUNTIME || path.join(homedir(), "Loranze", ".runtime");

/** Where the installed Blender's program is (whether or not it exists yet). */
export function installedBin(dir = runtimeDir()) {
  if (platform() === "darwin") return path.join(dir, "Blender.app", "Contents", "MacOS", "Blender");
  if (platform() === "win32") return path.join(dir, "blender", "blender.exe");
  return path.join(dir, "blender", "blender");
}

const run = (cmd: string, args: string[]) => new Promise<string>((res, rej) => execFile(cmd, args, { maxBuffer: 1 << 24 }, (e, out, err) => (e ? rej(new Error(`${cmd}: ${err || e.message}`)) : res(String(out)))));

async function sha256(file: string) {
  const h = createHash("sha256");
  await pipeline(createReadStream(file), h);
  return h.digest("hex");
}

/**
 * Download, check and unpack the pinned Blender. `onProgress(done, total)` hears the download.
 * Returns the path of the Blender program.
 */
export async function installBlender({ dir = runtimeDir(), onProgress }: { dir?: string; onProgress?: (done: number, total: number) => void } = {}): Promise<string> {
  const key = `${platform()}-${arch()}`;
  const pick = PINNED.files[key];
  if (!pick) throw new Error(`No Blender download for ${key}. Install Blender 4.5 LTS yourself and set LORANZE_BLENDER.`);
  const bin = installedBin(dir);
  if (existsSync(bin)) return bin;
  mkdirSync(dir, { recursive: true });
  const tmp = mkdtempSync(path.join(tmpdir(), "loranze-blender-"));
  const archive = path.join(tmp, pick.file);
  try {
    const res = await fetch(PINNED.base + pick.file);
    if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
    const total = Number(res.headers.get("content-length")) || 0;
    let done = 0;
    const counted = Readable.fromWeb(res.body as import("node:stream/web").ReadableStream).on("data", (c: Buffer) => { done += c.length; onProgress?.(done, total); });
    await pipeline(counted, createWriteStream(archive));
    const got = await sha256(archive);
    if (got !== pick.sha256) throw new Error(`the download doesn't match Blender's official checksum (got ${got})`);

    if (platform() === "darwin") {
      const mnt = path.join(tmp, "mnt");
      mkdirSync(mnt);
      await run("hdiutil", ["attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mnt, archive]);
      try { await run("cp", ["-R", path.join(mnt, "Blender.app"), path.join(dir, "Blender.app")]); }
      finally { await run("hdiutil", ["detach", mnt, "-quiet"]).catch(() => {}); }
    } else if (platform() === "win32") {
      const out = path.join(tmp, "x");
      await run("powershell", ["-NoProfile", "-Command", `Expand-Archive -LiteralPath '${archive}' -DestinationPath '${out}'`]);
      await run("powershell", ["-NoProfile", "-Command", `Move-Item -LiteralPath '${path.join(out, pick.file.replace(/\.zip$/, ""))}' -Destination '${path.join(dir, "blender")}'`]);
    } else {
      await run("tar", ["-xJf", archive, "-C", tmp]);
      await run("mv", [path.join(tmp, pick.file.replace(/\.tar\.xz$/, "")), path.join(dir, "blender")]);
    }
    if (!existsSync(bin)) throw new Error("Blender was unpacked but its program wasn't found");
    return bin;
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}
