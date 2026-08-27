/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { SessionPill } from "./SessionPill";

afterEach(() => {
  cleanup();
});

describe("SessionPill", () => {
  it("shows the current session title", () => {
    render(
      <SessionPill
        connection={{
          state: "connected",
          sessionId: "sess-2",
          sessions: [
            { id: "sess-1", title: "이전" },
            { id: "sess-2", title: "지금 대화" },
          ],
        }}
      />,
    );
    expect(screen.getByRole("button", { name: "지금 대화" })).toBeTruthy();
  });

  it("shows fork origin for a branched session", () => {
    render(
      <SessionPill
        connection={{
          state: "connected",
          sessionId: "child",
          sessions: [
            { id: "sess-1", title: "원본 대화" },
            { id: "child", title: "분기", parentSessionId: "sess-1" },
          ],
        }}
      />,
    );
    expect(screen.getByText("원본: 원본 대화")).toBeTruthy();
  });

  it("hides when disconnected", () => {
    render(<SessionPill connection={{ state: "disconnected", sessions: [{ id: "sess-1" }] }} />);
    expect(screen.queryByRole("button")).toBeNull();
  });
});
