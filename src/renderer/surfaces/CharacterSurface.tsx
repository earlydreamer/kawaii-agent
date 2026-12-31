import { useCallback, useEffect, useRef, useState } from "react";
import type { ActivityWindowState, SteerResult, UserTypingSignal } from "../../shared/ipc";
import type { ApprovalChoice, ConnectionSummary, FileAttachment, ImageAttachment, StoredSettings } from "../../shared/protocol";
import { isKeshinAvatarManifest, resolveEffectiveAvatarPack } from "../../shared/avatar-pack";
import { useAvatarManifest } from "../components/Avatar";
import { actionKey, type ActionReference } from "../../shared/surface-state";
import type { ActivityItem, ChatMessage, PendingAction } from "../types";
import { profileDisplayName, serverProfileSuffix, toErrorMessage } from "../lib/format";
import { ContextUsageMeter } from "../components/ContextUsageMeter";
import { SettingsModal } from "../components/SettingsModal";
import { useCapabilities } from "../state/useCapabilities";
import { CharacterHeader } from "../components/CharacterHeader";
import { CharacterStage } from "../components/CharacterStage";
import { ConversationLog } from "../components/ConversationLog";
import { GatewayProgress } from "../components/GatewayProgress";
import { SessionCompressionDialog } from "../components/SessionCompressionDialog";
import { compressionIsBusy } from "../../shared/session-progress";
import type { GatewayNotice, SessionProgress } from "../../shared/session-progress";
import { ComposerCard, type ComposerCommand, type ComposerCommandBody } from "../components/ComposerCard";
import { sessionArea } from "../../shared/session-groups";
import { isCronRunSessionId, isSyntheticCronOutput } from "../../shared/cron-run";
import { DockedAction } from "../components/DockedAction";
import { cycleSheetSnap, getSheetSnap, shiftSheetSnap, storeSheetSnap, type SheetSnap } from "../lib/sheet-snap";

export function CharacterSurface({
  messages,
  activities,
  connection,
  connectionEpoch = 0,
  activeRunId,
  characterState,
  reaction,
  settings,
  error,
  pendingActions = [],
  progress,
  notices,
  onRefreshProgress,
  onSend,
  onStop,
  onSteer,
  onResolveAction,
  onToggleActionJob,
  onClarifyAction,
}: {
  messages: ChatMessage[];
  activities: ActivityItem[];
  connection: ConnectionSummary;
  connectionEpoch?: number;
  activeRunId?: string;
  characterState: string;
  reaction?: { name: string; seq: number };
  settings?: StoredSettings;
  error?: string;
  pendingActions?: PendingAction[];
  progress?: SessionProgress;
  notices?: GatewayNotice[];
  onRefreshProgress?: () => Promise<void>;
  onSend: (text: string, image?: ImageAttachment | ImageAttachment[], file?: FileAttachment | FileAttachment[]) => Promise<{ runId: string } | void>;
  onStop: () => void;
  onSteer: (text: string) => Promise<SteerResult>;
  onResolveAction?: (choice: ApprovalChoice, action: ActionReference, include?: number[]) => Promise<void>;
  onToggleActionJob?: (action: ActionReference, jobIndex: number, selected: boolean) => Promise<import("../../shared/ipc").ApprovalSelectionState | void> | import("../../shared/ipc").ApprovalSelectionState | void;
  onClarifyAction?: (action: ActionReference, answers: Record<string, string>) => Promise<void>;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [localError, setLocalError] = useState<string>();
  const [historyChange, setHistoryChange] = useState<{ scope: string; request: number }>();
  const [compressionOpen, setCompressionOpen] = useState(false);
  const historyRequest = useRef(0);
  const historyScope = JSON.stringify([connectionEpoch, connection.generation, connection.baseUrl, connection.profileId, connection.sessionId]);
  const historyScopeRef = useRef(historyScope);
  historyScopeRef.current = historyScope;
  useEffect(() => setCompressionOpen(false), [historyScope]);
  const compressing = compressionIsBusy(progress);
  const compress = async (focus: string) => {
    const scope = historyScope;
    setLocalError(undefined);
    try { await window.agentClient.compressSession(focus, connection); }
    catch (error) { if (historyScopeRef.current === scope) setLocalError(toErrorMessage(error)); }
  };
  const changeHistory = async (rowId?: number) => {
    const request = ++historyRequest.current, scope = historyScope;
    setHistoryChange({ scope, request }); setLocalError(undefined);
    try {
      if (rowId === undefined) await window.agentClient.undoLastTurn(connection);
      else await window.agentClient.regenerateLastReply(rowId, connection);
    } catch (error) {
      if (historyScopeRef.current === scope && request === historyRequest.current) setLocalError(toErrorMessage(error));
    } finally { setHistoryChange(current => current?.request === request && current.scope === scope ? undefined : current); }
  };
  const [sessionCreating, setSessionCreating] = useState(false);
  const [sheetSnap, setSheetSnap] = useState<SheetSnap>(getSheetSnap);
  const [plusOpen, setPlusOpen] = useState(false);
  const [composerCommand, setComposerCommand] = useState<{ target: string; value: ComposerCommand }>();
  const [composerState, setComposerState] = useState({ hasDraft: false, sending: false });
  const typingListenersRef = useRef(new Set<(signal: UserTypingSignal) => void>());
  const [isNarrow, setIsNarrow] = useState(() => (
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 839px)").matches
      : false
  ));
  const [lastSubmitted, setLastSubmitted] = useState<{ runId: string; text: string; image?: ImageAttachment | ImageAttachment[]; file?: FileAttachment | FileAttachment[] }>();
  const [activityWindowState, setActivityWindowState] = useState<ActivityWindowState>("closed");
  const composerCommandNonce = useRef(0);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 839px)");
    const update = () => setIsNarrow(mq.matches);
    update();
    if (typeof mq.addEventListener === "function") {
      mq.addEventListener("change", update);
      return () => mq.removeEventListener("change", update);
    }
    mq.addListener?.(update);
    return () => mq.removeListener?.(update);
  }, []);

  useEffect(() => {
    let mounted = true;
    let changed = false;
    const unsubscribe = window.agentClient.onActivityWindowStateChanged((state) => {
      changed = true;
      if (mounted) {
        setActivityWindowState(state);
      }
    });
    void window.agentClient.getActivityWindowState().then((state) => {
      if (mounted && !changed) {
        setActivityWindowState(state);
      }
    }).catch(() => undefined);
    return () => {
      mounted = false;
      unsubscribe();
    };
  }, []);

  const connected = connection.state === "connected";
  const detached = settings?.companionDetached === true;
  const conversationUnavailable = connected && connection.capabilities?.features?.run_submission === false;
  const activityWindowVisible = activityWindowState === "visible";
  const { isEnabled } = useCapabilities(connection);
  const connecting = connection.state === "connecting" || connection.state === "reconnecting";
  const companionName = profileDisplayName(connection.profileId, connection.model);
  const skillsEnabled = connected && isEnabled("skills_api");

  const connectionMeta = conversationUnavailable
    ? connection.message ?? "Hermes에 연결됐어요. 대화 기능은 아직 준비 중이에요."
    : connected
    ? `${companionName}${serverProfileSuffix(connection.profileId, connection.serverProfile)}`
    : connecting
      ? `${companionName}에 연결 중…`
      // 연결 상태는 상태 필과 빈 무대 안내가 이미 말한다. 메타에는 이름만 둬서 같은 말을 세 번 하지 않는다.
      : companionName;

  const targetKey = JSON.stringify([connection.mode, connection.localTargetId, connection.baseUrl, connection.profileId,
    connection.serverProfile, connection.sessionId, connectionEpoch, connection.generation]);
  const targetKeyRef = useRef(targetKey);
  targetKeyRef.current = targetKey;

  useEffect(() => {
    setLastSubmitted(undefined);
  }, [targetKey]);

  useEffect(() => {
    if (lastSubmitted && messages.some((message) => message.runId === lastSubmitted.runId && (message.delivery === "accepted" || message.delivery === "queued"))) {
      setLastSubmitted(undefined);
    }
  }, [messages, lastSubmitted]);

  const sessions = connection.sessions ?? [];
  const recentSessions = sessions.filter((session) =>
    sessionArea(session) !== "cron"
    && !isCronRunSessionId(session.id) && !isSyntheticCronOutput(session.id, session.source));
  const recentSession = recentSessions.find((session) => session.id !== connection.sessionId);

  const banner = error ?? localError;
  const hasConversation = messages.length > 0;
  // 현재 세션의 승인·질문만 도킹한다. 다른 세션 요청은 조치 창이 맡는다.
  const dockedActions = pendingActions.filter((action) => action.sessionId === connection.sessionId);
  // 오류 배너와 도킹 카드는 시트를 full로 강제한다. 대화가 없으면 무대를 보여 주기 위해 peek로 둔다.
  const effectiveSnap: SheetSnap = banner || dockedActions.length ? "full" : hasConversation ? sheetSnap : "peek";

  useEffect(() => {
    storeSheetSnap(sheetSnap);
  }, [sheetSnap]);

  const onDraftState = useCallback((next: { hasDraft: boolean; sending: boolean }) => {
    setComposerState((prev) => (prev.hasDraft === next.hasDraft && prev.sending === next.sending ? prev : next));
  }, []);

  const subscribeTyping = useCallback((listener: (signal: UserTypingSignal) => void) => {
    typingListenersRef.current.add(listener);
    return () => { typingListenersRef.current.delete(listener); };
  }, []);

  const onTypingActivity = useCallback((signal: UserTypingSignal) => {
    window.agentClient.notifyUserTyping?.(signal);
    for (const listener of typingListenersRef.current) {
      listener(signal);
    }
  }, []);

  const stagePaused = isNarrow && effectiveSnap === "full";

  const emitComposerCommand = useCallback((command: ComposerCommandBody) => {
    setComposerCommand({ target: targetKeyRef.current, value: { ...command, n: ++composerCommandNonce.current } });
  }, []);

  // 펫 창에 파일을 놓으면 main이 이 창을 열고 첨부를 넘긴다 — 입력창 첨부 슬롯으로 연다.
  // 읽기·전달 사이에 세션이 바뀌었으면 다른 세션의 컴포저에 들어가지 않게 버린다.
  const connectionRef = useRef(connection);
  connectionRef.current = connection;
  useEffect(() => window.agentClient.onPetAttach((payload) => {
    const current = connectionRef.current;
    if (payload.sessionId !== current.sessionId || current.sessionReadOnly
      || (payload.generation !== undefined && payload.generation !== current.generation)) return;
    if (payload.error) setLocalError(payload.error);
    emitComposerCommand({ kind: "attach-attachments", image: payload.image, file: payload.file });
  }), [emitComposerCommand]);

  const switchToSession = useCallback((sessionId: string) => {
    setLocalError(undefined);
    void window.agentClient.switchSession(sessionId, connection)
      .catch((reason) => setLocalError(toErrorMessage(reason)));
  }, [connection]);

  const effectivePack = settings ? resolveEffectiveAvatarPack(settings.avatarPack) : undefined;
  const avatarManifest = useAvatarManifest(effectivePack);
  const [twinFailed, setTwinFailed] = useState(false);
  const hasTwin = isKeshinAvatarManifest(avatarManifest) && avatarManifest.hasTwin === true && !twinFailed;
  const [twinChibi, setTwinChibi] = useState(false);
  useEffect(() => {
    setTwinChibi(false);
    setTwinFailed(false);
  }, [effectivePack]);

  return (
    <main className={`character-surface${detached ? " detached" : ""}`} data-snap={detached ? "full" : effectiveSnap}>
      <CharacterHeader
        connection={connection}
        busy={Boolean(activeRunId)}
        sessionCreating={sessionCreating}
        activities={activities.length}
        activityWindowVisible={activityWindowVisible}
        alwaysOnTop={settings?.alwaysOnTop}
        clickThrough={settings?.clickThrough}
        companionDetached={detached}
        twinAvailable={hasTwin && !detached}
        twinChibi={twinChibi}
        onToggleTwin={() => setTwinChibi((value) => !value)}
        miniAvatar={detached || effectiveSnap === "full" ? { state: characterState, pack: effectivePack } : undefined}
        onCreateSession={() => {
          setSessionCreating(true);
          setLocalError(undefined);
          void window.agentClient.createSession().catch((reason) => setLocalError(toErrorMessage(reason)))
            .finally(() => setSessionCreating(false));
        }}
        onOpenSettings={() => setSettingsOpen(true)}
        onCompress={connected && !connection.sessionReadOnly ? () => setCompressionOpen(true) : undefined}
      />
      <div className="surface-body">
        {/* 분리 모드에서는 무대가 펫 창으로 옮겨가므로 이 창은 대화 전용이 된다. */}
        {!detached ? (
        <div className={hasConversation ? "backstage" : "backstage backstage-empty"}>
          <CharacterStage
            characterState={characterState}
            reaction={reaction}
            subscribeTyping={subscribeTyping}
            stagePaused={stagePaused}
            avatarManifest={avatarManifest}
            twinChibi={hasTwin ? twinChibi : undefined}
            onTwinStateChange={(state) => {
              if (state.failed) {
                setTwinFailed(true);
                setTwinChibi(false);
                return;
              }
              if (!state.moving && state.ready) setTwinChibi(state.chibi);
            }}
            connection={connection}
            settings={settings}
            companionName={companionName}
            connectionMeta={connectionMeta}
            hasConversation={hasConversation}
            skillsEnabled={skillsEnabled}
            recentSession={recentSession}
            onResumeSession={switchToSession}
            onOpenSkills={() => setPlusOpen(true)}
            onAttach={() => emitComposerCommand({ kind: "attach" })}
            onOpenSettings={() => setSettingsOpen(true)}
          />
          {connected ? (
            <div className="backstage-extra">
              <ContextUsageMeter usage={connection.usage} />
              {recentSessions.length > 0 ? (
                <>
                  <p className="backstage-heading">최근 세션</p>
                  <div className="backstage-sessions">
                    {recentSessions.slice(0, 5).map((session) => (
                      <button
                        key={session.id}
                        type="button"
                        className="backstage-session"
                        aria-current={session.id === connection.sessionId ? "true" : undefined}
                        onClick={() => switchToSession(session.id)}
                      >
                        <span>{session.title?.trim() || session.preview?.trim() || session.id}</span>
                        <small>{session.running ? "실행 중" : session.pendingAction ? "승인 대기" : session.id === connection.sessionId ? "현재" : ""}</small>
                      </button>
                    ))}
                  </div>
                </>
              ) : null}
            </div>
          ) : null}
        </div>
        ) : null}
        <section className="conv-sheet" data-empty={hasConversation ? undefined : "true"} aria-label="대화 시트">
          {!detached ? (
          <button
            type="button"
            className="sheet-handle"
            aria-label="대화 시트 높이 조절"
            title="누르면 높이가 바뀌고, 방향키로 조절할 수 있어요"
            onClick={() => setSheetSnap((snap) => cycleSheetSnap(snap))}
            onKeyDown={(event) => {
              if (event.key === "ArrowUp" || event.key === "ArrowRight") {
                event.preventDefault();
                setSheetSnap((snap) => shiftSheetSnap(snap, 1));
              } else if (event.key === "ArrowDown" || event.key === "ArrowLeft") {
                event.preventDefault();
                setSheetSnap((snap) => shiftSheetSnap(snap, -1));
              } else if (event.key === "Home") {
                event.preventDefault();
                setSheetSnap("full");
              } else if (event.key === "End") {
                event.preventDefault();
                setSheetSnap("peek");
              }
            }}
          >
            <i className="sheet-handle-bar" aria-hidden="true" />
          </button>
          ) : null}
          {banner ? (
            <div className="error-banner" role="alert">
              {banner}
            </div>
          ) : null}
          <GatewayProgress progress={progress} notices={notices} onRefresh={onRefreshProgress} />
          {hasConversation ? (
            <ConversationLog
              messages={messages}
              connection={connection}
              connectionEpoch={connectionEpoch}
              targetKey={targetKey}
              busy={Boolean(activeRunId)}
              lastSubmitted={lastSubmitted}
              restoreDisabled={composerState.sending || composerState.hasDraft}
              activities={activities}
              activeRunId={activeRunId}
              historyPending={compressing || historyChange?.scope === historyScope || connection.state !== "connected"}
              onUndo={connection.sessionReadOnly ? undefined : () => changeHistory()}
              onRegenerate={connection.sessionReadOnly ? undefined : rowId => changeHistory(rowId)}
              onRestoreDraft={() => {
                if (!lastSubmitted) return;
                emitComposerCommand({
                  kind: "restore",
                  text: lastSubmitted.text,
                  image: lastSubmitted.image,
                  file: lastSubmitted.file,
                });
                setLastSubmitted(undefined);
              }}
            />
          ) : null}
          {dockedActions.length && !connection.sessionReadOnly ? (
            <div className="docked-actions">
              {dockedActions.map((action) => (
                <DockedAction
                  key={actionKey(action)}
                  action={action}
                  onResolve={onResolveAction ?? (async () => undefined)}
                  onToggleJob={onToggleActionJob}
                  onClarify={onClarifyAction ?? (async () => undefined)}
                />
              ))}
            </div>
          ) : null}
          {connection.sessionReadOnly ? <p className="history-status" role="status">
            읽기 전용 대화예요. 기록은 볼 수 있지만 메시지 전송과 기록 변경은 할 수 없어요.
          </p> : <ComposerCard
            connection={connection}
            connectionEpoch={connectionEpoch}
            activeRunId={activeRunId}
            conversationUnavailable={conversationUnavailable || compressing}
            targetKey={targetKey}
            command={composerCommand?.target === targetKey ? composerCommand.value : undefined}
            plusOpen={plusOpen}
            onPlusOpenChange={setPlusOpen}
            onDraftState={onDraftState}
            onTypingActivity={onTypingActivity}
            onSubmitted={setLastSubmitted}
            onLocalError={setLocalError}
            onSend={onSend}
            onSteer={onSteer}
            onStop={onStop}
          />}
        </section>
      </div>
      {compressionOpen ? <SessionCompressionDialog key={historyScope} blocked={Boolean(activeRunId) || compressing || historyChange?.scope === historyScope || connection.state !== "connected"}
        onSubmit={focus => void compress(focus)} onClose={() => setCompressionOpen(false)} /> : null}
      {settingsOpen && settings ? (
        <SettingsModal
          settings={settings}
          connection={connection}
          busy={Boolean(activeRunId)}
          onClose={() => setSettingsOpen(false)}
          onSaved={async () => {
            setSettingsOpen(false);
            await window.agentClient.connect();
          }}
        />
      ) : null}
    </main>
  );
}
