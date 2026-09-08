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
      text: string;
      images?: import("./protocol").MessageImage[];
      delivery?: DeliveryStatus;
    }
  | {
      type: "conversation.delivery";
      runId: string;
      status: DeliveryStatus;
      images?: import("./protocol").MessageImage[];
    }
  | {
      type: "run.started";
      runId: string;
      sessionId: string;
    }
  | {
      type: "conversation.delta";
      runId: string;
      text: string;
    }
  | {
      type: "conversation.interim";
      runId: string;
      text: string;
    }
  | {
      type: "activity.started";
      runId: string;
      id: string;
      tool?: string;
      preview?: string;
      args?: unknown;
    }
  | {
      type: "activity.completed";
      runId: string;
      id: string;
      tool?: string;
      duration?: number;
      error: boolean;
      result?: unknown;
    }
  | {
      type: "action.required";
      runId: string;
      actionId: string;
      kind: "approval";
      command?: string;
      choices: ApprovalChoice[];
    }
  | {
      type: "action.resolved";
      runId: string;
      choice?: ApprovalChoice;
      actionId?: string;
    }
  | {
      type: "clarify.required";
      runId: string;
      actionId: string;
      questions: Array<{ id: string; question: string; choices: string[]; multiSelect: boolean }>;
    }
  | {
      type: "run.completed";
      runId: string;
      output: string;
    }
  | {
      type: "run.failed";
      runId: string;
      message: string;
    }
  | {
      type: "run.cancelled";
      runId: string;
    }
  | {
      type: "run.connection-gap";
      runId: string;
      message: string;
    }
  | {
      type: "diagnostic";
      runId?: string;
      message: string;
    };
