# SPDX-License-Identifier: GPL-3.0-or-later
# production/: what happens is written into the project folder; running work becomes "interrupted" after a restart.
#
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from loranze_core import production, projects, server  # noqa: E402

USAGE = {"input": 100, "output": 50, "cacheRead": 1000, "cacheWrite": 200, "webSearches": 0, "turns": 3, "apiMs": 4000, "usd": 0.3,
         "models": {"claude-opus-x": {"input": 100, "output": 50, "cacheRead": 1000, "cacheWrite": 200, "usd": 0.3}},
         "tools": {"execute_blender_code": 2}}


def render(**over):
    r = {"running": True, "engine": "eevee", "quality": "draft", "final": None, "engines": [], "qualities": [],
         "shots": [{"id": "s1", "status": "done"}, {"id": "s2", "status": "rendering"}], "current": "s2"}
    r.update(over)
    return r


class Production(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["LORANZE_HOME"] = self.tmp.name
        self.send = production.record

    def tearDown(self):
        self.tmp.cleanup()
        os.environ.pop("LORANZE_HOME", None)

    def new(self, title):
        return projects.create_project(title=title)["id"]

    def test_totals(self):
        p, send = self.new("Usage"), self.send
        for shot in ("s1", "s2"):
            send({"type": "ai", "project": p, "shot": shot, "phase": "start", "message": "go"})
            send({"type": "ai", "project": p, "shot": shot, "phase": "step", "say": "Working in Blender", "tool": "execute_blender_code"})
            send({"type": "ai", "project": p, "shot": shot, "phase": "done", "cost": 0.3, "usage": USAGE, "changed": [], "reverted": False})
        send({"type": "story-ai", "project": p, "phase": "start", "message": "hi"})
        send({"type": "story-ai", "project": p, "phase": "done", "problem": None, "usage": {**USAGE, "usd": 0.1, "tools": {}}})
        sp = production.read_state(p)["spent"]
        self.assertEqual(sp["ai_usd"], 0.7)
        self.assertEqual([sp["ai"][k] for k in ("input", "output", "cacheRead", "aiTurns", "turns")], [300, 150, 3000, 3, 9])
        self.assertEqual(sp["byStage"]["animate"]["aiTurns"], 2)
        self.assertEqual(sp["byStage"]["story"]["usd"], 0.1)
        self.assertEqual(sp["byModel"]["claude-opus-x"]["input"], 300)
        self.assertEqual(sp["tools"]["execute_blender_code"], 4)
        ends = production.read_activity(p, kind="end")["events"]
        self.assertEqual(len(ends), 3)
        self.assertEqual(ends[0]["usage"]["usd"], 0.1)
        self.assertEqual(production.read_activity(p, kind="step")["events"][0]["tool"], "execute_blender_code")

    def test_paging(self):
        p = self.new("Log")
        for _ in range(5):
            self.send({"type": "stage", "project": p, "stage": "story"})
        self.send({"type": "stage", "project": p, "stage": "animate"})
        a = production.read_activity(p, limit=4)
        self.assertEqual([len(a["events"]), a["total"], a["more"]], [4, 6, True])
        self.assertEqual(a["events"][0]["stage"], "animate")
        self.assertEqual(production.read_activity(p, before=4, limit=4)["more"], False)
        self.assertEqual(production.read_activity(p, q="ANIMATE")["total"], 1)

    def test_turn_and_sets(self):
        p, send = self.new("Turns"), self.send
        send({"type": "ai", "project": p, "shot": "set--trench", "phase": "start", "message": "build"})
        self.assertEqual(production.read_state(p)["running"][0]["stage"], "world")
        send({"type": "ai", "project": p, "shot": "set--trench", "phase": "error", "message": "stopped", "stopped": True})
        self.assertEqual(production.read_state(p)["recent"][0]["status"], "stopped")
        self.assertEqual([e["kind"] for e in production.read_events(p)], ["start", "end"])

    def test_render_and_voice(self):
        p, send = self.new("Render"), self.send
        send({"type": "render", "project": p, "render": render()})
        self.assertEqual(production.read_state(p)["running"][0]["progress"], {"done": 1, "total": 2})
        send({"type": "render", "project": p, "render": render(running=False, error="Blender crashed")})
        w = production.read_state(p)["recent"][0]
        self.assertEqual([w["id"], w["status"], w["error"]], ["render", "failed", "Blender crashed"])
        send({"type": "voice-record", "project": p, "phase": "start", "total": 2})
        send({"type": "voice-record", "project": p, "phase": "line", "total": 2, "done": 1, "line": "l1"})
        self.assertEqual(production.read_state(p)["running"][0]["note"], "line l1")
        send({"type": "voice-record", "project": p, "phase": "done", "total": 2, "done": 2, "characters": 180})
        v = production.read_state(p)["spent"]["voice"]
        self.assertEqual([v["characters"], v["lines"]], [180, 2])

    def test_recover(self):
        p = self.new("Crash")
        self.send({"type": "story-ai", "project": p, "phase": "start", "message": "draft"})
        production.recover()
        s = production.read_state(p)
        self.assertEqual([len(s["running"]), s["recent"][0]["status"]], [0, "interrupted"])

    def test_hub_tells_panels_only_when_changed(self):
        import queue
        import time
        p = self.new("Told")
        q = queue.Queue()
        server._subs.append((q, None))
        server.listen(production.on_event)
        try:
            server.emit({"type": "voice-record", "project": p, "phase": "start", "total": 2})
            server.emit({"type": "voice", "project": p, "voice": None})   # not production work: nothing written
            time.sleep(0.2)
        finally:
            server._listeners.remove(production.on_event)
            server._subs.clear()
        import json
        heard = []
        while not q.empty():
            heard.append(json.loads(q.get())["type"])
        self.assertEqual(sorted(heard), ["production", "voice", "voice-record"])


if __name__ == "__main__":
    unittest.main()
