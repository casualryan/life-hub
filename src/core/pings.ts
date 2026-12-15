// Pings: the things Life Hub tells you about at a moment (a reminder, an event about to start, a
// goal nudge). A ping stays open until you deal with it, so nothing is lost while you are away.
import type { Db } from "./db.ts";

export type PingKind = "task" | "event" | "goal";

export interface Ping {
  id: number;
  kind: PingKind;
  /** What it is about: a task id, an event id or a goal id. */
  ref: string;
  title: string;
  body: string;
  /** When it should show (UTC ISO). Snoozing moves this. */
  fire_at: string;
  /** It came due while Life Hub was not running. */
  missed: boolean;
}

export const SNOOZES = ["10min", "1hour", "tomorrow"] as const;
export type Snooze = (typeof SNOOZES)[number];

/** When a snoozed ping comes back. "Tomorrow" means 9 in the morning. */
export function snoozeUntil(choice: Snooze, now = new Date()): Date {
  if (choice === "10min") return new Date(now.getTime() + 10 * 60_000);
  if (choice === "1hour") return new Date(now.getTime() + 60 * 60_000);
  const d = new Date(now);
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d;
}

/** A reminder this late was missed rather than rung on time. */
export const MISSED_AFTER_MS = 5 * 60_000;

/** Whether a local time of day ("22:30") falls in quiet hours that may run over midnight. */
export function inQuietHours(now: Date, from: string, to: string): boolean {
  const mins = (s: string) => {
    const m = /^(\d{1,2}):(\d{2})$/.exec(s.trim());
    return m ? Math.min(23, Number(m[1])) * 60 + Math.min(59, Number(m[2])) : null;
  };
  const [a, b] = [mins(from), mins(to)];
  if (a === null || b === null || a === b) return false;
  const t = now.getHours() * 60 + now.getMinutes();
  return a < b ? t >= a && t < b : t >= a || t < b;
}

export class Pings {
  constructor(private db: Db) {
    db.exec(`CREATE TABLE IF NOT EXISTS pings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      kind TEXT NOT NULL,
      ref TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL DEFAULT '',
      fire_at TEXT NOT NULL,
      missed INTEGER NOT NULL DEFAULT 0,
      shown_at TEXT,
      closed_at TEXT
    )`);
  }

  private row(r: any): Ping {
    return { id: r.id, kind: r.kind, ref: r.ref, title: r.title, body: r.body, fire_at: r.fire_at, missed: !!r.missed };
  }

  /** Adds a ping unless one with the same key was ever added (so nothing rings twice). True when added. */
  add(p: { key: string; kind: PingKind; ref: string | number; title: string; body?: string; fireAt: Date; missed?: boolean }): boolean {
    const res = this.db
      .prepare("INSERT OR IGNORE INTO pings(key, kind, ref, title, body, fire_at, missed) VALUES(?, ?, ?, ?, ?, ?, ?)")
      .run(p.key, p.kind, String(p.ref), p.title, p.body ?? "", p.fireAt.toISOString(), p.missed ? 1 : 0);
    return Number(res.changes) > 0;
  }

  has(key: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM pings WHERE key = ?").get(key);
  }

  /** Pings whose time has come and that are still waiting to be dealt with, oldest first. */
  open(now = new Date()): Ping[] {
    return this.db.prepare("SELECT * FROM pings WHERE closed_at IS NULL AND fire_at <= ? ORDER BY fire_at, id").all(now.toISOString()).map((r) => this.row(r));
  }

  /** Open pings that have not been announced yet. Marks them announced. */
  takeFresh(now = new Date()): Ping[] {
    const fresh = this.db.prepare("SELECT * FROM pings WHERE closed_at IS NULL AND shown_at IS NULL AND fire_at <= ? ORDER BY fire_at, id").all(now.toISOString()).map((r) => this.row(r));
    for (const p of fresh) this.db.prepare("UPDATE pings SET shown_at = ? WHERE id = ?").run(now.toISOString(), p.id);
    return fresh;
  }

  get(id: number): Ping | null {
    const r = this.db.prepare("SELECT * FROM pings WHERE id = ? AND closed_at IS NULL").get(id);
    return r ? this.row(r) : null;
  }

  close(id: number, now = new Date()): void {
    this.db.prepare("UPDATE pings SET closed_at = ? WHERE id = ? AND closed_at IS NULL").run(now.toISOString(), id);
  }

  /** Closes every open ping about one thing (e.g. its task was ticked off somewhere else). */
  closeFor(kind: PingKind, ref: string | number, now = new Date()): void {
    this.db.prepare("UPDATE pings SET closed_at = ? WHERE kind = ? AND ref = ? AND closed_at IS NULL").run(now.toISOString(), kind, String(ref));
  }

  /** Hides a ping until later; it rings again then. */
  snooze(id: number, until: Date): void {
    this.db.prepare("UPDATE pings SET fire_at = ?, shown_at = NULL, missed = 0 WHERE id = ? AND closed_at IS NULL").run(until.toISOString(), id);
  }

  /** Forgets pings dealt with long ago. */
  prune(now = new Date()): void {
    this.db.prepare("DELETE FROM pings WHERE closed_at IS NOT NULL AND closed_at < ?").run(new Date(now.getTime() - 60 * 86_400_000).toISOString());
  }
}
