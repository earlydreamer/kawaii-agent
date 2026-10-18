/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ConversationLog } from "./ConversationLog";
import type { DisplayMessage } from "../../shared/surface-state";

afterEach(cleanup);
const messages: DisplayMessage[] = [{ id: "row-1", rowId: 1, role: "user", text: "question" }, { id: "row-2", rowId: 2, role: "assistant", text: "answer" }];
const props = { companionName: "Hermes", connection: { state: "connected" as const }, connectionEpoch: 1, targetKey: "target", busy: false, restoreDisabled: false, onRestoreDraft: () => undefined };

it("binds regenerate to the last durable question and keeps undo separate", () => {
  const onUndo = vi.fn(async () => undefined), onRegenerate = vi.fn(async () => undefined);
  render(<ConversationLog {...props} messages={messages} onUndo={onUndo} onRegenerate={onRegenerate} />);
  fireEvent.click(screen.getByRole("button", { name: "마지막 답변 다시 생성" }));
  expect(onRegenerate).toHaveBeenCalledWith(1); expect(onUndo).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "마지막 턴 되돌리기" }));
  expect(onUndo).toHaveBeenCalledOnce();
});

it("does not offer a guessed regeneration for local-only, newer unanswered or steering inputs", () => {
  const onRegenerate = vi.fn(async () => undefined);
  const view = render(<ConversationLog {...props} messages={messages.map(message => ({ ...message, rowId: undefined }))} onRegenerate={onRegenerate} />);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "마지막 답변 다시 생성" }).disabled).toBe(true);
  view.rerender(<ConversationLog {...props} messages={[...messages, { id: "new", rowId: 3, role: "user", text: "new question" }]} onRegenerate={onRegenerate} />);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "마지막 답변 다시 생성" }).disabled).toBe(true);
  view.rerender(<ConversationLog {...props} messages={[{ ...messages[0], displayKind: "steer" }, messages[1]]} onRegenerate={onRegenerate} />);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "마지막 답변 다시 생성" }).disabled).toBe(true);
  expect(onRegenerate).not.toHaveBeenCalled();
});

it("disables both mutations while the current request or run is active", () => {
  render(<ConversationLog {...props} messages={messages} historyPending onUndo={vi.fn()} onRegenerate={vi.fn()} />);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "마지막 답변 다시 생성" }).disabled).toBe(true);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "마지막 턴 되돌리기" }).disabled).toBe(true);
});
