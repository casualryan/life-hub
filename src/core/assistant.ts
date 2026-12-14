import type { Db } from "./db.ts";
import type { ChatModel, LlmMessage, ToolSpec } from "./llm.ts";
import type { Memory } from "./memory.ts";
import type { Changes } from "./changes.ts";
import { PROJECT_CATEGORY, type Action, type ChatMessage, type SearchHit, type UiContext } from "./types.ts";

const MAX_STEPS = 8;
const HISTORY_MESSAGES = 20;

export const TOOLS: ToolSpec[] = [
  {
    name: "ask_user",
    description:
      "Ask the user one short clarifying question and offer the likely answers as buttons. Use it when a request is ambiguous in a way that matters (6am or 6pm? which of two memories?). This ends your turn; the user's answer arrives as their next message. The app adds a 'Custom' button itself.",
    parameters: {
      type: "object",
      properties: {
        question: { type: "string", description: "The question, one sentence." },
        options: { type: "array", items: { type: "string" }, description: "Two to four short answers, each a few words at most." },
      },
      required: ["question", "options"],
    },
  },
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
        link_to: { type: "array", items: { type: "integer" }, description: "Ids of existing memories this one belongs with (its project, the story it is a character of, the goal it serves)." },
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
    name: "add_to_memory",
    description:
      "Attach new information to a memory that already exists (more detail on an idea, progress on a goal, a new fact about a known person or project). The addition is kept with its date and the original stays intact. Prefer this over save_memory whenever the user is talking about something already stored.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "integer", description: "The id of the existing memory." },
        note: { type: "string", description: "The new information, written so it makes sense on its own. Keep every detail the user gave." },
        tags: { type: "array", items: { type: "string" }, description: "Optional extra keywords to add to the memory's tags." },
      },
      required: ["id", "note"],
    },
  },
  {
    name: "link_memories",
    description: "Connect two existing memories that belong together (a memory and its project, a character and its story, two related ideas). Use this to put a memory into a project.",
    parameters: {
      type: "object",
      properties: {
        id: { type: "integer" },
        other_id: { type: "integer" },
        relation: { type: "string", description: "Optional few words on how they relate, e.g. 'character in', 'step toward'." },
      },
      required: ["id", "other_id"],
    },
  },
  {
    name: "unlink_memories",
    description: "Remove the connection between two memories.",
    parameters: { type: "object", properties: { id: { type: "integer" }, other_id: { type: "integer" } }, required: ["id", "other_id"] },
  },
  {
    name: "update_memory",
    description: "Rewrite an existing memory: correct a mistake, rename it, re-categorize it. For new information use add_to_memory instead. Find its id with search_memory or list_memories first.",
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

function systemPrompt(memory: Memory, ui: UiContext | undefined, related: SearchHit[]): string {
  const projects = memory.listItems({ category: PROJECT_CATEGORY, limit: 50 });
  const cats = memory.categories().map((c) => `${c.category} (${c.count})`).join(", ") || "none yet";
  const d = new Date();
  const lines = [
    "You are Petunia, the assistant inside Life Hub, the user's personal command center. You manage their long-term memory.",
    `Current date and time: ${d.toString()}.`,
    "",
    "How to behave:",
    "- When the user tells you something worth keeping (an idea, goal, plan, fact about themselves, preference), call save_memory. Keep every detail; do not embellish or invent.",
    "- Before saving, check whether it belongs to something already stored (see the related memories below, and search_memory if unsure). If it does, call add_to_memory on that memory instead of creating a new one. One message can touch several memories.",
    "- When the new thing is a distinct piece of something bigger (a character in a story, a step toward a goal, an idea inside a project), save it as its own memory with link_to pointing at the bigger thing, rather than piling it on as an addition. Plain extra detail about the same thing is an addition.",
    "- A project is a memory in the category 'project'. Create one with save_memory when the user starts or names a project; put memories into it by linking them to it.",
    "- Only create a new memory when the subject is genuinely new. Reuse existing categories and tags so related things stay together.",
    "- When the user asks about anything they told you before (\"what was that fox idea?\"), answer from the related memories below if they clearly contain it; otherwise call search_memory, trying different wording if the first search misses. Give the full memory, including later additions. If nothing relevant is found, say so; never guess or fill in details.",
    "- Small talk and questions that are not about the user's own information need no tools.",
    "- If a request is ambiguous in a way that changes what you would do, call ask_user with the likely answers instead of guessing. Do not ask when a sensible reading is obvious.",
    "- Replies and memory content are displayed as Markdown. Use a table for stats, comparisons and before/after changes, and lists for several parallel points; keep simple things as plain sentences. When recording a change to something with stats, show old and new values side by side and call out what changed.",
    "- Reply briefly and plainly, and say what you saved, added, or connected. The user can undo any change with one click, so act rather than ask when the intent is clear.",
    "- Calendar, tasks and files are not connected yet. If asked to schedule or remind, say so, and offer to save it as a memory instead.",
    "",
    `Existing categories: ${cats}.`,
    `Projects: ${projects.map((p) => `${p.title} (id ${p.id})`).join("; ") || "none yet"}.`,
  ];
  if (related.length) {
    lines.push("", "Memories that may relate to the user's new message (found automatically; some may be irrelevant):", JSON.stringify(hitsForModel(memory, related)));
  } else {
    lines.push("", "An automatic search found nothing in memory related to the user's new message.");
  }
  if (ui) {
    lines.push("", `The user is currently looking at: ${ui.view} view` +
      (ui.categoryFilter ? `, filtered to category "${ui.categoryFilter}"` : "") +
      (ui.searchQuery ? `, searching for "${ui.searchQuery}"` : "") + ".");
    if (ui.folder) lines.push(`In Files they are browsing the folder ${ui.folder}` + (ui.selectedFile ? ` and have selected ${ui.selectedFile}` : "") + ". You cannot read, move or change files yet; if asked, say that is coming and offer to save a note about it instead.");
    if (ui.selectedItemId) {
      const it = memory.getItem(ui.selectedItemId);
      if (it) lines.push(`They have this ${it.category === PROJECT_CATEGORY ? "project" : "memory"} open (id ${it.id}), so "this" probably means it: [${it.category}] ${it.title} - ${it.content}`);
    }
  }
  return lines.join("\n");
}

function hitsForModel(memory: Memory, hits: SearchHit[]) {
  return hits.map((h) => {
    const links = h.kind === "item" ? memory.linksOf(h.id) : [];
    return (
    h.kind === "item"
      ? {
          id: h.id, type: "memory", category: h.category, title: h.title, content: h.content, tags: h.tags, saved: h.created_at,
          ...(h.notes.length ? { added_later: h.notes.map((n) => ({ date: n.created_at, note: n.text })) } : {}),
          ...(links.length ? { connected_to: links.map((l) => ({ id: l.id, title: l.title, category: l.category, ...(l.label ? { relation: l.label } : {}) })) } : {}),
        }
      : { type: "verbatim log", said: h.created_at, text: h.content }
    );
  });
}

export class Assistant {
  constructor(private db: Db, private memory: Memory, private changes: Changes, private getModel: () => ChatModel) {}

  history(limit = 200): ChatMessage[] {
    const rows = this.db.prepare("SELECT * FROM (SELECT * FROM messages ORDER BY id DESC LIMIT ?) ORDER BY id").all(limit) as any[];
    return rows.map((r) => ({
      ...r,
      options: JSON.parse(r.options),
      actions: (JSON.parse(r.actions) as Action[]).map((a) => (a.changeId ? { ...a, undone: this.changes.isUndone(a.changeId) } : a)),
    }));
  }

  private store(role: "user" | "assistant", content: string, actions: Action[] = [], options: string[] = []): ChatMessage {
    const created_at = new Date().toISOString();
    const res = this.db
      .prepare("INSERT INTO messages(created_at, role, content, actions, options) VALUES(?, ?, ?, ?, ?)")
      .run(created_at, role, content, JSON.stringify(actions), JSON.stringify(options));
    return { id: Number(res.lastInsertRowid), created_at, role, content, actions, options };
  }

  /**
   * Handles one thing the user said. The words are written to the permanent log
   * before the model is contacted, so nothing is lost if the model call fails.
   */
  async handle(text: string, ui?: UiContext, source = "chat"): Promise<{ user: ChatMessage; assistant: ChatMessage }> {
    const prior = this.history(HISTORY_MESSAGES);
    // Look up what is already known about this message before it is logged, so it cannot match itself.
    const related = await this.memory.search(text, { limit: 6 });
    const entry = await this.memory.logEntry(text, source);
    const user = this.store("user", text);

    const messages: LlmMessage[] = [
      { role: "system", content: systemPrompt(this.memory, ui, related) },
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
      let question: { text: string; options: string[] } | null = null;
      for (const call of out.toolCalls) {
        let result: unknown;
        try {
          const args = JSON.parse(call.arguments || "{}");
          if (call.name === "ask_user") {
            const options = (Array.isArray(args.options) ? args.options : []).map((o: unknown) => String(o).trim()).filter(Boolean).slice(0, 5);
            if (!args.question || options.length < 2) throw new Error("ask_user needs a question and at least two options");
            question = { text: String(args.question).trim(), options };
            result = { asked: true };
          } else {
            result = await this.runTool(call.name, args, entry.id, actions);
          }
        } catch (e) {
          result = { error: String((e as Error).message ?? e) };
        }
        messages.push({ role: "tool", toolCallId: call.id, content: JSON.stringify(result) });
      }
      if (question) {
        // The question ends the turn; the user's choice comes back as their next message.
        const text = [out.content.trim(), question.text].filter(Boolean).join("\n\n");
        return { user, assistant: this.store("assistant", text, actions, question.options) };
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
        const summary = `Saved to ${item.category}: ${item.title}`;
        actions.push({ type: "saved", summary, itemId: item.id, changeId: this.changes.record(summary, { kind: "created", itemId: item.id }) });
        const linked: string[] = [];
        for (const other of Array.isArray(args.link_to) ? args.link_to : []) {
          if (this.memory.link(item.id, Number(other))) linked.push(this.memory.getItem(Number(other))!.title);
        }
        return { saved: true, id: item.id, category: item.category, ...(linked.length ? { connected_to: linked } : {}) };
      }
      case "search_memory": {
        if (!args.query) throw new Error("query is required");
        const hits = (await this.memory.search(args.query, { category: args.category, limit: args.limit ?? 8 }))
          // The message being handled right now is not a memory of the past.
          .filter((h) => !(h.kind === "entry" && h.id === entryId));
        actions.push({ type: "searched", summary: `Searched memory for "${args.query}" (${hits.length} found)` });
        return { results: hitsForModel(this.memory, hits) };
      }
      case "list_memories": {
        const items = this.memory.listItems({ category: args.category, limit: args.limit ?? 20 });
        actions.push({ type: "listed", summary: `Looked through ${args.category ? args.category : "recent"} memories` });
        return { results: items.map((i) => ({ id: i.id, category: i.category, title: i.title, content: i.content, tags: i.tags, updated: i.updated_at, ...(i.notes.length ? { added_later: i.notes.map((n) => n.text) } : {}) })) };
      }
      case "add_to_memory": {
        if (!args.note) throw new Error("note is required");
        const before = this.memory.getItem(Number(args.id));
        let item = await this.memory.addNote(Number(args.id), String(args.note), entryId);
        if (!item || !before) throw new Error(`No memory with id ${args.id}`);
        const noteId = item.notes[item.notes.length - 1].id;
        if (Array.isArray(args.tags) && args.tags.length) item = (await this.memory.updateItem(item.id, { tags: [...new Set([...item.tags, ...args.tags.map((t: string) => String(t).trim().toLowerCase())])] }))!;
        const summary = `Added to ${item.category}: ${item.title}`;
        actions.push({ type: "updated", summary, itemId: item.id, changeId: this.changes.record(summary, { kind: "noted", itemId: item.id, noteId, prevTags: before.tags }) });
        return { added: true, id: item.id, title: item.title };
      }
      case "link_memories": {
        const a = this.memory.getItem(Number(args.id)), b = this.memory.getItem(Number(args.other_id));
        if (!a || !b) throw new Error("One of those memories does not exist");
        if (!this.memory.link(a.id, b.id, args.relation ?? "")) return { connected: true, note: "They were already connected." };
        const summary = `Connected: ${a.title} ↔ ${b.title}`;
        actions.push({ type: "linked", summary, itemId: a.id, changeId: this.changes.record(summary, { kind: "linked", a: a.id, b: b.id }) });
        return { connected: true };
      }
      case "unlink_memories": {
        const a = this.memory.getItem(Number(args.id)), b = this.memory.getItem(Number(args.other_id));
        const label = a && b ? this.memory.unlink(a.id, b.id) : null;
        if (!a || !b || label === null) throw new Error("Those memories are not connected");
        const summary = `Disconnected: ${a.title} ↔ ${b.title}`;
        actions.push({ type: "linked", summary, itemId: a.id, changeId: this.changes.record(summary, { kind: "unlinked", a: a.id, b: b.id, label }) });
        return { disconnected: true };
      }
      case "update_memory": {
        const before = this.memory.getItem(Number(args.id));
        const item = await this.memory.updateItem(Number(args.id), args);
        if (!item || !before) throw new Error(`No memory with id ${args.id}`);
        const summary = `Updated: ${item.title}`;
        actions.push({
          type: "updated", summary, itemId: item.id,
          changeId: this.changes.record(summary, { kind: "edited", itemId: item.id, before: { category: before.category, title: before.title, content: before.content, tags: before.tags } }),
        });
        return { updated: true, id: item.id };
      }
      default:
        throw new Error(`Unknown tool ${name}`);
    }
  }
}
