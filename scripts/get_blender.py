#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Download the Blender Loranze is built on (4.5 LTS) from download.blender.org into a folder of Loranze's own
(default ~/Loranze/.runtime; the user's own Blender is never touched), checked against the official SHA-256 before it
is opened. Prints the Blender program's path.
    python3 scripts/get_blender.py [folder]
"""
import hashlib
import os
import platform
import shutil
import subprocess
import sys
import tempfile
import urllib.request

VERSION = "4.5.16"
BASE = "https://download.blender.org/release/Blender4.5/"
# download.blender.org/release/Blender4.5/blender-4.5.16.sha256
FILES = {
    "darwin-arm64": ("blender-4.5.16-macos-arm64.dmg", "c5cd40979f30033bc55ca84fccd00f2c1ddebb1d2f41618f220ef1f596d8b0f6"),
    "darwin-x64": ("blender-4.5.16-macos-x64.dmg", "009e437b33e5e131340b8d91eb9005d69ef6f1c67eff1402953a7d40cf94638f"),
    "win32-x64": ("blender-4.5.16-windows-x64.zip", "e258e90a1ebc14798ad65b3426bc5f11f5e0e013541c61cc7c3ee9bbf4ca0ce6"),
    "linux-x64": ("blender-4.5.16-linux-x64.tar.xz", "23432b064977908beb1ab4b7f32f024e7331105c875c187dce002aff84b10c11"),
}


def key():
    osname = {"Darwin": "darwin", "Windows": "win32", "Linux": "linux"}.get(platform.system(), platform.system().lower())
    arch = {"arm64": "arm64", "aarch64": "arm64", "x86_64": "x64", "AMD64": "x64"}.get(platform.machine(), platform.machine())
    return f"{osname}-{arch}"


def installed_bin(d):
    if sys.platform == "darwin":
        return os.path.join(d, "Blender.app", "Contents", "MacOS", "Blender")
    if sys.platform == "win32":
        return os.path.join(d, "blender", "blender.exe")
    return os.path.join(d, "blender", "blender")


def install(d):
    pick = FILES.get(key())
    if not pick:
        raise SystemExit(f"No Blender download for {key()}. Install Blender 4.5 LTS yourself and set LORANZE_BLENDER.")
    name, sha = pick
    b = installed_bin(d)
    if os.path.exists(b):
        return b
    os.makedirs(d, exist_ok=True)
    tmp = tempfile.mkdtemp(prefix="loranze-blender-")
    try:
        archive = os.path.join(tmp, name)
        h = hashlib.sha256()
        with urllib.request.urlopen(BASE + name, timeout=60) as r, open(archive, "wb") as f:
            while chunk := r.read(1 << 20):
                f.write(chunk)
                h.update(chunk)
        if h.hexdigest() != sha:
            raise SystemExit(f"the download doesn't match Blender's official checksum (got {h.hexdigest()})")
        if sys.platform == "darwin":
            mnt = os.path.join(tmp, "mnt")
            os.mkdir(mnt)
            subprocess.run(["hdiutil", "attach", "-nobrowse", "-readonly", "-noautoopen", "-mountpoint", mnt, archive], check=True, capture_output=True)
            try:
                subprocess.run(["cp", "-R", os.path.join(mnt, "Blender.app"), os.path.join(d, "Blender.app")], check=True)
            finally:
                subprocess.run(["hdiutil", "detach", mnt, "-quiet"], capture_output=True)
        elif sys.platform == "win32":
            shutil.unpack_archive(archive, tmp)
            shutil.move(os.path.join(tmp, name[:-len(".zip")]), os.path.join(d, "blender"))
        else:
            subprocess.run(["tar", "-xJf", archive, "-C", tmp], check=True)
            shutil.move(os.path.join(tmp, name[:-len(".tar.xz")]), os.path.join(d, "blender"))
        if not os.path.exists(b):
            raise SystemExit("Blender was unpacked but its program wasn't found")
        return b
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    print(install(sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.expanduser("~"), "Loranze", ".runtime")))
