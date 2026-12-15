import { useEffect, useRef, useState } from "react";
import { api, type Ping } from "./api.ts";

/** A short two-note chime, made here so there is no sound file to ship. */
function chime() {
  try {
    const ctx = new AudioContext();
    [[660, 0], [880, 0.16]].forEach(([freq, at]) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = freq;
      osc.connect(gain);
      gain.connect(ctx.destination);
      const t = ctx.currentTime + at;
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(0.18, t + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.5);
      osc.start(t);
      osc.stop(t + 0.55);
    });
    setTimeout(() => void ctx.close(), 1200);
  } catch {
    // no sound device: the pop-up is enough
  }
}

const when = (iso: string) => {
  const d = new Date(iso);
  const sameDay = d.toDateString() === new Date().toDateString();
  return d.toLocaleString(undefined, sameDay ? { hour: "numeric", minute: "2-digit" } : { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

function PingCard({ p, onList, onOpenGoals }: { p: Ping; onList: (l: Ping[]) => void; onOpenGoals: () => void }) {
  const [snoozing, setSnoozing] = useState(false);
  return (
    <div className={"ping " + p.kind} role="group" aria-label={p.title}>
      <div className="ping-kind">{p.kind === "goal" ? "Goal" : p.kind === "event" && p.body.startsWith("Starts at") ? "Coming up" : "Reminder"}{p.kind !== "goal" && <span> · {when(p.fire_at)}</span>}</div>
      <div className="ping-title">{p.title}</div>
      {p.body && <div className="ping-body">{p.body}</div>}
      {snoozing ? (
        <div className="row ping-actions">
          <button className="ghost outlined" onClick={async () => onList(await api.pingSnooze(p.id, "10min"))}>10 minutes</button>
          <button className="ghost outlined" onClick={async () => onList(await api.pingSnooze(p.id, "1hour"))}>1 hour</button>
          <button className="ghost outlined" onClick={async () => onList(await api.pingSnooze(p.id, "tomorrow"))}>Tomorrow</button>
        </div>
      ) : (
        <div className="row ping-actions">
          <button className="primary" onClick={async () => onList(await api.pingDone(p.id))}>{p.kind === "goal" ? "OK" : "Done"}</button>
          <button className="ghost outlined" onClick={() => setSnoozing(true)}>Snooze</button>
          {p.kind === "goal" && <button className="ghost" onClick={async () => { onOpenGoals(); onList(await api.pingDone(p.id)); }}>Open goals</button>}
        </div>
      )}
    </div>
  );
}

/** The pop-ups in the corner: reminders, events about to start and goal nudges, until you deal with them. */
export function Pings({ onOpenGoals }: { onOpenGoals: () => void }) {
  const [list, setList] = useState<Ping[]>([]);
  const [all, setAll] = useState(false);
  const ctxReady = useRef(false);
  useEffect(() => {
    const load = () => api.pings().then(setList);
    void load();
    return window.lifehub.on("pings:changed", (info?: { ring?: boolean }) => {
      void load();
      if (info?.ring) chime();
    });
  }, []);
  void ctxReady;
  if (!list.length) return null;
  const missed = list.filter((p) => p.missed);
  const live = list.filter((p) => !p.missed);
  const room = all ? 50 : 3;
  const shownLive = live.slice(-room);
  const shownMissed = missed.slice(0, Math.max(0, room - shownLive.length));
  const hidden = list.length - shownLive.length - shownMissed.length;
  return (
    <aside className="pings" aria-label="Reminders">
      {hidden > 0 && <button className="ghost outlined pings-more" onClick={() => setAll(true)}>Show {hidden} more</button>}
      {shownMissed.length > 0 && <div className="pings-away">While you were away</div>}
      {shownMissed.map((p) => <PingCard key={p.id} p={p} onList={setList} onOpenGoals={onOpenGoals} />)}
      {shownLive.map((p) => <PingCard key={p.id} p={p} onList={setList} onOpenGoals={onOpenGoals} />)}
    </aside>
  );
}
