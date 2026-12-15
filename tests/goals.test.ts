import { describe, expect, it } from "vitest";
import { openDb } from "../src/core/db.ts";
import { Goals, startOfWeek } from "../src/core/goals.ts";
import { inQuietHours, Pings, snoozeUntil } from "../src/core/pings.ts";
import { nextRepeat, Tasks } from "../src/core/tasks.ts";

const at = (s: string) => new Date(s);

function setup() {
  const db = openDb(":memory:");
  const focus: { at: Date; minutes: number; project: string }[] = [];
  const words = { now: null as number | null, before: null as number | null };
  const goals = new Goals(db, {
    focusMinutes: (from, to, project) => focus.filter((f) => f.at >= from && f.at < to && (!project || f.project === project)).reduce((n, f) => n + f.minutes, 0),
    words: () => words.now,
    wordsBefore: () => words.before,
  });
  return { db, goals, focus, words };
}

describe("goals", () => {
  // Wednesday 2026-12-16; the week runs Monday the 14th to Sunday the 20th.
  it("counts a weekly focus habit from Monday and says when it is behind", () => {
    const { goals, focus } = setup();
    const g = goals.add({ title: "Write 5 hours a week", kind: "habit", measure: "focus", target: 5 }, at("2026-12-14T08:00"));
    expect(g.target).toBe(300);
    expect(startOfWeek(at("2026-12-16T12:00")).getDate()).toBe(14);
    focus.push({ at: at("2026-12-13T10:00"), minutes: 120, project: "Fox" }); // last week: not counted
    focus.push({ at: at("2026-12-15T10:00"), minutes: 60, project: "Fox" });
    let p = goals.progress(g, at("2026-12-15T12:00"));
    expect(p.text).toBe("1 h of 5 h this week");
    expect(p.state).toBe("on_pace"); // too early in the week to call
    p = goals.progress(g, at("2026-12-17T18:00"));
    expect(p.state).toBe("behind");
    expect(p.left).toBe("4 h to go by Sunday");
    focus.push({ at: at("2026-12-17T19:00"), minutes: 240, project: "Fox" });
    expect(goals.progress(g, at("2026-12-17T23:30")).state).toBe("met");
  });

  it("can count only one focus project", () => {
    const { goals, focus } = setup();
    const g = goals.add({ title: "Fox time", kind: "habit", measure: "focus", target: 2, project: "Fox" }, at("2026-12-14T08:00"));
    focus.push({ at: at("2026-12-15T10:00"), minutes: 60, project: "Fox" }, { at: at("2026-12-15T12:00"), minutes: 90, project: "Chores" });
    expect(goals.progress(g, at("2026-12-15T20:00")).value).toBe(60);
  });

  it("nudges at most once a day, only from the nudge hour, and celebrates once", () => {
    const { goals, focus } = setup();
    const g = goals.add({ title: "Write 5 hours a week", kind: "habit", measure: "focus", target: 5 }, at("2026-12-14T08:00"));
    expect(goals.nudges(at("2026-12-17T10:00"))).toEqual([]); // behind, but before the hour
    const evening = goals.nudges(at("2026-12-17T17:05"));
    expect(evening).toHaveLength(1);
    expect(evening[0].title).toBe("Behind on: Write 5 hours a week");
    expect(evening[0].body).toBe("0 min of 5 h this week. 5 h to go by Sunday");
    expect(goals.nudges(at("2026-12-17T21:00"))[0].key).toBe(evening[0].key); // same key all day: rings once
    expect(goals.nudges(at("2026-12-18T17:05"))[0].key).not.toBe(evening[0].key);
    focus.push({ at: at("2026-12-18T18:00"), minutes: 300, project: "x" });
    const met = goals.nudges(at("2026-12-18T23:00"));
    expect(met[0].title).toBe("Goal met this week: Write 5 hours a week");
    expect(goals.nudges(at("2026-12-19T09:00"))[0].key).toBe(met[0].key);
    expect(goals.get(g.id)!.done_at).toBeNull(); // a habit carries on next week
  });

  it("tracks a deadline goal by steps, warns as the date nears and finishes itself", () => {
    const { goals } = setup();
    const g = goals.add({ title: "Finish the draft", kind: "deadline", measure: "steps", deadline: "2026-12-24", steps: ["Outline", "Chapter 8", "Read through"] }, at("2026-12-10T09:00"));
    expect(goals.progress(g, at("2026-12-10T10:00")).text).toBe("0 of 3 steps · 14 days left");
    const week = goals.nudges(at("2026-12-17T17:30"));
    expect(week[0].title).toBe("7 days left: Finish the draft");
    for (const s of g.steps) goals.setStep(s.id, true);
    const done = goals.nudges(at("2026-12-18T08:00"));
    expect(done[0].title).toBe("Goal reached: Finish the draft");
    expect(goals.get(g.id)!.done_at).not.toBeNull();
    expect(goals.list()).toHaveLength(0);
    expect(goals.list({ includeDone: true })).toHaveLength(1);
  });

  it("measures a words deadline from where the piece stood, and a words habit by the week's change", () => {
    const { goals, words } = setup();
    words.now = 40_000;
    const g = goals.add({ title: "80k by March", kind: "deadline", measure: "words", target: 80_000, deadline: "2027-03-01" }, at("2026-12-01T09:00"));
    expect(g.baseline).toBe(40_000);
    words.now = 42_000;
    const p = goals.progress(g, at("2027-01-15T12:00")); // half the time gone, 5% of the work
    expect(p.text).toBe("42,000 of 80,000 words · 45 days left");
    expect(p.state).toBe("behind");
    expect(() => goals.add({ title: "x", kind: "deadline", measure: "words", target: 100, deadline: "2027-03-01" }, at("2026-12-01T09:00"))).toThrow(/already has/);
    words.before = 41_000;
    const h = goals.add({ title: "2000 a week", kind: "habit", measure: "words", target: 2000 }, at("2026-12-14T09:00"));
    expect(goals.progress(h, at("2026-12-16T12:00")).text).toBe("1,000 of 2,000 words this week");
  });

  it("counts logged times, takes one back, and refuses logging on other measures", () => {
    const { goals } = setup();
    const g = goals.add({ title: "Run 3 times a week", kind: "habit", measure: "count", target: 3 }, at("2026-12-14T08:00"));
    goals.log(g.id, 1, at("2026-12-13T08:00")); // last week
    goals.log(g.id, 1, at("2026-12-15T08:00"));
    goals.log(g.id, 1, at("2026-12-16T08:00"));
    goals.log(g.id, -1, at("2026-12-16T08:05"));
    expect(goals.progress(g, at("2026-12-16T12:00")).text).toBe("1 of 3 times this week");
    const f = goals.add({ title: "f", kind: "habit", measure: "focus", target: 1 });
    expect(() => goals.log(f.id)).toThrow(/counts itself/);
    expect(() => goals.add({ title: "bad", kind: "habit", measure: "steps" })).toThrow(/steps/);
    expect(() => goals.add({ title: "bad", kind: "deadline", measure: "count", target: 2 })).toThrow(/last day/);
  });

  it("puts a goal back exactly as it was", () => {
    const { goals } = setup();
    const g = goals.add({ title: "Draft", kind: "deadline", measure: "steps", deadline: "2030-01-01", steps: ["a", "b"] });
    const snap = goals.snapshot(g.id);
    goals.setStep(g.steps[0].id, true);
    goals.update(g.id, { title: "Changed", steps: ["c"] });
    goals.remove(g.id);
    goals.restore(snap);
    const back = goals.get(g.id)!;
    expect(back.title).toBe("Draft");
    expect(back.steps.map((s) => [s.title, s.done])).toEqual([["a", false], ["b", false]]);
  });
});

describe("pings", () => {
  it("rings once per key, stays open until dealt with, and comes back after a snooze", () => {
    const pings = new Pings(openDb(":memory:"));
    const t0 = at("2026-12-16T13:00");
    expect(pings.add({ key: "task:1@a", kind: "task", ref: 1, title: "Call the dentist", fireAt: t0 })).toBe(true);
    expect(pings.add({ key: "task:1@a", kind: "task", ref: 1, title: "Call the dentist", fireAt: t0 })).toBe(false);
    expect(pings.open(at("2026-12-16T12:59"))).toHaveLength(0);
    expect(pings.takeFresh(t0)).toHaveLength(1);
    expect(pings.takeFresh(t0)).toHaveLength(0); // announced once
    expect(pings.open(t0)).toHaveLength(1); // but still waiting
    const id = pings.open(t0)[0].id;
    pings.snooze(id, snoozeUntil("10min", t0));
    expect(pings.open(at("2026-12-16T13:05"))).toHaveLength(0);
    expect(pings.takeFresh(at("2026-12-16T13:10"))).toHaveLength(1); // rings again
    pings.close(id);
    expect(pings.open(at("2026-12-17T13:00"))).toHaveLength(0);
    expect(pings.add({ key: "task:1@a", kind: "task", ref: 1, title: "x", fireAt: t0 })).toBe(false); // never again
  });

  it("snoozes until tomorrow morning, and knows quiet hours over midnight", () => {
    const t = snoozeUntil("tomorrow", at("2026-12-16T22:30"));
    expect([t.getDate(), t.getHours(), t.getMinutes()]).toEqual([17, 9, 0]);
    expect(inQuietHours(at("2026-12-16T23:00"), "22:00", "08:00")).toBe(true);
    expect(inQuietHours(at("2026-12-16T07:59"), "22:00", "08:00")).toBe(true);
    expect(inQuietHours(at("2026-12-16T17:00"), "22:00", "08:00")).toBe(false);
    expect(inQuietHours(at("2026-12-16T13:00"), "12:00", "14:00")).toBe(true);
  });
});

describe("repeating reminders", () => {
  it("moves on to the next time after ringing", () => {
    expect(new Date(nextRepeat(at("2026-12-14T09:00").toISOString(), "weekly", at("2026-12-14T09:01"))!).toString()).toBe(at("2026-12-21T09:00").toString());
    expect(new Date(nextRepeat(at("2026-12-18T09:00").toISOString(), "weekdays", at("2026-12-18T09:01"))!).getDate()).toBe(21); // Friday → Monday
    expect(new Date(nextRepeat(at("2026-12-01T09:00").toISOString(), "daily", at("2026-12-16T12:00"))!).getDate()).toBe(17); // skips what was missed
    expect(new Date(nextRepeat(at("2027-01-31T09:00").toISOString(), "monthly", at("2027-01-31T10:00"))!).getDate()).toBe(28);
    const tasks = new Tasks(openDb(":memory:"));
    const t = tasks.add({ title: "Bins out", remind_at: "2026-12-14T09:00", repeat: "weekly" });
    const rang = tasks.takeDueReminders(at("2026-12-14T09:00:30"));
    expect(rang.map((r) => r.title)).toEqual(["Bins out"]);
    expect(tasks.takeDueReminders(at("2026-12-14T09:01"))).toHaveLength(0);
    expect(new Date(tasks.get(t.id)!.remind_at!).toString()).toBe(at("2026-12-21T09:00").toString());
    expect(tasks.takeDueReminders(at("2026-12-21T09:00:10"))).toHaveLength(1);
    expect(() => tasks.add({ title: "x", repeat: "daily" })).toThrow(/needs a time/);
  });
});
