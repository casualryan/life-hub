import { Notification, session } from "electron";
import { Tasks } from "../core/tasks.ts";
import { inQuietHours, MISSED_AFTER_MS, Pings, SNOOZES, snoozeUntil, type Snooze } from "../core/pings.ts";
import { Goals, registerGoalUndo } from "../core/goals.ts";
import { execFileSync } from "node:child_process";
import { cleanMinutes, Focus, planFocusWindows, type FocusSession } from "../core/focus.ts";
import { GOOGLE, GoogleCalendar } from "../core/google.ts";
import { runPlannerTool, addDatedToCalendar, registerPlannerUndo } from "../core/planner.ts";
import type { CalEvent } from "../core/google.ts";
import { parseStartApps, ProgramShelf, scanStartMenu, START_APPS_SCRIPT, tidyPrograms, type Program } from "../core/programs.ts";
import { isBehind, loadKoffi, pinToBack, type BackPin } from "../core/zorder.ts";
import type { Action } from "../core/types.ts";
import { AdBlock, COLLECT_DOM } from "../core/adblock.ts";
import { app, BrowserWindow, WebContentsView, dialog, globalShortcut, ipcMain, Menu, safeStorage, screen, shell, Tray } from "electron";
import { trayIcon } from "./icon.ts";
import { spawn } from "node:child_process";
import { checkForUpdate, downloadUpdate, GITHUB_SOURCE, type UpdateInfo, type UpdateSource } from "../core/update.ts";
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { openDb, kvGet, kvSet } from "../core/db.ts";
import { Memory } from "../core/memory.ts";
import { Assistant } from "../core/assistant.ts";
import { OpenAICompatibleEmbedder, OpenAIResponsesModel, transcribe } from "../core/llm.ts";
import { type WindowAction, activateApp, activateWindowScript, SHOW_TASKBAR_SCRIPT, listOpenApps, parseWindowList, powershell, WindowLister, type OpenApp } from "../core/apps.ts";
import { Changes } from "../core/changes.ts";
import { Tidy } from "../core/tidy.ts";
import { buildBriefing, briefingNote } from "../core/briefing.ts";
import { backedUpToday, backupDatabase, exportMarkdown, listBackups } from "../core/backup.ts";
import { readableKind, readFileText } from "../core/reader.ts";
import { breadcrumbs, isFolder, listFolder, previewFile, searchFiles } from "../core/files.ts";
import { existsSync } from "node:fs";
import { parse as parsePath } from "node:path";
import { HomeStore, WIDGETS } from "../core/home.ts";
import { OPEN_METEO, WeatherService } from "../core/weather.ts";
import { localFeed, News, SUGGESTED_FEEDS } from "../core/news.ts";
import { Writing } from "../core/writing.ts";
import { type PlanTurn, Staff, STAFF, type StaffId, type StaffRequest } from "../core/staff.ts";
import { FilePlans, looksSecret } from "../core/fileops.ts";
import { PROJECT_CATEGORY, type Place, type BackupStatus, type Settings, type UiContext } from "../core/types.ts";

const DEFAULT_BASE_URL = "https://api.openai.com/v1";
const DEFAULT_MODEL = "gpt-6-luna";
const DEFAULT_EMBEDDING_MODEL = "text-embedding-3-small";
const DEFAULT_DICTATION_MODEL = "gpt-4o-mini-transcribe";
const DEFAULT_TOGGLE_HOTKEY = "Ctrl+Alt+Space";
const DEFAULT_CAPTURE_HOTKEY = "Ctrl+Alt+N";
let hotkeyProblem: string | null = null;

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

/** Secrets other than the API key (Google sign-in), stored the same encrypted way. */
function readSecret(name: string): string | null {
  const stored = kvGet(db, name);
  if (!stored) return null;
  try {
    if (stored.startsWith("enc:")) return safeStorage.decryptString(Buffer.from(stored.slice(4), "base64"));
  } catch {
    return null;
  }
  return stored.startsWith("plain:") ? stored.slice(6) : null;
}
function writeSecret(name: string, value: string | null): void {
  kvSet(db, name, !value ? "" : safeStorage.isEncryptionAvailable() ? "enc:" + safeStorage.encryptString(value).toString("base64") : "plain:" + value);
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
    dictationModel: kvGet(db, "dictationModel") ?? DEFAULT_DICTATION_MODEL,
    apiKey: readApiKey(),
  };
}

function getSettings(): Settings {
  const c = config();
  return {
    baseUrl: c.baseUrl, model: c.model, embeddingModel: c.embeddingModel, hasApiKey: !!c.apiKey,
    dictationModel: c.dictationModel,
    version: app.getVersion(),
    startWithWindows: kvGet(db, "startWithWindows") === "1",
    startStatus: loginStatus(),
    lastLoginStart: kvGet(db, "lastLoginStart") ?? null,
    pingSound: kvGet(db, "pingSound") !== "0",
    quietFrom: kvGet(db, "quietFrom") ?? "22:00",
    quietTo: kvGet(db, "quietTo") ?? "08:00",
    goalHour: goalHour(),
    stripIcons: kvGet(db, "stripIcons") === "1",
    classicFullscreen: classicFullscreen(),
    readerAdblock: kvGet(db, "readerAdblock") !== "0",
    readerDark: kvGet(db, "readerDark") === "1",
    backdrop: backdropOn,
    backdropTrialEnds,
    backdropGap: backdropGap(),
    toggleHotkey: kvGet(db, "toggleHotkey") ?? DEFAULT_TOGGLE_HOTKEY,
    captureHotkey: kvGet(db, "captureHotkey") ?? DEFAULT_CAPTURE_HOTKEY,
    hotkeyProblem,
    backdropProblem,
  };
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
const tasks = new Tasks(db);
const googleBase = process.env.LIFEHUB_GOOGLE_BASE; // the automated test's stand-in for Google
const calendar = new GoogleCalendar(
  () => {
    const clientId = kvGet(db, "googleClientId") || "";
    const clientSecret = readSecret("googleClientSecret") || "";
    return clientId && clientSecret ? { clientId, clientSecret } : null;
  },
  { load: () => readSecret("googleRefresh"), save: (t) => writeSecret("googleRefresh", t) },
  googleBase ? { auth: googleBase + "/auth", token: googleBase + "/token", api: googleBase + "/calendar/v3" } : GOOGLE,
  undefined,
  {
    load: () => {
      try {
        return JSON.parse(readSecret("googleService") || "null");
      } catch {
        return null;
      }
    },
    save: (a) => writeSecret("googleService", a ? JSON.stringify(a) : null),
  },
);
const serviceEmail = (): string => {
  try {
    return JSON.parse(readSecret("googleService") || "null")?.email ?? "";
  } catch {
    return "";
  }
};
const pings = new Pings(db);
const goals = new Goals(db, {
  focusMinutes: (from, to, project) => focus.minutesBetween(from, to, project),
  words: (path) => writing.latestWords(path),
  wordsBefore: (day, path) => writing.wordsBefore(day, path),
});
const goalFacts = (now: Date) => goals.views(now).map((g) => ({ title: g.title, kind: g.kind === "habit" ? `every ${g.period}` : `by ${g.deadline}`, progress: g.progress.text, state: g.progress.state, still_needed: g.progress.left || undefined }));
const planner = { tasks, calendar, goals };
registerPlannerUndo(changes, planner);
registerGoalUndo(changes, goals);
const calendarStatus = () => ({ mode: calendar.mode, serviceEmail: serviceEmail(), calendarId: kvGet(db, "googleCalendarId") || "", connected: calendar.connected, clientId: kvGet(db, "googleClientId") || "", hasSecret: !!readSecret("googleClientSecret") });
const assistant = new Assistant(db, memory, changes, getModel, { plans, places: () => places().filter((p) => p.kind !== "pinned") }, planner, {
  projects: () => focus.projects(),
  running: () => (focusRun && !focusRun.ending ? { project: focusRun.session.project, minutes: focusRun.session.planned_minutes } : null),
  createProject: (name, minutes) => {
    const p = focus.saveProject({ name, minutes });
    focusChanged();
    return p;
  },
  start: (projectId, minutes) => startFocus({ projectId, minutes }),
  stop: () => endFocus(false),
}, {
  members: () => STAFF,
  run: (id, req) => runStaff(id as StaffId, req),
  plan: async (input) => {
    const turn = await runPlan(input);
    const report = turn.reportId ? staff.getReport(turn.reportId) : null;
    return { sessionId: turn.sessionId, questions: turn.questions, report: report ? { id: report.id, title: report.title, content: report.content } : null };
  },
  openPlan: () => staff.openPlan(),
  closePlan: (id) => staff.closePlan(id),
});

// What is coming up on Google Calendar, kept fresh so pings can ring without asking Google every time.
let upcoming: CalEvent[] = [];
let firstLook = true;
async function refreshUpcoming() {
  if (!calendar.connected) return void (upcoming = []);
  try {
    // The first look after starting also covers the time Life Hub was not running (up to a week),
    // so reminders that came due meanwhile can be shown as missed.
    const lastAlive = Number(kvGet(db, "lastAlive")) || Date.now();
    const from = firstLook ? Math.max(Date.now() - 7 * 86_400_000, Math.min(lastAlive, Date.now() - 15 * 60_000)) : Date.now() - 15 * 60_000;
    const found = await calendar.listEvents(new Date(from), new Date(Date.now() + 24 * 3600_000));
    upcoming = firstLook ? found : [...upcoming.filter((e) => e.reminder && !found.some((f) => f.id === e.id) && Date.parse(e.start) < Date.now() - 15 * 60_000), ...found];
    firstLook = false;
  } catch {
    // offline or signed out: keep what we had
  }
}
const goalHour = () => {
  const n = Number(kvGet(db, "goalHour") ?? 17);
  return Number.isFinite(n) ? Math.min(23, Math.max(0, n)) : 17;
};
let wordsCountedAt = 0;
/** Turns everything whose moment has come into pings: task reminders, calendar reminders and events, goal nudges. */
function collectPings(now = new Date()) {
  const late = (at: number) => now.getTime() - at > MISSED_AFTER_MS;
  for (const t of tasks.takeDueReminders(now)) {
    const at = new Date(t.remind_at!);
    pings.add({ key: `task:${t.id}@${t.remind_at}`, kind: "task", ref: t.id, title: t.title, body: t.notes, fireAt: at, missed: late(at.getTime()) });
  }
  for (const e of upcoming) {
    if (e.allDay || e.done) continue;
    const start = new Date(e.start).getTime();
    const key = `event:${e.id}@${e.start}`;
    if (e.reminder) {
      if (now.getTime() >= start) pings.add({ key, kind: "event", ref: e.id, title: e.title, body: e.description || "", fireAt: new Date(start), missed: late(start) });
    } else if (now.getTime() >= start - 10 * 60_000 && now.getTime() <= start + 10 * 60_000) {
      const clock = new Date(e.start).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
      pings.add({ key, kind: "event", ref: e.id, title: e.title, body: `Starts at ${clock}` + (e.location ? ` · ${e.location}` : ""), fireAt: new Date(start - 10 * 60_000) });
    }
  }
  // Goal nudges keep to quiet hours; reminders you set for a time always ring.
  if (!inQuietHours(now, kvGet(db, "quietFrom") ?? "22:00", kvGet(db, "quietTo") ?? "08:00")) {
    for (const n of goals.nudges(now, { hour: goalHour() })) {
      if (pings.has(n.key)) continue;
      pings.closeFor("goal", n.goalId, now); // one open ping per goal: the newest
      pings.add({ key: n.key, kind: "goal", ref: n.goalId, title: n.title, body: n.body, fireAt: now });
    }
  }
  // Word-count goals need fresh counts now and then.
  if (now.getTime() - wordsCountedAt > 30 * 60_000 && goals.list().some((g) => g.measure === "words")) {
    wordsCountedAt = now.getTime();
    void writing.progress().catch(() => {});
  }
}

// ---- focus sessions ------------------------------------------------------------

const focus = new Focus(db);
/** How long one "minute" lasts; the automated test shortens it. */
const FOCUS_MINUTE_MS = Number(process.env.LIFEHUB_FOCUS_MINUTE_MS) || 60_000;
let focusRun: { session: FocusSession; endsAt: number; timer: NodeJS.Timeout; windows: BrowserWindow[]; ending: boolean; opened: string | null } | null = null;

const focusState = () => ({
  running: focusRun && !focusRun.ending ? { project: focusRun.session.project, endsAt: focusRun.endsAt, minutes: focusRun.session.planned_minutes, opened: focusRun.opened } : null,
  projects: focus.projects(),
  recent: focus.recent(),
  weekMinutes: focus.minutesSince(new Date(Date.now() - 7 * 86_400_000)),
});
const focusChanged = () => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send("focus:changed");
};

function openFocusWindows(): BrowserWindow[] {
  const primary = screen.getPrimaryDisplay().id;
  const plans = planFocusWindows(screen.getAllDisplays().map((d) => ({ id: d.id, primary: d.id === primary, bounds: d.bounds, workArea: d.workArea })));
  return plans.map((plan) => {
    const w = new BrowserWindow({
      ...plan.bounds,
      show: false, frame: false, resizable: false, movable: plan.kind === "pill", minimizable: false, maximizable: false, fullscreenable: false,
      skipTaskbar: true, alwaysOnTop: true, hasShadow: false, backgroundColor: "#05070f", title: "Focus",
      webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false, autoplayPolicy: "no-user-gesture-required" },
    });
    w.setAlwaysOnTop(true, "screen-saver"); // above the taskbar on that screen
    w.setBounds(plan.bounds);
    w.loadFile(join(__dirname, "..", "dist", "index.html"), { hash: `focus-${plan.kind}${plan.timer ? "-timer" : ""}` });
    w.webContents.on("will-navigate", (e) => e.preventDefault());
    w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    w.once("ready-to-show", () => w.showInactive()); // appear without taking the keyboard away from the user's work
    return w;
  });
}

function closeFocusWindows(windows: BrowserWindow[], fadeMs: number) {
  const live = () => windows.filter((w) => !w.isDestroyed());
  if (!fadeMs) return void live().forEach((w) => w.destroy());
  const started = Date.now();
  const step = setInterval(() => {
    const left = 1 - (Date.now() - started) / fadeMs;
    if (left <= 0) {
      clearInterval(step);
      live().forEach((w) => w.destroy());
    } else live().forEach((w) => w.setOpacity(left));
  }, 40);
}

async function startFocus(input: { projectId: number; minutes?: number }) {
  if (focusRun) throw new Error("A focus session is already running.");
  const project = focus.getProject(Number(input.projectId));
  if (!project) throw new Error("Pick a project to focus on.");
  const minutes = cleanMinutes(input.minutes, project.minutes);
  let opened: string | null = null;
  if (project.appPath) {
    if (process.env.LIFEHUB_FOCUS_MINUTE_MS) opened = project.appPath; // automated test: note it, launch nothing
    else {
      const problem = await shell.openPath(project.appPath);
      if (problem) throw new Error(`Couldn't open ${project.appPath}: ${problem}. Choose the program again on the Focus tab.`);
      opened = project.appPath;
      mainWindow?.minimize(); // get out of the way so the program has the main screen
    }
  }
  const session = focus.startSession(project.name, minutes);
  focusRun = { session, endsAt: Date.now() + minutes * FOCUS_MINUTE_MS, timer: setTimeout(() => endFocus(true), minutes * FOCUS_MINUTE_MS), windows: openFocusWindows(), ending: false, opened };
  focusChanged();
  return focusState();
}

/** Ends the session. When the time ran out: chime, then fade. When stopped by hand: gone at once. */
function endFocus(completed: boolean) {
  const run = focusRun;
  if (!run || run.ending) return focusState();
  clearTimeout(run.timer);
  run.ending = true;
  focus.endSession(run.session.id, completed);
  const done = () => {
    if (focusRun === run) focusRun = null;
    focusChanged();
  };
  if (!completed) {
    closeFocusWindows(run.windows, 0);
    done();
  } else {
    // The chime plays in the timer window for about five seconds; the screens fade as it ends.
    // The main screen is left exactly as it is: nothing of Life Hub comes to the front.
    for (const w of run.windows) if (!w.isDestroyed()) w.webContents.send("focus:done");
    focusChanged();
    setTimeout(() => closeFocusWindows(run.windows, 2500), FOCUS_MINUTE_MS < 60_000 ? 600 : 4500);
    setTimeout(done, FOCUS_MINUTE_MS < 60_000 ? 1200 : 7200);
  }
  return focusState();
}

// ---- reader: web pages shown inside Life Hub ---------------------------------------
// A page from the internet gets its own locked-down box: no access to Life Hub or the
// computer, no permissions (camera, location, notifications...), no downloads.

let reader: WebContentsView | null = null;
const isWeb = (url: string) => /^https?:\/\//i.test(url);

function readerState() {
  const wc = reader?.webContents;
  if (!wc || wc.isDestroyed()) return null;
  let host = "";
  try {
    host = new URL(wc.getURL()).host.replace(/^www\./, "");
  } catch {}
  return { url: wc.getURL(), host, title: wc.getTitle(), loading: wc.isLoading(), canGoBack: wc.navigationHistory.canGoBack(), canGoForward: wc.navigationHistory.canGoForward(), blocked: adsBlocked, adblock: !adblockOn() ? "off" : adblock.ready ? "on" : adblock.problem ? "failed" : "loading" };
}
const readerChanged = (problem?: string) => mainWindow?.webContents.send("reader:state", readerState(), problem ?? null);

// Ad blocking and dark mode for the reader.
const adblockLists = process.env.LIFEHUB_ADBLOCK_LISTS?.split(","); // automated tests point this at a stand-in
const adblock = new AdBlock(join(dataDir, "adblock-rules.bin"), adblockLists);
const adblockOn = () => kvGet(db, "readerAdblock") !== "0";
let adsBlocked = 0;
let readerChangeTimer: ReturnType<typeof setTimeout> | null = null;
/** Turns a page dark by inverting it, then turning pictures and video back. Skipped on pages that are dark already. */
const DARK_CSS = `html { filter: invert(0.92) hue-rotate(180deg) !important; background: #fff !important; }
img, picture, video, canvas, iframe, embed, object, svg image, [style*="background-image"] { filter: invert(1) hue-rotate(180deg) !important; }
picture img, [style*="background-image"] img { filter: none !important; }`;
const IS_LIGHT = `(() => {
  const lum = (el) => { if (!el) return null; const m = getComputedStyle(el).backgroundColor.match(/[\d.]+/g); if (!m || (m.length > 3 && Number(m[3]) < 0.5)) return null; return (0.299 * m[0] + 0.587 * m[1] + 0.114 * m[2]) / 255; };
  const l = lum(document.body) ?? lum(document.documentElement) ?? 1;
  return l > 0.5;
})()`;
async function dressPage(wc: Electron.WebContents) {
  const url = wc.getURL();
  if (!isWeb(url)) return;
  try {
    if (adblockOn() && adblock.ready) {
      const css = adblock.hideCss(url);
      if (css) await wc.insertCSS(css, { cssOrigin: "user" });
      const hideSeen = async () => {
        if (wc.isDestroyed() || wc.getURL() !== url) return;
        const more = adblock.hideCss(url, await wc.executeJavaScript(COLLECT_DOM));
        if (more) await wc.insertCSS(more, { cssOrigin: "user" });
      };
      await hideSeen();
      setTimeout(() => void hideSeen().catch(() => {}), 2500); // ads that arrive late
    }
    if (kvGet(db, "readerDark") === "1" && (await wc.executeJavaScript(IS_LIGHT))) await wc.insertCSS(DARK_CSS, { cssOrigin: "user" });
  } catch {}
}

function closeReader() {
  const view = reader;
  reader = null;
  if (view) {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.contentView.removeChildView(view);
    view.webContents.close();
  }
  mainWindow?.webContents.send("reader:state", null, null);
  mainWindow?.webContents.focus();
}

function openReader(url: string) {
  if (!isWeb(url)) throw new Error("That link can't be opened.");
  if (!mainWindow) return;
  if (!reader) {
    const ses = session.fromPartition("persist:reader");
    ses.setPermissionRequestHandler((_wc, _permission, done) => done(false));
    ses.setPermissionCheckHandler(() => false);
    ses.on("will-download", (e) => e.preventDefault());
    // Look like the ordinary browser this is. Sites such as Google News turn away anything that names itself differently.
    ses.setUserAgent(ses.getUserAgent().replace(/ (Electron|life-?hub|Life Hub)\/\S+/gi, ""));
    ses.webRequest.onBeforeRequest((details, done) => {
      const page = reader?.webContents.getURL() ?? "";
      if (adblockOn() && adblock.blocks(details.url, details.resourceType, page)) {
        adsBlocked++;
        // Pages can make hundreds of ad requests; tell the window about the count now and then, not each time.
        readerChangeTimer ??= setTimeout(() => { readerChangeTimer = null; readerChanged(); }, 400);
        return done({ cancel: true });
      }
      done({});
    });
    const view = (reader = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } }));
    view.setBounds({ x: 0, y: 0, width: 0, height: 0 }); // the window says where it goes once its frame is drawn
    view.setBackgroundColor("#ffffff");
    const wc = view.webContents;
    // Links that want a new window open in this one; anything that is not a web page is refused.
    wc.setWindowOpenHandler(({ url: next }) => {
      if (isWeb(next) && !(adblockOn() && adblock.blocksPopup(next, wc.getURL()))) void wc.loadURL(next);
      return { action: "deny" };
    });
    wc.on("will-navigate", (e, next) => {
      if (!isWeb(next)) e.preventDefault();
    });
    wc.on("did-start-navigation", (_e, _url, inPage, isMainFrame) => { if (isMainFrame && !inPage) adsBlocked = 0; });
    wc.on("dom-ready", () => void dressPage(wc));
    for (const event of ["did-start-loading", "did-stop-loading", "did-navigate", "did-navigate-in-page", "page-title-updated"] as const) wc.on(event as any, () => readerChanged());
    wc.on("did-fail-load", (_e, code, description, _url, isMainFrame) => {
      if (isMainFrame && code !== -3) readerChanged(`This page could not be loaded (${description || code}).`);
    });
    wc.on("before-input-event", (e, input) => {
      if (input.type === "keyDown" && input.key === "Escape") {
        e.preventDefault();
        closeReader();
      }
    });
    mainWindow.contentView.addChildView(view);
  }
  const view = reader;
  // The first page waits a moment for the ad-blocking rules, so it does not load unprotected.
  const rules = adblockOn() ? Promise.race([adblock.load(), new Promise((r) => setTimeout(r, adblock.ready ? 0 : 6000))]) : Promise.resolve();
  void rules.then(() => { if (reader === view) void view.webContents.loadURL(url).catch(() => {}); readerChanged(); });
  readerChanged();
}

// ---- home widgets ----------------------------------------------------------------

const home = new HomeStore(db);
const weatherBase = process.env.LIFEHUB_WEATHER_BASE; // automated tests point this at a stand-in
const weather = new WeatherService(db, weatherBase ? { geocode: weatherBase + "/geocode", forecast: weatherBase + "/forecast" } : OPEN_METEO, app.getLocaleCountryCode() === "US" ? "F" : "C");
const news = new News(db);
const writing = new Writing(db);
const homeState = () => ({ layout: home.layout(), widgets: WIDGETS });

// ---- staff ----------------------------------------------------------------------

const staff = new Staff(db, { memory, getModel, focus, tasks, calendar, goals: goalFacts, files: { plans, places: () => places().filter((p) => p.kind !== "pinned") } });
const staffState = () => ({ members: STAFF, reports: staff.reports().map(({ content: _c, ...r }) => r), working: staff.working(), unread: staff.unread(), schedule: staff.schedule(), nextReview: staff.nextReview()?.toISOString() ?? null });
const staffChanged = () => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send("staff:changed");
};
/** Runs a change to the goals, then lets a goal that was just met say so straight away. */
function goalChanged<T>(change: () => T): T {
  const out = change();
  setTimeout(showReminders, 200);
  return out;
}
async function runPlan(input: { request?: string; sessionId?: number; reportId?: number; answer?: string }): Promise<PlanTurn> {
  const job = staff.plan(input);
  staffChanged();
  try {
    return await job;
  } finally {
    staffChanged();
  }
}
async function runStaff(id: StaffId, req: StaffRequest) {
  const job = staff.run(id, req);
  staffChanged(); // show "working" straight away
  try {
    return await job;
  } finally {
    staffChanged();
  }
}
/** Writes the weekly review when its time has come, and says so with a notification. */
async function weeklyReviewIfDue(): Promise<void> {
  try {
    const job = staff.runScheduled();
    staffChanged();
    const report = await job;
    if (report && Notification.isSupported()) {
      const n = new Notification({ title: "Your weekly review is ready", body: "The Advisor has looked over your week. Open the Staff tab to read it.", icon: trayIcon(64) });
      n.on("click", () => {
        showMain();
        mainWindow?.webContents.send("staff:open", report.id);
      });
      n.show();
    }
  } catch (e) {
    console.error("weekly review failed:", e);
  } finally {
    staffChanged();
  }
}

/** Rings for everything that has just come due: a Windows notification, and the pop-up in Life Hub. */
function showReminders() {
  const now = new Date();
  try {
    collectPings(now);
  } catch (e) {
    console.error("pings", e);
  }
  if (now.getTime() - (Number(kvGet(db, "lastAlive")) || 0) > 60_000) kvSet(db, "lastAlive", String(now.getTime()));
  const fresh = pings.takeFresh(now);
  if (!fresh.length) return;
  const toast = (title: string, body: string) => {
    if (!Notification.isSupported()) return;
    const n = new Notification({ title, body, icon: trayIcon(64) });
    n.on("click", () => showMain());
    n.show();
  };
  const missed = fresh.filter((p) => p.missed);
  for (const p of fresh.filter((p) => !p.missed)) toast(p.kind === "goal" ? p.title : p.kind === "event" && p.body.startsWith("Starts at") ? "Coming up" : "Reminder", p.kind === "goal" ? p.body : p.title + (p.body ? "\n" + p.body : ""));
  if (missed.length) toast("While you were away", missed.slice(0, 4).map((p) => p.title).join("\n") + (missed.length > 4 ? `\nand ${missed.length - 4} more` : ""));
  (globalThis as any).lifehubToasts = [...((globalThis as any).lifehubToasts ?? []), ...fresh.map((p) => p.title)];
  mainWindow?.webContents.send("pings:changed", { ring: kvGet(db, "pingSound") !== "0" });
  mainWindow?.webContents.send("data:changed");
}
const pingsChanged = () => mainWindow?.webContents.send("pings:changed", { ring: false });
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
  "chat:send": async (text: string, ui?: UiContext) => {
    try {
      return await assistant.handle(String(text), ui);
    } finally {
      void refreshUpcoming();
    }
  },
  "capture:send": async (text: string) => {
    try {
      return await assistant.handle(String(text), undefined, "capture");
    } finally {
      void refreshUpcoming();
      mainWindow?.webContents.send("data:changed");
    }
  },
  "capture:hide": () => captureWindow?.hide(),
  "capture:openHub": () => {
    captureWindow?.hide();
    showMain();
  },
  "chat:history": () => assistant.history(),
  "chat:new": () => assistant.newChat(),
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
  "files:preview": async (path: string) => {
    const kind = readableKind(String(path));
    // Word, rich text, PDF and Scrivener need converting before there is anything to show.
    if (kind && kind !== "text" && !looksSecret(String(path))) {
      try {
        const page = await readFileText(String(path), { limit: 60_000 });
        // A project's outline carries notes for Petunia (part ids); show people just titles and word counts.
        const text = kind === "scrivener" ? "Scrivener project\n\n" + page.text.replace(/^[\s\S]*?\n\n/, "").replace(/\[part [^,\]]+, /g, "[") : page.text;
        return { kind: "text", text, truncated: page.next_offset !== null };
      } catch (e) {
        return { kind: "none", reason: (e as Error).message };
      }
    }
    return previewFile(String(path));
  },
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
    if (typeof s.dictationModel === "string") kvSet(db, "dictationModel", s.dictationModel.trim());
    if (typeof s.embeddingModel === "string") kvSet(db, "embeddingModel", s.embeddingModel.trim());
    if (typeof s.apiKey === "string" && s.apiKey.trim()) writeApiKey(s.apiKey.trim());
    if (typeof s.toggleHotkey === "string") kvSet(db, "toggleHotkey", s.toggleHotkey.trim());
    if (typeof s.captureHotkey === "string") kvSet(db, "captureHotkey", s.captureHotkey.trim());
    if (typeof s.classicFullscreen === "boolean") {
      kvSet(db, "classicFullscreen", s.classicFullscreen ? "1" : "0");
      applyFillSetting();
    }
    if (typeof s.stripIcons === "boolean") kvSet(db, "stripIcons", s.stripIcons ? "1" : "0");
    if (typeof s.readerAdblock === "boolean" || typeof s.readerDark === "boolean") {
      if (typeof s.readerAdblock === "boolean") kvSet(db, "readerAdblock", s.readerAdblock ? "1" : "0");
      if (typeof s.readerDark === "boolean") kvSet(db, "readerDark", s.readerDark ? "1" : "0");
      reader?.webContents.reload(); // an open page picks the change up straight away
    }
    if (typeof s.pingSound === "boolean") kvSet(db, "pingSound", s.pingSound ? "1" : "0");
    for (const k of ["quietFrom", "quietTo"] as const) if (typeof s[k] === "string" && /^\d{1,2}:\d{2}$/.test(s[k])) kvSet(db, k, s[k]);
    if (Number.isFinite(Number(s.goalHour)) && s.goalHour !== undefined && s.goalHour !== null) kvSet(db, "goalHour", String(Math.min(23, Math.max(0, Math.round(Number(s.goalHour))))));
    if (typeof s.startWithWindows === "boolean") {
      kvSet(db, "startWithWindows", s.startWithWindows ? "1" : "0");
      applyLoginItem();
    }
    registerHotkeys();
    void memory.backfillEmbeddings();
    return getSettings();
  },
  "settings:test": async () => {
    const out = await getModel().complete([{ role: "user", content: "Reply with the single word: ready" }], []);
    return out.content.trim().slice(0, 200);
  },
  "dictation:transcribe": (audio: Uint8Array, mimeType: string) => {
    const c = config();
    if (!c.apiKey) throw new Error("NOT_CONFIGURED");
    if (!c.dictationModel) throw new Error("Dictation is turned off. Add a dictation model in Settings → Open API settings.");
    return transcribe({ baseUrl: c.baseUrl, apiKey: c.apiKey, model: c.dictationModel }, new Uint8Array(audio), String(mimeType));
  },
  "apps:list": async () => {
    const fake = process.env.LIFEHUB_FAKE_APPS; // the automated test's stand-in for Windows
    if (!fake && process.platform !== "win32") return [];
    let apps: OpenApp[];
    if (fake) apps = parseWindowList(fake, [process.pid]);
    else {
      // Every window, by asking Windows for the windows themselves. If that helper cannot run
      // on this PC, fall back to the older list (one window per program) so the strip never vanishes.
      try {
        if (!windowLister.usable) throw new Error("helper unavailable");
        apps = await windowLister.list([process.pid]);
      } catch {
        apps = await listOpenApps([process.pid]);
      }
    }
    lastApps = apps;
    const big = kvGet(db, "stripIcons") === "1";
    return Promise.all(apps.map(async (a) => ({ ...a, icon: await iconFor(a.path, big) })));
  },
  "apps:activate": (target: { hwnd?: number; pid?: number }) => activateWindow(Number(target?.hwnd) || 0, Number(target?.pid) || 0),
  "strip:menu": (req: { windows: { hwnd: number; pid: number }[]; x: number; y: number; pick?: boolean }) => stripMenu(req),
  "focus:state": () => focusState(),
  "focus:saveProject": (input) => {
    focus.saveProject(input ?? {});
    return focusState();
  },
  "focus:removeProject": (id: number) => {
    focus.removeProject(Number(id));
    return focusState();
  },
  "focus:chooseApp": async () => {
    if (process.env.LIFEHUB_FOCUS_APP) return process.env.LIFEHUB_FOCUS_APP;
    const picked = await dialog.showOpenDialog({
      title: "Choose the program to open", properties: ["openFile"],
      defaultPath: process.platform === "win32" ? join(process.env.APPDATA ?? app.getPath("home"), "Microsoft", "Windows", "Start Menu", "Programs") : undefined,
      filters: [{ name: "Programs and shortcuts", extensions: ["exe", "lnk", "url", "bat", "cmd"] }, { name: "Any file", extensions: ["*"] }],
    });
    return picked.canceled ? null : (picked.filePaths[0] ?? null);
  },
  "focus:start": (input) => startFocus(input ?? {}),
  "focus:stop": () => endFocus(false),
  "home:get": () => homeState(),
  "home:save": (layout) => {
    home.save(layout);
    return homeState();
  },
  "home:reset": () => {
    home.reset();
    return homeState();
  },
  "weather:get": async (force?: boolean) => ({ place: weather.place(), units: weather.units(), weather: await weather.get(new Date(), !!force) }),
  "weather:search": (name: string) => weather.search(String(name ?? "")),
  "weather:setPlace": (place) => weather.setPlace(place ?? null),
  "weather:setUnits": (units) => weather.setUnits(units),
  "news:get": (force?: boolean) => news.get(new Date(), !!force),
  "news:suggested": () => {
    const place = weather.place();
    return [...(place ? [localFeed(place.region ? `${place.name}, ${place.region.split(",")[0]}` : place.name)] : []), ...SUGGESTED_FEEDS];
  },
  "news:addFeed": (url: string, name?: string, topic?: string) => news.addFeed(String(url ?? ""), name ? String(name) : undefined, topic ? String(topic) : undefined),
  "news:addTopic": (subject: string) => news.addTopic(String(subject ?? "")),
  "news:removeFeed": (url: string) => news.removeFeed(String(url)),
  "news:open": async (url: string) => {
    // In the normal browser, and only real web addresses.
    if (!/^https?:\/\//i.test(String(url))) throw new Error("That link can't be opened.");
    await shell.openExternal(String(url));
  },
  "reader:open": (url: string) => openReader(String(url)),
  "reader:bounds": (rect) => {
    if (!reader || !rect) return;
    const n = (v: unknown) => Math.max(0, Math.round(Number(v) || 0));
    reader.setBounds({ x: n(rect.x), y: n(rect.y), width: n(rect.width), height: n(rect.height) });
  },
  "reader:back": () => reader?.webContents.navigationHistory.goBack(),
  "reader:forward": () => reader?.webContents.navigationHistory.goForward(),
  "reader:reload": () => reader?.webContents.reload(),
  "reader:external": async () => {
    const url = reader?.webContents.getURL();
    if (url && /^https?:\/\//i.test(url)) await shell.openExternal(url);
  },
  "reader:close": () => closeReader(),
  "writing:get": () => writing.progress(),
  "writing:add": async () => {
    if (process.env.LIFEHUB_WRITING_PICK) {
      writing.add(process.env.LIFEHUB_WRITING_PICK); // automated test: no file dialog
      return writing.progress();
    }
    const start = places().find((p) => p.name === "Documents")?.path ?? places()[0]?.path;
    const res = await dialog.showOpenDialog(mainWindow!, { title: "Choose a Scrivener project (.scrivx) or a document to track", defaultPath: start, properties: ["openFile"], filters: [{ name: "Writing", extensions: ["scrivx", "docx", "rtf", "txt", "md", "pdf", "fountain"] }] });
    if (res.canceled || !res.filePaths[0]) return writing.progress();
    const picked = res.filePaths[0];
    writing.add(/\.scrivx$/i.test(picked) && /\.scriv$/i.test(dirname(picked)) ? dirname(picked) : picked);
    return writing.progress();
  },
  "writing:addPath": (path: string) => {
    writing.add(String(path));
    return writing.progress();
  },
  "writing:remove": (path: string) => {
    writing.remove(String(path));
    return writing.progress();
  },
  "staff:latestReview": () => staff.reports(200).map((r) => r).find((r) => r.staff === "advisor") ?? null,
  "staff:state": () => staffState(),
  "staff:run": async (id: StaffId, req?: StaffRequest) => (await runStaff(id, req ?? {})).id,
  "staff:report": (id: number) => {
    const report = staff.getReport(Number(id));
    if (report && !report.read) {
      staff.markRead(report.id);
      staffChanged();
    }
    return report;
  },
  "staff:plan": (input) => runPlan(input ?? {}),
  "staff:planOpen": () => staff.openPlan(),
  "staff:planClose": (sessionId: number) => {
    staff.closePlan(Number(sessionId));
    staffChanged();
  },
  "staff:proposals": (reportId: number) => staff.proposals(Number(reportId)),
  // The user ticked suggestions from the Planner: Life Hub (not the Planner) adds them, each with an Undo.
  "staff:acceptProposals": async (ids: number[]) => {
    const problems: string[] = [];
    const actions: Action[] = [];
    let reportId = 0;
    for (const id of Array.isArray(ids) ? ids.map(Number) : []) {
      const p = staff.getProposal(id);
      if (!p || p.status !== "pending") continue;
      reportId = p.report_id;
      try {
        await runPlannerTool(p.kind === "task" ? "add_task" : "create_event", p.args, planner, changes, actions);
        staff.markProposalAdded(p.id);
      } catch (e) {
        problems.push(`${p.title}: ${(e as Error).message.replace(/ Tell the user.*$/, "")}`);
      }
    }
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send("data:changed");
    return { proposals: reportId ? staff.proposals(reportId) : [], problems, added: actions.map((a) => ({ summary: a.summary, changeId: a.changeId ?? null })) };
  },
  "staff:saveReport": async (id: number) => {
    const report = staff.getReport(Number(id));
    if (!report) throw new Error("That report no longer exists.");
    const item = await memory.saveItem({ category: report.staff === "researcher" ? "Research" : "Staff reports", title: report.title.replace(/^Research: /, ""), content: report.content, tags: [report.staff] });
    for (const w of BrowserWindow.getAllWindows()) w.webContents.send("data:changed");
    return item.id;
  },
  "programs:list": (fresh?: boolean) => programsState(!!fresh),
  "programs:pin": async (id: string, on: boolean) => {
    shelf.setPinned(String(id), !!on);
    return programsState();
  },
  "programs:open": async (id: string) => {
    const program = (await installedPrograms()).find((p) => p.id === String(id)); // only something from the list can be started
    if (!program) throw new Error("That program is no longer installed.");
    if (process.env.LIFEHUB_FAKE_PROGRAMS) launchedInTest.push(program.name);
    else if (program.path) {
      const problem = await shell.openPath(program.path);
      if (problem) throw new Error(`${program.name} could not be started: ${problem}`);
    } else spawn("explorer.exe", [`shell:AppsFolder\\${program.appId}`], { detached: true, stdio: "ignore" }).unref();
    shelf.opened(program.id);
    return programsState();
  },
  "staff:removeReport": (id: number) => {
    staff.removeReport(Number(id));
    return staffState();
  },
  "staff:setSchedule": (patch) => {
    staff.setSchedule(patch ?? {});
    return staffState();
  },
  "staff:chooseFile": async () => {
    const start = places().find((p) => p.name === "Documents")?.path ?? places()[0]?.path;
    const res = await dialog.showOpenDialog(mainWindow!, { title: "Choose something for the Editor to read", defaultPath: start, properties: ["openFile"], filters: [{ name: "Writing", extensions: ["docx", "rtf", "txt", "md", "pdf", "scrivx", "fountain"] }, { name: "All files", extensions: ["*"] }] });
    const picked = res.canceled ? null : res.filePaths[0];
    // Picking the .scrivx file inside a Scrivener project means the project.
    return picked && /\.scrivx$/i.test(picked) && /\.scriv$/i.test(dirname(picked)) ? dirname(picked) : picked;
  },
  "tasks:list": (includeDone?: boolean) => tasks.list({ includeDone: !!includeDone }),
  "tasks:add": async (input) => {
    // A dated item goes on Google Calendar when it is connected; undated ones stay on the to-do list.
    if (calendar.connected && (input?.due || input?.remind_at)) {
      await addDatedToCalendar(planner, input);
      void refreshUpcoming();
      return null;
    }
    return tasks.add(input ?? {});
  },
  "tasks:update": (id: number, patch) => {
    const t = tasks.update(Number(id), patch ?? {});
    if (t.done_at) {
      pings.closeFor("task", t.id);
      pingsChanged();
    }
    return t;
  },
  "tasks:remove": (id: number) => {
    tasks.remove(Number(id));
    pings.closeFor("task", Number(id));
    pingsChanged();
  },
  "pings:list": () => pings.open(),
  "pings:done": (id: number) => {
    const p = pings.get(Number(id));
    if (!p) return pings.open();
    // Done on a one-off reminder ticks its task off; a repeating one just waits for next time.
    const t = p.kind === "task" ? tasks.get(Number(p.ref)) : null;
    if (t && !t.repeat && !t.done_at) tasks.update(t.id, { done: true });
    // A calendar reminder is ticked off on the calendar too (in the background; the ping closes at once).
    const ev = p.kind === "event" ? upcoming.find((e) => e.id === p.ref && e.reminder) : null;
    if (ev) void calendar.setDone(ev.id, true).then(() => { ev.done = true; mainWindow?.webContents.send("data:changed"); }).catch(() => {});
    pings.close(p.id);
    mainWindow?.webContents.send("data:changed");
    return pings.open();
  },
  "pings:snooze": (id: number, choice: Snooze) => {
    if (!SNOOZES.includes(choice)) throw new Error("Unknown snooze.");
    pings.snooze(Number(id), snoozeUntil(choice));
    return pings.open();
  },
  "goals:list": async (includeDone?: boolean) => {
    if (goals.list().some((g) => g.measure === "words") && Date.now() - wordsCountedAt > 60_000) {
      wordsCountedAt = Date.now();
      await writing.progress().catch(() => {});
    }
    return goals.views(new Date(), { includeDone: !!includeDone });
  },
  "goals:options": () => ({ projects: focus.projects().map((p) => p.name), pieces: writing.tracked() }),
  "goals:add": (input) => goalChanged(() => goals.add(input ?? {})),
  "goals:update": (id: number, patch) => goalChanged(() => goals.update(Number(id), patch ?? {})),
  "goals:remove": (id: number) => goalChanged(() => {
    goals.remove(Number(id));
    pings.closeFor("goal", Number(id));
  }),
  "goals:log": (id: number, amount?: number) => goalChanged(() => goals.log(Number(id), amount === undefined ? 1 : Number(amount))),
  "goals:step": (req: { goalId?: number; title?: string; stepId?: number; done?: boolean; remove?: boolean }) =>
    goalChanged(() => {
      if (req?.stepId && req.remove) goals.removeStep(Number(req.stepId));
      else if (req?.stepId) goals.setStep(Number(req.stepId), !!req.done);
      else goals.addStep(Number(req?.goalId), String(req?.title ?? ""));
    }),
  "calendar:status": () => calendarStatus(),
  "calendar:setClient": (c: { clientId: string; clientSecret?: string }) => {
    kvSet(db, "googleClientId", String(c.clientId ?? "").trim());
    if (c.clientSecret?.trim()) writeSecret("googleClientSecret", c.clientSecret.trim());
    return calendarStatus();
  },
  "calendar:connect": async () => {
    // In the test there is no browser; "clicking Allow" is simply visiting the address.
    await calendar.connect(googleBase ? async (url) => void (await fetch(url)) : (url) => shell.openExternal(url));
    showMain();
    return calendarStatus();
  },
  "calendar:chooseKey": async () => {
    let file = process.env.LIFEHUB_SERVICE_KEY; // the automated test supplies the file directly
    if (!file) {
      const picked = await dialog.showOpenDialog({ title: "Choose the service account key file", properties: ["openFile"], filters: [{ name: "Google key file", extensions: ["json"] }] });
      if (picked.canceled || !picked.filePaths[0]) return calendarStatus();
      file = picked.filePaths[0];
    }
    if (statSync(file).size > 100_000) throw new Error("That file is too large to be a Google key file.");
    calendar.setServiceKey(readFileSync(file, "utf8"));
    return calendarStatus();
  },
  "calendar:connectService": async (calendarId: string) => {
    kvSet(db, "googleCalendarId", String(calendarId ?? "").trim());
    await calendar.connectService(String(calendarId ?? ""));
    return calendarStatus();
  },
  "calendar:disconnect": () => {
    calendar.disconnect();
    return calendarStatus();
  },
  "calendar:events": (from: string, to: string) => calendar.listEvents(new Date(from), new Date(to)),
  "calendar:setDone": async (id: string, done: boolean) => {
    const e = await calendar.setDone(String(id), !!done);
    const known = upcoming.find((u) => u.id === e.id);
    if (known) known.done = e.done;
    if (e.done) {
      pings.closeFor("event", e.id);
      pingsChanged();
    }
    return e;
  },
  "calendar:deleteEvent": (id: string) => calendar.deleteEvent(String(id)),
  "calendar:open": (url: string) => {
    if (/^https:\/\/(www\.|calendar\.)?google\.com\//.test(String(url))) void shell.openExternal(url);
  },
  "update:check": async () => (lastUpdate = await checkForUpdate(app.getVersion(), updateSource())),
  "update:install": async () => {
    if (!lastUpdate?.available) throw new Error("Check for updates first.");
    const installer = await downloadUpdate(lastUpdate, join(app.getPath("temp"), "life-hub-update"), updateSource(), (f) => mainWindow?.webContents.send("update:progress", Math.round(f * 100)));
    if (process.env.LIFEHUB_UPDATE_API) return { installer, started: false }; // automated test: stop before running anything
    if (process.platform !== "win32") throw new Error("Updates can only be installed on Windows.");
    // The installer closes Life Hub, replaces it and starts the new version. Your data is not touched.
    spawn(installer, [], { detached: true, stdio: "ignore" }).unref();
    setTimeout(() => app.quit(), 1500);
    return { installer, started: true };
  },
  "backdrop:set": async (on: boolean) => {
    await setBackdrop(!!on);
    return getSettings();
  },
  "backdrop:front": () => comeForward(),
  "backdrop:stay": () => stayBehind(),
  "backdrop:confirm": () => {
    confirmBackdrop();
    return getSettings();
  },
  "backdrop:restore": async () => {
    await setBackdrop(false);
    taskbarHidden = false;
    await windowsDo("show");
    kvSet(db, "taskbarHidden", "0");
    return getSettings();
  },
  "window:minimize": () => mainWindow?.minimize(),
  "window:toggleFullscreen": () => toggleFill(),
  // With a tray icon the app keeps running so the shortcuts still work; "Quit" lives in the tray menu.
  "window:close": () => (tray ? mainWindow?.hide() : app.quit()),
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

const icons = new Map<string, string | null>();
async function iconFor(path: string | null, big = false): Promise<string | null> {
  if (!path) return null;
  const key = (big ? "big:" : "") + path;
  if (!icons.has(key)) {
    try {
      icons.set(key, (await app.getFileIcon(path, { size: big ? "normal" : "small" })).toDataURL());
    } catch {
      icons.set(key, null);
    }
  }
  return icons.get(key) ?? null;
}
const windowLister = new WindowLister();
let lastApps: OpenApp[] = []; // what the strip is showing; menus act only on these
async function activateWindow(hwnd: number, pid: number): Promise<void> {
  if (process.env.LIFEHUB_FAKE_APPS) {
    if (pid === 4242) throw new Error("That program's window is no longer open.");
    activatedInTest.push(hwnd || pid);
    return;
  }
  if (process.platform !== "win32") throw new Error("Switching programs works on Windows only.");
  if (!hwnd) return activateApp(pid);
  let answer = "denied";
  try {
    if (windowLister.usable) answer = await windowLister.activate(hwnd);
  } catch {}
  if (answer === "gone") throw new Error("That window is no longer open.");
  if (answer !== "ok") {
    // Windows only lets a freshly started program take the foreground, so try once more that way.
    try {
      await powershell(activateWindowScript(hwnd));
    } catch {
      throw new Error("That window is no longer open.");
    }
  }
}
const windowOpsInTest: string[] = [];
(globalThis as any).lifehubWindowOps = windowOpsInTest;
async function windowDo(action: WindowAction, hwnd: number): Promise<void> {
  if (process.env.LIFEHUB_FAKE_APPS) return void windowOpsInTest.push(`${action} ${hwnd}`);
  if (process.platform !== "win32" || !hwnd) return;
  await windowLister.windowDo(action, hwnd);
}
/**
 * The strip's menus, as native Windows menus. Native menus are drawn above every window, so they
 * stay reachable while Life Hub itself sits behind another program (backdrop mode).
 * `pick`: just the list of a program's windows (left-click on an icon that has several).
 * Otherwise the right-click menu: switch, new window, minimize/maximize, close.
 */
async function stripMenu(req: { windows: { hwnd: number; pid: number }[]; x: number; y: number; pick?: boolean }): Promise<void> {
  const wanted = (Array.isArray(req?.windows) ? req.windows : []).map((w) => `${Number(w?.hwnd) || 0}:${Number(w?.pid) || 0}`);
  const wins = lastApps.filter((a) => wanted.includes(`${a.hwnd}:${a.pid}`));
  if (!wins.length || !mainWindow) return;
  const problem = (e: unknown) => mainWindow?.webContents.send("strip:problem", (e as Error).message);
  const go = (fn: () => Promise<void>) => () => void fn().catch(problem).finally(() => setTimeout(() => mainWindow?.webContents.send("strip:refresh"), 500));
  const short = (t: string) => (t.length > 60 ? t.slice(0, 57) + "…" : t);
  const stateOf = async (hwnd: number) => (process.env.LIFEHUB_FAKE_APPS || !hwnd ? "normal" : await windowLister.windowState(hwnd).catch(() => "normal"));
  const actions = async (w: OpenApp): Promise<Electron.MenuItemConstructorOptions[]> => {
    const state = await stateOf(w.hwnd);
    return [
      { label: "Switch to", click: go(() => activateWindow(w.hwnd, w.pid)) },
      ...(w.hwnd
        ? ([
            state === "minimized" ? { label: "Restore", click: go(() => windowDo("restore", w.hwnd)) } : { label: "Minimize", click: go(() => windowDo("minimize", w.hwnd)) },
            state === "maximized" ? { label: "Restore size", click: go(() => windowDo("restore", w.hwnd)) } : { label: "Maximize", click: go(() => windowDo("maximize", w.hwnd)) },
            { type: "separator" },
            { label: "Close window", click: go(() => windowDo("close", w.hwnd)) },
          ] as Electron.MenuItemConstructorOptions[])
        : []),
    ];
  };
  let template: Electron.MenuItemConstructorOptions[];
  if (req.pick) template = wins.map((w) => ({ label: short(w.title), click: go(() => activateWindow(w.hwnd, w.pid)) }));
  else {
    const first = wins[0];
    template = [{ label: short(wins.length === 1 ? first.title : `${first.name} (${wins.length} windows)`), enabled: false }, { type: "separator" }];
    if (wins.length === 1) template.push(...(await actions(first)));
    else {
      for (const w of wins) template.push({ label: short(w.title), submenu: await actions(w) });
    }
    if (first.path) {
      const path = first.path;
      template.push({ type: "separator" }, { label: `Open a new ${first.name} window`, click: go(async () => {
        if (process.env.LIFEHUB_FAKE_APPS) return void windowOpsInTest.push(`new ${path}`);
        const failed = await shell.openPath(path);
        if (failed) throw new Error(`${first.name} could not be started: ${failed}`);
      }) });
    }
    if (wins.length > 1 && wins.every((w) => w.hwnd)) template.push({ label: `Close all ${wins.length} windows`, click: go(async () => { for (const w of wins) await windowDo("close", w.hwnd); }) });
  }
  if (process.env.LIFEHUB_FAKE_APPS) {
    // The automated test cannot click a native menu: it reads the menu and "clicks" by label.
    const flat = (items: Electron.MenuItemConstructorOptions[], prefix = ""): [string, Electron.MenuItemConstructorOptions][] => items.flatMap((i) => (i.submenu ? flat(i.submenu as Electron.MenuItemConstructorOptions[], prefix + i.label + " > ") : i.label ? [[prefix + i.label, i] as [string, Electron.MenuItemConstructorOptions]] : []));
    const items = flat(template);
    (globalThis as any).lifehubMenu = { labels: items.map(([l, i]) => (i.enabled === false ? `(${l})` : l)), click: (label: string) => (items.find(([l]) => l === label)?.[1].click as any)?.() };
    return;
  }
  stayBehind(); // opening the menu must not pull Life Hub in front of the program being used
  Menu.buildFromTemplate(template).popup({ window: mainWindow, x: Math.round(Number(req.x) || 0), y: Math.round(Number(req.y) || 0) });
}

// ---- the Apps tab: installed programs ---------------------------------------------
const shelf = new ProgramShelf(db);
const launchedInTest: string[] = [];
(globalThis as any).lifehubLaunched = launchedInTest;
let programCache: { at: number; list: Program[] } | null = null;
async function installedPrograms(fresh = false): Promise<Program[]> {
  const fake = process.env.LIFEHUB_FAKE_PROGRAMS; // the automated test's stand-in for Windows
  if (fake) return tidyPrograms(JSON.parse(fake));
  if (process.platform !== "win32") return [];
  if (!fresh && programCache && Date.now() - programCache.at < 5 * 60_000) return programCache.list;
  const menus = [join(process.env.ProgramData ?? "C:\\ProgramData", "Microsoft", "Windows", "Start Menu", "Programs"), join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs")];
  const store = await powershell(START_APPS_SCRIPT).then(parseStartApps, () => []); // Store apps have no shortcut file
  programCache = { at: Date.now(), list: tidyPrograms([...scanStartMenu(menus), ...store]) };
  return programCache.list;
}
async function programsState(fresh = false) {
  const list = await installedPrograms(fresh);
  const known = new Set(list.map((p) => p.id));
  return {
    programs: await Promise.all(list.map(async (p) => ({ id: p.id, name: p.name, icon: await iconFor(p.path, true) }))),
    pinned: shelf.pinned().filter((id) => known.has(id)),
    recent: shelf.recent().filter((id) => known.has(id)),
  };
}
/** What the automated test "switched to". */
const activatedInTest: number[] = [];
(globalThis as any).lifehubActivated = activatedInTest;

let lastUpdate: UpdateInfo | null = null;
function updateSource(): UpdateSource {
  const test = process.env.LIFEHUB_UPDATE_API; // the automated test points this at a stand-in server
  return test ? { ...GITHUB_SOURCE, api: test, downloadHosts: [new URL(test).host] } : GITHUB_SOURCE;
}

let mainWindow: BrowserWindow | null = null;
let captureWindow: BrowserWindow | null = null;
let tray: Tray | null = null;

function showMain() {
  if (!mainWindow) return;
  comeForward();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ---- backdrop mode ---------------------------------------------------------------
// Life Hub as the main screen's backdrop: Windows' own taskbar is hidden there and Life Hub stays
// behind other windows even when clicked (see core/zorder.ts for how). Safety nets, because this
// reaches into Windows: it is off unless switched on; switching it on is a trial that reverts by
// itself unless confirmed; Ctrl+Alt+Shift+B switches it off from anywhere; everything is undone
// when Life Hub is hidden, minimized or quit; and the taskbar helper puts the taskbar back by
// itself if Life Hub dies.
const backdropLog: string[] = []; // what the automated test "did to Windows"
(globalThis as any).lifehubBackdrop = backdropLog;
const BACKDROP_OFF_KEYS = "Control+Alt+Shift+B";
const BACKDROP_TRIAL_MS = Number(process.env.LIFEHUB_BACKDROP_TRIAL_MS) || 20_000;
let held = false; // another program is in front and Life Hub is staying behind it
let frontTimer: ReturnType<typeof setTimeout> | null = null;
/** Lets Life Hub come to the front again. */
function comeForward() {
  if (frontTimer) clearTimeout(frontTimer);
  frontTimer = null;
  if (!held) return;
  held = false;
  try {
    pin?.lift();
  } catch {}
}
/** A click landed on a program in the strip: Life Hub stays where it is. */
let stayUntil = 0;
function stayBehind() {
  if (frontTimer) clearTimeout(frontTimer);
  frontTimer = null;
  stayUntil = Date.now() + 500; // in case Windows reports the focus change just after the click
}
let backdropOn = false;
let backdropTrialEnds: number | null = null;
let backdropTrialTimer: ReturnType<typeof setTimeout> | null = null;
let taskbarHidden = false;
let pin: BackPin | null = null;
let raised = false; // brought to the front on purpose (the show/hide shortcut); stays there until you leave it
let backdropProblem: string | null = null;

/** How much of the main screen's bottom edge Windows keeps free for its taskbar. */
function backdropGap(): number {
  try {
    const d = screen.getPrimaryDisplay();
    const gap = d.bounds.y + d.bounds.height - (d.workArea.y + d.workArea.height);
    return gap > 0 && gap <= 160 ? gap : 0;
  } catch {
    return 0;
  }
}
async function windowsDo(what: "hide" | "show" | "keep"): Promise<void> {
  if (process.env.LIFEHUB_FAKE_APPS) return void backdropLog.push(what);
  if (process.platform !== "win32") return;
  if (what === "hide") {
    if ((await windowLister.taskbar(false)) !== "hidden") throw new Error("Windows did not let Life Hub hide its taskbar.");
  } else if (what === "show") {
    try {
      await windowLister.taskbar(true);
    } catch {
      await powershell(SHOW_TASKBAR_SCRIPT); // the helper is not answering; do it the slow way
    }
  } else await windowLister.keepTaskbarHidden();
}
function makePin(win: BrowserWindow): BackPin {
  if (process.env.LIFEHUB_FAKE_APPS) {
    backdropLog.push("pin");
    return { hold: () => void backdropLog.push("hold"), lift: () => void backdropLog.push("lift"), sink: () => void backdropLog.push("sink"), release: () => void backdropLog.push("release"), refusals: () => 0 };
  }
  if (process.platform !== "win32") throw new Error("Backdrop mode works on Windows only.");
  return pinToBack(win);
}
const backdropChanged = () => mainWindow?.webContents.send("backdrop:changed", getSettings());
/** Makes Windows match the setting and what the Life Hub window is doing right now. */
async function syncBackdrop(): Promise<void> {
  const win = mainWindow;
  const want = backdropOn && !!win && !win.isDestroyed() && win.isVisible() && !win.isMinimized();
  try {
    // While another program is in front, Life Hub is held where it is, so that clicking a program in
    // its strip does not bring all of Life Hub forward. Any other click, or switching to Life Hub
    // some other way, lets it come to the front. If this PC cannot do the holding, the mode still
    // works; Life Hub then simply comes forward on every click.
    if (want && !pin) {
      try {
        pin = makePin(win!);
      } catch {
        pin = null;
      }
    }
    if (!want) held = false;
    if (!want && pin) {
      pin.release();
      pin = null;
      raised = false;
    }
    if (want !== taskbarHidden) {
      if (want) kvSet(db, "taskbarHidden", "1"); // noted first, so a crash right now is still repaired at the next start
      await windowsDo(want ? "hide" : "show");
      taskbarHidden = want;
      if (!want) kvSet(db, "taskbarHidden", "0");
    }
    backdropProblem = null;
  } catch (e) {
    const problem = (e as Error).message;
    if (want) await setBackdrop(false, `Backdrop mode could not be turned on: ${problem}`);
    else backdropProblem = problem;
  }
}
/** Switches the mode. Switching on starts a trial that ends by itself unless it is confirmed. */
async function setBackdrop(on: boolean, problem: string | null = null): Promise<void> {
  if (backdropTrialTimer) clearTimeout(backdropTrialTimer);
  backdropTrialTimer = null;
  backdropTrialEnds = null;
  backdropOn = on;
  if (!on) kvSet(db, "backdrop", "0");
  try {
    if (on) globalShortcut.register(BACKDROP_OFF_KEYS, () => void setBackdrop(false));
    else globalShortcut.unregister(BACKDROP_OFF_KEYS);
  } catch {}
  if (on) {
    backdropTrialEnds = Date.now() + BACKDROP_TRIAL_MS;
    backdropTrialTimer = setTimeout(() => void setBackdrop(false, "Backdrop mode was not confirmed, so it switched itself off."), BACKDROP_TRIAL_MS);
  } else {
    try {
      pin?.release();
    } catch {}
    pin = null;
    raised = false;
  }
  await syncBackdrop();
  if (!on) {
    backdropProblem = problem;
    if (mainWindow && !mainWindow.isDestroyed() && mainWindow.isVisible() && !mainWindow.isMinimized()) mainWindow.moveTop();
  }
  backdropChanged();
}
function confirmBackdrop() {
  if (!backdropOn) return;
  if (backdropTrialTimer) clearTimeout(backdropTrialTimer);
  backdropTrialTimer = null;
  backdropTrialEnds = null;
  kvSet(db, "backdrop", "1");
  backdropChanged();
}
function watchBackdrop(win: BrowserWindow) {
  win.on("blur", () => {
    if (frontTimer) clearTimeout(frontTimer);
    frontTimer = null;
    if (!pin || !taskbarHidden) return;
    pin.hold();
    held = true;
  });
  win.on("focus", () => {
    // Focused again while held. If this was a click on a program in the strip, the window says so
    // within a moment and Life Hub stays put; anything else (Alt+Tab, a click elsewhere) brings it forward.
    if (held && !frontTimer && Date.now() > stayUntil) frontTimer = setTimeout(comeForward, 200);
  });
  for (const event of ["show", "hide", "minimize", "restore"] as const) win.on(event as any, () => void syncBackdrop());
  setInterval(() => {
    if (taskbarHidden) void windowsDo("keep").catch(() => {});
  }, 2000);
}

/** Run by the build on real Windows: proves a pinned window stays behind another when asked to come forward. */
async function backdropSelfTest(resultFile: string) {
  const out: Record<string, unknown> = {};
  try {
    const koffi = loadKoffi();
    const make = (x: number) => new BrowserWindow({ x, y: 80, width: 420, height: 320, show: true });
    const a = make(80), b = make(240);
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const behind = () => isBehind(koffi, a.getNativeWindowHandle(), b.getNativeWindowHandle());
    await wait(800);
    b.moveTop();
    const testPin = pinToBack(a, koffi);
    testPin.hold(); // "stay where you are": a is behind b right now
    await wait(300);
    a.moveTop();
    a.focus();
    a.show();
    await wait(600);
    out.heldBehind = behind();
    out.refusals = testPin.refusals();
    // A native menu opened from the held window must not pull that window forward.
    const testMenu = Menu.buildFromTemplate([{ label: "Switch to" }, { label: "Close window" }]);
    testMenu.popup({ window: a, x: 20, y: 20 });
    await wait(700);
    out.behindWithMenuOpen = behind();
    testMenu.closePopup(a);
    await wait(300);
    testPin.lift();
    await wait(300);
    out.liftedInFront = !behind();
    testPin.sink();
    await wait(300);
    out.sunkBehind = behind();
    testPin.release();
    a.moveTop();
    await wait(600);
    out.freeAfterRelease = !behind();
    // Start with Windows: register, and check what Windows' own registry then says.
    const run = () => {
      try {
        return execFileSync("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run", "/v", LOGIN_NAME], { encoding: "utf8" });
      } catch {
        return "";
      }
    };
    kvSet(db, "startWithWindows", "1");
    applyLoginItem();
    out.startupStatus = loginStatus();
    out.startupRegistry = run().trim();
    kvSet(db, "startWithWindows", "0");
    applyLoginItem();
    out.startupRemoved = run().trim() === "" && loginStatus() === "off";
    const startupOk = out.startupStatus === "on" && String(out.startupRegistry).includes(process.execPath) && String(out.startupRegistry).includes(LOGIN_ARG) && out.startupRemoved === true;
    out.ok = startupOk && out.heldBehind === true && out.behindWithMenuOpen === true && out.liftedInFront === true && out.sunkBehind === true && out.freeAfterRelease === true;
  } catch (e) {
    out.ok = false;
    out.error = String((e as Error).stack ?? e);
  }
  writeFileSync(resultFile, JSON.stringify(out, null, 2));
  app.exit(0);
}

/** The overlay flip: in front and focused → tuck away; anything else → bring to front. */
function toggleMain() {
  if (!mainWindow) return;
  if (held) {
    comeForward();
    showMain();
    return;
  }
  if (mainWindow.isVisible() && !mainWindow.isMinimized() && mainWindow.isFocused()) mainWindow.minimize();
  else showMain();
}

function showCapture() {
  if (!captureWindow) {
    captureWindow = new BrowserWindow({
      width: 620,
      height: 300,
      show: false,
      frame: false,
      resizable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      backgroundColor: "#0e1426",
      title: "Quick capture",
      webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false },
    });
    captureWindow.loadFile(join(__dirname, "..", "dist", "index.html"), { hash: "capture" });
    captureWindow.webContents.on("will-navigate", (e) => e.preventDefault());
    captureWindow.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    captureWindow.on("blur", () => {
      if (!process.env.LIFEHUB_WINDOWED) captureWindow?.hide();
    });
    captureWindow.on("closed", () => (captureWindow = null));
  }
  // Appear on whichever screen the mouse is on, in the upper third.
  const area = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const [w] = captureWindow.getSize();
  captureWindow.setPosition(Math.round(area.x + (area.width - w) / 2), Math.round(area.y + area.height * 0.22));
  captureWindow.show();
  captureWindow.focus();
  captureWindow.webContents.send("capture:shown");
}

function registerHotkeys() {
  globalShortcut.unregisterAll();
  if (backdropOn) try { globalShortcut.register(BACKDROP_OFF_KEYS, () => void setBackdrop(false)); } catch {}
  const s = getSettings();
  const problems: string[] = [];
  const claim = (keys: string, what: string, fn: () => void) => {
    if (!keys) return;
    let ok = false;
    try {
      ok = globalShortcut.register(keys.replace(/\s+/g, ""), fn);
    } catch {
      ok = false;
    }
    if (!ok) problems.push(`“${keys}” (${what}) could not be set. Another program may be using it, or it may be misspelled.`);
  };
  if (s.toggleHotkey && s.toggleHotkey.toLowerCase() === s.captureHotkey.toLowerCase()) problems.push("Both shortcuts are the same; only show/hide was set.");
  claim(s.toggleHotkey, "show or hide Life Hub", toggleMain);
  if (s.captureHotkey.toLowerCase() !== s.toggleHotkey.toLowerCase()) claim(s.captureHotkey, "quick capture", showCapture);
  hotkeyProblem = problems.length ? problems.join(" ") : null;
}

const LOGIN_ARG = "--at-login";
const LOGIN_NAME = "Life Hub";
/** Asks Windows to start Life Hub when you sign in (or to stop doing so). */
function applyLoginItem() {
  // Only the installed app registers itself; a development run must not.
  if (!app.isPackaged) return;
  try {
    // Earlier versions registered under a different name; that entry goes, so there is only ever one.
    app.setLoginItemSettings({ openAtLogin: false });
    app.setLoginItemSettings({ openAtLogin: kvGet(db, "startWithWindows") === "1", name: LOGIN_NAME, path: process.execPath, args: [LOGIN_ARG], enabled: true });
  } catch (e) {
    console.error("login item", e);
  }
}
/** What Windows itself says about starting Life Hub at sign-in. */
function loginStatus(): "on" | "off" | "blocked" | "failed" | "unavailable" {
  if (!app.isPackaged || process.platform !== "win32") return "unavailable";
  const want = kvGet(db, "startWithWindows") === "1";
  try {
    const item = app.getLoginItemSettings({ path: process.execPath, args: [LOGIN_ARG] }).launchItems?.find((i) => i.name === LOGIN_NAME);
    if (!item) return want ? "failed" : "off";
    return !want ? "off" : item.enabled ? "on" : "blocked";
  } catch {
    return want ? "failed" : "off";
  }
}

function createTray() {
  try {
    tray = new Tray(trayIcon());
    tray.setToolTip("Life Hub");
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: "Open Life Hub", click: showMain },
      { label: "Quick capture", click: showCapture },
      { type: "separator" },
      { label: "Quit Life Hub", click: () => app.quit() },
    ]));
    tray.on("click", showMain);
  } catch {
    tray = null; // no tray on this system: closing the window quits instead
  }
}

// Hooks for the automated test, which cannot press system-wide keys.
app.on("lifehub:toggle" as any, toggleMain);
app.on("lifehub:capture" as any, showCapture);

// ---- filling the screen -----------------------------------------------------------
// Windows gives a true full-screen window special treatment each time it takes focus, which
// showed up as a flicker. By default Life Hub is instead a borderless window one pixel taller
// than the screen: it covers everything, the taskbar included, without that treatment.
// "Classic full screen" in Settings goes back to the old way.
const classicFullscreen = () => kvGet(db, "classicFullscreen") === "1";
let covering = false;
function cover(win: BrowserWindow, on: boolean) {
  covering = on;
  if (on) {
    const b = screen.getDisplayMatching(win.getBounds()).bounds;
    win.setResizable(false);
    win.setMovable(false);
    win.setBounds({ x: b.x, y: b.y, width: b.width, height: b.height + 1 });
  } else {
    const a = screen.getDisplayMatching(win.getBounds()).workArea;
    const width = Math.min(1440, a.width - 80), height = Math.min(900, a.height - 80);
    win.setResizable(true);
    win.setMovable(true);
    win.setBounds({ x: Math.round(a.x + (a.width - width) / 2), y: Math.round(a.y + (a.height - height) / 2), width, height });
  }
}
/** F11 and the title bar's square button: fill the screen, or become a normal window. */
function toggleFill() {
  const win = mainWindow;
  if (!win) return;
  if (win.isFullScreen()) win.setFullScreen(false);
  else if (covering) cover(win, false);
  else if (classicFullscreen()) win.setFullScreen(true);
  else cover(win, true);
}
/** Applies a change of the "classic full screen" setting to the open window. */
function applyFillSetting() {
  const win = mainWindow;
  if (!win || process.env.LIFEHUB_WINDOWED) return;
  if (classicFullscreen() && covering) {
    cover(win, false);
    win.setFullScreen(true);
  } else if (!classicFullscreen() && win.isFullScreen()) {
    win.once("leave-full-screen", () => cover(win, true));
    win.setFullScreen(false);
  }
}

function createWindow() {
  const win = (mainWindow = new BrowserWindow({
    fullscreen: classicFullscreen() && !process.env.LIFEHUB_WINDOWED,
    frame: false, // Life Hub draws its own title bar, which is also what you drag when it is a normal window
    width: 1440,
    height: 900,
    backgroundColor: "#0a0f1e",
    title: "Life Hub",
    webPreferences: { preload: join(__dirname, "preload.cjs"), contextIsolation: true, nodeIntegration: false },
  }));
  win.on("closed", () => (mainWindow = null));
  watchBackdrop(win);
  if (!classicFullscreen() && !process.env.LIFEHUB_WINDOWED) cover(win, true);
  win.once("ready-to-show", () => void syncBackdrop());
  win.webContents.once("did-finish-load", () => void syncBackdrop());
  win.loadFile(join(__dirname, "..", "dist", "index.html"));
  win.webContents.setWindowOpenHandler(({ url }) => {
    // Links in reports and notes open in the reader, like news stories do.
    if (/^https?:/.test(url)) {
      try {
        openReader(url);
      } catch {
        void shell.openExternal(url);
      }
    }
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (e) => e.preventDefault());
  win.webContents.on("before-input-event", (_e, input) => {
    if (input.type !== "keyDown") return;
    if (input.key === "F11") toggleFill();
    if (input.key === "F12") win.webContents.toggleDevTools();
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showMain);
  app.on("will-quit", () => globalShortcut.unregisterAll());
  let taskbarRestored = false;
  app.on("before-quit", (e) => {
    if ((taskbarHidden || kvGet(db, "taskbarHidden") === "1") && !taskbarRestored) {
      // Put Windows' taskbar back before going; quitting waits for it (a few seconds at most).
      e.preventDefault();
      taskbarRestored = true;
      void Promise.race([windowsDo("show").then(() => kvSet(db, "taskbarHidden", "0")), new Promise((r) => setTimeout(r, 4000))]).catch(() => {}).finally(() => app.quit());
      return;
    }
    if (focusRun && !focusRun.ending) focus.endSession(focusRun.session.id, false);
    windowLister.stop();
  });
  app.whenReady().then(() => {
    Menu.setApplicationMenu(null);
    // The app's own pages may use the microphone (for dictation) and nothing else.
    session.defaultSession.setPermissionRequestHandler((wc, permission, done) => done(permission === "media" && wc.getURL().startsWith("file:")));
    session.defaultSession.setPermissionCheckHandler((wc, permission) => permission === "media" && !!wc?.getURL().startsWith("file:"));
    if (process.env.LIFEHUB_SELFTEST) return void backdropSelfTest(process.env.LIFEHUB_SELFTEST);
    // Installers from earlier updates have done their job; do not let them pile up.
    try {
      rmSync(join(app.getPath("temp"), "life-hub-update"), { recursive: true, force: true });
    } catch {}
    // If Life Hub was killed last time while the taskbar was hidden, put it back first.
    if (kvGet(db, "taskbarHidden") === "1") void windowsDo("show").then(() => { if (!taskbarHidden) kvSet(db, "taskbarHidden", "0"); }).catch(() => {});
    createWindow();
    // Backdrop mode comes back only if it was confirmed as working in an earlier session.
    if (kvGet(db, "backdrop") === "1") mainWindow!.webContents.once("did-finish-load", () => void setBackdrop(true).then(confirmBackdrop));
    createTray();
    registerHotkeys();
    applyLoginItem();
    if (process.argv.includes(LOGIN_ARG)) kvSet(db, "lastLoginStart", new Date().toISOString());
    pings.prune();
    void memory.backfillEmbeddings();
    setTimeout(() => void tidyIfDue(), 60_000);
    setTimeout(backupIfDue, 30_000);
    void refreshUpcoming();
    setInterval(() => void refreshUpcoming(), 5 * 60_000);
    const tick = Number(process.env.LIFEHUB_PING_TICK_MS) || 20_000;
    setTimeout(showReminders, Math.min(5_000, tick));
    setInterval(showReminders, tick);
    setTimeout(() => void weeklyReviewIfDue(), 90_000);
    setInterval(() => void weeklyReviewIfDue(), 10 * 60_000);
    setInterval(() => {
      void tidyIfDue();
      backupIfDue();
    }, 3600_000);
  });
  app.on("window-all-closed", () => app.quit());
}
