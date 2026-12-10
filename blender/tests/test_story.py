# SPDX-License-Identifier: GPL-3.0-or-later
# The Story stage without Blender or a real Claude: checking what the AI sends, writing and undoing the board, the
# stage ticks, hooks as versions, and whole story turns with a stand-in `claude` (LORANZE_CC_BIN).
#
import json
import os
import stat
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from loranze_core import projects, server, story  # noqa: E402

BOARD = {
    "brief": {"topic": "Why bridges sway", "audience": "teens", "catch": "A stiff bridge would snap.", "seconds": "45"},
    "hooks": ["A bridge bending like rubber.", "Pip on a wobbly bridge.", "A bridge that dances."],
    "hook": "A bridge bending like rubber.",
    "storyboard": {
        "scenes": [{"id": "S1", "title": "The bridge", "set": "Rope Bridge", "shots": [
            {"id": "s1-01", "seconds": 3, "what": "Pip clings on.", "cast": ["Pip", "pip"], "camera": "low wide", "lines": ["n1", "nope"]},
            {"id": "s1-01", "seconds": "x", "what": "Again.", "cast": [], "camera": "", "lines": []}]}],
        "lines": [{"id": "n1", "who": "narrator", "text": "This bridge is supposed to move."}, {"id": "n2", "text": ""}],
    },
}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.home = self.tmp.name
        os.environ["LORANZE_HOME"] = self.home

    def tearDown(self):
        self.tmp.cleanup()
        os.environ.pop("LORANZE_HOME", None)
        os.environ.pop("LORANZE_CC_BIN", None)

    def new(self, title="", **kw):
        return projects.create_project(title=title, **kw)["id"]


class Checking(Base):
    def test_slugs_numbers_and_drops(self):
        c = story.clean_story(BOARD)
        sb = c["storyboard"]
        self.assertEqual(c["brief"]["seconds"], 45)
        self.assertEqual(sb["scenes"][0]["id"], "s1")
        self.assertEqual(sb["scenes"][0]["set"], "rope-bridge")
        self.assertEqual([s["id"] for s in sb["scenes"][0]["shots"]], ["s1-01", "s1-01-b"])   # ids stay unique
        self.assertEqual(sb["scenes"][0]["shots"][0]["cast"], ["pip"])
        self.assertEqual(sb["scenes"][0]["shots"][0]["lines"], ["n1"])                       # unknown lines dropped
        self.assertEqual(sb["scenes"][0]["shots"][1]["seconds"], 3)
        self.assertEqual([l["id"] for l in sb["lines"]], ["n1"])                              # empty lines dropped

    def test_other_words(self):
        c = story.clean_story({"storyboard": {"characters": [{"name": "Wat"}], "scenes": [{"place": "a windy dock", "shots": [
            {"action": "Wat waves", "size": "wide", "move": "pan"}]}], "lines": [{"speaker": "Wat", "text": "Hi", "shot": "s1-01"}]}})
        sb = c["storyboard"]
        sh = sb["scenes"][0]["shots"][0]
        self.assertEqual([sh["what"], sh["cast"], sh["camera"], sh["lines"]], ["Wat waves", ["wat"], "wide, pan", ["n1"]])
        self.assertEqual(sb["scenes"][0]["set"], "s1")
        self.assertEqual(sb["sets"][0]["about"], "a windy dock")

    def test_refuses(self):
        for bad in ([], "x", {"brief": None}, {"hooks": "x"}, {"storyboard": {"scenes": "no"}}, {"step": "nope"}):
            with self.assertRaises(ValueError):
                story.clean_story(bad)

    def test_block(self):
        ans = "Here.\n```loranze-story\n{\"hook\": \"x\"}\n```\nDone"
        self.assertEqual(story.parse_story_block(ans), {"hook": "x"})
        self.assertEqual(story.without_block(ans), "Here.\n\nDone")
        self.assertEqual(story.without_block("Writing…\n```loranze-story\n{\"half"), "Writing…")
        self.assertIsNone(story.parse_story_block("no block"))

    def test_sketch(self):
        k = story.clean_sketch([{"t": "figure", "x": 500, "y": "40", "size": 30, "pose": "fly", "label": "wat"}, {"t": "nope"},
                                {"type": "sun", "x": 80, "y": 10}, {"t": "path", "d": "M0 0 L10 10 <script>"}])
        self.assertEqual(k, [{"t": "figure", "x": 120, "y": 40, "h": 30, "label": "wat"}, {"t": "sun", "x": 80, "y": 10}])
        self.assertIsNone(story.clean_sketch([{"t": "nope"}]))
        self.assertEqual(len(story.clean_sketch([{"t": "sun", "x": 1, "y": 1}] * 30)), 16)
        w = story.sketch_words(k, {"wat": "Wat"})
        self.assertIn("Wat standing at the middle right, facing us, about 30% of the frame's height", w)
        self.assertIn("the sun/a light at the top right", w)
        self.assertEqual(story.sketch_words(k, {}, True), "")


class Writing(Base):
    def test_write_readable_undo(self):
        p = self.new("Bridges")
        s = story.write_story(p, BOARD)
        self.assertEqual(s["brief"]["hook"], "A bridge bending like rubber.")
        self.assertEqual(s["storyboard"]["cast"][0]["id"], "pip")          # named in a shot: listed
        self.assertEqual(s["storyboard"]["sets"][0]["id"], "rope-bridge")
        d = os.path.join(projects.project_path(p), "story")
        self.assertIn("This bridge is supposed to move.", projects.read_text(os.path.join(d, "script.md")))
        self.assertIn("**Topic:** Why bridges sway", projects.read_text(os.path.join(d, "brief.md")))
        story.write_story(p, {"brief": {"topic": "Changed"}})
        self.assertEqual(story.story_undo(p)["brief"]["topic"], "Why bridges sway")

    def test_sketch_goes_stale_when_edited(self):
        p = self.new("Stale")
        story.write_story(p, {"storyboard": {"scenes": [{"id": "s1", "shots": [{"id": "a", "what": "x", "sketch": [{"t": "sun", "x": 1, "y": 1}]}]}]}}, by="ai")
        sb = story.read_story(p)["storyboard"]
        sb["scenes"][0]["shots"][0]["what"] = "y"
        self.assertTrue(story.write_story(p, {"storyboard": sb})["storyboard"]["scenes"][0]["shots"][0]["sketchStale"])

    def test_stages(self):
        p = self.new("Steps")
        st = story.stage_status(p)
        self.assertEqual([s["open"] for s in st], [True, False, False, False, False])
        self.assertEqual(st[0]["needs"], ["a topic", "a hook", "a script", "shots"])
        projects.write_stage(p, "studio")
        story.stage_status(p)
        self.assertEqual(projects.read_project(p)["stage"], "story")   # back to the first one to finish

    def test_topics_and_stars(self):
        p = self.new("")
        self.assertEqual(story.read_story(p)["brief"]["step"], "topic")
        story.write_story(p, {"topics": [{"title": "The bank tunnel", "angle": "He got stuck.", "scores": {"hook": 9, "style": "", "demand": "4"}}]})
        t = story.read_story(p)["brief"]["topics"][0]
        self.assertEqual(t["scores"], {"hook": 5, "style": 3, "demand": 4})
        story.write_story(p, {"star": {"id": t["id"], "on": True}})
        story.write_story(p, {"topics": [{"id": t["id"], "title": "The bank tunnel"}]})
        self.assertTrue(story.read_story(p)["brief"]["topics"][0]["starred"])   # a card keeps its star
        s = story.choose_topic(p, t["id"])
        self.assertEqual([s["brief"]["step"], s["brief"]["topic"], projects.read_project(p)["title"]], ["story", "The bank tunnel", "The bank tunnel"])


class Turns(Base):
    def fake(self, answer):
        """A stand-in `claude`: records its arguments and input, says one step, then answers."""
        b = os.path.join(self.home, "fake-claude")
        with open(b, "w") as f:
            f.write(f"""#!{sys.executable}
import json, sys
inp = sys.stdin.read()
a = sys.argv[1:]
known = {json.dumps(os.path.join(self.home, "sessions"))}
had = open(known).read().split() if __import__("os").path.exists(known) else []
if "--resume" in a and a[a.index("--resume") + 1] not in had:   # as Claude Code does
    print(json.dumps({{"type": "result", "subtype": "error_during_execution", "is_error": True, "num_turns": 0}}), flush=True)
    print("No conversation found with session ID: " + a[a.index("--resume") + 1], file=sys.stderr)
    sys.exit(1)
sid = a[a.index("--session-id") + 1] if "--session-id" in a else a[a.index("--resume") + 1]
open(known, "a").write(sid + "\\n")
runs = {json.dumps(os.path.join(self.home, "runs"))}
open(runs, "a").write("run\\n")
json.dump({{"args": a, "input": inp}}, open({json.dumps(os.path.join(self.home, "args.json"))}, "w"))
text = {json.dumps(answer)}
for m in ({{"type": "system", "subtype": "init", "session_id": sid}},
          {{"type": "assistant", "message": {{"content": [{{"type": "tool_use", "name": "WebSearch", "input": {{"query": "heist shorts"}}}}]}}}},
          {{"type": "assistant", "message": {{"content": [{{"type": "text", "text": text}}]}}}},
          {{"type": "result", "result": text, "total_cost_usd": 0}}):
    print(json.dumps(m), flush=True)
""")
        os.chmod(b, os.stat(b).st_mode | stat.S_IEXEC)
        os.environ["LORANZE_CC_BIN"] = b

    def wait_turn(self, p):
        """Starts listening for the end of the project's story turn; call the returned fn to wait for it."""
        got, steps, done = {}, [], threading.Event()

        def hear(ev):
            if ev.get("type") == "story-ai" and ev.get("project") == p:
                if ev["phase"] == "step":
                    steps.append(ev["say"])
                if ev["phase"] in ("done", "error"):
                    got.update(ev)
                    done.set()
        server.listen(hear)

        def wait():
            self.assertTrue(done.wait(30), "the turn didn't end")
            server._listeners.remove(hear)
            return got, steps, json.loads(projects.read_text(os.path.join(self.home, "args.json")))
        return wait

    @staticmethod
    def sys_prompt(args):
        return args[args.index("--append-system-prompt") + 1]

    def test_topic_step(self):
        block = "```loranze-story\n" + json.dumps({"topics": [{"title": "The bank tunnel", "angle": "He got stuck.", "scores": {"hook": 5, "style": 4, "demand": 4}}]}) + "\n```"
        self.fake(f"I found a good one.\n{block}")
        p = self.new("")
        wait = self.wait_turn(p)
        story.story_ai_start(p, {"message": "history heists"})
        ev, steps, ran = wait()
        args = ran["args"]
        self.assertEqual([ev["phase"], ev["updated"], ev["text"]], ["done", True, "I found a good one."])
        self.assertEqual(steps, ["Searching the web: heist shorts"])
        self.assertEqual(args[args.index("--tools") + 1], "WebSearch,WebFetch")
        self.assertEqual(json.loads(args[args.index("--mcp-config") + 1]), {"mcpServers": {}})
        self.assertIn("FIRST STEP", self.sys_prompt(args))
        self.assertIn("history heists", ran["input"])
        self.assertEqual(story.read_story(p)["brief"]["topics"][0]["title"], "The bank tunnel")
        self.assertTrue(story.read_story_chat(p)[-1]["done"])
        self.assertTrue(os.path.exists(os.path.join(projects.project_path(p), "agent", "session")))

    def test_lost_session(self):
        """A session file naming a conversation that never began (a first turn that failed): a new one, and the turn."""
        self.fake("Hello again.")
        p = self.new("")
        f = os.path.join(projects.project_path(p), "agent", "session")
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f, "w") as fh:
            fh.write("8f1368ed-0000-4c12-bee1-30e248b5ba51")
        wait = self.wait_turn(p)
        story.story_ai_start(p, {"message": "hi"})
        ev, _, ran = wait()
        self.assertEqual(ev["phase"], "done")
        self.assertIn("--session-id", ran["args"])
        self.assertNotEqual(projects.read_text(f).strip(), "8f1368ed-0000-4c12-bee1-30e248b5ba51")
        self.assertEqual(projects.read_text(os.path.join(self.home, "runs")).split(), ["run"])   # the failed resume never ran a turn

    def test_draft_from_topic(self):
        sb = {"scenes": [{"id": "s1", "set": "vault", "shots": [{"id": "s1-01", "seconds": 3, "what": "Digging.", "cast": ["max"], "lines": ["n1"]}]}],
              "lines": [{"id": "n1", "who": "narrator", "text": "He dug for months."}]}
        self.fake("Here's a first draft.\n```loranze-story\n" + json.dumps({"hooks": ["A", "B", "C"], "hook": "A", "storyboard": sb}) + "\n```")
        p = self.new("")
        story.write_story(p, {"topics": [{"id": "t", "title": "The bank tunnel", "angle": "He got stuck."}], "brief": {"notes": "funny, no gore"}})
        wait = self.wait_turn(p)
        story.use_topic(p, "t")
        ev, _, ran = wait()
        s = story.read_story(p)
        self.assertEqual([ev["phase"], s["brief"]["step"], s["brief"]["hook"], s["storyboard"]["lines"][0]["text"]], ["done", "story", "A", "He dug for months."])
        self.assertTrue(story.stage_status(p)[0]["done"])
        self.assertIn("Draft the whole story now", ran["input"])
        self.assertIn("funny, no gore", ran["input"])
        self.assertNotIn('"topics"', ran["input"])   # the other ideas aren't sent once past the topic step
        self.assertIn("STORY stage", self.sys_prompt(ran["args"]))

    def test_hooks_are_versions(self):
        def shot(what):
            return {"storyboard": {"scenes": [{"id": "s1", "shots": [{"id": "s1-01", "seconds": 3, "what": what, "lines": ["n1"]}]}], "lines": [{"id": "n1", "who": "narrator", "text": what}]}}
        p = self.new("Hooks")
        story.write_story(p, {"brief": {"topic": "Hooks"}, "step": "story", "hooks": ["A", "B"], "hook": "A", **shot("Opening for A")})
        self.fake("Reworked.\n```loranze-story\n" + json.dumps(shot("Opening for B")) + "\n```")
        wait = self.wait_turn(p)
        b = story.choose_hook(p, {"hook": "B"})
        self.assertEqual([b["restored"], b["reworking"]], [False, True])
        wait()

        def first():
            return story.read_story(p)["storyboard"]["scenes"][0]["shots"][0]["what"]
        self.assertEqual(first(), "Opening for B")
        back = story.choose_hook(p, {"hook": "A"})
        self.assertEqual([back["restored"], back["reworking"], first()], [True, False, "Opening for A"])
        self.assertEqual([story.choose_hook(p, {"hook": "B"})["restored"], first()], [True, "Opening for B"])
        # new hooks from the AI keep the ones that have versions
        story.write_story(p, {"hooks": ["C", "D"]}, by="ai")
        self.assertEqual(story.read_story(p)["brief"]["hooks"], ["A", "B", "C", "D"])
        self.assertEqual([v["version"] for v in story.hook_versions(p)], [True, True, False, False])

    def test_claude_missing(self):
        os.environ["LORANZE_CC_BIN"] = os.path.join(self.home, "no-such-claude")
        p = self.new("Missing")
        story.write_story(p, {"step": "story"})
        wait = self.wait_turn(p)
        story.story_ai_start(p, {"message": "hi"})
        done = threading.Event()
        ev = {}

        def w():
            try:
                ev.update(wait()[0])
            except Exception:
                pass
            done.set()
        # the fake never ran, so args.json doesn't exist: just wait for the event
        threading.Thread(target=w, daemon=True).start()
        done.wait(10)
        self.assertNotIn(p, story._running)
        self.assertIn("couldn't be started", story.read_story_chat(p)[-1]["error"])


if __name__ == "__main__":
    unittest.main()
