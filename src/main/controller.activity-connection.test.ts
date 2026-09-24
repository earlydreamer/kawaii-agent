import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
  app: { getPath: () => "C:\\temp\\agent-chat-test" },
  safeStorage: {
    isEncryptionAvailable: () => false,
    decryptString: () => "",
    encryptString: () => Buffer.alloc(0),
  },
}));

import { AgentController } from "./controller";
import type { ConnectionSummary, ResolvedConnection } from "../shared/protocol";

function controllerWith(state: ConnectionSummary["state"], resolvedConnection?: ResolvedConnection): AgentController {
  const controller = new AgentController(() => undefined);
  const internals = controller as unknown as { summary: ConnectionSummary; resolvedConnection?: ResolvedConnection };
  internals.summary = { state };
  internals.resolvedConnection = resolvedConnection;
  return controller;
}

describe("AgentController.getActivityConnection", () => {
  const local: ResolvedConnection = { baseUrl: "http://127.0.0.1:45123", profileId: "default", source: "active-profile", localTargetId: "target-hash" };
  const remote: ResolvedConnection = { baseUrl: "https://nas.example:8642", profileId: "alice", source: "remote" };

  it("returns the R3 scope and a readable label for the connected target", () => {
    expect(controllerWith("connected", local).getActivityConnection()).toEqual({ scope: "target-hash", label: "로컬 · default" });
    expect(controllerWith("connected", remote).getActivityConnection()).toEqual({
      scope: JSON.stringify(["https://nas.example:8642", "alice"]), label: "nas.example:8642 · alice",
    });
  });

  it("does not report a scope unless the controller is connected", () => {
    for (const state of ["disconnected", "connecting", "reconnecting", "error"] as const) {
      expect(controllerWith(state, remote).getActivityConnection()).toBeUndefined();
    }
    expect(controllerWith("connected").getActivityConnection()).toBeUndefined();
  });
});
