import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { HermesProfileResolver } from "../profile-resolver";
import type { ConnectionProfile } from "../../shared/protocol";

export interface LocalGateway {
  baseUrl: string;
  token: string;
  profileId: string;
  source: "pinned" | "desktop-preference" | "active-profile" | "fallback";
}

/** Owns only the child spawned by this object. No process-table discovery. */
export class GatewayProcess {
  private child?: ChildProcess;
  private startup?: Promise<LocalGateway>;
  private stopping?: Promise<void>;
  private cancelStart?: () => void;

  constructor(private readonly options: {
    resolver?: Pick<HermesProfileResolver, "findRuntimeRoot" | "resolveLocalProfile">;
    sourceRoot?: string;
    cwd?: string;
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    onExit?: () => void;
  } = {}) {}

  start(connection: Pick<ConnectionProfile, "routing" | "profileId">): Promise<LocalGateway> {
    if (this.startup || this.child || this.stopping) {
      return Promise.reject(new Error("기존 앱 전용 Gateway 종료 후 다시 연결해."));
    }
    this.startup = this.launch(connection);
    return this.startup;
  }

  private async launch(connection: Pick<ConnectionProfile, "routing" | "profileId">): Promise<LocalGateway> {
    const resolver = this.options.resolver ?? new HermesProfileResolver();
    const profile = resolver.resolveLocalProfile(connection);
    const runtimeRoot = resolver.findRuntimeRoot();
    const sourceRoot = this.options.sourceRoot ?? join(runtimeRoot, "hermes-agent");
    const python = join(sourceRoot, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    if (!existsSync(python) || !existsSync(join(sourceRoot, "hermes_cli/main.py"))) {
      throw new Error("기존 Hermes 설치와 .venv Python을 찾지 못했어.");
    }
    const profileHome = profile.name === "default" ? runtimeRoot : join(runtimeRoot, "profiles", profile.name);
    if (!existsSync(profileHome)) throw new Error("선택한 로컬 Hermes 프로필이 없어.");
    const token = randomBytes(32).toString("base64url");
    const env = { ...(this.options.env ?? process.env) };
    // Do not inherit another Desktop's identity or ready-file destination.
    for (const key of ["HERMES_DESKTOP", "HERMES_DESKTOP_READY_FILE", "HERMES_PARENT_START_MARKER", "HERMES_PARENT_NONCE"]) delete env[key];
    const child = spawn(python, ["-u", "-m", "hermes_cli.main", "--profile", profile.name,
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
          else reject(new Error("Hermes Gateway 시작에 실패했어. 설치 버전과 프로필을 확인해."));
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
      return { baseUrl: `http://127.0.0.1:${port}`, token, profileId: profile.name, source: profile.source };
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
            ? reject(new Error("앱 전용 Gateway 종료를 확인하지 못했어.")) : resolve(),
        ));
      } else {
        try { process.kill(-child.pid, "SIGTERM"); } catch { child.kill("SIGTERM"); }
      }
      if (child.exitCode === null && child.signalCode === null) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("앱 전용 Gateway가 아직 종료되지 않았어.")), 5000);
          child.once("exit", () => { clearTimeout(timer); resolve(); });
        });
      }
    })().then(() => { this.child = undefined; this.startup = undefined; }).finally(() => { this.stopping = undefined; });
    return this.stopping;
  }
}
