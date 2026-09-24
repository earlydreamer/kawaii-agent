import { useEffect, useState } from "react";
import type { HarnessEvent } from "../../shared/events";
import type { ConnectionSummary, StoredSettings } from "../../shared/protocol";
import { actionKey, type SurfaceEvent, type SurfaceRuntime } from "../../shared/surface-state";
import { applyDisplayEvent } from "../../shared/display-messages";
import type { ActivityItem, ActivityLogStatus, ChatMessage, PendingAction, WindowRole } from "../types";
import { sanitizePreview } from "../lib/format";

export interface AgentSurfaceState {
  messages: ChatMessage[];
  activities: ActivityItem[];
  /** 활동 창의 저장 기록 읽기 상태. 읽기 전이면 undefined다. */
  activityLog?: ActivityLogStatus;
  pendingActions: PendingAction[];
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
    messages: [], activities: [], pendingActions: [], connection: { state: "disconnected" },
    connectionEpoch: 0, characterState: "idle",
  });

  useEffect(() => {
    let mounted = true, ready = false;
    let revision = -1, generation = -1, settingsRequest = 0;
    let buffered: SurfaceEvent[] = [];
    let reactionTimer: ReturnType<typeof setTimeout> | undefined;

    // Subscribe first. The single synchronous main snapshot defines the replay boundary.
    const unsubscribe = window.agentClient.onHarnessEvent((envelope) => {
      if (!mounted) return;
      if (!ready) buffered.push(envelope);
      else receive(envelope);
    });
    void window.agentClient.getSurfaceSnapshot().then((snapshot) => {
      if (!mounted) return;
      revision = snapshot.revision;
      generation = snapshot.generation;
      setState((current) => {
        const next = applyRuntime(current, snapshot, false);
        return { ...next, connectionEpoch: current.connectionEpoch, messages: snapshot.display?.messages ?? [], error: snapshot.display?.error,
          historyHasMore: false, historyLoading: false };
      });
      ready = true;
      for (const envelope of buffered.sort((a, b) => a.revision - b.revision)) receive(envelope);
      buffered = [];
      refreshSettings();
    }).catch((reason) => {
      if (mounted) setState((current) => ({ ...current, error: reason instanceof Error ? reason.message : String(reason) }));
    });

    if (role === "activity") {
      void window.agentClient.getActivityLog().then(({ activities, ...activityLog }) => {
        const stored: ActivityItem[] = activities.map((activity) => ({
          id: activity.id, kind: activity.kind, tool: activity.tool, detail: activity.detail,
          error: activity.error, duration: activity.duration, args: activity.args,
          result: activity.result, sessionId: activity.sessionId, stored: true,
          connectionScope: activity.connectionScope, connectionLabel: activity.connectionLabel,
        }));
        if (mounted) setState((current) => ({ ...current, activityLog,
          activities: uniqueActivities([...stored, ...current.activities]) }));
      }).catch(() => {
        // 읽기 실패를 빈 기록처럼 보이지 않게 남긴다. 라이브 활동은 계속 받는다.
        if (mounted) setState((current) => ({ ...current, activityLog: { failed: true } }));
      });
      // The ring is only an activity-log supplement, never a source of session/run/actions.
      void window.agentClient.getRecentEvents().then((events) => {
        if (mounted) setState((current) => events.reduce((state, envelope) => applyActivity(state, envelope.event, envelope.revision), current));
      });
    }
    return () => {
      mounted = false;
      ++settingsRequest;
      buffered = [];
      if (reactionTimer) clearTimeout(reactionTimer);
      unsubscribe();
    };

    function refreshSettings() {
      const request = ++settingsRequest, scope = generation;
      void window.agentClient.getSettings().then((settings) => {
        if (mounted && request === settingsRequest && scope === generation) {
          setState((current) => ({ ...current, settings }));
        }
      });
    }

    function receive(envelope: SurfaceEvent) {
      if (envelope.revision <= revision || envelope.generation < generation) return;
      const changedGeneration = envelope.generation !== generation;
      revision = envelope.revision;
      generation = envelope.generation;
      const event = envelope.event;
      if (changedGeneration && reactionTimer) clearTimeout(reactionTimer);
      setState((current) => {
        let next = applyRuntime(current, envelope, changedGeneration);
        const foreground = event.sessionId === undefined || event.sessionId === next.connection.sessionId;
        if (foreground) {
          next = { ...next, messages: applyDisplayEvent(next.messages, event) };
          switch (event.type) {
            case "session.ready":
              if (reactionTimer) clearTimeout(reactionTimer);
              next = { ...next, error: undefined, characterState: "idle", historyHasMore: false };
              break;
            case "session.history":
              next = { ...next, historyHasMore: event.hasMore ?? next.historyHasMore, historyLoading: Boolean(event.loading) };
              break;
            case "run.started":
              if (reactionTimer) clearTimeout(reactionTimer);
              next = { ...next, characterState: "thinking", error: undefined };
              break;
            case "conversation.delta": next = { ...next, characterState: "speaking" }; break;
            case "activity.started": case "action.resolved": next = { ...next, characterState: "working" }; break;
            case "run.completed": next = { ...next, characterState: "celebrating", error: undefined }; break;
            case "run.failed": next = { ...next, characterState: "error", error: event.message }; break;
            case "run.cancelled": next = { ...next, characterState: "idle", error: undefined }; break;
            case "run.connection-gap": next = { ...next, characterState: "working", error: event.message }; break;
          }
        }
        if (next.pendingActions.some((action) => action.sessionId === next.connection.sessionId)) {
          next = { ...next, characterState: "awaiting-action" };
        }
        return applyActivity(next, event, envelope.revision);
      });
      if (event.type === "connection.changed" || event.type === "settings.changed") refreshSettings();
      if (event.type === "run.completed" && event.sessionId === envelope.connection.sessionId) {
        const scope = generation;
        if (reactionTimer) clearTimeout(reactionTimer);
        reactionTimer = setTimeout(() => {
          if (mounted && scope === generation) setState((current) => current.activeRunId
            ? current : { ...current, characterState: "idle" });
        }, 900);
      }
    }
  }, [role]);

  return state;
}

function applyRuntime(current: AgentSurfaceState, runtime: SurfaceRuntime, changedGeneration: boolean): AgentSurfaceState {
  const connection = runtime.connection;
  const changedSession = current.connection.sessionId !== connection.sessionId;
  const connected = connection.state === "connected";
  const activeRunId = runtime.activeRuns.find((run) => run.sessionId === connection.sessionId)?.runId;
  const selected = runtime.pendingActions.find((action) => current.pendingAction && actionKey(action) === actionKey(current.pendingAction));
  const pendingAction = (selected && !selected.submission ? selected : runtime.pendingActions.find((action) => !action.submission))
    ?? selected ?? runtime.pendingActions[0];
  return { ...current, connection, activeRunId, pendingActions: runtime.pendingActions, pendingAction,
    connectionEpoch: current.connectionEpoch + (changedGeneration || (current.connection.state === "connected") !== connected ? 1 : 0),
    messages: changedSession || changedGeneration ? [] : current.messages,
    characterState: changedSession || changedGeneration || !connected
      ? runtime.pendingActions.some((action) => action.sessionId === connection.sessionId) ? "awaiting-action" : activeRunId ? "thinking" : "idle"
      : current.characterState,
    error: connection.state === "error" ? connection.message : changedSession || changedGeneration ? undefined : current.error,
  };
}

function applyActivity(current: AgentSurfaceState, event: HarnessEvent, revision: number): AgentSurfaceState {
  if (event.type !== "activity.started" && event.type !== "activity.completed") return current;
  const item: ActivityItem = event.type === "activity.started" ? {
    id: event.id, kind: "started", tool: event.tool ?? "작업",
    detail: event.preview ? sanitizePreview(event.preview) : undefined, startedAt: Date.now(), args: event.args,
  } : { id: event.id, kind: "completed", tool: event.tool ?? "작업", error: event.error, duration: event.duration, result: event.result };
  return { ...current, activities: uniqueActivities([...current.activities, { ...item, revision, sessionId: event.sessionId ?? current.connection.sessionId }]) };
}

function uniqueActivities(activities: ActivityItem[]): ActivityItem[] {
  const items = new Map<string, ActivityItem>();
  for (const activity of activities) {
    const previous = items.get(activity.id);
    if (!previous) items.set(activity.id, activity);
    else if (previous.revision !== undefined && activity.revision !== undefined && activity.revision < previous.revision) {
      items.set(activity.id, { ...previous, revision: activity.revision });
    }
  }
  return [...items.values()].sort((a, b) => (a.revision ?? -1) - (b.revision ?? -1));
}
