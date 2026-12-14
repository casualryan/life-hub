// Reads the words inside files: plain text, Word (.docx), rich text (.rtf), PDF and Scrivener
// projects (.scriv). Read-only: nothing here ever writes to a file.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { inflateRawSync } from "node:zlib";

const MAX_FILE_BYTES = 40 * 1024 * 1024;
export const PAGE_CHARS = 20_000;

const PLAIN = new Set([
  ".txt", ".md", ".markdown", ".log", ".csv", ".tsv", ".json", ".xml", ".html", ".htm", ".css", ".js", ".ts", ".tsx", ".jsx", ".py", ".ini", ".cfg", ".yaml", ".yml", ".toml", ".bat", ".ps1", ".sh", ".srt", ".tex", ".fountain", ".opml",
]);

/** The kinds of file whose words can be read. */
export function readableKind(path: string): "text" | "docx" | "rtf" | "pdf" | "scrivener" | null {
  const ext = extname(path).toLowerCase();
  if (ext === ".scriv") return "scrivener";
  if (ext === ".docx") return "docx";
  if (ext === ".rtf") return "rtf";
  if (ext === ".pdf") return "pdf";
  return PLAIN.has(ext) ? "text" : null;
}

// ---- rich text ------------------------------------------------------------------

const CP1252: Record<number, number> = { 0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x192, 0x84: 0x201e, 0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x2c6, 0x89: 0x2030, 0x8a: 0x160, 0x8b: 0x2039, 0x8c: 0x152, 0x8e: 0x17d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c, 0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014, 0x98: 0x2dc, 0x99: 0x2122, 0x9a: 0x161, 0x9b: 0x203a, 0x9c: 0x153, 0x9e: 0x17e, 0x9f: 0x178 };
/** Groups that hold settings or data, not the document's words. */
const SKIP_GROUPS = new Set(["fonttbl", "colortbl", "stylesheet", "info", "pict", "object", "header", "footer", "headerl", "headerr", "footerl", "footerr", "generator", "listtable", "listoverridetable", "themedata", "colorschememapping", "datastore", "latentstyles", "xmlnstbl", "rsidtbl", "pgdsctbl", "filetbl", "revtbl", "expandedcolortbl", "fldinst"]);
const WORD_SYMBOLS: Record<string, string> = { par: "\n", line: "\n", sect: "\n\n", page: "\n\n", tab: "\t", cell: "\t", row: "\n", emdash: "—", endash: "–", lquote: "‘", rquote: "’", ldblquote: "“", rdblquote: "”", bullet: "•", emspace: " ", enspace: " " };

/** Turns RTF into plain text: keeps the words and paragraph breaks, drops fonts, colours and pictures. */
export function rtfToText(rtf: string): string {
  let out = "";
  let i = 0;
  let skipDepth = 0; // > 0 while inside a group being skipped
  const stack: { skip: boolean; uc: number }[] = [];
  let uc = 1; // how many fallback characters follow a \uN
  let pendingSkip = 0;
  const emit = (s: string) => {
    if (pendingSkip > 0) return void pendingSkip--;
    if (!skipDepth) out += s;
  };
  while (i < rtf.length) {
    const ch = rtf[i];
    if (ch === "{") {
      stack.push({ skip: skipDepth > 0, uc });
      if (skipDepth) skipDepth++;
      i++;
    } else if (ch === "}") {
      const top = stack.pop();
      if (skipDepth) skipDepth--;
      if (top) uc = top.uc;
      pendingSkip = 0;
      i++;
    } else if (ch === "\\") {
      const next = rtf[i + 1];
      if (next === "\\" || next === "{" || next === "}") {
        emit(next);
        i += 2;
      } else if (next === "'") {
        const code = parseInt(rtf.slice(i + 2, i + 4), 16);
        if (!Number.isNaN(code)) emit(String.fromCharCode(CP1252[code] ?? code));
        i += 4;
      } else if (next === "*") {
        if (!skipDepth) skipDepth = 1; // an optional destination: ignore the whole group
        i += 2;
      } else if (next === "~") {
        emit(" ");
        i += 2;
      } else if (next === "-" || next === "_" || next === ":" || next === "|") {
        i += 2;
      } else if (next === "\n" || next === "\r") {
        emit("\n");
        i += 2;
      } else {
        const m = /^([a-zA-Z]+)(-?\d+)? ?/.exec(rtf.slice(i + 1, i + 40));
        if (!m) {
          i += 2;
          continue;
        }
        const [all, word, num] = m;
        i += 1 + all.length;
        if (word === "u" && num !== undefined) {
          let code = parseInt(num, 10);
          if (code < 0) code += 65536;
          emit(String.fromCharCode(code));
          pendingSkip = skipDepth ? 0 : uc;
        } else if (word === "uc" && num !== undefined) uc = parseInt(num, 10);
        else if (SKIP_GROUPS.has(word)) {
          if (!skipDepth) skipDepth = 1;
        } else if (WORD_SYMBOLS[word]) emit(WORD_SYMBOLS[word]);
      }
    } else if (ch === "\r" || ch === "\n") {
      i++;
    } else {
      emit(ch);
      i++;
    }
  }
  return tidy(out);
}

const tidy = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();

// ---- Word (.docx is a zip of XML) ---------------------------------------------------

/** Pulls one file out of a zip archive. */
export function unzipEntry(zip: Buffer, name: string): Buffer | null {
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) return null;
  let p = zip.readUInt32LE(end + 16);
  for (let n = zip.readUInt16LE(end + 10); n > 0 && p + 46 <= zip.length && zip.readUInt32LE(p) === 0x02014b50; n--) {
    const method = zip.readUInt16LE(p + 10);
    const size = zip.readUInt32LE(p + 20);
    const nameLen = zip.readUInt16LE(p + 28);
    const local = zip.readUInt32LE(p + 42);
    if (zip.toString("utf8", p + 46, p + 46 + nameLen) === name) {
      const start = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
      const data = zip.subarray(start, start + size);
      return method === 0 ? Buffer.from(data) : method === 8 ? inflateRawSync(data) : null;
    }
    p += 46 + nameLen + zip.readUInt16LE(p + 30) + zip.readUInt16LE(p + 32);
  }
  return null;
}

const unescapeXml = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d))).replace(/&amp;/g, "&");

export function docxToText(file: Buffer): string {
  const xml = unzipEntry(file, "word/document.xml")?.toString("utf8");
  if (!xml) throw new Error("This Word file could not be read (it may be damaged or password-protected).");
  const text = xml
    .replace(/<w:p[ >]/g, "\n$&")
    .replace(/<w:tab\/>/g, "\t")
    .replace(/<w:(br|cr)[^>]*\/>/g, "\n")
    .replace(/<w:(instrText|delText)[ >][\s\S]*?<\/w:\1>/g, "")
    .replace(/<[^>]+>/g, "");
  return tidy(unescapeXml(text));
}

// ---- PDF ------------------------------------------------------------------------

export async function pdfToText(file: Buffer): Promise<string> {
  try {
    const { extractText, getDocumentProxy } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(file));
    const { text } = await extractText(pdf, { mergePages: false });
    const pages = (text as string[]).map((t) => t.trim());
    if (!pages.some(Boolean)) throw new Error("NO_TEXT");
    return tidy(pages.map((t, i) => (pages.length > 1 ? `[Page ${i + 1}]\n${t}` : t)).join("\n\n"));
  } catch (e) {
    if ((e as Error).message === "NO_TEXT") throw new Error("This PDF has no readable text. It is probably a scan (pictures of pages).");
    throw new Error("This PDF could not be read (it may be damaged or password-protected).");
  }
}

// ---- Scrivener --------------------------------------------------------------------

export interface ScrivItem {
  /** What to pass back as `part` to read this document. */
  id: string;
  title: string;
  /** Folder, Text, DraftFolder (the manuscript), ResearchFolder, TrashFolder... */
  type: string;
  depth: number;
  /** Where its words are stored, when it has any. */
  file: string | null;
  inTrash: boolean;
}

/** The binder (outline) of a Scrivener project folder, in order. Works with Scrivener 3 and the older format. */
export function scrivenerBinder(project: string): ScrivItem[] {
  const index = readdirSync(project).find((f) => f.toLowerCase().endsWith(".scrivx"));
  if (!index) throw new Error("This doesn't look like a Scrivener project (no .scrivx file inside).");
  const xml = readFileSync(join(project, index), "utf8");
  const binder = /<Binder>([\s\S]*?)<\/Binder>/.exec(xml)?.[1] ?? xml;
  const items: ScrivItem[] = [];
  const open: ScrivItem[] = [];
  const tag = /<BinderItem\b([^>]*?)(\/?)>|<\/BinderItem>|<Title>([\s\S]*?)<\/Title>/g;
  let m: RegExpExecArray | null;
  let last: ScrivItem | null = null;
  while ((m = tag.exec(binder))) {
    if (m[0].startsWith("</BinderItem")) {
      open.pop();
      last = null;
    } else if (m[0].startsWith("<BinderItem")) {
      const attr = (name: string) => new RegExp(`\\b${name}="([^"]*)"`).exec(m![1])?.[1] ?? "";
      const id = attr("UUID") || attr("ID");
      const type = attr("Type") || "Text";
      const candidates = attr("UUID")
        ? [join("Files", "Data", id, "content.rtf"), join("Files", "Data", id, "content.txt")]
        : [join("Files", "Docs", `${id}.rtf`), join("Files", "Docs", `${id}.txt`)];
      const item: ScrivItem = { id, title: "", type, depth: open.length, file: candidates.find((c) => existsSync(join(project, c))) ?? null, inTrash: type === "TrashFolder" || open.some((o) => o.inTrash) };
      items.push(item);
      last = item;
      if (!m[2]) open.push(item);
    } else if (last && !last.title) last.title = unescapeXml(m[3].replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")).trim();
  }
  return items;
}

function scrivenerDocText(project: string, item: ScrivItem): string {
  if (!item.file) return "";
  const raw = readFileSync(join(project, item.file));
  return item.file.endsWith(".rtf") ? rtfToText(raw.toString("latin1")) : tidy(raw.toString("utf8"));
}

/** A readable outline of the project: each line is one binder item with its id and word count. */
function scrivenerOutline(project: string): string {
  const items = scrivenerBinder(project).filter((i) => !i.inTrash);
  const lines = items.map((i) => {
    const words = i.file ? scrivenerDocText(project, i).split(/\s+/).filter(Boolean).length : 0;
    return `${"  ".repeat(i.depth)}- ${i.title || "(untitled)"}${i.type.endsWith("Folder") ? " /" : ""}  [part ${i.id}${words ? `, ${words} words` : ", empty"}]`;
  });
  return `Scrivener project "${basename(project, extname(project))}". To read a document, call read_file again with its part id. To read the whole manuscript in order, use part "manuscript".\n\n${lines.join("\n")}`;
}

function scrivenerPart(project: string, part: string): { title: string; text: string } {
  const items = scrivenerBinder(project);
  if (part.toLowerCase() === "manuscript") {
    const start = items.findIndex((i) => i.type === "DraftFolder");
    if (start < 0) throw new Error("This project has no manuscript folder.");
    const docs: string[] = [];
    for (let k = start + 1; k < items.length && items[k].depth > items[start].depth; k++) {
      const text = scrivenerDocText(project, items[k]);
      if (items[k].type.endsWith("Folder") || text) docs.push(`## ${items[k].title || "(untitled)"}${text ? "\n\n" + text : ""}`);
    }
    return { title: "Manuscript", text: docs.join("\n\n") };
  }
  const item = items.find((i) => i.id === part) ?? items.find((i) => i.title.toLowerCase() === part.toLowerCase());
  if (!item) throw new Error(`There is no document "${part}" in this project. Read the project without a part to see its outline.`);
  // A folder reads as everything inside it.
  const at = items.indexOf(item);
  const parts = [scrivenerDocText(project, item)];
  for (let k = at + 1; k < items.length && items[k].depth > item.depth; k++) {
    const text = scrivenerDocText(project, items[k]);
    if (text) parts.push(`## ${items[k].title || "(untitled)"}\n\n${text}`);
  }
  return { title: item.title, text: parts.filter(Boolean).join("\n\n") };
}

// ---- one entry point -----------------------------------------------------------------

export interface ReadResult {
  path: string;
  kind: string;
  /** For a Scrivener document: its title. */
  title?: string;
  text: string;
  /** Characters in the whole document. */
  total: number;
  offset: number;
  /** Where to continue reading from, when there is more. */
  next_offset: number | null;
}

/** The whole text of a file (or of one part of a Scrivener project). */
export async function fullText(path: string, part?: string): Promise<{ kind: string; title?: string; text: string }> {
  const kind = readableKind(path);
  if (!kind) throw new Error(`Life Hub can't read inside ${extname(path) || "this kind of"} files. It reads text, Word (.docx), .rtf, PDF and Scrivener projects.`);
  let st;
  try {
    st = statSync(path);
  } catch {
    throw new Error(`${path} can no longer be found.`);
  }
  if (kind === "scrivener") {
    if (!st.isDirectory()) throw new Error("A Scrivener project is a folder ending in .scriv; this is a single file.");
    return part ? { kind, ...scrivenerPart(path, part) } : { kind, text: scrivenerOutline(path) };
  }
  if (st.isDirectory()) throw new Error("That is a folder. Use list_folder to see what is in it.");
  if (st.size > MAX_FILE_BYTES) throw new Error("That file is too large to read here.");
  const file = readFileSync(path);
  if (kind === "docx") return { kind, text: docxToText(file) };
  if (kind === "rtf") return { kind, text: rtfToText(file.toString("latin1")) };
  if (kind === "pdf") return { kind, text: await pdfToText(file) };
  return { kind, text: tidy(file.toString("utf8").replace(/^\uFEFF/, "")) };
}

/** Reads a page of a file's text, for the assistant. */
export async function readFileText(path: string, opts: { part?: string; offset?: number; limit?: number } = {}): Promise<ReadResult> {
  const { kind, title, text } = await fullText(path, opts.part);
  const offset = Math.max(0, Math.min(Math.floor(Number(opts.offset) || 0), text.length));
  const end = Math.min(text.length, offset + (opts.limit ?? PAGE_CHARS));
  return { path, kind, ...(title ? { title } : {}), text: text.slice(offset, end), total: text.length, offset, next_offset: end < text.length ? end : null };
}

export interface ContentMatch {
  path: string;
  /** For a hit inside a Scrivener project: the document's part id and title. */
  part?: string;
  title?: string;
  /** How many times the words appear. */
  count: number;
  snippet: string;
}

function findIn(text: string, words: string[]): { count: number; snippet: string } | null {
  const lower = text.toLowerCase();
  if (!words.every((w) => lower.includes(w))) return null;
  let count = 0;
  for (let at = lower.indexOf(words[0]); at >= 0; at = lower.indexOf(words[0], at + words[0].length)) count++;
  const first = lower.indexOf(words[0]);
  const from = Math.max(0, first - 90);
  const snippet = (from > 0 ? "…" : "") + text.slice(from, first + 160).replace(/\s+/g, " ").trim() + (first + 160 < text.length ? "…" : "");
  return { count, snippet };
}

/**
 * Looks for words inside the files under a folder (or inside one Scrivener project). Bounded so a
 * huge folder cannot hang the app: it stops after a time budget and says so.
 */
export async function searchContents(root: string, query: string, opts: { limit?: number; budgetMs?: number; allowed?: (path: string) => boolean } = {}): Promise<{ matches: ContentMatch[]; filesRead: number; stoppedEarly: boolean }> {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) throw new Error("query is required");
  const limit = opts.limit ?? 25;
  const deadline = Date.now() + (opts.budgetMs ?? 12_000);
  const matches: ContentMatch[] = [];
  let filesRead = 0;
  let stoppedEarly = false;
  const out = () => matches.length >= limit || Date.now() > deadline;

  const searchProject = (project: string) => {
    for (const item of scrivenerBinder(project)) {
      if (out()) return;
      if (item.inTrash || !item.file) continue;
      filesRead++;
      const hit = findIn(scrivenerDocText(project, item), words);
      if (hit) matches.push({ path: project, part: item.id, title: item.title, ...hit });
    }
  };

  const queue = [root];
  while (queue.length) {
    if (out()) {
      stoppedEarly = true;
      break;
    }
    const dir = queue.shift()!;
    if (readableKind(dir) === "scrivener") {
      try {
        searchProject(dir);
      } catch {}
      continue;
    }
    let names: string[];
    try {
      names = readdirSync(dir).sort((a, b) => a.localeCompare(b));
    } catch {
      continue;
    }
    for (const name of names) {
      if (out()) {
        stoppedEarly = true;
        break;
      }
      if (name.startsWith(".") || name === "node_modules" || name.startsWith("$")) continue;
      const path = join(dir, name);
      if (opts.allowed && !opts.allowed(path)) continue;
      let st;
      try {
        st = statSync(path);
      } catch {
        continue;
      }
      if (st.isDirectory()) queue.push(path);
      else if (readableKind(path) && st.size <= 8 * 1024 * 1024) {
        try {
          filesRead++;
          const hit = findIn((await fullText(path)).text, words);
          if (hit) matches.push({ path, ...hit });
        } catch {}
      }
    }
  }
  return { matches, filesRead, stoppedEarly };
}
