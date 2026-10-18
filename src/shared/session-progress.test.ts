import { expect, it } from "vitest";
import { reconcileSubagents, updateNotices, updateSubagents } from "./session-progress";
import { applyDisplayEvent, toChatMessages, storedReasoningText } from "./display-messages";

it("replaces keyed notices, clears only the named key and preserves the official lifetime", () => {
  let notices = updateNotices([], "notification.show", { text: "first", level: "warn", kind: "sticky" }, "credits", 100);
  notices = updateNotices(notices, "notification.show", { text: "other", level: "info", kind: "ttl", ttl_ms: 200 }, "other", 100);
  notices = updateNotices(notices, "notification.show", { text: "replacement", level: "error", kind: "sticky" }, "credits", 110);
  expect(notices).toHaveLength(2);
  expect(notices.find(notice => notice.id === "credits")).toMatchObject({ text: "replacement", level: "error" });
  expect(notices.find(notice => notice.id === "credits")?.expiresAt).toBeUndefined();
  expect(updateNotices(notices, "notification.clear", { key: "credits" }, "", 120)).toEqual([expect.objectContaining({ id: "other", expiresAt: 300 })]);
  expect(updateNotices(notices, "notification.clear", { key: "missing" }, "", 301)).toEqual([expect.objectContaining({ id: "credits" })]);
});

it("keeps native child identities and never turns a late progress frame into a new run", () => {
  let children = updateSubagents([], "subagent.start", { subagent_id: "child", parent_id: "parent", child_session_id: "stored-child", delegation_id: "batch", goal: "audit", task_index: 1 });
  children = updateSubagents(children, "subagent.complete", { subagent_id: "child", status: "failed", summary: "denied" });
  expect(children[0]).toMatchObject({ id: "child", parentId: "parent", childSessionId: "stored-child", delegationId: "batch", taskIndex: 1, status: "failed", terminal: true, summary: "denied" });
  expect(updateSubagents(children, "subagent.progress", { subagent_id: "child", status: "running" })).toBe(children);
  expect(updateSubagents(children, "subagent.start", { goal: "no id" })).toBe(children);
  expect(updateSubagents([], "subagent.complete", { subagent_id: "unknown" })[0]).toMatchObject({ terminal: true, status: undefined });
});

it("does not overwrite live progress or a terminal child with an older roster", () => {
  const before = updateSubagents([], "subagent.start", { subagent_id: "a", goal: "A" });
  let current = updateSubagents(before, "subagent.complete", { subagent_id: "a", status: "completed", summary: "done" });
  current = updateSubagents(current, "subagent.start", { subagent_id: "new", goal: "new" });
  const merged = reconcileSubagents(current, before, [{ subagent_id: "a", status: "running" }, { subagent_id: "b", status: "running", goal: "B" }]);
  expect(merged).toEqual(expect.arrayContaining([expect.objectContaining({ id: "a", status: "completed" }), expect.objectContaining({ id: "new" }), expect.objectContaining({ id: "b" })]));
  const unchanged = updateSubagents([], "subagent.start", { subagent_id: "gone" });
  expect(reconcileSubagents(unchanged, unchanged, [])).toEqual([]);
});

it("keeps streamed reasoning separate and uses the Desktop completed-block replacement boundary", () => {
  let messages = applyDisplayEvent([], { type: "conversation.reasoning", runId: "r", text: "partial", replace: false });
  messages = applyDisplayEvent(messages, { type: "conversation.reasoning", runId: "r", text: "complete reasoning", replace: true });
  messages = applyDisplayEvent(messages, { type: "conversation.delta", runId: "r", text: "answer" });
  messages = applyDisplayEvent(messages, { type: "conversation.reasoning", runId: "r", text: "late block", replace: true });
  messages = applyDisplayEvent(messages, { type: "run.completed", runId: "r", output: "final answer" });
  expect(messages).toEqual([expect.objectContaining({ role: "assistant", text: "final answer", reasoning: "complete reasoning" })]);
  expect(toChatMessages([{ role: "assistant", content: "saved", reasoning_content: "saved thought" }])[0].reasoning).toBe("saved thought");
  expect(toChatMessages([{ role: "assistant", content: "saved", display_reasoning: "", reasoning: "hidden" }])[0].reasoning).toBeUndefined();
  expect(storedReasoningText({ display_reasoning: null, reasoning: "hidden" })).toBeUndefined();
  expect(storedReasoningText({ reasoning_details: [{ type: "provider.native_assistant", data: "opaque", messages: [{ content: [
    { type: "text", text: "public answer" }, { type: "thinking", thinking: "readable thought", signature: "signed opaque" },
  ] }] }] })).toBe("readable thought");
  expect(storedReasoningText({ reasoning_details: "[invalid JSON" })).toBeUndefined();
});
