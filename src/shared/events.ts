import type {
  ApprovalChoice,
  ConnectionSummary,
  HermesMessage,
} from "./protocol";

export type ConnectionState = ConnectionSummary["state"];

/** queued: 서버 FIFO(소유자 큐 포함)에 접수됐지만 아직 턴이 시작되지 않음. */
export type DeliveryStatus = "sending" | "queued" | "accepted" | "failed" | "uncertain";

export type HarnessEvent =
  | ({ type: "connection.changed" } & ConnectionSummary)
  | {
      type: "session.ready";
      sessionId: string;
    }
  | {
      type: "session.history";
      sessionId: string;
      messages: HermesMessage[];
    }
  | {
      type: "conversation.user";
      runId: string;
      sessionId?: string;
      text: string;
      /** 실행 중 세션 복원 시 서버가 제공한 사용자 입력/내부 알림 구분을 보존한다. */
      displayKind?: string;
      displayMetadata?: unknown;
      images?: import("./protocol").MessageImage[];
      delivery?: DeliveryStatus;
    }
  | {
      type: "conversation.delivery";
      runId: string;
      sessionId?: string;
      status: DeliveryStatus;
      images?: import("./protocol").MessageImage[];
      /** file.attach의 ref_text가 붙은 최종 제출 텍스트 — 라이브 표시를 저장 히스토리와 맞춘다. */
      text?: string;
    }
  | {
      type: "run.started";
      runId: string;
      sessionId: string;
    }
  | {
      type: "conversation.delta";
      runId: string;
      sessionId?: string;
      text: string;
    }
  | {
      type: "conversation.rewound";
      sessionId?: string;
      runId: string;
      messages: HermesMessage[];
    }
  | {
      type: "conversation.progress";
      sessionId?: string;
    }
  | {
      type: "conversation.reasoning";
      runId: string;
      sessionId?: string;
      text: string;
      replace: boolean;
    }
  | {
      type: "conversation.interim";
      runId: string;
      sessionId?: string;
      text: string;
    }
  | {
      type: "activity.started";
      runId: string;
      sessionId?: string;
      id: string;
      tool?: string;
      preview?: string;
      args?: unknown;
    }
  | {
      type: "activity.completed";
      runId: string;
      sessionId?: string;
      id: string;
      tool?: string;
      duration?: number;
      error: boolean;
      result?: unknown;
    }
  | {
      type: "action.required";
      runId: string;
      sessionId?: string;
      actionId: string;
      kind: "approval";
      command?: string;
      choices: ApprovalChoice[];
    }
  | {
      type: "action.resolved";
      runId: string;
      sessionId?: string;
      choice?: ApprovalChoice;
      kind?: "approval" | "clarify";
      actionId?: string;
    }
  | {
      type: "clarify.required";
      runId: string;
      sessionId?: string;
      actionId: string;
      questions: Array<{ id: string; question: string; choices: string[]; multiSelect: boolean; answer?: string | null }>;
    }
  | {
      type: "run.completed";
      runId: string;
      sessionId?: string;
      output: string;
    }
  | {
      type: "run.failed";
      runId: string;
      sessionId?: string;
      message: string;
    }
  | {
      type: "run.cancelled";
      runId: string;
      sessionId?: string;
    }
  | {
      type: "run.connection-gap";
      runId: string;
      sessionId?: string;
      message: string;
    }
  | {
      type: "diagnostic";
      runId?: string;
      sessionId?: string;
      message: string;
    }
  | {
      /** 아바타 팩 선택처럼 연결과 무관한 설정이 바뀌었을 때 — renderer는 getSettings를 다시 읽는다 */
      type: "settings.changed";
      sessionId?: string;
    };
