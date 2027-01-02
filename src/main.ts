import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  net,
  protocol,
  session,
  shell,
  Tray,
} from "electron";
import type { ActionReference, SurfaceEvent } from "./shared/surface-state";
import { SurfaceEvents } from "./main/surface-events";
import type { HarnessEvent } from "./shared/events";
import type { ActivityWindowState, PetAttachment } from "./shared/ipc";
import type { ApprovalChoice, ConnectionDraft, CronJobInput } from "./shared/protocol";
import { AgentController } from "./main/controller";
import { ActivityLogStore, buildActivityRecord } from "./main/activity-log";
import { hasUndockableAction, needsActionWindow } from "./main/action-window-policy";
import { createTrayIcon, createWindowIcon } from "./main/app-icon";
import { isAllowedExternalUrl } from "./main/external-url";
import { resolveKeshinStaticAsset } from "./main/keshin-runtime";
import { discoverTailnetServers } from "./main/transport/tailnet-discovery";
import { normalizeExtraPorts } from "./shared/tailnet-discovery";
import { installStdioGuard } from "./main/stdio-guard";
import { WindowManager } from "./main/windows";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// stdio 파이프 사망 시 console.*의 EPIPE가 uncaught까지 가는 것을 막는다(legacy#250).
installStdioGuard();

// avatar:// — 팩 레이어(<img>)와 격리된 Keshin2D WebGL2 호스트(iframe/ES Module/fetch)를 제공하는 전용 scheme.
// app ready 전에 privileged 등록이 필요하다.
protocol.registerSchemesAsPrivileged([
  { scheme: "avatar", privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
]);

let controller: AgentController;
let windows: WindowManager;
let tray: Tray | undefined;
const recentEvents: SurfaceEvent[] = [];
let surfaceEvents: SurfaceEvents;
let activityLog: ActivityLogStore;
let tailnetProbePartition: Electron.Session | undefined;
let quitConfirmationPending = false;
let quitFlushPending = false;
let quitFlushComplete = false;

function getTailnetProbeFetch(): typeof fetch {
  if (!tailnetProbePartition) {
    tailnetProbePartition = session.fromPartition("tailnet-discovery-probe");
    tailnetProbePartition.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  }
  const partition = tailnetProbePartition;
  return (input, init) => partition.fetch(String(input), init);
}

void app.whenReady().then(async () => {
  windows = new WindowManager(
    () => void requestQuitFromCharacterWindow(),
    broadcastActivityWindowState,
    (role, bounds) => void controller.persistWindowState(role, bounds).catch(() => undefined),
    // 관리 창이 닫히면(숨겨지면) 진행 중인 MCP OAuth 흐름을 서버 측에서 정리한다.
    // renderer는 숨긴 동안 타이머가 스로틀돼 폴링이 늦어지므로 main이 직접 취소한다.
    () => void controller?.mcp.cancelPendingMcpOauthFlows(),
    showUndockableActions,
    createWindowIcon(),
  );
  activityLog = new ActivityLogStore(join(app.getPath("userData"), "activity.jsonl"));
  controller = new AgentController(broadcastEvent, async (suggestedName) => {
    const window = windows.getCharacterWindow();
    const options = { title: "파일 저장", defaultPath: suggestedName };
    const result = window && !window.isDestroyed()
      ? await dialog.showSaveDialog(window, options)
      : await dialog.showSaveDialog(options);
    return result.canceled || !result.filePath ? undefined : result.filePath;
  }, async (message, model) => {
    const result = await dialog.showMessageBox({ type: "warning", title: "모델 변경 확인", message: `${model} 모델로 바꿀까요?`, detail: message,
      buttons: ["현재 모델 유지", "모델 변경"], defaultId: 0, cancelId: 0, noLink: true });
    return result.response === 1;
  }, async () => {
    const result = await dialog.showMessageBox({ type: "warning", title: "마지막 답변 재생성 확인", message: "마지막 질문의 답변을 다시 만들까요?",
      detail: "마지막 질문부터 이어지는 대화 기록을 바꿔요. 첫 질문이면 기록을 비운 뒤 같은 질문과 첨부 참조를 다시 보내요. 이미 실행한 외부 작업은 되돌리지 않아요.",
      buttons: ["원본 유지", "다시 생성"], defaultId: 0, cancelId: 0, noLink: true });
    return result.response === 1;
  });
  surfaceEvents = new SurfaceEvents(controller);
  await controller.initialize();

  // `avatar://pack/<인코딩된 팩명>/<레이어>` → `<userData>/avatars/<팩>/<레이어>`.
  // `avatar://keshin/run/<인코딩된 팩명>/<리소스>` → 격리 호스트/벤더 엔진/정규화된 model.json/parts/*.png.
  // 경로 검증은 AvatarPackStore와 keshin-runtime이 소유한다.
  protocol.handle("avatar", async (request) => {
    try {
      const url = new URL(request.url);
      if (url.hostname === "pack") {
        const segments = url.pathname.split("/").filter(Boolean);
        const pack = decodeURIComponent(segments.shift() ?? "");
        const rel = segments.map(decodeURIComponent).join("/");
        const file = await controller.resolveAvatarAsset(pack, rel);
        if (!file) return new Response("not found", { status: 404 });
        return net.fetch(pathToFileURL(file).toString());
      }
      if (url.hostname === "keshin") {
        const segments = url.pathname.split("/").filter(Boolean);
        if (segments.shift() !== "run") return new Response("not found", { status: 404 });
        const pack = decodeURIComponent(segments.shift() ?? "");
        if (!pack || segments.length === 0) return new Response("not found", { status: 404 });
        const runtime = await controller.resolveKeshinRuntime(pack);
        if (!runtime) return new Response("not found", { status: 404 });
        const rest = segments.map(decodeURIComponent).join("/");
        if (rest === "models/index.json") {
          return new Response("{\"models\":[]}", {
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        }
        if (rest === "models/m/model.json") {
          const json = await controller.readNormalizedKeshinModel(pack);
          if (!json) return new Response("not found", { status: 404 });
          return new Response(json, {
            headers: { "Content-Type": "application/json; charset=utf-8" },
          });
        }
        if (rest.startsWith("models/m/parts/")) {
          const file = await controller.resolveKeshinPart(pack, rest.slice("models/m/".length));
          if (!file) return new Response("not found", { status: 404 });
          const body = await readFile(file);
          return new Response(body, {
            headers: { "Content-Type": "image/png" },
          });
        }
        if (runtime === "upstream") {
          if (rest === "hands/m/hands.json") {
            const json = await controller.readNormalizedKeshinHands(pack);
            if (!json) return new Response("not found", { status: 404 });
            return new Response(json, {
              headers: { "Content-Type": "application/json; charset=utf-8" },
            });
          }
          if (rest.startsWith("hands/m/")) {
            const file = await controller.resolveKeshinHandsAsset(pack, rest.slice("hands/m/".length));
            if (!file) return new Response("not found", { status: 404 });
            const body = await readFile(file);
            return new Response(body, {
              headers: { "Content-Type": "image/png" },
            });
          }
          if (rest === "models/twin/model.json") {
            const json = await controller.readNormalizedKeshinTwinModel(pack);
            if (!json) return new Response("not found", { status: 404 });
            return new Response(json, {
              headers: { "Content-Type": "application/json; charset=utf-8" },
            });
          }
          if (rest.startsWith("models/twin/parts/")) {
            const file = await controller.resolveKeshinTwinPart(pack, rest.slice("models/twin/".length));
            if (!file) return new Response("not found", { status: 404 });
            const body = await readFile(file);
            return new Response(body, {
              headers: { "Content-Type": "image/png" },
            });
          }
        }
        const asset = await resolveKeshinStaticAsset(rest, runtime);
        if (!asset) return new Response("not found", { status: 404 });
        const headers: Record<string, string> = { "Content-Type": asset.contentType };
        if (rest === "host.html") {
          const frameSrc = runtime === "upstream" ? " frame-src 'self';" : "";
          headers["Content-Security-Policy"] = `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self';${frameSrc} base-uri 'none'; form-action 'none';`;
        }
        return new Response(new Uint8Array(asset.body), { headers });
      }
      return new Response("unknown avatar host", { status: 400 });
    } catch {
      return new Response("bad request", { status: 400 });
    }
  });

  const settings = controller.getSettings();
  const characterWindow = windows.createCharacterWindow(settings);
  registerIpcHandlers();
  createTray();
  windows.setClickThrough(settings.clickThrough);
  characterWindow.show();
  if (settings.companionDetached) {
    windows.showPetWindow();
  }
  if (controller.shouldAutoConnect()) {
    void controller.connect().catch(() => undefined);
  }
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", (event) => {
  if (quitFlushComplete) {
    windows?.prepareForQuit();
    return;
  }
  event.preventDefault();
  if (quitFlushPending) {
    return;
  }
  quitFlushPending = true;
  void (async () => {
    await controller?.prepareForQuit();
    windows?.prepareForQuit();
    await controller?.flushSettings();
    quitFlushComplete = true;
    app.quit();
  })().catch(() => {
    quitFlushPending = false;
    void dialog.showMessageBox({
      type: "error", title: "Hermes 종료 확인 실패",
      message: "앱 전용 Hermes 종료 또는 설정 저장을 확인하지 못했어요. 다시 종료해주세요.",
    });
  });
});

app.on("activate", () => {
  const characterWindow = windows?.getCharacterWindow();
  if (characterWindow && !characterWindow.isDestroyed()) {
    characterWindow.show();
  }
});

function registerIpcHandlers(): void {
  ipcMain.handle("settings:get", () => controller.getSettings());
  ipcMain.handle("avatar:list", () => controller.listAvatarPacks());
  ipcMain.handle("avatar:manifest", (_event, name: string) => controller.getAvatarManifest(name));
  ipcMain.handle("avatar:select", (_event, name: string | undefined) => controller.selectAvatarPack(name));
  ipcMain.handle("events:recent", () => [...recentEvents]);
  ipcMain.handle("surface:snapshot", () => surfaceEvents.snapshot());
  // 파일 끝의 제한된 범위만 읽는다. 권한·IO 실패는 고정 문구로 reject해 빈 기록과 구분한다.
  ipcMain.handle("activity:list", (_event, sessionId?: unknown) =>
    activityLog.readRecent(typeof sessionId === "string" ? sessionId : undefined));
  ipcMain.handle("connection:summary", () => controller.getConnectionSummary());
  ipcMain.handle("connection:save", async (_event, payload: {
    connection: ConnectionDraft;
    apiKey?: string;
  }) => {
    await controller.saveConnection(payload.connection, payload.apiKey);
    windows.setCloseBehavior(controller.getSettings().closeBehavior);
  });
  ipcMain.handle("connection:discover-tailnet", (_event, request?: { extraPorts?: unknown }) =>
    discoverTailnetServers(
      { extraPorts: normalizeExtraPorts(request?.extraPorts) },
      { fetchImpl: getTailnetProbeFetch() },
    ));
  ipcMain.handle("connection:connect", () => controller.connect(true));
  ipcMain.handle("connection:disconnect", () => controller.disconnect());
  ipcMain.handle("run:send", (_event, text: string, image, sessionId?: string, file?) => controller.sendMessage(text, image, sessionId, file));
  ipcMain.handle("session:image", (_event, path: string, target) => controller.readSessionImage(path, target));
  ipcMain.handle("session:file", (_event, path: string, target) => controller.readSessionFile(path, target));
  ipcMain.handle("session:file-save", (_event, path: string, target) => controller.saveSessionFile(path, target));
  ipcMain.handle("skills:list", () => controller.listSkills());
  ipcMain.handle("profiles:list", (_event, target) => controller.profiles.listProfiles(target));
  ipcMain.handle("profiles:create", (_event, name: string, opts: { cloneFrom?: string; description?: string }, target) =>
    controller.profiles.createProfile(name, opts, target));
  ipcMain.handle("profiles:rename", (_event, name: string, newName: string, target) =>
    controller.profiles.renameProfile(name, newName, target));
  ipcMain.handle("profiles:delete", (_event, name: string, target) =>
    controller.profiles.deleteProfile(name, target));
  ipcMain.handle("toolsets:list", (_event, target) => controller.toolsets.listToolsets(target));
  ipcMain.handle("toolsets:set-enabled", (_event, name: string, enabled: boolean, target) =>
    controller.toolsets.setToolsetEnabled(name, enabled, target));
  ipcMain.handle("toolsets:config", (_event, name: string, target) => controller.toolsets.getToolsetConfig(name, target));
  ipcMain.handle("toolsets:models", (_event, name: string, provider: string | undefined, target) =>
    controller.toolsets.getToolsetModels(name, provider, target));
  ipcMain.handle("toolsets:select-provider", (_event, name: string, provider: string, capability: string | undefined, target) =>
    controller.toolsets.selectToolsetProvider(name, provider, capability, target));
  ipcMain.handle("toolsets:select-model", (_event, name: string, model: string, provider: string | undefined, target) =>
    controller.toolsets.selectToolsetModel(name, model, provider, target));
  ipcMain.handle("toolsets:post-setup", (_event, name: string, key: string, target) =>
    controller.toolsets.runToolsetPostSetup(name, key, target));
  ipcMain.handle("toolsets:action-status", (_event, target) => controller.toolsets.getToolsetActionStatus(target));
  ipcMain.handle("toolsets:env", (_event, name: string, env: Record<string, string>, target) =>
    controller.toolsets.setToolsetEnv(name, env, target));
  ipcMain.handle("env:list", (_event, target) => controller.credentials.getEnvVars(target));
  ipcMain.handle("env:set", (_event, key: string, value: string, target) =>
    controller.credentials.setEnvVar(key, value, target));
  ipcMain.handle("env:delete", (_event, key: string, target) =>
    controller.credentials.deleteEnvVar(key, target));
  ipcMain.handle("env:reveal", (_event, key: string, target) =>
    controller.credentials.revealEnvVar(key, target));
  ipcMain.handle("providers:validate", (_event, key: string, value: string, apiKey: string | undefined, target) =>
    controller.credentials.validateProviderCredential(key, value, apiKey, target));
  ipcMain.handle("oauth-providers:list", (_event, target) => controller.credentials.listOAuthProviders(target));
  ipcMain.handle("oauth-providers:start", (_event, providerId: string, target) =>
    controller.credentials.startOAuthLogin(providerId, target));
  ipcMain.handle("oauth-providers:submit", (_event, providerId: string, sessionId: string, code: string, target) =>
    controller.credentials.submitOAuthCode(providerId, sessionId, code, target));
  ipcMain.handle("oauth-providers:poll", (_event, providerId: string, sessionId: string, target) =>
    controller.credentials.pollOAuthSession(providerId, sessionId, target));
  ipcMain.handle("oauth-providers:cancel", (_event, sessionId: string, target) =>
    controller.credentials.cancelOAuthSession(sessionId, target));
  ipcMain.handle("oauth-providers:disconnect", (_event, providerId: string, target) =>
    controller.credentials.disconnectOAuthProvider(providerId, target));
  ipcMain.handle("cron-jobs:list", (_event, target) => controller.cron.listCronJobs(target));
  ipcMain.handle("cron-jobs:editor-options", (_event, target) => controller.cron.getEditorOptions(target));
  ipcMain.handle("cron-jobs:runs", (_event, jobId: string, target) => controller.cron.getCronJobRuns(jobId, target));
  ipcMain.handle("cron-jobs:create", (_event, input: CronJobInput, target) => controller.cron.createCronJob(input, target));
  ipcMain.handle("cron-jobs:update", (_event, jobId: string, input: CronJobInput, target) =>
    controller.cron.updateCronJob(jobId, input, target));
  ipcMain.handle("cron-jobs:set-paused", (_event, jobId: string, paused: boolean, target) =>
    controller.cron.setCronJobPaused(jobId, paused, target));
  ipcMain.handle("cron-jobs:trigger", (_event, jobId: string, target) => controller.cron.triggerCronJob(jobId, target));
  ipcMain.handle("cron-jobs:delete", (_event, jobId: string, target) => controller.cron.deleteCronJob(jobId, target));
  ipcMain.handle("cron-jobs:delivery-targets", (_event, target) => controller.cron.getCronDeliveryTargets(target));
  ipcMain.handle("profile-skills:list", (_event, target) => controller.skills.listProfileSkills(target));
  ipcMain.handle("profile-skills:set-enabled", (_event, name: string, enabled: boolean, target, path?: string) =>
    controller.skills.setProfileSkillEnabled(name, enabled, target, path));
  ipcMain.handle("profile-skills:content", (_event, name: string, target, path?: string) =>
    controller.skills.getSkillContent(name, target, path));
  ipcMain.handle("profile-skills:create", (_event, name: string, content: string, category: string | undefined, target) =>
    controller.skills.createProfileSkill(name, content, category, target));
  ipcMain.handle("profile-skills:update-content", (_event, name: string, content: string, target, path?: string) =>
    controller.skills.updateProfileSkillContent(name, content, target, path));
  ipcMain.handle("profile-skills:delete", (_event, name: string, target) =>
    controller.skills.deleteProfileSkill(name, target));
  ipcMain.handle("skills-hub:sources", (_event, target) => controller.skills.listSkillHubSources(target));
  ipcMain.handle("skills-hub:search", (_event, q: string, target) => controller.skills.searchSkillHub(q, target));
  ipcMain.handle("skills-hub:preview", (_event, identifier: string, target) =>
    controller.skills.previewSkillHub(identifier, target));
  ipcMain.handle("skills-hub:scan", (_event, identifier: string, target) =>
    controller.skills.scanSkillHub(identifier, target));
  ipcMain.handle("skills-hub:install", (_event, identifier: string, target) =>
    controller.skills.installSkillHub(identifier, target));
  ipcMain.handle("skills-hub:uninstall", (_event, name: string, target) =>
    controller.skills.uninstallSkillHub(name, target));
  ipcMain.handle("skills-hub:update", (_event, target) => controller.skills.updateSkillsHub(target));
  ipcMain.handle("skills-hub:action-status", (_event, action: string, target) =>
    controller.skills.getSkillHubActionStatus(action, target));
  ipcMain.handle("mcp-servers:list", (_event, target) => controller.mcp.listMcpServers(target));
  ipcMain.handle("mcp-servers:set-enabled", (_event, name: string, enabled: boolean, target) =>
    controller.mcp.setMcpServerEnabled(name, enabled, target));
  ipcMain.handle("mcp-servers:add", (_event, input, target) => controller.mcp.addMcpServer(input, target));
  ipcMain.handle("mcp-servers:remove", (_event, name: string, target) => controller.mcp.removeMcpServer(name, target));
  ipcMain.handle("mcp-servers:oauth-start", (_event, name: string, target) => controller.mcp.startMcpOauth(name, target));
  ipcMain.handle("mcp-servers:oauth-status", (_event, flowId: string, target) => controller.mcp.getMcpOauthFlow(flowId, target));
  ipcMain.handle("mcp-servers:oauth-cancel", (_event, flowId: string, target) => controller.mcp.cancelMcpOauthFlow(flowId, target));
  ipcMain.handle("mcp-catalog:list", (_event, target) => controller.mcp.listMcpCatalog(target));
  ipcMain.handle("mcp-catalog:install", (_event, input, target) => controller.mcp.installMcpCatalogEntry(input, target));
  ipcMain.handle("mcp-catalog:install-status", (_event, action: string, target) =>
    controller.mcp.getMcpActionStatus(action, target));
  ipcMain.handle("mcp-servers:test", (_event, name: string, target) => controller.mcp.testMcpServer(name, target));
  ipcMain.handle("usage:refresh", () => controller.refreshAccountUsage());
  ipcMain.handle("model:select", (_event, value: string, target) => controller.selectModel(value, target));
  ipcMain.handle("model:settings-refresh", (_event, target) => controller.refreshSessionModelSettings(target));
  ipcMain.handle("session:progress-refresh", (_event, target) => controller.refreshSessionProgress(target));
  ipcMain.handle("session:undo", (_event, target) => controller.undoLastTurn(target));
  ipcMain.handle("session:compress", (_event, focusTopic: string, target) => controller.compressSession(focusTopic, target));
  ipcMain.handle("session:command", (_event, text: string, target) => controller.executeSessionCommand(text, target));
  ipcMain.handle("session:regenerate-last", (_event, rowId: number, target) => controller.regenerateLastReply(rowId, target));
  ipcMain.handle("model:option", (_event, key, value, target) => controller.setSessionModelOption(key, value, target));
  ipcMain.handle("model:refresh", (_event, target) => controller.refreshModels(target));
  ipcMain.handle("session:create", () => controller.createSession());
  ipcMain.handle("session:switch", (_event, sessionId: string, target) => controller.switchSession(sessionId, target));
  ipcMain.handle("session:open-stored", (_event, sessionId: string, target) => controller.openStoredSession(sessionId, target));
  ipcMain.handle("session:set-pinned", (_event, sessionId: string, pinned, target, meta) => controller.setSessionPinned(sessionId, pinned === true, target, meta));
  ipcMain.handle("session:timeline", (_event, sessionId: string, afterRowId, target) => controller.history.getSessionTimeline(sessionId, afterRowId, target));
  ipcMain.handle("session:request-detail", (_event, sessionId: string, rowId: number, nextRowId, target) => controller.history.getRequestDetail(sessionId, rowId, nextRowId, target));
  ipcMain.handle("session:messages", (_event, sessionId: string, target) => controller.history.getSessionMessages(sessionId, target));
  ipcMain.handle("session:refresh", (_event, includeHidden) => controller.refreshSessions(includeHidden));
  ipcMain.handle("session:load-more", (_event, target) => controller.loadMoreSessions(target));
  ipcMain.handle("session:fork", (_event, target) => controller.forkSession(target));
  ipcMain.handle("session:delete", (_event, target) => controller.deleteSession(target));
  ipcMain.handle("session:hidden", (_event, hidden, target) => controller.setSessionHidden(hidden, target));
  ipcMain.handle("session:rename", (_event, title, target) => controller.renameSession(title, target));
  ipcMain.handle("run:stop", (_event, sessionId?: string) => controller.stopActiveRun(sessionId));
  ipcMain.handle("run:steer", (_event, input: string, sessionId?: string) => controller.steerActiveRun(input, sessionId));
  ipcMain.handle("run:approval", (_event, payload: {
    choice: ApprovalChoice;
    action: ActionReference;
    include?: number[];
  }) => controller.resolveApproval(payload.choice, payload.action, payload.include));
  ipcMain.handle("run:approval-selection", (_event, payload: {
    action: ActionReference;
    jobIndex: number;
    selected: boolean;
  }) => controller.toggleApprovalJob(payload.action, payload.jobIndex, payload.selected));
  ipcMain.handle("run:clarify", (_event, payload: { action: ActionReference; answers: Record<string, string> }) =>
    controller.resolveClarify(payload.action, payload.answers));
  ipcMain.handle("external:open", async (_event, url: string) => {
    if (!isAllowedExternalUrl(url)) {
      throw new Error("열 수 없는 외부 주소예요.");
    }
    await shell.openExternal(url);
  });
  ipcMain.handle("window:click-through", async (_event, enabled: boolean) => {
    applyClickThrough(enabled);
    await controller.setClickThrough(enabled);
  });
  ipcMain.handle("window:always-on-top", async (_event, enabled: boolean) => {
    windows.setAlwaysOnTop(enabled);
    await controller.setAlwaysOnTop(enabled);
  });
  ipcMain.handle("window:activity-state", () => windows.getActivityWindowState());
  ipcMain.handle("window:activity-toggle", () => windows.toggleActivityWindow());
  ipcMain.handle("window:history-show", () => windows.showHistoryWindow());
  ipcMain.handle("window:management-show", () => windows.showManagementWindow());
  ipcMain.handle("companion:set", (_event, detached: boolean) => applyCompanionDetached(detached === true));
  ipcMain.handle("window:character-toggle", () => windows.toggleCharacterWindow());
  ipcMain.handle("window:character-show", () => windows.showCharacterWindow());
  ipcMain.handle("window:pet-drag", (_event, position) => windows.movePetWindowTo(position));
  ipcMain.handle("window:pet-hide", () => windows.hidePetWindow());
  ipcMain.handle("window:open-action", () => {
    const summary = controller.getConnectionSummary();
    const dockable = controller.getPendingActions().some((action) => action.sessionId === summary.sessionId);
    // 현재 대화 세션의 요청은 대화 창의 도킹 카드로, 다른 세션 요청은 조치 창으로 연다.
    // 명시적으로 여는 동작이라 숨겨진 대화 창도 띄울 수 있다 — 도킹 가능 여부로 판단한다.
    if (dockable && windows.isCharacterWindowDockable()) {
      windows.showCharacterWindow();
      return;
    }
    windows.showActionWindow();
  });
  ipcMain.handle("pet:attach", (_event, attachment: PetAttachment) => {
    const current = controller.getConnectionSummary();
    if (current.sessionReadOnly || current.sessionId !== attachment.sessionId
      || current.generation !== attachment.generation) {
      throw new Error("대화가 바뀌었거나 읽기 전용이에요. 첨부를 다시 확인해주세요.");
    }
    const window = windows.getCharacterWindow();
    if (!window || window.isDestroyed()) return;
    windows.showCharacterWindow();
    window.webContents.send("pet:attach", attachment);
  });
  ipcMain.on("companion:user-typing", (event, payload: { active?: unknown; seq?: unknown; caretRatio?: unknown }) => {
    const characterWindow = windows.getCharacterWindow();
    if (!characterWindow || characterWindow.isDestroyed() || event.sender !== characterWindow.webContents) return;
    if (event.senderFrame && event.senderFrame !== characterWindow.webContents.mainFrame) return;
    if (
      !payload
      || typeof payload !== "object"
      || typeof payload.active !== "boolean"
      || typeof payload.seq !== "number"
      || !Number.isSafeInteger(payload.seq)
      || payload.seq <= 0
    ) return;
    const petWindow = windows.getPetWindow();
    if (!petWindow || petWindow.isDestroyed()) return;
    const caretRatio = typeof payload.caretRatio === "number" && Number.isFinite(payload.caretRatio)
      ? Math.max(0, Math.min(1, payload.caretRatio))
      : undefined;
    petWindow.webContents.send("companion:user-typing", {
      active: payload.active,
      seq: payload.seq,
      ...(caretRatio !== undefined ? { caretRatio } : {}),
    });
  });
  ipcMain.handle("window:close-current", (event) => {
    const window = BrowserWindow.fromWebContents(event.sender);
    if (window) {
      windows.closeCurrentWindow(window);
    }
  });
}

async function applyCompanionDetached(detached: boolean): Promise<void> {
  const wasUsable = windows.isCharacterWindowUsable();
  await controller.setCompanionDetached(detached);
  windows.setCompanionDetached(detached);
  if (wasUsable && !windows.isCharacterWindowUsable()) showUndockableActions();
  tray?.setContextMenu(createTrayMenu());
}

function applyClickThrough(enabled: boolean): void {
  const wasUsable = windows.isCharacterWindowUsable();
  windows.setClickThrough(enabled);
  if (wasUsable && !windows.isCharacterWindowUsable()) showUndockableActions();
}

function showUndockableActions(): void {
  const pending = controller.getPendingActions();
  if (pending.length && hasUndockableAction(windows.isCharacterWindowUsable(), pending, controller.getConnectionSummary().sessionId)) {
    windows.showActionWindow();
  }
}

function broadcastActivityWindowState(state: ActivityWindowState): void {
  const characterWindow = windows.getCharacterWindow();
  if (characterWindow && !characterWindow.isDestroyed()) {
    characterWindow.webContents.send("window:activity-state-changed", state);
  }
}

async function requestQuitFromCharacterWindow(): Promise<void> {
  const activeSessions = controller.getActiveWorkSessionIds();
  if (!activeSessions.length) {
    app.quit();
    return;
  }
  if (quitConfirmationPending) {
    return;
  }

  quitConfirmationPending = true;
  try {
    const summary = controller.getConnectionSummary();
    const titles = activeSessions.map((sessionId) =>
      summary.sessions?.find((session) => session.id === sessionId)?.title?.trim() || sessionId);
    const { response } = await dialog.showMessageBox({
      type: "warning",
      title: "실행 중인 작업이 있어요",
      message: `앱을 완전히 종료할까요? 진행 중이거나 결과 확인이 필요한 세션 ${activeSessions.length}개`,
      detail: `세션: ${titles.join(", ")}\n\n대화 실행·압축·결과 확인이 끝나지 않았어요. 종료하면 앱의 연결이 끊기고 앱 소유 로컬 Hermes도 종료돼요. 서버는 잠시 뒤 실행 중인 세션을 중단할 수 있어요.`,
      buttons: ["닫기", "앱 종료"],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (response === 1) {
      app.quit();
    }
  } finally {
    quitConfirmationPending = false;
  }
}

function broadcastEvent(event: HarnessEvent): void {
  if (event.type === "connection.changed" && event.state !== "connected") {
    recentEvents.length = 0;
    windows.hideActionWindow();
  }
  if (event.type === "session.ready") {
    // 재개·전환한 세션의 이전 세대 이벤트만 지운다. 다른 세션의 실행 이벤트는 유지한다.
    for (let index = recentEvents.length - 1; index >= 0; index--) {
      const buffered = recentEvents[index].event;
      if (buffered.type !== "connection.changed" && buffered.sessionId === event.sessionId) recentEvents.splice(index, 1);
    }
  }
  const envelope = surfaceEvents.publish(event);
  recentEvents.push(envelope);
  if (recentEvents.length > 200) {
    recentEvents.splice(0, recentEvents.length - 200);
  }
  if (event.type === "activity.started" || event.type === "activity.completed") {
    // 세션은 이벤트 값만 저장한다. 저장 실패 시각은 ActivityLogStore가 기억해 활동 목록에 알린다.
    void activityLog.append(buildActivityRecord(event, controller?.getActivityConnection(), Date.now()))
      .catch(() => undefined);
  }
  const characterUsable = windows.isCharacterWindowUsable();
  if (envelope.pendingActions.length && (event.type === "action.required" || event.type === "clarify.required")) {
    if (needsActionWindow(characterUsable, event.sessionId, envelope.connection.sessionId)) {
      windows.showActionWindow();
    }
  }
  // 세션을 전환하면 이전 세션에 도킹돼 있던 카드가 사라진다. 남은 다른 세션 요청은 조치 창으로 다시 보낸다.
  if (event.type === "session.ready" && hasUndockableAction(characterUsable, envelope.pendingActions, envelope.connection.sessionId)) {
    windows.showActionWindow();
  }
  for (const window of windows.getAllWindows()) {
    window.webContents.send("harness:event", envelope);
  }
  if (!envelope.pendingActions.length) windows.hideActionWindow();
  tray?.setContextMenu(createTrayMenu());
}

function createTray(): void {
  tray = new Tray(createTrayIcon());
  tray.setToolTip("Kawaii Agent");
  tray.setContextMenu(createTrayMenu());
  tray.on("double-click", () => windows.showCharacterWindow());
}

function createTrayMenu(): Electron.Menu {
  const detached = windows.isCompanionDetached();
  return Menu.buildFromTemplate([
    {
      label: detached ? "대화 창 열기" : "캐릭터 창 열기",
      click: () => windows.showCharacterWindow(),
    },
    ...(detached
      ? [{
          label: "펫 창 열기",
          click: () => windows.showPetWindow(),
        }]
      : []),
    {
      label: detached ? "컴패니언 합치기" : "컴패니언 분리",
      click: () => void applyCompanionDetached(!detached),
    },
    {
      label: "작업 활동 열기",
      click: () => void windows.showActivityWindow(),
    },
    {
      label: "대화 찾아보기 열기",
      click: () => windows.showHistoryWindow(),
    },
    {
      label: "관리 창 열기",
      click: () => windows.showManagementWindow(),
    },
    {
      label: "대기 중인 조치 열기",
      enabled: controller.getPendingActions().length > 0,
      click: () => windows.showActionWindow(),
    },
    {
      label: "클릭 통과 전환",
      click: () => {
        const enabled = !windows.isClickThrough();
        applyClickThrough(enabled);
        void controller.setClickThrough(enabled);
      },
    },
    {
      label: "항상 위 전환",
      click: () => {
        const enabled = !windows.isAlwaysOnTop();
        windows.setAlwaysOnTop(enabled);
        void controller.setAlwaysOnTop(enabled);
      },
    },
    { type: "separator" },
    {
      label: "연결",
      click: () => void controller.connect(true).catch((error) => {
        void dialog.showMessageBox({
          type: "error",
          title: "Hermes 연결 실패",
          message: error instanceof Error ? error.message : String(error),
        });
      }),
    },
    { type: "separator" },
    { label: "종료", role: "quit" },
  ]);
}
