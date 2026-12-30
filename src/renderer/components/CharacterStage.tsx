import type { ConnectionSummary, StoredSettings } from "../../shared/protocol";
import type { SessionListItem } from "../../shared/session-list";
import { resolveEffectiveAvatarPack } from "../../shared/avatar-pack";
import { Avatar } from "./Avatar";
import { characterStateLabel } from "../lib/format";

export function CharacterStage({
  characterState,
  avatarState,
  reaction,
  gazeHint,
  connection,
  settings,
  companionName,
  connectionMeta,
  hasConversation,
  skillsEnabled,
  recentSession,
  onResumeSession,
  onOpenSkills,
  onAttach,
  onOpenSettings,
}: {
  characterState: string;
  avatarState?: string;
  reaction?: { name: string; seq: number };
  gazeHint?: { nx: number; ny: number };
  connection: ConnectionSummary;
  settings?: StoredSettings;
  companionName: string;
  connectionMeta: string;
  hasConversation: boolean;
  skillsEnabled: boolean;
  recentSession?: SessionListItem;
  onResumeSession: (sessionId: string) => void;
  onOpenSkills: () => void;
  onAttach: () => void;
  onOpenSettings: () => void;
}) {
  const connected = connection.state === "connected";
  const connecting = connection.state === "connecting" || connection.state === "reconnecting";
  const effectivePack = settings ? resolveEffectiveAvatarPack(settings.avatarPack) : undefined;
  return (
    <section className="char-stage" aria-label="캐릭터">
      <Avatar state={avatarState ?? characterState} pack={effectivePack} reaction={reaction} gazeHint={gazeHint} />
      <div className="hero-meta">
        <span className={`state-pill state-${characterState}`} role="status">
          <i className="state-dot" aria-hidden="true" />
          {characterStateLabel(characterState)}
        </span>
        <p className="connection-meta" title={connection.baseUrl}>{connectionMeta}</p>
      </div>
      {hasConversation ? null : connected ? (
        <>
          <p className="stage-greet">오늘은 무엇부터 시작할까요?</p>
          <div className="stage-chips">
            {recentSession ? (
              <button
                type="button"
                className="stage-chip"
                onClick={() => onResumeSession(recentSession.id)}
              >
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4" />
                  <path d="M8 4.5V8l2.5 1.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                <span className="stage-chip-label">
                  {recentSession.title?.trim() || recentSession.preview?.trim()
                    ? `${recentSession.title?.trim() || recentSession.preview?.trim()} 이어가기`
                    : "최근 세션 이어가기"}
                </span>
              </button>
            ) : null}
            {skillsEnabled ? (
              <button type="button" className="stage-chip" onClick={onOpenSkills}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M5 12.5L11 3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
                <span className="stage-chip-label">스킬 불러오기</span>
              </button>
            ) : null}
            <button type="button" className="stage-chip" onClick={onAttach}>
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M11.5 7.5l-4.6 4.6a2.8 2.8 0 0 1-4-4L8.6 2.4a2 2 0 0 1 2.8 2.8L6.9 9.7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
              </svg>
              <span className="stage-chip-label">파일 첨부</span>
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="stage-greet">
            {connecting ? `${companionName}에 연결 중…` : "Hermes에 연결하면 바로 대화할 수 있어요."}
          </p>
          {!connected && !connecting ? (
            <div className="stage-chips">
              <button type="button" className="stage-chip stage-chip-primary" onClick={onOpenSettings}>
                <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                  <path d="M8 3v6M5.5 5.5L8 3l2.5 2.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
                  <path d="M3 10v2a1.5 1.5 0 0 0 1.5 1.5h7A1.5 1.5 0 0 0 13 12v-2" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                </svg>
                <span className="stage-chip-label">연결 설정 열기</span>
              </button>
            </div>
          ) : null}
        </>
      )}
    </section>
  );
}
