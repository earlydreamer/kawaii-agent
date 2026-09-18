import { useEffect, useState } from "react";
import type { HarnessEvent } from "../../shared/events";
import type { ConnectionSummary, StoredSettings } from "../../shared/protocol";
import type { ActivityItem, ChatMessage, PendingAction, WindowRole } from "../types";
import { appendAssistantDelta, replaceAssistantFinal, sanitizePreview, toChatMessages } from "../lib/format";

export interface AgentSurfaceState {
  messages: ChatMessage[];
  activities: ActivityItem[];
  pendingAction?: PendingAction;
  connection: ConnectionSummary;
  connectionEpoch: number;
  activeRunId?: string;
  characterState: string;
  settings?: StoredSettings;
  error?: string;
  historyHasMore?: boolean;
  historyLoading?: boolean;
}

export function useAgentEvents(role: WindowRole) {
  const [state, setState] = useState<AgentSurfaceState>({
    messages: [],
    activities: [],
    connection: { state: "disconnected" },
    connectionEpoch: 0,
    characterState: "idle",
  });

  useEffect(() => {
    let mounted = true;
    let reactionTimer: ReturnType<typeof setTimeout> | undefined;
    void window.agentClient.getSettings().then((value) => {
      if (mounted) setState((current) => ({ ...current, settings: value }));
    });
    void window.agentClient.getConnectionSummary().then((value) => {
      if (mounted) setState((current) => ({ ...current, connection: value }));
    });
    if (role === "activity") {
      void window.agentClient.getActivityLog().then((activities) => {
        if (mounted) {
          setState((current) => ({
            ...current,
            activities: uniqueActivities([...activities.map((activity) => ({
              id: activity.id,
              kind: activity.kind,
              tool: activity.tool,
              detail: activity.detail,
              error: activity.error,
              duration: activity.duration,
              args: activity.args,
              result: activity.result,
              sessionId: activity.sessionId,
            })), ...current.activities]),
          }));
        }
      });
    }

    const unsubscribe = window.agentClient.onHarnessEvent((event) => {
      if (!mounted) return;
      applyEvent(event);
    });
    if (role !== "character") {
      void window.agentClient.getRecentEvents().then((events) => {
        if (!mounted) return;
        for (const event of events) applyEvent(event);
      });
    }
    return () => {
      mounted = false;
      if (reactionTimer) clearTimeout(reactionTimer);
      unsubscribe();
    };

    function applyEvent(event: HarnessEvent) {
      switch (event.type) {
        case "connection.changed":
          setState((current) => {
            const wasConnected = current.connection.state === "connected";
            const isConnected = event.state === "connected";
            return {
              ...current,
              connectionEpoch: wasConnected === isConnected
                ? current.connectionEpoch
                : current.connectionEpoch + 1,
              activeRunId: isConnected ? current.activeRunId : undefined,
              pendingAction: isConnected ? current.pendingAction : undefined,
              connection: {
                ...current.connection,
                state: event.state,
                baseUrl: event.baseUrl ?? current.connection.baseUrl,
                routing: event.routing ?? current.connection.routing,
                profileId: event.profileId,
                profileSource: event.profileSource ?? current.connection.profileSource,
                model: event.model,
                message: event.message,
                capabilities: event.capabilities,
                modelOptions: event.modelOptions,
                usage: event.usage,
                accountUsage: event.accountUsage,
                sessionId: event.sessionId,
                sessions: event.sessions,
                sessionListIncludesHidden: event.sessionListIncludesHidden,
                sessionListLoading: event.sessionListLoading,
                sessionListError: event.sessionListError,
                runningCount: event.runningCount,
                activeSessionsUnsupported: event.activeSessionsUnsupported,
              },
              error:
                event.state === "connected"
                  ? undefined
                  : event.state === "error"
                    ? event.message
                    : current.error,
            };
          });
          void window.agentClient.getSettings().then((value) => {
            setState((current) => ({ ...current, settings: value }));
          });
          break;
        case "settings.changed":
          void window.agentClient.getSettings().then((value) => {
            if (mounted) setState((current) => ({ ...current, settings: value }));
          });
          break;
        case "session.history":
          setState((current) => {
            if (event.sessionId !== current.connection.sessionId) {
              return current;
            }
            const incoming = event.loading
              ? []
              : toChatMessages(
                event.messages,
                event.prepend ? `hist-${current.messages.length}` : "hist",
              );
            const merged = event.loading
              ? current.messages
              : event.prepend
                ? uniqueMessages([...incoming, ...current.messages])
                : incoming;
            return {
              ...current,
              messages: merged,
              historyHasMore: event.hasMore ?? current.historyHasMore,
              historyLoading: Boolean(event.loading),
            };
          });
          break;
        case "run.started":
          setState((current) => {
            if (!isForeground(current, event)) return current;
            if (reactionTimer) clearTimeout(reactionTimer);
            return {
              ...current,
              activeRunId: event.runId,
              error: undefined,
              characterState: "thinking",
            };
          });
          break;
        case "conversation.user":
          setState((current) => {
            if (!isForeground(current, event)) return current;
            return {
              ...current,
              messages: uniqueMessages([
                ...current.messages,
                { id: `user-${event.runId}`, role: "user", text: event.text, runId: event.runId, images: event.images, delivery: event.delivery },
              ]),
            };
          });
          break;
        case "conversation.delivery":
          setState((current) => {
            if (!isForeground(current, event)) return current;
            return { ...current, messages: current.messages.map((message) =>
              message.role === "user" && message.runId === event.runId
                ? { ...message, delivery: event.status,
                    ...(event.images ? { images: event.images } : {}),
                    ...(event.text !== undefined ? { text: event.text } : {}) } : message) };
          });
          break;
        case "conversation.delta":
          setState((current) => {
            if (!isForeground(current, event)) return current;
            return {
              ...current,
              characterState: "speaking",
              messages: appendAssistantDelta(current.messages, event.runId, event.text),
            };
          });
          break;
        case "activity.started":
          setState((current) => {
            const foreground = isForeground(current, event);
            return {
              ...current,
              characterState: foreground ? "working" : current.characterState,
              activities: uniqueActivities([
                ...current.activities,
                {
                  id: event.id,
                  kind: "started",
                  tool: event.tool ?? "작업",
                  detail: event.preview ? sanitizePreview(event.preview) : undefined,
                  startedAt: Date.now(),
                  args: event.args,
                  sessionId: event.sessionId ?? current.connection.sessionId,
                },
              ]),
            };
          });
          break;
        case "activity.completed":
          setState((current) => ({
            ...current,
            activities: uniqueActivities([
              ...current.activities,
              {
                id: event.id,
                kind: "completed",
                tool: event.tool ?? "작업",
                error: event.error,
                duration: event.duration,
                result: event.result,
                sessionId: event.sessionId ?? current.connection.sessionId,
              },
            ]),
          }));
          break;
        case "action.required":
          // pendingAction은 액션 창의 전역 슬롯이다. 백그라운드 세션의 승인 요청도
          // sessionId 라벨과 함께 표시하고, 응답은 소유 세션으로 라우팅한다.
          setState((current) => ({
            ...current,
            pendingAction: {
              runId: event.runId,
              actionId: event.actionId,
              kind: "approval",
              sessionId: event.sessionId ?? current.connection.sessionId,
              command: event.command,
              choices: event.choices,
            },
            characterState: isForeground(current, event) ? "awaiting-action" : current.characterState,
          }));
          break;
        case "conversation.interim":
          setState((current) => {
            if (!isForeground(current, event)) return current;
            return { ...current,
              messages: replaceAssistantFinal(current.messages, event.runId, event.text).map((message, index) =>
                message.role === "assistant" && message.runId === event.runId
                  ? { ...message, id: `interim-${event.runId}-${index}`, runId: undefined } : message),
            };
          });
          break;
        case "clarify.required":
          setState((current) => ({ ...current,
            pendingAction: { runId: event.runId, actionId: event.actionId, kind: "clarify",
              sessionId: event.sessionId ?? current.connection.sessionId, questions: event.questions, choices: [] },
            characterState: isForeground(current, event) ? "awaiting-action" : current.characterState,
          }));
          break;
        case "action.resolved":
          setState((current) => {
            if (event.actionId && current.pendingAction?.actionId !== event.actionId) return current;
            if (!event.actionId && current.pendingAction?.runId !== event.runId) return current;
            return {
              ...current,
              pendingAction: undefined,
              characterState: isForeground(current, event) ? "working" : current.characterState,
            };
          });
          break;
        case "run.completed":
          setState((current) => {
            const foreground = isForeground(current, event);
            return {
              ...current,
              messages: foreground ? replaceAssistantFinal(current.messages, event.runId, event.output) : current.messages,
              activeRunId: foreground ? undefined : current.activeRunId,
              pendingAction: current.pendingAction?.runId === event.runId ? undefined : current.pendingAction,
              characterState: foreground ? "celebrating" : current.characterState,
              error: foreground ? undefined : current.error,
            };
          });
          reactionTimer = setTimeout(() => {
            if (mounted) {
              setState((current) => current.activeRunId
                ? current
                : { ...current, characterState: "idle" });
            }
          }, 900);
          break;
        case "run.failed":
          setState((current) => {
            const foreground = isForeground(current, event);
            if (!foreground) {
              return {
                ...current,
                pendingAction: current.pendingAction?.runId === event.runId ? undefined : current.pendingAction,
              };
            }
            return {
              ...current,
              messages: [
                ...current.messages,
                {
                  id: `error-${event.runId}`,
                  role: "system",
                  text: event.message,
                  runId: event.runId,
                },
              ],
              error: event.message,
              activeRunId: undefined,
              pendingAction: undefined,
              characterState: "error",
            };
          });
          break;
        case "run.cancelled":
          setState((current) => {
            const foreground = isForeground(current, event);
            if (!foreground) {
              return {
                ...current,
                pendingAction: current.pendingAction?.runId === event.runId ? undefined : current.pendingAction,
              };
            }
            return {
              ...current,
              messages: [
                ...current.messages,
                {
                  id: `cancelled-${event.runId}`,
                  role: "system",
                  text: "실행을 중단했어.",
                  runId: event.runId,
                },
              ],
              activeRunId: undefined,
              pendingAction: undefined,
              characterState: "idle",
              error: undefined,
            };
          });
          break;
        case "run.connection-gap":
          setState((current) => ({
            ...current,
            error: event.message,
            characterState: isForeground(current, event) ? "working" : current.characterState,
          }));
          break;
        case "diagnostic":
          break;
        case "session.ready":
          setState((current) => {
            if (event.sessionId !== current.connection.sessionId) return current;
            if (reactionTimer) clearTimeout(reactionTimer);
            // 다시 열린 세션 자신의 대기 액션만 지운다 — resume 페이로드의 replay가
            // 다시 세운다. 다른 세션의 대기 액션은 액션 창 슬롯에 그대로 둔다.
            return { ...current, activeRunId: undefined,
              pendingAction: current.pendingAction?.sessionId === event.sessionId ? undefined : current.pendingAction,
              characterState: "idle", error: undefined, messages: [], historyHasMore: false };
          });
          break;
      }
    }
  }, [role]);

  return state;
}

/** 이벤트가 현재 선택된 세션의 것인지 — 세션 id가 없는 이벤트는 연결 전역 이벤트로 본다. */
function isForeground(current: AgentSurfaceState, event: HarnessEvent): boolean {
  return event.sessionId === undefined || event.sessionId === current.connection.sessionId;
}

function uniqueActivities(activities: ActivityItem[]): ActivityItem[] {
  const seen = new Set<string>();
  return activities.filter((activity) => {
    if (seen.has(activity.id)) {
      return false;
    }
    seen.add(activity.id);
    return true;
  });
}

function uniqueMessages(messages: ChatMessage[]): ChatMessage[] {
  const seen = new Set<string>();
  return messages.filter((message) => {
    if (seen.has(message.id)) {
      return false;
    }
    seen.add(message.id);
    return true;
  });
}
