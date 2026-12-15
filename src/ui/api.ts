import type { FileEntry, Listing, Preview } from "../core/files.ts";
import type { FilePlan } from "../core/fileops.ts";
import type { UpdateInfo } from "../core/update.ts";
export type { UpdateInfo };
import type { OpenApp } from "../core/apps.ts";
export type OpenAppInfo = OpenApp & { icon: string | null };
import type { Task, TaskInput } from "../core/tasks.ts";
import type { CalEvent } from "../core/google.ts";
export type { CalEvent, Task, TaskInput };
import type { Ping, Snooze } from "../core/pings.ts";
import type { GoalInput, GoalView } from "../core/goals.ts";
export type { GoalInput, GoalView, Ping, Snooze };
export interface CalStatus { connected: boolean; mode: "service" | "signin" | null; serviceEmail: string; calendarId: string; clientId: string; hasSecret: boolean }
import type { FocusProject, FocusSession } from "../core/focus.ts";
export type { FocusProject, FocusSession };
export interface FocusState { running: { project: string; endsAt: number; minutes: number; opened: string | null } | null; projects: FocusProject[]; recent: FocusSession[]; weekMinutes: number }
import type { AdvisorSchedule, Proposal, StaffId, StaffMember, StaffReport, StaffRequest } from "../core/staff.ts";
export type { AdvisorSchedule, Proposal, StaffId, StaffMember, StaffReport, StaffRequest };
export interface StaffState { members: StaffMember[]; reports: Omit<StaffReport, "content">[]; working: StaffId[]; unread: number; schedule: AdvisorSchedule; nextReview: string | null }
import type { LayoutItem, WidgetInfo } from "../core/home.ts";
import type { Place as WeatherPlace, Weather } from "../core/weather.ts";
import type { Feed, NewsItem, NewsResult } from "../core/news.ts";
import type { WritingProgress } from "../core/writing.ts";
export type { Feed, LayoutItem, NewsItem, NewsResult, Weather, WeatherPlace, WidgetInfo, WritingProgress };
export interface ReaderState { url: string; host: string; title: string; loading: boolean; canGoBack: boolean; canGoForward: boolean; blocked: number; adblock: "on" | "off" | "loading" | "failed" }
export interface ProgramInfo { id: string; name: string; icon: string | null }
export interface ProgramsState { programs: ProgramInfo[]; pinned: string[]; recent: string[] }
export interface HomeState { layout: LayoutItem[]; widgets: WidgetInfo[] }
import type { Place } from "../core/types.ts";
import type { Action, BackupStatus, Briefing, ChatMessage, Entry, Item, LinkedItem, SearchHit, Settings, Suggestion, UiContext } from "../core/types.ts";

declare global {
  interface Window {
    lifehub: {
      invoke(channel: string, ...args: unknown[]): Promise<{ ok: true; value: any } | { ok: false; error: string }>;
      on(event: "data:changed" | "capture:shown" | "update:progress" | "reminder" | "focus:changed" | "focus:done" | "staff:changed" | "staff:open" | "reader:state" | "backdrop:changed" | "strip:refresh" | "strip:problem" | "pings:changed", listener: (...args: any[]) => void): () => void;
    };
  }
}

async function call<T>(channel: string, ...args: unknown[]): Promise<T> {
  const res = await window.lifehub.invoke(channel, ...args);
  if (!res.ok) throw new Error(res.error);
  return res.value as T;
}

export const api = {
  send: (text: string, ui: UiContext) => call<{ user: ChatMessage; assistant: ChatMessage }>("chat:send", text, ui),
  captureSend: (text: string) => call<{ user: ChatMessage; assistant: ChatMessage }>("capture:send", text),
  captureHide: () => call<void>("capture:hide"),
  captureOpenHub: () => call<void>("capture:openHub"),
  newChat: () => call<void>("chat:new"),
  history: () => call<ChatMessage[]>("chat:history"),
  list: (category: string | null) => call<Item[]>("memory:list", { category, limit: 300 }),
  search: (query: string, category: string | null) => call<{ hits: SearchHit[]; semanticError: string | null }>("memory:search", query, { category, limit: 30 }),
  categories: () => call<{ category: string; count: number }[]>("memory:categories"),
  get: (id: number) => call<{ item: Item; original: Entry | null; links: LinkedItem[] } | null>("memory:get", id),
  linked: (id: number) => call<Item[]>("memory:linked", id),
  removeLink: (a: number, b: number) => call<boolean>("links:remove", a, b),
  createProject: (name: string) => call<Item>("projects:create", name),
  undo: (changeId: number) => call<void>("change:undo", changeId),
  tidyList: () => call<{ suggestions: Suggestion[]; lastRun: string | null }>("tidy:list"),
  tidyRun: () => call<number>("tidy:run"),
  tidyAccept: (id: number) => call<void>("tidy:accept", id),
  tidyDismiss: (id: number) => call<void>("tidy:dismiss", id),
  places: () => call<Place[]>("files:places"),
  listFolder: (dir: string) => call<Listing & { crumbs: { name: string; path: string }[]; pinned: boolean }>("files:list", dir),
  searchFiles: (dir: string, query: string) => call<{ results: FileEntry[]; complete: boolean }>("files:search", dir, query),
  previewFile: (path: string) => call<Preview>("files:preview", path),
  openFile: (path: string) => call<void>("files:open", path),
  revealFile: (path: string) => call<void>("files:reveal", path),
  pinFolder: (path: string, on: boolean) => call<Place[]>("files:pin", path, on),
  plan: (id: number) => call<FilePlan | null>("plan:get", id),
  planApprove: (id: number) => call<FilePlan>("plan:approve", id),
  planCancel: (id: number) => call<FilePlan>("plan:cancel", id),
  planUndo: (id: number) => call<FilePlan>("plan:undo", id),
  backupStatus: () => call<BackupStatus>("backup:status"),
  backupNow: () => call<BackupStatus>("backup:now"),
  backupExport: () => call<{ folder: string; count: number }>("backup:export"),
  backupOpen: () => call<string>("backup:open"),
  backupChoose: () => call<BackupStatus>("backup:choose"),
  briefing: () => call<Briefing>("briefing:get"),
  briefingNote: () => call<string>("briefing:note"),
  update: (id: number, patch: Partial<Pick<Item, "category" | "title" | "content" | "tags">>) => call<Item>("memory:update", id, patch),
  archive: (id: number) => call<Item>("memory:archive", id, true),
  transcribe: (audio: Uint8Array, mimeType: string) => call<string>("dictation:transcribe", audio, mimeType),
  appsList: () => call<OpenAppInfo[]>("apps:list"),
  appsActivate: (target: { hwnd: number; pid: number }) => call<void>("apps:activate", target),
  focus: () => call<FocusState>("focus:state"),
  focusSave: (p: { id?: number; name?: string; appPath?: string | null; minutes?: number }) => call<FocusState>("focus:saveProject", p),
  focusRemove: (id: number) => call<FocusState>("focus:removeProject", id),
  focusChooseApp: () => call<string | null>("focus:chooseApp"),
  focusStart: (projectId: number, minutes: number) => call<FocusState>("focus:start", { projectId, minutes }),
  focusStop: () => call<FocusState>("focus:stop"),
  home: () => call<HomeState>("home:get"),
  homeSave: (layout: LayoutItem[]) => call<HomeState>("home:save", layout),
  homeReset: () => call<HomeState>("home:reset"),
  weather: (force = false) => call<{ place: WeatherPlace | null; units: "F" | "C"; weather: Weather | null }>("weather:get", force),
  weatherSearch: (name: string) => call<WeatherPlace[]>("weather:search", name),
  weatherSetPlace: (place: WeatherPlace | null) => call<void>("weather:setPlace", place),
  weatherSetUnits: (units: "F" | "C") => call<void>("weather:setUnits", units),
  news: (force = false) => call<NewsResult>("news:get", force),
  newsSuggested: () => call<Feed[]>("news:suggested"),
  newsAddFeed: (url: string, name?: string, topic?: string) => call<Feed[]>("news:addFeed", url, name, topic),
  newsAddTopic: (subject: string) => call<Feed[]>("news:addTopic", subject),
  readerOpen: (url: string) => call<void>("reader:open", url),
  readerBounds: (rect: { x: number; y: number; width: number; height: number }) => call<void>("reader:bounds", rect),
  backdropSet: (on: boolean) => call<Settings>("backdrop:set", on),
  backdropConfirm: () => call<Settings>("backdrop:confirm"),
  stripMenu: (req: { windows: { hwnd: number; pid: number }[]; x: number; y: number; pick?: boolean }) => call<void>("strip:menu", req),
  backdropFront: () => call<void>("backdrop:front"),
  backdropStay: () => call<void>("backdrop:stay"),
  backdropRestore: () => call<Settings>("backdrop:restore"),
  readerDo: (what: "back" | "forward" | "reload" | "external" | "close") => call<void>("reader:" + what),
  newsRemoveFeed: (url: string) => call<Feed[]>("news:removeFeed", url),
  newsOpen: (url: string) => call<void>("news:open", url),
  writing: () => call<WritingProgress[]>("writing:get"),
  writingAdd: () => call<WritingProgress[]>("writing:add"),
  writingRemove: (path: string) => call<WritingProgress[]>("writing:remove", path),
  latestReview: () => call<StaffReport | null>("staff:latestReview"),
  staff: () => call<StaffState>("staff:state"),
  staffRun: (id: StaffId, req: StaffRequest = {}) => call<number>("staff:run", id, req),
  staffReport: (id: number) => call<StaffReport | null>("staff:report", id),
  staffPlan: (input: { request?: string; sessionId?: number; reportId?: number; answer?: string }) => call<{ sessionId: number; questions: string[] | null; reportId: number | null }>("staff:plan", input),
  staffPlanOpen: () => call<{ sessionId: number; request: string; questions: string[] } | null>("staff:planOpen"),
  staffPlanClose: (sessionId: number) => call<void>("staff:planClose", sessionId),
  staffProposals: (reportId: number) => call<Proposal[]>("staff:proposals", reportId),
  staffAcceptProposals: (ids: number[]) => call<{ proposals: Proposal[]; problems: string[]; added: { summary: string; changeId: number | null }[] }>("staff:acceptProposals", ids),
  staffSaveReport: (id: number) => call<number>("staff:saveReport", id),
  programsList: (fresh = false) => call<ProgramsState>("programs:list", fresh),
  programsPin: (id: string, on: boolean) => call<ProgramsState>("programs:pin", id, on),
  programsOpen: (id: string) => call<ProgramsState>("programs:open", id),
  staffRemoveReport: (id: number) => call<StaffState>("staff:removeReport", id),
  staffSetSchedule: (patch: Partial<AdvisorSchedule>) => call<StaffState>("staff:setSchedule", patch),
  staffChooseFile: () => call<string | null>("staff:chooseFile"),
  pings: () => call<Ping[]>("pings:list"),
  pingDone: (id: number) => call<Ping[]>("pings:done", id),
  pingSnooze: (id: number, choice: Snooze) => call<Ping[]>("pings:snooze", id, choice),
  goals: (includeDone = false) => call<GoalView[]>("goals:list", includeDone),
  goalOptions: () => call<{ projects: string[]; pieces: string[] }>("goals:options"),
  goalAdd: (input: GoalInput) => call<unknown>("goals:add", input),
  goalUpdate: (id: number, patch: GoalInput) => call<unknown>("goals:update", id, patch),
  goalRemove: (id: number) => call<void>("goals:remove", id),
  goalLog: (id: number, amount = 1) => call<void>("goals:log", id, amount),
  goalStep: (req: { goalId?: number; title?: string; stepId?: number; done?: boolean; remove?: boolean }) => call<void>("goals:step", req),
  tasks: (includeDone = false) => call<Task[]>("tasks:list", includeDone),
  taskAdd: (input: TaskInput) => call<Task | null>("tasks:add", input),
  taskUpdate: (id: number, patch: TaskInput) => call<Task>("tasks:update", id, patch),
  taskRemove: (id: number) => call<void>("tasks:remove", id),
  calStatus: () => call<CalStatus>("calendar:status"),
  calSetClient: (c: { clientId: string; clientSecret?: string }) => call<CalStatus>("calendar:setClient", c),
  calConnect: () => call<CalStatus>("calendar:connect"),
  calChooseKey: () => call<CalStatus>("calendar:chooseKey"),
  calConnectService: (calendarId: string) => call<CalStatus>("calendar:connectService", calendarId),
  calDisconnect: () => call<CalStatus>("calendar:disconnect"),
  calEvents: (from: Date, to: Date) => call<CalEvent[]>("calendar:events", from.toISOString(), to.toISOString()),
  calSetDone: (id: string, done: boolean) => call<CalEvent>("calendar:setDone", id, done),
  calDeleteEvent: (id: string) => call<void>("calendar:deleteEvent", id),
  calOpen: (url: string) => call<void>("calendar:open", url),
  updateCheck: () => call<UpdateInfo>("update:check"),
  updateInstall: () => call<{ installer: string; started: boolean }>("update:install"),
  getSettings: () => call<Settings>("settings:get"),
  setSettings: (s: Partial<Settings> & { apiKey?: string }) => call<Settings>("settings:set", s),
  testConnection: () => call<string>("settings:test"),
  win: (action: "minimize" | "toggleFullscreen" | "close") => call<void>(`window:${action}`),
};

export type { FileEntry, FilePlan, Listing, Place, Preview };
export type { Action, BackupStatus, Briefing, ChatMessage, Entry, Item, LinkedItem, SearchHit, Settings, Suggestion, UiContext };
export const PROJECT = "project";
