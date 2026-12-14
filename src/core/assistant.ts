import type { Db } from "./db.ts";
import type { ChatModel, LlmMessage, ToolSpec } from "./llm.ts";
import type { Memory } from "./memory.ts";
import type { Action, ChatMessage, SearchHit, UiContext } from "./types.ts";

const MAX_STEPS = 8;
const HISTORY_MESSAGES = 20;

export const TOOLS: ToolSpec[] = [
  {
    name: "save_memory",
    description:
      "File something worth keeping (an idea, goal, fact about the user, preference, plan, person, reference...) as an organized memory. The user's exact words are linked automatically.",
    parameters: {
      type: "object",
      properties: {
        category: { type: "string", description: "Short lowercase category, e.g. 'story idea', 'goal', 'personal fact', 'project', 'person'. Reuse an existing category when one fits." },
        title: { type: "string", description: "Short descriptive title." },
        content: { type: "string", description: "The full substance, written so it makes sense on its own later. Keep every detail the user gave." },
        tags: { type: "array", items: { type: "string" }, description: "A few lowercase keywords that would help find this later." },
      },
      required: ["category", "title", "content"],
    },
  },
  {
    name: "search_memory",
    description: "Search everything the user has ever told Life Hub (organized memories and the verbatim log). Always use this before answering a question about the user's past notes, ideas, or facts.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", description: "What to look for, in natural language or keywords." },
        category: { type: "string", description: "Optional: only this category." },
        limit: { type: "integer", description: "Maximum results (default 8)." },
      },
      required: ["query"],
    },
  },
  {
    name: "list_memories",
    description: "List the most recently updated memories, optionally within one category.",
    parameters: {
      type: "object",
      properties: { category: { type: "string" }, limit: { type: "integer" } },
    },
  },
  {
    name: "update_memory",
    description: "Change an existing memory (add detail, fix it, re-categorize it). Find its id with search_memory or list_memories first.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "integer" },
        category: { type: "string" },
        title: { type: "string" },
        content: { type: "string", description: "The full new content (replaces the old)." },
        tags: { type: "array", items: { type: "string" } },
      },
      required: ["id"],
    },
  },
];

function systemPrompt(memory: Memory, ui: UiContext | undefined): string {
  const cats = memory.categories().map((c) => `${c.category} (${c.count})`).join(", ") || "none yet";
  const d = new Date();
  const lines = [
    "You are the assistant inside Life Hub, the user's personal command center. You manage their long-term memory.",
    `Current date and time: ${d.toString()}.`,
    "",
    "How to behave:",
    "- When the user tells you something worth keeping (an idea, goal, plan, fact about themselves, preference), call save_memory. Keep every detail; do not embellish or invent.",
    "- If it extends something already stored, search first and use update_memory instead of creating a duplicate.",
    "- When the user asks about anything they told you before, call search_memory first and answer only from what it returns. If nothing relevant comes back, say you could not find it; never guess.",
    "- Small talk and questions that are not about the user's own information need no tools.",
    "- Reply briefly and plainly, and say what you saved or changed.",
    "- Calendar, tasks and files are not connected yet. If asked to schedule or remind, say so, and offer to save it as a memory instead.",
    "",
    `Existing categories: ${cats}.`,
  ];
  if (ui) {
    lines.push("", `The user is currently looking at: ${ui.view} view` +
      (ui.categoryFilter ? `, filtered to category "${ui.categoryFilter}"` : "") +
      (ui.searchQuery ? `, searching for "${ui.searchQuery}"` : "") + ".");
    if (ui.selectedItemId) {
      const it = memory.getItem(ui.selectedItemId);
      if (it) lines.push(`They have this memory open (id ${it.id}): [${it.category}] ${it.title} - ${it.content}`);
    }
  }
  return lines.join("\n");
}

function hitsForModel(hits: SearchHit[]) {
  return hits.map((h) =>
    h.kind === "item"
      ? { id: h.id, type: "memory", category: h.category, title: h.title, content: h.content, tags: h.tags, saved: h.created_at }
      : { type: "verbatim log", said: h.created_at, text: h.content },
  );
}

export class Assistant {
  constructor(private db: Db, private memory: Memory, private getModel: () => ChatModel) {}

  history(limit = 200): ChatMessage[] {
    const rows = this.db.prepare("SELECT * FROM (SELECT * FROM messages ORDER BY id DESC LIMIT ?) ORDER BY id").all(limit) as any[];
    return rows.map((r) => ({ ...r, actions: JSON.parse(r.actions) }));
  }

  private store(role: "user" | "assistant", content: string, actions: Action[] = []): ChatMessage {
    const created_at = new Date().toISOString();
    const res = this.db.prepare("INSERT INTO messages(created_at, role, content, actions) VALUES(?, ?, ?, ?)").run(created_at, role, content, JSON.stringify(actions));
    return { id: Number(res.lastInsertRowid), created_at, role, content, actions };
  }

  /**
   * Handles one thing the user said. The words are written to the permanent log
   * before the model is contacted, so nothing is lost if the model call fails.
   */
  async handle(text: string, ui?: UiContext, source = "chat"): Promise<{ user: ChatMessage; assistant: ChatMessage }> {
    const prior = this.history(HISTORY_MESSAGES);
    const entry = await this.memory.logEntry(text, source);
    const user = this.store("user", text);

    const messages: LlmMessage[] = [
      { role: "system", content: systemPrompt(this.memory, ui) },
      ...prior.map((m): LlmMessage => ({ role: m.role, content: m.content })),
      { role: "user", content: text },
    ];
    const actions: Action[] = [];
    const model = this.getModel();

    for (let step = 0; step < MAX_STEPS; step++) {
      const out = await model.complete(messages, TOOLS);
      if (!out.toolCalls.length) {
        const assistant = this.store("assistant", out.content.trim() || "Done.", actions);
        return { user, assistant };
      }
      messages.push({ role: "assistant", content: out.content, toolCalls: out.toolCalls, raw: out.raw });
      for (const call of out.toolCalls) {
        let result: unknown;
        try {
          result = await this.runTool(call.name, JSON.parse(call.arguments || "{}"), entry.id, actions);
        } catch (e) {
          result = { error: String((e as Error).message ?? e) };
        }
        messages.push({ role: "tool", toolCallId: call.id, content: JSON.stringify(result) });
      }
    }
    const assistant = this.store("assistant", "I stopped because that was taking too many steps. What I did so far is listed below.", actions);
    return { user, assistant };
  }

  private async runTool(name: string, args: any, entryId: number, actions: Action[]): Promise<unknown> {
    switch (name) {
      case "save_memory": {
        if (!args.title || !args.content || !args.category) throw new Error("category, title and content are required");
        const item = await this.memory.saveItem({ category: args.category, title: args.title, content: args.content, tags: args.tags, entryId });
        actions.push({ type: "saved", summary: `Saved to ${item.category}: ${item.title}`, itemId: item.id });
        return { saved: true, id: item.id, category: item.category };
      }
      case "search_memory": {
        if (!args.query) throw new Error("query is required");
        const hits = (await this.memory.search(args.query, { category: args.category, limit: args.limit ?? 8 }))
          // The message being handled right now is not a memory of the past.
          .filter((h) => !(h.kind === "entry" && h.id === entryId));
        actions.push({ type: "searched", summary: `Searched memory for "${args.query}" (${hits.length} found)` });
        return { results: hitsForModel(hits) };
      }
      case "list_memories": {
        const items = this.memory.listItems({ category: args.category, limit: args.limit ?? 20 });
        actions.push({ type: "listed", summary: `Looked through ${args.category ? args.category : "recent"} memories` });
        return { results: items.map((i) => ({ id: i.id, category: i.category, title: i.title, content: i.content, tags: i.tags, updated: i.updated_at })) };
      }
      case "update_memory": {
        const item = await this.memory.updateItem(Number(args.id), args);
        if (!item) throw new Error(`No memory with id ${args.id}`);
        actions.push({ type: "updated", summary: `Updated: ${item.title}`, itemId: item.id });
        return { updated: true, id: item.id };
      }
      default:
        throw new Error(`Unknown tool ${name}`);
    }
  }
}
