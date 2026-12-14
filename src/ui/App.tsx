import { useCallback, useEffect, useState } from "react";
import { api, PROJECT, type Item, type Settings } from "./api.ts";
import { Chat } from "./Chat.tsx";
import { SettingsDialog } from "./SettingsDialog.tsx";
import { MemoryView, ProjectView, TidyView, TodayView } from "./Views.tsx";

type View = { name: "today" } | { name: "memory" } | { name: "project"; id: number } | { name: "tidy" };

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [showSettings, setShowSettings] = useState(false);
  const [view, setView] = useState<View>({ name: "today" });
  const [categories, setCategories] = useState<{ category: string; count: number }[]>([]);
  const [projects, setProjects] = useState<Item[]>([]);
  const [pendingTidy, setPendingTidy] = useState(0);
  const [category, setCategory] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [newProject, setNewProject] = useState<string | null>(null);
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
    api.list(PROJECT).then(setProjects);
    api.tidyList().then((t) => setPendingTidy(t.suggestions.filter((s) => s.status === "pending").length));
  }, [version]);

  // The tidy-up review runs in the background; pick up its results without a click.
  useEffect(() => {
    const t = setInterval(refresh, 5 * 60_000);
    return () => clearInterval(t);
  }, [refresh]);

  const openItem = useCallback(async (id: number) => {
    const d = await api.get(id);
    if (!d) return;
    if (d.item.category === PROJECT) {
      setView({ name: "project", id });
    } else {
      setQuery("");
      setCategory(null);
      setSelectedId(id);
      setView({ name: "memory" });
    }
  }, []);

  const showMemory = (cat: string | null) => {
    setCategory(cat);
    setView({ name: "memory" });
  };

  const createProject = async () => {
    const name = (newProject ?? "").trim();
    setNewProject(null);
    if (!name) return;
    const p = await api.createProject(name);
    refresh();
    setView({ name: "project", id: p.id });
  };

  const total = categories.reduce((n, c) => n + c.count, 0);
  const common = { version, onChanged: refresh, onOpenItem: openItem };
  const ui = {
    view: view.name,
    selectedItemId: view.name === "project" ? view.id : view.name === "memory" ? selectedId : null,
    searchQuery: view.name === "memory" ? query : "",
    categoryFilter: view.name === "memory" ? category : null,
  };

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
        <button className={"cat" + (view.name === "today" ? " active" : "")} onClick={() => setView({ name: "today" })}><span>Today</span></button>

        <div className="section-label gap">Memory</div>
        <button className={"cat" + (view.name === "memory" && category === null ? " active" : "")} onClick={() => showMemory(null)}>
          <span>Everything</span><span className="count">{total}</span>
        </button>
        {categories.filter((c) => c.category !== PROJECT).map((c) => (
          <button key={c.category} className={"cat" + (view.name === "memory" && category === c.category ? " active" : "")} onClick={() => showMemory(c.category)}>
            <span>{c.category}</span><span className="count">{c.count}</span>
          </button>
        ))}

        <div className="section-label gap">Projects</div>
        {projects.map((p) => (
          <button key={p.id} className={"cat plain" + (view.name === "project" && view.id === p.id ? " active" : "")} onClick={() => setView({ name: "project", id: p.id })}>
            <span>{p.title}</span>
          </button>
        ))}
        {newProject === null ? (
          <button className="cat add" onClick={() => setNewProject("")}><span>+ New project</span></button>
        ) : (
          <input
            className="new-project" autoFocus placeholder="Project name, then Enter" aria-label="New project name" value={newProject}
            onChange={(e) => setNewProject(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void createProject(); if (e.key === "Escape") setNewProject(null); }}
            onBlur={() => setNewProject(null)}
          />
        )}

        <div className="section-label gap">Upkeep</div>
        <button className={"cat plain" + (view.name === "tidy" ? " active" : "")} onClick={() => setView({ name: "tidy" })}>
          <span>Tidy-up</span>{pendingTidy > 0 && <span className="badge">{pendingTidy}</span>}
        </button>
      </nav>

      <main className="main">
        {view.name === "today" && <TodayView {...common} onOpenTidy={() => setView({ name: "tidy" })} />}
        {view.name === "memory" && <MemoryView {...common} category={category} query={query} setQuery={setQuery} selectedId={selectedId} setSelectedId={setSelectedId} />}
        {view.name === "project" && <ProjectView key={view.id} {...common} id={view.id} onGone={() => setView({ name: "today" })} />}
        {view.name === "tidy" && <TidyView version={version} onChanged={refresh} />}
      </main>

      <Chat ui={ui} version={version} onDataChanged={refresh} onOpenItem={openItem} onOpenSettings={() => setShowSettings(true)} />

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
