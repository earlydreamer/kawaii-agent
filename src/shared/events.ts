import type {
  ApprovalChoice,
  HermesCapabilities,
  HermesMessage,
  ProfileResolutionSource,
  ProfileRouting,
} from "./protocol";
import type { SessionUsage } from "./session-usage";

export type ConnectionState =
  | "disconnected"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "error";

export type DeliveryStatus = "sending" | "accepted" | "failed" | "uncertain";

export type HarnessEvent =
  | {
      type: "connection.changed";
      state: ConnectionState;
      baseUrl?: string;
      routing?: ProfileRouting;
      profileId?: string;
      profileSource?: ProfileResolutionSource;
      message?: string;
      model?: string;
      capabilities?: HermesCapabilities;
      modelOptions?: import("./model-options").HermesModelCatalog;
      usage?: SessionUsage;
      accountUsage?: import("./session-usage").AccountUsage;
      sessionId?: string;
      sessions?: import("./session-list").SessionListItem[];
      sessionListIncludesHidden?: boolean;
      sessionListLoading?: boolean;
      sessionListError?: string;
      runningCount?: number;
      activeSessionsUnsupported?: boolean;
    }
  | {
      type: "session.ready";
      sessionId: string;
    }
  | {
      type: "session.history";
      sessionId: string;
      messages: HermesMessage[];
      prepend?: boolean;
      hasMore?: boolean;
      loading?: boolean;
    }
  | {
      type: "conversation.user";
      runId: string;
      sessionId?: string;
      text: string;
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
      actionId?: string;
    }
  | {
      type: "clarify.required";
      runId: string;
      sessionId?: string;
      actionId: string;
      questions: Array<{ id: string; question: string; choices: string[]; multiSelect: boolean }>;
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
