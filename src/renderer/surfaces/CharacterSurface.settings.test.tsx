/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoredSettings } from "../../shared/protocol";
import { CharacterSurface } from "./CharacterSurface";

const settings: StoredSettings = {
  connection: {
    baseUrl: "http://127.0.0.1:8642",
    mode: "local-attach",
    routing: "follow-active",
  },
  closeBehavior: "tray",
  alwaysOnTop: true,
  clickThrough: false,
  characterState: "idle",
};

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

function renderSurface() {
  render(
    <CharacterSurface
      messages={[]}
      activities={[]}
      connection={{ state: "disconnected" }}
      characterState="idle"
      settings={settings}
      onSend={async () => undefined}
      onStop={() => undefined}
      onSteer={async () => "queued" as const}
    />,
  );
}

describe("CharacterSurface settings button", () => {
  it("preserves draft input while the Gateway conversation is not ready", () => {
    const onSend = vi.fn();
    render(<CharacterSurface messages={[]} activities={[]}
      connection={{ state: "connected", capabilities: { features: { run_submission: false } },
        message: "Hermes에 연결됐어. 대화 기능은 아직 준비 중이야." }}
      characterState="idle" settings={settings} onSend={onSend}
      onStop={() => undefined} onSteer={async () => "queued" as const} />);
    expect(screen.getByText("Hermes에 연결됐어. 대화 기능은 아직 준비 중이야.")).toBeTruthy();
    const input = screen.getByRole("textbox");
    fireEvent.change(input, { target: { value: "보존할 입력" } });
    expect(screen.getByRole("button", { name: "보내기" })).toHaveProperty("disabled", true);
    fireEvent.submit(input.closest("form")!);
    expect(onSend).not.toHaveBeenCalled();
    expect(input).toHaveProperty("value", "보존할 입력");
  });

  it("restores focus to 더보기 after closing 설정 with Escape", () => {
    renderSurface();
    const opener = screen.getByRole("button", { name: "더보기" });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.click(screen.getByRole("menuitem", { name: "설정" }));
    expect(document.activeElement).toBe(screen.getByLabelText("Hermes 주소"));

    fireEvent.keyDown(document.activeElement!, { key: "Escape" });

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("restores focus to 연결 설정 열기 after closing with 취소", () => {
    renderSurface();
    const opener = screen.getByRole("button", { name: "연결 설정 열기" });
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByLabelText("Hermes 주소"));

    fireEvent.click(screen.getByRole("button", { name: "닫기" }));

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("keeps the 설정 accessible name inside the 더보기 menu", () => {
    renderSurface();

    fireEvent.click(screen.getByRole("button", { name: "더보기" }));

    expect(screen.getByRole("menuitem", { name: "설정" })).toBeTruthy();
  });

  it("opens the settings modal from the 더보기 menu", () => {
    renderSurface();

    fireEvent.click(screen.getByRole("button", { name: "더보기" }));
    fireEvent.click(screen.getByRole("menuitem", { name: "설정" }));

    expect(screen.getByRole("dialog", { name: "연결 설정" })).toBeTruthy();
  });
});
