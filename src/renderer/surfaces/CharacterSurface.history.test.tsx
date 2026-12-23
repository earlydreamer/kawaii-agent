/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChatMessage } from "../types";
import { CharacterSurface } from "./CharacterSurface";

afterEach(() => {
  cleanup();
});

beforeEach(() => {
  Object.defineProperty(window, "agentClient", {
    configurable: true,
    value: {
      getActivityWindowState: async () => "closed",
      onActivityWindowStateChanged: () => () => undefined,
      onPetAttach: () => () => undefined,
    },
  });
});

function renderSurface(messages: ChatMessage[]) {
  render(
    <CharacterSurface
      messages={messages}
      activities={[]}
      connection={{ state: "disconnected" }}
      characterState="idle"
      onSend={async () => undefined}
      onStop={() => undefined}
      onSteer={async () => "queued" as const}
    />,
  );
}

describe("CharacterSurface history end marker", () => {
  it("shows read-only history without message or history mutation controls", () => {
    render(<CharacterSurface messages={[{ id: "history", role: "assistant", text: "읽을 수 있는 이전 대화" }]}
      activities={[]} connection={{ state: "connected", sessionReadOnly: true }} characterState="idle"
      onSend={async () => undefined} onStop={() => undefined} onSteer={async () => "queued" as const} />);
    expect(screen.getByText("읽을 수 있는 이전 대화")).toBeTruthy();
    expect(screen.getByText(/읽기 전용 대화예요/)).toBeTruthy();
    expect(screen.queryByRole("textbox", { name: "메시지 입력" })).toBeNull();
    expect(screen.queryByRole("button", { name: "마지막 턴 되돌리기" })).toBeNull();
    expect(screen.queryByRole("button", { name: "마지막 답변 다시 생성" })).toBeNull();
  });
  it("shows the end of the loaded history whenever messages are shown", () => {
    renderSurface([{ id: "hist-0", role: "user", text: "안녕" }]);

    expect(screen.getByText("이전 대화 끝")).toBeTruthy();
  });

  it("does not show the marker for an empty conversation", () => {
    renderSurface([]);

    expect(screen.queryByText("이전 대화 끝")).toBeNull();
  });
});
