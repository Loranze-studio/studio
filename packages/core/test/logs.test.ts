// SPDX-License-Identifier: GPL-3.0-or-later
// The logs Mission Control shows: their last lines, with tokens and keys blanked; and no other file can be asked for.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const home = mkdtempSync(path.join(tmpdir(), "loranze-logs-"));
process.env.LORANZE_HOME = home;
const { tailLog } = await import("../src/logs.ts");
after(() => rmSync(home, { recursive: true, force: true }));

// made-up values in the shapes Loranze's tokens and API keys have
const FAKE_TOKEN = "ab".repeat(24);
const FAKE_KEY = `sk-${"x".repeat(24)}`;

describe("the logs", () => {
  it("gives the last lines, with tokens and keys blanked", () => {
    mkdirSync(path.join(home, "logs"), { recursive: true });
    const lines = Array.from({ length: 30 }, (_, i) => `line ${i}`);
    lines.push(`Open: http://127.0.0.1:5/?t=${FAKE_TOKEN}&x=1`);
    lines.push(`key ${FAKE_KEY} and bridge ${"0123456789abcdef".repeat(3)}`);
    writeFileSync(path.join(home, "logs", "blender.log"), lines.join("\n") + "\n\n");
    const t = tailLog("blender", 20);
    assert.equal(t.lines.length, 20);
    assert.equal(t.cut, true);
    assert.equal(t.lines.at(-2), "Open: http://127.0.0.1:5/?t=•••&x=1");
    assert.equal(t.lines.at(-1), "key ••• and bridge •••");
    assert.equal(t.lines[0], "line 12");
  });

  it("says a log is empty before it exists, and refuses anything that isn't a log", () => {
    assert.deepEqual(tailLog("ai").lines, []);
    assert.throws(() => tailLog("../../etc/passwd"), /no such log/);
  });
});

describe("the bridge's log", () => {
  it("notes commands with their time and errors, skips the quiet polls, and never writes code or secrets", async () => {
    const { keepBridgeLog } = await import("../src/logs.ts");
    let hear: (n: import("@loranze/blender").BridgeNote) => void = () => {};
    keepBridgeLog({ observe: (fn) => { hear = fn; return () => {}; } }, { port: 7, pid: 42, mode: "window" });
    hear({ kind: "call", method: "state", params: {}, ms: 3, ok: true });                       // quiet: skipped
    hear({ kind: "call", method: "state", params: {}, ms: 2500, ok: true });                    // quiet but slow: noted
    hear({ kind: "call", method: "open", params: { path: "/a/b/shot.blend", token: FAKE_TOKEN }, ms: 120, ok: true });
    hear({ kind: "call", method: "run_python", params: { code: "print('hi')" }, ms: 40, ok: false, error: "boom", trace: "Traceback\n  line 1\nValueError: boom" });
    hear({ kind: "closed", waiting: 1 });
    const t = tailLog("bridge", 50).lines.map((l) => l.replace(/^\S+ /, ""));
    assert.match(t[0], /^=== connected to Blender \(window, process 42\) on port 7/);
    assert.equal(t.filter((l) => l.includes("state")).length, 1);
    assert.match(t.find((l) => l.includes("state"))!, /^SLOW state +2500 ms/);
    assert.match(t.find((l) => l.includes("open"))!, /^ok {3}open +120 ms {2}path: shot\.blend$/);
    assert.match(t.find((l) => l.includes("run_python"))!, /^FAIL run_python +40 ms {2}code: 11 chars {2}· boom$/);
    assert.ok(t.some((l) => l.trim() === "ValueError: boom"));
    assert.match(t.at(-1)!, /closed with 1 commands unanswered · 4 commands, 1 failed/);
    assert.ok(!t.join("\n").includes(FAKE_TOKEN) && !t.join("\n").includes("print("));
  });
});
