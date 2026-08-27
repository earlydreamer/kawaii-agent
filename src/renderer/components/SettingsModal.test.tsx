/** @vitest-environment jsdom */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ConnectionSummary, StoredSettings } from "../../shared/protocol";
import { SettingsModal } from "./SettingsModal";

const settings: StoredSettings = {
  connection: {
    baseUrl: "http://127.0.0.1:9122",
    mode: "local-attach",
    routing: "follow-active",
  },
  alwaysOnTop: true,
  clickThrough: false,
  characterState: "idle",
};

afterEach(() => {
  cleanup();
});

describe("SettingsModal model list", () => {
  it("shows catalog rows when model_options is enabled", () => {
    const connection: ConnectionSummary = {
      state: "connected",
      capabilities: { features: { model_options: true } },
      modelOptions: {
        models: [
          { id: "gpt-4.1", provider: "openai" },
          { id: "claude-sonnet-4", provider: "anthropic" },
        ],
      },
    };

    render(
      <SettingsModal
        settings={settings}
        connection={connection}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.getByRole("region", { name: "모델 목록" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "실행 모델" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "gpt-4.1 (openai)" })).toBeTruthy();
    expect(screen.getByRole("option", { name: "claude-sonnet-4 (anthropic)" })).toBeTruthy();
  });

  it("shows the currently selected run model", () => {
    render(
      <SettingsModal
        settings={{ ...settings, preferredRunModel: "gpt-4.1", preferredRunProvider: "openai" }}
        connection={{
          state: "connected",
          capabilities: { features: { model_options: true } },
          modelOptions: { models: [{ id: "gpt-4.1", provider: "openai" }] },
        }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.getByLabelText("실행 모델")).toHaveProperty("value", "openai::gpt-4.1");
  });

  it("hides the catalog when the capability is missing", () => {
    render(
      <SettingsModal
        settings={settings}
        connection={{ state: "connected" }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.queryByRole("region", { name: "모델 목록" })).toBeNull();
    expect(screen.queryByText("gpt-4.1")).toBeNull();
  });

  it("shows session lock when session_model_lock is enabled", () => {
    render(
      <SettingsModal
        settings={{ ...settings, lockCurrentSessionModel: true }}
        connection={{
          state: "connected",
          capabilities: { features: { model_options: true, session_model_lock: true } },
          modelOptions: { models: [{ id: "gpt-4.1", provider: "openai" }] },
        }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    const checkbox = screen.getByRole("checkbox", { name: "현재 세션에 모델 고정" });
    expect(checkbox).toHaveProperty("checked", true);
  });

  it("hides session lock when the capability is missing", () => {
    render(
      <SettingsModal
        settings={settings}
        connection={{
          state: "connected",
          capabilities: { features: { model_options: true } },
          modelOptions: { models: [{ id: "gpt-4.1", provider: "openai" }] },
        }}
        onClose={() => undefined}
        onSaved={async () => undefined}
      />,
    );

    expect(screen.queryByRole("checkbox", { name: "현재 세션에 모델 고정" })).toBeNull();
  });
});
