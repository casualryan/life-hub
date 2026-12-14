import type { Db } from "./db.ts";
import { kvGet, kvSet } from "./db.ts";
import type { ChatModel, ToolSpec } from "./llm.ts";
import { normalizeCategory, type Memory } from "./memory.ts";
import type { Changes } from "./changes.ts";
import type { Suggestion } from "./types.ts";

const MAX_ITEMS = 400;
const MAX_NEW_SUGGESTIONS = 20;

type Proposal =
  | { kind: "merge"; keepId: number; mergeIds: number[] }
  | { kind: "category"; itemId: number; category: string }
  | { kind: "link"; a: number; b: number };

const TOOLS: ToolSpec[] = [
  {
    name: "propose_merge",
    description: "Propose folding memories that are about the very same thing into one.",
    parameters: {
      type: "object",
      properties: {
        keep_id: { type: "integer", description: "The memory to keep (usually the oldest or most complete)." },
        merge_ids: { type: "array", items: { type: "integer" }, description: "The duplicates to fold into it." },
        reason: { type: "string" },
      },
      required: ["keep_id", "merge_ids", "reason"],
    },
  },
  {
    name: "propose_category",
    description: "Propose moving a memory to a better-fitting category, or unifying near-duplicate category names.",
    parameters: { type: "object", properties: { id: { type: "integer" }, category: { type: "string" }, reason: { type: "string" } }, required: ["id", "category", "reason"] },
  },
  {
    name: "propose_link",
    description: "Propose connecting two clearly related memories that are not connected yet.",
    parameters: { type: "object", properties: { id: { type: "integer" }, other_id: { type: "integer" }, reason: { type: "string" } }, required: ["id", "other_id", "reason"] },
  },
];

const INSTRUCTIONS = [
  "You are the tidy-up routine of Life Hub, a personal memory app. You review the user's stored memories and propose clean-ups.",
  "You never change anything yourself: every proposal is shown to the user, who accepts or dismisses it.",
  "Propose only clear improvements:",
  "- propose_merge when two or more memories are about the very same thing (not merely the same topic).",
  "- propose_category when a memory sits in the wrong category, or categories are near-duplicates (e.g. 'story idea' and 'story ideas'); prefer categories that already exist.",
  "- propose_link when two memories clearly belong together (a piece and its project, two parts of one story) and are not connected yet.",
  "If everything is already tidy, propose nothing and reply 'Nothing to tidy.' Be conservative; a wrong proposal wastes the user's time.",
].join("\n");

function signature(p: Proposal): string {
  if (p.kind === "merge") return `merge:${[p.keepId, ...p.mergeIds].sort((x, y) => x - y).join(",")}`;
  if (p.kind === "category") return `category:${p.itemId}:${p.category}`;
  return `link:${Math.min(p.a, p.b)},${Math.max(p.a, p.b)}`;
}

/** Reviews the memory for duplicates, misfiled items and missing connections, and queues proposals for the user. */
export class Tidy {
  constructor(private db: Db, private memory: Memory, private changes: Changes, private getModel: () => ChatModel) {}

  lastRun(): string | null {
    return kvGet(this.db, "tidy:lastRun") ?? null;
  }

  pendingCount(): number {
    return this.list().filter((s) => s.status === "pending").length;
  }

  /** Asks the model for proposals. Returns how many new ones were queued. */
  async run(): Promise<number> {
    const items = this.memory.listItems({ limit: MAX_ITEMS });
    if (items.length < 2) {
      kvSet(this.db, "tidy:lastRun", new Date().toISOString());
      return 0;
    }
    const payload = items.map((i) => ({
      id: i.id, category: i.category, title: i.title,
      content: [i.content, ...i.notes.map((n) => n.text)].join(" | ").slice(0, 400),
      tags: i.tags, connected_to: this.memory.linksOf(i.id).map((l) => l.id),
    }));
    const out = await this.getModel().complete(
      [
        { role: "system", content: INSTRUCTIONS },
        { role: "user", content: `Categories in use: ${this.memory.categories().map((c) => c.category).join(", ")}.\n\nMemories:\n${JSON.stringify(payload)}` },
      ],
      TOOLS,
    );
    let added = 0;
    for (const call of out.toolCalls) {
      if (added >= MAX_NEW_SUGGESTIONS) break;
      let args: any;
      try {
        args = JSON.parse(call.arguments || "{}");
      } catch {
        continue;
      }
      const p = this.validate(call.name, args);
      if (!p) continue;
      // The signature is unique, so anything proposed before (pending, accepted or dismissed) is not proposed again.
      const res = this.db
        .prepare("INSERT OR IGNORE INTO suggestions(created_at, kind, data, reason, signature) VALUES(?, ?, ?, ?, ?)")
        .run(new Date().toISOString(), p.kind, JSON.stringify(p), String(args.reason ?? "").trim(), signature(p));
      added += Number(res.changes);
    }
    kvSet(this.db, "tidy:lastRun", new Date().toISOString());
    return added;
  }

  private live(id: unknown) {
    const item = this.memory.getItem(Number(id));
    return item && !item.archived ? item : null;
  }

  private validate(name: string, a: any): Proposal | null {
    if (name === "propose_merge") {
      const keep = this.live(a.keep_id);
      const ids = [...new Set((Array.isArray(a.merge_ids) ? a.merge_ids : []).map(Number))].filter((id) => id !== keep?.id && this.live(id)) as number[];
      return keep && ids.length ? { kind: "merge", keepId: keep.id, mergeIds: ids } : null;
    }
    if (name === "propose_category") {
      const item = this.live(a.id);
      const category = normalizeCategory(String(a.category ?? ""));
      return item && a.category && item.category !== category ? { kind: "category", itemId: item.id, category } : null;
    }
    if (name === "propose_link") {
      const x = this.live(a.id), y = this.live(a.other_id);
      if (!x || !y || x.id === y.id || this.memory.linksOf(x.id).some((l) => l.id === y.id)) return null;
      return { kind: "link", a: x.id, b: y.id };
    }
    return null;
  }

  /** Pending proposals first, then recently decided ones (so an accepted one can still be undone). */
  list(): Suggestion[] {
    const rows = this.db
      .prepare("SELECT * FROM suggestions WHERE status != 'dismissed' ORDER BY status = 'pending' DESC, id DESC LIMIT 100")
      .all() as any[];
    const out: Suggestion[] = [];
    for (const r of rows) {
      const p = JSON.parse(r.data) as Proposal;
      const described = this.describe(p, r.status === "pending");
      if (!described) {
        // The memories it referred to have changed since; it no longer applies.
        if (r.status === "pending") this.db.prepare("UPDATE suggestions SET status = 'dismissed' WHERE id = ?").run(r.id);
        continue;
      }
      out.push({
        id: r.id, created_at: r.created_at, kind: p.kind, ...described, reason: r.reason, status: r.status,
        changeId: r.change_id ?? null, undone: r.change_id ? this.changes.isUndone(r.change_id) : false,
      });
    }
    return out;
  }

  private describe(p: Proposal, mustBeLive: boolean): { title: string; detail: string[] } | null {
    const get = (id: number) => (mustBeLive ? this.live(id) : this.memory.getItem(id));
    const line = (i: { title: string; content: string }) => `${i.title} — ${i.content}`;
    if (p.kind === "merge") {
      const keep = get(p.keepId);
      const others = p.mergeIds.map((id) => get(id)).filter((i) => !!i);
      if (!keep || !others.length) return null;
      return { title: `Merge ${others.length + 1} memories into “${keep.title}”`, detail: [`Keep: ${line(keep)}`, ...others.map((o) => `Fold in: ${line(o)}`)] };
    }
    if (p.kind === "category") {
      const item = get(p.itemId);
      if (!item || (mustBeLive && item.category === p.category)) return null;
      return { title: `Move “${item.title}” to ${p.category}`, detail: [mustBeLive ? `Currently in: ${item.category}` : `Now in: ${item.category}`, line(item)] };
    }
    const a = get(p.a), b = get(p.b);
    if (!a || !b) return null;
    return { title: `Connect “${a.title}” and “${b.title}”`, detail: [line(a), line(b)] };
  }

  async accept(id: number): Promise<void> {
    const r = this.db.prepare("SELECT * FROM suggestions WHERE id = ? AND status = 'pending'").get(id) as any;
    if (!r) throw new Error("That suggestion is no longer open.");
    const p = JSON.parse(r.data) as Proposal;
    const described = this.describe(p, true);
    if (!described) throw new Error("The memories this suggestion was about have changed, so it no longer applies.");
    let changeId: number;
    if (p.kind === "merge") {
      changeId = this.changes.record(described.title, { kind: "merged", ...(await this.memory.merge(p.keepId, p.mergeIds)) });
    } else if (p.kind === "category") {
      const before = this.memory.getItem(p.itemId)!;
      await this.memory.updateItem(p.itemId, { category: p.category });
      changeId = this.changes.record(described.title, { kind: "edited", itemId: p.itemId, before: { category: before.category, title: before.title, content: before.content, tags: before.tags } });
    } else {
      this.memory.link(p.a, p.b);
      changeId = this.changes.record(described.title, { kind: "linked", a: p.a, b: p.b });
    }
    this.db.prepare("UPDATE suggestions SET status = 'accepted', change_id = ? WHERE id = ?").run(changeId, id);
  }

  dismiss(id: number): void {
    this.db.prepare("UPDATE suggestions SET status = 'dismissed' WHERE id = ? AND status = 'pending'").run(id);
  }
}
