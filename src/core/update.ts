// Finds and downloads new versions of the app from its GitHub releases.
import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";

export interface UpdateAsset {
  name: string;
  url: string;
  size: number;
  /** Hex SHA-256 published by GitHub for the file, when available. */
  sha256: string | null;
}

export interface UpdateInfo {
  current: string;
  latest: string;
  available: boolean;
  asset: UpdateAsset | null;
}

export interface UpdateSource {
  /** e.g. https://api.github.com */
  api: string;
  /** owner/name */
  repo: string;
  /** Hosts an installer may be downloaded from. */
  downloadHosts: string[];
}

export const GITHUB_SOURCE: UpdateSource = { api: "https://api.github.com", repo: "casualryan/life-hub", downloadHosts: ["github.com"] };

/** Compares dotted versions numerically: "0.1.10" is newer than "0.1.9". */
export function compareVersions(a: string, b: string): number {
  const parts = (v: string) => v.replace(/^v/i, "").split(/[.+-]/).map((p) => Number.parseInt(p, 10) || 0);
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d) return Math.sign(d);
  }
  return 0;
}

export async function checkForUpdate(current: string, source: UpdateSource = GITHUB_SOURCE): Promise<UpdateInfo> {
  let res: Response;
  try {
    res = await fetch(`${source.api}/repos/${source.repo}/releases/latest`, { headers: { accept: "application/vnd.github+json", "user-agent": "life-hub-updater" }, signal: AbortSignal.timeout(20_000) });
  } catch {
    throw new Error("Couldn't reach GitHub to look for updates. Check your internet connection and try again.");
  }
  if (res.status === 404) throw new Error("No published versions were found. If the Life Hub repository on GitHub is private, updates can't be downloaded until it is made public.");
  if (res.status === 403 || res.status === 429) throw new Error("GitHub is asking to slow down. Try again in a few minutes.");
  if (!res.ok) throw new Error(`GitHub answered with an error (${res.status}). Try again later.`);
  const release = (await res.json()) as { tag_name?: string; assets?: { name: string; browser_download_url: string; size: number; digest?: string | null }[] };
  const latest = String(release.tag_name ?? "").replace(/^v/i, "");
  if (!/^\d+(\.\d+)*$/.test(latest)) throw new Error("The newest release on GitHub has no readable version number.");
  const found = (release.assets ?? []).find((a) => /setup.*\.exe$/i.test(a.name));
  const asset: UpdateAsset | null = found
    ? { name: found.name, url: found.browser_download_url, size: found.size, sha256: /^sha256:[0-9a-f]{64}$/i.test(found.digest ?? "") ? found.digest!.slice(7).toLowerCase() : null }
    : null;
  return { current, latest, available: compareVersions(latest, current) > 0 && !!asset, asset };
}

/** Downloads the installer into `dir`, checks it arrived intact, and returns its path. */
export async function downloadUpdate(info: UpdateInfo, dir: string, source: UpdateSource = GITHUB_SOURCE, onProgress?: (fraction: number) => void): Promise<string> {
  const asset = info.asset;
  if (!info.available || !asset) throw new Error("There is no newer version to download.");
  const url = new URL(asset.url);
  const local = url.protocol === "http:" && url.hostname === "127.0.0.1" && source.downloadHosts.includes(url.host); // the automated test's stand-in
  if (!(local || (url.protocol === "https:" && source.downloadHosts.includes(url.hostname)))) throw new Error("The update's download address is not on GitHub, so it was not downloaded.");
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `Life-Hub-Setup-${info.latest}.exe`);
  const hash = createHash("sha256");
  let got = 0;
  try {
    const res = await fetch(url, { headers: { "user-agent": "life-hub-updater" } });
    if (!res.ok || !res.body) throw new Error(`The download failed (${res.status}).`);
    const meter = new Transform({
      transform(chunk: Buffer, _enc, done) {
        hash.update(chunk);
        got += chunk.length;
        if (asset.size) onProgress?.(Math.min(1, got / asset.size));
        done(null, chunk);
      },
    });
    await pipeline(Readable.fromWeb(res.body as any), meter, createWriteStream(path));
    if (asset.size && statSync(path).size !== asset.size) throw new Error("The download was incomplete. Try again.");
    if (asset.sha256 && hash.digest("hex") !== asset.sha256) throw new Error("The downloaded file did not match what GitHub published, so it was thrown away. Try again.");
  } catch (e) {
    rmSync(path, { force: true });
    throw e instanceof Error && !/fetch failed/i.test(e.message) ? e : new Error("The download was interrupted. Check your internet connection and try again.");
  }
  return path;
}
