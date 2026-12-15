// Goals: a target to reach by a date ("finish the draft by March") or to keep up every day or week
// ("write 5 hours a week"). Progress is counted from what Life Hub already tracks where it can
// (focus time, word counts), or from steps ticked off and things logged by hand.
import type { Changes } from "./changes.ts";
import type { Db } from "./db.ts";
import { dayKey } from "./briefing.ts";
import type { ToolSpec } from "./llm.ts";
import type { Action } from "./types.ts";

export type GoalKind = "habit" | "deadline";
export type Measure = "focus" | "words" | "count" | "steps";
export type Checkin = "none" | "daily" | "weekly";

export interface GoalStep {
  id: number;
  title: string;
  done: boolean;
}

export interface Goal {
  id: number;
  created_at: string;
  title: string;
  notes: string;
  kind: GoalKind;
  measure: Measure;
  /** Focus: minutes. Words: words. Count: times. Steps: not used (the steps are the target). */
  target: number;
  /** Habit goals: counted afresh every day or every week (Monday to Sunday). */
  period: "day" | "week" | null;
  /** Deadline goals: the last day ("2027-03-01"). */
  deadline: string | null;
  /** Focus goals: count only this focus project. Null = all focus time. */
  project: string | null;
  /** Words goals: count only this tracked piece. Null = everything tracked. */
  path: string | null;
  /** Words at the moment the goal was made (deadline goals measure pace from here). */
  baseline: number;
  checkin: Checkin;
  done_at: string | null;
  steps: GoalStep[];
}

export type GoalState = "met" | "on_pace" | "behind" | "overdue" | "done";

export interface GoalProgress {
  value: number;
  target: number;
  /** How full the bar is, 0 to 1. */
  fraction: number;
  state: GoalState;
  /** "2 h of 5 h this week" */
  text: string;
  /** What is still needed, e.g. "3 h to go by Sunday". Empty when met. */
  left: string;
  /** Deadline goals: whole days until the deadline (0 = today, negative = passed). */
  daysLeft: number | null;
  /** The start of the period being counted (a day). */
  from: string;
}

export type GoalView = Goal & { progress: GoalProgress };

export interface GoalSources {
  focusMinutes(from: Date, to: Date, project: string | null): number;
  /** Words now, for one tracked piece or all. Null when nothing is tracked. */
  words(path: string | null): number | null;
  wordsBefore(day: string, path: string | null): number | null;
}

export interface GoalInput {
  title?: string;
  notes?: string;
  kind?: string;
  measure?: string;
  /** In the unit people use: HOURS for focus, words, or times. */
  target?: number;
  period?: string;
  deadline?: string | null;
  project?: string | null;
  path?: string | null;
  checkin?: string;
  steps?: string[];
  done?: boolean;
}

export interface GoalNudge {
  key: string;
  goalId: number;
  title: string;
  body: string;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
/** Monday 00:00 of the week `d` is in. */
export function startOfWeek(d: Date): Date {
  const s = startOfDay(d);
  s.setDate(s.getDate() - ((s.getDay() + 6) % 7));
  return s;
}
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);

export function minutesText(min: number): string {
  const m = Math.max(0, Math.round(min));
  const h = Math.floor(m / 60);
  return h && m % 60 ? `${h} h ${m % 60} min` : h ? `${h} h` : `${m} min`;
}
const amount = (measure: Measure, n: number) =>
  measure === "focus" ? minutesText(n) : measure === "words" ? `${Math.round(n).toLocaleString("en-US")} ${Math.round(n) === 1 ? "word" : "words"}` : measure === "count" ? `${n} ${n === 1 ? "time" : "times"}` : `${n} ${n === 1 ? "step" : "steps"}`;
const short = (measure: Measure, n: number) => (measure === "focus" ? minutesText(n) : Math.round(n).toLocaleString("en-US"));

export class Goals {
  constructor(private db: Db, private sources: GoalSources) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS goals (
        id INTEGER PRIMARY KEY AUTOINCREMENT, created_at TEXT NOT NULL, title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL, measure TEXT NOT NULL, target REAL NOT NULL DEFAULT 0, period TEXT, deadline TEXT,
        project TEXT, path TEXT, baseline REAL NOT NULL DEFAULT 0, checkin TEXT NOT NULL DEFAULT 'none', done_at TEXT, deleted INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS goal_steps (id INTEGER PRIMARY KEY AUTOINCREMENT, goal_id INTEGER NOT NULL, title TEXT NOT NULL, done_at TEXT);
      CREATE TABLE IF NOT EXISTS goal_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, goal_id INTEGER NOT NULL, at TEXT NOT NULL, amount REAL NOT NULL);
    `);
  }

  private row(r: any): Goal {
    const steps = (this.db.prepare("SELECT * FROM goal_steps WHERE goal_id = ? ORDER BY id").all(r.id) as any[]).map((s) => ({ id: s.id, title: s.title, done: !!s.done_at }));
    return { id: r.id, created_at: r.created_at, title: r.title, notes: r.notes, kind: r.kind, measure: r.measure, target: r.target, period: r.period || null, deadline: r.deadline || null, project: r.project || null, path: r.path || null, baseline: r.baseline, checkin: r.checkin, done_at: r.done_at, steps };
  }

  get(id: number): Goal | null {
    const r = this.db.prepare("SELECT * FROM goals WHERE id = ? AND deleted = 0").get(id);
    return r ? this.row(r) : null;
  }

  /** Goals still being worked on first, then finished ones, newest first. */
  list(opts: { includeDone?: boolean } = {}): Goal[] {
    return this.db.prepare(`SELECT * FROM goals WHERE deleted = 0 ${opts.includeDone ? "" : "AND done_at IS NULL"} ORDER BY done_at IS NOT NULL, done_at DESC, id`).all().map((r) => this.row(r));
  }

  views(now = new Date(), opts: { includeDone?: boolean } = {}): GoalView[] {
    return this.list(opts).map((g) => ({ ...g, progress: this.progress(g, now) }));
  }

  private clean(input: GoalInput, old: Goal | null, now: Date) {
    const title = String(input.title ?? old?.title ?? "").trim();
    if (!title) throw new Error("A goal needs a title.");
    const kind = (input.kind ?? old?.kind ?? (input.deadline ? "deadline" : "habit")) as GoalKind;
    if (kind !== "habit" && kind !== "deadline") throw new Error('A goal is either a "habit" (every day or week) or a "deadline" (by a date).');
    const measure = (input.measure ?? old?.measure ?? (kind === "deadline" ? "steps" : "count")) as Measure;
    if (!["focus", "words", "count", "steps"].includes(measure)) throw new Error("A goal is measured in focus (time), words, count (times you do it) or steps.");
    if (kind === "habit" && measure === "steps") throw new Error("A habit goal can't be measured in steps. Use count, focus or words.");
    let target = old?.target ?? 0;
    if (input.target !== undefined && measure !== "steps") {
      const n = Number(input.target);
      if (!Number.isFinite(n) || n <= 0) throw new Error("The target has to be a number above zero.");
      target = measure === "focus" ? Math.round(n * 60) : Math.round(n);
    }
    if (measure !== "steps" && target <= 0) throw new Error(measure === "focus" ? "Say how many hours the goal is." : measure === "words" ? "Say how many words the goal is." : "Say how many times the goal is.");
    const period = kind === "habit" ? (String(input.period ?? old?.period ?? "week") as "day" | "week") : null;
    if (period && period !== "day" && period !== "week") throw new Error('A habit goal counts per "day" or per "week".');
    let deadline: string | null = null;
    if (kind === "deadline") {
      const raw = input.deadline !== undefined ? String(input.deadline ?? "").trim().slice(0, 10) : (old?.deadline ?? "");
      if (!DAY.test(raw) || Number.isNaN(new Date(raw + "T00:00").getTime())) throw new Error("A deadline goal needs its last day, in the form 2027-03-01.");
      if (!old && raw < dayKey(now)) throw new Error(`The deadline ${raw} is already in the past.`);
      deadline = raw;
    }
    const checkin = String(input.checkin ?? old?.checkin ?? "none") as Checkin;
    if (!["none", "daily", "weekly"].includes(checkin)) throw new Error('Check-ins are "none", "daily" or "weekly".');
    const pick = (v: string | null | undefined, was: string | null) => (v === undefined ? was : String(v ?? "").trim() || null);
    return { title, notes: input.notes !== undefined ? String(input.notes).trim() : (old?.notes ?? ""), kind, measure, target, period, deadline, project: measure === "focus" ? pick(input.project, old?.project ?? null) : null, path: measure === "words" ? pick(input.path, old?.path ?? null) : null, checkin };
  }

  add(input: GoalInput, now = new Date()): Goal {
    const c = this.clean(input, null, now);
    const baseline = c.measure === "words" && c.kind === "deadline" ? (this.sources.words(c.path) ?? 0) : 0;
    if (c.measure === "words" && c.kind === "deadline" && c.target <= baseline) throw new Error(`The piece already has ${baseline.toLocaleString("en-US")} words; for a deadline goal the target is the total to reach, so it has to be higher.`);
    const res = this.db
      .prepare("INSERT INTO goals(created_at, title, notes, kind, measure, target, period, deadline, project, path, baseline, checkin) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(now.toISOString(), c.title, c.notes, c.kind, c.measure, c.target, c.period, c.deadline, c.project, c.path, baseline, c.checkin);
    const id = Number(res.lastInsertRowid);
    for (const s of input.steps ?? []) this.addStep(id, s);
    return this.get(id)!;
  }

  update(id: number, patch: GoalInput, now = new Date()): Goal {
    const old = this.get(id);
    if (!old) throw new Error(`There is no goal with id ${id}.`);
    const c = this.clean({ ...patch, kind: old.kind, measure: old.measure }, old, now);
    const done = patch.done === undefined ? old.done_at : patch.done ? (old.done_at ?? now.toISOString()) : null;
    this.db.prepare("UPDATE goals SET title = ?, notes = ?, target = ?, period = ?, deadline = ?, project = ?, path = ?, checkin = ?, done_at = ? WHERE id = ?").run(c.title, c.notes, c.target, c.period, c.deadline, c.project, c.path, c.checkin, done, id);
    for (const s of patch.steps ?? []) this.addStep(id, s);
    return this.get(id)!;
  }

  remove(id: number): void {
    if (!this.get(id)) throw new Error(`There is no goal with id ${id}.`);
    this.db.prepare("UPDATE goals SET deleted = 1 WHERE id = ?").run(id);
  }

  addStep(goalId: number, title: string): void {
    const g = this.get(goalId);
    if (!g) throw new Error(`There is no goal with id ${goalId}.`);
    if (g.measure !== "steps") throw new Error("Only a goal measured in steps has steps.");
    const t = String(title ?? "").trim();
    if (t) this.db.prepare("INSERT INTO goal_steps(goal_id, title) VALUES(?, ?)").run(goalId, t);
  }

  setStep(stepId: number, done: boolean, now = new Date()): void {
    this.db.prepare("UPDATE goal_steps SET done_at = ? WHERE id = ?").run(done ? now.toISOString() : null, stepId);
  }

  removeStep(stepId: number): void {
    this.db.prepare("DELETE FROM goal_steps WHERE id = ?").run(stepId);
  }

  /** Records doing the thing (a "count" goal): once by default. A negative amount takes one back. */
  log(goalId: number, amount = 1, now = new Date()): void {
    const g = this.get(goalId);
    if (!g) throw new Error(`There is no goal with id ${goalId}.`);
    if (g.measure !== "count") throw new Error(g.measure === "steps" ? "This goal is measured in steps; tick a step off instead." : "This goal counts itself from your focus time or word counts; there is nothing to log by hand.");
    const n = Number(amount);
    if (!Number.isFinite(n) || n === 0) throw new Error("Log a number other than zero.");
    this.db.prepare("INSERT INTO goal_logs(goal_id, at, amount) VALUES(?, ?, ?)").run(goalId, now.toISOString(), n);
  }

  /** Everything about a goal, so a change can be undone. */
  snapshot(id: number) {
    return {
      goal: this.db.prepare("SELECT * FROM goals WHERE id = ?").get(id) as Record<string, any> | undefined,
      steps: this.db.prepare("SELECT * FROM goal_steps WHERE goal_id = ?").all(id) as Record<string, any>[],
      logs: this.db.prepare("SELECT * FROM goal_logs WHERE goal_id = ?").all(id) as Record<string, any>[],
    };
  }

  restore(snap: ReturnType<Goals["snapshot"]>): void {
    const g = snap.goal;
    if (!g) return;
    this.db.prepare("UPDATE goals SET title = ?, notes = ?, target = ?, period = ?, deadline = ?, project = ?, path = ?, checkin = ?, done_at = ?, deleted = ? WHERE id = ?").run(g.title, g.notes, g.target, g.period, g.deadline, g.project, g.path, g.checkin, g.done_at, g.deleted, g.id);
    this.db.prepare("DELETE FROM goal_steps WHERE goal_id = ?").run(g.id);
    for (const s of snap.steps) this.db.prepare("INSERT INTO goal_steps(id, goal_id, title, done_at) VALUES(?, ?, ?, ?)").run(s.id, s.goal_id, s.title, s.done_at);
    this.db.prepare("DELETE FROM goal_logs WHERE goal_id = ?").run(g.id);
    for (const l of snap.logs) this.db.prepare("INSERT INTO goal_logs(id, goal_id, at, amount) VALUES(?, ?, ?, ?)").run(l.id, l.goal_id, l.at, l.amount);
  }

  private logged(goalId: number, from: Date, to: Date): number {
    const r = this.db.prepare("SELECT COALESCE(SUM(amount), 0) AS n FROM goal_logs WHERE goal_id = ? AND at >= ? AND at < ?").get(goalId, from.toISOString(), to.toISOString()) as { n: number };
    return Math.max(0, r.n);
  }

  progress(g: Goal, now = new Date()): GoalProgress {
    const habit = g.kind === "habit";
    const from = habit ? (g.period === "day" ? startOfDay(now) : startOfWeek(now)) : new Date(g.created_at);
    const to = habit ? addDays(from, g.period === "day" ? 1 : 7) : addDays(new Date(g.deadline + "T00:00"), 1);
    let value = 0;
    let target = g.target;
    let base = 0;
    if (g.measure === "focus") value = this.sources.focusMinutes(from, now.getTime() > to.getTime() ? to : new Date(now.getTime() + 1), g.project);
    else if (g.measure === "count") value = this.logged(g.id, from, new Date(Math.max(now.getTime() + 1, from.getTime())));
    else if (g.measure === "steps") {
      value = g.steps.filter((s) => s.done).length;
      target = g.steps.length;
    } else {
      const words = this.sources.words(g.path) ?? 0;
      if (habit) value = Math.max(0, words - (this.sources.wordsBefore(dayKey(from), g.path) ?? words));
      else {
        value = words;
        base = Math.min(g.baseline, target);
      }
    }
    const daysLeft = habit ? null : Math.round((new Date(g.deadline + "T00:00").getTime() - startOfDay(now).getTime()) / 86_400_000);
    const met = target > 0 && value >= target;
    const fraction = target > 0 ? Math.min(1, Math.max(0, value / target)) : 0;
    // Pace: how far through the time, against how far through the work.
    const time = Math.min(1, Math.max(0, (now.getTime() - from.getTime()) / Math.max(1, to.getTime() - from.getTime())));
    const work = target - base > 0 ? Math.min(1, Math.max(0, (value - base) / (target - base))) : 0;
    const behind = habit ? time >= 0.4 && work < time - 0.25 : target > 0 && time >= 0.1 && work < time - 0.15;
    const state: GoalState = g.done_at ? "done" : met ? "met" : daysLeft !== null && daysLeft < 0 ? "overdue" : behind ? "behind" : "on_pace";
    const span = habit ? (g.period === "day" ? "today" : "this week") : "";
    const when = habit ? "" : daysLeft! < 0 ? `deadline passed ${-daysLeft!} ${daysLeft === -1 ? "day" : "days"} ago` : daysLeft === 0 ? "due today" : `${daysLeft} ${daysLeft === 1 ? "day" : "days"} left`;
    const text = g.measure === "steps" && !target ? `No steps yet${when ? " · " + when : ""}` : `${short(g.measure, value)} of ${amount(g.measure, target)}${span ? " " + span : ""}${when ? " · " + when : ""}`;
    const left = met || !target ? "" : `${amount(g.measure, target - value)} to go${habit ? (g.period === "day" ? " today" : " by Sunday") : ""}`;
    return { value, target, fraction, state, text, left, daysLeft, from: dayKey(from) };
  }

  /**
   * What is worth telling the user about right now. Each nudge has a key that stays the same for
   * the rest of the day (or period), so whoever shows them can make sure each rings only once.
   * Good news (a goal met) comes straight away; the rest waits for the nudge hour. At most one
   * nudge per goal per day.
   */
  nudges(now = new Date(), opts: { hour?: number } = {}): GoalNudge[] {
    const out: GoalNudge[] = [];
    const today = dayKey(now);
    for (const g of this.list()) {
      const p = this.progress(g, now);
      if (p.state === "met") {
        if (g.kind === "deadline") {
          this.db.prepare("UPDATE goals SET done_at = ? WHERE id = ?").run(now.toISOString(), g.id);
          out.push({ key: `goal:${g.id}:reached`, goalId: g.id, title: `Goal reached: ${g.title}`, body: p.text });
        } else out.push({ key: `goal:${g.id}:met:${p.from}`, goalId: g.id, title: `Goal met ${g.period === "day" ? "today" : "this week"}: ${g.title}`, body: p.text });
        continue;
      }
      if (now.getHours() < (opts.hour ?? 17)) continue;
      const key = `goal:${g.id}:${today}`;
      if (p.state === "overdue") out.push({ key: `goal:${g.id}:overdue`, goalId: g.id, title: `Deadline passed: ${g.title}`, body: `${p.text}. Move the date, or mark it finished, on the Goals tab.` });
      else if (p.daysLeft !== null && [7, 3, 1, 0].includes(p.daysLeft)) out.push({ key, goalId: g.id, title: `${p.daysLeft === 0 ? "Due today" : p.daysLeft === 1 ? "1 day left" : `${p.daysLeft} days left`}: ${g.title}`, body: [p.text.split(" · ")[0], p.left].filter(Boolean).join(". ") });
      else if (p.state === "behind") out.push({ key, goalId: g.id, title: `Behind on: ${g.title}`, body: [p.text, p.left].filter(Boolean).join(". ") });
      else if (g.checkin === "daily" || (g.checkin === "weekly" && now.getDay() === 1)) out.push({ key, goalId: g.id, title: `Check-in: ${g.title}`, body: [p.text, p.left].filter(Boolean).join(". ") });
    }
    return out;
  }
}

// ---- Petunia's tools -------------------------------------------------------------

export const GOAL_TOOLS: ToolSpec[] = [
  {
    name: "add_goal",
    description:
      "Set a goal for the user. Two kinds. A \"habit\" is kept up every day or week (\"write 5 hours a week\", \"run 3 times a week\"). A \"deadline\" goal is reached by a date (\"finish the draft by March 1\"). Life Hub then shows progress on the Goals tab and pings the user when they fall behind, at check-ins, and when it is met. A goal is not a task: use add_task for a single thing to do.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short, in the user's words, e.g. 'Write 5 hours a week'." },
        kind: { type: "string", enum: ["habit", "deadline"] },
        measure: { type: "string", enum: ["focus", "words", "count", "steps"], description: "How progress is counted. focus = time in Life Hub's focus sessions (counted automatically). words = words written in the pieces tracked on the Home screen (automatic). count = times the user does it, logged with log_goal or the +1 button. steps = a checklist to tick off (deadline goals only)." },
        target: { type: "number", description: "focus: HOURS (e.g. 5). words: number of words (habit: per day/week; deadline: the total to reach). count: number of times. Leave out for steps." },
        period: { type: "string", enum: ["day", "week"], description: "Habit goals: counted per day or per week (Monday to Sunday)." },
        deadline: { type: "string", description: "Deadline goals: the last day, e.g. 2027-03-01." },
        project: { type: "string", description: "Focus goals: count only this focus project (its exact name). Leave out to count all focus time." },
        steps: { type: "array", items: { type: "string" }, description: "Steps goals: the steps, in order." },
        checkin: { type: "string", enum: ["none", "daily", "weekly"], description: "A regular progress ping on top of the automatic ones. Default none." },
        notes: { type: "string" },
      },
      required: ["title", "kind", "measure"],
    },
  },
  { name: "list_goals", description: "List the user's goals with their progress and whether they are on pace. include_done adds finished ones.", parameters: { type: "object", properties: { include_done: { type: "boolean" } } } },
  {
    name: "update_goal",
    description: "Change a goal: rename it, change the target, deadline, period or check-ins, add steps, tick steps off, or mark the whole goal finished / not finished. Get ids from list_goals.",
    parameters: { type: "object", properties: { id: { type: "number" }, title: { type: "string" }, target: { type: "number" }, period: { type: "string", enum: ["day", "week"] }, deadline: { type: "string" }, checkin: { type: "string", enum: ["none", "daily", "weekly"] }, notes: { type: "string" }, add_steps: { type: "array", items: { type: "string" } }, done_step_ids: { type: "array", items: { type: "number" } }, done: { type: "boolean" } }, required: ["id"] },
  },
  { name: "log_goal", description: "Record that the user did the thing a \"count\" goal counts (\"I went for a run\"). amount defaults to 1.", parameters: { type: "object", properties: { id: { type: "number" }, amount: { type: "number" } }, required: ["id"] } },
  { name: "delete_goal", description: "Remove a goal. Only when the user clearly asks. Get the id from list_goals.", parameters: { type: "object", properties: { id: { type: "number" } }, required: ["id"] } },
];

export const GOAL_TOOL_NAMES = new Set(GOAL_TOOLS.map((t) => t.name));

const goalOut = (g: Goal, p: GoalProgress) => ({
  id: g.id, title: g.title, kind: g.kind, measure: g.measure, period: g.period ?? undefined, deadline: g.deadline ?? undefined, project: g.project ?? undefined,
  progress: p.text, still_needed: p.left || undefined, state: p.state, checkin: g.checkin === "none" ? undefined : g.checkin, notes: g.notes || undefined,
  steps: g.measure === "steps" ? g.steps.map((s) => ({ id: s.id, title: s.title, done: s.done })) : undefined,
});

/** Teaches the undo system how to reverse goal changes. Call once at start-up. */
export function registerGoalUndo(changes: Changes, goals: Goals): void {
  changes.register("goal_created", async (d: { id: number }) => void (goals.get(d.id) && goals.remove(d.id)));
  changes.register("goal_changed", async (d: { before: ReturnType<Goals["snapshot"]> }) => goals.restore(d.before));
}

export function runGoalTool(name: string, args: any, goals: Goals, changes: Changes, actions: Action[]): unknown {
  const existing = () => {
    const g = goals.get(Number(args.id));
    if (!g) throw new Error(`There is no goal with id ${args.id}. Use list_goals to find it.`);
    return g;
  };
  const out = (g: Goal) => goalOut(g, goals.progress(g));
  switch (name) {
    case "add_goal": {
      const g = goals.add(args);
      const summary = `Set goal: ${g.title}`;
      actions.push({ type: "saved", summary, changeId: changes.record(summary, { kind: "custom", handler: "goal_created", data: { id: g.id } }) });
      return { added: true, goal: out(g), note: "It is on the Goals tab. Life Hub pings the user when they fall behind and when it is met." };
    }
    case "list_goals": {
      const list = goals.list({ includeDone: !!args.include_done });
      actions.push({ type: "listed", summary: `Looked at your goals (${list.length})` });
      return { goals: list.map(out) };
    }
    case "update_goal": {
      const before = goals.snapshot(existing().id);
      for (const id of args.done_step_ids ?? []) {
        if (!existing().steps.some((s) => s.id === Number(id))) throw new Error(`That goal has no step with id ${id}.`);
        goals.setStep(Number(id), true);
      }
      const g = goals.update(Number(args.id), { ...args, steps: args.add_steps });
      const summary = args.done === true ? `Finished goal: ${g.title}` : `Changed goal: ${g.title}`;
      actions.push({ type: "updated", summary, changeId: changes.record(summary, { kind: "custom", handler: "goal_changed", data: { before } }) });
      return { updated: true, goal: out(g) };
    }
    case "log_goal": {
      const before = goals.snapshot(existing().id);
      goals.log(Number(args.id), args.amount === undefined ? 1 : Number(args.amount));
      const g = existing();
      const summary = `Logged for goal: ${g.title}`;
      actions.push({ type: "updated", summary, changeId: changes.record(summary, { kind: "custom", handler: "goal_changed", data: { before } }) });
      return { logged: true, goal: out(g) };
    }
    case "delete_goal": {
      const g = existing();
      const before = goals.snapshot(g.id);
      goals.remove(g.id);
      const summary = `Removed goal: ${g.title}`;
      actions.push({ type: "archived", summary, changeId: changes.record(summary, { kind: "custom", handler: "goal_changed", data: { before } }) });
      return { deleted: true };
    }
  }
  throw new Error(`Unknown tool ${name}`);
}

/** What the system prompt says about goals. */
export function goalPrompt(goals: Goals): string[] {
  const n = goals.list().length;
  return [
    "",
    "Goals:",
    `- The user has ${n} ${n === 1 ? "goal" : "goals"} under way; call list_goals to see them and how they are going.`,
    "- Something to keep up (\"I want to write 5 hours a week\") or reach by a date (\"finish the draft by March\") is a goal: add_goal. A single thing to do is a task. If it is unclear how to measure a goal or what the number is, ask with ask_user rather than guess.",
    "- Prefer a measure Life Hub counts by itself: focus for time spent, words for writing. Use count when the user has to say they did it, and steps for a deadline goal that is a list of things to finish.",
    "- When the user says they did something a count goal counts, log it with log_goal.",
  ];
}
