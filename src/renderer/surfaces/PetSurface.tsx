import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { UserTypingSignal } from "../../shared/ipc";
import type { ConnectionSummary, StoredSettings } from "../../shared/protocol";
import { isKeshinAvatarManifest, resolveEffectiveAvatarPack } from "../../shared/avatar-pack";
import type { PendingAction } from "../types";
import { Avatar, useAvatarManifest } from "../components/Avatar";
import { characterStateLabel } from "../lib/format";
import { PET_DONE_BUBBLE_MS, derivePetStatus, droppedFilesToAttachments } from "../lib/pet";

const DRAG_THRESHOLD_PX = 4;
const LANDING_DURATION_MS = 440;
const TILT_SETTLE_MS = 140;
const TYPING_NOD_COOLDOWN_MS = 550;
const TYPING_EXPIRY_MS = 2200;

export function PetSurface({
  connection,
  pendingActions,
  activeRuns,
  characterState,
  reaction,
  error,
  petFailure,
  lastDoneAt,
  settings,
}: {
  connection: ConnectionSummary;
  pendingActions: PendingAction[];
  activeRuns: Array<{ runId: string; sessionId: string }>;
  characterState: string;
  reaction?: { name: string; seq: number };
  error?: string;
  petFailure?: string;
  lastDoneAt?: number;
  settings?: StoredSettings;
}) {
  const [now, setNow] = useState(() => Date.now());
  const [menuOpen, setMenuOpen] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [dragPhase, setDragPhase] = useState<"idle" | "lifted" | "landing">("idle");
  const [dragTilt, setDragTilt] = useState(0);
  const [mergedReaction, setMergedReaction] = useState<{ name: string; seq: number }>();
  const [typingSignal, setTypingSignal] = useState<UserTypingSignal>();
  const status = derivePetStatus({
    connection, pendingActions, activeRuns, characterState, error, petFailure, lastDoneAt, now,
  });
  const drag = useRef<{ pointerId: number; offsetX: number; offsetY: number; lastScreenX: number; moved: boolean } | undefined>(undefined);
  const latestPos = useRef<{ screenX: number; screenY: number } | undefined>(undefined);
  const frame = useRef(0);
  const landingTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const tiltTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const typingExpiryTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const reactionSeq = useRef(0);
  const lastExternalReaction = useRef<{ name: string; seq: number } | undefined>(undefined);
  const lastTypingNodAt = useRef(0);

  useEffect(() => () => {
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    }
    if (landingTimer.current) clearTimeout(landingTimer.current);
    if (tiltTimer.current) clearTimeout(tiltTimer.current);
    if (typingExpiryTimer.current) clearTimeout(typingExpiryTimer.current);
    drag.current = undefined;
    latestPos.current = undefined;
  }, []);

  useEffect(() => {
    if (!reaction) {
      lastExternalReaction.current = undefined;
      return;
    }
    const prev = lastExternalReaction.current;
    if (prev && prev.name === reaction.name && prev.seq === reaction.seq) return;
    lastExternalReaction.current = { name: reaction.name, seq: reaction.seq };
    setMergedReaction({ name: reaction.name, seq: ++reactionSeq.current });
  }, [reaction?.name, reaction?.seq]);

  useEffect(() => {
    const unsubscribe = window.agentClient.onUserTyping?.((signal) => {
      setTypingSignal(signal);
      if (typingExpiryTimer.current) {
        clearTimeout(typingExpiryTimer.current);
        typingExpiryTimer.current = undefined;
      }
      if (signal.active) {
        typingExpiryTimer.current = setTimeout(() => {
          typingExpiryTimer.current = undefined;
          setTypingSignal((current) => (current?.active ? { ...current, active: false } : current));
        }, TYPING_EXPIRY_MS);
        const currentTime = Date.now();
        if (currentTime - lastTypingNodAt.current >= TYPING_NOD_COOLDOWN_MS) {
          lastTypingNodAt.current = currentTime;
          setMergedReaction({ name: "typing-nod", seq: ++reactionSeq.current });
        }
      }
    });
    return () => {
      if (typingExpiryTimer.current) {
        clearTimeout(typingExpiryTimer.current);
        typingExpiryTimer.current = undefined;
      }
      unsubscribe?.();
    };
  }, []);

  // 완료 버블이 끝나는 시점에 다시 계산해 조용한 상태로 돌아간다.
  useEffect(() => {
    if (status.status !== "done" || lastDoneAt === undefined) return;
    const remaining = PET_DONE_BUBBLE_MS - (Date.now() - lastDoneAt) + 30;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, remaining));
    return () => clearTimeout(timer);
  }, [status.status, lastDoneAt]);

  useEffect(() => {
    if (!menuOpen) return;
    const close = () => setMenuOpen(false);
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") close();
    };
    window.addEventListener("pointerdown", close);
    window.addEventListener("blur", close);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("pointerdown", close);
      window.removeEventListener("blur", close);
      window.removeEventListener("keydown", onKey);
    };
  }, [menuOpen]);

  function flashNotice(text: string) {
    setNotice(text);
    setTimeout(() => setNotice((current) => (current === text ? undefined : current)), 2400);
  }

  function onPointerDown(event: React.PointerEvent) {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button, .pet-bubble, .pet-menu")) return;
    drag.current = {
      pointerId: event.pointerId,
      offsetX: event.clientX,
      offsetY: event.clientY,
      lastScreenX: event.screenX,
      moved: false,
    };
    latestPos.current = undefined;
    // jsdom 등 capture를 지원하지 않는 환경 및 비활성 합성 pointerId 예외를 건너뛴다.
    try {
      (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
    } catch {
      // Ignore inactive pointer capture errors.
    }
  }

  function finishDragLanding() {
    if (tiltTimer.current) {
      clearTimeout(tiltTimer.current);
      tiltTimer.current = undefined;
    }
    if (landingTimer.current) clearTimeout(landingTimer.current);
    setDragTilt(0);
    setDragPhase("landing");
    setMergedReaction({ name: "land", seq: ++reactionSeq.current });
    landingTimer.current = setTimeout(() => {
      landingTimer.current = undefined;
      setDragPhase("idle");
    }, LANDING_DURATION_MS);
  }

  function onPointerMove(event: React.PointerEvent) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (!active.moved) {
      // 창이 아직 안 움직였으면 client 좌표가 눌렀을 때 위치와 비교된다.
      if (Math.hypot(event.clientX - active.offsetX, event.clientY - active.offsetY) < DRAG_THRESHOLD_PX) return;
      active.moved = true;
      setMenuOpen(false);
      if (landingTimer.current) {
        clearTimeout(landingTimer.current);
        landingTimer.current = undefined;
      }
      setDragPhase("lifted");
    }
    const dx = event.screenX - active.lastScreenX;
    active.lastScreenX = event.screenX;
    if (dx !== 0) {
      const nextTilt = Math.max(-8, Math.min(8, dx * 0.45));
      setDragTilt(nextTilt);
      if (tiltTimer.current) clearTimeout(tiltTimer.current);
      tiltTimer.current = setTimeout(() => {
        tiltTimer.current = undefined;
        setDragTilt(0);
      }, TILT_SETTLE_MS);
    }
    latestPos.current = { screenX: event.screenX, screenY: event.screenY };
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      const pos = latestPos.current;
      if (!pos) return;
      void window.agentClient.petDragTo({
        screenX: pos.screenX, screenY: pos.screenY, offsetX: active.offsetX, offsetY: active.offsetY,
      });
    });
  }

  function onPointerUp(event: React.PointerEvent) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const pos = latestPos.current;
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
      if (active.moved && pos) {
        void window.agentClient.petDragTo({
          screenX: pos.screenX, screenY: pos.screenY, offsetX: active.offsetX, offsetY: active.offsetY,
        });
      }
    }
    drag.current = undefined;
    latestPos.current = undefined;
    if (active.moved) {
      finishDragLanding();
    } else {
      void window.agentClient.toggleCharacterWindow();
    }
  }

  function onPointerCancel() {
    const active = drag.current;
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    }
    drag.current = undefined;
    latestPos.current = undefined;
    if (active?.moved) finishDragLanding();
  }

  function onContextMenu(event: React.MouseEvent) {
    event.preventDefault();
    setMenuOpen(true);
  }

  function onDrop(event: React.DragEvent) {
    event.preventDefault();
    setDropActive(false);
    const files = [...event.dataTransfer.files];
    if (!files.length) return;
    if (connection.sessionReadOnly) {
      flashNotice("읽기 전용 대화에는 첨부할 수 없어요.");
      return;
    }
    void droppedFilesToAttachments(files, connection.mode === "local-attach").then((result) => {
      if (!result.image && !result.file) {
        flashNotice(result.error ?? "첨부할 수 있는 파일이 없어요.");
        return;
      }
      // 대화 창에도 제외 사유를 전달한다. 창이 열려 펫의 말풍선을 가려도 확인할 수 있다.
      if (result.error) flashNotice(result.error);
      void window.agentClient.attachPetFiles({
        ...result, sessionId: connection.sessionId, generation: connection.generation,
      }).catch(() => flashNotice("첨부를 전달하지 못했어요. 현재 대화를 확인하고 다시 놓아주세요."));
    });
  }

  const bubble = notice ? { kind: "drop" as const, text: notice }
    : dropActive ? { kind: "drop" as const, text: "여기에 놓으면 첨부해요" }
    : status.bubble;

  const showTyping = dragPhase === "idle" && status.status === "idle" && Boolean(typingSignal?.active);
  const effectiveFace = dragPhase === "lifted" ? "dragging" : showTyping ? "typing" : status.face;
  const effectiveGazeHint = showTyping
    ? { nx: ((typingSignal?.caretRatio ?? 0.5) - 0.5) * 0.55, ny: 0.34 }
    : undefined;
  const effectivePack = settings ? resolveEffectiveAvatarPack(settings.avatarPack) : undefined;
  const avatarManifest = useAvatarManifest(effectivePack);
  const [twinFailed, setTwinFailed] = useState(false);
  const hasTwin = isKeshinAvatarManifest(avatarManifest) && avatarManifest.hasTwin === true && !twinFailed;
  const [twinChibi, setTwinChibi] = useState(true);
  useEffect(() => {
    setTwinChibi(true);
    setTwinFailed(false);
  }, [effectivePack]);
  const waitForManifest = Boolean(effectivePack) && avatarManifest === undefined;
  const dragPhaseClass = dragPhase === "lifted" ? " pet-lifted" : dragPhase === "landing" ? " pet-landing" : "";
  const frameStyle = { "--pet-drag-tilt": `${dragTilt.toFixed(2)}deg` } as CSSProperties;

  return (
    <main
      className={`pet-surface pet-${status.status}${dropActive ? " pet-drop" : ""}${dragPhaseClass}`}
      aria-label={`컴패니언 상태: ${characterStateLabel(effectiveFace)}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
      onLostPointerCapture={() => { if (drag.current) onPointerCancel(); }}
      onContextMenu={onContextMenu}
      onDragOver={(event) => { event.preventDefault(); setDropActive(true); }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropActive(false);
      }}
      onDrop={onDrop}
    >
      {bubble ? (
        <div className={`pet-bubble pet-bubble-${bubble.kind}`} role={bubble.kind === "drop" ? "status" : "alert"}>
          <span className="pet-bubble-text">{bubble.text}</span>
          {bubble.kind === "approval" ? (
            <button type="button" className="pet-bubble-action" onClick={() => void window.agentClient.openPendingActionTarget()}>
              열기
            </button>
          ) : null}
          {bubble.kind === "connection" ? (
            <button type="button" className="pet-bubble-action" onClick={() => void window.agentClient.connect()}>
              다시 연결
            </button>
          ) : null}
        </div>
      ) : null}
      <div className="pet-avatar-frame" style={frameStyle}>
        <Avatar
          state={effectiveFace}
          pack={waitForManifest ? undefined : effectivePack}
          manifest={avatarManifest}
          reaction={mergedReaction}
          gazeHint={effectiveGazeHint}
          lifted={dragPhase === "lifted"}
          initialTwinChibi={hasTwin}
          twinChibi={hasTwin ? twinChibi : undefined}
          onTwinStateChange={(state) => {
            if (state.failed) {
              setTwinFailed(true);
              setTwinChibi(false);
              return;
            }
            if (!state.moving && state.ready) setTwinChibi(state.chibi);
          }}
        />
      </div>
      {status.badge ? <span className="pet-badge" aria-label={`대기 ${status.badge}건`}>{status.badge}</span> : null}
      {menuOpen ? (
        <div className="pet-menu" role="menu" onPointerDown={(event) => event.stopPropagation()}>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); void window.agentClient.showCharacterWindow(); }}>
            대화 창 열기
          </button>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); void window.agentClient.setCompanionDetached(false); }}>
            다시 합치기
          </button>
          {hasTwin ? (
            <button
              type="button"
              role="menuitemcheckbox"
              aria-checked={twinChibi}
              onClick={() => { setMenuOpen(false); setTwinChibi((value) => !value); }}
            >
              {twinChibi ? "원래 모습으로" : "치비로 변신"}
            </button>
          ) : null}
          <button
            type="button"
            role="menuitemcheckbox"
            aria-checked={settings?.clickThrough === true}
            onClick={() => { setMenuOpen(false); void window.agentClient.setClickThrough(!(settings?.clickThrough === true)); }}
          >
            클릭 통과
          </button>
          <button type="button" role="menuitem" onClick={() => { setMenuOpen(false); void window.agentClient.hidePetWindow(); }}>
            숨기기
          </button>
        </div>
      ) : null}
    </main>
  );
}
