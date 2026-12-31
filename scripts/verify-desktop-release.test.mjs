import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  classifyShellTrayMatches,
  collectProcessTreePids,
  compareSemver,
  countWebglContextLossEvents,
  createMockHermesGateway,
  evaluateCompatUpstreamManifest,
  evaluateE2eTransitions,
  evaluateSoakThresholds,
  mergeSuiteDiagnostics,
  parseCharacterStateFromClasses,
  parseCliArgs,
  sampleUntilProcessCountSettled,
  summarizeNumericSeries,
  verifySquirrelStatic,
} from "./verify-desktop-release.mjs";

test("parseCliArgs parses valid flags and guards --live-upgrade", () => {
  const parsed = parseCliArgs([
    "--soak-seconds", "45",
    "--pack-switches", "6",
    "--skip", "windowsTray,gpuSoak",
  ]);
  assert.equal(parsed.soakSeconds, 45);
  assert.equal(parsed.packSwitches, 6);
  assert.deepEqual([...parsed.skip], ["windowsTray", "gpuSoak"]);
  assert.equal(parsed.liveUpgrade, false);

  assert.throws(() => parseCliArgs(["--live-upgrade"]), /ERR_VERIFY_LIVE_UPGRADE_GUARD/);
  assert.throws(() => parseCliArgs(["--soak-seconds", "5"]), /ERR_VERIFY_CLI_SOAK_RANGE/);
  assert.throws(() => parseCliArgs(["--pack-switches", "1"]), /ERR_VERIFY_CLI_SWITCH_RANGE/);
  assert.throws(() => parseCliArgs(["--skip", "unknown"]), /ERR_VERIFY_CLI_UNKNOWN_MODULE/);
});

test("compareSemver orders release versions accurately", () => {
  assert.equal(compareSemver("0.4.0", "0.5.0"), -1);
  assert.equal(compareSemver("v0.5.0", "0.5.0"), 0);
  assert.equal(compareSemver("0.5.1", "0.5.0"), 1);
  assert.equal(compareSemver("0.4.9", "0.10.0"), -1);
  assert.throws(() => compareSemver("bad", "0.5.0"), /ERR_VERIFY_INVALID_VERSION/);
});

test("summarizeNumericSeries and evaluateSoakThresholds compute stats and pass/fail", () => {
  const summary = summarizeNumericSeries([100, 110, 120, 130, 140]);
  assert.deepEqual(summary, {
    count: 5,
    min: 100,
    median: 120,
    p95: 140,
    max: 140,
    first: 100,
    last: 140,
    drift: 40,
  });

  const ok = evaluateSoakThresholds({
    idleFps: 30,
    activeFps: 45,
    pausedFps: 0,
    builtinReady: true,
    ramSeriesMb: [250, 260, 270],
    gpuDedicatedSeriesMb: [120, 125, 130],
    switchRamDeltaMb: 20,
    switchGpuDedicatedDeltaMb: 10,
  });
  assert.equal(ok.passed, true);

  const missingFps = evaluateSoakThresholds({
    idleFps: null,
    activeFps: null,
    pausedFps: null,
    builtinReady: false,
    ramSeriesMb: [250, 260],
    gpuDedicatedSeriesMb: [120, 125],
  });
  assert.equal(missingFps.passed, false);
  assert.equal(missingFps.checks.find((c) => c.name === "idleFps").ok, false);
  assert.equal(missingFps.checks.find((c) => c.name === "activeFps").ok, false);
  assert.equal(missingFps.checks.find((c) => c.name === "pausedFps").ok, false);
  assert.equal(missingFps.checks.find((c) => c.name === "builtinAvatarReady").ok, false);

  const fail = evaluateSoakThresholds({
    idleFps: 30,
    activeFps: 45,
    pausedFps: 15,
    ramSeriesMb: [250, 500],
    gpuDedicatedSeriesMb: [120, 300],
    webglContextLostCount: 1,
  });
  assert.equal(fail.passed, false);
  assert.equal(fail.checks.find((c) => c.name === "pausedFps").ok, false);
  assert.equal(fail.checks.find((c) => c.name === "soakRamDriftMb").ok, false);
  assert.equal(fail.checks.find((c) => c.name === "webglContextLost").ok, false);
});

test("collectProcessTreePids isolates spawned tree and exact userDataDir", () => {
  const processes = [
    { pid: 100, parentPid: 1, commandLine: '"Kawaii Agent.exe" --user-data-dir="C:\\Users\\test\\run-1"' },
    { pid: 101, parentPid: 100, commandLine: '"Kawaii Agent.exe" --type=gpu-process' },
    { pid: 102, parentPid: 101, commandLine: '"Kawaii Agent.exe" --type=utility' },
    { pid: 103, parentPid: 1, commandLine: '"Kawaii Agent.exe" --user-data-dir="C:\\Users\\test\\run-1"' },
    { pid: 200, parentPid: 1, commandLine: '"Kawaii Agent.exe" --user-data-dir="C:\\Users\\test\\run-10"' },
    { pid: 300, parentPid: 1, commandLine: '"Kawaii Agent.exe"' },
  ];
  assert.deepEqual(
    collectProcessTreePids(processes, 100, "C:\\Users\\test\\run-1"),
    [100, 101, 102, 103],
  );
});

test("parseCharacterStateFromClasses and evaluateE2eTransitions enforce state propagation", () => {
  assert.equal(parseCharacterStateFromClasses("state-pill state-thinking", ""), "thinking");
  assert.equal(parseCharacterStateFromClasses("", "avatar-mini avatar-working"), "working");
  assert.equal(parseCharacterStateFromClasses("state-pill state-awaiting-action", "avatar-mini avatar-idle"), "awaiting-action");
  assert.equal(parseCharacterStateFromClasses("", ""), "");

  assert.deepEqual(
    evaluateE2eTransitions(
      ["thinking", "working", "awaiting-action", "done", "pet:thinking", "pet:working", "pet:awaiting-action"],
      { hasPet: true },
    ),
    [],
  );
  const missing = evaluateE2eTransitions(["awaiting-action", "pet:awaiting-action"], { hasPet: true });
  assert.ok(missing.some((m) => m.includes("thinking")));
  assert.ok(missing.some((m) => m.includes("working")));
  assert.ok(missing.some((m) => m.includes("completion")));
  assert.ok(missing.some((m) => m.includes("pet:thinking")));
  assert.ok(missing.some((m) => m.includes("pet:working")));
});

test("countWebglContextLossEvents detects bridge postMessage loss and soak errors", () => {
  assert.deepEqual(
    countWebglContextLossEvents(
      [{ type: "kawaii:keshin:error", message: "WebGL2 context lost", phase: "soak" }],
      [],
    ),
    { contextLostCount: 1, soakBridgeErrorCount: 0 },
  );
  assert.deepEqual(
    countWebglContextLossEvents(
      [{ type: "kawaii:keshin:error", message: "shader failed", phase: "soak" }],
      [],
    ),
    { contextLostCount: 0, soakBridgeErrorCount: 1 },
  );
  assert.deepEqual(
    countWebglContextLossEvents(
      [{ type: "kawaii:keshin:error", message: "missing compat field", phase: "switch" }],
      [],
    ),
    { contextLostCount: 0, soakBridgeErrorCount: 0 },
  );
});

test("mergeSuiteDiagnostics preserves archived pet diagnostics after client release", () => {
  const archived = mergeSuiteDiagnostics({
    consoleErrors: [{ source: "pet", text: "pet boom" }],
    pageExceptions: [{ source: "pet", text: "pet throw" }],
    externalRequests: [{ source: "pet", url: "https://example.test/ping" }],
  });
  const charClient = {
    consoleErrors: [{ source: "character", text: "char warn" }],
    pageExceptions: [],
    externalRequests: [],
  };
  assert.deepEqual(mergeSuiteDiagnostics(archived, charClient, undefined), {
    consoleErrors: [
      { source: "pet", text: "pet boom" },
      { source: "character", text: "char warn" },
    ],
    pageExceptions: [{ source: "pet", text: "pet throw" }],
    externalRequests: [{ source: "pet", url: "https://example.test/ping" }],
  });
});

test("classifyShellTrayMatches separates taskbar app buttons from pinned notification icons", () => {
  const result = classifyShellTrayMatches([
    { name: "Kawaii Agent - 1개의 실행 중인 창", controlType: "ControlType.Button", className: "Taskbar.TaskListButtonAutomationPeer", inNotifyArea: false },
    { name: "Kawaii Agent", controlType: "ControlType.Button", className: "SystemTray.NormalButton", inNotifyArea: false },
    { name: "Kawaii Agent", controlType: "ControlType.Button", className: "Button", inNotifyArea: true },
  ]);
  assert.equal(result.taskbarMatches.length, 1);
  assert.equal(result.taskbarMatches[0].className, "Taskbar.TaskListButtonAutomationPeer");
  assert.equal(result.notifyMatches.length, 2);
});

test("createMockHermesGateway speaks status, ws-ticket, session, attach, prompt, approval, and completion", async () => {
  const gw = await createMockHermesGateway({ stepDelayMs: 40, replyText: "Unit test reply." });
  try {
    const statusRes = await fetch(`${gw.baseUrl}/api/status`);
    assert.deepEqual(await statusRes.json(), { auth_required: true, version: "0.23.4-mock" });

    const ticketRes = await fetch(`${gw.baseUrl}/api/auth/ws-ticket`, { method: "POST" });
    const { ticket } = await ticketRes.json();
    assert.equal(ticket, "mock-verify-ticket");

    const wsUrl = `${gw.baseUrl.replace(/^http:/, "ws:")}/api/ws?ticket=${encodeURIComponent(ticket)}`;
    const ws = new globalThis.WebSocket(wsUrl);
    const events = [];
    const replies = new Map();

    await new Promise((resolve, reject) => {
      ws.addEventListener("open", resolve, { once: true });
      ws.addEventListener("error", reject, { once: true });
    });

    ws.addEventListener("message", (ev) => {
      const frame = JSON.parse(String(ev.data));
      if (frame.method === "event") {
        events.push(frame.params);
      } else if (typeof frame.id === "number") {
        replies.get(frame.id)?.(frame);
        replies.delete(frame.id);
      }
    });

    const rpc = (id, method, params = {}) => new Promise((resolve) => {
      replies.set(id, resolve);
      ws.send(JSON.stringify({ jsonrpc: "2.0", id, method, params }));
    });

    const waitEvent = async (type) => {
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline) {
        const hit = events.find((e) => e.type === type);
        if (hit) return hit;
        await new Promise((r) => setTimeout(r, 15));
      }
      throw new Error(`Timed out waiting for event ${type}`);
    };

    await waitEvent("gateway.ready");
    const created = await rpc(1, "session.create", { source: "desktop" });
    assert.equal(created.result.stored_session_id, "stored-verify-1");

    const img = await rpc(2, "image.attach_bytes", { session_id: "live-verify-1", filename: "a.png", content_base64: "AAAA" });
    assert.equal(img.result.attached, true);

    const file = await rpc(3, "file.attach", { session_id: "live-verify-1", name: "a.txt", data_url: "data:text/plain;base64,YQ==" });
    assert.equal(file.result.attached, true);

    const submit = await rpc(4, "prompt.submit", { session_id: "live-verify-1", text: "hi" });
    assert.equal(submit.result.status, "streaming");

    await waitEvent("reasoning.delta");
    await waitEvent("tool.start");
    const approval = await waitEvent("approval.request");
    const approveReply = await rpc(5, "approval.respond", {
      session_id: "live-verify-1",
      request_id: approval.payload.request_id,
      choice: "once",
    });
    assert.equal(approveReply.result.resolved, true);

    const complete = await waitEvent("message.complete");
    assert.equal(complete.payload.text, "Unit test reply.");
    assert.equal(gw.recorded.images.length, 1);
    assert.equal(gw.recorded.files.length, 1);
    assert.equal(gw.recorded.approvals.length, 1);
    ws.close();
  } finally {
    await gw.close();
  }
});

function buildFakePeSetup(version, machine = 0x14c) {
  const buf = Buffer.alloc(1024);
  buf[0] = 0x4d; // M
  buf[1] = 0x5a; // Z
  buf.writeUInt32LE(0x80, 0x3c);
  buf.write("PE\0\0", 0x80, "ascii");
  buf.writeUInt16LE(machine, 0x84);
  buf.writeUInt32BE(0x504b0304, 0x100);
  const marker = `${"a".repeat(40)} kawaii_agent-${version}-full.nupkg 12345`;
  buf.write(marker, 0x140, "latin1");
  return buf;
}

test("verifySquirrelStatic accepts PE32 Squirrel setup with PE64 exe and rejects non-PE files", async () => {
  const dir = mkdtempSync(join(tmpdir(), "squirrel-static-"));
  try {
    const exePath = join(dir, "Kawaii Agent.exe");
    writeFileSync(exePath, buildFakePeSetup("0.5.0", 0x8664));
    const resources = join(dir, "resources");
    for (const rel of [
      "app.asar",
      "LICENSE",
      "ASSET_LICENSE.md",
      "THIRD_PARTY_NOTICES.md",
      "keshin2d-unlimited/MANIFEST.json",
      "keshin2d-upstream/MANIFEST.json",
      "keshin-host/host.html",
      "builtin-avatars/charlotte-chibi/model.json",
    ]) {
      const full = join(resources, rel);
      mkdirSync(join(full, ".."), { recursive: true });
      writeFileSync(full, "ok");
    }
    const prevSetup = join(dir, "prev.exe");
    const currSetup = join(dir, "curr.exe");
    writeFileSync(prevSetup, buildFakePeSetup("0.4.0", 0x14c));
    writeFileSync(currSetup, buildFakePeSetup("0.5.0", 0x14c));

    const ok = await verifySquirrelStatic({ exePath, setupPath: currSetup, prevSetupPath: prevSetup, minSetupBytes: 100 });
    assert.equal(ok.passed, true);
    assert.equal(ok.setup.arch, "x86");
    assert.equal(ok.upgradeMonotonic, true);
    assert.equal(ok.liveUpgradeExecuted, false);

    const bad = await verifySquirrelStatic({ exePath, setupPath: prevSetup, prevSetupPath: currSetup, minSetupBytes: 100 });
    assert.equal(bad.passed, false);
    assert.equal(bad.upgradeMonotonic, false);

    const notPe = join(dir, "not-pe.exe");
    writeFileSync(notPe, Buffer.alloc(1024, 0x20));
    const rejected = await verifySquirrelStatic({ exePath, setupPath: notPe, minSetupBytes: 100 });
    assert.equal(rejected.passed, false);
    assert.ok(rejected.issues.some((msg) => msg.includes("not a valid PE executable")));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("evaluateCompatUpstreamManifest checks upstream runtime routing and hands/twin notes without requiring faceExprs conversion", () => {
  const ok = evaluateCompatUpstreamManifest({
    dialect: "upstream",
    runtime: "upstream",
    compatNotes: [
      "본가 치비 변신(twin.model) 형식이 올바르지 않아 기본 모델로 표시돼요.",
      "hands/hands.json이 없거나 손 파츠가 유효하지 않아 손 제스처 없이 표시돼요.",
    ],
  });
  assert.equal(ok.dialect, "upstream");
  assert.equal(ok.runtime, "upstream");
  assert.deepEqual(ok.issues, []);

  const wrongRuntime = evaluateCompatUpstreamManifest({
    dialect: "upstream",
    runtime: "unlimited",
    compatNotes: ["hands note"],
  });
  assert.ok(wrongRuntime.issues.some((m) => m.includes("upstream runtime")));
  assert.ok(wrongRuntime.issues.some((m) => m.includes("Missing compat notes")));
});

test("sampleUntilProcessCountSettled waits until OOPIF process count returns or timeout expires", async () => {
  const sequence = [
    { processCount: 6, ramMb: 800 },
    { processCount: 6, ramMb: 790 },
    { processCount: 5, ramMb: 600 },
  ];
  let idx = 0;
  let waited = 0;
  const settled = await sampleUntilProcessCountSettled(
    async () => sequence[Math.min(idx++, sequence.length - 1)],
    5,
    { maxWaitMs: 10_000, intervalMs: 1_000, sleepFn: async (ms) => { waited += ms; } },
  );
  assert.deepEqual(settled, { processCount: 5, ramMb: 600 });
  assert.equal(waited, 2_000);

  let leakWaited = 0;
  let leakCalls = 0;
  const leaked = await sampleUntilProcessCountSettled(
    async () => {
      leakCalls += 1;
      return { processCount: 6, ramMb: 820 };
    },
    5,
    { maxWaitMs: 3_000, intervalMs: 1_000, sleepFn: async (ms) => { leakWaited += ms; } },
  );
  assert.deepEqual(leaked, { processCount: 6, ramMb: 820 });
  assert.equal(leakWaited, 3_000);
  assert.equal(leakCalls, 4);
});
