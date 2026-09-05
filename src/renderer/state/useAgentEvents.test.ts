/** @vitest-environment jsdom */

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HarnessEvent } from "../../shared/events";
import type { AgentClientApi } from "../../shared/ipc";
import type { ConnectionSummary, StoredSettings } from "../../shared/protocol";
import { useAgentEvents } from "./useAgentEvents";

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(window, "agentClient");
});

describe("useAgentEvents connection epoch", () => {
  it("counts connectedness edges from same-batch connection events", async () => {
    let listener: ((event: HarnessEvent) => void) | undefined;
    const connectedSummary: ConnectionSummary = {
      state: "connected",
      baseUrl: "http://127.0.0.1:8642",
      profileId: "charlotte",
    };
    const agentClient = {
      getSettings: vi.fn(async () => undefined as unknown as StoredSettings),
      getConnectionSummary: vi.fn(async () => connectedSummary),
      onHarnessEvent: vi.fn((next: (event: HarnessEvent) => void) => {
        listener = next;
        return () => undefined;
      }),
    } as unknown as AgentClientApi;
    Object.defineProperty(window, "agentClient", {
      configurable: true,
      value: agentClient,
    });

    function Probe() {
      const state = useAgentEvents("character");
      return createElement(
        "output",
        {
          "data-testid": "connection-probe",
          "data-epoch": state.connectionEpoch,
        },
        state.connection.state,
      );
    }

    render(createElement(Probe));
    await waitFor(() => expect(screen.getByTestId("connection-probe").textContent).toBe("connected"));
    expect(screen.getByTestId("connection-probe").getAttribute("data-epoch")).toBe("0");

    act(() => {
      listener?.({ type: "connection.changed", state: "disconnected" });
      listener?.({ type: "connection.changed", state: "connecting" });
      listener?.({ type: "connection.changed", state: "connected" });
    });

    const probe = screen.getByTestId("connection-probe");
    expect(probe.textContent).toBe("connected");
    expect(probe.getAttribute("data-epoch")).toBe("2");

    act(() => {
      listener?.({ type: "connection.changed", state: "connected", model: "same-target" });
    });
    expect(probe.getAttribute("data-epoch")).toBe("2");
  });
});
