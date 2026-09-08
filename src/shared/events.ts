import type {
  ApprovalChoice,
  HermesCapabilities,
  HermesRunEvent,
  HermesMessage,
  ProfileResolutionSource,
  ProfileRouting,
  Usage,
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
      sessionModelLock?: import("./model-lock").SessionModelLock;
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
      usage?: Usage;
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

export function mapHermesRunEvent(event: HermesRunEvent): HarnessEvent | null {
  const runId = String(event.run_id ?? "unknown-run");

  switch (event.event) {
    case "message.delta":
      return {
        type: "conversation.delta",
        runId,
        text: typeof event.delta === "string" ? event.delta : "",
      };

    case "tool.started":
      return {
        type: "activity.started",
        runId,
        id: `${runId}-started-${String(event.timestamp ?? event.tool ?? "tool")}`,
        tool: typeof event.tool === "string" ? event.tool : undefined,
        preview: typeof event.preview === "string" ? event.preview : undefined,
        args: event.args ?? event.input ?? event.arguments,
      };

    case "tool.completed":
      return {
        type: "activity.completed",
        runId,
        id: `${runId}-completed-${String(event.timestamp ?? event.tool ?? "tool")}`,
        tool: typeof event.tool === "string" ? event.tool : undefined,
        duration: typeof event.duration === "number" ? event.duration : undefined,
        error: event.error === true,
        result: event.result ?? event.output,
      };

    case "approval.request":
      return {
        type: "action.required",
        runId,
        actionId: runId,
        kind: "approval",
        command: typeof event.command === "string" ? event.command : undefined,
        choices: normalizeApprovalChoices(event.choices),
      };

    case "approval.responded":
      return {
        type: "action.resolved",
        runId,
        choice: normalizeApprovalChoice(event.choice),
      };

    case "run.completed":
      return {
        type: "run.completed",
        runId,
        output: typeof event.output === "string" ? event.output : "",
        usage: isUsage(event.usage) ? event.usage : undefined,
      };

    case "run.failed":
      return {
        type: "run.failed",
        runId,
        message: typeof event.error === "string" ? event.error : "Hermes 실행에 실패했어.",
      };

    case "run.cancelled":
      return { type: "run.cancelled", runId };

    case "reasoning.available":
      return {
        type: "diagnostic",
        runId,
        message: "Hermes reasoning event received and intentionally hidden from the user surface.",
      };

    default:
      return {
        type: "diagnostic",
        runId,
        message: `지원하지 않는 Hermes 이벤트: ${event.event}`,
      };
  }
}

function isUsage(value: unknown): value is Usage {
  return typeof value === "object" && value !== null;
}

function normalizeApprovalChoice(value: unknown): ApprovalChoice {
  return value === "session" || value === "always" || value === "deny" ? value : "once";
}

function normalizeApprovalChoices(value: unknown): ApprovalChoice[] {
  if (!Array.isArray(value)) {
    return ["once", "session", "always", "deny"];
  }
  const allowed = new Set<ApprovalChoice>(["once", "session", "always", "deny"]);
  const choices = value.filter((item): item is ApprovalChoice => allowed.has(item));
  return choices.length > 0 ? choices : ["once", "session", "always", "deny"];
}
