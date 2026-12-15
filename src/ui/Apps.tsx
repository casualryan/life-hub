import { useEffect, useMemo, useRef, useState } from "react";
import { api, type ProgramInfo, type ProgramsState } from "./api.ts";

/** A launcher for the programs installed on this PC: search, pinned favourites, recently opened, and everything A to Z. */
export function AppsView() {
  const [state, setState] = useState<ProgramsState | null>(null);
  const [query, setQuery] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [started, setStarted] = useState<string | null>(null);
  const search = useRef<HTMLInputElement>(null);

  useEffect(() => {
    api.programsList().then(setState, (e) => setError((e as Error).message));
    search.current?.focus();
  }, []);
  useEffect(() => {
    if (!started) return;
    const t = setTimeout(() => setStarted(null), 2500);
    return () => clearTimeout(t);
  }, [started]);

  const byId = useMemo(() => new Map((state?.programs ?? []).map((p) => [p.id, p])), [state]);
  const shown = useMemo(() => {
    const all = state?.programs ?? [];
    const q = query.trim().toLowerCase();
    if (!q) return all;
    const rank = (n: string) => (n.startsWith(q) ? 0 : n.split(/[\s\-_.]+/).some((w) => w.startsWith(q)) ? 1 : n.includes(q) ? 2 : 9);
    return all.map((p) => [rank(p.name.toLowerCase()), p] as const).filter(([r]) => r < 9).sort((a, b) => a[0] - b[0] || a[1].name.localeCompare(b[1].name)).map(([, p]) => p);
  }, [state, query]);

  if (!state) return <div className="page apps">{error ? <div className="error" role="alert">{error}</div> : <div className="note">Looking for your programs…</div>}</div>;

  const open = async (p: ProgramInfo) => {
    setError(null);
    try {
      setState(await api.programsOpen(p.id));
      setStarted(p.name);
    } catch (e) {
      setError((e as Error).message);
    }
  };
  const pin = async (p: ProgramInfo, on: boolean) => setState(await api.programsPin(p.id, on));
  const tile = (p: ProgramInfo) => {
    const pinned = state.pinned.includes(p.id);
    return (
      <div key={p.id} className="app-tile">
        <button className="app-open" onClick={() => open(p)} title={`Open ${p.name}`} aria-label={`Open ${p.name}`}>
          {p.icon ? <img src={p.icon} alt="" width={32} height={32} /> : <span className="app-letter" aria-hidden="true">{p.name[0]?.toUpperCase()}</span>}
          <span className="app-name">{p.name}</span>
        </button>
        <button className={"app-pin" + (pinned ? " on" : "")} aria-label={pinned ? `Unpin ${p.name}` : `Pin ${p.name}`} title={pinned ? "Unpin" : "Pin to the top"} onClick={() => pin(p, !pinned)}>{pinned ? "★" : "☆"}</button>
      </div>
    );
  };
  const group = (label: string, ids: string[]) => {
    const list = ids.map((id) => byId.get(id)).filter((p): p is ProgramInfo => !!p);
    if (!list.length) return null;
    return (
      <section aria-label={label}>
        <div className="section-title">{label}</div>
        <div className="app-grid">{list.map(tile)}</div>
      </section>
    );
  };

  return (
    <div className="page apps">
      <div className="row">
        <h1>Apps</h1>
        <div className="spacer" />
        {started && <span className="note" role="status">Starting {started}…</span>}
        <button className="ghost outlined" title="Look again for newly installed programs" onClick={async () => setState(await api.programsList(true))}>Refresh</button>
      </div>
      <input
        ref={search} className="search" placeholder="Type a program's name, then press Enter to open the first match…" aria-label="Search programs" value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => { if (e.key === "Enter" && query.trim() && shown[0]) void open(shown[0]); if (e.key === "Escape") setQuery(""); }}
      />
      {error && <div className="error" role="alert">{error}</div>}
      {!state.programs.length && <div className="note">No programs were found. This list is read from the Windows Start menu.</div>}
      {!query.trim() && group("Pinned", state.pinned)}
      {!query.trim() && group("Recently opened", state.recent.filter((id) => !state.pinned.includes(id)))}
      {state.programs.length > 0 && (
        <section aria-label={query.trim() ? "Matches" : "All programs"}>
          <div className="section-title">{query.trim() ? `${shown.length} found` : "All programs"}</div>
          {shown.length ? <div className="app-grid">{shown.map(tile)}</div> : <div className="note">Nothing installed matches "{query.trim()}".</div>}
        </section>
      )}
    </div>
  );
}
