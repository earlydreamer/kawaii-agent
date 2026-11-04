/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { SteerResult } from "../../shared/ipc";
import { ComposerCard } from "./ComposerCard";

afterEach(() => { cleanup(); Reflect.deleteProperty(window, "agentClient"); });

function setup(steer: SteerResult = "rejected") {
  Object.defineProperty(window, "agentClient", { configurable: true, value: { executeSessionCommand: vi.fn(), getSkills: vi.fn(async () => []) } });
  const onSend = vi.fn(async (_text: string) => ({ runId: "next" }));
  const onSteer = vi.fn(async (_text: string) => steer);
  const onSubmitted = vi.fn(), onLocalError = vi.fn(), onStop = vi.fn();
  const composer = (activeRunId?: string, targetKey = "one", sessionId = targetKey) => <ComposerCard connection={{ state: "connected", baseUrl: "http://fixture", profileId: "default", sessionId, generation: 1, capabilities: { features: { run_submission: true, run_steer: true } } }}
    connectionEpoch={1} targetKey={targetKey} activeRunId={activeRunId} conversationUnavailable={false} plusOpen={false} onPlusOpenChange={() => {}}
    onSend={onSend} onSteer={onSteer} onSubmitted={onSubmitted} onLocalError={onLocalError} onStop={onStop} />;
  const view = render(composer("running"));
  const input = screen.getByRole("textbox", { name: "메시지 입력" }) as HTMLTextAreaElement;
  const submit = (value: string) => { fireEvent.change(input, { target: { value } }); fireEvent.submit(screen.getByRole("form", { name: "메시지 작성" })); };
  return { onSend, onSteer, onSubmitted, onLocalError, onStop, input, submit, rerender: (activeRunId?: string, targetKey?: string, sessionId?: string) => view.rerender(composer(activeRunId, targetKey, sessionId)) };
}

it("keeps a rejected steer for the next turn and sends it as a new message once the run ends", async () => {
  const test = setup();
  test.submit("check the logs");
  await waitFor(() => expect(screen.getByLabelText("다음 턴 대기열").textContent).toContain("check the logs"));
  expect(test.input.value).toBe("");
  expect(test.onSend).not.toHaveBeenCalled();
  test.rerender(undefined);
  await waitFor(() => expect(test.onSend).toHaveBeenCalledWith("check the logs"));
  await waitFor(() => expect(test.onSubmitted).toHaveBeenCalledWith({ runId: "next", text: "check the logs" }));
  await waitFor(() => expect(screen.queryByLabelText("다음 턴 대기열")).toBeNull());
  expect(test.onSend).toHaveBeenCalledTimes(1);
});

it("does not queue an accepted steer", async () => {
  const test = setup("queued");
  test.submit("correction");
  await waitFor(() => expect(test.input.value).toBe(""));
  test.rerender(undefined);
  await Promise.resolve();
  expect(screen.queryByLabelText("다음 턴 대기열")).toBeNull();
  expect(test.onSend).not.toHaveBeenCalled();
});

it("holds the queue after an explicit stop until the user resumes it", async () => {
  const test = setup();
  test.submit("later");
  await waitFor(() => screen.getByLabelText("다음 턴 대기열"));
  fireEvent.click(screen.getByRole("button", { name: "실행 중단" }));
  expect(test.onStop).toHaveBeenCalledOnce();
  test.rerender(undefined);
  await Promise.resolve();
  expect(test.onSend).not.toHaveBeenCalled();
  expect(screen.getByRole("status").textContent).toContain("보류");
  fireEvent.click(screen.getByRole("button", { name: "이어 보내기" }));
  await waitFor(() => expect(test.onSend).toHaveBeenCalledWith("later"));
});

it("lets the user delete a queued entry and does not keep the stop hold for later entries", async () => {
  const test = setup();
  test.submit("drop me");
  await waitFor(() => screen.getByLabelText("다음 턴 대기열"));
  fireEvent.click(screen.getByRole("button", { name: "실행 중단" }));
  fireEvent.click(screen.getByRole("button", { name: "대기 메시지 삭제" }));
  await waitFor(() => expect(screen.queryByLabelText("다음 턴 대기열")).toBeNull());
  test.submit("keep me");
  await waitFor(() => screen.getByLabelText("다음 턴 대기열"));
  test.rerender(undefined);
  await waitFor(() => expect(test.onSend).toHaveBeenCalledWith("keep me"));
  expect(test.onSend).not.toHaveBeenCalledWith("drop me");
});

it("stops without retrying when the next-turn send fails", async () => {
  const test = setup();
  test.onSend.mockRejectedValueOnce(new Error("접수 불확실"));
  test.submit("once");
  await waitFor(() => screen.getByLabelText("다음 턴 대기열"));
  test.rerender(undefined);
  await waitFor(() => expect(test.onLocalError).toHaveBeenCalledWith(expect.stringContaining("접수 불확실")));
  await Promise.resolve();
  expect(test.onSend).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("다음 턴 대기열").textContent).toContain("once");
  expect(screen.getByRole("button", { name: "이어 보내기" })).toBeTruthy();
});

it("keeps each session's queue to that session", async () => {
  const test = setup();
  test.submit("for one");
  await waitFor(() => screen.getByLabelText("다음 턴 대기열"));
  test.rerender(undefined, "two");
  await Promise.resolve();
  expect(screen.queryByLabelText("다음 턴 대기열")).toBeNull();
  expect(test.onSend).not.toHaveBeenCalled();
  test.rerender(undefined, "one");
  await waitFor(() => expect(test.onSend).toHaveBeenCalledWith("for one"));
  // 대상 전환 초기화가 돌아온 세션의 전송을 무효화하지 않는다.
  await waitFor(() => expect(test.onSubmitted).toHaveBeenCalledWith({ runId: "next", text: "for one" }));
});

it("keeps the queue across a reconnect of the same session", async () => {
  const test = setup();
  test.submit("survive reconnect");
  await waitFor(() => screen.getByLabelText("다음 턴 대기열"));
  test.rerender("running", "one-reconnected", "one");
  expect(screen.getByLabelText("다음 턴 대기열").textContent).toContain("survive reconnect");
  test.rerender(undefined, "one-reconnected", "one");
  await waitFor(() => expect(test.onSend).toHaveBeenCalledWith("survive reconnect"));
});

it("holds a steer that is rejected after the user already stopped the run", async () => {
  const test = setup();
  let answer!: (value: SteerResult) => void;
  test.onSteer.mockImplementationOnce(() => new Promise<SteerResult>((resolve) => { answer = resolve; }));
  test.submit("late reject");
  await waitFor(() => expect(answer).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "실행 중단" }));
  answer("rejected");
  await waitFor(() => screen.getByLabelText("다음 턴 대기열"));
  test.rerender(undefined);
  await Promise.resolve();
  expect(test.onSend).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "이어 보내기" })).toBeTruthy();
});

it("releases the stop hold when the pending steer is accepted", async () => {
  const test = setup("queued");
  let answer!: (value: SteerResult) => void;
  test.onSteer.mockImplementationOnce(() => new Promise<SteerResult>((resolve) => { answer = resolve; }));
  test.submit("accepted after stop");
  await waitFor(() => expect(answer).toBeTypeOf("function"));
  fireEvent.click(screen.getByRole("button", { name: "실행 중단" }));
  answer("queued");
  await waitFor(() => expect(test.input.value).toBe(""));
  test.onSteer.mockResolvedValueOnce("rejected");
  test.submit("later rejected");
  await waitFor(() => screen.getByLabelText("다음 턴 대기열"));
  test.rerender(undefined);
  await waitFor(() => expect(test.onSend).toHaveBeenCalledWith("later rejected"));
});
