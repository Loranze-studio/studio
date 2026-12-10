# SPDX-License-Identifier: GPL-3.0-or-later
# The Characters, World and Animate stages with a stand-in Blender (LORANZE_BLENDER_BUILD): looks checked against the
# template, built into the shared library, reused by a second video, "everywhere or just this video" when a shared
# one changes, the story's places, and shots assembled from their cards.
import json
import os
import stat
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from loranze_core import animate, characters as C, library, projects, server, sets, shots, story  # noqa: E402

FAKE = """#!{py}
import json, os, sys
d = sys.argv[sys.argv.index("--") + 1]
if os.path.exists(os.path.join(d, "assemble.json")):   # a shot
    spec = json.load(open(os.path.join(d, "assemble.json")))
    open(os.path.join(d, "shot.blend"), "w").write(json.dumps(spec))
    print("LORANZE_BUILT {{}}"); sys.exit(0)
item = json.load(open(os.path.join(d, "item.json")))
if item.get("look") and item["look"]["hair"]["colour"] == "#000001":
    print("Error: the template broke", file=sys.stderr); sys.exit(1)
open(os.path.join(d, "item.blend"), "w").write("blend v%d" % item["version"])
open(os.path.join(d, "thumb.png"), "w").write("png")
print("LORANZE_BUILT " + json.dumps({{"collection": item["name"], "parts": 40}}))
"""

STORY = {"storyboard": {
    "sets": [{"id": "trench", "name": "The trench", "about": "Muddy, sandbags"}],
    "cast": [{"id": "alfie", "name": "Alfie", "about": "British private, jumpy"}, {"id": "karl", "name": "Karl", "about": "German soldier"}],
    "scenes": [{"id": "eve", "title": "Eve", "set": "trench", "shots": [{"id": "s1", "what": "Alfie waves at Karl", "cast": ["alfie", "karl"], "lines": []}]}],
    "lines": []}}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = self.tmp.name
        os.environ["LORANZE_HOME"] = self.home
        fake = os.path.join(self.home, "blender")
        with open(fake, "w") as f:
            f.write(FAKE.format(py=sys.executable))
        os.chmod(fake, os.stat(fake).st_mode | stat.S_IEXEC)
        os.environ["LORANZE_BLENDER_BUILD"] = fake
        self.listening = []

    def tearDown(self):
        for fn in self.listening:
            if fn in server._listeners:
                server._listeners.remove(fn)
        self.tmp.cleanup()
        for k in ("LORANZE_HOME", "LORANZE_BLENDER_BUILD"):
            os.environ.pop(k, None)

    def new(self, title):
        p = projects.create_project(title=title)["id"]
        story.write_story(p, STORY)
        return p

    def built(self, p, as_):
        """Waits for the character's build to end; returns its cast event."""
        done, box = threading.Event(), {}

        def hear(ev):
            if ev.get("type") == "cast" and ev.get("project") == p and ev.get("as") == as_ and ev.get("phase") in ("built", "error") and not done.is_set():
                box["ev"] = ev
                done.set()
        server.listen(hear)
        self.listening.append(hear)

        def wait():
            self.assertTrue(done.wait(20), "the build didn't end")
            return box["ev"]
        return wait


class Looks(Base):
    def test_found_in_any_block(self):
        look = {"hair": {"style": "side"}}
        self.assertEqual(C.parse_cast_block("x\n```loranze-cast\n" + json.dumps({"characters": [{"id": "a", "look": look}]}) + "\n```"), {"characters": [{"id": "a", "look": look}]})
        self.assertEqual(C.parse_cast_block("x\n```loranze-story\n" + json.dumps({"cast": [{"id": "a", "look": look}]}) + "\n```"), {"characters": [{"id": "a", "look": look}]})
        self.assertIsNone(C.parse_cast_block("```loranze-story\n" + json.dumps({"cast": [{"id": "a", "about": "no look"}]}) + "\n```"))

    def test_only_what_the_template_builds(self):
        v = C.vocabulary("toon-shorts")
        l = C.clean_look({"build": "huge", "height": 3, "hair": {"style": "spiky", "colour": "D9532B"}, "shirt": "#123456",
                          "extras": ["glasses", "jetpack", "glasses"], "face": {"eyes": "lasers", "mouth": "grin"}, "pose": "wave"}, v, "pip")
        self.assertEqual(l["build"], "regular")
        self.assertEqual(l["height"], 1.2)
        self.assertEqual(l["hair"], {"style": "spiky", "colour": "#d9532b"})
        self.assertEqual(l["shirt"]["colour"], "#123456")
        self.assertEqual(l["extras"], ["glasses"])
        self.assertEqual(l["face"], {"eyes": "dots", "brows": "flat", "mouth": "grin"})
        self.assertEqual(l["pose"], "wave")

    def test_any_style(self):
        v = {"style": "puppets", "palette": ["#112233"], "aliases": {"fur": "fur.colour", "colours.scarf": "scarf"}, "moods": ["calm", "grumpy"],
             "fields": [{"path": "ears", "kind": "one", "list": ["floppy", "pointy"], "default": "pointy"},
                        {"path": "fur.colour", "kind": "colour", "default": "palette"},
                        {"path": "scarf", "kind": "colour", "optional": True},
                        {"path": "size", "kind": "range", "min": 0.5, "max": 2, "default": 1},
                        {"path": "mood", "kind": "one", "list": "moods", "default": "calm"}]}
        self.assertEqual(C.clean_look({"ears": "floppy", "fur": "#AABBCC", "colours": {"scarf": "#ff0000"}, "size": 9, "mood": "grumpy", "wings": True}, v),
                         {"ears": "floppy", "fur": {"colour": "#aabbcc"}, "scarf": "#ff0000", "size": 2, "mood": "grumpy"})
        self.assertEqual(C.clean_look({}, v, "x"), {"ears": "pointy", "fur": {"colour": "#112233"}, "size": 1, "mood": "calm"})

    def test_list_fields(self):
        v = {"style": "puppets", "fields": [{"path": "badges", "kind": "list", "max": 2, "fields": [
            {"path": "shape", "kind": "one", "list": ["star", "dot"], "default": "dot"},
            {"path": "colour", "kind": "colour", "default": "#ffffff"},
            {"path": "size", "kind": "range", "min": 0.5, "max": 2, "default": 1}]}]}
        self.assertEqual(C.clean_look({"badges": [{"shape": "star", "colour": "#FF0000", "size": 9, "glitter": True}, "nonsense", {"shape": "cube"}, {"shape": "star"}]}, v),
                         {"badges": [{"shape": "star", "colour": "#ff0000", "size": 2}, {"shape": "dot", "colour": "#ffffff", "size": 1}]})
        self.assertEqual(C.clean_look({}, v), {"badges": []})

    def test_colour_map_and_example(self):
        v = C.vocabulary("toon-shorts")
        l = C.clean_look({"hair": "curly", "sleeves": "long", "details": ["pocket"], "lower": "trousers", "extras": ["cap"],
                          "colors": {"hair": "#6B3E1F", "top": "#2F6FD6", "lower": "#2a2a2a", "cap": "#D62B2B"}}, v, "tess")
        self.assertEqual([l["hair"]["style"], l["hair"]["colour"], l["shirt"]["colour"], l["shirt"]["sleeves"], l["lower"]["kind"], l["lower"]["colour"], l["extra_colour"]],
                         ["curly", "#6b3e1f", "#2f6fd6", "long", "trousers", "#2a2a2a", "#d62b2b"])
        self.assertEqual(l["shirt"]["details"], ["pocket"])
        self.assertEqual(C.clean_look(v["example"], v, "x")["shirt"]["colour"], "#2f6fd6")


class Cast(Base):
    def test_the_cast_shared_and_kept(self):
        a, b = self.new("Truce"), self.new("Truce part 2")
        c = C.read_cast(a)
        self.assertEqual([[x["id"], x["shots"], x["use"]] for x in c["cast"]], [["alfie", ["s1"], None], ["karl", ["s1"], None]])
        self.assertEqual(next(s for s in story.stage_status(a) if s["stage"] == "characters")["needs"], ["alfie", "karl"])
        # built into the shared library, and the video records that it uses it
        wait = self.built(a, "alfie")
        self.assertTrue(C.change_look(a, "alfie", {"hair": {"style": "side", "colour": "#5a3a1e"}, "shirt": {"colour": "#6b7a3a"}}, None)["started"])
        self.assertEqual(wait()["phase"], "built")
        self.assertTrue(os.path.exists(os.path.join(library.item_dir("character", "alfie"), "item.blend")))
        alfie = C.read_cast(a)["cast"][0]
        self.assertEqual(alfie["use"], {"kind": "character", "as": "alfie", "id": "alfie", "from": "library", "version": 1})
        self.assertEqual(alfie["item"]["look"]["hair"]["style"], "side")
        self.assertTrue(alfie["item"]["thumb"])
        # another video uses it from the library
        self.assertEqual([i["id"] for i in C.read_cast(b)["library"]], ["alfie"])
        C.use_from_library(b, "alfie", "alfie")
        self.assertEqual(C.read_cast(b)["cast"][0]["use"]["id"], "alfie")
        self.assertEqual(C.read_cast(b)["library"], [])
        # changing a shared one asks first: everywhere…
        self.assertEqual(C.change_look(a, "alfie", {"hair": {"style": "spiky"}}, None), {"ask": ["Truce part 2"]})
        self.assertEqual(C.read_cast(a)["cast"][0]["pending"]["hair"]["style"], "spiky")
        wait = self.built(a, "alfie")
        C.answer_pending(a, "alfie", "everywhere")
        wait()
        self.assertEqual(C.read_cast(a)["cast"][0]["item"]["version"], 2)
        in_b = C.read_cast(b)["cast"][0]
        self.assertEqual(in_b["item"]["look"]["hair"]["style"], "spiky")
        self.assertTrue(in_b["newer"])
        # …or just this video: a copy in the project, the library left alone
        self.assertIn("ask", C.change_look(b, "alfie", {"hair": {"style": "bald"}}, None))
        wait = self.built(b, "alfie")
        C.answer_pending(b, "alfie", "here")
        wait()
        in_b = C.read_cast(b)["cast"][0]
        self.assertEqual(in_b["use"]["from"], "project")
        self.assertEqual(in_b["item"]["look"]["hair"]["style"], "bald")
        self.assertTrue(os.path.exists(os.path.join(library.item_dir("character", "alfie", b), "item.blend")))
        self.assertEqual(C.read_cast(a)["cast"][0]["item"]["look"]["hair"]["style"], "spiky")
        wait = self.built(a, "alfie")
        self.assertTrue(C.change_look(a, "alfie", {"hair": {"style": "bowl"}}, None)["started"])   # no one else uses it now
        wait()
        # a taken name gets its own library id
        o = self.new("Other")
        wait = self.built(o, "alfie")
        self.assertEqual(C.change_look(o, "alfie", {}, None)["id"], "alfie-2")
        wait()

    def test_failed_build(self):
        a = self.new("Truce")
        wait = self.built(a, "karl")
        C.change_look(a, "karl", {"hair": {"colour": "#000001"}}, None)
        ev = wait()
        self.assertEqual(ev["phase"], "error")
        self.assertRegex(ev["message"], "the template broke")
        self.assertFalse(C.read_cast(a)["cast"][1]["item"]["built"])
        self.assertIn("karl", next(s for s in story.stage_status(a) if s["stage"] == "characters")["needs"])


class SetsAndShots(Base):
    def test_sets_listed(self):
        p = self.new("Sets")
        s = sets.read_sets(p)
        self.assertEqual([[x["id"], x["name"], [c["id"] for c in x["scenes"]], x["shots"], x["use"]] for x in s["sets"]], [["trench", "The trench", ["eve"], ["s1"], None]])
        self.assertEqual(s["selected"], "trench")
        self.assertEqual(next(x for x in story.stage_status(p) if x["stage"] == "world")["needs"], ["trench"])
        with self.assertRaisesRegex(ValueError, "isn't started"):
            shots.slot_dir(p, "set--trench")
        self.assertRegex(shots.slot_dir(p, "s1"), r"shots/s1$")

    def test_shot_assembled(self):
        p = self.new("Shots")
        s = animate.read_animate(p)["shots"][0]
        self.assertEqual([s["id"], s["made"], s["set"], [c["id"] for c in s["cast"]]], ["s1", False, "trench", ["alfie", "karl"]])
        self.assertEqual(s["missing"], ["the set The trench (World)", "Alfie (Characters)", "Karl (Characters)"])
        with self.assertRaisesRegex(ValueError, "needs the set"):
            animate.make_shot(p, "s1")
        for c in ("alfie", "karl"):
            wait = self.built(p, c)
            C.change_look(p, c, {}, None)
            wait()
        use = {"kind": "set", "as": "trench", "id": library.free_id("set", "trench"), "from": "library"}
        library.write_item("set", use["id"], {"name": "The trench"})
        library.set_use(p, use)
        for f, t in (("item.blend", "set"), ("thumb.png", "png")):
            with open(os.path.join(library.item_dir("set", use["id"]), f), "w") as fh:
                fh.write(t)
        self.assertEqual(animate.read_animate(p)["shots"][0]["missing"], [])
        animate.make_shot(p, "s1")
        self.assertTrue(animate.read_animate(p)["shots"][0]["made"])
        spec = json.loads(projects.read_text(os.path.join(projects.shot_path(p, "s1"), "shot.blend")))
        self.assertEqual(spec["frames"], 72)   # 3 s at 24 fps
        self.assertRegex(spec["set"]["file"], r"library/sets/trench(-\d)?/item\.blend$")
        self.assertEqual([c["name"] for c in spec["cast"]], ["Alfie", "Karl"])
        self.assertEqual(next(x for x in story.stage_status(p) if x["stage"] == "animate")["needs"], [])
        self.assertEqual(animate.make_shot(p, "s1"), {"made": True, "kept": True})


if __name__ == "__main__":
    unittest.main()
