# SPDX-License-Identifier: GPL-3.0-or-later
# Types of video (formats/): read and checked, a new video always gets one, and the story is measured against it
# (words for the length, the pace, who speaks, the hero frames).
import os
import re
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from loranze_core import agent, projects, story, videotypes  # noqa: E402


def say(n):
    return " ".join(f"word{i}" for i in range(n))


def shot(sid, seconds, what="a shot"):
    return {"id": sid, "seconds": seconds, "what": what, "cast": [], "camera": "", "lines": []}


class Types(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["LORANZE_HOME"] = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()
        os.environ.pop("LORANZE_HOME", None)

    def check(self, p, name):
        return next(c for c in videotypes.type_report(p)["checks"] if c["name"] == name)

    def test_listed_and_read(self):
        self.assertEqual([t["id"] for t in projects.list_video_types()][:2], ["explainer", "story-short"])
        ss = projects.read_video_type("story-short")
        self.assertEqual(ss["voice"], "characters")
        self.assertEqual(ss["heroFrames"], ["OPENING", "REVEAL", "FINAL"])
        self.assertTrue(ss["checks"]["story"])
        self.assertIsNone(projects.read_video_type("../styles"))
        self.assertIsNone(projects.read_video_type("nope"))

    def test_new_video_gets_a_type(self):
        self.assertEqual(projects.read_project(projects.create_project(title="A", videoType="story-short")["id"])["videoType"], "story-short")
        self.assertEqual(projects.read_project(projects.create_project(title="B", videoType="bogus")["id"])["videoType"], "explainer")

    def test_brief_per_turn(self):
        self.assertRegex(agent.format_brief("story-short", "story"), "This video's type: Story short")
        self.assertRegex(agent.format_brief("explainer", "blender"), "narrator is talking over this shot")
        self.assertEqual(agent.format_brief("../x", "story"), "")
        self.assertEqual(agent.format_brief(None, "story"), "")
        self.assertRegex(agent.format_brief("story-short", "cast"), "want")

    def test_every_type_has_its_notes(self):
        all_ = projects.list_video_types()
        self.assertEqual([t["id"] for t in all_], ["explainer", "story-short", "character-comedy", "documentary", "cinematic", "product", "animation"])
        for t in all_:
            self.assertGreater(len(projects.type_note(t["id"], "animate")), 200, t["id"])
            for n in ("story", "characters", "director"):
                self.assertTrue(projects.type_note(t["id"], n), f"{t['id']} has no {n}.md")
            for h in t["heroFrames"]:
                self.assertRegex(projects.type_note(t["id"], "story"), re.escape(f'"{h}:"'))
        self.assertRegex(projects.type_note("story-short", "animate"), "OPENING, REVEAL or FINAL")
        self.assertRegex(projects.type_note("explainer", "animate"), "picture follows the words")
        self.assertEqual(projects.type_note("../styles/toon-shorts", "animate"), "")
        self.assertEqual(projects.type_note(None, "animate"), "")

    def test_explainer_measured(self):
        p = projects.create_project(title="Sky", videoType="explainer")["id"]
        story.write_story(p, {"brief": {"seconds": 60}})
        self.assertEqual(self.check(p, "Script length")["state"], "todo")
        story.write_story(p, {"storyboard": {
            "cast": [{"id": "kid", "name": "Kid"}], "sets": [],
            "scenes": [{"id": "sc1", "title": "One", "shots": [shot(f"s{i + 1}", 3) for i in range(20)]}],
            "lines": [{"id": "l1", "who": "narrator", "text": say(130)}, {"id": "l2", "who": "kid", "text": say(20)}]}})
        for name in ("Script length", "Video length", "Pace", "Who speaks"):
            self.assertEqual(self.check(p, name)["state"], "ok", name)
        story.write_story(p, {"storyboard": {
            "cast": [{"id": "kid", "name": "Kid"}], "sets": [],
            "scenes": [{"id": "sc1", "title": "One", "shots": [*[shot(f"s{i + 1}", 3) for i in range(16)], shot("s17", 12)]}],
            "lines": [{"id": "l1", "who": "narrator", "text": say(40)}, {"id": "l2", "who": "kid", "text": say(200)}]}})
        self.assertEqual(self.check(p, "Script length")["state"], "warn")
        self.assertEqual(self.check(p, "Pace")["state"], "warn")
        self.assertRegex(self.check(p, "Pace")["say"], r"s17 \(12 s\)")
        self.assertEqual(self.check(p, "Who speaks")["state"], "warn")
        self.assertTrue(any(c["stage"] == "animate" and c["state"] == "todo" for c in videotypes.type_report(p)["checks"]))

    def test_hero_frames(self):
        p = projects.create_project(title="Heist", videoType="story-short")["id"]
        story.write_story(p, {"storyboard": {"cast": [], "sets": [], "lines": [], "scenes": [{"id": "sc1", "title": "One", "shots": [
            shot("s1", 4, "OPENING: the vault door"), shot("s2", 4, "Reveal: it's empty")]}]}})
        c = self.check(p, "Hero frames")
        self.assertEqual(c["state"], "warn")
        self.assertRegex(c["say"], "FINAL")
        self.assertNotRegex(c["say"], "REVEAL")


if __name__ == "__main__":
    unittest.main()
