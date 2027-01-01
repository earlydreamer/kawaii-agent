import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { SurfaceEvent } from "./shared/surface-state";
import type { ActivityWindowState, AgentClientApi, PetAttachment, UserTypingSignal } from "./shared/ipc";
import type { ConnectionDraft, StoredSettings } from "./shared/protocol";

const api: AgentClientApi = {
  listAvatarPacks: () => ipcRenderer.invoke("avatar:list"),
  getAvatarManifest: (name) => ipcRenderer.invoke("avatar:manifest", name),
  selectAvatarPack: (name) => ipcRenderer.invoke("avatar:select", name),
  getSettings: () => ipcRenderer.invoke("settings:get") as Promise<StoredSettings>,
  getRecentEvents: () => ipcRenderer.invoke("events:recent"),
  getSurfaceSnapshot: () => ipcRenderer.invoke("surface:snapshot"),
  getActivityLog: (sessionId?: string) => ipcRenderer.invoke("activity:list", sessionId),
  saveConnection: (connection: ConnectionDraft, apiKey) =>
    ipcRenderer.invoke("connection:save", { connection, apiKey }),
  discoverTailnetServers: (request) =>
    ipcRenderer.invoke("connection:discover-tailnet", request),
  getConnectionSummary: () => ipcRenderer.invoke("connection:summary"),
  getSkills: () => ipcRenderer.invoke("skills:list"),
  getProfiles: (target) => ipcRenderer.invoke("profiles:list", target),
  getToolsets: (target) => ipcRenderer.invoke("toolsets:list", target),
  setToolsetEnabled: (name, enabled, target) => ipcRenderer.invoke("toolsets:set-enabled", name, enabled, target),
  getToolsetConfig: (name, target) => ipcRenderer.invoke("toolsets:config", name, target),
  getToolsetModels: (name, provider, target) => ipcRenderer.invoke("toolsets:models", name, provider, target),
  selectToolsetProvider: (name, provider, capability, target) => ipcRenderer.invoke("toolsets:select-provider", name, provider, capability, target),
  selectToolsetModel: (name, model, provider, target) => ipcRenderer.invoke("toolsets:select-model", name, model, provider, target),
  runToolsetPostSetup: (name, key, target) => ipcRenderer.invoke("toolsets:post-setup", name, key, target),
  getToolsetActionStatus: (target) => ipcRenderer.invoke("toolsets:action-status", target),
  setToolsetEnv: (name, env, target) => ipcRenderer.invoke("toolsets:env", name, env, target),
  getEnvVars: (target) => ipcRenderer.invoke("env:list", target),
  setEnvVar: (key, value, target) => ipcRenderer.invoke("env:set", key, value, target),
  deleteEnvVar: (key, target) => ipcRenderer.invoke("env:delete", key, target),
  revealEnvVar: (key, target) => ipcRenderer.invoke("env:reveal", key, target),
  validateProviderCredential: (key, value, apiKey, target) => ipcRenderer.invoke("providers:validate", key, value, apiKey, target),
  listOAuthProviders: (target) => ipcRenderer.invoke("oauth-providers:list", target),
  startOAuthLogin: (providerId, target) => ipcRenderer.invoke("oauth-providers:start", providerId, target),
  submitOAuthCode: (providerId, sessionId, code, target) => ipcRenderer.invoke("oauth-providers:submit", providerId, sessionId, code, target),
  pollOAuthSession: (providerId, sessionId, target) => ipcRenderer.invoke("oauth-providers:poll", providerId, sessionId, target),
  cancelOAuthSession: (sessionId, target) => ipcRenderer.invoke("oauth-providers:cancel", sessionId, target),
  disconnectOAuthProvider: (providerId, target) => ipcRenderer.invoke("oauth-providers:disconnect", providerId, target),
  getCronJobs: (target) => ipcRenderer.invoke("cron-jobs:list", target),
  getCronEditorOptions: (target) => ipcRenderer.invoke("cron-jobs:editor-options", target),
  getCronJobRuns: (jobId, target) => ipcRenderer.invoke("cron-jobs:runs", jobId, target),
  createCronJob: (input, target) => ipcRenderer.invoke("cron-jobs:create", input, target),
  updateCronJob: (jobId, input, target) => ipcRenderer.invoke("cron-jobs:update", jobId, input, target),
  setCronJobPaused: (jobId, paused, target) => ipcRenderer.invoke("cron-jobs:set-paused", jobId, paused, target),
  triggerCronJob: (jobId, target) => ipcRenderer.invoke("cron-jobs:trigger", jobId, target),
  deleteCronJob: (jobId, target) => ipcRenderer.invoke("cron-jobs:delete", jobId, target),
  getCronDeliveryTargets: (target) => ipcRenderer.invoke("cron-jobs:delivery-targets", target),
  getProfileSkills: (target) => ipcRenderer.invoke("profile-skills:list", target),
  setProfileSkillEnabled: (name, enabled, target, path) => path !== undefined
    ? ipcRenderer.invoke("profile-skills:set-enabled", name, enabled, target, path)
    : ipcRenderer.invoke("profile-skills:set-enabled", name, enabled, target),
  getSkillContent: (name, target, path) => path !== undefined
    ? ipcRenderer.invoke("profile-skills:content", name, target, path)
    : ipcRenderer.invoke("profile-skills:content", name, target),
  createProfile: (name, opts, target) => ipcRenderer.invoke("profiles:create", name, opts, target),
  renameProfile: (name, newName, target) => ipcRenderer.invoke("profiles:rename", name, newName, target),
  deleteProfile: (name, target) => ipcRenderer.invoke("profiles:delete", name, target),
  createProfileSkill: (name, content, category, target) => ipcRenderer.invoke("profile-skills:create", name, content, category, target),
  updateProfileSkillContent: (name, content, target, path) => path !== undefined
    ? ipcRenderer.invoke("profile-skills:update-content", name, content, target, path)
    : ipcRenderer.invoke("profile-skills:update-content", name, content, target),
  deleteProfileSkill: (name, target) => ipcRenderer.invoke("profile-skills:delete", name, target),
  listSkillHubSources: (target) => ipcRenderer.invoke("skills-hub:sources", target),
  searchSkillHub: (q, target) => ipcRenderer.invoke("skills-hub:search", q, target),
  previewSkillHub: (identifier, target) => ipcRenderer.invoke("skills-hub:preview", identifier, target),
  scanSkillHub: (identifier, target) => ipcRenderer.invoke("skills-hub:scan", identifier, target),
  installSkillHub: (identifier, target) => ipcRenderer.invoke("skills-hub:install", identifier, target),
  uninstallSkillHub: (name, target) => ipcRenderer.invoke("skills-hub:uninstall", name, target),
  updateSkillsHub: (target) => ipcRenderer.invoke("skills-hub:update", target),
  getSkillHubActionStatus: (action, target) => ipcRenderer.invoke("skills-hub:action-status", action, target),
  getMcpServers: (target) => ipcRenderer.invoke("mcp-servers:list", target),
  setMcpServerEnabled: (name, enabled, target) => ipcRenderer.invoke("mcp-servers:set-enabled", name, enabled, target),
  addMcpServer: (input, target) => ipcRenderer.invoke("mcp-servers:add", input, target),
  removeMcpServer: (name, target) => ipcRenderer.invoke("mcp-servers:remove", name, target),
  startMcpOauth: (name, target) => ipcRenderer.invoke("mcp-servers:oauth-start", name, target),
  getMcpOauthFlow: (flowId, target) => ipcRenderer.invoke("mcp-servers:oauth-status", flowId, target),
  cancelMcpOauthFlow: (flowId, target) => ipcRenderer.invoke("mcp-servers:oauth-cancel", flowId, target),
  listMcpCatalog: (target) => ipcRenderer.invoke("mcp-catalog:list", target),
  installMcpCatalogEntry: (input, target) => ipcRenderer.invoke("mcp-catalog:install", input, target),
  getMcpActionStatus: (action, target) => ipcRenderer.invoke("mcp-catalog:install-status", action, target),
  onManagementWindowHidden: (handler) => {
    const listener = () => handler();
    ipcRenderer.on("management-window:hidden", listener);
    return () => ipcRenderer.removeListener("management-window:hidden", listener);
  },
  testMcpServer: (name, target) => ipcRenderer.invoke("mcp-servers:test", name, target),
  refreshAccountUsage: () => ipcRenderer.invoke("usage:refresh"),
  selectModel: (value, target) => ipcRenderer.invoke("model:select", value, target),
  refreshSessionModelSettings: target => ipcRenderer.invoke("model:settings-refresh", target),
  refreshSessionProgress: target => ipcRenderer.invoke("session:progress-refresh", target),
  undoLastTurn: target => ipcRenderer.invoke("session:undo", target),
  compressSession: (focusTopic, target) => ipcRenderer.invoke("session:compress", focusTopic, target),
  executeSessionCommand: (text, target) => ipcRenderer.invoke("session:command", text, target),
  regenerateLastReply: (rowId, target) => ipcRenderer.invoke("session:regenerate-last", rowId, target),
  setSessionModelOption: (key, value, target) => ipcRenderer.invoke("model:option", key, value, target),
  refreshModels: (target) => ipcRenderer.invoke("model:refresh", target),
  connect: () => ipcRenderer.invoke("connection:connect"),
  disconnect: () => ipcRenderer.invoke("connection:disconnect"),
  sendMessage: (text, image, sessionId, file) => ipcRenderer.invoke("run:send", text, image, sessionId, file),
  getFilePath: (file) => {
    try { return webUtils.getPathForFile(file); } catch { return ""; }
  },
  readSessionImage: (path, target) => ipcRenderer.invoke("session:image", path, target),
  readSessionFile: (path, target) => ipcRenderer.invoke("session:file", path, target),
  saveSessionFile: (path, target) => ipcRenderer.invoke("session:file-save", path, target),
  createSession: () => ipcRenderer.invoke("session:create"),
  switchSession: (sessionId, target) => ipcRenderer.invoke("session:switch", sessionId, target),
  openStoredSession: (sessionId, target) => ipcRenderer.invoke("session:open-stored", sessionId, target),
  setSessionPinned: (sessionId, pinned, target, meta) => ipcRenderer.invoke("session:set-pinned", sessionId, pinned, target, meta),
  getSessionTimeline: (sessionId, afterRowId, target) => ipcRenderer.invoke("session:timeline", sessionId, afterRowId, target),
  getSessionRequestDetail: (sessionId, rowId, nextRowId, target) => ipcRenderer.invoke("session:request-detail", sessionId, rowId, nextRowId, target),
  getSessionMessages: (sessionId, target) => ipcRenderer.invoke("session:messages", sessionId, target),
  refreshSessions: (includeHidden) => ipcRenderer.invoke("session:refresh", includeHidden),
  loadMoreSessions: (target) => ipcRenderer.invoke("session:load-more", target),
  forkSession: (target) => ipcRenderer.invoke("session:fork", target),
  deleteSession: (target) => ipcRenderer.invoke("session:delete", target),
  setSessionHidden: (hidden, target) => ipcRenderer.invoke("session:hidden", hidden, target),
  renameSession: (title, target) => ipcRenderer.invoke("session:rename", title, target),
  stopActiveRun: (sessionId) => ipcRenderer.invoke("run:stop", sessionId),
  steerActiveRun: (input, sessionId) => ipcRenderer.invoke("run:steer", input, sessionId),
  resolveApproval: (choice, action, include) => ipcRenderer.invoke("run:approval", { choice, action, ...(include !== undefined ? { include } : {}) }),
  toggleApprovalJob: (action, jobIndex, selected) => ipcRenderer.invoke("run:approval-selection", { action, jobIndex, selected }),
  resolveClarify: (action, answers) => ipcRenderer.invoke("run:clarify", { action, answers }),
  openExternal: (url) => ipcRenderer.invoke("external:open", url),
  getActivityWindowState: () => ipcRenderer.invoke("window:activity-state"),
  toggleActivityWindow: () => ipcRenderer.invoke("window:activity-toggle"),
  showHistoryWindow: () => ipcRenderer.invoke("window:history-show"),
  showManagementWindow: () => ipcRenderer.invoke("window:management-show"),
  onActivityWindowStateChanged: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, state: ActivityWindowState) => listener(state);
    ipcRenderer.on("window:activity-state-changed", handler);
    return () => ipcRenderer.removeListener("window:activity-state-changed", handler);
  },
  closeCurrentWindow: () => ipcRenderer.invoke("window:close-current"),
  setClickThrough: (enabled) => ipcRenderer.invoke("window:click-through", enabled),
  setAlwaysOnTop: (enabled) => ipcRenderer.invoke("window:always-on-top", enabled),
  setCompanionDetached: (detached) => ipcRenderer.invoke("companion:set", detached),
  toggleCharacterWindow: () => ipcRenderer.invoke("window:character-toggle"),
  showCharacterWindow: () => ipcRenderer.invoke("window:character-show"),
  petDragTo: (position) => ipcRenderer.invoke("window:pet-drag", position),
  hidePetWindow: () => ipcRenderer.invoke("window:pet-hide"),
  openPendingActionTarget: () => ipcRenderer.invoke("window:open-action"),
  attachPetFiles: (attachment) => ipcRenderer.invoke("pet:attach", attachment),
  onPetAttach: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: PetAttachment,
    ) => listener(payload);
    ipcRenderer.on("pet:attach", handler);
    return () => ipcRenderer.removeListener("pet:attach", handler);
  },
  notifyUserTyping: (payload: UserTypingSignal) => {
    ipcRenderer.send("companion:user-typing", payload);
  },
  onUserTyping: (listener) => {
    const handler = (
      _event: Electron.IpcRendererEvent,
      payload: UserTypingSignal,
    ) => listener(payload);
    ipcRenderer.on("companion:user-typing", handler);
    return () => ipcRenderer.removeListener("companion:user-typing", handler);
  },
  onHarnessEvent: (listener) => {
    const handler = (_event: Electron.IpcRendererEvent, payload: SurfaceEvent) => listener(payload);
    ipcRenderer.on("harness:event", handler);
    return () => ipcRenderer.removeListener("harness:event", handler);
  },
};

contextBridge.exposeInMainWorld("agentClient", api);
