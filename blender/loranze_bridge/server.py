# SPDX-License-Identifier: GPL-3.0-or-later
"""The bridge server: newline-delimited JSON over TCP on 127.0.0.1.

A connection must first send {"method": "hello", "params": {"token": "..."}}. Every later line is a request
{"id": 1, "method": "manifest", "params": {}}, answered with {"id": 1, "result": ...} or {"id": 1, "error": {...}}.
Commands run on Blender's main thread, one at a time: poll() is called by a blocking loop when Blender runs hidden
(--background) and by a timer when its window is open.
"""
import json
import socket
import traceback

import bpy

from . import commands, window


class BridgeServer:
    def __init__(self, port: int, token: str):
        self.token = token
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(("127.0.0.1", port))   # never another interface
        self.sock.listen(4)
        self.sock.setblocking(False)
        self.port = self.sock.getsockname()[1]
        self.clients = {}   # socket -> {"buf": bytes, "authed": bool}
        self.running = True

    def poll(self):
        """Accept, read and answer whatever is waiting. Returns True if anything happened."""
        busy = False
        try:
            while True:
                conn, _ = self.sock.accept()
                conn.setblocking(False)
                self.clients[conn] = {"buf": b"", "authed": False}
                busy = True
        except (BlockingIOError, InterruptedError):
            pass
        for conn in list(self.clients):
            state = self.clients[conn]
            try:
                data = conn.recv(1 << 20)
                if not data:
                    self._drop(conn)
                    continue
                state["buf"] += data
                busy = True
            except (BlockingIOError, InterruptedError):
                pass
            except OSError:
                self._drop(conn)
                continue
            while b"\n" in state["buf"]:
                line, state["buf"] = state["buf"].split(b"\n", 1)
                if line.strip():
                    self._handle(conn, state, line)
        return busy

    def _handle(self, conn, state, line: bytes):
        try:
            req = json.loads(line)
        except ValueError:
            return self._send(conn, {"id": None, "error": {"message": "not JSON"}})
        rid, method, params = req.get("id"), req.get("method"), req.get("params") or {}
        if not state["authed"]:
            if method == "hello" and params.get("token") == self.token:
                state["authed"] = True
                return self._send(conn, {"id": rid, "result": {"bridge": commands.VERSION}})
            self._send(conn, {"id": rid, "error": {"message": "say hello with the token first"}})
            return self._drop(conn)
        if method == "shutdown":
            self.running = False
            return self._send(conn, {"id": rid, "result": True})
        fn = commands.METHODS.get(method)
        if fn is None:
            return self._send(conn, {"id": rid, "error": {"message": f"unknown method {method!r}"}})
        try:
            result = fn(**params)
            if not bpy.app.background:
                window.redraw()   # the change shows in Blender's window now, not at the next mouse move
            self._send(conn, {"id": rid, "result": result})
        except Exception as e:  # the error goes back to Loranze, the bridge keeps running
            self._send(conn, {"id": rid, "error": {"message": str(e), "trace": traceback.format_exc(limit=4)}})

    def _send(self, conn, msg):
        data = (json.dumps(msg) + "\n").encode()
        conn.setblocking(True)   # replies can be large (manifests): send them whole
        try:
            conn.sendall(data)
        except OSError:
            self._drop(conn)
        finally:
            try:
                conn.setblocking(False)
            except OSError:
                pass

    def _drop(self, conn):
        self.clients.pop(conn, None)
        try:
            conn.close()
        except OSError:
            pass

    def close(self):
        for conn in list(self.clients):
            self._drop(conn)
        self.sock.close()
