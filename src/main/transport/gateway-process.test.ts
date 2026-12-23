import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { HermesProfileResolver } from "../profile-resolver";
import { GatewayProcess } from "./gateway-process";

const mocks = vi.hoisted(() => ({ spawn: vi.fn(), execFile: vi.fn(), existsSync: vi.fn((_path: import("node:fs").PathLike) => true) }));
vi.mock("node:child_process", () => ({ spawn: mocks.spawn, execFile: mocks.execFile }));
vi.mock("node:fs", () => ({ existsSync: mocks.existsSync, readFileSync: vi.fn(),
  statSync: (path: string) => ({ isFile: () => mocks.existsSync(path) }) }));

function child() {
  return Object.assign(new EventEmitter(), {
    pid: 987654, exitCode: null as number | null, signalCode: null,
    stdout: new PassThrough(), stderr: new PassThrough(), kill: vi.fn(),
  });
}
const resolver = {
  findRuntimeRoot: () => join(tmpdir(), "fixture runtime 한글"),
  resolveLocalProfile: () => ({ name: "charlotte", source: "desktop-preference" as const }),
} satisfies Pick<HermesProfileResolver, "findRuntimeRoot" | "resolveLocalProfile">;
beforeEach(() => {
  vi.clearAllMocks();
  mocks.existsSync.mockReturnValue(true);
});
afterEach(() => vi.useRealTimers());

it.each([".venv", "venv"])("starts with the installed %s interpreter", async (directory) => {
  const sourceRoot = join(resolver.findRuntimeRoot(), "hermes-agent");
  const expectedPython = join(sourceRoot, directory, process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
  mocks.existsSync.mockImplementation((path) => !String(path).endsWith(process.platform === "win32" ? "python.exe" : "python") || path === expectedPython);
  const spawned = child();
  mocks.spawn.mockReturnValue(spawned);
  const owned = new GatewayProcess({ resolver });
  const starting = owned.start({ routing: "follow-active" });
  spawned.stdout.write("HERMES_BACKEND_READY port=30123\n");
  await starting;
  expect(mocks.spawn.mock.calls[0][0]).toBe(expectedPython);
  spawned.exitCode = 0;
  await owned.stop();
});

it("prefers .venv when both virtual environments exist", async () => {
  const spawned = child();
  mocks.spawn.mockReturnValue(spawned);
  const owned = new GatewayProcess({ resolver });
  const starting = owned.start({ routing: "follow-active" });
  spawned.stdout.write("HERMES_BACKEND_READY port=30123\n");
  await starting;
  expect(mocks.spawn.mock.calls[0][0]).toBe(join(resolver.findRuntimeRoot(), "hermes-agent", ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python"));
  spawned.exitCode = 0;
  await owned.stop();
});

it("does not spawn a system Python when neither virtual environment exists", async () => {
  mocks.existsSync.mockImplementation((path) => String(path).endsWith("main.py"));
  const owned = new GatewayProcess({ resolver });
  await expect(owned.start({ routing: "follow-active" })).rejects.toThrow(".venv 또는 venv");
  expect(mocks.spawn).not.toHaveBeenCalled();
  await owned.stop();
});

it("permits a later start after startup validation fails before spawning", async () => {
  mocks.existsSync.mockImplementation((path) => String(path).endsWith("main.py"));
  const owned = new GatewayProcess({ resolver });
  await expect(owned.start({ routing: "follow-active" })).rejects.toThrow(".venv 또는 venv");
  expect(mocks.spawn).not.toHaveBeenCalled();

  const spawned = child();
  mocks.existsSync.mockReturnValue(true);
  mocks.spawn.mockReturnValue(spawned);
  const next = owned.start({ routing: "follow-active" });
  spawned.stdout.write("HERMES_BACKEND_READY port=32124\n");
  expect((await next).baseUrl).toContain("32124");
  spawned.exitCode = 0;
  await owned.stop();
});

it("keeps a split source installation separate from the default profile home and sanitizes Python environment", async () => {
  const spawned = child();
  mocks.spawn.mockReturnValue(spawned);
  const sourceRoot = join(tmpdir(), "separate Hermes 소스");
  const env = { HERMES_DESKTOP_HERMES_ROOT: sourceRoot, PYTHONHOME: "wrong Python", VIRTUAL_ENV: "wrong venv" };
  const owned = new GatewayProcess({ resolver: { ...resolver, resolveLocalProfile: () => ({ name: "default", source: "pinned" as const }) }, env });
  const starting = owned.start({ routing: "pinned", profileId: "default" });
  spawned.stdout.write("HERMES_BACKEND_READY port=30123\n");
  await starting;
  const [python, args, options] = mocks.spawn.mock.calls[0];
  expect(python).toBe(join(sourceRoot, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python"));
  expect(args.slice(3, 5)).toEqual(["--profile", "default"]);
  expect(options.env.PYTHONPATH).toBe(sourceRoot);
  expect(options.env.HERMES_HOME).toBe(resolver.findRuntimeRoot());
  expect(options.env.PYTHONHOME).toBeUndefined();
  expect(options.env.VIRTUAL_ENV).toBe(join(sourceRoot, ".venv"));
  expect(env.PYTHONHOME).toBe("wrong Python");
  spawned.exitCode = 0;
  await owned.stop();
});

it("reports a missing explicit source without switching to the default installation", async () => {
  const sourceRoot = join(tmpdir(), "missing explicit source");
  mocks.existsSync.mockImplementation((path) => !String(path).startsWith(sourceRoot));
  const owned = new GatewayProcess({ resolver, env: { HERMES_DESKTOP_HERMES_ROOT: sourceRoot } });
  await expect(owned.start({ routing: "follow-active" })).rejects.toThrow(sourceRoot);
  expect(mocks.spawn).not.toHaveBeenCalled();
  await owned.stop();
});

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
  expect(owned.current).toBe(target);
  expect(target.baseUrl).toBe("http://127.0.0.1:30123");
  expect(target.profileId).toBe("charlotte");
  const [, args, options] = mocks.spawn.mock.calls[0];
  expect(args).toContain("serve");
  expect(args).toContain("--isolated");
  expect(args.slice(-2)).toEqual(["--port", "0"]);
  expect(options.windowsHide).toBe(true);
  expect(options.env.HERMES_DASHBOARD_SESSION_TOKEN).toBe(target.token);
  expect(options.env.HERMES_DESKTOP).toBeUndefined();
  await expect(owned.start({ routing: "follow-active" })).rejects.toThrow("종료된 뒤");
  if (process.platform === "win32") {
    await owned.stop();
    expect(owned.current).toBeUndefined();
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
