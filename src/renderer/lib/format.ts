import type { ApprovalChoice } from "../../shared/protocol";
import type { ApprovalKind, ApprovalTarget } from "../../shared/approval-target";
import type { WindowRole } from "../types";

export function resolveWindowRole(): WindowRole {
  const value = new URLSearchParams(window.location.search).get("window");
  return value === "activity" || value === "action" || value === "history" || value === "management" || value === "pet"
    ? value
    : "character";
}

export function toErrorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // Electron wraps rejected ipcRenderer.invoke calls with the internal channel.
  // Remove only that leading wrapper; preserve the original user-facing message.
  return message.replace(/^Error invoking remote method '[^'\r\n]+': (?:Error: )?/, "");
}

export function profileDisplayName(profileId?: string, model?: string): string {
  return profileId?.trim() || model?.trim() || "Hermes";
}

/** 서버가 session.info로 보고한 실제 프로필 — 고정 라벨과 다를 때만 ` → <실제>`를 붙인다. */
export function serverProfileSuffix(profileId: string | undefined, serverProfile: string | undefined): string {
  const actual = serverProfile?.trim();
  if (!actual || actual === profileId?.trim()) return "";
  return ` → ${actual}`;
}

export { appendAssistantDelta, replaceAssistantFinal, toChatMessages, contentToText } from "../../shared/display-messages";

export function sanitizePreview(value: string): string {
  return value.replace(/\s+/g, " ").trim().slice(0, 160);
}

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function characterStateLabel(state: string): string {
  return (
    {
      idle: "대기 중",
      typing: "입력 중",
      dragging: "이동 중",
      thinking: "생각 중",
      speaking: "응답 중",
      working: "작업 중",
      "awaiting-action": "확인 필요",
      error: "실행하지 못했어요",
      "connection-error": "연결 확인 필요",
      "tool-error": "도구 실행에 실패했어요",
      ok: "알겠어요",
      greeting: "연결됐어요",
      sleepy: "쉬고 있어요",
      done: "완료했어요",
      celebrating: "완료했어요",
    }[state] ?? state
  );
}

export function connectionStateLabel(state: string): string {
  return (
    {
      connected: "연결됨",
      connecting: "연결 중",
      reconnecting: "재연결 중",
      disconnected: "연결 끊김",
      error: "연결 오류",
    }[state] ?? state
  );
}

/** 승인 카드 종류별 문구. 대상이나 예약·유료 작업 종류가 없으면 명령 카드다. */
export function approvalCopy(target?: ApprovalTarget, approvalKind?: ApprovalKind) {
  if (target?.kind === "access") return { title: "폴더 접근을 허용할까요?", docked: "이 폴더에 접근해도 될까요?",
    group: "폴더 접근 허용 요청", subject: "요청", pending: "폴더 접근 허용이 필요해요" };
  if (target?.kind === "network") return { title: "사이트 접속을 허용할까요?", docked: "이 사이트에 접속해도 될까요?",
    group: "사이트 접속 허용 요청", subject: "요청", pending: "사이트 접속 허용이 필요해요" };
  if (approvalKind === "schedule") return { title: "예약 작업을 등록할까요?", docked: "이 예약 작업을 등록할까요?",
    group: "예약 작업 등록 요청", subject: "예약 요청", pending: "예약 작업 등록 확인이 필요해요" };
  if (approvalKind === "schedule_edit") return { title: "예약 작업을 변경할까요?", docked: "이 예약 작업을 변경할까요?",
    group: "예약 작업 변경 요청", subject: "예약 변경 요청", pending: "예약 작업 변경 확인이 필요해요" };
  if (approvalKind === "spend") return { title: "유료 작업을 시작할까요?", docked: "이 유료 작업을 시작할까요?",
    group: "유료 작업 시작 요청", subject: "유료 작업 요청", pending: "유료 작업 시작 확인이 필요해요" };
  return { title: "명령 실행을 허용할까요?", docked: "이 명령을 실행할까요?",
    group: "명령 실행 허용 요청", subject: "명령", pending: "명령 실행 허용이 필요해요" };
}

export function approvalLabel(choice: ApprovalChoice): string {
  return {
    once: "이번 한 번 허용",
    session: "이 세션 동안 허용",
    always: "항상 허용",
    deny: "거부",
  }[choice];
}
