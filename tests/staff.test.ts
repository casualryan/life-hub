import { beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { kvGet, openDb, type Db } from "../src/core/db.ts";
import { Memory } from "../src/core/memory.ts";
import { Changes } from "../src/core/changes.ts";
import { Focus } from "../src/core/focus.ts";
import { Tasks } from "../src/core/tasks.ts";
import { FilePlans } from "../src/core/fileops.ts";
import { Assistant } from "../src/core/assistant.ts";
import { emptyWeek, lastSlot, Staff, STAFF, weekDigest } from "../src/core/staff.ts";
import type { ChatModel, LlmMessage, ToolSpec } from "../src/core/llm.ts";

type Step = (msgs: LlmMessage[], tools: ToolSpec[]) => { content: string; toolCalls: { id: string; name: string; arguments: string }[] };
function scripted(steps: Step[]) {
  const seen: { msgs: LlmMessage[]; tools: string[] }[] = [];
  const model: ChatModel = { complete: async (msgs, tools) => { seen.push({ msgs: structuredClone(msgs), tools: tools.map((t) => t.name) }); return steps.shift()!(msgs, tools); } };
  return { seen, model };
}
const use = (name: string, args: unknown): Step => () => ({ content: "", toolCalls: [{ id: "c" + Math.random(), name, arguments: JSON.stringify(args) }] });
const say = (content: string): Step => () => ({ content, toolCalls: [] });

let db: Db;
beforeEach(() => {
  db = openDb(":memory:");
});

describe("staff: the Advisor", () => {
  const NOW = new Date(2026, 11, 13, 18, 0); // Sunday 13 December 2026, 6 PM

  async function week() {
    const memory = new Memory(db);
    const focus = new Focus(db);
    const tasks = new Tasks(db);
    const project = await memory.saveItem({ category: "project", title: "Rock Hero novel", content: "A quarry worker gets powers" });
    const frank = await memory.saveItem({ category: "character", title: "Frank", content: "Quarry worker, 34" });
    memory.link(project.id, frank.id);
    const old = await memory.saveItem({ category: "idea", title: "Old idea", content: "From long ago" });
    db.prepare("UPDATE items SET created_at = ?, updated_at = ? WHERE id = ?").run("2026-10-01T10:00:00.000Z", "2026-10-01T10:00:00.000Z", old.id);
    db.prepare("UPDATE items SET created_at = ?, updated_at = ? WHERE id IN (?, ?)").run("2026-12-10T10:00:00.000Z", "2026-12-10T10:00:00.000Z", project.id, frank.id);
    const done = focus.startSession("Rock Hero novel", 45, new Date(2026, 11, 11, 9, 0));
    focus.endSession(done.id, true, new Date(2026, 11, 11, 9, 45));
    const cut = focus.startSession("Rock Hero novel", 60, new Date(2026, 11, 12, 9, 0));
    focus.endSession(cut.id, false, new Date(2026, 11, 12, 9, 20));
    const ancient = focus.startSession("Taxes", 30, new Date(2026, 10, 1, 9, 0));
    focus.endSession(ancient.id, true, new Date(2026, 10, 1, 9, 30));
    tasks.add({ title: "Renew passport", due: "2026-12-01" });
    tasks.add({ title: "Buy printer ink" });
    return { memory, focus, tasks };
  }

  it("gathers the week: new memories, focus time, tasks, quiet projects", async () => {
    const deps = await week();
    const d = await weekDigest({ ...deps, getModel: () => scripted([]).model }, NOW);
    expect(d.memories.total).toBe(3);
    expect(d.memories.new_this_week.map((m) => m.title).sort()).toEqual(["Frank", "Rock Hero novel"]);
    expect(d.projects).toEqual([{ title: "Rock Hero novel", memories: 1, last_touched: "2026-12-10", days_quiet: 3 }]);
    expect(d.focus.total_minutes).toBe(65);
    expect(d.focus.by_project).toEqual({ "Rock Hero novel": { sessions: 2, minutes: 65, stopped_early: 1 } });
    expect(d.tasks.open.map((t) => t.title).sort()).toEqual(["Buy printer ink", "Renew passport"]);
    expect(d.tasks.overdue).toEqual([{ title: "Renew passport", due: "2026-12-01" }]);
    expect(d.calendar_next_7_days).toBe("not connected");
    expect(emptyWeek(d)).toBe(false);
    const nothing = await weekDigest({ memory: new Memory(openDb(":memory:")), getModel: () => scripted([]).model }, NOW);
    expect(emptyWeek(nothing)).toBe(true);
  });

  it("writes a review from the digest, files it as an unread report, and changes nothing", async () => {
    const deps = await week();
    const { seen, model } = scripted([use("search_memory", { query: "Frank" }), say("## This week\n\n- 65 minutes on Rock Hero novel")]);
    const staff = new Staff(db, { ...deps, getModel: () => model });
    const before = JSON.stringify(deps.memory.listItems());
    const report = await staff.run("advisor", { request: "am I neglecting the novel?" }, { now: NOW });
    expect(report).toMatchObject({ staff: "advisor", title: "Weekly review, December 13", content: "## This week\n\n- 65 minutes on Rock Hero novel", read: false, scheduled: false, request: "am I neglecting the novel?" });
    expect(seen[0].msgs[0].content).toContain("You are the Advisor");
    expect(seen[0].msgs[1].content).toContain('"total_minutes":65');
    expect(seen[0].msgs[1].content).toContain("am I neglecting the novel?");
    expect(seen[0].tools).toEqual(["search_memory", "list_memories"]); // read-only, and no file tools
    expect(JSON.parse(seen[1].msgs.at(-1)!.content as string).results[0]).toMatchObject({ title: "Frank" });
    expect(JSON.stringify(deps.memory.listItems())).toBe(before);
    expect(staff.unread()).toBe(1);
    staff.markRead(report.id);
    expect(staff.unread()).toBe(0);
    expect(staff.reports()).toHaveLength(1);
    staff.removeReport(report.id);
    expect(staff.reports()).toEqual([]);
  });

  it("knows when the weekly slot falls", () => {
    const sunday5pm = { enabled: true, day: 0, hour: 17 };
    expect(lastSlot(sunday5pm, new Date(2026, 11, 13, 18, 0))).toEqual(new Date(2026, 11, 13, 17, 0)); // Sunday evening: today
    expect(lastSlot(sunday5pm, new Date(2026, 11, 13, 16, 0))).toEqual(new Date(2026, 11, 6, 17, 0)); // Sunday afternoon: last week
    expect(lastSlot(sunday5pm, new Date(2026, 11, 16, 9, 0))).toEqual(new Date(2026, 11, 13, 17, 0)); // Wednesday
    expect(lastSlot({ enabled: true, day: 5, hour: 9 }, new Date(2026, 11, 16, 9, 0))).toEqual(new Date(2026, 11, 11, 9, 0));
  });

  it("runs on schedule once per week, not on first launch, not when off, not for an empty week", async () => {
    const deps = await week();
    const { model, seen } = scripted([say("Review one"), say("Review two")]);
    const staff = new Staff(db, { ...deps, getModel: () => model });
    expect(staff.schedule()).toEqual({ enabled: true, day: 0, hour: 17 });
    // First launch with the feature, on a Wednesday: nothing yet.
    expect(await staff.runScheduled(new Date(2026, 11, 9, 12, 0))).toBeNull();
    expect(await staff.runScheduled(new Date(2026, 11, 13, 16, 59))).toBeNull();
    const first = await staff.runScheduled(NOW);
    expect(first).toMatchObject({ content: "Review one", scheduled: true });
    expect(await staff.runScheduled(new Date(2026, 11, 14, 8, 0))).toBeNull(); // same week
    expect(staff.nextReview(NOW)).toEqual(new Date(2026, 11, 20, 17, 0));
    // The app was closed over the next slot: it catches up when next opened.
    expect(await staff.runScheduled(new Date(2026, 11, 22, 8, 0))).toMatchObject({ content: "Review two" });
    staff.setSchedule({ enabled: false });
    expect(await staff.runScheduled(new Date(2027, 0, 5, 8, 0))).toBeNull();
    expect(staff.nextReview()).toBeNull();
    expect(seen).toHaveLength(2);

    const emptyDb = openDb(":memory:");
    const quiet = new Staff(emptyDb, { memory: new Memory(emptyDb), getModel: () => { throw new Error("must not be called"); } });
    expect(await quiet.runScheduled(new Date(2026, 11, 9, 12, 0))).toBeNull();
    expect(await quiet.runScheduled(NOW)).toBeNull();
    expect(kvGet(emptyDb, "advisorLastSlot")).toBe(new Date(2026, 11, 13, 17, 0).toISOString());
  });

  it("does not review at once when the day is changed, and a failed run waits an hour before trying again", async () => {
    const deps = await week();
    let calls = 0;
    const staff = new Staff(db, { ...deps, getModel: () => ({ complete: async () => { calls++; throw new Error("no credit"); } }) });
    await staff.runScheduled(new Date(2026, 11, 9, 12, 0));
    await expect(staff.runScheduled(NOW)).rejects.toThrow("no credit");
    expect(await staff.runScheduled(new Date(2026, 11, 13, 18, 10))).toBeNull();
    expect(calls).toBe(1);
    await expect(staff.runScheduled(new Date(2026, 11, 13, 19, 1))).rejects.toThrow("no credit");
    expect(calls).toBe(2);
    expect(staff.working()).toEqual([]);
    expect(staff.setSchedule({ day: 3, hour: 9 })).toEqual({ enabled: true, day: 3, hour: 9 });
    expect(await staff.runScheduled(new Date())).toBeNull();
    expect(staff.setSchedule({ day: 99 } as any).day).toBe(0);
  });
});

describe("staff: the Editor", () => {
  function setup() {
    const root = mkdtempSync(join(tmpdir(), "lh-staff-"));
    const home = join(root, "home");
    mkdirSync(join(home, "Documents"), { recursive: true });
    mkdirSync(join(root, "outside"));
    const chapter = join(home, "Documents", "chapter3.txt");
    writeFileSync(chapter, "Frank, now 29, lifted the truck. Teh crowd gasped.");
    writeFileSync(join(root, "outside", "x.txt"), "nope");
    const memory = new Memory(db);
    const plans = new FilePlans(db, { roots: () => [home], blocked: () => [], trash: async () => {} });
    const files = { plans, places: () => [{ name: "Documents", path: join(home, "Documents") }] };
    return { root, home, chapter, memory, files };
  }

  it("reads the piece, checks it against memory, and files its notes without touching the file", async () => {
    const f = setup();
    await f.memory.saveItem({ category: "character", title: "Frank", content: "Frank is 34 years old, a quarry worker." });
    const { seen, model } = scripted([use("read_file", { path: f.chapter }), use("search_memory", { query: "Frank age" }), say("## Continuity\n\nThe chapter says \"now 29\"; your notes say 34.")]);
    const staff = new Staff(db, { memory: f.memory, files: f.files, getModel: () => model });
    const report = await staff.run("editor", { path: f.chapter, request: "does this hold up?" });
    expect(report.title).toBe("Editor's notes: chapter3.txt");
    expect(report.content).toContain("your notes say 34");
    expect(seen[0].msgs[0].content).toContain("You are the Editor");
    expect(seen[0].msgs[1].content).toContain(f.chapter);
    expect(seen[0].tools).toEqual(["search_memory", "list_memories", "read_file", "search_in_files", "find_files", "list_folder"]);
    expect(JSON.parse(seen[1].msgs.at(-1)!.content as string).text).toContain("Teh crowd gasped");
    expect(JSON.parse(seen[2].msgs.at(-1)!.content as string).results[0].content).toContain("34 years old");
    expect(readFileSync(f.chapter, "utf8")).toBe("Frank, now 29, lifted the truck. Teh crowd gasped.");
  });

  it("reviews a memory, refuses files outside the user's folders, and needs something to read", async () => {
    const f = setup();
    const idea = await f.memory.saveItem({ category: "story idea", title: "Mars taqueria", content: "A taco stand on Mars." });
    const { seen, model } = scripted([use("read_file", { path: join(f.root, "outside", "x.txt") }), say("Short and fun.")]);
    const staff = new Staff(db, { memory: f.memory, files: f.files, getModel: () => model });
    const report = await staff.run("editor", { itemId: idea.id });
    expect(report.title).toBe("Editor's notes: Mars taqueria");
    expect(seen[0].msgs[1].content).toContain("A taco stand on Mars.");
    expect(JSON.parse(seen[1].msgs.at(-1)!.content as string).error).toMatch(/outside the folders Life Hub may read/);
    await expect(staff.run("editor", { path: join(f.root, "outside", "x.txt") })).rejects.toThrow(/outside the folders/);
    await expect(staff.run("editor", {})).rejects.toThrow(/Tell the Editor what to read/);
    await expect(staff.run("editor", { itemId: 999 })).rejects.toThrow(/no longer exists/);
    await expect(staff.run("nobody" as any)).rejects.toThrow(/no one called/);
    expect(staff.working()).toEqual([]);
  });

  it("is busy with one job at a time, always ends with a report, and rejects an empty one", async () => {
    const f = setup();
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow: ChatModel = { complete: async () => { await gate; return { content: "Notes.", toolCalls: [] }; } };
    const staff = new Staff(db, { memory: f.memory, files: f.files, getModel: () => slow });
    const first = staff.run("editor", { request: "the taco story" });
    expect(staff.working()).toEqual(["editor"]);
    await expect(staff.run("editor", { request: "another" })).rejects.toThrow(/already working/);
    release();
    expect((await first).content).toBe("Notes.");

    // A model that only ever calls tools is cut off: on the last step it is offered none.
    const offered: number[] = [];
    const loopy: ChatModel = { complete: async (_m, tools) => { offered.push(tools.length); return tools.length ? { content: "", toolCalls: [{ id: "x", name: "list_memories", arguments: "{}" }] } : { content: "Final.", toolCalls: [] }; } };
    expect((await new Staff(db, { memory: f.memory, getModel: () => loopy }).run("editor", { request: "x" })).content).toBe("Final.");
    expect(offered.at(-1)).toBe(0);
    await expect(new Staff(db, { memory: f.memory, getModel: () => ({ complete: async () => ({ content: "  ", toolCalls: [] }) }) }).run("editor", { request: "x" })).rejects.toThrow(/came back empty/);
  });
});

describe("staff: Petunia as the front desk", () => {
  it("hands a job to a specialist and shows the report under her reply", async () => {
    const memory = new Memory(db);
    const asked: unknown[] = [];
    const desk = { members: () => STAFF, run: async (id: string, req: unknown) => { asked.push([id, req]); return { id: 7, title: "Editor's notes: chapter3.txt", content: "## In short\n\nGood." }; } };
    const { seen, model } = scripted([use("ask_staff", { staff: "editor", request: "Give feedback on this file" }), use("ask_staff", { staff: "janitor", request: "x" }), say("The Editor's notes are in.")]);
    const a = new Assistant(db, memory, new Changes(db, memory), () => model, undefined, undefined, undefined, desk);
    const out = await a.handle("have the editor look at this", { view: "files", folder: "/home/Documents", selectedFile: "/home/Documents/chapter3.txt" });
    expect(seen[0].tools).toContain("ask_staff");
    expect(seen[0].msgs[0].content).toContain("Advisor (Weekly review); Editor (Feedback on your writing)");
    expect(asked).toEqual([["editor", { request: "Give feedback on this file", path: "/home/Documents/chapter3.txt", part: undefined, itemId: undefined }]]);
    expect(JSON.parse(seen[1].msgs.at(-1)!.content as string)).toMatchObject({ done: true, report_id: 7 });
    expect(JSON.parse(seen[2].msgs.at(-1)!.content as string).error).toMatch(/no "janitor"/);
    expect(out.assistant.actions).toEqual([{ type: "report", summary: "Editor: Editor's notes: chapter3.txt", reportId: 7 }]);
    const plain = scripted([say("hi")]);
    await new Assistant(db, memory, new Changes(db, memory), () => plain.model).handle("hi");
    expect(plain.seen[0].tools).not.toContain("ask_staff");
  });
});
