/** Something the user added to an existing memory at a later time. */
export interface ItemNote {
  id: number;
  created_at: string;
  text: string;
  entry_id: number | null;
}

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
  type: "saved" | "updated" | "searched" | "listed" | "archived";
  summary: string;
  itemId?: number;
}

export interface ChatMessage {
  id: number;
  created_at: string;
  role: "user" | "assistant";
  content: string;
  actions: Action[];
}

/** What the user is currently looking at, so the assistant can "see" the app. */
export interface UiContext {
  view: string;
  selectedItemId?: number | null;
  searchQuery?: string;
  categoryFilter?: string | null;
}

export interface Settings {
  baseUrl: string;
  model: string;
  embeddingModel: string;
  hasApiKey: boolean;
}
