/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ActionSurface } from "./ActionSurface";

afterEach(cleanup);

it("forwards the displayed approval ID and keeps a failed response actionable", async () => {
  const resolve = vi.fn().mockRejectedValue(new Error("expired request"));
  render(<ActionSurface action={{ runId: "display-only", actionId: "server-request", kind: "approval", choices: ["deny"] }}
    onResolve={resolve} onClarify={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "거부" }));
  await waitFor(() => expect(resolve).toHaveBeenCalledWith("deny", "server-request"));
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", "expired request");
  expect(screen.getByRole("button", { name: "거부" })).toHaveProperty("disabled", false);
});

it("sends the original clarify request and question IDs with entered answers", async () => {
  const clarify = vi.fn().mockResolvedValue(undefined);
  render(<ActionSurface action={{ runId: "display-only", actionId: "server-question", kind: "clarify", choices: [],
    questions: [{ id: "qid-7", question: "어떤 색?", choices: ["파랑", "초록"], multiSelect: false }] }}
    onResolve={vi.fn()} onClarify={clarify} />);
  fireEvent.click(screen.getByLabelText("파랑"));
  fireEvent.click(screen.getByRole("button", { name: "답변 보내기" }));
  await waitFor(() => expect(clarify).toHaveBeenCalledWith("server-question", { "qid-7": "파랑" }));
});
