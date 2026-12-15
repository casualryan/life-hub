// News from feeds (RSS or Atom) that the user chooses. Nothing is fetched unless a feed is listed.
import { kvGet, kvSet, type Db } from "./db.ts";
import { fetchText, netProblem } from "./net.ts";

export interface NewsItem {
  title: string;
  link: string;
  /** Where it came from, e.g. "BBC News". */
  source: string;
  /** ISO time, or null when the feed gave none. */
  published: string | null;
  summary: string;
  /** The topic of the feed it came from, e.g. "PC gaming". */
  topic: string;
}

export interface Feed {
  url: string;
  /** A label for the list of feeds. */
  name: string;
  /** The group it is shown under, e.g. "Local", "Science". */
  topic: string;
}

export const DEFAULT_TOPIC = "News";

export const SUGGESTED_FEEDS: Feed[] = [
  { topic: "World", name: "BBC News: World", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
  { topic: "World", name: "NPR: Top stories", url: "https://feeds.npr.org/1001/rss.xml" },
  { topic: "World", name: "The Guardian: World", url: "https://www.theguardian.com/world/rss" },
  { topic: "PC gaming", name: "PC Gamer", url: "https://www.pcgamer.com/rss/" },
  { topic: "PC gaming", name: "Rock Paper Shotgun", url: "https://www.rockpapershotgun.com/feed" },
  { topic: "Movies", name: "/Film", url: "https://www.slashfilm.com/feed/" },
  { topic: "Movies", name: "Variety: Film", url: "https://variety.com/v/film/feed/" },
  { topic: "Science", name: "ScienceDaily", url: "https://www.sciencedaily.com/rss/all.xml" },
  { topic: "Science", name: "Ars Technica: Science", url: "https://feeds.arstechnica.com/arstechnica/science" },
  { topic: "Tech", name: "Ars Technica", url: "https://feeds.arstechnica.com/arstechnica/index" },
  { topic: "Tech", name: "The Verge", url: "https://www.theverge.com/rss/index.xml" },
  { topic: "Books", name: "Literary Hub", url: "https://lithub.com/feed/" },
];

const googleNews = (query: string) => `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=en-US&gl=US&ceid=US:en`;
/** A feed of local headlines for a place, from Google News. */
export const localFeed = (place: string): Feed => ({ topic: "Local", name: `Local news: ${place}`, url: googleNews(place) });
/** A feed of headlines about any subject the user types, from Google News. */
export const topicFeed = (subject: string): Feed => ({ topic: subject, name: `${subject} (Google News)`, url: googleNews(subject) });

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", mdash: "—", ndash: "–", hellip: "…", rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“" };
function decode(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e: string) => {
    if (e[0] === "#") {
      const code = e[1].toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : "";
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}
/** The plain words of a feed field: no CDATA wrapper, no markup, no entities. */
function plain(s: string | undefined): string {
  if (!s) return "";
  const unwrapped = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  return decode(decode(unwrapped).replace(/<[^>]*>/g, " ")).replace(/\s+/g, " ").trim();
}
const tag = (xml: string, name: string) => new RegExp(`<${name}\\b[^>]*>([\\s\\S]*?)</${name}>`, "i").exec(xml)?.[1];

/** Reads an RSS or Atom document. Tolerant: skips what it cannot understand. */
export function parseFeed(xml: string, fallbackName = ""): { title: string; items: NewsItem[] } {
  const head = xml.split(/<(?:item|entry)\b/i)[0];
  const title = plain(tag(head, "title")) || fallbackName;
  const items: NewsItem[] = [];
  for (const m of xml.matchAll(/<(item|entry)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const body = m[2];
    const t = plain(tag(body, "title"));
    let link = plain(tag(body, "link"));
    if (!link) {
      // Atom: <link href="..."/>, preferring the one for readers.
      const links = [...body.matchAll(/<link\b([^>]*)\/?>/gi)].map((l) => l[1]);
      const pick = links.find((l) => /rel=["']alternate["']/i.test(l)) ?? links.find((l) => !/rel=/i.test(l)) ?? links[0];
      link = decode(/href=["']([^"']+)["']/i.exec(pick ?? "")?.[1] ?? "");
    }
    if (!t || !/^https?:\/\//i.test(link)) continue;
    const when = plain(tag(body, "pubDate") ?? tag(body, "published") ?? tag(body, "updated") ?? tag(body, "dc:date"));
    const time = when ? new Date(when) : null;
    const source = plain(tag(body, "source"));
    const summary = plain(tag(body, "description") ?? tag(body, "summary") ?? "");
    items.push({ topic: "", title: t, link, source: source || title, published: time && !Number.isNaN(time.getTime()) ? time.toISOString() : null, summary: summary === t ? "" : summary.slice(0, 280) });
  }
  return { title, items };
}

const CACHE_MINUTES = 15;
const MAX_FEEDS = 30;
const cleanTopic = (t: unknown) => String(t ?? "").replace(/\s+/g, " ").trim().slice(0, 40);

export interface NewsResult {
  feeds: Feed[];
  items: NewsItem[];
  /** Feeds that could not be read this time. */
  problems: { feed: string; problem: string }[];
  fetchedAt: string | null;
}

export class News {
  constructor(private db: Db, private fetcher: (url: string) => Promise<string> = (url) => fetchText(url, { accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*" })) {}

  feeds(): Feed[] {
    try {
      const f = JSON.parse(kvGet(this.db, "newsFeeds") ?? "[]");
      if (!Array.isArray(f)) return [];
      // Feeds saved before topics existed get one from their name.
      return f.filter((x) => x && typeof x.url === "string").map((x) => ({ url: x.url, name: String(x.name ?? x.url), topic: cleanTopic(x.topic) || (/^Local news/i.test(x.name ?? "") ? "Local" : DEFAULT_TOPIC) }));
    } catch {
      return [];
    }
  }

  /** The topics in use, in the order they were first added. */
  topics(): string[] {
    return [...new Set(this.feeds().map((f) => f.topic))];
  }

  private save(feeds: Feed[]): void {
    kvSet(this.db, "newsFeeds", JSON.stringify(feeds));
    kvSet(this.db, "newsCache", "");
  }

  /** Adds a feed after checking that it really is one. */
  async addFeed(url: string, name?: string, topic?: string): Promise<Feed[]> {
    let clean = url.trim();
    if (clean && !/^[a-z]+:\/\//i.test(clean)) clean = "https://" + clean;
    if (!/^https?:\/\/[^\s/]+\.[^\s/]+/i.test(clean)) throw new Error("Type the web address of a news feed, e.g. https://feeds.npr.org/1001/rss.xml");
    const feeds = this.feeds();
    if (feeds.some((f) => f.url === clean)) return feeds;
    if (feeds.length >= MAX_FEEDS) throw new Error(`You can have up to ${MAX_FEEDS} feeds. Remove one first.`);
    let parsed;
    try {
      parsed = parseFeed(await this.fetcher(clean));
    } catch (e) {
      throw new Error(netProblem(e, "that address"));
    }
    if (!parsed.items.length) throw new Error("That address is not a news feed (RSS or Atom). Many sites list theirs under \"RSS\" at the bottom of the page.");
    const next = [...feeds, { url: clean, name: (name || parsed.title || new URL(clean).host).slice(0, 80), topic: cleanTopic(topic) || DEFAULT_TOPIC }];
    this.save(next);
    return next;
  }

  /** Follows any subject the user types ("PC gaming", "movies") through Google News. */
  async addTopic(subject: string): Promise<Feed[]> {
    const topic = cleanTopic(subject);
    if (topic.length < 2) throw new Error("Type a subject to follow, e.g. PC gaming.");
    const feed = topicFeed(topic);
    return this.addFeed(feed.url, feed.name, feed.topic);
  }

  removeFeed(url: string): Feed[] {
    const next = this.feeds().filter((f) => f.url !== url);
    this.save(next);
    return next;
  }

  /** The newest headlines across all feeds. Reuses a recent answer unless forced. */
  async get(now = new Date(), force = false): Promise<NewsResult> {
    const feeds = this.feeds();
    if (!feeds.length) return { feeds, items: [], problems: [], fetchedAt: null };
    if (!force) {
      try {
        const cached = JSON.parse(kvGet(this.db, "newsCache") || "null") as NewsResult | null;
        if (cached?.fetchedAt && now.getTime() - new Date(cached.fetchedAt).getTime() < CACHE_MINUTES * 60_000) return { ...cached, feeds };
      } catch {}
    }
    const problems: NewsResult["problems"] = [];
    const all = await Promise.all(
      feeds.map(async (f) => {
        try {
          return parseFeed(await this.fetcher(f.url), f.name).items.slice(0, 15).map((i) => ({ ...i, source: i.source || f.name, topic: f.topic }));
        } catch (e) {
          problems.push({ feed: f.name, problem: netProblem(e, f.name) });
          return [];
        }
      }),
    );
    // Newest first; items without a time keep their feed's order, after dated ones. The same story from two feeds shows once.
    const seen = new Set<string>();
    const items = all
      .flat()
      .filter((i) => (seen.has(i.link) || seen.has(i.title.toLowerCase()) ? false : (seen.add(i.link), seen.add(i.title.toLowerCase()), true)))
      .sort((a, b) => (b.published ?? "").localeCompare(a.published ?? ""))
      .slice(0, 200);
    const result: NewsResult = { feeds, items, problems, fetchedAt: now.toISOString() };
    // If everything failed (offline), keep showing nothing rather than caching the failure.
    if (items.length) kvSet(this.db, "newsCache", JSON.stringify(result));
    return result;
  }
}
