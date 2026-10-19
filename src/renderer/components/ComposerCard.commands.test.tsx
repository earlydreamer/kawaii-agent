/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ComposerCard } from "./ComposerCard";

afterEach(() => { cleanup(); Reflect.deleteProperty(window, "agentClient"); });
function setup(result: object = {}, activeRunId?: string) {
  const executeSessionCommand = vi.fn(async () => result), getSkills = vi.fn(async () => [{ name: "research" }]);
  Object.defineProperty(window, "agentClient", { configurable: true, value: { executeSessionCommand, getSkills } });
  const onSend = vi.fn(async () => ({ runId: "normal" })), onSteer = vi.fn(async () => {}), onSubmitted = vi.fn(), onLocalError = vi.fn();
  render(<ComposerCard connection={{ state: "connected", baseUrl: "http://fixture", profileId: "default", sessionId: "stored", generation: 1, capabilities: { features: { skills_api: true, run_submission: true, run_steer: true } } }}
    connectionEpoch={1} targetKey="one" activeRunId={activeRunId} conversationUnavailable={false} plusOpen={false} onPlusOpenChange={() => {}}
    onSend={onSend} onSteer={onSteer} onSubmitted={onSubmitted} onLocalError={onLocalError} onStop={() => {}} />);
  const input = screen.getByRole("textbox", { name: "메시지 입력" }) as HTMLTextAreaElement;
  const submit = (value: string) => { fireEvent.change(input, { target: { value } }); fireEvent.submit(screen.getByRole("form", { name: "메시지 작성" })); };
  return { executeSessionCommand, getSkills, onSend, onSteer, onSubmitted, onLocalError, input, submit };
}
it("prefills the exact official undo text after clearing the command, without submitting it", async () => {
  const test = setup({ prefill: " original text ", output: "official notice" }); test.submit("/undo 2");
  await waitFor(() => expect(test.input.value).toBe(" original text "));
  expect(test.executeSessionCommand).toHaveBeenCalledOnce(); expect(test.onSend).not.toHaveBeenCalled();
  expect(screen.getByLabelText("세션 명령 결과").textContent).toBe("official notice");
});
it("tracks retry's real returned user input rather than the destructive command", async () => {
  const test = setup({ receipt: { runId: "retry", text: "official user text" } }); test.submit("/retry");
  await waitFor(() => expect(test.onSubmitted).toHaveBeenCalledWith({ runId: "retry", text: "official user text" }));
  expect(test.input.value).toBe(""); expect(test.onSend).not.toHaveBeenCalled();
});
it.each(["/reasoning show", "/fast --global", "/missing", "/"])("keeps refused %s instead of silently sending it", async value => {
  const test = setup(); test.submit(value); await waitFor(() => expect(test.onLocalError).toHaveBeenCalledWith(expect.any(String)));
  expect(test.input.value).toBe(value); expect(test.executeSessionCommand).not.toHaveBeenCalled(); expect(test.onSend).not.toHaveBeenCalled();
});
it("does not steer a builtin during a run", async () => {
  const test = setup({}, "running"); test.submit("/fast"); await waitFor(() => expect(test.onLocalError).toHaveBeenCalledWith(expect.stringContaining("실행")));
  expect(test.input.value).toBe("/fast"); expect(test.onSteer).not.toHaveBeenCalled(); expect(test.executeSessionCommand).not.toHaveBeenCalled();
});
it("keeps command input after an RPC failure", async () => {
  const test = setup(); test.executeSessionCommand.mockRejectedValueOnce(new Error("failed")); test.submit("/undo");
  await waitFor(() => expect(test.onLocalError).toHaveBeenCalledWith("failed"));
  expect(test.input.value).toBe("/undo"); expect(test.executeSessionCommand).toHaveBeenCalledOnce();
});
