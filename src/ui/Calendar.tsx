import { useEffect, useMemo, useState } from "react";
import { api, type CalEvent, type CalStatus, type Task } from "./api.ts";

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const pad = (n: number) => String(n).padStart(2, "0");
const dayKey = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const time = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
const taskDay = (t: Task) => (t.due ? (DAY.test(t.due) ? t.due : dayKey(new Date(t.due))) : t.remind_at ? dayKey(new Date(t.remind_at)) : null);
const taskTime = (t: Task) => (t.due && !DAY.test(t.due) ? time(t.due) : null);

function dayLabel(d: Date): string {
  const today = startOfDay(new Date());
  const diff = Math.round((startOfDay(d).getTime() - today.getTime()) / 86_400_000);
  const date = d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
  return diff === 0 ? `Today · ${date}` : diff === 1 ? `Tomorrow · ${date}` : date;
}

/** The days an event touches inside the shown span. */
function eventDays(e: CalEvent, from: Date, to: Date): string[] {
  const first = e.allDay ? new Date(e.start + "T00:00") : startOfDay(new Date(e.start));
  // A timed event that ends exactly at midnight does not count for the next day.
  const last = e.allDay ? new Date(e.end + "T00:00") : startOfDay(new Date(Math.max(new Date(e.end).getTime() - 1, new Date(e.start).getTime())));
  const out: string[] = [];
  for (let d = first < from ? from : first; d <= last && d < to; d = addDays(d, 1)) out.push(dayKey(d));
  return out;
}

function useTasks(version: number, includeDone: boolean) {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    api.tasks(includeDone).then(setTasks);
  }, [version, includeDone, tick]);
  return { tasks, reload: () => setTick((t) => t + 1) };
}

function TaskRow({ t, onChanged }: { t: Task; onChanged: () => void }) {
  const overdue = !t.done_at && t.due && (DAY.test(t.due) ? t.due < dayKey(new Date()) : new Date(t.due) < new Date());
  const day = t.due ? (DAY.test(t.due) ? new Date(t.due + "T12:00") : new Date(t.due)) : null;
  return (
    <div className={"task" + (t.done_at ? " done" : "")}>
      <input type="checkbox" aria-label={`Done: ${t.title}`} checked={!!t.done_at} onChange={async (e) => { await api.taskUpdate(t.id, { done: e.target.checked }); onChanged(); }} />
      <div className="task-main">
        <div className="task-title">{t.title}</div>
        {t.notes && <div className="task-notes">{t.notes}</div>}
        <div className="task-meta">
          {day && <span className={overdue ? "overdue" : ""}>{overdue ? "Overdue · " : "Due "}{day.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}{taskTime(t) ? `, ${taskTime(t)}` : ""}</span>}
          {t.remind_at && !t.done_at && <span>{t.notified ? "Reminded " : "Reminder "}{new Date(t.remind_at).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}{t.repeat ? `, ${{ daily: "every day", weekdays: "every weekday", weekly: "every week", monthly: "every month" }[t.repeat]}` : ""}</span>}
        </div>
      </div>
      <button className="ghost task-x" aria-label={`Remove: ${t.title}`} title="Remove" onClick={async () => { await api.taskRemove(t.id); onChanged(); }}>×</button>
    </div>
  );
}

/** The Google Calendar connection steps (shown in Settings). */
export function ConnectGoogle({ status, onStatus, onClose }: { status: CalStatus; onStatus: (s: CalStatus) => void; onClose: () => void }) {
  const [clientId, setClientId] = useState(status.clientId);
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connect = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.calSetClient({ clientId, clientSecret: secret });
      onStatus(await api.calConnect());
    } catch (e) {
      setError((e as Error).message);
      onStatus(await api.calStatus());
    }
    setBusy(false);
  };

  const [way, setWay] = useState<"service" | "signin">("service");
  const [calendarId, setCalendarId] = useState(status.calendarId);
  const [copied, setCopied] = useState(false);
  const run = async (fn: () => Promise<CalStatus>) => {
    setBusy(true);
    setError(null);
    try {
      onStatus(await fn());
    } catch (e) {
      setError((e as Error).message);
      onStatus(await api.calStatus());
    }
    setBusy(false);
  };

  if (way === "service") {
    return (
      <div className="connect-card open">
        <div className="connect-title">Connect Google Calendar</div>
        <p className="hint">Life Hub gets its own "robot" Google account, and you share your calendar with it like you would with a person. About five minutes, once, and it never signs out.</p>
        <ol className="steps">
          <li>At <b>console.cloud.google.com</b>, in your project, make sure the <b>Google Calendar API</b> is enabled.</li>
          <li>Open <b>IAM &amp; Admin → Service Accounts</b> and press <b>Create service account</b>. Name it "life-hub", then press <b>Done</b> (skip the optional steps).</li>
          <li>Click the new account, open <b>Keys</b>, then <b>Add key → Create new key → JSON</b>. A file downloads.</li>
          <li>
            Choose that file here: <button className="ghost outlined" disabled={busy} onClick={() => run(api.calChooseKey)}>{status.serviceEmail ? "Choose a different key file" : "Choose key file"}</button>
            {status.serviceEmail && (
              <div className="robot">
                <span>Robot account: <b>{status.serviceEmail}</b></span>
                <button className="ghost outlined" onClick={() => { void navigator.clipboard.writeText(status.serviceEmail); setCopied(true); }}>{copied ? "Copied" : "Copy"}</button>
              </div>
            )}
          </li>
          <li>At <b>calendar.google.com</b>, open <b>Settings</b>, click your calendar in the left list, and under <b>Shared with</b> (or "Share with specific people") add the robot account's email with the permission <b>Make changes to events</b>.</li>
          <li>Enter your calendar's address below (for your main calendar, that is your Gmail address) and press Connect.</li>
        </ol>
        <div className="form">
          <label>Your calendar's address
            <input value={calendarId} onChange={(e) => setCalendarId(e.target.value)} placeholder="you@gmail.com" />
          </label>
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        <div className="row">
          <button className="primary" disabled={busy || !status.serviceEmail || !calendarId.trim()} onClick={() => run(() => api.calConnectService(calendarId))}>{busy ? "Checking…" : "Connect"}</button>
          <button className="ghost" disabled={busy} onClick={onClose}>Back</button>
          <div className="spacer" />
          <button className="link" onClick={() => { setWay("signin"); setError(null); }}>Sign in with Google instead</button>
        </div>
        <p className="hint">The key file is a password for the robot account. Life Hub stores it encrypted on this computer; you can delete the downloaded file afterwards. The robot can only reach calendars you share with it.</p>
      </div>
    );
  }
  return (
    <div className="connect-card open">
      <div className="connect-title">Sign in with Google</div>
      <p className="hint">The other way to connect. It needs Google's consent screen set up, and unless Google lets you publish the app it signs out every 7 days.</p>
      <ol className="steps">
        <li>At <b>console.cloud.google.com</b>, enable the <b>Google Calendar API</b> in your project.</li>
        <li>Open <b>Google Auth Platform</b> and set it up: app name "Life Hub", your email, audience <b>External</b>.</li>
        <li>Under <b>Audience</b>, add your own email under <b>Test users</b> (or press <b>Publish app</b> if Google allows it).</li>
        <li>Under <b>Clients</b>, create a client of type <b>Desktop app</b>. Copy its Client ID and Client secret into the boxes below.</li>
        <li>Press Connect. Google will warn that the app isn't verified, because it's your own: choose <b>Advanced</b>, then <b>Go to Life Hub</b>, then allow calendar access.</li>
      </ol>
      <div className="form">
        <label>Client ID
          <input value={clientId} onChange={(e) => setClientId(e.target.value)} placeholder="Ends with .apps.googleusercontent.com" />
        </label>
        <label>Client secret
          <input type="password" value={secret} onChange={(e) => setSecret(e.target.value)} placeholder={status.hasSecret ? "Saved. Leave blank to keep it." : "Starts with GOCSPX-"} />
        </label>
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row">
        <button className="primary" disabled={busy || !clientId.trim() || (!secret.trim() && !status.hasSecret)} onClick={connect}>{busy ? "Waiting for Google in your browser…" : "Connect"}</button>
        <button className="ghost" disabled={busy} onClick={onClose}>Back</button>
        <div className="spacer" />
        <button className="link" onClick={() => { setWay("service"); setError(null); }}>Use a robot account instead</button>
      </div>
      <p className="hint">Both values are stored encrypted on this computer and only ever sent to Google.</p>
    </div>
  );
}

const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function CalendarView({ version, onChanged, onOpenSettings }: { version: number; onChanged: () => void; onOpenSettings: () => void }) {
  const [status, setStatus] = useState<CalStatus | null>(null);
  const [monthOffset, setMonthOffset] = useState(0);
  const [selectedDay, setSelectedDay] = useState(() => dayKey(new Date()));
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [openEvent, setOpenEvent] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [newTask, setNewTask] = useState("");
  const [reminding, setReminding] = useState(false);
  const [remTitle, setRemTitle] = useState("");
  const [remAt, setRemAt] = useState("");
  const [remRepeat, setRemRepeat] = useState("");
  const [remError, setRemError] = useState<string | null>(null);
  const { tasks, reload } = useTasks(version, showDone);

  const todayKey = dayKey(new Date());
  const month = useMemo(() => { const n = new Date(); return new Date(n.getFullYear(), n.getMonth() + monthOffset, 1); }, [monthOffset, todayKey]);
  // Six full weeks, starting on the Sunday on or before the 1st.
  const from = useMemo(() => addDays(month, -month.getDay()), [month]);
  const to = useMemo(() => addDays(from, 42), [from]);

  useEffect(() => {
    api.calStatus().then(setStatus);
  }, [version]);
  useEffect(() => {
    if (!status?.connected) return setEvents([]);
    let stale = false;
    api.calEvents(from, to).then(
      (e) => { if (!stale) { setEvents(e); setError(null); } },
      async (e) => { if (!stale) { setError((e as Error).message); setStatus(await api.calStatus()); } },
    );
    return () => { stale = true; };
  }, [status?.connected, from, to, version]);

  if (!status) return null;
  const changed = () => { reload(); onChanged(); };
  const days = Array.from({ length: 42 }, (_, i) => addDays(from, i));
  const byDay = new Map<string, { events: CalEvent[]; tasks: Task[] }>(days.map((d) => [dayKey(d), { events: [], tasks: [] }]));
  for (const e of events) for (const k of eventDays(e, from, to)) byDay.get(k)?.events.push(e);
  for (const t of tasks) if (!t.done_at) { const k = taskDay(t); if (k) byDay.get(k)?.tasks.push(t); }
  const picked = byDay.get(selectedDay) ?? { events: [], tasks: [] };
  const pickedDate = new Date(selectedDay + "T12:00");
  const go = (n: number) => {
    setMonthOffset(n);
    const now = new Date();
    setSelectedDay(n === 0 ? dayKey(now) : dayKey(new Date(now.getFullYear(), now.getMonth() + n, 1)));
    setOpenEvent(null);
  };
  // Ticking a dated to-do off: shown at once, then saved to Google Calendar.
  const tick = async (e: CalEvent, done: boolean) => {
    setEvents((list) => list.map((x) => (x.id === e.id ? { ...x, done } : x)));
    try {
      await api.calSetDone(e.id, done);
    } catch (err) {
      setError((err as Error).message);
    }
    onChanged();
  };
  const addReminder = async () => {
    setRemError(null);
    try {
      await api.taskAdd({ title: remTitle, remind_at: remAt, ...(remRepeat ? { repeat: remRepeat } : {}) });
      setRemTitle("");
      setRemRepeat("");
      setReminding(false);
      changed();
    } catch (e) {
      setRemError((e as Error).message);
    }
  };
  const addTask = async () => {
    if (!newTask.trim()) return;
    // A task added while another day is picked is due that day.
    await api.taskAdd({ title: newTask, ...(selectedDay !== todayKey ? { due: selectedDay } : {}) });
    setNewTask("");
    changed();
  };

  return (
    <div className="page calendar">
      <div className="cal-main">
        <div className="cal-head">
          <h1>{month.toLocaleDateString(undefined, { month: "long", year: "numeric" })}</h1>
          <div className="spacer" />
          <button className="ghost outlined" aria-label="Previous month" onClick={() => go(monthOffset - 1)}>‹</button>
          <button className="ghost outlined" disabled={monthOffset === 0 && selectedDay === todayKey} onClick={() => go(0)}>Today</button>
          <button className="ghost outlined" aria-label="Next month" onClick={() => go(monthOffset + 1)}>›</button>
        </div>
        {!status.connected && (
          <div className="connect-card">
            <div>
              <div className="connect-title">Google Calendar isn't connected</div>
              <div className="hint">Connect it to see your events here and let Petunia schedule for you. Tasks and reminders work without it.</div>
            </div>
            <button className="primary" onClick={onOpenSettings}>Connect in Settings</button>
          </div>
        )}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="month" role="grid" aria-label="Month">
          {WEEKDAYS.map((w) => <div key={w} className="month-weekday" role="columnheader">{w}</div>)}
          {days.map((d) => {
            const k = dayKey(d);
            const x = byDay.get(k)!;
            const items = [
              ...x.events.map((e) => ({ key: e.id, text: e.title, time: e.allDay || dayKey(new Date(e.start)) !== k ? "" : time(e.start).replace(":00", "").replace(" ", "").toLowerCase(), task: false })),
              ...x.tasks.map((t) => ({ key: "t" + t.id, text: t.title, time: "", task: true })),
            ];
            return (
              <button
                key={k}
                role="gridcell"
                aria-label={d.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}
                aria-selected={k === selectedDay}
                className={"month-day" + (d.getMonth() !== month.getMonth() ? " other" : "") + (k === todayKey ? " today" : "") + (k === selectedDay ? " selected" : "")}
                onClick={() => { setSelectedDay(k); setOpenEvent(null); }}
              >
                <span className="month-num">{d.getDate()}</span>
                {items.slice(0, 3).map((i) => (
                  <span key={i.key} className={"month-chip" + (i.task ? " task" : "")} title={i.task ? "On Life Hub's own list, not on Google Calendar" : undefined}>{i.time && <span className="chip-time">{i.time}</span>}{i.text}</span>
                ))}
                {items.length > 3 && <span className="month-more">+{items.length - 3} more</span>}
              </button>
            );
          })}
        </div>
      </div>

      <aside className="cal-side">
        <section className="cal-panel" aria-label="Selected day">
          <h2>{dayLabel(pickedDate)}</h2>
          {!picked.events.length && !picked.tasks.length && <div className="agenda-empty">Nothing scheduled.</div>}
          {picked.events.map((e) => (
            <div key={e.id} className={"agenda-item event" + (openEvent === e.id ? " open" : "") + (e.reminder ? " todo" : "") + (e.done ? " done" : "")}>
              {e.reminder && <input type="checkbox" className="agenda-check" aria-label={`Done: ${e.title}`} title={e.done ? "Done. Untick to undo." : "Tick when you have done it"} checked={e.done} onChange={(ev) => void tick(e, ev.target.checked)} />}
              <button className="agenda-row" onClick={() => setOpenEvent(openEvent === e.id ? null : e.id)}>
                <span className="agenda-time">{e.allDay ? "All day" : dayKey(new Date(e.start)) === selectedDay ? time(e.start) : "Continues"}</span>
                <span className="agenda-title">{e.title}</span>
                {e.reminder && <span className="agenda-where">{e.done ? "Done" : "To-do"}</span>}
              </button>
              {openEvent === e.id && (
                <div className="agenda-detail">
                  {!e.allDay && !e.reminder && <div>{time(e.start)} – {time(e.end)}</div>}
                  {e.location && <div>{e.location}</div>}
                  {e.description && <div className="agenda-desc">{e.description}</div>}
                  <div className="row wrap">
                    {e.link && <button className="ghost outlined" onClick={() => api.calOpen(e.link!)}>Open in Google Calendar</button>}
                    <button className="ghost outlined" onClick={async () => { try { await api.calDeleteEvent(e.id); } catch (err) { setError((err as Error).message); } setOpenEvent(null); onChanged(); }}>Delete event</button>
                  </div>
                </div>
              )}
            </div>
          ))}
          {picked.tasks.map((t) => (
            <div key={"t" + t.id} className="agenda-item">
              <div className="agenda-row"><span className="agenda-time">{taskTime(t) ?? "Task"}</span><span className="agenda-title">{t.title}</span></div>
            </div>
          ))}
        </section>

        <section className="cal-panel" aria-label="Tasks">
          <h2>{status.connected ? "To-do list" : "Tasks and reminders"}</h2>
          {status.connected && <div className="hint">Anything with a date goes on your Google Calendar. This list is for things without one.</div>}
          <input className="task-add" aria-label="Add a task" placeholder={selectedDay === todayKey ? "Add a to-do, then Enter" : `Add to ${pickedDate.toLocaleDateString(undefined, { month: "short", day: "numeric" })}${status.connected ? " on Google Calendar" : ""}, then Enter`} value={newTask} onChange={(e) => setNewTask(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void addTask()} />
          {reminding ? (
            <div className="reminder-form" role="group" aria-label="New reminder">
              <input autoFocus aria-label="Remind me to" placeholder="Remind me to…" value={remTitle} onChange={(e) => setRemTitle(e.target.value)} />
              <div className="row wrap">
                <input type="datetime-local" aria-label="Reminder time" value={remAt} onChange={(e) => setRemAt(e.target.value)} />
                <select aria-label="Repeats" value={remRepeat} onChange={(e) => setRemRepeat(e.target.value)}>
                  <option value="">Once</option><option value="daily">Every day</option><option value="weekdays">Every weekday</option><option value="weekly">Every week</option><option value="monthly">Every month</option>
                </select>
              </div>
              {remError && <div className="error" role="alert">{remError}</div>}
              <div className="row">
                <button className="primary" disabled={!remTitle.trim() || !remAt} onClick={addReminder}>Set reminder</button>
                <button className="ghost" onClick={() => setReminding(false)}>Cancel</button>
              </div>
            </div>
          ) : <button className="ghost outlined reminder-new" onClick={() => { setRemAt(`${selectedDay}T09:00`); setReminding(true); }}>+ Reminder at a time</button>}
          {tasks.length === 0 && <div className="agenda-empty">No tasks. Add one above, or tell Petunia "remind me to…".</div>}
          {tasks.map((t) => <TaskRow key={t.id} t={t} onChanged={changed} />)}
          <button className="link" onClick={() => setShowDone(!showDone)}>{showDone ? "Hide finished" : "Show finished"}</button>
        </section>
      </aside>
    </div>
  );
}

/** Home page: what is on today. Shows nothing when the day is empty. */
/** Today's events, reminders and due tasks, for the Home screen. */
export function TodayWidget({ version, onOpenCalendar }: { version: number; onOpenCalendar: () => void }) {
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [connected, setConnected] = useState(true);
  const { tasks } = useTasks(version, false);
  useEffect(() => {
    const from = startOfDay(new Date());
    api.calStatus().then((s) => { setConnected(s.connected); return s.connected ? api.calEvents(from, addDays(from, 1)) : []; }).then(setEvents, () => setEvents([]));
  }, [version]);
  const today = dayKey(new Date());
  const due = tasks.filter((t) => { const k = taskDay(t); return k !== null && k <= today; });
  return (
    <div className="w-today">
      {!events.length && !due.length && <div className="w-empty">Nothing on today.{!connected && " Connect Google Calendar in Settings to see your events here."}</div>}
      {events.map((e) => (
        <div key={e.id} className={"agenda-row" + (e.done ? " done" : "")}>
          {e.reminder && <input type="checkbox" className="agenda-check" aria-label={`Done: ${e.title}`} checked={e.done} onChange={async (ev) => { const done = ev.target.checked; setEvents((l) => l.map((x) => (x.id === e.id ? { ...x, done } : x))); await api.calSetDone(e.id, done).catch(() => {}); }} />}
          <span className="agenda-time">{e.allDay ? "All day" : time(e.start)}</span><span className="agenda-title">{e.title}</span>
        </div>
      ))}
      {due.map((t) => <div key={"t" + t.id} className="agenda-row"><span className="agenda-time">{taskDay(t)! < today ? "Overdue" : taskTime(t) ?? "Task"}</span><span className="agenda-title">{t.title}</span></div>)}
      <button className="link w-more" onClick={onOpenCalendar}>Open calendar →</button>
    </div>
  );
}
