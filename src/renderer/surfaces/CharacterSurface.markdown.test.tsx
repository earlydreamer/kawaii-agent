/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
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

function renderSurface(text: string) {
  render(
    <CharacterSurface
      messages={[{ id: "assistant-1", role: "assistant", text }]}
      activities={[]}
      connection={{ state: "disconnected" }}
      characterState="idle"
      onSend={async () => undefined}
      onStop={() => undefined}
      onSteer={async () => "queued" as const}
    />,
  );
}

describe("CharacterSurface markdown rendering", () => {
  it("renders assistant emphasis as semantic markdown", () => {
    renderSurface("이건 **강조**야");

    expect(screen.getByText("강조").tagName).toBe("STRONG");
  });
});
