import { useCallback, useEffect, useState } from "react";
import { api, PROJECT, type Item, type Settings } from "./api.ts";
import { Chat } from "./Chat.tsx";
import { FocusView } from "./Focus.tsx";
import { StaffView, useStaffState } from "./Staff.tsx";
import { Reader } from "./Reader.tsx";
import { CalendarView } from "./Calendar.tsx";
import { AppsStrip } from "./AppsStrip.tsx";
import { AppsView } from "./Apps.tsx";
import { GoalsView } from "./Goals.tsx";
import { Pings } from "./Pings.tsx";
import { SettingsDialog } from "./SettingsDialog.tsx";
import { FilesView } from "./Files.tsx";
import { HomeView } from "./Home.tsx";
import { MemoryView, ProjectView, SoonView, TidyView } from "./Views.tsx";

const TABS = ["home", "memory", "files", "calendar", "goals", "apps", "focus", "staff"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = { home: "Home", memory: "Memory", files: "Files", calendar: "Calendar", goals: "Goals", apps: "Apps", focus: "Focus", staff: "Staff" };

/** What the Memory tab is showing. */
type MemoryPage = { name: "list" } | { name: "project"; id: number } | { name: "tidy" };

/** Shown while backdrop mode is on trial: keep it, or it switches itself off. */
function BackdropTrial({ endsAt, onSettings }: { endsAt: number; onSettings: (s: Settings) => void }) {
  const [left, setLeft] = useState(() => Math.max(0, Math.ceil((endsAt - Date.now()) / 1000)));
  useEffect(() => {
    const t = setInterval(() => setLeft(Math.max(0, Math.ceil((endsAt - Date.now()) / 1000))), 250);
    return () => clearInterval(t);
  }, [endsAt]);
  return (
    <div className="backdrop-trial" role="alertdialog" aria-label="Keep backdrop mode?">
      <div><b>Backdrop mode is on.</b> Is Life Hub working normally? It switches itself off in {left} s unless you keep it. (Ctrl+Alt+Shift+B also turns it off, any time.)</div>
      <button className="primary" onClick={async () => onSettings(await api.backdropConfirm())}>Keep backdrop mode</button>
      <button className="ghost outlined" onClick={async () => onSettings(await api.backdropSet(false))}>Turn it off</button>
    </div>
  );
}

export function App() {
  const [settings, setSettings] = useState<Settings | null>(null);
  useEffect(() => window.lifehub.on("backdrop:changed", (next: Settings) => setSettings(next)), []);
  // Backdrop mode: a click on a program in the strip leaves Life Hub behind the other windows;
  // a click anywhere else brings it to the front.
  const backdrop = settings?.backdrop ?? false;
  useEffect(() => {
    if (!backdrop) return;
    const down = (e: MouseEvent) => {
      const onProgram = !!(e.target as Element | null)?.closest?.(".strip-app, .strip-icon, .strip-menu");
      void (onProgram ? api.backdropStay() : api.backdropFront());
    };
    window.addEventListener("mousedown", down, true);
    return () => window.removeEventListener("mousedown", down, true);
  }, [backdrop]);
  const [showSettings, setShowSettingsAt] = useState<false | "main" | "calendar">(false);
  const setShowSettings = (open: boolean) => setShowSettingsAt(open ? "main" : false);
  const [tab, setTab] = useState<Tab>("home");
  const [page, setPage] = useState<MemoryPage>({ name: "list" });
  const [petuniaOpen, setPetuniaOpen] = useState(() => localStorage.getItem("petunia") !== "closed");
  const [categories, setCategories] = useState<{ category: string; count: number }[]>([]);
  const [projects, setProjects] = useState<Item[]>([]);
  const [pendingTidy, setPendingTidy] = useState(0);
  const [category, setCategory] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [newProject, setNewProject] = useState<string | null>(null);
  const [fileContext, setFileContext] = useState<{ folder: string | null; selected: string | null }>({ folder: null, selected: null });
  const onFileContext = useCallback((folder: string | null, selected: string | null) => setFileContext({ folder, selected }), []);
  const [staffState] = useStaffState();
  const [editorFile, setEditorFile] = useState<string | null>(null);
  const [openReport, setOpenReport] = useState<number | null>(null);
  const reportOpened = useCallback(() => setOpenReport(null), []);
  useEffect(() => window.lifehub.on("staff:open", (id: number) => { setTab("staff"); setOpenReport(id); }), []);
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
  useEffect(() => window.lifehub.on("data:changed", refresh), [refresh]); // e.g. something came in through quick capture

  useEffect(() => {
    const t = setInterval(refresh, 5 * 60_000);
    return () => clearInterval(t);
  }, [refresh]);

  const togglePetunia = useCallback(() => {
    setPetuniaOpen((open) => {
      localStorage.setItem("petunia", open ? "closed" : "open");
      return !open;
    });
  }, []);

  // Ctrl+. shows or hides Petunia from anywhere in the app.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.key === ".") {
        e.preventDefault();
        togglePetunia();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [togglePetunia]);

  const openMemory = (next: MemoryPage) => {
    setPage(next);
    setTab("memory");
  };

  const openItem = useCallback(async (id: number) => {
    const d = await api.get(id);
    if (!d) return;
    if (d.item.category === PROJECT) {
      setPage({ name: "project", id });
    } else {
      setQuery("");
      setCategory(null);
      setSelectedId(id);
      setPage({ name: "list" });
    }
    setTab("memory");
  }, []);

  const showCategory = (cat: string | null) => {
    setCategory(cat);
    openMemory({ name: "list" });
  };

  const createProject = async () => {
    const name = (newProject ?? "").trim();
    setNewProject(null);
    if (!name) return;
    const p = await api.createProject(name);
    refresh();
    openMemory({ name: "project", id: p.id });
  };

  const total = categories.reduce((n, c) => n + c.count, 0);
  const common = { version, onChanged: refresh, onOpenItem: openItem };
  const onList = tab === "memory" && page.name === "list";
  const ui = {
    view: tab === "memory" ? (page.name === "list" ? "memory" : page.name) : tab,
    selectedItemId: tab === "memory" ? (page.name === "project" ? page.id : page.name === "list" ? selectedId : null) : null,
    searchQuery: onList ? query : "",
    categoryFilter: onList ? category : null,
    folder: tab === "files" ? fileContext.folder : null,
    selectedFile: tab === "files" ? fileContext.selected : null,
  };

  return (
    <div className="app">
      <Reader />
      {settings?.backdrop && settings.backdropTrialEnds && <BackdropTrial endsAt={settings.backdropTrialEnds} onSettings={setSettings} />}
      <header className="topbar">
        <div className="brand">
          <svg aria-hidden="true" width="24" height="24" viewBox="0 0 26 26"><circle cx="13" cy="13" r="11" fill="none" stroke="currentColor" strokeWidth="2.5" /><circle cx="13" cy="13" r="4.5" fill="currentColor" /></svg>
          <span>Life Hub</span>
        </div>
        <nav className="tabs" aria-label="Sections">
          {TABS.map((t) => (
            <button key={t} className={"tab" + (tab === t ? " active" : "")} aria-current={tab === t ? "page" : undefined} onClick={() => setTab(t)}>
              {TAB_LABEL[t]}
              {t === "staff" && (staffState?.unread ?? 0) > 0 && <span className="dot" aria-label={`${staffState!.unread} unread staff reports`} />}
              {t === "memory" && pendingTidy > 0 && <span className="dot" aria-label={`${pendingTidy} tidy-up suggestions waiting`} />}
            </button>
          ))}
        </nav>
        <div className="spacer" />
        <Clock />
        <button className={"ghost" + (petuniaOpen ? " on" : "")} aria-pressed={petuniaOpen} title="Show or hide Petunia (Ctrl+.)" onClick={togglePetunia}>Petunia</button>
        <button className="ghost" onClick={() => setShowSettings(true)}>Settings</button>
        <span className="win">
          <button className="ghost icon" title="Minimize" aria-label="Minimize" onClick={() => api.win("minimize")}>–</button>
          <button className="ghost icon" title="Toggle full screen (F11)" aria-label="Toggle full screen" onClick={() => api.win("toggleFullscreen")}>▢</button>
          <button className="ghost icon" title="Close Life Hub" aria-label="Close" onClick={() => api.win("close")}>✕</button>
        </span>
      </header>

      <div className="body">
        {tab === "memory" && (
          <nav className="sidebar" aria-label="Memory">
            <div className="section-label">Memory</div>
            <button className={"cat" + (onList && category === null ? " active" : "")} onClick={() => showCategory(null)}>
              <span>Everything</span><span className="count">{total}</span>
            </button>
            {categories.filter((c) => c.category !== PROJECT).map((c) => (
              <button key={c.category} className={"cat" + (onList && category === c.category ? " active" : "")} onClick={() => showCategory(c.category)}>
                <span>{c.category}</span><span className="count">{c.count}</span>
              </button>
            ))}

            <div className="section-label gap">Projects</div>
            {projects.map((p) => (
              <button key={p.id} className={"cat plain" + (page.name === "project" && page.id === p.id ? " active" : "")} onClick={() => openMemory({ name: "project", id: p.id })}>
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
            <button className={"cat plain" + (page.name === "tidy" ? " active" : "")} onClick={() => openMemory({ name: "tidy" })}>
              <span>Tidy-up</span>{pendingTidy > 0 && <span className="badge">{pendingTidy}</span>}
            </button>
          </nav>
        )}

        <main className="main" key={tab}>
          {tab === "home" && <HomeView {...common} onOpenTidy={() => openMemory({ name: "tidy" })} onOpenCalendar={() => setTab("calendar")} onOpenFocus={() => setTab("focus")} onOpenGoals={() => setTab("goals")} onOpenStaff={(id) => { setTab("staff"); if (id) setOpenReport(id); }} />}
          {tab === "memory" && page.name === "list" && <MemoryView {...common} category={category} query={query} setQuery={setQuery} selectedId={selectedId} setSelectedId={setSelectedId} />}
          {tab === "memory" && page.name === "project" && <ProjectView key={page.id} {...common} id={page.id} onGone={() => setPage({ name: "list" })} />}
          {tab === "memory" && page.name === "tidy" && <TidyView version={version} onChanged={refresh} />}
          {tab === "files" && <FilesView onContext={onFileContext} version={version} onAskEditor={(path) => { setEditorFile(path); setTab("staff"); }} />}
          {tab === "calendar" && <CalendarView version={version} onChanged={refresh} onOpenSettings={() => setShowSettingsAt("calendar")} />}
          {tab === "goals" && <GoalsView version={version} onChanged={refresh} />}
          {tab === "focus" && <FocusView />}
          {tab === "staff" && <StaffView editorFile={editorFile} setEditorFile={setEditorFile} openReport={openReport} onOpened={reportOpened} />}
          {tab === "apps" && <AppsView />}
        </main>

        {petuniaOpen && <Chat ui={ui} version={version} onDataChanged={refresh} onOpenItem={openItem} onOpenSettings={() => setShowSettings(true)} />}
      </div>

      <Pings onOpenGoals={() => setTab("goals")} />

      <AppsStrip iconsOnly={settings?.stripIcons ?? false} minHeight={settings?.backdrop ? settings.backdropGap : 0} homeButton={settings?.backdrop ?? false} />

      {showSettings && settings && (
        <SettingsDialog settings={settings} startAt={showSettings} onClose={() => setShowSettings(false)} onSaved={(s) => { setSettings(s); refresh(); }} />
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
