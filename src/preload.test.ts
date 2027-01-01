import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ActivityWindowState, AgentClientApi } from "./shared/ipc";

const electronMock = vi.hoisted(() => {
  const exposed: { api?: AgentClientApi } = {};
  return {
    exposed,
    contextBridge: {
      exposeInMainWorld: vi.fn((_key: string, api: AgentClientApi) => {
        exposed.api = api;
      }),
    },
    ipcRenderer: {
      invoke: vi.fn(),
      on: vi.fn(),
      removeListener: vi.fn(),
    },
  };
});

vi.mock("electron", () => ({
  contextBridge: electronMock.contextBridge,
  ipcRenderer: electronMock.ipcRenderer,
}));

await import("./preload");

beforeEach(() => {
  electronMock.ipcRenderer.invoke.mockReset();
  electronMock.ipcRenderer.on.mockReset();
  electronMock.ipcRenderer.removeListener.mockReset();
});

describe("activity window preload IPC", () => {
  it("queries the main-process state", async () => {
    electronMock.ipcRenderer.invoke.mockResolvedValue("hidden");

    await expect(electronMock.exposed.api?.getActivityWindowState()).resolves.toBe("hidden");
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("window:activity-state");
  });

  it("requests a main-process toggle", async () => {
    await electronMock.exposed.api?.toggleActivityWindow();

    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("window:activity-toggle");
  });

  it("forwards state changes and removes the exact listener", () => {
    const listener = vi.fn();
    const unsubscribe = electronMock.exposed.api?.onActivityWindowStateChanged(listener);
    const handler = electronMock.ipcRenderer.on.mock.calls[0]?.[1] as (
      event: unknown,
      state: ActivityWindowState,
    ) => void;

    handler({}, "closed");
    unsubscribe?.();

    expect(listener).toHaveBeenCalledWith("closed");
    expect(electronMock.ipcRenderer.on).toHaveBeenCalledWith("window:activity-state-changed", handler);
    expect(electronMock.ipcRenderer.removeListener).toHaveBeenCalledWith(
      "window:activity-state-changed",
      handler,
    );
  });
});

describe("management window preload IPC", () => {
  it("requests the main process to show the management window", async () => {
    await electronMock.exposed.api?.showManagementWindow();

    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("window:management-show");
  });
});

describe("tailnet discovery preload IPC", () => {
  it("forwards discovery requests to connection:discover-tailnet", async () => {
    await electronMock.exposed.api?.discoverTailnetServers({ extraPorts: [8443] });

    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("connection:discover-tailnet", { extraPorts: [8443] });
  });
});

describe("toolset preload IPC", () => {
  it("forwards a scoped toolset toggle", async () => {
    const target = { baseUrl: "https://nas.example", profileId: "charlotte" };
    await electronMock.exposed.api?.setToolsetEnabled("web/tools", false, target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith(
      "toolsets:set-enabled", "web/tools", false, target,
    );
  });

  it("forwards toolset config, models, provider/model select, post-setup, and action status", async () => {
    const target = { baseUrl: "https://nas.example", profileId: "charlotte" };
    await electronMock.exposed.api?.getToolsetConfig("web/tools", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("toolsets:config", "web/tools", target);
    await electronMock.exposed.api?.getToolsetModels("image_gen", "fal", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("toolsets:models", "image_gen", "fal", target);
    await electronMock.exposed.api?.selectToolsetProvider("web", "ddg", "search", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("toolsets:select-provider", "web", "ddg", "search", target);
    await electronMock.exposed.api?.selectToolsetModel("image_gen", "fal/a", undefined, target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("toolsets:select-model", "image_gen", "fal/a", undefined, target);
    await electronMock.exposed.api?.runToolsetPostSetup("browser", "camofox", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("toolsets:post-setup", "browser", "camofox", target);
    await electronMock.exposed.api?.getToolsetActionStatus(target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("toolsets:action-status", target);
  });
});

describe("MCP server preload IPC", () => {
  it("forwards a scoped MCP server list and toggle", async () => {
    const target = { baseUrl: "https://nas.example", profileId: "charlotte" };
    await electronMock.exposed.api?.getMcpServers(target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("mcp-servers:list", target);
    await electronMock.exposed.api?.setMcpServerEnabled("srv/one", true, target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith(
      "mcp-servers:set-enabled", "srv/one", true, target,
    );
    await electronMock.exposed.api?.testMcpServer("srv/one", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("mcp-servers:test", "srv/one", target);
    const input = { name: "srv/two", transport: "stdio" as const, command: "npx", args: ["-y", "srv"] };
    await electronMock.exposed.api?.addMcpServer(input, target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("mcp-servers:add", input, target);
    await electronMock.exposed.api?.removeMcpServer("srv/two", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("mcp-servers:remove", "srv/two", target);
    await electronMock.exposed.api?.startMcpOauth("srv/one", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("mcp-servers:oauth-start", "srv/one", target);
    await electronMock.exposed.api?.getMcpOauthFlow("flow-1", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("mcp-servers:oauth-status", "flow-1", target);
    await electronMock.exposed.api?.cancelMcpOauthFlow("flow-1", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("mcp-servers:oauth-cancel", "flow-1", target);
    await electronMock.exposed.api?.listMcpCatalog(target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("mcp-catalog:list", target);
    const install = { name: "srv/one", env: { KEY: "v" } };
    await electronMock.exposed.api?.installMcpCatalogEntry(install, target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("mcp-catalog:install", install, target);
    await electronMock.exposed.api?.getMcpActionStatus("mcp-install-x-1", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("mcp-catalog:install-status", "mcp-install-x-1", target);
  });

  it("subscribes to the management-window hidden notification and unsubscribes cleanly", () => {
    const handler = vi.fn();
    const off = electronMock.exposed.api?.onManagementWindowHidden(handler);
    expect(electronMock.ipcRenderer.on).toHaveBeenCalledWith("management-window:hidden", expect.any(Function));
    const listener = electronMock.ipcRenderer.on.mock.calls[0][1] as () => void;
    listener();
    expect(handler).toHaveBeenCalledTimes(1);
    off?.();
    expect(electronMock.ipcRenderer.removeListener).toHaveBeenCalledWith("management-window:hidden", listener);
  });
});

describe("profile skill preload IPC", () => {
  it("forwards a scoped skill list and toggle", async () => {
    const target = { baseUrl: "https://nas.example", profileId: "charlotte" };
    await electronMock.exposed.api?.getProfileSkills(target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("profile-skills:list", target);
    await electronMock.exposed.api?.setProfileSkillEnabled("web/search", true, target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith(
      "profile-skills:set-enabled", "web/search", true, target,
    );
    await electronMock.exposed.api?.getSkillContent("web/search", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("profile-skills:content", "web/search", target);
    await electronMock.exposed.api?.createProfileSkill("s", "body", "cat", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("profile-skills:create", "s", "body", "cat", target);
    await electronMock.exposed.api?.updateProfileSkillContent("s", "body2", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("profile-skills:update-content", "s", "body2", target);
    await electronMock.exposed.api?.deleteProfileSkill("s", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("profile-skills:delete", "s", target);
  });

  it("forwards profile creation with clone and description options", async () => {
    const target = { baseUrl: "https://nas.example", profileId: "charlotte" };
    await electronMock.exposed.api?.createProfile("new", { cloneFrom: "src", description: "d" }, target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith(
      "profiles:create", "new", { cloneFrom: "src", description: "d" }, target,
    );
    await electronMock.exposed.api?.renameProfile("old", "new-name", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("profiles:rename", "old", "new-name", target);
    await electronMock.exposed.api?.deleteProfile("old", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("profiles:delete", "old", target);
  });
});

describe("skills hub preload IPC", () => {
  it("forwards scoped sources, search, preview and scan reads", async () => {
    const target = { baseUrl: "https://nas.example", profileId: "charlotte" };
    await electronMock.exposed.api?.listSkillHubSources(target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("skills-hub:sources", target);
    await electronMock.exposed.api?.searchSkillHub("pdf", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("skills-hub:search", "pdf", target);
    await electronMock.exposed.api?.previewSkillHub("official:pdf", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("skills-hub:preview", "official:pdf", target);
    await electronMock.exposed.api?.scanSkillHub("official:pdf", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("skills-hub:scan", "official:pdf", target);
    await electronMock.exposed.api?.installSkillHub("official:pdf", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("skills-hub:install", "official:pdf", target);
    await electronMock.exposed.api?.uninstallSkillHub("pdf", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("skills-hub:uninstall", "pdf", target);
    await electronMock.exposed.api?.updateSkillsHub(target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("skills-hub:update", target);
    await electronMock.exposed.api?.getSkillHubActionStatus("skills-install-pdf-1", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("skills-hub:action-status", "skills-install-pdf-1", target);
  });
});

describe("profile skills path preload IPC", () => {
  it("omits undefined path arguments and forwards explicit skill paths last", async () => {
    const target = { baseUrl: "https://hermes.example", profileId: "charlotte" };
    electronMock.ipcRenderer.invoke.mockClear();
    await electronMock.exposed.api?.setProfileSkillEnabled("dup-skill", false, target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenLastCalledWith("profile-skills:set-enabled", "dup-skill", false, target);
    await electronMock.exposed.api?.setProfileSkillEnabled("dup-skill", false, target, "/skills/alpha/dup-skill");
    expect(electronMock.ipcRenderer.invoke).toHaveBeenLastCalledWith("profile-skills:set-enabled", "dup-skill", false, target, "/skills/alpha/dup-skill");
    await electronMock.exposed.api?.getSkillContent("dup-skill", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenLastCalledWith("profile-skills:content", "dup-skill", target);
    await electronMock.exposed.api?.getSkillContent("dup-skill", target, "/skills/alpha/dup-skill");
    expect(electronMock.ipcRenderer.invoke).toHaveBeenLastCalledWith("profile-skills:content", "dup-skill", target, "/skills/alpha/dup-skill");
    await electronMock.exposed.api?.updateProfileSkillContent("dup-skill", "body", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenLastCalledWith("profile-skills:update-content", "dup-skill", "body", target);
    await electronMock.exposed.api?.updateProfileSkillContent("dup-skill", "body", target, "/skills/alpha/dup-skill");
    expect(electronMock.ipcRenderer.invoke).toHaveBeenLastCalledWith("profile-skills:update-content", "dup-skill", "body", target, "/skills/alpha/dup-skill");
  });
});

describe("credential and oauth preload IPC", () => {
  it("forwards env list/set/delete/reveal, validation, toolset env, and oauth channels", async () => {
    const target = { baseUrl: "https://nas.example", profileId: "charlotte" };
    await electronMock.exposed.api?.setToolsetEnv("web", { K: "v" }, target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("toolsets:env", "web", { K: "v" }, target);
    await electronMock.exposed.api?.getEnvVars(target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("env:list", target);
    await electronMock.exposed.api?.setEnvVar("K", "v", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("env:set", "K", "v", target);
    await electronMock.exposed.api?.deleteEnvVar("K", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("env:delete", "K", target);
    await electronMock.exposed.api?.revealEnvVar("K", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("env:reveal", "K", target);
    await electronMock.exposed.api?.validateProviderCredential("K", "v", "ak", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("providers:validate", "K", "v", "ak", target);
    await electronMock.exposed.api?.listOAuthProviders(target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("oauth-providers:list", target);
    await electronMock.exposed.api?.startOAuthLogin("nous", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("oauth-providers:start", "nous", target);
    await electronMock.exposed.api?.submitOAuthCode("anthropic", "s1", "code", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("oauth-providers:submit", "anthropic", "s1", "code", target);
    await electronMock.exposed.api?.pollOAuthSession("nous", "s1", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("oauth-providers:poll", "nous", "s1", target);
    await electronMock.exposed.api?.cancelOAuthSession("s1", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("oauth-providers:cancel", "s1", target);
    await electronMock.exposed.api?.disconnectOAuthProvider("nous", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("oauth-providers:disconnect", "nous", target);
  });
});

describe("cron job preload IPC", () => {
  it("forwards scoped job list, run-history, and mutation calls", async () => {
    const target = { baseUrl: "https://nas.example", profileId: "charlotte" };
    await electronMock.exposed.api?.getCronJobs(target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("cron-jobs:list", target);
    await electronMock.exposed.api?.getCronJobRuns("job-1", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("cron-jobs:runs", "job-1", target);
    const input = { prompt: "p", schedule: "every 1h", deliver: "local" };
    await electronMock.exposed.api?.createCronJob(input, target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("cron-jobs:create", input, target);
    await electronMock.exposed.api?.updateCronJob("job-1", { prompt: "p2" }, target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("cron-jobs:update", "job-1", { prompt: "p2" }, target);
    await electronMock.exposed.api?.setCronJobPaused("job-1", true, target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("cron-jobs:set-paused", "job-1", true, target);
    await electronMock.exposed.api?.triggerCronJob("job-1", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("cron-jobs:trigger", "job-1", target);
    await electronMock.exposed.api?.deleteCronJob("job-1", target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("cron-jobs:delete", "job-1", target);
    await electronMock.exposed.api?.getCronDeliveryTargets(target);
    expect(electronMock.ipcRenderer.invoke).toHaveBeenCalledWith("cron-jobs:delivery-targets", target);
  });
});


describe("surface snapshot and scoped action IPC", () => {
  it("gets the synchronous main snapshot and passes the displayed action reference unchanged", async () => {
    const action = { generation: 4, sessionId: "stored", runId: "run", actionId: "same", kind: "approval" as const };
    await electronMock.exposed.api!.getSurfaceSnapshot();
    await electronMock.exposed.api!.resolveApproval("deny", action);
    await electronMock.exposed.api!.toggleApprovalJob(action, 2, false);
    await electronMock.exposed.api!.resolveClarify({ ...action, kind: "clarify" }, { q: "answer" });
    expect(electronMock.ipcRenderer.invoke.mock.calls).toEqual([
      ["surface:snapshot"], ["run:approval", { choice: "deny", action }],
      ["run:approval-selection", { action, jobIndex: 2, selected: false }],
      ["run:clarify", { action: { ...action, kind: "clarify" }, answers: { q: "answer" } }],
    ]);
  });

  it("forwards revision/generation envelopes and removes the exact listener", () => {
    const listener = vi.fn(), unsubscribe = electronMock.exposed.api!.onHarnessEvent(listener);
    const handler = electronMock.ipcRenderer.on.mock.calls[0][1];
    const envelope = { revision: 201, generation: 3, connection: { state: "connected" }, activeRuns: [], pendingActions: [], event: { type: "settings.changed" } };
    handler({}, envelope); unsubscribe();
    expect(listener).toHaveBeenCalledWith(envelope);
    expect(electronMock.ipcRenderer.removeListener).toHaveBeenCalledWith("harness:event", handler);
  });
});
