# SPDX-License-Identifier: GPL-3.0-or-later
# The logs Mission Control shows: their last lines, with tokens and keys blanked; and no other file can be asked for.
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from loranze_core import logs  # noqa: E402

# made-up values in the shapes Loranze's tokens and API keys have
FAKE_TOKEN = "ab" * 24
FAKE_KEY = "sk-" + "x" * 24


class Logs(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["LORANZE_HOME"] = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()
        os.environ.pop("LORANZE_HOME", None)

    def test_last_lines_blanked(self):
        os.makedirs(os.path.join(self.tmp.name, "logs"))
        lines = [f"line {i}" for i in range(30)]
        lines.append(f"Open: http://127.0.0.1:5/?t={FAKE_TOKEN}&x=1")
        lines.append(f"key {FAKE_KEY} and bridge {'0123456789abcdef' * 3}")
        with open(os.path.join(self.tmp.name, "logs", "blender.log"), "w") as f:
            f.write("\n".join(lines) + "\n\n")
        t = logs.tail_log("blender", 20)
        self.assertEqual(len(t["lines"]), 20)
        self.assertTrue(t["cut"])
        self.assertEqual(t["lines"][-2], "Open: http://127.0.0.1:5/?t=•••&x=1")
        self.assertEqual(t["lines"][-1], "key ••• and bridge •••")
        self.assertEqual(t["lines"][0], "line 12")

    def test_empty_and_refused(self):
        self.assertEqual(logs.tail_log("ai")["lines"], [])
        with self.assertRaisesRegex(ValueError, "no such log"):
            logs.tail_log("../../etc/passwd")


if __name__ == "__main__":
    unittest.main()
