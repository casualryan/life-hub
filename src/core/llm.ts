import type { Embedder } from "./memory.ts";

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: string; // JSON text
}

export type LlmMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; toolCalls?: ToolCall[]; raw?: unknown[] }
  | { role: "tool"; toolCallId: string; content: string };

/** The only thing the rest of the app knows about a language model. Swap implementations freely. */
export interface ChatModel {
  /** `raw` is the provider's own record of the reply; hand it back on the assistant message for the next step. */
  complete(messages: LlmMessage[], tools: ToolSpec[], opts?: CompleteOptions): Promise<{ content: string; toolCalls: ToolCall[]; raw?: unknown[]; sources?: WebSource[] }>;
}

export interface CompleteOptions {
  /** Let the model search the web itself (the provider runs the searches). */
  webSearch?: boolean;
}
/** A web page the model cited. */
export interface WebSource {
  url: string;
  title: string;
}

export interface ApiConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

async function post(cfg: ApiConfig, path: string, body: unknown): Promise<any> {
  const res = await fetch(cfg.baseUrl.replace(/\/+$/, "") + path, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${cfg.apiKey}` },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 400);
    try {
      detail = JSON.parse(text)?.error?.message ?? detail;
    } catch {}
    throw new Error(`The model service answered ${res.status}: ${detail}`);
  }
  return JSON.parse(text);
}

/**
 * Talks to the OpenAI Responses API (POST /responses) with function tools.
 * Within one turn, the model's own output items (reasoning included) are
 * replayed verbatim, which is what reasoning models require between tool calls.
 */
export class OpenAIResponsesModel implements ChatModel {
  constructor(private cfg: ApiConfig) {}

  async complete(messages: LlmMessage[], tools: ToolSpec[], opts: CompleteOptions = {}) {
    const instructions = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n\n");
    const input: unknown[] = [];
    for (const m of messages) {
      if (m.role === "system") continue;
      if (m.role === "tool") input.push({ type: "function_call_output", call_id: m.toolCallId, output: m.content });
      else if (m.role === "assistant" && m.raw) input.push(...m.raw);
      else if (m.role === "assistant" && m.toolCalls?.length) {
        if (m.content) input.push({ role: "assistant", content: m.content });
        for (const c of m.toolCalls) input.push({ type: "function_call", call_id: c.id, name: c.name, arguments: c.arguments });
      } else input.push({ role: m.role, content: m.content });
    }
    const data = await post(this.cfg, "/responses", {
      model: this.cfg.model,
      ...(instructions ? { instructions } : {}),
      input,
      ...(tools.length || opts.webSearch
        ? { tools: [...(opts.webSearch ? [{ type: "web_search" }] : []), ...tools.map((t) => ({ type: "function", name: t.name, description: t.description, parameters: t.parameters, strict: false }))] }
        : {}),
    });
    const output: any[] = Array.isArray(data?.output) ? data.output : [];
    if (!output.length) throw new Error(data?.error?.message ?? "The model service returned an empty reply.");
    const toolCalls: ToolCall[] = output
      .filter((o) => o?.type === "function_call" && o.name)
      .map((o) => ({ id: o.call_id, name: o.name, arguments: o.arguments ?? "{}" }));
    const content = output
      .filter((o) => o?.type === "message")
      .flatMap((o) => o.content ?? [])
      .filter((part: any) => part?.type === "output_text")
      .map((part: any) => part.text)
      .join("");
    const sources: WebSource[] = [];
    for (const o of output) {
      if (o?.type !== "message") continue;
      for (const part of o.content ?? []) {
        for (const a of part?.annotations ?? []) {
          if (a?.type === "url_citation" && /^https?:/.test(a.url ?? "") && !sources.some((s) => s.url === a.url)) sources.push({ url: a.url, title: String(a.title ?? a.url) });
        }
      }
    }
    return { content, toolCalls, raw: output, sources };
  }
}

export class OpenAICompatibleEmbedder implements Embedder {
  readonly model: string;
  constructor(private cfg: ApiConfig) {
    this.model = cfg.model;
  }
  async embed(texts: string[]): Promise<Float32Array[]> {
    const data = await post(this.cfg, "/embeddings", { model: this.cfg.model, input: texts });
    const rows = [...(data?.data ?? [])].sort((a: any, b: any) => a.index - b.index);
    if (rows.length !== texts.length) throw new Error("The embedding service returned the wrong number of vectors.");
    return rows.map((r: any) => Float32Array.from(r.embedding));
  }
}

/** Turns a short voice recording into text with the provider's speech-to-text model. */
export async function transcribe(cfg: ApiConfig, audio: Uint8Array, mimeType: string): Promise<string> {
  if (audio.byteLength < 800) throw new Error("That recording was too short to hear anything.");
  if (audio.byteLength > 24 * 1024 * 1024) throw new Error("That recording is too long. Keep dictation under a few minutes.");
  const form = new FormData();
  const ext = /mp4|m4a/.test(mimeType) ? "mp4" : /ogg/.test(mimeType) ? "ogg" : /wav/.test(mimeType) ? "wav" : "webm";
  form.append("file", new Blob([audio as unknown as BlobPart], { type: mimeType.split(";")[0] || "audio/webm" }), `dictation.${ext}`);
  form.append("model", cfg.model);
  const res = await fetch(cfg.baseUrl.replace(/\/+$/, "") + "/audio/transcriptions", { method: "POST", headers: { authorization: `Bearer ${cfg.apiKey}` }, body: form });
  const text = await res.text();
  if (!res.ok) {
    let detail = text.slice(0, 300);
    try {
      detail = JSON.parse(text)?.error?.message ?? detail;
    } catch {}
    throw new Error(`The dictation service answered with an error (${res.status}): ${detail}`);
  }
  let out: unknown;
  try {
    out = JSON.parse(text)?.text;
  } catch {
    out = text;
  }
  return String(out ?? "").trim();
}
