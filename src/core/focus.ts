// Focus sessions: the user's list of things to focus on, and a log of sessions.
import { basename } from "node:path";
import type { Db } from "./db.ts";

export interface FocusProject {
  id: number;
  name: string;
  /** Program (or shortcut or document) to open when a session starts. Null = none. */
  appPath: string | null;
  /** The length offered by default, in minutes. */
  minutes: number;
}

export interface FocusSession {
  id: number;
  project: string;
  started_at: string;
  planned_minutes: number;
  ended_at: string | null;
  /** True when the timer ran out; false when it was stopped early. */
  completed: boolean;
}

export const MAX_MINUTES = 8 * 60;

export function cleanMinutes(value: unknown, fallback = 25): number {
  const n = Math.round(Number(value));
  return Number.isFinite(n) && n >= 1 ? Math.min(n, MAX_MINUTES) : fallback;
}

/** "Scrivener" from "C:\Program Files\Scrivener3\Scrivener.exe" or a shortcut to it. */
export const appLabel = (path: string | null) => (path ? basename(path.replace(/\\/g, "/")).replace(/\.(exe|lnk|url|bat|cmd)$/i, "") : "");

export interface Screen {
  id: number;
  primary: boolean;
  bounds: { x: number; y: number; width: number; height: number };
  workArea: { x: number; y: number; width: number; height: number };
}

export interface FocusWindowPlan {
  screenId: number;
  /** "cover" darkens a whole screen; "pill" is a small floating timer. */
  kind: "cover" | "pill";
  /** Whether this window shows the countdown and the abort button. */
  timer: boolean;
  bounds: { x: number; y: number; width: number; height: number };
}

/**
 * Which windows a session puts up: every screen except the main one is covered, and the first of
 * those carries the timer. With a single screen there is nothing to cover, so a small timer floats
 * in the corner of it instead.
 */
export function planFocusWindows(screens: Screen[]): FocusWindowPlan[] {
  const others = screens.filter((s) => !s.primary).sort((a, b) => a.bounds.x - b.bounds.x || a.bounds.y - b.bounds.y);
  if (others.length) return others.map((s, i) => ({ screenId: s.id, kind: "cover", timer: i === 0, bounds: s.bounds }));
  const main = screens.find((s) => s.primary) ?? screens[0];
  if (!main) return [];
  const [width, height] = [230, 64];
  return [{ screenId: main.id, kind: "pill", timer: true, bounds: { x: main.workArea.x + main.workArea.width - width - 18, y: main.workArea.y + main.workArea.height - height - 18, width, height } }];
}

export class Focus {
  constructor(private db: Db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS focus_projects (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, app_path TEXT, minutes INTEGER NOT NULL DEFAULT 25, deleted INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE IF NOT EXISTS focus_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, project TEXT NOT NULL, started_at TEXT NOT NULL, planned_minutes INTEGER NOT NULL, ended_at TEXT, completed INTEGER NOT NULL DEFAULT 0);
    `);
    // A session left open by a crash or a shutdown counts as stopped when the app last ran.
    db.prepare("UPDATE focus_sessions SET ended_at = started_at WHERE ended_at IS NULL").run();
  }

  private project(r: any): FocusProject {
    return { id: r.id, name: r.name, appPath: r.app_path || null, minutes: r.minutes };
  }

  projects(): FocusProject[] {
    return this.db.prepare("SELECT * FROM focus_projects WHERE deleted = 0 ORDER BY name COLLATE NOCASE").all().map((r) => this.project(r));
  }

  getProject(id: number): FocusProject | null {
    const r = this.db.prepare("SELECT * FROM focus_projects WHERE id = ? AND deleted = 0").get(id);
    return r ? this.project(r) : null;
  }

  saveProject(input: { id?: number; name?: string; appPath?: string | null; minutes?: number }): FocusProject {
    const existing = input.id ? this.getProject(input.id) : null;
    if (input.id && !existing) throw new Error("That focus project no longer exists.");
    const name = String(input.name ?? existing?.name ?? "").trim();
    if (!name) throw new Error("Give the project a name.");
    const appPath = input.appPath !== undefined ? input.appPath || null : (existing?.appPath ?? null);
    const minutes = cleanMinutes(input.minutes, existing?.minutes ?? 25);
    if (existing) {
      this.db.prepare("UPDATE focus_projects SET name = ?, app_path = ?, minutes = ? WHERE id = ?").run(name, appPath, minutes, existing.id);
      return this.getProject(existing.id)!;
    }
    const res = this.db.prepare("INSERT INTO focus_projects(name, app_path, minutes) VALUES(?, ?, ?)").run(name, appPath, minutes);
    return this.getProject(Number(res.lastInsertRowid))!;
  }

  removeProject(id: number): void {
    this.db.prepare("UPDATE focus_projects SET deleted = 1 WHERE id = ?").run(id);
  }

  startSession(project: string, minutes: number, now = new Date()): FocusSession {
    const res = this.db.prepare("INSERT INTO focus_sessions(project, started_at, planned_minutes) VALUES(?, ?, ?)").run(project, now.toISOString(), minutes);
    return this.session(Number(res.lastInsertRowid))!;
  }

  endSession(id: number, completed: boolean, now = new Date()): FocusSession {
    this.db.prepare("UPDATE focus_sessions SET ended_at = ?, completed = ? WHERE id = ? AND ended_at IS NULL").run(now.toISOString(), completed ? 1 : 0, id);
    return this.session(id)!;
  }

  private session(id: number): FocusSession | null {
    const r = this.db.prepare("SELECT * FROM focus_sessions WHERE id = ?").get(id) as any;
    return r ? { ...r, completed: !!r.completed } : null;
  }

  recent(limit = 12): FocusSession[] {
    return (this.db.prepare("SELECT * FROM focus_sessions WHERE ended_at IS NOT NULL ORDER BY id DESC LIMIT ?").all(limit) as any[]).map((r) => ({ ...r, completed: !!r.completed }));
  }

  /** Minutes focused between two moments, optionally on one project only (by name, any letter case). */
  minutesBetween(from: Date, to: Date, project: string | null = null): number {
    const rows = this.db.prepare("SELECT project, started_at, ended_at FROM focus_sessions WHERE ended_at IS NOT NULL AND started_at >= ? AND started_at < ?").all(from.toISOString(), to.toISOString()) as any[];
    const want = project?.trim().toLowerCase();
    return Math.round(rows.filter((r) => !want || String(r.project).trim().toLowerCase() === want).reduce((sum, r) => sum + (Date.parse(r.ended_at) - Date.parse(r.started_at)), 0) / 60_000);
  }

  /** Minutes actually spent focusing since the given moment (stopped sessions count for the time they ran). */
  minutesSince(since: Date): number {
    const rows = this.db.prepare("SELECT started_at, ended_at FROM focus_sessions WHERE ended_at IS NOT NULL AND started_at >= ?").all(since.toISOString()) as any[];
    return Math.round(rows.reduce((sum, r) => sum + (Date.parse(r.ended_at) - Date.parse(r.started_at)), 0) / 60_000);
  }
}
