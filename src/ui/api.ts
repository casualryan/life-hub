import type { Action, ChatMessage, Entry, Item, SearchHit, Settings, UiContext } from "../core/types.ts";

declare global {
  interface Window {
    lifehub: { invoke(channel: string, ...args: unknown[]): Promise<{ ok: true; value: any } | { ok: false; error: string }> };
  }
}

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = await window.lifehub.invoke(channel, ...args);
  if (!res.ok) throw new Error(res.error);
  return res.value as T;
}

export const api = {
  send: (text: string, ui: UiContext) => call<{ user: ChatMessage; assistant: ChatMessage }>("chat:send", text, ui),
  history: () => call<ChatMessage[]>("chat:history"),
  list: (category: string | null) => call<Item[]>("memory:list", { category, limit: 300 }),
  search: (query: string, category: string | null) => call<{ hits: SearchHit[]; semanticError: string | null }>("memory:search", query, { category, limit: 30 }),
  categories: () => call<{ category: string; count: number }[]>("memory:categories"),
  get: (id: number) => call<{ item: Item; original: Entry | null } | null>("memory:get", id),
  update: (id: number, patch: Partial<Pick<Item, "category" | "title" | "content" | "tags">>) => call<Item>("memory:update", id, patch),
  archive: (id: number) => call<Item>("memory:archive", id, true),
  getSettings: () => call<Settings>("settings:get"),
  setSettings: (s: Partial<Settings> & { apiKey?: string }) => call<Settings>("settings:set", s),
  testConnection: () => call<string>("settings:test"),
  win: (action: "minimize" | "toggleFullscreen" | "close") => call<void>(`window:${action}`),
};

export type { Action, ChatMessage, Entry, Item, SearchHit, Settings, UiContext };
