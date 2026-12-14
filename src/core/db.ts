import { DatabaseSync } from "node:sqlite";

export type Db = DatabaseSync;

/**
 * Opens (and migrates) the Life Hub database.
 *
 * Layout:
 *  - entries:    append-only log of everything the user said, verbatim. Never edited or deleted.
 *  - items:      organized memories derived from entries (ideas, goals, facts...). Editable.
 *  - item_notes: things added to an existing memory later, each kept with its date.
 *  - links:      connections between memories. A project is a memory in category "project"; its contents are linked to it.
 *  - changes:    what the assistant changed, with enough detail to undo it.
 *  - suggestions: tidy-up proposals waiting for the user's decision.
 *  - search_fts: keyword index over both.
 *  - embeddings: semantic vectors for both.
 *  - messages:   the chat transcript.
 *  - kv:         settings.
 */
export function openDb(path: string): Db {
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  db.exec(`
    CREATE TABLE IF NOT EXISTS entries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      source TEXT NOT NULL,
      text TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      content TEXT NOT NULL,
      tags TEXT NOT NULL DEFAULT '[]',
      entry_id INTEGER REFERENCES entries(id),
      archived INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS item_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES items(id),
      created_at TEXT NOT NULL,
      text TEXT NOT NULL,
      entry_id INTEGER REFERENCES entries(id)
    );
    CREATE INDEX IF NOT EXISTS item_notes_item ON item_notes(item_id);
    CREATE INDEX IF NOT EXISTS items_category ON items(category, archived);
    CREATE VIRTUAL TABLE IF NOT EXISTS search_fts USING fts5(
      title, content, tags, kind UNINDEXED, ref_id UNINDEXED,
      tokenize = 'porter unicode61'
    );
    CREATE TABLE IF NOT EXISTS embeddings (
      kind TEXT NOT NULL,
      ref_id INTEGER NOT NULL,
      model TEXT NOT NULL,
      vec BLOB NOT NULL,
      PRIMARY KEY (kind, ref_id)
    );
    CREATE TABLE IF NOT EXISTS links (
      a_id INTEGER NOT NULL REFERENCES items(id),
      b_id INTEGER NOT NULL REFERENCES items(id),
      label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL,
      PRIMARY KEY (a_id, b_id)
    );
    CREATE TABLE IF NOT EXISTS changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      summary TEXT NOT NULL,
      data TEXT NOT NULL,
      undone INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS suggestions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      kind TEXT NOT NULL,
      data TEXT NOT NULL,
      reason TEXT NOT NULL,
      signature TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending',
      change_id INTEGER REFERENCES changes(id)
    );
    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      created_at TEXT NOT NULL,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      actions TEXT NOT NULL DEFAULT '[]'
    );
    CREATE TABLE IF NOT EXISTS kv (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );
  `);
  migrate(db);
  return db;
}

/** Brings a database made by an older version up to the current shape. */
export function migrate(db: Db): void {
  const messageColumns = (db.prepare("PRAGMA table_info(messages)").all() as { name: string }[]).map((c) => c.name);
  if (!messageColumns.includes("options")) db.exec("ALTER TABLE messages ADD COLUMN options TEXT NOT NULL DEFAULT '[]'");
}

export function kvGet(db: Db, key: string): string | undefined {
  const row = db.prepare("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | undefined;
  return row?.value;
}

export function kvSet(db: Db, key: string, value: string): void {
  db.prepare("INSERT INTO kv(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(key, value);
}
