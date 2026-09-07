import { beforeEach, expect, it, vi } from "vitest";
import { defaultSettings } from "./settings";

const mocks = vi.hoisted(() => ({
  connect: vi.fn(), disconnect: vi.fn(), load: vi.fn(), save: vi.fn(),
  request: vi.fn(),
  profile: vi.fn(() => ({ name: "charlotte", source: "active-profile" })),
}));
vi.mock("electron", () => ({ app: { getPath: () => "C:/temp/controller-gateway" } }));
vi.mock("./settings", async (original) => ({ ...await original<object>(), SettingsStore: class {
  load = mocks.load; save = mocks.save;
} }));
vi.mock("./profile-resolver", () => ({ HermesProfileResolver: class { resolveLocalProfile = mocks.profile; } }));
vi.mock("./transport/gateway-connection", () => ({ GatewayConnection: class {
  connect = mocks.connect; disconnect = mocks.disconnect;
  request = mocks.request;
} }));
import { AgentController } from "./controller";

beforeEach(() => {
  vi.clearAllMocks();
  mocks.load.mockResolvedValue(structuredClone(defaultSettings));
  mocks.disconnect.mockResolvedValue(undefined);
  mocks.connect.mockResolvedValue({ baseUrl: "http://127.0.0.1:32123", profileId: "charlotte", source: "active-profile" });
  mocks.request.mockImplementation(async (method: string) => method === "session.create"
    ? { session_id: "live-new", stored_session_id: "stored-new", messages: [], info: {} }
    : { output: "status" });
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
  expect(mocks.connect).toHaveBeenCalledWith(stored.connection, false);
  expect(controller.getConnectionSummary()).toMatchObject({ state: "connected", baseUrl: "http://127.0.0.1:32123", capabilities: { features: { run_submission: true } } });
  expect(controller.getConnectionSummary().sessionId).toBe("stored-new");
  expect(controller.getSettings().connection).toEqual(stored.connection);
  expect(mocks.save).not.toHaveBeenCalled();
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
  const controller = new AgentController(vi.fn());
  await controller.initialize();
  await controller.connect();
  mocks.save.mockRejectedValueOnce(new Error("disk busy")).mockResolvedValueOnce(undefined);
  await expect(controller.sendMessage("hello")).rejects.toThrow("disk busy");
  expect(mocks.request.mock.calls.some(([method]) => method === "prompt.submit")).toBe(false);
  mocks.request.mockImplementation(async () => {
    expect(mocks.save).toHaveBeenCalledTimes(2);
    return { status: "streaming" };
  });
  await controller.sendMessage("hello");
  expect(mocks.request).toHaveBeenLastCalledWith("prompt.submit", { session_id: "live-new", text: "hello" });
  expect(mocks.save).toHaveBeenLastCalledWith(expect.objectContaining({ connection: expect.objectContaining({
    sessionId: "stored-new", sessionProfileId: "charlotte", sessionBaseUrl: "http://127.0.0.1:32123",
  }) }));
});
