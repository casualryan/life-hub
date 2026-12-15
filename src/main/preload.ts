import { contextBridge, ipcRenderer } from "electron";

const CHANNELS = [
  "chat:send", "chat:history", "chat:new", "capture:send", "capture:hide", "capture:openHub",
  "memory:list", "memory:search", "memory:categories", "memory:get", "memory:update", "memory:archive",
  "memory:linked", "links:remove", "projects:create", "change:undo",
  "tidy:list", "tidy:run", "tidy:accept", "tidy:dismiss", "briefing:get", "briefing:note",
  "files:places", "files:list", "files:search", "files:preview", "files:open", "files:reveal", "files:pin",
  "plan:get", "plan:approve", "plan:cancel", "plan:undo",
  "backup:status", "backup:now", "backup:export", "backup:open", "backup:choose",
  "dictation:transcribe", "apps:list", "apps:activate",
  "focus:state", "focus:saveProject", "focus:removeProject", "focus:chooseApp", "focus:start", "focus:stop",
  "home:get", "home:save", "home:reset", "weather:get", "weather:search", "weather:setPlace", "weather:setUnits",
  "news:get", "news:suggested", "news:addFeed", "news:removeFeed", "news:open", "news:addTopic", "reader:open", "reader:bounds", "reader:back", "reader:forward", "reader:reload", "reader:external", "reader:close", "writing:get", "writing:add", "writing:addPath", "writing:remove", "staff:latestReview",
  "staff:state", "staff:run", "staff:report", "staff:removeReport", "staff:saveReport", "staff:proposals", "pings:list", "pings:done", "pings:snooze", "goals:list", "goals:options", "goals:add", "goals:update", "goals:remove", "goals:log", "goals:step", "staff:plan", "staff:planOpen", "staff:planClose", "staff:acceptProposals", "programs:list", "programs:pin", "programs:open", "staff:setSchedule", "staff:chooseFile",
  "tasks:list", "tasks:add", "tasks:update", "tasks:remove",
  "calendar:status", "calendar:setClient", "calendar:connect", "calendar:chooseKey", "calendar:connectService", "calendar:disconnect", "calendar:events", "calendar:deleteEvent", "calendar:setDone", "calendar:open",
  "update:check", "update:install",
  "settings:get", "settings:set", "settings:test",
  "backdrop:restore", "strip:menu", "backdrop:set", "backdrop:front", "backdrop:stay", "backdrop:confirm", "window:minimize", "window:toggleFullscreen", "window:close",
];

const EVENTS = ["data:changed", "capture:shown", "update:progress", "reminder", "focus:changed", "focus:done", "staff:changed", "staff:open", "reader:state", "backdrop:changed", "strip:refresh", "strip:problem", "pings:changed"];

contextBridge.exposeInMainWorld("lifehub", {
  invoke: (channel: string, ...args: unknown[]) => {
    if (!CHANNELS.includes(channel)) throw new Error(`Unknown channel ${channel}`);
    return ipcRenderer.invoke(channel, ...args);
  },
  /** Listen for a notice from the app; returns a function that stops listening. */
  on: (event: string, listener: (...args: unknown[]) => void) => {
    if (!EVENTS.includes(event)) throw new Error(`Unknown event ${event}`);
    const fn = (_e: unknown, ...args: unknown[]) => listener(...args);
    ipcRenderer.on(event, fn);
    return () => ipcRenderer.removeListener(event, fn);
  },
});
