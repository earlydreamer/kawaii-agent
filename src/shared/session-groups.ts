/**
 * 세션 목록을 탐색 영역으로 나누는 순수 분류기. 공식 Hermes Desktop의
 * `lib/session-source.ts` 분류(LOCAL/MESSAGING)를 기준으로 하되, Telegram만 트리로
 * 묶고 API 출처는 별도 영역으로 둔다. 확인되지 않은 source는 기타 출처로 남기고
 * 내 대화로 확정하지 않는다.
 */
import { SESSION_LIST_CRON_SOURCE, SESSION_LIST_INTERNAL_SOURCES, type SessionListItem } from "./session-list";

export type SessionArea = "conversation" | "telegram" | "messaging" | "cron" | "api" | "other";

/**
 * 로컬 사람 대화 출처. 공식 Desktop의 LOCAL_SESSION_SOURCE_IDS에서 내부 출처(kanban·oneshot,
 * INTERNAL_SOURCES로 먼저 거른다)와 범위 밖인 acp를 뺀 집합에 `gui`를 더한 것이다.
 * `gui`는 공식 백엔드가 desktop과 같은 표면으로 묶고(gateway/session_policy.py SURFACES·SURFACE_GROUPS),
 * 공식 Desktop도 session.create를 source 'gui'로 보내지만(apps/desktop canonical-protocol.ts),
 * 공식 Desktop 목록의 LOCAL_SESSION_SOURCE_IDS에는 없다.
 * 이 앱(모바일 포함)이 만든 세션이 gui로 돌아오므로 내 대화로 둔다. [REVISE] docs/hermes-api-contract.md 참고.
 */
export const LOCAL_SESSION_SOURCES = ["cli", "codex", "desktop", "gateway", "gui", "local", "tui"] as const;
const LOCAL_SOURCES = new Set<string>(LOCAL_SESSION_SOURCES);
/** API 성 출처. 공식은 messaging에 두지만 탐색 표면에서는 자동 흐름과 함께 별도 영역으로 둔다. */
export const API_SESSION_SOURCES = ["api", "api_server", "webhook"] as const;
const API_SOURCES = new Set<string>(API_SESSION_SOURCES);
/** Telegram 외 외부 메신저 출처 — 공식 Desktop의 MESSAGING_SESSION_SOURCE_IDS에서 telegram·api 계열을 뺀 집합. */
export const MESSAGING_SESSION_SOURCES = [
  "discord", "slack", "mattermost", "matrix", "signal", "whatsapp", "whatsapp_cloud", "bluebubbles",
  "photon", "homeassistant", "email", "sms", "irc", "line", "simplex", "buzz", "ntfy", "raft",
  "teams", "googlechat", "google_chat", "weixin", "wecom", "qqbot", "yuanbao",
  "dingtalk", "feishu",
] as const;
const MESSAGING_SOURCES = new Set<string>(MESSAGING_SESSION_SOURCES);
const INTERNAL_SOURCES = new Set<string>(SESSION_LIST_INTERNAL_SOURCES);

export function sessionArea(session: Pick<SessionListItem, "source" | "origin">): SessionArea {
  const source = session.source?.trim().toLowerCase();
  if (source === SESSION_LIST_CRON_SOURCE) return "cron";
  if (source === "telegram" || session.origin?.platform === "telegram") return "telegram";
  if (source && API_SOURCES.has(source)) return "api";
  if (source && MESSAGING_SOURCES.has(source)) return "messaging";
  if (source && INTERNAL_SOURCES.has(source)) return "other";
  if (source && LOCAL_SOURCES.has(source)) return "conversation";
  return "other";
}

/** 출처 표시 라벨. 알 수 없는 값은 원문을 그대로 보여 오분류를 막는다. */
export function sessionSourceLabel(source?: string): string | undefined {
  const id = source?.trim().toLowerCase();
  if (!id) return undefined;
  const labels: Record<string, string> = {
    api: "API", api_server: "API", bluebubbles: "iMessage", buzz: "Buzz", cli: "CLI", codex: "Codex",
    cron: "자동 실행", desktop: "데스크톱", dingtalk: "DingTalk", discord: "Discord", email: "Email",
    feishu: "Feishu", gateway: "Gateway", google_chat: "Google Chat", googlechat: "Google Chat",
    gui: "앱", homeassistant: "Home Assistant", irc: "IRC", kanban: "Kanban", line: "LINE",
    local: "로컬", matrix: "Matrix", mattermost: "Mattermost", ntfy: "ntfy", oneshot: "일회성",
    photon: "iMessage", qqbot: "QQ", raft: "Raft", signal: "Signal", simplex: "SimpleX Chat",
    slack: "Slack", sms: "SMS", subagent: "서브에이전트", teams: "Microsoft Teams",
    telegram: "Telegram", tool: "도구", tui: "TUI", webhook: "Webhook", wecom: "WeCom",
    weixin: "WeChat", whatsapp: "WhatsApp", whatsapp_cloud: "WhatsApp", yuanbao: "Yuanbao",
  };
  return labels[id] ?? id;
}

export interface TelegramThreadGroup {
  /** 토픽 없는 행은 빈 문자열 키로 방의 직속 대화에 둔다. */
  key: string;
  threadId?: string;
  /** chat_topic은 서버가 보장하는 주제 이름이 아니라 표시용 보조 텍스트다. */
  label?: string;
  sessions: SessionListItem[];
}

export interface TelegramRoomGroup {
  /** chat_id가 없는 행만 `unknown` 키로 묶는다. */
  chatId?: string;
  label: string;
  chatType?: string;
  threads: TelegramThreadGroup[];
  /** 그룹 대표 시각 — 최근 활동순 정렬용. */
  lastActive?: number;
}

export interface TelegramBotGroup {
  /** transport_profile이 없는 기록은 빈 문자열 키(봇 미확인)로 둔다. 추측으로 봇을 붙이지 않는다. */
  transportProfile?: string;
  rooms: TelegramRoomGroup[];
  lastActive?: number;
}

function latestActive(sessions: SessionListItem[]): number | undefined {
  let latest: number | undefined;
  for (const session of sessions) {
    const value = session.lastActive ?? session.startedAt;
    if (value !== undefined && (latest === undefined || value > latest)) latest = value;
  }
  return latest;
}

/**
 * Telegram 세션을 봇 → 방 → 토픽 → 세션 트리로 묶는다.
 * 방 라벨은 chat_name(표시 이름), 토픽 라벨은 chat_topic(기술문)까지만 쓰고,
 * 봇은 transport_profile이 있는 행만 단계를 만든다.
 */
export function groupTelegramSessions(sessions: SessionListItem[]): TelegramBotGroup[] {
  const bots = new Map<string, { profile?: string; rooms: Map<string, TelegramRoomGroup> }>();
  for (const session of sessions) {
    const origin = session.origin;
    const botKey = origin?.transportProfile ?? "";
    const chatId = origin?.chatId;
    const roomKey = chatId ?? "";
    let bot = bots.get(botKey);
    if (!bot) {
      bot = { profile: botKey || undefined, rooms: new Map() };
      bots.set(botKey, bot);
    }
    let room = bot.rooms.get(roomKey);
    if (!room) {
      room = { chatId, label: origin?.chatName ?? chatId ?? "", chatType: origin?.chatType, threads: [] };
      bot.rooms.set(roomKey, room);
    }
    const threadId = origin?.threadId;
    let thread = room.threads.find((entry) => entry.key === (threadId ?? ""));
    if (!thread) {
      thread = { key: threadId ?? "", threadId, label: origin?.chatTopic, sessions: [] };
      room.threads.push(thread);
    }
    thread.sessions.push(session);
  }
  const groups: TelegramBotGroup[] = [];
  for (const bot of bots.values()) {
    const rooms = [...bot.rooms.values()];
    for (const room of rooms) {
      for (const thread of room.threads) {
        thread.sessions.sort(sortByActivity);
      }
      room.threads.sort((left, right) => (latestActive(right.sessions) ?? 0) - (latestActive(left.sessions) ?? 0));
      room.lastActive = latestActive(room.threads.flatMap((thread) => thread.sessions));
    }
    rooms.sort((left, right) => (right.lastActive ?? 0) - (left.lastActive ?? 0));
    groups.push({ transportProfile: bot.profile, rooms, lastActive: latestActive(rooms.flatMap((room) => room.threads.flatMap((thread) => thread.sessions))) });
  }
  groups.sort((left, right) => (right.lastActive ?? 0) - (left.lastActive ?? 0));
  return groups;
}

export function sortByActivity(left: SessionListItem, right: SessionListItem): number {
  return (right.lastActive ?? right.startedAt ?? 0) - (left.lastActive ?? left.startedAt ?? 0);
}

/** 목록을 탐색 영역별로 나눈다. 반환 순서가 표시 순서다. */
export function splitSessionsByArea(sessions: SessionListItem[]): {
  conversations: SessionListItem[];
  telegram: SessionListItem[];
  messaging: SessionListItem[];
  cron: SessionListItem[];
  api: SessionListItem[];
  other: SessionListItem[];
} {
  const areas = {
    conversations: [] as SessionListItem[],
    telegram: [] as SessionListItem[],
    messaging: [] as SessionListItem[],
    cron: [] as SessionListItem[],
    api: [] as SessionListItem[],
    other: [] as SessionListItem[],
  };
  for (const session of sessions) {
    const area = sessionArea(session);
    if (area === "conversation") areas.conversations.push(session);
    else if (area === "telegram") areas.telegram.push(session);
    else if (area === "messaging") areas.messaging.push(session);
    else if (area === "cron") areas.cron.push(session);
    else if (area === "api") areas.api.push(session);
    else areas.other.push(session);
  }
  return areas;
}
