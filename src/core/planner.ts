// Petunia's tools for tasks, reminders and calendar events, with undo for each.
import type { Changes } from "./changes.ts";
import { type CalEvent, type GoogleCalendar, NotConnected } from "./google.ts";
import { localStamp, REPEAT_TEXT, type Task, type Tasks } from "./tasks.ts";
import type { ToolSpec } from "./llm.ts";
import type { Action } from "./types.ts";
import type { Goals } from "./goals.ts";

export interface Planner {
  tasks: Tasks;
  calendar: GoogleCalendar;
  goals?: Goals;
}

const WHEN = "Local time in the form 2026-12-15T15:00, or just a day (2026-12-15).";

export const PLANNER_TOOLS: ToolSpec[] = [
  {
    name: "add_task",
    description: "Add a to-do or a reminder. With remind_at (or a due date) and Google Calendar connected, it is put on the user's Google Calendar so it shows and notifies on their phone as well as in Life Hub. Without a date it goes on Life Hub's own to-do list.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string", description: "Short and self-explanatory, e.g. 'Get lunch before the dentist'." },
        due: { type: "string", description: "When it is due, if it has a deadline. " + WHEN },
        remind_at: { type: "string", description: "Exact local moment to pop up a reminder, e.g. 2026-12-15T13:00." },
        repeat: { type: "string", enum: ["daily", "weekdays", "weekly", "monthly"], description: "Only for a reminder that repeats (\"every Monday at 9\"): remind_at is its first time." },
        notes: { type: "string" },
      },
      required: ["title"],
    },
  },
  { name: "list_tasks", description: "List the user's tasks and reminders (open ones; include_done adds finished ones).", parameters: { type: "object", properties: { include_done: { type: "boolean" } } } },
  {
    name: "update_task",
    description: "Change a task: rename, move its due date or reminder, add notes, or mark it done / not done. Get the id from list_tasks. Pass an empty string to clear due or remind_at.",
    parameters: { type: "object", properties: { id: { type: "number" }, title: { type: "string" }, due: { type: "string" }, remind_at: { type: "string" }, notes: { type: "string" }, done: { type: "boolean" } }, required: ["id"] },
  },
  { name: "delete_task", description: "Remove a task or reminder. Get the id from list_tasks.", parameters: { type: "object", properties: { id: { type: "number" } }, required: ["id"] } },
  {
    name: "list_events",
    description: "List events on the user's Google Calendar between two local dates/times. Use it to answer 'what do I have on…', to check for clashes before scheduling, and to find an event's id.",
    parameters: { type: "object", properties: { from: { type: "string", description: WHEN }, to: { type: "string", description: WHEN + " A day means through the end of that day." } }, required: ["from", "to"] },
  },
  {
    name: "create_event",
    description: "Put an event on the user's Google Calendar. Give a day only (no time) for an all-day event. Without an end, timed events last one hour.",
    parameters: {
      type: "object",
      properties: {
        title: { type: "string" }, start: { type: "string", description: WHEN }, end: { type: "string", description: WHEN }, location: { type: "string" }, description: { type: "string" },
        notify_minutes_before: { type: "number", description: "Only when the user asks to be alerted about this event itself: minutes before the start for Google's notification." },
      },
      required: ["title", "start"],
    },
  },
  {
    name: "update_event",
    description: "Change an event on the user's Google Calendar (title, time, location, description). Get the id from list_events. Moving the start keeps the event's length unless you also give an end.",
    parameters: { type: "object", properties: { id: { type: "string" }, title: { type: "string" }, start: { type: "string" }, end: { type: "string" }, location: { type: "string" }, description: { type: "string" }, done: { type: "boolean", description: "Tick a dated to-do or reminder off (true) or un-tick it (false). It stays on the calendar, marked done. Use this when the user says they did it; do not delete it." } }, required: ["id"] },
  },
  { name: "delete_event", description: "Delete an event from the user's Google Calendar. Only when the user clearly asks. Get the id from list_events. For a repeating event or reminder, the id deletes that one day; pass its series_id instead to stop all of them.", parameters: { type: "object", properties: { id: { type: "string" } }, required: ["id"] } },
];

export const PLANNER_TOOL_NAMES = new Set(PLANNER_TOOLS.map((t) => t.name));

const taskOut = (t: Task) => ({ id: t.id, title: t.title, notes: t.notes || undefined, due: localStamp(t.due), remind_at: localStamp(t.remind_at), repeats: t.repeat || undefined, done: !!t.done_at });
const eventOut = (e: CalEvent) => ({ id: e.id, kind: e.reminder ? "to-do or reminder" : undefined, done: e.reminder ? e.done : undefined, series_id: e.seriesId && e.seriesId !== e.id ? e.seriesId : undefined, repeats: e.seriesId ? true : undefined, title: e.title, start: localStamp(e.start), end: e.allDay && e.end === e.start ? undefined : localStamp(e.end), location: e.location || undefined, description: e.description || undefined });
const eventInput = (e: CalEvent) => ({ title: e.title, start: e.start, end: e.end, location: e.location, description: e.description });

const clock = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const dayText = (day: string) => new Date(day + "T12:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
export const whenText = (value: string) => (/^\d{4}-\d{2}-\d{2}$/.test(value) ? dayText(value) : clock(value));

/** The end of a span given as a day or a moment. */
function spanEnd(value: string): Date {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + "T23:59:59") : new Date(value);
  if (Number.isNaN(d.getTime())) throw new Error(`Not a date I can read: ${value}`);
  return d;
}

/** Puts a dated to-do or reminder on Google Calendar: a short notifying event, or an all-day one for a day without a time. */
export async function addDatedToCalendar(p: Planner, input: { title?: string; notes?: string; due?: string | null; remind_at?: string | null; repeat?: string }): Promise<CalEvent> {
  const when = String(input.remind_at || input.due);
  return p.calendar.createEvent({ title: input.title, start: when, description: input.notes ?? "", reminder: true, repeat: input.repeat });
}

/** Teaches the undo system how to reverse planner changes. Call once at start-up. */
export function registerPlannerUndo(changes: Changes, p: Planner): void {
  changes.register("task_created", async (d: { id: number }) => void (p.tasks.get(d.id) && p.tasks.remove(d.id)));
  changes.register("task_changed", async (d: { before: Task }) => p.tasks.restore(d.before));
  changes.register("event_created", async (d: { id: string }) => p.calendar.deleteEvent(d.id).catch((e) => { if (!/no longer on the calendar/.test(e.message)) throw e; }));
  changes.register("event_updated", async (d: { id: string; before: CalEvent }) => void (await p.calendar.updateEvent(d.id, eventInput(d.before))));
  changes.register("event_done", async (d: { id: string; done: boolean }) => void (await p.calendar.setDone(d.id, d.done)));
  changes.register("event_deleted", async (d: { before: CalEvent }) => void (await p.calendar.createEvent(eventInput(d.before))));
}

export async function runPlannerTool(name: string, args: any, p: Planner, changes: Changes, actions: Action[]): Promise<unknown> {
  const cal = () => {
    if (!p.calendar.connected) throw new NotConnected("Google Calendar is not connected, so events can't be read or changed. Tell the user they can connect it on the Calendar tab; offer a reminder (add_task) instead if that helps.");
    return p.calendar;
  };
  switch (name) {
    case "add_task": {
      if (p.calendar.connected && (args.remind_at || args.due)) {
        // Anything with a date belongs on Google Calendar, so it is visible everywhere.
        const e = await addDatedToCalendar(p, args);
        const summary = `Added to calendar: ${e.title}, ${whenText(e.start)}`;
        actions.push({ type: "saved", summary, changeId: changes.record(summary, { kind: "custom", handler: "event_created", data: { id: e.id } }) });
        return { added: true, on_google_calendar: true, event: eventOut(e) };
      }
      const t = p.tasks.add(args);
      const summary = `Added task: ${t.title}` + (t.remind_at ? ` (reminder ${clock(t.remind_at)}${t.repeat ? ", " + REPEAT_TEXT[t.repeat] : ""})` : t.due ? ` (due ${whenText(t.due)})` : "");
      actions.push({ type: "saved", summary, changeId: changes.record(summary, { kind: "custom", handler: "task_created", data: { id: t.id } }) });
      return { added: true, task: taskOut(t) };
    }
    case "list_tasks": {
      const tasks = p.tasks.list({ includeDone: !!args.include_done });
      actions.push({ type: "listed", summary: `Looked at your tasks (${tasks.length})` });
      return { tasks: tasks.map(taskOut) };
    }
    case "update_task": {
      const before = p.tasks.get(Number(args.id));
      if (!before) throw new Error(`There is no task with id ${args.id}. Use list_tasks to find it.`);
      if (p.calendar.connected && (args.due || args.remind_at)) throw new Error("With Google Calendar connected, dated things live on the calendar, not the to-do list. Use create_event (or add_task with remind_at) for the dated version, then delete_task for this one.");
      const t = p.tasks.update(before.id, args);
      const summary = !before.done_at && t.done_at ? `Marked done: ${t.title}` : `Changed task: ${t.title}`;
      actions.push({ type: "updated", summary, changeId: changes.record(summary, { kind: "custom", handler: "task_changed", data: { before } }) });
      return { updated: true, task: taskOut(t) };
    }
    case "delete_task": {
      const before = p.tasks.get(Number(args.id));
      if (!before) throw new Error(`There is no task with id ${args.id}. Use list_tasks to find it.`);
      p.tasks.remove(before.id);
      const summary = `Removed task: ${before.title}`;
      actions.push({ type: "archived", summary, changeId: changes.record(summary, { kind: "custom", handler: "task_changed", data: { before } }) });
      return { deleted: true };
    }
    case "list_events": {
      const from = /^\d{4}-\d{2}-\d{2}$/.test(String(args.from)) ? new Date(args.from + "T00:00") : new Date(args.from);
      if (Number.isNaN(from.getTime())) throw new Error(`Not a date I can read: ${args.from}`);
      const events = await cal().listEvents(from, spanEnd(String(args.to)));
      actions.push({ type: "listed", summary: `Looked at your calendar (${events.length} ${events.length === 1 ? "event" : "events"})` });
      return { events: events.map(eventOut) };
    }
    case "create_event": {
      const e = await cal().createEvent({ ...args, notifyMinutesBefore: typeof args.notify_minutes_before === "number" ? args.notify_minutes_before : undefined });
      const summary = `Added to calendar: ${e.title}, ${whenText(e.start)}`;
      actions.push({ type: "saved", summary, changeId: changes.record(summary, { kind: "custom", handler: "event_created", data: { id: e.id } }) });
      return { created: true, event: eventOut(e) };
    }
    case "update_event": {
      const before = await cal().getEvent(String(args.id));
      if (typeof args.done === "boolean") {
        const e = await cal().setDone(before.id, args.done);
        const summary = `${args.done ? "Marked done" : "Marked not done"}: ${e.title}`;
        actions.push({ type: "updated", summary, changeId: changes.record(summary, { kind: "custom", handler: "event_done", data: { id: e.id, done: before.done } }) });
        return { updated: true, event: eventOut(e) };
      }
      const e = await cal().updateEvent(before.id, args);
      const summary = `Changed event: ${e.title}, ${whenText(e.start)}`;
      actions.push({ type: "updated", summary, changeId: changes.record(summary, { kind: "custom", handler: "event_updated", data: { id: e.id, before } }) });
      return { updated: true, event: eventOut(e) };
    }
    case "delete_event": {
      const before = await cal().getEvent(String(args.id));
      await cal().deleteEvent(before.id);
      const summary = `Deleted event: ${before.title}, ${whenText(before.start)}`;
      actions.push({ type: "archived", summary, changeId: changes.record(summary, { kind: "custom", handler: "event_deleted", data: { before } }) });
      return { deleted: true };
    }
  }
  throw new Error(`Unknown tool ${name}`);
}

/** What the system prompt says about tasks and the calendar. */
export function plannerPrompt(p: Planner): string[] {
  const open = p.tasks.list().length;
  const common = [
    "",
    "Tasks, reminders and calendar:",
    "- Work out exact dates yourself from the current date and time above (\"Tuesday\" means the next Tuesday; \"at 3\" for an appointment means 15:00 unless it is clearly a morning thing). Ask with ask_user only when the day or am/pm is a real toss-up.",
    "- Things to do go in tasks or on the calendar, not in memory.",
    "- A reminder that repeats (\"every Monday at 9 remind me to take the bins out\") is ONE add_task with remind_at at its first time and repeat set; never create one per week.",
    "- When a reminder's time comes, Life Hub rings: a pop-up in Life Hub with Done and Snooze, a sound, and a Windows notification. Anything that came due while the computer was off is shown when Life Hub next starts.",
    `- The user has ${open} open ${open === 1 ? "to-do" : "to-dos"}; call list_tasks to see them.`,
  ];
  if (!p.calendar.connected) {
    return [
      ...common,
      "- Google Calendar is NOT connected, so events cannot be read or created. For an appointment, say so, mention it can be connected in Settings, and add a reminder task instead (add_task with remind_at; Life Hub shows a Windows notification then).",
      "- \"Remind me two hours before\" an appointment at 15:00 means add_task with remind_at 13:00 that day, titled with what to do.",
    ];
  }
  return [
    ...common,
    "- Google Calendar is connected, and the rule is: ANYTHING with a date or time goes on Google Calendar, so the user sees it on their phone. Only to-dos with no date stay on Life Hub's own list.",
    "- Something the user attends or does over a span of time (appointment, meeting, work shift, class, trip) is create_event with its real start and end. A work schedule is one event per shift, each with start and end.",
    "- Dated to-dos and reminders on the calendar can be ticked off. When the user says they did one, find it with list_events and call update_event with done true. Never delete it for that.",
    "- A reminder (\"remind me at 1 to get lunch\", \"remind me two hours before\" an appointment at 15:00 → 13:00) is add_task with remind_at and a title saying what to do; it becomes a short Google Calendar event that notifies at that moment. One message can need both an event and a reminder.",
    "- Before creating events you may check list_events for clashes when it matters. In replies, state the day, date and time you used so the user can catch a mistake, and say it is on their Google Calendar.",
  ];
}
