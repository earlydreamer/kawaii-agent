// Reusable automated verification suite for packaged Windows desktop releases.
// Covers Squirrel static upgrade checks, Windows taskbar/tray UIA checks,
// real CDP pet input/drag/drop checks, a zero-cost local mock Hermes Gateway E2E,
// and long-running GPU/VRAM/RAM/FPS + avatar pack-switch soak profiling.
//
// Safety:
// - Never calls external paid model providers.
// - Never runs Setup.exe unless both --live-upgrade and --i-understand-localappdata are passed.
// - Uses an isolated temporary userData directory and stops only the spawned executable path.

import { execFile, spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const execFileAsync = promisify(execFile);
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const ALL_MODULES = ["squirrelStatic", "windowsTray", "petInput", "e2e", "gpuSoak"];

const DEFAULT_THRESHOLDS = {
  maxIdleFps: 38,
  maxPausedFps: 3,
  maxRamDriftMb: 150,
  maxGpuDedicatedDriftMb: 120,
  maxSwitchRamDriftMb: 150,
  maxSwitchGpuDedicatedDriftMb: 120,
};

function sleep(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function isLocalOrInternalUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== "string") return true;
  if (/^(?:avatar|file|data|blob|about|chrome|chrome-extension|devtools):/i.test(rawUrl)) {
    return true;
  }
  try {
    const parsed = new URL(rawUrl);
    return parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost" || parsed.hostname === "::1";
  } catch {
    return true;
  }
}

export function parseCliArgs(argv) {
  const opts = {
    exe: resolve(process.cwd(), "out", "Kawaii Agent-win32-x64", "Kawaii Agent.exe"),
    out: undefined,
    soakSeconds: 35,
    packSwitches: 10,
    setup: undefined,
    prevSetup: undefined,
    skip: new Set(),
    liveUpgrade: false,
    understandLocalAppData: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const nextValue = () => {
      if (i + 1 >= argv.length) {
        throw new Error(`ERR_VERIFY_CLI_MISSING_VALUE: missing value for ${arg}`);
      }
      i += 1;
      return argv[i];
    };
    if (arg === "--exe") opts.exe = resolve(nextValue());
    else if (arg === "--out") opts.out = resolve(nextValue());
    else if (arg === "--setup") opts.setup = resolve(nextValue());
    else if (arg === "--prev-setup") opts.prevSetup = resolve(nextValue());
    else if (arg === "--soak-seconds") {
      const value = Number(nextValue());
      if (!Number.isFinite(value) || value < 10) {
        throw new Error("ERR_VERIFY_CLI_SOAK_RANGE: --soak-seconds must be >= 10");
      }
      opts.soakSeconds = Math.round(value);
    } else if (arg === "--pack-switches") {
      const value = Number(nextValue());
      if (!Number.isFinite(value) || value < 2) {
        throw new Error("ERR_VERIFY_CLI_SWITCH_RANGE: --pack-switches must be >= 2");
      }
      opts.packSwitches = Math.round(value);
    } else if (arg === "--skip") {
      for (const item of nextValue().split(",").map((s) => s.trim()).filter(Boolean)) {
        if (!ALL_MODULES.includes(item)) {
          throw new Error(`ERR_VERIFY_CLI_UNKNOWN_MODULE: unknown module "${item}"`);
        }
        opts.skip.add(item);
      }
    } else if (arg === "--live-upgrade") opts.liveUpgrade = true;
    else if (arg === "--i-understand-localappdata") opts.understandLocalAppData = true;
    else if (arg === "--help" || arg === "-h") {
      opts.help = true;
    } else {
      throw new Error(`ERR_VERIFY_CLI_UNKNOWN_ARG: unknown argument "${arg}"`);
    }
  }

  if (opts.liveUpgrade && !opts.understandLocalAppData) {
    throw new Error(
      "ERR_VERIFY_LIVE_UPGRADE_GUARD: --live-upgrade requires --i-understand-localappdata because Squirrel overwrites LocalAppData.",
    );
  }
  return opts;
}

export function compareSemver(left, right) {
  const parse = (raw) => {
    const clean = String(raw ?? "").trim().replace(/^v/i, "").split(/[-+]/)[0];
    const parts = clean.split(".").map((segment) => Number.parseInt(segment, 10));
    if (parts.length < 3 || parts.slice(0, 3).some((n) => !Number.isFinite(n) || n < 0)) {
      return undefined;
    }
    return parts.slice(0, 3);
  };
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) {
    throw new Error(`ERR_VERIFY_INVALID_VERSION: cannot compare "${left}" and "${right}"`);
  }
  for (let i = 0; i < 3; i += 1) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return 0;
}

export function summarizeNumericSeries(values) {
  const nums = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (nums.length === 0) return { count: 0, min: null, median: null, p95: null, max: null, first: null, last: null, drift: null };
  const raw = values.filter((v) => typeof v === "number" && Number.isFinite(v));
  const mid = Math.floor(nums.length / 2);
  const median = nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  const p95Idx = Math.min(nums.length - 1, Math.max(0, Math.ceil(nums.length * 0.95) - 1));
  const first = raw[0];
  const last = raw[raw.length - 1];
  const round = (n) => Number(n.toFixed(2));
  return {
    count: nums.length,
    min: round(nums[0]),
    median: round(median),
    p95: round(nums[p95Idx]),
    max: round(nums[nums.length - 1]),
    first: round(first),
    last: round(last),
    drift: round(last - first),
  };
}

export function evaluateSoakThresholds({
  idleFps,
  activeFps,
  pausedFps,
  ramSeriesMb,
  gpuDedicatedSeriesMb,
  switchRamDeltaMb,
  switchGpuDedicatedDeltaMb,
  builtinReady = true,
  requireFps = true,
  webglContextLostCount = 0,
  consoleErrorsCount = 0,
  pageExceptionsCount = 0,
  externalRequestsCount = 0,
  thresholds = DEFAULT_THRESHOLDS,
}) {
  const checks = [];
  const ramSummary = summarizeNumericSeries(ramSeriesMb);
  const gpuSummary = summarizeNumericSeries(gpuDedicatedSeriesMb);
  const isNum = (value) => typeof value === "number" && Number.isFinite(value);

  const push = (name, ok, detail) => checks.push({ name, ok, detail });
  if (requireFps || idleFps !== undefined) {
    push("idleFps", isNum(idleFps) && idleFps > 0 && idleFps <= thresholds.maxIdleFps, {
      value: idleFps ?? null,
      expected: `0 < fps <= ${thresholds.maxIdleFps}`,
    });
  }
  if (requireFps || activeFps !== undefined) {
    push("activeFps", isNum(activeFps) && activeFps > 0, {
      value: activeFps ?? null,
      expected: "> 0",
    });
  }
  if (requireFps || pausedFps !== undefined) {
    push("pausedFps", isNum(pausedFps) && pausedFps <= thresholds.maxPausedFps, {
      value: pausedFps ?? null,
      expected: `<= ${thresholds.maxPausedFps}`,
    });
  }
  push("builtinAvatarReady", builtinReady === true, { value: builtinReady, expected: true });
  if (ramSummary.drift !== null) {
    push("soakRamDriftMb", ramSummary.drift <= thresholds.maxRamDriftMb, { value: ramSummary.drift, expected: `<= ${thresholds.maxRamDriftMb}` });
  }
  if (gpuSummary.drift !== null) {
    push("soakGpuDedicatedDriftMb", gpuSummary.drift <= thresholds.maxGpuDedicatedDriftMb, { value: gpuSummary.drift, expected: `<= ${thresholds.maxGpuDedicatedDriftMb}` });
  }
  if (switchRamDeltaMb !== undefined && switchRamDeltaMb !== null) {
    push("packSwitchRamDriftMb", switchRamDeltaMb <= thresholds.maxSwitchRamDriftMb, { value: switchRamDeltaMb, expected: `<= ${thresholds.maxSwitchRamDriftMb}` });
  }
  if (switchGpuDedicatedDeltaMb !== undefined && switchGpuDedicatedDeltaMb !== null) {
    push("packSwitchGpuDedicatedDriftMb", switchGpuDedicatedDeltaMb <= thresholds.maxSwitchGpuDedicatedDriftMb, { value: switchGpuDedicatedDeltaMb, expected: `<= ${thresholds.maxSwitchGpuDedicatedDriftMb}` });
  }
  push("webglContextLost", webglContextLostCount === 0, { value: webglContextLostCount, expected: 0 });
  push("consoleErrors", consoleErrorsCount === 0, { value: consoleErrorsCount, expected: 0 });
  push("pageExceptions", pageExceptionsCount === 0, { value: pageExceptionsCount, expected: 0 });
  push("externalRequests", externalRequestsCount === 0, { value: externalRequestsCount, expected: 0 });

  return {
    passed: checks.every((item) => item.ok),
    checks,
    ramSummary,
    gpuSummary,
  };
}

function normalizeComparablePath(raw) {
  return String(raw ?? "").trim().toLowerCase().replace(/\\/g, "/").replace(/\/+$/, "");
}

function commandLineMatchesUserDataDir(commandLine, targetNormalized) {
  if (!commandLine || !targetNormalized) return false;
  const match = String(commandLine).match(/--user-data-dir=(?:"([^"]+)"|'([^']+)'|(\S+))/i);
  if (!match) return false;
  const value = match[1] ?? match[2] ?? match[3] ?? "";
  return normalizeComparablePath(value) === targetNormalized;
}

/** Collects all PIDs belonging to the launched root process tree or matching its isolated userDataDir. */
export function collectProcessTreePids(processes, rootPid, userDataDir) {
  const list = Array.isArray(processes) ? processes : [];
  const childrenByParent = new Map();
  const targetDir = userDataDir ? normalizeComparablePath(userDataDir) : "";
  const selected = new Set();
  const queue = [];

  for (const proc of list) {
    const pid = Number(proc?.pid);
    const parentPid = Number(proc?.parentPid);
    if (!Number.isInteger(pid) || pid <= 0) continue;
    if (Number.isInteger(parentPid) && parentPid > 0) {
      if (!childrenByParent.has(parentPid)) childrenByParent.set(parentPid, []);
      childrenByParent.get(parentPid).push(pid);
    }
    if ((Number.isInteger(rootPid) && rootPid > 0 && pid === rootPid) || commandLineMatchesUserDataDir(proc?.commandLine, targetDir)) {
      if (!selected.has(pid)) {
        selected.add(pid);
        queue.push(pid);
      }
    }
  }

  while (queue.length > 0) {
    const current = queue.shift();
    for (const childPid of childrenByParent.get(current) ?? []) {
      if (!selected.has(childPid)) {
        selected.add(childPid);
        queue.push(childPid);
      }
    }
  }

  return [...selected].sort((a, b) => a - b);
}

export function parseCharacterStateFromClasses(pillClassName, miniAvatarClassName) {
  for (const token of String(pillClassName ?? "").split(/\s+/).filter(Boolean)) {
    if (token.startsWith("state-") && token !== "state-pill" && token !== "state-dot") {
      return token.slice("state-".length);
    }
  }
  for (const token of String(miniAvatarClassName ?? "").split(/\s+/).filter(Boolean)) {
    if (token.startsWith("avatar-") && token !== "avatar-mini") {
      return token.slice("avatar-".length);
    }
  }
  return "";
}

export function countWebglContextLossEvents(bridgeMessages = [], consoleErrors = []) {
  const lossPattern = /webgl.*lost|context lost/i;
  let contextLostCount = 0;
  let soakBridgeErrorCount = 0;

  for (const event of Array.isArray(bridgeMessages) ? bridgeMessages : []) {
    if (!event || event.type !== "kawaii:keshin:error") continue;
    const message = String(event.message ?? "");
    if (lossPattern.test(message)) {
      contextLostCount += 1;
    } else if (event.phase === "soak") {
      soakBridgeErrorCount += 1;
    }
  }
  for (const entry of Array.isArray(consoleErrors) ? consoleErrors : []) {
    if (lossPattern.test(String(entry?.text ?? ""))) {
      contextLostCount += 1;
    }
  }
  return { contextLostCount, soakBridgeErrorCount };
}

export function mergeSuiteDiagnostics(...sources) {
  const consoleErrors = [];
  const pageExceptions = [];
  const externalRequests = [];
  for (const source of sources) {
    if (!source) continue;
    if (Array.isArray(source.consoleErrors)) consoleErrors.push(...source.consoleErrors);
    if (Array.isArray(source.pageExceptions)) pageExceptions.push(...source.pageExceptions);
    if (Array.isArray(source.externalRequests)) externalRequests.push(...source.externalRequests);
  }
  return { consoleErrors, pageExceptions, externalRequests };
}

export function classifyShellTrayMatches(elements) {
  const taskbarMatches = [];
  const notifyMatches = [];
  for (const el of Array.isArray(elements) ? elements : []) {
    if (!el) continue;
    const isNotifyIcon = Boolean(el.inNotifyArea)
      || /^(?:SystemTray\.|NotifyIcon|ToolbarWindow32)/i.test(String(el.className ?? ""));
    if (isNotifyIcon) notifyMatches.push(el);
    else taskbarMatches.push(el);
  }
  return { taskbarMatches, notifyMatches };
}

export function evaluateE2eTransitions(observedStates, { hasPet = false } = {}) {
  const seen = new Set(observedStates);
  const issues = [];
  for (const required of ["thinking", "working", "awaiting-action"]) {
    if (!seen.has(required)) {
      issues.push(`Missing character state transition: ${required}`);
    }
  }
  if (!["done", "celebrating", "speaking"].some((state) => seen.has(state))) {
    issues.push("Missing character completion state transition (done/celebrating/speaking)");
  }
  if (hasPet) {
    for (const required of ["pet:thinking", "pet:working", "pet:awaiting-action"]) {
      if (!seen.has(required)) {
        issues.push(`Missing pet state transition: ${required}`);
      }
    }
  }
  return issues;
}

export function evaluateCompatUpstreamManifest(manifest) {
  const issues = [];
  const compatNotes = Array.isArray(manifest?.compatNotes) ? manifest.compatNotes : [];
  const hasHandsNote = compatNotes.some((n) => n.includes("hands"));
  const hasTwinNote = compatNotes.some((n) => n.includes("twin"));
  if (manifest?.dialect !== "upstream") {
    issues.push(`Expected upstream dialect, got ${manifest?.dialect}`);
  }
  if (manifest?.runtime !== "upstream") {
    issues.push(`Expected upstream runtime, got ${manifest?.runtime}`);
  }
  if (!hasHandsNote || !hasTwinNote) {
    issues.push(`Missing compat notes: ${JSON.stringify(compatNotes)}`);
  }
  return {
    dialect: manifest?.dialect,
    runtime: manifest?.runtime,
    compatNotes,
    issues,
  };
}

export async function sampleUntilProcessCountSettled(
  sampleFn,
  targetProcessCount,
  { maxWaitMs = 10_000, intervalMs = 1_000, sleepFn = sleep } = {},
) {
  let elapsedMs = 0;
  let sample = await sampleFn();
  while (
    Number.isFinite(targetProcessCount)
    && Number.isFinite(sample?.processCount)
    && sample.processCount > targetProcessCount
    && elapsedMs < maxWaitMs
  ) {
    const waitMs = Math.min(intervalMs, maxWaitMs - elapsedMs);
    await sleepFn(waitMs);
    elapsedMs += waitMs;
    sample = await sampleFn();
  }
  return sample;
}

// --- PNG helper (zero dependencies) ---

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buffer) {
  let c = 0xffffffff;
  for (let i = 0; i < buffer.length; i += 1) {
    c = CRC_TABLE[(c ^ buffer[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

export function createSolidPngBuffer(width = 64, height = 64, rgba = [120, 140, 230, 255]) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const rowSize = 1 + width * 4;
  const raw = Buffer.alloc(rowSize * height);
  for (let y = 0; y < height; y += 1) {
    const rowStart = y * rowSize;
    raw[rowStart] = 0;
    for (let x = 0; x < width; x += 1) {
      const px = rowStart + 1 + x * 4;
      raw[px] = rgba[0];
      raw[px + 1] = rgba[1];
      raw[px + 2] = rgba[2];
      raw[px + 3] = rgba[3];
    }
  }
  const idat = deflateSync(raw);
  return Buffer.concat([
    signature,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// --- RFC 6455 minimal WebSocket frame helpers ---

function encodeWsFrame(opcode, payloadBuffer = Buffer.alloc(0)) {
  const length = payloadBuffer.length;
  let header;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = length;
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | (opcode & 0x0f);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(length), 2);
  }
  return Buffer.concat([header, payloadBuffer]);
}

function attachWsDecoder(socket, onMessage, onClose) {
  let buffer = Buffer.alloc(0);
  let fragOpcode = null;
  let fragChunks = [];

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 2) {
      const first = buffer[0];
      const second = buffer[1];
      const fin = (first & 0x80) !== 0;
      const opcode = first & 0x0f;
      const masked = (second & 0x80) !== 0;
      let payloadLen = second & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (buffer.length < offset + 2) return;
        payloadLen = buffer.readUInt16BE(offset);
        offset += 2;
      } else if (payloadLen === 127) {
        if (buffer.length < offset + 8) return;
        const bigLen = buffer.readBigUInt64BE(offset);
        if (bigLen > BigInt(64 * 1024 * 1024)) {
          socket.destroy();
          return;
        }
        payloadLen = Number(bigLen);
        offset += 8;
      }

      const maskBytes = masked ? 4 : 0;
      if (buffer.length < offset + maskBytes + payloadLen) return;

      let payload = buffer.subarray(offset + maskBytes, offset + maskBytes + payloadLen);
      if (masked) {
        const mask = buffer.subarray(offset, offset + 4);
        const unmasked = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          unmasked[i] = payload[i] ^ mask[i & 3];
        }
        payload = unmasked;
      }
      buffer = buffer.subarray(offset + maskBytes + payloadLen);

      if (opcode === 0x08) {
        try { socket.write(encodeWsFrame(0x08)); } catch { /* ignore */ }
        socket.end();
        onClose();
        return;
      }
      if (opcode === 0x09) {
        try { socket.write(encodeWsFrame(0x0a, payload)); } catch { /* ignore */ }
        continue;
      }
      if (opcode === 0x0a) continue;

      if (opcode === 0x00) {
        fragChunks.push(payload);
        if (fin && fragOpcode === 0x01) {
          onMessage(Buffer.concat(fragChunks).toString("utf8"));
          fragOpcode = null;
          fragChunks = [];
        }
      } else if (fin && opcode === 0x01) {
        onMessage(payload.toString("utf8"));
      } else if (!fin && opcode === 0x01) {
        fragOpcode = opcode;
        fragChunks = [payload];
      }
    }
  });

  socket.on("close", onClose);
  socket.on("error", onClose);
}

export async function createMockHermesGateway(options = {}) {
  const stepDelayMs = options.stepDelayMs ?? 700;
  const replyText = options.replyText ?? "Mock verification reply complete.";
  const samplePngDataUrl = `data:image/png;base64,${createSolidPngBuffer(8, 8).toString("base64")}`;

  const history = [];
  let nextRowId = 1;
  const recorded = {
    requests: [],
    images: [],
    files: [],
    prompts: [],
    approvals: [],
    httpRequests: [],
  };
  const sockets = new Set();
  let pendingApproval = null;

  function sendJson(socket, frame) {
    if (socket.destroyed || !socket.writable) return;
    socket.write(encodeWsFrame(0x01, Buffer.from(JSON.stringify(frame), "utf8")));
  }

  function broadcastEvent(type, payload = {}, sessionId = "live-verify-1") {
    const frame = {
      jsonrpc: "2.0",
      method: "event",
      params: { type, session_id: sessionId, payload },
    };
    for (const socket of sockets) sendJson(socket, frame);
  }

  function handleTurnTimeline(turnIndex) {
    const turnId = `turn-${turnIndex}`;
    const approvalId = `apr-verify-${turnIndex}`;
    const toolId = `tool-${turnIndex}`;
    pendingApproval = { approvalId, toolId, resolved: false };

    setTimeout(() => {
      broadcastEvent("message.start", { turn_id: turnId });
      broadcastEvent("reasoning.delta", { text: "Analyzing attachment and request..." });
    }, 50);

    setTimeout(() => {
      broadcastEvent("tool.start", { tool_id: toolId, name: "mock_inspect", context: "verifying" });
    }, 50 + stepDelayMs);

    setTimeout(() => {
      broadcastEvent("approval.request", {
        request_id: approvalId,
        command: "echo release-verify",
        choices: ["once", "deny"],
        description: "Mock verification approval",
      });
    }, 50 + stepDelayMs * 2);
  }

  function completeApprovedTurn(approvalId, choice) {
    const current = pendingApproval;
    if (!current || current.approvalId !== approvalId || current.resolved) return false;
    current.resolved = true;
    recorded.approvals.push({ approvalId, choice });

    setTimeout(() => {
      broadcastEvent("tool.complete", {
        tool_id: current.toolId,
        name: "mock_inspect",
        duration_s: 0.2,
        result: JSON.stringify({ ok: true, choice }),
        is_error: false,
      });
      broadcastEvent("message.delta", { text: replyText });
    }, 80);

    setTimeout(() => {
      const rowId = nextRowId++;
      history.push({ role: "assistant", text: replyText, row_id: rowId });
      broadcastEvent("message.complete", {
        status: "complete",
        text: replyText,
        persisted_turn: { assistant_row_id: rowId },
      });
    }, 80 + Math.max(120, Math.round(stepDelayMs * 0.7)));
    return true;
  }

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    recorded.httpRequests.push({ method: req.method, path: url.pathname });
    const replyJson = (status, body) => {
      res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(body));
    };

    if (req.method === "GET" && url.pathname === "/api/status") {
      replyJson(200, { auth_required: true, version: "0.23.4-mock" });
      return;
    }
    if (req.method === "POST" && url.pathname === "/api/auth/ws-ticket") {
      replyJson(200, { ticket: "mock-verify-ticket" });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/profiles/sessions") {
      replyJson(200, {
        sessions: [
          {
            id: "stored-verify-1",
            title: "Release Verify",
            message_count: history.length,
            last_active: Math.floor(Date.now() / 1000),
          },
        ],
      });
      return;
    }
    if (req.method === "GET" && url.pathname === "/api/fs/read-data-url") {
      replyJson(200, { dataUrl: samplePngDataUrl });
      return;
    }
    replyJson(404, { error: "not_found" });
  });

  server.on("upgrade", (req, socket) => {
    const key = req.headers["sec-websocket-key"];
    if (typeof key !== "string" || !key) {
      socket.destroy();
      return;
    }
    const accept = createHash("sha1").update(key + WS_GUID).digest("base64");
    socket.write(
      [
        "HTTP/1.1 101 Switching Protocols",
        "Upgrade: websocket",
        "Connection: Upgrade",
        `Sec-WebSocket-Accept: ${accept}`,
        "",
        "",
      ].join("\r\n"),
    );
    sockets.add(socket);

    sendJson(socket, {
      jsonrpc: "2.0",
      method: "event",
      params: { type: "gateway.ready", payload: { session_authority: false } },
    });

    const cleanup = () => { sockets.delete(socket); };
    attachWsDecoder(socket, (rawText) => {
      let msg;
      try { msg = JSON.parse(rawText); } catch { return; }
      if (!msg || typeof msg !== "object" || typeof msg.method !== "string") return;
      const params = msg.params && typeof msg.params === "object" ? msg.params : {};
      recorded.requests.push({ method: msg.method, params });

      const respond = (result) => {
        if (Object.hasOwn(msg, "id")) sendJson(socket, { jsonrpc: "2.0", id: msg.id, result });
      };
      const fail = (code, message) => {
        if (Object.hasOwn(msg, "id")) sendJson(socket, { jsonrpc: "2.0", id: msg.id, error: { code, message } });
      };

      switch (msg.method) {
        case "gateway.ping":
          respond({ pong: true });
          break;
        case "client.capabilities":
          respond({ ok: true });
          break;
        case "session.create":
        case "session.resume":
          respond({
            session_id: "live-verify-1",
            stored_session_id: "stored-verify-1",
            running: false,
            pending_approval: null,
            pending_clarify: null,
            messages: history,
            info: { stored_session_id: "stored-verify-1", model: "mock/free-local", running: false },
          });
          break;
        case "session.history":
          respond({ session_id: "live-verify-1", messages: history });
          break;
        case "session.list":
          respond({
            sessions: [
              {
                id: "stored-verify-1",
                title: "Release Verify",
                message_count: history.length,
                last_active: Math.floor(Date.now() / 1000),
              },
            ],
          });
          break;
        case "session.active_list":
          respond({ sessions: [] });
          break;
        case "model.options":
          respond({
            current_model: "mock/free-local",
            current_provider: "mock",
            models: [{ id: "mock/free-local", provider: "mock", label: "Mock Free Local" }],
          });
          break;
        case "config.get":
          respond({ value: null });
          break;
        case "usage.bars":
          respond({ bars: [] });
          break;
        case "skills.list":
          respond({ skills: [] });
          break;
        case "subagent.list":
          respond({ subagents: [], delegations: [] });
          break;
        case "image.attach_bytes": {
          const filename = String(params.filename ?? "image.png");
          recorded.images.push({ filename, length: String(params.content_base64 ?? "").length });
          respond({ attached: true, path: `/mock/images/${filename}`, mime: "image/png" });
          break;
        }
        case "file.attach": {
          const name = String(params.name ?? "file.txt");
          recorded.files.push({ name, hasDataUrl: Boolean(params.data_url), hasPath: Boolean(params.path) });
          respond({ attached: true, ref_text: `[File attached: ${name}]` });
          break;
        }
        case "prompt.submit": {
          const text = String(params.text ?? "");
          const rowId = nextRowId++;
          history.push({ role: "user", text, row_id: rowId });
          recorded.prompts.push({ text, rowId });
          respond({ status: "streaming", user_row_id: rowId });
          handleTurnTimeline(recorded.prompts.length);
          break;
        }
        case "approval.respond": {
          const approvalId = String(params.request_id ?? "");
          const choice = String(params.choice ?? "deny");
          const ok = completeApprovedTurn(approvalId, choice);
          respond({ resolved: ok });
          break;
        }
        default:
          fail(-32601, `Unsupported mock method: ${msg.method}`);
      }
    }, cleanup);
  });

  await new Promise((resolvePromise) => server.listen(0, "127.0.0.1", resolvePromise));
  const address = server.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  return {
    baseUrl,
    recorded,
    async close() {
      for (const socket of sockets) socket.destroy();
      sockets.clear();
      await new Promise((resolvePromise) => server.close(() => resolvePromise()));
    },
  };
}

// --- Static Squirrel + bundle verification ---

async function readPeVersionInfo(filePath) {
  if (process.platform !== "win32") return undefined;
  const escaped = filePath.replace(/'/g, "''");
  const { stdout } = await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `$vi = (Get-Item -LiteralPath '${escaped}').VersionInfo; [PSCustomObject]@{ FileVersion = $vi.FileVersion; ProductVersion = $vi.ProductVersion; ProductName = $vi.ProductName } | ConvertTo-Json -Compress`,
    ],
    { timeout: 15_000 },
  );
  return JSON.parse(stdout.trim());
}

function inspectPeHeader(filePath) {
  const buf = readFileSync(filePath);
  const hasMz = buf.length >= 0x40 && buf[0] === 0x4d && buf[1] === 0x5a;
  let isPe64 = false;
  let isValidPe = false;
  let machine = null;
  if (hasMz) {
    const peOffset = buf.readUInt32LE(0x3c);
    if (peOffset + 6 <= buf.length && buf.subarray(peOffset, peOffset + 4).toString("ascii") === "PE\0\0") {
      machine = buf.readUInt16LE(peOffset + 4);
      isPe64 = machine === 0x8664;
      // Squirrel.Windows Setup.exe bootstrapper is PE32 (0x14c) carrying an x64 nupkg payload.
      isValidPe = machine === 0x14c || machine === 0x8664;
    }
  }
  const arch = machine === 0x8664 ? "x64" : machine === 0x14c ? "x86" : null;
  const zipSig = Buffer.from([0x50, 0x4b, 0x03, 0x04]);
  const firstZipOffset = buf.indexOf(zipSig);
  const nupkgMatch = buf.toString("latin1").match(/kawaii_agent-(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)-full\.nupkg/i);
  const releasesMatch = buf.toString("latin1").match(/([0-9a-f]{40})\s+kawaii_agent-(\d+\.\d+\.\d+(?:-[A-Za-z0-9.]+)?)-full\.nupkg/i);
  return {
    sizeBytes: buf.length,
    hasMz,
    isValidPe,
    isPe64,
    arch,
    machine: machine !== null ? `0x${machine.toString(16)}` : null,
    embeddedZipOffset: firstZipOffset >= 0 ? firstZipOffset : null,
    nupkgName: nupkgMatch ? nupkgMatch[0] : null,
    nupkgVersion: nupkgMatch ? nupkgMatch[1] : null,
    releasesEntryFound: Boolean(releasesMatch),
  };
}

export async function verifySquirrelStatic({ exePath, setupPath, prevSetupPath, minSetupBytes = 10 * 1024 * 1024 }) {
  const issues = [];
  const bundleDir = dirname(exePath);
  const resourcesDir = join(bundleDir, "resources");
  const requiredFiles = [
    join(resourcesDir, "app.asar"),
    join(resourcesDir, "LICENSE"),
    join(resourcesDir, "ASSET_LICENSE.md"),
    join(resourcesDir, "THIRD_PARTY_NOTICES.md"),
    join(resourcesDir, "keshin2d-unlimited", "MANIFEST.json"),
    join(resourcesDir, "keshin2d-upstream", "MANIFEST.json"),
    join(resourcesDir, "keshin-host", "host.html"),
    join(resourcesDir, "builtin-avatars", "charlotte-chibi", "model.json"),
  ];
  const bundleFiles = {};
  for (const file of requiredFiles) {
    const present = existsSync(file);
    bundleFiles[file.slice(bundleDir.length + 1).replace(/\\/g, "/")] = present
      ? { exists: true, sizeBytes: statSync(file).size }
      : { exists: false };
    if (!present) issues.push(`Missing bundle resource: ${file}`);
  }

  let exeVersion = null;
  let exeHeader = null;
  if (existsSync(exePath)) {
    exeHeader = inspectPeHeader(exePath);
    if (exeHeader.sizeBytes >= 64 && (!exeHeader.hasMz || !exeHeader.isPe64)) {
      issues.push("Main executable is not a valid PE64 executable");
    }
    try {
      exeVersion = await readPeVersionInfo(exePath);
    } catch (error) {
      issues.push(`Failed to read exe version info: ${error.message}`);
    }
  } else {
    issues.push(`Missing executable: ${exePath}`);
  }

  let setup = null;
  if (setupPath) {
    if (!existsSync(setupPath)) {
      issues.push(`Missing setup installer: ${setupPath}`);
    } else {
      const header = inspectPeHeader(setupPath);
      let versionInfo = null;
      try {
        versionInfo = await readPeVersionInfo(setupPath);
      } catch (error) {
        issues.push(`Failed to read setup version info: ${error.message}`);
      }
      setup = { ...header, versionInfo };
      if (header.sizeBytes < minSetupBytes) issues.push(`Setup size below minimum (${header.sizeBytes} < ${minSetupBytes})`);
      if (!header.hasMz || !header.isValidPe) issues.push("Setup is not a valid PE executable (expected x86 or x64)");
      if (header.embeddedZipOffset === null) issues.push("Setup does not contain an embedded ZIP/nupkg signature");
    }
  }

  let prevSetup = null;
  let upgradeMonotonic = null;
  if (prevSetupPath && setup) {
    if (!existsSync(prevSetupPath)) {
      issues.push(`Missing previous setup installer: ${prevSetupPath}`);
    } else {
      const header = inspectPeHeader(prevSetupPath);
      let versionInfo = null;
      try {
        versionInfo = await readPeVersionInfo(prevSetupPath);
      } catch (error) {
        issues.push(`Failed to read previous setup version info: ${error.message}`);
      }
      prevSetup = { ...header, versionInfo };
      const prevVer = header.nupkgVersion || versionInfo?.ProductVersion || versionInfo?.FileVersion;
      const currVer = setup.nupkgVersion || setup.versionInfo?.ProductVersion || setup.versionInfo?.FileVersion || exeVersion?.ProductVersion;
      if (prevVer && currVer) {
        try {
          upgradeMonotonic = compareSemver(prevVer, currVer) < 0;
          if (!upgradeMonotonic) issues.push(`Upgrade version is not monotonic: ${prevVer} -> ${currVer}`);
        } catch (error) {
          issues.push(error.message);
        }
      } else {
        issues.push("Could not extract both previous and current setup versions");
      }
    }
  }

  return {
    passed: issues.length === 0,
    exeVersion,
    bundleFiles,
    setup,
    prevSetup,
    upgradeMonotonic,
    liveUpgradeExecuted: false,
    issues,
  };
}

// --- CDP client (uses global WebSocket) ---

class CdpClient {
  constructor(wsUrl, label) {
    this.wsUrl = wsUrl;
    this.label = label;
    this.nextId = 0;
    this.pending = new Map();
    this.eventHandlers = new Map();
    this.consoleErrors = [];
    this.pageExceptions = [];
    this.externalRequests = [];
    this.closed = false;
  }

  async connect() {
    this.ws = new globalThis.WebSocket(this.wsUrl);
    await new Promise((resolvePromise, rejectPromise) => {
      const onOpen = () => {
        this.ws.removeEventListener("error", onErr);
        resolvePromise();
      };
      const onErr = () => {
        this.ws.removeEventListener("open", onOpen);
        rejectPromise(new Error(`ERR_CDP_CONNECT: failed to connect to ${this.label}`));
      };
      this.ws.addEventListener("open", onOpen, { once: true });
      this.ws.addEventListener("error", onErr, { once: true });
    });

    this.ws.addEventListener("message", (event) => {
      let msg;
      try { msg = JSON.parse(String(event.data)); } catch { return; }
      if (typeof msg.id === "number") {
        const entry = this.pending.get(msg.id);
        if (!entry) return;
        this.pending.delete(msg.id);
        if (msg.error) entry.reject(new Error(`ERR_CDP_RPC: ${msg.error.message || JSON.stringify(msg.error)}`));
        else entry.resolve(msg.result);
        return;
      }
      if (typeof msg.method === "string") {
        this.recordDiagnostics(msg.method, msg.params ?? {});
        const handlers = this.eventHandlers.get(msg.method);
        if (handlers) {
          for (const handler of handlers) handler(msg.params ?? {}, msg.sessionId);
        }
      }
    });

    this.ws.addEventListener("close", () => {
      this.closed = true;
      for (const entry of this.pending.values()) entry.reject(new Error(`ERR_CDP_CLOSED: ${this.label} closed`));
      this.pending.clear();
    });

    await this.send("Runtime.enable");
    await this.send("Page.enable");
    await this.send("Network.enable");
    await this.send("Log.enable");
  }

  recordDiagnostics(method, params) {
    if (method === "Runtime.consoleAPICalled" && params.type === "error") {
      const text = (params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" ");
      this.consoleErrors.push({ source: this.label, text: text.slice(0, 300) });
    } else if (method === "Runtime.exceptionThrown") {
      const desc = params.exceptionDetails?.exception?.description || params.exceptionDetails?.text || "unknown";
      this.pageExceptions.push({ source: this.label, text: String(desc).slice(0, 300) });
    } else if (method === "Log.entryAdded" && params.entry?.level === "error") {
      this.consoleErrors.push({ source: `${this.label}:log`, text: String(params.entry.text ?? "").slice(0, 300) });
    } else if (method === "Network.requestWillBeSent") {
      const reqUrl = params.request?.url ?? "";
      if (!isLocalOrInternalUrl(reqUrl)) {
        this.externalRequests.push({ source: this.label, url: reqUrl.slice(0, 300) });
      }
    }
  }

  on(method, handler) {
    if (!this.eventHandlers.has(method)) this.eventHandlers.set(method, new Set());
    this.eventHandlers.get(method).add(handler);
    return () => this.eventHandlers.get(method)?.delete(handler);
  }

  send(method, params = {}, sessionId = undefined) {
    if (this.closed) return Promise.reject(new Error(`ERR_CDP_CLOSED: ${this.label} closed`));
    const id = ++this.nextId;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        rejectPromise(new Error(`ERR_CDP_TIMEOUT: ${this.label} ${method}`));
      }, 20_000);
      this.pending.set(id, {
        resolve: (value) => { clearTimeout(timer); resolvePromise(value); },
        reject: (err) => { clearTimeout(timer); rejectPromise(err); },
      });
      const payload = sessionId ? { id, method, params, sessionId } : { id, method, params };
      this.ws.send(JSON.stringify(payload));
    });
  }

  async evaluate(expression, sessionId = undefined) {
    const result = await this.send(
      "Runtime.evaluate",
      { expression, returnByValue: true, awaitPromise: true },
      sessionId,
    );
    if (result.exceptionDetails) {
      throw new Error(`ERR_CDP_EVAL: ${result.exceptionDetails.text || "evaluation failed"}`);
    }
    return result.result?.value;
  }

  async screenshot(outPath) {
    const { data } = await this.send("Page.captureScreenshot", { format: "png" });
    writeFileSync(outPath, Buffer.from(data, "base64"));
  }

  close() {
    this.closed = true;
    try { this.ws?.close(); } catch { /* ignore */ }
  }
}

async function getFreePort() {
  const srv = http.createServer();
  await new Promise((resolvePromise) => srv.listen(0, "127.0.0.1", resolvePromise));
  const { port } = srv.address();
  await new Promise((resolvePromise) => srv.close(resolvePromise));
  return port;
}

async function listCdpTargets(port) {
  const res = await fetch(`http://127.0.0.1:${port}/json/list`);
  return res.json();
}

async function waitForTarget(port, predicate, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const targets = await listCdpTargets(port);
      const found = targets.find(predicate);
      if (found) return found;
    } catch { /* retry until CDP ready */ }
    await sleep(200);
  }
  throw new Error("ERR_CDP_TARGET_TIMEOUT: target did not appear");
}

function createCompatUpstreamPack(userDataDir) {
  const packDir = join(userDataDir, "avatars", "compat-upstream-test");
  const partsDir = join(packDir, "parts");
  mkdirSync(partsDir, { recursive: true });
  writeFileSync(join(partsDir, "base.png"), createSolidPngBuffer(64, 64, [150, 175, 240, 255]));
  const model = {
    name: "Compat Upstream Test",
    size: [64, 64],
    hands: {},
    twin: {},
    faceExprs: {
      "にこ": { eyeSmile: 1, mouth: "にこ" },
    },
    curves: {
      face: {},
      mouth: {},
      eyeR: {},
      eyeL: {},
    },
    keyEye: {},
    keyMouth: {},
    layers: [
      { name: "body", path: "上半身", src: "base.png", x: 0, y: 0, w: 64, h: 64 },
    ],
  };
  writeFileSync(join(packDir, "model.json"), JSON.stringify(model, null, 2), "utf8");
}

async function listSpawnedProcessPids(rootPid, userDataDir) {
  if (process.platform !== "win32") return [];
  const { stdout } = await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      "Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, CommandLine | ConvertTo-Json -Compress",
    ],
    { timeout: 15_000, maxBuffer: 16 * 1024 * 1024 },
  );
  const parsed = JSON.parse(stdout.trim() || "[]");
  const rows = (Array.isArray(parsed) ? parsed : [parsed]).map((row) => ({
    pid: row?.ProcessId,
    parentPid: row?.ParentProcessId,
    commandLine: row?.CommandLine,
  }));
  return collectProcessTreePids(rows, rootPid, userDataDir);
}

async function stopSpawnedProcessTree(rootPid, userDataDir) {
  if (process.platform !== "win32") return;
  const pids = await listSpawnedProcessPids(rootPid, userDataDir).catch(() => []);
  if (pids.length === 0) return;
  const pidList = pids.join(",");
  await execFileAsync(
    "powershell.exe",
    [
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      `foreach ($p in @(${pidList})) { Stop-Process -Id $p -Force -ErrorAction SilentlyContinue }`,
    ],
    { timeout: 15_000 },
  ).catch(() => undefined);
}

async function launchIsolatedApp(exePath, mockBaseUrl, userDataDir) {
  const cdpPort = await getFreePort();
  mkdirSync(userDataDir, { recursive: true });
  const settings = {
    connection: {
      baseUrl: mockBaseUrl,
      transport: "gateway",
      mode: "remote",
      routing: "pinned",
    },
    closeBehavior: "tray",
    alwaysOnTop: true,
    clickThrough: false,
    characterState: "idle",
    lockCurrentSessionModel: false,
    companionDetached: false,
    windowBounds: { width: 420, height: 680 },
    petWindowBounds: { width: 220, height: 260 },
  };
  writeFileSync(join(userDataDir, "settings.json"), JSON.stringify(settings, null, 2), "utf8");
  createCompatUpstreamPack(userDataDir);

  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;

  const child = spawn(
    exePath,
    [`--remote-debugging-port=${cdpPort}`, `--user-data-dir=${userDataDir}`],
    { env, stdio: "ignore", detached: false },
  );

  return { child, cdpPort };
}

// --- Windows UIA / Win32 inspection helpers ---

async function inspectWindowsTrayAndVisibility(rootPid) {
  const script = `
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class WinVis {
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hWnd);
}
"@
$procs = Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -eq ${rootPid} -or $_.ParentProcessId -eq ${rootPid} }
$procObj = Get-Process -Id ${rootPid} -ErrorAction SilentlyContinue
$hwnd = if ($procObj) { $procObj.MainWindowHandle } else { [IntPtr]::Zero }
$mainVisible = if ($hwnd -ne [IntPtr]::Zero) { [WinVis]::IsWindowVisible($hwnd) } else { $false }

$root = [System.Windows.Automation.AutomationElement]::RootElement
$nameCond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, "Shell_TrayWnd")
$trayBar = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $nameCond)
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$shellTrayMatches = @()
$trayMatches = @()
if ($trayBar) {
  $all = $trayBar.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($el in $all) {
    $n = $el.Current.Name
    if ($n -like "*Kawaii Agent*") {
      $inNotifyArea = $false
      $cursor = $el
      for ($depth = 0; $depth -lt 6 -and $cursor -ne $null; $depth++) {
        $cls = [string]$cursor.Current.ClassName
        if ($cls -match '^(TrayNotifyWnd|ToolbarWindow32|SystemTray|NotificationArea)') {
          $inNotifyArea = $true
          break
        }
        $cursor = $walker.GetParent($cursor)
      }
      $shellTrayMatches += [PSCustomObject]@{ name = $n; controlType = $el.Current.ControlType.ProgrammaticName; className = $el.Current.ClassName; inNotifyArea = $inNotifyArea }
    }
  }
}
$overflowClasses = @("TopLevelWindowForOverflowXamlIsland", "NotifyIconOverflowWindow")
foreach ($cls in $overflowClasses) {
  $cond = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, $cls)
  $win = $root.FindFirst([System.Windows.Automation.TreeScope]::Children, $cond)
  if ($win) {
    $all = $win.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition)
    foreach ($el in $all) {
      $n = $el.Current.Name
      if ($n -like "*Kawaii Agent*") {
        $trayMatches += [PSCustomObject]@{ host = $cls; name = $n; controlType = $el.Current.ControlType.ProgrammaticName }
      }
    }
  }
}
[PSCustomObject]@{
  alive = [bool]$procObj
  processCount = @($procs).Count
  mainWindowHandle = $hwnd.ToInt64()
  mainWindowVisible = $mainVisible
  shellTrayMatches = $shellTrayMatches
  overflowMatches = $trayMatches
} | ConvertTo-Json -Depth 5 -Compress
`;
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 20_000 });
  const raw = JSON.parse(stdout.trim());
  const rawShellMatches = Array.isArray(raw.shellTrayMatches)
    ? raw.shellTrayMatches
    : raw.shellTrayMatches
      ? [raw.shellTrayMatches]
      : [];
  const rawOverflowMatches = Array.isArray(raw.overflowMatches)
    ? raw.overflowMatches
    : raw.overflowMatches
      ? [raw.overflowMatches]
      : [];
  const { taskbarMatches, notifyMatches } = classifyShellTrayMatches(rawShellMatches);
  return {
    alive: raw.alive,
    processCount: raw.processCount,
    mainWindowHandle: raw.mainWindowHandle,
    mainWindowVisible: raw.mainWindowVisible,
    taskbarMatches,
    notifyMatches,
    overflowMatches: rawOverflowMatches,
  };
}

async function sampleProcessGpuMetrics(rootPid, userDataDir) {
  const pids = await listSpawnedProcessPids(rootPid, userDataDir);
  if (pids.length === 0) {
    return {
      ts: Date.now(),
      processCount: 0,
      ramMb: 0,
      gpuDedicatedMb: 0,
      gpuSharedMb: 0,
      gpuUtilPct: 0,
    };
  }
  const pidList = pids.join(",");
  const script = `
$pids = @(${pidList})
$ramBytes = 0L
foreach ($p in $pids) {
  $proc = Get-Process -Id $p -ErrorAction SilentlyContinue
  if ($proc) { $ramBytes += $proc.WorkingSet64 }
}
$pidRegex = 'pid_(' + ($pids -join '|') + ')_'
$gpuDedBytes = 0.0
$gpuSharedBytes = 0.0
$gpuUtilPct = 0.0
try {
  $ded = (Get-Counter '\\GPU Process Memory(*)\\Dedicated Usage' -ErrorAction SilentlyContinue).CounterSamples
  foreach ($s in $ded) { if ($s.InstanceName -match $pidRegex) { $gpuDedBytes += [double]$s.CookedValue } }
} catch {}
try {
  $sh = (Get-Counter '\\GPU Process Memory(*)\\Shared Usage' -ErrorAction SilentlyContinue).CounterSamples
  foreach ($s in $sh) { if ($s.InstanceName -match $pidRegex) { $gpuSharedBytes += [double]$s.CookedValue } }
} catch {}
try {
  $ut = (Get-Counter '\\GPU Engine(*)\\Utilization Percentage' -ErrorAction SilentlyContinue).CounterSamples
  foreach ($s in $ut) { if ($s.InstanceName -match $pidRegex) { $gpuUtilPct += [double]$s.CookedValue } }
} catch {}
[PSCustomObject]@{
  ts = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  processCount = $pids.Count
  ramMb = [Math]::Round($ramBytes / 1MB, 2)
  gpuDedicatedMb = [Math]::Round($gpuDedBytes / 1MB, 2)
  gpuSharedMb = [Math]::Round($gpuSharedBytes / 1MB, 2)
  gpuUtilPct = [Math]::Round($gpuUtilPct, 2)
} | ConvertTo-Json -Compress
`;
  const { stdout } = await execFileAsync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { timeout: 20_000 });
  return JSON.parse(stdout.trim());
}

// --- Module runners ---

async function runWindowsTrayModule(rootPid, charCdp) {
  if (process.platform !== "win32") return { skipped: true, reason: "non-win32" };
  const initial = await inspectWindowsTrayAndVisibility(rootPid);
  await charCdp.evaluate("window.agentClient.closeCurrentWindow()");
  await sleep(600);
  const afterClose = await inspectWindowsTrayAndVisibility(rootPid);
  await charCdp.evaluate("window.agentClient.showCharacterWindow()");
  await sleep(600);
  const afterRestore = await inspectWindowsTrayAndVisibility(rootPid);

  const passed = Boolean(
    initial.alive
    && initial.mainWindowVisible
    && initial.taskbarMatches.length >= 1
    && afterClose.alive
    && !afterClose.mainWindowVisible
    && afterRestore.alive
    && afterRestore.mainWindowVisible,
  );
  return {
    passed,
    initial,
    afterClose,
    afterRestore,
    note:
      afterClose.overflowMatches.length === 0 && afterClose.taskbarMatches.length === 0
        ? "Windows 11 overflow tray icons are hidden inside the collapsed overflow flyout unless opened."
        : undefined,
  };
}

async function waitForKeshinReady(cdp, cdpPort, packHint = "avatar://keshin/", timeoutMs = 15_000) {
  const deadline = Date.now() + timeoutMs;
  let frameState = { timedOut: true };
  let fallbackSince = 0;
  while (Date.now() < deadline) {
    const state = await cdp.evaluate(`(() => {
      const f = document.querySelector("iframe.avatar-keshin-frame");
      if (!f) return { hasFrame: false, hasImg: Boolean(document.querySelector(".avatar-image")) };
      return { hasFrame: true, loading: f.classList.contains("avatar-keshin-frame-loading"), src: f.getAttribute("src") };
    })()`);
    if (state?.hasFrame && !state.loading) {
      frameState = state;
      break;
    }
    if (state && !state.hasFrame && state.hasImg) {
      if (!fallbackSince) fallbackSince = Date.now();
      if (Date.now() - fallbackSince >= 1500) {
        return { hasFrame: false, fallbackRendered: true };
      }
    } else {
      fallbackSince = 0;
    }
    await sleep(250);
  }
  if (!frameState.hasFrame || frameState.loading) return frameState;

  if (cdpPort) {
    const iframeDeadline = Math.max(Date.now() + 2000, deadline);
    while (Date.now() < iframeDeadline) {
      let iframeTarget;
      try {
        const targets = await listCdpTargets(cdpPort);
        iframeTarget = targets.find(
          (t) => t.type === "iframe"
            && typeof t.url === "string"
            && t.url.startsWith("avatar://keshin/")
            && (!packHint || t.url.includes(packHint)),
        );
      } catch { /* retry */ }
      if (iframeTarget?.webSocketDebuggerUrl) {
        const iframeCdp = new CdpClient(iframeTarget.webSocketDebuggerUrl, "keshin-ready");
        try {
          await iframeCdp.connect();
          const canvasReady = await iframeCdp.evaluate(`new Promise((resolve) => {
            const deadline = performance.now() + 5000;
            function check() {
              const view = document.getElementById("view");
              const exprCount = document.querySelectorAll("#exprs button[data-name]").length;
              if ((view && view.width > 0 && view.height > 0) && exprCount > 0) {
                requestAnimationFrame(() => requestAnimationFrame(() => resolve({ ok: true, width: view.width, height: view.height, exprCount })));
                return;
              }
              if (performance.now() >= deadline) {
                resolve({ ok: false, width: view ? view.width : 0, height: view ? view.height : 0, exprCount });
                return;
              }
              setTimeout(check, 100);
            }
            check();
          })`);
          await sleep(800);
          return { ...frameState, canvasReady };
        } catch {
          // Keep polling until deadline if iframe navigated mid-connect.
        } finally {
          iframeCdp.close();
        }
      }
      await sleep(200);
    }
  }
  await sleep(800);
  return frameState;
}

async function runCompatUpstreamCheck(charCdp, cdpPort, outDir) {
  const compatManifest = await charCdp.evaluate("window.agentClient.getAvatarManifest('compat-upstream-test')");
  const evaluated = evaluateCompatUpstreamManifest(compatManifest);
  const issues = [...evaluated.issues];

  await charCdp.evaluate("window.agentClient.selectAvatarPack('compat-upstream-test')");
  await sleep(400);
  const compatReady = await waitForKeshinReady(charCdp, cdpPort, "compat-upstream-test", 12_000);
  await sleep(400);
  await charCdp.screenshot(join(outDir, "01b-compat-upstream.png"));
  if ((!compatReady.hasFrame || compatReady.loading) && !compatReady.fallbackRendered) {
    issues.push("Upstream compat pack failed to render ready or fallback state");
  }

  await charCdp.evaluate("window.agentClient.selectAvatarPack(undefined)");
  await waitForKeshinReady(charCdp, cdpPort, "builtin%3Acharlotte-chibi", 12_000);

  return {
    compatCheck: {
      dialect: evaluated.dialect,
      runtime: evaluated.runtime,
      compatNotes: evaluated.compatNotes,
      ready: compatReady,
    },
    issues,
  };
}

async function runPetInputModule(rootPid, charCdp, cdpPort, outDir, tempFilesDir) {
  await charCdp.evaluate("window.agentClient.setCompanionDetached(true)");
  const petTarget = await waitForTarget(
    cdpPort,
    (t) => t.type === "page" && typeof t.url === "string" && t.url.includes("window=pet"),
    15_000,
  );
  const petCdp = new CdpClient(petTarget.webSocketDebuggerUrl, "pet");
  await petCdp.connect();
  const issues = [];

  try {
    const petKeshin = await waitForKeshinReady(petCdp, cdpPort, "builtin%3Acharlotte-chibi", 15_000);
    if (!petKeshin.hasFrame || petKeshin.loading) {
      issues.push("Pet Keshin iframe did not finish loading");
    }
    const petBox = await petCdp.evaluate("({ w: window.innerWidth, h: window.innerHeight, sx: window.screenX, sy: window.screenY })");
    const cx = Math.round(petBox.w / 2);
    const cy = Math.round(petBox.h / 2);

    // 1. Click (<4px) toggles character window visibility twice.
    // Check character document.hidden and taskbar buttons instead of Process.MainWindowHandle,
    // which may resolve to the pet HWND while detached.
    await petCdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: cx, y: cy, button: "left", buttons: 1, clickCount: 1 });
    await petCdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cx, y: cy, button: "left", buttons: 0, clickCount: 1 });
    await sleep(500);
    const firstHidden = await charCdp.evaluate("document.hidden");
    const afterFirstClick = await inspectWindowsTrayAndVisibility(rootPid);

    await petCdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: cx, y: cy, button: "left", buttons: 1, clickCount: 1 });
    await petCdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cx, y: cy, button: "left", buttons: 0, clickCount: 1 });
    await sleep(500);
    const secondHidden = await charCdp.evaluate("document.hidden");
    const afterSecondClick = await inspectWindowsTrayAndVisibility(rootPid);

    const firstTaskbarCount = afterFirstClick.taskbarMatches.length;
    const secondTaskbarCount = afterSecondClick.taskbarMatches.length;
    if (!firstHidden || firstTaskbarCount !== 0) {
      issues.push(`First pet click did not hide character window (hidden=${firstHidden}, taskbar=${firstTaskbarCount})`);
    }
    if (secondHidden || secondTaskbarCount < 1) {
      issues.push(`Second pet click did not restore character window (hidden=${secondHidden}, taskbar=${secondTaskbarCount})`);
    }

    // 2. Drag (>4px) triggers lifted state, moves window, then lands and returns to idle.
    // Observe state transitions via MutationObserver because CDP synthetic mouse input does not
    // hold OS button state across SetWindowPos, so Chromium emits lostpointercapture after the first move.
    const beforeDrag = await petCdp.evaluate("({ sx: window.screenX, sy: window.screenY })");
    await petCdp.evaluate(`(() => {
      const obsState = {
        sawLiftedClass: false,
        sawDataLifted: false,
        sawLandingClass: false,
        sawLandReaction: false,
      };
      const record = () => {
        const surf = document.querySelector(".pet-surface");
        const av = document.querySelector(".avatar");
        if (surf?.classList.contains("pet-lifted")) obsState.sawLiftedClass = true;
        if (av?.hasAttribute("data-lifted")) obsState.sawDataLifted = true;
        if (surf?.classList.contains("pet-landing")) obsState.sawLandingClass = true;
        if (av?.getAttribute("data-reaction") === "land") obsState.sawLandReaction = true;
      };
      record();
      const observer = new MutationObserver(record);
      observer.observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class", "data-lifted", "data-reaction"] });
      window.__petDragObserver = { obsState, observer };
    })()`);
    await petCdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: cx, y: cy, button: "left", buttons: 1, clickCount: 1 });
    for (let step = 1; step <= 4; step += 1) {
      await petCdp.send("Input.dispatchMouseEvent", {
        type: "mouseMoved",
        x: cx + step * 12,
        y: cy + step * 8,
        button: "left",
        buttons: 1,
      });
      await sleep(30);
    }
    const midDrag = await petCdp.evaluate(`({
      liftedClass: Boolean(document.querySelector(".pet-surface.pet-lifted")),
      dataLifted: Boolean(document.querySelector(".avatar[data-lifted]")),
      ariaLabel: document.querySelector(".pet-surface")?.getAttribute("aria-label") || ""
    })`);
    await petCdp.screenshot(join(outDir, "02-pet-lifted.png"));
    await petCdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cx + 48, y: cy + 32, button: "left", buttons: 0, clickCount: 1 });
    await sleep(120);
    const landing = await petCdp.evaluate(`({
      landingClass: Boolean(document.querySelector(".pet-surface.pet-landing")),
      reaction: document.querySelector(".avatar")?.getAttribute("data-reaction") || null,
      sx: window.screenX,
      sy: window.screenY
    })`);
    await sleep(600);
    const dragObs = await petCdp.evaluate(`(() => {
      const entry = window.__petDragObserver;
      entry?.observer?.disconnect();
      delete window.__petDragObserver;
      return entry?.obsState || null;
    })()`);
    const afterSettle = await petCdp.evaluate(`({
      liftedClass: Boolean(document.querySelector(".pet-surface.pet-lifted")),
      landingClass: Boolean(document.querySelector(".pet-surface.pet-landing"))
    })`);
    const movedDx = landing.sx - beforeDrag.sx;
    const movedDy = landing.sy - beforeDrag.sy;
    if (!dragObs?.sawLiftedClass || !dragObs?.sawDataLifted) issues.push("Pet drag did not enter lifted state");
    if (movedDx === 0 && movedDy === 0) issues.push("Pet drag did not move window coordinates");
    if (!dragObs?.sawLandingClass && !dragObs?.sawLandReaction && !landing.landingClass && landing.reaction !== "land") {
      issues.push("Pet release did not enter landing state");
    }
    if (afterSettle.liftedClass || afterSettle.landingClass) issues.push("Pet did not settle back to idle after landing");

    // 3. Context menu open and Escape dismiss.
    await petCdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: cx, y: cy, button: "right", buttons: 2, clickCount: 1 });
    await petCdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cx, y: cy, button: "right", buttons: 0, clickCount: 1 });
    await sleep(250);
    const menuOpened = await petCdp.evaluate("Boolean(document.querySelector('.pet-menu'))");
    await petCdp.send("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await petCdp.send("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await sleep(250);
    const menuClosed = await petCdp.evaluate("!document.querySelector('.pet-menu')");
    if (!menuOpened) issues.push("Pet context menu did not open on right click");
    if (!menuClosed) issues.push("Pet context menu did not close on Escape");

    // 4. Real CDP file drag-and-drop onto pet window.
    const tmpPng = join(tempFilesDir, "drop-sample.png");
    const tmpTxt = join(tempFilesDir, "drop-sample.txt");
    writeFileSync(tmpPng, createSolidPngBuffer(32, 32, [220, 120, 150, 255]));
    writeFileSync(tmpTxt, "hello release verify drop\n", "utf8");
    const dragData = { items: [], files: [tmpPng, tmpTxt], dragOperationsMask: 1 };
    await petCdp.send("Input.dispatchDragEvent", { type: "dragEnter", x: cx, y: cy, data: dragData });
    await sleep(80);
    await petCdp.send("Input.dispatchDragEvent", { type: "dragOver", x: cx, y: cy, data: dragData });
    await sleep(80);
    await petCdp.send("Input.dispatchDragEvent", { type: "drop", x: cx, y: cy, data: dragData });

    let attachChips = [];
    const chipDeadline = Date.now() + 5000;
    while (Date.now() < chipDeadline) {
      attachChips = await charCdp.evaluate(`Array.from(document.querySelectorAll('.attach-chips .attach-chip, .attach-chips button, .attach-chips [role="listitem"]')).map(el => el.textContent?.trim() || '').filter(Boolean)`);
      const chipCount = await charCdp.evaluate(`document.querySelectorAll('.attach-chips > *').length`);
      if (chipCount >= 2) break;
      await sleep(200);
    }
    const chipCount = await charCdp.evaluate(`document.querySelectorAll('.attach-chips > *').length`);
    const petNotice = await petCdp.evaluate(`document.querySelector('.pet-bubble-text')?.textContent || null`);
    if (chipCount < 2) {
      issues.push(`Pet file drop did not deliver 2 attachment chips (got ${chipCount}, notice=${petNotice})`);
    }

    return {
      passed: issues.length === 0,
      petCdp,
      petKeshin,
      clickToggle: {
        afterFirstHidden: Boolean(firstHidden && firstTaskbarCount === 0),
        afterSecondVisible: Boolean(!secondHidden && secondTaskbarCount >= 1),
        firstHidden,
        firstTaskbarCount,
        secondHidden,
        secondTaskbarCount,
      },
      drag: {
        before: beforeDrag,
        observed: dragObs,
        midDrag,
        landing,
        movedDelta: { dx: movedDx, dy: movedDy },
        afterSettle,
        note: "CDP synthetic mouse events do not hold OS button state across SetWindowPos, so Chromium emits lostpointercapture after the first move; continuous multi-frame physical drag hold should be distinguished from synthetic transitions.",
      },
      contextMenu: { opened: menuOpened, closedOnEscape: menuClosed },
      fileDrop: { chipCount, chipLabels: attachChips.slice(0, 6), petNotice },
      issues,
    };
  } catch (error) {
    petCdp.close();
    throw error;
  }
}

async function runMockE2eModule(charCdp, petCdp, mockGateway, outDir, compatResult) {
  const issues = [...(compatResult?.issues ?? [])];

  // Typing propagation to character avatar + pet window.
  await charCdp.evaluate("document.querySelector('.composer-card textarea')?.focus()");
  await charCdp.send("Input.insertText", { text: "Verify release E2E" });
  await sleep(300);
  const typingState = {
    charReaction: await charCdp.evaluate("document.querySelector('.avatar')?.getAttribute('data-reaction') || null"),
    petAria: petCdp ? await petCdp.evaluate("document.querySelector('.pet-surface')?.getAttribute('aria-label') || null") : null,
  };
  if (petCdp && !String(typingState.petAria).includes("입력 중")) {
    issues.push(`Typing state did not propagate to pet window (${typingState.petAria})`);
  }

  // 3. Submit message and observe thinking -> working -> awaiting-action -> approve -> done.
  const observedStates = new Set();
  const sampleState = async () => {
    const classes = await charCdp.evaluate(`({
      pill: document.querySelector('.state-pill')?.className || '',
      mini: document.querySelector('.avatar-mini')?.className || ''
    })`);
    const state = parseCharacterStateFromClasses(classes?.pill, classes?.mini);
    if (state) observedStates.add(state);
    return state;
  };
  const samplePetState = async () => {
    if (!petCdp) return;
    const petLabel = await petCdp.evaluate("document.querySelector('.pet-surface')?.getAttribute('aria-label') || ''");
    if (petLabel.includes("생각")) observedStates.add("pet:thinking");
    if (petLabel.includes("작업")) observedStates.add("pet:working");
    if (petLabel.includes("확인")) observedStates.add("pet:awaiting-action");
    if (petLabel.includes("완료")) observedStates.add("pet:done");
  };
  await charCdp.evaluate("document.querySelector('.composer-card')?.requestSubmit()");

  let approvalVisible = false;
  let replyVisible = false;
  const deadline = Date.now() + 20_000;
  let approved = false;

  while (Date.now() < deadline) {
    const st = await sampleState();
    await samplePetState();

    if (!approved && (st === "awaiting-action" || await charCdp.evaluate("Boolean(document.querySelector('.docked-action .primary-button'))"))) {
      approvalVisible = true;
      await sleep(200);
      await sampleState();
      await samplePetState();
      await charCdp.screenshot(join(outDir, "03-approval-card.png"));
      await charCdp.evaluate("document.querySelector('.docked-action .primary-button')?.click()");
      approved = true;
    }
    if (approved) {
      const hasReply = await charCdp.evaluate("document.body.innerText.includes('Mock verification reply complete.')");
      if (hasReply) {
        replyVisible = true;
        await sleep(350);
        await sampleState();
        await samplePetState();
        await charCdp.screenshot(join(outDir, "04-done-response.png"));
        break;
      }
    }
    await sleep(120);
  }

  if (!approvalVisible) issues.push("Docked approval card did not appear");
  if (!replyVisible) issues.push("Mock assistant completion text did not render");
  if (mockGateway.recorded.prompts.length < 1) issues.push("Mock gateway did not receive prompt.submit");
  if (mockGateway.recorded.approvals.length < 1) issues.push("Mock gateway did not receive approval.respond");
  issues.push(...evaluateE2eTransitions([...observedStates], { hasPet: Boolean(petCdp) }));

  await charCdp.evaluate("window.agentClient.setCompanionDetached(false)");
  await sleep(400);

  return {
    passed: issues.length === 0,
    compatCheck: compatResult?.compatCheck ?? null,
    typingState,
    observedStates: [...observedStates],
    approvalVisible,
    replyVisible,
    gatewayCounts: {
      prompts: mockGateway.recorded.prompts.length,
      images: mockGateway.recorded.images.length,
      files: mockGateway.recorded.files.length,
      approvals: mockGateway.recorded.approvals.length,
    },
    issues,
  };
}

function buildFpsMeasureExpression(durationMs) {
  return `new Promise((resolve) => {
    let frames = 0;
    let done = false;
    let rafId = 0;
    const start = performance.now();
    const finish = () => {
      if (done) return;
      done = true;
      if (rafId) cancelAnimationFrame(rafId);
      clearTimeout(timer);
      const elapsed = Math.max(1, performance.now() - start);
      resolve(Number(((frames * 1000) / elapsed).toFixed(2)));
    };
    const timer = setTimeout(finish, ${durationMs});
    function tick() {
      if (done) return;
      frames += 1;
      if (performance.now() - start >= ${durationMs}) finish();
      else rafId = requestAnimationFrame(tick);
    }
    rafId = requestAnimationFrame(tick);
  })`;
}

async function measureIframeFps(cdpPort, charCdp, durationMs = 2500) {
  const expr = buildFpsMeasureExpression(durationMs);
  let iframeTarget;
  try {
    const targets = await listCdpTargets(cdpPort);
    iframeTarget = targets.find((t) => t.type === "iframe" && typeof t.url === "string" && t.url.startsWith("avatar://keshin/"));
  } catch { /* fallback below */ }

  if (iframeTarget?.webSocketDebuggerUrl) {
    const iframeCdp = new CdpClient(iframeTarget.webSocketDebuggerUrl, "keshin-iframe");
    await iframeCdp.connect();
    try {
      return await iframeCdp.evaluate(expr);
    } finally {
      iframeCdp.close();
    }
  }

  // Fallback via Target.setAutoAttach on character page.
  let attachedSessionId;
  const off = charCdp.on("Target.attachedToTarget", (params) => {
    if (params.targetInfo?.url?.startsWith("avatar://keshin/")) {
      attachedSessionId = params.sessionId;
    }
  });
  await charCdp.send("Target.setAutoAttach", { autoAttach: true, waitForDebuggerOnStart: false, flatten: true });
  await sleep(300);
  off();
  if (!attachedSessionId) return null;
  return charCdp.evaluate(expr, attachedSessionId);
}

async function runGpuSoakModule(rootPid, userDataDir, cdpPort, charCdp, soakSeconds, packSwitches, collectDiagnostics) {
  // Always restore docked mode independently of E2E so CharacterStage owns the Keshin iframe.
  await charCdp.evaluate("window.agentClient.setCompanionDetached(false)");
  await sleep(400);

  await charCdp.evaluate(`(() => {
    const existing = window.__keshinSoakMonitor;
    if (existing?.listener) window.removeEventListener("message", existing.listener);
    const monitor = { phase: "init", events: [], listener: null };
    monitor.listener = (event) => {
      const data = event?.data;
      if (data && typeof data === "object" && data.type === "kawaii:keshin:error") {
        monitor.events.push({
          type: data.type,
          message: String(data.message ?? "").slice(0, 300),
          phase: monitor.phase,
        });
      }
    };
    window.addEventListener("message", monitor.listener);
    window.__keshinSoakMonitor = monitor;
  })()`);

  const setMonitorPhase = (phase) =>
    charCdp.evaluate(`if (window.__keshinSoakMonitor) window.__keshinSoakMonitor.phase = ${JSON.stringify(phase)};`);

  let bridgeMessages = [];
  const isReadyOk = (state) => Boolean(state?.hasFrame && !state.loading && state.canvasReady?.ok !== false);
  let builtinReady = false;
  let idleFps = null;
  let activeFps = null;
  let pausedHiddenFps = null;
  const samples = [];
  let preSwitch = null;
  let postSwitch = null;

  try {
    await charCdp.evaluate("window.agentClient.selectAvatarPack(undefined)");
    const initialReady = await waitForKeshinReady(charCdp, cdpPort, "builtin%3Acharlotte-chibi", 12_000);
    builtinReady = isReadyOk(initialReady);
    await sleep(400);

    // Measure idle FPS.
    idleFps = await measureIframeFps(cdpPort, charCdp, 2500);

    // Measure active FPS while typing state activates 60fps mode and pointer moves across the stage.
    await charCdp.evaluate(`(() => {
      const ta = document.querySelector('.composer-card textarea');
      if (ta) {
        ta.focus();
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        if (setter) setter.call(ta, 'active fps probe');
        else ta.value = 'active fps probe';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
    })()`);
    const activeStimulus = (async () => {
      for (let i = 0; i < 16; i += 1) {
        await charCdp.send("Input.dispatchMouseEvent", {
          type: "mouseMoved",
          x: 120 + (i % 5) * 30,
          y: 120 + (i % 4) * 20,
        }).catch(() => undefined);
        await sleep(140);
      }
    })();
    activeFps = await measureIframeFps(cdpPort, charCdp, 2500);
    await activeStimulus;
    await charCdp.evaluate(`(() => {
      const ta = document.querySelector('.composer-card textarea');
      if (ta) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set;
        if (setter) setter.call(ta, '');
        else ta.value = '';
        ta.dispatchEvent(new Event('input', { bubbles: true }));
        ta.blur();
      }
    })()`);
    await sleep(1600);

    // Measure paused FPS while window is hidden to tray.
    await charCdp.evaluate("window.agentClient.closeCurrentWindow()");
    await sleep(500);
    pausedHiddenFps = await measureIframeFps(cdpPort, charCdp, 2200);
    await charCdp.evaluate("window.agentClient.showCharacterWindow()");
    await sleep(500);

    // Long-running resource soak sampling.
    await setMonitorPhase("soak");
    const soakEnd = Date.now() + soakSeconds * 1000;
    while (Date.now() < soakEnd) {
      samples.push(await sampleProcessGpuMetrics(rootPid, userDataDir));
      await sleep(2000);
    }

    // Repeated avatar pack switching leak check.
    await setMonitorPhase("switch");
    preSwitch = await sampleProcessGpuMetrics(rootPid, userDataDir);
    const switchCycle = ["builtin:charlotte-chibi", "builtin:classic-2d", "compat-upstream-test", undefined];
    for (let i = 0; i < packSwitches; i += 1) {
      const targetPack = switchCycle[i % switchCycle.length];
      await charCdp.evaluate(`window.agentClient.selectAvatarPack(${targetPack === undefined ? "undefined" : JSON.stringify(targetPack)})`);
      if (targetPack === "builtin:classic-2d") {
        await sleep(300);
      } else {
        const hint = targetPack === "compat-upstream-test" ? "compat-upstream-test" : "builtin%3Acharlotte-chibi";
        const ready = await waitForKeshinReady(charCdp, cdpPort, hint, 12_000);
        if (targetPack !== "compat-upstream-test" && !isReadyOk(ready)) {
          builtinReady = false;
        }
        await sleep(200);
      }
    }
    await setMonitorPhase("final");
    await charCdp.evaluate("window.agentClient.selectAvatarPack(undefined)");
    const finalReady = await waitForKeshinReady(charCdp, cdpPort, "builtin%3Acharlotte-chibi", 12_000);
    if (!isReadyOk(finalReady)) builtinReady = false;
    await sleep(500);
    postSwitch = await sampleUntilProcessCountSettled(
      () => sampleProcessGpuMetrics(rootPid, userDataDir),
      preSwitch.processCount,
    );
  } finally {
    bridgeMessages = await charCdp.evaluate(`(() => {
      const monitor = window.__keshinSoakMonitor;
      if (monitor?.listener) window.removeEventListener("message", monitor.listener);
      const events = Array.isArray(monitor?.events) ? monitor.events : [];
      delete window.__keshinSoakMonitor;
      return events;
    })()`).catch(() => []);
  }

  const diag = collectDiagnostics();
  const { contextLostCount: webglContextLostCount, soakBridgeErrorCount } = countWebglContextLossEvents(
    bridgeMessages,
    diag.consoleErrors,
  );
  if (soakBridgeErrorCount > 0) builtinReady = false;

  const evaluation = evaluateSoakThresholds({
    idleFps,
    activeFps,
    pausedFps: pausedHiddenFps,
    builtinReady,
    requireFps: true,
    ramSeriesMb: samples.map((s) => s.ramMb),
    gpuDedicatedSeriesMb: samples.map((s) => s.gpuDedicatedMb),
    switchRamDeltaMb: Number((postSwitch.ramMb - preSwitch.ramMb).toFixed(2)),
    switchGpuDedicatedDeltaMb: Number((postSwitch.gpuDedicatedMb - preSwitch.gpuDedicatedMb).toFixed(2)),
    webglContextLostCount,
    consoleErrorsCount: diag.consoleErrors.length,
    pageExceptionsCount: diag.pageExceptions.length,
    externalRequestsCount: diag.externalRequests.length,
  });

  return {
    passed: evaluation.passed,
    builtinReady,
    fps: { idle: idleFps, active: activeFps, pausedHidden: pausedHiddenFps },
    soakSeconds,
    sampleCount: samples.length,
    ramMb: evaluation.ramSummary,
    gpuDedicatedMb: evaluation.gpuSummary,
    gpuSharedMb: summarizeNumericSeries(samples.map((s) => s.gpuSharedMb)),
    gpuUtilPct: summarizeNumericSeries(samples.map((s) => s.gpuUtilPct)),
    packSwitches: {
      count: packSwitches,
      preSwitch,
      postSwitch,
      ramDeltaMb: Number((postSwitch.ramMb - preSwitch.ramMb).toFixed(2)),
      gpuDedicatedDeltaMb: Number((postSwitch.gpuDedicatedMb - preSwitch.gpuDedicatedMb).toFixed(2)),
      webglContextLostCount,
      soakBridgeErrorCount,
      bridgeErrorCount: bridgeMessages.length,
    },
    checks: evaluation.checks,
  };
}

// --- Main orchestrator ---

export async function runVerificationSuite(opts) {
  const outDir = opts.out ?? mkdtempSync(join(tmpdir(), "kawaii-verify-out-"));
  mkdirSync(outDir, { recursive: true });
  const tempRoot = mkdtempSync(join(tmpdir(), "kawaii-verify-run-"));
  const userDataDir = join(tempRoot, "user-data");
  const tempFilesDir = join(tempRoot, "drop-files");
  mkdirSync(tempFilesDir, { recursive: true });

  const report = {
    startedAt: new Date().toISOString(),
    exe: opts.exe,
    outDir,
    platform: process.platform,
    skipped: [...opts.skip],
    modules: {},
    diagnostics: { consoleErrors: [], pageExceptions: [], externalRequests: [] },
    excluded: [
      "External paid model provider calls are excluded (zero-cost local mock Gateway used instead).",
      "Live Setup.exe installation is excluded unless --live-upgrade and --i-understand-localappdata are both specified.",
      "Full third-party upstream Keshin2D hands/twin artwork packs are excluded from the synthetic test fixture; runtime routing, compatNotes, and safe fallback rendering are verified.",
    ],
  };

  if (!opts.skip.has("squirrelStatic")) {
    report.modules.squirrelStatic = await verifySquirrelStatic({
      exePath: opts.exe,
      setupPath: opts.setup,
      prevSetupPath: opts.prevSetup,
    });
  }

  const needsApp = ["windowsTray", "petInput", "e2e", "gpuSoak"].some((m) => !opts.skip.has(m));
  if (needsApp) {
    const mockGateway = await createMockHermesGateway();
    let appProc;
    let charCdp;
    let petCdp;
    const archivedDiagnostics = { consoleErrors: [], pageExceptions: [], externalRequests: [] };
    const archiveDiagnostics = (client) => {
      if (!client) return;
      archivedDiagnostics.consoleErrors.push(...(client.consoleErrors ?? []));
      archivedDiagnostics.pageExceptions.push(...(client.pageExceptions ?? []));
      archivedDiagnostics.externalRequests.push(...(client.externalRequests ?? []));
    };
    const collectDiagnostics = () => mergeSuiteDiagnostics(archivedDiagnostics, charCdp, petCdp);

    try {
      appProc = await launchIsolatedApp(opts.exe, mockGateway.baseUrl, userDataDir);
      const charTarget = await waitForTarget(
        appProc.cdpPort,
        (t) => t.type === "page" && typeof t.url === "string" && (t.url.includes("window=character") || !t.url.includes("window=")),
        25_000,
      );
      charCdp = new CdpClient(charTarget.webSocketDebuggerUrl, "character");
      await charCdp.connect();

      // Wait until mock gateway connects and initial session is ready.
      const connDeadline = Date.now() + 20_000;
      let connected = false;
      while (Date.now() < connDeadline) {
        const state = await charCdp.evaluate("Boolean(document.querySelector('.composer-card textarea')) && !document.body.innerText.includes('연결하면 메시지를 보낼 수 있어요')");
        if (state) { connected = true; break; }
        await sleep(300);
      }
      await waitForKeshinReady(charCdp, appProc.cdpPort, "builtin%3Acharlotte-chibi", 15_000);
      await charCdp.screenshot(join(outDir, "01-initial.png"));
      report.initialConnected = connected;

      if (!opts.skip.has("windowsTray")) {
        report.modules.windowsTray = await runWindowsTrayModule(appProc.child.pid, charCdp);
      }

      // Run upstream compatibility pack check while docked so the main stage is mounted.
      let compatResult = null;
      if (!opts.skip.has("e2e")) {
        compatResult = await runCompatUpstreamCheck(charCdp, appProc.cdpPort, outDir);
      }

      if (!opts.skip.has("petInput")) {
        const petResult = await runPetInputModule(appProc.child.pid, charCdp, appProc.cdpPort, outDir, tempFilesDir);
        petCdp = petResult.petCdp;
        delete petResult.petCdp;
        report.modules.petInput = petResult;
      }

      if (!opts.skip.has("e2e")) {
        report.modules.e2e = await runMockE2eModule(charCdp, petCdp, mockGateway, outDir, compatResult);
      }

      if (!opts.skip.has("gpuSoak")) {
        if (petCdp) {
          archiveDiagnostics(petCdp);
          petCdp.close();
          petCdp = undefined;
        }
        report.modules.gpuSoak = await runGpuSoakModule(
          appProc.child.pid,
          userDataDir,
          appProc.cdpPort,
          charCdp,
          opts.soakSeconds,
          opts.packSwitches,
          collectDiagnostics,
        );
      }

      report.diagnostics = collectDiagnostics();
    } finally {
      petCdp?.close();
      charCdp?.close();
      try { appProc?.child?.kill(); } catch { /* ignore */ }
      await stopSpawnedProcessTree(appProc?.child?.pid, userDataDir);
      await mockGateway.close();
      rmSync(tempRoot, { recursive: true, force: true });
    }
  }

  report.finishedAt = new Date().toISOString();
  const moduleResults = Object.values(report.modules).filter((m) => !m?.skipped);
  report.passed = moduleResults.every((m) => m.passed === true)
    && report.diagnostics.consoleErrors.length === 0
    && report.diagnostics.pageExceptions.length === 0
    && report.diagnostics.externalRequests.length === 0;

  writeFileSync(join(outDir, "report.json"), JSON.stringify(report, null, 2), "utf8");
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log("Usage: node scripts/verify-desktop-release.mjs [--exe <path>] [--out <dir>] [--setup <path>] [--prev-setup <path>] [--soak-seconds <N>] [--pack-switches <N>] [--skip <csv>]");
  } else {
    runVerificationSuite(opts)
      .then((report) => {
        console.log(JSON.stringify({ passed: report.passed, outDir: report.outDir, modules: Object.fromEntries(Object.entries(report.modules).map(([k, v]) => [k, v.skipped ? "skipped" : v.passed])) }));
        process.exitCode = report.passed ? 0 : 1;
      })
      .catch((error) => {
        console.error(error.message);
        process.exitCode = 1;
      });
  }
}
