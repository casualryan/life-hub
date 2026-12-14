import type { Db } from "./db.ts";
import type { Memory } from "./memory.ts";

/** One reversible thing the assistant (or the tidy-up routine) did. */
export type Change =
  | { kind: "created"; itemId: number }
  | { kind: "noted"; itemId: number; noteId: number; prevTags: string[] }
  | { kind: "edited"; itemId: number; before: { category: string; title: string; content: string; tags: string[] } }
  | { kind: "linked"; a: number; b: number }
  | { kind: "unlinked"; a: number; b: number; label: string }
  | { kind: "removed"; itemIds: number[] }
  | { kind: "custom"; handler: string; data: any }
  | { kind: "merged"; keepId: number; mergedIds: number[]; noteIds: number[]; linkPairs: [number, number][] };

/** Records changes and reverses them on request. */
export class Changes {
  private handlers = new Map<string, (data: any) => Promise<void>>();

  constructor(private db: Db, private memory: Memory) {}

  /** Lets other parts of the app (tasks, calendar) supply their own way of undoing a change. */
  register(handler: string, undo: (data: any) => Promise<void>): void {
    this.handlers.set(handler, undo);
  }

  record(summary: string, change: Change): number {
    const res = this.db.prepare("INSERT INTO changes(created_at, summary, data) VALUES(?, ?, ?)").run(new Date().toISOString(), summary, JSON.stringify(change));
    return Number(res.lastInsertRowid);
  }

  isUndone(id: number): boolean {
    const row = this.db.prepare("SELECT undone FROM changes WHERE id = ?").get(id) as { undone: number } | undefined;
    return !!row?.undone;
  }

  async undo(id: number): Promise<void> {
    const row = this.db.prepare("SELECT data, undone FROM changes WHERE id = ?").get(id) as { data: string; undone: number } | undefined;
    if (!row) throw new Error("That change is no longer on record.");
    if (row.undone) return;
    const c = JSON.parse(row.data) as Change;
    const m = this.memory;
    switch (c.kind) {
      case "created":
        m.setArchived(c.itemId, true);
        break;
      case "noted":
        await m.deleteNotes([c.noteId]);
        await m.updateItem(c.itemId, { tags: c.prevTags });
        break;
      case "edited":
        await m.updateItem(c.itemId, c.before);
        break;
      case "linked":
        m.unlink(c.a, c.b);
        break;
      case "unlinked":
        m.link(c.a, c.b, c.label);
        break;
      case "removed":
        for (const itemId of c.itemIds) m.setArchived(itemId, false);
        break;
      case "custom": {
        const undo = this.handlers.get(c.handler);
        if (!undo) throw new Error("That change can't be undone here.");
        await undo(c.data);
        break;
      }
      case "merged":
        await m.deleteNotes(c.noteIds);
        for (const [a, b] of c.linkPairs) m.unlink(a, b);
        for (const mergedId of c.mergedIds) m.setArchived(mergedId, false);
        break;
    }
    this.db.prepare("UPDATE changes SET undone = 1 WHERE id = ?").run(id);
  }
}
