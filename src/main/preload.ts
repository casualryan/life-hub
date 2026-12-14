import { contextBridge, ipcRenderer } from "electron";

const CHANNELS = [
  "chat:send", "chat:history",
  "memory:list", "memory:search", "memory:categories", "memory:get", "memory:update", "memory:archive",
  "memory:linked", "links:remove", "projects:create", "change:undo",
  "tidy:list", "tidy:run", "tidy:accept", "tidy:dismiss", "briefing:get", "briefing:note",
  "files:places", "files:list", "files:search", "files:preview", "files:open", "files:reveal", "files:pin",
  "plan:get", "plan:approve", "plan:cancel", "plan:undo",
  "backup:status", "backup:now", "backup:export", "backup:open", "backup:choose",
  "settings:get", "settings:set", "settings:test",
  "window:minimize", "window:toggleFullscreen", "window:close",
];

contextBridge.exposeInMainWorld("lifehub", {
  invoke: (channel: string, ...args: unknown[]) => {
    if (!CHANNELS.includes(channel)) throw new Error(`Unknown channel ${channel}`);
    return ipcRenderer.invoke(channel, ...args);
  },
});
