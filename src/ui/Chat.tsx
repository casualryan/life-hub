import { useEffect, useRef, useState } from "react";
import { api, type Action, type ChatMessage, type UiContext } from "./api.ts";
import { friendly } from "./util.ts";

interface Props {
  ui: UiContext;
  version: number;
  onDataChanged: () => void;
  onOpenItem: (id: number) => void;
  onOpenSettings: () => void;
}

export function Chat(props: Props) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [text, setText] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  // Reloaded whenever data changes, so "undone" marks stay accurate.
  useEffect(() => {
    api.history().then(setMessages);
  }, [props.version]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length, pending, error]);

  const send = async () => {
    const t = text.trim();
    if (!t || pending) return;
    setText("");
    setError(null);
    setPending(t);
    try {
      await api.send(t, props.ui);
    } catch (e) {
      // The words were logged before the model was contacted.
      setError(friendly((e as Error).message));
    } finally {
      setMessages(await api.history());
      setPending(null);
      props.onDataChanged();
    }
  };

  const undo = async (a: Action) => {
    try {
      await api.undo(a.changeId!);
    } catch (e) {
      setError((e as Error).message);
    }
    props.onDataChanged();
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
            {m.actions.map((a, i) => (
              <div key={i} className={"action" + (a.undone ? " undone" : "")}>
                {a.itemId && !a.undone ? <button className="link" onClick={() => props.onOpenItem(a.itemId!)}>{a.summary}</button> : <span>{a.summary}</span>}
                {a.changeId && (a.undone ? <span className="undone-tag">Undone</span> : <button className="undo" onClick={() => undo(a)}>Undo</button>)}
              </div>
            ))}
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
