import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => "C:\\temp\\agent-chat-test" },
  safeStorage: {
    isEncryptionAvailable: () => false,
    decryptString: () => "",
    encryptString: () => Buffer.alloc(0),
  },
}));

import { AgentController } from "./controller";

afterEach(() => {
  vi.useRealTimers();
});

describe("AgentController quit lifecycle", () => {
  it("cancels local timers and active observation state", () => {
    vi.useFakeTimers();
    const controller = new AgentController(() => undefined);
    const abortController = new AbortController();
    let timerFired = false;
    const internals = controller as unknown as {
      retryTimer?: ReturnType<typeof setTimeout>;
      retryAttempts: number;
      activeRunAbortController?: AbortController;
      activeRun?: { runId: string; sessionId: string };
      client?: object;
      capabilities?: object;
    };
    internals.retryTimer = setTimeout(() => { timerFired = true; }, 1000);
    internals.retryAttempts = 2;
    internals.activeRunAbortController = abortController;
    internals.activeRun = { runId: "run-1", sessionId: "session-1" };
    internals.client = {};
    internals.capabilities = {};

    controller.prepareForQuit();
    vi.runAllTimers();

    expect(timerFired).toBe(false);
    expect(abortController.signal.aborted).toBe(true);
    expect(controller.getActiveRunId()).toBeUndefined();
    expect(internals.retryTimer).toBeUndefined();
    expect(internals.retryAttempts).toBe(0);
    expect(internals.client).toBeUndefined();
    expect(internals.capabilities).toBeUndefined();
  });
});
