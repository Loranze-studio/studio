# SPDX-License-Identifier: GPL-3.0-or-later
# python3 -m unittest discover -s blender/tests   (plain Python: these parts of the core don't need Blender)
import json
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from loranze_core import projects  # noqa: E402


class Projects(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["LORANZE_HOME"] = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()
        os.environ.pop("LORANZE_HOME", None)

    def test_slug_and_ids(self):
        self.assertEqual(projects.slug("Why the Sky is Blue?!"), "why-the-sky-is-blue")
        self.assertEqual(projects.slug("!!!"), "untitled")
        with self.assertRaises(ValueError):
            projects.project_path("../etc")
        with self.assertRaises(ValueError):
            projects.shot_path("ok", "a/b")

    def test_title_from_idea(self):
        self.assertEqual(projects.title_from("Why is the sky blue. Then more."), "Why is the sky blue")
        long = "A " + "very " * 30 + "long idea."
        t = projects.title_from(long)
        self.assertTrue(t.endswith("…") and len(t) <= 71)

    def test_create_read_and_rename(self):
        p = projects.create_project(options={"idea": "How a seed becomes a tree. It grows.", "length": 59.5})
        self.assertEqual(p["title"], "How a seed becomes a tree")
        self.assertTrue(p["titleAuto"])
        self.assertEqual(p["options"]["length"], 60)          # rounded as JavaScript does
        r = projects.read_project(p["id"])
        self.assertEqual(r["stage"], "story")
        self.assertEqual(r["shots"], [])
        self.assertTrue(projects.ai_title(p["id"], "Seeds"))
        projects.write_title(p["id"], "My seeds")
        meta = json.loads(projects.read_text(os.path.join(projects.project_path(p["id"]), "loranze.json")))
        self.assertEqual(meta["title"], "My seeds")
        self.assertNotIn("titleAuto", meta)                   # a title the user chose stays
        self.assertFalse(projects.ai_title(p["id"], "Other"))
        self.assertEqual([x["id"] for x in projects.list_projects()], [p["id"]])

    def test_same_title_gets_a_new_id(self):
        a = projects.create_project(title="Same")
        b = projects.create_project(title="Same")
        self.assertNotEqual(a["id"], b["id"])

    def test_stage(self):
        p = projects.create_project(title="Stages")
        self.assertEqual(projects.write_stage(p["id"], "world"), "world")
        with self.assertRaises(ValueError):
            projects.write_stage(p["id"], "nope")

    def test_clean_options(self):
        o = projects.clean_options({"dim": "2d", "length": 9999, "sound": {"music": 1, "musicMood": "auto"}, "rules": [" a ", ""]})
        self.assertEqual(o["dim"], "2d")
        self.assertEqual(o["length"], 600)
        self.assertEqual(o["sound"], {"voiceover": True, "music": True, "sfx": True})
        self.assertEqual(o["rules"], ["a"])
        self.assertIsNone(projects.clean_options("x"))


if __name__ == "__main__":
    unittest.main()
