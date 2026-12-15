import { beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db } from "../src/core/db.ts";
import { addWidget, cleanLayout, defaultLayout, HomeStore, WIDGETS } from "../src/core/home.ts";
import { describeCode, WeatherService } from "../src/core/weather.ts";
import { localFeed, News, parseFeed, SUGGESTED_FEEDS } from "../src/core/news.ts";
import { countWords, wordsIn, Writing } from "../src/core/writing.ts";
import { fetchText } from "../src/core/net.ts";

let db: Db;
beforeEach(() => {
  db = openDb(":memory:");
});

async function serve(handler: (url: URL) => { status?: number; body: string; delayMs?: number }) {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url!);
    const out = handler(new URL(req.url!, "http://x"));
    setTimeout(() => { res.statusCode = out.status ?? 200; res.end(out.body); }, out.delayMs ?? 0);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  return { base, hits, close: () => server.close() };
}

describe("home layout", () => {
  it("starts with a default that fits the grid without overlaps", () => {
    const layout = defaultLayout();
    for (const l of layout) expect(l.x + l.w).toBeLessThanOrEqual(12);
    const overlap = (a: any, b: any) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
    for (const a of layout) for (const b of layout) if (a !== b) expect(overlap(a, b), `${a.i}/${b.i}`).toBe(false);
    expect(new HomeStore(db).layout()).toEqual(layout);
    expect(layout.every((l) => WIDGETS.some((w) => w.id === l.i))).toBe(true);
  });

  it("saves the user's arrangement and cleans up anything odd", () => {
    const store = new HomeStore(db);
    const saved = store.save([
      { i: "news", x: 0, y: 0, w: 12, h: 8 },
      { i: "weather", x: 11, y: 2.4, w: 4, h: 1 }, // sticks out of the grid, too short
      { i: "weather", x: 0, y: 0, w: 4, h: 4 }, // twice
      { i: "bogus", x: 0, y: 0, w: 4, h: 4 },
      { i: "focus", x: "a", y: -5, w: 99, h: 999 },
      null,
    ]);
    expect(saved).toEqual([
      { i: "news", x: 0, y: 0, w: 12, h: 8 },
      { i: "weather", x: 8, y: 2, w: 4, h: 3 },
      { i: "focus", x: 0, y: 0, w: 12, h: 40 },
    ]);
    expect(new HomeStore(db).layout()).toEqual(saved);
    expect(store.save([])).toEqual([]); // an empty home is allowed
    expect(cleanLayout("nonsense")).toEqual(defaultLayout());
    expect(store.reset()).toEqual(defaultLayout());
  });

  it("adds a widget below the others, once", () => {
    const next = addWidget(defaultLayout(), "projects");
    expect(next.at(-1)).toEqual({ i: "projects", x: 0, y: 15, w: 6, h: 4 });
    expect(addWidget(next, "projects")).toBe(next);
    expect(addWidget(next, "bogus")).toBe(next);
  });
});

describe("weather", () => {
  const forecast = JSON.stringify({
    current: { temperature_2m: 41.6, apparent_temperature: 36.2, weather_code: 61, wind_speed_10m: 8.4, is_day: 1 },
    daily: { time: ["2026-12-15", "2026-12-16"], weather_code: [61, 0], temperature_2m_max: [44.1, 50.7], temperature_2m_min: [35.2, 38.9], precipitation_probability_max: [80, 5] },
  });

  it("finds places, fetches the forecast for the chosen one, and reuses it for half an hour", async () => {
    const s = await serve((u) => (u.pathname === "/geocode" ? { body: JSON.stringify({ results: [{ name: "Portland", admin1: "Oregon", country: "United States", latitude: 45.52, longitude: -122.68 }, { name: "Portland", admin1: "Maine", country: "United States", latitude: 43.66, longitude: -70.26 }] }) } : { body: forecast }));
    const w = new WeatherService(db, { geocode: s.base + "/geocode", forecast: s.base + "/forecast" });
    expect(await w.get()).toBeNull(); // no place chosen: nothing is fetched
    expect(s.hits).toEqual([]);
    const found = await w.search("Portland");
    expect(found.map((p) => p.region)).toEqual(["Oregon, United States", "Maine, United States"]);
    expect(await w.search("P")).toEqual([]);
    w.setPlace(found[0]);
    const now = new Date("2026-12-15T18:00:00Z");
    const got = (await w.get(now))!;
    expect(got.now).toEqual({ temp: 42, feels: 36, wind: 8, text: "Light rain", icon: "🌧️" });
    expect(got.days).toEqual([{ date: "2026-12-15", high: 44, low: 35, rain: 80, text: "Light rain", icon: "🌧️" }, { date: "2026-12-16", high: 51, low: 39, rain: 5, text: "Clear", icon: "☀️" }]);
    const asked = new URL(s.hits.at(-1)!, "http://x");
    expect(asked.searchParams.get("latitude")).toBe("45.52");
    expect(asked.searchParams.get("temperature_unit")).toBe("fahrenheit");
    const count = s.hits.length;
    await w.get(new Date("2026-12-15T18:20:00Z"));
    expect(s.hits.length).toBe(count); // cached
    await w.get(new Date("2026-12-15T18:40:00Z"));
    expect(s.hits.length).toBe(count + 1);
    w.setUnits("C");
    await w.get(new Date("2026-12-15T18:41:00Z"));
    expect(new URL(s.hits.at(-1)!, "http://x").searchParams.get("temperature_unit")).toBe("celsius");
    expect(() => w.setUnits("K")).toThrow();
    expect(() => w.setPlace({ name: "x", region: "", latitude: 200, longitude: 0 })).toThrow();
    s.close();
  });

  it("explains failures plainly", async () => {
    const s = await serve(() => ({ status: 500, body: "oops" }));
    const w = new WeatherService(db, { geocode: s.base + "/geocode", forecast: s.base + "/forecast" });
    w.setPlace({ name: "Portland", region: "Oregon", latitude: 45.5, longitude: -122.6 });
    await expect(w.get()).rejects.toThrow(/answered with an error \(500\)/);
    s.close();
    await expect(w.get()).rejects.toThrow(/Couldn't reach the weather service/);
  });

  it("names the conditions", () => {
    expect(describeCode(0, true)).toEqual({ text: "Clear", icon: "🌙" });
    expect(describeCode(3).text).toBe("Cloudy");
    expect(describeCode(75).text).toBe("Heavy snow");
    expect(describeCode(96).text).toBe("Thunderstorm with hail");
    expect(describeCode(1234).text).toBe("Unknown");
  });
});

const RSS = `<?xml version="1.0"?><rss version="2.0"><channel><title>Example &amp; Co News</title><link>https://example.com</link>
<item><title><![CDATA[Quarry reopens <b>after</b> 10 years]]></title><link>https://example.com/quarry</link><pubDate>Tue, 15 Dec 2026 10:00:00 GMT</pubDate><description><![CDATA[<p>The old quarry &amp; its <a href="x">crew</a> return.</p>]]></description></item>
<item><title>Council votes on &#8220;rock tax&#8221;</title><link>https://example.com/tax</link><pubDate>Mon, 14 Dec 2026 09:00:00 GMT</pubDate><source url="https://x">City Desk</source></item>
<item><title>No link here</title></item>
<item><title>Bad link</title><link>javascript:alert(1)</link></item>
</channel></rss>`;
const ATOM = `<feed xmlns="http://www.w3.org/2005/Atom"><title>Atom Daily</title>
<entry><title type="html">Fox spotted &lt;i&gt;downtown&lt;/i&gt;</title><link rel="self" href="https://atom.example/self"/><link rel="alternate" href="https://atom.example/fox?a=1&amp;b=2"/><updated>2026-12-15T12:00:00Z</updated><summary>A fox.</summary></entry>
<entry><title>Quarry reopens after 10 years</title><link href="https://atom.example/dupe"/><updated>2026-12-15T11:00:00Z</updated></entry>
</feed>`;

describe("news feeds", () => {
  it("reads RSS and Atom, keeping only plain text and real web links", () => {
    const rss = parseFeed(RSS);
    expect(rss.title).toBe("Example & Co News");
    expect(rss.items).toEqual([
      { topic: "", title: "Quarry reopens after 10 years", link: "https://example.com/quarry", source: "Example & Co News", published: "2026-12-15T10:00:00.000Z", summary: "The old quarry & its crew return." },
      { topic: "", title: "Council votes on “rock tax”", link: "https://example.com/tax", source: "City Desk", published: "2026-12-14T09:00:00.000Z", summary: "" },
    ]);
    const atom = parseFeed(ATOM);
    expect(atom.items[0]).toMatchObject({ title: "Fox spotted downtown", link: "https://atom.example/fox?a=1&b=2", source: "Atom Daily", published: "2026-12-15T12:00:00.000Z" });
    expect(parseFeed("<html><body>not a feed</body></html>").items).toEqual([]);
  });

  it("fetches nothing until a feed is added, then merges feeds newest first without repeats", async () => {
    const fetched: string[] = [];
    const pages: Record<string, string> = { "https://a.example/rss": RSS, "https://b.example/atom": ATOM, "https://c.example/page": "<html></html>" };
    const news = new News(db, async (url) => { fetched.push(url); if (!pages[url]) throw new Error("fetch failed"); return pages[url]; });
    expect(await news.get()).toEqual({ feeds: [], items: [], problems: [], fetchedAt: null });
    expect(fetched).toEqual([]);
    await expect(news.addFeed("not a url")).rejects.toThrow(/web address of a news feed/);
    await expect(news.addFeed("https://c.example/page")).rejects.toThrow(/not a news feed/);
    await expect(news.addFeed("file:///etc/passwd")).rejects.toThrow(/web address/);
    expect(await news.addFeed("a.example/rss")).toEqual([{ url: "https://a.example/rss", name: "Example & Co News", topic: "News" }]);
    await news.addFeed("https://b.example/atom", "My Atom", "  Foxes  ");
    await news.addFeed("https://b.example/atom"); // again: no duplicate
    expect(news.feeds()).toHaveLength(2);
    const now = new Date("2026-12-15T13:00:00Z");
    const got = await news.get(now);
    expect(got.items.map((i) => i.title)).toEqual(["Fox spotted downtown", "Quarry reopens after 10 years", "Council votes on “rock tax”"]);
    expect(got.items.map((i) => i.topic)).toEqual(["Foxes", "News", "News"]);
    expect(news.topics()).toEqual(["News", "Foxes"]);
    expect(got.problems).toEqual([]);
    const n = fetched.length;
    await news.get(new Date("2026-12-15T13:10:00Z"));
    expect(fetched.length).toBe(n); // cached for 15 minutes
    await news.get(new Date("2026-12-15T13:10:00Z"), true);
    expect(fetched.length).toBe(n + 2);
    // One feed goes down: the other still shows, and the problem is named.
    delete pages["https://b.example/atom"];
    const partial = await news.get(new Date("2026-12-15T14:00:00Z"));
    expect(partial.items).toHaveLength(2);
    expect(partial.problems).toEqual([{ feed: "My Atom", problem: "Couldn't reach My Atom. Check your internet connection." }]);
    expect(news.removeFeed("https://b.example/atom")).toHaveLength(1);
    expect(localFeed("Portland, Oregon").topic).toBe("Local");
    expect(localFeed("Portland, Oregon").url).toBe("https://news.google.com/rss/search?q=Portland%2C%20Oregon&hl=en-US&gl=US&ceid=US:en");
  });

  it("follows any subject through Google News, and gives old feeds a topic", async () => {
    const fetched: string[] = [];
    const news = new News(db, async (url) => { fetched.push(url); return RSS; });
    await expect(news.addTopic(" ")).rejects.toThrow(/Type a subject/);
    expect(await news.addTopic("PC  gaming")).toEqual([{ url: "https://news.google.com/rss/search?q=PC%20gaming&hl=en-US&gl=US&ceid=US:en", name: "PC gaming (Google News)", topic: "PC gaming" }]);
    expect(fetched).toEqual(["https://news.google.com/rss/search?q=PC%20gaming&hl=en-US&gl=US&ceid=US:en"]);
    // Feeds saved by the version before topics existed.
    const { kvSet } = await import("../src/core/db.ts");
    kvSet(db, "newsFeeds", JSON.stringify([{ url: "https://x.example/a", name: "Local news: Portland, Oregon" }, { url: "https://x.example/b", name: "BBC" }]));
    expect(news.feeds().map((f) => f.topic)).toEqual(["Local", "News"]);
    for (const f of SUGGESTED_FEEDS) expect(f.url.startsWith("https://") && f.topic && f.name, f.url).toBeTruthy();
    expect(new Set(SUGGESTED_FEEDS.map((f) => f.url)).size).toBe(SUGGESTED_FEEDS.length);
  });

  it("refuses non-web addresses, oversized answers and slow servers", async () => {
    await expect(fetchText("file:///etc/passwd")).rejects.toThrow(/Only web addresses/);
    await expect(fetchText("nope")).rejects.toThrow(/not a web address/);
    const s = await serve((u) => (u.pathname === "/big" ? { body: "x".repeat(5000) } : { body: "late", delayMs: 400 }));
    await expect(fetchText(s.base + "/big", { maxBytes: 1000 })).rejects.toThrow(/too much data/);
    await expect(fetchText(s.base + "/slow", { timeoutMs: 80 })).rejects.toThrow();
    expect(await fetchText(s.base + "/big")).toHaveLength(5000);
    s.close();
  });
});

describe("writing progress", () => {
  it("counts words", () => {
    expect(countWords("Frank's rock-powered punch — it didn't miss. 2 hits!")).toBe(8);
    expect(countWords("  ")).toBe(0);
  });

  it("counts a Scrivener manuscript without research, trash or headings", async () => {
    const project = join(mkdtempSync(join(tmpdir(), "lh-wr-")), "Rock.scriv");
    const doc = (id: string, text: string) => { mkdirSync(join(project, "Files", "Data", id), { recursive: true }); writeFileSync(join(project, "Files", "Data", id, "content.rtf"), `{\\rtf1 ${text}}`); };
    doc("A", "One two three four five.");
    doc("B", "Six seven.");
    doc("R", "Research notes that do not count at all.");
    writeFileSync(join(project, "Rock.scrivx"), `<ScrivenerProject><Binder><BinderItem UUID="D" Type="DraftFolder"><Title>Manuscript</Title><Children><BinderItem UUID="A" Type="Text"><Title>A Very Long Chapter Title</Title></BinderItem><BinderItem UUID="B" Type="Text"><Title>Two</Title></BinderItem></Children></BinderItem><BinderItem UUID="X" Type="ResearchFolder"><Title>Research</Title><Children><BinderItem UUID="R" Type="Text"><Title>Notes</Title></BinderItem></Children></BinderItem></Binder></ScrivenerProject>`);
    expect(await wordsIn(project)).toBe(7);
    const txt = join(mkdtempSync(join(tmpdir(), "lh-wr-")), "story.txt");
    writeFileSync(txt, "Just four words here");
    expect(await wordsIn(txt)).toBe(4);
  });

  it("remembers each day's count and shows today's and the week's change", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-wr-"));
    const a = join(dir, "novel.txt");
    writeFileSync(a, "x");
    let words = 1000;
    const w = new Writing(db, async (p) => { if (p !== a) throw new Error("gone"); return words; });
    expect(await w.progress()).toEqual([]);
    expect(() => w.add(join(dir, "photo.jpg"))).toThrow(/can't count words/);
    expect(() => w.add(join(dir, "missing.txt"))).toThrow(/can't be found/);
    w.add(a);
    w.add(a);
    expect(w.tracked()).toEqual([a]);
    const day = (d: number, h = 12) => new Date(2026, 11, d, h);
    expect(await w.progress(day(1))).toEqual([{ path: a, name: "novel.txt", words: 1000, today: null, week: null, since: "2026-12-01" }]);
    words = 1300;
    expect((await w.progress(day(1, 20)))[0]).toMatchObject({ words: 1300, today: null, week: null }); // same day: still the first count
    words = 1800;
    expect((await w.progress(day(2)))[0]).toMatchObject({ words: 1800, today: 500, week: 500 });
    words = 1750;
    expect((await w.progress(day(4)))[0]).toMatchObject({ today: -50, week: 450 }); // day 3 skipped: compares with the last count
    words = 4000;
    expect((await w.progress(day(10)))[0]).toMatchObject({ words: 4000, today: 2250, week: 2200, since: "2026-12-01" }); // a week ago = the count from the 2nd
    // A file that can't be read is reported, not dropped.
    const b = join(dir, "other.txt");
    writeFileSync(b, "x");
    w.add(b);
    expect((await w.progress(day(10)))[1]).toMatchObject({ name: "other.txt", words: null, problem: "gone" });
    w.remove(a);
    expect(w.tracked()).toEqual([b]);
    w.add(a);
    expect((await w.progress(day(11)))[1]).toMatchObject({ words: 4000, today: null }); // history was cleared with it
  });
});
