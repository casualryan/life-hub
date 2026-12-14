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
  | { role: "assistant"; content: string; toolCalls?: ToolCall[] }
  | { role: "tool"; toolCallId: string; content: string };

/** The only thing the rest of the app knows about a language model. Swap implementations freely. */
export interface ChatModel {
  complete(messages: LlmMessage[], tools: ToolSpec[]): Promise<{ content: string; toolCalls: ToolCall[] }>;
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

/** Talks to any service that speaks the OpenAI chat-completions format with function tools. */
export class OpenAICompatibleModel implements ChatModel {
  constructor(private cfg: ApiConfig) {}

  async complete(messages: LlmMessage[], tools: ToolSpec[]) {
    const wire = messages.map((m) => {
      if (m.role === "tool") return { role: "tool", tool_call_id: m.toolCallId, content: m.content };
      if (m.role === "assistant" && m.toolCalls?.length) {
        return {
          role: "assistant",
          content: m.content || null,
          tool_calls: m.toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: c.arguments } })),
        };
      }
      return { role: m.role, content: m.content };
    });
    const data = await post(this.cfg, "/chat/completions", {
      model: this.cfg.model,
      messages: wire,
      tools: tools.map((t) => ({ type: "function", function: t })),
    });
    const msg = data?.choices?.[0]?.message;
    if (!msg) throw new Error("The model service returned an empty reply.");
    const toolCalls: ToolCall[] = (msg.tool_calls ?? [])
      .filter((c: any) => c?.function?.name)
      .map((c: any) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments ?? "{}" }));
    return { content: typeof msg.content === "string" ? msg.content : "", toolCalls };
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
