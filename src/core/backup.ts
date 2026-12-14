import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "./db.ts";
import type { Memory } from "./memory.ts";
import { dayKey } from "./briefing.ts";

const PREFIX = "lifehub-";
const KEEP = 30;

/** The dated backup files in a folder, oldest first. */
export function listBackups(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => /^lifehub-\d{4}-\d{2}-\d{2}\.db$/.test(f)).sort();
}

/**
 * Writes a complete, consistent copy of the database as lifehub-YYYY-MM-DD.db
 * (one per day; a second backup on the same day replaces the first) and removes
 * the oldest copies beyond the most recent 30.
 */
export function backupDatabase(db: Db, dir: string, now = new Date()): string {
  mkdirSync(dir, { recursive: true });
  const target = join(dir, `${PREFIX}${dayKey(now)}.db`);
  const temp = target + ".tmp";
  rmSync(temp, { force: true });
  db.exec(`VACUUM INTO '${temp.replace(/'/g, "''")}'`);
  // Renaming only after the copy is complete means a crash never leaves a half-written backup under the real name.
  renameSync(temp, target);
  for (const old of listBackups(dir).slice(0, -KEEP)) {
    try {
      rmSync(join(dir, old), { force: true });
    } catch {
      // On Windows a file that another program has open (a sync client, say) cannot be deleted. It is removed on a later run.
    }
  }
  return target;
}

export function backedUpToday(dir: string, now = new Date()): boolean {
  return existsSync(join(dir, `${PREFIX}${dayKey(now)}.db`));
}

function safeName(s: string): string {
  const cleaned = s.replace(/[<>:"/\\|?*\x00-\x1f]/g, " ").replace(/\s+/g, " ").trim().replace(/[. ]+$/, "");
  return cleaned.slice(0, 80) || "untitled";
}

/**
 * Writes every memory as a plain Markdown file, in a folder per category, so the
 * data stays readable without this app. Returns the folder and how many files it wrote.
 */
export function exportMarkdown(memory: Memory, dir: string, now = new Date()): { folder: string; count: number } {
  const stamp = `${dayKey(now)} ${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`;
  const folder = join(dir, `Export ${stamp}`);
  const items = memory.listItems({ limit: 500 });
  for (const item of items) {
    const lines = [`# ${item.title}`, "", `- Category: ${item.category}`, `- Saved: ${item.created_at}`];
    if (item.tags.length) lines.push(`- Tags: ${item.tags.join(", ")}`);
    const links = memory.linksOf(item.id);
    if (links.length) lines.push(`- Connected to: ${links.map((l) => `${l.title} (${l.category})`).join("; ")}`);
    if (item.content) lines.push("", item.content);
    if (item.notes.length) {
      lines.push("", "## Added later");
      for (const n of item.notes) lines.push("", `### ${n.created_at}`, "", n.text);
    }
    const original = item.entry_id ? memory.getEntry(item.entry_id) : null;
    if (original) lines.push("", "## Original message", "", ...original.text.split("\n").map((l) => `> ${l}`));
    const catDir = join(folder, safeName(item.category));
    mkdirSync(catDir, { recursive: true });
    writeFileSync(join(catDir, `${safeName(item.title)} (${item.id}).md`), lines.join("\n") + "\n", "utf8");
  }
  mkdirSync(folder, { recursive: true });
  return { folder, count: items.length };
}
