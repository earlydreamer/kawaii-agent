import type { DeliveryStatus, HarnessEvent } from "./events";
import type { ApprovalChoice, ConnectionSummary, MessageImage } from "./protocol";
import type { ApprovalBoundary, ApprovalEffect, ApprovalJob, ApprovalKind, ApprovalTarget } from "./approval-target";
import type { GatewayNotice, SessionProgress } from "./session-progress";

/** Stored-session anchor plus main-generated generation/run tokens; live IDs stay in main. */
export interface ActionReference {
  generation: number;
  sessionId: string;
  runId: string;
  actionId: string;
  kind: "approval" | "clarify";
}

export interface PendingAction extends ActionReference {
  command?: string;
  /** 승인 카드 종류(`command`·`access`·`network`·`schedule`·`schedule_edit`). */
  approvalKind?: ApprovalKind;
  description?: string;
  /** 배치 예약 승인 카드의 선택 가능 작업 목록. */
  jobs?: ApprovalJob[];
  /** 배치 예약 승인 카드의 현재 선택된 1-based 작업 번호 목록(모든 창 공유). */
  selectedJobs?: number[];
  /** 배치 예약 승인 카드의 main 확정 선택 리비전. */
  selectionVersion?: number;
  /** 승인이 필요한 정책 근거 문구. */
  why?: string;
  /** 대화를 이어서 보내면 자동으로 닫히는 선택 제안 카드 여부. */
  optional?: boolean;
  /** 명령/권한이 실행되는 호스트 식별자. */
  runsOn?: string;
  /** 샌드박스 실행 환경·마운트·네트워크 경계 요약. */
  boundary?: ApprovalBoundary;
  /** 전송·초안 저장·삭제 등 외부 영향 요약. */
  effect?: ApprovalEffect;
  /** 폴더·사이트 승인 카드의 대상. 없으면 명령/예약 카드다. */
  target?: ApprovalTarget;
  choices: ApprovalChoice[];
  questions?: Array<{ id: string; question: string; choices: string[]; multiSelect: boolean; answer?: string | null }>;
  submission?: "sending" | "uncertain";
}

export function actionKey(action: ActionReference): string {
  return JSON.stringify([action.generation, action.sessionId, action.runId, action.kind, action.actionId]);
}

export interface DisplayMessage {
  id: string;
  role: "user" | "assistant" | "system";
  rowId?: number;
  displayKind?: string;
  text: string;
  reasoning?: string;
  runId?: string;
  delivery?: DeliveryStatus;
  images?: MessageImage[];
}

export interface ConversationDisplay {
  sessionId: string;
  messages: DisplayMessage[];
  error?: string;
}

export interface SurfaceRuntime {
  generation: number;
  connection: ConnectionSummary;
  activeRuns: Array<{ runId: string; sessionId: string }>;
  pendingActions: PendingAction[];
  progress?: SessionProgress;
  notices?: GatewayNotice[];
}

export interface SurfaceSnapshot extends SurfaceRuntime {
  revision: number;
  display?: ConversationDisplay;
}

export interface SurfaceEvent extends SurfaceRuntime {
  revision: number;
  event: HarnessEvent;
}
