import { useEffect, useState } from "react";
import type { HarnessEvent } from "../../shared/events";
import type { ConnectionSummary, StoredSettings } from "../../shared/protocol";
import { actionKey, type SurfaceEvent, type SurfaceRuntime } from "../../shared/surface-state";
import { applyDisplayEvent } from "../../shared/display-messages";
import type { GatewayNotice, SessionProgress } from "../../shared/session-progress";
import type { ActivityItem, ActivityLogStatus, ChatMessage, PendingAction, WindowRole } from "../types";
import { sanitizePreview } from "../lib/format";
import { pruneScheduleSelections, scheduleSelectionKey } from "../lib/schedule-selection";

export interface AgentSurfaceState {
  progress?: SessionProgress;
  notices?: GatewayNotice[];
  messages: ChatMessage[];
  activities: ActivityItem[];
  /** 활동 창의 저장 기록 읽기 상태. 읽기 전이면 undefined다. */
  activityLog?: ActivityLogStatus;
  pendingActions: PendingAction[];
  pendingAction?: PendingAction;
  connection: ConnectionSummary;
  connectionEpoch: number;
  activeRunId?: string;
  /** 전체 세션의 활성 실행 — 펫 창의 다중 세션 집계에 쓴다. */
  activeRuns: Array<{ runId: string; sessionId: string }>;
  characterState: string;
  /** 마지막 run.completed 시각 — 펫의 '끝났어' 버블이 잠시 머무는 기준. */
  lastDoneAt?: number;
  /** 다른 세션의 표정 이벤트와 독립적으로 유지하는 펫의 실행 실패 안내. */
  petFailure?: string;
  /** 한 번만 재생되는 몸 움직임. seq가 바뀔 때마다 같은 이름도 다시 재생된다. */
  reaction?: { name: string; seq: number };
  settings?: StoredSettings;
  error?: string;
}

/** 연결된 채 아무 이벤트도 없으면 졸린 표정으로 넘어가기까지의 시간. */
const IDLE_SLEEP_MS = 60_000;

export function useAgentEvents(role: WindowRole) {
  const [state, setState] = useState<AgentSurfaceState>({
    messages: [], activities: [], pendingActions: [], connection: { state: "disconnected" },
    connectionEpoch: 0, activeRuns: [], characterState: "idle",
  });

  useEffect(() => {
    let mounted = true, ready = false;
    let revision = -1, generation = -1, settingsRequest = 0;
    let buffered: SurfaceEvent[] = [];
    let reactionTimer: ReturnType<typeof setTimeout> | undefined;
    let sleepTimer: ReturnType<typeof setTimeout> | undefined;
    let reactionSeq = 0;
    let wasConnected = false;
    const petFailures = new Map<string, string>();
    // 지속 표정 — 잠깐 보이는 반응(tool-error·ok·greeting·celebrating)이 끝나면 여기로 돌아간다.
    let baseFace = "idle";

    const bumpReaction = (name: string) => ({ name, seq: ++reactionSeq });

    /** 이벤트 → 몸 움직임 이름. 빈도가 높을수록 약한 동작만 남긴다. */
    function reactionForEvent(event: HarnessEvent): string | undefined {
      switch (event.type) {
        case "run.started": case "action.resolved": return "hop";
        case "activity.started": case "clarify.required": return "tilt";
        case "activity.completed": return event.error ? "shake" : "nod";
        case "action.required": return "lean";
        case "run.completed": return "jump";
        case "run.failed": return "droop";
        default: return undefined;
      }
    }

    /** 이벤트 → 잠깐 보이는 표정과 지속 시간. 지속 표정은 switch가 직접 둔다. */
    function flashForEvent(event: HarnessEvent): { face: string; ms: number } | undefined {
      if (event.type === "activity.completed" && event.error) return { face: "tool-error", ms: 750 };
      if (event.type === "action.resolved") return { face: "ok", ms: 700 };
      if (event.type === "run.completed") return { face: "celebrating", ms: 900 };
      return undefined;
    }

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
      // 이미 연결된 스냅샷에서 시작하면 뒤따르는 connected 이벤트를 재연결로 오인하지 않는다.
      wasConnected = snapshot.connection.state === "connected";
      setState((current) => {
        const next = applyRuntime(current, snapshot, false, role);
        // 지속 표정도 스냅샷 결과로 맞춘다 — 활성 실행 중 재오픈이면 thinking이 base다.
        baseFace = next.characterState;
        return { ...next, connectionEpoch: current.connectionEpoch, messages: snapshot.display?.messages ?? [], error: snapshot.display?.error };
      });
      ready = true;
      for (const envelope of buffered.sort((a, b) => a.revision - b.revision)) receive(envelope);
      buffered = [];
      refreshSettings();
      armSleepTimer();
    }).catch((reason) => {
      if (mounted) setState((current) => ({ ...current, error: reason instanceof Error ? reason.message : String(reason) }));
    });

    if (role === "activity") {
      void window.agentClient.getActivityLog().then(({ activities, ...activityLog }) => {
        const stored: ActivityItem[] = activities.map((activity) => ({
          id: activity.id, kind: activity.kind, tool: activity.tool, detail: activity.detail,
          error: activity.error, duration: activity.duration, args: activity.args,
          result: activity.result, sessionId: activity.sessionId, runId: activity.runId, stored: true,
          recordedAt: activity.recordedAt,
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
      if (sleepTimer) clearTimeout(sleepTimer);
      unsubscribe();
    };

    /** 잠깐 보이는 반응 표정 — ms 뒤 baseFace로 돌아간다. 진행 중 같은 얼굴이면 재점화. */
    function flashFace(face: string, ms: number) {
      if (reactionTimer) clearTimeout(reactionTimer);
      const scope = generation;
      reactionTimer = setTimeout(() => {
        if (mounted && scope === generation) {
          setState((current) => current.characterState === face
            ? { ...current, characterState: baseFace } : current);
        }
      }, ms);
    }

    /** 연결된 채 조용하면 졸린 표정. 다음 포그라운드 이벤트에서 바로 깬다. */
    function armSleepTimer() {
      if (sleepTimer) clearTimeout(sleepTimer);
      if (role !== "character" && role !== "pet") return;
      sleepTimer = setTimeout(() => {
        if (!mounted) return;
        // 펫은 전체 세션을 보는 창이라 조용함도 전체 세션 기준으로 판단한다.
        const idle = (current: AgentSurfaceState) => role === "pet"
          ? current.connection.state === "connected" && !current.activeRuns.length && !current.pendingActions.length
          : current.connection.state === "connected" && !current.activeRunId
            && !current.pendingActions.some((action) => action.sessionId === current.connection.sessionId);
        setState((current) => (
          idle(current) && current.characterState === "idle"
        ) ? { ...current, characterState: "sleepy", reaction: bumpReaction("settle") } : current);
      }, IDLE_SLEEP_MS);
    }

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
      // 부수효과(타이머·반응 시퀀스)는 setState 밖에서 — updater는 순수하게 둔다.
      const sessionId = envelope.connection.sessionId;
      if (role === "pet") {
        if (changedGeneration) petFailures.clear();
        const failedSession = event.sessionId ?? sessionId;
        if (failedSession !== undefined) {
          if (event.type === "run.failed") {
            petFailures.delete(failedSession);
            petFailures.set(failedSession, event.message);
          } else if (event.type === "run.started") {
            // 같은 대화에서 다시 실행할 때만 이전 실패를 해제한다.
            petFailures.delete(failedSession);
          }
        }
      }
      const petFailure = Array.from(petFailures.values()).at(-1);
      // 펫 창은 모든 세션을 집계해 보여주므로 세션 구분 없이 포그라운드로 처리한다.
      const foreground = role === "pet" || event.sessionId === undefined || event.sessionId === sessionId;
      const justConnected = event.type === "connection.changed" && envelope.connection.state === "connected" && !wasConnected;
      wasConnected = envelope.connection.state === "connected";
      const reactionName = foreground ? reactionForEvent(event) ?? (justConnected ? "wave" : undefined) : undefined;
      const reaction = reactionName ? bumpReaction(reactionName) : undefined;
      const flash = foreground ? (justConnected ? { face: "greeting", ms: 1800 } : flashForEvent(event)) : undefined;
      if (flash) flashFace(flash.face, flash.ms);
      setState((current) => {
        let next = { ...applyRuntime(current, envelope, changedGeneration, role), petFailure };
        if (foreground) {
          // 졸린 표정은 다음 포그라운드 이벤트에서 바로 깬다.
          if (current.characterState === "sleepy") next = { ...next, characterState: baseFace = "idle" };
          if (reaction) next = { ...next, reaction };
          next = { ...next, messages: applyDisplayEvent(next.messages, event) };
          switch (event.type) {
            case "session.ready":
              if (reactionTimer) clearTimeout(reactionTimer);
              next = { ...next, error: undefined, characterState: baseFace = "idle" };
              break;
            case "connection.changed":
              if (justConnected) {
                next = { ...next, characterState: "greeting", error: undefined };
                baseFace = next.activeRunId ? "working" : "idle";
              } else if (next.connection.state === "error") {
                next = { ...next, characterState: baseFace = "connection-error" };
              }
              break;
            case "run.started":
              if (reactionTimer) clearTimeout(reactionTimer);
              next = { ...next, characterState: baseFace = "thinking", error: undefined };
              break;
            case "conversation.delta": next = { ...next, characterState: baseFace = "speaking" }; break;
            case "activity.started": next = { ...next, characterState: baseFace = "working" }; break;
            case "activity.completed":
              if (event.error) next = { ...next, characterState: "tool-error" };
              break;
            case "action.resolved":
              next = { ...next, characterState: "ok" };
              baseFace = next.activeRunId ? "working" : "idle";
              break;
            case "run.completed":
              next = { ...next, characterState: "celebrating", error: undefined, lastDoneAt: Date.now() };
              baseFace = "idle";
              break;
            case "run.failed":
              next = { ...next, characterState: baseFace = "error", error: event.message };
              break;
            case "run.cancelled": next = { ...next, characterState: baseFace = "idle", error: undefined }; break;
            case "run.connection-gap":
              next = { ...next, characterState: baseFace = "working", error: event.message };
              break;
          }
        }
        if (hasPendingForSurface(next, role)) {
          next = { ...next, characterState: baseFace = "awaiting-action" };
        }
        return applyActivity(next, event, envelope.revision);
      });
      if (event.type === "connection.changed" || event.type === "settings.changed") refreshSettings();
      // 다른 세션의 이벤트는 조용함 카운트를 리셋하지 않는다.
      if (foreground) armSleepTimer();
    }
  }, [role]);

  useEffect(() => {
    if (state.connection.state !== "connected") return;
    pruneScheduleSelections(new Set(
      state.pendingActions.filter((action) => action.jobs?.length).map(scheduleSelectionKey),
    ));
  }, [state.connection.state, state.pendingActions]);

  return state;
}

function applyRuntime(
  current: AgentSurfaceState,
  runtime: SurfaceRuntime,
  changedGeneration: boolean,
  role: WindowRole,
): AgentSurfaceState {
  const connection = runtime.connection;
  const changedSession = current.connection.sessionId !== connection.sessionId;
  const connected = connection.state === "connected";
  const activeRunId = runtime.activeRuns.find((run) => run.sessionId === connection.sessionId)?.runId;
  const selected = runtime.pendingActions.find((action) => current.pendingAction && actionKey(action) === actionKey(current.pendingAction));
  const pendingAction = (selected && !selected.submission ? selected : runtime.pendingActions.find((action) => !action.submission))
    ?? selected ?? runtime.pendingActions[0];
  const next = { ...current, connection, activeRunId, activeRuns: runtime.activeRuns, pendingActions: runtime.pendingActions, pendingAction,
    progress: connected ? runtime.progress : undefined, notices: connected ? runtime.notices : undefined,
    connectionEpoch: current.connectionEpoch + (changedGeneration || (current.connection.state === "connected") !== connected ? 1 : 0),
    messages: changedSession || changedGeneration ? [] : current.messages,
    characterState: changedSession || changedGeneration || !connected
      ? connection.state === "error" ? "connection-error"
        : runtime.pendingActions.some((action) => action.sessionId === connection.sessionId) ? "awaiting-action" : activeRunId ? "thinking" : "idle"
      : current.characterState,
    error: connection.state === "error" ? connection.message : changedSession || changedGeneration ? undefined : current.error,
  };
  // 펫은 세션 전환과 무관하게 전체 집계가 표정을 결정한다 — 다른 세션의 실행·대기도 반영한다.
  if (role === "pet" && (changedSession || changedGeneration || !connected)) {
    next.characterState = connection.state === "error" ? "connection-error"
      : next.pendingActions.length ? "awaiting-action" : runtime.activeRuns.length ? "working" : "idle";
  }
  return next;
}

function hasPendingForSurface(state: AgentSurfaceState, role: WindowRole): boolean {
  return role === "pet"
    ? state.pendingActions.length > 0
    : state.pendingActions.some((action) => action.sessionId === state.connection.sessionId);
}

function applyActivity(current: AgentSurfaceState, event: HarnessEvent, revision: number): AgentSurfaceState {
  if (event.type !== "activity.started" && event.type !== "activity.completed") return current;
  const item: ActivityItem = event.type === "activity.started" ? {
    id: event.id, kind: "started", tool: event.tool ?? "작업",
    detail: event.preview ? sanitizePreview(event.preview) : undefined, startedAt: Date.now(), args: event.args,
  } : { id: event.id, kind: "completed", tool: event.tool ?? "작업", error: event.error, duration: event.duration, result: event.result, completedAt: Date.now() };
  return { ...current, activities: uniqueActivities([...current.activities, { ...item, revision, runId: event.runId, sessionId: event.sessionId ?? current.connection.sessionId }]) };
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
