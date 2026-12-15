import { useEffect, useRef, useState } from "react";
import { api, type ChatMessage } from "./api.ts";
import { addWords, MicButton } from "./Dictation.tsx";
import { Rich } from "./Rich.tsx";
import { friendly } from "./util.ts";

/** The quick-capture box: a tiny always-on-top window for telling Petunia something from anywhere. */
export function Capture() {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [reply, setReply] = useState<ChatMessage | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    document.body.classList.add("capture-body");
    document.title = "Quick capture";
    box.current?.focus();
    // Each time the box is summoned it starts fresh.
    return window.lifehub.on("capture:shown", () => {
      setReply(null);
      setError(null);
      box.current?.focus();
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") void api.captureHide();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const send = async (quick?: string) => {
    const t = (quick ?? text).trim();
    if (!t || busy) return;
    setBusy(true);
    setError(null);
    setReply(null);
    try {
      const out = await api.captureSend(t);
      setReply(out.assistant);
      setText("");
    } catch (e) {
      const msg = (e as Error).message;
      setError(msg.includes("NOT_CONFIGURED") ? "Petunia isn't set up yet. Open Life Hub and add your API key in Settings. Your note was still saved." : `${friendly(msg)} Your note was still saved in Life Hub.`);
    }
    setBusy(false);
    box.current?.focus();
  };

  return (
    <div className="capture">
      <div className="capture-head">
        <span className="avatar small">P</span>
        <span>Tell Petunia</span>
        <span className="spacer" />
        <MicButton onText={(t) => setText((cur) => addWords(cur, t))} onError={setError} />
        <button className="ghost" onClick={() => api.captureOpenHub()}>Open Life Hub</button>
        <button className="ghost" aria-label="Close" onClick={() => api.captureHide()}>Esc</button>
      </div>
      <textarea
        ref={box}
        value={text}
        aria-label="Quick capture"
        placeholder="An idea, a reminder, a question…  (Enter to send)"
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            void send();
          }
        }}
      />
      <div className="capture-out" role="status">
        {busy && <span className="dim">Petunia is thinking…</span>}
        {error && <div className="error">{error}</div>}
        {reply && (
          <>
            <Rich className="capture-reply" text={reply.content} />
            {reply.actions.filter((a) => !a.planId && a.type !== "listed" && a.type !== "read").map((a, i) => <div key={i} className="action">{a.summary}</div>)}
            {reply.actions.some((a) => a.planId) && <div className="action">A file plan is waiting for your approval in Life Hub.</div>}
            {reply.options.length > 0 && (
              <div className="options">{reply.options.map((o) => <button key={o} className="option" onClick={() => send(o)}>{o}</button>)}</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
