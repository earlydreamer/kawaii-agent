import { beforeEach, expect, it, vi } from "vitest";
import { Readable } from "node:stream";
import { defaultSettings } from "./settings";
import { MAX_ATTACHMENT_TOTAL_BYTES } from "../shared/protocol";
import { GatewayRpcError } from "./transport/gateway-rpc";
import { GatewayAuthError, GatewayLoginError } from "./transport/gateway-auth";

const mocks = vi.hoisted(() => ({
  connect: vi.fn(), disconnect: vi.fn(), closeSocket: vi.fn(), load: vi.fn(), save: vi.fn(), saveWindowBounds: vi.fn(async () => undefined),
  request: vi.fn(), respondToServerRequest: vi.fn(), readImage: vi.fn(), readFile: vi.fn(), downloadFile: vi.fn(), listProfiles: vi.fn(), createProfile: vi.fn(),
  renameProfile: vi.fn(), deleteProfile: vi.fn(), listToolsets: vi.fn(), setToolsetEnabled: vi.fn(),
  getToolsetConfig: vi.fn(), getToolsetModels: vi.fn(), selectToolsetProvider: vi.fn(),
  selectToolsetModel: vi.fn(), runToolsetPostSetup: vi.fn(), setToolsetEnv: vi.fn(),
  getEnvVars: vi.fn(), setEnvVar: vi.fn(), deleteEnvVar: vi.fn(), revealEnvVar: vi.fn(),
  validateProviderCredential: vi.fn(), listOAuthProviders: vi.fn(), startOAuthLogin: vi.fn(),
  submitOAuthCode: vi.fn(), pollOAuthSession: vi.fn(), cancelOAuthSession: vi.fn(),
  disconnectOAuthProvider: vi.fn(),
  listCronJobs: vi.fn(), getApiSchema: vi.fn(), getCronJobRuns: vi.fn(), listSessionsRest: vi.fn(), getSessionDetail: vi.fn(),
  getSessionTimeline: vi.fn(), getSessionMessagesAround: vi.fn(), getSessionMessages: vi.fn(),
  createCronJob: vi.fn(), updateCronJob: vi.fn(), pauseCronJob: vi.fn(), resumeCronJob: vi.fn(),
  triggerCronJob: vi.fn(), deleteCronJob: vi.fn(), getCronDeliveryTargets: vi.fn(),
  listProfileSkills: vi.fn(), setProfileSkillEnabled: vi.fn(), getSkillContent: vi.fn(),
  createSkill: vi.fn(), updateSkillContent: vi.fn(), deleteSkillNode: vi.fn(),
  listSkillHubSources: vi.fn(), searchSkillHub: vi.fn(), previewSkillHub: vi.fn(), scanSkillHub: vi.fn(),
  installSkillHub: vi.fn(), uninstallSkillHub: vi.fn(), updateSkillsHub: vi.fn(),
  listMcpServers: vi.fn(), setMcpServerEnabled: vi.fn(), testMcpServer: vi.fn(),
  avatarEnsureRoot: vi.fn(), avatarList: vi.fn(), avatarManifest: vi.fn(), avatarResolveAsset: vi.fn(),
  addMcpServer: vi.fn(), removeMcpServer: vi.fn(),
  startMcpOauth: vi.fn(), getMcpOauthFlow: vi.fn(), cancelMcpOauthFlow: vi.fn(),
  listMcpCatalog: vi.fn(), installMcpCatalogEntry: vi.fn(), getActionStatus: vi.fn(),
  profile: vi.fn(() => ({ name: "charlotte", source: "active-profile" as const })),
  event: (_event: { type: string; session_id?: string; payload?: unknown }) => {},
  close: () => {},
  wireMode: "legacy" as "legacy" | "canonical",
  ensureExplicitAttachments: vi.fn(async () => undefined),
}));
vi.mock("electron", () => ({ app: { getPath: () => "C:/temp/controller-gateway" }, nativeImage: { createFromBuffer: () => ({ isEmpty: () => false, getSize: () => ({ width: 1, height: 1 }), resize: () => ({ toJPEG: () => Buffer.from("thumbnail") }) }) } }));
vi.mock("./settings", async (original) => ({ ...await original<object>(), SettingsStore: class {
  load = mocks.load; save = mocks.save; saveWindowBounds = mocks.saveWindowBounds;
} }));
vi.mock("./profile-resolver", async (original) => ({ ...await original<object>(), HermesProfileResolver: class {
  resolveLocalProfile = mocks.profile;
  findRuntimeRoot = () => process.cwd();
} }));
vi.mock("./avatar-pack", () => ({ AvatarPackStore: class {
  constructor(readonly root: string) {}
  ensureRoot = mocks.avatarEnsureRoot;
  list = mocks.avatarList;
  manifest = mocks.avatarManifest;
  resolveAsset = mocks.avatarResolveAsset;
} }));
vi.mock("./transport/gateway-connection", () => ({ GatewayConnection: class {
  constructor(onEvent: typeof mocks.event, onClose: typeof mocks.close) {
    mocks.event = onEvent;
    mocks.close = onClose;
  }
  get wireMode() { return mocks.wireMode; }
  ensureExplicitAttachments = mocks.ensureExplicitAttachments;
  connect = mocks.connect; disconnect = mocks.disconnect;
  closeSocket = mocks.closeSocket;
  request = mocks.request;
  respondToServerRequest = mocks.respondToServerRequest;
  readImage = mocks.readImage;
  readFile = mocks.readFile;
  downloadFile = mocks.downloadFile;
  listProfiles = mocks.listProfiles;
  createProfile = mocks.createProfile;
  renameProfile = mocks.renameProfile;
  deleteProfile = mocks.deleteProfile;
  listToolsets = mocks.listToolsets;
  setToolsetEnabled = mocks.setToolsetEnabled;
  getToolsetConfig = mocks.getToolsetConfig;
  getToolsetModels = mocks.getToolsetModels;
  selectToolsetProvider = mocks.selectToolsetProvider;
  selectToolsetModel = mocks.selectToolsetModel;
  runToolsetPostSetup = mocks.runToolsetPostSetup;
  setToolsetEnv = mocks.setToolsetEnv;
  getEnvVars = mocks.getEnvVars;
  setEnvVar = mocks.setEnvVar;
  deleteEnvVar = mocks.deleteEnvVar;
  revealEnvVar = mocks.revealEnvVar;
  validateProviderCredential = mocks.validateProviderCredential;
  listOAuthProviders = mocks.listOAuthProviders;
  startOAuthLogin = mocks.startOAuthLogin;
  submitOAuthCode = mocks.submitOAuthCode;
  pollOAuthSession = mocks.pollOAuthSession;
  cancelOAuthSession = mocks.cancelOAuthSession;
  disconnectOAuthProvider = mocks.disconnectOAuthProvider;
  listCronJobs = mocks.listCronJobs;
  getApiSchema = mocks.getApiSchema;
  getCronJobRuns = mocks.getCronJobRuns;
  listSessionsRest = mocks.listSessionsRest;
  getSessionDetail = mocks.getSessionDetail;
  getSessionTimeline = mocks.getSessionTimeline;
  getSessionMessagesAround = mocks.getSessionMessagesAround;
  getSessionMessages = mocks.getSessionMessages;
  createCronJob = mocks.createCronJob;
  updateCronJob = mocks.updateCronJob;
  pauseCronJob = mocks.pauseCronJob;
  resumeCronJob = mocks.resumeCronJob;
  triggerCronJob = mocks.triggerCronJob;
  deleteCronJob = mocks.deleteCronJob;
  getCronDeliveryTargets = mocks.getCronDeliveryTargets;
  listProfileSkills = mocks.listProfileSkills;
  setProfileSkillEnabled = mocks.setProfileSkillEnabled;
  getSkillContent = mocks.getSkillContent;
  createSkill = mocks.createSkill;
  updateSkillContent = mocks.updateSkillContent;
  deleteSkillNode = mocks.deleteSkillNode;
  listSkillHubSources = mocks.listSkillHubSources;
  searchSkillHub = mocks.searchSkillHub;
  previewSkillHub = mocks.previewSkillHub;
  scanSkillHub = mocks.scanSkillHub;
  installSkillHub = mocks.installSkillHub;
  uninstallSkillHub = mocks.uninstallSkillHub;
  updateSkillsHub = mocks.updateSkillsHub;
  listMcpServers = mocks.listMcpServers;
  setMcpServerEnabled = mocks.setMcpServerEnabled;
  addMcpServer = mocks.addMcpServer;
  removeMcpServer = mocks.removeMcpServer;
  startMcpOauth = mocks.startMcpOauth;
  getMcpOauthFlow = mocks.getMcpOauthFlow;
  cancelMcpOauthFlow = mocks.cancelMcpOauthFlow;
  listMcpCatalog = mocks.listMcpCatalog;
  installMcpCatalogEntry = mocks.installMcpCatalogEntry;
  getActionStatus = mocks.getActionStatus;
  testMcpServer = mocks.testMcpServer;
} }));
import { AgentController } from "./controller";
import { resolveLocalGatewayTarget } from "./profile-resolver";
import { SurfaceEvents } from "./surface-events";
import type { SurfaceEvent } from "../shared/surface-state";

function fixtureLocalTarget() {
  return resolveLocalGatewayTarget(defaultSettings.connection, {
    resolveLocalProfile: mocks.profile, findRuntimeRoot: () => process.cwd(),
  });
}

it("reads toolsets from the current profile and projects only public configuration fields", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.toolsets.listToolsets({ ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.listToolsets).not.toHaveBeenCalled();
  const row = { name: "web", label: "Web", description: "Search", enabled: true, configured: false, tools: ["web_search", "web_search"], platform: "cli" };
  mocks.listToolsets.mockResolvedValueOnce([{ ...row, api_key: "private", config: { env: "private" }, available: true }]);
  await expect(controller.toolsets.listToolsets(target)).resolves.toEqual([{ ...row, tools: ["web_search"] }]);
  expect(mocks.listToolsets).toHaveBeenCalledWith(target.profileId);
  mocks.listToolsets.mockResolvedValueOnce([]);
  await expect(controller.toolsets.listToolsets(target)).resolves.toEqual([]);
  for (const invalid of [{ toolsets: [] }, [{ ...row, configured: undefined }], [{ ...row, tools: [3] }], [row, row]]) {
    mocks.listToolsets.mockResolvedValueOnce(invalid);
    await expect(controller.toolsets.listToolsets(target)).rejects.toThrow("응답 형식");
  }
  for (const status of [404, 405, 401, 403]) {
    mocks.listToolsets.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.toolsets.listToolsets(target)).rejects.toThrow(status === 404 || status === 405 ? "지원하지 않아" : "권한");
  }
  let finish!: (value: unknown) => void;
  mocks.listToolsets.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.toolsets.listToolsets(target), rejected = expect(pending).rejects.toThrow("연결이 바뀌었어");
  await controller.disconnect(); finish([row]); await rejected;
});

it("changes only the current profile toolset, reports post-setup, and guards stale or duplicate replies", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.toolsets.setToolsetEnabled("web", false, { ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.setToolsetEnabled).not.toHaveBeenCalled();

  mocks.setToolsetEnabled.mockResolvedValueOnce({
    ok: true, name: "web", enabled: false, platform: "cli", post_setup_started: "cua_driver",
  });
  await expect(controller.toolsets.setToolsetEnabled("web", false, target)).resolves.toEqual({
    ok: true, name: "web", enabled: false, platform: "cli", postSetupStarted: "cua_driver",
  });
  expect(mocks.setToolsetEnabled).toHaveBeenCalledWith("web", false, target.profileId);

  for (const invalid of [{ ok: true, name: "wrong", enabled: false }, { ok: true, name: "web", enabled: "false" }]) {
    mocks.setToolsetEnabled.mockResolvedValueOnce(invalid);
    await expect(controller.toolsets.setToolsetEnabled("web", false, target)).rejects.toThrow("응답 형식");
  }
  for (const [status, message] of [[404, "지원하지 않아"], [403, "변경할 권한"]] as const) {
    mocks.setToolsetEnabled.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.toolsets.setToolsetEnabled("web", false, target)).rejects.toThrow(message);
  }

  let finish!: (value: unknown) => void;
  mocks.setToolsetEnabled.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const changing = controller.toolsets.setToolsetEnabled("web", true, target);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await expect(controller.toolsets.setToolsetEnabled("web", false, target)).rejects.toThrow("도구 구성 변경");
  await controller.disconnect();
  finish({ ok: true, name: "web", enabled: true });
  await expect(changing).rejects.toThrow("연결이 바뀌었어");
});

it("reads a toolset config and projects only public provider fields, never env values", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.toolsets.getToolsetConfig("web", { ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.getToolsetConfig).not.toHaveBeenCalled();
  await expect(controller.toolsets.getToolsetConfig("  ", target)).rejects.toThrow("도구 이름");
  const provider = {
    name: "duckduckgo", badge: "기본", tag: "무료", is_active: true, status: "ready",
    env_vars: [{ key: "DDG_KEY", prompt: "DDG 키", url: "https://x", default: "d", is_set: true, value: "PRIVATE" }],
    post_setup: "ddgs-install", requires_nous_auth: false, web_backend: "ddg",
    capabilities: ["search"], secret_field: "PRIVATE",
  };
  mocks.getToolsetConfig.mockResolvedValueOnce({
    name: "web", has_category: true, active_provider: "duckduckgo",
    active_search_backend: "ddg", active_extract_backend: null, providers: [provider], internal: "PRIVATE",
  });
  await expect(controller.toolsets.getToolsetConfig("web", target)).resolves.toEqual({
    name: "web", hasCategory: true, activeProvider: "duckduckgo", activeSearchBackend: "ddg",
    activeExtractBackend: undefined,
    providers: [{
      name: "duckduckgo", badge: "기본", tag: "무료", isActive: true, status: "ready",
      envVars: [{ key: "DDG_KEY", prompt: "DDG 키", url: "https://x", default: "d", isSet: true }],
      postSetup: "ddgs-install", requiresNousAuth: false, webBackend: "ddg", capabilities: ["search"],
    }],
  });
  expect(mocks.getToolsetConfig).toHaveBeenCalledWith("web", target.profileId);
  mocks.getToolsetConfig.mockResolvedValueOnce({ name: "computer", has_category: false, providers: [] });
  await expect(controller.toolsets.getToolsetConfig("computer", target)).resolves.toEqual({
    name: "computer", hasCategory: false, providers: [],
    activeProvider: undefined, activeSearchBackend: undefined, activeExtractBackend: undefined,
  });
  for (const invalid of [{ name: "web", providers: [] }, { name: "web", has_category: true, providers: [{ name: "" }] },
    { name: "other", has_category: true, providers: [] },
    { name: "web", has_category: true, providers: [provider, provider] }]) {
    mocks.getToolsetConfig.mockResolvedValueOnce(invalid);
    await expect(controller.toolsets.getToolsetConfig("web", target)).rejects.toThrow("응답 형식");
  }
  for (const status of [405, 401, 400]) {
    mocks.getToolsetConfig.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.toolsets.getToolsetConfig("web", target)).rejects.toThrow(
      status === 405 ? "지원하지 않아" : status === 401 ? "권한" : "알지 못해");
  }
  let finish!: (value: unknown) => void;
  mocks.getToolsetConfig.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.toolsets.getToolsetConfig("web", target), rejected = expect(pending).rejects.toThrow("연결이 바뀌었어");
  await controller.disconnect(); finish({ name: "web", has_category: true, providers: [] }); await rejected;
});

it("reads a toolset model catalog and reports has_models false for catalog-less toolsets", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.toolsets.getToolsetModels("image_gen", undefined, { ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.getToolsetModels).not.toHaveBeenCalled();
  mocks.getToolsetModels.mockResolvedValueOnce({
    name: "image_gen", has_models: true, provider: "fal", plugin: "fal",
    models: [{ id: "fal/a", display: "Fast", speed: "fast", strengths: "cheap", price: "$", extra: "x" },
      { id: "fal/b" }],
    current: "fal/a", default: "fal/b",
  });
  await expect(controller.toolsets.getToolsetModels("image_gen", undefined, target)).resolves.toEqual({
    name: "image_gen", hasModels: true, provider: "fal", plugin: "fal",
    models: [{ id: "fal/a", display: "Fast", speed: "fast", strengths: "cheap", price: "$" },
      { id: "fal/b", display: "fal/b", speed: "", strengths: "", price: "" }],
    current: "fal/a", default: "fal/b",
  });
  expect(mocks.getToolsetModels).toHaveBeenCalledWith("image_gen", undefined, target.profileId);
  mocks.getToolsetModels.mockResolvedValueOnce({ name: "web", has_models: false, models: [], current: null, default: null });
  await expect(controller.toolsets.getToolsetModels("web", undefined, target)).resolves.toEqual({
    name: "web", hasModels: false, models: [],
    provider: undefined, plugin: undefined, current: undefined, default: undefined,
  });
  mocks.getToolsetModels.mockResolvedValueOnce({ name: "image_gen", has_models: true, models: [{ id: 3 }] });
  await expect(controller.toolsets.getToolsetModels("image_gen", undefined, target)).rejects.toThrow("응답 형식");
});

it("selects a provider with capability scope, surfaces needs_nous_auth, and guards duplicates", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.toolsets.selectToolsetProvider("web", "ddg", undefined, { ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.selectToolsetProvider).not.toHaveBeenCalled();
  await expect(controller.toolsets.selectToolsetProvider("web", "ddg", "bogus", target)).rejects.toThrow("capability");
  mocks.selectToolsetProvider.mockResolvedValueOnce({
    ok: true, name: "web", provider: "ddg", capability: "search", needs_nous_auth: true, feature: "web_search",
  });
  await expect(controller.toolsets.selectToolsetProvider("web", "ddg", "search", target)).resolves.toEqual({
    ok: true, name: "web", provider: "ddg", capability: "search", needsNousAuth: true, feature: "web_search",
  });
  expect(mocks.selectToolsetProvider).toHaveBeenCalledWith("web", "ddg", "search", target.profileId);
  mocks.selectToolsetProvider.mockResolvedValueOnce({ ok: true, name: "web", provider: "other" });
  await expect(controller.toolsets.selectToolsetProvider("web", "ddg", undefined, target)).rejects.toThrow("응답 형식");
  for (const [status, message] of [[405, "지원하지 않아"], [403, "권한"], [400, "거절"]] as const) {
    mocks.selectToolsetProvider.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.toolsets.selectToolsetProvider("web", "ddg", undefined, target)).rejects.toThrow(message);
  }
  let finish!: (value: unknown) => void;
  mocks.selectToolsetProvider.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const changing = controller.toolsets.selectToolsetProvider("web", "ddg", undefined, target);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await expect(controller.toolsets.selectToolsetProvider("web", "ddg", undefined, target)).rejects.toThrow("도구 구성 변경");
  await controller.disconnect();
  finish({ ok: true, name: "web", provider: "ddg" });
  await expect(changing).rejects.toThrow("연결이 바뀌었어");
});

it("selects a backend model, maps errors, and validates the echoed selection", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.toolsets.selectToolsetModel("image_gen", "fal/a", undefined, { ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.selectToolsetModel).not.toHaveBeenCalled();
  mocks.selectToolsetModel.mockResolvedValueOnce({ ok: true, name: "image_gen", model: "fal/a", plugin: "fal" });
  await expect(controller.toolsets.selectToolsetModel("image_gen", "fal/a", "fal", target)).resolves.toEqual({
    ok: true, name: "image_gen", model: "fal/a", plugin: "fal",
  });
  expect(mocks.selectToolsetModel).toHaveBeenCalledWith("image_gen", "fal/a", "fal", target.profileId);
  mocks.selectToolsetModel.mockResolvedValueOnce({ ok: true, name: "image_gen", model: "fal/other" });
  await expect(controller.toolsets.selectToolsetModel("image_gen", "fal/a", undefined, target)).rejects.toThrow("응답 형식");
  mocks.selectToolsetModel.mockRejectedValueOnce(new GatewayAuthError(400));
  await expect(controller.toolsets.selectToolsetModel("image_gen", "fal/a", undefined, target)).rejects.toThrow("거절");
});

it("spawns toolset post-setup as a background action and polls its status", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.toolsets.runToolsetPostSetup("browser", "camofox", { ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.runToolsetPostSetup).not.toHaveBeenCalled();
  mocks.runToolsetPostSetup.mockResolvedValueOnce({ ok: true, pid: 1234, name: "tools-post-setup", key: "camofox" });
  await expect(controller.toolsets.runToolsetPostSetup("browser", "camofox", target)).resolves.toEqual({
    ok: true, pid: 1234, name: "tools-post-setup", key: "camofox",
  });
  expect(mocks.runToolsetPostSetup).toHaveBeenCalledWith("browser", "camofox", target.profileId);
  mocks.runToolsetPostSetup.mockResolvedValueOnce({ ok: true, name: "other-action", key: "camofox" });
  await expect(controller.toolsets.runToolsetPostSetup("browser", "camofox", target)).rejects.toThrow("응답 형식");
  mocks.runToolsetPostSetup.mockRejectedValueOnce(new GatewayAuthError(400));
  await expect(controller.toolsets.runToolsetPostSetup("browser", "bogus", target)).rejects.toThrow("거절");

  mocks.getActionStatus.mockResolvedValueOnce({ name: "tools-post-setup", running: true, exit_code: null, pid: 1234 });
  await expect(controller.toolsets.getToolsetActionStatus(target)).resolves.toEqual({ name: "tools-post-setup", running: true, exitCode: null });
  mocks.getActionStatus.mockResolvedValueOnce({ name: "tools-post-setup", running: false, exit_code: 0 });
  await expect(controller.toolsets.getToolsetActionStatus(target)).resolves.toEqual({ name: "tools-post-setup", running: false, exitCode: 0 });
  mocks.getActionStatus.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.toolsets.getToolsetActionStatus(target)).resolves.toEqual({ name: "tools-post-setup", running: false, exitCode: null });
  await expect(controller.toolsets.getToolsetActionStatus({ ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
});

it("reads profile skills, projects only listed fields and rejects a changed connection", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.skills.listProfileSkills({ ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.listProfileSkills).not.toHaveBeenCalled();
  const row = { name: "web-search", description: "검색", enabled: true, category: "research", provenance: "hub" };
  mocks.listProfileSkills.mockResolvedValueOnce([{ ...row, usage: 7, path: "/skills/alpha/web-search", revoked: "security advisory" },
    { name: "local", description: "", enabled: false, category: null, provenance: null }]);
  await expect(controller.skills.listProfileSkills(target)).resolves.toEqual({
    skills: [{ ...row, path: "/skills/alpha/web-search", revoked: "security advisory" }, { name: "local", description: "", enabled: false }], skipped: 0,
  });
  expect(mocks.listProfileSkills).toHaveBeenCalledWith(target.profileId);
  mocks.listProfileSkills.mockResolvedValueOnce([
    { ...row, name: "dup-skill", path: "/skills/alpha/dup-skill" },
    { ...row, name: "dup-skill", path: "/skills/beta/dup-skill" },
  ]);
  await expect(controller.skills.listProfileSkills(target)).resolves.toEqual({
    skills: [
      { ...row, name: "dup-skill", path: "/skills/alpha/dup-skill" },
      { ...row, name: "dup-skill", path: "/skills/beta/dup-skill" },
    ],
    skipped: 0,
  });
  mocks.listProfileSkills.mockResolvedValueOnce([]);
  await expect(controller.skills.listProfileSkills(target)).resolves.toEqual({ skills: [], skipped: 0 });

  // 사용자·Hub가 쓴 frontmatter에서 나오는 값이라 어긋난 항목만 건너뛰고 나머지는 유지한다.
  mocks.listProfileSkills.mockResolvedValueOnce([{ ...row, name: "" }, { ...row, name: "dup" },
    { ...row, name: "dup" }, { ...row, name: "no-flag", enabled: undefined }, "broken"]);
  await expect(controller.skills.listProfileSkills(target)).resolves.toEqual({
    skills: [{ ...row, name: "dup" }], skipped: 4,
  });

  // 이름과 상태를 읽을 수 있으면 행을 남긴다. 설명·분류만 어긋난 항목은 건너뛴 수에 넣지 않는다.
  mocks.listProfileSkills.mockResolvedValueOnce([{ ...row, description: ["첫 줄", "둘째 줄"] },
    { ...row, name: "odd-category", category: 3, provenance: "" }]);
  await expect(controller.skills.listProfileSkills(target)).resolves.toEqual({
    skills: [{ ...row, description: "" },
      { name: "odd-category", description: row.description, enabled: row.enabled }], skipped: 0,
  });
  mocks.listProfileSkills.mockResolvedValueOnce({ skills: [] });
  await expect(controller.skills.listProfileSkills(target)).rejects.toThrow("응답 형식");
  for (const status of [404, 405, 401, 403]) {
    mocks.listProfileSkills.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.skills.listProfileSkills(target)).rejects.toThrow(status === 404 || status === 405 ? "지원하지 않아" : "권한");
  }
  let finish!: (value: unknown) => void;
  mocks.listProfileSkills.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.skills.listProfileSkills(target), rejected = expect(pending).rejects.toThrow("연결이 바뀌었어");
  await controller.disconnect(); finish([row]); await rejected;
});

it("changes only the current profile skill and guards stale or duplicate replies", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.skills.setProfileSkillEnabled("web-search", false, { ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
  expect(mocks.setProfileSkillEnabled).not.toHaveBeenCalled();

  mocks.setProfileSkillEnabled.mockResolvedValueOnce({ ok: true, name: "web-search", enabled: false });
  await expect(controller.skills.setProfileSkillEnabled("web-search", false, target))
    .resolves.toEqual({ ok: true, name: "web-search", enabled: false });
  expect(mocks.setProfileSkillEnabled).toHaveBeenCalledWith("web-search", false, target.profileId);

  for (const invalid of [{ ok: true, name: "other", enabled: false }, { ok: true, name: "web-search", enabled: "false" },
    { ok: false, name: "web-search", enabled: false }]) {
    mocks.setProfileSkillEnabled.mockResolvedValueOnce(invalid);
    await expect(controller.skills.setProfileSkillEnabled("web-search", false, target)).rejects.toThrow("응답 형식");
  }
  for (const [status, message] of [[405, "지원하지 않아"], [401, "변경할 권한"], [409, "변경할 수 없어요"], [422, "거절했어요"]] as const) {
    mocks.setProfileSkillEnabled.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.skills.setProfileSkillEnabled("web-search", false, target)).rejects.toThrow(message);
  }
  mocks.setProfileSkillEnabled.mockResolvedValueOnce({ ok: true, name: "dup-skill", enabled: false });
  await controller.skills.setProfileSkillEnabled("dup-skill", false, target, "/skills/beta/dup-skill");
  expect(mocks.setProfileSkillEnabled).toHaveBeenLastCalledWith("dup-skill", false, target.profileId, "/skills/beta/dup-skill");
  mocks.setProfileSkillEnabled.mockRejectedValueOnce(new GatewayAuthError(409, "skill revoked"));
  await expect(controller.skills.setProfileSkillEnabled("dup-skill", true, target, "/skills/beta/dup-skill")).rejects.toThrow("skill revoked");

  let finish!: (value: unknown) => void;
  mocks.setProfileSkillEnabled.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const changing = controller.skills.setProfileSkillEnabled("web-search", true, target);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await expect(controller.skills.setProfileSkillEnabled("web-search", false, target)).rejects.toThrow("스킬 설정 변경");
  await controller.disconnect();
  finish({ ok: true, name: "web-search", enabled: true });
  await expect(changing).rejects.toThrow("연결이 바뀌었어");
});

it("returns skill body only when the echoed name matches the requested one", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.skills.getSkillContent("", target)).rejects.toThrow("스킬 이름");
  await expect(controller.skills.getSkillContent("web-search", { ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
  expect(mocks.getSkillContent).not.toHaveBeenCalled();

  mocks.getSkillContent.mockResolvedValueOnce({ name: "web-search", content: "# hi", path: "/srv/skills/web-search/SKILL.md" });
  await expect(controller.skills.getSkillContent("web-search", target))
    .resolves.toEqual({ name: "web-search", content: "# hi", path: "/srv/skills/web-search/SKILL.md" });
  expect(mocks.getSkillContent).toHaveBeenCalledWith("web-search", target.profileId);

  // 다른 이름·비문자열 본문은 요청한 대상이 아니므로 버린다.
  for (const invalid of [{ name: "other", content: "# hi" }, { name: "web-search" }, { name: "web-search", content: 42 }]) {
    mocks.getSkillContent.mockResolvedValueOnce(invalid);
    await expect(controller.skills.getSkillContent("web-search", target)).rejects.toThrow("응답 형식");
  }
  mocks.getSkillContent.mockResolvedValueOnce({ name: "web-search", content: "" });
  await expect(controller.skills.getSkillContent("web-search", target)).resolves.toEqual({ name: "web-search", content: "" });

  for (const [status, message] of [[404, "찾지 못했어"], [405, "지원하지 않아"], [401, "권한"], [409, "특정하지 못했어요"], [422, "거절했어요"]] as const) {
    mocks.getSkillContent.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.skills.getSkillContent("web-search", target)).rejects.toThrow(message);
  }
  mocks.getSkillContent.mockResolvedValueOnce({ name: "dup-skill", content: "# beta", path: "/skills/beta/dup-skill/SKILL.md" });
  await expect(controller.skills.getSkillContent("dup-skill", target, "/skills/beta/dup-skill"))
    .resolves.toEqual({ name: "dup-skill", content: "# beta", path: "/skills/beta/dup-skill/SKILL.md" });
  expect(mocks.getSkillContent).toHaveBeenLastCalledWith("dup-skill", target.profileId, "/skills/beta/dup-skill");
  mocks.getSkillContent.mockRejectedValueOnce(new GatewayAuthError(409, "multiple matches"));
  await expect(controller.skills.getSkillContent("dup-skill", target)).rejects.toThrow("multiple matches");

  let finish!: (value: unknown) => void;
  mocks.getSkillContent.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.skills.getSkillContent("web-search", target);
  await controller.disconnect();
  finish({ name: "web-search", content: "# hi" });
  await expect(pending).rejects.toThrow("연결이 바뀌었어");
});

it("creates a skill through the server write path and reports lint advisories", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.skills.createProfileSkill("", "body", undefined, target)).rejects.toThrow("스킬 이름");
  await expect(controller.skills.createProfileSkill("s", "", undefined, target)).rejects.toThrow("본문");
  await expect(controller.skills.createProfileSkill("s", "body", undefined, { ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
  expect(mocks.createSkill).not.toHaveBeenCalled();

  mocks.createSkill.mockResolvedValueOnce({
    success: true, message: "Skill 's' created.", path: "custom/s",
    lint_warnings: [{ severity: "warn", rule: "desc", message: "description too long" }],
  });
  await expect(controller.skills.createProfileSkill("s", "body", "cat", target))
    .resolves.toEqual({ ok: true, name: "s", message: "Skill 's' created.", path: "custom/s", lintWarnings: ["description too long"] });
  expect(mocks.createSkill).toHaveBeenCalledWith("s", "body", "cat", target.profileId);

  for (const invalid of [{ success: false }, { success: true }, { success: true, message: 1 }]) {
    mocks.createSkill.mockResolvedValueOnce(invalid);
    await expect(controller.skills.createProfileSkill("s", "body", undefined, target)).rejects.toThrow("응답 형식");
  }
  for (const [status, message] of [[405, "지원하지 않아"], [403, "권한"], [400, "거절했어요"]] as const) {
    mocks.createSkill.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.skills.createProfileSkill("s", "body", undefined, target)).rejects.toThrow(message);
  }

  let finish!: (value: unknown) => void;
  mocks.createSkill.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.skills.createProfileSkill("s", "body", undefined, target);
  await controller.disconnect();
  finish({ success: true, message: "ok" });
  await expect(pending).rejects.toThrow("연결이 바뀌었어");
});

it("rewrites skill content and maps server validation/not-found errors", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.skills.updateProfileSkillContent("", "body", target)).rejects.toThrow("스킬 이름");
  await expect(controller.skills.updateProfileSkillContent("s", "", target)).rejects.toThrow("본문");
  await expect(controller.skills.updateProfileSkillContent("s", "body", { ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
  expect(mocks.updateSkillContent).not.toHaveBeenCalled();

  mocks.updateSkillContent.mockResolvedValueOnce({ success: true, message: "Skill 's' updated (full rewrite).", path: "/srv/skills/s" });
  await expect(controller.skills.updateProfileSkillContent("s", "body", target))
    .resolves.toEqual({ ok: true, name: "s", message: "Skill 's' updated (full rewrite).", path: "/srv/skills/s" });
  expect(mocks.updateSkillContent).toHaveBeenCalledWith("s", "body", target.profileId);

  for (const [status, message] of [[404, "찾지 못했어"], [405, "지원하지 않아"], [401, "권한"], [409, "저장할 수 없어요"], [422, "거절했어요"]] as const) {
    mocks.updateSkillContent.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.skills.updateProfileSkillContent("s", "body", target)).rejects.toThrow(message);
  }
  mocks.updateSkillContent.mockResolvedValueOnce({ success: true, message: "updated", path: "/skills/beta/dup-skill" });
  await controller.skills.updateProfileSkillContent("dup-skill", "body", target, "/skills/beta/dup-skill");
  expect(mocks.updateSkillContent).toHaveBeenLastCalledWith("dup-skill", "body", target.profileId, "/skills/beta/dup-skill");
  mocks.updateSkillContent.mockRejectedValueOnce(new GatewayAuthError(409, "ambiguous target"));
  await expect(controller.skills.updateProfileSkillContent("dup-skill", "body", target)).rejects.toThrow("ambiguous target");
});

it("deletes a skill via the archive path and surfaces refusals", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.skills.deleteProfileSkill("", target)).rejects.toThrow("스킬 이름");
  await expect(controller.skills.deleteProfileSkill("s", { ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
  expect(mocks.deleteSkillNode).not.toHaveBeenCalled();

  mocks.deleteSkillNode.mockResolvedValueOnce({ ok: true, message: "archived 's' — restore with: hermes curator restore s" });
  await expect(controller.skills.deleteProfileSkill("s", target))
    .resolves.toEqual({ ok: true, name: "s", message: "archived 's' — restore with: hermes curator restore s" });
  expect(mocks.deleteSkillNode).toHaveBeenCalledWith("s", target.profileId);

  for (const invalid of [{ ok: false }, { ok: true }, { ok: true, message: 7 }]) {
    mocks.deleteSkillNode.mockResolvedValueOnce(invalid);
    await expect(controller.skills.deleteProfileSkill("s", target)).rejects.toThrow("응답 형식");
  }
  // pinned·bundled·hub-installed·외부 경로 거부는 서버가 400으로 보낸다.
  for (const [status, message] of [[404, "찾지 못했어"], [405, "지원하지 않아"], [403, "권한"], [409, "삭제할 수 없어요"], [400, "거절했어요"]] as const) {
    mocks.deleteSkillNode.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.skills.deleteProfileSkill("s", target)).rejects.toThrow(message);
  }
  mocks.deleteSkillNode.mockRejectedValueOnce(new GatewayAuthError(409, "multiple skill paths"));
  await expect(controller.skills.deleteProfileSkill("s", target)).rejects.toThrow("multiple skill paths");
  mocks.deleteSkillNode.mockRejectedValueOnce(new GatewayAuthError(400, "hub-installed skill"));
  await expect(controller.skills.deleteProfileSkill("s", target)).rejects.toThrow("hub-installed skill");
});

it("lists hub sources with featured items and installed markers, and drops stale reads", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.skills.listSkillHubSources({ ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
  expect(mocks.listSkillHubSources).not.toHaveBeenCalled();

  mocks.listSkillHubSources.mockResolvedValueOnce({
    sources: [
      { id: "hermes-index", label: "Hermes Index", searchable: false, available: true },
      { id: "github", label: "GitHub", searchable: true, rate_limited: true },
      { id: "", label: "skip" }, "junk",
    ],
    index_available: true,
    featured: [
      { name: "pdf", description: "PDF", source: "official", identifier: "official:pdf", trust_level: "builtin", repo: "o/r", tags: ["doc"] },
      { name: "", identifier: "x" }, { identifier: "no-name" },
    ],
    installed: { "official:pdf": { name: "pdf", scan_verdict: "safe" }, "hub:no-name": {} },
  });
  await expect(controller.skills.listSkillHubSources(target)).resolves.toEqual({
    sources: [
      { id: "hermes-index", label: "Hermes Index", searchable: false, available: true },
      { id: "github", label: "GitHub", searchable: true, rateLimited: true },
    ],
    indexAvailable: true,
    featured: [{ name: "pdf", description: "PDF", source: "official", identifier: "official:pdf", trustLevel: "builtin", repo: "o/r", tags: ["doc"] }],
    installed: [{ identifier: "official:pdf", name: "pdf" }, { identifier: "hub:no-name" }],
  });
  expect(mocks.listSkillHubSources).toHaveBeenCalledWith(target.profileId);

  for (const [status, message] of [[404, "지원하지 않아"], [403, "권한"]] as const) {
    mocks.listSkillHubSources.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.skills.listSkillHubSources(target)).rejects.toThrow(message);
  }
  mocks.listSkillHubSources.mockRejectedValueOnce(new Error("boom"));
  await expect(controller.skills.listSkillHubSources(target)).rejects.toThrow("불러오지 못했어");

  let finish!: (value: unknown) => void;
  mocks.listSkillHubSources.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.skills.listSkillHubSources(target);
  await controller.disconnect();
  finish({ sources: [] });
  await expect(pending).rejects.toThrow("연결이 바뀌었어");
});

it("searches the hub without installing and maps counts, timeouts and installed markers", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.skills.searchSkillHub("  ", target)).rejects.toThrow("검색어");
  await expect(controller.skills.searchSkillHub("q", { ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.searchSkillHub).not.toHaveBeenCalled();

  mocks.searchSkillHub.mockResolvedValueOnce({
    results: [
      { name: "pdf", description: "PDF", source: "official", identifier: "official:pdf", trust_level: "builtin", repo: null, tags: [] },
      { name: "x", identifier: "" }, "junk",
    ],
    source_counts: { github: 3, "skills-sh": 1, bad: "x" },
    timed_out: ["github"],
    installed: { "official:pdf": {} },
  });
  await expect(controller.skills.searchSkillHub(" pdf ", target)).resolves.toEqual({
    results: [{ name: "pdf", description: "PDF", source: "official", identifier: "official:pdf", trustLevel: "builtin", tags: [] }],
    sourceCounts: { github: 3, "skills-sh": 1 },
    timedOut: ["github"],
    installed: [{ identifier: "official:pdf" }],
  });
  expect(mocks.searchSkillHub).toHaveBeenCalledWith("pdf", target.profileId);

  for (const [status, message] of [[405, "지원하지 않아"], [401, "권한"], [400, "거절했어요"]] as const) {
    mocks.searchSkillHub.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.skills.searchSkillHub("pdf", target)).rejects.toThrow(message);
  }
  mocks.searchSkillHub.mockRejectedValueOnce(new GatewayAuthError(400, "unsupported source"));
  await expect(controller.skills.searchSkillHub("pdf", target)).rejects.toThrow("unsupported source");
  mocks.searchSkillHub.mockRejectedValueOnce(new Error("timeout"));
  await expect(controller.skills.searchSkillHub("pdf", target)).rejects.toThrow("완료하지 못했어");
});

it("previews a hub skill read-only and requires the echoed identifier to match", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.skills.previewSkillHub(" ", target)).rejects.toThrow("식별자");
  await expect(controller.skills.previewSkillHub("x", { ...target, baseUrl: "http://other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.previewSkillHub).not.toHaveBeenCalled();

  mocks.previewSkillHub.mockResolvedValueOnce({
    name: "pdf", description: "PDF", source: "official", identifier: "official:pdf",
    trust_level: "builtin", repo: "o/r", tags: ["doc"], skill_md: "# md", files: ["SKILL.md", "ref.py"],
  });
  await expect(controller.skills.previewSkillHub("official:pdf", target)).resolves.toEqual({
    name: "pdf", description: "PDF", source: "official", identifier: "official:pdf",
    trustLevel: "builtin", repo: "o/r", tags: ["doc"], skillMd: "# md", files: ["SKILL.md", "ref.py"],
  });
  expect(mocks.previewSkillHub).toHaveBeenCalledWith("official:pdf", target.profileId);

  // 다른 식별자가 돌아오면 요청한 대상이 아니므로 버린다.
  mocks.previewSkillHub.mockResolvedValueOnce({ identifier: "other:one", skill_md: "# x" });
  await expect(controller.skills.previewSkillHub("official:pdf", target)).rejects.toThrow("응답 형식");
  mocks.previewSkillHub.mockResolvedValueOnce({ identifier: "official:pdf" });
  await expect(controller.skills.previewSkillHub("official:pdf", target)).rejects.toThrow("응답 형식");

  for (const [status, message] of [[404, "찾지 못했어"], [405, "지원하지 않아"], [403, "권한"], [409, "철회된 스킬"], [400, "거절했어요"]] as const) {
    mocks.previewSkillHub.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.skills.previewSkillHub("official:pdf", target)).rejects.toThrow(message);
  }
  mocks.previewSkillHub.mockRejectedValueOnce(new GatewayAuthError(409, "revoked by registry"));
  await expect(controller.skills.previewSkillHub("official:pdf", target)).rejects.toThrow("revoked by registry");
});

it("scans a hub skill without installing and maps verdict, policy and findings", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.skills.scanSkillHub("", target)).rejects.toThrow("식별자");
  expect(mocks.scanSkillHub).not.toHaveBeenCalled();

  mocks.scanSkillHub.mockResolvedValueOnce({
    name: "pdf", identifier: "official:pdf", source: "official", trust_level: "builtin",
    verdict: "clean", summary: "no findings", policy: "allow", policy_reason: "no findings",
    findings: [
      { severity: "low", category: "style", file: "SKILL.md", line: 3, description: "note" },
      { severity: "", description: "drop" }, "junk",
    ],
    severity_counts: { low: 1, critical: 0, bad: "x" },
    tier1: null,
  });
  await expect(controller.skills.scanSkillHub("official:pdf", target)).resolves.toEqual({
    name: "pdf", identifier: "official:pdf", source: "official", trustLevel: "builtin",
    verdict: "clean", summary: "no findings", policy: "allow", policyReason: "no findings",
    findings: [{ severity: "low", category: "style", file: "SKILL.md", line: 3, description: "note" }],
    severityCounts: { low: 1, critical: 0 },
  });
  expect(mocks.scanSkillHub).toHaveBeenCalledWith("official:pdf", target.profileId);

  mocks.scanSkillHub.mockResolvedValueOnce({ identifier: "other", verdict: "clean", policy: "allow" });
  await expect(controller.skills.scanSkillHub("official:pdf", target)).rejects.toThrow("응답 형식");
  for (const [status, message] of [[404, "찾지 못했어"], [405, "지원하지 않아"], [401, "권한"], [409, "철회된 스킬"]] as const) {
    mocks.scanSkillHub.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.skills.scanSkillHub("official:pdf", target)).rejects.toThrow(message);
  }
  mocks.scanSkillHub.mockRejectedValueOnce(new GatewayAuthError(409, "revoked scan"));
  await expect(controller.skills.scanSkillHub("official:pdf", target)).rejects.toThrow("revoked scan");

  let finish!: (value: unknown) => void;
  mocks.scanSkillHub.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.skills.scanSkillHub("official:pdf", target);
  await controller.disconnect();
  finish({ identifier: "official:pdf", verdict: "clean", policy: "allow" });
  await expect(pending).rejects.toThrow("연결이 바뀌었어");
});

it("accepts hub install/uninstall/update as background actions and keeps the target pinned", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.skills.installSkillHub(" ", target)).rejects.toThrow("식별자");
  await expect(controller.skills.uninstallSkillHub(" ", target)).rejects.toThrow("이름");
  await expect(controller.skills.installSkillHub("x", { ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  await expect(controller.skills.uninstallSkillHub("x", { ...target, baseUrl: "http://other" })).rejects.toThrow("서버와 프로필");
  await expect(controller.skills.updateSkillsHub({ ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.installSkillHub).not.toHaveBeenCalled();

  mocks.installSkillHub.mockResolvedValueOnce({ ok: true, pid: 123, name: "skills-install-pdf-abcd1234" });
  await expect(controller.skills.installSkillHub("official:pdf", target))
    .resolves.toEqual({ action: "skills-install-pdf-abcd1234" });
  expect(mocks.installSkillHub).toHaveBeenCalledWith("official:pdf", target.profileId);

  mocks.uninstallSkillHub.mockResolvedValueOnce({ ok: true, pid: 9, name: "skills-uninstall-pdf-abcd1234" });
  await expect(controller.skills.uninstallSkillHub("pdf", target))
    .resolves.toEqual({ action: "skills-uninstall-pdf-abcd1234" });
  expect(mocks.uninstallSkillHub).toHaveBeenCalledWith("pdf", target.profileId);

  mocks.updateSkillsHub.mockResolvedValueOnce({ ok: true, pid: 7, name: "skills-update" });
  await expect(controller.skills.updateSkillsHub(target)).resolves.toEqual({ action: "skills-update" });
  expect(mocks.updateSkillsHub).toHaveBeenCalledWith(target.profileId);

  // 접수 응답의 이름이 기대한 작업 접두사가 아니면 폴링 대상으로 채택하지 않는다.
  for (const bad of [{ ok: true, name: "mcp-install-x" }, { ok: false, name: "skills-install-x" }, { name: "skills-install-x" }]) {
    mocks.installSkillHub.mockResolvedValueOnce(bad);
    await expect(controller.skills.installSkillHub("official:pdf", target)).rejects.toThrow("응답 형식");
  }
  for (const [status, message] of [[404, "지원하지 않아"], [403, "권한"], [409, "철회된 스킬"], [400, "거절했어요"]] as const) {
    mocks.installSkillHub.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.skills.installSkillHub("official:pdf", target)).rejects.toThrow(message);
  }
  mocks.installSkillHub.mockRejectedValueOnce(new GatewayAuthError(409, "revoked install"));
  await expect(controller.skills.installSkillHub("official:pdf", target)).rejects.toThrow("revoked install");

  let finish!: (value: unknown) => void;
  mocks.installSkillHub.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.skills.installSkillHub("official:pdf", target);
  await controller.disconnect();
  finish({ ok: true, pid: 1, name: "skills-install-x-y" });
  await expect(pending).rejects.toThrow("연결이 바뀌었어");
});

it("reads skill hub action status only for skills-* names and maps exit codes", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.skills.getSkillHubActionStatus("mcp-install-x", target)).rejects.toThrow("작업 이름");
  await expect(controller.skills.getSkillHubActionStatus("skills-install-x", { ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
  expect(mocks.getActionStatus).not.toHaveBeenCalled();

  mocks.getActionStatus.mockResolvedValueOnce({ name: "skills-install-pdf-1", running: true, exit_code: null });
  await expect(controller.skills.getSkillHubActionStatus("skills-install-pdf-1", target))
    .resolves.toEqual({ name: "skills-install-pdf-1", running: true, exitCode: null });
  mocks.getActionStatus.mockResolvedValueOnce({ name: "skills-update", running: false, exit_code: 0 });
  await expect(controller.skills.getSkillHubActionStatus("skills-update", target))
    .resolves.toEqual({ name: "skills-update", running: false, exitCode: 0 });
  mocks.getActionStatus.mockResolvedValueOnce({ name: "skills-uninstall-pdf-1", running: false, exit_code: 1 });
  await expect(controller.skills.getSkillHubActionStatus("skills-uninstall-pdf-1", target))
    .resolves.toEqual({ name: "skills-uninstall-pdf-1", running: false, exitCode: 1 });

  // 알 수 없는 action(404)은 오류가 아니라 종료·코드 없음으로 돌린다.
  mocks.getActionStatus.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.skills.getSkillHubActionStatus("skills-install-gone-1", target))
    .resolves.toEqual({ name: "skills-install-gone-1", running: false, exitCode: null });

  mocks.getActionStatus.mockResolvedValueOnce({ name: "other", running: false });
  await expect(controller.skills.getSkillHubActionStatus("skills-install-pdf-1", target)).rejects.toThrow("응답 형식");
});

it("reads MCP servers, drops connection settings and rejects a changed connection", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.mcp.listMcpServers({ ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.listMcpServers).not.toHaveBeenCalled();

  // 서버는 url·command·args·env도 함께 돌려준다. 목록·활성화에 필요한 값만 남긴다.
  // tools는 배열이 아니라 include/exclude 매핑이며 항목은 이름 또는 fnmatch glob이다.
  mocks.listMcpServers.mockResolvedValueOnce({ servers: [{
    name: "files", transport: "stdio", enabled: true, auth: null,
    tools: { include: ["read_file", "read_file", "list_*"] },
    url: null, command: "npx", args: ["-y", "server", "--token=secret"], env: { API_KEY: "sk-***" },
  }, { name: "web", transport: "http", enabled: false, auth: "oauth",
    tools: { exclude: ["delete_*"] }, url: "https://mcp.example", command: null, args: [], env: {} },
  { name: "plain", transport: "http", enabled: true, auth: null, tools: null }] });
  await expect(controller.mcp.listMcpServers(target)).resolves.toEqual({ servers: [
    { name: "files", transport: "stdio", enabled: true, toolFilter: { include: ["read_file", "list_*"] } },
    { name: "web", transport: "http", enabled: false, auth: "oauth", toolFilter: { exclude: ["delete_*"] } },
    { name: "plain", transport: "http", enabled: true },
  ], skipped: 0 });
  expect(mocks.listMcpServers).toHaveBeenCalledWith(target.profileId);

  // 값 해석은 런타임 `_normalize_name_filter`를 따른다. 문자열 하나도 패턴 하나이고, 배열
  // 항목은 비문자열이어도 패턴으로 남는다. 앱이 더 엄격히 걸러 비우면 도구를 제한한 서버가
  // "필터 없음"으로 반대 표시된다. 서버가 필터로 보지 않는 것은 빈 배열과 그 외 타입이다.
  // `tools` 자체가 비어 있지 않은 비매핑이면 서버는 필터가 없는 게 아니라 AttributeError로
  // 그 서버의 도구를 0개 등록한다. falsy 비매핑은 `or {}`로 대체돼 정상적으로 필터가 없다.
  // 앱은 런타임 연결 상태를 표시하지 않으므로 둘 다 필터 없음으로 둔다.
  mocks.listMcpServers.mockResolvedValueOnce({ servers: [
    { name: "both", transport: "http", enabled: true, tools: { include: ["a"], exclude: ["b"] } },
    { name: "scalar", transport: "http", enabled: true, tools: { include: "read_*" } },
    { name: "scalar-both", transport: "http", enabled: true, tools: { include: "read_*", exclude: ["delete_all"] } },
    { name: "blocking", transport: "http", enabled: true, tools: { include: [123] } },
    { name: "blank", transport: "http", enabled: true, tools: { include: [""] } },
    { name: "blank-scalar", transport: "http", enabled: true, tools: { include: "" } },
    { name: "exclude-scalar", transport: "http", enabled: true, tools: { exclude: "delete_*" } },
    { name: "empty", transport: "http", enabled: true, tools: { include: [], exclude: [] } },
    { name: "noisy", transport: "http", enabled: true, tools: { include: [3, "", "ok", "ok"] } },
    { name: "typed", transport: "http", enabled: true, tools: { include: [null, true, 1.5, {}] } },
    { name: "legacy-array", transport: "http", enabled: true, tools: ["read_file"] },
    { name: "legacy-string", transport: "http", enabled: true, tools: "read_file" },
    { name: "falsy-array", transport: "http", enabled: true, tools: [] },
    { name: "falsy-string", transport: "http", enabled: true, tools: "" },
    { name: "exclude-coerced", transport: "http", enabled: true, tools: { include: ["a"], exclude: [1.5] } },
    { name: "int-only", transport: "http", enabled: true, tools: { include: [7, -8] } },
    { name: "integral-floats", transport: "http", enabled: true,
      tools: JSON.parse('{"include":[1.0,-0.0]}') },
    { name: "odd-type", transport: "http", enabled: true, tools: { include: 7 } },
    { name: "object-scalar", transport: "http", enabled: true, tools: { include: {} } },
  ] });
  await expect(controller.mcp.listMcpServers(target)).resolves.toEqual({ servers: [
    { name: "both", transport: "http", enabled: true, toolFilter: { include: ["a"], exclude: ["b"] } },
    { name: "scalar", transport: "http", enabled: true, toolFilter: { include: ["read_*"] } },
    { name: "scalar-both", transport: "http", enabled: true,
      toolFilter: { include: ["read_*"], exclude: ["delete_all"] } },
    { name: "blocking", transport: "http", enabled: true, toolFilter: { include: ["123"], coerced: true } },
    { name: "blank", transport: "http", enabled: true, toolFilter: { include: [""] } },
    { name: "blank-scalar", transport: "http", enabled: true, toolFilter: { include: [""] } },
    { name: "exclude-scalar", transport: "http", enabled: true, toolFilter: { exclude: ["delete_*"] } },
    { name: "empty", transport: "http", enabled: true },
    { name: "noisy", transport: "http", enabled: true, toolFilter: { include: ["3", "", "ok"], coerced: true } },
    { name: "typed", transport: "http", enabled: true,
      toolFilter: { include: ["null", "true", "1.5", "[object Object]"], coerced: true } },
    { name: "legacy-array", transport: "http", enabled: true },
    { name: "legacy-string", transport: "http", enabled: true },
    { name: "falsy-array", transport: "http", enabled: true },
    { name: "falsy-string", transport: "http", enabled: true },
    // 화면에는 include만 나오므로 exclude에만 있는 변환은 경고를 붙이지 않는다.
    { name: "exclude-coerced", transport: "http", enabled: true,
      toolFilter: { include: ["a"], exclude: ["1.5"] } },
    // JSON 숫자의 원래 표기는 복원할 수 없으므로 정수로 읽힌 값에도 변환을 표시한다.
    { name: "int-only", transport: "http", enabled: true, toolFilter: { include: ["7", "-8"], coerced: true } },
    { name: "integral-floats", transport: "http", enabled: true,
      toolFilter: { include: ["1", "0"], coerced: true } },
    { name: "odd-type", transport: "http", enabled: true },
    { name: "object-scalar", transport: "http", enabled: true },
  ], skipped: 0 });

  mocks.listMcpServers.mockResolvedValueOnce({ servers: [] });
  await expect(controller.mcp.listMcpServers(target)).resolves.toEqual({ servers: [], skipped: 0 });

  // 이름·활성화 상태를 읽지 못한 항목만 건너뛰고, 전송 방식이 없으면 unknown으로 표시한다.
  mocks.listMcpServers.mockResolvedValueOnce({ servers: [{ name: "", transport: "http", enabled: true },
    { name: "dup", transport: "http", enabled: true }, { name: "dup", transport: "http", enabled: false },
    { name: "no-flag", transport: "http" }, "broken",
    { name: "odd", transport: 3, enabled: true, tools: { exclude: ["x"] } }] });
  await expect(controller.mcp.listMcpServers(target)).resolves.toEqual({ servers: [
    { name: "dup", transport: "http", enabled: true },
    { name: "odd", transport: "unknown", enabled: true, toolFilter: { exclude: ["x"] } },
  ], skipped: 4 });

  for (const invalid of [[], { servers: {} }, { items: [] }]) {
    mocks.listMcpServers.mockResolvedValueOnce(invalid);
    await expect(controller.mcp.listMcpServers(target)).rejects.toThrow("응답 형식");
  }
  for (const status of [404, 405, 401, 403]) {
    mocks.listMcpServers.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.mcp.listMcpServers(target)).rejects.toThrow(status === 404 || status === 405 ? "지원하지 않아" : "권한");
  }
  let finish!: (value: unknown) => void;
  mocks.listMcpServers.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.mcp.listMcpServers(target), rejected = expect(pending).rejects.toThrow("연결이 바뀌었어");
  await controller.disconnect(); finish({ servers: [] }); await rejected;
});

it("changes only the current profile MCP server and guards stale or duplicate replies", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.mcp.setMcpServerEnabled("files", false, { ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
  expect(mocks.setMcpServerEnabled).not.toHaveBeenCalled();

  mocks.setMcpServerEnabled.mockResolvedValueOnce({ ok: true, name: "files", enabled: false });
  await expect(controller.mcp.setMcpServerEnabled("files", false, target))
    .resolves.toEqual({ ok: true, name: "files", enabled: false });
  expect(mocks.setMcpServerEnabled).toHaveBeenCalledWith("files", false, target.profileId);

  for (const invalid of [{ ok: true, name: "other", enabled: false }, { ok: true, name: "files", enabled: "false" },
    { ok: false, name: "files", enabled: false }]) {
    mocks.setMcpServerEnabled.mockResolvedValueOnce(invalid);
    await expect(controller.mcp.setMcpServerEnabled("files", false, target)).rejects.toThrow("응답 형식");
  }
  for (const [status, message] of [[405, "지원하지 않아"], [404, "찾지 못했어"], [401, "변경할 권한"],
    [422, "거절했어요"]] as const) {
    mocks.setMcpServerEnabled.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.mcp.setMcpServerEnabled("files", false, target)).rejects.toThrow(message);
  }

  let finish!: (value: unknown) => void;
  mocks.setMcpServerEnabled.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const changing = controller.mcp.setMcpServerEnabled("files", true, target);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await expect(controller.mcp.setMcpServerEnabled("files", false, target)).rejects.toThrow("MCP 서버 변경");
  await controller.disconnect();
  finish({ ok: true, name: "files", enabled: true });
  await expect(changing).rejects.toThrow("연결이 바뀌었어");
});

it("adds an MCP server with the official create shape and maps conflict/rejection", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.mcp.addMcpServer({ name: "files", transport: "stdio", command: "npx" },
    { ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.addMcpServer).not.toHaveBeenCalled();

  mocks.addMcpServer.mockResolvedValueOnce({ name: "files", transport: "stdio", enabled: true });
  await expect(controller.mcp.addMcpServer(
    { name: "files", transport: "stdio", command: "npx", args: ["-y", "srv"], env: { K: "v" } }, target))
    .resolves.toEqual({ ok: true, name: "files" });
  expect(mocks.addMcpServer).toHaveBeenCalledWith(
    { name: "files", command: "npx", args: ["-y", "srv"], env: { K: "v" } }, target.profileId);

  mocks.addMcpServer.mockResolvedValueOnce({ name: "files", transport: "http", enabled: true });
  await expect(controller.mcp.addMcpServer(
    { name: "files", transport: "http", url: "https://mcp.example", auth: "header", bearerToken: "secret-token" }, target))
    .resolves.toEqual({ ok: true, name: "files" });
  expect(mocks.addMcpServer).toHaveBeenCalledWith(
    { name: "files", url: "https://mcp.example", auth: "header", bearer_token: "secret-token" }, target.profileId);

  for (const bad of [
    { name: "", transport: "stdio" as const, command: "npx" },
    { name: "x", transport: "http" as const },
    { name: "x", transport: "http" as const, url: "https://a", auth: "header" as const },
    { name: "x", transport: "http" as const, url: "https://a", args: ["a"] },
    { name: "x", transport: "stdio" as const },
    { name: "x", transport: "stdio" as const, command: "npx", bearerToken: "t" },
    { name: "x", transport: "stdio" as const, command: "npx", auth: "oauth" as const },
    { name: "x", transport: "stdio" as const, command: "npx", env: { K: 3 as unknown as string } },
  ]) {
    await expect(controller.mcp.addMcpServer(bad, target)).rejects.toThrow();
    expect(mocks.addMcpServer).toHaveBeenCalledTimes(2);
  }

  mocks.addMcpServer.mockRejectedValueOnce(new GatewayAuthError(409));
  await expect(controller.mcp.addMcpServer({ name: "files", transport: "stdio", command: "npx" }, target))
    .rejects.toThrow("이미 있어");
  for (const [status, message] of [[405, "지원하지 않아"], [401, "권한"], [422, "거절했어요"]] as const) {
    mocks.addMcpServer.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.mcp.addMcpServer({ name: "files", transport: "stdio", command: "npx" }, target))
      .rejects.toThrow(message);
  }

  let finish!: (value: unknown) => void;
  mocks.addMcpServer.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const adding = controller.mcp.addMcpServer({ name: "files", transport: "stdio", command: "npx" }, target);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await expect(controller.mcp.setMcpServerEnabled("files", false, target)).rejects.toThrow("MCP 서버 변경");
  await expect(controller.mcp.removeMcpServer("files", target)).rejects.toThrow("MCP 서버 변경");
  await controller.disconnect();
  finish({ name: "files" });
  await expect(adding).rejects.toThrow("연결이 바뀌었어");
});

it("removes an MCP server only on the current profile and verifies the reply", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.mcp.removeMcpServer("files", { ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
  expect(mocks.removeMcpServer).not.toHaveBeenCalled();

  mocks.removeMcpServer.mockResolvedValueOnce({ ok: true });
  await expect(controller.mcp.removeMcpServer("files", target)).resolves.toEqual({ ok: true, name: "files" });
  expect(mocks.removeMcpServer).toHaveBeenCalledWith("files", target.profileId);

  mocks.removeMcpServer.mockResolvedValueOnce({ ok: false });
  await expect(controller.mcp.removeMcpServer("files", target)).rejects.toThrow("응답 형식");
  for (const [status, message] of [[404, "찾지 못했어"], [405, "지원하지 않아"], [403, "권한"]] as const) {
    mocks.removeMcpServer.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.mcp.removeMcpServer("files", target)).rejects.toThrow(message);
  }
});

it("probes one MCP server and never forwards the server failure text", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.mcp.testMcpServer("files", { ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.testMcpServer).not.toHaveBeenCalled();

  mocks.testMcpServer.mockResolvedValueOnce({ ok: true, prompts: 2, resources: 1, tools: [
    { name: "read_file", description: "읽기", schema_chars: 900 },
    { name: "read_file", description: "중복" },
    { name: "", description: "이름 없음" },
    { name: "write_file", description: 7 },
  ] });
  await expect(controller.mcp.testMcpServer("files", target)).resolves.toEqual({
    ok: true, prompts: 2, resources: 1,
    tools: [{ name: "read_file" }, { name: "read_file" }, { name: "write_file" }],
  });
  expect(mocks.testMcpServer).toHaveBeenCalledWith("files", target.profileId);

  // 실패는 HTTP 200에 ok:false로 온다. 서버의 error는 실행 명령이 섞일 수 있어 넘기지 않는다.
  mocks.testMcpServer.mockResolvedValueOnce({
    ok: false, tools: [], error: "spawn npx -y @scope/server --token=secret ENOENT",
  });
  const failed = await controller.mcp.testMcpServer("files", target);
  expect(failed).toEqual({ ok: false, tools: [], prompts: 0, resources: 0 });
  expect(JSON.stringify(failed)).not.toContain("secret");
  expect(JSON.stringify(failed)).not.toContain("npx");

  // prompts·resources가 없거나 이상하면 0으로 본다.
  mocks.testMcpServer.mockResolvedValueOnce({ ok: true, tools: [], prompts: -3, resources: "2" });
  await expect(controller.mcp.testMcpServer("files", target))
    .resolves.toEqual({ ok: true, tools: [], prompts: 0, resources: 0 });

  for (const invalid of [{ tools: [] }, { ok: "true", tools: [] }, { ok: true, tools: {} }]) {
    mocks.testMcpServer.mockResolvedValueOnce(invalid);
    await expect(controller.mcp.testMcpServer("files", target)).rejects.toThrow("응답 형식");
  }
  for (const [status, message] of [[405, "지원하지 않아"], [404, "찾지 못했어"], [401, "권한"]] as const) {
    mocks.testMcpServer.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.mcp.testMcpServer("files", target)).rejects.toThrow(message);
  }
  mocks.testMcpServer.mockRejectedValueOnce(new Error("timeout"));
  await expect(controller.mcp.testMcpServer("files", target)).rejects.toThrow("마치지 못했어");

  let finish!: (value: unknown) => void;
  mocks.testMcpServer.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const probing = controller.mcp.testMcpServer("files", target);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await expect(controller.mcp.setMcpServerEnabled("files", false, target)).rejects.toThrow("연결 테스트가 끝난 뒤");
  await expect(controller.mcp.testMcpServer("files", target)).rejects.toThrow("연결 테스트가 끝난 뒤");
  await expect(controller.mcp.listMcpServers(target)).rejects.toThrow("연결 테스트가 끝난 뒤");
  mocks.request.mockResolvedValueOnce({ status: "streaming" });
  await expect(controller.sendMessage("프로브 중에도 전송")).resolves.toBeDefined();
  await controller.disconnect();
  finish({ ok: true, tools: [], prompts: 0, resources: 0 });
  await expect(probing).rejects.toThrow("연결이 바뀌었어");
});

it("starts an MCP OAuth flow pinned to the current target and sanitizes the snapshot", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.mcp.startMcpOauth("files", { ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.startMcpOauth).not.toHaveBeenCalled();

  mocks.startMcpOauth.mockResolvedValueOnce({
    flow_id: "flow-1", server_name: "files", status: "authorization_required",
    authorization_url: "https://provider.example/authorize?state=abc",
    error: null,
  });
  await expect(controller.mcp.startMcpOauth("files", target)).resolves.toEqual({
    flowId: "flow-1", serverName: "files", status: "authorization_required",
    authorizationUrl: "https://provider.example/authorize?state=abc",
  });
  expect(mocks.startMcpOauth).toHaveBeenCalledWith("files", target.profileId);

  // 시작 직후 곧바로 approved로 끝난 흐름은 정리 대상에 남기지 않는다.
  mocks.startMcpOauth.mockResolvedValueOnce({
    flow_id: "flow-2", server_name: "files", status: "approved", tools: [{ name: "read_file" }],
  });
  await expect(controller.mcp.startMcpOauth("files", target)).resolves.toMatchObject({ status: "approved", tools: [{ name: "read_file" }] });

  // error 원문은 renderer로 보내지 않는다.
  mocks.startMcpOauth.mockResolvedValueOnce({
    flow_id: "flow-3", server_name: "files", status: "error",
    error: "provider replied: token_endpoint https://internal.example/x?client_secret=s3cr3t",
  });
  const failed = await controller.mcp.startMcpOauth("files", target);
  expect(failed.status).toBe("error");
  expect(JSON.stringify(failed)).not.toContain("s3cr3t");
  expect(JSON.stringify(failed)).not.toContain("internal.example");

  for (const invalid of [{}, { flow_id: "f" }, { flow_id: "f", server_name: "files", status: "weird" },
    { flow_id: "f", server_name: "other-server", status: "starting" }]) {
    mocks.startMcpOauth.mockResolvedValueOnce(invalid);
    await expect(controller.mcp.startMcpOauth("files", target)).rejects.toThrow("응답 형식");
  }
  for (const [status, message] of [[404, "찾지 못했어"], [409, "이미 진행 중"], [429, "많아"], [400, "지원하지 않아"], [401, "권한"]] as const) {
    mocks.startMcpOauth.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.mcp.startMcpOauth("files", target)).rejects.toThrow(message);
  }
  mocks.startMcpOauth.mockRejectedValueOnce(new Error("timeout"));
  await expect(controller.mcp.startMcpOauth("files", target)).rejects.toThrow("시작하지 못했어");
});

it("polls and cancels an MCP OAuth flow on the same target, maps 404 to expired, and cleans up on disconnect", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  mocks.startMcpOauth.mockResolvedValueOnce({
    flow_id: "flow-9", server_name: "files", status: "authorization_required",
    authorization_url: "https://provider.example/authorize?state=xyz",
  });
  await controller.mcp.startMcpOauth("files", target);

  await expect(controller.mcp.getMcpOauthFlow("flow-9", { ...target, profileId: "other" })).rejects.toThrow("달라졌어");
  expect(mocks.getMcpOauthFlow).not.toHaveBeenCalled();

  mocks.getMcpOauthFlow.mockResolvedValueOnce({
    flow_id: "flow-9", server_name: "files", status: "approved",
    tools: [{ name: "read_file", description: "provider raw" }, { name: "" }, "junk"],
  });
  await expect(controller.mcp.getMcpOauthFlow("flow-9", target)).resolves.toEqual({
    flowId: "flow-9", serverName: "files", status: "approved", tools: [{ name: "read_file" }],
  });
  expect(mocks.getMcpOauthFlow).toHaveBeenCalledWith("flow-9");

  // 다른 flow_id 스냅샷이 오면 형식 오류다.
  mocks.getMcpOauthFlow.mockResolvedValueOnce({ flow_id: "flow-other", server_name: "files", status: "starting" });
  await expect(controller.mcp.getMcpOauthFlow("flow-9", target)).rejects.toThrow("응답 형식");

  // 404는 예외가 아니라 expired 상태다.
  mocks.getMcpOauthFlow.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.mcp.getMcpOauthFlow("flow-9", target)).resolves.toMatchObject({ status: "expired" });
  mocks.getMcpOauthFlow.mockRejectedValueOnce(new GatewayAuthError(403));
  await expect(controller.mcp.getMcpOauthFlow("flow-9", target)).rejects.toThrow("권한");

  // 취소는 멱등 — 이미 만료된 흐름도 ok로 온다.
  mocks.startMcpOauth.mockResolvedValueOnce({
    flow_id: "flow-10", server_name: "files", status: "authorization_required",
    authorization_url: "https://provider.example/authorize?state=q",
  });
  await controller.mcp.startMcpOauth("files", target);
  mocks.cancelMcpOauthFlow.mockResolvedValueOnce({ ok: true, status: "error" });
  await expect(controller.mcp.cancelMcpOauthFlow("flow-10", target)).resolves.toEqual({ ok: true, status: "error" });
  expect(mocks.cancelMcpOauthFlow).toHaveBeenCalledWith("flow-10");
  mocks.cancelMcpOauthFlow.mockResolvedValueOnce({ ok: true, status: "expired" });
  await expect(controller.mcp.cancelMcpOauthFlow("flow-10", target)).resolves.toEqual({ ok: true, status: "expired" });

  // 진행 중 흐름을 남긴 채 연결 해제 → 서버 측 취소를 보낸다.
  mocks.startMcpOauth.mockResolvedValueOnce({
    flow_id: "flow-11", server_name: "files", status: "authorization_required",
    authorization_url: "https://provider.example/authorize?state=z",
  });
  await controller.mcp.startMcpOauth("files", target);
  mocks.cancelMcpOauthFlow.mockResolvedValue({ ok: true, status: "expired" });
  await controller.disconnect();
  expect(mocks.cancelMcpOauthFlow).toHaveBeenCalledWith("flow-11");
});

it("projects profile names only, validates the response and rejects a changed connection", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.profiles.listProfiles({ ...target, baseUrl: "https://other.example" })).rejects.toThrow("연결된 서버");
  expect(mocks.listProfiles).not.toHaveBeenCalled();
  mocks.listProfiles.mockResolvedValueOnce({ profiles: [{ name: "charlotte", path: "/private", has_env: true }, { name: "default" }, { name: "charlotte" }] });
  await expect(controller.profiles.listProfiles(target)).resolves.toEqual(["charlotte", "default"]);
  mocks.listProfiles.mockResolvedValueOnce({ profiles: [] });
  await expect(controller.profiles.listProfiles(target)).resolves.toEqual([]);
  mocks.listProfiles.mockResolvedValueOnce({ profiles: [{ name: 3 }] });
  await expect(controller.profiles.listProfiles(target)).rejects.toThrow("응답 형식");
  mocks.listProfiles.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.profiles.listProfiles(target)).rejects.toThrow("지원하지 않아");
  mocks.listProfiles.mockRejectedValueOnce(new GatewayAuthError(403));
  await expect(controller.profiles.listProfiles(target)).rejects.toThrow("권한");
  let finish!: (value: unknown) => void;
  mocks.listProfiles.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.profiles.listProfiles(target);
  const rejected = expect(pending).rejects.toThrow("연결이 바뀌었어");
  await controller.disconnect();
  finish({ profiles: [{ name: "stale" }] }); await rejected;
});

it("creates a profile without switching the active profile and keeps errors scoped", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.profiles.createProfile("  ", {}, target)).rejects.toThrow("이름");
  await expect(controller.profiles.createProfile("new", {}, { ...target, profileId: "other" })).rejects.toThrow("연결된 서버");
  expect(mocks.createProfile).not.toHaveBeenCalled();

  mocks.createProfile.mockResolvedValueOnce({
    ok: true, name: "new-prof", path: "/srv/profiles/new-prof",
    model_set: true, mcp_written: 1, skills_disabled: 2,
    hub_installs: [{ identifier: "hub/x", pid: 9 }, { identifier: "hub/y" }, { nope: 1 }],
  });
  const result = await controller.profiles.createProfile("new-prof", { cloneFrom: "src", description: "d" }, target);
  expect(result).toEqual({
    ok: true, name: "new-prof", path: "/srv/profiles/new-prof",
    modelSet: true, mcpWritten: 1, skillsDisabled: 2,
    hubInstalls: [{ identifier: "hub/x", pid: 9 }, { identifier: "hub/y" }],
  });
  expect(mocks.createProfile).toHaveBeenCalledWith("new-prof", { cloneFrom: "src", description: "d" });
  expect(controller.getConnectionSummary().profileId).toBe(target.profileId);

  // 서버는 이름을 소문자 정규화한다 — 정규화된 이름으로 생성되면 정본 이름을 돌려준다.
  mocks.createProfile.mockResolvedValueOnce({ ok: true, name: "up-case" });
  await expect(controller.profiles.createProfile("UP-Case", {}, target)).resolves.toMatchObject({ name: "up-case" });

  mocks.createProfile.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.profiles.createProfile("x", {}, target)).rejects.toThrow("지원하지 않아");
  mocks.createProfile.mockRejectedValueOnce(new GatewayAuthError(403));
  await expect(controller.profiles.createProfile("x", {}, target)).rejects.toThrow("권한");
  mocks.createProfile.mockRejectedValueOnce(new GatewayAuthError(400));
  await expect(controller.profiles.createProfile("x", {}, target)).rejects.toThrow("거절");
  mocks.createProfile.mockRejectedValueOnce(new Error("boom"));
  await expect(controller.profiles.createProfile("x", {}, target)).rejects.toThrow("확인하지 못했어");
  mocks.createProfile.mockResolvedValueOnce({ ok: false, name: "x" });
  await expect(controller.profiles.createProfile("x", {}, target)).rejects.toThrow("응답 형식");

  let finish!: (value: unknown) => void;
  mocks.createProfile.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.profiles.createProfile("late", {}, target);
  const rejected = expect(pending).rejects.toThrow("연결이 바뀌었어");
  await controller.disconnect();
  finish({ ok: true, name: "late" }); await rejected;
});

it("renames and deletes profiles while protecting default and the active target", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();

  // default·활성 프로필 보호 — 서버 호출 없이 거부
  await expect(controller.profiles.renameProfile("default", "x", target)).rejects.toThrow("default");
  await expect(controller.profiles.deleteProfile("default", target)).rejects.toThrow("default");
  await expect(controller.profiles.renameProfile(target.profileId!, "x", target)).rejects.toThrow("연결에 쓰는 프로필");
  await expect(controller.profiles.deleteProfile(target.profileId!, target)).rejects.toThrow("연결에 쓰는 프로필");
  await expect(controller.profiles.renameProfile("  ", "x", target)).rejects.toThrow("이름");
  await expect(controller.profiles.deleteProfile("other", { ...target, baseUrl: "https://other.example" })).rejects.toThrow("연결된 서버");
  expect(mocks.renameProfile).not.toHaveBeenCalled();
  expect(mocks.deleteProfile).not.toHaveBeenCalled();

  mocks.renameProfile.mockResolvedValueOnce({ ok: true, name: "new-name", path: "/srv/new-name" });
  await expect(controller.profiles.renameProfile("old", "New-Name", target)).resolves.toEqual({
    ok: true, name: "new-name", path: "/srv/new-name",
  });
  expect(mocks.renameProfile).toHaveBeenCalledWith("old", "New-Name");

  mocks.deleteProfile.mockResolvedValueOnce({ ok: true, path: "/srv/old" });
  await expect(controller.profiles.deleteProfile("old", target)).resolves.toEqual({ ok: true, path: "/srv/old" });
  expect(mocks.deleteProfile).toHaveBeenCalledWith("old");

  mocks.renameProfile.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.profiles.renameProfile("gone", "x", target)).rejects.toThrow("찾지 못했어");
  mocks.renameProfile.mockRejectedValueOnce(new GatewayAuthError(400));
  await expect(controller.profiles.renameProfile("dup", "x", target)).rejects.toThrow("거절");
  mocks.renameProfile.mockRejectedValueOnce(new Error("boom"));
  await expect(controller.profiles.renameProfile("x", "y", target)).rejects.toThrow("확인하지 못했어");
  mocks.renameProfile.mockResolvedValueOnce({ ok: true });
  await expect(controller.profiles.renameProfile("x", "y", target)).rejects.toThrow("응답 형식");
  mocks.deleteProfile.mockRejectedValueOnce(new GatewayAuthError(403));
  await expect(controller.profiles.deleteProfile("x", target)).rejects.toThrow("권한");
  mocks.deleteProfile.mockResolvedValueOnce({ ok: false });
  await expect(controller.profiles.deleteProfile("x", target)).rejects.toThrow("응답 형식");

  let finish!: (value: unknown) => void;
  mocks.deleteProfile.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.profiles.deleteProfile("late", target);
  const rejected = expect(pending).rejects.toThrow("연결이 바뀌었어");
  await controller.disconnect();
  finish({ ok: true }); await rejected;
});

it.each([true, false])("serializes a late identity behind settings and rechecks its connection (new target=%s)", async (changeTarget) => {
  const emit = vi.fn(), controller = new AgentController(emit); await controller.initialize(); await controller.connect();
  mocks.request.mockResolvedValueOnce({ status: "streaming" }); await controller.sendMessage("first");
  await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: "conversation.delivery", status: "accepted" })));
  mocks.event({ type: "message.complete", session_id: "live-new", payload: { status: "complete", text: "done" } });
  await vi.waitFor(() => expect(emit.mock.calls.filter(([e]) => e.type === "session.history")).toHaveLength(2));
  mocks.save.mockClear();
  let persist!: () => void;
  mocks.save.mockImplementationOnce(() => new Promise<void>((resolve) => { persist = resolve; })).mockResolvedValue(undefined);
  const draft = { ...controller.getSettings().connection, ...(changeTarget ? { mode: "remote" as const, baseUrl: "https://new.example", profileId: "new" } : {}), closeBehavior: "quit" as const };
  const saving = controller.saveConnection(draft);
  mocks.event({ type: "session.info", session_id: "live-new", payload: { stored_session_id: "old-tip" } });
  expect(mocks.save).toHaveBeenCalledOnce();
  persist(); await saving;
  if (changeTarget) {
    await Promise.resolve();
    expect(mocks.save).toHaveBeenCalledOnce();
    expect(mocks.save.mock.calls.at(-1)![0].connection).toMatchObject({ baseUrl: "https://new.example", profileId: "new" });
    expect(controller.getSettings().connection.baseUrl).toBe("https://new.example");
  } else {
    await vi.waitFor(() => expect(controller.getSettings().connection.sessionId).toBe("old-tip"));
    expect(mocks.save.mock.calls.at(-1)![0]).toMatchObject({ closeBehavior: "quit", connection: { sessionId: "old-tip", transport: "gateway" } });
  }
});

it("requires explicit Gateway address confirmation for an older remote setting without reading API credentials", async () => {
  const saved = { ...structuredClone(defaultSettings), connection: { baseUrl: "https://old-api.example", mode: "remote" as const, routing: "pinned" as const,
    profileId: "remote", sessionId: "old-session", sessionProfileId: "remote", sessionBaseUrl: "https://old-api.example" } };
  mocks.load.mockResolvedValueOnce(saved);
  const controller = new AgentController(vi.fn()); await controller.initialize();
  expect(controller.shouldAutoConnect()).toBe(false);
  await expect(controller.connect()).rejects.toThrow("연결 방식을 확인");
  expect(mocks.connect).not.toHaveBeenCalled();
  expect(controller.getSettings()).toEqual(saved);
  await expect(controller.saveConnection({ ...saved.connection, baseUrl: "" })).rejects.toThrow("Gateway 주소");
  await expect(controller.saveConnection(saved.connection, "old-key")).rejects.toThrow("기존 API key");
  expect(mocks.save).not.toHaveBeenCalled();
  await controller.saveConnection(saved.connection);
  expect(controller.getSettings().connection).toEqual({ baseUrl: "https://old-api.example", mode: "remote", routing: "pinned", profileId: "remote", transport: "gateway" });
  mocks.connect.mockResolvedValueOnce({ baseUrl: "https://old-api.example", profileId: "remote", source: "remote" });
  await controller.connect(true);
  expect(mocks.connect).toHaveBeenCalledWith(expect.objectContaining({ transport: "gateway", baseUrl: "https://old-api.example", profileId: "remote" }), true, undefined, { initialRetry: true });
});

it("keeps the selected connection and complete settings after a failed save, and blocks concurrent mutations", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const settings = controller.getSettings(), summary = controller.getConnectionSummary();
  let reject!: (error: Error) => void;
  mocks.save.mockImplementationOnce(() => new Promise<void>((_resolve, fail) => { reject = fail; }));
  const draft = { baseUrl: "https://gateway.example", mode: "remote" as const, routing: "pinned" as const, profileId: "new", closeBehavior: "quit" as const };
  const saving = controller.saveConnection(draft);
  const failed = expect(saving).rejects.toThrow("disk full");
  await expect(controller.saveConnection(draft)).rejects.toThrow("설정 저장");
  await expect(controller.sendMessage("must not send")).rejects.toThrow("설정 저장");
  await expect(controller.connect()).rejects.toThrow("설정 저장");
  await expect(controller.setAlwaysOnTop(false)).rejects.toThrow("설정 저장");
  reject(new Error("disk full")); await failed;
  expect(controller.getSettings()).toEqual(settings);
  expect(controller.getConnectionSummary()).toEqual(summary);
  expect(mocks.disconnect).not.toHaveBeenCalled();
  mocks.save.mockResolvedValueOnce(undefined);
  await controller.saveConnection(draft);
  expect(controller.getSettings()).toEqual({ ...settings, connection: { baseUrl: draft.baseUrl, mode: "remote", routing: "pinned", profileId: "new", transport: "gateway" }, closeBehavior: "quit" });
  expect(controller.getSettings().connection.sessionId).toBeUndefined();
  expect(mocks.disconnect).toHaveBeenCalledOnce();
});

it("returns the local receipt and user bubble while persistence is pending, without sending twice", async () => {
  const emit = vi.fn(), controller = new AgentController(emit);
  await controller.initialize(); await controller.connect();
  let persist!: () => void;
  mocks.save.mockImplementationOnce(() => new Promise<void>((resolve) => { persist = resolve; }));
  const receipt = await controller.sendMessage("early bubble");
  expect(receipt?.runId).toBeTruthy();
  expect(emit).toHaveBeenCalledWith({ type: "conversation.user", sessionId: "stored-new", runId: receipt!.runId, text: "early bubble", delivery: "sending" });
  expect(mocks.request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
  await expect(controller.sendMessage("duplicate")).rejects.toThrow("현재 실행");
  mocks.request.mockResolvedValueOnce({ status: "streaming" }); persist();
  await vi.waitFor(() => expect(emit).toHaveBeenCalledWith({ type: "conversation.delivery", sessionId: "stored-new", runId: receipt!.runId, status: "accepted" }));
  expect(mocks.request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.wireMode = "legacy";
  mocks.load.mockResolvedValue(structuredClone(defaultSettings));
  mocks.disconnect.mockResolvedValue(undefined);
  mocks.connect.mockImplementation(async (_connection, _interactive, target) => ({ baseUrl: "http://127.0.0.1:32123",
    profileId: "charlotte", source: "active-profile", localTargetId: target?.targetId }));
  mocks.request.mockImplementation(async (method: string) => method === "session.create"
    ? { session_id: "live-new", stored_session_id: "stored-new", messages: [], info: {} }
    : { output: "status" });
  // REST 라우트가 없는 구버전 서버를 기본으로 해 기존 시나리오는 WS `session.list` 폴백을 유지한다.
  mocks.listSessionsRest.mockRejectedValue(new GatewayAuthError(404));
});

it.each(["remote", "local-attach"] as const)("normalizes file attachments for the actual %s connection", async (mode) => {
  const baseUrl = mode === "remote" ? "https://remote.example" : "http://127.0.0.1:32123";
  mocks.load.mockResolvedValue({ ...structuredClone(defaultSettings), connection: {
    mode, routing: "pinned", transport: "gateway", baseUrl, profileId: "charlotte",
  } });
  mocks.connect.mockResolvedValue({ baseUrl, profileId: "charlotte", source: mode === "remote" ? "remote" : "pinned",
    ...(mode === "local-attach" ? { localTargetId: fixtureLocalTarget().targetId } : {}) });
  const baseRequest = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "file.attach"
    ? { attached: true, ref_text: "@file:attachments/client.txt" }
    : method === "prompt.submit" ? { status: "streaming" } : baseRequest(method, params));
  const emit = vi.fn(), controller = new AgentController(emit);
  await controller.initialize(); await controller.connect();
  const file = { name: "client.txt", size: 6, mimeType: "text/plain", path: "C:/client/client.txt",
    dataUrl: "data:text/plain;base64,Q0xJRU5U" };
  if (mode === "remote") {
    await expect(controller.sendMessage("keep draft", undefined, undefined, { ...file, dataUrl: undefined }))
      .rejects.toThrow("다시 선택");
    expect(emit.mock.calls.some(([event]) => event.type === "conversation.user")).toBe(false);
    expect(mocks.request.mock.calls.some(([method]) => method === "file.attach")).toBe(false);
  }
  await controller.sendMessage("read selected bytes", undefined, undefined, file);
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("prompt.submit", expect.anything()));
  expect(mocks.request).toHaveBeenCalledWith("file.attach", {
    session_id: "live-new", name: file.name,
    ...(mode === "remote" ? { data_url: file.dataUrl } : { path: file.path }),
  });
});

it("rejects more than ten attachments or an over-limit total before any upload", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  const path = (index: number) => ({ name: `f${index}.txt`, mimeType: "text/plain", size: 1, path: `C:/f${index}.txt` });
  await expect(controller.sendMessage("too many", undefined, undefined, Array.from({ length: 11 }, (_, index) => path(index))))
    .rejects.toThrow("첨부는 한 번에 10개까지");
  // 원본 74MB를 넘는 base64 길이(약 1.2배)를 두 파일로 나눠 보낸다. 상한 검사는 디코딩 전에 끝난다.
  const encoded = "A".repeat(Math.ceil(MAX_ATTACHMENT_TOTAL_BYTES * 4 / 3 * 0.6));
  const big = (name: string) => ({ name, mimeType: "text/plain", size: 1, dataUrl: `data:text/plain;base64,${encoded}` });
  await expect(controller.sendMessage("too large", undefined, undefined, [big("a.txt"), big("b.txt")]))
    .rejects.toThrow("첨부 합계는 74MB까지");
  expect(mocks.request.mock.calls.some(([method]) => method === "file.attach")).toBe(false);
});

it("counts only base64 payload bytes so a 64MB file plus a 10MB image at exactly 74MB is not rejected as over-limit", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  // 64MB(67108864B)와 10MB(10485760B)는 모두 3으로 나눈 나머지가 1이라 패딩 "=="로 끝난다. payload 길이는 ceil(bytes/3)*4다.
  const dataUrl = (type: string, payloadChars: number) => `data:${type};base64,${"A".repeat(payloadChars - 2)}==`;
  const file = { name: "big.bin", mimeType: "application/octet-stream", size: 67108864, dataUrl: dataUrl("application/octet-stream", 89478488) };
  const image = { name: "big.png", mimeType: "image/png" as const, size: 10485760, dataUrl: dataUrl("image/png", 13981016) };
  const error = await controller.sendMessage("exact limit", image, undefined, file).then(() => "", (reason: unknown) =>
    reason instanceof Error ? reason.message : String(reason));
  expect(error).not.toContain("첨부 합계");
});

it("does not send prepared attachments to a changed active profile", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  mocks.profile.mockReturnValue({ name: "next-profile", source: "active-profile" });
  mocks.connect.mockResolvedValue({ baseUrl: "http://127.0.0.1:45678", profileId: "next-profile", source: "active-profile" });
  try {
    await expect(controller.sendMessage("keep input", undefined, undefined, {
      name: "client.txt", mimeType: "text/plain", size: 6, path: "C:/client/client.txt",
    })).rejects.toThrow("전송 준비 중 연결이나 세션이 바뀌었어");
    expect(controller.getConnectionSummary().profileId).toBe("next-profile");
    expect(mocks.request.mock.calls.some(([method]) => method === "file.attach" || method === "prompt.submit")).toBe(false);
  } finally { mocks.profile.mockReturnValue({ name: "charlotte", source: "active-profile" }); }
});

it("reads only the selected session's server image references and discards a reply after switching", async () => {
  mocks.request.mockImplementation(async (method: string) => method === "session.create"
    ? { session_id: "live-new", stored_session_id: "stored-new", messages: [{ role: "user", text: "look\n@image:/server/a.png" }], info: {} } : {});
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.readSessionImage("/server/private.png", target)).rejects.toThrow("현재 대화");
  await expect(controller.readSessionImage("/server/a.png", { ...target, baseUrl: "https://other" })).rejects.toThrow("현재 대화");
  expect(mocks.readImage).not.toHaveBeenCalled();
  mocks.readImage.mockResolvedValueOnce({ dataUrl: "data:image/png;base64,YWJj" });
  await expect(controller.readSessionImage("/server/a.png", target)).resolves.toBe("data:image/png;base64,YWJj");
  mocks.readImage.mockResolvedValueOnce({ dataUrl: "data:text/html;base64,YWJj" });
  await expect(controller.readSessionImage("/server/a.png", target)).rejects.toThrow("지원하지");
  mocks.readImage.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.readSessionImage("/server/a.png", target)).rejects.toThrow("없거나 만료");
  let finish!: (value: object) => void;
  mocks.readImage.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const reading = controller.readSessionImage("/server/a.png", target);
  const rejected = expect(reading).rejects.toThrow("세션이 바뀌었어");
  await controller.disconnect(); finish({ dataUrl: "data:image/png;base64,YWJj" }); await rejected;
});

it("reads only current assistant file references, validates previews and discards switched replies", async () => {
  mocks.request.mockImplementation(async (method: string) => method === "session.create"
    ? { session_id: "live-new", stored_session_id: "stored-new", messages: [
      { role: "assistant", text: "[보고서](/server/report.md)" }, { role: "user", text: "[private](/server/private.txt)" },
    ], info: {} } : {});
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.readSessionFile("/server/private.txt", target)).rejects.toThrow("현재 대화");
  await expect(controller.readSessionFile("/server/report.md", { ...target, profileId: "other" })).rejects.toThrow("현재 대화");
  expect(mocks.readFile).not.toHaveBeenCalled();
  const preview = { binary: false, text: "<script>not executed</script>", byteSize: 700000, truncated: true };
  mocks.readFile.mockResolvedValueOnce(preview);
  await expect(controller.readSessionFile("/server/report.md", target)).resolves.toEqual({ text: preview.text, byteSize: 700000, truncated: true });
  mocks.readFile.mockResolvedValueOnce({ ...preview, binary: true });
  await expect(controller.readSessionFile("/server/report.md", target)).resolves.toEqual({ text: "", byteSize: 700000, truncated: true, binary: true });
  mocks.readFile.mockResolvedValueOnce({ ...preview, truncated: undefined });
  await expect(controller.readSessionFile("/server/report.md", target)).rejects.toThrow("응답 형식");
  for (const [status, message] of [[404, "없거나"], [403, "권한"], [413, "크기 제한"]] as const) {
    mocks.readFile.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.readSessionFile("/server/report.md", target)).rejects.toThrow(message);
  }
  let finish!: (value: object) => void;
  mocks.readFile.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const reading = controller.readSessionFile("/server/report.md", target);
  const rejected = expect(reading).rejects.toThrow("세션이 바뀌었어");
  await controller.disconnect(); finish(preview); await rejected;
});

it("saves only current assistant file references to a user-picked path and maps download failures", async () => {
  mocks.request.mockImplementation(async (method: string) => method === "session.create"
    ? { session_id: "live-new", stored_session_id: "stored-new", messages: [
      { role: "assistant", text: "[보고서](/server/report.md)" },
    ], info: {} } : {});
  const { mkdtemp, readFile: readDisk, stat } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const dir = await mkdtemp(join(tmpdir(), "f03-save-"));
  const destination = join(dir, "picked-name.md");
  const pickSavePath = vi.fn(async (_name: string): Promise<string | undefined> => destination);
  const controller = new AgentController(vi.fn(), pickSavePath);
  await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();

  // 게이트: 참조하지 않은 경로·다른 대상 → 대화상자도 다운로드도 시작하지 않는다.
  await expect(controller.saveSessionFile("/server/private.txt", target)).rejects.toThrow("현재 대화");
  await expect(controller.saveSessionFile("/server/report.md", { ...target, profileId: "other" })).rejects.toThrow("현재 대화");
  expect(pickSavePath).not.toHaveBeenCalled();

  // 저장 취소 → 다운로드하지 않는다.
  pickSavePath.mockResolvedValueOnce(undefined);
  await expect(controller.saveSessionFile("/server/report.md", target)).resolves.toEqual({ saved: false });
  expect(mocks.downloadFile).not.toHaveBeenCalled();
  expect(pickSavePath).toHaveBeenCalledWith("report.md");

  // 서버 오류 매핑.
  for (const [status, message] of [[404, "없거나"], [403, "권한"], [413, "크기 제한"], [400, "경로"], [500, "내려받지 못했어"]] as const) {
    mocks.downloadFile.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.saveSessionFile("/server/report.md", target)).rejects.toThrow(message);
  }

  // 성공: 응답 본문이 사용자가 고른 경로에 바이트 그대로 기록된다.
  const bytes = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0xff, 0x00]);
  mocks.downloadFile.mockResolvedValueOnce({ body: Readable.toWeb(Readable.from([bytes])) });
  await expect(controller.saveSessionFile("/server/report.md", target)).resolves.toEqual({ saved: true, path: destination });
  expect(await readDisk(destination)).toEqual(bytes);

  // 기록 실패 → 부분 파일을 정리하고 실패를 표면화한다.
  const directory = join(dir, "as-dir");
  await (await import("node:fs/promises")).mkdir(directory);
  pickSavePath.mockResolvedValueOnce(directory);
  mocks.downloadFile.mockResolvedValueOnce({ body: Readable.toWeb(Readable.from([bytes])) });
  await expect(controller.saveSessionFile("/server/report.md", target)).rejects.toThrow("저장하지 못했어");

  // 다운로드 중 세션 전환 → 쓰기 전에 중단한다.
  pickSavePath.mockResolvedValueOnce(join(dir, "stale.md"));
  let finish!: (value: object) => void;
  mocks.downloadFile.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const saving = controller.saveSessionFile("/server/report.md", target);
  await vi.waitFor(() => expect(mocks.downloadFile).toHaveBeenCalledTimes(7));
  const rejected = expect(saving).rejects.toThrow("세션이 바뀌었어");
  await controller.disconnect();
  finish({ body: Readable.toWeb(Readable.from([bytes])) });
  await rejected;
  await expect(stat(join(dir, "stale.md"))).rejects.toThrow();
});

it.each(["stream failure", "stream abort", "connection change", "success"])(
  "preserves the destination until a completed download can replace it (%s)", async (outcome) => {
    const { mkdtemp, writeFile, readFile, readdir, rm, rmdir } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const directory = await mkdtemp(join(tmpdir(), "r1-save-"));
    const destination = join(directory, "original.txt");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    try {
      await writeFile(destination, "ORIGINAL");
      mocks.request.mockImplementation(async (method) => method === "session.create"
        ? { session_id: "live-new", stored_session_id: "stored-new", info: {},
          messages: [{ role: "assistant", text: "[report](/server/report.txt)" }] } : {});
      const controller = new AgentController(vi.fn(), async () => destination);
      await controller.initialize(); await controller.connect();
      mocks.downloadFile.mockResolvedValueOnce({ body: Readable.toWeb(Readable.from((async function* () {
        yield Buffer.from("PARTIAL");
        await gate;
        if (outcome === "stream failure") throw new Error("transfer failed");
        if (outcome === "stream abort") throw Object.assign(new Error("transfer cancelled"), { name: "AbortError" });
        yield Buffer.from(" COMPLETE");
      })())) });
      const saving = controller.saveSessionFile("/server/report.txt", controller.getConnectionSummary());
      const result = outcome === "success"
        ? expect(saving).resolves.toEqual({ saved: true, path: destination })
        : expect(saving).rejects.toThrow("저장하지 못했어");
      await vi.waitFor(async () => {
        const temporary = (await readdir(directory)).find((name) => name !== "original.txt");
        expect(temporary).toMatch(/^\.hermes-download-.+\.tmp$/);
        expect(await readFile(join(directory, temporary!), "utf8")).toBe("PARTIAL");
      });
      expect(await readFile(destination, "utf8")).toBe("ORIGINAL");
      if (outcome === "connection change") await controller.disconnect();
      release(); await result;
      expect(await readFile(destination, "utf8")).toBe(outcome === "success" ? "PARTIAL COMPLETE" : "ORIGINAL");
      expect(await readdir(directory)).toEqual(["original.txt"]);
    } finally {
      release();
      await rm(destination, { force: true });
      await rmdir(directory);
    }
  },
);

it("cancels an unconsumed download body when the temporary file cannot be opened", async () => {
  const { mkdtemp, writeFile, readFile, readdir, rm, rmdir } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const directory = await mkdtemp(join(tmpdir(), "r1-unopened-save-"));
  const original = join(directory, "original.txt");
  try {
    await writeFile(original, "ORIGINAL");
    mocks.request.mockImplementation(async (method) => method === "session.create"
      ? { session_id: "live-new", stored_session_id: "stored-new", info: {},
        messages: [{ role: "assistant", text: "[report](/server/report.txt)" }] } : {});
    const cancel = vi.fn();
    mocks.downloadFile.mockResolvedValueOnce({ body: new ReadableStream<Uint8Array>({ cancel }) });
    const controller = new AgentController(vi.fn(), async () => join(directory, "missing", "download.txt"));
    await controller.initialize(); await controller.connect();
    await expect(controller.saveSessionFile("/server/report.txt", controller.getConnectionSummary())).rejects.toThrow("저장하지 못했어");
    expect(cancel).toHaveBeenCalledOnce();
    expect(await readFile(original, "utf8")).toBe("ORIGINAL");
    expect(await readdir(directory)).toEqual(["original.txt"]);
  } finally {
    await rm(original, { force: true });
    await rmdir(directory);
  }
});

it.runIf(process.platform === "win32")("preserves a Windows destination locked against replacement and removes only the temporary file", async () => {
  const { mkdtemp, writeFile, readFile, readdir, rm, rmdir } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const { tmpdir } = await import("node:os");
  const { spawn } = await import("node:child_process");
  const { once } = await import("node:events");
  const { createInterface } = await import("node:readline");
  const { setTimeout: delay } = await import("node:timers/promises");
  const directory = await mkdtemp(join(tmpdir(), "r1-locked-save-"));
  const destination = join(directory, "original.txt");
  await writeFile(destination, "ORIGINAL");
  const powershell = join(process.env.SystemRoot ?? "C:/Windows", "System32/WindowsPowerShell/v1.0/powershell.exe");
  const lock = spawn(powershell, ["-NoProfile", "-NonInteractive", "-Command",
    "$f = [IO.File]::Open($env:R1_LOCK_FILE, [IO.FileMode]::Open, [IO.FileAccess]::Read, [IO.FileShare]::Read); try { [Console]::WriteLine('locked'); [Console]::ReadLine() | Out-Null } finally { $f.Dispose() }"],
  { windowsHide: true, env: { ...process.env, R1_LOCK_FILE: destination }, stdio: ["pipe", "pipe", "pipe"] });
  let spawnError: Error | undefined, stderr = "";
  lock.once("error", (error) => { spawnError = error; });
  lock.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  const exited = new Promise<number | null>((resolve) => lock.once("close", (code) => resolve(code)));
  const output = createInterface({ input: lock.stdout });
  try {
    const [ready] = await Promise.race([
      once(output, "line", { signal: AbortSignal.timeout(8_000) }).catch((cause) => {
        throw new Error(`Windows lock fixture: no ready signal within 8s. ${stderr}`, { cause });
      }),
      exited.then((code) => { throw new Error(`Windows lock fixture exited before ready (${code}): ${spawnError?.message ?? stderr}`); }),
    ]);
    expect(ready).toBe("locked");
    mocks.request.mockImplementation(async (method) => method === "session.create"
      ? { session_id: "live-new", stored_session_id: "stored-new", info: {},
        messages: [{ role: "assistant", text: "[report](/server/report.txt)" }] } : {});
    mocks.downloadFile.mockResolvedValueOnce({ body: Readable.toWeb(Readable.from([Buffer.from("NEW")])) });
    const controller = new AgentController(vi.fn(), async () => destination);
    await controller.initialize(); await controller.connect();
    await Promise.race([
      expect(controller.saveSessionFile("/server/report.txt", controller.getConnectionSummary())).rejects.toThrow("저장하지 못했어"),
      delay(2_000, undefined, { ref: false }).then(() => { throw new Error("Windows lock fixture: save did not finish within 2s"); }),
    ]);
    expect(await readFile(destination, "utf8")).toBe("ORIGINAL");
    expect(await readdir(directory)).toEqual(["original.txt"]);
  } finally {
    try {
      lock.stdin.end();
      // 느린 CI 러너에서는 PowerShell 종료도 시작만큼 느릴 수 있어 준비 대기와 같은 예산을 준다.
      const code = await Promise.race([exited, delay(8_000, "timeout", { ref: false })]);
      if (code === "timeout") {
        lock.kill();
        const stopped = await Promise.race([exited, delay(1_000, "timeout", { ref: false })]);
        throw new Error(`Windows lock fixture: exit exceeded 8s; owned child kill result: ${stopped}. ${stderr}`);
      }
      if (code !== 0) throw new Error(`Windows lock fixture exited with ${code}: ${spawnError?.message ?? stderr}`);
    } finally {
      output.close();
      await rm(destination, { force: true });
      await rmdir(directory);
    }
  }
}, 30_000);

it.runIf(process.platform !== "win32").each([undefined, 0o600, 0o640])(
  "keeps temporary downloads private and preserves POSIX destination permissions (%s)", async (mode) => {
    const { chmod, mkdtemp, writeFile, readFile, stat, readdir, rm, rmdir } = await import("node:fs/promises");
    const { join } = await import("node:path");
    const { tmpdir } = await import("node:os");
    const directory = await mkdtemp(join(tmpdir(), "r1-save-mode-"));
    const destination = join(directory, "private.txt");
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    try {
      if (mode !== undefined) {
        await writeFile(destination, "ORIGINAL");
        await chmod(destination, mode);
      }
      mocks.request.mockImplementation(async (method) => method === "session.create"
        ? { session_id: "live-new", stored_session_id: "stored-new", info: {},
          messages: [{ role: "assistant", text: "[report](/server/report.txt)" }] } : {});
      const controller = new AgentController(vi.fn(), async () => destination);
      await controller.initialize(); await controller.connect();
      mocks.downloadFile.mockResolvedValueOnce({ body: Readable.toWeb(Readable.from((async function* () {
        yield Buffer.from("PRIVATE");
        await gate;
        yield Buffer.from(" COMPLETE");
      })())) });
      const saving = controller.saveSessionFile("/server/report.txt", controller.getConnectionSummary());
      const result = expect(saving).resolves.toEqual({ saved: true, path: destination });
      await vi.waitFor(async () => {
        const temporary = (await readdir(directory)).find((name) => name.startsWith(".hermes-download-"));
        expect(temporary).toBeDefined();
        expect(await readFile(join(directory, temporary!), "utf8")).toBe("PRIVATE");
        expect((await stat(join(directory, temporary!))).mode & 0o777).toBe(0o600 & ~process.umask());
      });
      release(); await result;
      expect(await readFile(destination, "utf8")).toBe("PRIVATE COMPLETE");
      expect((await stat(destination)).mode & 0o777).toBe(mode ?? (0o600 & ~process.umask()));
      expect(await readdir(directory)).toEqual(["private.txt"]);
    } finally {
      release();
      await rm(destination, { force: true });
      await rmdir(directory);
    }
  },
);

function modelGateway() {
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "session.create") return { session_id: "live-new", stored_session_id: "stored-new", messages: [], info: { model: "a", provider: "p" } };
    if (method === "model.options") return { model: "a", provider: "p", providers: [{ slug: "p", models: ["a", "b"] }] };
    if (method === "config.set") return { scope: "session", value: "b" };
    return {};
  });
}

function h22ModelGateway(caps: Record<string, unknown> = { reasoning: true, fast: true, ultrafast: true, can_disable_reasoning: true }) {
  modelGateway();
  const base = mocks.request.getMockImplementation()!;
  const values = new Map<string, { reasoning: string; fast: string }>();
  let created = 0;
  mocks.request.mockImplementation(async (method, params) => {
    if (method === "session.create") {
      ++created;
      return { session_id: `live-${created}`, stored_session_id: `stored-${created}`, messages: [], info: { model: "a", provider: "p" } };
    }
    if (method === "model.options") return { model: "a", provider: "p", providers: [{ slug: "p", aliases: ["p-alias"], models: ["a", "b"], capabilities: { a: caps, b: caps } }] };
    const id = params?.session_id as string;
    if (method === "config.get" || (method === "config.set" && params?.key !== "model")) {
      const value = values.get(id) ?? { reasoning: "medium", fast: "normal" };
      values.set(id, value);
      const key = params?.key as "reasoning" | "fast";
      if (method === "config.set") value[key] = params!.value as string;
      return { key, value: value[key] };
    }
    return base(method, params);
  });
  return { values };
}

it("returns official undo prefill and submits only retry's returned input once", async () => {
  h22RewriteGateway(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "slash.exec"
    ? params?.command === "undo 2" ? { type: "prefill", message: "official undo text", notice: "undid" } : { type: "send", message: "official retry text" }
    : base(method, params));
  const target = controller.getConnectionSummary();
  expect(await controller.executeSessionCommand("/undo 2", target)).toEqual({ prefill: "official undo text", output: "undid" });
  expect(mocks.request.mock.calls.some(([method]) => method === "session.undo" || method === "prompt.submit")).toBe(false);
  const retry = await controller.executeSessionCommand("/retry", target); expect(retry.receipt).toMatchObject({ text: "official retry text", runId: expect.any(String) });
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("prompt.submit", { session_id: "live-1", text: "official retry text" }));
  expect(mocks.request.mock.calls.filter(([method]) => method === "slash.exec")).toHaveLength(2);
  expect(mocks.request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
  expect(mocks.request.mock.calls.some(([method]) => method === "command.dispatch" || method === "session.undo")).toBe(false);
  await controller.disconnect();
});

it("lets the server resolve fast toggle/aliases, preserves bounded settings and separates runtime reports", async () => {
  const { values } = h22ModelGateway(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const base = mocks.request.getMockImplementation()!, target = controller.getConnectionSummary();
  mocks.request.mockImplementation(async (method, params) => {
    if (method === "config.set" && params?.key === "fast" && params.value === "status") return { key: "fast", value: values.get("live-1")?.fast ?? "normal" };
    if (method === "config.get" && params?.key === "fast" && ["auto", "cold"].includes(values.get("live-1")?.fast ?? "")) return { value: "normal" };
    if (method === "config.set" && params?.key === "fast" && ["toggle", "ultra"].includes(String(params.value))) {
      const value = params.value === "toggle" ? "fast" : "ultrafast";
      await base(method, { ...params, value }); return { key: "fast", value };
    }
    return base(method, params);
  });
  await controller.executeSessionCommand("/fast", target);
  expect(mocks.request).toHaveBeenCalledWith("config.set", { session_id: "live-1", key: "fast", value: "toggle", scope: "session" });
  await vi.waitFor(() => expect(controller.getConnectionSummary().modelSettings).toMatchObject({ configuredFast: "fast", speedPending: true }));
  const cold = await controller.executeSessionCommand("/fast cold", target); expect(cold.output).toContain("fast: cold"); expect(cold.output).toContain("설정 조회와 실행 보고");
  await vi.waitFor(() => expect(controller.getConnectionSummary().modelSettings?.configuredFast).toBe("normal"));
  expect(values.get("live-1")?.fast).toBe("cold");
  mocks.event({ type: "session.info", session_id: "live-1", payload: { service_tier: "cold", fast: false } });
  expect(controller.getConnectionSummary().modelSettings).toMatchObject({ configuredFast: "normal", speedPending: false, serviceTier: "cold", fast: false });
  const result = await controller.executeSessionCommand("/fast status", target); expect(result.output).toContain("cold");
  await controller.executeSessionCommand("/reasoning high --session", target);
  expect(values.get("live-1")?.reasoning).toBe("high");
  expect(mocks.request.mock.calls.some(([method]) => method === "slash.exec")).toBe(false);
  await controller.disconnect();
});

it("rejects stale targets, global/display words and unknown commands before any command RPC", async () => {
  h22ModelGateway(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary(); mocks.request.mockClear();
  for (const command of ["/model x", "/reasoning hide", "/fast --global", "/undo 2 --global"]) await expect(controller.executeSessionCommand(command, target)).rejects.toThrow();
  await expect(controller.executeSessionCommand("/undo", { ...target, generation: target.generation! - 1 })).rejects.toThrow();
  await expect(controller.sendMessage("/fast")).rejects.toThrow("명령");
  expect(mocks.request).not.toHaveBeenCalled(); await controller.disconnect();
});

it.each(["undo", "retry"])("returns confirmed %s before a slow unrelated session list", async name => {
  h22RewriteGateway(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const base = mocks.request.getMockImplementation()!; let release!: (value: unknown) => void;
  const listing = new Promise(done => { release = done; });
  mocks.listSessionsRest.mockImplementation(() => listing);
  mocks.request.mockImplementation(async (method, params) => method === "slash.exec"
    ? { type: name === "undo" ? "prefill" : "send", message: "confirmed original" }
    : method === "session.list" ? listing : base(method, params));
  let result: Awaited<ReturnType<AgentController["executeSessionCommand"]>> | undefined;
  const command = controller.executeSessionCommand(`/${name}`, controller.getConnectionSummary()).then(value => { result = value; });
  try {
    await vi.waitFor(() => expect(name === "undo" ? result?.prefill : result?.receipt?.text).toBe("confirmed original"));
    if (name === "retry") await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("prompt.submit", { session_id: "live-1", text: "confirmed original" }));
    expect(controller.getConnectionSummary().sessionListLoading).toBe(true);
    await controller.disconnect();
  } finally { release({ sessions: [] }); await command; }
  expect(mocks.request.mock.calls.filter(([method]) => method === "slash.exec")).toHaveLength(1);
});

it("returns the acknowledged toggle when settings readback fails without asking to toggle again", async () => {
  h22ModelGateway(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => {
    if (method === "config.set" && params?.key === "fast") return { key: "fast", value: "fast" };
    if (method === "config.get") throw new Error("readback unavailable");
    return base(method, params);
  });
  const result = await controller.executeSessionCommand("/fast", controller.getConnectionSummary());
  expect(result.output).toContain("fast: fast"); expect(result.output).toContain("변경 접수");
  await vi.waitFor(() => expect(controller.getConnectionSummary().modelSettings?.error).toContain("읽지 못했어"));
  expect(mocks.request.mock.calls.filter(([method]) => method === "config.set")).toHaveLength(1);
  await controller.disconnect();
});

it("returns an accepted toggle before a stalled settings readback and releases the mutation lock", async () => {
  h22ModelGateway(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const base = mocks.request.getMockImplementation()!; let release!: (value: unknown) => void;
  const reading = new Promise(done => { release = done; });
  mocks.request.mockImplementation(async (method, params) => method === "config.get" ? reading
    : method === "config.set" ? { key: "fast", value: "fast" } : base(method, params));
  let result: Awaited<ReturnType<AgentController["executeSessionCommand"]>> | undefined;
  const command = controller.executeSessionCommand("/fast", controller.getConnectionSummary()).then(value => { result = value; });
  try {
    await vi.waitFor(() => expect(result?.output).toContain("fast: fast"));
    await controller.createSession(); expect(controller.getConnectionSummary().sessionId).toBe("stored-2");
  } finally { release({ value: "normal" }); await command; await controller.disconnect(); }
  expect(mocks.request.mock.calls.filter(([method]) => method === "config.set")).toHaveLength(1);
});

it("returns confirmed compression before a stalled session-list refresh", async () => {
  h22RewriteGateway(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const base = mocks.request.getMockImplementation()!; let release!: (value: unknown) => void;
  const listing = new Promise(done => { release = done; }); mocks.listSessionsRest.mockImplementation(() => listing);
  mocks.request.mockImplementation(async (method, params) => method === "session.list" ? listing
    : method === "session.compress" ? { status: "compressed", messages: [], summary: { noop: true } } : base(method, params));
  let returned = false; const command = controller.executeSessionCommand("/compact", controller.getConnectionSummary()).then(() => { returned = true; });
  try { await vi.waitFor(() => expect(returned).toBe(true)); expect(controller.getConnectionSummary().sessionListLoading).toBe(true); await controller.disconnect(); }
  finally { release({ sessions: [] }); await command; }
  expect(mocks.request.mock.calls.filter(([method]) => method === "session.compress")).toHaveLength(1);
});

it("separates global notices, selected session progress and the next connection generation", async () => {
  h22ModelGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  mocks.event({ type: "notification.show", payload: { key: "global", kind: "sticky", level: "warn", text: "global first" } });
  mocks.event({ type: "notification.show", payload: { key: "global", kind: "sticky", level: "error", text: "global second" } });
  mocks.event({ type: "notification.show", session_id: "live-1", payload: { key: "local", kind: "sticky", text: "first session" } });
  expect(controller.getSurfaceRuntime().notices).toEqual([expect.objectContaining({ id: "global", text: "global second" })]);
  expect(controller.getSurfaceState().progress?.notices).toEqual([expect.objectContaining({ id: "local", text: "first session" })]);
  await controller.createSession();
  expect(controller.getSurfaceRuntime().progress?.notices).toEqual([]);
  expect(controller.getSurfaceRuntime().notices).toHaveLength(1);
  mocks.event({ type: "notification.clear", payload: { key: "global" } });
  expect(controller.getSurfaceRuntime().notices).toEqual([]);
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "session.resume"
    ? { session_id: "resumed-live", stored_session_id: params?.session_id, messages: [], info: { model: "a", provider: "p" } } : base(method, params));
  await controller.disconnect(); await controller.connect();
  expect(controller.getSurfaceRuntime().notices).toEqual([]);
  await controller.disconnect();
});

it("refreshes only the exact selected live session without creating a new one", async () => {
  h22ModelGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary(), base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "subagent.list" ? { subagents: [{ subagent_id: "a", status: "running", goal: "fixture" }] } : base(method, params));
  mocks.request.mockClear();
  await expect(controller.refreshSessionProgress({ ...target, generation: target.generation! - 1 })).rejects.toThrow("현재");
  expect(mocks.request).not.toHaveBeenCalled();
  await controller.refreshSessionProgress(target);
  expect(mocks.request.mock.calls).toEqual([["subagent.list", { session_id: "live-1" }]]);
  expect(controller.getSurfaceRuntime().progress?.subagents[0]).toMatchObject({ id: "a", status: "running" });
  await controller.disconnect();
});

function h22RewriteGateway() {
  h22ModelGateway();
  const base = mocks.request.getMockImplementation()!;
  const state = { rows: [{ role: "user", row_id: 20, text: "question" }, { role: "assistant", row_id: 21, text: "answer" }] };
  mocks.request.mockImplementation(async (method, params) => method === "session.history" ? { messages: state.rows }
    : method === "session.undo" ? { removed: 2 }
    : method === "prompt.submit" ? { status: "streaming", user_row_id: 30, survivor_row_id_map: {} } : base(method, params));
  return state;
}

it.each([false, true])("requires explicit regenerate confirmation (%s)", async accepted => {
  h22RewriteGateway();
  const confirm = vi.fn(async () => accepted);
  const controller = new AgentController(vi.fn(), undefined, undefined, confirm); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary(); mocks.request.mockClear();
  await controller.regenerateLastReply(20, target);
  expect(confirm).toHaveBeenCalledOnce();
  expect(mocks.request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(accepted ? 1 : 0);
  if (accepted) expect(mocks.request).toHaveBeenCalledWith("prompt.submit", expect.objectContaining({ truncate_before_row_id: 20, confirm_truncate: true, confirm_empty_truncate: true }));
  expect(mocks.request.mock.calls.some(([method]) => method === "session.undo")).toBe(false);
  await controller.disconnect();
});

it("fences the native confirmation and serializes history mutation without crossing sessions", async () => {
  h22RewriteGateway();
  let confirm!: (value: boolean) => void;
  const controller = new AgentController(vi.fn(), undefined, undefined, () => new Promise(done => { confirm = done; }));
  await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  const pending = controller.regenerateLastReply(20, target), refused = expect(pending).rejects.toThrow("세션이 바뀌었어");
  await vi.waitFor(() => expect(confirm).toBeTypeOf("function"));
  await expect(controller.undoLastTurn(target)).rejects.toThrow("대화 기록 변경");
  await expect(controller.createSession()).rejects.toThrow("대화 기록 변경");
  await controller.disconnect(); confirm(true); await refused;
  expect(mocks.request.mock.calls.some(([method]) => method === "prompt.submit" || method === "session.undo")).toBe(false);
});

it("resyncs only a definite stale refusal and does not automatically resubmit", async () => {
  const state = h22RewriteGateway();
  const controller = new AgentController(vi.fn(), undefined, undefined, async () => true); await controller.initialize(); await controller.connect();
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => {
    if (method === "prompt.submit") { state.rows = state.rows.map(row => ({ ...row, row_id: row.row_id + 100 })); throw new GatewayRpcError(4018); }
    return base(method, params);
  });
  await expect(controller.regenerateLastReply(20, controller.getConnectionSummary())).rejects.toThrow("자동으로 재전송하지 않았어");
  expect(mocks.request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
  expect(controller.getSurfaceState().display?.messages[0].rowId).toBe(120);
  await controller.disconnect();
});

it("rejects a stale target before undo and reads only the selected live history", async () => {
  h22RewriteGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary(); mocks.request.mockClear();
  await expect(controller.undoLastTurn({ ...target, generation: target.generation! - 1 })).rejects.toThrow("현재 연결과 세션");
  expect(mocks.request).not.toHaveBeenCalled();
  await controller.undoLastTurn(target);
  expect(mocks.request).toHaveBeenCalledWith("session.undo", { session_id: "live-1", intent: "undo" });
  expect(mocks.request).toHaveBeenCalledWith("session.history", { session_id: "live-1" });
  await controller.disconnect();
});

it("scopes compression to the current live identity and preserves its returned stored target", async () => {
  h22RewriteGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  await controller.sendMessage("retain the current conversation");
  mocks.event({ type: "message.complete", session_id: "live-1", payload: { status: "complete", text: "answer" } });
  await vi.waitFor(() => expect(controller.getSurfaceState().activeRuns).toHaveLength(0));
  const target = controller.getConnectionSummary(), base = mocks.request.getMockImplementation()!; mocks.request.mockClear();
  await expect(controller.compressSession("topic", { ...target, generation: target.generation! - 1 })).rejects.toThrow("현재 연결과 세션");
  expect(mocks.request).not.toHaveBeenCalled();
  mocks.request.mockImplementation(async (method, params) => method === "session.compress" ? {
    status: "compressed", info: { stored_session_id: "compressed-tip", model: "a" }, messages: [{ role: "assistant", text: "official summary" }],
  } : base(method, params));
  await controller.compressSession("topic", target);
  expect(mocks.request).toHaveBeenCalledWith("session.compress", { session_id: "live-1", focus_topic: "topic" }, 660_000);
  expect(controller.getConnectionSummary().sessionId).toBe("compressed-tip");
  expect(controller.getSurfaceState().display?.messages[0].text).toBe("official summary");
  expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ connection: expect.objectContaining({ sessionId: "compressed-tip" }) }));
  await controller.disconnect();
});

it("preserves a pending compression when switching A/B and reopening its owned conversation", async () => {
  h22RewriteGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary(), base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "session.compress" ? { status: "pending" }
    : method === "session.resume" ? { session_id: "live-1", stored_session_id: "stored-1", running: true, inflight: null, messages: [], info: { running: true, model: "a" } }
      : base(method, params));
  await controller.compressSession("topic", target);
  mocks.event({ type: "status.update", session_id: "live-1", payload: { kind: "compressing", text: "working" } });
  await controller.createSession(); expect(controller.getSurfaceState().progress?.compression).toBeUndefined();
  expect(controller.getActiveWorkSessionIds()).toContain("stored-1");
  await controller.openStoredSession("stored-1", controller.getConnectionSummary());
  expect(controller.getSurfaceState().progress?.compression?.phase).toBe("pending");
  expect(controller.getSurfaceState().activeRuns).toHaveLength(0);
  mocks.event({ type: "status.update", session_id: "live-1", payload: { kind: "status", text: "ready" } });
  await vi.waitFor(() => expect(controller.getSurfaceState().progress?.compression?.phase).toBe("settled"));
  expect(controller.getSurfaceState().activeRuns).toHaveLength(0);
  expect(controller.getActiveWorkSessionIds()).toEqual([]);
  expect(mocks.request.mock.calls.filter(([method]) => method === "session.compress")).toHaveLength(1);
  await controller.disconnect();
});

it.each([false, true])("carries pending compression through replacement conversations on socket reconnect (background=%s)", async background => {
  h22RewriteGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  await controller.sendMessage("retain compression target");
  mocks.event({ type: "message.complete", session_id: "live-1", payload: { status: "complete", text: "answer" } });
  const target = controller.getConnectionSummary(), base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "session.compress" ? { status: "pending" }
    : method === "session.resume" ? params?.session_id === "stored-1"
      ? { session_id: "reconnected-live", stored_session_id: "stored-1", running: true, inflight: null, messages: [], info: { running: true, model: "a" } }
      : { session_id: `resumed-${params?.session_id}`, stored_session_id: params?.session_id, running: false, messages: [], info: { running: false, model: "a" } }
      : base(method, params));
  await controller.compressSession("topic", target);
  mocks.event({ type: "status.update", session_id: "live-1", payload: { kind: "compressing", text: "working" } });
  if (background) await controller.createSession();
  mocks.close(); expect(controller.getActiveWorkSessionIds()).toContain("stored-1"); await controller.connect();
  expect(controller.getSurfaceState().progress?.compression?.phase).toBe("unknown");
  expect(controller.getSurfaceState().activeRuns).toHaveLength(0);
  mocks.event({ type: "status.update", session_id: "reconnected-live", payload: { kind: "status", text: "ready" } });
  await vi.waitFor(() => expect(controller.getSurfaceState().progress?.compression?.phase).toBe("settled"));
  expect(controller.getSurfaceState().activeRuns).toHaveLength(0);
  expect(mocks.request.mock.calls.filter(([method]) => method === "session.compress")).toHaveLength(1);
  await controller.disconnect();
});

it("counts requesting/unknown compression for quit without fabricating a run", async () => {
  h22RewriteGateway(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const base = mocks.request.getMockImplementation()!; let reject!: (error: Error) => void;
  mocks.request.mockImplementation(async (method, params) => method === "session.compress" ? new Promise((_resolve, fail) => { reject = fail; }) : base(method, params));
  const pending = controller.compressSession("topic", controller.getConnectionSummary()), failed = expect(pending).rejects.toThrow();
  await vi.waitFor(() => expect(reject).toBeTypeOf("function"));
  expect(controller.getActiveRuns()).toEqual([]); expect(controller.getActiveWorkSessionIds()).toEqual(["stored-1"]);
  reject(new Error("response lost")); await failed;
  expect(controller.getActiveRuns()).toEqual([]); expect(controller.getActiveWorkSessionIds()).toEqual(["stored-1"]);
  mocks.event({ type: "status.update", session_id: "live-1", payload: { kind: "compressing", text: "working" } });
  mocks.event({ type: "status.update", session_id: "live-1", payload: { kind: "compacted", text: "done" } });
  await vi.waitFor(() => expect(controller.getActiveWorkSessionIds()).toEqual([]));
  await controller.disconnect();
});

it.each([false, true])("keeps the owned connection when an external active-profile change occurs during compression (disconnected=%s)", async disconnected => {
  h22RewriteGateway(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "session.compress" ? { status: "pending" } : base(method, params));
  await controller.compressSession("topic", controller.getConnectionSummary());
  if (disconnected) mocks.close();
  const closes = mocks.closeSocket.mock.calls.length, disconnects = mocks.disconnect.mock.calls.length;
  mocks.profile.mockReturnValue({ name: "next-profile", source: "active-profile" });
  try {
    await expect(controller.connect()).rejects.toThrow("활성 프로필");
    await expect(controller.sendMessage("keep input")).rejects.toThrow("활성 프로필");
    expect(mocks.closeSocket).toHaveBeenCalledTimes(closes); expect(mocks.disconnect).toHaveBeenCalledTimes(disconnects);
    expect(controller.getConnectionSummary().profileId).toBe("charlotte");
  } finally { mocks.profile.mockReturnValue({ name: "charlotte", source: "active-profile" }); await controller.disconnect(); }
});

it("counts restored compression while resume waits or rejects and reuses it on explicit reopen", async () => {
  h22RewriteGateway(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  await controller.sendMessage("retain target");
  mocks.event({ type: "message.complete", session_id: "live-1", payload: { status: "complete", text: "answer" } });
  const base = mocks.request.getMockImplementation()!; let reject!: (error: Error) => void;
  mocks.request.mockImplementation(async (method, params) => method === "session.compress" ? { status: "pending" }
    : method === "session.resume" ? new Promise((_done, fail) => { reject = fail; }) : base(method, params));
  await controller.compressSession("topic", controller.getConnectionSummary()); mocks.close();
  const connecting = controller.connect();
  await vi.waitFor(() => expect(reject).toBeTypeOf("function"));
  expect(controller.getActiveRuns()).toEqual([]); expect(controller.getActiveWorkSessionIds()).toEqual(["stored-1"]);
  reject(new GatewayRpcError(4004, "resume rejected")); await connecting;
  expect(controller.getActiveWorkSessionIds()).toEqual(["stored-1"]);
  mocks.request.mockImplementation(async (method, params) => method === "session.resume"
    ? { session_id: "resumed-live", stored_session_id: "stored-1", running: false, messages: [], info: { running: false } } : base(method, params));
  await controller.openStoredSession("stored-1", controller.getConnectionSummary());
  expect(controller.getSurfaceState().progress?.compression?.phase).toBe("settled");
  expect(controller.getActiveWorkSessionIds()).toEqual([]);
  await controller.disconnect();
});

it("separates configured defaults, runtime effort, wire effort and pending pins", async () => {
  h22ModelGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await controller.refreshSessionModelSettings(target);
  expect(controller.getConnectionSummary().modelSettings).toMatchObject({ configuredReasoning: "medium", configuredFast: "normal" });
  expect(controller.getConnectionSummary().modelSettings?.reasoningEffort).toBeUndefined();
  mocks.event({ type: "session.info", session_id: "live-1", payload: { reasoning_effort: "ultra", reasoning_effort_wire: "max", service_tier: "priority", fast: false } });
  await vi.waitFor(() => expect(controller.getConnectionSummary().modelSettings).toMatchObject({ reasoningEffort: "ultra", reasoningWire: "max", fast: false }));
  await controller.setSessionModelOption("reasoning", "low", target);
  expect(mocks.request).toHaveBeenCalledWith("config.set", { session_id: "live-1", key: "reasoning", value: "low", scope: "session" });
  expect(controller.getConnectionSummary().modelSettings).toMatchObject({ configuredReasoning: "low", reasoningPending: true });
  expect(controller.getConnectionSummary().modelSettings?.reasoningWire).toBeUndefined();
  mocks.event({ type: "session.info", session_id: "live-1", payload: { reasoning_effort: "ultra", reasoning_effort_wire: "max" } });
  await Promise.resolve();
  expect(controller.getConnectionSummary().modelSettings?.reasoningPending).toBe(true);
  expect(controller.getConnectionSummary().modelSettings?.reasoningWire).toBeUndefined();
  mocks.event({ type: "session.info", session_id: "live-1", payload: { reasoning_effort: "low", reasoning_effort_wire: "low" } });
  await vi.waitFor(() => expect(controller.getConnectionSummary().modelSettings).toMatchObject({ reasoningEffort: "low", reasoningWire: "low", reasoningPending: false }));
  await controller.setSessionModelOption("fast", "ultrafast", target);
  expect(controller.getConnectionSummary().modelSettings?.configuredFast).toBe("ultrafast");
  await controller.createSession();
  await controller.refreshSessionModelSettings(controller.getConnectionSummary());
  expect(controller.getConnectionSummary().modelSettings).toMatchObject({ configuredReasoning: "medium", configuredFast: "normal" });
  expect(controller.getConnectionSummary().modelSettings?.reasoningWire).toBeUndefined();
  await controller.disconnect();
  expect(controller.getConnectionSummary().modelSettings).toBeUndefined();
});

it("hides old speed reports until the requested tier and eligibility are confirmed", async () => {
  h22ModelGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  mocks.event({ type: "session.info", session_id: "live-1", payload: { service_tier: "", fast: false } });
  await controller.setSessionModelOption("fast", "fast", target);
  expect(controller.getConnectionSummary().modelSettings).toMatchObject({ configuredFast: "fast", speedPending: true });
  expect(controller.getConnectionSummary().modelSettings?.serviceTier).toBeUndefined();
  expect(controller.getConnectionSummary().modelSettings?.fast).toBeUndefined();
  mocks.event({ type: "session.info", session_id: "live-1", payload: { service_tier: "", fast: false } });
  await Promise.resolve();
  expect(controller.getConnectionSummary().modelSettings?.speedPending).toBe(true);
  mocks.event({ type: "session.info", session_id: "live-1", payload: { service_tier: "priority" } });
  await Promise.resolve();
  expect(controller.getConnectionSummary().modelSettings?.speedPending).toBe(true);
  mocks.event({ type: "session.info", session_id: "live-1", payload: { service_tier: "priority", fast: false } });
  await Promise.resolve();
  expect(controller.getConnectionSummary().modelSettings?.speedPending).toBe(true);
  expect(controller.getConnectionSummary().modelSettings?.fast).toBeUndefined();
  mocks.event({ type: "session.info", session_id: "live-1", payload: { service_tier: "priority", fast: true } });
  await vi.waitFor(() => expect(controller.getConnectionSummary().modelSettings).toMatchObject({ serviceTier: "priority", fast: true, speedPending: false }));
  await controller.setSessionModelOption("fast", "normal", target);
  expect(controller.getConnectionSummary().modelSettings?.speedPending).toBe(true);
  expect(controller.getConnectionSummary().modelSettings?.serviceTier).toBeUndefined();
  mocks.event({ type: "session.info", session_id: "live-1", payload: { service_tier: "", fast: true } });
  await Promise.resolve();
  expect(controller.getConnectionSummary().modelSettings?.speedPending).toBe(true);
  mocks.event({ type: "session.info", session_id: "live-1", payload: { service_tier: "", fast: false } });
  await vi.waitFor(() => expect(controller.getConnectionSummary().modelSettings).toMatchObject({ serviceTier: "", fast: false, speedPending: false }));
  mocks.request.mockRejectedValueOnce(new GatewayRpcError(4002));
  await expect(controller.setSessionModelOption("fast", "fast", target)).rejects.toThrow();
  expect(controller.getConnectionSummary().modelSettings).toMatchObject({ serviceTier: "", fast: false, speedPending: false });
  await controller.disconnect();
});

it.each(["reasoning", "fast"] as const)("does not restore %s pending after the other option is rejected", async confirmedKey => {
  h22ModelGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  mocks.request.mockRejectedValueOnce(new Error("timeout"));
  await expect(controller.setSessionModelOption(confirmedKey, confirmedKey === "reasoning" ? "high" : "fast", target)).rejects.toThrow("timeout");
  let rejectRpc!: (error: unknown) => void;
  mocks.request.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRpc = reject; }));
  const changing = controller.setSessionModelOption(confirmedKey === "reasoning" ? "fast" : "reasoning", confirmedKey === "reasoning" ? "fast" : "high", target);
  const rejected = expect(changing).rejects.toThrow();
  await vi.waitFor(() => expect(rejectRpc).toBeTypeOf("function"));
  mocks.event({ type: "session.info", session_id: "live-1", payload: confirmedKey === "reasoning"
    ? { reasoning_effort: "high", reasoning_effort_wire: "high" } : { service_tier: "priority", fast: true } });
  const expected = confirmedKey === "reasoning" ? { reasoningPending: false, reasoningEffort: "high", reasoningWire: "high" }
    : { speedPending: false, serviceTier: "priority", fast: true };
  await vi.waitFor(() => expect(controller.getConnectionSummary().modelSettings).toMatchObject(expected));
  rejectRpc(new GatewayRpcError(4002)); await rejected;
  expect(controller.getConnectionSummary().modelSettings).toMatchObject(expected);
  await controller.disconnect();
});

it.each(["reasoning", "fast"] as const)("reconciles a previous %s confirmation during a rejected replacement", async key => {
  for (const report of ["matching", "other-key", "wrong-value"] as const) {
    h22ModelGateway();
    const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
    const target = controller.getConnectionSummary();
    const matching = key === "reasoning" ? { reasoning_effort: "high", reasoning_effort_wire: "high" } : { service_tier: "priority", fast: true };
    // A report from before the uncertain change cannot confirm it after rollback.
    mocks.event({ type: "session.info", session_id: "live-1", payload: matching });
    mocks.request.mockRejectedValueOnce(new Error("timeout"));
    await expect(controller.setSessionModelOption(key, key === "reasoning" ? "high" : "fast", target)).rejects.toThrow("timeout");
    let rejectRpc!: (error: unknown) => void;
    mocks.request.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRpc = reject; }));
    const changing = controller.setSessionModelOption(key, key === "reasoning" ? "low" : "ultrafast", target);
    const rejected = expect(changing).rejects.toThrow();
    await vi.waitFor(() => expect(rejectRpc).toBeTypeOf("function"));
    mocks.event({ type: "session.info", session_id: "live-1", payload: report === "matching" ? matching
      : report === "other-key" ? (key === "reasoning" ? { service_tier: "", fast: false } : { reasoning_effort: "medium" })
      : key === "reasoning" ? { reasoning_effort: "medium", reasoning_effort_wire: "medium" } : { service_tier: "priority", fast: false } });
    rejectRpc(new GatewayRpcError(4002)); await rejected;
    const settings = controller.getConnectionSummary().modelSettings!;
    expect(Boolean(key === "reasoning" ? settings.reasoningPending : settings.speedPending)).toBe(report !== "matching");
    expect(key === "reasoning" ? settings.reasoningWire : settings.serviceTier).toBe(report === "matching" ? (key === "reasoning" ? "high" : "priority") : undefined);
    await controller.disconnect();
  }
});

it.each(["reasoning", "fast"] as const)("preserves %s boundaries for rejection, timeout and failed readback", async key => {
  for (const failure of ["rejected", "timeout", "readback"] as const) {
    h22ModelGateway();
    const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
    const target = controller.getConnectionSummary();
    await controller.refreshSessionModelSettings(target);
    mocks.event({ type: "session.info", session_id: "live-1", payload: {
      reasoning_effort: "medium", reasoning_effort_wire: "medium", service_tier: "", fast: false,
    } });
    const base = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method, params) => {
      if ((failure === "readback" && method === "config.get") || (failure !== "readback" && method === "config.set")) {
        throw failure === "timeout" ? new Error("timeout") : new GatewayRpcError(4002);
      }
      return base(method, params);
    });
    mocks.request.mockClear();
    await expect(controller.setSessionModelOption(key, key === "reasoning" ? "high" : "fast", target)).rejects.toThrow();
    const settings = controller.getConnectionSummary().modelSettings!;
    expect(key === "reasoning" ? settings.configuredFast : settings.configuredReasoning).toBe(key === "reasoning" ? "normal" : "medium");
    expect(key === "reasoning" ? settings.configuredReasoning : settings.configuredFast).toBe(failure === "rejected" ? (key === "reasoning" ? "medium" : "normal") : undefined);
    expect(Boolean(key === "reasoning" ? settings.reasoningPending : settings.speedPending)).toBe(failure !== "rejected");
    expect(key === "reasoning" ? settings.reasoningWire : settings.serviceTier).toBe(failure === "rejected" ? (key === "reasoning" ? "medium" : "") : undefined);
    expect(mocks.request.mock.calls.filter(([method]) => method === "config.set")).toHaveLength(1);
    await controller.disconnect();
  }
});

it("requires official capabilities, allowlisted session words and a current generation", async () => {
  h22ModelGateway({ reasoning: true, fast: false, ultrafast: false, can_disable_reasoning: false });
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary(); mocks.request.mockClear();
  for (const value of ["none", "show", "hide", "full", "high --global"]) await expect(controller.setSessionModelOption("reasoning", value, target)).rejects.toThrow("지원하는 추론");
  for (const value of ["fast", "ultrafast", "toggle", "auto"]) await expect(controller.setSessionModelOption("fast", value, target)).rejects.toThrow("지원하는 속도");
  await expect(controller.setSessionModelOption("arbitrary" as never, "high", target)).rejects.toThrow("추론 강도와 속도만");
  await expect(controller.setSessionModelOption("reasoning", "high", { ...target, generation: target.generation! - 1 })).rejects.toThrow("현재 연결과 세션");
  expect(mocks.request).not.toHaveBeenCalled();
  await controller.setSessionModelOption("fast", "normal", target);
  expect(controller.getConnectionSummary().modelSettings?.configuredFast).toBe("normal");
  await controller.disconnect();
});

it("v1.0.6 accepts persistent reasoning and enforces declared reasoning_efforts per model", async () => {
  const { values } = h22ModelGateway({
    reasoning: true,
    fast: false,
    ultrafast: false,
    can_disable_reasoning: true,
    persistent_reasoning: true,
    reasoning_efforts: ["medium", "high", "persistent"],
  });
  values.set("live-1", { reasoning: "persistent", fast: "normal" });
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await controller.refreshSessionModelSettings(target);
  expect(controller.getConnectionSummary().modelSettings?.configuredReasoning).toBe("persistent");
  await expect(controller.setSessionModelOption("reasoning", "low", target)).rejects.toThrow("지원하는 추론");
  await controller.setSessionModelOption("reasoning", "high", target);
  expect(controller.getConnectionSummary().modelSettings?.configuredReasoning).toBe("high");
  await controller.setSessionModelOption("reasoning", "persistent", target);
  expect(controller.getConnectionSummary().modelSettings?.configuredReasoning).toBe("persistent");
  await controller.disconnect();
});

it("drops stale option reads and never retries an uncertain session mutation", async () => {
  h22ModelGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary(), base = mocks.request.getMockImplementation()!;
  let resolve!: (value: unknown) => void;
  mocks.request.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const reading = controller.refreshSessionModelSettings(target), rejected = expect(reading).rejects.toThrow("선택");
  await controller.createSession(); resolve({ value: "ultra" }); await rejected;
  expect(controller.getConnectionSummary().modelSettings?.configuredReasoning).toBeUndefined();
  mocks.request.mockImplementation((method, params) => method === "config.set" ? Promise.reject(new Error("timeout")) : base(method, params));
  mocks.request.mockClear();
  await expect(controller.setSessionModelOption("reasoning", "high", controller.getConnectionSummary())).rejects.toThrow("timeout");
  expect(mocks.request.mock.calls.filter(([method]) => method === "config.set")).toHaveLength(1);
  expect(controller.getConnectionSummary().modelSettings?.configuredReasoning).toBeUndefined();
  expect(controller.getConnectionSummary().modelSettings?.error).toContain("자동으로 재전송하지 않았어");
  await controller.disconnect();
});

it.each(["cancel", "accept", "repeated", "stale"])("uses one explicit expensive-model confirmation (%s)", async mode => {
  h22ModelGateway();
  let confirm!: (value: boolean) => void;
  const ask = vi.fn(() => mode === "stale" ? new Promise<boolean>(done => { confirm = done; }) : Promise.resolve(mode !== "cancel"));
  const controller = new AgentController(vi.fn(), undefined, ask); await controller.initialize(); await controller.connect();
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation((method, params) => method === "config.set" && params?.key === "model"
    ? Promise.resolve(!params.confirm_expensive_model || mode === "repeated" ? { confirm_required: true, confirm_message: "Cost warning" } : { scope: "session", value: "b" }) : base(method, params));
  mocks.request.mockClear();
  const changing = controller.selectModel("p::b", controller.getConnectionSummary());
  if (mode === "stale") {
    const rejected = expect(changing).rejects.toThrow("세션");
    await vi.waitFor(() => expect(confirm).toBeTypeOf("function")); await controller.disconnect(); confirm(true); await rejected;
  } else if (mode === "repeated") await expect(changing).rejects.toThrow("Cost warning");
  else await changing;
  const sets = mocks.request.mock.calls.filter(([method]) => method === "config.set");
  expect(sets).toHaveLength(mode === "accept" || mode === "repeated" ? 2 : 1);
  expect(sets[0][1]).not.toHaveProperty("confirm_expensive_model");
  if (sets.length === 2) expect(sets[1][1]).toHaveProperty("confirm_expensive_model", true);
  if (mode === "accept") expect(controller.getConnectionSummary().model).toBe("b");
  if (mode === "cancel") expect(controller.getConnectionSummary().model).toBe("a");
  await controller.disconnect();
});

it("keeps deferred model selection pending until a matching official turn starts", async () => {
  h22ModelGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  mocks.request.mockResolvedValueOnce({ scope: "session", value: "b", deferred: true });
  await controller.selectModel("p::b", controller.getConnectionSummary());
  expect(controller.getConnectionSummary().modelSettings?.modelPending).toEqual({ id: "b", provider: "p" });
  await expect(controller.setSessionModelOption("reasoning", "high", controller.getConnectionSummary())).rejects.toThrow("예약한 모델");
  mocks.event({ type: "session.info", session_id: "live-1", payload: { model: "b", provider: "other" } });
  mocks.event({ type: "message.start", session_id: "live-1" });
  expect(controller.getConnectionSummary().modelSettings?.modelPending).toEqual({ id: "b", provider: "p" });
  mocks.event({ type: "session.info", session_id: "live-1", payload: { model: "b", provider: "p", reasoning_effort: "ultra", reasoning_effort_wire: "max" } });
  await vi.waitFor(() => expect(controller.getConnectionSummary().model).toBe("b"));
  expect(controller.getConnectionSummary().modelSettings?.reasoningWire).toBeUndefined();
  mocks.event({ type: "message.start", session_id: "live-1" });
  expect(controller.getConnectionSummary().modelSettings?.modelPending).toBeUndefined();
  expect(controller.getConnectionSummary().modelSettings?.reasoningWire).toBe("max");
  await controller.disconnect();
});

it("renames only the selected live session and preserves a confirmed title when list refresh fails", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  mocks.request.mockResolvedValueOnce({ sessions: [{ id: "stored-new", title: "before" }] });
  await controller.refreshSessions();
  const target = controller.getConnectionSummary();
  for (const title of ["   ", "a".repeat(121)]) await expect(controller.renameSession(title, target)).rejects.toThrow("1~120");
  await expect(controller.renameSession("after", { ...target, sessionId: "stale" })).rejects.toThrow("현재 연결과 세션");
  mocks.request.mockResolvedValueOnce({ title: "after", pending: false }).mockRejectedValueOnce(new Error("list offline"));
  await controller.renameSession("  after  ", target);
  expect(mocks.request).toHaveBeenCalledWith("session.title", { session_id: "live-new", title: "after" });
  expect(controller.getConnectionSummary()).toMatchObject({ sessionId: "stored-new", sessions: [{ id: "stored-new", title: "after" }], sessionListError: expect.any(String) });
  mocks.request.mockResolvedValueOnce({ title: "deferred", pending: true });
  await expect(controller.renameSession("deferred", target)).rejects.toThrow("제목 저장 완료");
  expect(controller.getConnectionSummary().sessions?.[0].title).toBe("after");
  mocks.request.mockRejectedValueOnce(new GatewayRpcError(-32601));
  await expect(controller.renameSession("unsupported", target)).rejects.toThrow("이름 변경을 지원하지");
  expect(controller.getConnectionSummary().sessions?.[0].title).toBe("after");
});

it("rejects duplicate renames and drops the old result after the selected session changes", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  let finish!: (value: object) => void;
  mocks.request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const rename = controller.renameSession("late", controller.getConnectionSummary());
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await expect(controller.renameSession("duplicate", controller.getConnectionSummary())).rejects.toThrow("제목 저장이 끝난");
  mocks.request.mockImplementation(async (method: string) => method === "session.create"
    ? { session_id: "next-live", stored_session_id: "next-stored", messages: [], info: {} }
    : method === "session.list" ? { sessions: [{ id: "next-stored", title: "next" }] } : {});
  await controller.createSession();
  finish({ title: "late", pending: false });
  await expect(rename).rejects.toThrow("세션이 바뀌었어");
  expect(controller.getConnectionSummary()).toMatchObject({ sessionId: "next-stored", sessions: [{ title: "next" }] });
});

it("uses the current Gateway catalog and dispatches a skill into the same live session", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit);
  await controller.initialize(); await controller.connect();
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "commands.catalog") return { skills: { "/review": {} }, canon: {}, pairs: [["/review", "Review"]] };
    if (method === "command.dispatch") return { type: "skill", message: "server-expanded-skill", display: "/review task" };
    return { status: "streaming" };
  });
  expect(await controller.listSkills()).toEqual([{ name: "review", description: "Review" }]);
  await controller.sendMessage("/review task");
  await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: "conversation.delivery", status: "accepted" })));
  expect(mocks.request).toHaveBeenCalledWith("command.dispatch", { session_id: "live-new", name: "review", arg: "task" });
  expect(mocks.request).toHaveBeenLastCalledWith("prompt.submit", { session_id: "live-new", text: "server-expanded-skill" });
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: "conversation.user", text: "/review task" }));
  await expect(controller.steerActiveRun("/review another task")).rejects.toThrow("현재 실행이 끝난 뒤");
  expect(mocks.request.mock.calls.some(([method]) => method === "session.steer")).toBe(false);
});

it("rejects stale catalogs and unknown slash invocations without dispatching", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit);
  await controller.initialize(); await controller.connect();
  mocks.request.mockResolvedValue({ skills: {}, pairs: [], canon: {} });
  const receipt = await controller.sendMessage("/missing args");
  await vi.waitFor(() => expect(emit).toHaveBeenCalledWith({ type: "conversation.delivery", sessionId: "stored-new", runId: receipt!.runId, status: "failed" }));
  expect(mocks.request.mock.calls.some(([method]) => method === "command.dispatch" || method === "prompt.submit")).toBe(false);
  let finish!: (value: object) => void;
  mocks.request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const listing = controller.listSkills();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await controller.disconnect(); finish({ skills: { "/old": {} }, pairs: [], canon: {} });
  await expect(listing).rejects.toThrow("연결이 바뀌었어");
  await expect(controller.listSkills()).rejects.toThrow("연결되지");
  expect(mocks.connect).toHaveBeenCalledOnce();
});

it("reports unsupported Gateway skill RPCs without returning a local catalog", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  mocks.request.mockRejectedValueOnce(new GatewayRpcError(-32601));
  await expect(controller.listSkills()).rejects.toThrow("스킬 목록·프로필 조회를 지원하지 않아");
});

it("discards a billing reply after disconnect instead of leaking it into the next target", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  let finish!: (value: object) => void;
  mocks.request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const refresh = controller.refreshAccountUsage();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await controller.disconnect();
  finish({ ok: true, available: true, subscription_remaining_display: "$10.00" });
  await refresh;
  expect(controller.getConnectionSummary().accountUsage).toBeUndefined();
});

it("distinguishes an unsupported account usage RPC from a connection failure", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  mocks.request.mockRejectedValueOnce(new GatewayRpcError(-32601));
  await controller.refreshAccountUsage();
  expect(controller.getConnectionSummary().accountUsage).toEqual({ state: "unavailable" });
  mocks.request.mockRejectedValueOnce(new Error("network"));
  await controller.refreshAccountUsage();
  expect(controller.getConnectionSummary().accountUsage).toEqual({ state: "error" });
});

it("changes only the selected session model and preserves server selection on failure", async () => {
  modelGateway();
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  await controller.selectModel("p::b", controller.getConnectionSummary());
  expect(mocks.request).toHaveBeenCalledWith("config.set", { session_id: "live-new", key: "model", value: "b --provider p --session" });
  expect(controller.getConnectionSummary()).toMatchObject({ model: "b", modelOptions: { model: "b", provider: "p" } });
  mocks.request.mockRejectedValueOnce(new Error("switch failed"));
  await expect(controller.selectModel("p::a", controller.getConnectionSummary())).rejects.toThrow("switch failed");
  expect(controller.getConnectionSummary().model).toBe("b");
  await expect(controller.selectModel("p::missing", controller.getConnectionSummary())).rejects.toThrow("현재 서버 목록");
  await expect(controller.selectModel("p::a", { ...controller.getConnectionSummary(), sessionId: "old" })).rejects.toThrow("선택한 연결이나 세션");
});

it("prevents sends during model mutation and ignores its reply after disconnect", async () => {
  modelGateway();
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  let finish!: (value: object) => void;
  mocks.request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const changing = controller.selectModel("p::b", controller.getConnectionSummary());
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await expect(controller.sendMessage("hello")).rejects.toThrow("모델 변경");
  await expect(controller.selectModel("p::a", controller.getConnectionSummary())).rejects.toThrow("모델 변경");
  await controller.disconnect();
  finish({ scope: "session", value: "b" });
  await expect(changing).rejects.toThrow("연결이 바뀌었어");
  expect(controller.getConnectionSummary()).toMatchObject({ state: "disconnected" });
  expect(controller.getConnectionSummary().modelOptions).toBeUndefined();
});

it.each([undefined, "a".repeat(64)])("does not auto-resume a local saved session with an unknown or different target: %s", async (sessionTargetId) => {
  mocks.load.mockResolvedValue({ ...structuredClone(defaultSettings), connection: { ...defaultSettings.connection,
    sessionId: "foreign-stored", sessionProfileId: "charlotte", sessionTargetId } });
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  expect(mocks.request.mock.calls.some(([method]) => method === "session.resume")).toBe(false);
  expect(controller.getConnectionSummary().sessionId).toBe("stored-new");
  expect(controller.getSettings().connection.sessionId).toBe("foreign-stored");
  await controller.disconnect();
});

it("drops the previous local restore snapshot when the home changes under the same profile name", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  const internals = controller as unknown as { profileResolver: { resolveLocalProfile: typeof mocks.profile; findRuntimeRoot: () => string } };
  internals.profileResolver = { resolveLocalProfile: mocks.profile, findRuntimeRoot: () => `${process.cwd()}/other-home` };
  mocks.request.mockClear();
  await controller.connect();
  expect(mocks.disconnect).toHaveBeenCalledOnce();
  expect(mocks.request.mock.calls.some(([method]) => method === "session.resume")).toBe(false);
  expect(mocks.request.mock.calls.some(([method]) => method === "session.create")).toBe(true);
  await controller.disconnect();
});

it("auto-connects without API keys, uses the ready endpoint, and preserves stored history identity", async () => {
  const stored = structuredClone(defaultSettings);
  stored.connection.sessionId = "saved-session";
  stored.connection.sessionBaseUrl = "http://old-api:8642";
  mocks.load.mockResolvedValue(stored);
  const controller = new AgentController(vi.fn());
  await controller.initialize();
  expect(controller.shouldAutoConnect()).toBe(true);
  await Promise.all([controller.connect(), controller.connect()]);
  expect(mocks.connect).toHaveBeenCalledOnce();
  expect(mocks.connect).toHaveBeenCalledWith(stored.connection, false, fixtureLocalTarget(), { initialRetry: true });
  expect(controller.getConnectionSummary()).toMatchObject({ state: "connected", baseUrl: "http://127.0.0.1:32123", capabilities: { features: { run_submission: true } } });
  expect(controller.getConnectionSummary().sessionId).toBe("stored-new");
  expect(controller.getSettings().connection).toEqual(stored.connection);
  expect(mocks.save).not.toHaveBeenCalled();
});

it("opens the login window on automatic remote connect and suppresses repopup after it closes", async () => {
  mocks.load.mockResolvedValue({ ...structuredClone(defaultSettings), connection: {
    mode: "remote", routing: "pinned", transport: "gateway", baseUrl: "https://remote.example",
  } });
  const controller = new AgentController(vi.fn());
  await controller.initialize();
  // 자동 연결도 인증이 필요하면 로그인 창을 연다.
  mocks.connect.mockRejectedValueOnce(new GatewayLoginError("Gateway 로그인을 취소했어."));
  await expect(controller.connect()).rejects.toThrow("취소");
  expect(mocks.connect).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "remote" }), true, undefined, { initialRetry: true });
  // 창이 결과 없이 닫힌 뒤의 자동 재시도는 창을 다시 띄우지 않고 배너로 남는다.
  mocks.connect.mockRejectedValueOnce(new GatewayAuthError(401));
  await expect(controller.connect()).rejects.toThrow("로그인이 필요");
  expect(mocks.connect).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "remote" }), false, undefined, { initialRetry: true });
  // 사용자가 다시 연결을 누르면 억제가 풀리고, 성공한 연결은 억제를 초기화한다.
  mocks.connect.mockResolvedValueOnce({ baseUrl: "https://remote.example", source: "remote" });
  await controller.connect(true);
  expect(mocks.connect).toHaveBeenLastCalledWith(expect.objectContaining({ mode: "remote" }), true, undefined, { initialRetry: true });
  await controller.disconnect();
});

it("does not let a stale generation's login failure suppress auto-login", async () => {
  mocks.load.mockResolvedValue({ ...structuredClone(defaultSettings), connection: {
    mode: "remote", routing: "pinned", transport: "gateway", baseUrl: "https://a.example",
  } });
  const controller = new AgentController(vi.fn());
  await controller.initialize();
  let rejectA!: (error: Error) => void;
  mocks.connect.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectA = reject; }));
  const pending = controller.connect();
  // 로그인 창이 열린 상태(gateway.connect 진행 중)에서
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledOnce());
  // 다른 세대의 연결 해제(대상 전환·연결 해제)가 진행 중 로그인 창을 파괴한다고 가정한다.
  await controller.disconnect();
  rejectA(new GatewayLoginError("Gateway 로그인을 취소했어."));
  await expect(pending).rejects.toThrow("취소");
  // 구 세대의 취소는 억제에 반영되지 않아 다음 자동 연결도 로그인 창을 연다.
  mocks.connect.mockResolvedValueOnce({ baseUrl: "https://a.example", source: "remote" });
  await controller.connect();
  expect(mocks.connect).toHaveBeenLastCalledWith(expect.objectContaining({ baseUrl: "https://a.example" }), true, undefined, { initialRetry: true });
  await controller.disconnect();
});

it("awaits owned shutdown on quit and prevents late startup from marking the app connected", async () => {
  let finishStart!: (value: object) => void;
  let finishStop!: () => void;
  mocks.connect.mockReturnValue(new Promise((resolve) => { finishStart = resolve; }));
  const controller = new AgentController(vi.fn());
  await controller.initialize();
  const connecting = controller.connect(true);
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledOnce());
  mocks.disconnect.mockReturnValue(new Promise<void>((resolve) => { finishStop = resolve; }));
  let quitComplete = false;
  const quitting = controller.prepareForQuit().then(() => { quitComplete = true; });
  await Promise.resolve();
  expect(quitComplete).toBe(false);
  finishStop();
  await quitting;
  finishStart({ baseUrl: "http://127.0.0.1:32123", profileId: "charlotte", source: "active-profile" });
  await connecting;
  expect(controller.getConnectionSummary().state).toBe("disconnected");
  await controller.connect(true);
  expect(mocks.connect).toHaveBeenCalledOnce();
});

it("retains the owned connection after a failed shutdown so quit can retry", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize();
  await controller.connect();
  mocks.disconnect.mockRejectedValueOnce(new Error("stop failed")).mockResolvedValueOnce(undefined);
  await expect(controller.prepareForQuit()).rejects.toThrow("stop failed");
  await controller.prepareForQuit();
  expect(mocks.disconnect).toHaveBeenCalledTimes(2);
});

it("retries failed identity persistence before allowing a prompt submission", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit);
  await controller.initialize();
  await controller.connect();
  mocks.save.mockRejectedValueOnce(new Error("disk busy")).mockResolvedValueOnce(undefined);
  const receipt = await controller.sendMessage("hello");
  await vi.waitFor(() => expect(emit).toHaveBeenCalledWith({ type: "conversation.delivery", sessionId: "stored-new", runId: receipt!.runId, status: "failed" }));
  expect(mocks.request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
  mocks.request.mockImplementation(async () => {
    expect(mocks.save).toHaveBeenCalledTimes(2);
    return { status: "streaming" };
  });
  await controller.sendMessage("hello");
  await vi.waitFor(() => expect(mocks.request).toHaveBeenLastCalledWith("prompt.submit", { session_id: "live-new", text: "hello" }));
  expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ connection: expect.objectContaining({
    sessionId: "stored-new", sessionProfileId: "charlotte", sessionBaseUrl: "http://127.0.0.1:32123",
  }) }));
});

it("replaces the scoped server list, preserves rows on errors, and drops obsolete replies", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  mocks.request.mockResolvedValueOnce({ sessions: [{ id: "old", title: "기존" }] });
  await controller.refreshSessions();
  expect(mocks.request).toHaveBeenLastCalledWith("session.list", { profile: "charlotte", limit: 200, include_hidden: false });
  mocks.request.mockRejectedValueOnce(new GatewayRpcError(5006));
  await controller.refreshSessions();
  expect(controller.getConnectionSummary()).toMatchObject({ state: "connected", sessions: [{ id: "old" }], sessionListLoading: false });
  expect(controller.getConnectionSummary().sessionListError).toContain("목록");
  let finish!: (value: object) => void;
  mocks.request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const old = controller.refreshSessions();
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  mocks.request.mockResolvedValueOnce({ sessions: [] });
  await controller.refreshSessions();
  finish({ sessions: [{ id: "stale" }] }); await old;
  expect(controller.getConnectionSummary()).toMatchObject({ sessions: [], sessionListLoading: false });
  expect(controller.getConnectionSummary().sessionListError).toBeUndefined();
  mocks.request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const disconnected = controller.refreshSessions();
  await vi.waitFor(() => expect(controller.getConnectionSummary().sessionListLoading).toBe(true));
  await controller.disconnect(); finish({ sessions: [{ id: "wrong-server" }] }); await disconnected;
  expect(controller.getConnectionSummary().sessions).toBeUndefined();
  await expect(controller.refreshSessions()).rejects.toThrow("연결되지");
  expect(mocks.connect).toHaveBeenCalledOnce();
});

/**
 * `session.list`는 합성 행 `total`개 중 요청한 limit만큼 돌려주고, 재연결의 `session.resume`은
 * 요청한 저장 ID를 그대로 연다. 나머지는 기본 mock을 따른다.
 */
function syntheticSessionList(total: number) {
  const baseRequest = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "session.list"
    ? { sessions: Array.from({ length: Math.min(total, params.limit) }, (_, index) => ({ id: `s${index}`, title: `세션 ${index}` })) }
    : method === "session.resume" ? { session_id: `live-${params.session_id}`, stored_session_id: params.session_id, messages: [], info: {} }
      : baseRequest(method, params));
}

it("marks a full recent window, expands the limit in steps, and resets it for a new connection", async () => {
  syntheticSessionList(250);
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  expect(controller.getConnectionSummary()).toMatchObject({ sessionListLimit: 200, sessionListMayHaveMore: true });
  expect(controller.getConnectionSummary().sessions).toHaveLength(200);
  const target = controller.getConnectionSummary();
  await expect(controller.loadMoreSessions({ ...target, profileId: "other" })).rejects.toThrow("다시 불러와");
  await controller.loadMoreSessions(target);
  expect(mocks.request).toHaveBeenLastCalledWith("session.list", { profile: "charlotte", limit: 400, include_hidden: false });
  expect(controller.getConnectionSummary()).toMatchObject({ sessionListLimit: 400, sessionListMayHaveMore: false });
  expect(controller.getConnectionSummary().sessions).toHaveLength(250);
  // 서버가 요청보다 적게 돌려준 목록은 더 늘리지 않는다.
  mocks.request.mockClear();
  await controller.loadMoreSessions(controller.getConnectionSummary());
  expect(mocks.request).not.toHaveBeenCalled();
  // 같은 연결 안의 새로고침·숨김 포함 전환은 확대한 limit을 유지한다.
  await controller.refreshSessions(true);
  expect(mocks.request).toHaveBeenLastCalledWith("session.list", { profile: "charlotte", limit: 400, include_hidden: true });
  await controller.disconnect(); await controller.connect();
  expect(mocks.request).toHaveBeenLastCalledWith("session.list", { profile: "charlotte", limit: 200, include_hidden: false });
  expect(controller.getConnectionSummary()).toMatchObject({ sessionListLimit: 200, sessionListMayHaveMore: true });
});

it("stops expanding at the app cap and keeps the boundary visible", async () => {
  syntheticSessionList(5000);
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  for (const limit of [400, 600, 800, 1000]) {
    await controller.loadMoreSessions(controller.getConnectionSummary());
    expect(mocks.request).toHaveBeenLastCalledWith("session.list", expect.objectContaining({ limit }));
  }
  expect(controller.getConnectionSummary()).toMatchObject({ sessionListLimit: 1000, sessionListMayHaveMore: true });
  expect(controller.getConnectionSummary().sessions).toHaveLength(1000);
  mocks.request.mockClear();
  await controller.loadMoreSessions(controller.getConnectionSummary());
  expect(mocks.request).not.toHaveBeenCalled();
});

it("drops an in-flight expansion when a newer list request or a new connection replaces it", async () => {
  syntheticSessionList(1000);
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  let finish!: (value: object) => void;
  const hold = () => mocks.request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  hold();
  const expanding = controller.loadMoreSessions(controller.getConnectionSummary());
  await vi.waitFor(() => expect(controller.getConnectionSummary().sessionListLoading).toBe(true));
  // 더 새로운 요청은 확대한 limit을 이어받고, 늦게 끝난 이전 응답은 버린다.
  await controller.refreshSessions();
  expect(mocks.request).toHaveBeenLastCalledWith("session.list", expect.objectContaining({ limit: 400 }));
  finish({ sessions: [{ id: "stale" }] }); await expanding;
  expect(controller.getConnectionSummary()).toMatchObject({ sessionListLimit: 400, sessionListLoading: false });
  expect(controller.getConnectionSummary().sessions).toHaveLength(400);
  hold();
  const replaced = controller.loadMoreSessions(controller.getConnectionSummary());
  await vi.waitFor(() => expect(controller.getConnectionSummary().sessionListLoading).toBe(true));
  await controller.disconnect(); await controller.connect();
  finish({ sessions: [{ id: "previous-connection" }] }); await replaced;
  expect(controller.getConnectionSummary()).toMatchObject({ sessionListLimit: 200, sessionListMayHaveMore: true });
  expect(controller.getConnectionSummary().sessions?.some((session) => session.id === "previous-connection")).toBe(false);
});

/** REST `/api/profiles/sessions`는 출처 슬라이스를 따로 조회하고 `total`로 더 불러오기 여부를 판단한다. */
function syntheticRestSessions(conversations: object[], runs: object[],
    totals?: { conversations?: number; runs?: number }) {
  mocks.listSessionsRest.mockImplementation(async (_profile: string, options: { source?: string }) =>
    options.source === "cron"
      ? { sessions: runs, total: totals?.runs ?? runs.length, errors: [] }
      : { sessions: conversations, total: totals?.conversations ?? conversations.length, errors: [] });
}

it("merges source-aware REST slices and keeps channel metadata for grouping", async () => {
  syntheticRestSessions(
    [{ id: "chat", title: "주제 대화", source: "desktop", last_active: 100 },
      { id: "tg", title: "텔레그램", source: "telegram", last_active: 90,
        origin_json: JSON.stringify({ platform: "telegram", chat_id: "42", chat_type: "group", thread_id: "7" }) }],
    [{ id: "cron-1", title: "실행", source: "cron", last_active: 200 }]);
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  // REST 슬라이스로 충분하면 혼합 WS 목록을 요청하지 않는다.
  expect(mocks.request.mock.calls.filter(([method]) => method === "session.list")).toHaveLength(0);
  expect(mocks.listSessionsRest).toHaveBeenCalledWith("charlotte", expect.objectContaining({
    excludeSources: expect.arrayContaining(["cron", "oneshot", "kanban", "tool"]) }));
  expect(mocks.listSessionsRest).toHaveBeenCalledWith("charlotte", expect.objectContaining({ source: "cron" }));
  const sessions = controller.getConnectionSummary().sessions!;
  // 각 슬라이스가 자체 한도를 갖고 병합 목록은 최근 활동순을 유지한다.
  expect(sessions.map((session) => session.id)).toEqual(["cron-1", "chat", "tg"]);
  expect(sessions.find((session) => session.id === "tg")).toMatchObject({ source: "telegram",
    origin: { platform: "telegram", chatId: "42", chatType: "group", threadId: "7" } });
});

it("falls back to the WS list only when the REST route is missing", async () => {
  const baseRequest = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method: string, params: Record<string, unknown>) => method === "session.list"
    ? { sessions: [{ id: "ws-1", title: "구서버" }] } : baseRequest(method, params));
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  expect(mocks.request).toHaveBeenCalledWith("session.list", expect.objectContaining({ include_hidden: false }));
  expect(controller.getConnectionSummary()).toMatchObject({ sessions: [{ id: "ws-1" }] });
  expect(controller.getConnectionSummary().sessionListError).toBeUndefined();
});

it("surfaces REST failures instead of silently falling back to the mixed list", async () => {
  mocks.listSessionsRest.mockRejectedValue(new GatewayAuthError(403));
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  expect(controller.getConnectionSummary().sessionListError).toContain("목록");
  expect(mocks.request.mock.calls.filter(([method]) => method === "session.list")).toHaveLength(0);
});

it("reports a partial-profile REST response as a list failure", async () => {
  mocks.listSessionsRest.mockImplementation(async (_profile: string, options: { source?: string }) =>
    options.source === "cron" ? { sessions: [], total: 0, errors: [] }
      : { sessions: [], total: 0, errors: [{ profile: "charlotte", error: "locked" }] });
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  expect(controller.getConnectionSummary().sessionListError).toContain("목록");
});

it("expands REST slices up to the server ceiling and then marks the boundary", async () => {
  mocks.listSessionsRest.mockImplementation(async (_profile: string, options: { source?: string; limit?: number }) =>
    options.source === "cron" ? { sessions: [], total: 0, errors: [] }
      : { sessions: Array.from({ length: Math.min(600, options.limit ?? 200) },
          (_, index) => ({ id: `s${index}`, last_active: 1000 - index })), total: 600, errors: [] });
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  expect(controller.getConnectionSummary()).toMatchObject({ sessionListLimit: 200, sessionListMayHaveMore: true });
  await controller.loadMoreSessions(controller.getConnectionSummary());
  expect(mocks.listSessionsRest).toHaveBeenLastCalledWith("charlotte", expect.objectContaining({ limit: 400 }));
  await controller.loadMoreSessions(controller.getConnectionSummary());
  expect(mocks.listSessionsRest).toHaveBeenLastCalledWith("charlotte", expect.objectContaining({ limit: 500 }));
  expect(controller.getConnectionSummary()).toMatchObject({
    sessionListLimit: 500, sessionListMayHaveMore: true, sessionListServerCapped: true });
  expect(controller.getConnectionSummary().sessions).toHaveLength(500);
  // 서버 상한에 닿으면 더 불러오기를 반복 요청하지 않는다.
  mocks.listSessionsRest.mockClear();
  await controller.loadMoreSessions(controller.getConnectionSummary());
  expect(mocks.listSessionsRest).not.toHaveBeenCalled();
});

it("keeps the WS list for hidden-inclusive queries even when REST is available", async () => {
  syntheticRestSessions([], []);
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  mocks.listSessionsRest.mockClear();
  mocks.request.mockResolvedValueOnce({ sessions: [{ id: "hidden-1", hidden: true }] });
  await controller.refreshSessions(true);
  expect(mocks.listSessionsRest).not.toHaveBeenCalled();
  expect(mocks.request).toHaveBeenLastCalledWith("session.list", expect.objectContaining({ include_hidden: true }));
  expect(controller.getConnectionSummary().sessionListIncludesHidden).toBe(true);
});

it("resumes a session only visible in the expanded list and reports its resume failure", async () => {
  syntheticSessionList(250);
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  await expect(controller.switchSession("s230", controller.getConnectionSummary())).rejects.toThrow("다시 선택");
  await controller.loadMoreSessions(controller.getConnectionSummary());
  const baseRequest = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "session.resume"
    ? { session_id: "live-230", stored_session_id: "s230", messages: [], info: {} }
    : baseRequest(method, params));
  await controller.switchSession("s230", controller.getConnectionSummary());
  expect(mocks.request).toHaveBeenCalledWith("session.resume", { session_id: "s230", profile: "charlotte" });
  expect(controller.getConnectionSummary()).toMatchObject({ sessionId: "s230", sessionListLimit: 400 });
  mocks.request.mockImplementation(async (method, params) => method === "session.resume"
    ? Promise.reject(new GatewayRpcError(4007, "session not found"))
    : baseRequest(method, params));
  await expect(controller.switchSession("s240", controller.getConnectionSummary())).rejects.toThrow();
  expect(controller.getConnectionSummary().sessionId).toBe("s230");
  expect(mocks.request.mock.calls.filter(([method]) => method === "session.create")).toHaveLength(1);
});

it("resumes a listed session by stored ID, follows its successor, and refreshes after creating a transient draft", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit);
  await controller.initialize(); await controller.connect();
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "session.list") return { sessions: [{ id: "stored-old", title: "이전" }] };
    if (method === "session.resume") return { session_id: "live-tip", stored_session_id: "stored-tip", messages: [{ role: "user", content: "history" }], info: {} };
    if (method === "session.create") return { session_id: "live-draft", stored_session_id: "draft", messages: [], info: {} };
    return {};
  });
  await controller.refreshSessions();
  const target = controller.getConnectionSummary();
  await expect(controller.switchSession("stored-old", { ...target, profileId: "other" })).rejects.toThrow("다시 선택");
  await expect(controller.switchSession("unlisted", target)).rejects.toThrow("다시 선택");
  await controller.switchSession("stored-old", target);
  expect(mocks.request).toHaveBeenCalledWith("session.resume", { session_id: "stored-old", profile: "charlotte" });
  expect(controller.getConnectionSummary().sessionId).toBe("stored-tip");
  expect(controller.getSettings().connection.sessionId).toBe("stored-tip");
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: "session.history", sessionId: "stored-tip" }));
  await controller.createSession();
  expect(controller.getConnectionSummary().sessionId).toBe("draft");
  expect(controller.getSettings().connection.sessionId).toBeUndefined();
  expect(controller.getConnectionSummary().sessions?.some((s) => s.id === "draft")).toBe(false);
  expect(mocks.request).toHaveBeenLastCalledWith("session.list", { profile: "charlotte", limit: 200, include_hidden: false });
  mocks.request.mockRejectedValueOnce(new Error("resume failed"));
  await expect(controller.switchSession("stored-old", controller.getConnectionSummary())).rejects.toThrow("resume failed");
  expect(controller.getConnectionSummary().sessionId).toBe("draft");
});

it("pins a session under the current connection scope and opens an off-list pin", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "session.list") return { sessions: [{ id: "s1", title: "주제 대화" }] };
    if (method === "session.resume") return { session_id: "live-x", stored_session_id: "archived-1", messages: [], info: {} };
    return {};
  });
  await controller.refreshSessions();
  const target = controller.getConnectionSummary();
  await expect(controller.setSessionPinned("s1", true, { ...target, profileId: "other" })).rejects.toThrow("다시 선택");
  await controller.setSessionPinned("s1", true, target);
  expect(controller.getConnectionSummary().pinnedSessions)
    .toEqual([expect.objectContaining({ id: "s1", title: "주제 대화" })]);
  const saved = mocks.save.mock.calls.at(-1)?.[0] as { pinnedSessions?: Record<string, Array<{ id: string }>> };
  expect(Object.values(saved.pinnedSessions ?? {}).flat().map((pin) => pin.id)).toEqual(["s1"]);
  // 목록 밖 세션은 switchSession이 거절하지만 명시적 이어가기로 열어볼 수 있다.
  await expect(controller.switchSession("archived-1", target)).rejects.toThrow("다시 선택");
  await controller.openStoredSession("archived-1", target);
  expect(mocks.request).toHaveBeenCalledWith("session.resume", { session_id: "archived-1", profile: "charlotte" });
  expect(controller.getConnectionSummary().sessionId).toBe("archived-1");
  await controller.setSessionPinned("s1", false, target);
  expect(controller.getConnectionSummary().pinnedSessions).toBeUndefined();
});

it("hydrates off-list pins by exact ID and marks missing ones without dropping them", async () => {
  const scope = fixtureLocalTarget().targetId;
  mocks.load.mockResolvedValue({ ...structuredClone(defaultSettings),
    pinnedSessions: { [scope]: [
      { id: "old-pin", title: "기억된 제목", pinnedAt: 1 },
      { id: "gone-pin", title: "사라진 세션", pinnedAt: 2 },
    ] } });
  mocks.listSessionsRest.mockImplementation(async () => ({ sessions: [], total: 0, errors: [] }));
  mocks.getSessionDetail.mockImplementation(async (id: string) => {
    if (id === "old-pin") return { id: "old-pin", title: "서버 제목", preview: "최근 답변" };
    if (id === "gone-pin") throw new GatewayAuthError(404);
    throw new Error("unexpected id");
  });
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  await controller.refreshSessions();
  const pins = controller.getConnectionSummary().pinnedSessions;
  expect(pins).toEqual([
    expect.objectContaining({ id: "old-pin", title: "서버 제목", preview: "최근 답변" }),
    expect.objectContaining({ id: "gone-pin", missing: true }),
  ]);
  const saved = mocks.save.mock.calls.at(-1)?.[0] as { pinnedSessions?: Record<string, Array<{ id: string; title?: string; missing?: boolean }>> };
  const stored = saved.pinnedSessions?.[scope];
  expect(stored).toEqual([
    expect.objectContaining({ id: "old-pin", title: "서버 제목" }),
    expect.objectContaining({ id: "gone-pin", missing: true }),
  ]);
});

it("migrates a pin to the resolved tip id and merges collisions on hydrate", async () => {
  const scope = fixtureLocalTarget().targetId;
  mocks.load.mockResolvedValue({ ...structuredClone(defaultSettings),
    pinnedSessions: { [scope]: [
      { id: "stale-id", title: "압축 전 대화", pinnedAt: 1 },
      { id: "new-tip", title: "같은 대화의 최신 행", pinnedAt: 2 },
    ] } });
  mocks.listSessionsRest.mockImplementation(async () => ({ sessions: [], total: 0, errors: [] }));
  mocks.getSessionDetail.mockImplementation(async (id: string) => {
    if (id === "stale-id") return { id: "new-tip", title: "최신 제목", preview: "최신 미리보기" };
    if (id === "new-tip") return { id: "new-tip", title: "서버 최신 제목" };
    throw new Error("unexpected id");
  });
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  await controller.refreshSessions();
  const pins = controller.getConnectionSummary().pinnedSessions;
  // 이전된 id가 기존 고정과 겹치면 하나로 합쳐지고, 다음 조회에서 최종 id로 보강된다.
  expect(pins?.map((pin) => pin.id)).toEqual(["new-tip"]);
  expect(pins?.[0].title).toBe("서버 최신 제목");
  expect(mocks.getSessionDetail.mock.calls.map(([id]) => id)).toContain("stale-id");
});

it("rejects a pin beyond the per-scope cap instead of losing it on next load", async () => {
  const scope = fixtureLocalTarget().targetId;
  const full = Array.from({ length: 50 }, (_, index) => ({ id: `pin-${index}`, pinnedAt: index }));
  mocks.load.mockResolvedValue({ ...structuredClone(defaultSettings), pinnedSessions: { [scope]: full } });
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.setSessionPinned("one-more", true, target)).rejects.toThrow("50개까지");
  expect(controller.getConnectionSummary().pinnedSessions).toHaveLength(50);
  // 해제는 상한과 무관하게 동작한다.
  await controller.setSessionPinned("pin-0", false, target);
  expect(controller.getConnectionSummary().pinnedSessions).toHaveLength(49);
});

it("keeps the prior identity, summary, and transcript when resume succeeds but persistence fails", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit);
  await controller.initialize(); await controller.connect();
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "session.list") return { sessions: [{ id: "other" }] };
    if (method === "session.resume") return { session_id: "live-other", stored_session_id: "other", messages: [{ role: "user", content: "other history" }], info: {} };
    if (method === "prompt.submit") return { status: "streaming" };
    return {};
  });
  await controller.refreshSessions();
  const previous = controller.getConnectionSummary();
  const saved = controller.getSettings();
  emit.mockClear();
  mocks.save.mockRejectedValueOnce(new Error("disk full"));
  await expect(controller.switchSession("other", previous)).rejects.toThrow("disk full");
  expect(controller.getConnectionSummary()).toEqual(previous);
  expect(controller.getSettings()).toEqual(saved);
  expect(emit.mock.calls.some(([e]) => e.type === "session.ready" || e.type === "session.history")).toBe(false);
  await controller.sendMessage("continue original");
  await vi.waitFor(() => expect(mocks.request).toHaveBeenLastCalledWith("prompt.submit", { session_id: "live-new", text: "continue original" }));
});

it("forks the exact selected live session and refreshes model, usage, and saved list", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "session.branch") return { session_id: "live-child", stored_session_id: "stored-child", messages: [], info: { model: "gpt-5.6-luna", usage: { total: 50 } } };
    if (method === "model.options") return { model: "gpt-5.6-luna", provider: "p", providers: [{ slug: "p", models: ["gpt-5.6-luna"] }] };
    if (method === "session.list") return { sessions: [{ id: "stored-child", title: "포크" }] };
    return {};
  });
  await expect(controller.forkSession({ ...target, sessionId: "stale" })).rejects.toThrow("다시 포크");
  await controller.forkSession(target);
  expect(mocks.request).toHaveBeenCalledWith("session.branch", { session_id: "live-new" });
  expect(controller.getConnectionSummary()).toMatchObject({ sessionId: "stored-child", model: "gpt-5.6-luna", usage: { total: 50 }, sessions: [{ id: "stored-child" }] });
  expect(controller.getSettings().connection.sessionId).toBe("stored-child");
  const current = controller.getConnectionSummary();
  mocks.request.mockRejectedValueOnce(new GatewayRpcError(-32601));
  await expect(controller.forkSession(current)).rejects.toThrow("포크를 지원하지");
  expect(controller.getConnectionSummary()).toEqual(current);
});

async function visibilityController() {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  mocks.request.mockResolvedValueOnce({ sessions: [{ id: "stored-new", title: "seed" }] });
  await controller.refreshSessions();
  return controller;
}

it("uses canonical metadata fences for rename and sidebar", async () => {
  const controller = await visibilityController();
  mocks.wireMode = "canonical";
  controller["canonicalFences"].adopt("charlotte", "stored-new", { revision: 4, executionGeneration: 2 });
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "session.mutate"
    ? { session_id: "stored-new", revision: 5, hidden: params?.payload?.hidden } : base(method, params));
  await controller.renameSession("이름", controller.getConnectionSummary());
  await controller.setSessionHidden(false, controller.getConnectionSummary());
  const calls = mocks.request.mock.calls.filter(([method]) => method === "session.mutate");
  expect(calls[0][1]).toMatchObject({ operation: "rename", payload: { title: "이름" }, expected_revision: 4 });
  expect(calls[0][1]).not.toHaveProperty("expected_generation");
  expect(calls[1][1]).toMatchObject({ operation: "sidebar", payload: { hidden: false }, expected_revision: 5 });
  await controller.disconnect();
});

it.each([true, false])("verifies canonical delete receipt and preserves fences on failure (%s)", async (included) => {
  const controller = await visibilityController();
  mocks.wireMode = "canonical";
  controller["canonicalFences"].adopt("charlotte", "stored-new", { revision: 4, executionGeneration: 2 });
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => {
    if (method === "session.detach") return { detached: true };
    if (method === "session.mutate") return { session_id: "stored-new", revision: 5, deleted_ids: included ? ["stored-new"] : [] };
    if (method === "session.create" || method === "session.resume") return { session_id: included ? "replacement" : "stored-new", messages: [], info: {}, revision: 6, execution_generation: 2 };
    return base(method, params);
  });
  const deletion = controller.deleteSession(controller.getConnectionSummary());
  if (included) await deletion; else await expect(deletion).rejects.toThrow("삭제 여부");
  const calls = mocks.request.mock.calls.filter(([method]) => method === "session.mutate");
  expect(calls).toHaveLength(1);
  expect(calls[0][1]).toMatchObject({ operation: "delete", payload: {}, expected_revision: 4 });
  expect(calls[0][1]).toMatchObject({ expected_generation: 2 });
  expect(controller["canonicalFences"].get("charlotte", "stored-new")?.revision).toBe(included ? undefined : 6);
  await controller.disconnect();
});

it("deletes with the fence current at send time and keeps refusal reasons distinct", async () => {
  const controller = await visibilityController();
  mocks.wireMode = "canonical";
  controller["canonicalFences"].adopt("charlotte", "stored-new", { revision: 4, executionGeneration: 2 });
  // A turn settling between the pre-check and the send advances the revision.
  mocks.save.mockImplementationOnce(async () => { controller["canonicalFences"].adopt("charlotte", "stored-new", { revision: 7 }); });
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => {
    if (method === "session.mutate") throw new GatewayRpcError(4001, undefined, undefined, { reason: "revision_conflict", revision: 8, execution_generation: 2 });
    if (method === "session.resume") return { session_id: "stored-new", messages: [], info: {}, revision: 8, execution_generation: 2 };
    return base(method, params);
  });
  await expect(controller.deleteSession(controller.getConnectionSummary())).rejects.toThrow("세션 상태가 바뀌어서");
  const calls = mocks.request.mock.calls.filter(([method]) => method === "session.mutate");
  expect(calls).toHaveLength(1);
  expect(calls[0][1]).toMatchObject({ operation: "delete", expected_revision: 7, expected_generation: 2 });
  expect(controller["canonicalFences"].get("charlotte", "stored-new")?.revision).toBe(8);
  await controller.disconnect();
});

it("never sends a stored model confirmation without a confirmation prompt", async () => {
  h22ModelGateway();
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  mocks.wireMode = "canonical";
  controller["canonicalFences"].adopt("charlotte", "stored-1", { revision: 4, executionGeneration: 2 });
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "session.mutate"
    ? { session_id: "stored-1", status: "confirmation_required", confirm: "token" }
    : base(method, params));
  await expect(controller.selectModel("p::b", controller.getConnectionSummary())).rejects.toThrow("추가 확인");
  await expect(controller.selectModel("p::b", controller.getConnectionSummary())).rejects.toThrow("추가 확인");
  const calls = mocks.request.mock.calls.filter(([method]) => method === "session.mutate");
  expect(calls).toHaveLength(2);
  expect(calls.every(([, params]) => !("confirm" in (params?.payload ?? {})))).toBe(true);
  await controller.disconnect();
});

it("starts an empty fence store when the connection target changes", async () => {
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "session.resume"
    ? { session_id: params?.session_id, session_key: params?.session_id, messages: [], info: {} } : base(method, params));
  controller["canonicalFences"].adopt("charlotte", "s", { revision: 4, executionGeneration: 2 });
  await controller.disconnect(); await controller.connect();
  expect(controller["canonicalFences"].get("charlotte", "s")?.revision).toBe(4);
  controller["canonicalFenceScope"] = JSON.stringify(["https://other.example", null, "charlotte"]);
  await controller.disconnect(); await controller.connect();
  expect(controller["canonicalFences"].get("charlotte", "s")).toBeUndefined();
  await controller.disconnect();
});

it("sends a canonical model confirmation once and clears it when disconnected", async () => {
  h22ModelGateway();
  const controller = new AgentController(vi.fn(), undefined, vi.fn(async () => true));
  await controller.initialize(); await controller.connect();
  mocks.wireMode = "canonical";
  controller["canonicalFences"].adopt("charlotte", "stored-1", { revision: 4, executionGeneration: 2 });
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "session.mutate"
    ? params?.payload?.confirm ? { session_id: "stored-1", revision: 5, model: "b" } : { session_id: "stored-1", status: "confirmation_required", confirm: "token" }
    : base(method, params));
  await controller.selectModel("p::b", controller.getConnectionSummary());
  const calls = mocks.request.mock.calls.filter(([method]) => method === "session.mutate");
  expect(calls).toHaveLength(2);
  expect(calls[0][1]).toMatchObject({ operation: "model", expected_revision: 4, expected_generation: 2, payload: { model: "b", provider: "p" } });
  expect(calls[1][1].payload).toEqual({ model: "b", provider: "p", confirm: "token" });
  controller["modelConfirmations"].set("charlotte", "stored-1", "other");
  await controller.disconnect();
  expect(controller["modelConfirmations"].consume("charlotte", "stored-1")).toBeUndefined();
});

it.each([
  ["provider_reauth_required", "anthropic", "선택한 제공자의 인증이 만료됐어요. 계정·인증 설정에서 다시 로그인한 뒤 모델을 선택해주세요."],
  ["model_resolution_failed", "model", "선택한 모델을 지금 연결에서 사용할 수 없어요. 모델 목록을 새로고침한 뒤 다시 선택해주세요."],
] as const)("maps canonical %s model refusal to actionable Korean message and clears modelChanging", async (reason, field, expected) => {
  h22ModelGateway();
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  mocks.wireMode = "canonical";
  controller["canonicalFences"].adopt("charlotte", "stored-1", { revision: 4, executionGeneration: 2 });
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => {
    if (method === "session.mutate") throw new GatewayRpcError(4001, "refused", undefined, { reason, field, detail: "upstream detail" } as unknown as NonNullable<ConstructorParameters<typeof GatewayRpcError>[3]>);
    return base(method, params);
  });
  await expect(controller.selectModel("p::b", controller.getConnectionSummary())).rejects.toThrow(expected);
  expect(controller["modelChanging"]).toBe(false);
  await controller.disconnect();
});

it("retries canonical reasoning once after a revision refusal", async () => {
  h22ModelGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  mocks.wireMode = "canonical";
  controller["canonicalFences"].adopt("charlotte", "stored-1", { revision: 4, executionGeneration: 2 });
  const base = mocks.request.getMockImplementation()!;
  let attempts = 0;
  mocks.request.mockImplementation(async (method, params) => {
    if (method !== "session.mutate") return base(method, params);
    if (++attempts === 1) throw new GatewayRpcError(4001, undefined, undefined, { reason: "revision_conflict", revision: 7, execution_generation: 3 });
    return { session_id: "stored-1", revision: 8, execution_generation: 4, effort: "high" };
  });
  await controller.setSessionModelOption("reasoning", "high", controller.getConnectionSummary());
  const calls = mocks.request.mock.calls.filter(([method]) => method === "session.mutate");
  expect(calls).toHaveLength(2);
  expect(calls[0][1]).toMatchObject({ operation: "reasoning", payload: { effort: "high" }, expected_revision: 4, expected_generation: 2 });
  expect(calls[1][1]).toMatchObject({ expected_revision: 7, expected_generation: 3 });
  await controller.disconnect();
});

it("retries a canonical model conflict and retains deferred state", async () => {
  h22ModelGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  mocks.wireMode = "canonical";
  controller["canonicalFences"].adopt("charlotte", "stored-1", { revision: 4, executionGeneration: 2 });
  const base = mocks.request.getMockImplementation()!;
  let attempts = 0;
  mocks.request.mockImplementation(async (method, params) => {
    if (method !== "session.mutate") return base(method, params);
    if (++attempts === 1) throw new GatewayRpcError(4001, undefined, undefined, { reason: "revision_conflict", revision: 7, execution_generation: 3 });
    return { session_id: "stored-1", revision: 8, execution_generation: 3, status: "deferred" };
  });
  await controller.selectModel("p::b", controller.getConnectionSummary());
  expect(controller.getConnectionSummary().modelSettings?.modelPending).toEqual({ id: "b", provider: "p" });
  const calls = mocks.request.mock.calls.filter(([method]) => method === "session.mutate");
  expect(calls).toHaveLength(2);
  expect(calls[1][1]).toMatchObject({ operation: "model", expected_revision: 7, expected_generation: 3 });
  await controller.disconnect();
});

it("passes gateway image reads into the canonical conversation context", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  mocks.readImage.mockResolvedValueOnce({ data: "image" });
  await expect(controller["canonicalContext"](controller["gateway"]!).readImage!("image.png")).resolves.toEqual({ data: "image" });
  expect(mocks.readImage).toHaveBeenCalledWith("image.png");
  await controller.disconnect();
});

it("shares a manual connection with the reconnect loop", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  mocks.close();
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "session.resume"
    ? { session_id: "live-new", stored_session_id: params?.session_id, messages: [], info: {} } : base(method, params));
  let finish!: (value: unknown) => void;
  mocks.connect.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const manual = controller.connect(true);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  const retry = controller["attemptReconnect"]();
  finish({ baseUrl: "http://127.0.0.1:32123", profileId: "charlotte", source: "active-profile", localTargetId: fixtureLocalTarget().targetId });
  await Promise.all([manual, retry]);
  expect(mocks.connect).toHaveBeenCalledTimes(2);
  expect(mocks.connect.mock.calls[1][3]).toEqual({ initialRetry: false });
  expect(controller["reconnectDeadline"]).toBe(0);
  await controller.disconnect();
});

it("hides a stored session, opens a new draft, includes hidden sessions and restores the selected one", async () => {
  const controller = await visibilityController();
  mocks.request.mockImplementation(async (method, params) => {
    if (method === "session.set_hidden") return { hidden: params.hidden, session_key: "stored-new" };
    if (method === "session.create") return { session_id: "draft", stored_session_id: "draft-key", messages: [], info: {} };
    if (method === "session.resume") return { session_id: "resumed", stored_session_id: "stored-new", messages: [], info: {} };
    if (method === "session.list") return { sessions: params.include_hidden ? [{ id: "stored-new", title: "seed" }] : [] };
    return {};
  });
  await controller.setSessionHidden(true, controller.getConnectionSummary());
  expect(mocks.request).toHaveBeenCalledWith("session.set_hidden", { session_id: "live-new", hidden: true });
  expect(controller.getConnectionSummary()).toMatchObject({ sessionId: "draft-key", sessions: [] });
  await controller.refreshSessions(true);
  expect(controller.getConnectionSummary()).toMatchObject({ sessionListIncludesHidden: true, sessions: [{ id: "stored-new" }] });
  await controller.switchSession("stored-new", controller.getConnectionSummary());
  await controller.setSessionHidden(false, controller.getConnectionSummary());
  expect(mocks.request).toHaveBeenCalledWith("session.set_hidden", { session_id: "resumed", hidden: false });
  expect(controller.getConnectionSummary().sessionId).toBe("stored-new");
});

it("preserves selection on unsupported/invalid replies and reports a confirmed hide separately from draft failure", async () => {
  const controller = await visibilityController(); const target = controller.getConnectionSummary();
  await expect(controller.setSessionHidden(true, { ...target, sessionId: "stale" })).rejects.toThrow("저장된 세션");
  mocks.request.mockRejectedValueOnce(new GatewayRpcError(-32601));
  await expect(controller.setSessionHidden(true, target)).rejects.toThrow("숨김·복원을 지원하지");
  mocks.request.mockResolvedValueOnce({ hidden: true, session_key: "wrong" });
  await expect(controller.setSessionHidden(true, target)).rejects.toThrow("변경을 확인하지");
  expect(controller.getConnectionSummary()).toMatchObject({ sessionId: "stored-new", sessions: [{ id: "stored-new" }] });
  mocks.request.mockResolvedValueOnce({ hidden: true, session_key: "stored-new" }).mockRejectedValueOnce(new Error("create offline"));
  await expect(controller.setSessionHidden(true, target)).rejects.toThrow("세션은 숨겼지만 새 대화 전환·선택 저장");
});

it("reserves visibility changes against duplicate/send/switch/model/title actions and discards a disconnected reply", async () => {
  const controller = await visibilityController(); const target = controller.getConnectionSummary();
  let finish!: (value: object) => void;
  mocks.request.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const hiding = controller.setSessionHidden(true, target);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  for (const action of [() => controller.setSessionHidden(true, target), () => controller.createSession(),
    () => controller.switchSession("stored-new", target), () => controller.forkSession(target),
    () => controller.selectModel("a", target), () => controller.renameSession("b", target), () => controller.sendMessage("x")]) {
    await expect(action()).rejects.toThrow("숨김 상태 변경이 끝난");
  }
  await controller.disconnect(); finish({ hidden: true, session_key: "stored-new" });
  await expect(hiding).rejects.toThrow("연결이나 선택이 바뀌었어");
  expect(controller.getConnectionSummary()).toMatchObject({ state: "disconnected" });
});

it("does not hide a running conversation", async () => {
  const controller = await visibilityController();
  mocks.request.mockResolvedValueOnce({ status: "streaming" });
  await controller.sendMessage("running");
  await expect(controller.setSessionHidden(true, controller.getConnectionSummary())).rejects.toThrow("현재 작업이 끝난");
  expect(mocks.request.mock.calls.some(([method]) => method === "session.set_hidden")).toBe(false);
});

it("reports selection persistence failure after the hide and new draft have already succeeded", async () => {
  const controller = await visibilityController();
  mocks.request.mockResolvedValueOnce({ hidden: true, session_key: "stored-new" })
    .mockResolvedValueOnce({ session_id: "draft", stored_session_id: "draft-key", messages: [], info: {} });
  mocks.save.mockRejectedValueOnce(new Error("disk full"));
  await expect(controller.setSessionHidden(true, controller.getConnectionSummary())).rejects.toThrow("다시 시작하면 숨긴 세션이 열릴 수 있어");
  expect(controller.getConnectionSummary().sessionId).toBe("draft-key");
});

it.each([true, false])("deletes the selected stored session and opens a safe replacement (existing=%s)", async (existing) => {
  const controller = await visibilityController();
  mocks.request.mockImplementation(async (method, params) => {
    if (method === "session.close") return { closed: true };
    if (method === "session.delete") return { deleted: "stored-new" };
    if (method === "session.list") return { sessions: existing ? [{ id: "next", title: "next" }] : [] };
    if (method === "session.resume" || method === "session.create") return { session_id: "replacement-live", stored_session_id: existing ? "next" : "draft", messages: [], info: {} };
    return {};
  });
  await controller.deleteSession(controller.getConnectionSummary());
  expect(mocks.request).toHaveBeenCalledWith("session.close", { session_id: "live-new" });
  expect(mocks.request).toHaveBeenCalledWith("session.delete", { session_id: "stored-new", profile: "charlotte" });
  expect(mocks.request).toHaveBeenCalledWith("session.list", { profile: "charlotte", limit: 200, include_hidden: false });
  expect(controller.getConnectionSummary().sessionId).toBe(existing ? "next" : "draft");
  expect(controller.getSettings().connection.sessionId).toBe(existing ? "next" : undefined);
});

it("requires a current idle target and aborts before closing/deleting when restart-pointer persistence fails", async () => {
  const controller = await visibilityController(); const target = controller.getConnectionSummary();
  await expect(controller.deleteSession({ ...target, sessionId: "old" })).rejects.toThrow("저장된 세션");
  mocks.save.mockRejectedValueOnce(new Error("disk full"));
  await expect(controller.deleteSession(target)).rejects.toThrow("disk full");
  expect(mocks.request.mock.calls.some(([method]) => method === "session.close" || method === "session.delete")).toBe(false);
  mocks.request.mockResolvedValueOnce({ status: "streaming" }); await controller.sendMessage("running");
  await expect(controller.deleteSession(target)).rejects.toThrow("현재 작업이 끝난");
});

it("resumes the original session and preserves its list entry after an explicit delete rejection", async () => {
  const controller = await visibilityController();
  mocks.request.mockImplementation(async (method) => {
    if (method === "session.close") return { closed: true };
    if (method === "session.delete") throw new GatewayRpcError(-32601);
    if (method === "session.resume") return { session_id: "restored-live", stored_session_id: "stored-new", messages: [], info: {} };
    return {};
  });
  await expect(controller.deleteSession(controller.getConnectionSummary())).rejects.toThrow("필요한 기능을 지원하지");
  expect(controller.getConnectionSummary()).toMatchObject({ sessionId: "stored-new", sessions: [{ id: "stored-new" }] });
  expect(controller.getSettings().connection.sessionId).toBe("stored-new");
});

it("blocks competing mutations while deleting and does not reuse the deleted ID when replacement fails", async () => {
  const controller = await visibilityController(); const target = controller.getConnectionSummary();
  let finish!: (value: object) => void;
  mocks.request.mockImplementation(async (method) => {
    if (method === "session.close") return { closed: true };
    if (method === "session.delete") return new Promise((resolve) => { finish = resolve; });
    if (method === "session.list") return { sessions: [] };
    if (method === "session.create") throw new Error("offline");
    return {};
  });
  const deletion = controller.deleteSession(target);
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  for (const action of [() => controller.deleteSession(target), () => controller.createSession(), () => controller.sendMessage("x"),
    () => controller.setSessionHidden(true, target), () => controller.forkSession(target), () => controller.renameSession("x", target),
    () => controller.selectModel("x", target), () => controller.switchSession("stored-new", target)]) {
    await expect(action()).rejects.toThrow("세션 삭제가 끝난");
  }
  finish({ deleted: "stored-new" });
  await expect(deletion).rejects.toThrow("세션은 영구 삭제했지만 다음 대화를 열지");
  expect(controller.getConnectionSummary().sessionId).toBeUndefined();
  expect(controller.getSettings().connection.sessionId).toBeUndefined();
  await expect(controller.sendMessage("must not send")).rejects.toThrow("세션에 연결되지");
  expect(mocks.request.mock.calls.some(([method]) => method === "prompt.submit" || method === "session.resume")).toBe(false);
});

it("keeps the restart pointer cleared when another settings snapshot is queued during deletion preparation", async () => {
  const controller = await visibilityController();
  // Persist the current session as a real resumed session before deletion.
  mocks.request.mockResolvedValueOnce({ session_id: "selected-live", stored_session_id: "stored-new", messages: [], info: {} });
  await controller.switchSession("stored-new", controller.getConnectionSummary());
  let finish!: () => void;
  const snapshots: Array<string | undefined> = [];
  mocks.save.mockImplementation((settings) => {
    snapshots.push(settings.connection.sessionId);
    return snapshots.length === 1 ? new Promise<void>((resolve) => { finish = resolve; }) : Promise.resolve();
  });
  mocks.request.mockImplementation(async (method) => {
    if (method === "session.close") return { closed: true };
    if (method === "session.delete") return { deleted: "stored-new" };
    if (method === "session.list") return { sessions: [] };
    if (method === "session.create") return { session_id: "draft-live", stored_session_id: "draft", messages: [], info: {} };
    return {};
  });
  // Restore the known list because the resume fixture above did not provide a list response.
  mocks.request.mockResolvedValueOnce({ sessions: [{ id: "stored-new", title: "seed" }] }); await controller.refreshSessions();
  const deletion = controller.deleteSession(controller.getConnectionSummary());
  await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  await controller.setAlwaysOnTop(true);
  finish(); await deletion;
  expect(snapshots).toEqual([undefined, undefined]);
  expect(controller.getConnectionSummary().sessionId).toBe("draft");
  expect(controller.getSettings().connection.sessionId).toBeUndefined();
});

it("lists catalog entries with install state and required-env names only", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.mcp.listMcpCatalog({ ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.listMcpCatalog).not.toHaveBeenCalled();
  mocks.listMcpCatalog.mockResolvedValueOnce({ entries: [
    { name: "files", description: "파일 도구", transport: "stdio", auth_type: "env",
      required_env: [{ name: "ROOT_DIR", prompt: "기준 디렉터리", required: true }],
      command: "uvx", args: ["files-mcp"], url: null, install_url: null, install_ref: null,
      bootstrap: [], default_enabled: ["read"], post_install: "재시작 필요",
      needs_install: false, installed: false, enabled: false,
      secret_hint: "private" },
    { name: "", description: "bad", installed: false, enabled: false },
    { name: "files", description: "dup", installed: true, enabled: true },
  ], diagnostics: [{ name: "x", kind: "warn", message: "m" }] });
  const result = await controller.mcp.listMcpCatalog(target);
  expect(mocks.listMcpCatalog).toHaveBeenCalledWith(target.profileId);
  expect(result.skipped).toBe(2);
  expect(result.entries).toEqual([{
    name: "files", description: "파일 도구", transport: "stdio", authType: "env",
    requiredEnv: [{ name: "ROOT_DIR", prompt: "기준 디렉터리", required: true }],
    command: "uvx", args: ["files-mcp"], bootstrap: [], defaultEnabled: ["read"],
    postInstall: "재시작 필요", needsInstall: false, installed: false, enabled: false,
  }]);
  expect(JSON.stringify(result)).not.toContain("private");
});

it("installs a catalog entry with env and rejects invalid input", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.mcp.installMcpCatalogEntry({ name: " " }, target)).rejects.toThrow("이름");
  await expect(controller.mcp.installMcpCatalogEntry({ name: "x", env: { "": "v" } }, target)).rejects.toThrow("환경변수");
  mocks.installMcpCatalogEntry.mockResolvedValueOnce({ ok: true, name: "files", background: false });
  await expect(controller.mcp.installMcpCatalogEntry({ name: "files", env: { KEY: "v", EMPTY: "" } }, target))
    .resolves.toEqual({ ok: true, name: "files", background: false });
  expect(mocks.installMcpCatalogEntry).toHaveBeenCalledWith({ name: "files", env: { KEY: "v" } }, target.profileId);
});

it("returns background action handle and rejects malformed install responses", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  mocks.installMcpCatalogEntry.mockResolvedValueOnce({ ok: true, name: "github", background: true, action: "mcp-install-github-1234abcd" });
  await expect(controller.mcp.installMcpCatalogEntry({ name: "github" }, target))
    .resolves.toEqual({ ok: true, name: "github", background: true, action: "mcp-install-github-1234abcd" });
  mocks.installMcpCatalogEntry.mockResolvedValueOnce({ ok: true, name: "github", background: true });
  await expect(controller.mcp.installMcpCatalogEntry({ name: "github" }, target)).rejects.toThrow("추적 이름");
  for (const bad of [{ ok: true, name: "other", background: false }, { ok: true }]) {
    mocks.installMcpCatalogEntry.mockResolvedValueOnce(bad);
    await expect(controller.mcp.installMcpCatalogEntry({ name: "github" }, target)).rejects.toThrow("응답 형식");
  }
  mocks.installMcpCatalogEntry.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.mcp.installMcpCatalogEntry({ name: "github" }, target)).rejects.toThrow("찾지 못했어");
  mocks.listMcpCatalog.mockRejectedValueOnce(new GatewayAuthError(410));
  await expect(controller.mcp.listMcpCatalog(target)).rejects.toThrow("제거됐어");
  mocks.installMcpCatalogEntry.mockRejectedValueOnce(new GatewayAuthError(410));
  await expect(controller.mcp.installMcpCatalogEntry({ name: "github" }, target)).rejects.toThrow("제거됐어");
});

it("reports action status without log lines and maps unknown actions", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.mcp.getMcpActionStatus("gateway-restart", target)).rejects.toThrow("작업 이름");
  expect(mocks.getActionStatus).not.toHaveBeenCalled();
  mocks.getActionStatus.mockResolvedValueOnce({ name: "mcp-install-x-1", running: true, exit_code: null, pid: 42, lines: ["cloning with KEY=secret"] });
  await expect(controller.mcp.getMcpActionStatus("mcp-install-x-1", target))
    .resolves.toEqual({ name: "mcp-install-x-1", running: true, exitCode: null });
  mocks.getActionStatus.mockResolvedValueOnce({ name: "mcp-install-x-1", running: false, exit_code: 0, lines: ["done"] });
  await expect(controller.mcp.getMcpActionStatus("mcp-install-x-1", target))
    .resolves.toEqual({ name: "mcp-install-x-1", running: false, exitCode: 0 });
  mocks.getActionStatus.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.mcp.getMcpActionStatus("mcp-install-x-1", target))
    .resolves.toEqual({ name: "mcp-install-x-1", running: false, exitCode: null });
});

it("lists env vars from the current profile and projects only public metadata", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.credentials.getEnvVars({ ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.getEnvVars).not.toHaveBeenCalled();
  mocks.getEnvVars.mockResolvedValueOnce({
    OPENAI_API_KEY: {
      is_set: true, redacted_value: "sk-…xyz", description: "OpenAI", url: "https://x",
      category: "model", is_password: true, tools: ["chat"], advanced: false,
      channel_managed: false, provider: "openai", provider_label: "OpenAI",
      value: "PRIVATE", secret: "PRIVATE",
    },
    TELEGRAM_BOT_TOKEN: { is_set: false, description: "", category: "", is_password: true, tools: [], advanced: false, channel_managed: true },
    MY_CUSTOM: { is_set: true, redacted_value: "…9", description: "", category: "custom", is_password: true, tools: [], advanced: false, channel_managed: false, custom: true },
  });
  await expect(controller.credentials.getEnvVars(target)).resolves.toEqual([
    { key: "MY_CUSTOM", isSet: true, redactedValue: "…9", description: "", category: "custom", isPassword: true, tools: [], advanced: false, channelManaged: false, custom: true },
    { key: "OPENAI_API_KEY", isSet: true, redactedValue: "sk-…xyz", description: "OpenAI", url: "https://x", category: "model", isPassword: true, tools: ["chat"], advanced: false, channelManaged: false, provider: "openai", providerLabel: "OpenAI", custom: false },
    { key: "TELEGRAM_BOT_TOKEN", isSet: false, description: "", category: "", isPassword: true, tools: [], advanced: false, channelManaged: true, custom: false },
  ]);
  expect(mocks.getEnvVars).toHaveBeenCalledWith(target.profileId);
  for (const invalid of [[], { K: { is_set: "yes" } }, { K: null }, { K: { is_set: true, tools: "x" } }]) {
    mocks.getEnvVars.mockResolvedValueOnce(invalid);
    await expect(controller.credentials.getEnvVars(target)).rejects.toThrow("응답 형식");
  }
  for (const status of [405, 401]) {
    mocks.getEnvVars.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.credentials.getEnvVars(target)).rejects.toThrow(status === 405 ? "지원하지 않아" : "권한");
  }
  let finish!: (value: unknown) => void;
  mocks.getEnvVars.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.credentials.getEnvVars(target), rejected = expect(pending).rejects.toThrow("연결이 바뀌었어");
  await controller.disconnect(); finish({}); await rejected;
});

it("saves, deletes, and reveals env vars on the locked target only", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  const other = { ...target, profileId: "other" };
  await expect(controller.credentials.setEnvVar("K", "v", other)).rejects.toThrow("서버와 프로필");
  await expect(controller.credentials.deleteEnvVar("K", other)).rejects.toThrow("서버와 프로필");
  await expect(controller.credentials.revealEnvVar("K", other)).rejects.toThrow("서버와 프로필");
  expect(mocks.setEnvVar).not.toHaveBeenCalled();
  expect(mocks.deleteEnvVar).not.toHaveBeenCalled();
  expect(mocks.revealEnvVar).not.toHaveBeenCalled();
  for (const bad of ["", "9BAD", "has-dash"]) {
    await expect(controller.credentials.setEnvVar(bad, "v", target)).rejects.toThrow("키");
    await expect(controller.credentials.deleteEnvVar(bad, target)).rejects.toThrow("키");
    await expect(controller.credentials.revealEnvVar(bad, target)).rejects.toThrow("키");
  }
  await expect(controller.credentials.setEnvVar("K", "   ", target)).rejects.toThrow("키");

  mocks.setEnvVar.mockResolvedValueOnce({ ok: true, key: "K", config_updates: ["model.api_key"], value: "PRIVATE" });
  await expect(controller.credentials.setEnvVar("K", "new-value", target)).resolves.toEqual({
    ok: true, key: "K", configUpdates: ["model.api_key"],
  });
  expect(mocks.setEnvVar).toHaveBeenCalledWith("K", "new-value", target.profileId);
  mocks.setEnvVar.mockResolvedValueOnce({ ok: true, key: "OTHER" });
  await expect(controller.credentials.setEnvVar("K", "v", target)).rejects.toThrow("응답 형식");
  mocks.setEnvVar.mockRejectedValueOnce(new GatewayAuthError(400, "denylisted"));
  await expect(controller.credentials.setEnvVar("K", "v", target)).rejects.toThrow("denylisted");

  mocks.deleteEnvVar.mockResolvedValueOnce({ ok: true, key: "K", removed: true, pool_pruned: ["openai"], providers: ["openai"], config_scrubbed: ["model.api_key"], found: true });
  await expect(controller.credentials.deleteEnvVar("K", target)).resolves.toEqual({
    ok: true, key: "K", removed: true, poolPruned: ["openai"], providers: ["openai"], configScrubbed: ["model.api_key"],
  });
  expect(mocks.deleteEnvVar).toHaveBeenCalledWith("K", target.profileId);
  mocks.deleteEnvVar.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.credentials.deleteEnvVar("K", target)).rejects.toThrow("어떤 저장소에도 없어");

  mocks.revealEnvVar.mockResolvedValueOnce({ key: "K", value: "plaintext" });
  await expect(controller.credentials.revealEnvVar("K", target)).resolves.toEqual({ key: "K", value: "plaintext" });
  expect(mocks.revealEnvVar).toHaveBeenCalledWith("K", target.profileId);
  mocks.revealEnvVar.mockRejectedValueOnce(new GatewayAuthError(429));
  await expect(controller.credentials.revealEnvVar("K", target)).rejects.toThrow("잠시 제한");
  mocks.revealEnvVar.mockResolvedValueOnce({ key: "OTHER", value: "x" });
  await expect(controller.credentials.revealEnvVar("K", target)).rejects.toThrow("응답 형식");
});

it("validates credentials and distinguishes unreachable probes", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.credentials.validateProviderCredential("K", "v", undefined, { ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
  await expect(controller.credentials.validateProviderCredential("K", "", undefined, target)).rejects.toThrow("키");
  mocks.validateProviderCredential.mockResolvedValueOnce({ ok: true, reachable: true, message: "", models: ["a", 1, "b"] });
  await expect(controller.credentials.validateProviderCredential("OPENAI_BASE_URL", "http://x", "k", target))
    .resolves.toEqual({ ok: true, reachable: true, message: "", models: ["a", "b"] });
  expect(mocks.validateProviderCredential).toHaveBeenCalledWith("OPENAI_BASE_URL", "http://x", "k", target.profileId);
  mocks.validateProviderCredential.mockResolvedValueOnce({ ok: false, reachable: false, message: "down" });
  await expect(controller.credentials.validateProviderCredential("K", "v", undefined, target))
    .resolves.toEqual({ ok: false, reachable: false, message: "down" });
  mocks.validateProviderCredential.mockResolvedValueOnce({ ok: "yes" });
  await expect(controller.credentials.validateProviderCredential("K", "v", undefined, target)).rejects.toThrow("응답 형식");
});

it("saves toolset env vars only on the locked target", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.toolsets.setToolsetEnv("web", { K: "v" }, { ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  await expect(controller.toolsets.setToolsetEnv("web", {}, target)).rejects.toThrow("키");
  await expect(controller.toolsets.setToolsetEnv("web", { "bad-key": "v" }, target)).rejects.toThrow("키");
  mocks.setToolsetEnv.mockResolvedValueOnce({ ok: true, name: "web", saved: ["K"], skipped: [], is_set: { K: true }, value: "PRIVATE" });
  await expect(controller.toolsets.setToolsetEnv("web", { K: "v" }, target)).resolves.toEqual({
    ok: true, name: "web", saved: ["K"], skipped: [], isSet: { K: true },
  });
  expect(mocks.setToolsetEnv).toHaveBeenCalledWith("web", { K: "v" }, target.profileId);
  mocks.setToolsetEnv.mockRejectedValueOnce(new GatewayAuthError(400, "Unknown env var"));
  await expect(controller.toolsets.setToolsetEnv("web", { K: "v" }, target)).rejects.toThrow("Unknown env var");
  mocks.setToolsetEnv.mockResolvedValueOnce({ ok: true, name: "other", saved: [], skipped: [], is_set: {} });
  await expect(controller.toolsets.setToolsetEnv("web", { K: "v" }, target)).rejects.toThrow("응답 형식");
});

it("lists OAuth providers and runs start/poll/submit/cancel/disconnect on the locked target", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  const other = { ...target, profileId: "other" };
  await expect(controller.credentials.listOAuthProviders(other)).rejects.toThrow("서버와 프로필");
  mocks.listOAuthProviders.mockResolvedValueOnce({
    providers: [
      { id: "nous", name: "Nous", flow: "device_code", cli_command: "hermes auth add nous", docs_url: "https://x",
        disconnectable: true, status: { logged_in: true, source: "hermes_device", source_label: "device",
        token_preview: "…ab", expires_at: "2027-01-01", has_refresh_token: true, access_token: "PRIVATE" } },
      { id: "claude-code", name: "Claude", flow: "external", cli_command: "claude setup-token",
        disconnectable: false, disconnect_hint: "run claude /logout", status: { logged_in: false } },
      { id: "nous" },
    ],
  });
  await expect(controller.credentials.listOAuthProviders(target)).rejects.toThrow("응답 형식");
  mocks.listOAuthProviders.mockResolvedValueOnce({
    providers: [
      { id: "nous", name: "Nous", flow: "device_code", cli_command: "hermes auth add nous", docs_url: "https://x",
        disconnectable: true, status: { logged_in: true, source: "hermes_device", source_label: "device",
        token_preview: "…ab", expires_at: "2027-01-01", has_refresh_token: true, access_token: "PRIVATE" } },
      { id: "claude-code", name: "Claude", flow: "external", cli_command: "claude setup-token",
        disconnectable: false, disconnect_hint: "run claude /logout", status: { logged_in: false } },
    ],
  });
  await expect(controller.credentials.listOAuthProviders(target)).resolves.toEqual([
    { id: "nous", name: "Nous", flow: "device_code", cliCommand: "hermes auth add nous", docsUrl: "https://x",
      disconnectHint: undefined, disconnectCommand: undefined, disconnectable: true,
      status: { loggedIn: true, source: "hermes_device", sourceLabel: "device", tokenPreview: "…ab", expiresAt: "2027-01-01", hasRefreshToken: true } },
    { id: "claude-code", name: "Claude", flow: "external", cliCommand: "claude setup-token", docsUrl: undefined,
      disconnectHint: "run claude /logout", disconnectCommand: undefined, disconnectable: false,
      status: { loggedIn: false, source: undefined, sourceLabel: undefined, tokenPreview: undefined, expiresAt: undefined, hasRefreshToken: false } },
  ]);
  expect(mocks.listOAuthProviders).toHaveBeenCalledWith(target.profileId);

  await expect(controller.credentials.startOAuthLogin("nous", other)).rejects.toThrow("서버와 프로필");
  mocks.startOAuthLogin.mockResolvedValueOnce({
    session_id: "s1", flow: "device_code", user_code: "ABCD", verification_url: "https://verify",
    expires_in: 600, poll_interval: 2,
  });
  await expect(controller.credentials.startOAuthLogin("nous", target)).resolves.toEqual({
    sessionId: "s1", flow: "device_code", userCode: "ABCD", verificationUrl: "https://verify",
    expiresIn: 600, pollInterval: 2,
  });
  mocks.startOAuthLogin.mockRejectedValueOnce(new GatewayAuthError(400, "external cli: run x"));
  await expect(controller.credentials.startOAuthLogin("qwen-oauth", target)).rejects.toThrow("run x");
  mocks.startOAuthLogin.mockResolvedValueOnce({ flow: "device_code" });
  await expect(controller.credentials.startOAuthLogin("nous", target)).rejects.toThrow("응답 형식");

  mocks.pollOAuthSession.mockResolvedValueOnce({ session_id: "s1", status: "pending" });
  await expect(controller.credentials.pollOAuthSession("nous", "s1", target)).resolves.toEqual({ sessionId: "s1", status: "pending", errorMessage: undefined, expiresAt: undefined });
  mocks.pollOAuthSession.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.credentials.pollOAuthSession("nous", "s1", target)).rejects.toThrow("만료");
  mocks.pollOAuthSession.mockResolvedValueOnce({ session_id: "other", status: "pending" });
  await expect(controller.credentials.pollOAuthSession("nous", "s1", target)).rejects.toThrow("응답 형식");

  await expect(controller.credentials.submitOAuthCode("anthropic", "s1", "", target)).rejects.toThrow("코드");
  mocks.submitOAuthCode.mockResolvedValueOnce({ ok: true, status: "approved" });
  await expect(controller.credentials.submitOAuthCode("anthropic", "s1", "code#state", target))
    .resolves.toEqual({ ok: true, status: "approved", message: undefined });
  expect(mocks.submitOAuthCode).toHaveBeenCalledWith("anthropic", "s1", "code#state", target.profileId);
  mocks.submitOAuthCode.mockResolvedValueOnce({ ok: false, status: "error", message: "bad code" });
  await expect(controller.credentials.submitOAuthCode("anthropic", "s1", "bad", target))
    .resolves.toEqual({ ok: false, status: "error", message: "bad code" });

  mocks.cancelOAuthSession.mockResolvedValueOnce({ ok: true, session_id: "s1" });
  await expect(controller.credentials.cancelOAuthSession("s1", target)).resolves.toEqual({ ok: true, sessionId: "s1", message: undefined });
  mocks.cancelOAuthSession.mockResolvedValueOnce({ ok: false, message: "session not found" });
  await expect(controller.credentials.cancelOAuthSession("gone", target)).resolves.toEqual({ ok: false, sessionId: undefined, message: "session not found" });

  mocks.disconnectOAuthProvider.mockResolvedValueOnce({ ok: true, provider: "nous" });
  await expect(controller.credentials.disconnectOAuthProvider("nous", target)).resolves.toEqual({ ok: true, provider: "nous" });
  mocks.disconnectOAuthProvider.mockRejectedValueOnce(new GatewayAuthError(400, "cannot disconnect"));
  await expect(controller.credentials.disconnectOAuthProvider("claude-code", target)).rejects.toThrow("cannot disconnect");
});

it("lists cron jobs on the locked target and projects effective state with latest execution", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.cron.listCronJobs({ ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  await expect(controller.cron.getCronJobRuns("j1", { ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
  expect(mocks.listCronJobs).not.toHaveBeenCalled();
  expect(mocks.getCronJobRuns).not.toHaveBeenCalled();
  await expect(controller.cron.getCronJobRuns("  ", target)).rejects.toThrow("작업");

  const row = {
    id: "abc123", name: "아침 브리핑", prompt: "hello", enabled: true, state: "scheduled",
    schedule: { kind: "interval", minutes: 60 }, schedule_display: "every 1h",
    next_run_at: "2026-09-18T09:00:00+09:00", last_run_at: "2026-09-18T08:00:00+09:00",
    last_status: "ok", last_error: null, last_delivery_error: null, failure_streak: 0,
    deliver: "local", no_agent: false, created_at: "2026-09-17T00:00:00+09:00",
    profile: target.profileId, profile_name: target.profileId,
    hermes_home: "D:/x/profiles/p", is_default_profile: false,
    latest_execution: { id: "e1", job_id: "abc123", source: "builtin", process_id: "p", pid: 1,
      process_started_at: 1, status: "running", claimed_at: "t1", started_at: "t2",
      finished_at: null, error: null },
    repeat: { times: 3, completed: 1 }, api_secret: "PRIVATE",
  };
  const paused = { ...row, id: "def456", name: "", enabled: false, state: "paused",
    latest_execution: { id: "e2", source: "builtin", status: "unknown",
      claimed_at: "t", started_at: "t", finished_at: "t", error: "owner died" } };
  mocks.listCronJobs.mockResolvedValueOnce([row, paused]);
  await expect(controller.cron.listCronJobs(target)).resolves.toEqual([
    {
      id: "abc123", name: "아침 브리핑", prompt: "hello", scheduleDisplay: "every 1h",
      scheduleKind: "interval", enabled: true, state: "scheduled", pausedAt: undefined,
      nextRunAt: "2026-09-18T09:00:00+09:00", lastRunAt: "2026-09-18T08:00:00+09:00",
      lastStatus: "ok", lastError: undefined, lastDeliveryError: undefined,
      failureStreak: 0, deliver: "local", noAgent: false, createdAt: "2026-09-17T00:00:00+09:00",
      profile: target.profileId, isDefaultProfile: false, repeat: { times: 3, completed: 1 },
      latestExecution: { id: "e1", source: "builtin", status: "running",
        claimedAt: "t1", startedAt: "t2", finishedAt: undefined, error: undefined },
    },
    {
      id: "def456", name: "def456", prompt: "hello", scheduleDisplay: "every 1h",
      scheduleKind: "interval", enabled: false, state: "paused", pausedAt: undefined,
      nextRunAt: "2026-09-18T09:00:00+09:00", lastRunAt: "2026-09-18T08:00:00+09:00",
      lastStatus: "ok", lastError: undefined, lastDeliveryError: undefined,
      failureStreak: 0, deliver: "local", noAgent: false, createdAt: "2026-09-17T00:00:00+09:00",
      profile: target.profileId, isDefaultProfile: false, repeat: { times: 3, completed: 1 },
      latestExecution: { id: "e2", source: "builtin", status: "unknown",
        claimedAt: "t", startedAt: "t", finishedAt: "t", error: "owner died" },
    },
  ]);
  expect(mocks.listCronJobs).toHaveBeenCalledWith(target.profileId);

  mocks.listCronJobs.mockResolvedValueOnce([]);
  await expect(controller.cron.listCronJobs(target)).resolves.toEqual([]);
  for (const invalid of [{ jobs: [] }, [{ ...row, id: "" }], [{ ...row, enabled: "yes" }], [row, row]]) {
    mocks.listCronJobs.mockResolvedValueOnce(invalid);
    await expect(controller.cron.listCronJobs(target)).rejects.toThrow("응답 형식");
  }
  for (const status of [404, 405, 401]) {
    mocks.listCronJobs.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.cron.listCronJobs(target)).rejects.toThrow(status === 401 ? "권한" : status === 404 ? "찾지 못했어" : "지원하지 않아");
  }
  let finish!: (value: unknown) => void;
  mocks.listCronJobs.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.cron.listCronJobs(target), rejected = expect(pending).rejects.toThrow("연결이 바뀌었어");
  await controller.disconnect(); finish([row]); await rejected;
});

function h22CronSchema() {
  mocks.getApiSchema.mockResolvedValue({ components: { schemas: { CronJobCreate: { properties: Object.fromEntries(
    ["model", "provider", "skills", "workdir", "repeat", "paused", "context_from", "enabled_toolsets"].map(key => [key, {}])) } } } });
}
it("creates skills-only with finite repeat paused and activates only after canonical readback", async () => {
  h22CronSchema(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  const saved = { id: "finite", name: "finite", prompt: "", skills: ["skill"], model: "m", provider: "p", workdir: "/server/work",
    repeat: { times: 2, completed: 0 }, enabled_toolsets: ["terminal"], context_from: ["self"], enabled: false, state: "paused", profile: target.profileId };
  mocks.createCronJob.mockResolvedValueOnce(saved); mocks.listCronJobs.mockResolvedValueOnce([saved]);
  mocks.resumeCronJob.mockResolvedValueOnce({ ...saved, enabled: true, state: "scheduled" });
  expect(await controller.cron.createCronJob({ schedule: "every 1h", prompt: "", skills: ["skill"], model: "m", provider: "p", workdir: "/server/work",
    repeat: 2, enabledToolsets: ["terminal"], contextFrom: ["self"] }, target)).toMatchObject({ ok: true, job: { repeat: { times: 2, completed: 0 }, skills: ["skill"] } });
  expect(mocks.createCronJob).toHaveBeenCalledWith(expect.objectContaining({ repeat: 2, paused: true, enabled_toolsets: ["terminal"], context_from: ["self"] }), target.profileId);
  expect(mocks.resumeCronJob).toHaveBeenCalledWith("finite", target.profileId);
  await controller.disconnect();
});
it("does not activate or recreate a finite job whose stored repeat differs", async () => {
  h22CronSchema(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary(), saved = { id: "mismatch", enabled: false, profile: target.profileId, repeat: { times: null, completed: 0 } };
  mocks.createCronJob.mockResolvedValueOnce(saved); mocks.listCronJobs.mockResolvedValueOnce([saved]);
  expect(await controller.cron.createCronJob({ schedule: "every 1h", prompt: "p", repeat: 2 }, target)).toMatchObject({ ok: false, jobSaved: true, jobId: "mismatch", error: expect.stringContaining("repeat") });
  expect(mocks.createCronJob).toHaveBeenCalledOnce(); expect(mocks.resumeCronJob).not.toHaveBeenCalled();
  await controller.disconnect();
});
it("keeps a lost finite-create response indeterminate without resuming or recreating", async () => {
  h22CronSchema(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  mocks.createCronJob.mockRejectedValueOnce(new Error("response lost after persistence"));
  expect(await controller.cron.createCronJob({ schedule: "every 1h", prompt: "p", repeat: 2 }, controller.getConnectionSummary()))
    .toMatchObject({ ok: false, outcomeUnknown: true, error: expect.stringContaining("재생성하지 말고") });
  expect(mocks.createCronJob).toHaveBeenCalledOnce(); expect(mocks.resumeCronJob).not.toHaveBeenCalled();
  await controller.disconnect();
});
it("retains the saved finite job ID when the connection changes before its acknowledgement", async () => {
  h22CronSchema(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary(); let finish!: (value: unknown) => void;
  mocks.createCronJob.mockImplementationOnce(() => new Promise(done => { finish = done; }));
  const pending = controller.cron.createCronJob({ schedule: "every 1h", prompt: "p", repeat: 2 }, target);
  await vi.waitFor(() => expect(mocks.createCronJob).toHaveBeenCalledOnce());
  await controller.disconnect(); finish({ id: "saved-before-disconnect", enabled: false, profile: target.profileId });
  expect(await pending).toMatchObject({ ok: false, jobSaved: true, jobId: "saved-before-disconnect" });
  expect(mocks.resumeCronJob).not.toHaveBeenCalled();
});
it("preserves advanced fields and completed count in a partial repeat edit", async () => {
  h22CronSchema(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary(), row = { id: "edited", enabled: true, profile: target.profileId, prompt: "", skills: ["old"], script: "old.py",
    model: "old-model", provider: "old-provider", workdir: "/old", repeat: { times: 4, completed: 1 }, enabled_toolsets: [], context_from: ["self"], private_unknown: "kept by server" };
  mocks.updateCronJob.mockResolvedValueOnce(row); mocks.listCronJobs.mockResolvedValueOnce([row]);
  expect(await controller.cron.updateCronJob("edited", { repeat: 4 }, target)).toMatchObject({ ok: true, job: { script: "old.py", model: "old-model", repeat: { times: 4, completed: 1 }, enabledToolsets: [] } });
  expect(mocks.updateCronJob).toHaveBeenCalledWith("edited", { repeat: 4 }, target.profileId);
  await controller.disconnect();
});
it("refuses unsupported fields and empty tool allowlists before a mutation", async () => {
  h22CronSchema(); const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.cron.createCronJob({ prompt: "p", schedule: "every 1h", enabledToolsets: [] }, target)).rejects.toThrow("빈 도구");
  mocks.getApiSchema.mockResolvedValueOnce({ components: { schemas: { CronJobCreate: { properties: {} } } } });
  await expect(controller.cron.createCronJob({ prompt: "p", schedule: "every 1h", repeat: 2 }, target)).rejects.toThrow("지원");
  expect(mocks.createCronJob).not.toHaveBeenCalled(); await controller.disconnect();
});
it("rejects a capability response after its connection changed", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  let release!: (value: unknown) => void; mocks.getApiSchema.mockImplementationOnce(() => new Promise(done => { release = done; }));
  const pending = controller.cron.getEditorOptions(controller.getConnectionSummary()), rejected = expect(pending).rejects.toThrow("연결이 바뀌었어");
  await controller.disconnect(); release({}); await rejected;
});

it("lists cron job runs as session rows and keeps no-agent emptiness honest", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  mocks.getCronJobRuns.mockResolvedValueOnce({
    runs: [
      { id: "cron_abc_1", title: "run", preview: "p", model: "m", started_at: 100, ended_at: 200,
        is_active: false, archived: false, message_count: 4, profile: target.profileId },
      { id: "cron_abc_2", started_at: 300, ended_at: null, is_active: true, archived: false },
    ],
    limit: 50,
  });
  await expect(controller.cron.getCronJobRuns("abc", target)).resolves.toEqual({
    runs: [
      { id: "cron_abc_1", title: "run", preview: "p", model: "m", startedAt: 100, endedAt: 200,
        isActive: false, archived: false, messageCount: 4, profile: target.profileId },
      { id: "cron_abc_2", title: undefined, preview: undefined, model: undefined, startedAt: 300,
        endedAt: undefined, isActive: true, archived: false, messageCount: undefined, profile: undefined },
    ],
    limit: 50,
  });
  expect(mocks.getCronJobRuns).toHaveBeenCalledWith("abc", target.profileId);

  // no_agent 잡은 실행해도 session이 없다 — 빈 목록은 그대로 통과시킨다.
  mocks.getCronJobRuns.mockResolvedValueOnce({ runs: [], limit: 50 });
  await expect(controller.cron.getCronJobRuns("abc", target)).resolves.toEqual({ runs: [], limit: 50 });
  for (const invalid of [[], { runs: {} }, { runs: [{ id: 1, started_at: 0 }] }, { runs: [{ id: "x" }] }]) {
    mocks.getCronJobRuns.mockResolvedValueOnce(invalid);
    await expect(controller.cron.getCronJobRuns("abc", target)).rejects.toThrow("응답 형식");
  }
  mocks.getCronJobRuns.mockRejectedValueOnce(new GatewayAuthError(405));
  await expect(controller.cron.getCronJobRuns("abc", target)).rejects.toThrow("지원하지 않아");
});

it("pages the session timeline through after_row_id and marks route-missing servers unsupported", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.history.getSessionTimeline("s1", undefined, { ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
  expect(mocks.getSessionTimeline).not.toHaveBeenCalled();

  mocks.getSessionTimeline.mockResolvedValueOnce({
    session_id: "s1",
    entries: [{ row_id: 10, preview: "요청", timestamp: 1700000000 }],
    pagination: { limit: 20, after_row_id: 0, returned: 1, total: 3, has_more: true, next_cursor: 10 },
  });
  await expect(controller.history.getSessionTimeline("s1", undefined, target)).resolves.toEqual({
    sessionId: "s1", supported: true,
    entries: [{ rowId: 10, preview: "요청", at: 1700000000000 }],
    total: 3, hasMore: true, nextCursor: 10,
  });
  expect(mocks.getSessionTimeline).toHaveBeenCalledWith("s1", target.profileId, { limit: 20, afterRowId: undefined });

  mocks.getSessionTimeline.mockResolvedValueOnce({ entries: [], pagination: { has_more: false } });
  await controller.history.getSessionTimeline("s1", 10, target);
  expect(mocks.getSessionTimeline).toHaveBeenLastCalledWith("s1", target.profileId, { limit: 20, afterRowId: 10 });

  // 라우트 자체가 없는 서버 — 목차 미지원을 빈 이력이나 세션 없음과 구분한다.
  mocks.getSessionTimeline.mockRejectedValueOnce(new GatewayAuthError(404, "Not Found", { detail: "Not Found" }));
  await expect(controller.history.getSessionTimeline("s1", undefined, target))
    .resolves.toEqual({ sessionId: "s1", supported: false, entries: [], hasMore: false });
  mocks.getSessionTimeline.mockRejectedValueOnce(new GatewayAuthError(405));
  await expect(controller.history.getSessionTimeline("s1", undefined, target))
    .resolves.toMatchObject({ supported: false });
  // 세션 없음은 미지원이 아니라 오류다. 다른 자원의 404(프로필 등)도 마찬가지로 오류다.
  mocks.getSessionTimeline.mockRejectedValueOnce(new GatewayAuthError(404, "Session not found", { detail: "Session not found" }));
  await expect(controller.history.getSessionTimeline("gone", undefined, target)).rejects.toThrow("찾지 못했어");
  mocks.getSessionTimeline.mockRejectedValueOnce(new GatewayAuthError(404, "Profile not found", { detail: "Profile not found" }));
  await expect(controller.history.getSessionTimeline("s1", undefined, target)).rejects.toThrow("찾지 못했어");
  mocks.getSessionTimeline.mockRejectedValueOnce(new GatewayAuthError(401));
  await expect(controller.history.getSessionTimeline("s1", undefined, target)).rejects.toThrow("권한");
});

it("builds a request detail from messages/around scoped by the next request row", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  mocks.getSessionMessagesAround.mockResolvedValueOnce({
    session_id: "s1",
    messages: [
      { id: 10, role: "user", content: "NAS 상태 확인해 줘", timestamp: 100 },
      { id: 11, role: "assistant", content: "보는 중", finish_reason: "tool_calls",
        tool_calls: [{ call_id: "c1", function: { name: "terminal" } }] },
      { id: 12, role: "tool", tool_name: "terminal", tool_call_id: "c1", content: "{\"ok\":true}" },
      { id: 13, role: "assistant", content: "연결은 정상이야", finish_reason: "stop" },
      { id: 20, role: "user", content: "다음 요청" },
    ],
    pagination: { row_id: 10, limit: 60, returned: 5, order: "oldest", offset: 0, total: 20, has_newer: true },
  });
  const detail = await controller.history.getRequestDetail("s1", 10, 20, target);
  expect(detail.status).toBe("answered");
  expect(detail.scopeConfirmed).toBe(true);
  expect(detail.answerExcerpt).toBe("연결은 정상이야");
  expect(detail.steps).toHaveLength(1);
  expect(mocks.getSessionMessagesAround).toHaveBeenCalledWith("s1", target.profileId, 10, { limit: 60 });

  // 페이지 끝까지 읽었는데 범위 끝이 없으면 답변이 있어도 일부로만 표시한다.
  mocks.getSessionMessagesAround.mockResolvedValueOnce({
    messages: [
      { id: 10, role: "user", content: "요청" },
      { id: 11, role: "assistant", content: "답변" },
    ],
    pagination: { returned: 60, limit: 60, has_newer: true },
  });
  const truncated = await controller.history.getRequestDetail("s1", 10, undefined, target);
  expect(truncated.status).toBe("partial");
  expect(truncated.truncated).toBe(true);

  mocks.getSessionMessagesAround.mockRejectedValueOnce(new GatewayAuthError(404, "Not Found"));
  await expect(controller.history.getRequestDetail("s1", 10, undefined, target)).rejects.toThrow("지원하지 않아");
  mocks.getSessionMessagesAround.mockRejectedValueOnce(new GatewayAuthError(404, "Session not found"));
  await expect(controller.history.getRequestDetail("gone", 10, undefined, target)).rejects.toThrow("찾지 못했어");
});

it("reads stored messages as the fallback for timeline-unsupported servers", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  mocks.getSessionMessages.mockResolvedValueOnce({
    session_id: "s1",
    messages: [
      { id: 1, role: "user", content: "이전 요청" },
      { id: 2, role: "assistant", content: "이전 답변" },
    ],
    pagination: { limit: 60, offset: 0, order: "latest", returned: 2 },
  });
  await expect(controller.history.getSessionMessages("s1", target)).resolves.toEqual({
    sessionId: "s1", hasMore: false,
    messages: [
      { id: 1, role: "user", displayKind: undefined, toolName: undefined, text: "이전 요청", at: undefined },
      { id: 2, role: "assistant", displayKind: undefined, toolName: undefined, text: "이전 답변", at: undefined },
    ],
  });
  expect(mocks.getSessionMessages).toHaveBeenCalledWith("s1", target.profileId, { limit: 60, order: "latest" });
  mocks.getSessionMessages.mockRejectedValueOnce(new GatewayAuthError(404, "Session not found"));
  await expect(controller.history.getSessionMessages("gone", target)).rejects.toThrow("찾지 못했어");
});

it("creates cron jobs with server-side field names, scoped profile, and 424 saved semantics", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.cron.createCronJob({ prompt: "p", schedule: "every 1h" }, { ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
  expect(mocks.createCronJob).not.toHaveBeenCalled();
  await expect(controller.cron.createCronJob({ prompt: "p" }, target)).rejects.toThrow("일정");
  await expect(controller.cron.createCronJob({ schedule: "every 1h", noAgent: true }, target)).rejects.toThrow("스크립트");
  await expect(controller.cron.createCronJob({ schedule: "every 1h" }, target)).rejects.toThrow("프롬프트나 스크립트");
  expect(mocks.createCronJob).not.toHaveBeenCalled();

  const job = { id: "j1", name: "", prompt: "hello", enabled: true, state: "scheduled",
    schedule: { kind: "interval" }, schedule_display: "every 1h", deliver: "local", no_agent: false };
  mocks.createCronJob.mockResolvedValueOnce(job);
  await expect(controller.cron.createCronJob(
    { name: "  ", prompt: "hello", schedule: "every 1h", deliver: "local", noAgent: false }, target,
  )).resolves.toEqual({ ok: true, job: expect.objectContaining({ id: "j1", state: "scheduled" }) });
  expect(mocks.createCronJob).toHaveBeenCalledWith(
    { name: "  ", prompt: "hello", schedule: "every 1h", deliver: "local", no_agent: false }, target.profileId);

  mocks.createCronJob.mockRejectedValueOnce(new GatewayAuthError(400, "invalid schedule string"));
  await expect(controller.cron.createCronJob({ prompt: "p", schedule: "??" }, target)).rejects.toThrow("invalid schedule string");
  // 실제 서버는 구조화 필드를 detail 객체 안에 담아 보낸다 — {detail:{error,job_id,job_saved}}.
  mocks.createCronJob.mockRejectedValueOnce(new GatewayAuthError(424, "scheduler unavailable",
    { detail: { error: "scheduler unavailable", job_id: "j-saved", job_saved: true, scheduler_registered: false } }));
  await expect(controller.cron.createCronJob({ prompt: "p", schedule: "every 1h" }, target)).resolves.toEqual({
    ok: false, jobSaved: true, jobId: "j-saved", error: "scheduler unavailable" });
  // 구형 top-level 형태도 받는다.
  mocks.createCronJob.mockRejectedValueOnce(new GatewayAuthError(424, "scheduler unavailable",
    { error: "scheduler unavailable", job_id: "j-saved2", job_saved: true }));
  await expect(controller.cron.createCronJob({ prompt: "p", schedule: "every 1h" }, target)).resolves.toEqual({
    ok: false, jobSaved: true, jobId: "j-saved2", error: "scheduler unavailable" });
  for (const status of [404, 405, 401]) {
    mocks.createCronJob.mockRejectedValueOnce(new GatewayAuthError(status));
    await expect(controller.cron.createCronJob({ prompt: "p", schedule: "every 1h" }, target))
      .rejects.toThrow(status === 401 ? "권한" : "지원하지 않아");
  }
  mocks.createCronJob.mockResolvedValueOnce({ nope: true });
  await expect(controller.cron.createCronJob({ prompt: "p", schedule: "every 1h" }, target)).rejects.toThrow("응답 형식");
  let finish!: (value: unknown) => void;
  mocks.createCronJob.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const pending = controller.cron.createCronJob({ prompt: "p", schedule: "every 1h" }, target);
  const rejected = expect(pending).rejects.toThrow("연결이 바뀌었어");
  await controller.disconnect(); finish(job); await rejected;
});

it("updates cron jobs inside an updates envelope and surfaces server validation", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.cron.updateCronJob("j1", { prompt: "p" }, { ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
  await expect(controller.cron.updateCronJob("j1", {}, target)).rejects.toThrow("바꿀 항목");
  expect(mocks.updateCronJob).not.toHaveBeenCalled();

  const job = { id: "j1", name: "n", prompt: "p2", enabled: true, state: "scheduled",
    schedule: { kind: "cron" }, deliver: "local", no_agent: false };
  mocks.updateCronJob.mockResolvedValueOnce(job);
  await expect(controller.cron.updateCronJob("j1", { prompt: "p2", schedule: "30 9 * * *" }, target))
    .resolves.toEqual({ ok: true, job: expect.objectContaining({ id: "j1", prompt: "p2" }) });
  expect(mocks.updateCronJob).toHaveBeenCalledWith("j1",
    { prompt: "p2", schedule: "30 9 * * *" }, target.profileId);

  mocks.updateCronJob.mockRejectedValueOnce(new GatewayAuthError(400, "cannot enable completed job"));
  await expect(controller.cron.updateCronJob("j1", { prompt: "x" }, target)).rejects.toThrow("cannot enable completed job");
  mocks.updateCronJob.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.cron.updateCronJob("j1", { prompt: "x" }, target)).rejects.toThrow("찾지 못했어");
  mocks.updateCronJob.mockRejectedValueOnce(new GatewayAuthError(405));
  await expect(controller.cron.updateCronJob("j1", { prompt: "x" }, target)).rejects.toThrow("지원하지 않아");
  mocks.updateCronJob.mockResolvedValueOnce({ ...job, id: "other" });
  await expect(controller.cron.updateCronJob("j1", { prompt: "x" }, target)).rejects.toThrow("응답 형식");
});

it("pauses and resumes cron jobs and rejects terminal targets honestly", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  const job = { id: "j1", name: "", prompt: "p", enabled: false, state: "paused",
    schedule: { kind: "interval" }, paused_at: "t0" };
  mocks.pauseCronJob.mockResolvedValueOnce(job);
  await expect(controller.cron.setCronJobPaused("j1", true, target))
    .resolves.toEqual({ ok: true, job: expect.objectContaining({ state: "paused", pausedAt: "t0" }) });
  expect(mocks.pauseCronJob).toHaveBeenCalledWith("j1", target.profileId);
  mocks.resumeCronJob.mockResolvedValueOnce({ ...job, enabled: true, state: "scheduled", next_run_at: "t1" });
  await expect(controller.cron.setCronJobPaused("j1", false, target))
    .resolves.toEqual({ ok: true, job: expect.objectContaining({ state: "scheduled", nextRunAt: "t1" }) });
  expect(mocks.resumeCronJob).toHaveBeenCalledWith("j1", target.profileId);

  mocks.pauseCronJob.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.cron.setCronJobPaused("j1", true, target)).rejects.toThrow("끝난 상태");
  mocks.resumeCronJob.mockRejectedValueOnce(new GatewayAuthError(400, "terminal job"));
  await expect(controller.cron.setCronJobPaused("j1", false, target)).rejects.toThrow("terminal job");
  mocks.pauseCronJob.mockRejectedValueOnce(new GatewayAuthError(405));
  await expect(controller.cron.setCronJobPaused("j1", true, target)).rejects.toThrow("지원하지 않아");
  await expect(controller.cron.setCronJobPaused("j1", true, { ...target, profileId: "other" }))
    .rejects.toThrow("서버와 프로필");
});

it("deletes cron jobs and requires the ok envelope", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  mocks.deleteCronJob.mockResolvedValueOnce({ ok: true });
  await expect(controller.cron.deleteCronJob("j1", target)).resolves.toEqual({ ok: true });
  expect(mocks.deleteCronJob).toHaveBeenCalledWith("j1", target.profileId);
  mocks.deleteCronJob.mockResolvedValueOnce({ ok: false });
  await expect(controller.cron.deleteCronJob("j1", target)).rejects.toThrow("응답 형식");
  mocks.deleteCronJob.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.cron.deleteCronJob("j1", target)).rejects.toThrow("찾지 못했어");
  mocks.deleteCronJob.mockRejectedValueOnce(new GatewayAuthError(403));
  await expect(controller.cron.deleteCronJob("j1", target)).rejects.toThrow("권한");
});

it("triggers cron jobs and separates conflict, missed response, and mid-flight target change", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  const done = { id: "j1", name: "job", prompt: "p", enabled: true, state: "scheduled",
    schedule: { kind: "interval" }, last_run_at: "t9", last_status: "ok" };
  mocks.triggerCronJob.mockResolvedValueOnce(done);
  await expect(controller.cron.triggerCronJob("j1", target))
    .resolves.toEqual({ ok: true, job: expect.objectContaining({ lastStatus: "ok", lastRunAt: "t9" }) });
  expect(mocks.triggerCronJob).toHaveBeenCalledWith("j1", target.profileId);

  mocks.triggerCronJob.mockRejectedValueOnce(new GatewayAuthError(409, "Job is already running"));
  await expect(controller.cron.triggerCronJob("j1", target))
    .resolves.toMatchObject({ ok: false, conflict: true });
  mocks.triggerCronJob.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.cron.triggerCronJob("j1", target)).rejects.toThrow("찾지 못했어");
  mocks.triggerCronJob.mockRejectedValueOnce(new GatewayAuthError(405));
  await expect(controller.cron.triggerCronJob("j1", target)).rejects.toThrow("지원하지 않아");
  mocks.triggerCronJob.mockRejectedValueOnce(new GatewayAuthError(403));
  await expect(controller.cron.triggerCronJob("j1", target)).rejects.toThrow("권한");

  // 응답 미수신(타임아웃·끊김)은 실패가 아니라 outcomeUnknown — 서버 실행은 계속됐을 수 있다.
  mocks.triggerCronJob.mockRejectedValueOnce(new Error("fetch failed"));
  await expect(controller.cron.triggerCronJob("j1", target)).resolves.toMatchObject({ ok: false, outcomeUnknown: true });

  // 응답은 왔지만 그 사이 연결 대상이 바뀐 경우도 결과를 단정하지 않는다.
  mocks.triggerCronJob.mockImplementationOnce(async () => { await controller.disconnect(); return done; });
  await expect(controller.cron.triggerCronJob("j1", target)).resolves.toMatchObject({ ok: false, outcomeUnknown: true });
});

it("lists cron delivery targets with local-first normalization", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  mocks.getCronDeliveryTargets.mockResolvedValueOnce({ targets: [
    { id: "local", name: "Local (save only)", home_target_set: true, home_env_var: null },
    { id: "bot-chat:charlotte", name: "Bot chat", home_target_set: true },
    { id: "telegram", home_target_set: false },
  ] });
  await expect(controller.cron.getCronDeliveryTargets(target)).resolves.toEqual([
    { id: "local", name: "Local (save only)", homeTargetSet: true },
    { id: "bot-chat:charlotte", name: "Bot chat", homeTargetSet: true },
    { id: "telegram", name: undefined, homeTargetSet: false },
  ]);
  mocks.getCronDeliveryTargets.mockRejectedValueOnce(new GatewayAuthError(404));
  await expect(controller.cron.getCronDeliveryTargets(target)).rejects.toThrow("지원하지 않아");
  mocks.getCronDeliveryTargets.mockResolvedValueOnce({ targets: [{ name: "no id" }] });
  await expect(controller.cron.getCronDeliveryTargets(target)).rejects.toThrow("응답 형식");
  await expect(controller.cron.getCronDeliveryTargets({ ...target, profileId: "other" })).rejects.toThrow("서버와 프로필");
});

// --- 세션 레지스트리 · 백그라운드 실행 · 세션별 이벤트 라우팅 ---

it("keeps a background run alive across session switches and routes its completion to the owning session", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit);
  await controller.initialize(); await controller.connect();
  mocks.request.mockResolvedValueOnce({ status: "streaming" });
  const receipt = await controller.sendMessage("오래 걸리는 작업");
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("prompt.submit",
    expect.objectContaining({ session_id: "live-new" })));

  mocks.request.mockImplementation(async (method: string, params?: { session_id?: string }) => {
    if (method === "session.list") return { sessions: [{ id: "stored-new", title: "실행 중 세션" }, { id: "stored-two", title: "다른 세션" }] };
    if (method === "session.resume" && params?.session_id === "stored-two") {
      return { session_id: "live-two", stored_session_id: "stored-two", messages: [], info: {} };
    }
    if (method === "session.create") return { session_id: "live-new", stored_session_id: "stored-new", messages: [], info: {} };
    return {};
  });
  await controller.refreshSessions();
  expect(controller.getConnectionSummary().sessions?.find((s) => s.id === "stored-new")?.running).toBe(true);

  // 실행 중 세션에서 다른 세션으로 전환해도 run은 계속된다.
  await controller.switchSession("stored-two", controller.getConnectionSummary());
  expect(controller.getConnectionSummary().sessionId).toBe("stored-two");
  expect(controller.getActiveRuns()).toEqual([{ runId: receipt!.runId, sessionId: "stored-new" }]);
  expect(controller.getConnectionSummary().runningCount).toBe(1);

  // 다른 세션 실행 중에도 대상 세션이 idle이면 제출할 수 있다.
  mocks.request.mockResolvedValueOnce({ status: "streaming" });
  const second = await controller.sendMessage("두 번째 작업");
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("prompt.submit",
    expect.objectContaining({ session_id: "live-two" })));
  expect(controller.getActiveRuns()).toHaveLength(2);
  expect(controller.getConnectionSummary().runningCount).toBe(2);

  // 백그라운드 세션의 완료는 소유 세션 id로 스탬프되어 브로드캐스트되고,
  // 다른 세션의 run은 그대로 남는다.
  mocks.event({ type: "message.complete", session_id: "live-new", payload: { status: "complete", text: "끝" } });
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({
    type: "run.completed", runId: receipt!.runId, sessionId: "stored-new", output: "끝",
  }));
  expect(controller.getActiveRuns()).toEqual([{ runId: second!.runId, sessionId: "stored-two" }]);
  await controller.refreshSessions();
  expect(controller.getConnectionSummary().sessions?.find((s) => s.id === "stored-new")?.running).toBeUndefined();
  expect(controller.getConnectionSummary().sessions?.find((s) => s.id === "stored-two")?.running).toBe(true);
});

it("surfaces the server's 4090 concurrency-cap message as the session's run failure", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit);
  await controller.initialize(); await controller.connect();
  mocks.request.mockResolvedValueOnce({ status: "streaming" });
  const first = await controller.sendMessage("실행 중인 작업");
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("prompt.submit",
    expect.objectContaining({ session_id: "live-new" })));

  // 같은 세션의 중복 제출은 여전히 차단된다 (기본값 — queued는 capability 게이트).
  await expect(controller.sendMessage("같은 세션에 한 번 더")).rejects.toThrow("실행 상태를 확인한 뒤");

  mocks.request.mockImplementation(async (method: string, params?: { session_id?: string }) => {
    if (method === "session.list") return { sessions: [{ id: "stored-new" }, { id: "stored-two", title: "다른 세션" }] };
    if (method === "session.resume" && params?.session_id === "stored-two") {
      return { session_id: "live-two", stored_session_id: "stored-two", messages: [], info: {} };
    }
    return {};
  });
  await controller.refreshSessions();
  await controller.switchSession("stored-two", controller.getConnectionSummary());

  mocks.request.mockRejectedValueOnce(new GatewayRpcError(4090, "Active session limit reached (2). Stop or close a running session."));
  await controller.sendMessage("상한에 걸리는 작업");
  await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(expect.objectContaining({
    type: "run.failed", sessionId: "stored-two", message: expect.stringContaining("Active session limit reached"),
  })));
  // 첫 세션의 run은 영향 없이 계속된다.
  expect(controller.getActiveRuns()).toEqual([{ runId: first!.runId, sessionId: "stored-new" }]);
});

it("reattaches selected and background sessions after the same local target gets a new port", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit);
  await controller.initialize(); await controller.connect();
  mocks.request.mockResolvedValueOnce({ status: "streaming" });
  await controller.sendMessage("재접속에도 이어져야 할 작업");
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("prompt.submit",
    expect.objectContaining({ session_id: "live-new" })));

  mocks.request.mockImplementation(async (method: string, params?: { session_id?: string }) => {
    if (method === "session.list") return { sessions: [{ id: "stored-new", title: "실행 중 세션" }, { id: "stored-two", title: "다른 세션" }] };
    if (method === "session.resume" && params?.session_id === "stored-two") {
      return { session_id: "live-two", stored_session_id: "stored-two", messages: [], info: {} };
    }
    return {};
  });
  await controller.refreshSessions();
  await controller.switchSession("stored-two", controller.getConnectionSummary());
  expect(controller.getActiveRuns()).toHaveLength(1);

  // 같은 대상 재접속 — 직전 세대의 두 세션을 모두 재개한다.
  await controller.disconnect();
  mocks.connect.mockResolvedValueOnce({ baseUrl: "http://127.0.0.1:45678", profileId: "charlotte",
    source: "active-profile", localTargetId: fixtureLocalTarget().targetId });
  mocks.request.mockImplementation(async (method: string, params?: { session_id?: string }) => {
    if (method === "session.resume" && params?.session_id === "stored-new") {
      return { session_id: "live-new-2", stored_session_id: "stored-new", messages: [], info: {},
        running: true, inflight: { streaming: true, user: "재접속에도 이어져야 할 작업" } };
    }
    if (method === "session.resume" && params?.session_id === "stored-two") {
      return { session_id: "live-two-2", stored_session_id: "stored-two", messages: [], info: {} };
    }
    if (method === "session.list") return { sessions: [{ id: "stored-new" }, { id: "stored-two" }] };
    return {};
  });
  await controller.connect();
  await vi.waitFor(() => {
    expect(mocks.request).toHaveBeenCalledWith("session.resume", expect.objectContaining({ session_id: "stored-two" }));
    expect(mocks.request).toHaveBeenCalledWith("session.resume", expect.objectContaining({ session_id: "stored-new" }));
  });
  // 마지막 선택 세션이 포그라운드로 복원되고, 백그라운드 세션의 실행은 레지스트리에 되살아난다.
  expect(controller.getConnectionSummary().sessionId).toBe("stored-two");
  expect(controller.getConnectionSummary().baseUrl).toBe("http://127.0.0.1:45678");
  await vi.waitFor(() => expect(controller.getActiveRuns()).toEqual([
    { runId: expect.any(String), sessionId: "stored-new" },
  ]));
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: "run.started", sessionId: "stored-new" }));
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: "session.ready", sessionId: "stored-two" }));
});

it("drops events for live sessions this process does not own and marks them externalActive", async () => {
  const emit = vi.fn();
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "session.create") return { session_id: "live-new", stored_session_id: "stored-new", messages: [], info: {} };
    if (method === "session.active_list") {
      return { sessions: [{ id: "live-stray", session_key: "stored-stray", status: "working" }] };
    }
    if (method === "session.list") return { sessions: [{ id: "stored-new" }, { id: "stored-stray", title: "외부 세션" }] };
    return {};
  });
  const controller = new AgentController(emit);
  await controller.initialize(); await controller.connect();
  const stray = controller.getConnectionSummary().sessions?.find((s) => s.id === "stored-stray");
  expect(stray?.externalActive).toBe(true);
  expect(controller.getConnectionSummary().sessions?.find((s) => s.id === "stored-new")?.externalActive).toBeUndefined();

  // 이 프로세스가 소유하지 않는 live 세션의 이벤트는 어떤 conversation에도 전달되지 않는다.
  emit.mockClear();
  mocks.event({ type: "message.delta", session_id: "live-stray", payload: { text: "다른 클라이언트의 출력" } });
  mocks.event({ type: "message.complete", session_id: "live-stray", payload: { status: "complete", text: "끝" } });
  expect(emit.mock.calls.some(([event]) => event.type === "conversation.delta" || event.type === "run.completed")).toBe(false);
});

it("routes approval responses to the session that owns the request, even in the background", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit);
  await controller.initialize(); await controller.connect();
  mocks.request.mockResolvedValueOnce({ status: "streaming" });
  await controller.sendMessage("승인이 필요한 작업");
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("prompt.submit",
    expect.objectContaining({ session_id: "live-new" })));
  mocks.event({ type: "approval.request", session_id: "live-new",
    payload: { request_id: "req-1", choices: ["once", "deny"], command: "rm -rf build" } });
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({
    type: "action.required", sessionId: "stored-new", actionId: "req-1",
  }));

  // 승인 대기 중 다른 세션으로 전환해도 요청의 소유자는 변하지 않는다.
  mocks.request.mockImplementation(async (method: string, params?: { session_id?: string }) => {
    if (method === "session.list") return { sessions: [{ id: "stored-new" }, { id: "stored-two" }] };
    if (method === "session.resume" && params?.session_id === "stored-two") {
      return { session_id: "live-two", stored_session_id: "stored-two", messages: [], info: {} };
    }
    if (method === "approval.respond") return { resolved: true };
    return {};
  });
  await controller.refreshSessions();
  await controller.switchSession("stored-two", controller.getConnectionSummary());

  // 다른 세션으로 응답하면 그 세션에는 해당 요청이 없어 거부된다.
  await expect(controller.resolveApproval("once", { ...controller.getPendingActions()[0], sessionId: "stored-two" })).rejects.toThrow();
  expect(mocks.request.mock.calls.some(([method]) => method === "approval.respond")).toBe(false);

  // 소유 세션을 지정하면 백그라운드 상태에서도 응답이 그 세션의 liveId로 간다.
  await controller.resolveApproval("once", controller.getPendingActions()[0]);
  expect(mocks.request).toHaveBeenCalledWith("approval.respond",
    expect.objectContaining({ session_id: "live-new", request_id: "req-1", choice: "once" }));
});

it("lists avatar packs with the pack root and persists only validated selections", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit); await controller.initialize();
  mocks.avatarList.mockResolvedValue([
    { name: "good", displayName: "좋은 팩", valid: true },
    { name: "bad", displayName: "bad", valid: false, error: "avatar.json이 올바르지 않아." },
  ]);
  const listed = await controller.listAvatarPacks();
  expect(mocks.avatarEnsureRoot).toHaveBeenCalled();
  expect(listed.packs).toHaveLength(2);
  expect(listed.directory).toContain("avatars");
  expect(listed.selected).toBeUndefined();

  // 유효하지 않은 팩은 저장되지 않는다.
  mocks.avatarManifest.mockRejectedValueOnce(new Error("레이어 파일이 없거나 읽을 수 없어: x.png"));
  await expect(controller.selectAvatarPack("bad")).rejects.toThrow("아바타 팩을 적용하지 못했어");
  expect(mocks.save).not.toHaveBeenCalled();
  expect(emit).not.toHaveBeenCalledWith(expect.objectContaining({ type: "settings.changed" }));

  // 유효한 팩은 검증 뒤 저장되고 settings.changed를 브로드캐스트한다.
  mocks.avatarManifest.mockResolvedValueOnce({ version: 1, name: "좋은 팩", states: { idle: ["a.png"] } });
  const saved = await controller.selectAvatarPack("good");
  expect(saved.avatarPack).toBe("good");
  expect(mocks.save).toHaveBeenCalledWith(expect.objectContaining({ avatarPack: "good" }));
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: "settings.changed" }));
  expect((await controller.listAvatarPacks()).selected).toBe("good");

  // 해제는 팩 검증 없이 언제나 허용된다 — 삭제된 팩에서도 내장 PNG로 돌아갈 수 있다.
  const cleared = await controller.selectAvatarPack(undefined);
  expect(cleared.avatarPack).toBeUndefined();
  expect(mocks.save).toHaveBeenLastCalledWith(expect.not.objectContaining({ avatarPack: "good" }));

  // 내장 2D 폴백 선택도 파일 검증 없이 저장되고 settings.changed를 브로드캐스트한다.
  mocks.avatarManifest.mockClear();
  const emitCountBefore = emit.mock.calls.filter(([event]) => event.type === "settings.changed").length;
  const fallback = await controller.selectAvatarPack("builtin:classic-2d");
  expect(fallback.avatarPack).toBe("builtin:classic-2d");
  expect(mocks.avatarManifest).not.toHaveBeenCalled();
  expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ avatarPack: "builtin:classic-2d" }));
  expect(emit.mock.calls.filter(([event]) => event.type === "settings.changed").length).toBe(emitCountBefore + 1);

  // 느린 팩 검증 중 빠른 폴백 선택이 먼저 끝나면 오래된 요청은 무시된다.
  let resolveSlow!: (value: unknown) => void;
  mocks.avatarManifest.mockImplementationOnce(() => new Promise((resolve) => { resolveSlow = resolve; }));
  const slowSelect = controller.selectAvatarPack("slow-pack");
  const fastFallback = await controller.selectAvatarPack("builtin:classic-2d");
  expect(fastFallback.avatarPack).toBe("builtin:classic-2d");
  resolveSlow({ version: 1, name: "느린 팩", states: { idle: ["a.png"] } });
  const slowResult = await slowSelect;
  expect(slowResult.avatarPack).toBe("builtin:classic-2d");
  expect(controller.getSettings().avatarPack).toBe("builtin:classic-2d");

  // 저장 실패 시 메모리 설정이 실패한 선택으로 덮이지 않는다.
  mocks.avatarManifest.mockResolvedValueOnce({ version: 1, name: "실패 팩", states: { idle: ["a.png"] } });
  mocks.save.mockRejectedValueOnce(new Error("disk full"));
  await expect(controller.selectAvatarPack("fail-save")).rejects.toThrow("disk full");
  expect(controller.getSettings().avatarPack).toBe("builtin:classic-2d");
});

it("reconciles a completed avatar save even when a newer selection fails validation", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit); await controller.initialize();
  mocks.avatarManifest.mockResolvedValueOnce({ version: 1, name: "유효 팩", states: { idle: ["a.png"] } });

  let resolveValidSave!: () => void;
  mocks.save.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveValidSave = resolve; }));

  const validTask = controller.selectAvatarPack("valid-pack");
  await vi.waitFor(() => expect(resolveValidSave).toBeTypeOf("function"));

  mocks.avatarManifest.mockRejectedValueOnce(new Error("missing png"));
  await expect(controller.selectAvatarPack("broken-pack")).rejects.toThrow("missing png");

  resolveValidSave();
  const saved = await validTask;

  expect(saved.avatarPack).toBe("valid-pack");
  expect(controller.getSettings().avatarPack).toBe("valid-pack");
  expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ avatarPack: "valid-pack" }));
  expect(emit.mock.calls.filter(([event]) => event.type === "settings.changed")).toHaveLength(1);
});

it("broadcasts settings.changed after window toggles persist", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit); await controller.initialize();

  await controller.setAlwaysOnTop(true);
  await controller.setClickThrough(true);

  expect(controller.getSettings().alwaysOnTop).toBe(true);
  expect(controller.getSettings().clickThrough).toBe(true);
  expect(emit.mock.calls.filter(([event]) => event.type === "settings.changed")).toHaveLength(2);
});

it("preserves concurrent window toggles while selectAvatarPack is persisting", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit); await controller.initialize();
  mocks.avatarManifest.mockResolvedValueOnce({ version: 1, name: "느린 저장", states: { idle: ["a.png"] } });

  let resolveAvatarSave!: () => void;
  mocks.save.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveAvatarSave = resolve; }));

  const avatarTask = controller.selectAvatarPack("slow-save");
  await vi.waitFor(() => expect(resolveAvatarSave).toBeTypeOf("function"));
  const topTask = controller.setAlwaysOnTop(false);
  const detachTask = controller.setCompanionDetached(true);

  resolveAvatarSave();
  await Promise.all([avatarTask, topTask, detachTask]);

  expect(controller.getSettings()).toMatchObject({
    avatarPack: "slow-save",
    alwaysOnTop: false,
    companionDetached: true,
  });
  expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({
    avatarPack: "slow-save",
    alwaysOnTop: false,
    companionDetached: true,
  }));
});

it("preserves concurrent windowBounds updates while selectAvatarPack is persisting", async () => {
  const emit = vi.fn();
  const controller = new AgentController(emit); await controller.initialize();
  mocks.avatarManifest.mockResolvedValueOnce({ version: 1, name: "느린 저장", states: { idle: ["a.png"] } });

  let resolveAvatarSave!: () => void;
  mocks.save.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveAvatarSave = resolve; }));

  const avatarTask = controller.selectAvatarPack("slow-bounds");
  await vi.waitFor(() => expect(resolveAvatarSave).toBeTypeOf("function"));
  const nextBounds = { x: 120, y: 140, width: 520, height: 680 };
  await controller.persistWindowState("character", nextBounds);

  resolveAvatarSave();
  await avatarTask;

  expect(controller.getSettings()).toMatchObject({
    avatarPack: "slow-bounds",
    windowBounds: nextBounds,
  });
  expect(mocks.saveWindowBounds).toHaveBeenCalledWith("character", nextBounds);
});

it("serializes saveConnection behind pending window toggles without losing them", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize();
  let resolveToggleSave!: () => void;
  mocks.save.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveToggleSave = resolve; }));

  const topTask = controller.setAlwaysOnTop(false);
  await vi.waitFor(() => expect(resolveToggleSave).toBeTypeOf("function"));
  const detachTask = controller.setCompanionDetached(true);
  const draft = {
    mode: "remote" as const,
    routing: "pinned" as const,
    baseUrl: "https://serial.example",
    profileId: "serial",
    closeBehavior: "quit" as const,
  };
  const connectionTask = controller.saveConnection(draft);

  resolveToggleSave();
  await Promise.all([topTask, detachTask, connectionTask]);

  expect(controller.getSettings()).toMatchObject({
    alwaysOnTop: false,
    companionDetached: true,
    closeBehavior: "quit",
    connection: expect.objectContaining({
      mode: "remote",
      routing: "pinned",
      baseUrl: "https://serial.example",
      profileId: "serial",
    }),
  });
  expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({
    alwaysOnTop: false,
    companionDetached: true,
    closeBehavior: "quit",
    connection: expect.objectContaining({
      mode: "remote",
      routing: "pinned",
      baseUrl: "https://serial.example",
      profileId: "serial",
    }),
  }));
});

it("serializes saveConnection behind selectAvatarPack without deadlock", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize();
  mocks.avatarManifest.mockResolvedValueOnce({ version: 1, name: "느린 저장", states: { idle: ["a.png"] } });

  let resolveAvatarSave!: () => void;
  mocks.save.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveAvatarSave = resolve; }));

  const avatarTask = controller.selectAvatarPack("slow-save");
  await vi.waitFor(() => expect(resolveAvatarSave).toBeTypeOf("function"));
  const draft = {
    mode: "remote" as const,
    routing: "pinned" as const,
    baseUrl: "https://avatar-serial.example",
    profileId: "avatar-serial",
  };
  const connectionTask = controller.saveConnection(draft);

  resolveAvatarSave();
  await Promise.all([avatarTask, connectionTask]);

  expect(controller.getSettings()).toMatchObject({
    avatarPack: "slow-save",
    connection: expect.objectContaining({
      mode: "remote",
      routing: "pinned",
      baseUrl: "https://avatar-serial.example",
      profileId: "avatar-serial",
    }),
  });
  expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({
    avatarPack: "slow-save",
    connection: expect.objectContaining({
      mode: "remote",
      routing: "pinned",
      baseUrl: "https://avatar-serial.example",
      profileId: "avatar-serial",
    }),
  }));
});

it("delegates avatar:// asset resolution to the pack store untouched", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize();
  mocks.avatarResolveAsset.mockResolvedValueOnce("/tmp/avatars/p/a.png");
  await expect(controller.resolveAvatarAsset("p", "a.png")).resolves.toBe("/tmp/avatars/p/a.png");
  expect(mocks.avatarResolveAsset).toHaveBeenCalledWith("p", "a.png");
});

it("returns the validated manifest and maps failures to undefined for the renderer fallback", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize();
  const manifest = { version: 1, name: "p", states: { idle: ["a.png"] } };
  mocks.avatarManifest.mockResolvedValueOnce(manifest);
  await expect(controller.getAvatarManifest("p")).resolves.toBe(manifest);
  expect(mocks.avatarManifest).toHaveBeenCalledWith("p");
  mocks.avatarManifest.mockRejectedValueOnce(new Error("레이어 파일이 없거나 읽을 수 없어"));
  await expect(controller.getAvatarManifest("broken")).resolves.toBeUndefined();
});

it("delivers the same server-reported profile in the getter and connection event without changing auth scope", async () => {
  // 0.18.x isolated serve reports its real profile in info.profile_name while the
  // configured label stays a client-side routing name (e.g. pinned "alice").
  mocks.request.mockImplementation(async (method: string) => method === "session.create"
    ? { session_id: "live-new", stored_session_id: "stored-new", messages: [], info: { profile_name: "default" } }
    : { output: "status" });
  const emit = vi.fn(), controller = new AgentController(emit); await controller.initialize(); await controller.connect();
  const latestSummary = () => emit.mock.calls.map(([event]) => event).filter((event) => event.type === "connection.changed").at(-1);
  expect(controller.getConnectionSummary()).toMatchObject({ sessionId: "stored-new", serverProfile: "default", profileId: "charlotte" });
  expect(latestSummary()).toEqual({ type: "connection.changed", ...controller.getConnectionSummary() });

  // deferred session.info events refresh the same field
  mocks.event({ type: "session.info", session_id: "live-new", payload: { profile_name: "actual" } });
  await vi.waitFor(() => expect(controller.getConnectionSummary().serverProfile).toBe("actual"));
  expect(latestSummary()).toEqual({ type: "connection.changed", ...controller.getConnectionSummary() });
  expect(controller.getConnectionSummary().profileId).toBe("charlotte");
  expect(mocks.request).toHaveBeenCalledWith("session.list", expect.objectContaining({ profile: "charlotte" }));
  mocks.event({ type: "session.info", session_id: "live-new", payload: { model: "x" } });
  await vi.waitFor(() => expect(controller.getConnectionSummary().serverProfile).toBe("actual"));
  await controller.disconnect();
  expect(latestSummary()).toEqual({ type: "connection.changed", ...controller.getConnectionSummary() });
  expect(latestSummary().serverProfile).toBeUndefined();
});

it("leaves serverProfile unset when the server does not report one", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  expect(controller.getConnectionSummary().serverProfile).toBeUndefined();
});

it("reconnects automatically after an unexpected socket close and resumes the session", async () => {
  vi.useFakeTimers();
  try {
    const controller = new AgentController(vi.fn());
    await controller.initialize();
    await controller.connect();
    expect(controller.getConnectionSummary().state).toBe("connected");
    const connectCalls = mocks.connect.mock.calls.length;
    const disconnectCalls = mocks.disconnect.mock.calls.length;

    // 예기치 않은 소켓 단절 — reconnecting 상태로 내려가고 자동 재연결을 예약한다.
    mocks.close();
    expect(controller.getConnectionSummary().state).toBe("reconnecting");
    mocks.request.mockImplementation(async (method: string, params?: { session_id?: string }) => {
      if (method === "session.resume" && params?.session_id === "stored-new") {
        return { session_id: "live-again", stored_session_id: "stored-new", messages: [], info: {} };
      }
      if (method === "session.list") return { sessions: [{ id: "stored-new" }] };
      return {};
    });
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.connect.mock.calls.length).toBe(connectCalls + 1);
    expect(mocks.disconnect.mock.calls.length).toBe(disconnectCalls);
    expect(mocks.closeSocket).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(controller.getConnectionSummary()).toMatchObject({ state: "connected", sessionId: "stored-new" }));
  } finally {
    vi.useRealTimers();
  }
});

it("keeps retrying when the socket closes again while post-resume metadata is pending", async () => {
  vi.useFakeTimers();
  try {
    const controller = new AgentController(vi.fn());
    await controller.initialize(); await controller.connect();
    let finishModels!: (value: unknown) => void;
    mocks.request.mockImplementation(async (method: string) => {
      if (method === "session.resume") return { session_id: "live-again", stored_session_id: "stored-new", messages: [], info: {} };
      if (method === "model.options") return new Promise((resolve) => { finishModels = resolve; });
      return {};
    });
    mocks.close();
    await vi.advanceTimersByTimeAsync(2_000);
    expect(finishModels).toBeTypeOf("function");
    mocks.close(); finishModels({});
    await vi.advanceTimersByTimeAsync(4_000);
    expect(mocks.connect).toHaveBeenCalledTimes(3);
    await controller.disconnect(); finishModels({});
  } finally { vi.useRealTimers(); }
});

it("keeps manual disconnect final when an in-flight retry rejects later", async () => {
  vi.useFakeTimers();
  try {
    const controller = new AgentController(vi.fn());
    await controller.initialize(); await controller.connect();
    let rejectConnect!: (error: Error) => void;
    mocks.connect.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectConnect = reject; }));
    mocks.close(); await vi.advanceTimersByTimeAsync(2_000);
    await controller.disconnect(); rejectConnect(new Error("cancelled"));
    await vi.advanceTimersByTimeAsync(30_000);
    expect(controller.getConnectionSummary().state).toBe("disconnected");
    expect(mocks.connect).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it("backs off between failed reconnect attempts and keeps retrying", async () => {
  vi.useFakeTimers();
  try {
    const controller = new AgentController(vi.fn());
    await controller.initialize();
    await controller.connect();
    const connectCalls = mocks.connect.mock.calls.length;
    mocks.close();
    expect(controller.getConnectionSummary().state).toBe("reconnecting");

    // 첫 시도는 실패 — 다음 백오프 이후 다시 시도한다.
    mocks.connect.mockRejectedValueOnce(new Error("서버에 아직 연결할 수 없어"));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(mocks.connect.mock.calls.length).toBe(connectCalls + 1);
    expect(controller.getConnectionSummary().state).toBe("reconnecting");
    mocks.request.mockImplementation(async (method: string, params?: { session_id?: string }) => {
      if (method === "session.resume" && params?.session_id === "stored-new") {
        return { session_id: "live-again", stored_session_id: "stored-new", messages: [], info: {} };
      }
      if (method === "session.list") return { sessions: [{ id: "stored-new" }] };
      return {};
    });
    await vi.advanceTimersByTimeAsync(4_000);
    expect(mocks.connect.mock.calls.length).toBe(connectCalls + 2);
    await vi.waitFor(() => expect(controller.getConnectionSummary().state).toBe("connected"));
  } finally {
    vi.useRealTimers();
  }
});

it("stops auto-reconnect when the user disconnects during the retry window", async () => {
  vi.useFakeTimers();
  try {
    const controller = new AgentController(vi.fn());
    await controller.initialize();
    await controller.connect();
    const connectCalls = mocks.connect.mock.calls.length;
    mocks.close();
    expect(controller.getConnectionSummary().state).toBe("reconnecting");

    await controller.disconnect();
    expect(controller.getConnectionSummary().state).toBe("disconnected");
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(mocks.connect.mock.calls.length).toBe(connectCalls);
  } finally {
    vi.useRealTimers();
  }
});

it("gives up after the reconnect window and asks for a manual reconnect", async () => {
  vi.useFakeTimers();
  try {
    const controller = new AgentController(vi.fn());
    await controller.initialize();
    await controller.connect();
    mocks.connect.mockRejectedValue(new Error("서버에 연결할 수 없어"));
    mocks.close();
    expect(controller.getConnectionSummary().state).toBe("reconnecting");

    await vi.advanceTimersByTimeAsync(6 * 60_000);
    expect(controller.getConnectionSummary()).toMatchObject({
      state: "error",
      message: "Hermes Gateway 연결이 종료됐어요. 다시 연결해주세요.",
    });
    const calls = mocks.connect.mock.calls.length;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(mocks.connect.mock.calls.length).toBe(calls);
  } finally {
    vi.useRealTimers();
  }
});


it.each([
  ["create", "before"], ["create", "after"], ["resume", "before"], ["resume", "after"], ["resume", "saving"],
] as const)("R2 routes opening %s events %s the reply through the controller", async (method, timing) => {
  if (method === "resume") mocks.load.mockResolvedValue({ ...structuredClone(defaultSettings), connection: {
    ...defaultSettings.connection, sessionId: "old-stored", sessionProfileId: "charlotte", sessionTargetId: fixtureLocalTarget().targetId,
  } });
  let reply!: (value: unknown) => void, saved!: () => void;
  const saving = new Promise<void>((resolve) => { saved = resolve; });
  if (timing === "saving") mocks.save.mockImplementationOnce(() => saving);
  mocks.request.mockImplementation((name: string) => {
    if (name === `session.${method}`) return new Promise((resolve) => { reply = resolve; });
    if (name === "session.list") return Promise.resolve({ sessions: [{ id: "stored-open" }] });
    return Promise.resolve({ messages: [] });
  });
  const events: SurfaceEvent[] = [];
  let stream!: SurfaceEvents;
  const controller = new AgentController((event) => events.push(stream.publish(event)));
  stream = new SurfaceEvents(controller);
  await controller.initialize();
  const opening = controller.connect();
  await vi.waitFor(() => expect(reply).toBeTypeOf("function"));
  const inject = () => {
    mocks.event({ type: "approval.request", session_id: "foreign", payload: { request_id: "foreign", command: "must not leak" } });
    mocks.event({ type: "approval.request", session_id: "live-open", payload: { request_id: "a", command: "early command" } });
    mocks.event({ type: "clarify.request", session_id: "live-open", payload: { request_id: "q", question: "early question" } });
  };
  if (timing === "before") inject();
  reply({ session_id: "live-open", stored_session_id: "stored-open", info: {}, messages: [], running: true });
  if (timing === "after") inject();
  if (timing === "saving") {
    await vi.waitFor(() => expect(mocks.save).toHaveBeenCalled());
    inject(); saved();
  }
  await opening;
  expect(controller.getPendingActions().map((action) => [action.kind, action.actionId, action.sessionId])).toEqual([
    ["approval", "a", "stored-open"], ["clarify", "q", "stored-open"],
  ]);
  expect(events.some((entry) => JSON.stringify(entry).includes("must not leak"))).toBe(false);
  mocks.event({ type: "message.complete", session_id: "live-open", payload: { status: "complete", text: "finished" } });
  const completed = [...events].reverse().find((entry) => entry.event.type === "run.completed")!;
  expect(completed).toMatchObject({ activeRuns: [], pendingActions: [], connection: { runningCount: 0, sessions: [{ running: undefined, pendingAction: undefined }] } });
  expect(controller.getSurfaceState().display?.messages.some((message) => message.text === "finished")).toBe(true);
  expect(mocks.request.mock.calls.some(([name]) => name === "session.status")).toBe(false);
});

it.each(["before", "after", "saving"] as const)("completes a running resume %s the response without a stuck run or badge", async (timing) => {
  mocks.load.mockResolvedValue({ ...structuredClone(defaultSettings), connection: {
    ...defaultSettings.connection, sessionId: "old-stored", sessionProfileId: "charlotte", sessionTargetId: fixtureLocalTarget().targetId,
  } });
  let reply!: (value: unknown) => void, saved!: () => void;
  if (timing === "saving") mocks.save.mockImplementationOnce(() => new Promise<void>((resolve) => { saved = resolve; }));
  mocks.request.mockImplementation((method: string) => method === "session.resume"
    ? new Promise((resolve) => { reply = resolve; })
    : Promise.resolve(method === "session.list" ? { sessions: [{ id: "stored-open" }] } : { messages: [] }));
  const emit = vi.fn(), controller = new AgentController(emit);
  await controller.initialize(); const opening = controller.connect();
  await vi.waitFor(() => expect(reply).toBeTypeOf("function"));
  const complete = () => mocks.event({ type: "message.complete", session_id: "live-open", payload: { status: "complete", text: "done" } });
  if (timing === "before") complete();
  reply({ session_id: "live-open", stored_session_id: "stored-open", running: true, info: {}, messages: [] });
  if (timing === "after") complete();
  if (timing === "saving") { await vi.waitFor(() => expect(saved).toBeTypeOf("function")); complete(); saved(); }
  await opening;
  expect(emit.mock.calls.filter(([event]) => event.type === "run.completed")).toHaveLength(1);
  expect(controller.getActiveRuns()).toEqual([]);
  expect(controller.getConnectionSummary()).toMatchObject({ runningCount: 0, sessions: [{ running: undefined }] });
});

it("cleans an unopened owner on failure and excludes detached opening replies and old-generation callbacks", async () => {
  mocks.request.mockRejectedValueOnce(new Error("create failed"));
  const controller = new AgentController(vi.fn()); await controller.initialize();
  await expect(controller.connect()).rejects.toThrow("create failed");
  const internals = controller as unknown as { ownedConversations: Set<unknown>; conversations: Map<string, unknown> };
  expect(internals.ownedConversations.size).toBe(0);
  let reply!: (value: unknown) => void;
  mocks.request.mockImplementation((method: string) => method === "session.create"
    ? new Promise((resolve) => { reply = resolve; }) : Promise.resolve({}));
  const opening = controller.connect();
  const settled = expect(opening).resolves.toBeUndefined();
  await vi.waitFor(() => expect(reply).toBeTypeOf("function"));
  const oldEvent = mocks.event;
  await controller.disconnect();
  oldEvent({ type: "approval.request", session_id: "late", payload: { request_id: "late" } });
  reply({ session_id: "late", stored_session_id: "late", messages: [], info: {} });
  await settled;
  expect(internals.ownedConversations.size).toBe(0);
  expect(internals.conversations.size).toBe(0);
  expect(controller.getSurfaceState()).toMatchObject({ pendingActions: [], activeRuns: [], connection: { state: "disconnected" } });
});

it("keeps all observed requests across same-live resume, other-session resolution, duplicates and 230 later events", async () => {
  const events: SurfaceEvent[] = [];
  let stream!: SurfaceEvents;
  const controller = new AgentController((event) => events.push(stream.publish(event)));
  stream = new SurfaceEvents(controller);
  await controller.initialize(); await controller.connect();
  const approval = { request_id: "same", command: "session A command", choices: ["deny"] };
  mocks.event({ type: "approval.request", session_id: "live-new", payload: approval });
  mocks.event({ type: "clarify.request", session_id: "live-new", payload: { request_id: "same", question: "session A question" } });
  const original = controller.getPendingActions();
  mocks.request.mockImplementation(async (method: string, params?: { session_id?: string }) => {
    if (method === "session.list") return { sessions: [{ id: "stored-new" }, { id: "stored-two" }] };
    if (method === "session.resume") return params?.session_id === "stored-new"
      ? { session_id: "live-new", stored_session_id: "stored-new", messages: [], info: {}, running: true, pending_approval: approval }
      : { session_id: "live-two", stored_session_id: "stored-two", messages: [], info: {} };
    if (method === "approval.respond") return { resolved: true };
    return {};
  });
  await controller.refreshSessions();
  events.length = 0;
  await controller.switchSession("stored-new", controller.getConnectionSummary());
  expect(events.every((entry) => entry.pendingActions.length === 2)).toBe(true);
  await expect(controller.resolveApproval("deny", original[0])).rejects.toThrow("대기 요청");
  await controller.switchSession("stored-two", controller.getConnectionSummary());
  mocks.event({ type: "approval.request", session_id: "live-two", payload: { ...approval, command: "session B command" } });
  const b = controller.getPendingActions().find((action) => action.sessionId === "stored-two")!;
  await controller.resolveApproval("deny", b);
  mocks.event({ type: "approval.request", session_id: "live-two", payload: approval });
  expect(controller.getPendingActions()).toHaveLength(2);
  for (let i = 0; i < 230; i++) mocks.event({ type: "tool.start", session_id: "live-new", payload: { tool_id: `t${i}`, name: "tool" } });
  expect(events.slice(-200).some((entry) => entry.event.type === "action.required")).toBe(false);
  const snapshot = stream.snapshot();
  expect(snapshot.pendingActions.map((action) => [action.kind, action.sessionId])).toEqual([
    ["approval", "stored-new"], ["clarify", "stored-new"],
  ]);
  expect(snapshot.pendingActions[0].command).toBe("session A command");
  mocks.event({ type: "approval.expire", session_id: "live-new", payload: { request_id: "same" } });
  mocks.event({ type: "approval.expire", session_id: "live-new", payload: { request_id: "same" } });
  mocks.event({ type: "approval.request", session_id: "live-new", payload: approval });
  expect(controller.getPendingActions().map((action) => action.kind)).toEqual(["clarify"]);
  mocks.event({ type: "message.complete", session_id: "live-two", payload: { status: "complete" } });
  expect(controller.getPendingActions()).toHaveLength(1);
  mocks.event({ type: "message.complete", session_id: "live-new", payload: { status: "complete" } });
  mocks.event({ type: "clarify.request", session_id: "live-new", payload: { request_id: "same", question: "late" } });
  expect(controller.getPendingActions()).toEqual([]);
  // Snapshot and old envelopes are immutable copies of the earlier projection.
  expect(snapshot.pendingActions).toHaveLength(2);
});


it("keeps live IDs inside main and rejects old display references after a stored session rebind", async () => {
  const events: SurfaceEvent[] = [];
  let stream!: SurfaceEvents;
  const controller = new AgentController((event) => events.push(stream.publish(event)));
  stream = new SurfaceEvents(controller);
  await controller.initialize(); await controller.connect();
  const payload = { request_id: "shared", choices: ["deny"] };
  mocks.event({ type: "approval.request", session_id: "live-new", payload });
  const previous = controller.getPendingActions()[0];
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "session.list") return { sessions: [{ id: "stored-new" }] };
    if (method === "session.resume") return { session_id: "live-rebound", stored_session_id: "stored-new",
      running: true, info: {}, messages: [], pending_approval: payload };
    if (method === "approval.respond") return { resolved: true };
    if (method === "clarify.respond") return { status: "ok" };
    return {};
  });
  await controller.refreshSessions();
  await controller.switchSession("stored-new", controller.getConnectionSummary());
  const rebound = controller.getPendingActions()[0];
  expect(rebound.sessionId).toBe(previous.sessionId);
  expect(rebound.runId).not.toBe(previous.runId);
  await expect(controller.resolveApproval("deny", previous)).rejects.toThrow("대기 요청");
  await expect(controller.resolveApproval("deny", { ...rebound, generation: rebound.generation - 1 })).rejects.toThrow("대기 요청");
  expect(mocks.request.mock.calls.some(([method]) => method === "approval.respond")).toBe(false);
  mocks.event({ type: "clarify.request", session_id: "live-rebound", payload: { request_id: "shared", question: "choose" } });
  const question = controller.getPendingActions().find((action) => action.kind === "clarify")!;
  await expect(controller.resolveApproval("deny", question)).rejects.toThrow("대기 요청");
  await expect(controller.resolveClarify(rebound, { single: "answer" })).rejects.toThrow("대기 요청");
  const published = JSON.stringify({ snapshot: stream.snapshot(), events });
  expect(published).not.toContain("liveSessionId");
  expect(published).not.toContain("live-new");
  expect(published).not.toContain("live-rebound");
  await controller.resolveApproval("deny", rebound);
  await controller.resolveClarify(question, { single: "answer" });
  expect(mocks.request).toHaveBeenCalledWith("approval.respond", { session_id: "live-rebound", request_id: "shared", choice: "deny", all: false });
  expect(mocks.request).toHaveBeenCalledWith("clarify.respond", { session_id: "live-rebound", request_id: "shared", answer: "answer" });
  expect(controller.getPendingActions()).toEqual([]);
});


it.each(["existing", "new", "recovery"] as const)("owns the conversation through deletion %s reopening, early actions, guards and disconnect", async (mode) => {
  const controller = await visibilityController();
  const internals = controller as unknown as {
    conversations: Map<string, unknown>; ownedConversations: Set<unknown>;
    anyOpening(): boolean; anyBusyOrUncertain(): boolean;
  };
  const owner = [...internals.ownedConversations][0];
  const liveId = `live-reopened-${mode}`, storedId = mode === "recovery" ? "stored-new" : mode === "existing" ? "next" : "draft";
  let reopen!: (value: unknown) => void;
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "session.close") return { closed: true };
    if (method === "session.delete") {
      if (mode === "recovery") throw new GatewayRpcError(-32601);
      return { deleted: "stored-new" };
    }
    if (method === "session.list") return { sessions: mode === "new" ? [] : [{ id: storedId }] };
    if (method === "session.resume" || method === "session.create") return new Promise((resolve) => { reopen = resolve; });
    if (method === "prompt.submit") throw new Error("lost prompt reply");
    return { messages: [] };
  });
  const deletion = controller.deleteSession(controller.getConnectionSummary());
  const outcome = mode === "recovery" ? expect(deletion).rejects.toThrow("필요한 기능을 지원하지") : expect(deletion).resolves.toBeUndefined();
  await vi.waitFor(() => expect(reopen).toBeTypeOf("function"));
  expect(internals.anyOpening()).toBe(true);
  expect(internals.ownedConversations.has(owner)).toBe(true);
  expect(internals.conversations.has("live-new")).toBe(false);
  mocks.event({ type: "approval.request", session_id: liveId, payload: { request_id: "early-a", choices: ["deny"] } });
  mocks.event({ type: "clarify.request", session_id: liveId, payload: { request_id: "early-q", question: "early question" } });
  reopen({ session_id: liveId, stored_session_id: storedId, messages: [], info: {} });
  await outcome;
  expect(internals.anyOpening()).toBe(false);
  expect(internals.conversations.get(liveId)).toBe(owner);
  expect(controller.getPendingActions().map((action) => [action.sessionId, action.kind, action.actionId])).toEqual([
    [storedId, "approval", "early-a"], [storedId, "clarify", "early-q"],
  ]);
  expect(internals.anyBusyOrUncertain()).toBe(true);
  await expect(controller.profiles.createProfile("guard-test", {}, controller.getConnectionSummary())).rejects.toThrow("실행 상태를 확인");
  expect(mocks.createProfile).not.toHaveBeenCalled();
  mocks.event({ type: "message.complete", session_id: liveId, payload: { status: "complete" } });
  expect(controller.getPendingActions()).toEqual([]);
  expect(internals.anyBusyOrUncertain()).toBe(false);
  await controller.sendMessage("uncertain submission");
  await vi.waitFor(() => expect(controller.getSurfaceState().display?.messages.some((message) => message.delivery === "uncertain")).toBe(true));
  expect(internals.anyBusyOrUncertain()).toBe(true);
  await expect(controller.profiles.createProfile("guard-test", {}, controller.getConnectionSummary())).rejects.toThrow("실행 상태를 확인");
  const oldEvent = mocks.event;
  await controller.disconnect();
  expect(internals.conversations.size).toBe(0);
  expect(internals.ownedConversations.size).toBe(0);
  expect(controller.getActiveRuns()).toEqual([]);
  oldEvent({ type: "approval.request", session_id: liveId, payload: { request_id: "late" } });
  expect(controller.getPendingActions()).toEqual([]);
  expect(mocks.request.mock.calls.filter(([method]) => method === "prompt.submit")).toHaveLength(1);
});

it.each([false, true])("retains a failed deletion reopen only until teardown (delete rejected=%s)", async (rejected) => {
  const controller = await visibilityController();
  const internals = controller as unknown as {
    conversations: Map<string, unknown>; ownedConversations: Set<unknown>; anyOpening(): boolean;
  };
  let fail!: (error: Error) => void;
  mocks.request.mockImplementation(async (method: string) => {
    if (method === "session.close") return { closed: true };
    if (method === "session.delete") {
      if (rejected) throw new GatewayRpcError(-32601);
      return { deleted: "stored-new" };
    }
    if (method === "session.list") return { sessions: [] };
    if (method === "session.create" || method === "session.resume") return new Promise((_resolve, reject) => { fail = reject; });
    return {};
  });
  const deletion = controller.deleteSession(controller.getConnectionSummary());
  const outcome = expect(deletion).rejects.toThrow(rejected ? "원래 세션 재개를 확인하지" : "다음 대화를 열지");
  await vi.waitFor(() => expect(fail).toBeTypeOf("function"));
  expect(internals.anyOpening()).toBe(true);
  fail(new Error("reopen failed")); await outcome;
  expect(internals.anyOpening()).toBe(false);
  expect(internals.conversations.size).toBe(0);
  expect(controller.getPendingActions()).toEqual([]);
  await expect(controller.sendMessage("must not submit")).rejects.toThrow("세션에 연결되지");
  await controller.disconnect();
  expect(internals.ownedConversations.size).toBe(0);
  expect(internals.conversations.size).toBe(0);
  expect(mocks.request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
});


it.each([new Error("timeout"), new GatewayAuthError(401), new GatewayRpcError(5033)])(
  "R4: keeps model support unknown on a transient failure and permits an explicit retry (%s)", async (failure) => {
    modelGateway();
    const base = mocks.request.getMockImplementation()!;
    let fail = true;
    mocks.request.mockImplementation((method, params) => {
      if (method === "model.options" && fail) throw failure;
      return base(method, params);
    });
    const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
    expect(controller.getConnectionSummary().capabilities?.features?.model_options).toBeUndefined();
    expect(controller.getConnectionSummary().modelOptionsError).toContain("다시 시도");
    fail = false;
    await controller.refreshModels(controller.getConnectionSummary());
    expect(controller.getConnectionSummary().capabilities?.features?.model_options).toBe(true);
    expect(controller.getConnectionSummary().modelOptionsError).toBeUndefined();
    fail = true;
    await controller.refreshModels(controller.getConnectionSummary());
    expect(controller.getConnectionSummary().capabilities?.features?.model_options).toBe(true);
    expect(controller.getConnectionSummary().modelOptions).toBeUndefined();
    await controller.disconnect();
  },
);

it("R4: ignores an older model refresh that settles after a newer one", async () => {
  modelGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  const base = mocks.request.getMockImplementation()!;
  let failOld!: (reason: unknown) => void;
  mocks.request.mockImplementationOnce(() => new Promise((_resolve, reject) => { failOld = reject; }));
  const older = controller.refreshModels(target);
  mocks.request.mockImplementationOnce(base);
  await controller.refreshModels(target);
  expect(controller.getConnectionSummary().modelOptions).toBeDefined();
  failOld(new Error("timeout")); await older;
  expect(controller.getConnectionSummary().modelOptions).toBeDefined();
  expect(controller.getConnectionSummary().modelOptionsError).toBeUndefined();
  await controller.disconnect();
});

it("R4: marks only method-not-found as unsupported and validates the retry target", async () => {
  modelGateway();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  await expect(controller.refreshModels({ ...target, profileId: "stale" })).rejects.toThrow("현재 연결과 세션");
  mocks.request.mockRejectedValueOnce(new GatewayRpcError(-32601));
  await controller.refreshModels(target);
  expect(controller.getConnectionSummary().capabilities?.features?.model_options).toBe(false);
  await controller.disconnect();
});

it("R4: rejects late management reads and mutations after reconnecting the same gateway target", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  let finishRead!: (value: unknown) => void;
  let finishMutation!: (value: unknown) => void;
  mocks.listProfiles.mockImplementationOnce(() => new Promise((resolve) => { finishRead = resolve; }));
  mocks.setToolsetEnabled.mockImplementationOnce(() => new Promise((resolve) => { finishMutation = resolve; }));
  const reading = controller.profiles.listProfiles(target);
  const mutating = controller.toolsets.setToolsetEnabled("web", false, target);
  const rejectedRead = expect(reading).rejects.toThrow("연결이 바뀌었어");
  const rejectedMutation = expect(mutating).rejects.toThrow("연결이 바뀌었어");
  mocks.close();
  mocks.request.mockImplementation(async (method) => method === "session.resume"
    ? { session_id: "live-new", stored_session_id: "stored-new", messages: [], info: {} } : {});
  await controller.connect();
  expect(controller.getConnectionSummary()).toMatchObject({ state: "connected", baseUrl: target.baseUrl, profileId: target.profileId });
  expect(controller.getConnectionSummary().generation).not.toBe(target.generation);
  finishRead({ profiles: [{ name: "stale" }] });
  finishMutation({ ok: true, name: "web", enabled: false });
  await rejectedRead; await rejectedMutation;
  expect(mocks.setToolsetEnabled).toHaveBeenCalledTimes(1);
  await controller.disconnect();
});

it("R4: exposes the same mutation block for a background run while reads and selected-session controls stay available", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  mocks.request.mockResolvedValueOnce({ status: "streaming" });
  await controller.sendMessage("background");
  await vi.waitFor(() => expect(controller.getActiveRuns()).toHaveLength(1));
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("prompt.submit", { session_id: "live-new", text: "background" }));
  mocks.request.mockImplementation(async (method) => {
    if (method === "session.list") return { sessions: [{ id: "stored-new" }, { id: "stored-two" }] };
    if (method === "session.resume") return { session_id: "live-two", stored_session_id: "stored-two", messages: [], info: {} };
    return {};
  });
  await controller.refreshSessions();
  await controller.switchSession("stored-two", controller.getConnectionSummary());
  const target = controller.getConnectionSummary();
  expect(target.sessionId).toBe("stored-two");
  expect(target.runningCount).toBe(1);
  expect(target.managementBlockReason).toBeTruthy();
  await expect(controller.toolsets.setToolsetEnabled("web", false, target)).rejects.toThrow(target.managementBlockReason);
  mocks.listProfiles.mockResolvedValueOnce({ profiles: [{ name: "charlotte" }] });
  await expect(controller.profiles.listProfiles(target)).resolves.toEqual(["charlotte"]);
  mocks.scanSkillHub.mockResolvedValueOnce({ identifier: "official:pdf", verdict: "clean", policy: "allow" });
  await expect(controller.skills.scanSkillHub("official:pdf", target)).resolves.toMatchObject({ verdict: "clean" });
  expect(controller.getConnectionSummary().managementBlockReason).toBe(target.managementBlockReason);
  expect(mocks.setToolsetEnabled).not.toHaveBeenCalled();
  await controller.disconnect();
});

it("R4: protects the server-reported profile independently of the configured label", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  mocks.event({ type: "session.info", session_id: "live-new", payload: { profile_name: "actual" } });
  await vi.waitFor(() => expect(controller.getConnectionSummary().serverProfile).toBe("actual"));
  const target = controller.getConnectionSummary();
  await expect(controller.profiles.renameProfile("actual", "changed", target)).rejects.toThrow("지금 연결에 쓰는");
  await expect(controller.profiles.deleteProfile("actual", target)).rejects.toThrow("지금 연결에 쓰는");
  expect(mocks.renameProfile).not.toHaveBeenCalled(); expect(mocks.deleteProfile).not.toHaveBeenCalled();
  await controller.disconnect();
});


it("R4: publishes pending mutation reasons and clears them when the request settles", async () => {
  const emit = vi.fn(), controller = new AgentController(emit); await controller.initialize(); await controller.connect();
  let finish!: (value: unknown) => void;
  mocks.setToolsetEnabled.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const target = controller.getConnectionSummary();
  const changing = controller.toolsets.setToolsetEnabled("web", false, target);
  const reason = controller.getConnectionSummary().managementBlockReason;
  expect(reason).toContain("도구 구성 변경");
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: "connection.changed", managementBlockReason: reason }));
  await expect(controller.profiles.createProfile("new", {}, target)).rejects.toThrow(reason);
  mocks.listProfiles.mockResolvedValueOnce({ profiles: [] });
  await expect(controller.profiles.listProfiles(target)).resolves.toEqual([]);
  finish({ ok: true, name: "web", enabled: false }); await changing;
  expect(controller.getConnectionSummary().managementBlockReason).toBeUndefined();
  expect(emit).toHaveBeenLastCalledWith(expect.objectContaining({ type: "connection.changed", managementBlockReason: undefined }));
  await controller.disconnect();
});

it("R4: treats a late cron conflict as an unknown result and never retries the mutation", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  let fail!: (error: Error) => void;
  mocks.triggerCronJob.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
  const triggering = controller.cron.triggerCronJob("job", controller.getConnectionSummary());
  await controller.disconnect();
  fail(new GatewayAuthError(409, "provider does not support forced firing"));
  await expect(triggering).resolves.toMatchObject({ ok: false, outcomeUnknown: true });
  expect(mocks.triggerCronJob).toHaveBeenCalledTimes(1);
});

it("R4: refuses cron access when the management profile is unknown", async () => {
  mocks.load.mockResolvedValue({ ...structuredClone(defaultSettings), connection: {
    mode: "remote", routing: "pinned", transport: "gateway", baseUrl: "https://remote.example",
  } });
  mocks.connect.mockResolvedValueOnce({ baseUrl: "https://remote.example", source: "remote" });
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  expect(target.profileId).toBeUndefined();
  await expect(controller.cron.listCronJobs(target)).rejects.toThrow("관리 대상 프로필");
  await expect(controller.cron.triggerCronJob("job", target)).rejects.toThrow("관리 대상 프로필");
  expect(mocks.listCronJobs).not.toHaveBeenCalled(); expect(mocks.triggerCronJob).not.toHaveBeenCalled();
  await controller.disconnect();
});

function h22ResumeRequests() {
  const baseRequest = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "session.resume"
    ? { session_id: `live-${params.session_id}`, stored_session_id: params.session_id, messages: [], info: {} }
    : method === "prompt.submit" ? { status: "streaming" } : baseRequest(method, params));
}

it("opens orphan cron history read-only and blocks edits without blocking a later ordinary session", async () => {
  h22ResumeRequests();
  const base = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => method === "session.resume"
    ? { ...await base(method, params), messages: [{ role: "user", text: "stored question" }, { role: "assistant", text: "stored answer" }] }
    : base(method, params));
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const id = "cron_orphan_20261112_163800";
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: false, is_active: false });
  await controller.openStoredSession(id, controller.getConnectionSummary());
  const target = controller.getConnectionSummary();
  expect(target).toMatchObject({ sessionId: id, sessionReadOnly: true });
  expect(controller.getSurfaceState().display?.messages.map(m => m.text)).toEqual(["stored question", "stored answer"]);
  mocks.request.mockClear();
  for (const edit of [
    () => controller.sendMessage("blocked"), () => controller.steerActiveRun("blocked"),
    () => controller.stopActiveRun(), () => controller.undoLastTurn(target),
    () => controller.regenerateLastReply(1, target), () => controller.compressSession("", target),
    () => controller.executeSessionCommand("/retry", target), () => controller.renameSession("changed", target),
    () => controller.deleteSession(target), () => controller.setSessionHidden(true, target),
    () => controller.selectModel("other", target), () => controller.setSessionModelOption("reasoning", "high", target),
  ]) await expect(edit()).rejects.toThrow("읽기 전용");
  expect(mocks.request).not.toHaveBeenCalled();
  await controller.openStoredSession("normal", target);
  expect(controller.getConnectionSummary().sessionReadOnly).not.toBe(true);
  await controller.sendMessage("ordinary message");
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("prompt.submit", expect.anything()));
  await controller.disconnect();
});

async function connectImplicitSessionProfile(profile?: string) {
  mocks.load.mockResolvedValue({ ...structuredClone(defaultSettings), connection: {
    mode: "remote", routing: "pinned", transport: "gateway", baseUrl: "https://remote.example",
  } });
  mocks.connect.mockResolvedValueOnce({ baseUrl: "https://remote.example", source: "remote" });
  const baseRequest = mocks.request.getMockImplementation()!;
  mocks.request.mockImplementation(async (method, params) => {
    if (method === "session.create" || method === "session.resume") {
      const id = method === "session.create" ? "stored-new" : params.session_id;
      return { session_id: `live-${id}`, stored_session_id: id, messages: [],
        info: profile ? { profile_name: profile } : {} };
    }
    return baseRequest(method, params);
  });
  const controller = new AgentController(vi.fn());
  await controller.initialize(); await controller.connect();
  return controller;
}

it("uses the reported session profile to open recent cron runs without changing configured routing", async () => {
  const controller = await connectImplicitSessionProfile("default");
  const target = controller.getConnectionSummary();
  expect(target.profileId).toBeUndefined();
  for (const id of ["cron_j_20261112_163800", "cron_j_20261112_162400"]) {
    mocks.getSessionDetail.mockResolvedValue({ id, profile: "default", source: "cron", ended_at: 100 });
    await controller.openStoredSession(id, target);
    expect(mocks.getSessionDetail).toHaveBeenLastCalledWith(id, "default");
    expect(controller.getConnectionSummary().sessionId).toBe(id);
  }
  expect(controller.getSettings().connection.profileId).toBeUndefined();
  expect(controller.getConnectionSummary().profileId).toBeUndefined();
  await controller.disconnect();
});

it("still checks cron ownership with the reported session profile", async () => {
  const controller = await connectImplicitSessionProfile("default");
  const id = "cron_j_20261112_163800";
  mocks.getSessionDetail.mockResolvedValue({ id, profile: "default", source: "cron", scheduler_owned: false });
  await controller.openStoredSession(id, controller.getConnectionSummary());
  expect(mocks.getSessionDetail).toHaveBeenCalledWith(id, "default");
  expect(controller.getConnectionSummary()).toMatchObject({ sessionId: id, sessionReadOnly: true });
  await expect(controller.sendMessage("must not send")).rejects.toThrow("읽기 전용");
  await controller.disconnect();
});

it("reads timeline, request detail and stored messages using the reported session profile", async () => {
  const controller = await connectImplicitSessionProfile("default");
  const target = controller.getConnectionSummary();
  mocks.getSessionTimeline.mockResolvedValue({ entries: [], pagination: { has_more: false } });
  mocks.getSessionMessagesAround.mockResolvedValue({ messages: [{ id: 1, role: "user", content: "요청" }], pagination: { has_newer: false } });
  mocks.getSessionMessages.mockResolvedValue({ messages: [{ id: 1, role: "user", content: "요청" }], pagination: { has_more: false } });
  await controller.history.getSessionTimeline("s1", undefined, target);
  await controller.history.getRequestDetail("s1", 1, undefined, target);
  await controller.history.getSessionMessages("s1", target);
  expect(mocks.getSessionTimeline).toHaveBeenCalledWith("s1", "default", expect.anything());
  expect(mocks.getSessionMessagesAround).toHaveBeenCalledWith("s1", "default", 1, expect.anything());
  expect(mocks.getSessionMessages).toHaveBeenCalledWith("s1", "default", expect.anything());
  await controller.disconnect();
});

it("does not guess a default session profile when neither configuration nor server reports one", async () => {
  const controller = await connectImplicitSessionProfile();
  const target = controller.getConnectionSummary();
  await controller.openStoredSession("cron_j_20261112_163800", target);
  expect(controller.getConnectionSummary().sessionReadOnly).toBe(true);
  await expect(controller.history.getSessionTimeline("s1", undefined, target)).rejects.toThrow("프로필");
  expect(mocks.getSessionDetail).not.toHaveBeenCalled();
  expect(mocks.getSessionTimeline).not.toHaveBeenCalled();
  await controller.disconnect();
});

it.each(["cron", "history"])("rejects late %s reads if the reported session profile changes", async (kind) => {
  const controller = await connectImplicitSessionProfile("default");
  let resolve!: (value: unknown) => void;
  const response = new Promise((done) => { resolve = done; });
  (kind === "cron" ? mocks.getSessionDetail : mocks.getSessionTimeline).mockReturnValueOnce(response);
  const target = controller.getConnectionSummary();
  const pending = kind === "cron"
    ? controller.openStoredSession("cron_j_20261112_163800", target)
    : controller.history.getSessionTimeline("s1", undefined, target);
  const outcome = pending.then(() => undefined, (error: Error) => error);
  await vi.waitFor(() => expect(kind === "cron" ? mocks.getSessionDetail : mocks.getSessionTimeline).toHaveBeenCalled());
  mocks.event({ type: "session.info", session_id: "live-stored-new", payload: { profile_name: "other" } });
  await vi.waitFor(() => expect(controller.getConnectionSummary().serverProfile).toBe("other"));
  resolve({ profile: "default", source: "cron", ended_at: 100, entries: [], pagination: { has_more: false } });
  expect(await outcome).toBeInstanceOf(Error);
  expect((await outcome)?.message).toContain("연결이 바뀌었어");
  await controller.disconnect();
});

it.each(["pin", "legacy-pin", "selected", "reconnect"])("preserves opaque cron provenance through %s restoration", async (mode) => {
  h22ResumeRequests();
  mocks.listSessionsRest.mockResolvedValue({ sessions: [], total: 0, errors: [] });
  const first = new AgentController(vi.fn()); await first.initialize(); await first.connect();
  const id = "opaque-successor";
  mocks.getCronJobRuns.mockResolvedValue({ runs: [{ id, source: "cron", scheduler_owned: true, started_at: 1 }] });
  await first.cron.getCronJobRuns("j", first.getConnectionSummary());
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: true });
  if (mode === "pin" || mode === "legacy-pin") await first.setSessionPinned(id, true, first.getConnectionSummary());
  else await first.openStoredSession(id, first.getConnectionSummary());
  const saved = structuredClone(first.getSettings());
  if (mode === "selected") expect(saved.connection.sessionSource).toBe("cron");
  if (mode === "pin") expect(Object.values(saved.pinnedSessions!)[0][0].source).toBe("cron");
  if (mode === "legacy-pin") for (const pins of Object.values(saved.pinnedSessions!)) for (const pin of pins) delete pin.source;
  let restored: AgentController;
  if (mode === "reconnect") {
    await first.openStoredSession("normal-session", first.getConnectionSummary());
    mocks.close(); await first.connect(); restored = first;
  } else {
    await first.disconnect(); mocks.load.mockResolvedValue(saved);
    restored = new AgentController(vi.fn()); await restored.initialize(); await restored.connect();
  }
  if (mode === "legacy-pin") expect(restored.getConnectionSummary().pinnedSessions?.[0].source).toBe("cron");
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: false, is_active: true });
  mocks.request.mockClear();
  if (mode !== "selected") await restored.openStoredSession(id, restored.getConnectionSummary());
  mocks.request.mockClear();
  await expect(restored.sendMessage("no orphan submission")).rejects.toThrow("읽기 전용");
  expect(mocks.getSessionDetail).toHaveBeenLastCalledWith(id, restored.getConnectionSummary().profileId);
  expect(mocks.request).not.toHaveBeenCalled();
  await restored.disconnect();
});

it.each(["unreadable", "ownership-lost"])("retains unseen opaque cron provenance and refuses %s detail", async (verdict) => {
  h22ResumeRequests();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary(), id = "opaque-compaction-successor";
  mocks.getCronJobRuns.mockResolvedValue({ runs: [{ id, source: "cron", started_at: 1, scheduler_owned: true }] });
  // Repeated list reads must not grant a first-seen row a writable cached verdict.
  await controller.cron.getCronJobRuns("j", target); await controller.cron.getCronJobRuns("j", target);
  mocks.getSessionDetail.mockImplementation(async () => {
    if (verdict === "unreadable") throw new Error("unavailable");
    return { id, source: "cron", scheduler_owned: false, is_active: true };
  });
  mocks.request.mockClear();
  await controller.openStoredSession(id, target);
  expect(controller.getConnectionSummary().sessionReadOnly).toBe(true);
  mocks.request.mockClear();
  await expect(controller.sendMessage("must not send")).rejects.toThrow("읽기 전용");
  expect(mocks.getSessionDetail).toHaveBeenLastCalledWith(id, target.profileId);
  expect(mocks.request).not.toHaveBeenCalled();
  await controller.disconnect();
});

it.each(["image", "file", "skill"])("rechecks ownership after delayed %s preparation and never submits an orphan", async (kind) => {
  h22ResumeRequests();
  const emit = vi.fn(), controller = new AgentController(emit); await controller.initialize(); await controller.connect();
  const id = "cron_j_20261019_120000";
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: true });
  await controller.openStoredSession(id, controller.getConnectionSummary());
  const base = mocks.request.getMockImplementation()!;
  let release!: (value: unknown) => void;
  const delayedMethod = { image: "image.attach_bytes", file: "file.attach", skill: "commands.catalog" }[kind];
  mocks.request.mockImplementation(async (method, params) => {
    if (method === delayedMethod) return new Promise(resolve => { release = resolve; });
    if (method === "image.detach") return { detached: true };
    if (method === "command.dispatch") return { type: "skill", message: "expanded", display: "/review task" };
    return base(method, params);
  });
  const image = { name: "pixel.png", mimeType: "image/png" as const, size: 3, dataUrl: "data:image/png;base64,YWJj" };
  const file = { name: "text.txt", mimeType: "text/plain", size: 3, path: "C:/fixture/text.txt", dataUrl: "data:text/plain;base64,YWJj" };
  const receipt = await controller.sendMessage(kind === "skill" ? "/review task" : "inspect", kind === "image" ? image : undefined,
    undefined, kind === "file" ? file : undefined);
  if (!receipt) throw new Error("missing local submission receipt");
  await vi.waitFor(() => expect(release).toBeTypeOf("function"));
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: false, is_active: true });
  release(kind === "image" ? { attached: true, path: "/fixture/pixel.png" }
    : kind === "file" ? { attached: true, ref_text: "@file:attachments/text.txt" }
      : { skills: { "/review": {} }, canon: {}, pairs: [["/review", "Review"]] });
  await vi.waitFor(() => expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: "run.failed", runId: receipt.runId, message: expect.stringContaining("읽기 전용") })));
  expect(mocks.request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
  expect(emit).toHaveBeenCalledWith(expect.objectContaining({ type: "conversation.delivery", runId: receipt.runId, status: "failed" }));
  expect(emit.mock.calls.some(([event]) => event.type === "conversation.delivery" && event.status === "uncertain")).toBe(false);
  if (kind === "image") expect(mocks.request).toHaveBeenCalledWith("image.detach", { session_id: `live-${id}`, path: "/fixture/pixel.png" });
  await controller.disconnect();
});

it.each(["resume", "info", "restored"])("retains cron provenance when %s rotates the stored ID", async (rotation) => {
  h22ResumeRequests();
  const id = "cron_j_20261019_120000", successor = "compacted-successor";
  if (rotation === "restored") {
    // Use an actual persisted local target rather than guessing its fingerprint.
    const prior = new AgentController(vi.fn()); await prior.initialize(); await prior.connect();
    mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: true });
    await prior.openStoredSession(id, prior.getConnectionSummary());
    const settings = structuredClone(prior.getSettings()); await prior.disconnect(); mocks.load.mockResolvedValue(settings);
  }
  const base = mocks.request.getMockImplementation()!;
  if (rotation !== "info") mocks.request.mockImplementation(async (method, params) => method === "session.resume"
    ? { session_id: "live-rotated", stored_session_id: successor, messages: [], info: {} }
    : base(method, params));
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: true });
  if (rotation !== "restored") await controller.openStoredSession(id, controller.getConnectionSummary());
  if (rotation === "info") {
    mocks.event({ type: "session.info", session_id: `live-${id}`, payload: { stored_session_id: successor } });
  }
  await vi.waitFor(() => expect(controller.getConnectionSummary().sessionId).toBe(successor));
  // Neither the successor's name nor the unavailable list identifies it as cron.
  mocks.getSessionDetail.mockResolvedValue({ id: successor, source: "cron", scheduler_owned: false });
  mocks.request.mockClear();
  await expect(controller.sendMessage("must not restart rotated orphan")).rejects.toThrow("읽기 전용");
  await expect(controller.steerActiveRun("must not steer rotated orphan")).rejects.toThrow("읽기 전용");
  expect(mocks.getSessionDetail).toHaveBeenLastCalledWith(successor, controller.getConnectionSummary().profileId);
  expect(mocks.request).not.toHaveBeenCalled();
  mocks.getSessionDetail.mockRejectedValueOnce(new Error("unavailable"));
  await expect(controller.sendMessage("retain the successor verdict")).rejects.toThrow("읽기 전용");
  await controller.disconnect();
});

it("discards an authority response started before stored-ID rotation", async () => {
  h22ResumeRequests();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const id = "cron_j_20261019_120000";
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: true });
  await controller.openStoredSession(id, controller.getConnectionSummary());
  let resolve!: (value: unknown) => void;
  mocks.getSessionDetail.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const sending = controller.sendMessage("old target"), rejected = expect(sending).rejects.toThrow("더 최근");
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  mocks.event({ type: "session.info", session_id: `live-${id}`, payload: { stored_session_id: "successor" } });
  mocks.request.mockClear();
  resolve({ id, source: "cron", scheduler_owned: true }); await rejected;
  expect(mocks.request).not.toHaveBeenCalled();
  await controller.disconnect();
});

it("preserves output provenance and scheduler ownership without inventing liveness", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary();
  mocks.getCronJobRuns.mockResolvedValueOnce({ runs: [
    { id: "cron_output:j:latest", source: "cron_output", started_at: 100, last_active: 110, preview: "p", profile: target.profileId },
    { id: "cron_j_20261019_120000", source: "cron", started_at: 200, scheduler_owned: true, is_active: false, ended_at: null },
  ] });
  const { runs } = await controller.cron.getCronJobRuns("j", target);
  expect(runs[0]).toMatchObject({ source: "cron_output", lastActive: 110, profile: target.profileId, preview: "p" });
  expect(runs[0].isActive).toBeUndefined();
  expect(runs[1]).toMatchObject({ schedulerOwned: true, isActive: false });
  mocks.getCronJobRuns.mockResolvedValueOnce({ runs: [{ id: "wrong", started_at: 1, profile: "other" }] });
  await expect(controller.cron.getCronJobRuns("j", target)).rejects.toThrow("다른 프로필");
});

it("rejects synthetic records before resume, pin or transcript requests", async () => {
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary(), id = "cron_output:j:latest";
  mocks.request.mockClear(); mocks.getSessionTimeline.mockClear(); mocks.getSessionMessages.mockClear(); mocks.getSessionMessagesAround.mockClear();
  await expect(controller.openStoredSession(id, target)).rejects.toThrow("대화 세션이 아닌");
  await expect(controller.setSessionPinned(id, true, target)).rejects.toThrow("대화 세션이 아닌");
  await expect(controller.history.getSessionTimeline(id, undefined, target)).rejects.toThrow("예약 실행 출력");
  await expect(controller.history.getRequestDetail(id, 1, undefined, target)).rejects.toThrow("예약 실행 출력");
  await expect(controller.history.getSessionMessages(id, target)).rejects.toThrow("예약 실행 출력");
  expect(mocks.request).not.toHaveBeenCalled();
  expect(mocks.getSessionTimeline).not.toHaveBeenCalled(); expect(mocks.getSessionMessages).not.toHaveBeenCalled(); expect(mocks.getSessionMessagesAround).not.toHaveBeenCalled();
});

it("refreshes cron ownership before every open, submission and steering", async () => {
  h22ResumeRequests();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const target = controller.getConnectionSummary(), id = "cron_j_20261019_120000";
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: false, is_active: true });
  mocks.request.mockClear();
  await controller.openStoredSession(id, target);
  expect(controller.getConnectionSummary().sessionReadOnly).toBe(true);
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: true, is_active: false });
  await controller.openStoredSession(id, target);
  expect(controller.getConnectionSummary().sessionReadOnly).not.toBe(true);
  expect(mocks.getSessionDetail).toHaveBeenLastCalledWith(id, target.profileId);
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: false, is_active: true });
  mocks.request.mockClear();
  await expect(controller.sendMessage("do not restart")).rejects.toThrow("읽기 전용");
  await expect(controller.steerActiveRun("do not restart")).rejects.toThrow("읽기 전용");
  expect(mocks.request).not.toHaveBeenCalled();
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", ended_at: 100, scheduler_owned: false });
  await controller.sendMessage("closed run continuation");
  await vi.waitFor(() => expect(mocks.request).toHaveBeenCalledWith("prompt.submit", expect.anything()));
});

it("rechecks restored cron sessions and does not carry writable verdicts across connections", async () => {
  h22ResumeRequests();
  const first = new AgentController(vi.fn()); await first.initialize(); await first.connect();
  const id = "cron_j_20261019_120000";
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: true });
  await first.openStoredSession(id, first.getConnectionSummary());
  const settings = structuredClone(first.getSettings());
  await first.disconnect(); mocks.load.mockResolvedValue(settings);
  mocks.getSessionDetail.mockRejectedValue(new GatewayAuthError(404));
  const restored = new AgentController(vi.fn()); await restored.initialize(); await restored.connect();
  expect(restored.getConnectionSummary().sessionId).toBe(id);
  expect(restored.getConnectionSummary().sessionReadOnly).toBe(true);
  mocks.request.mockClear();
  await expect(restored.sendMessage("unknown owner")).rejects.toThrow("읽기 전용");
  expect(mocks.request).not.toHaveBeenCalled();
});

it("rejects stale or wrong-profile authority and keeps explicit auth failures", async () => {
  h22ResumeRequests();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const id = "cron_j_20261019_120000", target = controller.getConnectionSummary();
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: true });
  await controller.openStoredSession(id, target);
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", profile: "other", ended_at: 100 });
  await expect(controller.sendMessage("wrong profile")).rejects.toThrow("대상과 형식");
  mocks.getSessionDetail.mockRejectedValueOnce(new Error("unreachable"));
  await expect(controller.sendMessage("invalid authority must not leave a writable cache")).rejects.toThrow("읽기 전용");
  mocks.getSessionDetail.mockRejectedValue(new GatewayAuthError(403));
  await expect(controller.sendMessage("denied")).rejects.toThrow("권한");
  let resolve!: (value: unknown) => void;
  mocks.getSessionDetail.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const opening = controller.openStoredSession(id, target), rejected = expect(opening).rejects.toThrow("연결이 바뀌었어");
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  await controller.disconnect(); resolve({ id, source: "cron", ended_at: 100 }); await rejected;
});

it("reconciles a known cron verdict from a fresh runs response before a failed detail read", async () => {
  h22ResumeRequests();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const id = "cron_j_20261019_120000", target = controller.getConnectionSummary();
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: true });
  await controller.openStoredSession(id, target);
  mocks.getCronJobRuns.mockResolvedValueOnce({ runs: [{ id, source: "cron", started_at: 1, scheduler_owned: false, is_active: true }] });
  await controller.cron.getCronJobRuns("j", target);
  mocks.getSessionDetail.mockRejectedValueOnce(new Error("unreachable")); mocks.request.mockClear();
  await expect(controller.sendMessage("must stay read-only")).rejects.toThrow("읽기 전용");
  expect(mocks.request).not.toHaveBeenCalled();
});

it("never selects a late cron row over a newer conversation choice", async () => {
  h22ResumeRequests();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const id = "cron_j_20261019_120000", target = controller.getConnectionSummary();
  let resolve!: (value: unknown) => void;
  mocks.getSessionDetail.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const opening = controller.openStoredSession(id, target), rejected = expect(opening).rejects.toThrow("선택이 바뀌었어");
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  await controller.openStoredSession("newer", target);
  resolve({ id, source: "cron", scheduler_owned: true });
  await rejected;
  expect(controller.getConnectionSummary().sessionId).toBe("newer");
});

it("refuses a delayed writable detail after a newer runs verdict", async () => {
  h22ResumeRequests();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const id = "cron_j_20261019_120000", target = controller.getConnectionSummary();
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: true });
  await controller.openStoredSession(id, target);
  let resolve!: (value: unknown) => void;
  mocks.getSessionDetail.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  mocks.request.mockClear();
  const sending = controller.sendMessage("old writable response"), rejected = expect(sending).rejects.toThrow("더 최근");
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  mocks.getCronJobRuns.mockResolvedValueOnce({ runs: [{ id, source: "cron", started_at: 1, scheduler_owned: false }] });
  await controller.cron.getCronJobRuns("j", target);
  resolve({ id, source: "cron", scheduler_owned: true }); await rejected;
  mocks.getSessionDetail.mockRejectedValueOnce(new Error("unreachable"));
  await expect(controller.sendMessage("must remain read-only")).rejects.toThrow("읽기 전용");
  expect(mocks.request).not.toHaveBeenCalled();
});

it("ignores an older runs completion after a newer detail verdict", async () => {
  h22ResumeRequests();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const id = "cron_j_20261019_120000", target = controller.getConnectionSummary();
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: true });
  await controller.openStoredSession(id, target);
  let resolve!: (value: unknown) => void;
  mocks.getCronJobRuns.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const listing = controller.cron.getCronJobRuns("j", target);
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  mocks.getSessionDetail.mockResolvedValueOnce({ id, source: "cron", scheduler_owned: false });
  mocks.request.mockClear();
  await expect(controller.sendMessage("new read-only response")).rejects.toThrow("읽기 전용");
  resolve({ runs: [{ id, source: "cron", started_at: 1, scheduler_owned: true }] }); await listing;
  mocks.getSessionDetail.mockRejectedValueOnce(new Error("unreachable"));
  await expect(controller.sendMessage("old list must not restore write access")).rejects.toThrow("읽기 전용");
  expect(mocks.request).not.toHaveBeenCalled();
});

it("only accepts the latest overlapping detail and preserves its read-only verdict", async () => {
  h22ResumeRequests();
  const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
  const id = "cron_j_20261019_120000", target = controller.getConnectionSummary();
  mocks.getSessionDetail.mockResolvedValue({ id, source: "cron", scheduler_owned: true });
  await controller.openStoredSession(id, target);
  let resolve!: (value: unknown) => void;
  mocks.getSessionDetail.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  mocks.request.mockClear();
  const older = controller.sendMessage("older"), rejected = expect(older).rejects.toThrow("더 최근");
  await vi.waitFor(() => expect(resolve).toBeTypeOf("function"));
  mocks.getSessionDetail.mockResolvedValueOnce({ id, source: "cron", scheduler_owned: false });
  await expect(controller.sendMessage("newer")).rejects.toThrow("읽기 전용");
  resolve({ id, source: "cron", scheduler_owned: true }); await rejected;
  expect(mocks.request).not.toHaveBeenCalled();
});


it("injects canonical context and clears connection subscriptions on close", async () => {
  mocks.wireMode = "canonical";
  try {
    const base = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method, params) => method === "session.create"
      ? { session_id: "canonical-live", messages: [], info: {}, revision: 2, execution_generation: 3, subscription_id: "sub" }
      : base(method, params));
    const controller = new AgentController(vi.fn()); await controller.initialize(); await controller.connect();
    await controller.createSession();
    expect(mocks.request).toHaveBeenCalledWith("session.create", expect.objectContaining({ source: "gui", request_id: expect.any(String) }));
    const fences = (controller as unknown as { canonicalFences: { get(profile: string | undefined, id: string): unknown } }).canonicalFences;
    expect(fences.get("charlotte", "canonical-live")).toMatchObject({ subscriptionId: "sub", revision: 2, executionGeneration: 3 });
    mocks.close();
    expect(fences.get("charlotte", "canonical-live")).toEqual({ revision: 2, executionGeneration: 3 });
    await controller.disconnect();
  } finally { mocks.wireMode = "legacy"; }
});

it("guards batched schedule approvals with atomic toggle revisions, main CAS selection, reconnect port preservation, and run cleanup", async () => {
  mocks.wireMode = "canonical";
  const broadcasted: unknown[] = [];
  try {
    const base = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method, params) => {
      if (method === "session.create" || method === "session.resume") {
        return { session_id: "sched-live", stored_session_id: "sched-live", messages: [], info: {}, revision: 2, execution_generation: 8, subscription_id: "sub" };
      }
      if (method === "approval.respond") return { status: "resolved" };
      return base(method, params);
    });
    let currentConnectTarget = { baseUrl: "http://127.0.0.1:32123", profileId: "charlotte", source: "active-profile" as const, localTargetId: "local-a" };
    mocks.connect.mockImplementation(async () => currentConnectTarget);

    const controller = new AgentController((event) => broadcasted.push(event));
    await controller.initialize();
    await controller.connect();
    await controller.createSession();
    const emitBatch = (promptId: string) => mocks.event({
      type: "approval.request",
      session_id: "sched-live",
      execution_generation: 8,
      payload: {
        prompt_id: promptId,
        execution_generation: 8,
        approval_kind: "schedule",
        command: "",
        jobs: [
          { index: 1, name: "아침 요약", summary: "매일 09:00" },
          { index: 2, name: "주간 정리", summary: "금요일 18:00" },
          { index: 3, name: "월간 점검", summary: "매월 1일" },
        ],
        choices: ["once", "session", "always", "deny"],
      },
    } as never);
    emitBatch("sched-cas");
    const getAction = () => controller.getPendingActions().find((item) => item.actionId === "sched-cas")!;
    expect(getAction().selectedJobs).toEqual([1, 2, 3]);
    expect(getAction().selectionVersion).toBe(0);

    // Invalid job index must throw without mutating selection.
    expect(() => controller.toggleApprovalJob(getAction(), 99, false)).toThrow("유효하지 않은 예약 작업");
    expect(getAction().selectedJobs).toEqual([1, 2, 3]);

    // Reproduce Codex A: Window A unchecks 3, delayed Window B tries stale [1,2,3] approval (rejected),
    // then Window B unchecks 2 via atomic toggle -> main merges to [1] without resurrecting 3.
    broadcasted.length = 0;
    const staleB = getAction();
    const afterA = controller.toggleApprovalJob(getAction(), 3, false);
    expect(afterA.selectedJobs).toEqual([1, 2]);
    expect(afterA.selectionVersion).toBeGreaterThan(0);
    expect(getAction().selectedJobs).toEqual([1, 2]);
    expect(broadcasted.length).toBeGreaterThan(0);

    mocks.request.mockClear();
    for (const choice of ["once", "session", "always"] as const) {
      await expect(controller.resolveApproval(choice, staleB, [1, 2, 3])).rejects.toThrow("변경됐어요");
    }
    expect(mocks.request.mock.calls.filter(([method]) => method === "approval.respond")).toHaveLength(0);

    const afterB = controller.toggleApprovalJob(staleB, 2, false);
    expect(afterB.selectedJobs).toEqual([1]);
    expect(afterB.selectionVersion).toBeGreaterThan(afterA.selectionVersion);
    expect(getAction().selectedJobs).toEqual([1]);

    // Zero selection keeps allow rejected while deny succeeds without include.
    const afterZero = controller.toggleApprovalJob(getAction(), 1, false);
    expect(afterZero.selectedJobs).toEqual([]);
    await expect(controller.resolveApproval("once", getAction(), [1])).rejects.toThrow("변경됐어요");
    expect(mocks.request.mock.calls.filter(([method]) => method === "approval.respond")).toHaveLength(0);

    const afterRestore1 = controller.toggleApprovalJob(getAction(), 1, true);
    expect(afterRestore1.selectedJobs).toEqual([1]);

    // Disconnect and reconnect to the SAME localTargetId on a different port -> selection preserved.
    await controller.disconnect();
    currentConnectTarget = { baseUrl: "http://127.0.0.1:45678", profileId: "charlotte", source: "active-profile", localTargetId: "local-a" };
    await controller.connect();
    emitBatch("sched-cas");
    const restoredSameTarget = getAction();
    expect(restoredSameTarget.selectedJobs).toEqual([1]);

    // Disconnect and switch to a DIFFERENT localTargetId -> selection cleared back to all jobs.
    await controller.disconnect();
    currentConnectTarget = { baseUrl: "http://127.0.0.1:49999", profileId: "other", source: "active-profile", localTargetId: "local-b" };
    await controller.connect();
    emitBatch("sched-cas");
    const switchedTarget = getAction();
    expect(switchedTarget.selectedJobs).toEqual([1, 2, 3]);

    controller.toggleApprovalJob(switchedTarget, 3, false);
    controller.toggleApprovalJob(switchedTarget, 2, false);
    await controller.resolveApproval("once", getAction(), [1]);
    expect(mocks.request).toHaveBeenCalledWith("approval.respond", expect.objectContaining({ prompt_id: "sched-cas", choice: "once", include: [1] }));

    emitBatch("sched-cas-deny");
    const denyAction = controller.getPendingActions().find((item) => item.actionId === "sched-cas-deny")!;
    controller.toggleApprovalJob(denyAction, 1, false);
    controller.toggleApprovalJob(denyAction, 2, false);
    controller.toggleApprovalJob(denyAction, 3, false);
    await controller.resolveApproval("deny", denyAction);
    expect(mocks.request).toHaveBeenCalledWith("approval.respond", expect.objectContaining({ prompt_id: "sched-cas-deny", choice: "deny" }));

    // Run termination clears any lingering scheduleSelections entry even without action.resolved.
    emitBatch("sched-run-end");
    const runEndAction = controller.getPendingActions().find((item) => item.actionId === "sched-run-end")!;
    controller.toggleApprovalJob(runEndAction, 3, false);
    const selectionsMap = (controller as unknown as { scheduleSelections: Map<string, unknown> }).scheduleSelections;
    expect(selectionsMap.size).toBeGreaterThan(0);
    mocks.event({ type: "message.complete", session_id: "sched-live", execution_generation: 8, payload: { text: "done" } } as never);
    expect(selectionsMap.size).toBe(0);

    // R4-01: Reject toggles while approval submission is sending or uncertain without advancing version.
    emitBatch("sched-inflight");
    const inflightAction = () => controller.getPendingActions().find((item) => item.actionId === "sched-inflight")!;
    const v1Inflight = controller.toggleApprovalJob(inflightAction(), 3, false);
    let resolveInflight!: (value: unknown) => void;
    let rejectInflight!: (reason: Error) => void;
    const prevImpl = mocks.request.getMockImplementation()!;
    mocks.request.mockImplementation(async (method, params) => {
      if (method === "approval.respond") {
        return new Promise((resolve, reject) => {
          resolveInflight = resolve;
          rejectInflight = reject;
        });
      }
      return prevImpl(method, params);
    });
    const sendPromise = controller.resolveApproval("once", inflightAction(), [1, 2]);
    expect(inflightAction().submission).toBe("sending");
    expect(() => controller.toggleApprovalJob(inflightAction(), 2, false)).toThrow("전송 중");
    expect(inflightAction().selectedJobs).toEqual([1, 2]);
    expect(inflightAction().selectionVersion).toBe(v1Inflight.selectionVersion);
    resolveInflight({ status: "resolved" });
    await sendPromise;

    emitBatch("sched-uncertain");
    const uncertainAction = () => controller.getPendingActions().find((item) => item.actionId === "sched-uncertain")!;
    const v1Uncertain = controller.toggleApprovalJob(uncertainAction(), 3, false);
    const uncertainPromise = controller.resolveApproval("once", uncertainAction(), [1, 2]);
    rejectInflight(new Error("socket dropped"));
    await expect(uncertainPromise).rejects.toThrow("socket dropped");
    expect(uncertainAction().submission).toBe("uncertain");
    expect(() => controller.toggleApprovalJob(uncertainAction(), 2, false)).toThrow("확인하지 못해");
    expect(uncertainAction().selectedJobs).toEqual([1, 2]);
    expect(uncertainAction().selectionVersion).toBe(v1Uncertain.selectionVersion);
    mocks.request.mockImplementation(prevImpl);

    await controller.disconnect();
  } finally { mocks.wireMode = "legacy"; }
});

it("handles global approval.cancelled and retains server-request selections across reconnect replays until dropped or cancelled", async () => {
  const prevConnect = mocks.connect.getMockImplementation();
  const prevRequest = mocks.request.getMockImplementation();
  try {
    mocks.wireMode = "legacy";
    mocks.respondToServerRequest.mockReset();
    let resumeOpenRequests: Array<Record<string, unknown>> = [];
    mocks.connect.mockResolvedValue({ baseUrl: "http://127.0.0.1:32123", profileId: "charlotte", source: "active-profile" as const, localTargetId: "local-srq" });
    mocks.request.mockImplementation(async (method) => {
      if (method === "session.create" || method === "session.resume") {
        return {
          session_id: "srq-live",
          stored_session_id: "srq-live",
          messages: [],
          running: resumeOpenRequests.length > 0,
          open_requests: resumeOpenRequests,
          info: {},
        };
      }
      if (method === "session.list") return { sessions: [] };
      if (method === "active.sessions") return { sessions: [] };
      if (method === "model.options") return { options: [] };
      return {};
    });

    const controller = new AgentController(() => undefined);
    await controller.initialize();
    await controller.connect();

    const batchJobs = [
      { index: 1, name: "아침 요약", summary: "매일 09:00" },
      { index: 2, name: "주간 정리", summary: "금요일 18:00" },
    ];
    const selectionsMap = (controller as unknown as { scheduleSelections: Map<string, unknown> }).scheduleSelections;

    // R5-01: global approval.cancelled (empty outer session_id) removes legacy approval and clears scheduleSelections.
    mocks.event({
      type: "approval.request",
      session_id: "srq-live",
      payload: { request_id: "leg-global-cancel", approval_kind: "schedule", command: "", jobs: batchJobs, choices: ["once", "deny"] },
    } as never);
    const legAction = controller.getPendingActions().find((item) => item.actionId === "leg-global-cancel")!;
    controller.toggleApprovalJob(legAction, 2, false);
    expect(selectionsMap.size).toBe(1);
    mocks.event({
      type: "approval.cancelled",
      session_id: "",
      payload: { session_id: "srq-live", stored_session_id: "srq-live", reason: "timeout", cancelled_count: 1, request_ids: ["leg-global-cancel"] },
    } as never);
    expect(controller.getPendingActions()).toEqual([]);
    expect(selectionsMap.size).toBe(0);

    // P3-1: server-request approval keeps held selection across reconnect when re-opened in open_requests,
    // and clears it when absent from open_requests or cancelled by request.cancel.
    const emitServerRequest = (wireId: string, requestId: string) => mocks.event({
      type: "approval.request",
      session_id: "srq-live",
      serverRequestId: wireId,
      payload: { request_id: requestId, approval_kind: "schedule", command: "", jobs: batchJobs, choices: ["once", "deny"] },
    } as never);

    emitServerRequest("wire-replay", "srq-replay");
    const srqAction = () => controller.getPendingActions().find((item) => item.actionId === "srq-replay")!;
    controller.toggleApprovalJob(srqAction(), 2, false);
    await controller.resolveApproval("once", srqAction(), [1]);
    expect(mocks.respondToServerRequest).toHaveBeenCalledWith("wire-replay", "srq-live", { choice: "once", all: false, include: [1] });
    expect(selectionsMap.size).toBe(1);

    // Reconnect with same request still present in open_requests -> unchecked job 2 stays unchecked.
    resumeOpenRequests = [{
      id: "wire-replay",
      method: "approval",
      params: { session_id: "srq-live", request_id: "srq-replay", approval_kind: "schedule", command: "", jobs: batchJobs, choices: ["once", "deny"] },
    }];
    await controller.disconnect();
    await controller.connect();
    expect(srqAction().selectedJobs).toEqual([1]);

    // Answer again, then reconnect with empty open_requests -> held selection is cleared.
    await controller.resolveApproval("once", srqAction(), [1]);
    resumeOpenRequests = [];
    await controller.disconnect();
    await controller.connect();
    expect(controller.getPendingActions()).toEqual([]);
    expect(selectionsMap.size).toBe(0);

    // request.cancel clears held server-request selection immediately.
    emitServerRequest("wire-cancel", "srq-cancel");
    const cancelAction = () => controller.getPendingActions().find((item) => item.actionId === "srq-cancel")!;
    controller.toggleApprovalJob(cancelAction(), 2, false);
    await controller.resolveApproval("once", cancelAction(), [1]);
    expect(selectionsMap.size).toBe(1);
    mocks.event({ type: "request.cancel", session_id: "srq-live", payload: { id: "wire-cancel", method: "approval", reason: "answered" } } as never);
    expect(selectionsMap.size).toBe(0);

    await controller.disconnect();
  } finally {
    mocks.wireMode = "legacy";
    if (prevConnect) mocks.connect.mockImplementation(prevConnect);
    if (prevRequest) mocks.request.mockImplementation(prevRequest);
  }
});
