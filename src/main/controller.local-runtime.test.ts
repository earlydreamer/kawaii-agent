import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { expect, it, vi } from "vitest";
import type { GatewayConversation } from "./transport/gateway-conversation";

const fixture = vi.hoisted(() => ({ userData: "" }));
vi.mock("electron", () => ({
  app: { getPath: () => fixture.userData },
  session: { fromPartition: () => ({ setPermissionRequestHandler: () => undefined }) },
  safeStorage: { isEncryptionAvailable: () => false },
}));
import { AgentController } from "./controller";
import { defaultSettings } from "./settings";
import { resolveLocalGatewayTarget } from "./profile-resolver";

// Opt-in: use the installed Hermes code/interpreter with a disposable home.
// No prompts, model requests, user credentials or real profile data are used.
it.skipIf(process.platform !== "win32" || !process.env.R3_HERMES_SOURCE)(
  "keeps a real Windows Hermes PID on socket loss and restores both stored sessions after child exit",
  async () => {
    const root = mkdtempSync(join(tmpdir(), "r3-hermes-runtime-"));
    fixture.userData = join(root, "app"); mkdirSync(fixture.userData);
    const source = resolve(process.env.R3_HERMES_SOURCE!);
    vi.stubEnv("HERMES_RUNTIME_ROOT", root);
    vi.stubEnv("HERMES_HOME", root);
    vi.stubEnv("HERMES_DESKTOP_USER_DATA_DIR", join(root, "desktop"));
    vi.stubEnv("HERMES_DESKTOP_HERMES_ROOT", source);
    writeFileSync(join(root, "config.yaml"), "model:\n  default: probe\n  provider: custom\n  base_url: http://127.0.0.1:1/v1\n");
    const profile = { ...defaultSettings.connection, routing: "pinned" as const, profileId: "default" };
    const target = resolveLocalGatewayTarget(profile);
    const python = join(source, "venv", "Scripts", "python.exe");
    execFileSync(python, ["-c", [
      "import os", "from pathlib import Path", "from hermes_state import SessionDB",
      "db = SessionDB(db_path=Path(os.environ['HERMES_HOME']) / 'state.db')",
      "for sid in ['r3-one', 'r3-two']:",
      "    db.create_session(sid, 'cli')", "    db.append_message(sid, 'user', 'R3 lifecycle fixture')", "db.close()",
    ].join("\n")], { cwd: root, env: { ...process.env, PYTHONPATH: source, PYTHONUTF8: "1" }, windowsHide: true, stdio: "pipe", timeout: 30_000 });
    writeFileSync(join(fixture.userData, "settings.json"), JSON.stringify({ ...defaultSettings, connection: {
      ...profile, sessionId: "r3-one", sessionProfileId: "default", sessionTargetId: target.targetId,
    } }));
    const sentinel = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { windowsHide: true, stdio: "ignore" });
    const controller = new AgentController(() => undefined);
    const internals = controller as unknown as {
      gateway: { owned: { child: ChildProcess }; rpc: { socket: WebSocket } };
      conversations: Map<string, GatewayConversation>;
    };
    const storedIds = () => [...internals.conversations.values()].map((item) => item.identity?.storedId).sort();
    const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
    try {
      await controller.initialize(); await controller.connect();
      expect(controller.getConnectionSummary().sessionId).toBe("r3-one");
      await controller.switchSession("r3-two", controller.getConnectionSummary());
      const firstPid = internals.gateway.owned.child.pid!;
      const firstUrl = controller.getConnectionSummary().baseUrl;
      expect(storedIds()).toEqual(["r3-one", "r3-two"]);
      internals.gateway.rpc.socket.close();
      await vi.waitFor(() => expect(controller.getConnectionSummary().state).toBe("reconnecting"), { timeout: 10_000 });
      await vi.waitFor(() => expect(storedIds()).toEqual(["r3-one", "r3-two"]), { timeout: 45_000 });
      expect(internals.gateway.owned.child.pid).toBe(firstPid);
      expect(alive(firstPid)).toBe(true);
      expect(controller.getConnectionSummary().baseUrl).toBe(firstUrl);
      execFileSync(join(process.env.SystemRoot!, "System32", "taskkill.exe"), ["/PID", String(firstPid), "/T", "/F"], { windowsHide: true, stdio: "pipe" });
      await vi.waitFor(() => expect(controller.getConnectionSummary().state).toBe("reconnecting"), { timeout: 10_000 });
      await vi.waitFor(() => expect(storedIds()).toEqual(["r3-one", "r3-two"]), { timeout: 60_000 });
      const nextPid = internals.gateway.owned.child.pid!;
      const nextUrl = controller.getConnectionSummary().baseUrl;
      expect(nextPid).not.toBe(firstPid); expect(nextUrl).not.toBe(firstUrl);
      expect(controller.getConnectionSummary().sessionId).toBe("r3-two");
      await controller.disconnect();
      expect(alive(nextPid)).toBe(false);
      expect(alive(sentinel.pid!)).toBe(true);
      await controller.connect();
      const quitPid = internals.gateway.owned.child.pid!;
      await controller.prepareForQuit();
      expect(alive(quitPid)).toBe(false);
      expect(alive(sentinel.pid!)).toBe(true);
      console.log(JSON.stringify({ proof: "actual-installed-Hermes", firstPid, firstUrl, nextPid, nextUrl,
        selected: "r3-two", restored: ["r3-one", "r3-two"], manualDisconnectStoppedOwnedChild: true,
        quitPid, quitStoppedOwnedChild: true, sentinelSurvived: true }));
    } finally {
      await controller.disconnect();
      sentinel.kill();
      vi.unstubAllEnvs();
      if (!resolve(root).startsWith(`${resolve(tmpdir())}${sep}r3-hermes-runtime-`)) throw new Error("Unexpected fixture path");
      rmSync(root, { recursive: true, force: true });
    }
  }, 180_000,
);
