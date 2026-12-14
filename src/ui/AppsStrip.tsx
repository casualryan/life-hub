import { useEffect, useState } from "react";
import { api, type OpenAppInfo } from "./api.ts";

/** A slim bar of the programs that are open in Windows; click one to switch to it. */
export function AppsStrip() {
  const [apps, setApps] = useState<OpenAppInfo[] | null>(null);
  const [error, setError] = useState<string | null>(null);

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
  }, []);

  if (!apps?.length) return null;
  const go = async (a: OpenAppInfo) => {
    setError(null);
    try {
      await api.appsActivate(a.pid);
    } catch (e) {
      setError((e as Error).message);
      setApps(await api.appsList());
    }
  };
  return (
    <nav className="apps-strip" aria-label="Open programs">
      <span className="strip-label">Open</span>
      <div className="strip-items">
        {apps.map((a) => (
          <button key={a.pid} className="strip-app" title={a.title} onClick={() => go(a)}>
            {a.icon ? <img src={a.icon} alt="" width="16" height="16" /> : <span className="strip-dot" aria-hidden="true">{a.name[0]?.toUpperCase()}</span>}
            <span className="strip-title">{a.title}</span>
          </button>
        ))}
      </div>
      {error && <span className="strip-error" role="alert">{error}</span>}
    </nav>
  );
}
