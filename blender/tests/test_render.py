# SPDX-License-Identifier: GPL-3.0-or-later
# Rendering with a stand-in Blender (LORANZE_BLENDER_BUILD): one scene on its own, then the whole video reusing the
# shots the scene rendered, and a scene's video marked "changed" once one of its shots is saved again.
import json
import os
import stat
import sys
import tempfile
import threading
import time
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from loranze_core import projects, render, server, story  # noqa: E402

FAKE = """#!{py}
import json, os, sys
a = sys.argv[sys.argv.index("--") + 1:]
script = sys.argv[sys.argv.index("--python") + 1]
if script.endswith("render_shot.py"):   # a shot's clip: its file's words, so the join can be checked
    blend = sys.argv[sys.argv.index("-b") + 1]
    print("LORANZE_FRAME 1 2"); print("LORANZE_FRAME 2 2")
    open(a[0], "w").write(open(blend).read() + "|")
elif script.endswith("join_shots.py"):
    spec = json.load(open(a[0]))
    open(spec["out"], "w").write("".join(open(c).read() for c in spec["clips"]))
"""

STORY = {"storyboard": {
    "sets": [], "cast": [], "lines": [],
    "scenes": [
        {"id": "eve", "title": "Eve", "shots": [{"id": "s1", "what": "one", "cast": [], "lines": []}, {"id": "s2", "what": "two", "cast": [], "lines": []}]},
        {"id": "dawn", "title": "Dawn", "shots": [{"id": "s3", "what": "three", "cast": [], "lines": []}]},
    ]}}


class Render(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["LORANZE_HOME"] = self.tmp.name
        fake = os.path.join(self.tmp.name, "blender")
        with open(fake, "w") as f:
            f.write(FAKE.format(py=sys.executable))
        os.chmod(fake, os.stat(fake).st_mode | stat.S_IEXEC)
        os.environ["LORANZE_BLENDER_BUILD"] = fake
        self._ff, render._ffmpeg = render._ffmpeg, lambda: None   # join with the (fake) Blender, never a real ffmpeg
        self.p = projects.create_project(title="Render test")["id"]
        story.write_story(self.p, STORY)
        for s in ("s1", "s2", "s3"):
            self.save(s)

    def tearDown(self):
        render._ffmpeg = self._ff
        self.tmp.cleanup()
        for k in ("LORANZE_HOME", "LORANZE_BLENDER_BUILD"):
            os.environ.pop(k, None)

    def save(self, s):
        d = projects.shot_path(self.p, s)
        os.makedirs(d, exist_ok=True)
        with open(os.path.join(d, "shot.blend"), "w") as f:
            f.write(s)

    def run_render(self, **b):
        """Starts a render and waits for it to end; returns the last render event."""
        done, box = threading.Event(), {}

        def hear(ev):
            if ev.get("type") == "render" and ev.get("project") == self.p and not ev["render"]["running"]:
                box["r"] = ev["render"]
                done.set()
        server.listen(hear)
        try:
            render.render_all(self.p, {"engine": "workbench", "quality": "draft", **b})
            self.assertTrue(done.wait(20), "the render didn't end")
        finally:
            server._listeners.remove(hear)
        self.assertIsNone(box["r"].get("error"))
        return box["r"]

    def test_scene_then_whole_video(self):
        before = render.read_render(self.p)
        self.assertEqual([(s["id"], s["title"], s["shots"], s["made"], s["video"]) for s in before["scenes"]],
                         [("eve", "Eve", 2, 2, None), ("dawn", "Dawn", 1, 1, None)])

        r = self.run_render(scene="eve")
        out = os.path.join(projects.project_path(self.p), "renders")
        self.assertEqual(projects.read_text(os.path.join(out, "scenes", "eve.mp4")), "s1|s2|")
        self.assertFalse(os.path.exists(os.path.join(out, "final.mp4")))   # a scene isn't the video
        eve = next(s for s in r["scenes"] if s["id"] == "eve")
        self.assertTrue(eve["video"]["url"].startswith(f"/files/{self.p}/renders/scenes/eve.mp4?v="))
        self.assertEqual((eve["video"]["shots"], eve["video"]["changed"]), (2, False))
        self.assertIsNone(next(s for s in r["scenes"] if s["id"] == "dawn")["video"])

        statuses = []

        def hear(ev):
            if ev.get("type") == "render" and ev["render"]["running"]:
                statuses.append({s["id"]: s["status"] for s in ev["render"]["shots"]})
        server.listen(hear)
        try:
            r = self.run_render()
        finally:
            server._listeners.remove(hear)
        self.assertEqual(statuses[-1], {"s1": "reused", "s2": "reused", "s3": "done"})   # the scene's shots weren't rendered again
        self.assertEqual(projects.read_text(os.path.join(out, "final.mp4")), "s1|s2|s3|")
        self.assertIsNotNone(r["final"])

        time.sleep(0.05)
        self.save("s2")   # edited after the scene's render
        eve = next(s for s in render.read_render(self.p)["scenes"] if s["id"] == "eve")
        self.assertTrue(eve["video"]["changed"])

    def test_no_such_scene(self):
        with self.assertRaises(ValueError):
            render.render_all(self.p, {"scene": "nope"})


if __name__ == "__main__":
    unittest.main()
