/** Something the user added to an existing memory at a later time. */
export interface ItemNote {
  id: number;
  created_at: string;
  text: string;
  entry_id: number | null;
}

/** A memory connected to another one. */
export interface LinkedItem {
  id: number;
  title: string;
  category: string;
  label: string;
}

export const PROJECT_CATEGORY = "project";

export interface Item {
  notes: ItemNote[];
  id: number;
  created_at: string;
  updated_at: string;
  category: string;
  title: string;
  content: string;
  tags: string[];
  entry_id: number | null;
  archived: boolean;
}

export interface Entry {
  id: number;
  created_at: string;
  source: string;
  text: string;
}

/** A search hit: either an organized item or a raw log entry. */
export interface SearchHit {
  kind: "item" | "entry";
  id: number;
  created_at: string;
  title: string;
  content: string;
  category: string | null;
  tags: string[];
  notes: ItemNote[];
  score: number;
}

/** Something the assistant did, shown to the user under its reply. */
export interface Action {
  type: "saved" | "updated" | "searched" | "listed" | "archived" | "linked" | "plan" | "read" | "focus" | "report";
  summary: string;
  itemId?: number;
  /** Present when this action changed something and can be undone. */
  changeId?: number;
  /** Present when this action is a file plan waiting for (or past) the user's approval. */
  planId?: number;
  /** Present when this action is a report from a member of staff. */
  reportId?: number;
  undone?: boolean;
}

export interface ChatMessage {
  id: number;
  created_at: string;
  role: "user" | "assistant";
  content: string;
  actions: Action[];
  /** Quick replies offered with a question from the assistant. */
  options: string[];
  /** True on the first message of a fresh conversation (Petunia no longer sees the chat before it). */
  startsChat?: boolean;
}

/** What the user is currently looking at, so the assistant can "see" the app. */
export interface UiContext {
  view: string;
  selectedItemId?: number | null;
  searchQuery?: string;
  categoryFilter?: string | null;
  /** On the Files tab: the folder being browsed and the selected file, if any. */
  folder?: string | null;
  selectedFile?: string | null;
}

export interface Place {
  name: string;
  path: string;
  kind: "place" | "pinned" | "drive";
}

/** A tidy-up proposal, described in words the user can judge. */
export interface Suggestion {
  id: number;
  created_at: string;
  kind: "merge" | "category" | "link";
  title: string;
  detail: string[];
  reason: string;
  status: "pending" | "accepted" | "dismissed";
  changeId: number | null;
  undone: boolean;
}

export interface Briefing {
  date: string;
  total: number;
  addedThisWeek: number;
  recent: Item[];
  revisit: Item[];
  projects: { item: Item; linked: number }[];
  pendingSuggestions: number;
}

export interface BackupStatus {
  folder: string;
  count: number;
  latest: string | null;
}

export interface Settings {
  baseUrl: string;
  model: string;
  embeddingModel: string;
  hasApiKey: boolean;
  /** Speech-to-text model used for dictation. Empty = dictation off. */
  dictationModel: string;
  /** The installed version of the app. */
  version: string;
  /** Open Life Hub when Windows starts. */
  startWithWindows: boolean;
  /** What Windows reports: on, off, blocked (switched off in Task Manager), failed, or unavailable (not installed). */
  startStatus: "on" | "off" | "blocked" | "failed" | "unavailable";
  /** The last time Windows started Life Hub at sign-in. */
  lastLoginStart: string | null;
  pingSound: boolean;
  /** Goal nudges stay quiet between these local times ("22:00", "08:00"). */
  quietFrom: string;
  quietTo: string;
  /** The hour of the day (0 to 23) from which goal nudges may come. */
  goalHour: number;
  /** The strip of open programs shows icons only, grouped per program. */
  stripIcons: boolean;
  /** Use Windows' true full-screen mode instead of a borderless window that covers the screen. */
  classicFullscreen: boolean;
  readerAdblock: boolean;
  readerDark: boolean;
  /** Life Hub as the main screen's backdrop (Windows' taskbar hidden, Life Hub behind other windows). */
  backdrop: boolean;
  /** Height Windows keeps free for its taskbar at the bottom of the main screen. */
  backdropGap: number;
  backdropProblem: string | null;
  /** While backdrop mode is on trial: when it reverts by itself (ms since 1970) unless confirmed. */
  backdropTrialEnds: number | null;
  /** Keyboard shortcut that shows or hides Life Hub from anywhere. Empty = off. */
  toggleHotkey: string;
  /** Keyboard shortcut that opens the quick-capture box from anywhere. Empty = off. */
  captureHotkey: string;
  /** Set when a shortcut could not be claimed (another program has it, or it is misspelled). */
  hotkeyProblem: string | null;
}
