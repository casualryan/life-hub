import { useEffect, useRef, useState } from "react";
import { api } from "./api.ts";
import { friendly } from "./util.ts";

const MAX_SECONDS = 180;

/** A microphone button: click to start, click again to stop; the spoken words arrive as text. */
export function MicButton({ onText, onError }: { onText: (text: string) => void; onError: (message: string | null) => void }) {
  const [state, setState] = useState<"idle" | "listening" | "working">("idle");
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const cancelled = useRef(false);

  useEffect(() => {
    if (state !== "listening") return;
    setSeconds(0);
    const t = setInterval(() => setSeconds((s) => {
      if (s + 1 >= MAX_SECONDS) recorder.current?.stop();
      return s + 1;
    }), 1000);
    return () => clearInterval(t);
  }, [state]);

  useEffect(() => () => {
    cancelled.current = true;
    recorder.current?.stop();
  }, []);

  const start = async () => {
    onError(null);
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      onError("Life Hub couldn't use a microphone. Check that one is plugged in, and that Windows Settings → Privacy & security → Microphone allows desktop apps.");
      return;
    }
    const rec = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    rec.onstop = async () => {
      stream.getTracks().forEach((t) => t.stop());
      recorder.current = null;
      if (cancelled.current) return;
      setState("working");
      try {
        const blob = new Blob(chunks, { type: rec.mimeType });
        const text = await api.transcribe(new Uint8Array(await blob.arrayBuffer()), rec.mimeType);
        if (text) onText(text);
        else onError("I didn't catch any words. Try again a little closer to the microphone.");
      } catch (e) {
        const msg = (e as Error).message;
        onError(msg.includes("NOT_CONFIGURED") ? "Dictation needs your API key. Add it in Settings → Open API settings." : friendly(msg).replace(/ What you typed.*$/, ""));
      }
      setState("idle");
    };
    recorder.current = rec;
    rec.start();
    setState("listening");
  };

  return (
    <button
      type="button"
      className={"mic " + state}
      disabled={state === "working"}
      aria-label={state === "listening" ? "Stop dictation" : "Dictate"}
      title={state === "listening" ? "Click to stop" : "Dictate (speak instead of typing)"}
      onClick={() => (state === "listening" ? recorder.current?.stop() : void start())}
    >
      <svg aria-hidden="true" viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
        <rect x="7.2" y="2.5" width="5.6" height="9.5" rx="2.8" fill={state === "listening" ? "currentColor" : "none"} />
        <path d="M4.5 9.5a5.5 5.5 0 0 0 11 0M10 15v2.5" />
      </svg>
      {state === "listening" && <span>Listening… {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")} · click to stop</span>}
      {state === "working" && <span>Writing it down…</span>}
    </button>
  );
}

/** Appends dictated words to whatever is already typed. */
export const addWords = (existing: string, spoken: string) => (existing.trim() ? existing.replace(/\s*$/, " ") + spoken : spoken);
