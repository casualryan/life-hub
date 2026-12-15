import { useCallback, useEffect, useState } from "react";
import { api, type GoalInput, type GoalView } from "./api.ts";
import { Help } from "./Staff.tsx";

const STATE_TEXT: Record<GoalView["progress"]["state"], string> = { met: "Met", on_pace: "On pace", behind: "Behind", overdue: "Deadline passed", done: "Finished" };

export function useGoals(version: number, includeDone = false) {
  const [goals, setGoals] = useState<GoalView[] | null>(null);
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((t) => t + 1), []);
  useEffect(() => {
    let stale = false;
    void api.goals(includeDone).then((g) => { if (!stale) setGoals(g); });
    return () => { stale = true; };
  }, [version, includeDone, tick]);
  useEffect(() => window.lifehub.on("focus:changed", reload), [reload]);
  return { goals, reload };
}

function Bar({ g }: { g: GoalView }) {
  return (
    <div className={"goal-bar " + g.progress.state} role="progressbar" aria-label={`Progress: ${g.title}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(g.progress.fraction * 100)}>
      <div style={{ width: `${Math.round(g.progress.fraction * 100)}%` }} />
    </div>
  );
}

function GoalCard({ g, onChanged }: { g: GoalView; onChanged: () => void }) {
  const [step, setStep] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); onChanged(); } catch (e) { setError((e as Error).message); }
  };
  const done = !!g.done_at;
  return (
    <section className={"goal-card" + (done ? " done" : "")} aria-label={g.title}>
      <div className="row">
        <h3>{g.title}</h3>
        <span className={"goal-state " + g.progress.state}>{STATE_TEXT[g.progress.state]}</span>
        <div className="spacer" />
        {g.measure === "count" && !done && <button className="ghost outlined" aria-label={`Log one: ${g.title}`} onClick={() => run(() => api.goalLog(g.id, 1))}>+1</button>}
        {g.measure === "count" && !done && g.progress.value > 0 && <button className="ghost" aria-label={`Take one back: ${g.title}`} title="Take one back" onClick={() => run(() => api.goalLog(g.id, -1))}>−1</button>}
        {g.kind === "deadline" && <button className="ghost outlined" onClick={() => run(() => api.goalUpdate(g.id, { done: !done }))}>{done ? "Reopen" : "Mark finished"}</button>}
        {confirm ? (
          <>
            <button className="ghost danger" onClick={() => run(() => api.goalRemove(g.id))}>Yes, remove</button>
            <button className="ghost" onClick={() => setConfirm(false)}>Keep</button>
          </>
        ) : <button className="ghost" aria-label={`Remove goal: ${g.title}`} title="Remove this goal" onClick={() => setConfirm(true)}>×</button>}
      </div>
      <Bar g={g} />
      <div className="goal-text">{g.progress.text}{g.progress.left && !done ? ` · ${g.progress.left}` : ""}</div>
      <div className="goal-meta">
        {g.kind === "habit" ? `Every ${g.period}` : `By ${new Date(g.deadline + "T12:00").toLocaleDateString(undefined, { weekday: "short", month: "long", day: "numeric", year: "numeric" })}`}
        {g.measure === "focus" && ` · counted from ${g.project ? `focus sessions on ${g.project}` : "all focus sessions"}`}
        {g.measure === "words" && ` · counted from ${g.path ? g.path.split(/[\\/]/).pop()!.replace(/\.scriv$/i, "") : "the writing you track on Home"}`}
        {g.checkin !== "none" && ` · ${g.checkin} check-in`}
      </div>
      {g.notes && <div className="goal-notes">{g.notes}</div>}
      {g.measure === "steps" && (
        <div className="goal-steps">
          {g.steps.map((s) => (
            <label key={s.id} className={"check" + (s.done ? " done" : "")}>
              <input type="checkbox" checked={s.done} onChange={(e) => run(() => api.goalStep({ stepId: s.id, done: e.target.checked }))} />
              <span>{s.title}</span>
              <button className="ghost task-x" aria-label={`Remove step: ${s.title}`} onClick={(e) => { e.preventDefault(); void run(() => api.goalStep({ stepId: s.id, remove: true })); }}>×</button>
            </label>
          ))}
          {!done && <input aria-label={`Add a step to ${g.title}`} placeholder="Add a step, then Enter" value={step} onChange={(e) => setStep(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && step.trim()) { void run(() => api.goalStep({ goalId: g.id, title: step.trim() })); setStep(""); } }} />}
        </div>
      )}
      {error && <div className="error" role="alert">{error}</div>}
    </section>
  );
}

function NewGoal({ onAdded, onCancel }: { onAdded: () => void; onCancel: () => void }) {
  const [kind, setKind] = useState<"habit" | "deadline">("habit");
  const [measure, setMeasure] = useState<"focus" | "words" | "count" | "steps">("focus");
  const [title, setTitle] = useState("");
  const [target, setTarget] = useState("");
  const [period, setPeriod] = useState<"day" | "week">("week");
  const [deadline, setDeadline] = useState("");
  const [project, setProject] = useState("");
  const [path, setPath] = useState("");
  const [checkin, setCheckin] = useState<"none" | "daily" | "weekly">("none");
  const [options, setOptions] = useState<{ projects: string[]; pieces: string[] }>({ projects: [], pieces: [] });
  const [error, setError] = useState<string | null>(null);
  useEffect(() => void api.goalOptions().then(setOptions), []);
  useEffect(() => { if (kind === "habit" && measure === "steps") setMeasure("count"); }, [kind, measure]);
  const unit = measure === "focus" ? "hours" : measure === "words" ? (kind === "deadline" ? "words in total" : "words") : "times";
  const save = async () => {
    setError(null);
    const input: GoalInput = { title, kind, measure, checkin, ...(measure !== "steps" ? { target: Number(target) } : {}), ...(kind === "habit" ? { period } : { deadline }), ...(measure === "focus" && project ? { project } : {}), ...(measure === "words" && path ? { path } : {}) };
    try { await api.goalAdd(input); onAdded(); } catch (e) { setError((e as Error).message); }
  };
  return (
    <section className="goal-card goal-new" aria-label="New goal">
      <h3>New goal</h3>
      <div className="form">
        <label>What is the goal?
          <input autoFocus value={title} placeholder={kind === "habit" ? "e.g. Write 5 hours a week" : "e.g. Finish the Fox novel draft"} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <div className="row wrap goal-kind" role="radiogroup" aria-label="Kind of goal">
          <label className="check"><input type="radio" name="goal-kind" checked={kind === "habit"} onChange={() => setKind("habit")} />Something to keep up (every day or week)</label>
          <label className="check"><input type="radio" name="goal-kind" checked={kind === "deadline"} onChange={() => setKind("deadline")} />Something to reach by a date</label>
        </div>
        <label>How is it counted?
          <select value={measure} onChange={(e) => setMeasure(e.target.value as typeof measure)}>
            <option value="focus">Focus time (counted from your focus sessions)</option>
            <option value="words">Words written (counted from the writing you track on Home)</option>
            <option value="count">Times I do it (I press +1, or tell Petunia)</option>
            {kind === "deadline" && <option value="steps">Steps I tick off</option>}
          </select>
        </label>
        <div className="row wrap goal-numbers">
          {measure !== "steps" && <label>How much ({unit})<input type="number" min="0" step="any" aria-label="Target" value={target} onChange={(e) => setTarget(e.target.value)} /></label>}
          {kind === "habit" ? (
            <label>Every<select aria-label="Period" value={period} onChange={(e) => setPeriod(e.target.value as "day" | "week")}><option value="week">week</option><option value="day">day</option></select></label>
          ) : (
            <label>By<input type="date" aria-label="Deadline" value={deadline} onChange={(e) => setDeadline(e.target.value)} /></label>
          )}
          {measure === "focus" && options.projects.length > 0 && <label>Count<select aria-label="Focus project" value={project} onChange={(e) => setProject(e.target.value)}><option value="">all focus time</option>{options.projects.map((p) => <option key={p} value={p}>only {p}</option>)}</select></label>}
          {measure === "words" && options.pieces.length > 0 && <label>Count<select aria-label="Piece of writing" value={path} onChange={(e) => setPath(e.target.value)}><option value="">everything I track</option>{options.pieces.map((p) => <option key={p} value={p}>only {p.split(/[\\/]/).pop()!.replace(/\.scriv$/i, "")}</option>)}</select></label>}
          <label>Extra check-in<select aria-label="Check-in" value={checkin} onChange={(e) => setCheckin(e.target.value as typeof checkin)}><option value="none">none</option><option value="daily">every day</option><option value="weekly">every Monday</option></select></label>
        </div>
        {measure === "words" && !options.pieces.length && <div className="hint">You are not tracking any writing yet. Add a piece to the Writing progress widget on Home, or this goal has nothing to count.</div>}
        {measure === "steps" && <div className="hint">You add the steps after saving.</div>}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <div className="row">
        <button className="primary" disabled={!title.trim()} onClick={save}>Save goal</button>
        <button className="ghost" onClick={onCancel}>Cancel</button>
      </div>
    </section>
  );
}

export function GoalsView({ version, onChanged }: { version: number; onChanged: () => void }) {
  const [showDone, setShowDone] = useState(false);
  const { goals, reload } = useGoals(version, showDone);
  const [adding, setAdding] = useState(false);
  if (!goals) return null;
  const changed = () => { reload(); onChanged(); };
  return (
    <div className="goals">
      <div className="staff-title">
        <h1>Goals</h1>
        <Help text="A goal is something to keep up (5 hours of writing a week) or to reach by a date (finish the draft by March). Life Hub counts focus time and words by itself, pings you when you fall behind pace, at check-ins and when a goal is met. At most one nudge per goal per day, never during the quiet hours in Settings. You can also just tell Petunia your goal." />
        <div className="spacer" />
        {!adding && <button className="primary" onClick={() => setAdding(true)}>New goal</button>}
      </div>
      {adding && <NewGoal onAdded={() => { setAdding(false); changed(); }} onCancel={() => setAdding(false)} />}
      {!goals.length && !adding && <div className="note">No goals yet. Press "New goal", or tell Petunia something like "I want to write 5 hours a week".</div>}
      {goals.map((g) => <GoalCard key={g.id} g={g} onChanged={changed} />)}
      <button className="link" onClick={() => setShowDone(!showDone)}>{showDone ? "Hide finished goals" : "Show finished goals"}</button>
    </div>
  );
}

/** Goals on the Home screen: a bar each. */
export function GoalsWidget({ version, onOpenGoals }: { version: number; onOpenGoals: () => void }) {
  const { goals } = useGoals(version);
  if (!goals) return null;
  if (!goals.length) return <div className="note">No goals yet. <button className="link" onClick={onOpenGoals}>Set one</button></div>;
  return (
    <div className="w-goals">
      {goals.map((g) => (
        <button key={g.id} className="w-goal" onClick={onOpenGoals}>
          <div className="row"><span className="w-goal-title">{g.title}</span><div className="spacer" /><span className={"goal-state " + g.progress.state}>{STATE_TEXT[g.progress.state]}</span></div>
          <Bar g={g} />
          <div className="goal-text">{g.progress.text}</div>
        </button>
      ))}
    </div>
  );
}
