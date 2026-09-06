/** @vitest-environment jsdom */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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
    },
  });
});

function renderSurface() {
  render(
    <CharacterSurface
      messages={[]}
      activities={0}
      connection={{ state: "disconnected" }}
      characterState="idle"
      settings={settings}
      onSend={async () => undefined}
      onStop={() => undefined}
      onSteer={async () => undefined}
    />,
  );
}

describe("CharacterSurface settings button", () => {
  it.each([
    ["설정", "Escape"],
    ["연결 설정 열기", "취소"],
  ])("restores focus to %s after closing with %s", (openerName, closeAction) => {
    renderSurface();
    const opener = screen.getByRole("button", { name: openerName });
    opener.focus();
    fireEvent.click(opener);
    expect(document.activeElement).toBe(screen.getByLabelText("Hermes 주소"));

    if (closeAction === "Escape") {
      fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    } else {
      fireEvent.click(screen.getByRole("button", { name: "취소" }));
    }

    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it("keeps the accessible name and tooltip", () => {
    renderSurface();

    const button = screen.getByRole("button", { name: "설정" });
    expect(button.getAttribute("title")).toBe("설정");
  });

  it("opens the settings modal when clicked", () => {
    renderSurface();

    fireEvent.click(screen.getByRole("button", { name: "설정" }));

    expect(screen.getByRole("dialog", { name: "연결 설정" })).toBeTruthy();
  });
});
