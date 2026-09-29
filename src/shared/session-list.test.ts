import { expect, it } from "vitest";
import { parseGatewaySessionList, parseProfilesSessionList } from "./session-list";

it("uses canonical Gateway IDs and preserves preview while rejecting malformed payloads", () => {
  expect(parseGatewaySessionList({ sessions: [{ id: "root", resolved_id: "tip", title: "대화", preview: "최근 내용" },
    { id: "tip", title: "duplicate" }] })).toEqual([{ id: "tip", title: "대화", preview: "최근 내용" }]);
  expect(parseGatewaySessionList({ sessions: [] })).toEqual([]);
  expect(() => parseGatewaySessionList({ data: [] })).toThrow("목록");
  expect(() => parseGatewaySessionList({ sessions: [{ title: "missing ID" }] })).toThrow("식별자");
});

it("parses REST session rows into grouping metadata and drops malformed origins without dropping the row", () => {
  const parsed = parseProfilesSessionList({ total: 2, errors: [], sessions: [
    { id: "a", title: "대화", preview: "최근", source: "telegram", session_key: "p:tg:42:7",
      pinned: true, hidden: 1, last_active: 1700000000, started_at: 1699999999,
      origin_json: JSON.stringify({ platform: "telegram", chat_id: "42", chat_type: "group",
        chat_name: "개발", thread_id: "7", user_id: "x" }) },
    { id: "b", source: "cron", transport_profile: "main-bot", archived: true },
    { id: "a", title: "duplicate" },
  ] });
  expect(parsed).toMatchObject({ total: 2, errors: [] });
  expect(parsed.sessions).toHaveLength(2);
  expect(parsed.sessions[0]).toMatchObject({ id: "a", source: "telegram", sessionKey: "p:tg:42:7",
    pinned: true, hidden: true, lastActive: 1700000000000, startedAt: 1699999999000,
    origin: { platform: "telegram", chatId: "42", chatType: "group", chatName: "개발", threadId: "7" } });
  // 봇 프로필만 있고 origin이 없는 행은 transport_profile을 origin에 보존한다.
  expect(parsed.sessions[1]).toMatchObject({ id: "b", archived: true, origin: { transportProfile: "main-bot" } });
  expect(() => parseProfilesSessionList({ data: [] })).toThrow("목록");
  expect(() => parseProfilesSessionList({ sessions: [{ title: "x" }] })).toThrow("식별자");
  const degraded = parseProfilesSessionList({ sessions: [{ id: "c", origin_json: "not-json" }, { id: "d", origin_json: 7 }] });
  expect(degraded.sessions.map((session) => session.id)).toEqual(["c", "d"]);
  expect(degraded.sessions[0].origin).toBeUndefined();
});
