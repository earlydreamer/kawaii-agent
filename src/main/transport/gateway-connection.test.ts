import { beforeEach, expect, it, vi } from "vitest";
import type { LocalGateway } from "./gateway-process";
import type { LocalGatewayTarget } from "../profile-resolver";
const mocks = vi.hoisted(() => ({ start: vi.fn(), stop: vi.fn(), socketUrl: vi.fn(),
  close: vi.fn(), connect: vi.fn(), event: vi.fn(), request: vi.fn(), cancel: vi.fn(), login: vi.fn(), requestJson: vi.fn(),
  mode: "legacy" as "legacy" | "canonical", advertise: vi.fn(), respond: vi.fn(), forget: vi.fn(),
  owners: [] as Array<{ current?: LocalGateway; exit: () => void }>,
  rpcCloses: [] as Array<() => void>, auths: [] as Array<[string, string | undefined, string | undefined]>,
}));
vi.mock("./gateway-process", () => ({ GatewayProcess: class {
  current?: LocalGateway;
  exit: () => void;
  constructor(options: { onExit: () => void }) { this.exit = options.onExit; mocks.owners.push(this); }
  start = async (...args: unknown[]) => { this.current = await mocks.start(...args); return this.current; };
  stop = async () => { await mocks.stop(); this.current = undefined; };
} }));
vi.mock("./gateway-auth", () => ({
  gatewaySocketUrl: (base: string) => `${base}/api/ws?token=fixture`,
  GatewayAuthError: class extends Error { constructor(public status: number) { super("auth"); } },
  GatewayLoginError: class extends Error {},
  GatewayAuth: class {
    constructor(readonly baseUrl: string, profileId?: string, token?: string) { mocks.auths.push([baseUrl, profileId, token]); }
    socketUrl=mocks.socketUrl; cancelLogin=mocks.cancel; login=mocks.login; requestJson=mocks.requestJson;
  },
}));
vi.mock("./gateway-rpc", () => ({ GatewayRpc: class {
  constructor(private options: { onClose: () => void }) { mocks.rpcCloses.push(options.onClose); }
  close = () => { mocks.close(); this.options.onClose(); };
  get wireMode() { return mocks.mode; }
  connect=mocks.connect; onEvent=mocks.event; request=mocks.request;
  advertiseServerRequests=mocks.advertise; respondToServerRequest=mocks.respond; forgetServerRequest=mocks.forget;
} }));
import { GatewayConnection } from "./gateway-connection";
import { GatewayAuthError, GatewayLoginError } from "./gateway-auth";

const localProfile = { mode: "local-attach" as const, routing: "pinned" as const, profileId: "charlotte", baseUrl: "http://old-api:8642" };
const localTarget: LocalGatewayTarget = { runtimeRoot: "fixture", sourceRoot: "fixture/source", profileHome: "fixture/profiles/charlotte",
  profileId: "charlotte", source: "pinned", targetId: "target-1" };
const localReady: LocalGateway = { baseUrl: "http://127.0.0.1:31234", profileId: "charlotte", source: "pinned", token: "fixture-1", localTargetId: "target-1" };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.connect.mockReset(); mocks.socketUrl.mockReset(); mocks.request.mockReset();
  mocks.mode = "legacy";
  mocks.stop.mockResolvedValue(undefined);
  mocks.connect.mockResolvedValue(undefined);
  mocks.start.mockResolvedValue(localReady);
  mocks.owners.length = 0; mocks.rpcCloses.length = 0; mocks.auths.length = 0;
});

it("forwards a dedicated RPC deadline without changing other request defaults", async () => {
  mocks.socketUrl.mockResolvedValue("ws://example/ws");
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  await connection.connect({ mode: "remote", routing: "pinned", baseUrl: "http://example" });
  await connection.request("session.compress", { session_id: "live" }, 660_000);
  expect(mocks.request).toHaveBeenLastCalledWith("session.compress", { session_id: "live" }, 660_000);
  await connection.request("session.history", { session_id: "live" });
  expect(mocks.request).toHaveBeenLastCalledWith("session.history", { session_id: "live" }, undefined);
});

it("opens login only for an explicit connect action and obtains a fresh socket ticket", async () => {
  const profile = { mode: "remote" as const, routing: "pinned" as const, baseUrl: "https://nas.example" };
  mocks.socketUrl.mockRejectedValueOnce(new GatewayAuthError(401));
  const automatic = new GatewayConnection(vi.fn(), vi.fn());
  await expect(automatic.connect(profile)).rejects.toThrow("auth");
  expect(mocks.login).not.toHaveBeenCalled();
  mocks.socketUrl.mockRejectedValueOnce(new GatewayAuthError(401))
    .mockResolvedValueOnce("wss://nas.example/api/ws?ticket=fresh");
  mocks.login.mockResolvedValue(undefined);
  const manual = new GatewayConnection(vi.fn(), vi.fn());
  await manual.connect(profile, true);
  expect(mocks.login).toHaveBeenCalledOnce();
  expect(mocks.connect).toHaveBeenCalledWith("wss://nas.example/api/ws?ticket=fresh");
  await manual.disconnect();
});

it("advertises on every socket and confirms a server answer using the authoritative open request inventory", async () => {
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  await connection.connect(localProfile, false, localTarget);
  expect(mocks.advertise).toHaveBeenCalledOnce();
  mocks.request.mockResolvedValueOnce({ open_requests: [] });
  await connection.respondToServerRequest("srq-a", "live-a", { choice: "deny", all: false });
  expect(mocks.respond).toHaveBeenCalledWith("srq-a", "live-a", { choice: "deny", all: false });
  expect(mocks.request).toHaveBeenLastCalledWith("session.events.since", { session_id: "live-a", last_seen: 0 });
  expect(mocks.forget).toHaveBeenCalledWith("srq-a");
  connection.closeSocket();
  await connection.connect(localProfile, false, localTarget);
  expect(mocks.advertise).toHaveBeenCalledTimes(2);
  await connection.disconnect();
});

it.each([{}, { open_requests: [{ id: "srq-a" }] }])("does not claim local socket writes were accepted without settlement: %j", async (snapshot) => {
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  await connection.connect(localProfile, false, localTarget);
  mocks.request.mockResolvedValueOnce(snapshot);
  await expect(connection.respondToServerRequest("srq-a", "live-a", { choice: "deny" })).rejects.toThrow("접수");
  expect(mocks.respond).toHaveBeenCalledOnce();
  expect(mocks.forget).not.toHaveBeenCalled();
  await connection.disconnect();
});

it("cancels an in-flight local startup and never opens its superseded socket", async () => {
  let ready!: (value: unknown) => void;
  mocks.start.mockReturnValue(new Promise((resolve) => { ready=resolve; }));
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  const pending=connection.connect(localProfile, false, localTarget);
  const rejected=expect(pending).rejects.toThrow("취소");
  await connection.disconnect();
  ready({ baseUrl: "http://localhost:31234", profileId: "charlotte", source: "active-profile", token: "fixture" });
  await rejected;
  expect(mocks.connect).not.toHaveBeenCalled();
  expect(mocks.stop).toHaveBeenCalledTimes(1);
});

it("keeps a living local child through socket loss and failed retries, ignoring stale socket events", async () => {
  const closed = vi.fn(), event = vi.fn(), connection = new GatewayConnection(event, closed);
  await connection.connect(localProfile, false, localTarget);
  const oldClose = mocks.rpcCloses[0], oldEvent = mocks.event.mock.calls[0][0];
  oldClose();
  expect(closed).toHaveBeenCalledOnce();
  mocks.connect.mockRejectedValueOnce(new Error("offline"));
  await expect(connection.connect(localProfile, false, localTarget)).rejects.toThrow("offline");
  await connection.connect(localProfile, false, localTarget);
  oldClose(); oldEvent({ type: "message.delta" });
  expect(closed).toHaveBeenCalledOnce();
  expect(event).not.toHaveBeenCalled();
  expect(mocks.start).toHaveBeenCalledOnce();
  expect(mocks.stop).not.toHaveBeenCalled();
  expect(mocks.auths).toEqual([localReady, localReady, localReady].map((ready) => [ready.baseUrl, ready.profileId, ready.token]));
  await connection.disconnect();
  expect(mocks.stop).toHaveBeenCalledOnce();
});

it("restarts only a dead child and binds authentication to its new endpoint and token", async () => {
  const closed = vi.fn(), connection = new GatewayConnection(vi.fn(), closed);
  await connection.connect(localProfile, false, localTarget);
  const oldOwner = mocks.owners[0];
  oldOwner.current = undefined; oldOwner.exit();
  const next = { ...localReady, baseUrl: "http://127.0.0.1:45678", token: "fixture-2" };
  mocks.start.mockResolvedValueOnce(next);
  expect(await connection.connect(localProfile, false, localTarget)).toMatchObject({ baseUrl: next.baseUrl, localTargetId: localTarget.targetId });
  expect(mocks.start).toHaveBeenCalledTimes(2);
  expect(mocks.auths.at(-1)).toEqual([next.baseUrl, next.profileId, next.token]);
  oldOwner.exit();
  expect(closed).toHaveBeenCalledOnce();
  await connection.disconnect();
});

it("stops the previous owned child when the local installation changes with the same profile name", async () => {
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  await connection.connect(localProfile, false, localTarget);
  connection.closeSocket();
  mocks.start.mockResolvedValueOnce({ ...localReady, localTargetId: "target-2" });
  await connection.connect(localProfile, false, { ...localTarget, targetId: "target-2", runtimeRoot: "other-home" });
  expect(mocks.stop).toHaveBeenCalledOnce();
  expect(mocks.start).toHaveBeenCalledTimes(2);
  await connection.disconnect();
});

it("retains ownership when stopping fails so a later quit can retry it", async () => {
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  await connection.connect(localProfile, false, localTarget);
  mocks.stop.mockRejectedValueOnce(new Error("still alive"));
  await expect(connection.disconnect()).rejects.toThrow("still alive");
  await connection.disconnect();
  expect(mocks.stop).toHaveBeenCalledTimes(2);
  expect(mocks.start).toHaveBeenCalledOnce();
});

it("remote reconnect requests a fresh ticket without any local child", async () => {
  const profile = { mode: "remote" as const, routing: "pinned" as const, baseUrl: "https://nas.example" };
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  mocks.socketUrl.mockResolvedValueOnce("wss://nas.example/api/ws?ticket=one").mockResolvedValueOnce("wss://nas.example/api/ws?ticket=two");
  await connection.connect(profile);
  mocks.rpcCloses[0]();
  await connection.connect(profile);
  expect(mocks.connect).toHaveBeenLastCalledWith("wss://nas.example/api/ws?ticket=two");
  await connection.disconnect();
  expect(mocks.start).not.toHaveBeenCalled(); expect(mocks.stop).not.toHaveBeenCalled();
});

it("remote disconnect closes only the socket, never starts or stops a NAS process", async () => {
  mocks.socketUrl.mockResolvedValue("wss://nas.example/api/ws?ticket=fixture");
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  expect(await connection.connect({ mode: "remote", routing: "pinned", baseUrl: "https://nas.example" })).toEqual({
    baseUrl: "https://nas.example", profileId: undefined, source: "remote",
  });
  await connection.readImage("/server/a b.png");
  await connection.listProfiles();
  await connection.createProfile("new-prof", { cloneFrom: "charlotte/a", description: "desc" });
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/profiles", "POST", true, { name: "new-prof", clone_from: "charlotte/a", description: "desc" },
  );
  await connection.createProfile("plain", {});
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/profiles", "POST", true, { name: "plain" });
  await connection.renameProfile("a/b & c", "new name");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/profiles/a%2Fb%20%26%20c", "PATCH", true, { new_name: "new name" },
  );
  await connection.deleteProfile("a/b & c");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/profiles/a%2Fb%20%26%20c", "DELETE", true);
  await connection.listToolsets("a/b & c");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/tools/toolsets?profile=a%2Fb%20%26%20c", "GET", true);
  await connection.setToolsetEnabled("web/tools", true, "profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/tools/toolsets/web%2Ftools?profile=profile%2Fa%20%26%20b", "PUT", true, { enabled: true },
  );
  await connection.listToolsets();
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/tools/toolsets", "GET", true);
  await connection.getToolsetConfig("web/tools", "a/b & c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/tools/toolsets/web%2Ftools/config?profile=a%2Fb%20%26%20c", "GET", true,
  );
  await connection.getToolsetModels("image_gen", "fal/a", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/tools/toolsets/image_gen/models?provider=fal%2Fa&profile=profile%2Fc", "GET", true,
  );
  await connection.getToolsetModels("image_gen", undefined, undefined);
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/tools/toolsets/image_gen/models", "GET", true);
  await connection.selectToolsetProvider("web", "duck/a & b", "search", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/tools/toolsets/web/provider", "PUT", true,
    { provider: "duck/a & b", capability: "search", profile: "profile/c" },
  );
  await connection.selectToolsetProvider("tts", "piper", undefined, undefined);
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/tools/toolsets/tts/provider", "PUT", true, { provider: "piper" },
  );
  await connection.selectToolsetModel("image_gen", "model/a & b", "fal", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/tools/toolsets/image_gen/model", "PUT", true,
    { model: "model/a & b", provider: "fal", profile: "profile/c" },
  );
  await connection.runToolsetPostSetup("browser", "camofox/install", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/tools/toolsets/browser/post-setup", "POST", true, { key: "camofox/install", profile: "profile/c" },
  );
  await connection.listProfileSkills("a/b & c");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/skills?profile=a%2Fb%20%26%20c", "GET", true);
  await connection.setProfileSkillEnabled("web/search", false, "profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/skills/toggle?profile=profile%2Fa%20%26%20b", "PUT", true, { name: "web/search", enabled: false },
  );
  await connection.setProfileSkillEnabled("web/search", true, "profile/a & b", "/skills/alpha/web-search");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/skills/toggle?profile=profile%2Fa%20%26%20b", "PUT", true, { name: "web/search", enabled: true, path: "/skills/alpha/web-search" },
  );
  await connection.listProfileSkills();
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/skills", "GET", true);
  await connection.getSkillContent("web/search", "profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/skills/content?name=web%2Fsearch&profile=profile%2Fa%20%26%20b", "GET", true,
  );
  await connection.getSkillContent("web/search", "profile/a & b", "/skills/alpha/web-search");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/skills/content?name=web%2Fsearch&profile=profile%2Fa%20%26%20b&path=%2Fskills%2Falpha%2Fweb-search", "GET", true,
  );
  await connection.getSkillContent("plain");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/skills/content?name=plain", "GET", true);
  await connection.createSkill("new/skill", "---\nname: x\n---\nbody", "cat/one", "profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/skills", "POST", true,
    { name: "new/skill", content: "---\nname: x\n---\nbody", category: "cat/one", profile: "profile/a & b" },
  );
  await connection.createSkill("no-cat", "body", undefined, undefined);
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/skills", "POST", true, { name: "no-cat", content: "body" });
  await connection.updateSkillContent("skill/one", "new body", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/skills/content", "PUT", true, { name: "skill/one", content: "new body", profile: "profile/c" },
  );
  await connection.updateSkillContent("skill/one", "new body", "profile/c", "/skills/alpha/skill-one");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/skills/content", "PUT", true, { name: "skill/one", content: "new body", profile: "profile/c", path: "/skills/alpha/skill-one" },
  );
  await connection.deleteSkillNode("skill/one", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/learning/node", "DELETE", true, { id: "skill/one", profile: "profile/c" },
  );
  await connection.listSkillHubSources("a/b & c");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/skills/hub/sources?profile=a%2Fb%20%26%20c", "GET", true);
  await connection.searchSkillHub("pdf tools", "profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/skills/hub/search?q=pdf%20tools&profile=profile%2Fa%20%26%20b", "GET", true, undefined, 60_000,
  );
  await connection.previewSkillHub("hub/a & b", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/skills/hub/preview?identifier=hub%2Fa%20%26%20b&profile=profile%2Fc", "GET", true, undefined, 60_000,
  );
  await connection.scanSkillHub("hub/x", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/skills/hub/scan?identifier=hub%2Fx&profile=profile%2Fc", "GET", true, undefined, 60_000,
  );
  await connection.installSkillHub("hub/a & b", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/skills/hub/install?profile=profile%2Fc", "POST", true, { identifier: "hub/a & b" },
  );
  await connection.uninstallSkillHub("pdf", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/skills/hub/uninstall?profile=profile%2Fc", "POST", true, { name: "pdf" },
  );
  await connection.updateSkillsHub("profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/skills/hub/update?profile=profile%2Fc", "POST", true, {},
  );
  await connection.listMcpServers("a/b & c");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/mcp/servers?profile=a%2Fb%20%26%20c", "GET", true);
  await connection.setMcpServerEnabled("srv/one", false, "profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/mcp/servers/srv%2Fone/enabled?profile=profile%2Fa%20%26%20b", "PUT", true, { enabled: false },
  );
  await connection.listMcpServers();
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/mcp/servers", "GET", true);
  await connection.testMcpServer("srv/one", "profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/mcp/servers/srv%2Fone/test?profile=profile%2Fa%20%26%20b", "POST", true, undefined, 60_000,
  );
  await connection.addMcpServer({ name: "srv/two", command: "npx", args: ["-y", "srv"] }, "profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/mcp/servers?profile=profile%2Fa%20%26%20b", "POST", true,
    { name: "srv/two", command: "npx", args: ["-y", "srv"] },
  );
  await connection.removeMcpServer("srv/two", "profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/mcp/servers/srv%2Ftwo?profile=profile%2Fa%20%26%20b", "DELETE", true,
  );
  await connection.startMcpOauth("srv/one", "profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/mcp/servers/srv%2Fone/auth?profile=profile%2Fa%20%26%20b", "POST", true, undefined, 60_000,
  );
  await connection.getMcpOauthFlow("flow/1 & 2");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/mcp/oauth/flows/flow%2F1%20%26%202", "GET", true);
  await connection.cancelMcpOauthFlow("flow/1 & 2");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/mcp/oauth/flows/flow%2F1%20%26%202", "DELETE", true);
  await connection.listMcpCatalog("profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/mcp/catalog?profile=profile%2Fa%20%26%20b", "GET", true);
  await connection.installMcpCatalogEntry({ name: "srv/one", env: { KEY: "v" }, enable: true }, "profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/mcp/catalog/install?profile=profile%2Fa%20%26%20b", "POST", true,
    { name: "srv/one", env: { KEY: "v" }, enable: true }, 60_000,
  );
  await connection.getActionStatus("mcp-install-x-1");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/actions/mcp-install-x-1/status?lines=50", "GET", true);
  await connection.listCronJobs("profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/cron/jobs?profile=profile%2Fa%20%26%20b", "GET", true);
  await connection.getApiSchema();
  expect(mocks.requestJson).toHaveBeenCalledWith("/openapi.json", "GET", true);
  await connection.getCronJobRuns("job/1 & 2", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/cron/jobs/job%2F1%20%26%202/runs?profile=profile%2Fc&limit=50", "GET", true,
  );
  await connection.createCronJob({ prompt: "p", schedule: "every 1h", no_agent: false }, "profile/a & b");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/cron/jobs?profile=profile%2Fa%20%26%20b", "POST", true,
    { prompt: "p", schedule: "every 1h", no_agent: false },
  );
  await connection.updateCronJob("job/1 & 2", { prompt: "p2" }, "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/cron/jobs/job%2F1%20%26%202?profile=profile%2Fc", "PUT", true, { updates: { prompt: "p2" } },
  );
  await connection.pauseCronJob("job/1", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/cron/jobs/job%2F1/pause?profile=profile%2Fc", "POST", true, {});
  await connection.resumeCronJob("job/1", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/cron/jobs/job%2F1/resume?profile=profile%2Fc", "POST", true, {});
  await connection.triggerCronJob("job/1 & 2", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith(
    "/api/cron/jobs/job%2F1%20%26%202/trigger?profile=profile%2Fc", "POST", true, {},
    24 * 60 * 60 * 1000,
  );
  await connection.deleteCronJob("job/1 & 2", "profile/c");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/cron/jobs/job%2F1%20%26%202?profile=profile%2Fc", "DELETE", true);
  await connection.getCronDeliveryTargets();
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/cron/delivery-targets", "GET", true);
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/profiles", "GET", true);
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/fs/read-data-url?path=%2Fserver%2Fa%20b.png", "GET", true);
  await connection.readFile("/server/report a.md");
  expect(mocks.requestJson).toHaveBeenCalledWith("/api/fs/read-text?path=%2Fserver%2Freport%20a.md", "GET", true);
  await connection.disconnect();
  await expect(connection.readImage("/server/a.png")).rejects.toThrow("연결");
  await expect(connection.listProfiles()).rejects.toThrow("연결");
  await expect(connection.listToolsets()).rejects.toThrow("연결");
  await expect(connection.setToolsetEnabled("web", false)).rejects.toThrow("연결");
  await expect(connection.listProfileSkills()).rejects.toThrow("연결");
  await expect(connection.setProfileSkillEnabled("web", false)).rejects.toThrow("연결");
  await expect(connection.listMcpServers()).rejects.toThrow("연결");
  await expect(connection.setMcpServerEnabled("srv", false)).rejects.toThrow("연결");
  await expect(connection.addMcpServer({ name: "srv" })).rejects.toThrow("연결");
  await expect(connection.removeMcpServer("srv")).rejects.toThrow("연결");
  await expect(connection.startMcpOauth("srv")).rejects.toThrow("연결");
  await expect(connection.getMcpOauthFlow("f")).rejects.toThrow("연결");
  await expect(connection.cancelMcpOauthFlow("f")).rejects.toThrow("연결");
  await expect(connection.listMcpCatalog()).rejects.toThrow("연결");
  await expect(connection.installMcpCatalogEntry({ name: "srv" })).rejects.toThrow("연결");
  await expect(connection.getActionStatus("a")).rejects.toThrow("연결");
  await expect(connection.testMcpServer("srv")).rejects.toThrow("연결");
  await expect(connection.listCronJobs()).rejects.toThrow("연결");
  await expect(connection.createCronJob({})).rejects.toThrow("연결");
  await expect(connection.updateCronJob("j", {})).rejects.toThrow("연결");
  await expect(connection.pauseCronJob("j")).rejects.toThrow("연결");
  await expect(connection.resumeCronJob("j")).rejects.toThrow("연결");
  await expect(connection.deleteCronJob("j")).rejects.toThrow("연결");
  await expect(connection.getCronDeliveryTargets()).rejects.toThrow("연결");
  await expect(connection.readFile("/server/report a.md")).rejects.toThrow("연결");
  expect(mocks.close).toHaveBeenCalledTimes(1);
  expect(mocks.start).not.toHaveBeenCalled();
  expect(mocks.stop).not.toHaveBeenCalled();
});


it("retries initial sockets with a fresh ticket and isolates candidate close", async () => {
  vi.useFakeTimers();
  const closed = vi.fn();
  const connection = new GatewayConnection(vi.fn(), closed);
  mocks.socketUrl.mockResolvedValue("ws://example/ticket");
  mocks.connect.mockRejectedValueOnce(new Error("4513")).mockResolvedValueOnce(undefined);
  const pending = connection.connect({ mode: "remote", routing: "pinned", baseUrl: "http://example" }, false, undefined, { initialRetry: true });
  await vi.advanceTimersByTimeAsync(2999);
  expect(mocks.connect).toHaveBeenCalledTimes(1);
  expect(closed).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await pending;
  expect(mocks.socketUrl).toHaveBeenCalledTimes(2);
  expect(mocks.connect).toHaveBeenCalledTimes(2);
  await connection.disconnect();
  vi.useRealTimers();
});

it("cancels initial retry backoff on disconnect", async () => {
  vi.useFakeTimers();
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  mocks.connect.mockRejectedValueOnce(new Error("offline"));
  const pending = connection.connect(localProfile, false, localTarget, { initialRetry: true });
  const rejected = expect(pending).rejects.toThrow("취소");
  await vi.advanceTimersByTimeAsync(0);
  await connection.disconnect();
  await rejected;
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

it("cancels a candidate socket without notifying the owner", async () => {
  const closed = vi.fn();
  mocks.connect.mockReturnValue(new Promise(() => {}));
  const connection = new GatewayConnection(vi.fn(), closed);
  const pending = connection.connect(localProfile, false, localTarget, { initialRetry: true });
  const rejected = expect(pending).rejects.toThrow("취소");
  await vi.waitFor(() => expect(mocks.connect).toHaveBeenCalledOnce());
  connection.closeSocket();
  await rejected;
  expect(closed).not.toHaveBeenCalled();
  expect(mocks.close).toHaveBeenCalledOnce();
  await connection.disconnect();
});

it("does not retry a socket failure when initial retry is omitted", async () => {
  mocks.connect.mockRejectedValueOnce(new Error("4513"));
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  await expect(connection.connect(localProfile, false, localTarget)).rejects.toThrow("4513");
  expect(mocks.connect).toHaveBeenCalledOnce();
  await connection.disconnect();
});

it("negotiates canonical attachments and retries a failed negotiation once", async () => {
  mocks.mode = "canonical";
  mocks.request.mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce({});
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  await connection.connect(localProfile, false, localTarget);
  await connection.ensureExplicitAttachments();
  await connection.ensureExplicitAttachments();
  expect(mocks.request).toHaveBeenCalledTimes(2);
  expect(mocks.request).toHaveBeenCalledWith("runtime.describe", {});
  await connection.disconnect();
});

it("exhausts eight attempts and propagates the last failure", async () => {
  vi.useFakeTimers();
  mocks.socketUrl.mockResolvedValue("ws://example/ticket");
  mocks.connect.mockRejectedValue(new Error("4513"));
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  const result = expect(connection.connect({ mode: "remote", routing: "pinned", baseUrl: "http://example" }, false, undefined,
    { initialRetry: true })).rejects.toThrow("4513");
  await vi.advanceTimersByTimeAsync(21_000);
  await result;
  expect(mocks.connect).toHaveBeenCalledTimes(8);
  expect(mocks.socketUrl).toHaveBeenCalledTimes(8);
  vi.useRealTimers();
});

it("enforces the wall clock limit while a ticket request hangs", async () => {
  vi.useFakeTimers();
  mocks.socketUrl.mockReturnValue(new Promise(() => {}));
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  const result = expect(connection.connect({ mode: "remote", routing: "pinned", baseUrl: "http://example" }, false, undefined,
    { initialRetry: true })).rejects.toThrow("초과");
  await vi.advanceTimersByTimeAsync(90_000);
  await result;
  expect(vi.getTimerCount()).toBe(0);
  vi.useRealTimers();
});

it.each([new GatewayAuthError(401), new GatewayLoginError("login")])("does not retry authentication failure", async (error) => {
  mocks.socketUrl.mockRejectedValue(error);
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  await expect(connection.connect({ mode: "remote", routing: "pinned", baseUrl: "http://example" }, false, undefined,
    { initialRetry: true })).rejects.toBe(error);
  expect(mocks.socketUrl).toHaveBeenCalledOnce();
});

it("blocks attachments after retry failure and resets negotiation for the next socket", async () => {
  mocks.mode = "canonical";
  mocks.request.mockRejectedValueOnce(new Error("first")).mockRejectedValueOnce(new Error("second"));
  const connection = new GatewayConnection(vi.fn(), vi.fn());
  await connection.connect(localProfile, false, localTarget);
  await expect(connection.ensureExplicitAttachments()).rejects.toThrow("첨부");
  connection.closeSocket();
  mocks.request.mockResolvedValueOnce({});
  await connection.connect(localProfile, false, localTarget);
  await connection.ensureExplicitAttachments();
  expect(mocks.request).toHaveBeenCalledTimes(3);
  await connection.disconnect();
});
