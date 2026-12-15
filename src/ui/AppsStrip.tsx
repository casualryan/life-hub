import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from "react";
import { api, type OpenAppInfo } from "./api.ts";

const keyOf = (a: OpenAppInfo) => (a.hwnd ? `w${a.hwnd}` : `p${a.pid}`);

/** A slim bar of the windows that are open in Windows; click one to switch to it. */
export function AppsStrip({ iconsOnly, minHeight = 0, homeButton = false }: { iconsOnly: boolean; minHeight?: number; homeButton?: boolean }) {
  const [apps, setApps] = useState<OpenAppInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const bar = useRef<HTMLElement>(null);
  const [tick, setTick] = useState(0);
  /** The right-click menu, and (in backdrop mode) the list of a program's windows. Drawn by Windows itself, so it shows above every window. */
  const menu = (e: ReactMouseEvent, wins: OpenAppInfo[], pick = false) => {
    e.preventDefault();
    setOpenGroup(null);
    setError(null);
    const at = pick ? (e.currentTarget as HTMLElement).getBoundingClientRect() : null;
    void api.stripMenu({ windows: wins.map((w) => ({ hwnd: w.hwnd, pid: w.pid })), x: at ? at.left : e.clientX, y: at ? at.top : e.clientY, pick });
  };

  useEffect(() => {
    let stop = false;
    const load = () => {
      if (document.hidden) return;
      api.appsList().then((a) => !stop && setApps(a), () => !stop && setApps([]));
    };
    load();
    const t = setInterval(load, 5000);
    window.addEventListener("focus", load);
    return () => {
      stop = true;
      clearInterval(t);
      window.removeEventListener("focus", load);
    };
  }, [iconsOnly, tick]);
  // A menu action finished (a window closed, minimized...): look again; or it failed: say so.
  useEffect(() => window.lifehub.on("strip:refresh", () => setTick((n) => n + 1)), []);
  useEffect(() => window.lifehub.on("strip:problem", (text: string) => setError(text)), []);
  useEffect(() => {
    if (!openGroup) return;
    const away = (e: MouseEvent) => { if (!bar.current?.contains(e.target as Node)) setOpenGroup(null); };
    const esc = (e: KeyboardEvent) => { if (e.key === "Escape") setOpenGroup(null); };
    window.addEventListener("mousedown", away);
    window.addEventListener("keydown", esc);
    return () => { window.removeEventListener("mousedown", away); window.removeEventListener("keydown", esc); };
  }, [openGroup]);

  if (!apps?.length && !homeButton) return null;
  const go = async (a: OpenAppInfo) => {
    setError(null);
    setOpenGroup(null);
    try {
      await api.appsActivate({ hwnd: a.hwnd, pid: a.pid });
    } catch (e) {
      setError((e as Error).message);
      setApps(await api.appsList());
    }
  };
  const icon = (a: OpenAppInfo, size: number) => (a.icon ? <img src={a.icon} alt="" width={size} height={size} /> : <span className="strip-dot" style={{ width: size, height: size, fontSize: size * 0.6 }} aria-hidden="true">{a.name[0]?.toUpperCase()}</span>);

  // Backdrop mode: a button at the far end that brings Life Hub in front of everything.
  const home = homeButton ? <button className="strip-home" title="Bring Life Hub in front of everything" onClick={() => api.backdropFront()}>Life Hub</button> : null;

  if (iconsOnly) {
    // One icon per program. With several windows, the icon opens a short list to pick from.
    const groups = new Map<string, OpenAppInfo[]>();
    for (const a of apps ?? []) {
      const k = (a.path ?? a.name).toLowerCase();
      groups.set(k, [...(groups.get(k) ?? []), a]);
    }
    return (
      <nav className="apps-strip icons" aria-label="Open programs" ref={bar} style={minHeight ? { minHeight } : undefined}>
        <div className="strip-items">
          {[...groups].map(([k, wins]) => (
            <div key={k} className="strip-group">
              <button
                className={"strip-icon" + (openGroup === k ? " on" : "")}
                title={wins.length === 1 ? wins[0].title : `${wins[0].name}: ${wins.length} windows`}
                aria-label={wins.length === 1 ? wins[0].title : `${wins[0].name}: ${wins.length} windows`}
                aria-haspopup={wins.length > 1 ? "menu" : undefined}
                aria-expanded={wins.length > 1 ? openGroup === k : undefined}
                onClick={(e) => (wins.length === 1 ? go(wins[0]) : homeButton ? menu(e, wins, true) : setOpenGroup(openGroup === k ? null : k))}
                onContextMenu={(e) => menu(e, wins)}
              >
                {icon(wins[0], 28)}
                {wins.length > 1 && <span className="strip-count" aria-hidden="true">{wins.length}</span>}
              </button>
              {openGroup === k && (
                <div className="strip-menu" role="menu" aria-label={`${wins[0].name} windows`}>
                  {wins.map((w) => <button key={keyOf(w)} role="menuitem" className="strip-menu-item" onClick={() => go(w)}>{w.title}</button>)}
                </div>
              )}
            </div>
          ))}
        </div>
        {error && <span className="strip-error" role="alert">{error}</span>}
        {home}
      </nav>
    );
  }
  return (
    <nav className="apps-strip" aria-label="Open programs" ref={bar} style={minHeight ? { minHeight } : undefined}>
      <span className="strip-label">Open</span>
      <div className="strip-items">
        {(apps ?? []).map((a) => (
          <button key={keyOf(a)} className="strip-app" title={a.title} onClick={() => go(a)} onContextMenu={(e) => menu(e, [a])}>
            {icon(a, 16)}
            <span className="strip-title">{a.title}</span>
          </button>
        ))}
      </div>
      {error && <span className="strip-error" role="alert">{error}</span>}
      {home}
    </nav>
  );
}
