import type { Db } from "./db.ts";
import type { Entry, Item, ItemNote, LinkedItem, SearchHit } from "./types.ts";

export interface Embedder {
  readonly model: string;
  embed(texts: string[]): Promise<Float32Array[]>;
}

/** Semantic matches weaker than this are treated as unrelated. */
const MIN_SIMILARITY = 0.25;
const RRF_K = 60;

const STOPWORDS = new Set(
  "a an and are as at be but by did do does for from had has have how i in is it me my of on or so that the this to was we were what when where which who why with you your about any there their them then than".split(" "),
);

function now(): string {
  return new Date().toISOString();
}

function toBlob(v: Float32Array): Uint8Array {
  return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
}

function fromBlob(b: Uint8Array): Float32Array {
  return new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
}

function cosine(a: Float32Array, b: Float32Array): number {
  if (a.length !== b.length) return 0;
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Turns free text into a safe FTS5 query: each meaningful word, OR-ed together. */
export function ftsQuery(text: string): string | null {
  const words = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const meaningful = words.filter((w) => !STOPWORDS.has(w));
  const use = meaningful.length ? meaningful : words;
  if (!use.length) return null;
  return [...new Set(use)].map((w) => `"${w}"`).join(" OR ");
}

/** Everything about an item that should be findable by search. */
function itemText(item: Item): string {
  return [item.title, item.content, ...item.notes.map((n) => n.text), `${item.category} ${item.tags.join(" ")}`].join("\n");
}

function rowToItem(r: any, notes: ItemNote[]): Item {
  return {
    notes,
    id: r.id,
    created_at: r.created_at,
    updated_at: r.updated_at,
    category: r.category,
    title: r.title,
    content: r.content,
    tags: JSON.parse(r.tags),
    entry_id: r.entry_id ?? null,
    archived: !!r.archived,
  };
}

export function normalizeCategory(c: string): string {
  return c.trim().toLowerCase().replace(/\s+/g, " ") || "note";
}

export class Memory {
  /** Set when the last embedding call failed, so the UI can say search is keyword-only. */
  lastEmbeddingError: string | null = null;

  constructor(private db: Db, private getEmbedder: () => Embedder | null = () => null) {}

  // ---- raw log -----------------------------------------------------------

  /** Records what the user said, verbatim. This is the safety net: it is never modified. */
  async logEntry(text: string, source = "chat"): Promise<Entry> {
    const created_at = now();
    const res = this.db.prepare("INSERT INTO entries(created_at, source, text) VALUES(?, ?, ?)").run(created_at, source, text);
    const id = Number(res.lastInsertRowid);
    this.db.prepare("INSERT INTO search_fts(title, content, tags, kind, ref_id) VALUES('', ?, '', 'entry', ?)").run(text, id);
    await this.indexEmbedding("entry", id, text);
    return { id, created_at, source, text };
  }

  getEntry(id: number): Entry | null {
    return (this.db.prepare("SELECT * FROM entries WHERE id = ?").get(id) as Entry | undefined) ?? null;
  }

  // ---- organized items ---------------------------------------------------

  async saveItem(input: { category: string; title: string; content: string; tags?: string[]; entryId?: number | null }): Promise<Item> {
    const t = now();
    const tags = (input.tags ?? []).map((x) => x.trim().toLowerCase()).filter(Boolean);
    const res = this.db
      .prepare("INSERT INTO items(created_at, updated_at, category, title, content, tags, entry_id) VALUES(?, ?, ?, ?, ?, ?, ?)")
      .run(t, t, normalizeCategory(input.category), input.title.trim(), (input.content ?? "").trim(), JSON.stringify(tags), input.entryId ?? null);
    const item = this.getItem(Number(res.lastInsertRowid))!;
    await this.reindexItem(item);
    return item;
  }

  async updateItem(id: number, patch: { category?: string; title?: string; content?: string; tags?: string[] }): Promise<Item | null> {
    const cur = this.getItem(id);
    if (!cur) return null;
    const next = {
      category: patch.category !== undefined ? normalizeCategory(patch.category) : cur.category,
      title: patch.title?.trim() ?? cur.title,
      content: patch.content?.trim() ?? cur.content,
      tags: patch.tags ? patch.tags.map((x) => x.trim().toLowerCase()).filter(Boolean) : cur.tags,
    };
    this.db
      .prepare("UPDATE items SET category = ?, title = ?, content = ?, tags = ?, updated_at = ? WHERE id = ?")
      .run(next.category, next.title, next.content, JSON.stringify(next.tags), now(), id);
    const item = this.getItem(id)!;
    await this.reindexItem(item);
    return item;
  }

  /** Attaches new information to an existing memory without rewriting what was there. */
  async addNote(itemId: number, text: string, entryId?: number | null): Promise<Item | null> {
    if (!this.getItem(itemId)) return null;
    this.insertNote(itemId, text, entryId ?? null, now());
    return this.touch(itemId);
  }

  private insertNote(itemId: number, text: string, entryId: number | null, createdAt: string): number {
    const res = this.db.prepare("INSERT INTO item_notes(item_id, created_at, text, entry_id) VALUES(?, ?, ?, ?)").run(itemId, createdAt, text.trim(), entryId);
    return Number(res.lastInsertRowid);
  }

  /** Marks an item as just changed and refreshes its search index. */
  private async touch(itemId: number): Promise<Item> {
    this.db.prepare("UPDATE items SET updated_at = ? WHERE id = ?").run(now(), itemId);
    const item = this.getItem(itemId)!;
    await this.reindexItem(item);
    return item;
  }

  /** Removes later additions again (used by undo). The user's words stay in the log. */
  async deleteNotes(noteIds: number[]): Promise<void> {
    const touched = new Set<number>();
    for (const id of noteIds) {
      const row = this.db.prepare("SELECT item_id FROM item_notes WHERE id = ?").get(id) as { item_id: number } | undefined;
      if (!row) continue;
      this.db.prepare("DELETE FROM item_notes WHERE id = ?").run(id);
      touched.add(row.item_id);
    }
    for (const itemId of touched) await this.touch(itemId);
  }

  // ---- links ---------------------------------------------------------------

  /** Connects two memories. Returns false if they were already connected or cannot be. */
  link(a: number, b: number, label = ""): boolean {
    if (a === b || !this.getItem(a) || !this.getItem(b)) return false;
    const [x, y] = a < b ? [a, b] : [b, a];
    const res = this.db.prepare("INSERT OR IGNORE INTO links(a_id, b_id, label, created_at) VALUES(?, ?, ?, ?)").run(x, y, label.trim(), now());
    return Number(res.changes) > 0;
  }

  /** Removes a connection. Returns its label if there was one to remove, otherwise null. */
  unlink(a: number, b: number): string | null {
    const [x, y] = a < b ? [a, b] : [b, a];
    const row = this.db.prepare("SELECT label FROM links WHERE a_id = ? AND b_id = ?").get(x, y) as { label: string } | undefined;
    if (!row) return null;
    this.db.prepare("DELETE FROM links WHERE a_id = ? AND b_id = ?").run(x, y);
    return row.label;
  }

  /** The non-archived memories connected to this one. */
  linksOf(id: number): LinkedItem[] {
    return this.db
      .prepare(
        `SELECT i.id, i.title, i.category, l.label FROM links l
           JOIN items i ON i.id = CASE WHEN l.a_id = ? THEN l.b_id ELSE l.a_id END
         WHERE (l.a_id = ? OR l.b_id = ?) AND i.archived = 0
         ORDER BY i.category, i.title`,
      )
      .all(id, id, id) as unknown as LinkedItem[];
  }

  /**
   * Folds other memories into one: their text and later additions become dated
   * additions on the kept memory, their connections carry over, and they are
   * archived (not destroyed). Returns what was done so it can be undone.
   */
  async merge(keepId: number, otherIds: number[]): Promise<{ keepId: number; mergedIds: number[]; noteIds: number[]; linkPairs: [number, number][] }> {
    const keep = this.getItem(keepId);
    if (!keep || keep.archived) throw new Error("The memory to keep no longer exists.");
    const mergedIds: number[] = [], noteIds: number[] = [], linkPairs: [number, number][] = [];
    for (const id of otherIds) {
      const m = this.getItem(id);
      if (!m || m.archived || id === keepId) continue;
      noteIds.push(this.insertNote(keepId, `${m.title}: ${m.content}`, m.entry_id, m.created_at));
      for (const n of m.notes) noteIds.push(this.insertNote(keepId, n.text, n.entry_id, n.created_at));
      for (const l of this.linksOf(id)) if (this.link(keepId, l.id, l.label)) linkPairs.push([keepId, l.id]);
      this.setArchived(id, true);
      mergedIds.push(id);
    }
    if (!mergedIds.length) throw new Error("The memories to merge no longer exist.");
    await this.touch(keepId);
    return { keepId, mergedIds, noteIds, linkPairs };
  }

  /** Hides an item from lists and search. Nothing is ever hard-deleted. */
  setArchived(id: number, archived: boolean): Item | null {
    this.db.prepare("UPDATE items SET archived = ?, updated_at = ? WHERE id = ?").run(archived ? 1 : 0, now(), id);
    return this.getItem(id);
  }

  getItem(id: number): Item | null {
    const r = this.db.prepare("SELECT * FROM items WHERE id = ?").get(id);
    return r ? this.withNotes(r) : null;
  }

  private withNotes(r: any): Item {
    const notes = this.db.prepare("SELECT id, created_at, text, entry_id FROM item_notes WHERE item_id = ? ORDER BY id").all(r.id) as unknown as ItemNote[];
    return rowToItem(r, notes);
  }

  listItems(opts: { category?: string | null; limit?: number } = {}): Item[] {
    const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
    const rows = opts.category
      ? this.db.prepare("SELECT * FROM items WHERE archived = 0 AND category = ? ORDER BY updated_at DESC, id DESC LIMIT ?").all(normalizeCategory(opts.category), limit)
      : this.db.prepare("SELECT * FROM items WHERE archived = 0 ORDER BY updated_at DESC, id DESC LIMIT ?").all(limit);
    return rows.map((r) => this.withNotes(r));
  }

  categories(): { category: string; count: number }[] {
    return this.db
      .prepare("SELECT category, COUNT(*) AS count FROM items WHERE archived = 0 GROUP BY category ORDER BY count DESC, category")
      .all() as { category: string; count: number }[];
  }

  // ---- search ------------------------------------------------------------

  /**
   * Hybrid search: keyword (FTS5/BM25) and semantic (embeddings) rankings are
   * fused with reciprocal-rank fusion. Covers organized items and the raw log.
   */
  async search(query: string, opts: { category?: string | null; limit?: number } = {}): Promise<SearchHit[]> {
    const limit = Math.min(Math.max(opts.limit ?? 10, 1), 50);
    const scores = new Map<string, number>();
    const bump = (key: string, rank: number) => scores.set(key, (scores.get(key) ?? 0) + 1 / (RRF_K + rank));

    const fts = ftsQuery(query);
    if (fts) {
      const rows = this.db
        .prepare("SELECT kind, ref_id FROM search_fts WHERE search_fts MATCH ? ORDER BY rank LIMIT 60")
        .all(fts) as { kind: string; ref_id: number }[];
      rows.forEach((r, i) => bump(`${r.kind}:${r.ref_id}`, i));
    }

    const embedder = this.getEmbedder();
    if (embedder && query.trim()) {
      try {
        const [qv] = await embedder.embed([query]);
        const rows = this.db.prepare("SELECT kind, ref_id, vec FROM embeddings WHERE model = ?").all(embedder.model) as {
          kind: string; ref_id: number; vec: Uint8Array;
        }[];
        rows
          .map((r) => ({ key: `${r.kind}:${r.ref_id}`, sim: cosine(qv, fromBlob(r.vec)) }))
          .filter((r) => r.sim >= MIN_SIMILARITY)
          .sort((a, b) => b.sim - a.sim)
          .slice(0, 60)
          .forEach((r, i) => bump(r.key, i));
        this.lastEmbeddingError = null;
      } catch (e) {
        this.lastEmbeddingError = String((e as Error).message ?? e);
      }
    }

    const hits: SearchHit[] = [];
    const itemEntryIds = new Set<number>();
    const ranked = [...scores.entries()].sort((a, b) => b[1] - a[1]);
    const category = opts.category ? normalizeCategory(opts.category) : null;

    for (const [key, score] of ranked) {
      const [kind, idStr] = key.split(":");
      if (kind !== "item") continue;
      const item = this.getItem(Number(idStr));
      if (!item || item.archived) continue;
      if (category && item.category !== category) continue;
      if (item.entry_id) itemEntryIds.add(item.entry_id);
      for (const n of item.notes) if (n.entry_id) itemEntryIds.add(n.entry_id);
      hits.push({ kind: "item", id: item.id, created_at: item.created_at, title: item.title, content: item.content, category: item.category, tags: item.tags, notes: item.notes, score });
    }
    if (!category) {
      for (const [key, score] of ranked) {
        const [kind, idStr] = key.split(":");
        if (kind !== "entry") continue;
        const id = Number(idStr);
        if (itemEntryIds.has(id)) continue; // already represented by its organized item
        const entry = this.getEntry(id);
        if (!entry) continue;
        hits.push({ kind: "entry", id, created_at: entry.created_at, title: "", content: entry.text, category: null, tags: [], notes: [], score });
      }
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, limit);
  }

  // ---- indexing ----------------------------------------------------------

  private async reindexItem(item: Item): Promise<void> {
    this.db.prepare("DELETE FROM search_fts WHERE kind = 'item' AND ref_id = ?").run(item.id);
    this.db
      .prepare("INSERT INTO search_fts(title, content, tags, kind, ref_id) VALUES(?, ?, ?, 'item', ?)")
      .run(item.title, [item.content, ...item.notes.map((n) => n.text)].join("\n"), `${item.category} ${item.tags.join(" ")}`, item.id);
    await this.indexEmbedding("item", item.id, itemText(item));
  }

  private async indexEmbedding(kind: "item" | "entry", id: number, text: string): Promise<void> {
    const embedder = this.getEmbedder();
    if (!embedder) return;
    try {
      const [v] = await embedder.embed([text]);
      this.db
        .prepare("INSERT INTO embeddings(kind, ref_id, model, vec) VALUES(?, ?, ?, ?) ON CONFLICT(kind, ref_id) DO UPDATE SET model = excluded.model, vec = excluded.vec")
        .run(kind, id, embedder.model, toBlob(v));
      this.lastEmbeddingError = null;
    } catch (e) {
      // Keyword search still works; the missing vector is filled in by backfillEmbeddings later.
      this.lastEmbeddingError = String((e as Error).message ?? e);
    }
  }

  /** Embeds anything that has no vector for the current model (e.g. saved while offline). */
  async backfillEmbeddings(max = 200): Promise<number> {
    const embedder = this.getEmbedder();
    if (!embedder) return 0;
    const missing = this.db
      .prepare(
        `SELECT 'item' AS kind, i.id AS id, '' AS text FROM items i
           WHERE NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.kind = 'item' AND e.ref_id = i.id AND e.model = ?)
         UNION ALL
         SELECT 'entry', n.id, n.text FROM entries n
           WHERE NOT EXISTS (SELECT 1 FROM embeddings e WHERE e.kind = 'entry' AND e.ref_id = n.id AND e.model = ?)
         LIMIT ?`,
      )
      .all(embedder.model, embedder.model, max) as { kind: "item" | "entry"; id: number; text: string }[];
    let done = 0;
    for (const m of missing) {
      await this.indexEmbedding(m.kind, m.id, m.kind === "item" ? itemText(this.getItem(m.id)!) : m.text);
      if (this.lastEmbeddingError) break;
      done++;
    }
    return done;
  }
}
