import { contextBridge, ipcRenderer } from "electron";
import type { HarnessEvent } from "./shared/events";
import type { AgentClientApi } from "./shared/ipc";
import type { ApprovalChoice, ConnectionDraft, StoredSettings } from "./shared/protocol";

const api: AgentClientApi = {
  getSettings: () => ipcRenderer.invoke("settings:get") as Promise<StoredSettings>,
  getRecentEvents: () => ipcRenderer.invoke("events:recent"),
  getActivityLog: (sessionId?: string) => ipcRenderer.invoke("activity:list", sessionId),
  saveConnection: (connection: ConnectionDraft, apiKey) =>
    ipcRenderer.invoke("connection:save", { connection, apiKey }),
  getConnectionSummary: () => ipcRenderer.invoke("connection:summary"),
  getSkills: () => ipcRenderer.invoke("skills:list"),
  connect: () => ipcRenderer.invoke("connection:connect"),
  disconnect: () => ipcRenderer.invoke("connection:disconnect"),
  sendMessage: (text, image) => ipcRenderer.invoke("run:send", text, image),
  createSession: () => ipcRenderer.invoke("session:create"),
  switchSession: (sessionId: string) => ipcRenderer.invoke("session:switch", sessionId),
  forkSession: () => ipcRenderer.invoke("session:fork"),
  loadOlderMessages: () => ipcRenderer.invoke("session:load-older"),
  stopActiveRun: () => ipcRenderer.invoke("run:stop"),
  steerActiveRun: (input) => ipcRenderer.invoke("run:steer", input),
  resolveApproval: (choice: ApprovalChoice, resolveAll = false) =>
    ipcRenderer.invoke("run:approval", { choice, resolveAll }),
  openExternal: (url) => ipcRenderer.invoke("external:open", url),
  openActivityWindow: () => ipcRenderer.invoke("window:activity"),
  closeCurrentWindow: () => ipcRenderer.invoke("window:close-current"),
  setClickThrough: (enabled) => ipcRenderer.invoke("window:click-through", enabled),
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke("window:always-on-top", enabled),
  onHarnessEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: HarnessEvent) => listener(payload);
    ipcRenderer.on("harness:event", handler);
    return () => ipcRenderer.removeListener("harness:event", handler);
  },
};

contextBridge.exposeInMainWorld("agentClient", api);
