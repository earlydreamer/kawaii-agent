/** @vitest-environment jsdom */

import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SurfaceEvent } from "../../shared/surface-state";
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
    let revision = 0;
    let listener: ((event: HarnessEvent) => void) | undefined;
    const connectedSummary: ConnectionSummary = {
      state: "connected",
      baseUrl: "http://127.0.0.1:8642",
      profileId: "charlotte",
    };
    const agentClient = {
      getSettings: vi.fn(async () => undefined as unknown as StoredSettings),
      getSurfaceSnapshot: vi.fn(async () => ({ revision: 0, generation: 1, connection: connectedSummary, activeRuns: [], pendingActions: [] })),
      onHarnessEvent: vi.fn((next: (event: SurfaceEvent) => void) => {
        listener = (event) => {
          const { type: _type, ...connection } = event as Extract<HarnessEvent, { type: "connection.changed" }>;
          next({ revision: ++revision, generation: 1, connection, activeRuns: [], pendingActions: [], event });
        };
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
