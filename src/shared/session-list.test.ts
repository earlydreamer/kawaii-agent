import { expect, it } from "vitest";
import { parseGatewaySessionList } from "./session-list";

it("uses canonical Gateway IDs and preserves preview while rejecting malformed payloads", () => {
  expect(parseGatewaySessionList({ sessions: [{ id: "root", resolved_id: "tip", title: "대화", preview: "최근 내용" },
    { id: "tip", title: "duplicate" }] })).toEqual([{ id: "tip", title: "대화", preview: "최근 내용" }]);
  expect(parseGatewaySessionList({ sessions: [] })).toEqual([]);
  expect(() => parseGatewaySessionList({ data: [] })).toThrow("목록");
  expect(() => parseGatewaySessionList({ sessions: [{ title: "missing ID" }] })).toThrow("식별자");
});
