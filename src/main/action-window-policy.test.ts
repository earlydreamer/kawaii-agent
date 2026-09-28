import { describe, expect, it } from "vitest";
import { needsActionWindow } from "./action-window-policy";

describe("needsActionWindow", () => {
  it("suppresses the action window only for a current-session request while the character window is visible", () => {
    expect(needsActionWindow(true, "session-1", "session-1")).toBe(false);
  });

  it("shows the action window when the character window is hidden", () => {
    expect(needsActionWindow(false, "session-1", "session-1")).toBe(true);
  });

  it("shows the action window for another session even when the character window is visible", () => {
    expect(needsActionWindow(true, "other-session", "session-1")).toBe(true);
  });

  it("shows the action window when the request session is unknown", () => {
    expect(needsActionWindow(true, undefined, "session-1")).toBe(true);
  });

  it("shows the action window when no current session is selected", () => {
    expect(needsActionWindow(true, "session-1", undefined)).toBe(true);
  });
});
