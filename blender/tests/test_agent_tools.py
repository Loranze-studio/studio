# SPDX-License-Identifier: GPL-3.0-or-later
# Loranze Agent's tools, end to end: the core's front door, and blender/loranze_mcp.py started the way Claude Code
# starts it (stdio, MCP's JSON-RPC): it introduces itself, lists Loranze's tools, and calls them on a test video.
import json
import os
import subprocess
import sys
import tempfile
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
from loranze_core import projects, routes, story  # noqa: E402,F401  (routes registers the API)
from loranze_core.server import Front  # noqa: E402

STORY = {"storyboard": {
    "sets": [{"id": "ship", "name": "The ship"}], "cast": [{"id": "wat", "name": "Wat"}], "lines": [],
    "scenes": [{"id": "s1", "title": "The storm", "set": "ship",
                "shots": [{"id": "s1-01", "what": "Wat locks the chest", "cast": ["wat"], "lines": [], "seconds": 3}]}]}}


class AgentTools(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["LORANZE_HOME"] = self.tmp.name
        self.p = projects.create_project(title="Agent test")["id"]
        story.write_story(self.p, STORY)
        self.front = Front("t0ken").start()

    def tearDown(self):
        self.front.stop()
        self.tmp.cleanup()
        os.environ.pop("LORANZE_HOME", None)

    def mcp(self, *msgs):
        env = {**os.environ, "LORANZE_URL": f"http://127.0.0.1:{self.front.port}", "LORANZE_TOKEN": "t0ken", "LORANZE_PROJECT": self.p}
        r = subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(HERE), "loranze_mcp.py")], env=env, timeout=60,
                           input="\n".join(json.dumps(m) for m in msgs) + "\n", capture_output=True, text=True)
        return {m["id"]: m for m in (json.loads(l) for l in r.stdout.splitlines() if l.strip())}

    def test_lists_and_calls_tools(self):
        out = self.mcp(
            {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-06-18", "capabilities": {}}},
            {"jsonrpc": "2.0", "method": "notifications/initialized"},
            {"jsonrpc": "2.0", "id": 2, "method": "tools/list"},
            {"jsonrpc": "2.0", "id": 3, "method": "tools/call", "params": {"name": "video_status", "arguments": {}}},
            {"jsonrpc": "2.0", "id": 4, "method": "tools/call", "params": {"name": "story", "arguments": {}}},
            {"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": {"name": "scene", "arguments": {"scene": "s1"}}},
            {"jsonrpc": "2.0", "id": 6, "method": "tools/call", "params": {"name": "style", "arguments": {}}},
            {"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": "nope", "arguments": {}}},
            {"jsonrpc": "2.0", "id": 8, "method": "tools/call", "params": {"name": "cast_and_sets", "arguments": {}}},
            {"jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": {"name": "activity", "arguments": {}}},
        )
        self.assertEqual(out[1]["result"]["serverInfo"]["name"], "loranze")
        names = {t["name"] for t in out[2]["result"]["tools"]}
        self.assertTrue({"video_status", "story", "cast_and_sets", "style", "scene", "activity"} <= names)
        status = out[3]["result"]["content"][0]["text"]
        self.assertIn("s1-01 · 3 s · not started", status)
        self.assertIn("Wat locks the chest", out[4]["result"]["content"][0]["text"])
        self.assertIn("isn't assembled yet", out[5]["result"]["content"][0]["text"])
        self.assertIn("Sections of its brief", out[6]["result"]["content"][0]["text"])
        self.assertTrue(out[7]["result"]["isError"])
        sets_text = out[8]["result"]["content"][0]["text"]
        self.assertFalse(out[8]["result"]["isError"], sets_text)
        self.assertIn("- wat Wat: not built, not chosen yet; in s1-01", sets_text)
        self.assertIn("- ship The ship: not built", sets_text)
        self.assertFalse(out[9]["result"]["isError"])

    def test_wrong_token_is_refused(self):
        env = {**os.environ, "LORANZE_URL": f"http://127.0.0.1:{self.front.port}", "LORANZE_TOKEN": "wrong", "LORANZE_PROJECT": self.p}
        r = subprocess.run([sys.executable, "-I", os.path.join(os.path.dirname(HERE), "loranze_mcp.py")], env=env, timeout=60,
                           input=json.dumps({"jsonrpc": "2.0", "id": 1, "method": "tools/list"}) + "\n", capture_output=True, text=True)
        self.assertIn("error", json.loads(r.stdout.splitlines()[0]))


if __name__ == "__main__":
    unittest.main()
