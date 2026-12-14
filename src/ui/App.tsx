import { useCallback, useEffect, useRef, useState } from "react";
import { api, type ChatMessage, type Entry, type Item, type SearchHit, type Settings } from "./api.ts";

const fmtDate = (iso: string) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
const fmtTime = (iso: string) => new Date(iso).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

function friendly(error: string): string {
  if (error.includes("NOT_CONFIGURED")) return "Petunia isn't connected yet. Open Settings and add your API key and model. What you typed was still saved to your log.";
  if (error.includes("fetch failed")) return "Couldn't reach the model service. Check your internet connection. What you typed was still saved to your log.";
  return error;
}

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [categories, setCategories] = useState<{ category: string; count: number }[]>([]);
  const [category, setCategory] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [rows, setRows] = useState<SearchHit[]>([]);
  const [searchNote, setSearchNote] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [version, setVersion] = useState(0); // bumped whenever stored data changes
  const refresh = useCallback(() => setVersion((v) => v + 1), []);

  useEffect(() => {
    api.getSettings().then((s) => {
      setSettings(s);
      if (!s.hasApiKey || !s.model) setShowSettings(true);
    });
  }, []);

  useEffect(() => {
    api.categories().then(setCategories);
  }, [version]);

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
        setRows(items.map((i) => ({ kind: "item", id: i.id, created_at: i.created_at, title: i.title, content: i.content, category: i.category, tags: i.tags, notes: i.notes, score: 0 })));
        setSearchNote(null);
      }
    };
    const t = setTimeout(run, query.trim() ? 200 : 0);
    return () => {
      stale = true;
      clearTimeout(t);
    };
  }, [query, category, version]);

  const total = categories.reduce((n, c) => n + c.count, 0);

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">Life Hub</div>
        <Clock />
        <div className="spacer" />
        <button className="ghost" onClick={() => setShowSettings(true)}>Settings</button>
        <button className="ghost icon" title="Minimize" aria-label="Minimize" onClick={() => api.win("minimize")}>–</button>
        <button className="ghost icon" title="Toggle full screen (F11)" aria-label="Toggle full screen" onClick={() => api.win("toggleFullscreen")}>▢</button>
        <button className="ghost icon" title="Close Life Hub" aria-label="Close" onClick={() => api.win("close")}>✕</button>
      </header>

      <nav className="sidebar">
        <div className="section-label">Memory</div>
        <button className={"cat" + (category === null ? " active" : "")} onClick={() => setCategory(null)}>
          <span>Everything</span><span className="count">{total}</span>
        </button>
        {categories.map((c) => (
          <button key={c.category} className={"cat" + (category === c.category ? " active" : "")} onClick={() => setCategory(c.category)}>
            <span>{c.category}</span><span className="count">{c.count}</span>
          </button>
        ))}
      </nav>

      <main className="main">
        <input className="search" placeholder="Search everything you've told Life Hub…" value={query} onChange={(e) => setQuery(e.target.value)} />
        {searchNote && <div className="note">{searchNote}</div>}
        <div className="list">
          {rows.length === 0 && (
            <div className="empty">
              {query.trim() ? "Nothing matches that search." : "Nothing here yet. Tell Petunia an idea, a goal, or anything worth remembering."}
            </div>
          )}
          {rows.map((r) =>
            r.kind === "item" ? (
              selectedId === r.id ? (
                <Detail key={"i" + r.id} id={r.id} version={version} onClose={() => setSelectedId(null)} onChanged={refresh} />
              ) : (
                <button key={"i" + r.id} className="card" onClick={() => setSelectedId(r.id)}>
                  <div className="card-head"><span className="pill">{r.category}</span><span className="date">{fmtDate(r.created_at)}</span></div>
                  <div className="card-title">{r.title}</div>
                  <div className="card-body">{r.content}</div>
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
      </main>

      <Chat
        ui={{ view: "memory", selectedItemId: selectedId, searchQuery: query, categoryFilter: category }}
        onDataChanged={refresh}
        onOpenItem={(id) => { setQuery(""); setCategory(null); setSelectedId(id); }}
        onOpenSettings={() => setShowSettings(true)}
      />

      {showSettings && settings && (
        <SettingsDialog settings={settings} onClose={() => setShowSettings(false)} onSaved={(s) => { setSettings(s); refresh(); }} />
      )}
    </div>
  );
}

function Clock() {
  const [now, setNow] = useState(new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 15000);
    return () => clearInterval(t);
  }, []);
  return (
    <div className="clock">
      {now.toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })} · {now.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}
    </div>
  );
}

function Detail({ id, version, onClose, onChanged }: { id: number; version: number; onClose: () => void; onChanged: () => void }) {
  const [data, setData] = useState<{ item: Item; original: Entry | null } | null>(null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ title: "", content: "", category: "", tags: "" });

  useEffect(() => {
    api.get(id).then((d) => {
      setData(d);
      if (d) setDraft({ title: d.item.title, content: d.item.content, category: d.item.category, tags: d.item.tags.join(", ") });
    });
  }, [id, version]);

  if (!data) return <div className="card open" />;
  const { item, original } = data;

  const save = async () => {
    const updated = await api.update(id, { title: draft.title, content: draft.content, category: draft.category, tags: draft.tags.split(",").map((t) => t.trim()).filter(Boolean) });
    setData({ item: updated, original });
    setEditing(false);
    onChanged();
  };
  const archive = async () => {
    await api.archive(id);
    onClose();
    onChanged();
  };

  return (
    <div className="card open">
      {editing ? (
        <div className="form">
          <label>Title<input value={draft.title} onChange={(e) => setDraft({ ...draft, title: e.target.value })} /></label>
          <label>Category<input value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })} /></label>
          <label>Content<textarea rows={6} value={draft.content} onChange={(e) => setDraft({ ...draft, content: e.target.value })} /></label>
          <label>Tags (comma separated)<input value={draft.tags} onChange={(e) => setDraft({ ...draft, tags: e.target.value })} /></label>
          <div className="row">
            <button className="primary" onClick={save} disabled={!draft.title.trim() || !draft.content.trim()}>Save changes</button>
            <button className="ghost" onClick={() => setEditing(false)}>Cancel</button>
          </div>
        </div>
      ) : (
        <>
          <div className="card-head"><span className="pill">{item.category}</span><span className="date">{fmtDate(item.created_at)}</span></div>
          <div className="card-title">{item.title}</div>
          <div className="card-body full">{item.content}</div>
          {item.tags.length > 0 && <div className="tags">{item.tags.map((t) => <span key={t}>#{t}</span>)}</div>}
          {item.notes.length > 0 && (
            <div className="notes">
              <div className="section-label">Added later</div>
              {item.notes.map((n) => (
                <div key={n.id} className="note-row"><span className="date">{fmtDate(n.created_at)}</span><span>{n.text}</span></div>
              ))}
            </div>
          )}
          {original && (
            <div className="original">
              <div className="section-label">Your original words · {fmtDate(original.created_at)} {fmtTime(original.created_at)}</div>
              “{original.text}”
            </div>
          )}
          <div className="row">
            <button className="ghost" onClick={() => setEditing(true)}>Edit</button>
            <button className="ghost" onClick={archive} title="Hides this memory. Your original words stay in the log.">Archive</button>
            <div className="spacer" />
            <button className="ghost" onClick={onClose}>Close</button>
          </div>
        </>
      )}
    </div>
  );
}

function Chat(props: { ui: { view: string; selectedItemId: number | null; searchQuery: string; categoryFilter: string | null }; onDataChanged: () => void; onOpenItem: (id: number) => void; onOpenSettings: () => void }) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  useEffect(() => {
    api.history().then(setMessages);
  }, []);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages, pending, error]);

  const send = async () => {
    const t = text.trim();
    if (!t || pending) return;
    setText("");
    setError(null);
    setPending(t);
    try {
      const res = await api.send(t, props.ui);
      setMessages((m) => [...m, res.user, res.assistant]);
    } catch (e) {
      // The words were logged before the model was contacted; reload to show them.
      setMessages(await api.history());
      setError(friendly((e as Error).message));
    } finally {
      setPending(null);
      props.onDataChanged();
    }
  };

  return (
    <aside className="chat">
      <div className="section-label pad">Petunia</div>
      <div className="messages">
        {messages.length === 0 && !pending && (
          <div className="empty">
            I'm Petunia. Tell me things to remember, or ask about something you told me before.
            <br /><br />Try: “I have a story idea about…” or “What was my idea about…?”
          </div>
        )}
        {messages.map((m) => (
          <div key={m.id} className={"msg " + m.role}>
            <div className="bubble">{m.content}</div>
            {m.actions.map((a, i) =>
              a.itemId ? (
                <button key={i} className="action link" onClick={() => props.onOpenItem(a.itemId!)}>{a.summary}</button>
              ) : (
                <div key={i} className="action">{a.summary}</div>
              ),
            )}
          </div>
        ))}
        {pending && (
          <>
            <div className="msg user"><div className="bubble">{pending}</div></div>
            <div className="msg assistant"><div className="bubble thinking">Thinking…</div></div>
          </>
        )}
        {error && (
          <div className="error" role="alert">
            {error}
            {error.includes("Settings") && <button className="ghost" onClick={props.onOpenSettings}>Open Settings</button>}
          </div>
        )}
        <div ref={bottom} />
      </div>
      <div className="composer">
        <textarea
          rows={3}
          placeholder="Message Petunia…  (Enter to send, Shift+Enter for a new line)"
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              void send();
            }
          }}
          autoFocus
        />
        <button className="primary" onClick={send} disabled={!text.trim() || !!pending}>Send</button>
      </div>
    </aside>
  );
}

function SettingsDialog({ settings, onClose, onSaved }: { settings: Settings; onClose: () => void; onSaved: (s: Settings) => void }) {
  const [apiKey, setApiKey] = useState("");
  const [model, setModel] = useState(settings.model);
  const [baseUrl, setBaseUrl] = useState(settings.baseUrl);
  const [embeddingModel, setEmbeddingModel] = useState(settings.embeddingModel);
  const [status, setStatus] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const save = async (thenTest: boolean) => {
    setBusy(true);
    setStatus(null);
    try {
      const s = await api.setSettings({ apiKey, model, baseUrl, embeddingModel });
      onSaved(s);
      setApiKey("");
      if (thenTest) {
        const reply = await api.testConnection();
        setStatus({ ok: true, text: `Connected. The model replied: “${reply}”` });
      } else {
        onClose();
      }
    } catch (e) {
      const msg = (e as Error).message;
      setStatus({ ok: false, text: msg.includes("NOT_CONFIGURED") ? "Add both an API key and a model name first." : friendly(msg) });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-label="Settings">
        <h2>Settings</h2>
        <p className="hint">Petunia runs on your AI model with your own API key. The key is stored encrypted on this computer and is only sent to the service address below.</p>
        <div className="form">
          <label>API key
            <input type="password" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder={settings.hasApiKey ? "Saved. Leave blank to keep it." : "Paste your key"} />
          </label>
          <label>Model name
            <input value={model} onChange={(e) => setModel(e.target.value)} placeholder="The exact model ID from your provider's dashboard" />
          </label>
          <label>Service address
            <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
          </label>
          <label>Embedding model (for meaning-based search; leave blank to search by keywords only)
            <input value={embeddingModel} onChange={(e) => setEmbeddingModel(e.target.value)} />
          </label>
        </div>
        {status && <div className={status.ok ? "note ok" : "error"} role="status">{status.text}</div>}
        <div className="row">
          <button className="primary" disabled={busy} onClick={() => save(false)}>Save</button>
          <button className="ghost" disabled={busy} onClick={() => save(true)}>{busy ? "Working…" : "Save and test connection"}</button>
          <div className="spacer" />
          <button className="ghost" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}
