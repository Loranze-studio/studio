// SPDX-License-Identifier: GPL-3.0-or-later
// Talks the bridge protocol (docs/BRIDGE_PROTOCOL.md): newline-delimited JSON over 127.0.0.1, hello with the token
// first, then one request at a time per id.
import { connect, type Socket } from "node:net";

/** A bridge error carries Blender's Python traceback. */
export type BridgeError = Error & { trace?: string };
interface Waiting { res: (v: any) => void; rej: (e: Error) => void; timer: NodeJS.Timeout }
/** What the bridge did, for whoever keeps a log of it (the core's bridge.log): each call, and the connection. */
export type BridgeNote =
  | { kind: "open"; port: number }
  | { kind: "closed"; waiting: number }
  | { kind: "call"; method: string; params: object; ms: number; ok: boolean; error?: string; trace?: string };

export class BridgeClient {
  #sock!: Socket; #buf = ""; #next = 1; #waiting = new Map<number, Waiting>(); #watchers = new Set<(n: BridgeNote) => void>();
  /** Hear every call and the connection's end. Returns the way to stop. */
  observe(fn: (n: BridgeNote) => void) { this.#watchers.add(fn); return () => { this.#watchers.delete(fn); }; }
  #note(n: BridgeNote) { for (const fn of this.#watchers) { try { fn(n); } catch { /* a log never breaks the bridge */ } } }

  static async open(port: number, token: string): Promise<BridgeClient> {
    const c = new BridgeClient();
    await new Promise<void>((res, rej) => {
      c.#sock = connect({ host: "127.0.0.1", port }, res);
      c.#sock.once("error", rej);
    });
    c.#sock.setEncoding("utf8");
    c.#sock.on("data", (d) => c.#read(String(d)));
    c.#sock.on("close", () => { c.#note({ kind: "closed", waiting: c.#waiting.size }); for (const w of c.#waiting.values()) w.rej(new Error("the bridge closed")); c.#waiting.clear(); });
    await c.call("hello", { token });
    return c;
  }

  #read(d: string) {
    this.#buf += d;
    for (let i = this.#buf.indexOf("\n"); i >= 0; i = this.#buf.indexOf("\n")) {
      const line = this.#buf.slice(0, i); this.#buf = this.#buf.slice(i + 1);
      if (!line.trim()) continue;
      const msg = JSON.parse(line);
      const w = this.#waiting.get(msg.id);
      if (!w) continue;
      this.#waiting.delete(msg.id);
      clearTimeout(w.timer);
      if (msg.error) w.rej(Object.assign(new Error(msg.error.message), { trace: msg.error.trace }));
      else w.res(msg.result);
    }
  }

  /** One request. Renders can take minutes: `timeoutMs` defaults to 10 minutes. The result is whatever the
   *  command returns (docs/BRIDGE_PROTOCOL.md): name it with `call<T>`. */
  call<T = any>(method: string, params: object = {}, timeoutMs = 600_000): Promise<T> {
    const id = this.#next++, t0 = Date.now();
    const p = new Promise<T>((res, rej) => {
      const timer = setTimeout(() => { this.#waiting.delete(id); rej(new Error(`${method} timed out`)); }, timeoutMs);
      this.#waiting.set(id, { res, rej, timer });
      this.#sock.write(JSON.stringify({ id, method, params }) + "\n");
    });
    if (this.#watchers.size && method !== "hello") {   // hello carries the token: never noted
      p.then(() => this.#note({ kind: "call", method, params, ms: Date.now() - t0, ok: true }),
        (e: BridgeError) => this.#note({ kind: "call", method, params, ms: Date.now() - t0, ok: false, error: e.message, trace: e.trace }));
    }
    return p;
  }

  close() { this.#sock?.end(); }
}
