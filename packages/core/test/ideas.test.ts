// SPDX-License-Identifier: GPL-3.0-or-later
// "Surprise me": the trend sources' answers read right, each thing scored within its source, the same story merged
// across sources, and the AI's ideas checked before they reach the screen. No network: saved answers only.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { after, describe, it } from "node:test";

const home = mkdtempSync(path.join(tmpdir(), "loranze-ideas-"));
process.env.LORANZE_HOME = home;
const { cluster, parseGoogleTrends, parseWikipedia, relevance, scoreSignals, short, words } = await import("../src/trends.ts");
const { appendIdeas, cleanAsk, ideasFrom, plainSay } = await import("../src/ideas.ts");
const { cleanStory } = await import("../src/story.ts");
const { listVideoTypes } = await import("../src/projects.ts");
after(() => rmSync(home, { recursive: true, force: true }));

const RSS = `<?xml version="1.0"?><rss><channel>
<item><title>michael caine</title><ht:approx_traffic>200,000+</ht:approx_traffic><pubDate>Thu, 3 Dec 2026 08:10:00 -0800</pubDate>
<ht:news_item><ht:news_item_title>Michael Caine&apos;s life in film</ht:news_item_title><ht:news_item_url>https://news.example/caine</ht:news_item_url></ht:news_item></item>
<item><title>rizespor</title><ht:approx_traffic>500+</ht:approx_traffic><pubDate>Thu, 3 Dec 2026 09:00:00 -0800</pubDate></item>
</channel></rss>`;
const WIKI = { items: [{ articles: [
  { article: "Main_Page", views: 3_800_000, rank: 1 }, { article: "Michael_Caine", views: 1_500_000, rank: 2 },
  { article: "Special:Search", views: 700_000, rank: 3 }, { article: "Göbekli_Tepe", views: 90_000, rank: 4 },
] }] };

describe("trend sources", () => {
  it("reads Google's trending feed: the search, its traffic, the news behind it", () => {
    const g = parseGoogleTrends(RSS, "IN");
    assert.equal(g.length, 2);
    assert.deepEqual([g[0]!.title, g[0]!.metric, g[0]!.url, g[0]!.note], ["michael caine", 200000, "https://news.example/caine", "Michael Caine's life in film"]);
    assert.match(g[0]!.label, /200,000\+ searches/);
    assert.match(g[1]!.url, /trends\.google\.com\/trends\/explore\?q=rizespor&geo=IN/);
  });
  it("reads Wikipedia's most read, without the pages that are always on top", () => {
    const w = parseWikipedia(WIKI, "2026-12-03");
    assert.deepEqual(w.map((x) => x.title), ["Michael Caine", "Göbekli Tepe"]);
    assert.equal(w[1]!.url, "https://en.wikipedia.org/wiki/G%C3%B6bekli_Tepe");
    assert.match(w[0]!.label, /^1\.5M reads on 3 Dec/);
  });
  it("says numbers short", () => {
    assert.deepEqual([short(950), short(8_526_250), short(116_000), short(2_100_000_000)], ["950", "8.5M", "116K", "2.1B"]);
  });
});

describe("scoring and clusters", () => {
  const now = Date.parse("2026-12-04T12:00:00Z");
  const sig = (source: any, title: string, metric: number, published = "2026-12-03T00:00:00Z") => ({ source, title, url: `https://x.example/${encodeURIComponent(title)}`, metric, label: String(metric), published });

  it("keeps only meaningful words, and measures how near a title is to the direction", () => {
    assert.deepEqual([...words("Why the James Webb Telescope explained in 60 s")], ["james", "webb", "telescope", "60"]);
    assert.equal(relevance("James Webb telescope finds a planet", "space telescope"), 0.5);
    assert.equal(relevance("Cats", ""), 0);
  });
  it("ranks within each source, so a million views and a thousand searches can both lead", () => {
    const s = scoreSignals([sig("youtube", "Big video", 9_000_000), sig("youtube", "Small video", 10_000), sig("google-trends", "a search", 1000)], "", now);
    const top = (src: string) => s.filter((x) => x.source === src)[0]!;
    assert.equal(top("youtube").title, "Big video");
    assert.ok(Math.abs(top("youtube").score - top("google-trends").score) < 0.01);
  });
  it("prefers fresh and near the direction", () => {
    const s = scoreSignals([sig("youtube", "Old telescope video", 9e6, "2026-09-01T00:00:00Z"), sig("youtube", "Cooking pasta", 8e6), sig("youtube", "New telescope image", 7e6)], "telescope", now);
    assert.equal(s[0]!.title, "New telescope image");
    assert.equal(s.at(-1)!.title, "Cooking pasta");
  });
  it("merges the same story from different sources, and only that", () => {
    const s = scoreSignals([sig("wikipedia", "Michael Caine", 1.5e6), sig("google-trends", "michael caine dies", 2e5), sig("youtube", "Michael Jackson dance", 3e6),
      sig("wikipedia", "Ramayana: Part 1", 1e5), sig("youtube", "Give me 20 minutes: doomsday, part one", 3e6)], "", now);
    const c = cluster(s);
    const caine = c.find((x) => x.title.toLowerCase().includes("caine"))!;
    assert.deepEqual(caine.sources.sort(), ["google-trends", "wikipedia"]);
    assert.equal(c.find((x) => x.title.includes("Jackson"))!.sources.length, 1);
    assert.equal(c.find((x) => x.title.includes("Ramayana"))!.signals.length, 1);
    // seen in two places scores above the same rank seen once
    assert.ok(caine.score > c.find((x) => x.title === "Ramayana: Part 1")!.score);
  });
});

describe("the AI's ideas", () => {
  const types = listVideoTypes();
  const answer = (ideas: unknown) => "Here you go.\n```loranze-ideas\n" + JSON.stringify({ ideas }) + "\n```\nI'd make the first.";

  it("keeps good cards, fixes ids, types and lengths, drops fake links", () => {
    const out = ideasFrom(answer([
      { id: "Stone Mystery!", title: "The stones", idea: "A kid and an archaeologist…", type: "documentary", seconds: 9999, scores: { hook: 9, fit: 0, demand: "4" },
        evidence: [{ source: "YouTube", label: "1.3M views", url: "https://www.youtube.com/watch?v=x" }, { source: "Web", label: "made up", url: "javascript:alert(1)" }] },
      { id: "stone-mystery", title: "Second", idea: "Another", type: "no-such-type" },
      { title: "No idea text" },
    ]), types)!;
    assert.equal(out.length, 2);
    assert.equal(out[0]!.id, "stone-mystery");
    assert.equal(out[1]!.id, "stone-mystery-2");
    assert.equal(out[0]!.seconds, 600);
    assert.deepEqual(out[0]!.scores, { hook: 5, fit: 3, demand: 4 });
    assert.deepEqual(out[0]!.evidence.map((e) => e.url), ["https://www.youtube.com/watch?v=x"]);
    assert.equal(out[1]!.type, types[0]!.id);
  });
  it("adds more ideas after the others: same ids made unique, same titles dropped", () => {
    const card = (id: string, title: string) => ({ id, title, idea: "x", angle: "", type: "explainer", seconds: 60, audience: "", why: "", scores: { hook: 3, fit: 3, demand: 3 }, evidence: [] });
    const out = appendIdeas([card("a", "One"), card("b", "Two")], [card("a", "Three"), card("c", "two"), card("d", "Four")]);
    assert.deepEqual(out.map((c) => [c.id, c.title]), [["a", "One"], ["b", "Two"], ["a-2", "Three"], ["d", "Four"]]);
  });
  it("shows the AI's words as plain text", () => {
    assert.equal(plainSay("I'd make **the bridge** first ([NASA](https://nasa.gov)).\n```loranze-ideas\n{}\n```"), "I'd make the bridge first (NASA).");
    assert.equal(plainSay("Two trends.\n\nSources:\nMichael Caine (OPB)\nRamayana (Gulf News)"), "Two trends.");
  });
  it("keeps a long idea whole in the story, as its research", () => {
    const long = "Title\n\n" + "The facts: x. ".repeat(600);
    const u = cleanStory({ brief: { research: long, notes: long } });
    assert.equal(u.brief!.research!.length, Math.min(long.trim().length, 10000));
    assert.equal(u.brief!.notes!.length, 1500);
  });
  it("no block, or broken JSON: no ideas", () => {
    assert.equal(ideasFrom("Just words.", types), null);
    assert.equal(ideasFrom("```loranze-ideas\n{nope\n```", types), null);
  });
  it("cleans what the user asked", async () => {
    const a = await cleanAsk({ type: "explainer", audience: "  kids  ", direction: "x".repeat(500), platforms: ["Facebook", "Myspace"], region: "GB" });
    assert.deepEqual([a.type, a.audience, a.direction.length, a.platforms, a.region], ["explainer", "kids", 200, ["Facebook"], "GB"]);
    const b = await cleanAsk({ type: "nope", region: "gb" });
    assert.equal(b.type, null);
    assert.match(b.region, /^[A-Z]{2}$/);
  });
});
