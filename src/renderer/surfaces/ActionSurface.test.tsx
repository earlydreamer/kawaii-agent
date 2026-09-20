/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActionSurface } from "./ActionSurface";

afterEach(cleanup);

it("forwards the displayed approval ID and keeps a failed response actionable", async () => {
  const resolve = vi.fn().mockRejectedValue(new Error("expired request"));
  render(<ActionSurface action={{ generation: 1, liveSessionId: "live", sessionId: "stored", runId: "display-only", actionId: "server-request", kind: "approval", choices: ["deny"] }}
    onResolve={resolve} onClarify={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "거부" }));
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("deny", expect.objectContaining({ actionId: "server-request", sessionId: "stored", generation: 1 })));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "expired request");
  expect(screen.getByRole("button", { name: "거부" })).toHaveProperty("disabled", false);
});

it("sends the original clarify request and question IDs with entered answers", async () => {
  const clarify = vi.fn().mockResolvedValue(undefined);
  render(<ActionSurface action={{ generation: 1, liveSessionId: "live", sessionId: "stored", runId: "display-only", actionId: "server-question", kind: "clarify", choices: [],
    questions: [{ id: "qid-7", question: "어떤 색?", choices: ["파랑", "초록"], multiSelect: false }] }}
    onResolve={vi.fn()} onClarify={clarify} />);
  fireEvent.click(screen.getByLabelText("파랑"));
  fireEvent.click(screen.getByRole("button", { name: "답변 보내기" }));
  await waitFor(() => expect(clarify).toHaveBeenCalledWith(expect.objectContaining({ actionId: "server-question", sessionId: "stored", generation: 1 }), { "qid-7": "파랑" }));
});


it("isolates late response state from the next session's same-ID request", async () => {
  const first = { generation: 1, liveSessionId: "live-a", sessionId: "a", runId: "run-a", actionId: "same",
    kind: "approval" as const, choices: ["deny" as const] };
  let rejectFirst!: (reason: Error) => void, finishSecond!: () => void;
  const resolve = vi.fn().mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
    .mockImplementationOnce(() => new Promise<void>((resolve) => { finishSecond = resolve; }));
  const view = render(<ActionSurface action={first} onResolve={resolve} onClarify={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "거부" }));
  view.rerender(<ActionSurface action={{ ...first, liveSessionId: "live-b", sessionId: "b", runId: "run-b" }} onResolve={resolve} onClarify={vi.fn()} />);
  expect(screen.getByRole("button", { name: "거부" })).toHaveProperty("disabled", false);
  fireEvent.click(screen.getByRole("button", { name: "거부" }));
  await act(async () => rejectFirst(new Error("old response")));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("button", { name: "거부" })).toHaveProperty("disabled", true);
  await act(async () => finishSecond());
  expect(screen.getByRole("button", { name: "거부" })).toHaveProperty("disabled", false);
});

it("resets same-ID clarify answers for a new session and blocks an uncertain response", async () => {
  const first = { generation: 1, liveSessionId: "live-a", sessionId: "a", runId: "r", actionId: "same",
    kind: "clarify" as const, choices: [], questions: [{ id: "q", question: "답", choices: [], multiSelect: false }] };
  const clarify = vi.fn();
  const view = render(<ActionSurface action={first} onResolve={vi.fn()} onClarify={clarify} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "old" } });
  view.rerender(<ActionSurface action={{ ...first, liveSessionId: "live-b", sessionId: "b", submission: "uncertain" }} onResolve={vi.fn()} onClarify={clarify} />);
  expect(screen.getByRole("textbox")).toHaveProperty("value", "");
  expect(screen.getByRole("button", { name: "답변 보내기" })).toHaveProperty("disabled", true);
  expect(clarify).not.toHaveBeenCalled();
});
