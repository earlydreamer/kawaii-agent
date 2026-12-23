import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary, StoredSettings } from "../../shared/protocol";
import type { PendingAction } from "../types";
import { Avatar } from "../components/Avatar";
import { characterStateLabel } from "../lib/format";
import { PET_DONE_BUBBLE_MS, derivePetStatus, droppedFilesToAttachments } from "../lib/pet";

const DRAG_THRESHOLD_PX = 4;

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
  const status = derivePetStatus({
    connection, pendingActions, activeRuns, characterState, error, petFailure, lastDoneAt, now,
  });
  const drag = useRef<{ pointerId: number; offsetX: number; offsetY: number; moved: boolean } | undefined>(undefined);
  const latestPos = useRef<{ screenX: number; screenY: number } | undefined>(undefined);
  const frame = useRef(0);

  useEffect(() => () => {
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    }
    drag.current = undefined;
    latestPos.current = undefined;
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
    drag.current = { pointerId: event.pointerId, offsetX: event.clientX, offsetY: event.clientY, moved: false };
    latestPos.current = undefined;
    // jsdom 등 capture를 지원하지 않는 환경에서는 건너뛴다 — 드래그 자체는 move 이벤트로 충분하다.
    (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
  }

  function onPointerMove(event: React.PointerEvent) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    if (!active.moved) {
      // 창이 아직 안 움직였으면 client 좌표가 눌렀을 때 위치와 비교된다.
      if (Math.hypot(event.clientX - active.offsetX, event.clientY - active.offsetY) < DRAG_THRESHOLD_PX) return;
      active.moved = true;
      setMenuOpen(false);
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
    if (!active.moved) void window.agentClient.toggleCharacterWindow();
  }

  function onPointerCancel() {
    if (frame.current) {
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    }
    drag.current = undefined;
    latestPos.current = undefined;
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

  return (
    <main
      className={`pet-surface pet-${status.status}${dropActive ? " pet-drop" : ""}`}
      aria-label={`컴패니언 상태: ${characterStateLabel(status.face)}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerCancel}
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
      <div className="pet-avatar-frame">
        <Avatar state={status.face} pack={settings?.avatarPack} reaction={reaction} />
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
