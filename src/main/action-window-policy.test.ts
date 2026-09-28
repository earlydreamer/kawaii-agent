import { describe, expect, it } from "vitest";
import type { PendingAction } from "../shared/surface-state";
import { hasUndockableAction, needsActionWindow } from "./action-window-policy";

describe("needsActionWindow", () => {
  it("suppresses the action window only for a current-session request while the character window is usable", () => {
    expect(needsActionWindow(true, "session-1", "session-1")).toBe(false);
  });

  it("shows the action window when the character window cannot take input", () => {
    expect(needsActionWindow(false, "session-1", "session-1")).toBe(true);
  });

  it("shows the action window for another session even when the character window is usable", () => {
    expect(needsActionWindow(true, "other-session", "session-1")).toBe(true);
  });

  it("shows the action window when the request session is unknown", () => {
    expect(needsActionWindow(true, undefined, "session-1")).toBe(true);
  });

  it("shows the action window when no current session is selected", () => {
    expect(needsActionWindow(true, "session-1", undefined)).toBe(true);
  });
});

describe("hasUndockableAction", () => {
  const pending = (sessionId: string): PendingAction => ({
    generation: 1, sessionId, runId: "run-1", actionId: `${sessionId}-a`, kind: "approval",
    command: "npm test", choices: ["once", "deny"], order: 0,
  });

  it("reports a stranded request after the selected session switched away", () => {
    expect(hasUndockableAction(true, [pending("session-a")], "session-b")).toBe(true);
  });

  it("keeps a current-session request docked after switching to its session", () => {
    expect(hasUndockableAction(true, [pending("session-a")], "session-a")).toBe(false);
  });

  it("reports the current session's request too while the window cannot take input", () => {
    expect(hasUndockableAction(false, [pending("session-a")], "session-a")).toBe(true);
  });

  it("reports nothing when there are no pending actions", () => {
    expect(hasUndockableAction(true, [], "session-b")).toBe(false);
  });
});
