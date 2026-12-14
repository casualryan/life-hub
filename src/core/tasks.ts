// Tasks and reminders, kept in Life Hub's own database (no Google needed).
import type { Db } from "./db.ts";

export interface Task {
  id: number;
  created_at: string;
  title: string;
  notes: string;
  /** When it is due: a day ("2026-12-15") or an exact moment (UTC ISO). Null = no date. */
  due: string | null;
  /** When to pop up a reminder (UTC ISO). Null = no reminder. */
  remind_at: string | null;
  done_at: string | null;
  /** The reminder has already been shown. */
  notified: boolean;
}

export interface TaskInput {
  title?: string;
  notes?: string;
  due?: string | null;
  remind_at?: string | null;
  done?: boolean;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Reads "2026-12-15" as a day and anything else ("2026-12-15T15:00", local time) as an exact moment. */
export function parseWhen(value: unknown, what: string, allowDay = true): string | null {
  if (value === null || value === undefined || value === "") return null;
  const s = String(value).trim();
  if (DAY.test(s)) {
    if (Number.isNaN(new Date(s + "T00:00").getTime())) throw new Error(`${what} is not a real date: ${s}`);
    return allowDay ? s : new Date(s + "T09:00").toISOString();
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new Error(`${what} is not a date and time I can read: ${s}. Use the form 2026-12-15T15:00.`);
  return d.toISOString();
}

/** A stored time shown the way the model and tests read it: local, with the weekday. */
export function localStamp(value: string | null): string | null {
  if (!value) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  const wd = (d: Date) => ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"][d.getDay()];
  if (DAY.test(value)) return `${value} (${wd(new Date(value + "T00:00"))}, all day)`;
  const d = new Date(value);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())} (${wd(d)})`;
}

export class Tasks {
  constructor(private db: Db) {
    db.exec(`CREATE TABLE IF NOT EXISTS tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      title TEXT NOT NULL,
      notes TEXT NOT NULL DEFAULT '',
      due TEXT,
      remind_at TEXT,
      done_at TEXT,
      notified INTEGER NOT NULL DEFAULT 0,
      deleted INTEGER NOT NULL DEFAULT 0
    )`);
  }

  private row(r: any): Task {
    return { id: r.id, created_at: r.created_at, title: r.title, notes: r.notes, due: r.due, remind_at: r.remind_at, done_at: r.done_at, notified: !!r.notified };
  }

  get(id: number): Task | null {
    const r = this.db.prepare("SELECT * FROM tasks WHERE id = ? AND deleted = 0").get(id);
    return r ? this.row(r) : null;
  }

  add(input: TaskInput): Task {
    const title = String(input.title ?? "").trim();
    if (!title) throw new Error("A task needs a title.");
    const res = this.db
      .prepare("INSERT INTO tasks(created_at, title, notes, due, remind_at) VALUES(?, ?, ?, ?, ?)")
      .run(new Date().toISOString(), title, String(input.notes ?? "").trim(), parseWhen(input.due, "The due date"), parseWhen(input.remind_at, "The reminder time", false));
    return this.get(Number(res.lastInsertRowid))!;
  }

  update(id: number, patch: TaskInput): Task {
    const t = this.get(id);
    if (!t) throw new Error(`There is no task with id ${id}.`);
    const title = patch.title !== undefined ? String(patch.title).trim() : t.title;
    if (!title) throw new Error("A task needs a title.");
    const remind = patch.remind_at !== undefined ? parseWhen(patch.remind_at, "The reminder time", false) : t.remind_at;
    this.db
      .prepare("UPDATE tasks SET title = ?, notes = ?, due = ?, remind_at = ?, done_at = ?, notified = ? WHERE id = ?")
      .run(
        title,
        patch.notes !== undefined ? String(patch.notes).trim() : t.notes,
        patch.due !== undefined ? parseWhen(patch.due, "The due date") : t.due,
        remind,
        patch.done === undefined ? t.done_at : patch.done ? (t.done_at ?? new Date().toISOString()) : null,
        remind !== t.remind_at ? 0 : t.notified ? 1 : 0, // a moved reminder rings again
        id,
      );
    return this.get(id)!;
  }

  /** Puts a task back exactly as it was (used by undo). */
  restore(t: Task): void {
    this.db.prepare("UPDATE tasks SET title = ?, notes = ?, due = ?, remind_at = ?, done_at = ?, notified = ?, deleted = 0 WHERE id = ?").run(t.title, t.notes, t.due, t.remind_at, t.done_at, t.notified ? 1 : 0, t.id);
  }

  remove(id: number): void {
    if (!this.get(id)) throw new Error(`There is no task with id ${id}.`);
    this.db.prepare("UPDATE tasks SET deleted = 1 WHERE id = ?").run(id);
  }

  /** Open tasks first (soonest due, undated last), then finished ones, newest first. */
  list(opts: { includeDone?: boolean } = {}): Task[] {
    const rows = this.db.prepare(`SELECT * FROM tasks WHERE deleted = 0 ${opts.includeDone ? "" : "AND done_at IS NULL"}`).all().map((r) => this.row(r));
    const key = (t: Task) => (t.due ? (DAY.test(t.due) ? new Date(t.due + "T23:59").getTime() : new Date(t.due).getTime()) : t.remind_at ? new Date(t.remind_at).getTime() : Infinity);
    return rows.sort((a, b) => (a.done_at ? 1 : 0) - (b.done_at ? 1 : 0) || (a.done_at && b.done_at ? b.done_at.localeCompare(a.done_at) : key(a) - key(b) || a.id - b.id));
  }

  /** Reminders whose time has come and that have not been shown yet. Marks them shown. */
  takeDueReminders(now = new Date()): Task[] {
    const due = this.db.prepare("SELECT * FROM tasks WHERE deleted = 0 AND done_at IS NULL AND notified = 0 AND remind_at IS NOT NULL AND remind_at <= ?").all(now.toISOString()).map((r) => this.row(r));
    for (const t of due) this.db.prepare("UPDATE tasks SET notified = 1 WHERE id = ?").run(t.id);
    return due;
  }
}
