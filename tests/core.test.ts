import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate, openDb, type Db } from "../src/core/db.ts";
import { Memory, ftsQuery, type Embedder } from "../src/core/memory.ts";
import { CHAT_IDLE_MINUTES, Assistant } from "../src/core/assistant.ts";
import { Changes } from "../src/core/changes.ts";
import { Tidy } from "../src/core/tidy.ts";
import { buildBriefing, briefingNote } from "../src/core/briefing.ts";
import { backedUpToday, backupDatabase, exportMarkdown, listBackups } from "../src/core/backup.ts";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash, generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { checkForUpdate, compareVersions, downloadUpdate } from "../src/core/update.ts";
import { activateApp, activateScript, activateWindowScript, powershell, SHOW_TASKBAR_SCRIPT, HELPER_SCRIPT, listOpenApps, parseHelperList, parseWindowList, WindowLister } from "../src/core/apps.ts";
import { transcribe } from "../src/core/llm.ts";
import { Tasks } from "../src/core/tasks.ts";
import { appLabel, cleanMinutes, Focus, planFocusWindows } from "../src/core/focus.ts";
import { GoogleCalendar } from "../src/core/google.ts";
import { plannerPrompt, registerPlannerUndo, runPlannerTool } from "../src/core/planner.ts";
import { FilePlans } from "../src/core/fileops.ts";
import { breadcrumbs, isFolder, listFolder, previewFile, searchFiles } from "../src/core/files.ts";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OpenAICompatibleEmbedder, OpenAIResponsesModel, type ChatModel, type LlmMessage } from "../src/core/llm.ts";
// @ts-ignore - plain JS helper
import { fakeEmbedding, startMockLlm } from "../scripts/mock-llm.mjs";

const fakeEmbedder: Embedder = {
  model: "fake",
  embed: async (texts) => texts.map((t) => Float32Array.from(fakeEmbedding(t) as number[])),
};

const model0: ChatModel = { complete: async () => ({ content: "", toolCalls: [] }) };
let db: Db;
beforeEach(() => {
  db = openDb(":memory:");
});

describe("memory", () => {
  it("builds safe keyword queries", () => {
    expect(ftsQuery("What was my idea about Mars?")).toBe('"idea" OR "mars"');
    expect(ftsQuery('"); DROP TABLE')).toBe('"drop" OR "table"');
    expect(ftsQuery("?!")).toBeNull();
  });

  it("finds items by keyword, including word variants", async () => {
    const m = new Memory(db);
    await m.saveItem({ category: "Story Idea", title: "Mars teleport", content: "A guy gets teleported to Mars and it is populated by Mexicans", tags: ["Sci-Fi"] });
    await m.saveItem({ category: "goal", title: "Run a marathon", content: "Finish a marathon by next fall" });
    const hits = await m.search("teleporting guy");
    expect(hits[0].title).toBe("Mars teleport");
    expect(hits[0].category).toBe("story idea");
    expect(hits[0].tags).toEqual(["sci-fi"]);
    expect((await m.search("marathons")).map((h) => h.title)).toEqual(["Run a marathon"]);
    expect(await m.search("quantum physics")).toEqual([]);
  });

  it("finds items by meaning when the words differ", async () => {
    const m = new Memory(db, () => fakeEmbedder);
    await m.saveItem({ category: "story idea", title: "Red world", content: "A guy gets teleported to Mars" });
    await m.saveItem({ category: "goal", title: "Run a marathon", content: "Finish a marathon by next fall" });
    const hits = await m.search("planet transported"); // shares no keywords with the item
    expect(hits.map((h) => h.title)).toEqual(["Red world"]);
  });

  it("keeps the verbatim log searchable and de-duplicates it against its item", async () => {
    const m = new Memory(db);
    const e1 = await m.logEntry("my locker combination is 31-7-22");
    const e2 = await m.logEntry("story idea: lighthouse keeper finds a door");
    await m.saveItem({ category: "story idea", title: "Lighthouse door", content: "A lighthouse keeper finds a door", entryId: e2.id });
    const locker = await m.search("locker combination");
    expect(locker).toHaveLength(1);
    expect(locker[0]).toMatchObject({ kind: "entry", id: e1.id });
    const light = await m.search("lighthouse");
    expect(light.map((h) => h.kind)).toEqual(["item"]);
  });

  it("updates, re-indexes, filters by category and archives", async () => {
    const m = new Memory(db);
    const a = await m.saveItem({ category: "idea", title: "Alpha", content: "about cats" });
    await m.saveItem({ category: "goal", title: "Beta", content: "about cats too" });
    await m.updateItem(a.id, { content: "about dogs" });
    expect((await m.search("dogs")).map((h) => h.title)).toEqual(["Alpha"]);
    expect((await m.search("cats")).map((h) => h.title)).toEqual(["Beta"]);
    expect((await m.search("about", { category: "goal" })).map((h) => h.title)).toEqual(["Beta"]);
    expect(m.categories()).toEqual([{ category: "goal", count: 1 }, { category: "idea", count: 1 }]);
    m.setArchived(a.id, true);
    expect(await m.search("dogs")).toEqual([]);
    expect(m.listItems().map((i) => i.title)).toEqual(["Beta"]);
    expect(m.getItem(a.id)?.archived).toBe(true); // archived, not destroyed
  });

  it("attaches later additions to an existing memory and finds it by them", async () => {
    const m = new Memory(db);
    const fox = await m.saveItem({ category: "story idea", title: "Super fox", content: "A fox gets hit by a car, lives, and gets superpowers" });
    const e = await m.logEntry("the fox's name is Ember and she can melt asphalt");
    const updated = await m.addNote(fox.id, "The fox is named Ember and can melt asphalt", e.id);
    expect(updated!.notes.map((n) => n.text)).toEqual(["The fox is named Ember and can melt asphalt"]);
    expect(m.getItem(fox.id)!.content).toBe("A fox gets hit by a car, lives, and gets superpowers"); // original untouched
    const hits = await m.search("Ember asphalt");
    expect(hits).toHaveLength(1); // the item, not a duplicate of the raw log line
    expect(hits[0]).toMatchObject({ kind: "item", id: fox.id });
    expect(hits[0].notes).toHaveLength(1);
    expect(await m.addNote(999, "x")).toBeNull();
  });

  it("survives an embedding outage and backfills afterwards", async () => {
    let down = true;
    const flaky: Embedder = { model: "fake", embed: async (t) => { if (down) throw new Error("offline"); return fakeEmbedder.embed(t); } };
    const m = new Memory(db, () => flaky);
    await m.saveItem({ category: "idea", title: "Red world", content: "teleported to Mars" });
    expect(m.lastEmbeddingError).toBe("offline");
    expect((await m.search("mars")).length).toBe(1); // keyword still works
    down = false;
    expect(await m.backfillEmbeddings()).toBe(1);
    expect((await m.search("planet")).map((h) => h.title)).toEqual(["Red world"]);
  });
});

describe("assistant", () => {
  function scripted(steps: ((msgs: LlmMessage[]) => { content: string; toolCalls: { id: string; name: string; arguments: string }[] })[]): ChatModel & { seen: LlmMessage[][] } {
    const seen: LlmMessage[][] = [];
    return { seen, complete: async (msgs) => { seen.push(structuredClone(msgs)); return steps.shift()!(msgs); } };
  }

  it("saves a memory linked to the user's exact words", async () => {
    const m = new Memory(db);
    const model = scripted([
      () => ({ content: "", toolCalls: [{ id: "1", name: "save_memory", arguments: JSON.stringify({ category: "story idea", title: "Mars", content: "Guy teleported to Mars", tags: ["mars"] }) }] }),
      () => ({ content: "Saved it.", toolCalls: [] }),
    ]);
    const a = new Assistant(db, m, new Changes(db, m), () => model);
    const out = await a.handle("story idea: guy teleported to mars", { view: "memory" });
    expect(out.assistant.content).toBe("Saved it.");
    expect(out.assistant.actions).toEqual([{ type: "saved", summary: "Saved to story idea: Mars", itemId: 1, changeId: 1 }]);
    const item = m.getItem(1)!;
    expect(m.getEntry(item.entry_id!)?.text).toBe("story idea: guy teleported to mars");
    expect(model.seen[1].at(-1)).toMatchObject({ role: "tool", toolCallId: "1" });
    expect(model.seen[0][0].content).toContain("memory view");
    expect(a.history().map((h) => h.role)).toEqual(["user", "assistant"]);
  });

  it("shows the model what is already stored and adds to it instead of duplicating", async () => {
    const m = new Memory(db);
    const fox = await m.saveItem({ category: "story idea", title: "Super fox", content: "A fox gets hit by a car, lives, and gets superpowers", tags: ["fox"] });
    const model = scripted([
      () => ({ content: "", toolCalls: [{ id: "1", name: "add_to_memory", arguments: JSON.stringify({ id: fox.id, note: "The fox is named Ember", tags: ["Ember", "fox"] }) }] }),
      () => ({ content: "Added.", toolCalls: [] }),
    ]);
    const a = new Assistant(db, m, new Changes(db, m), () => model);
    const out = await a.handle("oh and the fox is named Ember");
    const system = model.seen[0][0].content;
    expect(system).toContain("You are Petunia");
    expect(system).toContain('"title":"Super fox"'); // found automatically, before the model asked
    expect(system).not.toContain("oh and the fox is named Ember"); // the new message is not its own context
    expect(out.assistant.actions).toEqual([{ type: "updated", summary: "Added to story idea: Super fox", itemId: fox.id, changeId: 1 }]);
    const item = m.getItem(fox.id)!;
    expect(item.notes[0].text).toBe("The fox is named Ember");
    expect(item.tags).toEqual(["fox", "ember"]);
    expect(m.getEntry(item.notes[0].entry_id!)?.text).toBe("oh and the fox is named Ember");
    expect(m.listItems()).toHaveLength(1);

    // A later recall question carries the whole memory, additions included.
    const model2 = scripted([() => ({ content: "ok", toolCalls: [] })]);
    await new Assistant(db, m, new Changes(db, m), () => model2).handle("oh hey, what was that fox idea?");
    expect(model2.seen[0][0].content).toContain('"note":"The fox is named Ember"');
  });

  it("logs the user's words even when the model is unreachable", async () => {
    const m = new Memory(db);
    const a = new Assistant(db, m, new Changes(db, m), () => ({ complete: async () => { throw new Error("no network"); } }));
    await expect(a.handle("remember the gate code 4411")).rejects.toThrow("no network");
    expect((await m.search("gate code"))[0].content).toBe("remember the gate code 4411");
  });

  it("asks a question with answer buttons, and carries the answer into the next turn", async () => {
    const m = new Memory(db);
    const model = scripted([
      () => ({ content: "", toolCalls: [{ id: "1", name: "ask_user", arguments: JSON.stringify({ question: "Did you want 6am or 6pm?", options: ["6am", " 6pm ", ""] }) }] }),
      (msgs) => ({ content: msgs.map((x) => x.content).join(" / "), toolCalls: [] }),
    ]);
    const a = new Assistant(db, m, new Changes(db, m), () => model);
    const asked = await a.handle("remind me to take medicine at 6 tomorrow");
    expect(asked.assistant).toMatchObject({ content: "Did you want 6am or 6pm?", options: ["6am", "6pm"] });
    expect(model.seen).toHaveLength(1); // the question ended the turn
    const answered = await a.handle("6pm");
    expect(answered.assistant.content).toContain("take medicine at 6 tomorrow / Did you want 6am or 6pm? / 6pm");
    expect(a.history().map((h) => h.options.length)).toEqual([0, 2, 0, 0]);
  });

  it("rejects a question without real choices and lets the model recover", async () => {
    const m = new Memory(db);
    const model = scripted([
      () => ({ content: "", toolCalls: [{ id: "1", name: "ask_user", arguments: '{"question": "Which?", "options": ["only one"]}' }] }),
      (msgs) => ({ content: (msgs.at(-1) as any).content, toolCalls: [] }),
    ]);
    const out = await new Assistant(db, m, new Changes(db, m), () => model).handle("hmm");
    expect(out.assistant.content).toContain("at least two options");
    expect(out.assistant.options).toEqual([]);
  });

  it("opens a database made before answer buttons existed", () => {
    const old = openDb(":memory:");
    old.exec("ALTER TABLE messages DROP COLUMN options");
    old.exec("INSERT INTO messages(created_at, role, content) VALUES('2026-01-01T00:00:00Z', 'assistant', 'hi')");
    // Re-running the migration step against the old shape must restore the column and keep the row.
    const cols = () => (old.prepare("PRAGMA table_info(messages)").all() as { name: string }[]).map((c) => c.name);
    expect(cols()).not.toContain("options");
    migrate(old);
    expect(cols()).toContain("options");
    expect(new Assistant(old, new Memory(old), new Changes(old, new Memory(old)), () => model0).history()[0]).toMatchObject({ content: "hi", options: [] });
  });

  it("reports tool errors back to the model instead of crashing", async () => {
    const model = scripted([
      () => ({ content: "", toolCalls: [{ id: "1", name: "update_memory", arguments: '{"id": 99, "title": "x"}' }] }),
      (msgs) => ({ content: (msgs.at(-1) as any).content, toolCalls: [] }),
    ]);
    const out = await ((m) => new Assistant(db, m, new Changes(db, m), () => model))(new Memory(db)).handle("fix it");
    expect(out.assistant.content).toContain("No memory with id 99");
  });

  it("does not return the question itself as a search result", async () => {
    const m = new Memory(db);
    const model = scripted([
      () => ({ content: "", toolCalls: [{ id: "1", name: "search_memory", arguments: '{"query": "zebra"}' }] }),
      (msgs) => ({ content: (msgs.at(-1) as any).content, toolCalls: [] }),
    ]);
    const out = await new Assistant(db, m, new Changes(db, m), () => model).handle("what did I say about a zebra?");
    expect(JSON.parse(out.assistant.content)).toEqual({ results: [] });
  });
});

describe("links, projects and undo", () => {
  const tool = (name: string, args: unknown) => () => ({ content: "", toolCalls: [{ id: name, name, arguments: JSON.stringify(args) }] });
  const done = () => ({ content: "ok", toolCalls: [] });
  function scripted(steps: (() => { content: string; toolCalls: { id: string; name: string; arguments: string }[] })[]): ChatModel & { seen: LlmMessage[][] } {
    const seen: LlmMessage[][] = [];
    return { seen, complete: async (msgs) => { seen.push(structuredClone(msgs)); return steps.shift()!(); } };
  }

  it("connects memories both ways and hides archived ones", async () => {
    const m = new Memory(db);
    const story = await m.saveItem({ category: "project", title: "Fox novel", content: "" });
    const hero = await m.saveItem({ category: "character", title: "Ember", content: "the fox" });
    expect(m.link(hero.id, story.id, "character in")).toBe(true);
    expect(m.link(story.id, hero.id)).toBe(false); // already connected
    expect(m.link(story.id, story.id)).toBe(false);
    expect(m.linksOf(story.id)).toEqual([{ id: hero.id, title: "Ember", category: "character", label: "character in" }]);
    expect(m.linksOf(hero.id).map((l) => l.title)).toEqual(["Fox novel"]);
    m.setArchived(hero.id, true);
    expect(m.linksOf(story.id)).toEqual([]);
    expect(m.unlink(story.id, hero.id)).toBe("character in");
    expect(m.unlink(story.id, hero.id)).toBeNull();
  });

  it("saves a piece of a project already linked, shows the web to the model, and undoes each step", async () => {
    const m = new Memory(db);
    const ch = new Changes(db, m);
    const story = await m.saveItem({ category: "project", title: "Fox novel", content: "A fox with superpowers", tags: ["fox"] });
    const model = scripted([
      tool("save_memory", { category: "character", title: "Ember", content: "The fox heroine", link_to: [story.id, 999] }),
      tool("update_memory", { id: story.id, title: "Fox saga" }),
      tool("add_to_memory", { id: story.id, note: "Set in Ohio", tags: ["ohio"] }),
      done,
    ]);
    const a = new Assistant(db, m, ch, () => model);
    const out = await a.handle("the fox novel has a heroine named Ember");
    expect(model.seen[0][0].content).toContain(`Projects: Fox novel (id ${story.id})`);
    const [saved, edited, noted] = out.assistant.actions;
    const ember = m.getItem(saved.itemId!)!;
    expect(m.linksOf(story.id).map((l) => l.title)).toEqual(["Ember"]);
    expect(m.getItem(story.id)).toMatchObject({ title: "Fox saga", tags: ["fox", "ohio"] });

    // The connection is visible to the model on later messages.
    const model2 = scripted([done]);
    await new Assistant(db, m, ch, () => model2).handle("tell me about the fox saga");
    expect(model2.seen[0][0].content).toContain('"connected_to":[{"id":' + ember.id);

    await ch.undo(noted.changeId!);
    expect(m.getItem(story.id)).toMatchObject({ notes: [], tags: ["fox"] });
    expect(await m.search("Ohio", { category: "project" })).toEqual([]);
    await ch.undo(edited.changeId!);
    expect(m.getItem(story.id)!.title).toBe("Fox novel");
    await ch.undo(saved.changeId!);
    expect(m.getItem(ember.id)!.archived).toBe(true);
    expect(m.linksOf(story.id)).toEqual([]);
    await ch.undo(saved.changeId!); // undoing twice is harmless
    expect(a.history().find((h) => h.actions.length === 3)!.actions.map((x) => x.undone)).toEqual([true, true, true]);
  });

  it("links and unlinks on request, undoably", async () => {
    const m = new Memory(db);
    const ch = new Changes(db, m);
    const x = await m.saveItem({ category: "idea", title: "X", content: "x" });
    const y = await m.saveItem({ category: "idea", title: "Y", content: "y" });
    const a = new Assistant(db, m, ch, () => scripted([tool("link_memories", { id: x.id, other_id: y.id, relation: "sequel to" }), done]));
    const linked = (await a.handle("link them")).assistant.actions[0];
    expect(linked.summary).toBe("Connected: X ↔ Y");
    const b = new Assistant(db, m, ch, () => scripted([tool("unlink_memories", { id: y.id, other_id: x.id }), done]));
    const unlinked = (await b.handle("unlink them")).assistant.actions[0];
    expect(m.linksOf(x.id)).toEqual([]);
    await ch.undo(unlinked.changeId!);
    expect(m.linksOf(x.id)[0]).toMatchObject({ id: y.id, label: "sequel to" });
    await ch.undo(linked.changeId!);
    expect(m.linksOf(x.id)).toEqual([]);
  });
});

describe("tidy-up", () => {
  const proposing = (calls: [string, unknown][]): ChatModel => ({
    complete: async () => ({ content: "", toolCalls: calls.map(([name, args], i) => ({ id: String(i), name, arguments: JSON.stringify(args) })) }),
  });

  async function setup() {
    const m = new Memory(db);
    const ch = new Changes(db, m);
    const fox1 = await m.saveItem({ category: "story idea", title: "Super fox", content: "Fox gets superpowers" });
    const fox2 = await m.saveItem({ category: "story ideas", title: "Fox hero", content: "A fox hit by a car becomes a hero" });
    await m.addNote(fox2.id, "Her name is Ember");
    const hero = await m.saveItem({ category: "character", title: "Ember", content: "fox heroine" });
    m.link(fox2.id, hero.id);
    return { m, ch, fox1, fox2, hero };
  }

  it("queues proposals without changing anything, and never repeats one", async () => {
    const { m, ch, fox1, fox2, hero } = await setup();
    const model = proposing([
      ["propose_merge", { keep_id: fox1.id, merge_ids: [fox2.id, fox1.id, 999], reason: "same story" }],
      ["propose_category", { id: fox2.id, category: "Story Idea", reason: "duplicate category" }],
      ["propose_category", { id: fox1.id, category: "story idea", reason: "no-op" }], // already there
      ["propose_link", { id: fox2.id, other_id: hero.id, reason: "already linked" }],
      ["propose_link", { id: fox1.id, other_id: hero.id, reason: "her story" }],
      ["propose_merge", { keep_id: 999, merge_ids: [fox1.id], reason: "bogus" }],
    ]);
    const tidy = new Tidy(db, m, ch, () => model);
    expect(await tidy.run()).toBe(3);
    expect(tidy.pendingCount()).toBe(3);
    expect(m.listItems()).toHaveLength(3); // nothing changed yet
    expect(m.getItem(fox2.id)!.category).toBe("story ideas");
    expect(await tidy.run()).toBe(0); // same proposals again
    const merge = tidy.list().find((s) => s.kind === "merge")!;
    expect(merge.title).toBe("Merge 2 memories into “Super fox”");
    expect(merge.detail).toEqual(["Keep: Super fox — Fox gets superpowers", "Fold in: Fox hero — A fox hit by a car becomes a hero"]);
    tidy.dismiss(merge.id);
    expect(await tidy.run()).toBe(0); // a dismissed proposal stays dismissed
    expect(tidy.pendingCount()).toBe(2);
    expect(tidy.lastRun()).not.toBeNull();
  });

  it("merges on acceptance, keeps everything findable, and undoes cleanly", async () => {
    const { m, ch, fox1, fox2, hero } = await setup();
    const tidy = new Tidy(db, m, ch, () => proposing([["propose_merge", { keep_id: fox1.id, merge_ids: [fox2.id], reason: "same story" }]]));
    await tidy.run();
    const s = tidy.list()[0];
    await tidy.accept(s.id);
    const kept = m.getItem(fox1.id)!;
    expect(kept.notes.map((n) => n.text)).toEqual(["Fox hero: A fox hit by a car becomes a hero", "Her name is Ember"]);
    expect(m.getItem(fox2.id)!.archived).toBe(true);
    expect(m.linksOf(fox1.id).map((l) => l.id)).toEqual([hero.id]); // connection carried over
    expect((await m.search("hit by a car")).map((h) => h.id)).toEqual([fox1.id]);
    const accepted = tidy.list()[0];
    expect(accepted).toMatchObject({ status: "accepted", undone: false });
    await expect(tidy.accept(s.id)).rejects.toThrow("no longer open");

    await ch.undo(accepted.changeId!);
    expect(m.getItem(fox1.id)!.notes).toEqual([]);
    expect(m.getItem(fox2.id)).toMatchObject({ archived: false, notes: [{ text: "Her name is Ember" }] });
    expect(m.linksOf(fox1.id)).toEqual([]);
    expect(m.linksOf(fox2.id).map((l) => l.id)).toEqual([hero.id]);
    expect(tidy.list()[0].undone).toBe(true);
  });

  it("applies category and link proposals, and drops ones that no longer apply", async () => {
    const { m, ch, fox1, fox2, hero } = await setup();
    const tidy = new Tidy(db, m, ch, () => proposing([
      ["propose_category", { id: fox2.id, category: "story idea", reason: "r" }],
      ["propose_link", { id: fox1.id, other_id: hero.id, reason: "r" }],
    ]));
    await tidy.run();
    const [link, cat] = tidy.list();
    await tidy.accept(cat.id);
    expect(m.getItem(fox2.id)!.category).toBe("story idea");
    m.setArchived(hero.id, true); // the user archived it before deciding
    expect(tidy.list().filter((s) => s.status === "pending")).toEqual([]);
    await expect(tidy.accept(link.id)).rejects.toThrow();
    await ch.undo(tidy.list()[0].changeId!);
    expect(m.getItem(fox2.id)!.category).toBe("story ideas");
  });

  it("does nothing with fewer than two memories", async () => {
    const m = new Memory(db);
    const tidy = new Tidy(db, m, new Changes(db, m), () => ({ complete: async () => { throw new Error("should not be called"); } }));
    expect(await tidy.run()).toBe(0);
  });
});

describe("briefing", () => {
  it("picks recent items, older items to revisit, and projects", async () => {
    const m = new Memory(db);
    const proj = await m.saveItem({ category: "project", title: "Fox novel", content: "" });
    const old1 = await m.saveItem({ category: "idea", title: "Old one", content: "x" });
    const old2 = await m.saveItem({ category: "idea", title: "Old two", content: "y" });
    const fresh = await m.saveItem({ category: "idea", title: "Fresh", content: "z" });
    m.link(proj.id, fresh.id);
    const longAgo = new Date(Date.now() - 30 * 86400_000).toISOString();
    db.prepare("UPDATE items SET created_at = ?, updated_at = ? WHERE id IN (?, ?)").run(longAgo, longAgo, old1.id, old2.id);
    const b = buildBriefing(m, 2);
    expect(b).toMatchObject({ total: 4, addedThisWeek: 2, pendingSuggestions: 2 });
    expect(b.revisit.map((i) => i.title).sort()).toEqual(["Old one", "Old two"]);
    expect(b.recent.slice(0, 2).map((i) => i.title).sort()).toEqual(["Fox novel", "Fresh"]);
    expect(b.projects).toEqual([{ item: expect.objectContaining({ title: "Fox novel" }), linked: 1 }]);
    expect(buildBriefing(m, 0).revisit.map((i) => i.id)).toEqual(b.revisit.map((i) => i.id)); // stable within a day

    let calls = 0;
    const model: ChatModel = { complete: async (msgs) => { calls++; expect(msgs[1].content).toContain("Old one"); return { content: " Good morning. ", toolCalls: [] }; } };
    expect(await briefingNote(db, b, model)).toBe("Good morning.");
    expect(await briefingNote(db, b, model)).toBe("Good morning.");
    expect(calls).toBe(1); // written once per day
  });

  it("has nothing to say about an empty memory", async () => {
    const m = new Memory(db);
    const b = buildBriefing(m, 0);
    expect(b).toMatchObject({ total: 0, recent: [], revisit: [], projects: [] });
    expect(await briefingNote(db, b, { complete: async () => { throw new Error("should not be called"); } })).toBe("");
  });
});

describe("files", () => {
  function tree() {
    const root = mkdtempSync(join(tmpdir(), "lh-files-"));
    mkdirSync(join(root, "Stories", "Fox novel"), { recursive: true });
    mkdirSync(join(root, ".git"));
    writeFileSync(join(root, "Stories", "Fox novel", "Chapter 7 draft.txt"), "Frank leveled up.");
    writeFileSync(join(root, "Stories", "chapter 10 notes.md"), "# notes");
    writeFileSync(join(root, "Stories", "chapter 2 notes.md"), "# notes");
    writeFileSync(join(root, "taxes.pdf"), "%PDF");
    writeFileSync(join(root, "desktop.ini"), "x");
    writeFileSync(join(root, "pixel.png"), Buffer.from("iVBORw0KGgo=", "base64"));
    return root;
  }

  it("lists folders first, hides system clutter, and sorts names the way people read them", () => {
    const root = tree();
    const l = listFolder(root);
    expect(l.entries.map((e) => e.name)).toEqual(["Stories", "pixel.png", "taxes.pdf"]);
    expect(l.entries[0]).toMatchObject({ isDir: true, ext: "" });
    expect(l.entries[2]).toMatchObject({ isDir: false, ext: ".pdf", size: 4 });
    expect(l.parent).toBe(tmpdir());
    expect(listFolder(join(root, "Stories")).entries.map((e) => e.name)).toEqual(["Fox novel", "chapter 2 notes.md", "chapter 10 notes.md"]);
    expect(() => listFolder(join(root, "nope"))).toThrow();
    expect(breadcrumbs(join(root, "Stories")).at(-1)).toEqual({ name: "Stories", path: join(root, "Stories") });
    expect(isFolder(root)).toBe(true);
    expect(isFolder(join(root, "taxes.pdf"))).toBe(false);
  });

  it("searches names in subfolders, needing every word, within a limit", () => {
    const root = tree();
    expect(searchFiles(root, "chapter").results.map((e) => e.name).sort()).toEqual(["Chapter 7 draft.txt", "chapter 10 notes.md", "chapter 2 notes.md"]);
    expect(searchFiles(root, "CHAPTER draft").results.map((e) => e.name)).toEqual(["Chapter 7 draft.txt"]);
    expect(searchFiles(root, "fox").results.map((e) => e.isDir)).toEqual([true]);
    expect(searchFiles(root, "git").results).toEqual([]); // hidden folders are not searched
    expect(searchFiles(root, "  ")).toEqual({ results: [], complete: true });
    expect(searchFiles(root, "chapter", { limit: 1 })).toMatchObject({ complete: false, results: [expect.anything()] });
  });

  it("previews text and images and explains what it cannot show", () => {
    const root = tree();
    expect(previewFile(join(root, "Stories", "Fox novel", "Chapter 7 draft.txt"))).toEqual({ kind: "text", text: "Frank leveled up.", truncated: false });
    expect(previewFile(join(root, "pixel.png"))).toEqual({ kind: "image", dataUrl: "data:image/png;base64,iVBORw0KGgo=" });
    expect(previewFile(join(root, "taxes.pdf"))).toMatchObject({ kind: "none", reason: expect.stringContaining("No preview") });
    expect(previewFile(join(root, "gone.txt"))).toMatchObject({ kind: "none", reason: expect.stringContaining("no longer") });
    writeFileSync(join(root, "big.log"), "x".repeat(150 * 1024));
    const big = previewFile(join(root, "big.log"));
    expect(big).toMatchObject({ kind: "text", truncated: true });
    expect((big as any).text.length).toBe(100 * 1024);
  });
});

describe("focus sessions", () => {
  const scr = (id: number, x: number, primary = false) => ({ id, primary, bounds: { x, y: 0, width: 1920, height: 1080 }, workArea: { x, y: 0, width: 1920, height: 1040 } });

  it("covers every screen but the main one, with the timer on the first of them", () => {
    const plan = planFocusWindows([scr(3, 3840), scr(1, 0, true), scr(2, 1920)]);
    expect(plan.map((p) => [p.screenId, p.kind, p.timer])).toEqual([[2, "cover", true], [3, "cover", false]]);
    expect(plan[0].bounds).toEqual({ x: 1920, y: 0, width: 1920, height: 1080 }); // the whole screen, taskbar included
    expect(plan.some((p) => p.screenId === 1)).toBe(false);
    // A screen to the left of the main one is covered too.
    expect(planFocusWindows([scr(1, 0, true), scr(2, -1920)]).map((p) => [p.screenId, p.timer])).toEqual([[2, true]]);
  });

  it("floats a small timer in the corner when there is only one screen", () => {
    const [pill, ...rest] = planFocusWindows([scr(1, 0, true)]);
    expect(rest).toEqual([]);
    expect(pill).toMatchObject({ kind: "pill", timer: true });
    expect(pill.bounds.x + pill.bounds.width).toBeLessThan(1920);
    expect(pill.bounds.y + pill.bounds.height).toBeLessThan(1040); // clear of the taskbar
    expect(pill.bounds.width).toBeLessThan(300);
  });

  it("keeps the project list and a log of sessions", () => {
    const focus = new Focus(db);
    const novel = focus.saveProject({ name: " Fox novel ", appPath: "C:\\Program Files\\Scrivener3\\Scrivener.exe", minutes: 45 });
    focus.saveProject({ name: "admin" });
    expect(focus.projects().map((p) => [p.name, p.minutes])).toEqual([["admin", 25], ["Fox novel", 45]]);
    expect(appLabel(novel.appPath)).toBe("Scrivener");
    expect(appLabel("C:\\Users\\me\\Start Menu\\Scrivener 3.lnk")).toBe("Scrivener 3");
    expect(focus.saveProject({ id: novel.id, appPath: null }).appPath).toBeNull();
    expect(focus.saveProject({ id: novel.id, minutes: 9999 }).minutes).toBe(480);
    expect(() => focus.saveProject({ name: "  " })).toThrow("name");
    expect(cleanMinutes("abc")).toBe(25);
    expect(cleanMinutes(0)).toBe(25);

    const t0 = new Date(Date.now() - 3600_000);
    const done = focus.startSession("Fox novel", 30, t0);
    focus.endSession(done.id, true, new Date(t0.getTime() + 30 * 60_000));
    const cut = focus.startSession("admin", 25, new Date(t0.getTime() + 40 * 60_000));
    focus.endSession(cut.id, false, new Date(t0.getTime() + 50 * 60_000));
    expect(focus.recent().map((s) => [s.project, s.completed])).toEqual([["admin", false], ["Fox novel", true]]);
    expect(focus.minutesSince(new Date(Date.now() - 7 * 86_400_000))).toBe(40); // 30 finished + 10 before stopping
    expect(focus.endSession(done.id, false).completed).toBe(true); // an ended session cannot be re-ended

    // A session cut off by a crash is closed out when the app next starts.
    focus.startSession("Fox novel", 30);
    expect(new Focus(db).recent()[0]).toMatchObject({ project: "Fox novel", completed: false });
    focus.removeProject(novel.id);
    expect(focus.projects().map((p) => p.name)).toEqual(["admin"]);
    expect(focus.recent()).toHaveLength(3); // history survives removing the project
  });
});

describe("tasks and reminders", () => {
  it("keeps tasks in order, rings each reminder once, and rings again when it is moved", () => {
    const tasks = new Tasks(db);
    const later = tasks.add({ title: "Later", due: "2030-05-02" });
    const sooner = tasks.add({ title: "Sooner", due: "2030-05-01T09:00", remind_at: "2030-05-01T08:00" });
    const someday = tasks.add({ title: "Someday" });
    expect(tasks.list().map((t) => t.title)).toEqual(["Sooner", "Later", "Someday"]);
    expect(later.due).toBe("2030-05-02");
    expect(sooner.remind_at).toBe(new Date("2030-05-01T08:00").toISOString());

    expect(tasks.takeDueReminders(new Date("2030-05-01T07:59"))).toEqual([]);
    expect(tasks.takeDueReminders(new Date("2030-05-01T08:00")).map((t) => t.title)).toEqual(["Sooner"]);
    expect(tasks.takeDueReminders(new Date("2030-05-01T08:05"))).toEqual([]);
    tasks.update(sooner.id, { remind_at: "2030-05-01T08:30" });
    expect(tasks.takeDueReminders(new Date("2030-05-01T08:31"))).toHaveLength(1);

    tasks.update(someday.id, { done: true });
    expect(tasks.list().map((t) => t.title)).toEqual(["Sooner", "Later"]);
    expect(tasks.list({ includeDone: true }).map((t) => t.title)).toEqual(["Sooner", "Later", "Someday"]);
    tasks.update(sooner.id, { remind_at: "2030-06-01T08:00", done: true });
    expect(tasks.takeDueReminders(new Date("2031-01-01"))).toEqual([]); // finished tasks stay quiet
    tasks.remove(later.id);
    expect(tasks.get(later.id)).toBeNull();
    expect(() => tasks.add({ title: " " })).toThrow("needs a title");
    expect(() => tasks.add({ title: "x", remind_at: "next tuesday" })).toThrow("2026-12-15T15:00");
    expect(tasks.update(sooner.id, { due: "" }).due).toBeNull();
  });
});

describe("google calendar", () => {
  let mock: Awaited<ReturnType<typeof startMockLlm>>;
  let saved: string | null;
  const endpoints = () => { const base = mock.url.replace(/\/v1$/, "/google"); return { auth: base + "/auth", token: base + "/token", api: base + "/calendar/v3" }; };
  const browser = async (url: string) => void (await fetch(url)); // "the user clicks Allow"
  const make = (client = { clientId: "test-client.apps.googleusercontent.com", clientSecret: "test-secret" }) =>
    new GoogleCalendar(() => client, { load: () => saved, save: (t) => (saved = t) }, endpoints(), () => "America/Chicago");
  beforeEach(async () => { mock = await startMockLlm(); saved = null; });
  afterEach(() => mock.server.close());

  it("signs in through the browser and keeps the lasting sign-in", async () => {
    const cal = make();
    expect(cal.connected).toBe(false);
    await expect(cal.listEvents(new Date(), new Date())).rejects.toThrow("not connected");
    await cal.connect(browser);
    expect(cal.connected).toBe(true);
    expect(saved).toBe("rt-1");
    const first = mock.state.google.tokenRequests[0];
    expect(first.grant_type).toBe("authorization_code");
    expect(first.code_verifier.length).toBeGreaterThan(42);
    // A later start of the app has only the stored sign-in and gets a new access token by itself.
    const again = make();
    expect(await again.listEvents(new Date("2030-01-01"), new Date("2030-02-01"))).toEqual([]);
    expect(mock.state.google.tokenRequests.at(-1).grant_type).toBe("refresh_token");
  });

  it("rejects wrong credentials and a sign-in that was not started here", async () => {
    await expect(make({ clientId: "nope", clientSecret: "nope" }).connect(browser)).rejects.toThrow("did not recognise");
    await expect(make({ clientId: "", clientSecret: "" }).connect(browser)).rejects.toThrow("client ID");
    // Someone else calling the one-time address with a made-up state gets nowhere.
    const cal = make();
    await expect(cal.connect(async (url) => {
      const redirect = new URL(url).searchParams.get("redirect_uri");
      expect((await fetch(`${redirect}/?code=stolen&state=wrong`)).status).toBe(400);
    }, 300)).rejects.toThrow("took too long");
    expect(saved).toBeNull();
    await expect(cal.connect(async (url) => { const u = new URL(url).searchParams; await fetch(`${u.get("redirect_uri")}/?error=access_denied&state=${u.get("state")}`); })).rejects.toThrow("not granted");
  });

  it("creates, lists, moves and deletes events", async () => {
    const cal = make();
    await cal.connect(browser);
    const dentist = await cal.createEvent({ title: "Dentist", start: "2030-03-05T15:00", location: "Main St" });
    expect(dentist).toMatchObject({ title: "Dentist", allDay: false, location: "Main St", start: new Date("2030-03-05T15:00").toISOString(), end: new Date("2030-03-05T16:00").toISOString() });
    expect(mock.state.google.events[0].start.timeZone).toBe("America/Chicago");
    const trip = await cal.createEvent({ title: "Trip", start: "2030-03-07", end: "2030-03-09" });
    expect(trip).toMatchObject({ allDay: true, start: "2030-03-07", end: "2030-03-09" });
    expect(mock.state.google.events[1].end.date).toBe("2030-03-10"); // Google counts the end day as exclusive

    expect((await cal.listEvents(new Date("2030-03-01T00:00"), new Date("2030-03-31T00:00"))).map((e) => e.title)).toEqual(["Dentist", "Trip"]);
    expect(await cal.listEvents(new Date("2030-03-06T00:00"), new Date("2030-03-06T23:00"))).toEqual([]);

    const moved = await cal.updateEvent(dentist.id, { start: "2030-03-06T10:30" });
    expect(moved.end).toBe(new Date("2030-03-06T11:30").toISOString()); // still one hour long
    expect((await cal.updateEvent(trip.id, { start: "2030-03-10" })).end).toBe("2030-03-12");
    expect((await cal.updateEvent(dentist.id, { title: "Dentist (cleaning)" })).start).toBe(moved.start);

    await cal.deleteEvent(dentist.id);
    await expect(cal.getEvent(dentist.id)).rejects.toThrow("no longer on the calendar");
    await expect(cal.createEvent({ title: "Backwards", start: "2030-03-05T15:00", end: "2030-03-05T14:00" })).rejects.toThrow("ends before it starts");
    await expect(cal.createEvent({ title: "", start: "2030-03-05" })).rejects.toThrow("needs a title");
  });

  it("recovers from an expired access token, and says so when Google has signed the app out", async () => {
    const cal = make();
    await cal.connect(browser);
    mock.state.google.accessTokens.clear(); // Google forgets the short-lived token
    expect(await cal.listEvents(new Date("2030-01-01"), new Date("2030-01-02"))).toEqual([]);
    mock.state.google.accessTokens.clear();
    mock.state.google.refreshToken = "revoked-elsewhere";
    await expect(cal.listEvents(new Date("2030-01-01"), new Date("2030-01-02"))).rejects.toThrow("signed Life Hub out");
    expect(cal.connected).toBe(false);
  });

  it("connects through a robot account once the calendar is shared with it", async () => {
    const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const keyFile = JSON.stringify({ type: "service_account", client_email: "life-hub@proj.iam.gserviceaccount.com", private_key: pair.privateKey.export({ type: "pkcs8", format: "pem" }), token_uri: "https://evil.example/token" });
    mock.state.google.service = { email: "life-hub@proj.iam.gserviceaccount.com", publicKey: pair.publicKey.export({ type: "spki", format: "pem" }), sharedCalendar: null, readOnly: false };
    let stored: any = null;
    const cal = new GoogleCalendar(() => null, { load: () => null, save: () => {} }, endpoints(), () => "America/Chicago", { load: () => stored, save: (a) => (stored = a) });

    expect(() => cal.setServiceKey("{}")).toThrow("not a service account key");
    expect(() => cal.setServiceKey(JSON.stringify({ installed: { client_id: "x" } }))).toThrow("OAuth client file");
    expect(() => cal.setServiceKey("MZ...")).toThrow("not a Google key file");
    await expect(cal.connectService("me@example.com")).rejects.toThrow("key file first");
    expect(cal.setServiceKey(keyFile)).toBe("life-hub@proj.iam.gserviceaccount.com");
    expect(cal.connected).toBe(false);

    await expect(cal.connectService("me@example.com")).rejects.toThrow("shared with life-hub@proj.iam.gserviceaccount.com"); // not shared yet
    mock.state.google.service.sharedCalendar = "me@example.com";
    mock.state.google.service.readOnly = true;
    await expect(cal.connectService("me@example.com")).rejects.toThrow("Make changes to events");
    expect(cal.connected).toBe(false);
    mock.state.google.service.readOnly = false;
    await expect(cal.connectService("typo@example.com")).rejects.toThrow('no calendar "typo@example.com"');
    await cal.connectService(" me@example.com ");
    expect(cal.mode).toBe("service");
    expect(mock.state.google.events).toEqual([]); // the connection check cleaned up after itself

    const e = await cal.createEvent({ title: "Dentist", start: "2030-03-05T15:00" });
    expect((await cal.listEvents(new Date("2030-03-05T00:00"), new Date("2030-03-06T00:00"))).map((x) => x.title)).toEqual(["Dentist"]);
    await cal.updateEvent(e.id, { title: "Dentist!" });
    await cal.deleteEvent(e.id);
    // A fresh start of the app has only what was stored, and it never signs out.
    const again = new GoogleCalendar(() => null, { load: () => null, save: () => {} }, endpoints(), undefined, { load: () => stored, save: (a) => (stored = a) });
    expect(again.connected).toBe(true);
    expect(await again.listEvents(new Date("2030-03-01"), new Date("2030-03-02"))).toEqual([]);

    cal.disconnect();
    expect(cal.connected).toBe(false);
    expect(stored.email).toBe("life-hub@proj.iam.gserviceaccount.com"); // the key is kept so reconnecting is one step
    // A key Google no longer knows is explained.
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 });
    cal.setServiceKey(JSON.stringify({ type: "service_account", client_email: "life-hub@proj.iam.gserviceaccount.com", private_key: other.privateKey.export({ type: "pkcs8", format: "pem" }) }));
    await expect(cal.connectService("me@example.com")).rejects.toThrow("rejected the service account key");
  });

  it("lets Petunia schedule an appointment with a reminder, and undoes both", async () => {
    const cal = make();
    await cal.connect(browser);
    const m = new Memory(db);
    const changes = new Changes(db, m);
    const planner = { tasks: new Tasks(db), calendar: cal };
    registerPlannerUndo(changes, planner);
    const seen: LlmMessage[][] = [];
    const script = [
      [{ name: "create_event", args: { title: "Dentist", start: "2030-03-05T15:00" } }, { name: "add_task", args: { title: "Get lunch before the dentist", remind_at: "2030-03-05T13:00" } }],
      [{ name: "list_events", args: { from: "2030-03-05", to: "2030-03-05" } }, { name: "list_tasks", args: {} }],
    ];
    const model: ChatModel = { complete: async (msgs, tools) => {
      seen.push(structuredClone(msgs));
      expect(tools.map((t) => t.name)).toEqual(expect.arrayContaining(["add_task", "create_event", "save_memory"]));
      const calls = script.shift();
      return calls ? { content: "", toolCalls: calls.map((c, i) => ({ id: `${script.length}-${i}`, name: c.name, arguments: JSON.stringify(c.args) })) } : { content: "Done.", toolCalls: [] };
    } };
    const a = new Assistant(db, m, changes, () => model, undefined, planner);
    const out = await a.handle("dentist tuesday at 3, remind me 2 hours before to get lunch");
    expect(seen[0][0].content).toContain("Google Calendar is connected");
    const results = seen[2].filter((x) => x.role === "tool").map((x) => JSON.parse(x.content));
    // Both the appointment and the reminder are on Google Calendar; nothing dated stays only in Life Hub.
    expect(results[2].events).toEqual([
      { id: "ev2", kind: "to-do or reminder", done: false, title: "Get lunch before the dentist", start: "2030-03-05T13:00 (Tue)", end: "2030-03-05T13:15 (Tue)" },
      { id: "ev1", title: "Dentist", start: "2030-03-05T15:00 (Tue)", end: "2030-03-05T16:00 (Tue)" },
    ]);
    expect(results[3].tasks).toEqual([]);
    const reminder = mock.state.google.events.find((e: any) => e.id === "ev2");
    expect(reminder.reminders).toEqual({ useDefault: false, overrides: [{ method: "popup", minutes: 0 }] }); // the phone buzzes at 1:00
    expect((await cal.getEvent("ev2")).reminder).toBe(true);
    expect((await cal.getEvent("ev1")).reminder).toBe(false);
    expect(seen[0][0].content).toContain("ANYTHING with a date or time goes on Google Calendar");
    const undoable = out.assistant.actions.filter((x) => x.changeId);
    expect(undoable.map((x) => x.summary.split(":")[0])).toEqual(["Added to calendar", "Added to calendar"]);
    for (const x of undoable) await changes.undo(x.changeId!);
    expect(mock.state.google.events).toEqual([]);
    expect(planner.tasks.list()).toEqual([]);
  });

  it("changes and deletes through Petunia with undo, and explains when the calendar is not connected", async () => {
    const cal = make();
    const m = new Memory(db);
    const changes = new Changes(db, m);
    const planner = { tasks: new Tasks(db), calendar: cal };
    registerPlannerUndo(changes, planner);
    const actions: any[] = [];
    await expect(runPlannerTool("create_event", { title: "X", start: "2030-03-05" }, planner, changes, actions)).rejects.toThrow("not connected");
    expect(plannerPrompt(planner).join("\n")).toContain("NOT connected");
    await cal.connect(browser);
    const made: any = await runPlannerTool("create_event", { title: "Lunch", start: "2030-03-05T12:00" }, planner, changes, actions);
    await runPlannerTool("update_event", { id: made.event.id, start: "2030-03-05T13:00", title: "Late lunch" }, planner, changes, actions);
    await changes.undo(actions.at(-1).changeId);
    expect(await cal.getEvent(made.event.id)).toMatchObject({ title: "Lunch", start: new Date("2030-03-05T12:00").toISOString(), end: new Date("2030-03-05T13:00").toISOString() });
    await runPlannerTool("delete_event", { id: made.event.id }, planner, changes, actions);
    expect(mock.state.google.events).toEqual([]);
    await changes.undo(actions.at(-1).changeId);
    expect(mock.state.google.events.map((e: any) => e.summary)).toEqual(["Lunch"]);
    mock.state.google.events.length = 0;

    // With the calendar connected a dated to-do goes to Google (all day), and an undated one stays on the list.
    const dated: any = await runPlannerTool("add_task", { title: "Renew passport", due: "2030-03-06" }, planner, changes, actions);
    expect(dated).toMatchObject({ on_google_calendar: true, event: { title: "Renew passport", start: "2030-03-06 (Wed, all day)" } });
    expect(planner.tasks.list()).toEqual([]);
    const noisy: any = await runPlannerTool("create_event", { title: "Shift", start: "2030-03-07T09:00", end: "2030-03-07T17:00", notify_minutes_before: 30 }, planner, changes, actions);
    expect(mock.state.google.events.find((e: any) => e.id === noisy.event.id).reminders.overrides).toEqual([{ method: "popup", minutes: 30 }]);
    const t: any = await runPlannerTool("add_task", { title: "Call mom" }, planner, changes, actions);
    await expect(runPlannerTool("update_task", { id: t.task.id, due: "2030-03-06" }, planner, changes, actions)).rejects.toThrow("live on the calendar");
    await runPlannerTool("update_task", { id: t.task.id, done: true }, planner, changes, actions);
    expect(actions.at(-1).summary).toBe("Marked done: Call mom");
    await changes.undo(actions.at(-1).changeId);
    expect(planner.tasks.get(t.task.id)!.done_at).toBeNull();
    await runPlannerTool("delete_task", { id: t.task.id }, planner, changes, actions);
    expect(planner.tasks.list()).toEqual([]);
    await changes.undo(actions.at(-1).changeId);
    expect(planner.tasks.list().map((x) => x.title)).toEqual(["Call mom"]);
  });
});

describe("conversations", () => {
  function setup() {
    const m = new Memory(db);
    const seen: LlmMessage[][] = [];
    let next: (() => any) | null = null;
    const model: ChatModel = { complete: async (msgs) => { seen.push(structuredClone(msgs)); const r = next?.(); next = null; return r ?? { content: "ok", toolCalls: [] }; } };
    const a = new Assistant(db, m, new Changes(db, m), () => model);
    const said = () => seen.at(-1)!.filter((x) => x.role !== "system").map((x) => x.content);
    return { a, seen, said, ask: () => (next = () => ({ content: "", toolCalls: [{ id: "q", name: "ask_user", arguments: JSON.stringify({ question: "6am or 6pm?", options: ["6am", "6pm"] }) }] })) };
  }
  const ageMessages = (minutes: number) => db.prepare("UPDATE messages SET created_at = ?").run(new Date(Date.now() - minutes * 60_000).toISOString());

  it("carries the chat along within a conversation, and drops it after New chat", async () => {
    const { a, said } = setup();
    await a.handle("first thing");
    await a.handle("second thing");
    expect(said()).toEqual(["first thing", "ok", "second thing"]);
    a.newChat();
    a.newChat(); // pressing twice changes nothing
    await a.handle("third thing");
    expect(said()).toEqual(["third thing"]);
    await a.handle("fourth thing");
    expect(said()).toEqual(["third thing", "ok", "fourth thing"]);
    const history = a.history();
    expect(history).toHaveLength(8); // nothing is deleted from the screen
    expect(history.filter((h) => h.startsChat).map((h) => h.content)).toEqual(["third thing"]);
  });

  it("starts fresh by itself after a quiet spell, unless a question is still waiting", async () => {
    const { a, said, ask } = setup();
    await a.handle("morning thought");
    ageMessages(CHAT_IDLE_MINUTES - 5);
    await a.handle("soon after");
    expect(said()).toEqual(["morning thought", "ok", "soon after"]);
    ageMessages(CHAT_IDLE_MINUTES + 5);
    await a.handle("much later");
    expect(said()).toEqual(["much later"]);

    ask();
    await a.handle("remind me at 6");
    ageMessages(CHAT_IDLE_MINUTES + 5);
    await a.handle("6pm");
    expect(said()).toEqual(["much later", "ok", "remind me at 6", "6am or 6pm?", "6pm"]);
  });

  it("keeps the message that held the idea as the original, not the answer to a follow-up question", async () => {
    const m = new Memory(db);
    const replies = [
      { content: "", toolCalls: [{ id: "1", name: "ask_user", arguments: JSON.stringify({ question: "Same story or separate?", options: ["Same story", "Separate character"] }) }] },
      { content: "", toolCalls: [{ id: "2", name: "save_memory", arguments: JSON.stringify({ category: "character", title: "Very strong muscular man", content: "A man with big muscles who is very strong." }) }] },
      { content: "Saved.", toolCalls: [] },
      { content: "", toolCalls: [{ id: "3", name: "save_memory", arguments: JSON.stringify({ category: "idea", title: "Glass lighthouse", content: "A lighthouse made of glass." }) }] },
      { content: "Saved.", toolCalls: [] },
    ];
    const a = new Assistant(db, m, new Changes(db, m), () => ({ complete: async () => replies.shift()! }));
    await a.handle("story idea: a guy with big muscles, he's real strong");
    await a.handle("Separate character");
    const strong = m.listItems({}).find((i) => i.title.startsWith("Very strong"))!;
    expect(m.getEntry(strong.entry_id!)!.text).toBe("story idea: a guy with big muscles, he's real strong");
    // The next ordinary message is its own original again.
    await a.handle("idea: a lighthouse made of glass");
    const glass = m.listItems({}).find((i) => i.title === "Glass lighthouse")!;
    expect(m.getEntry(glass.entry_id!)!.text).toBe("idea: a lighthouse made of glass");
  });

  it("removes memories when asked, all or nothing, and brings them back on undo", async () => {
    const m = new Memory(db);
    const changes = new Changes(db, m);
    const a1 = await m.saveItem({ category: "story idea", title: "Rock hero", content: "A guy finds a rock." });
    const a2 = await m.saveItem({ category: "project", title: "Rock-powered superhero story", content: "" });
    const keep = await m.saveItem({ category: "idea", title: "Glass lighthouse", content: "Keep me." });
    const replies = [
      { content: "", toolCalls: [{ id: "1", name: "remove_memories", arguments: JSON.stringify({ ids: [a1.id, 9999] }) }] }, // one wrong id
      { content: "", toolCalls: [{ id: "2", name: "remove_memories", arguments: JSON.stringify({ ids: [a1.id, a2.id] }) }] },
      { content: "Removed both.", toolCalls: [] },
    ];
    const seen: LlmMessage[][] = [];
    const a = new Assistant(db, m, changes, () => ({ complete: async (msgs, tools) => { seen.push(structuredClone(msgs)); expect(tools.map((t) => t.name)).toContain("remove_memories"); return replies.shift()!; } }));
    const out = await a.handle("delete my story ideas and projects");
    expect((seen[1].at(-1) as any).content).toContain("Nothing was removed");
    expect(m.listItems({}).map((i) => i.title)).toEqual(["Glass lighthouse"]);
    expect((await m.search("rock")).filter((h) => h.kind === "item")).toEqual([]);
    const chip = out.assistant.actions.find((x) => x.changeId)!;
    expect(chip.summary).toBe("Removed 2 memories: Rock hero, Rock-powered superhero story");
    await changes.undo(chip.changeId!);
    expect(m.listItems({}).map((i) => i.title).sort()).toEqual(["Glass lighthouse", "Rock hero", "Rock-powered superhero story"]);
    expect(keep.id).toBeGreaterThan(0);
  });

  it("tells the model that memories must stand alone", async () => {
    const { a, seen } = setup();
    await a.handle("hi");
    expect(seen[0][0].content).toContain("Every memory must stand on its own");
    expect(seen[0][0].content).toContain("Never put remarks meant for the user inside a memory");
  });
});

describe("file plans", () => {
  function setup() {
    const root = mkdtempSync(join(tmpdir(), "lh-plans-"));
    const home = join(root, "home");
    mkdirSync(join(home, "Downloads"), { recursive: true });
    mkdirSync(join(home, "AppData"));
    mkdirSync(join(root, "outside"));
    writeFileSync(join(home, "Downloads", "a.pdf"), "A");
    writeFileSync(join(home, "Downloads", "b.pdf"), "B");
    writeFileSync(join(home, "Downloads", "notes.txt"), "N");
    writeFileSync(join(root, "outside", "secret.txt"), "S");
    const trashed: string[] = [];
    const plans = new FilePlans(db, { roots: () => [home], blocked: () => [join(home, "AppData")], trash: async (p) => { trashed.push(p); rmSync(p, { recursive: true }); } });
    return { root, home, dl: join(home, "Downloads"), plans, trashed };
  }

  it("changes nothing when proposed, then moves on approval and puts everything back on undo", async () => {
    const { home, dl, plans } = setup();
    const taxes = join(home, "Documents", "Taxes");
    const plan = plans.propose("Sort PDFs", [
      { action: "create_folder", path: taxes },
      { action: "move", path: join(dl, "a.pdf"), destination: taxes }, // a folder: keep the name
      { action: "move", path: join(dl, "b.pdf"), destination: join(taxes, "b-2026.pdf") }, // a full path: rename
    ]);
    expect(plan.status).toBe("pending");
    expect(plan.operations[1]).toEqual({ type: "move", from: join(dl, "a.pdf"), to: join(taxes, "a.pdf") });
    expect(existsSync(taxes)).toBe(false);
    expect(readdirSync(dl).sort()).toEqual(["a.pdf", "b.pdf", "notes.txt"]);

    const done = await plans.approve(plan.id);
    expect(done).toMatchObject({ status: "done", completed: 3, problem: null });
    expect(readdirSync(taxes).sort()).toEqual(["a.pdf", "b-2026.pdf"]);
    expect(readFileSync(join(taxes, "b-2026.pdf"), "utf8")).toBe("B");
    expect(readdirSync(dl)).toEqual(["notes.txt"]);
    await expect(plans.approve(plan.id)).rejects.toThrow("no longer waiting");

    const undone = plans.undo(plan.id);
    expect(undone).toMatchObject({ status: "undone", undoNote: null });
    expect(readdirSync(dl).sort()).toEqual(["a.pdf", "b.pdf", "notes.txt"]);
    expect(existsSync(join(home, "Documents"))).toBe(false); // folders it created are gone again
    expect(() => plans.undo(plan.id)).toThrow("nothing to undo");
  });

  it("refuses plans that leave the allowed folders, overwrite, or use paths that do not exist", () => {
    const { root, home, dl, plans } = setup();
    const bad = (ops: any[]) => { try { plans.propose("x", ops); return ""; } catch (e) { return (e as Error).message; } };
    expect(bad([{ action: "move", path: join(root, "outside", "secret.txt"), destination: dl }])).toContain("outside the folders");
    expect(bad([{ action: "move", path: join(dl, "a.pdf"), destination: join(root, "outside") }])).toContain("outside the folders");
    expect(bad([{ action: "move", path: join(dl, "a.pdf"), destination: join(home, "AppData", "a.pdf") }])).toContain("outside the folders");
    expect(bad([{ action: "trash", path: home }])).toContain("outside the folders"); // the home folder itself is untouchable
    expect(bad([{ action: "move", path: join(dl, "..", "..", "outside", "secret.txt"), destination: dl }])).toContain("outside the folders");
    expect(bad([{ action: "move", path: join(dl, "a.pdf"), destination: join(dl, "b.pdf") }])).toContain("nothing is ever overwritten");
    expect(bad([{ action: "move", path: join(dl, "a.pdf"), destination: join(dl, "c.pdf") }, { action: "move", path: join(dl, "b.pdf"), destination: join(dl, "c.pdf") }])).toContain("nothing is ever overwritten");
    expect(bad([{ action: "move", path: join(dl, "ghost.pdf"), destination: home }])).toContain("does not exist");
    expect(bad([{ action: "move", path: join(dl, "a.pdf"), destination: home }, { action: "trash", path: join(dl, "a.pdf") }])).toContain("does not exist");
    expect(bad([{ action: "move", path: dl, destination: join(dl, "inner") }])).toContain("into itself");
    expect(bad([{ action: "move", path: "a.pdf", destination: dl }])).toContain("full path");
    expect(bad([{ action: "format_disk", path: dl }])).toContain("unknown action");
    expect(bad([])).toContain("at least one");
    expect(readdirSync(dl).sort()).toEqual(["a.pdf", "b.pdf", "notes.txt"]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM file_plans").get()).toEqual({ n: 0 }); // nothing invalid is stored
  });

  it("stops without overwriting if a file appears after the plan was made, and can still undo the part it did", async () => {
    const { home, dl, plans } = setup();
    const plan = plans.propose("Move both", [
      { action: "move", path: join(dl, "a.pdf"), destination: home },
      { action: "move", path: join(dl, "b.pdf"), destination: home },
    ]);
    writeFileSync(join(home, "b.pdf"), "someone else's file");
    const res = await plans.approve(plan.id);
    expect(res).toMatchObject({ status: "partial", completed: 1 });
    expect(res.problem).toContain("Stopped at step 2");
    expect(readFileSync(join(home, "b.pdf"), "utf8")).toBe("someone else's file");
    expect(existsSync(join(dl, "b.pdf"))).toBe(true);
    plans.undo(plan.id);
    expect(existsSync(join(dl, "a.pdf"))).toBe(true);
  });

  it("sends deletions to the Recycle Bin and says so on undo", async () => {
    const { dl, plans, trashed } = setup();
    const plan = plans.propose("Delete notes", [{ action: "trash", path: join(dl, "notes.txt") }]);
    expect(trashed).toEqual([]);
    await plans.approve(plan.id);
    expect(trashed).toEqual([join(dl, "notes.txt")]);
    expect(plans.undo(plan.id).undoNote).toContain("1 item is in the Recycle Bin");
  });

  it("cancels a pending plan and never runs it afterwards", async () => {
    const { home, dl, plans } = setup();
    const plan = plans.propose("Move", [{ action: "move", path: join(dl, "a.pdf"), destination: home }]);
    expect(plans.cancel(plan.id)!.status).toBe("cancelled");
    await expect(plans.approve(plan.id)).rejects.toThrow();
    expect(existsSync(join(dl, "a.pdf"))).toBe(true);
  });

  it("lets the assistant look, then propose, without touching anything", async () => {
    const { home, dl, plans } = setup();
    const m = new Memory(db);
    const seen: LlmMessage[][] = [];
    const steps = [
      { name: "list_folder", args: { path: dl } },
      { name: "find_files", args: { query: "pdf" } },
      { name: "propose_file_plan", args: { summary: "Tidy", operations: [{ action: "move", path: join(dl, "nope.pdf"), destination: home }] } }, // a guessed path
      { name: "propose_file_plan", args: { summary: "Tidy", operations: [{ action: "move", path: join(dl, "a.pdf"), destination: home }] } },
    ];
    const model: ChatModel = { complete: async (msgs, tools) => {
      seen.push(structuredClone(msgs));
      expect(tools.map((t) => t.name)).toContain("propose_file_plan");
      const s = steps.shift();
      return s ? { content: "", toolCalls: [{ id: String(steps.length), name: s.name, arguments: JSON.stringify(s.args) }] } : { content: "Waiting for approval.", toolCalls: [] };
    } };
    const a = new Assistant(db, m, new Changes(db, m), () => model, { plans, places: () => [{ name: "Home", path: home }] });
    const out = await a.handle("tidy my downloads", { view: "files", folder: dl });
    expect(seen[0][0].content).toContain(`browsing the folder ${dl}`);
    expect(seen[0][0].content).toContain(`Home = ${home}`);
    expect((seen[1].at(-1) as any).content).toContain('"name":"a.pdf"');
    expect((seen[2].at(-1) as any).content).toContain(`"searched_in":"${dl}"`.replace(/\\/g, "\\\\"));
    expect((seen[3].at(-1) as any).content).toContain("does not exist"); // the bad plan was rejected and explained
    const planAction = out.assistant.actions.find((x) => x.planId)!;
    expect(planAction).toMatchObject({ type: "plan", summary: "Tidy" });
    expect(plans.get(planAction.planId!)!.status).toBe("pending");
    expect(existsSync(join(dl, "a.pdf"))).toBe(true);
  });

  it("offers no file tools when file access is not set up", async () => {
    const m = new Memory(db);
    const model: ChatModel = { complete: async (msgs, tools) => { expect(tools.map((t) => t.name)).not.toContain("find_files"); expect(msgs[0].content).toContain("Calendar and tasks are not connected here"); expect(msgs[0].content).not.toContain("propose_file_plan"); return { content: "ok", toolCalls: [] }; } };
    await new Assistant(db, m, new Changes(db, m), () => model).handle("hi");
  });
});

describe("updates", () => {
  const installer = Buffer.from("installer bytes ".repeat(500));
  const sha = createHash("sha256").update(installer).digest("hex");
  async function fakeGitHub(release: (host: string) => unknown, status = 200, body: Buffer = installer) {
    const server = createServer((req, res) => {
      if (req.url === "/repos/o/r/releases/latest") { res.statusCode = status; return res.end(JSON.stringify(release(req.headers.host!))); }
      res.end(body);
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const host = `127.0.0.1:${(server.address() as any).port}`;
    return { server, source: { api: `http://${host}`, repo: "o/r", downloadHosts: [host] } };
  }
  const release = (digest: string | null = "sha256:" + sha, name = "Life.Hub.Setup.0.1.10.exe") => (host: string) => ({ tag_name: "v0.1.10", assets: [{ name: "notes.txt", browser_download_url: "x", size: 1 }, { name, browser_download_url: `http://${host}/dl`, size: installer.length, digest }] });

  it("orders versions by number, not by spelling", () => {
    expect(compareVersions("0.1.10", "0.1.9")).toBe(1);
    expect(compareVersions("v0.1.9", "0.1.9")).toBe(0);
    expect(compareVersions("0.1.9", "0.2")).toBe(-1);
  });

  it("offers a newer version, downloads it and verifies it", async () => {
    const gh = await fakeGitHub(release());
    try {
      const info = await checkForUpdate("0.1.9", gh.source);
      expect(info).toMatchObject({ current: "0.1.9", latest: "0.1.10", available: true, asset: { name: "Life.Hub.Setup.0.1.10.exe", sha256: sha } });
      const seen: number[] = [];
      const path = await downloadUpdate(info, mkdtempSync(join(tmpdir(), "lh-up-")), gh.source, (f) => seen.push(f));
      expect(readFileSync(path).equals(installer)).toBe(true);
      expect(seen.at(-1)).toBe(1);
      expect((await checkForUpdate("0.1.10", gh.source)).available).toBe(false);
      expect((await checkForUpdate("0.2.0", gh.source)).available).toBe(false);
    } finally { gh.server.close(); }
  });

  it("throws away a download that does not match what was published", async () => {
    const gh = await fakeGitHub(release("sha256:" + "0".repeat(64)));
    const dir = mkdtempSync(join(tmpdir(), "lh-up-"));
    try {
      const info = await checkForUpdate("0.1.9", gh.source);
      await expect(downloadUpdate(info, dir, gh.source)).rejects.toThrow("did not match");
      expect(readdirSync(dir)).toEqual([]);
    } finally { gh.server.close(); }
    const short = await fakeGitHub(release(null), 200, installer.subarray(0, 100));
    try {
      await expect(downloadUpdate(await checkForUpdate("0.1.9", short.source), dir, short.source)).rejects.toThrow("incomplete");
      expect(readdirSync(dir)).toEqual([]);
    } finally { short.server.close(); }
  });

  it("refuses to download from anywhere but the release host", async () => {
    const gh = await fakeGitHub(() => ({ tag_name: "v0.1.10", assets: [{ name: "Setup.exe", browser_download_url: "https://evil.example/Setup.exe", size: 10 }] }));
    try {
      const info = await checkForUpdate("0.1.9", gh.source);
      await expect(downloadUpdate(info, mkdtempSync(join(tmpdir(), "lh-up-")), gh.source)).rejects.toThrow("not on GitHub");
      await expect(downloadUpdate({ ...info, asset: { ...info.asset!, url: `http://${gh.source.downloadHosts[0]}/dl` } }, tmpdir(), { ...gh.source, downloadHosts: ["github.com"] })).rejects.toThrow("not on GitHub");
    } finally { gh.server.close(); }
  });

  it("explains a private or empty repository and an installer-less release", async () => {
    const none = await fakeGitHub(() => ({ message: "Not Found" }), 404);
    try { await expect(checkForUpdate("0.1.9", none.source)).rejects.toThrow("private"); } finally { none.server.close(); }
    const bare = await fakeGitHub(() => ({ tag_name: "v0.1.10", assets: [] }));
    try { expect(await checkForUpdate("0.1.9", bare.source)).toMatchObject({ available: false, asset: null }); } finally { bare.server.close(); }
    await expect(checkForUpdate("0.1.9", { api: "http://127.0.0.1:9", repo: "o/r", downloadHosts: [] })).rejects.toThrow("Couldn't reach GitHub");
  });
});

describe("apps strip", () => {
  it("reads the window list in every shape PowerShell produces", () => {
    const one = JSON.stringify({ pid: 12, name: "notepad", title: "a.txt - Notepad", path: "C:\\Windows\\notepad.exe" });
    expect(parseWindowList(one)).toEqual([{ hwnd: 0, pid: 12, name: "notepad", title: "a.txt - Notepad", path: "C:\\Windows\\notepad.exe" }]);
    const many = JSON.stringify([
      { pid: 30, name: "chrome", title: "Inbox", path: null },
      { pid: 12, name: "Code", title: "life-hub", path: "" },
      { pid: 99, name: "Life Hub", title: "Life Hub", path: null },
      { pid: 5, name: "TextInputHost", title: "Windows Input Experience" },
      { pid: 6, name: "ghost", title: "" },
      { pid: "x", name: "bad", title: "bad" },
    ]);
    expect(parseWindowList(many, [99]).map((a) => [a.pid, a.name, a.path])).toEqual([[30, "chrome", null], [12, "Code", null]]);
    expect(parseWindowList("")).toEqual([]);
    expect(parseWindowList("not json")).toEqual([]);
  });

  it("asks Windows for the list and to switch, and never builds a command from anything but a number", async () => {
    const scripts: string[] = [];
    const run = async (s: string) => { scripts.push(s); return JSON.stringify([{ pid: 3, name: "calc", title: "Calculator", path: null }]); };
    expect(await listOpenApps([], run)).toHaveLength(1);
    await activateApp(3, run);
    expect(scripts[0]).toContain("Get-Process");
    expect(scripts[1]).toContain("Get-Process -Id 3 ");
    expect(() => activateScript("3; Remove-Item C:" as any)).toThrow();
    expect(() => activateScript(-1)).toThrow();
    await expect(activateApp(3, async () => { throw new Error("gone"); })).rejects.toThrow("no longer open");
  });
});

describe("apps strip: every window", () => {
  const T = "\t";
  it("lists each window, names Store apps by title, and hides helpers and itself", () => {
    const lines = [
      ["1001", "50", "0", "C:\\Program Files\\Opera\\opera.exe", "YouTube - Opera"].join(T),
      ["1002", "50", "1", "C:\\Program Files\\Opera\\opera.exe", "Gmail - Opera"].join(T),
      ["1003", "60", "0", "C:\\Windows\\System32\\ApplicationFrameHost.exe", "Calculator"].join(T),
      ["1004", "70", "0", "C:\\Windows\\SystemApps\\TextInputHost.exe", "Windows Input Experience"].join(T),
      ["1005", "99", "0", "C:\\LifeHub\\Life Hub.exe", "Life Hub"].join(T),
      ["1006", "80", "0", "", "No path here"].join(T),
      ["bad", "1", "0", "x", "y"].join(T),
      ["1007", "81", "0", "C:\\a\\b.exe", ""].join(T),
      "",
    ];
    expect(parseHelperList(lines, [99])).toEqual([
      { hwnd: 1003, pid: 60, name: "Calculator", title: "Calculator", path: null },
      { hwnd: 1002, pid: 50, name: "opera", title: "Gmail - Opera", path: "C:\\Program Files\\Opera\\opera.exe" },
      { hwnd: 1001, pid: 50, name: "opera", title: "YouTube - Opera", path: "C:\\Program Files\\Opera\\opera.exe" },
      { hwnd: 1006, pid: 80, name: "program", title: "No path here", path: null },
    ]);
  });

  function fakeHelper(answer: (request: string) => string[] | null, opts: { ready?: boolean } = {}) {
    const state = { started: 0, requests: [] as string[], killed: 0 };
    const start = () => {
      state.started++;
      let onLine: (l: string) => void = () => {};
      let onExit = () => {};
      if (opts.ready !== false) setTimeout(() => onLine("ready"), 0);
      else setTimeout(() => onExit(), 0);
      return {
        write: (line: string) => { state.requests.push(line); const out = answer(line); if (out === null) setTimeout(() => onExit(), 0); else setTimeout(() => { for (const l of [...out, "<<end>>"]) onLine(l); }, 0); },
        onLine: (fn: (l: string) => void) => { onLine = fn; },
        onExit: (fn: () => void) => { onExit = fn; },
        kill: () => { state.killed++; },
      };
    };
    return { state, start };
  }

  it("keeps one helper running and asks it one thing at a time", async () => {
    const h = fakeHelper((r) => (r === "list" ? [["7", "3", "0", "C:\\x\\calc.exe", "Calculator"].join(T)] : r === "activate 7" ? ["ok"] : r === "activate 8" ? ["gone"] : ["denied"]));
    const lister = new WindowLister(h.start, 500);
    const [a, b, c] = await Promise.all([lister.list([]), lister.activate(7), lister.activate(8)]);
    expect(a).toEqual([{ hwnd: 7, pid: 3, name: "calc", title: "Calculator", path: "C:\\x\\calc.exe" }]);
    expect([b, c, await lister.activate(9)]).toEqual(["ok", "gone", "denied"]);
    expect(h.state.started).toBe(1);
    expect(h.state.requests).toEqual(["list", "activate 7", "activate 8", "activate 9"]);
    await expect(lister.activate(-1)).rejects.toThrow("Unknown window");
    await expect(lister.activate("7; calc" as any)).rejects.toThrow("Unknown window");
    lister.stop();
    expect(h.state.killed).toBe(1);
  });

  it("restarts a helper that died, reports its errors, and gives up after repeated failures", async () => {
    let die = true;
    const h = fakeHelper((r) => (die ? null : r === "list" ? [] : ["error boom"]));
    const lister = new WindowLister(h.start, 500);
    await expect(lister.list([])).rejects.toThrow("stopped");
    die = false;
    expect(await lister.list([])).toEqual([]);
    expect(h.state.started).toBe(2);
    expect(lister.usable).toBe(true);
    for (let i = 0; i < 3; i++) await expect(lister.activate(5)).rejects.toThrow("boom");
    expect(lister.usable).toBe(false);
    const never = new WindowLister(fakeHelper(() => [], { ready: false }).start, 300);
    await expect(never.list([])).rejects.toThrow("could not start");
  });

  it("builds the one-off switch command from nothing but a number", () => {
    expect(activateWindowScript(1234)).toContain("[IntPtr]::new(1234)");
    expect(() => activateWindowScript("1; calc" as any)).toThrow();
    expect(HELPER_SCRIPT).toContain("EnumWindows");
    expect(HELPER_SCRIPT).not.toMatch(/\$"|=>|\?\./); // nothing newer than Windows' built-in compiler understands
  });

  // On Windows (the build machine, and your PC) the real helper is started and asked for real.
  it.runIf(process.platform === "win32")("works with the real Windows PowerShell", async () => {
    const lister = new WindowLister(undefined, 60_000);
    const list = await lister.list([]);
    expect(Array.isArray(list)).toBe(true);
    for (const w of list) expect(w.hwnd > 0 && w.title.length > 0).toBe(true);
    expect(await lister.activate(999_999_999)).toBe("gone");
    // Backdrop mode's requests: hide the taskbar (if this machine shows one), keep it hidden, put it back.
    expect(await lister.sendToBack(999_999_999)).toBe("gone");
    expect(await lister.windowDo("minimize", 999_999_999)).toBe("gone");
    expect(await lister.windowState(999_999_999)).toBe("gone");
    if (list[0]) expect(["minimized", "maximized", "normal"]).toContain(await lister.windowState(list[0].hwnd));
    const hid = await lister.taskbar(false);
    console.log("taskbar hide on this machine:", hid);
    expect(["hidden", "none"]).toContain(hid);
    expect(["hidden", "none"]).toContain(await lister.keepTaskbarHidden());
    expect(["shown", "none"]).toContain(await lister.taskbar(true));
    await powershell(SHOW_TASKBAR_SCRIPT); // the last-resort script must at least run
    expect(lister.usable).toBe(true);
    lister.stop();
  });
});

describe("dictation", () => {
  it("uploads the recording and returns the words", async () => {
    let seen: any = null;
    const server = createServer((req, res) => {
      const parts: Buffer[] = [];
      req.on("data", (c) => parts.push(c));
      req.on("end", () => {
        seen = { url: req.url, auth: req.headers.authorization, type: req.headers["content-type"], body: Buffer.concat(parts).toString("latin1") };
        if (seen.body.includes("broken-model")) { res.statusCode = 404; return res.end(JSON.stringify({ error: { message: "The model does not exist" } })); }
        res.end(JSON.stringify({ text: "  buy oat milk  " }));
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const cfg = { baseUrl: `http://127.0.0.1:${(server.address() as any).port}/v1/`, apiKey: "k", model: "stt" };
    try {
      expect(await transcribe(cfg, new Uint8Array(2000).fill(7), "audio/webm;codecs=opus")).toBe("buy oat milk");
      expect(seen).toMatchObject({ url: "/v1/audio/transcriptions", auth: "Bearer k" });
      expect(seen.type).toContain("multipart/form-data");
      expect(seen.body).toContain('filename="dictation.webm"');
      expect(seen.body).toMatch(/name="model"\r\n\r\nstt/);
      await expect(transcribe({ ...cfg, model: "broken-model" }, new Uint8Array(2000), "audio/webm")).rejects.toThrow("The model does not exist");
      await expect(transcribe(cfg, new Uint8Array(10), "audio/webm")).rejects.toThrow("too short");
    } finally { server.close(); }
  });
});

describe("backup and export", () => {
  it("writes a restorable daily copy and keeps only the newest 30", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-backup-"));
    const m = new Memory(db);
    await m.saveItem({ category: "idea", title: "Keep me", content: "important" });
    const day = (n: number) => new Date(2026, 0, n, 12);
    expect(backedUpToday(dir, day(1))).toBe(false);
    const first = backupDatabase(db, dir, day(1));
    expect(backedUpToday(dir, day(1))).toBe(true);
    await m.saveItem({ category: "idea", title: "Later", content: "added after the first backup" });
    backupDatabase(db, dir, day(1)); // same day replaces
    expect(listBackups(dir)).toEqual(["lifehub-2026-01-01.db"]);
    const restoredDb = openDb(first);
    const restored = new Memory(restoredDb);
    expect(restored.listItems().map((i) => i.title).sort()).toEqual(["Keep me", "Later"]);
    expect((await restored.search("important")).length).toBe(1); // search index came along
    restoredDb.close();

    writeFileSync(join(dir, "notes.txt"), "mine"); // unrelated files are never touched
    for (let n = 2; n <= 35; n++) backupDatabase(db, dir, day(n));
    const kept = listBackups(dir);
    expect(kept).toHaveLength(30);
    expect(kept[0]).toBe("lifehub-2026-01-06.db");
    expect(kept.at(-1)).toBe("lifehub-2026-02-04.db");
    expect(readdirSync(dir)).toContain("notes.txt");
  });

  it("exports every memory as a readable text file", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-export-"));
    const m = new Memory(db);
    const e = await m.logEntry("fox idea: hit by car, gets powers");
    const fox = await m.saveItem({ category: "Story Idea", title: 'Super fox: "Ember"?', content: "A fox gets superpowers", tags: ["fox"], entryId: e.id });
    await m.addNote(fox.id, "She can melt asphalt");
    const proj = await m.saveItem({ category: "project", title: "Fox novel", content: "" });
    m.link(fox.id, proj.id);
    const out = exportMarkdown(m, dir, new Date(2026, 0, 2, 9, 5));
    expect(out).toMatchObject({ count: 2 });
    expect(out.folder.endsWith("Export 2026-01-02 0905")).toBe(true);
    expect(readdirSync(out.folder).sort()).toEqual(["project", "story idea"]);
    const file = readdirSync(join(out.folder, "story idea"))[0];
    expect(file).toBe(`Super fox Ember (${fox.id}).md`); // characters Windows forbids are removed
    const text = readFileSync(join(out.folder, "story idea", file), "utf8");
    for (const part of ['# Super fox: "Ember"?', "- Tags: fox", "- Connected to: Fox novel (project)", "A fox gets superpowers", "She can melt asphalt", "> fox idea: hit by car, gets powers"]) {
      expect(text).toContain(part);
    }
  });
});

describe("over the wire", () => {
  let mock: Awaited<ReturnType<typeof startMockLlm>>;
  afterAll(() => mock?.server.close());

  it("round-trips save and recall through the HTTP adapter", async () => {
    mock = await startMockLlm();
    const cfg = { baseUrl: mock.url, apiKey: "test-key" };
    const m = new Memory(db, () => new OpenAICompatibleEmbedder({ ...cfg, model: "emb" }));
    const a = new Assistant(db, m, new Changes(db, m), () => new OpenAIResponsesModel({ ...cfg, model: "chat" }));
    const saved = await a.handle("I got a story idea about a guy who gets teleported to mars and it's populated by mexicans");
    expect(saved.assistant.actions[0].type).toBe("saved");
    const recalled = await a.handle("what was that thing about the red planet?");
    expect(recalled.assistant.content).toContain("teleported to mars");
    expect(mock.requests.every((r: any) => r.auth === "Bearer test-key")).toBe(true);
    const reqs = mock.requests.filter((r: any) => r.url === "/v1/responses").map((r: any) => r.body);
    expect(reqs[0].tools.find((t: any) => t.name === "save_memory")).toMatchObject({ type: "function", strict: false });
    expect(reqs[0].instructions).toContain("Life Hub");
    // The second step replays the model's own items (reasoning included) before the tool result.
    expect(reqs[1].input.slice(-3).map((i: any) => i.type)).toEqual(["reasoning", "function_call", "function_call_output"]);
  });

  it("turns service errors into readable messages", async () => {
    const model = new OpenAIResponsesModel({ baseUrl: mock.url + "/nope", apiKey: "k", model: "m" });
    await expect(model.complete([{ role: "user", content: "hi" }], [])).rejects.toThrow("answered 404: not found");
  });
});
