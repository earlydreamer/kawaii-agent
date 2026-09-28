import { useCallback, useEffect, useRef, useState } from "react";
import type { ActivityWindowState } from "../../shared/ipc";
import type { ConnectionSummary, FileAttachment, ImageAttachment, StoredSettings } from "../../shared/protocol";
import type { ChatMessage } from "../types";
import { profileDisplayName, serverProfileSuffix, toErrorMessage } from "../lib/format";
import { ContextUsageMeter } from "../components/ContextUsageMeter";
import { SettingsModal } from "../components/SettingsModal";
import { useCapabilities } from "../state/useCapabilities";
import { CharacterHeader } from "../components/CharacterHeader";
import { CharacterStage } from "../components/CharacterStage";
import { ConversationLog } from "../components/ConversationLog";
import { ComposerCard, type ComposerCommand, type ComposerCommandBody } from "../components/ComposerCard";
import { cycleSheetSnap, getSheetSnap, shiftSheetSnap, storeSheetSnap, type SheetSnap } from "../lib/sheet-snap";

export function CharacterSurface({
  messages,
  activities,
  connection,
  connectionEpoch = 0,
  activeRunId,
  characterState,
  settings,
  error,
  onSend,
  onStop,
  onSteer,
}: {
  messages: ChatMessage[];
  activities: number;
  connection: ConnectionSummary;
  connectionEpoch?: number;
  activeRunId?: string;
  characterState: string;
  settings?: StoredSettings;
  error?: string;
  onSend: (text: string, image?: ImageAttachment, file?: FileAttachment) => Promise<{ runId: string } | void>;
  onStop: () => void;
  onSteer: (text: string) => Promise<void>;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [localError, setLocalError] = useState<string>();
  const [sessionCreating, setSessionCreating] = useState(false);
  const [sheetSnap, setSheetSnap] = useState<SheetSnap>(getSheetSnap);
  const [plusOpen, setPlusOpen] = useState(false);
  const [composerCommand, setComposerCommand] = useState<ComposerCommand>();
  const [composerState, setComposerState] = useState({ hasDraft: false, sending: false });
  const [lastSubmitted, setLastSubmitted] = useState<{ runId: string; text: string; image?: ImageAttachment; file?: FileAttachment }>();
  const [activityWindowState, setActivityWindowState] = useState<ActivityWindowState>("closed");
  const composerCommandNonce = useRef(0);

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
  const conversationUnavailable = connected && connection.capabilities?.features?.run_submission === false;
  const activityWindowVisible = activityWindowState === "visible";
  const { isEnabled } = useCapabilities(connection);
  const connecting = connection.state === "connecting" || connection.state === "reconnecting";
  const companionName = profileDisplayName(connection.profileId, connection.model);
  const skillsEnabled = connected && isEnabled("skills_api");

  const connectionMeta = conversationUnavailable
    ? connection.message ?? "Hermes에 연결됐어. 대화 기능은 아직 준비 중이야."
    : connected
    ? `${companionName}${serverProfileSuffix(connection.profileId, connection.serverProfile)} · ${connection.baseUrl ?? "주소 확인 중"}`
    : connecting
      ? `${companionName}에 연결 중…`
      : connection.profileId
        ? `${companionName} · 연결 필요`
        : `${companionName} 연결 필요`;

  const targetKey = JSON.stringify([connection.mode, connection.baseUrl, connection.profileId, connection.sessionId, connectionEpoch]);

  useEffect(() => {
    setLastSubmitted(undefined);
  }, [targetKey]);

  useEffect(() => {
    if (lastSubmitted && messages.some((message) => message.runId === lastSubmitted.runId && message.delivery === "accepted")) {
      setLastSubmitted(undefined);
    }
  }, [messages, lastSubmitted]);

  const sessions = connection.sessions ?? [];
  const recentSession = sessions.find((session) => session.id !== connection.sessionId);

  const banner = error ?? localError;
  const hasConversation = messages.length > 0;
  // 오류 배너는 시트를 full로 강제한다. 대화가 없으면 무대를 보여 주기 위해 peek로 둔다.
  const effectiveSnap: SheetSnap = banner ? "full" : hasConversation ? sheetSnap : "peek";

  useEffect(() => {
    storeSheetSnap(sheetSnap);
  }, [sheetSnap]);

  const onDraftState = useCallback((next: { hasDraft: boolean; sending: boolean }) => {
    setComposerState((prev) => (prev.hasDraft === next.hasDraft && prev.sending === next.sending ? prev : next));
  }, []);

  const emitComposerCommand = useCallback((command: ComposerCommandBody) => {
    setComposerCommand({ ...command, n: ++composerCommandNonce.current });
  }, []);

  return (
    <main className="character-surface" data-snap={effectiveSnap}>
      <CharacterHeader
        connection={connection}
        busy={Boolean(activeRunId)}
        sessionCreating={sessionCreating}
        activities={activities}
        activityWindowVisible={activityWindowVisible}
        alwaysOnTop={settings?.alwaysOnTop}
        clickThrough={settings?.clickThrough}
        miniAvatar={effectiveSnap === "full" ? { state: characterState, pack: settings?.avatarPack } : undefined}
        onCreateSession={() => {
          setSessionCreating(true);
          setLocalError(undefined);
          void window.agentClient.createSession().catch((reason) => setLocalError(toErrorMessage(reason)))
            .finally(() => setSessionCreating(false));
        }}
        onOpenSettings={() => setSettingsOpen(true)}
      />
      <div className="surface-body">
        <div className={hasConversation ? "backstage" : "backstage backstage-empty"}>
          <CharacterStage
            characterState={characterState}
            connection={connection}
            settings={settings}
            companionName={companionName}
            connectionMeta={connectionMeta}
            hasConversation={hasConversation}
            skillsEnabled={skillsEnabled}
            recentSession={recentSession}
            onResumeSession={(sessionId) => {
              void window.agentClient.switchSession(sessionId, connection)
                .catch((reason) => setLocalError(toErrorMessage(reason)));
            }}
            onOpenSkills={() => setPlusOpen(true)}
            onAttach={() => emitComposerCommand({ kind: "attach" })}
            onOpenSettings={() => setSettingsOpen(true)}
          />
          {connected ? (
            <div className="backstage-extra">
              <ContextUsageMeter usage={connection.usage} />
              {sessions.length > 0 ? (
                <>
                  <p className="backstage-heading">최근 세션</p>
                  <div className="backstage-sessions">
                    {sessions.slice(0, 5).map((session) => (
                      <button
                        key={session.id}
                        type="button"
                        className="backstage-session"
                        aria-current={session.id === connection.sessionId ? "true" : undefined}
                        onClick={() => {
                          void window.agentClient.switchSession(session.id, connection)
                            .catch((reason) => setLocalError(toErrorMessage(reason)));
                        }}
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
        <section className="conv-sheet" data-empty={hasConversation ? undefined : "true"} aria-label="대화 시트">
          <button
            type="button"
            className="sheet-handle"
            aria-label="대화 시트 높이 조절"
            title="누르면 높이가 바뀌고, 방향키로 조절해요"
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
          {banner ? (
            <div className="error-banner" role="alert">
              {banner}
            </div>
          ) : null}
          {hasConversation ? (
            <ConversationLog
              messages={messages}
              companionName={companionName}
              connection={connection}
              connectionEpoch={connectionEpoch}
              targetKey={targetKey}
              busy={Boolean(activeRunId)}
              lastSubmitted={lastSubmitted}
              restoreDisabled={composerState.sending || composerState.hasDraft}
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
          <ComposerCard
            connection={connection}
            connectionEpoch={connectionEpoch}
            activeRunId={activeRunId}
            conversationUnavailable={conversationUnavailable}
            targetKey={targetKey}
            command={composerCommand}
            plusOpen={plusOpen}
            onPlusOpenChange={setPlusOpen}
            onDraftState={onDraftState}
            onSubmitted={setLastSubmitted}
            onLocalError={setLocalError}
            onSend={onSend}
            onSteer={onSteer}
            onStop={onStop}
          />
        </section>
      </div>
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
