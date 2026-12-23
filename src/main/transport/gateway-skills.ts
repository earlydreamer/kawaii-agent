import type { HermesSkill } from "../../shared/protocol";
import type { GatewayRequest } from "./gateway-conversation";

type Row = Record<string, unknown>;
function row(value: unknown): Row { return value && typeof value === "object" && !Array.isArray(value) ? value as Row : {}; }

/** commands.catalog and command.dispatch use the server process's profile. */
export async function gatewaySkills(request: GatewayRequest, remoteProfile?: string): Promise<HermesSkill[]> {
  if (remoteProfile) {
    const [home, profiles] = await Promise.all([
      request<Row>("config.get", { key: "profile" }), request<Row>("profiles.list", { include_sessions: false }),
    ]);
    const selected = Array.isArray(profiles.profiles) ? profiles.profiles.map(row).find((p) => p.name === remoteProfile) : undefined;
    if (!selected?.path || selected.path !== home.home) {
      throw new Error("이 서버의 스킬 목록은 선택한 프로필에 연결되지 않아요. 해당 프로필 전용 Gateway에 연결해주세요.");
    }
  }
  const catalog = await request<Row>("commands.catalog");
  if (!catalog.skills || !Array.isArray(catalog.pairs)) throw new Error("서버의 스킬 목록 형식을 확인하지 못했어요.");
  const skills = row(catalog.skills);
  // warning은 권고 메모까지 담는다 — 목록이 비어 있을 때만 실패로 본다(legacy#294).
  if (catalog.warning && !Object.keys(skills).length) throw new Error("서버가 스킬 목록을 완전히 불러오지 못했어요. 잠시 뒤 다시 시도해주세요.");
  const commands = row(catalog.canon);
  const descriptions = new Map(catalog.pairs.filter(Array.isArray).map((pair) => [pair[0], pair[1]]));
  return Object.keys(skills).filter((key) => /^\/[^\s/]+$/.test(key) && !Object.hasOwn(commands, key.toLowerCase()))
    .map((key) => ({ name: key.slice(1), ...(typeof descriptions.get(key) === "string" ? { description: descriptions.get(key) as string } : {}) }));
}

export function skillInvocation(text: string): { name: string; arg: string } | undefined {
  const match = /^\/([^\s/]+)(?:\s+([\s\S]*))?$/.exec(text);
  return match ? { name: match[1], arg: match[2] ?? "" } : undefined;
}

export async function dispatchSkill(request: GatewayRequest, sessionId: string, invocation: { name: string; arg: string }): Promise<string> {
  const result = await request<Row>("command.dispatch", { session_id: sessionId, ...invocation });
  if (result.type !== "skill" || typeof result.message !== "string" || !result.message.trim()) {
    throw new Error("서버가 스킬 입력을 반환하지 않았어요. 메시지를 전송하지 않았으니 스킬 목록을 다시 확인해주세요.");
  }
  return result.message;
}
