import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { FiltersEngine, Request, fullLists } from "@ghostery/adblocker";
import { fetchText } from "./net.ts";

/**
 * Ad blocking for the reader. The rules are the public lists that browser ad blockers use
 * (EasyList, EasyPrivacy, uBlock Origin's lists); they are downloaded, kept on this PC and
 * refreshed every few days. Blocking happens two ways: requests to ad and tracking servers
 * are refused, and leftover ad boxes on the page are hidden with style rules.
 */

const REFRESH_MS = 4 * 24 * 3600_000;

export type ListFetcher = (url: string) => Promise<string>;
const download: ListFetcher = (url) => fetchText(url, { timeoutMs: 30_000, maxBytes: 30_000_000 });

export class AdBlock {
  private engine: FiltersEngine | null = null;
  private loading: Promise<void> | null = null;
  /** Why the rules could not be fetched, if they could not. */
  problem: string | null = null;

  constructor(private cacheFile: string, private lists: string[] = fullLists, private fetchList: ListFetcher = download) {}

  get ready(): boolean {
    return this.engine !== null;
  }

  /** Loads the saved rules, and downloads fresh ones when there are none or they are old. Safe to call often. */
  load(now = Date.now()): Promise<void> {
    if (this.loading) return this.loading;
    const job = (async () => {
      let age = Infinity;
      if (!this.engine && existsSync(this.cacheFile)) {
        try {
          this.engine = FiltersEngine.deserialize(readFileSync(this.cacheFile));
          age = now - statSync(this.cacheFile).mtimeMs;
        } catch {
          this.engine = null; // saved by an older version of the blocker; fetch again
        }
      } else if (this.engine && existsSync(this.cacheFile)) age = now - statSync(this.cacheFile).mtimeMs;
      if (this.engine && age < REFRESH_MS) return;
      try {
        const texts = await Promise.all(this.lists.map((u) => this.fetchList(u).catch(() => "")));
        if (!texts.some((t) => t.trim())) throw new Error("The ad-blocking rules could not be downloaded.");
        const engine = FiltersEngine.parse(texts.join("\n"), { enableCompression: false });
        this.engine = engine;
        this.problem = null;
        try {
          writeFileSync(this.cacheFile, engine.serialize());
        } catch {}
      } catch (e) {
        this.problem = (e as Error).message;
      }
    })();
    this.loading = job.finally(() => (this.loading = null));
    return this.loading;
  }

  /** Should this request be refused? `type` is the browser's name for what is being fetched. */
  blocks(url: string, type: string, pageUrl: string): boolean {
    if (!this.engine || type === "mainFrame") return false;
    try {
      const { match } = this.engine.match(Request.fromRawDetails({ url, type: type as any, sourceUrl: pageUrl || url }));
      return match;
    } catch {
      return false;
    }
  }

  /** Would a blocker stop this page from being opened as a pop-up? */
  blocksPopup(url: string, pageUrl: string): boolean {
    if (!this.engine) return false;
    try {
      return this.engine.match(Request.fromRawDetails({ url, type: "script", sourceUrl: pageUrl })).match;
    } catch {
      return false;
    }
  }

  /** Style rules that hide ad boxes on this page. Pass what the page contains to get the rules that depend on it. */
  hideCss(pageUrl: string, seen?: { classes: string[]; ids: string[]; hrefs: string[] }): string {
    if (!this.engine) return "";
    try {
      const { hostname } = new URL(pageUrl);
      const domain = hostname.split(".").slice(-2).join(".");
      const { styles } = this.engine.getCosmeticsFilters({
        url: pageUrl, hostname, domain,
        classes: seen?.classes, ids: seen?.ids, hrefs: seen?.hrefs,
        getBaseRules: !seen, getInjectionRules: false, getExtendedRules: false, getRulesFromHostname: !seen, getRulesFromDOM: !!seen,
      });
      return styles;
    } catch {
      return "";
    }
  }
}

/** Runs in the page: what classes, ids and link targets it has, so matching hide rules can be found. */
export const COLLECT_DOM = `(() => {
  const classes = new Set(), ids = new Set(), hrefs = new Set();
  for (const el of document.querySelectorAll("[class],[id],a[href]")) {
    if (classes.size + ids.size > 6000) break;
    if (el.id) ids.add(el.id);
    if (el.classList) for (const c of el.classList) classes.add(c);
    if (el.tagName === "A" && hrefs.size < 500) { const h = el.getAttribute("href"); if (h && h.length < 300) hrefs.add(h); }
  }
  return { classes: [...classes], ids: [...ids], hrefs: [...hrefs] };
})()`;
