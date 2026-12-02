// SPDX-License-Identifier: GPL-3.0-or-later
// Talks the bridge protocol (docs/BRIDGE_PROTOCOL.md): newline-delimited JSON over 127.0.0.1, hello with the token
// first, then one request at a time per id.
import { connect } from "node:net";

export class BridgeClient {
  #sock; #buf = ""; #next = 1; #waiting = new Map();

  static async open(port, token) {
    const c = new BridgeClient();
    await new Promise((res, rej) => {
      c.#sock = connect({ host: "127.0.0.1", port }, res);
      c.#sock.once("error", rej);
    });
    c.#sock.setEncoding("utf8");
    c.#sock.on("data", (d) => c.#read(d));
    c.#sock.on("close", () => { for (const w of c.#waiting.values()) w.rej(new Error("the bridge closed")); c.#waiting.clear(); });
    await c.call("hello", { token });
    return c;
  }

  #read(d) {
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

  /** One request. Renders can take minutes: `timeoutMs` defaults to 10 minutes. */
  call(method, params = {}, timeoutMs = 600_000) {
    const id = this.#next++;
    return new Promise((res, rej) => {
      const timer = setTimeout(() => { this.#waiting.delete(id); rej(new Error(`${method} timed out`)); }, timeoutMs);
      this.#waiting.set(id, { res, rej, timer });
      this.#sock.write(JSON.stringify({ id, method, params }) + "\n");
    });
  }

  close() { this.#sock?.end(); }
}
