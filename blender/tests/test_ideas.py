# SPDX-License-Identifier: GPL-3.0-or-later
# "Surprise me": the trend sources' answers read right, each thing scored within its source, the same story merged
# across sources, and the AI's ideas checked before they reach the screen. No network: saved answers only.
import json
import os
import re
import sys
import tempfile
import unittest
from datetime import datetime

sys.path.insert(0, os.path.join(os.path.dirname(__file__), ".."))
from loranze_core import ideas, projects, story, trends  # noqa: E402

RSS = """<?xml version="1.0"?><rss><channel>
<item><title>michael caine</title><ht:approx_traffic>200,000+</ht:approx_traffic><pubDate>Thu, 3 Dec 2026 08:10:00 -0800</pubDate>
<ht:news_item><ht:news_item_title>Michael Caine&apos;s life in film</ht:news_item_title><ht:news_item_url>https://news.example/caine</ht:news_item_url></ht:news_item></item>
<item><title>rizespor</title><ht:approx_traffic>500+</ht:approx_traffic><pubDate>Thu, 3 Dec 2026 09:00:00 -0800</pubDate></item>
</channel></rss>"""
WIKI = {"items": [{"articles": [
    {"article": "Main_Page", "views": 3_800_000, "rank": 1}, {"article": "Michael_Caine", "views": 1_500_000, "rank": 2},
    {"article": "Special:Search", "views": 700_000, "rank": 3}, {"article": "Göbekli_Tepe", "views": 90_000, "rank": 4}]}]}
NOW = datetime.fromisoformat("2026-12-04T12:00:00+00:00").timestamp() * 1000


def sig(source, title, metric, published="2026-12-03T00:00:00Z"):
    return {"source": source, "title": title, "url": f"https://x.example/{title}", "metric": metric, "label": str(metric), "published": published}


class Base(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        os.environ["LORANZE_HOME"] = self.tmp.name

    def tearDown(self):
        self.tmp.cleanup()
        os.environ.pop("LORANZE_HOME", None)


class Sources(Base):
    def test_google_trends(self):
        g = trends.parse_google_trends(RSS, "IN")
        self.assertEqual(len(g), 2)
        self.assertEqual([g[0]["title"], g[0]["metric"], g[0]["url"], g[0]["note"]],
                         ["michael caine", 200000, "https://news.example/caine", "Michael Caine's life in film"])
        self.assertRegex(g[0]["label"], r"200,000\+ searches")
        self.assertRegex(g[1]["url"], r"trends\.google\.com/trends/explore\?q=rizespor&geo=IN")

    def test_wikipedia(self):
        w = trends.parse_wikipedia(WIKI, "2026-12-03")
        self.assertEqual([x["title"] for x in w], ["Michael Caine", "Göbekli Tepe"])
        self.assertEqual(w[1]["url"], "https://en.wikipedia.org/wiki/G%C3%B6bekli_Tepe")
        self.assertRegex(w[0]["label"], r"^1\.5M reads on 3 Dec")

    def test_short(self):
        self.assertEqual([trends.short(950), trends.short(8_526_250), trends.short(116_000), trends.short(2_100_000_000)], ["950", "8.5M", "116K", "2.1B"])


class Scoring(Base):
    def test_words_and_relevance(self):
        self.assertEqual(list(trends.words("Why the James Webb Telescope explained in 60 s")), ["james", "webb", "telescope", "60"])
        self.assertEqual(trends.relevance("James Webb telescope finds a planet", "space telescope"), 0.5)
        self.assertEqual(trends.relevance("Cats", ""), 0)

    def test_ranked_within_source(self):
        s = trends.score_signals([sig("youtube", "Big video", 9_000_000), sig("youtube", "Small video", 10_000), sig("google-trends", "a search", 1000)], "", NOW)
        top = {src: next(x for x in s if x["source"] == src) for src in ("youtube", "google-trends")}
        self.assertEqual(top["youtube"]["title"], "Big video")
        self.assertLess(abs(top["youtube"]["score"] - top["google-trends"]["score"]), 0.01)

    def test_fresh_and_near(self):
        s = trends.score_signals([sig("youtube", "Old telescope video", 9e6, "2026-09-01T00:00:00Z"), sig("youtube", "Cooking pasta", 8e6),
                                  sig("youtube", "New telescope image", 7e6)], "telescope", NOW)
        self.assertEqual(s[0]["title"], "New telescope image")
        self.assertEqual(s[-1]["title"], "Cooking pasta")

    def test_clusters(self):
        s = trends.score_signals([sig("wikipedia", "Michael Caine", 1.5e6), sig("google-trends", "michael caine dies", 2e5), sig("youtube", "Michael Jackson dance", 3e6),
                                  sig("wikipedia", "Ramayana: Part 1", 1e5), sig("youtube", "Give me 20 minutes: doomsday, part one", 3e6)], "", NOW)
        c = trends.cluster(s)
        caine = next(x for x in c if "caine" in x["title"].lower())
        self.assertEqual(sorted(caine["sources"]), ["google-trends", "wikipedia"])
        self.assertEqual(len(next(x for x in c if "Jackson" in x["title"])["sources"]), 1)
        self.assertEqual(len(next(x for x in c if "Ramayana" in x["title"])["signals"]), 1)
        self.assertGreater(caine["score"], next(x for x in c if x["title"] == "Ramayana: Part 1")["score"])


class Ideas(Base):
    @staticmethod
    def answer(cards):
        return "Here you go.\n```loranze-ideas\n" + json.dumps({"ideas": cards}) + "\n```\nI'd make the first."

    def test_cards_checked(self):
        types = projects.list_video_types()
        out = ideas.ideas_from(self.answer([
            {"id": "Stone Mystery!", "title": "The stones", "idea": "A kid and an archaeologist…", "type": "documentary", "seconds": 9999,
             "scores": {"hook": 9, "fit": 0, "demand": "4"},
             "evidence": [{"source": "YouTube", "label": "1.3M views", "url": "https://www.youtube.com/watch?v=x"},
                          {"source": "Web", "label": "made up", "url": "javascript:alert(1)"}]},
            {"id": "stone-mystery", "title": "Second", "idea": "Another", "type": "no-such-type"},
            {"title": "No idea text"}]), types)
        self.assertEqual(len(out), 2)
        self.assertEqual([out[0]["id"], out[1]["id"]], ["stone-mystery", "stone-mystery-2"])
        self.assertEqual(out[0]["seconds"], 600)
        self.assertEqual(out[0]["scores"], {"hook": 5, "fit": 3, "demand": 4})
        self.assertEqual([e["url"] for e in out[0]["evidence"]], ["https://www.youtube.com/watch?v=x"])
        self.assertEqual(out[1]["type"], types[0]["id"])

    def test_more_appended(self):
        def card(i, t):
            return {"id": i, "title": t, "idea": "x", "angle": "", "type": "explainer", "seconds": 60, "audience": "", "why": "",
                    "scores": {"hook": 3, "fit": 3, "demand": 3}, "evidence": []}
        out = ideas.append_ideas([card("a", "One"), card("b", "Two")], [card("a", "Three"), card("c", "two"), card("d", "Four")])
        self.assertEqual([[c["id"], c["title"]] for c in out], [["a", "One"], ["b", "Two"], ["a-2", "Three"], ["d", "Four"]])

    def test_plain_words(self):
        self.assertEqual(ideas.plain_say("I'd make **the bridge** first ([NASA](https://nasa.gov)).\n```loranze-ideas\n{}\n```"), "I'd make the bridge first (NASA).")
        self.assertEqual(ideas.plain_say("Two trends.\n\nSources:\nMichael Caine (OPB)\nRamayana (Gulf News)"), "Two trends.")

    def test_long_idea_kept_as_research(self):
        long = "Title\n\n" + "The facts: x. " * 600
        u = story.clean_story({"brief": {"research": long, "notes": long}})
        self.assertEqual(len(u["brief"]["research"]), min(len(long.strip()), 10000))
        self.assertEqual(len(u["brief"]["notes"]), 1500)

    def test_no_block(self):
        types = projects.list_video_types()
        self.assertIsNone(ideas.ideas_from("Just words.", types))
        self.assertIsNone(ideas.ideas_from("```loranze-ideas\n{nope\n```", types))

    def test_ask_cleaned(self):
        a = ideas.clean_ask({"type": "explainer", "audience": "  kids  ", "direction": "x" * 500, "platforms": ["Facebook", "Myspace"], "region": "GB"})
        self.assertEqual([a["type"], a["audience"], len(a["direction"]), a["platforms"], a["region"]], ["explainer", "kids", 200, ["Facebook"], "GB"])
        b = ideas.clean_ask({"type": "nope", "region": "gb"})
        self.assertIsNone(b["type"])
        self.assertTrue(re.match(r"^[A-Z]{2}$", b["region"]))


if __name__ == "__main__":
    unittest.main()
