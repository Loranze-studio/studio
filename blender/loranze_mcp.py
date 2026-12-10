# SPDX-License-Identifier: GPL-3.0-or-later
"""Loranze's tools for Claude Code, over MCP (stdio): a thin relay to the running Loranze's front door. The tools
themselves live in blender/loranze_core/agent_tools.py; this file only passes them on, so it needs nothing but
Python's standard library (Loranze starts it with Blender's own Python).

Claude Code starts it with LORANZE_URL (http://127.0.0.1:<port>), LORANZE_TOKEN and LORANZE_PROJECT in its env.
The token is only sent to that local address, never printed.
"""
import json
import os
import sys
import urllib.error
import urllib.request

URL, TOKEN, PROJECT = os.environ.get("LORANZE_URL", ""), os.environ.get("LORANZE_TOKEN", ""), os.environ.get("LORANZE_PROJECT", "")
PROTOCOL = "2025-06-18"


def api(method, path, body=None):
    req = urllib.request.Request(URL + path, method=method, data=None if body is None else json.dumps(body).encode(),
                                 headers={"x-loranze-token": TOKEN, "content-type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=600) as r:
            return json.loads(r.read() or b"{}")
    except urllib.error.HTTPError as e:
        try:
            msg = json.loads(e.read() or b"{}").get("error")
        except ValueError:
            msg = None
        raise RuntimeError(msg or f"Loranze answered {e.code}")
    except urllib.error.URLError:
        raise RuntimeError("Loranze isn't reachable (is it still open?)")


def answer(mid, result=None, error=None):
    msg = {"jsonrpc": "2.0", "id": mid, **({"error": error} if error else {"result": result})}
    sys.stdout.write(json.dumps(msg) + "\n")
    sys.stdout.flush()


def handle(msg):
    mid, method, params = msg.get("id"), msg.get("method"), msg.get("params") or {}
    if mid is None:
        return   # a notification (initialized, cancelled): nothing to answer
    if method == "initialize":
        return answer(mid, {"protocolVersion": params.get("protocolVersion") or PROTOCOL, "capabilities": {"tools": {}},
                            "serverInfo": {"name": "loranze", "version": "1"}})
    if method == "ping":
        return answer(mid, {})
    if method == "tools/list":
        try:
            return answer(mid, {"tools": api("GET", "/api/agent/tools")["tools"]})
        except RuntimeError as e:
            return answer(mid, error={"code": -32000, "message": str(e)})
    if method == "tools/call":
        try:
            text = api("POST", f"/api/projects/{PROJECT}/agent/tools/{params.get('name')}", params.get("arguments") or {})["text"]
            return answer(mid, {"content": [{"type": "text", "text": text}], "isError": False})
        except RuntimeError as e:
            return answer(mid, {"content": [{"type": "text", "text": str(e)}], "isError": True})
    answer(mid, error={"code": -32601, "message": f"unknown method {method}"})


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            msg = json.loads(line)
        except ValueError:
            continue
        try:
            handle(msg)
        except Exception as e:   # never die on one bad message
            if isinstance(msg, dict) and msg.get("id") is not None:
                answer(msg["id"], error={"code": -32603, "message": str(e)})


if __name__ == "__main__":
    main()
