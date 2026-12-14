import { beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { openDb, type Db } from "../src/core/db.ts";
import { Memory } from "../src/core/memory.ts";
import { Changes } from "../src/core/changes.ts";
import { Assistant, type FocusControl } from "../src/core/assistant.ts";
import { FilePlans, looksSecret } from "../src/core/fileops.ts";
import { docxToText, fullText, readFileText, rtfToText, scrivenerBinder, searchContents, unzipEntry } from "../src/core/reader.ts";
import type { ChatModel, LlmMessage } from "../src/core/llm.ts";

/** A minimal zip writer, to build Word files for the tests. */
function zip(files: Record<string, string>, compress = true): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text, "utf8");
    const data = compress ? deflateRawSync(raw) : raw;
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(compress ? 8 : 0, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(n.length, 26);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0);
    c.writeUInt16LE(compress ? 8 : 0, 10);
    c.writeUInt32LE(data.length, 20);
    c.writeUInt32LE(raw.length, 24);
    c.writeUInt16LE(n.length, 28);
    c.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    central.push(c, n);
    offset += 30 + n.length + data.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(Object.keys(files).length, 8);
  end.writeUInt16LE(Object.keys(files).length, 10);
  end.writeUInt32LE(cd.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, cd, end]);
}

const DOCX_XML = `<?xml version="1.0"?><w:document><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Chapter One</w:t></w:r></w:p><w:p><w:r><w:t xml:space="preserve">Frank &amp; the </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>boulder</w:t></w:r><w:r><w:tab/><w:t>rolled.</w:t></w:r></w:p></w:body></w:document>`;

const RTF = String.raw`{\rtf1\ansi\ansicpg1252\uc1\deff0{\fonttbl{\f0\fnil Calibri;}{\f1 Times New Roman;}}{\colortbl;\red0\green0\blue0;}{\*\generator Scrivener;}{\info{\title Secret Title}}
\pard\f0\fs24 Frank lifted the \b boulder\b0  and said, \ldblquote Easy.\rdblquote\par
It weighed 2\'bd tons \u8212- or more. Caf\'e9 \{braces\}\par
{\pict\wmetafile8 0123456789abcdef}{\field{\*\fldinst HYPERLINK "http://x"}{\fldrslt link text}}\line Last line}`;

/** A Scrivener 3 style project. */
function makeProject(dir: string): string {
  const project = join(dir, "Rock Hero.scriv");
  const doc = (id: string, text: string) => {
    mkdirSync(join(project, "Files", "Data", id), { recursive: true });
    writeFileSync(join(project, "Files", "Data", id, "content.rtf"), String.raw`{\rtf1\ansi{\fonttbl{\f0 Arial;}}\f0 ` + text + "}");
  };
  doc("AAAA-1", String.raw`Frank found the glowing rock in the quarry.\par He pocketed it.`);
  doc("AAAA-2", String.raw`The rock made him strong. He lifted a truck.`);
  doc("CCCC-1", String.raw`Frank: age 34, quarry worker, afraid of heights.`);
  doc("TTTT-1", String.raw`A deleted scene about a truck.`);
  writeFileSync(
    join(project, "Rock Hero.scrivx"),
    `<?xml version="1.0" encoding="UTF-8"?>
<ScrivenerProject Version="2.0">
  <Binder>
    <BinderItem UUID="DRAFT" Type="DraftFolder" Created="2026-01-01">
      <Title>Manuscript</Title>
      <MetaData><IncludeInCompile>Yes</IncludeInCompile></MetaData>
      <Children>
        <BinderItem UUID="CH1" Type="Folder"><Title>Chapter 1 &amp; Prologue</Title>
          <Children>
            <BinderItem UUID="AAAA-1" Type="Text"><Title>The Quarry</Title><MetaData/></BinderItem>
            <BinderItem UUID="AAAA-2" Type="Text"><Title>First Lift</Title></BinderItem>
            <BinderItem UUID="AAAA-3" Type="Text"><Title>Unwritten</Title></BinderItem>
          </Children>
        </BinderItem>
      </Children>
    </BinderItem>
    <BinderItem UUID="RES" Type="ResearchFolder"><Title>Research</Title>
      <Children><BinderItem UUID="CCCC-1" Type="Text"><Title>Frank</Title></BinderItem></Children>
    </BinderItem>
    <BinderItem UUID="TRASH" Type="TrashFolder"><Title>Trash</Title>
      <Children><BinderItem UUID="TTTT-1" Type="Text"><Title>Cut scene</Title></BinderItem></Children>
    </BinderItem>
  </Binder>
</ScrivenerProject>`,
  );
  return project;
}

describe("reading inside files", () => {
  it("turns rich text into plain words, without fonts, pictures or hidden data", () => {
    const text = rtfToText(RTF);
    expect(text).toBe("Frank lifted the boulder and said, “Easy.”\nIt weighed 2½ tons — or more. Café {braces}\nlink text\nLast line");
  });

  it("reads Word files, compressed or not", () => {
    for (const compress of [true, false]) {
      const file = zip({ "[Content_Types].xml": "<Types/>", "word/document.xml": DOCX_XML }, compress);
      expect(unzipEntry(file, "word/document.xml")!.toString()).toBe(DOCX_XML);
      expect(docxToText(file)).toBe("Chapter One\nFrank & the boulder\trolled.");
    }
    expect(() => docxToText(Buffer.from("not a zip at all, just some words here"))).toThrow(/could not be read/);
  });

  it("reads PDFs and plain text, in pages", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-read-"));
    expect((await fullText(join(import.meta.dirname, "fixtures", "chapter.pdf"))).text).toBe("Chapter seven: Frank levels up");
    writeFileSync(join(dir, "long.txt"), "abcdefghij".repeat(10));
    const first = await readFileText(join(dir, "long.txt"), { limit: 30 });
    expect(first).toMatchObject({ kind: "text", total: 100, offset: 0, next_offset: 30 });
    const rest = await readFileText(join(dir, "long.txt"), { offset: 90, limit: 30 });
    expect(rest).toMatchObject({ text: "abcdefghij", next_offset: null });
    writeFileSync(join(dir, "photo.jpg"), "x");
    await expect(readFileText(join(dir, "photo.jpg"))).rejects.toThrow(/can't read inside .jpg/);
    writeFileSync(join(dir, "bad.pdf"), "not really a pdf");
    await expect(readFileText(join(dir, "bad.pdf"))).rejects.toThrow(/PDF could not be read/);
  });

  it("reads a Scrivener project: outline, one document, a folder, the whole manuscript", async () => {
    const project = makeProject(mkdtempSync(join(tmpdir(), "lh-scriv-")));
    const before = JSON.stringify(readdirSync(project, { recursive: true }));
    const binder = scrivenerBinder(project);
    expect(binder.map((b) => [b.depth, b.title, b.type])).toEqual([
      [0, "Manuscript", "DraftFolder"],
      [1, "Chapter 1 & Prologue", "Folder"],
      [2, "The Quarry", "Text"],
      [2, "First Lift", "Text"],
      [2, "Unwritten", "Text"],
      [0, "Research", "ResearchFolder"],
      [1, "Frank", "Text"],
      [0, "Trash", "TrashFolder"],
      [1, "Cut scene", "Text"],
    ]);
    const outline = (await readFileText(project)).text;
    expect(outline).toContain("- The Quarry  [part AAAA-1, 11 words]");
    expect(outline).toContain("- Unwritten  [part AAAA-3, empty]");
    expect(outline).not.toContain("Cut scene");
    expect((await readFileText(project, { part: "AAAA-2" })).text).toBe("The rock made him strong. He lifted a truck.");
    expect(await readFileText(project, { part: "frank" })).toMatchObject({ title: "Frank", text: "Frank: age 34, quarry worker, afraid of heights." });
    const chapter = (await readFileText(project, { part: "CH1" })).text;
    expect(chapter).toBe("## The Quarry\n\nFrank found the glowing rock in the quarry.\nHe pocketed it.\n\n## First Lift\n\nThe rock made him strong. He lifted a truck.");
    const all = (await readFileText(project, { part: "manuscript" })).text;
    expect(all).toContain("## Chapter 1 & Prologue\n\n## The Quarry");
    expect(all).not.toContain("age 34");
    await expect(readFileText(project, { part: "nope" })).rejects.toThrow(/no document "nope"/);
    expect(JSON.stringify(readdirSync(project, { recursive: true }))).toBe(before); // nothing was written
  });

  it("reads the older Scrivener format", async () => {
    const project = join(mkdtempSync(join(tmpdir(), "lh-scriv2-")), "Old.scriv");
    mkdirSync(join(project, "Files", "Docs"), { recursive: true });
    writeFileSync(join(project, "Files", "Docs", "7.rtf"), String.raw`{\rtf1 Old words.}`);
    writeFileSync(join(project, "Old.scrivx"), `<ScrivenerProject><Binder><BinderItem ID="1" Type="DraftFolder"><Title>Draft</Title><Children><BinderItem ID="7" Type="Text"><Title>Scene</Title></BinderItem></Children></BinderItem></Binder></ScrivenerProject>`);
    expect((await readFileText(project, { part: "7" })).text).toBe("Old words.");
  });

  it("searches for words inside files and Scrivener documents", async () => {
    const dir = mkdtempSync(join(tmpdir(), "lh-search-"));
    makeProject(dir);
    writeFileSync(join(dir, "notes.txt"), "Shopping: milk. Also the truck needs an oil change, said the truck guy.");
    writeFileSync(join(dir, "story.docx"), zip({ "word/document.xml": DOCX_XML }));
    writeFileSync(join(dir, "id_rsa.txt"), "truck truck");
    const found = await searchContents(dir, "truck", { allowed: (p) => !looksSecret(p) });
    expect(found.stoppedEarly).toBe(false);
    expect(found.matches.map((m) => [m.title ?? m.path.split(/[\\/]/).pop(), m.count])).toEqual([["notes.txt", 2], ["First Lift", 1]]);
    expect(found.matches[1]).toMatchObject({ part: "AAAA-2", snippet: "The rock made him strong. He lifted a truck." });
    expect((await searchContents(dir, "boulder frank")).matches).toHaveLength(1);
    expect((await searchContents(dir, "zebra")).matches).toEqual([]);
  });

  it("spots files that hold keys or passwords", () => {
    for (const p of ["C:\\Users\\a\\.ssh\\config", "/home/a/.env", "/home/a/site/.env.local", "/x/server.pem", "/x/Passwords.kdbx", "/x/id_ed25519", "/x/credentials.json"]) expect(looksSecret(p), p).toBe(true);
    for (const p of ["/home/a/Documents/keynote.txt", "/home/a/environment.md", "/x/My Secret Garden.docx"]) expect(looksSecret(p), p).toBe(false);
  });
});

describe("assistant: reading files, focus and categories", () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(":memory:");
  });
  function scripted(steps: ((msgs: LlmMessage[]) => { content: string; toolCalls: { id: string; name: string; arguments: string }[] })[]): ChatModel & { seen: LlmMessage[][]; tools: string[] } {
    const seen: LlmMessage[][] = [];
    const tools: string[] = [];
    return { seen, tools, complete: async (msgs, t) => { seen.push(structuredClone(msgs)); tools.splice(0, tools.length, ...(t ?? []).map((x) => x.name)); return steps.shift()!(msgs); } };
  }
  const use = (name: string, args: unknown) => () => ({ content: "", toolCalls: [{ id: "c" + Math.random(), name, arguments: JSON.stringify(args) }] });
  const say = (content: string) => () => ({ content, toolCalls: [] });
  const lastTool = (model: { seen: LlmMessage[][] }, step: number) => JSON.parse(model.seen[step].at(-1)!.content as string);

  function files() {
    const root = mkdtempSync(join(tmpdir(), "lh-aread-"));
    const home = join(root, "home");
    mkdirSync(join(home, "Documents"), { recursive: true });
    mkdirSync(join(home, "AppData"));
    mkdirSync(join(root, "outside"));
    writeFileSync(join(root, "outside", "x.txt"), "outside words");
    writeFileSync(join(home, "AppData", "x.txt"), "app words");
    writeFileSync(join(home, "Documents", ".env"), "KEY=1");
    const project = makeProject(join(home, "Documents"));
    const plans = new FilePlans(db, { roots: () => [home], blocked: () => [join(home, "AppData")], trash: async () => {} });
    return { root, home, project, access: { plans, places: () => [{ name: "Home", path: home }, { name: "Documents", path: join(home, "Documents") }] } };
  }

  it("reads a Scrivener document for the model and searches inside files", async () => {
    const f = files();
    const m = new Memory(db);
    const model = scripted([use("read_file", { path: f.project }), use("read_file", { path: f.project, part: "AAAA-1" }), use("search_in_files", { query: "truck" }), say("He finds it in the quarry.")]);
    const a = new Assistant(db, m, new Changes(db, m), () => model, f.access);
    const out = await a.handle("where does Frank find the rock?");
    expect(model.tools).toEqual(expect.arrayContaining(["read_file", "search_in_files"]));
    expect(lastTool(model, 1).text).toContain("[part AAAA-1, 11 words]");
    expect(lastTool(model, 2)).toMatchObject({ title: "The Quarry", text: "Frank found the glowing rock in the quarry.\nHe pocketed it.", next_offset: null });
    expect(lastTool(model, 3).matches).toHaveLength(1);
    expect(lastTool(model, 3).searched_in).toBe(join(f.home, "Documents"));
    expect(out.assistant.actions.map((x) => x.summary)).toEqual(["Read Rock Hero.scriv", "Read Rock Hero.scriv: The Quarry", 'Searched inside files for "truck" (1 found)']);
    expect(model.seen[0][0].content).toContain("read what is inside them");
  });

  it("refuses to read outside the user's folders, in blocked folders, or files that hold keys", async () => {
    const f = files();
    const m = new Memory(db);
    const model = scripted([use("read_file", { path: join(f.root, "outside", "x.txt") }), use("read_file", { path: join(f.home, "AppData", "x.txt") }), use("read_file", { path: join(f.home, "Documents", ".env") }), use("search_in_files", { query: "words", folder: f.root }), say("No.")]);
    const a = new Assistant(db, m, new Changes(db, m), () => model, f.access);
    await a.handle("read things you should not");
    for (const step of [1, 2, 3, 4]) expect(lastTool(model, step).error, String(step)).toMatch(/outside the folders Life Hub may read/);
  });

  it("will not let a file plan reach inside a Scrivener project", () => {
    const f = files();
    const inside = join(f.project, "Files", "Data", "AAAA-1", "content.rtf");
    expect(() => f.access.plans.propose("x", [{ action: "trash", path: inside }])).toThrow(/Scrivener project must not be changed/);
    expect(() => f.access.plans.propose("x", [{ action: "move", path: join(f.home, "Documents", ".env"), destination: f.project }])).toThrow(/Scrivener project must not be changed/);
    expect(() => f.access.plans.propose("x", [{ action: "create_folder", path: join(f.project, "New") }])).toThrow(/Scrivener/);
    // Moving the whole project is allowed.
    expect(f.access.plans.propose("x", [{ action: "move", path: f.project, destination: join(f.home, "Rock Hero.scriv") }]).status).toBe("pending");
    expect(readFileSync(inside, "utf8")).toContain("glowing rock");
  });

  function focusControl() {
    const projects = [{ id: 1, name: "Rock Hero novel", minutes: 45, appPath: null }, { id: 2, name: "Taxes", minutes: 25, appPath: null }];
    let running: { project: string; minutes: number } | null = null;
    const log: string[] = [];
    const control: FocusControl = {
      projects: () => projects,
      running: () => running,
      createProject: (name, minutes) => { projects.push({ id: projects.length + 1, name, minutes: minutes ?? 25, appPath: null }); log.push("created " + name); return projects.at(-1)!; },
      start: async (id, minutes) => { const p = projects.find((x) => x.id === id)!; running = { project: p.name, minutes: minutes ?? p.minutes }; log.push(`start ${p.name} ${minutes ?? "default"}`); },
      stop: () => { running = null; log.push("stop"); },
    };
    return { control, log };
  }

  it("starts and stops focus sessions when asked", async () => {
    const { control, log } = focusControl();
    const m = new Memory(db);
    const model = scripted([use("start_focus", { project: "novel" }), use("stop_focus", {}), use("start_focus", { project: "Guitar" }), use("start_focus", { project: "Guitar", minutes: 20, create_project: true }), say("Go!")]);
    const a = new Assistant(db, m, new Changes(db, m), () => model, undefined, undefined, control);
    const out = await a.handle("focus on the novel");
    expect(model.seen[0][0].content).toContain("Focus projects: Rock Hero novel (45 min); Taxes (25 min).");
    expect(lastTool(model, 1)).toEqual({ started: true, project: "Rock Hero novel", minutes: 45 });
    expect(lastTool(model, 2)).toEqual({ stopped: true, project: "Rock Hero novel" });
    expect(lastTool(model, 3)).toMatchObject({ started: false, projects: ["Rock Hero novel", "Taxes"] });
    expect(lastTool(model, 4)).toEqual({ started: true, project: "Guitar", minutes: 20 });
    expect(log).toEqual(["start Rock Hero novel default", "stop", "created Guitar", "start Guitar 20"]);
    expect(out.assistant.actions.map((x) => x.type)).toEqual(["focus", "focus", "focus"]);
    const plain = scripted([say("hi")]);
    await new Assistant(db, m, new Changes(db, m), () => plain).handle("hi");
    expect(plain.tools).not.toContain("start_focus");
    expect(plain.tools).not.toContain("read_file");
  });

  it("tells the model it may create any category, and saves under a brand-new one", async () => {
    const m = new Memory(db);
    await m.saveItem({ category: "story idea", title: "Rock hero", content: "A quarry worker gets powers from a glowing rock" });
    const model = scripted([use("save_memory", { category: "character", title: "Frank", content: "Frank is the quarry worker hero of the rock-powered superhero story.", link_to: [1] }), say("Saved.")]);
    const a = new Assistant(db, m, new Changes(db, m), () => model);
    await a.handle("Frank is the hero of the rock story");
    const prompt = model.seen[0][0].content as string;
    expect(prompt).toContain("Categories are yours to decide");
    expect(prompt).not.toContain("Reuse existing categories");
    expect(m.getItem(2)).toMatchObject({ category: "character", title: "Frank" });
  });
});
