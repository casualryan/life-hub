import { useEffect, useRef, useState } from "react";
import { api, type FocusProject, type FocusState } from "./api.ts";

const appName = (path: string | null) => (path ? path.split(/[\\/]/).pop()!.replace(/\.(exe|lnk|url|bat|cmd)$/i, "") : "");
const clock = (ms: number) => {
  const s = Math.max(0, Math.ceil(ms / 1000));
  const [h, m, sec] = [Math.floor(s / 3600), Math.floor((s % 3600) / 60), s % 60];
  return (h ? `${h}:${String(m).padStart(2, "0")}` : String(m)) + ":" + String(sec).padStart(2, "0");
};
const span = (minutes: number) => (minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60 ? `${minutes % 60} min` : ""}`.trim() : `${minutes} min`);

function useFocusState() {
  const [state, setState] = useState<FocusState | null>(null);
  useEffect(() => {
    const load = () => api.focus().then(setState);
    load();
    return window.lifehub.on("focus:changed", load);
  }, []);
  return [state, setState] as const;
}

/** Ticks a few times a second while a session runs. */
function useRemaining(endsAt: number | null) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (!endsAt) return;
    const t = setInterval(() => tick((n) => n + 1), 250);
    return () => clearInterval(t);
  }, [endsAt]);
  return endsAt ? endsAt - Date.now() : 0;
}

const LENGTHS = [15, 25, 45, 60, 90];

export function FocusView() {
  const [state, setState] = useFocusState();
  const [pickedId, setPickedId] = useState<number | null>(null);
  const [minutes, setMinutes] = useState(25);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [appPath, setAppPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const remaining = useRemaining(state?.running?.endsAt ?? null);

  if (!state) return null;
  const picked = state.projects.find((p) => p.id === pickedId) ?? null;
  const run = async (fn: () => Promise<FocusState>) => {
    setError(null);
    try {
      setState(await fn());
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const pick = (p: FocusProject) => {
    setPickedId(p.id);
    setMinutes(p.minutes);
  };
  const add = async () => {
    if (!name.trim()) return;
    await run(() => api.focusSave({ name, appPath, minutes }));
    setAdding(false);
    setName("");
    setAppPath(null);
  };

  if (state.running) {
    return (
      <div className="page narrow focus-running">
        <div className="pill">Focusing</div>
        <h1>{state.running.project}</h1>
        <div className="focus-clock" role="timer" aria-label="Time left">{clock(remaining)}</div>
        <p className="hint">Your other screens are dark until the time is up. A soft chime will play, then they fade back.</p>
        <button className="ghost outlined" onClick={() => run(api.focusStop)}>Stop early</button>
      </div>
    );
  }

  return (
    <div className="page focus">
      <div className="focus-main">
        <h1>Focus</h1>
        <p className="hint">Pick what to work on and for how long. Every screen except your main one goes dark, with a small timer on the second.</p>

        <h2>What are you working on?</h2>
        <div className="focus-projects" role="radiogroup" aria-label="Focus project">
          {state.projects.map((p) => (
            <div key={p.id} className={"focus-project" + (p.id === pickedId ? " selected" : "")}>
              <button role="radio" aria-checked={p.id === pickedId} className="focus-pick" onClick={() => pick(p)}>
                <span className="focus-name">{p.name}</span>
                <span className="focus-sub">{p.appPath ? `Opens ${appName(p.appPath)}` : "No program"}</span>
              </button>
              <button className="ghost task-x" aria-label={`Remove ${p.name}`} title="Remove from this list" onClick={() => { if (pickedId === p.id) setPickedId(null); void run(() => api.focusRemove(p.id)); }}>×</button>
            </div>
          ))}
          {!adding && <button className="focus-project add" onClick={() => setAdding(true)}>+ Add a project</button>}
        </div>
        {adding && (
          <div className="focus-add">
            <div className="form">
              <label>Name
                <input autoFocus value={name} placeholder="e.g. Fox novel" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void add()} />
              </label>
            </div>
            <div className="setting-line">
              <div>
                <div>{appPath ? `Opens ${appName(appPath)}` : "No program to open"}</div>
                <div className="hint">{appPath ?? "Optional: a program (or its shortcut) to open when you start, such as Scrivener."}</div>
              </div>
              <div className="row">
                {appPath && <button className="ghost" onClick={() => setAppPath(null)}>Clear</button>}
                <button className="ghost outlined" onClick={async () => { const p = await api.focusChooseApp(); if (p) setAppPath(p); }}>Choose program</button>
              </div>
            </div>
            <div className="row">
              <button className="primary" disabled={!name.trim()} onClick={add}>Add</button>
              <button className="ghost" onClick={() => setAdding(false)}>Cancel</button>
            </div>
          </div>
        )}

        {picked && (
          <>
            <div className="setting-line focus-app">
              <div>
                <div>{picked.appPath ? `Opens ${appName(picked.appPath)} when you start` : "Opens no program"}</div>
                {picked.appPath && <div className="hint">{picked.appPath}</div>}
              </div>
              <div className="row">
                {picked.appPath && <button className="ghost" onClick={() => run(() => api.focusSave({ id: picked.id, appPath: null }))}>Clear</button>}
                <button className="ghost outlined" onClick={async () => { const p = await api.focusChooseApp(); if (p) await run(() => api.focusSave({ id: picked.id, appPath: p })); }}>{picked.appPath ? "Change program" : "Choose program"}</button>
              </div>
            </div>

            <h2>For how long?</h2>
            <div className="focus-lengths">
              {LENGTHS.map((m) => <button key={m} className={"option" + (minutes === m ? " on" : "")} aria-pressed={minutes === m} onClick={() => setMinutes(m)}>{span(m)}</button>)}
              <label className="focus-custom">
                <input type="number" min={1} max={480} aria-label="Minutes" value={minutes} onChange={(e) => setMinutes(Math.max(1, Math.min(480, Math.round(Number(e.target.value)) || 1)))} /> minutes
              </label>
            </div>
          </>
        )}

        {error && <div className="error" role="alert">{error}</div>}
        <div className="row focus-go">
          <button className="primary big" disabled={!picked} onClick={() => run(async () => { await api.focusSave({ id: picked!.id, minutes }); return api.focusStart(picked!.id, minutes); })}>
            {picked ? `Start ${span(minutes)} on ${picked.name}` : "Pick a project to start"}
          </button>
        </div>
      </div>

      <aside className="cal-panel focus-log" aria-label="Focus history">
        <h2>Last 7 days</h2>
        <div className="focus-total">{state.weekMinutes ? span(state.weekMinutes) : "Nothing yet"}</div>
        {state.recent.map((s) => {
          const ran = Math.max(1, Math.round((Date.parse(s.ended_at!) - Date.parse(s.started_at)) / 60_000));
          return (
            <div key={s.id} className="focus-session">
              <div className="task-title">{s.project}</div>
              <div className="task-meta">
                <span>{new Date(s.started_at).toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</span>
                <span>{s.completed ? `${span(s.planned_minutes)} · completed` : `stopped after ${span(ran)} of ${span(s.planned_minutes)}`}</span>
              </div>
            </div>
          );
        })}
      </aside>
    </div>
  );
}

/** A soft bell: two gentle notes, a few times, fading out. Made in code, so no sound file ships. */
function chime(cycles = 3) {
  const ctx = new AudioContext();
  const strike = (freq: number, at: number, volume: number) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = "sine";
    osc.frequency.value = freq;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(volume, at + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + 1.6);
    osc.connect(gain).connect(ctx.destination);
    osc.start(at);
    osc.stop(at + 1.7);
  };
  for (let i = 0; i < cycles; i++) {
    const t = ctx.currentTime + 0.1 + i * 1.5;
    const volume = 0.16 * (1 - i * 0.2);
    strike(659.25, t, volume); // E5
    strike(523.25, t + 0.35, volume); // C5
  }
  setTimeout(() => void ctx.close(), cycles * 1500 + 2500);
}

/** What the session puts on screen: a dark cover for a spare monitor, or a small floating timer. */
export function FocusWindow({ kind, timer }: { kind: "cover" | "pill"; timer: boolean }) {
  const [state] = useFocusState();
  const [done, setDone] = useState(false);
  const rang = useRef(false);
  const remaining = useRemaining(state?.running?.endsAt ?? null);

  useEffect(() => {
    document.body.classList.add("focus-body");
    document.title = "Focus";
    return window.lifehub.on("focus:done", () => {
      setDone(true);
      if (timer && !rang.current) {
        rang.current = true;
        chime();
      }
    });
  }, [timer]);

  return (
    <div className={`focus-window ${kind}${done ? " done" : ""}`}>
      {timer && (
        <div className="focus-corner">
          <div>
            <div className="focus-corner-time" role="timer">{done ? "Done" : state?.running ? clock(remaining) : ""}</div>
            <div className="focus-corner-name">{state?.running?.project ?? ""}</div>
          </div>
          {!done && <button className="focus-abort" title="End the focus session now" onClick={() => api.focusStop()}>Abort</button>}
        </div>
      )}
    </div>
  );
}
