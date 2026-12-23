import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HermesProfileResolver, resolveLocalGatewayTarget, type LocalGatewayTarget } from "../profile-resolver";
import { gatewayEnvironment } from "./gateway-environment";
import type { ConnectionProfile } from "../../shared/protocol";

export interface LocalGateway {
  baseUrl: string;
  token: string;
  profileId: string;
  localTargetId: string;
  source: "pinned" | "desktop-preference" | "active-profile" | "fallback";
}

/** Owns only the child spawned by this object. No process-table discovery. */
export class GatewayProcess {
  private child?: ChildProcess;
  private startup?: Promise<LocalGateway>;
  private stopping?: Promise<void>;
  private cancelStart?: () => void;
  private ready?: LocalGateway;

  get current(): LocalGateway | undefined {
    return this.child && this.child.exitCode === null && this.child.signalCode === null && !this.stopping
      ? this.ready : undefined;
  }

  constructor(private readonly options: {
    resolver?: Pick<HermesProfileResolver, "findRuntimeRoot" | "resolveLocalProfile">;
    sourceRoot?: string;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    onExit?: () => void;
  } = {}) {}

  start(connection: Pick<ConnectionProfile, "routing" | "profileId">, target?: LocalGatewayTarget): Promise<LocalGateway> {
    if (this.startup || this.child || this.stopping) {
      return Promise.reject(new Error("기존 앱 전용 Gateway가 종료된 뒤 다시 연결해주세요."));
    }
    const startup = this.launch(connection, target);
    this.startup = startup;
    void startup.catch(() => {
      if (this.startup === startup) this.startup = undefined;
    });
    return startup;
  }

  private async launch(connection: Pick<ConnectionProfile, "routing" | "profileId">, target?: LocalGatewayTarget): Promise<LocalGateway> {
    const inherited = this.options.env ?? process.env;
    const resolver = this.options.resolver ?? new HermesProfileResolver({ env: inherited });
    const resolved = target ?? resolveLocalGatewayTarget(connection, resolver, inherited, this.options.sourceRoot);
    const { runtimeRoot, sourceRoot, profileHome } = resolved;
    if (!isFile(join(sourceRoot, "hermes_cli", "main.py"))) {
      throw new Error(`Hermes 소스 설치를 찾지 못했어요: ${sourceRoot}`);
    }
    // Match Hermes Desktop: development .venv first, installer-created venv next.
    const python = [".venv", "venv"]
      .map((directory) => join(sourceRoot, directory, process.platform === "win32" ? "Scripts/python.exe" : "bin/python"))
      .find((candidate) => isFile(candidate));
    if (!python) {
      throw new Error(`Hermes Python 가상환경(.venv 또는 venv)을 찾지 못했어요: ${sourceRoot}`);
    }
    if (!existsSync(profileHome)) throw new Error(`선택한 로컬 Hermes 프로필이 없어요: ${profileHome} (${resolved.source}).`);
    const token = randomBytes(32).toString("base64url");
    const env = gatewayEnvironment(python, inherited);
    const child = spawn(python, ["-u", "-m", "hermes_cli.main", "--profile", resolved.profileId,
      "serve", "--isolated", "--host", "127.0.0.1", "--port", "0"], {
      cwd: this.options.cwd ?? homedir(),
      env: { ...env, HERMES_HOME: runtimeRoot, PYTHONPATH: sourceRoot, PYTHONUTF8: "1",
        TERMINAL_CWD: this.options.cwd ?? homedir(),
        HERMES_DASHBOARD_SESSION_TOKEN: token, HERMES_PARENT_PID: String(process.pid) },
      windowsHide: true,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    });
    this.child = child;
    // Drain output without copying runtime secrets or prompts to app logs.
    child.stderr?.resume();
    child.once("exit", () => { this.options.onExit?.(); });
    try {
      const port = await new Promise<number>((resolve, reject) => {
        let buffer = "";
        let settled = false;
        const finish = (port?: number) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          child.stdout?.off("data", onData);
          child.off("exit", onExit);
          this.cancelStart = undefined;
          if (port) resolve(port);
          else reject(new Error(`Hermes Gateway 시작에 실패했어요. 선택한 Python과 프로필을 확인해주세요: ${python}`));
        };
        const onData = (chunk: Buffer) => {
          buffer += chunk.toString("utf8");
          let end: number;
          while ((end = buffer.indexOf("\n")) >= 0) {
            const line = buffer.slice(0, end);
            buffer = buffer.slice(end + 1);
            const match = /^HERMES_BACKEND_READY port=(\d+)\r?$/.exec(line);
            const port = match ? Number(match[1]) : 0;
            if (port > 0 && port <= 65535) { finish(port); return; }
          }
          if (buffer.length > 8192) buffer = "";
        };
        const onExit = () => finish();
        const timer = setTimeout(() => finish(), this.options.timeoutMs ?? 90_000);
        this.cancelStart = () => finish();
        child.stdout?.on("data", onData);
        child.once("exit", onExit);
        child.on("error", onExit);
      });
      child.stdout?.resume();
      this.ready = { baseUrl: `http://127.0.0.1:${port}`, token, profileId: resolved.profileId,
        source: resolved.source, localTargetId: resolved.targetId };
      return this.ready;
    } catch (error) {
      await this.stop();
      throw error;
    }
  }

  stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    this.cancelStart?.();
    const child = this.child;
    this.stopping = (async () => {
      if (!child || child.exitCode !== null || child.signalCode !== null || !child.pid) return;
      // Same owned-tree teardown as official Desktop. `serve --stop` targets
      // all servers, and RPC process.stop targets tools; neither is shutdown.
      if (process.platform === "win32") {
        await new Promise<void>((resolve, reject) => execFile(
          join(process.env.SystemRoot ?? "C:\\Windows", "System32/taskkill.exe"),
          ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true },
          (error) => error && child.exitCode === null && child.signalCode === null
            ? reject(new Error("앱 전용 Gateway 종료를 확인하지 못했어요.")) : resolve(),
        ));
      } else {
        try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill("SIGTERM"); }
      }
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("앱 전용 Gateway가 아직 종료되지 않았어요.")), 5000);
          child.once("exit", () => { clearTimeout(timer); resolve(); });
        });
      }
    })().then(() => { this.child = undefined; this.startup = undefined; this.ready = undefined; }).finally(() => { this.stopping = undefined; });
    return this.stopping;
  }
}

function isFile(path: string): boolean {
  try { return statSync(path).isFile(); } catch { return false; }
}
