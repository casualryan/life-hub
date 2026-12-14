import type { Action, BackupStatus, Briefing, ChatMessage, Entry, Item, LinkedItem, SearchHit, Settings, Suggestion, UiContext } from "../core/types.ts";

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
  get: (id: number) => call<{ item: Item; original: Entry | null; links: LinkedItem[] } | null>("memory:get", id),
  linked: (id: number) => call<Item[]>("memory:linked", id),
  removeLink: (a: number, b: number) => call<boolean>("links:remove", a, b),
  createProject: (name: string) => call<Item>("projects:create", name),
  undo: (changeId: number) => call<void>("change:undo", changeId),
  tidyList: () => call<{ suggestions: Suggestion[]; lastRun: string | null }>("tidy:list"),
  tidyRun: () => call<number>("tidy:run"),
  tidyAccept: (id: number) => call<void>("tidy:accept", id),
  tidyDismiss: (id: number) => call<void>("tidy:dismiss", id),
  backupStatus: () => call<BackupStatus>("backup:status"),
  backupNow: () => call<BackupStatus>("backup:now"),
  backupExport: () => call<{ folder: string; count: number }>("backup:export"),
  backupOpen: () => call<string>("backup:open"),
  backupChoose: () => call<BackupStatus>("backup:choose"),
  briefing: () => call<Briefing>("briefing:get"),
  briefingNote: () => call<string>("briefing:note"),
  update: (id: number, patch: Partial<Pick<Item, "category" | "title" | "content" | "tags">>) => call<Item>("memory:update", id, patch),
  archive: (id: number) => call<Item>("memory:archive", id, true),
  getSettings: () => call<Settings>("settings:get"),
  setSettings: (s: Partial<Settings> & { apiKey?: string }) => call<Settings>("settings:set", s),
  testConnection: () => call<string>("settings:test"),
  win: (action: "minimize" | "toggleFullscreen" | "close") => call<void>(`window:${action}`),
};

export type { Action, BackupStatus, Briefing, ChatMessage, Entry, Item, LinkedItem, SearchHit, Settings, Suggestion, UiContext };
export const PROJECT = "project";
