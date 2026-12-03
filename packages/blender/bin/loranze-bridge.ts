#!/usr/bin/env -S node --experimental-strip-types --no-warnings=ExperimentalWarning
// SPDX-License-Identifier: GPL-3.0-or-later
// Run bridge commands against a shot from the terminal (for testing and scripting):
//   loranze-bridge <shot.blend> [--shown] <method> [json params] [<method> [json params] ...]
// e.g. loranze-bridge shot.blend manifest
//      loranze-bridge shot.blend set '{"id":"pot","color":[1,0,0]}' save
import { launch, type BridgeError } from "../src/index.ts";

const argv = process.argv.slice(2);
const shown = argv.includes("--shown");
const rest = argv.filter((a) => a !== "--shown");
const file = rest.shift();
if (!file || !rest.length) {
  console.error("usage: loranze-bridge <shot.blend> [--shown] <method> [json] [<method> [json] ...]");
  process.exit(2);
}
const steps: [string, object][] = [];
while (rest.length) {
  const method = rest.shift()!;
  const params = rest[0]?.startsWith("{") ? JSON.parse(rest.shift()!) : {};
  steps.push([method, params]);
}
const b = await launch({ file, mode: shown ? "shown" : "hidden", log: process.env.LORANZE_DEBUG ? (l) => console.error(l) : undefined });
try {
  for (const [method, params] of steps) console.log(JSON.stringify({ [method]: await b.client.call(method, params) }, null, 1));
} catch (e) {
  const err = e as BridgeError;
  console.error(`${err.message}\n${err.trace ?? ""}`);
  process.exitCode = 1;
} finally {
  await b.stop();
}
