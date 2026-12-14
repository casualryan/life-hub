import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { openDb, type Db } from "../src/core/db.ts";
import { Memory, ftsQuery, type Embedder } from "../src/core/memory.ts";
import { Assistant } from "../src/core/assistant.ts";
import { OpenAICompatibleEmbedder, OpenAIResponsesModel, type ChatModel, type LlmMessage } from "../src/core/llm.ts";
// @ts-ignore - plain JS helper
import { fakeEmbedding, startMockLlm } from "../scripts/mock-llm.mjs";

const fakeEmbedder: Embedder = {
  model: "fake",
  embed: async (texts) => texts.map((t) => Float32Array.from(fakeEmbedding(t) as number[])),
};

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
    const a = new Assistant(db, m, () => model);
    const out = await a.handle("story idea: guy teleported to mars", { view: "memory" });
    expect(out.assistant.content).toBe("Saved it.");
    expect(out.assistant.actions).toEqual([{ type: "saved", summary: "Saved to story idea: Mars", itemId: 1 }]);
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
    const a = new Assistant(db, m, () => model);
    const out = await a.handle("oh and the fox is named Ember");
    const system = model.seen[0][0].content;
    expect(system).toContain("You are Petunia");
    expect(system).toContain('"title":"Super fox"'); // found automatically, before the model asked
    expect(system).not.toContain("oh and the fox is named Ember"); // the new message is not its own context
    expect(out.assistant.actions).toEqual([{ type: "updated", summary: "Added to story idea: Super fox", itemId: fox.id }]);
    const item = m.getItem(fox.id)!;
    expect(item.notes[0].text).toBe("The fox is named Ember");
    expect(item.tags).toEqual(["fox", "ember"]);
    expect(m.getEntry(item.notes[0].entry_id!)?.text).toBe("oh and the fox is named Ember");
    expect(m.listItems()).toHaveLength(1);

    // A later recall question carries the whole memory, additions included.
    const model2 = scripted([() => ({ content: "ok", toolCalls: [] })]);
    await new Assistant(db, m, () => model2).handle("oh hey, what was that fox idea?");
    expect(model2.seen[0][0].content).toContain('"note":"The fox is named Ember"');
  });

  it("logs the user's words even when the model is unreachable", async () => {
    const m = new Memory(db);
    const a = new Assistant(db, m, () => ({ complete: async () => { throw new Error("no network"); } }));
    await expect(a.handle("remember the gate code 4411")).rejects.toThrow("no network");
    expect((await m.search("gate code"))[0].content).toBe("remember the gate code 4411");
  });

  it("reports tool errors back to the model instead of crashing", async () => {
    const model = scripted([
      () => ({ content: "", toolCalls: [{ id: "1", name: "update_memory", arguments: '{"id": 99, "title": "x"}' }] }),
      (msgs) => ({ content: (msgs.at(-1) as any).content, toolCalls: [] }),
    ]);
    const out = await new Assistant(db, new Memory(db), () => model).handle("fix it");
    expect(out.assistant.content).toContain("No memory with id 99");
  });

  it("does not return the question itself as a search result", async () => {
    const m = new Memory(db);
    const model = scripted([
      () => ({ content: "", toolCalls: [{ id: "1", name: "search_memory", arguments: '{"query": "zebra"}' }] }),
      (msgs) => ({ content: (msgs.at(-1) as any).content, toolCalls: [] }),
    ]);
    const out = await new Assistant(db, m, () => model).handle("what did I say about a zebra?");
    expect(JSON.parse(out.assistant.content)).toEqual({ results: [] });
  });
});

describe("over the wire", () => {
  let mock: Awaited<ReturnType<typeof startMockLlm>>;
  afterAll(() => mock?.server.close());

  it("round-trips save and recall through the HTTP adapter", async () => {
    mock = await startMockLlm();
    const cfg = { baseUrl: mock.url, apiKey: "test-key" };
    const m = new Memory(db, () => new OpenAICompatibleEmbedder({ ...cfg, model: "emb" }));
    const a = new Assistant(db, m, () => new OpenAIResponsesModel({ ...cfg, model: "chat" }));
    const saved = await a.handle("I got a story idea about a guy who gets teleported to mars and it's populated by mexicans");
    expect(saved.assistant.actions[0].type).toBe("saved");
    const recalled = await a.handle("what was that thing about the red planet?");
    expect(recalled.assistant.content).toContain("teleported to mars");
    expect(mock.requests.every((r: any) => r.auth === "Bearer test-key")).toBe(true);
    const reqs = mock.requests.filter((r: any) => r.url === "/v1/responses").map((r: any) => r.body);
    expect(reqs[0].tools[0]).toMatchObject({ type: "function", name: "save_memory", strict: false });
    expect(reqs[0].instructions).toContain("Life Hub");
    // The second step replays the model's own items (reasoning included) before the tool result.
    expect(reqs[1].input.slice(-3).map((i: any) => i.type)).toEqual(["reasoning", "function_call", "function_call_output"]);
  });

  it("turns service errors into readable messages", async () => {
    const model = new OpenAIResponsesModel({ baseUrl: mock.url + "/nope", apiKey: "k", model: "m" });
    await expect(model.complete([{ role: "user", content: "hi" }], [])).rejects.toThrow("answered 404: not found");
  });
});
