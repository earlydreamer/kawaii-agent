import { beforeEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({
  fetch: vi.fn(), get: vi.fn(async (): Promise<unknown[]> => []), set: vi.fn(), write: vi.fn(),
  read: vi.fn(), encrypt: vi.fn((_value: string) => Buffer.from("encrypted")), partition: vi.fn(),
  encryptionAvailable: vi.fn(() => true),
}));
vi.mock("electron", () => ({
  app: { getPath: () => "D:/fixture/user-data" },
  BrowserWindow: vi.fn(),
  session: { fromPartition: mocks.partition },
  safeStorage: { isEncryptionAvailable: mocks.encryptionAvailable, encryptString: mocks.encrypt,
    decryptString: (buffer: Buffer) => buffer.toString(), getSelectedStorageBackend: () => "dpapi" },
}));
vi.mock("node:fs/promises", () => ({ mkdir: vi.fn(), readFile: mocks.read, writeFile: mocks.write }));
import { GatewayAuth, GatewayAuthError, gatewayBaseUrl } from "./gateway-auth";

it("preserves the default request timeout and accepts the MCP probe timeout", async () => {
  const timeout = vi.spyOn(AbortSignal, "timeout");
  try {
    mocks.fetch.mockImplementation(async () => new Response(JSON.stringify({ ok: true })));
    const auth = new GatewayAuth("http://127.0.0.1:12345", "profile", "local-runtime-only");
    await auth.requestJson("/api/profiles", "GET", true);
    expect(timeout).toHaveBeenLastCalledWith(10_000);
    await auth.requestJson("/api/mcp/servers/files/test", "POST", true, undefined, 60_000);
    expect(timeout).toHaveBeenLastCalledWith(60_000);
  } finally { timeout.mockRestore(); }
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.encryptionAvailable.mockReturnValue(true);
  mocks.read.mockRejectedValue(new Error("missing"));
  mocks.get.mockResolvedValue([]);
  mocks.partition.mockReturnValue({ fetch: mocks.fetch, cookies: { get: mocks.get, set: mocks.set }, setPermissionRequestHandler: vi.fn() });
});

it("uses an owned local runtime token only in authenticated headers without reading or persisting credentials", async () => {
  mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ dataUrl: "data:image/png;base64,YQ==" })));
  const auth = new GatewayAuth("http://127.0.0.1:12345", "profile", "local-runtime-only");
  await auth.requestJson("/api/fs/read-data-url?path=%2Fimages%2Fa.png", "GET", true);
  expect(mocks.fetch).toHaveBeenCalledWith("http://127.0.0.1:12345/api/fs/read-data-url?path=%2Fimages%2Fa.png", expect.objectContaining({ redirect: "error", headers: { "X-Hermes-Session-Token": "local-runtime-only" } }));
  expect(mocks.read).not.toHaveBeenCalled(); expect(mocks.write).not.toHaveBeenCalled();
});

it("sends a JSON body for authenticated toolset changes and preserves the session token", async () => {
  mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ ok: true })));
  const auth = new GatewayAuth("http://127.0.0.1:12345", "profile", "local-runtime-only");
  await auth.requestJson("/api/tools/toolsets/web", "PUT", true, { enabled: false });
  expect(mocks.fetch).toHaveBeenCalledWith(
    "http://127.0.0.1:12345/api/tools/toolsets/web",
    expect.objectContaining({
      method: "PUT",
      headers: { "X-Hermes-Session-Token": "local-runtime-only", "Content-Type": "application/json" },
      body: JSON.stringify({ enabled: false }),
    }),
  );
});

it("allows only the exact read-only OpenAPI path with authenticated headers", async () => {
  mocks.fetch.mockResolvedValue(new Response(JSON.stringify({ components: {} })));
  const auth = new GatewayAuth("http://127.0.0.1:12345", "profile", "local-runtime-only");
  await auth.requestJson("/openapi.json", "GET", true);
  expect(mocks.fetch).toHaveBeenCalledWith("http://127.0.0.1:12345/openapi.json", expect.objectContaining({
    method: "GET", redirect: "error", headers: { "X-Hermes-Session-Token": "local-runtime-only" },
  }));
  await expect(auth.requestJson("/openapi.json", "POST", true)).rejects.toThrow("지원하지 않는");
  await expect(auth.requestJson("//outside.example/openapi.json", "GET", true)).rejects.toThrow("지원하지 않는");
  expect(mocks.fetch).toHaveBeenCalledTimes(1);
});

it("keeps credentials separate by endpoint/profile and does not store a legacy API key", async () => {
  const first = new GatewayAuth("https://nas.example/hermes/", "charlotte");
  await first.setToken("gateway-session-token");
  const second = new GatewayAuth("https://nas.example/hermes/", "work");
  await second.setToken("another-gateway-token");
  expect(mocks.partition.mock.calls[0][0]).not.toBe(mocks.partition.mock.calls[1][0]);
  expect(mocks.partition.mock.calls[0][0]).not.toContain("persist:");
  expect(mocks.write.mock.calls[0][0]).not.toBe(mocks.write.mock.calls[1][0]);
  expect(mocks.write.mock.calls[0][1]).toEqual(Buffer.from("encrypted"));
  expect(mocks.read.mock.calls.every(([path]) => String(path).includes("gateway-auth"))).toBe(true);
});

it("mints a new OAuth ticket for each connection and retains reverse-proxy prefixes", async () => {
  let ticket = 0;
  mocks.fetch.mockImplementation(async (url: string) => new Response(JSON.stringify(
    url.endsWith("/api/status") ? { auth_required: true } : { ticket: `fresh-${++ticket}` },
  )));
  const auth = new GatewayAuth("https://nas.example/hermes");
  expect(await auth.socketUrl()).toBe("wss://nas.example/hermes/api/ws?ticket=fresh-1");
  expect(await auth.socketUrl()).toBe("wss://nas.example/hermes/api/ws?ticket=fresh-2");
  expect(mocks.fetch).toHaveBeenCalledWith("https://nas.example/hermes/api/auth/ws-ticket", expect.objectContaining({ method: "POST", redirect: "error" }));
  expect(mocks.encrypt.mock.calls.every(([value]) => !String(value).includes("fresh-"))).toBe(true);
});

it.each(["", "__Host-", "__Secure-"])("restores the %sprovider hint alongside refresh cookies after access expiry", async (prefix) => {
  const cookies = [
    { name: `${prefix}hermes_session_at`, value: "expired-access", expirationDate: 1 },
    { name: `${prefix}hermes_session_rt`, value: "refresh", hostOnly: true, domain: "nas.example", path: "/" },
    { name: `${prefix}hermes_session_provider`, value: "second-provider", hostOnly: true, domain: "nas.example", path: "/" },
    { name: "unrelated", value: "excluded" },
  ];
  mocks.read.mockResolvedValue(Buffer.from(JSON.stringify({ cookies })));
  mocks.get.mockResolvedValue(cookies.slice(1));
  const auth = new GatewayAuth("https://nas.example", "charlotte");
  await auth.setToken("fixture-token");
  expect(mocks.set.mock.calls.map(([cookie]) => cookie.name)).toEqual([
    `${prefix}hermes_session_rt`, `${prefix}hermes_session_provider`,
  ]);
  expect(mocks.set).toHaveBeenCalledWith(expect.objectContaining({
    url: "https://nas.example/", name: `${prefix}hermes_session_provider`, value: "second-provider",
  }));
  const saved = JSON.parse(mocks.encrypt.mock.calls[0][0]);
  expect(saved.cookies.map((cookie: { name: string }) => cookie.name)).toEqual([
    `${prefix}hermes_session_rt`, `${prefix}hermes_session_provider`,
  ]);
});

it("rejects unauthorized and failed ticket mint without token fallback or server-body leakage", async () => {
  const auth = new GatewayAuth("https://nas.example");
  await auth.setToken("old-token");
  for (const status of [401, 503]) {
    mocks.fetch.mockResolvedValueOnce(new Response('{"auth_required":true}'))
      .mockResolvedValueOnce(new Response("private error content", { status }));
    await expect(auth.socketUrl()).rejects.toEqual(new GatewayAuthError(status));
  }
});

it("never writes plaintext when safeStorage is unavailable", async () => {
  mocks.encryptionAvailable.mockReturnValue(false);
  await expect(new GatewayAuth("https://nas.example").setToken("sensitive")).rejects.toThrow("보안 저장소");
  expect(mocks.write).not.toHaveBeenCalled();
});

it("rejects credentials or query fragments in the endpoint without echoing them", () => {
  for (const url of ["https://user:secret@nas.example", "https://nas.example?token=secret", "file:///private"]) {
    expect(() => gatewayBaseUrl(url)).toThrow();
    try { gatewayBaseUrl(url); } catch (error) { expect(String(error)).not.toContain("secret"); }
  }
});
