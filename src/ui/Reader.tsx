import { useEffect, useRef, useState } from "react";
import { api, type ReaderState } from "./api.ts";

/**
 * A web page shown inside Life Hub. The page itself is drawn by a separate, locked-down
 * web view that the app lays over the empty frame below; this component is the frame and its buttons.
 */
export function Reader() {
  const [state, setState] = useState<ReaderState | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const frame = useRef<HTMLDivElement>(null);

  useEffect(() => window.lifehub.on("reader:state", (s: ReaderState | null, p: string | null) => { setState(s); setProblem(s ? p : null); }), []);

  const open = state !== null;
  useEffect(() => {
    if (!open || !frame.current) return;
    const el = frame.current;
    const place = () => {
      const r = el.getBoundingClientRect();
      void api.readerBounds({ x: r.left, y: r.top, width: r.width, height: r.height });
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(el);
    window.addEventListener("resize", place);
    return () => { watch.disconnect(); window.removeEventListener("resize", place); };
  }, [open]);

  if (!state) return null;
  return (
    <div className="reader-backdrop" role="dialog" aria-label="Reader" onKeyDown={(e) => { if (e.key === "Escape") void api.readerDo("close"); }}>
      <div className="reader">
        <div className="reader-bar">
          <button className="ghost icon" aria-label="Back" title="Back" disabled={!state.canGoBack} onClick={() => api.readerDo("back")}>←</button>
          <button className="ghost icon" aria-label="Forward" title="Forward" disabled={!state.canGoForward} onClick={() => api.readerDo("forward")}>→</button>
          <button className="ghost icon" aria-label="Reload" title="Reload" onClick={() => api.readerDo("reload")}>↻</button>
          <div className="reader-title" title={state.url}>
            <b>{state.host || "Loading…"}</b>{state.title && state.title !== state.url ? <span> · {state.title}</span> : null}{state.loading ? <span className="reader-loading"> · loading…</span> : null}
          </div>
          {state.adblock === "on" && <span className="reader-blocked" title="Requests to ad and tracking servers that were refused on this page">{state.blocked} blocked</span>}
          {state.adblock === "failed" && <span className="reader-blocked warn" title="The ad-blocking rules could not be downloaded. Life Hub will try again next time.">Ad blocking unavailable</span>}
          <button className="ghost outlined" onClick={() => api.readerDo("external")}>Open in browser</button>
          <button className="primary" autoFocus onClick={() => api.readerDo("close")}>Close</button>
        </div>
        {problem && <div className="error reader-problem" role="alert">{problem}</div>}
        <div className="reader-frame" ref={frame} />
      </div>
    </div>
  );
}
