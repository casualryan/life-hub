// The Apps tab: the programs installed on this PC, found the way the Start menu finds them.
import { readdirSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { kvGet, kvSet, type Db } from "./db.ts";

export interface Program {
  /** Stable id: the shortcut's path, or "app:<AppID>" for a Store app. */
  id: string;
  name: string;
  /** Shortcut file to open, when there is one. */
  path: string | null;
  /** Start menu id of a Store app, when it is one. */
  appId: string | null;
}

/** Shortcuts nobody wants in a launcher. */
const NOISE = /\b(uninstall|uninstaller|remove|readme|read me|release notes|license|licence|help|documentation|manual|user guide|website|web site|homepage|on the web|changelog|what's new|faq|support|report a (bug|problem)|safe mode|repair|diagnostic|telemetry)\b/i;

/** Every program shortcut under the given Start menu folders. */
export function scanStartMenu(dirs: string[], limit = 4000): Program[] {
  const found: Program[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 5 || found.length >= limit) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const n of names) {
      const full = join(dir, n);
      let st;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) walk(full, depth + 1);
      else if (/^\.(lnk|appref-ms)$/i.test(extname(n))) found.push({ id: full, name: basename(n, extname(n)), path: full, appId: null });
    }
  };
  for (const d of dirs) walk(d, 0);
  return found;
}

/** Reads `Get-StartApps | ConvertTo-Json`: keeps Store apps (their ids contain "!"), which have no shortcut file. */
export function parseStartApps(json: string): Program[] {
  let rows: unknown;
  try {
    rows = JSON.parse(json);
  } catch {
    return [];
  }
  const out: Program[] = [];
  for (const r of Array.isArray(rows) ? rows : [rows]) {
    const name = String((r as any)?.Name ?? "").trim();
    const appId = String((r as any)?.AppID ?? "").trim();
    if (name && /^[\w.\-]+_[a-z0-9]+![\w.\-]+$/i.test(appId)) out.push({ id: "app:" + appId, name, path: null, appId });
  }
  return out;
}
export const START_APPS_SCRIPT = "Get-StartApps | Select-Object Name, AppID | ConvertTo-Json -Compress";

/** One tidy, sorted list: no uninstallers or manuals, one entry per name (a real shortcut wins over a Store entry). */
export function tidyPrograms(all: Program[]): Program[] {
  const byName = new Map<string, Program>();
  for (const p of all) {
    if (!p.name || NOISE.test(p.name)) continue;
    const key = p.name.toLowerCase();
    const have = byName.get(key);
    if (!have || (!have.path && p.path)) byName.set(key, p);
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

/** Programs whose name matches what was typed: starts-with first, then word starts, then anywhere. */
export function findPrograms(all: Program[], query: string): Program[] {
  const q = query.trim().toLowerCase();
  if (!q) return all;
  const rank = (p: Program) => {
    const n = p.name.toLowerCase();
    if (n === q) return 0;
    if (n.startsWith(q)) return 1;
    if (n.split(/[\s\-_.]+/).some((w) => w.startsWith(q))) return 2;
    return n.includes(q) ? 3 : 9;
  };
  return all.map((p) => [rank(p), p] as const).filter(([r]) => r < 9).sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name)).map(([, p]) => p);
}

const MAX_RECENT = 8;

/** Which programs you pinned and which you opened lately. */
export class ProgramShelf {
  constructor(private db: Db) {}
  private read(key: string): string[] {
    try {
      const v = JSON.parse(kvGet(this.db, key) ?? "[]");
      return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
    } catch {
      return [];
    }
  }
  pinned(): string[] {
    return this.read("programs:pinned");
  }
  recent(): string[] {
    return this.read("programs:recent");
  }
  setPinned(id: string, on: boolean): string[] {
    const next = this.pinned().filter((x) => x !== id);
    if (on) next.push(id);
    kvSet(this.db, "programs:pinned", JSON.stringify(next.slice(0, 60)));
    return next;
  }
  opened(id: string): void {
    kvSet(this.db, "programs:recent", JSON.stringify([id, ...this.recent().filter((x) => x !== id)].slice(0, MAX_RECENT)));
  }
}
