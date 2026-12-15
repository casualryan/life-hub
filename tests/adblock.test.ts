import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { AdBlock } from "../src/core/adblock.ts";

const RULES = "||ads.example.com^\n/banner-ad.js\n##.ad-box\nnews.example##.promo\n##.sponsored-row\n";

test("blocks ad requests, hides ad boxes, and keeps its rules between runs", async () => {
  const file = join(mkdtempSync(join(tmpdir(), "adblock-")), "rules.bin");
  let fetched = 0;
  const first = new AdBlock(file, ["a"], async () => (fetched++, RULES));
  expect(first.blocks("https://ads.example.com/x.js", "script", "https://news.example/")).toBe(false); // not loaded yet
  await first.load();
  expect(first.ready).toBe(true);
  expect(first.blocks("https://ads.example.com/x.js", "script", "https://news.example/story")).toBe(true);
  expect(first.blocks("https://news.example/js/banner-ad.js", "script", "https://news.example/story")).toBe(true);
  expect(first.blocks("https://news.example/app.js", "script", "https://news.example/story")).toBe(false);
  expect(first.blocks("https://ads.example.com/", "mainFrame", "")).toBe(false); // a page you chose to open is never refused
  expect(first.blocksPopup("https://ads.example.com/win", "https://news.example/story")).toBe(true);
  const css = first.hideCss("https://news.example/story");
  expect(css).toContain(".promo");
  expect(first.hideCss("https://news.example/story", { classes: ["sponsored-row", "ad-box"], ids: [], hrefs: [] }) + css).toContain(".ad-box");

  // A second start reads the saved rules and does not download again.
  const second = new AdBlock(file, ["a"], async () => { throw new Error("should not download"); });
  await second.load();
  expect(second.blocks("https://ads.example.com/x.js", "image", "https://news.example/")).toBe(true);
  expect(fetched).toBe(1);

  // Old rules are refreshed; if that fails the old ones stay in use.
  await second.load(Date.now() + 10 * 24 * 3600_000);
  expect(second.ready).toBe(true);
});

test("says so when the rules cannot be downloaded", async () => {
  const b = new AdBlock(join(mkdtempSync(join(tmpdir(), "adblock-")), "rules.bin"), ["a"], async () => { throw new Error("offline"); });
  await b.load();
  expect(b.ready).toBe(false);
  expect(b.problem).toMatch(/could not be downloaded/);
});
