import { TodayPanel } from "./Calendar.tsx";
import { useEffect, useState } from "react";
import { api, type Briefing, type Item, type SearchHit, type Suggestion } from "./api.ts";
import { asRow, Cards, Detail } from "./Cards.tsx";
import { fmtDate, fmtTime, friendly } from "./util.ts";
import { Rich } from "./Rich.tsx";

interface Common {
  version: number;
  onChanged: () => void;
  onOpenItem: (id: number) => void;
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? "Still up." : h < 12 ? "Good morning." : h < 18 ? "Good afternoon." : "Good evening.";
}

/** A tab that is planned but not built: says what is coming instead of pretending. */
export function SoonView({ title, lines }: { title: string; lines: string[] }) {
  return (
    <div className="page narrow soon">
      <h1>{title}</h1>
      <div className="pill muted">Not built yet</div>
      {lines.map((l) => <p key={l}>{l}</p>)}
    </div>
  );
}

// ---- Home --------------------------------------------------------------------

export function HomeView({ version, onChanged, onOpenItem, onOpenTidy, onOpenCalendar }: Common & { onOpenTidy: () => void; onOpenCalendar: () => void }) {
  const [b, setB] = useState<Briefing | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [selected, setSelected] = useState<number | null>(null);

  useEffect(() => {
    api.briefing().then(setB);
  }, [version]);
  useEffect(() => {
    // Written by Petunia once a day; the page is complete without it if she can't be reached.
    api.briefingNote().then(setNote, () => setNote(""));
  }, []);

  if (!b) return null;
  const grid = { selectedId: selected, onSelect: setSelected, version, onChanged, onOpenItem };
  return (
    <div className="page">
      <h1 className="hero">{greeting()}</h1>
      <TodayPanel version={version} onOpenCalendar={onOpenCalendar} />
      {b.total === 0 ? (
        <div className="empty">Nothing stored yet. Tell Petunia an idea, a goal, or anything worth remembering, and this page will start each day with what matters.</div>
      ) : (
        <>
          <div className="briefing">
            {note === null ? <span className="thinking">Writing today's note…</span> : <Rich text={note || `You have ${b.total} ${b.total === 1 ? "memory" : "memories"} stored, ${b.addedThisWeek} added this week.`} />}
            <div className="from">From Petunia, today</div>
          </div>
          {b.pendingSuggestions > 0 && (
            <button className="banner" onClick={onOpenTidy}>
              {b.pendingSuggestions} tidy-up {b.pendingSuggestions === 1 ? "suggestion is" : "suggestions are"} waiting for your decision →
            </button>
          )}
          {b.revisit.length > 0 && (
            <>
              <h2>Worth revisiting</h2>
              <Cards rows={b.revisit.map(asRow)} {...grid} />
            </>
          )}
          {b.projects.length > 0 && (
            <>
              <h2>Projects</h2>
              <div className="grid">
                {b.projects.map((p) => (
                  <button key={p.item.id} className="card project-card" onClick={() => onOpenItem(p.item.id)}>
                    <div className="card-title">{p.item.title}</div>
                    <div className="card-body">{p.linked} {p.linked === 1 ? "memory" : "memories"}</div>
                  </button>
                ))}
              </div>
            </>
          )}
          <h2>Recently touched</h2>
          <Cards rows={b.recent.map(asRow)} {...grid} />
        </>
      )}
    </div>
  );
}

// ---- Memory ------------------------------------------------------------------

interface MemoryProps extends Common {
  category: string | null;
  query: string;
  setQuery: (q: string) => void;
  selectedId: number | null;
  setSelectedId: (id: number | null) => void;
}

export function MemoryView({ category, query, setQuery, selectedId, setSelectedId, version, onChanged, onOpenItem }: MemoryProps) {
  const [rows, setRows] = useState<SearchHit[]>([]);
  const [searchNote, setSearchNote] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    const run = async () => {
      if (query.trim()) {
        const res = await api.search(query, category);
        if (stale) return;
        setRows(res.hits);
        setSearchNote(res.semanticError ? "Searching by keywords only right now (meaning-based search is unavailable)." : null);
      } else {
        const items = await api.list(category);
        if (stale) return;
        setRows(items.map(asRow));
        setSearchNote(null);
      }
    };
    const t = setTimeout(run, query.trim() ? 200 : 0);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [query, category, version]);

  return (
    <div className="page">
      <input className="search" placeholder="Search everything you've told Life Hub…" value={query} onChange={(e) => setQuery(e.target.value)} />
      {searchNote && <div className="note">{searchNote}</div>}
      <Cards
        rows={rows} selectedId={selectedId} onSelect={setSelectedId} version={version} onChanged={onChanged} onOpenItem={onOpenItem}
        empty={query.trim() ? "Nothing matches that search." : "Nothing here yet. Tell Petunia an idea, a goal, or anything worth remembering."}
      />
    </div>
  );
}

// ---- Project -----------------------------------------------------------------

export function ProjectView({ id, version, onChanged, onOpenItem, onGone }: Common & { id: number; onGone: () => void }) {
  const [items, setItems] = useState<Item[]>([]);
  const [selected, setSelected] = useState<number | null>(null);

  useEffect(() => {
    api.linked(id).then(setItems);
  }, [id, version]);

  const groups = new Map<string, Item[]>();
  for (const i of items) groups.set(i.category, [...(groups.get(i.category) ?? []), i]);

  return (
    <div className="page">
      <Detail id={id} version={version} onChanged={onChanged} onOpenItem={onOpenItem} onArchived={onGone} hideLinks />
      {items.length === 0 && (
        <div className="empty">Nothing in this project yet. With it open, tell Petunia something that belongs here, or ask her to add an existing memory to it.</div>
      )}
      {[...groups.entries()].map(([cat, list]) => (
        <div key={cat}>
          <h2>{cat}</h2>
          <Cards rows={list.map(asRow)} selectedId={selected} onSelect={setSelected} version={version} onChanged={onChanged} onOpenItem={onOpenItem} />
        </div>
      ))}
    </div>
  );
}

// ---- Tidy-up -----------------------------------------------------------------

export function TidyView({ version, onChanged }: Pick<Common, "version" | "onChanged">) {
  const [data, setData] = useState<{ suggestions: Suggestion[]; lastRun: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    api.tidyList().then(setData);
  }, [version]);

  const act = async (fn: () => Promise<unknown>) => {
    setStatus(null);
    try {
      await fn();
    } catch (e) {
      setStatus({ ok: false, text: friendly((e as Error).message) });
    }
    onChanged();
  };
  const run = async () => {
    setBusy(true);
    setStatus(null);
    try {
      const n = await api.tidyRun();
      setStatus({ ok: true, text: n ? `${n} new ${n === 1 ? "suggestion" : "suggestions"}.` : "Reviewed everything. Nothing new to suggest." });
    } catch (e) {
      const msg = (e as Error).message;
      setStatus({ ok: false, text: msg.includes("NOT_CONFIGURED") ? "Petunia isn't connected yet. Add your API key in Settings." : friendly(msg).replace(" What you typed was still saved to your log.", "") });
    }
    setBusy(false);
    onChanged();
  };

  if (!data) return null;
  const pending = data.suggestions.filter((s) => s.status === "pending");
  const decided = data.suggestions.filter((s) => s.status !== "pending");
  return (
    <div className="page narrow">
      <h1>Tidy-up</h1>
      <p className="hint">
        About once a day, while Life Hub is open, Petunia reviews your memories for duplicates, misfiled items and missing connections.
        Nothing changes until you accept a suggestion, and anything you accept can be undone.
      </p>
      <div className="row">
        <button className="primary" onClick={run} disabled={busy}>{busy ? "Reviewing…" : "Run tidy-up now"}</button>
        <span className="date">{data.lastRun ? `Last review: ${fmtDate(data.lastRun)} ${fmtTime(data.lastRun)}` : "Not reviewed yet"}</span>
      </div>
      {status && <div className={status.ok ? "note ok" : "error"} role="status">{status.text}</div>}

      <h2>Waiting for you</h2>
      {pending.length === 0 && <div className="empty left">No suggestions waiting.</div>}
      {pending.map((s) => (
        <div key={s.id} className="card suggestion">
          <div className="card-title">{s.title}</div>
          {s.detail.map((d, i) => <div key={i} className="card-body full">{d}</div>)}
          {s.reason && <div className="reason">Why: {s.reason}</div>}
          <div className="row">
            <button className="primary" onClick={() => act(() => api.tidyAccept(s.id))}>Accept</button>
            <button className="ghost" onClick={() => act(() => api.tidyDismiss(s.id))}>Dismiss</button>
          </div>
        </div>
      ))}

      {decided.length > 0 && <h2>Accepted</h2>}
      {decided.map((s) => (
        <div key={s.id} className={"card suggestion" + (s.undone ? " dim" : "")}>
          <div className="row top">
            <div className="card-title">{s.title}</div>
            <div className="spacer" />
            {s.undone ? <span className="undone-tag">Undone</span> : <button className="ghost" onClick={() => act(() => api.undo(s.changeId!))}>Undo</button>}
          </div>
        </div>
      ))}
    </div>
  );
}
