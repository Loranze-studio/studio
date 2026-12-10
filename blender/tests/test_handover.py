# SPDX-License-Identifier: GPL-3.0-or-later
# The handover (shots.py): each file keeps one; a fresh AI session reads it first and leaves it rewritten (the
# HANDOVER block at the end of its answer).
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from loranze_core import projects, shots  # noqa: E402


class Handover(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["LORANZE_HOME"] = self.tmp.name
        self.p = projects.create_project(title="Handover test")["id"]
        self.s = "s1"
        os.makedirs(shots.slot_dir(self.p, self.s), exist_ok=True)

    def tearDown(self):
        self.tmp.cleanup()
        os.environ.pop("LORANZE_HOME", None)

    def test_parse(self):
        self.assertEqual(shots.handover_of("Done.\n\nHANDOVER:\n- made Lock\n- camera to the rail"), "- made Lock\n- camera to the rail")
        self.assertEqual(shots.handover_of("**Handover:**\n- x"), "- x")
        self.assertIsNone(shots.handover_of("the handover: mid-sentence, no block"))
        self.assertIsNone(shots.handover_of(None))
        self.assertEqual(len(shots.handover_of("HANDOVER:\n" + "x" * 9000)), shots.HANDOVER_MAX)

    def test_one_handover_per_file(self):
        self.assertIn("No handover yet", shots._handover_brief(self.p, self.s))
        shots.keep_handover(self.p, self.s, "Done: s1-01 acted.\nLeft: s1-02.", "s1-01")
        brief = shots._handover_brief(self.p, self.s)
        self.assertIn("Done: s1-01 acted.", brief)
        self.assertNotIn("<!--", brief)
        shots.keep_handover(self.p, self.s, "Done: s1-01, s1-02.\nLeft: nothing.", "s1-02")   # rewritten, not added to
        brief = shots._handover_brief(self.p, self.s)
        self.assertIn("Left: nothing.", brief)
        self.assertNotIn("Left: s1-02.", brief)


if __name__ == "__main__":
    unittest.main()
