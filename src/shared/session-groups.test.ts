import { describe, expect, it } from "vitest";
import type { SessionListItem } from "./session-list";
import { groupTelegramSessions, sessionArea, sessionSourceLabel, splitSessionsByArea } from "./session-groups";

function item(overrides: Partial<SessionListItem>): SessionListItem {
  return { id: Math.random().toString(36).slice(2), ...overrides };
}

describe("sessionArea", () => {
  it("classifies by source with telegram/origin precedence", () => {
    expect(sessionArea(item({ source: "cron" }))).toBe("cron");
    expect(sessionArea(item({ source: "telegram" }))).toBe("telegram");
    // source가 없거나 다른 값이어도 origin의 platform이 telegram이면 텔레그램이다.
    expect(sessionArea(item({ source: "api", origin: { platform: "telegram" } }))).toBe("telegram");
    expect(sessionArea(item({ source: "api_server" }))).toBe("api");
    expect(sessionArea(item({ source: "webhook" }))).toBe("api");
    expect(sessionArea(item({ source: "cli" }))).toBe("conversation");
    expect(sessionArea(item({ source: "desktop" }))).toBe("conversation");
    // 이 앱이 session.create로 만든 세션은 gui로 돌아온다. 백엔드는 desktop과 같은 표면으로 본다.
    expect(sessionArea(item({ source: "gui" }))).toBe("conversation");
    expect(sessionArea(item({ source: " GUI " }))).toBe("conversation");
    expect(sessionArea(item({ source: "tui" }))).toBe("conversation");
    expect(sessionArea(item({ source: "discord" }))).toBe("messaging");
    expect(sessionArea(item({ source: "slack" }))).toBe("messaging");
    for (const source of ["teams", "whatsapp_cloud", "irc", "line", "simplex", "buzz", "ntfy", "raft", "googlechat", "google_chat"]) {
      expect(sessionArea(item({ source }))).toBe("messaging");
    }
  });

  it("keeps internal and unknown sources out of the conversation area", () => {
    expect(sessionArea(item({ source: "kanban" }))).toBe("other");
    expect(sessionArea(item({ source: "tool" }))).toBe("other");
    expect(sessionArea(item({ source: "oneshot" }))).toBe("other");
    // 확인되지 않은 커스텀 출처는 대화로 확정하지 않는다.
    expect(sessionArea(item({ source: "from-future" }))).toBe("other");
    // 출처가 없는 구버전 서버 행도 기타에 둔다.
    expect(sessionArea(item({}))).toBe("other");
  });
});

describe("splitSessionsByArea", () => {
  it("splits a mixed list into display areas", () => {
    const list = [
      item({ id: "c1", source: "cli" }),
      item({ id: "tg1", source: "telegram" }),
      item({ id: "cr1", source: "cron" }),
      item({ id: "a1", source: "api_server" }),
      item({ id: "m1", source: "discord" }),
      item({ id: "x1" }),
    ];
    const areas = splitSessionsByArea(list);
    expect(areas.conversations.map((s) => s.id)).toEqual(["c1"]);
    expect(areas.telegram.map((s) => s.id)).toEqual(["tg1"]);
    expect(areas.cron.map((s) => s.id)).toEqual(["cr1"]);
    expect(areas.api.map((s) => s.id)).toEqual(["a1"]);
    expect(areas.messaging.map((s) => s.id)).toEqual(["m1"]);
    expect(areas.other.map((s) => s.id)).toEqual(["x1"]);
  });
});

describe("groupTelegramSessions", () => {
  it("groups by bot, room, and thread and leaves unknown fields empty", () => {
    const list = [
      item({ id: "s1", origin: { platform: "telegram", transportProfile: "main", chatId: "100", chatType: "private", chatName: "샬럿", threadId: "7", chatTopic: "배포" }, lastActive: 30 }),
      item({ id: "s2", origin: { platform: "telegram", transportProfile: "main", chatId: "100", chatType: "private", chatName: "샬럿" }, lastActive: 20 }),
      item({ id: "s3", origin: { platform: "telegram", chatId: "-200", chatType: "supergroup", chatName: "개발 그룹" }, lastActive: 10 }),
      item({ id: "s4", source: "telegram", lastActive: 5 }),
    ];
    const bots = groupTelegramSessions(list);
    expect(bots.map((bot) => bot.transportProfile)).toEqual(["main", undefined]);
    const main = bots[0];
    expect(main.rooms).toHaveLength(1);
    const room = main.rooms[0];
    expect(room.label).toBe("샬럿");
    expect(room.chatType).toBe("private");
    expect(room.threads.map((thread) => thread.key)).toEqual(["7", ""]);
    expect(room.threads[0].label).toBe("배포");
    expect(room.threads[0].sessions.map((s) => s.id)).toEqual(["s1"]);
    expect(room.threads[1].sessions.map((s) => s.id)).toEqual(["s2"]);
    const unknown = bots[1];
    // transport_profile이 없는 기록은 봇을 추측하지 않는다.
    expect(unknown.transportProfile).toBeUndefined();
    expect(unknown.rooms.map((room) => room.chatId)).toEqual(["-200", undefined]);
  });

  it("sorts rooms and threads by latest activity", () => {
    const list = [
      item({ id: "old", origin: { platform: "telegram", chatId: "1" }, lastActive: 10 }),
      item({ id: "new", origin: { platform: "telegram", chatId: "2" }, lastActive: 90 }),
      item({ id: "t1", origin: { platform: "telegram", chatId: "3", threadId: "a" }, lastActive: 10 }),
      item({ id: "t2", origin: { platform: "telegram", chatId: "3", threadId: "b" }, lastActive: 50 }),
    ];
    const bot = groupTelegramSessions(list)[0];
    expect(bot.rooms.map((room) => room.chatId)).toEqual(["2", "3", "1"]);
    expect(bot.rooms[1].threads.map((thread) => thread.key)).toEqual(["b", "a"]);
  });
});

describe("sessionSourceLabel", () => {
  it("translates known sources and keeps unknown ids as-is", () => {
    expect(sessionSourceLabel("api_server")).toBe("API");
    expect(sessionSourceLabel("telegram")).toBe("Telegram");
    expect(sessionSourceLabel("gui")).toBe("앱");
    expect(sessionSourceLabel("teams")).toBe("Microsoft Teams");
    expect(sessionSourceLabel("whatsapp_cloud")).toBe("WhatsApp");
    expect(sessionSourceLabel("google_chat")).toBe("Google Chat");
    expect(sessionSourceLabel("googlechat")).toBe("Google Chat");
    expect(sessionSourceLabel("ntfy")).toBe("ntfy");
    expect(sessionSourceLabel("simplex")).toBe("SimpleX Chat");
    expect(sessionSourceLabel("from-future")).toBe("from-future");
    expect(sessionSourceLabel(undefined)).toBeUndefined();
  });
});
