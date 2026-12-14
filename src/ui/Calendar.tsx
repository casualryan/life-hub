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
          {t.remind_at && !t.done_at && <span>{t.notified ? "Reminded " : "Reminder "}{new Date(t.remind_at).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</span>}
        </div>
      </div>
      <button className="ghost task-x" aria-label={`Remove: ${t.title}`} title="Remove" onClick={async () => { await api.taskRemove(t.id); onChanged(); }}>×</button>
    </div>
  );
}

function ConnectGoogle({ status, onStatus }: { status: CalStatus; onStatus: (s: CalStatus) => void }) {
  const [open, setOpen] = useState(false);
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

  if (!open) {
    return (
      <div className="connect-card">
        <div>
          <div className="connect-title">Connect Google Calendar</div>
          <div className="hint">See your events here and let Petunia schedule for you. Tasks and reminders already work without it.</div>
        </div>
        <button className="primary" onClick={() => setOpen(true)}>Set up</button>
      </div>
    );
  }
  return (
    <div className="connect-card open">
      <div className="connect-title">Connect Google Calendar</div>
      <p className="hint">Google requires each personal app to have its own free "client ID". This takes about ten minutes, once. In your browser, signed in to Google:</p>
      <ol className="steps">
        <li>Go to <b>console.cloud.google.com</b> and create a project (any name, e.g. "Life Hub").</li>
        <li>Search for <b>Google Calendar API</b> and press <b>Enable</b>.</li>
        <li>Open <b>Google Auth Platform</b> (or "OAuth consent screen") and press Get started: app name "Life Hub", your email, audience <b>External</b>.</li>
        <li>Under <b>Branding</b>, set the home page to <b>https://github.com/casualryan/life-hub</b> and the privacy policy to <b>https://github.com/casualryan/life-hub/blob/main/PRIVACY.md</b>, and add <b>github.com</b> as an authorized domain.</li>
        <li>Under <b>Audience</b>, press <b>Publish app</b> so it says "In production". Otherwise Google signs you out every 7 days. If it won't publish, add your own email under Test users instead and reconnect weekly.</li>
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
        <button className="ghost" disabled={busy} onClick={() => setOpen(false)}>Not now</button>
      </div>
      <p className="hint">Both values are stored encrypted on this computer and only ever sent to Google.</p>
    </div>
  );
}

export function CalendarView({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [status, setStatus] = useState<CalStatus | null>(null);
  const [offset, setOffset] = useState(0); // weeks from today
  const [events, setEvents] = useState<CalEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const [newTask, setNewTask] = useState("");
  const { tasks, reload } = useTasks(version, showDone);

  const from = useMemo(() => addDays(startOfDay(new Date()), offset * 7), [offset, version]);
  const to = useMemo(() => addDays(from, 14), [from]);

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
  const days = Array.from({ length: 14 }, (_, i) => addDays(from, i));
  const byDay = new Map<string, { events: CalEvent[]; tasks: Task[] }>(days.map((d) => [dayKey(d), { events: [], tasks: [] }]));
  for (const e of events) for (const k of eventDays(e, from, to)) byDay.get(k)?.events.push(e);
  for (const t of tasks) if (!t.done_at) { const k = taskDay(t); if (k) byDay.get(k)?.tasks.push(t); }
  const busyDays = days.filter((d) => { const x = byDay.get(dayKey(d))!; return x.events.length || x.tasks.length || dayKey(d) === dayKey(new Date()); });
  const addTask = async () => {
    if (!newTask.trim()) return;
    await api.taskAdd({ title: newTask });
    setNewTask("");
    changed();
  };

  return (
    <div className="page calendar">
      <div className="cal-main">
        <div className="cal-head">
          <h1>Calendar</h1>
          <div className="spacer" />
          <button className="ghost outlined" aria-label="Earlier" onClick={() => setOffset(offset - 1)}>‹</button>
          <button className="ghost outlined" disabled={offset === 0} onClick={() => setOffset(0)}>Today</button>
          <button className="ghost outlined" aria-label="Later" onClick={() => setOffset(offset + 1)}>›</button>
        </div>
        <div className="cal-range">
          {from.toLocaleDateString(undefined, { month: "long", day: "numeric" })} – {addDays(to, -1).toLocaleDateString(undefined, { month: "long", day: "numeric", year: "numeric" })}
          {status.connected && <> · Google Calendar connected <button className="link" onClick={async () => setStatus(await api.calDisconnect())}>Disconnect</button></>}
        </div>
        {!status.connected && <ConnectGoogle status={status} onStatus={(s) => { setStatus(s); onChanged(); }} />}
        {error && <div className="error" role="alert">{error}</div>}
        <div className="agenda" aria-label="Agenda">
          {busyDays.map((d) => {
            const x = byDay.get(dayKey(d))!;
            return (
              <section key={dayKey(d)} className={"agenda-day" + (dayKey(d) === dayKey(new Date()) ? " today" : "")}>
                <h2>{dayLabel(d)}</h2>
                {!x.events.length && !x.tasks.length && <div className="agenda-empty">Nothing scheduled.</div>}
                {x.events.map((e) => (
                  <div key={e.id} className={"agenda-item event" + (selected === e.id ? " open" : "")}>
                    <button className="agenda-row" onClick={() => setSelected(selected === e.id ? null : e.id)}>
                      <span className="agenda-time">{e.allDay ? "All day" : dayKey(new Date(e.start)) === dayKey(d) ? time(e.start) : "Continues"}</span>
                      <span className="agenda-title">{e.title}</span>
                      {e.location && <span className="agenda-where">{e.location}</span>}
                    </button>
                    {selected === e.id && (
                      <div className="agenda-detail">
                        {!e.allDay && <div>{time(e.start)} – {time(e.end)}</div>}
                        {e.description && <div className="agenda-desc">{e.description}</div>}
                        <div className="row">
                          {e.link && <button className="ghost outlined" onClick={() => api.calOpen(e.link!)}>Open in Google Calendar</button>}
                          <button className="ghost outlined" onClick={async () => { try { await api.calDeleteEvent(e.id); } catch (err) { setError((err as Error).message); } setSelected(null); onChanged(); }}>Delete event</button>
                        </div>
                      </div>
                    )}
                  </div>
                ))}
                {x.tasks.map((t) => (
                  <div key={"t" + t.id} className="agenda-item">
                    <div className="agenda-row">
                      <span className="agenda-time">{taskTime(t) ?? "Task"}</span>
                      <span className="agenda-title">{t.title}</span>
                    </div>
                  </div>
                ))}
              </section>
            );
          })}
        </div>
      </div>
      <aside className="cal-tasks" aria-label="Tasks">
        <h2>Tasks and reminders</h2>
        <input className="task-add" aria-label="Add a task" placeholder="Add a task, then Enter" value={newTask} onChange={(e) => setNewTask(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void addTask()} />
        {tasks.length === 0 && <div className="agenda-empty">No tasks. Add one above, or tell Petunia "remind me to…".</div>}
        {tasks.map((t) => <TaskRow key={t.id} t={t} onChanged={changed} />)}
        <button className="link" onClick={() => setShowDone(!showDone)}>{showDone ? "Hide finished" : "Show finished"}</button>
      </aside>
    </div>
  );
}

/** Home page: what is on today. Shows nothing when the day is empty. */
export function TodayPanel({ version, onOpenCalendar }: { version: number; onOpenCalendar: () => void }) {
  const [events, setEvents] = useState<CalEvent[]>([]);
  const { tasks } = useTasks(version, false);
  useEffect(() => {
    const from = startOfDay(new Date());
    api.calStatus().then((s) => (s.connected ? api.calEvents(from, addDays(from, 1)) : [])).then(setEvents, () => setEvents([]));
  }, [version]);
  const today = dayKey(new Date());
  const due = tasks.filter((t) => { const k = taskDay(t); return k !== null && k <= today; });
  if (!events.length && !due.length) return null;
  return (
    <section className="today-panel" aria-label="Today">
      <h2>Today</h2>
      <button className="today-card" onClick={onOpenCalendar}>
        {events.map((e) => <div key={e.id} className="agenda-row"><span className="agenda-time">{e.allDay ? "All day" : time(e.start)}</span><span className="agenda-title">{e.title}</span></div>)}
        {due.map((t) => <div key={"t" + t.id} className="agenda-row"><span className="agenda-time">{taskDay(t)! < today ? "Overdue" : taskTime(t) ?? "Task"}</span><span className="agenda-title">{t.title}</span></div>)}
      </button>
    </section>
  );
}
