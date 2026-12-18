/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ConnectionSummary } from "../../shared/protocol";
import { SessionModelOptions } from "./SessionModelOptions";

afterEach(cleanup);
const connection: ConnectionSummary = { state: "connected", model: "a", modelOptions: { provider: "alias", models: [
  { id: "a", provider: "p", aliases: ["alias"], capabilities: { reasoning: true, fast: true, ultrafast: true, can_disable_reasoning: false } },
] }, modelSettings: { configuredReasoning: "high", configuredFast: "normal", reasoningEffort: "ultra", reasoningWire: "max", serviceTier: "priority", fast: false } };

it("shows unsupported carried settings as disabled current values while allowing a speed reset", () => {
  const onSet = vi.fn();
  const target: ConnectionSummary = { ...connection, modelOptions: { provider: "p", models: [{ id: "a", provider: "p",
    capabilities: { reasoning: true, can_disable_reasoning: false, fast: false, ultrafast: false } }] },
    modelSettings: { configuredReasoning: "none", configuredFast: "ultrafast", fast: true } };
  render(<SessionModelOptions connection={target} disabled={false} onSet={onSet} onRefresh={vi.fn()} onSelect={vi.fn()} />);
  expect(screen.getByLabelText("추론 강도")).toHaveProperty("value", "none");
  expect(screen.getByRole("option", { name: "현재 설정: none" })).toHaveProperty("disabled", true);
  expect(screen.getByLabelText("세션 속도")).toHaveProperty("value", "ultrafast");
  expect(screen.getByRole("option", { name: "현재 설정: ultrafast" })).toHaveProperty("disabled", true);
  fireEvent.change(screen.getByLabelText("세션 속도"), { target: { value: "normal" } });
  expect(onSet).toHaveBeenCalledWith("fast", "normal");
});

it("separates the configured value, runtime effort and backend wire clamp", () => {
  const onSet = vi.fn();
  render(<SessionModelOptions connection={connection} disabled={false} onRefresh={vi.fn()} onSet={onSet} onSelect={vi.fn()} />);
  expect(screen.getByText(/실행 보고: 추론 ultra · 전달 max/)).toBeTruthy();
  expect(screen.getByText(/설정 조회: 추론 high · 속도 normal/)).toBeTruthy();
  expect(screen.getByLabelText("추론 강도")).toHaveProperty("value", "high");
  expect(screen.queryByRole("option", { name: "끔 (none)" })).toBeNull();
  fireEvent.change(screen.getByLabelText("추론 강도"), { target: { value: "low" } });
  expect(onSet).toHaveBeenCalledWith("reasoning", "low");
  fireEvent.change(screen.getByLabelText("세션 속도"), { target: { value: "ultrafast" } });
  expect(onSet).toHaveBeenLastCalledWith("fast", "ultrafast");
});

it("keeps pending runtime values unknown and blocks options while the model is deferred", () => {
  render(<SessionModelOptions connection={{ ...connection, modelSettings: { ...connection.modelSettings,
    reasoningPending: true, modelPending: { id: "b", provider: "p" } } }} disabled={false}
    onRefresh={vi.fn()} onSet={vi.fn()} onSelect={vi.fn()} />);
  expect(screen.getByText(/추론 적용 확인 대기/)).toBeTruthy();
  expect(screen.queryByText(/전달 max/)).toBeNull();
  expect(screen.getByLabelText("추론 강도")).toHaveProperty("disabled", true);
  expect(screen.getByRole("status").textContent).toContain("다음 턴 적용 예약");
});

it("does not paint a previous runtime speed while a new speed is awaiting confirmation", () => {
  render(<SessionModelOptions connection={{ ...connection, modelSettings: { ...connection.modelSettings,
    configuredFast: "ultrafast", speedPending: true, serviceTier: "priority", fast: true } }} disabled={false}
    onRefresh={vi.fn()} onSet={vi.fn()} onSelect={vi.fn()} />);
  expect(screen.getByText(/속도 적용 확인 대기/)).toBeTruthy();
  expect(screen.queryByText(/priority/)).toBeNull();
  expect(screen.getByText(/설정 조회: 추론 high · 속도 ultrafast/)).toBeTruthy();
});

it("does not infer reasoning from names and routes a catalog fast sibling through model selection", () => {
  const onSelect = vi.fn();
  render(<SessionModelOptions connection={{ state: "connected", model: "reasoning-ultra", modelOptions: { provider: "p", models: [
    { id: "reasoning-ultra", provider: "p" }, { id: "reasoning-ultra-fast", provider: "p" },
  ] } }} disabled={false} onRefresh={vi.fn()} onSet={vi.fn()} onSelect={onSelect} />);
  expect(screen.queryByLabelText("추론 강도")).toBeNull();
  expect(screen.queryByLabelText("세션 속도")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: /빠른 모델로 전환/ }));
  expect(onSelect).toHaveBeenCalledWith("p::reasoning-ultra-fast");
});

it("limits reasoning options to declared reasoning_efforts and persistent_reasoning and marks unsupported carried effort", () => {
  const onSet = vi.fn();
  const target: ConnectionSummary = {
    state: "connected",
    model: "a",
    modelOptions: {
      provider: "p",
      models: [{
        id: "a",
        provider: "p",
        capabilities: {
          reasoning: true,
          can_disable_reasoning: true,
          persistent_reasoning: false,
          reasoning_efforts: ["low", "high", "persistent"],
        },
      }],
    },
    modelSettings: { configuredReasoning: "persistent", configuredFast: "normal" },
  };
  const { rerender } = render(<SessionModelOptions connection={target} disabled={false} onRefresh={vi.fn()} onSet={onSet} onSelect={vi.fn()} />);
  expect(screen.getByLabelText("추론 강도")).toHaveProperty("value", "persistent");
  expect(screen.getByRole("option", { name: "현재 설정: persistent" })).toHaveProperty("disabled", true);
  expect(screen.queryByRole("option", { name: "medium" })).toBeNull();
  expect(screen.getByRole("option", { name: "low" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "high" })).toBeTruthy();

  rerender(<SessionModelOptions connection={{
    ...target,
    modelOptions: {
      provider: "p",
      models: [{
        id: "a",
        provider: "p",
        capabilities: {
          reasoning: true,
          can_disable_reasoning: true,
          persistent_reasoning: true,
          reasoning_efforts: ["low", "high", "persistent"],
        },
      }],
    },
  }} disabled={false} onRefresh={vi.fn()} onSet={onSet} onSelect={vi.fn()} />);
  const persistentOption = screen.getByRole("option", { name: "persistent" }) as HTMLOptionElement;
  expect(persistentOption.disabled).toBe(false);
  fireEvent.change(screen.getByLabelText("추론 강도"), { target: { value: "high" } });
  expect(onSet).toHaveBeenCalledWith("reasoning", "high");
});
