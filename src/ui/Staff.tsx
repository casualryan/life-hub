import { useEffect, useRef, useState } from "react";
import { api, type StaffId, type Proposal, type StaffReport, type StaffState } from "./api.ts";
import { Rich } from "./Rich.tsx";

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const hourLabel = (h: number) => `${h % 12 || 12}:00 ${h < 12 ? "AM" : "PM"}`;
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const fileName = (path: string) => path.split(/[\\/]/).filter(Boolean).pop() ?? path;

export function useStaffState() {
  const [state, setState] = useState<StaffState | null>(null);
  useEffect(() => {
    const load = () => api.staff().then(setState);
    load();
    return window.lifehub.on("staff:changed", load);
  }, []);
  return [state, setState] as const;
}

interface Props {
  /** A file handed over from the Files tab for the Editor. */
  editorFile: string | null;
  setEditorFile: (path: string | null) => void;
  /** A report to open (from a notification or from Petunia's reply). */
  openReport: number | null;
  onOpened: () => void;
}

export function StaffView({ editorFile, setEditorFile, openReport, onOpened }: Props) {
  const [state, setState] = useStaffState();
  const [reportId, setReportId] = useState<number | null>(null);
  const [report, setReport] = useState<StaffReport | null>(null);
  const [ask, setAsk] = useState("");
  const [topic, setTopic] = useState("");
  const [goal, setGoal] = useState("");
  const [open, setOpen] = useState<StaffId | null>("advisor");
  useEffect(() => {
    if (editorFile) setOpen("editor");
  }, [editorFile]);
  const [saved, setSaved] = useState<number | null>(null);
  const [planOpen, setPlanOpen] = useState<{ sessionId: number; request: string; questions: string[] } | null>(null);
  const [answer, setAnswer] = useState("");
  const [change, setChange] = useState("");
  const [version, setVersion] = useState(0);
  const working = state?.working.join(",") ?? "";
  useEffect(() => {
    void api.staffPlanOpen().then(setPlanOpen);
  }, [working]);
  const [error, setError] = useState<{ who: StaffId; text: string } | null>(null);

  useEffect(() => {
    if (openReport) {
      setReportId(openReport);
      onOpened();
    }
  }, [openReport, onOpened]);
  useEffect(() => {
    setReport(null);
    if (!reportId) return;
    let stale = false;
    api.staffReport(reportId).then((r) => { if (!stale) setReport(r); });
    return () => { stale = true; };
  }, [reportId, version]);

  const reportRef = useRef<HTMLElement>(null);
  useEffect(() => {
    if (report) reportRef.current?.scrollIntoView({ block: "nearest" });
  }, [report]);

  if (!state) return null;
  const busy = (id: StaffId) => state.working.includes(id);
  const run = async (id: StaffId, req = {}) => {
    setError(null);
    try {
      setReportId(await api.staffRun(id, req));
      if (id === "researcher") setTopic("");
      if (id === "planner") setGoal("");
      if (id === "editor") {
        setAsk("");
        setEditorFile(null);
      }
    } catch (e) {
      setError({ who: id, text: (e as Error).message });
    }
  };
  /** One step with the Planner: it comes back with questions, or with the plan. */
  const plan = async (input: { request?: string; sessionId?: number; reportId?: number; answer?: string }) => {
    setError(null);
    try {
      const turn = await api.staffPlan(input);
      setGoal("");
      setAnswer("");
      setChange("");
      setPlanOpen(await api.staffPlanOpen());
      if (turn.reportId) {
        setReportId(turn.reportId);
        setVersion((v) => v + 1);
      }
    } catch (e) {
      setError({ who: "planner", text: (e as Error).message });
    }
  };
  const remove = async (id: number) => {
    setState(await api.staffRemoveReport(id));
    setReportId(null);
  };
  const researcher = state.members.find((m) => m.id === "researcher")!;
  const plannerMember = state.members.find((m) => m.id === "planner")!;
  const save = async (id: number) => {
    try {
      await api.staffSaveReport(id);
      setSaved(id);
    } catch (e) {
      setError({ who: "researcher", text: (e as Error).message });
    }
  };
  /** One line per member: click to open its controls; the "?" holds the explanation. */
  const head = (m: { id: StaffId; name: string; role: string; description: string }, letter: string, extra: string) => (
    <div className="staff-head">
      <button className="staff-toggle" aria-expanded={open === m.id} onClick={() => setOpen(open === m.id ? null : m.id)}>
        <span className="staff-badge" aria-hidden="true">{letter}</span>
        <span className="staff-who"><span className="staff-name">{m.name}</span><span className="staff-role">{busy(m.id) ? "Working…" : m.role}</span></span>
      </button>
      <Help text={`${m.description} ${extra}`} />
    </div>
  );
  const advisor = state.members.find((m) => m.id === "advisor")!;
  const editor = state.members.find((m) => m.id === "editor")!;
  const s = state.schedule;

  return (
    <div className={"page staff" + (report ? " reading" : "")}>
      <div className="staff-side">
        <div className="staff-title">
          <h1>Staff</h1>
          <Help text={'Specialists who work for Petunia. They read and report; they never change your memories or files. Each report uses a little of your API credit. You can also just ask Petunia: "have the editor look at chapter 3", "how was my week?" or "research how lighthouses work".'} />
        </div>

        <section className={"staff-card" + (open === "advisor" ? " open" : "")} aria-label="Advisor">
          {head(advisor, "A", "The weekly review is written at the time you set if Life Hub is running, or the next time it opens. You can ask for one at any time.")}
          {open === "advisor" && (
            <>
              <div className="staff-schedule">
                <label className="switch"><input type="checkbox" checked={s.enabled} onChange={async (e) => setState(await api.staffSetSchedule({ enabled: e.target.checked }))} /> Every week on</label>
                <select aria-label="Day of the weekly review" value={s.day} disabled={!s.enabled} onChange={async (e) => setState(await api.staffSetSchedule({ day: Number(e.target.value) }))}>
                  {DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
                </select>
                <span>at</span>
                <select aria-label="Time of the weekly review" value={s.hour} disabled={!s.enabled} onChange={async (e) => setState(await api.staffSetSchedule({ hour: Number(e.target.value) }))}>
                  {Array.from({ length: 24 }, (_, h) => <option key={h} value={h}>{hourLabel(h)}</option>)}
                </select>
              </div>
              <div className="date">{state.nextReview ? `Next review: ${when(state.nextReview)}` : "Weekly review is off"}</div>
              <button className="primary" disabled={busy("advisor")} onClick={() => run("advisor")}>{busy("advisor") ? "Writing your review…" : "Review my week now"}</button>
            </>
          )}
          {error?.who === "advisor" && <div className="error" role="alert">{error.text}</div>}
        </section>

        <section className={"staff-card" + (open === "editor" ? " open" : "")} aria-label="Editor">
          {head(editor, "E", "Choose a file (a document, a chapter or a Scrivener project), or just describe the piece and the Editor will find it.")}
          {open === "editor" && (
            <>
              <div className="staff-file">
                <button className="ghost outlined" onClick={async () => { const p = await api.staffChooseFile(); if (p) setEditorFile(p); }}>{editorFile ? "Choose another" : "Choose a file"}</button>
                {editorFile && <span className="staff-picked" title={editorFile}>{fileName(editorFile)} <button className="link" aria-label="Clear the chosen file" onClick={() => setEditorFile(null)}>✕</button></span>}
              </div>
              <textarea aria-label="What should the Editor look at?" rows={2} placeholder={editorFile ? "Anything in particular? (optional)" : "What should the Editor read? e.g. Chapter 3 of Rock Hero: does the fight make sense?"} value={ask} onChange={(e) => setAsk(e.target.value)} />
              <button className="primary" disabled={busy("editor") || (!editorFile && !ask.trim())} onClick={() => run("editor", { request: ask.trim(), ...(editorFile ? { path: editorFile } : {}) })}>{busy("editor") ? "Reading…" : "Ask the Editor"}</button>
            </>
          )}
          {error?.who === "editor" && <div className="error" role="alert">{error.text}</div>}
        </section>

        <section className={"staff-card" + (open === "planner" ? " open" : "")} aria-label="Planner">
          {head(plannerMember, "P", "The Planner looks at your calendar and tasks, asks a few questions, then writes the plan. Nothing is added to your tasks or calendar by the Planner: its suggestions appear under the plan with tick boxes, and you add the ones you want.")}
          {open === "planner" && planOpen && (
            <div className="plan-questions" aria-label="The Planner's questions">
              <div className="staff-asked">Planning: {planOpen.request}</div>
              <ol>{planOpen.questions.map((q, i) => <li key={i}>{q}</li>)}</ol>
              <textarea aria-label="Your answers" rows={3} placeholder="Answer in your own words, in any order" value={answer} onChange={(e) => setAnswer(e.target.value)} />
              <div className="row">
                <button className="primary" disabled={busy("planner") || !answer.trim()} onClick={() => plan({ sessionId: planOpen.sessionId, answer: answer.trim() })}>{busy("planner") ? "Planning…" : "Answer"}</button>
                <button className="ghost outlined" disabled={busy("planner")} onClick={() => plan({ sessionId: planOpen.sessionId, answer: "Just make the plan with sensible assumptions, and tell me what you assumed." })}>Just make the plan</button>
                <div className="spacer" />
                <button className="ghost" disabled={busy("planner")} onClick={async () => { await api.staffPlanClose(planOpen.sessionId); setPlanOpen(null); }}>Start over</button>
              </div>
            </div>
          )}
          {open === "planner" && !planOpen && (
            <>
              <textarea aria-label="What should the Planner plan?" rows={2} placeholder="e.g. Plan my week around writing, or Get the Fox novel draft done by March" value={goal} onChange={(e) => setGoal(e.target.value)} />
              <button className="primary" disabled={busy("planner") || !goal.trim()} onClick={() => plan({ request: goal.trim() })}>{busy("planner") ? "Planning…" : "Ask the Planner"}</button>
            </>
          )}
          {error?.who === "planner" && <div className="error" role="alert">{error.text}</div>}
        </section>

        <section className={"staff-card" + (open === "researcher" ? " open" : "")} aria-label="Researcher">
          {head(researcher, "R", 'Your question is sent to the model service, which runs the web searches. Reports are kept here and are not added to your memories unless you press "Save to memory".')}
          {open === "researcher" && (
            <>
              <textarea aria-label="What should the Researcher look into?" rows={2} placeholder="e.g. How did medieval quarries move stone?" value={topic} onChange={(e) => setTopic(e.target.value)} />
              <button className="primary" disabled={busy("researcher") || !topic.trim()} onClick={() => run("researcher", { request: topic.trim() })}>{busy("researcher") ? "Searching the web…" : "Ask the Researcher"}</button>
            </>
          )}
          {error?.who === "researcher" && <div className="error" role="alert">{error.text}</div>}
        </section>
      </div>

      <div className="staff-reports">
        {report ? (
          <article className="staff-report" aria-label="Report" ref={reportRef}>
            <div className="row">
              <button className="ghost outlined" onClick={() => setReportId(null)}>← All reports</button>
              <div className="spacer" />
              {saved === report.id ? <span className="note" role="status">Saved to memory</span> : <button className="ghost outlined" onClick={() => save(report.id)}>Save to memory</button>}
              <button className="ghost danger" onClick={() => remove(report.id)}>Delete report</button>
            </div>
            <h2>{report.title}</h2>
            <div className="date">{state.members.find((m) => m.id === report.staff)?.name} · {when(report.created_at)}{report.scheduled ? " · scheduled" : ""}</div>
            {report.request && <div className="staff-asked">You asked: {report.request}</div>}
            <Rich text={report.content} />
            <Proposals key={version} reportId={report.id} />
            {report.staff === "planner" && (
              <div className="plan-change">
                <textarea aria-label="Ask the Planner for changes" rows={2} placeholder="Want something different? e.g. Move the sessions to mornings, or Leave Friday free" value={change} onChange={(e) => setChange(e.target.value)} />
                <button className="ghost outlined" disabled={busy("planner") || !change.trim()} onClick={() => plan({ reportId: report.id, answer: change.trim() })}>{busy("planner") ? "Planning…" : "Change the plan"}</button>
              </div>
            )}
          </article>
        ) : (
          <section aria-label="Reports">
            <div className="section-title">Reports</div>
            {!state.reports.length && <div className="note">No reports yet. Ask the Advisor for a review of your week, hand the Editor something you wrote, or give the Researcher a question.</div>}
            {state.reports.map((r) => (
              <button key={r.id} className={"staff-row" + (r.read ? "" : " unread")} onClick={() => setReportId(r.id)}>
                <span className="staff-badge small" aria-hidden="true">{r.staff === "advisor" ? "A" : r.staff === "researcher" ? "R" : r.staff === "planner" ? "P" : "E"}</span>
                <span className="staff-row-title">{r.title}{!r.read && <span className="dot" aria-label="Not read yet" />}</span>
                <span className="date">{when(r.created_at)}</span>
              </button>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}

const proposalWhen = (when: string | null) => {
  if (!when) return "no date";
  const dayOnly = /^\d{4}-\d{2}-\d{2}$/.test(when);
  const d = new Date(dayOnly ? when + "T00:00" : when);
  return d.toLocaleString(undefined, dayOnly ? { weekday: "short", month: "short", day: "numeric" } : { weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
};

/** The Planner's suggestions under its report: tick the ones you want and add them. Nothing is added otherwise. */
export function Proposals({ reportId }: { reportId: number }) {
  const [list, setList] = useState<Proposal[]>([]);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<string[]>([]);
  useEffect(() => {
    let stale = false;
    void api.staffProposals(reportId).then((l) => {
      if (stale) return;
      setList(l);
      setPicked(new Set(l.filter((p) => p.status === "pending").map((p) => p.id)));
    });
    return () => { stale = true; };
  }, [reportId]);
  if (!list.length) return null;
  const pending = list.filter((p) => p.status === "pending");
  const chosen = pending.filter((p) => picked.has(p.id));
  const add = async () => {
    setBusy(true);
    try {
      const res = await api.staffAcceptProposals(chosen.map((p) => p.id));
      setList(res.proposals);
      setProblems(res.problems);
    } catch (e) {
      setProblems([(e as Error).message]);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="proposals" aria-label="Suggested by the Planner">
      <div className="proposals-title">Suggested ({pending.length ? "tick what you want, then add" : "all added"})</div>
      {list.map((p) => (
        <label key={p.id} className={"proposal" + (p.status === "added" ? " added" : "")}>
          <input type="checkbox" disabled={p.status === "added" || busy} checked={p.status === "added" || picked.has(p.id)} onChange={(e) => { const next = new Set(picked); if (e.target.checked) next.add(p.id); else next.delete(p.id); setPicked(next); }} />
          <span className="proposal-kind">{p.kind === "event" ? "Calendar" : "To-do"}</span>
          <span className="proposal-title">{p.title}</span>
          <span className="date">{p.status === "added" ? "Added" : proposalWhen(p.when)}</span>
        </label>
      ))}
      {problems.map((t) => <div key={t} className="error" role="alert">{t}</div>)}
      {pending.length > 0 && <button className="primary" disabled={busy || !chosen.length} onClick={add}>{busy ? "Adding…" : !chosen.length ? "Tick something to add" : `Add ${chosen.length} to my ${chosen.every((p) => p.kind === "event") ? "calendar" : chosen.every((p) => p.kind === "task") ? "tasks" : "tasks and calendar"}`}</button>}
    </section>
  );
}

/** A small "?" that shows its explanation when hovered or focused. */
export function Help({ text }: { text: string }) {
  return (
    <span className="help" tabIndex={0} role="note" aria-label={text}>
      ?<span className="help-tip" aria-hidden="true">{text}</span>
    </span>
  );
}

/** A staff report shown under Petunia's reply: collapsed to its title until opened. */
export function ReportCard({ id, title }: { id: number; title: string }) {
  const [open, setOpen] = useState(true);
  const [report, setReport] = useState<StaffReport | null | undefined>(undefined);
  useEffect(() => {
    if (open && report === undefined) void api.staffReport(id).then(setReport);
  }, [open, id, report]);
  return (
    <div className="report-card">
      <button className="report-head" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="staff-badge small" aria-hidden="true">{title[0]}</span>
        <span className="report-title">{title}</span>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
      </button>
      {open && report && <Rich text={report.content} />}
      {open && report && <Proposals reportId={id} />}
      {open && report === null && <div className="note">This report was deleted.</div>}
    </div>
  );
}
