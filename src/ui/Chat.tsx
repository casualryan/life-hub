import { Fragment, useEffect, useRef, useState } from "react";
import { api, type Action, type ChatMessage, type FilePlan, type UiContext } from "./api.ts";
import { friendly } from "./util.ts";
import { addWords, MicButton } from "./Dictation.tsx";
import { ReportCard } from "./Staff.tsx";
import { Rich } from "./Rich.tsx";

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
  const [custom, setCustom] = useState<string | null>(null); // the "Custom" answer field, when open
  const bottom = useRef<HTMLDivElement>(null);

  // Reloaded whenever data changes, so "undone" marks stay accurate.
  useEffect(() => {
    api.history().then(setMessages);
  }, [props.version]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [messages.length, pending, error]);

  const [fresh, setFresh] = useState(false); // "New chat" was pressed and nothing has been said since
  const send = async (quick?: string) => {
    const t = (quick ?? text).trim();
    if (!t || pending) return;
    if (quick === undefined) setText("");
    setCustom(null);
    setError(null);
    setPending(t);
    setFresh(false);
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
      <div className="chat-head">
        <span className="avatar" aria-hidden="true">P</span>
        <div><div className="chat-name">Petunia</div><div className="chat-sees">Sees the {props.ui.view === "project" ? "open project" : props.ui.view === "tidy" ? "tidy-up page" : `${props.ui.view} tab`}</div></div>
        <span className="spacer" />
        <button
          className="ghost outlined new-chat"
          title="Start fresh: Petunia stops looking at the chat so far. Her memories are not affected."
          disabled={!!pending || messages.length === 0 || fresh}
          onClick={async () => { await api.newChat(); setFresh(true); setMessages(await api.history()); }}
        >New chat</button>
      </div>
      <div className="messages">
        {messages.length === 0 && !pending && (
          <div className="empty">
            I'm Petunia. Tell me things to remember, or ask about something you told me before.
            <br /><br />Try: “I have a story idea about…” or “What was my idea about…?”
          </div>
        )}
        {messages.map((m, index) => (
          <Fragment key={m.id}>
          {m.startsChat && <div className="chat-divider" role="separator">New chat</div>}
          <div className={"msg " + m.role}>
            {m.role === "assistant" ? <Rich className="bubble" text={m.content} /> : <div className="bubble">{m.content}</div>}
            {m.options.length > 0 && index === messages.length - 1 && !pending && (
              <div className="options">
                {m.options.map((o) => <button key={o} className="option" onClick={() => send(o)}>{o}</button>)}
                {custom === null ? (
                  <button className="option custom" onClick={() => setCustom("")}>Custom</button>
                ) : (
                  <input
                    className="option-input" autoFocus aria-label="Custom answer" placeholder="Type your answer, then Enter" value={custom}
                    onChange={(e) => setCustom(e.target.value)}
                    onKeyDown={(e) => { if (e.key === "Enter") void send(custom); if (e.key === "Escape") setCustom(null); }}
                  />
                )}
              </div>
            )}
            {m.actions.filter((a) => a.planId).map((a) => <PlanCard key={a.planId} id={a.planId!} version={props.version} onChanged={props.onDataChanged} />)}
            {m.actions.filter((a) => a.reportId).map((a) => <ReportCard key={a.reportId} id={a.reportId!} title={a.summary} />)}
            {m.actions.filter((a) => !a.planId && !a.reportId).map((a, i) => (
              <div key={i} className={"action" + (a.undone ? " undone" : "")}>
                {a.itemId && !a.undone ? <button className="link" onClick={() => props.onOpenItem(a.itemId!)}>{a.summary}</button> : <span>{a.summary}</span>}
                {a.changeId && (a.undone ? <span className="undone-tag">Undone</span> : <button className="undo" onClick={() => undo(a)}>Undo</button>)}
              </div>
            ))}
          </div>
          </Fragment>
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
        {fresh && messages.length > 0 && <div className="chat-divider" role="separator">New chat</div>}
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
        <div className="composer-row">
          <MicButton onText={(t) => setText((cur) => addWords(cur, t))} onError={setError} />
          <button className="primary" onClick={() => send()} disabled={!text.trim() || !!pending}>Send</button>
        </div>
      </div>
    </aside>
  );
}

const fileName = (p: string) => p.split(/[\\/]/).filter(Boolean).pop() ?? p;
const folderOf = (p: string) => p.slice(0, Math.max(0, p.length - fileName(p).length - 1)) || p;

/** A file plan from Petunia: nothing happens until Approve is pressed. */
function PlanCard({ id, version, onChanged }: { id: number; version: number; onChanged: () => void }) {
  const [plan, setPlan] = useState<FilePlan | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.plan(id).then(setPlan);
  }, [id, version]);

  // The card appears a moment after the message, so bring a waiting plan into view.
  const el = useRef<HTMLDivElement>(null);
  const loaded = plan !== null;
  useEffect(() => {
    if (plan?.status === "pending") el.current?.scrollIntoView({ block: "end" });
  }, [loaded]);

  if (!plan) return null;
  const act = async (fn: (id: number) => Promise<FilePlan>) => {
    setBusy(true);
    setError(null);
    try {
      setPlan(await fn(id));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
    onChanged();
  };
  const ran = plan.status === "done" || plan.status === "partial";
  const status = { pending: "Waiting for your approval", done: "Done", partial: `Stopped after ${plan.completed} of ${plan.operations.length} steps`, cancelled: "Cancelled, nothing was changed", undone: "Undone" }[plan.status];

  return (
    <div ref={el} className={"plan " + plan.status} aria-label="File plan">
      <div className="plan-title">{plan.summary}</div>
      <ol className="plan-steps">
        {plan.operations.map((op, i) => (
          <li key={i} className={ran && i >= plan.completed ? "skipped" : ""}>
            {op.type === "create_folder" && <><b>New folder</b> {fileName(op.path)} <span className="where">in {folderOf(op.path)}</span></>}
            {op.type === "move" && (folderOf(op.from) === folderOf(op.to)
              ? <><b>Rename</b> {fileName(op.from)} <span className="where">to</span> {fileName(op.to)}</>
              : <><b>Move</b> {fileName(op.from)}{fileName(op.from) !== fileName(op.to) && <> <span className="where">as</span> {fileName(op.to)}</>} <span className="where">to {folderOf(op.to)}</span></>)}
            {op.type === "trash" && <><b>Recycle Bin</b> {fileName(op.path)} <span className="where">from {folderOf(op.path)}</span></>}
          </li>
        ))}
      </ol>
      <div className="plan-status" role="status">{status}</div>
      {plan.problem && <div className="error">{plan.problem}</div>}
      {plan.undoNote && <div className="note">{plan.undoNote}</div>}
      {error && <div className="error" role="alert">{error}</div>}
      {plan.status === "pending" && (
        <div className="row">
          <button className="primary" disabled={busy} onClick={() => act(api.planApprove)}>{busy ? "Working…" : "Approve"}</button>
          <button className="ghost outlined" disabled={busy} onClick={() => act(api.planCancel)}>Cancel</button>
        </div>
      )}
      {ran && <div className="row"><button className="ghost outlined" disabled={busy} onClick={() => act(api.planUndo)}>Undo</button></div>}
    </div>
  );
}
