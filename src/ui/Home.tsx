import { useCallback, useEffect, useState, type ReactNode } from "react";
import ReactGridLayout, { useContainerWidth } from "react-grid-layout";
import "react-grid-layout/css/styles.css";
import { api, type Briefing, type Feed, type FocusState, type HomeState, type LayoutItem, type NewsResult, type StaffReport, type Weather, type WeatherPlace, type WritingProgress } from "./api.ts";
import { TodayWidget } from "./Calendar.tsx";
import { GoalsWidget } from "./Goals.tsx";
import { Rich } from "./Rich.tsx";

interface Props {
  version: number;
  onChanged: () => void;
  onOpenItem: (id: number) => void;
  onOpenTidy: () => void;
  onOpenCalendar: () => void;
  onOpenFocus: () => void;
  onOpenGoals: () => void;
  onOpenStaff: (reportId?: number) => void;
}

function greeting(): string {
  const h = new Date().getHours();
  return h < 5 ? "Still up." : h < 12 ? "Good morning." : h < 18 ? "Good afternoon." : "Good evening.";
}
const num = (n: number) => n.toLocaleString();
const signed = (n: number) => (n > 0 ? "+" : n < 0 ? "−" : "") + num(Math.abs(n));
const span = (minutes: number) => (minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60 ? `${minutes % 60} min` : ""}`.trim() : `${minutes} min`);
function ago(iso: string | null): string {
  if (!iso) return "";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  if (m < 24 * 60) return `${Math.round(m / 60)} h ago`;
  return `${Math.round(m / 1440)} d ago`;
}
/** Runs `load` now, then again every so often while the widget is on screen. */
function useEvery(load: () => void, minutes: number, deps: unknown[] = []) {
  useEffect(() => {
    load();
    const t = setInterval(load, minutes * 60_000);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export function HomeView(props: Props) {
  const [initial, setInitial] = useState<HomeState | null>(null);
  useEffect(() => { void api.home().then(setInitial); }, []);
  // The grid measures its own width when it first appears, so it is only rendered once there is something to show.
  return initial ? <HomeGrid {...props} initial={initial} /> : null;
}

function HomeGrid({ initial, ...props }: Props & { initial: HomeState }) {
  const [home, setHome] = useState<HomeState>(initial);
  const [editing, setEditing] = useState(false);
  const [adding, setAdding] = useState(false);
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  const { width, containerRef, mounted } = useContainerWidth();

  useEffect(() => { void api.briefing().then(setBriefing); }, [props.version]);

  const save = useCallback((layout: LayoutItem[]) => {
    setHome((h) => ({ ...h, layout }));
    void api.homeSave(layout);
  }, []);

  const info = (id: string) => home.widgets.find((w) => w.id === id)!;
  const missing = home.widgets.filter((w) => !home.layout.some((l) => l.i === w.id));
  const add = (id: string) => {
    const w = info(id);
    const bottom = home.layout.reduce((n, l) => Math.max(n, l.y + l.h), 0);
    save([...home.layout, { i: id, x: 0, y: bottom, w: w.w, h: w.h }]);
    setAdding(false);
  };
  const body = (id: string): ReactNode => {
    switch (id) {
      case "note": return <NoteWidget briefing={briefing} onOpenTidy={props.onOpenTidy} />;
      case "today": return <TodayWidget version={props.version} onOpenCalendar={props.onOpenCalendar} />;
      case "goals": return <GoalsWidget version={props.version} onOpenGoals={props.onOpenGoals} />;
      case "focus": return <FocusWidget onOpenFocus={props.onOpenFocus} />;
      case "writing": return <WritingWidget />;
      case "advisor": return <AdvisorWidget onOpenStaff={props.onOpenStaff} />;
      case "weather": return <WeatherWidget />;
      case "news": return <NewsWidget />;
      case "projects": return <ItemList empty="No projects yet. Tell Petunia about one, or add it on the Memory tab." rows={briefing?.projects.map((p) => ({ id: p.item.id, title: p.item.title, sub: `${p.linked} ${p.linked === 1 ? "memory" : "memories"}` }))} onOpen={props.onOpenItem} />;
      case "revisit": return <ItemList empty="Nothing old enough to revisit yet." rows={briefing?.revisit.map((i) => ({ id: i.id, title: i.title, sub: i.category }))} onOpen={props.onOpenItem} />;
      case "recent": return <ItemList empty="Nothing stored yet. Tell Petunia an idea to get started." rows={briefing?.recent.map((i) => ({ id: i.id, title: i.title, sub: i.category }))} onOpen={props.onOpenItem} />;
      default: return null;
    }
  };

  return (
    <div className={"page home" + (editing ? " editing" : "")}>
      <div className="home-top">
        <h1 className="hero">{greeting()}</h1>
        <div className="spacer" />
        {editing ? (
          <div className="home-tools">
            <div className="home-add">
              <button className="ghost outlined" aria-expanded={adding} disabled={!missing.length} onClick={() => setAdding(!adding)}>{missing.length ? "Add a widget" : "All widgets are shown"}</button>
              {adding && (
                <div className="home-menu" role="menu">
                  {missing.map((w) => (
                    <button key={w.id} role="menuitem" className="home-menu-item" onClick={() => add(w.id)}>
                      <span className="home-menu-name">{w.name}{w.online && <span className="pill muted">uses the internet</span>}</span>
                      <span className="home-menu-desc">{w.description}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button className="ghost outlined" onClick={async () => setHome(await api.homeReset())}>Reset layout</button>
            <button className="primary" onClick={() => { setEditing(false); setAdding(false); }}>Done</button>
          </div>
        ) : (
          <button className="ghost outlined" onClick={() => setEditing(true)}>Edit home</button>
        )}
      </div>
      {editing && <p className="hint home-hint">Drag a widget by its title to move it. Drag its bottom-right corner to resize it. ✕ removes it (you can add it back).</p>}
      {!home.layout.length && <div className="empty">Your Home screen is empty. Press "Edit home" and add a widget.</div>}
      <div ref={containerRef}>
        {mounted && (
          <ReactGridLayout
            className="home-grid"
            width={width}
            layout={home.layout.map((l) => ({ ...l, minW: info(l.i).minW, minH: info(l.i).minH }))}
            gridConfig={{ cols: 12, rowHeight: 44, margin: [14, 14], containerPadding: [0, 0] }}
            dragConfig={{ enabled: editing, handle: ".widget-head", cancel: ".widget-remove" }}
            resizeConfig={{ enabled: editing, handles: ["se"] }}
            onLayoutChange={(next) => {
              if (!editing) return;
              const clean = next.map(({ i, x, y, w, h }) => ({ i, x, y, w, h }));
              if (JSON.stringify(clean) !== JSON.stringify(home.layout)) save(clean);
            }}
          >
            {home.layout.map((l) => (
              <section key={l.i} className="widget" aria-label={info(l.i).name}>
                <header className="widget-head">
                  <h2>{info(l.i).name}</h2>
                  {editing && <button className="widget-remove" aria-label={`Remove ${info(l.i).name}`} title="Remove from Home" onClick={() => save(home.layout.filter((x) => x.i !== l.i))}>✕</button>}
                </header>
                <div className="widget-body">{body(l.i)}</div>
              </section>
            ))}
          </ReactGridLayout>
        )}
      </div>
    </div>
  );
}

// ---- widgets ------------------------------------------------------------------

function NoteWidget({ briefing, onOpenTidy }: { briefing: Briefing | null; onOpenTidy: () => void }) {
  const [note, setNote] = useState<string | null>(null);
  useEffect(() => {
    // Written by Petunia once a day; the widget is complete without it if she can't be reached.
    api.briefingNote().then(setNote, () => setNote(""));
  }, []);
  if (!briefing) return null;
  if (!briefing.total) return <div className="w-empty">Nothing stored yet. Tell Petunia an idea, a goal, or anything worth remembering.</div>;
  return (
    <div className="w-note">
      {note === null ? <span className="thinking">Writing today's note…</span> : <Rich text={note || `You have ${briefing.total} ${briefing.total === 1 ? "memory" : "memories"} stored, ${briefing.addedThisWeek} added this week.`} />}
      {briefing.pendingSuggestions > 0 && <button className="link w-more" onClick={onOpenTidy}>{briefing.pendingSuggestions} tidy-up {briefing.pendingSuggestions === 1 ? "suggestion is" : "suggestions are"} waiting →</button>}
    </div>
  );
}

function ItemList({ rows, empty, onOpen }: { rows: { id: number; title: string; sub: string }[] | undefined; empty: string; onOpen: (id: number) => void }) {
  if (!rows) return null;
  if (!rows.length) return <div className="w-empty">{empty}</div>;
  return (
    <div className="w-list">
      {rows.map((r) => <button key={r.id} className="w-row" onClick={() => onOpen(r.id)}><span className="w-row-title">{r.title}</span><span className="w-row-sub">{r.sub}</span></button>)}
    </div>
  );
}

function FocusWidget({ onOpenFocus }: { onOpenFocus: () => void }) {
  const [state, setState] = useState<FocusState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [, tick] = useState(0);
  useEffect(() => {
    const load = () => api.focus().then(setState);
    load();
    return window.lifehub.on("focus:changed", load);
  }, []);
  useEffect(() => {
    if (!state?.running) return;
    const t = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(t);
  }, [state?.running]);
  if (!state) return null;
  const run = async (fn: () => Promise<FocusState>) => {
    setError(null);
    try { setState(await fn()); } catch (e) { setError((e as Error).message); }
  };
  if (state.running) {
    const left = Math.max(0, Math.ceil((state.running.endsAt - Date.now()) / 60_000));
    return (
      <div className="w-focus">
        <div className="w-big">{left} min left</div>
        <div className="w-sub">Focusing on {state.running.project}</div>
        <button className="ghost outlined" onClick={() => run(api.focusStop)}>Stop the session</button>
      </div>
    );
  }
  return (
    <div className="w-focus">
      <div className="w-sub">{state.weekMinutes ? `${span(state.weekMinutes)} of focus in the last 7 days` : "No focus time in the last 7 days yet"}</div>
      {!state.projects.length && <div className="w-empty">No focus projects yet.</div>}
      <div className="w-list">
        {state.projects.map((p) => (
          <button key={p.id} className="w-row" onClick={() => run(() => api.focusStart(p.id, p.minutes))} aria-label={`Start ${span(p.minutes)} on ${p.name}`}>
            <span className="w-row-title">{p.name}</span><span className="w-row-go">Start {span(p.minutes)} ▸</span>
          </button>
        ))}
      </div>
      {error && <div className="error" role="alert">{error}</div>}
      <button className="link w-more" onClick={onOpenFocus}>{state.projects.length ? "Other lengths and projects →" : "Add one on the Focus tab →"}</button>
    </div>
  );
}

function WritingWidget() {
  const [rows, setRows] = useState<WritingProgress[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback(() => void api.writing().then(setRows, (e) => setError(e.message)), []);
  useEvery(load, 5);
  useEffect(() => {
    // Coming back from Scrivener: count again.
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [load]);
  if (!rows) return null;
  const act = async (fn: () => Promise<WritingProgress[]>) => {
    setError(null);
    try { setRows(await fn()); } catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="w-writing">
      {!rows.length && <div className="w-empty">Pick a Scrivener project or a document, and its word count will be tracked here day by day. Life Hub only reads it.</div>}
      {rows.map((r) => (
        <div key={r.path} className="w-piece" title={r.path}>
          <div className="w-piece-head">
            <span className="w-row-title">{r.name}</span>
            <button className="w-x" aria-label={`Stop tracking ${r.name}`} title="Stop tracking" onClick={() => act(() => api.writingRemove(r.path))}>✕</button>
          </div>
          {r.words === null ? <div className="w-problem">{r.problem}</div> : (
            <>
              <div className="w-big">{num(r.words)} <span className="w-unit">words</span></div>
              <div className="w-deltas">
                <span className={r.today && r.today > 0 ? "up" : ""}>{r.today === null ? "Tracking starts today" : `${signed(r.today)} today`}</span>
                {r.week !== null && <span className={r.week > 0 ? "up" : ""}>{signed(r.week)} this week</span>}
              </div>
            </>
          )}
        </div>
      ))}
      {error && <div className="error" role="alert">{error}</div>}
      <button className="link w-more" onClick={() => act(api.writingAdd)}>{rows.length ? "Track another →" : "Choose what to track →"}</button>
    </div>
  );
}

function AdvisorWidget({ onOpenStaff }: { onOpenStaff: (reportId?: number) => void }) {
  const [report, setReport] = useState<StaffReport | null | undefined>(undefined);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const load = () => {
      void api.latestReview().then(setReport);
      void api.staff().then((s) => setWorking(s.working.includes("advisor")));
    };
    load();
    return window.lifehub.on("staff:changed", load);
  }, []);
  if (report === undefined) return null;
  if (!report) {
    return (
      <div className="w-advisor">
        <div className="w-empty">No weekly review yet. The Advisor writes one each week, or you can ask for one now.</div>
        <button className="ghost outlined" disabled={working} onClick={() => { setError(null); api.staffRun("advisor").catch((e) => setError(e.message)); }}>{working ? "Writing your review…" : "Review my week now"}</button>
        {error && <div className="error" role="alert">{error}</div>}
      </div>
    );
  }
  // The suggestions are the part worth seeing every day; the rest is one click away.
  const next = /^##\s*For next week\s*\n([\s\S]*?)(?=\n##\s|$)/im.exec(report.content)?.[1]?.trim();
  return (
    <div className="w-advisor">
      <div className="w-sub">{report.title}{working ? " · a new one is being written…" : ""}</div>
      <Rich text={next || report.content} />
      <button className="link w-more" onClick={() => onOpenStaff(report.id)}>Read the full review →</button>
    </div>
  );
}

function WeatherWidget() {
  const [data, setData] = useState<{ place: WeatherPlace | null; units: "F" | "C"; weather: Weather | null } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [choosing, setChoosing] = useState(false);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<WeatherPlace[] | null>(null);
  const load = useCallback(() => void api.weather().then((d) => { setData(d); setError(null); }, (e) => setError(e.message)), []);
  useEvery(load, 30);

  const search = async () => {
    setError(null);
    try { setFound(await api.weatherSearch(query)); } catch (e) { setError((e as Error).message); }
  };
  const pick = async (p: WeatherPlace) => {
    await api.weatherSetPlace(p);
    window.dispatchEvent(new Event("lifehub:place")); // the News widget offers local news for this place
    setChoosing(false); setFound(null); setQuery("");
    setData((d) => (d ? { ...d, place: p, weather: null } : d));
    load();
  };
  const place = data?.place ?? null;
  if (!data && !error) return null;
  if (!place || choosing) {
    return (
      <div className="w-weather">
        <div className="w-sub">Which town or city? Its location is sent to the free weather service Open-Meteo; nothing else is.</div>
        <form className="w-form" onSubmit={(e) => { e.preventDefault(); void search(); }}>
          <input aria-label="Town or city" placeholder="e.g. Portland" value={query} onChange={(e) => setQuery(e.target.value)} />
          <button className="ghost outlined" disabled={query.trim().length < 2}>Find</button>
        </form>
        {found && !found.length && <div className="w-empty">No place found with that name.</div>}
        <div className="w-list">
          {found?.map((p) => <button key={`${p.latitude},${p.longitude}`} className="w-row" onClick={() => pick(p)}><span className="w-row-title">{p.name}</span><span className="w-row-sub">{p.region}</span></button>)}
        </div>
        {error && <div className="error" role="alert">{error}</div>}
        {place && <button className="link w-more" onClick={() => setChoosing(false)}>Cancel</button>}
      </div>
    );
  }
  const w = data?.weather;
  const day = (date: string, i: number) => (i === 0 ? "Today" : new Date(date + "T12:00").toLocaleDateString(undefined, { weekday: "short" }));
  return (
    <div className="w-weather">
      {w && (
        <>
          <div className="w-now">
            <span className="w-icon" aria-hidden="true">{w.now.icon}</span>
            <span className="w-temp">{w.now.temp}°</span>
            <span className="w-now-text"><b>{w.now.text}</b><br />Feels like {w.now.feels}° · wind {w.now.wind} {w.units === "F" ? "mph" : "km/h"}</span>
          </div>
          <div className="w-days">
            {w.days.map((d, i) => (
              <div key={d.date} className="w-day" title={d.text + (d.rain !== null ? `, ${d.rain}% chance of rain` : "")}>
                <span>{day(d.date, i)}</span><span aria-hidden="true">{d.icon}</span><span><b>{d.high}°</b> {d.low}°</span>
              </div>
            ))}
          </div>
        </>
      )}
      {!w && !error && <span className="thinking">Checking the weather…</span>}
      {error && <div className="error" role="alert">{error}</div>}
      <div className="w-foot">
        <span>{place.name}{place.region ? `, ${place.region.split(",")[0]}` : ""}</span>
        <button className="link" onClick={() => setChoosing(true)}>Change</button>
        <button className="link" aria-label={`Switch to °${data!.units === "F" ? "C" : "F"}`} onClick={async () => { await api.weatherSetUnits(data!.units === "F" ? "C" : "F"); load(); }}>°{data!.units === "F" ? "C" : "F"}</button>
      </div>
    </div>
  );
}

function NewsWidget() {
  const [news, setNews] = useState<NewsResult | null>(null);
  const [managing, setManaging] = useState(false);
  const [topic, setTopic] = useState<string | null>(null);
  const [suggested, setSuggested] = useState<Feed[]>([]);
  const [subject, setSubject] = useState("");
  const [url, setUrl] = useState("");
  const [urlTopic, setUrlTopic] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const load = useCallback((force = false) => void api.news(force).then(setNews, (e) => setError(e.message)), []);
  useEvery(load, 15);
  const showManage = managing || (news !== null && !news.feeds.length);
  useEffect(() => {
    if (!showManage) return;
    const suggest = () => void api.newsSuggested().then(setSuggested);
    suggest();
    window.addEventListener("lifehub:place", suggest);
    return () => window.removeEventListener("lifehub:place", suggest);
  }, [showManage]);
  if (!news) return error ? <div className="error" role="alert">{error}</div> : null;

  const change = async (fn: () => Promise<Feed[]>) => {
    setError(null); setBusy(true);
    try {
      await fn();
      setUrl(""); setUrlTopic(""); setSubject("");
      setNews(await api.news(true));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const groups = (feeds: Feed[]) => [...new Set(feeds.map((f) => f.topic))].map((t) => ({ topic: t, feeds: feeds.filter((f) => f.topic === t) }));
  const topics = [...new Set(news.feeds.map((f) => f.topic))];

  if (showManage) {
    const offered = suggested.filter((s) => !news.feeds.some((f) => f.url === s.url));
    return (
      <div className="w-news">
        <div className="w-sub">Headlines come straight from the feeds you choose, grouped by topic. Nothing is fetched until you add one.</div>
        {groups(news.feeds).map((g) => (
          <div key={g.topic} role="group" aria-label={`Your feeds: ${g.topic}`}>
            <div className="w-label">{g.topic}</div>
            {g.feeds.map((f) => <div key={f.url} className="w-feed"><span className="w-row-title" title={f.url}>{f.name}</span><button className="w-x" aria-label={`Remove ${f.name}`} disabled={busy} onClick={() => change(() => api.newsRemoveFeed(f.url))}>✕</button></div>)}
          </div>
        ))}
        <div className="w-label">Follow any subject</div>
        <form className="w-form" onSubmit={(e) => { e.preventDefault(); void change(() => api.newsAddTopic(subject)); }}>
          <input aria-label="Subject to follow" placeholder="e.g. PC gaming, movies, astronomy" value={subject} onChange={(e) => setSubject(e.target.value)} />
          <button className="ghost outlined" disabled={busy || subject.trim().length < 2}>Follow</button>
        </form>
        {offered.length > 0 && <div className="w-label">Suggested sites</div>}
        {groups(offered).map((g) => (
          <div key={g.topic} className="w-suggest" role="group" aria-label={`Suggested: ${g.topic}`}>
            <span className="w-suggest-topic">{g.topic}</span>
            {g.feeds.map((f) => <button key={f.url} className="w-chip" disabled={busy} title={f.url} onClick={() => change(() => api.newsAddFeed(f.url, f.name, f.topic))}>+ {f.name}</button>)}
          </div>
        ))}
        <div className="w-label">Add a site's feed by address</div>
        <form className="w-form" onSubmit={(e) => { e.preventDefault(); void change(() => api.newsAddFeed(url, undefined, urlTopic)); }}>
          <input aria-label="Feed address" placeholder="Feed web address (RSS)" value={url} onChange={(e) => setUrl(e.target.value)} />
          <input className="w-topic-input" aria-label="Topic for this feed" placeholder="Topic" list="news-topics" value={urlTopic} onChange={(e) => setUrlTopic(e.target.value)} />
          <datalist id="news-topics">{topics.map((t) => <option key={t} value={t} />)}</datalist>
          <button className="ghost outlined" disabled={busy || !url.trim()}>Add</button>
        </form>
        {busy && <span className="thinking">Checking the feed…</span>}
        {error && <div className="error" role="alert">{error}</div>}
        {news.feeds.length > 0 && <button className="link w-more" onClick={() => setManaging(false)}>Show headlines →</button>}
      </div>
    );
  }
  const current = topic && topics.includes(topic) ? topic : null;
  const items = (current ? news.items.filter((i) => i.topic === current) : news.items).slice(0, 40);
  return (
    <div className="w-news">
      {topics.length > 1 && (
        <div className="w-topics" role="tablist" aria-label="News topics">
          {[null, ...topics].map((t) => <button key={t ?? "all"} role="tab" aria-selected={current === t} className={"w-chip" + (current === t ? " on" : "")} onClick={() => setTopic(t)}>{t ?? "All"}</button>)}
        </div>
      )}
      {!items.length && <div className="w-empty">No headlines could be loaded just now.</div>}
      {items.map((i) => (
        <button key={i.link} className="w-story" title={i.summary || i.title} onClick={() => void api.readerOpen(i.link)}>
          <span className="w-story-title">{i.title}</span>
          <span className="w-row-sub">{i.source}{i.published ? ` · ${ago(i.published)}` : ""}{!current && topics.length > 1 ? ` · ${i.topic}` : ""}</span>
        </button>
      ))}
      {news.problems.map((p) => <div key={p.feed} className="w-problem">{p.feed}: {p.problem}</div>)}
      <div className="w-foot">
        <span>{news.fetchedAt ? `Updated ${ago(news.fetchedAt)}` : ""}</span>
        <button className="link" onClick={() => load(true)}>Refresh</button>
        <button className="link" onClick={() => setManaging(true)}>Feeds</button>
      </div>
    </div>
  );
}
