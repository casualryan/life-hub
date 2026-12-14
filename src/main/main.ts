import { app, BrowserWindow, ipcMain, Menu, safeStorage, shell } from "electron";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { openDb, kvGet, kvSet } from "../core/db.ts";
import { Memory } from "../core/memory.ts";
import { Assistant } from "../core/assistant.ts";
import { OpenAICompatibleEmbedder, OpenAICompatibleModel } from "../core/llm.ts";
import type { Settings, UiContext } from "../core/types.ts";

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
  return new OpenAICompatibleModel({ baseUrl: c.baseUrl, apiKey: c.apiKey, model: c.model });
}

const memory = new Memory(db, () => {
  const c = config();
  return c.apiKey && c.embeddingModel ? new OpenAICompatibleEmbedder({ baseUrl: c.baseUrl, apiKey: c.apiKey, model: c.embeddingModel }) : null;
});
const assistant = new Assistant(db, memory, getModel);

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
    return item ? { item, original: item.entry_id ? memory.getEntry(item.entry_id) : null } : null;
  },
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
    backgroundColor: "#0f1115",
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
  });
  app.on("window-all-closed", () => app.quit());
}
