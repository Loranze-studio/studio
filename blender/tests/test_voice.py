# SPDX-License-Identifier: GPL-3.0-or-later
# The Voice step against a stand-in ElevenLabs (a local server): recording only what changed, word timings, the
# shots timed from the voice. No real key, no real characters spent.
import base64
import http.server
import json
import os
import sys
import tempfile
import threading
import unittest

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from loranze_core import elevenlabs, projects, server, sound, story, voice  # noqa: E402

SPOKEN = []
MUSIC = []


class FakeElevenLabs(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a):
        pass

    def _json(self, v, extra=()):
        b = json.dumps(v).encode()
        self.send_response(200)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(b)))
        for k, x in extra:
            self.send_header(k, x)
        self.end_headers()
        self.wfile.write(b)

    def do_GET(self):
        assert self.headers["xi-api-key"] == "test-key"
        self._json({"voices": [{"voice_id": "XrExE9yKIg1WjnnlVkGX", "name": "Matilda", "category": "premade", "labels": {"gender": "female"}, "preview_url": "https://x/m.mp3"},
                               {"voice_id": "pip-voice", "name": "Squeaky", "category": "premade"}]})

    def do_POST(self):
        b = json.loads(self.rfile.read(int(self.headers["content-length"])))
        if self.path.startswith("/v1/music"):
            MUSIC.append({"path": self.path, **b})
            data = b"music:%d" % b["music_length_ms"]
            self.send_response(200)
            self.send_header("content-type", "audio/mpeg")
            self.send_header("content-length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return
        SPOKEN.append({"voice": self.path.split("/")[3], **b})
        chars = list(b["text"])   # 0.1 s per character
        self._json({"audio_base64": base64.b64encode(f"mp3:{b['text']}".encode()).decode(),
                    "alignment": {"characters": chars, "character_start_times_seconds": [i / 10 for i in range(len(chars))],
                                  "character_end_times_seconds": [(i + 1) / 10 for i in range(len(chars))]}},
                   extra=[("character-cost", str(len(chars)))])


SB = {"scenes": [{"id": "s1", "shots": [
    {"id": "s1-01", "seconds": 3, "what": "Hook.", "lines": ["n1"]},
    {"id": "s1-02", "seconds": 3, "what": "Pip squeaks.", "lines": ["p1", "n2"]},
    {"id": "s1-03", "seconds": 2, "what": "A silent beat.", "lines": []}]}],
    "lines": [{"id": "n1", "who": "narrator", "text": "Stuck in a bank."}, {"id": "p1", "who": "pip", "text": "Oops."}, {"id": "n2", "who": "narrator", "text": "Very stuck."}]}


class Voice(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        os.environ.update(LORANZE_HOME=cls.tmp.name, ELEVENLABS_API_KEY="test-key")
        cls.http = http.server.ThreadingHTTPServer(("127.0.0.1", 0), FakeElevenLabs)
        threading.Thread(target=cls.http.serve_forever, daemon=True).start()
        os.environ["LORANZE_ELEVENLABS_URL"] = f"http://127.0.0.1:{cls.http.server_address[1]}"
        elevenlabs._cached.update(at=0, voices=None)
        cls.p = projects.create_project(title="Voice")["id"]
        story.write_story(cls.p, {"storyboard": SB})

    @classmethod
    def tearDownClass(cls):
        cls.http.shutdown()
        cls.http.server_close()
        cls.tmp.cleanup()
        for k in ("LORANZE_HOME", "ELEVENLABS_API_KEY", "LORANZE_ELEVENLABS_URL"):
            os.environ.pop(k, None)

    def record(self):
        done = threading.Event()
        got = {}

        def hear(ev):
            if ev.get("type") == "voice-record" and ev.get("project") == self.p and ev.get("phase") in ("done", "error"):
                got.update(ev)
                done.set()
        server.listen(hear)
        try:
            voice.record_voice(self.p)
            self.assertTrue(done.wait(20))
        finally:
            server._listeners.remove(hear)
        for _ in range(50):   # its last "voice" event follows
            if self.p not in voice._recording:
                break
            threading.Event().wait(0.05)
        return got

    def test_1_what_needs_recording(self):
        v = voice.read_voice(self.p)
        self.assertTrue(v["configured"])
        self.assertEqual(v["cast"], {"narrator": "XrExE9yKIg1WjnnlVkGX", "pip": "pip-voice"})
        self.assertEqual([v["toRecord"], v["characters"]], [3, len("Stuck in a bank.") + len("Oops.") + len("Very stuck.")])

    def test_2_records_and_times_shots(self):
        voice.set_voice(self.p, "pip", "pip-voice")
        with self.assertRaises(ValueError):
            voice.set_voice(self.p, "pip", "not-a-voice")
        ev = self.record()
        self.assertEqual([ev["phase"], ev["done"]], ["done", 3])
        oops = next(s for s in SPOKEN if s["text"] == "Oops.")
        self.assertEqual([oops["voice"], oops["previous_text"]], ["pip-voice", "Stuck in a bank."])
        with open(voice.line_file(self.p, "n1"), encoding="utf-8") as f:
            self.assertEqual(f.read(), "mp3:Stuck in a bank.")
        v = voice.read_voice(self.p)
        n1 = next(l for l in v["lines"] if l["id"] == "n1")
        self.assertEqual([v["toRecord"], n1["seconds"], [w["text"] for w in n1["words"]], n1["words"][1]],
                         [0, 1.6, ["Stuck", "in", "a", "bank."], {"text": "in", "start": 0.6, "end": 0.8}])
        # the voice is the clock: 1.6 s + a breath; 0.5 + 1.1 s + two breaths; the silent shot keeps its 2 s
        self.assertEqual([s["seconds"] for s in story.read_story(self.p)["storyboard"]["scenes"][0]["shots"]], [1.9, 2.1, 2])

    def test_3_only_what_changed(self):
        SPOKEN.clear()
        sb = story.read_story(self.p)["storyboard"]
        story.write_story(self.p, {"storyboard": {**sb, "lines": [{**l, "text": "Totally stuck."} if l["id"] == "n2" else l for l in sb["lines"]]}})
        v = voice.read_voice(self.p)
        self.assertEqual([(l["id"], l["status"]) for l in v["lines"] if l["status"] != "recorded"], [("n2", "changed")])
        self.record()
        self.assertEqual([s["text"] for s in SPOKEN], ["Totally stuck."])
        voice.set_voice(self.p, "pip", "XrExE9yKIg1WjnnlVkGX")
        self.assertEqual([l["id"] for l in voice.read_voice(self.p)["lines"] if l["status"] != "recorded"], ["p1"])

    def test_4_forgets_removed_lines(self):
        sb = story.read_story(self.p)["storyboard"]
        story.write_story(self.p, {"storyboard": {"scenes": [{**sc, "shots": [{**s, "lines": [x for x in s["lines"] if x != "p1"]} for s in sc["shots"]]} for sc in sb["scenes"]],
                                                  "lines": [l for l in sb["lines"] if l["id"] != "p1"]}})
        self.record()
        self.assertFalse(os.path.exists(voice.line_file(self.p, "p1")))
        self.assertNotIn("p1", voice.read_timing(self.p)["lines"])

    def test_5_the_styles_voice_and_tags(self):
        SPOKEN.clear()
        sb = story.read_story(self.p)["storyboard"]
        story.write_story(self.p, {"storyboard": {**sb, "lines": [{**l, "text": "[giggles] Very stuck."} if l["id"] == "n2" else l for l in sb["lines"]]}})
        self.record()
        said = SPOKEN[-1]
        self.assertEqual(said["text"], "[giggles] Very stuck.")              # the tag goes to a model that hears it
        self.assertEqual(said["model_id"], "eleven_v4")                       # the style's voice model
        self.assertEqual(said["voice_settings"]["stability"], 0.3)            # and its settings (toon-shorts)
        n2 = next(l for l in voice.read_voice(self.p)["lines"] if l["id"] == "n2")
        self.assertEqual([w["text"] for w in n2["words"]], ["Very", "stuck."])   # tags aren't words

    def test_6_music_from_the_style(self):
        done = threading.Event()

        def hear(ev):
            if ev.get("type") == "music" and ev.get("project") == self.p and ev.get("phase") in ("done", "error"):
                done.set()
        server.listen(hear)
        try:
            r = sound.make_music(self.p)
            self.assertTrue(done.wait(20))
        finally:
            server._listeners.remove(hear)
        body = MUSIC[-1]
        self.assertEqual(body["music_length_ms"], int(r["seconds"] * 1000))   # exactly the video's length
        self.assertTrue(body["force_instrumental"])
        self.assertIn("Bouncy, playful cartoon comedy", body["prompt"])       # the style's vibe
        with open(sound.music_file(self.p), "rb") as fh:
            self.assertEqual(fh.read(), b"music:%d" % body["music_length_ms"])
        sound.make_music(self.p)   # again: the first one is kept beside the new one
        for _ in range(100):
            if self.p not in sound._making:
                break
            threading.Event().wait(0.05)
        self.assertTrue(any(n.startswith("music-before-") for n in os.listdir(os.path.dirname(sound.music_file(self.p)))))

    def test_the_styles_kind_of_narrator(self):
        lst = [{"id": "a", "name": "Shouty", "about": "male · excited"}, {"id": "b", "name": "Hope - upbeat and clear", "about": "female · upbeat"},
               {"id": "c", "name": "Steady", "about": "calm", "auto": True}]
        real = elevenlabs.list_voices
        elevenlabs.list_voices = lambda: lst
        try:
            self.assertEqual(elevenlabs.default_voice(["playful", "upbeat", "excited"]), "b")   # the style's first wishes count most
            self.assertEqual(elevenlabs.default_voice(["whispery"]), "c")                        # nothing fits: the steady narrator
            self.assertEqual(elevenlabs.default_voice(), "c")
        finally:
            elevenlabs.list_voices = real

    def test_7_music_prompt_keeps_whole_cues(self):
        sb = story.read_story(self.p)["storyboard"]
        shots = sb["scenes"][0]["shots"]
        shots[0]["sound"] = "wave crash. Music: a low drum starts"
        shots[1]["sound"] = "gulls only"
        shots[2]["sound"] = "x " * 1500 + "a sting"
        story.write_story(self.p, {"storyboard": sb})
        prompt = sound.music_prompt(self.p)
        self.assertIn("at 0 s: a low drum starts", prompt)   # only the music part of a cue
        self.assertNotIn("wave crash", prompt)
        self.assertNotIn("gulls", prompt)                     # no music in it: not a cue
        self.assertNotIn("x x", prompt)                       # too long to fit whole: left out, never cut
        self.assertLessEqual(len(prompt), sound.PROMPT_ROOM)

    def test_tags_are_not_shown(self):
        self.assertEqual(elevenlabs.spoken("[whispers] He had ONE job. [giggles] Guard it."), "He had ONE job. Guard it.")
        a = {"character_start_times_seconds": [i / 10 for i in range(14)], "character_end_times_seconds": [(i + 1) / 10 for i in range(14)]}
        self.assertEqual([w["text"] for w in elevenlabs.words_of("[laughs] Hi yo", a)], ["Hi", "yo"])
        b = {"character_start_times_seconds": [i / 10 for i in range(30)], "character_end_times_seconds": [(i + 1) / 10 for i in range(30)]}
        self.assertEqual([w["text"] for w in elevenlabs.words_of("Oh [sharp gasp] no", b)], ["Oh", "no"])   # a tag of two words

    def test_words(self):
        a = {"character_start_times_seconds": [0, .1, .2, .3, .4, .5, .6, .7, .8], "character_end_times_seconds": [.1, .2, .3, .4, .5, .6, .7, .8, .9]}
        self.assertEqual(elevenlabs.words_of("Hi  there", a), [{"text": "Hi", "start": 0, "end": 0.2}, {"text": "there", "start": 0.4, "end": 0.9}])

    def test_hints(self):
        self.assertEqual(voice.voice_hints("An old fisherman, his beard white"), {"gender": "male", "age": "old"})
        self.assertEqual(voice.voice_hints("a young girl"), {"gender": "female", "age": "young"})


if __name__ == "__main__":
    unittest.main()
