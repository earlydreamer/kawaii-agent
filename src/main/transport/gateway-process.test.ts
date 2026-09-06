import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HermesProfileResolver } from "../profile-resolver";
import { GatewayProcess } from "./gateway-process";

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn(), existsSync: vi.fn(() => true) }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn, execFile: mocks.execFile }));
vi.mock("node:fs", () => ({ existsSync: mocks.existsSync, readFileSync: vi.fn() }));

function child() {
  return Object.assign(new EventEmitter(), {
    pid: 987654, exitCode: null as number | null, signalCode: null,
    stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
  });
}
const resolver = {
  findRuntimeRoot: () => "D:/fixture/runtime",
  resolveLocalProfile: () => ({ name: "charlotte", source: "desktop-preference" as const }),
} satisfies Pick<HermesProfileResolver, "findRuntimeRoot" | "resolveLocalProfile">;
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.useRealTimers());

it("launches only the selected profile with an ephemeral endpoint, accepts split ready lines, and owns teardown", async () => {
  const spawned = child();
  mocks.spawn.mockReturnValue(spawned);
  mocks.execFile.mockImplementation((_file, _args, _options, callback) => {
    spawned.exitCode = 0;
    spawned.emit("exit", 0);
    callback(null);
  });
  const owned = new GatewayProcess({ resolver, env: { API_SERVER_PORT: "9122", HERMES_DESKTOP: "1" } });
  const starting = owned.start({ routing: "follow-active" });
  spawned.stdout.write("HERMES_BACKEND_RE");
  spawned.stdout.write("ADY port=30123\n");
  const target = await starting;
  expect(target.baseUrl).toBe("http://127.0.0.1:30123");
  expect(target.profileId).toBe("charlotte");
  const [, args, options] = mocks.spawn.mock.calls[0];
  expect(args).toContain("serve");
  expect(args).toContain("--isolated");
  expect(args.slice(-2)).toEqual(["--port", "0"]);
  expect(options.windowsHide).toBe(true);
  expect(options.env.HERMES_DASHBOARD_SESSION_TOKEN).toBe(target.token);
  expect(options.env.HERMES_DESKTOP).toBeUndefined();
  await expect(owned.start({ routing: "follow-active" })).rejects.toThrow("종료 후");
  if (process.platform === "win32") {
    await owned.stop();
    expect(mocks.execFile.mock.calls[0][1]).toEqual(["/PID", "987654", "/T", "/F"]);
    await owned.stop();
    expect(mocks.execFile).toHaveBeenCalledTimes(1);
  } else {
    spawned.exitCode = 0;
    await owned.stop();
  }
});

it("rejects startup exit and permits a later explicit start without touching another process", async () => {
  const spawned = child();
  mocks.spawn.mockReturnValue(spawned);
  const owned = new GatewayProcess({ resolver });
  const pending = owned.start({ routing: "follow-active" });
  const rejected = expect(pending).rejects.toThrow("시작에 실패");
  spawned.exitCode = 2;
  spawned.emit("exit", 2);
  await rejected;
  expect(mocks.execFile).not.toHaveBeenCalled();
  const again = child();
  mocks.spawn.mockReturnValue(again);
  const next = owned.start({ routing: "follow-active" });
  again.stdout.write("HERMES_BACKEND_READY port=32123\n");
  expect((await next).baseUrl).toContain("32123");
  again.exitCode = 0;
  await owned.stop();
});
