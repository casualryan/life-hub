import { useEffect, useRef, useState } from "react";
import { api, type StaffId, type StaffReport, type StaffState } from "./api.ts";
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
  const [open, setOpen] = useState<StaffId | null>("advisor");
  useEffect(() => {
    if (editorFile) setOpen("editor");
  }, [editorFile]);
  const [saved, setSaved] = useState<number | null>(null);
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
  }, [reportId]);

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
      if (id === "editor") {
        setAsk("");
        setEditorFile(null);
      }
    } catch (e) {
      setError({ who: id, text: (e as Error).message });
    }
  };
  const remove = async (id: number) => {
    setState(await api.staffRemoveReport(id));
    setReportId(null);
  };
  const researcher = state.members.find((m) => m.id === "researcher")!;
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
          </article>
        ) : (
          <section aria-label="Reports">
            <div className="section-title">Reports</div>
            {!state.reports.length && <div className="note">No reports yet. Ask the Advisor for a review of your week, hand the Editor something you wrote, or give the Researcher a question.</div>}
            {state.reports.map((r) => (
              <button key={r.id} className={"staff-row" + (r.read ? "" : " unread")} onClick={() => setReportId(r.id)}>
                <span className="staff-badge small" aria-hidden="true">{r.staff === "advisor" ? "A" : r.staff === "researcher" ? "R" : "E"}</span>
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
      {open && report === null && <div className="note">This report was deleted.</div>}
    </div>
  );
}
