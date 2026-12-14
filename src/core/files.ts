import { existsSync, readdirSync, readFileSync, statSync, openSync, readSync, closeSync } from "node:fs";
import { basename, dirname, extname, join, parse } from "node:path";

export interface FileEntry {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  modified: string;
  ext: string;
}

export interface Listing {
  path: string;
  /** The folder above, or null at the top of a drive. */
  parent: string | null;
  entries: FileEntry[];
}

export type Preview =
  | { kind: "image"; dataUrl: string }
  | { kind: "text"; text: string; truncated: boolean }
  | { kind: "none"; reason: string };

const IMAGE_TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".bmp": "image/bmp", ".ico": "image/x-icon" };
const TEXT_TYPES = new Set([".txt", ".md", ".markdown", ".json", ".csv", ".tsv", ".log", ".xml", ".yaml", ".yml", ".ini", ".cfg", ".toml", ".html", ".htm", ".css", ".js", ".ts", ".tsx", ".jsx", ".py", ".java", ".c", ".h", ".cpp", ".cs", ".go", ".rs", ".rb", ".php", ".sh", ".bat", ".ps1", ".sql", ".srt", ".rtf"]);
const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
const MAX_TEXT_BYTES = 100 * 1024;

/** System clutter that a person browsing their files does not want to see. */
function hidden(name: string): boolean {
  const n = name.toLowerCase();
  return name.startsWith(".") || name.startsWith("$") || name.startsWith("~$") || n === "desktop.ini" || n === "thumbs.db" || n === "ntuser.dat" || n.startsWith("ntuser.dat");
}

function entryFor(dir: string, name: string): FileEntry | null {
  const path = join(dir, name);
  try {
    const st = statSync(path);
    return { name, path, isDir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, modified: st.mtime.toISOString(), ext: st.isDirectory() ? "" : extname(name).toLowerCase() };
  } catch {
    return null; // unreadable (permissions, broken link): leave it out
  }
}

function byFoldersThenName(a: FileEntry, b: FileEntry): number {
  return a.isDir !== b.isDir ? (a.isDir ? -1 : 1) : a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
}

/** The contents of a folder: folders first, then files, by name. */
export function listFolder(dir: string): Listing {
  const names = readdirSync(dir);
  const entries = names.filter((n) => !hidden(n)).map((n) => entryFor(dir, n)).filter((e): e is FileEntry => !!e).sort(byFoldersThenName);
  const up = dirname(dir);
  return { path: dir, parent: up === dir ? null : up, entries };
}

/**
 * Finds files and folders under `dir` whose name contains every word of the query.
 * Bounded by time and result count so a huge drive cannot freeze the app.
 */
export function searchFiles(dir: string, query: string, opts: { limit?: number; budgetMs?: number } = {}): { results: FileEntry[]; complete: boolean } {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const limit = opts.limit ?? 200;
  const deadline = Date.now() + (opts.budgetMs ?? 2500);
  const results: FileEntry[] = [];
  if (!words.length) return { results, complete: true };
  const queue = [dir];
  let complete = true;
  while (queue.length) {
    if (results.length >= limit || Date.now() > deadline) {
      complete = false;
      break;
    }
    const current = queue.shift()!;
    let names: string[];
    try {
      names = readdirSync(current);
    } catch {
      continue;
    }
    for (const name of names) {
      if (hidden(name) || name === "node_modules") continue;
      const lower = name.toLowerCase();
      const e = entryFor(current, name);
      if (!e) continue;
      if (words.every((w) => lower.includes(w)) && results.length < limit) results.push(e);
      if (e.isDir) queue.push(e.path);
    }
  }
  return { results, complete };
}

/** Something to show for a selected file without opening another program. */
export function previewFile(path: string): Preview {
  let st;
  try {
    st = statSync(path);
  } catch {
    return { kind: "none", reason: "This file can no longer be found." };
  }
  if (st.isDirectory()) return { kind: "none", reason: "" };
  const ext = extname(path).toLowerCase();
  if (IMAGE_TYPES[ext]) {
    if (st.size > MAX_IMAGE_BYTES) return { kind: "none", reason: "This image is too large to preview here." };
    return { kind: "image", dataUrl: `data:${IMAGE_TYPES[ext]};base64,${readFileSync(path).toString("base64")}` };
  }
  if (TEXT_TYPES.has(ext)) {
    const length = Math.min(st.size, MAX_TEXT_BYTES);
    const buf = Buffer.alloc(length);
    const fd = openSync(path, "r");
    try {
      readSync(fd, buf, 0, length, 0);
    } finally {
      closeSync(fd);
    }
    return { kind: "text", text: buf.toString("utf8"), truncated: st.size > MAX_TEXT_BYTES };
  }
  return { kind: "none", reason: "No preview for this kind of file. Open it to see it." };
}

/** Each folder from the top of the drive down to `path`, for the clickable path bar. */
export function breadcrumbs(path: string): { name: string; path: string }[] {
  const out: { name: string; path: string }[] = [];
  let current = path;
  const root = parse(path).root;
  while (current && current !== root) {
    out.unshift({ name: basename(current), path: current });
    const up = dirname(current);
    if (up === current) break;
    current = up;
  }
  if (root) out.unshift({ name: root.replace(/[\\/]+$/, "") || root, path: root });
  return out;
}

export function isFolder(path: string): boolean {
  try {
    return existsSync(path) && statSync(path).isDirectory();
  } catch {
    return false;
  }
}
