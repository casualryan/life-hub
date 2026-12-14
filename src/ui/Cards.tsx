import { useEffect, useState } from "react";
import { api, PROJECT, type Entry, type Item, type LinkedItem, type SearchHit } from "./api.ts";
import { fmtDate, fmtTime } from "./util.ts";
import { Rich } from "./Rich.tsx";

export const asRow = (i: Item): SearchHit => ({ kind: "item", id: i.id, created_at: i.created_at, title: i.title, content: i.content, category: i.category, tags: i.tags, notes: i.notes, score: 0 });

interface GridProps {
  rows: SearchHit[];
  selectedId: number | null;
  onSelect: (id: number | null) => void;
  version: number;
  onChanged: () => void;
  onOpenItem: (id: number) => void;
  empty?: string;
}

/** A grid of memory cards; the selected one expands in place. */
export function Cards({ rows, selectedId, onSelect, version, onChanged, onOpenItem, empty }: GridProps) {
  return (
    <div className="grid">
      {rows.length === 0 && empty && <div className="empty">{empty}</div>}
      {rows.map((r) =>
        r.kind === "item" ? (
          selectedId === r.id ? (
            <Detail key={"i" + r.id} id={r.id} version={version} onClose={() => onSelect(null)} onChanged={onChanged} onOpenItem={onOpenItem} />
          ) : (
            <button key={"i" + r.id} className="card" onClick={() => (r.category === PROJECT ? onOpenItem(r.id) : onSelect(r.id))}>
              <div className="card-head"><span className="pill">{r.category}</span><span className="date">{fmtDate(r.created_at)}</span></div>
              <div className="card-title">{r.title}</div>
              <Rich className="card-body" text={r.content} />
              {r.notes.length > 0 && <div className="more">+ {r.notes.length} added later</div>}
              {r.tags.length > 0 && <div className="tags">{r.tags.map((t) => <span key={t}>#{t}</span>)}</div>}
            </button>
          )
        ) : (
          <div key={"e" + r.id} className="card log">
            <div className="card-head"><span className="pill muted">your words</span><span className="date">{fmtDate(r.created_at)} · {fmtTime(r.created_at)}</span></div>
            <div className="card-body full">“{r.content}”</div>
          </div>
        ),
      )}
    </div>
  );
}

interface DetailProps {
  id: number;
  version: number;
  /** Omitted when the detail is the page itself (a project) and cannot be collapsed. */
  onClose?: () => void;
  onChanged: () => void;
  onOpenItem: (id: number) => void;
  /** Called after the memory is archived, when there is no onClose. */
  onArchived?: () => void;
  /** Connections are shown elsewhere on the page (a project lists its contents as cards). */
  hideLinks?: boolean;
}

export function Detail({ id, version, onClose, onChanged, onOpenItem, onArchived, hideLinks }: DetailProps) {
  const [data, setData] = useState<{ item: Item; original: Entry | null; links: LinkedItem[] } | null>(null);
  const [editing, setEditing] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);
  const [draft, setDraft] = useState({ title: "", content: "", category: "", tags: "" });

  useEffect(() => {
    api.get(id).then((d) => {
      setData(d);
      if (d) setDraft({ title: d.item.title, content: d.item.content, category: d.item.category, tags: d.item.tags.join(", ") });
    });
  }, [id, version]);

  if (!data) return <div className="card open" />;
  const { item, original, links } = data;

  const save = async () => {
    await api.update(id, { title: draft.title, content: draft.content, category: draft.category, tags: draft.tags.split(",").map((t) => t.trim()).filter(Boolean) });
    setEditing(false);
    onChanged();
  };
  const archive = async () => {
    await api.archive(id);
    (onClose ?? onArchived)?.();
    onChanged();
  };
  const removeLink = async (other: number) => {
    await api.removeLink(id, other);
    onChanged();
  };

  return (
    <div className="card open">
      {editing ? (
        <div className="form">
          <label>Title<input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
          <label>Category<input value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })} /></label>
          <label>{item.category === PROJECT ? "Description" : "Content"}<textarea rows={6} value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} /></label>
          <label>Tags (comma separated)<input value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} /></label>
          <div className="row">
            <button className="primary" onClick={save} disabled={!draft.title.trim() || (!draft.content.trim() && item.category !== PROJECT)}>Save changes</button>
            <button className="ghost" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <>
          <div className="card-head"><span className="pill">{item.category}</span><span className="date">{fmtDate(item.created_at)}</span></div>
          <div className={"card-title" + (onClose ? "" : " big")}>{item.title}</div>
          {item.content && <Rich className="card-body full" text={item.content} />}
          {item.tags.length > 0 && <div className="tags">{item.tags.map((t) => <span key={t}>#{t}</span>)}</div>}
          {item.notes.length > 0 && (
            <div className="notes">
              <div className="section-label">Added later</div>
              {item.notes.map((n) => (
                <div key={n.id} className="note-row"><span className="date">{fmtDate(n.created_at)}</span><Rich text={n.text} /></div>
              ))}
            </div>
          )}
          {!hideLinks && links.length > 0 && (
            <div className="notes">
              <div className="section-label">Connected to</div>
              <div className="chips">
                {links.map((l) => (
                  <span key={l.id} className="chip">
                    <button className="chip-main" onClick={() => onOpenItem(l.id)} title={l.label || undefined}>
                      <span className="chip-cat">{l.category}</span>{l.title}
                    </button>
                    <button className="chip-x" aria-label={`Disconnect ${l.title}`} title="Disconnect" onClick={() => removeLink(l.id)}>✕</button>
                  </span>
                ))}
              </div>
            </div>
          )}
          {original && (
            <>
              <button className="disclosure" aria-expanded={showOriginal} onClick={() => setShowOriginal(!showOriginal)}>
                <svg className="chevron" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M6 3.5 10.5 8 6 12.5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" /></svg>
                {showOriginal ? "Hide original message" : "Show original message"}
              </button>
              {showOriginal && (
                <div className="original">
                  <div className="section-label">Your original words · {fmtDate(original.created_at)} {fmtTime(original.created_at)}</div>
                  “{original.text}”
                </div>
              )}
            </>
          )}
          <div className="row">
            <button className="ghost" onClick={() => setEditing(true)}>Edit</button>
            <button className="ghost" onClick={archive} title="Hides this. Your original words stay in the log.">Archive</button>
            <div className="spacer" />
            {onClose && <button className="ghost" onClick={onClose}>Close</button>}
          </div>
        </>
      )}
    </div>
  );
}
