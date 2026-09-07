import { describe, expect, it } from "vitest";
import { parseSessionList, parseGatewaySessionList } from "./session-list";

describe("parseSessionList", () => {
  it("reads session ids and titles from a list payload", () => {
    expect(parseSessionList({
      object: "list",
      data: [
        { id: "sess-2", title: "새 대화" },
        { id: "sess-1", title: "이전" },
      ],
    })).toEqual([
      { id: "sess-2", title: "새 대화" },
      { id: "sess-1", title: "이전" },
    ]);
  });

  it("keeps parent_session_id as fork origin", () => {
    expect(parseSessionList({
      data: [{ id: "child", title: "분기", parent_session_id: "sess-1" }],
    })).toEqual([
      { id: "child", title: "분기", parentSessionId: "sess-1" },
    ]);
  });

  it("skips rows without ids", () => {
    expect(parseSessionList({ data: [{ title: "x" }, { id: "ok" }] })).toEqual([
      { id: "ok", title: null },
    ]);
  });
});

it("uses canonical Gateway IDs and preserves preview while rejecting malformed payloads", () => {
  expect(parseGatewaySessionList({ sessions: [{ id: "root", resolved_id: "tip", title: "대화", preview: "최근 내용" },
    { id: "tip", title: "duplicate" }] })).toEqual([{ id: "tip", title: "대화", preview: "최근 내용" }]);
  expect(parseGatewaySessionList({ sessions: [] })).toEqual([]);
  expect(() => parseGatewaySessionList({ data: [] })).toThrow("목록");
  expect(() => parseGatewaySessionList({ sessions: [{ title: "missing ID" }] })).toThrow("식별자");
});
