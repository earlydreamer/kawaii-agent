import { describe, expect, it } from "vitest";
import { mapHermesRunEvent } from "./events";

describe("mapHermesRunEvent", () => {
  it("maps text deltas to the conversation surface", () => {
    expect(mapHermesRunEvent({
      event: "message.delta",
      run_id: "run-1",
      delta: "hello",
    })).toEqual({
      type: "conversation.delta",
      runId: "run-1",
      text: "hello",
    });
  });

  it("keeps approval choices within the Runs API contract", () => {
    expect(mapHermesRunEvent({
      event: "approval.request",
      run_id: "run-1",
      choices: ["once", "unsupported"],
    })).toEqual({
      type: "action.required",
      runId: "run-1",
      actionId: "run-1",
      kind: "approval",
      command: undefined,
      choices: ["once"],
    });
  });

  it("does not promote reasoning events into conversation", () => {
    expect(mapHermesRunEvent({
      event: "reasoning.available",
      run_id: "run-1",
      text: "internal",
    })).toMatchObject({ type: "diagnostic", runId: "run-1" });
  });

  it("preserves unknown events as diagnostics", () => {
    expect(mapHermesRunEvent({
      event: "future.event",
      run_id: "run-1",
    })).toEqual({
      type: "diagnostic",
      runId: "run-1",
      message: "지원하지 않는 Hermes 이벤트: future.event",
    });
  });
});
