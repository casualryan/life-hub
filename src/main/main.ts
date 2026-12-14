import { app, BrowserWindow, dialog, ipcMain, Menu, safeStorage, shell } from "electron";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDb, kvGet, kvSet } from "../core/db.ts";
import { Memory } from "../core/memory.ts";
import { Assistant } from "../core/assistant.ts";
import { OpenAICompatibleEmbedder, OpenAIResponsesModel } from "../core/llm.ts";
import { Changes } from "../core/changes.ts";
import { Tidy } from "../core/tidy.ts";
import { buildBriefing, briefingNote } from "../core/briefing.ts";
import { backedUpToday, backupDatabase, exportMarkdown, listBackups } from "../core/backup.ts";
import { breadcrumbs, isFolder, listFolder, previewFile, searchFiles } from "../core/files.ts";
import { existsSync } from "node:fs";
import { parse as parsePath } from "node:path";
import { FilePlans } from "../core/fileops.ts";
import { PROJECT_CATEGORY, type Place, type BackupStatus, type Settings, type UiContext } from "../core/types.ts";

const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_MODEL = "gpt-6-luna";
const DEFAULT_EMBEDDING_MODEL = "text-embedding-3-small";

// LIFEHUB_DATA_DIR lets tests (and the curious) run against a throwaway database.
const dataDir = process.env.LIFEHUB_DATA_DIR ?? app.getPath("userData");
mkdirSync(dataDir, { recursive: true });
const db = openDb(join(dataDir, "lifehub.db"));

// ---- settings ---------------------------------------------------------------

function readApiKey(): string {
  const stored = kvGet(db, "apiKey");
  if (!stored) return "";
  if (stored.startsWith("enc:")) {
    try {
      return safeStorage.decryptString(Buffer.from(stored.slice(4), "base64"));
    } catch {
      return "";
    }
  }
  return stored.startsWith("plain:") ? stored.slice(6) : "";
}

function writeApiKey(key: string): void {
  // On Windows this uses the account's data-protection service, so the key on
  // disk is unreadable to other users. The plain fallback only applies on
  // systems with no such service (e.g. a bare Linux test machine).
  kvSet(db, "apiKey", safeStorage.isEncryptionAvailable() ? "enc:" + safeStorage.encryptString(key).toString("base64") : "plain:" + key);
}

function config() {
  return {
    baseUrl: kvGet(db, "baseUrl") || DEFAULT_BASE_URL,
    model: kvGet(db, "model") || DEFAULT_MODEL,
    embeddingModel: kvGet(db, "embeddingModel") ?? DEFAULT_EMBEDDING_MODEL,
    apiKey: readApiKey(),
  };
}

function getSettings(): Settings {
  const c = config();
  return { baseUrl: c.baseUrl, model: c.model, embeddingModel: c.embeddingModel, hasApiKey: !!c.apiKey };
}

function getModel() {
  const c = config();
  if (!c.apiKey || !c.model) throw new Error("NOT_CONFIGURED");
  return new OpenAIResponsesModel({ baseUrl: c.baseUrl, apiKey: c.apiKey, model: c.model });
}

const memory = new Memory(db, () => {
  const c = config();
  return c.apiKey && c.embeddingModel ? new OpenAICompatibleEmbedder({ baseUrl: c.baseUrl, apiKey: c.apiKey, model: c.embeddingModel }) : null;
});
const changes = new Changes(db, memory);
const plans = new FilePlans(db, {
  // Petunia may change things in the user's own folders and on other drives, never in system or application folders.
  roots: () => {
    if (process.env.LIFEHUB_FILES_HOME) return [process.env.LIFEHUB_FILES_HOME];
    const home = app.getPath("home");
    const systemDrive = parsePath(home).root.toLowerCase();
    return [home, ...places().filter((p) => p.kind === "drive" && p.path.toLowerCase() !== systemDrive).map((p) => p.path)];
  },
  blocked: () => [join(app.getPath("home"), "AppData"), dataDir],
  trash: (path) => shell.trashItem(path),
});
const assistant = new Assistant(db, memory, changes, getModel, { plans, places: () => places().filter((p) => p.kind !== "pinned") });
const tidy = new Tidy(db, memory, changes, getModel);

/** Where backups and exports go. Pointing it inside a cloud-synced folder gives off-computer copies. */
function backupDir(): string {
  return process.env.LIFEHUB_BACKUP_DIR ?? (kvGet(db, "backupDir") || join(app.getPath("documents"), "Life Hub Backups"));
}

function backupStatus(): BackupStatus {
  const files = listBackups(backupDir());
  return { folder: backupDir(), count: files.length, latest: files.at(-1)?.slice(8, 18) ?? null };
}

/** One automatic backup per day, taken the first time the app is open that day. */
function backupIfDue(): void {
  try {
    if (!backedUpToday(backupDir())) backupDatabase(db, backupDir());
  } catch {
    // Folder unavailable (e.g. a disconnected drive): try again at the next check.
  }
}

// ---- files --------------------------------------------------------------------

function pinned(): string[] {
  try {
    return JSON.parse(kvGet(db, "files:pinned") ?? "[]");
  } catch {
    return [];
  }
}

function places(): Place[] {
  const out: Place[] = [];
  // LIFEHUB_FILES_HOME lets tests browse a throwaway folder instead of the real home.
  const testHome = process.env.LIFEHUB_FILES_HOME;
  if (testHome) {
    out.push({ name: "Home", path: testHome, kind: "place" });
  } else {
    for (const [name, key] of [["Desktop", "desktop"], ["Documents", "documents"], ["Downloads", "downloads"], ["Pictures", "pictures"], ["Music", "music"], ["Videos", "videos"], ["Home", "home"]] as const) {
      try {
        const path = app.getPath(key);
        if (isFolder(path)) out.push({ name, path, kind: "place" });
      } catch {
        // This system has no such folder.
      }
    }
  }
  for (const path of pinned()) if (isFolder(path)) out.push({ name: path.split(/[\\/]/).filter(Boolean).pop() ?? path, path, kind: "pinned" });
  if (process.platform === "win32" && !testHome) {
    for (const letter of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
      const root = `${letter}:\\`;
      if (existsSync(root)) out.push({ name: `${letter}: drive`, path: root, kind: "drive" });
    }
  }
  return out;
}

const TIDY_INTERVAL_HOURS = 20;
let tidyRunning = false;

/** Runs the tidy-up review roughly once a day while the app is open. */
async function tidyIfDue(): Promise<void> {
  const last = tidy.lastRun();
  const due = !last || Date.now() - new Date(last).getTime() > TIDY_INTERVAL_HOURS * 3600_000;
  if (!due || tidyRunning) return;
  tidyRunning = true;
  try {
    await tidy.run();
  } catch {
    // Not configured or offline: try again at the next check.
  } finally {
    tidyRunning = false;
  }
}

// ---- commands the window can call ------------------------------------------

type Handler = (...args: any[]) => unknown;
const handlers: Record<string, Handler> = {
  "chat:send": (text: string, ui?: UiContext, source?: string) => assistant.handle(String(text), ui, source),
  "chat:history": () => assistant.history(),
  "memory:list": (opts) => memory.listItems(opts ?? {}),
  "memory:search": async (query: string, opts) => ({ hits: await memory.search(String(query), opts ?? {}), semanticError: memory.lastEmbeddingError }),
  "memory:categories": () => memory.categories(),
  "memory:get": (id: number) => {
    const item = memory.getItem(Number(id));
    return item ? { item, original: item.entry_id ? memory.getEntry(item.entry_id) : null, links: memory.linksOf(item.id) } : null;
  },
  "memory:linked": (id: number) => memory.linksOf(Number(id)).map((l) => memory.getItem(l.id)!),
  "links:remove": (a: number, b: number) => memory.unlink(Number(a), Number(b)) !== null,
  "projects:create": (name: string) => memory.saveItem({ category: PROJECT_CATEGORY, title: String(name), content: "" }),
  "change:undo": (id: number) => changes.undo(Number(id)),
  "tidy:list": () => ({ suggestions: tidy.list(), lastRun: tidy.lastRun() }),
  "tidy:run": async () => {
    if (tidyRunning) throw new Error("A tidy-up is already running.");
    tidyRunning = true;
    try {
      return await tidy.run();
    } finally {
      tidyRunning = false;
    }
  },
  "tidy:accept": (id: number) => tidy.accept(Number(id)),
  "tidy:dismiss": (id: number) => tidy.dismiss(Number(id)),
  "files:places": () => places(),
  "files:list": (dir: string) => ({ ...listFolder(String(dir)), crumbs: breadcrumbs(String(dir)), pinned: pinned().includes(String(dir)) }),
  "files:search": (dir: string, query: string) => searchFiles(String(dir), String(query)),
  "files:preview": (path: string) => previewFile(String(path)),
  "files:open": async (path: string) => {
    const problem = await shell.openPath(String(path));
    if (problem) throw new Error(problem);
  },
  "files:reveal": (path: string) => shell.showItemInFolder(String(path)),
  "files:pin": (path: string, on: boolean) => {
    const next = pinned().filter((p) => p !== path);
    if (on && isFolder(String(path))) next.push(String(path));
    kvSet(db, "files:pinned", JSON.stringify(next));
    return places();
  },
  "plan:get": (id: number) => plans.get(Number(id)),
  "plan:approve": (id: number) => plans.approve(Number(id)),
  "plan:cancel": (id: number) => plans.cancel(Number(id)),
  "plan:undo": (id: number) => plans.undo(Number(id)),
  "backup:status": () => backupStatus(),
  "backup:now": () => {
    backupDatabase(db, backupDir());
    return backupStatus();
  },
  "backup:export": () => exportMarkdown(memory, backupDir()),
  "backup:open": () => shell.openPath(backupDir()),
  "backup:choose": async () => {
    const win = BrowserWindow.getFocusedWindow();
    const res = win ? await dialog.showOpenDialog(win, { title: "Choose a folder for backups", properties: ["openDirectory", "createDirectory"] }) : null;
    if (res && !res.canceled && res.filePaths[0]) kvSet(db, "backupDir", res.filePaths[0]);
    return backupStatus();
  },
  "briefing:get": () => buildBriefing(memory, tidy.pendingCount()),
  "briefing:note": () => briefingNote(db, buildBriefing(memory, tidy.pendingCount()), getModel()),
  "memory:update": (id: number, patch) => memory.updateItem(Number(id), patch),
  "memory:archive": (id: number, archived: boolean) => memory.setArchived(Number(id), !!archived),
  "settings:get": () => getSettings(),
  "settings:set": (s: Partial<Settings> & { apiKey?: string }) => {
    if (typeof s.baseUrl === "string") kvSet(db, "baseUrl", s.baseUrl.trim());
    if (typeof s.model === "string") kvSet(db, "model", s.model.trim());
    if (typeof s.embeddingModel === "string") kvSet(db, "embeddingModel", s.embeddingModel.trim());
    if (typeof s.apiKey === "string" && s.apiKey.trim()) writeApiKey(s.apiKey.trim());
    void memory.backfillEmbeddings();
    return getSettings();
  },
  "settings:test": async () => {
    const out = await getModel().complete([{ role: "user", content: "Reply with the single word: ready" }], []);
    return out.content.trim().slice(0, 200);
  },
  "window:minimize": () => BrowserWindow.getFocusedWindow()?.minimize(),
  "window:toggleFullscreen": () => {
    const w = BrowserWindow.getFocusedWindow();
    w?.setFullScreen(!w.isFullScreen());
  },
  "window:close": () => app.quit(),
};

for (const [channel, fn] of Object.entries(handlers)) {
  // Errors are returned as data so the window can show a clean message.
  ipcMain.handle(channel, async (_event, ...args) => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (e) {
      return { ok: false, error: String((e as Error)?.message ?? e) };
    }
  });
}

// ---- window -----------------------------------------------------------------

function createWindow() {
  const win = new BrowserWindow({
    fullscreen: !process.env.LIFEHUB_WINDOWED,
    width: 1440,
    height: 900,
    backgroundColor: "#0a0f1e",
    title: "Life Hub",
    webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false },
  });
  win.loadFile(join(__dirname, "..", "dist", "index.html"));
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.on("before-input-event", (_e, input) => {
    if (input.type !== "keyDown") return;
    if (input.key === "F11") win.setFullScreen(!win.isFullScreen());
    if (input.key === "F12") win.webContents.toggleDevTools();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) {
      if (w.isMinimized()) w.restore();
      w.focus();
    }
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    createWindow();
    void memory.backfillEmbeddings();
    setTimeout(() => void tidyIfDue(), 60_000);
    setTimeout(backupIfDue, 30_000);
    setInterval(() => {
      void tidyIfDue();
      backupIfDue();
    }, 3600_000);
  });
  app.on("window-all-closed", () => app.quit());
}
