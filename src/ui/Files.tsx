import { useEffect, useState } from "react";
import { api, type FileEntry, type Place, type Preview } from "./api.ts";

const fmtSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 ** 2 ? `${(n / 1024).toFixed(0)} KB` : n < 1024 ** 3 ? `${(n / 1024 ** 2).toFixed(1)} MB` : `${(n / 1024 ** 3).toFixed(1)} GB`);
const fmtWhen = (iso: string) => {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }) }) + ", " + d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
};

function Icon({ dir }: { dir: boolean }) {
  return dir ? (
    <svg className="ficon dir" aria-hidden="true" viewBox="0 0 20 20" width="18" height="18"><path d="M2.5 5.5a1.5 1.5 0 0 1 1.5-1.5h3.6l1.7 1.9H16a1.5 1.5 0 0 1 1.5 1.5v7.1A1.5 1.5 0 0 1 16 16H4a1.5 1.5 0 0 1-1.5-1.5z" fill="currentColor" /></svg>
  ) : (
    <svg className="ficon" aria-hidden="true" viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><path d="M5.5 2.5h6l3.5 3.5v10.5a1 1 0 0 1-1 1h-8.5a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1z" /><path d="M11.5 2.5v3.5h3.5" /></svg>
  );
}

interface Props {
  /** Tells the app (and so Petunia) what is being looked at. */
  onContext: (folder: string | null, selectedFile: string | null) => void;
  /** Bumped when files may have changed (a plan was approved or undone). */
  version: number;
  /** Hand a file to the Editor on the Staff tab. */
  onAskEditor: (path: string) => void;
}

export function FilesView({ onContext, version, onAskEditor }: Props) {
  const [places, setPlaces] = useState<Place[]>([]);
  const [folder, setFolder] = useState<string | null>(null);
  const [listing, setListing] = useState<Awaited<ReturnType<typeof api.listFolder>> | null>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<{ results: FileEntry[]; complete: boolean } | null>(null);
  const [selected, setSelected] = useState<FileEntry | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [zoomed, setZoomed] = useState(false);
  useEffect(() => {
    if (!zoomed) return;
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setZoomed(false); };
    window.addEventListener("keydown", esc);
    return () => window.removeEventListener("keydown", esc);
  }, [zoomed]);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.places().then((p) => {
      setPlaces(p);
      setFolder((f) => f ?? p.find((x) => x.name === "Documents")?.path ?? p[0]?.path ?? null);
    });
  }, []);

  useEffect(() => {
    if (!folder) return;
    let stale = false;
    setError(null);
    api.listFolder(folder).then(
      (l) => { if (!stale) setListing(l); },
      (e) => { if (!stale) { setListing(null); setError(`This folder can't be opened: ${(e as Error).message}`); } },
    );
    return () => { stale = true; };
  }, [folder, version]);

  useEffect(() => {
    if (!folder || !query.trim()) {
      setFound(null);
      return;
    }
    let stale = false;
    const t = setTimeout(() => api.searchFiles(folder, query).then((r) => { if (!stale) setFound(r); }), 250);
    return () => { stale = true; clearTimeout(t); };
  }, [folder, query]);

  useEffect(() => {
    setPreview(null);
    setZoomed(false);
    if (!selected || (selected.isDir && !/\.scriv$/i.test(selected.name))) return;
    let stale = false;
    api.previewFile(selected.path).then((p) => { if (!stale) setPreview(p); });
    return () => { stale = true; };
  }, [selected]);

  useEffect(() => {
    onContext(folder, selected?.path ?? null);
  }, [folder, selected, onContext]);

  const go = (path: string) => {
    setQuery("");
    setSelected(null);
    setFolder(path);
  };
  const open = async (e: FileEntry) => {
    if (e.isDir) return go(e.path);
    try {
      await api.openFile(e.path);
    } catch (err) {
      setError(`Couldn't open ${e.name}: ${(err as Error).message}`);
    }
  };
  const togglePin = async () => {
    if (!listing) return;
    setPlaces(await api.pinFolder(listing.path, !listing.pinned));
    setListing({ ...listing, pinned: !listing.pinned });
  };

  const rows = found ? found.results : listing?.entries ?? [];
  const group = (kind: Place["kind"], label: string) => {
    const list = places.filter((p) => p.kind === kind);
    if (!list.length) return null;
    return (
      <>
        <div className={"section-label" + (kind === "place" ? "" : " gap")}>{label}</div>
        {list.map((p) => (
          <button key={p.path} className={"cat plain" + (folder === p.path ? " active" : "")} onClick={() => go(p.path)} title={p.path}><span>{p.name}</span></button>
        ))}
      </>
    );
  };

  return (
    <div className="files">
      <nav className="sidebar" aria-label="Places">
        {group("place", "Places")}
        {group("pinned", "Pinned")}
        {group("drive", "Drives")}
      </nav>

      <div className="files-main">
        <div className="pathbar">
          <button className="ghost icon" aria-label="Up one folder" title="Up one folder" disabled={!listing?.parent} onClick={() => listing?.parent && go(listing.parent)}>
            <svg aria-hidden="true" viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M8 13V3.5M3.5 8 8 3.5 12.5 8" /></svg>
          </button>
          <div className="crumbs" aria-label="Current folder">
            {listing?.crumbs.map((c, i) => (
              <span key={c.path}>
                {i > 0 && <span className="sep" aria-hidden="true">›</span>}
                <button className="crumb" onClick={() => go(c.path)}>{c.name}</button>
              </span>
            ))}
          </div>
          {listing && <button className="ghost" onClick={togglePin}>{listing.pinned ? "Unpin" : "Pin folder"}</button>}
        </div>
        <input className="search" placeholder="Search this folder and everything inside it…" aria-label="Search files" value={query} onChange={(e) => setQuery(e.target.value)} />
        {error && <div className="error" role="alert">{error}</div>}
        {found && <div className="note">{found.results.length} found{found.complete ? "" : " so far (search stopped early; narrow it down or search inside a smaller folder)"}.</div>}

        <div className="files-split">
          <div className="filelist" role="listbox" aria-label="Files">
            {rows.length === 0 && !error && <div className="empty">{found ? "No file or folder name matches." : listing ? "This folder is empty." : ""}</div>}
            {rows.map((e) => (
              <button
                key={e.path} role="option" aria-selected={selected?.path === e.path}
                className={"frow" + (selected?.path === e.path ? " selected" : "")}
                onClick={() => setSelected(e)} onDoubleClick={() => open(e)}
                onKeyDown={(k) => { if (k.key === "Enter") void open(e); }}
              >
                <Icon dir={e.isDir} />
                <span className="fname">{e.name}{found && <span className="fwhere">{e.path.slice(0, e.path.length - e.name.length - 1)}</span>}</span>
                <span className="fmeta">{fmtWhen(e.modified)}</span>
                <span className="fmeta size">{e.isDir ? "" : fmtSize(e.size)}</span>
              </button>
            ))}
          </div>

          {selected && (
            <aside className="preview" aria-label="Preview">
              <div className="card-title">{selected.name}</div>
              <div className="date">{selected.isDir ? (/\.scriv$/i.test(selected.name) ? "Scrivener project" : "Folder") : `${fmtSize(selected.size)} · `}{selected.isDir ? "" : `changed ${fmtWhen(selected.modified)}`}</div>
              <div className="row wrap">
                <button className="primary" onClick={() => open(selected)}>{selected.isDir ? "Open folder" : "Open"}</button>
                <button className="ghost outlined" onClick={() => api.revealFile(selected.path)}>Show in Windows Explorer</button>
                {preview?.kind === "text" && /\.(docx|rtf|txt|md|pdf|scriv|fountain)$/i.test(selected.name) && <button className="ghost outlined" title="Get feedback on this from the Editor" onClick={() => onAskEditor(selected.path)}>Ask the Editor</button>}
              </div>
              {preview?.kind === "image" && (
                <div className="preview-img-wrap">
                  <img className="preview-img" src={preview.dataUrl} alt={`Preview of ${selected.name}`} onDoubleClick={() => setZoomed(true)} />
                  <button className="preview-zoom" aria-label="Enlarge picture" title="Enlarge" onClick={() => setZoomed(true)}>
                    <svg aria-hidden="true" viewBox="0 0 16 16" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9.5 2.5h4v4M13.5 2.5 9 7M6.5 13.5h-4v-4M2.5 13.5 7 9" /></svg>
                  </button>
                </div>
              )}
              {preview?.kind === "text" && <pre className="preview-text">{preview.text}{preview.truncated ? "\n\n… (the rest is not shown)" : ""}</pre>}
              {preview?.kind === "none" && preview.reason && <div className="note">{preview.reason}</div>}
            </aside>
          )}
        </div>
      </div>
      {zoomed && preview?.kind === "image" && selected && (
        <div className="lightbox" role="dialog" aria-label={`${selected.name}, enlarged`} onClick={() => setZoomed(false)}>
          <img
            src={preview.dataUrl} alt={selected.name}
            onClick={(e) => {
              // The picture is fitted inside this box; a click on the picture itself keeps it open, a click beside it closes.
              const img = e.currentTarget, box = img.getBoundingClientRect();
              const scale = Math.min(box.width / (img.naturalWidth || 1), box.height / (img.naturalHeight || 1));
              const w = img.naturalWidth * scale, h = img.naturalHeight * scale;
              const x = e.clientX - box.left - (box.width - w) / 2, y = e.clientY - box.top - (box.height - h) / 2;
              if (x >= 0 && x <= w && y >= 0 && y <= h) e.stopPropagation();
            }}
          />
          <button className="lightbox-close" aria-label="Close enlarged picture" autoFocus onClick={() => setZoomed(false)}>✕</button>
        </div>
      )}
    </div>
  );
}
