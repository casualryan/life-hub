import { contextBridge, ipcRenderer } from "electron";

const CHANNELS = [
  "chat:send", "chat:history",
  "memory:list", "memory:search", "memory:categories", "memory:get", "memory:update", "memory:archive",
  "settings:get", "settings:set", "settings:test",
  "window:minimize", "window:toggleFullscreen", "window:close",
];

contextBridge.exposeInMainWorld("lifehub", {
  invoke: (channel: string, ...args: unknown[]) => {
    if (!CHANNELS.includes(channel)) throw new Error(`Unknown channel ${channel}`);
    return ipcRenderer.invoke(channel, ...args);
  },
});
