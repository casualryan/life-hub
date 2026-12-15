// Writing progress: word counts for Scrivener projects or documents the user picks, remembered
// day by day so the Home screen can show today's and this week's change. Read-only.
import { basename, extname } from "node:path";
import { existsSync } from "node:fs";
import { kvGet, kvSet, type Db } from "./db.ts";
import { fullText, readableKind, scrivenerBinder } from "./reader.ts";
import { dayKey } from "./briefing.ts";

export interface WritingProgress {
  path: string;
  name: string;
  /** Words now; null when it could not be read. */
  words: number | null;
  /** Change since the last count before today; null on the first day. */
  today: number | null;
  /** Change over the last 7 days (or since tracking began, if sooner). */
  week: number | null;
  /** The day tracking began. */
  since: string;
  problem?: string;
}

export const countWords = (text: string) => (text.match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []).length;

/** The words in a document, or in a Scrivener project's manuscript (headings we add are not counted). */
export async function wordsIn(path: string): Promise<number> {
  if (readableKind(path) === "scrivener") {
    const hasDraft = scrivenerBinder(path).some((i) => i.type === "DraftFolder");
    if (!hasDraft) throw new Error("This project has no manuscript folder.");
    const { text } = await fullText(path, "manuscript");
    return countWords(text.replace(/^## .*$/gm, ""));
  }
  return countWords((await fullText(path)).text);
}

const MAX_TRACKED = 8;

export class Writing {
  constructor(private db: Db, private count: (path: string) => Promise<number> = wordsIn) {
    db.exec(`CREATE TABLE IF NOT EXISTS writing_counts (
      path TEXT NOT NULL,
      day TEXT NOT NULL,
      words INTEGER NOT NULL,
      PRIMARY KEY (path, day)
    )`);
  }

  tracked(): string[] {
    try {
      const t = JSON.parse(kvGet(this.db, "writingTracked") ?? "[]");
      return Array.isArray(t) ? t.filter((p) => typeof p === "string") : [];
    } catch {
      return [];
    }
  }

  add(path: string): void {
    if (!readableKind(path)) throw new Error(`Life Hub can't count words in ${extname(path) || "this kind of"} files. Pick a Scrivener project, or a Word, .rtf, text or PDF file.`);
    if (!existsSync(path)) throw new Error(`${path} can't be found.`);
    const t = this.tracked();
    if (t.includes(path)) return;
    if (t.length >= MAX_TRACKED) throw new Error(`You can track up to ${MAX_TRACKED} pieces. Remove one first.`);
    kvSet(this.db, "writingTracked", JSON.stringify([...t, path]));
  }

  remove(path: string): void {
    kvSet(this.db, "writingTracked", JSON.stringify(this.tracked().filter((p) => p !== path)));
    this.db.prepare("DELETE FROM writing_counts WHERE path = ?").run(path);
  }

  /** The latest recorded word count of one tracked piece, or of all of them together. Null when nothing is recorded. */
  latestWords(path: string | null = null): number | null {
    return this.sum(path, (p) => this.db.prepare("SELECT words FROM writing_counts WHERE path = ? ORDER BY day DESC LIMIT 1").get(p) as { words: number } | undefined);
  }

  /** The word count as it stood before the given day (or when tracking began, if that was later). */
  wordsBefore(day: string, path: string | null = null): number | null {
    return this.sum(path, (p) => (this.db.prepare("SELECT words FROM writing_counts WHERE path = ? AND day < ? ORDER BY day DESC LIMIT 1").get(p, day) ?? this.db.prepare("SELECT words FROM writing_counts WHERE path = ? ORDER BY day ASC LIMIT 1").get(p)) as { words: number } | undefined);
  }

  private sum(path: string | null, read: (path: string) => { words: number } | undefined): number | null {
    const rows = (path ? [path] : this.tracked()).map(read).filter((r) => r !== undefined);
    return rows.length ? rows.reduce((n, r) => n + r!.words, 0) : null;
  }

  /** Counts every tracked piece now, records today's number, and works out the changes. */
  async progress(now = new Date()): Promise<WritingProgress[]> {
    const today = dayKey(now);
    const weekAgo = dayKey(new Date(now.getTime() - 7 * 86_400_000));
    const out: WritingProgress[] = [];
    for (const path of this.tracked()) {
      const name = basename(path).replace(/\.scriv$/i, "");
      let words: number | null = null;
      let problem: string | undefined;
      try {
        words = await this.count(path);
        this.db.prepare("INSERT INTO writing_counts(path, day, words) VALUES(?, ?, ?) ON CONFLICT(path, day) DO UPDATE SET words = excluded.words").run(path, today, words);
      } catch (e) {
        problem = String((e as Error).message ?? e);
      }
      const get = (sql: string, ...args: string[]) => this.db.prepare(sql).get(path, ...args) as { words: number; day: string } | undefined;
      const before = get("SELECT words, day FROM writing_counts WHERE path = ? AND day < ? ORDER BY day DESC LIMIT 1", today);
      const first = get("SELECT words, day FROM writing_counts WHERE path = ? ORDER BY day ASC LIMIT 1");
      // The count from a week ago; if tracking is younger than that, from its first day.
      const base = get("SELECT words, day FROM writing_counts WHERE path = ? AND day <= ? ORDER BY day DESC LIMIT 1", weekAgo) ?? first;
      out.push({
        path,
        name,
        words,
        today: words !== null && before ? words - before.words : null,
        week: words !== null && base && base.day < today ? words - base.words : null,
        since: first?.day ?? today,
        ...(problem ? { problem } : {}),
      });
    }
    return out;
  }
}
