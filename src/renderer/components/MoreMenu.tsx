import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { usePopoverDismiss } from "../lib/usePopoverDismiss";

export function MoreMenu({
  activities,
  activityWindowVisible,
  alwaysOnTop,
  clickThrough,
  companionDetached,
  twinAvailable,
  twinChibi,
  onToggleTwin,
  onOpenSettings,
  onCompress,
}: {
  activities: number;
  activityWindowVisible: boolean;
  alwaysOnTop?: boolean;
  clickThrough?: boolean;
  companionDetached?: boolean;
  twinAvailable?: boolean;
  twinChibi?: boolean;
  onToggleTwin?: () => void;
  onOpenSettings: () => void;
  onCompress?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  usePopoverDismiss({
    open,
    onClose: () => setOpen(false),
    containerRef,
    popoverRef,
    id: "more-menu",
  });
  function getMenuItems(): HTMLButtonElement[] {
    return Array.from(popoverRef.current?.querySelectorAll<HTMLButtonElement>('[role^="menuitem"]') ?? []);
  }
  useEffect(() => {
    if (open) getMenuItems()[0]?.focus();
  }, [open]);

  function onMenuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!open) {
      if (event.key === "ArrowDown" && event.target === triggerRef.current) {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    const items = getMenuItems();
    const index = items.indexOf(event.target as HTMLButtonElement);
    if (index < 0) return;
    let next = index;
    if (event.key === "ArrowDown") next = (index + 1) % items.length;
    else if (event.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else return;
    event.preventDefault();
    items[next]?.focus();
  }

  function item(index: number) {
    return (node: HTMLButtonElement | null) => {
      itemRefs.current[index] = node;
    };
  }

  // 항목이 사라지기 전에 트리거로 포커스를 돌린다. 뒤따라 여는 모달·창의 포커스 복귀 기준점이다.
  function closeMenu() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  return (
    <div ref={containerRef} className="menu-wrap" onKeyDown={onMenuKeyDown}>
      <button
        ref={triggerRef}
        type="button"
        className="icon-button"
        aria-label="더보기"
        title="더보기"
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="3.5" cy="8" r="1.4" fill="currentColor" />
          <circle cx="8" cy="8" r="1.4" fill="currentColor" />
          <circle cx="12.5" cy="8" r="1.4" fill="currentColor" />
        </svg>
        {activities > 0 ? <span className="menu-badge-corner" aria-hidden="true">{activities}</span> : null}
      </button>
      {open ? (
        <div ref={popoverRef} className="popover more-menu" role="menu" aria-label="더보기">
          <button
            ref={item(0)}
            type="button"
            role="menuitemcheckbox"
            className="menu-item"
            aria-checked={activityWindowVisible}
            aria-label={`활동 창 ${activityWindowVisible ? "숨기기" : "열기"} (${activities}건)`}
            onClick={() => {
              closeMenu();
              void window.agentClient.toggleActivityWindow();
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M2 8h2.5l1.5-4 3 8 1.5-4H14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="menu-item-label"><span>작업 활동</span></span>
            {activities > 0 ? <span className="menu-badge" aria-hidden="true">{activities}</span> : null}
          </button>
          <button
            ref={item(1)}
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              closeMenu();
              void window.agentClient.showHistoryWindow();
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="8" cy="8" r="6" stroke="currentColor" strokeWidth="1.4" />
              <path d="M8 4.5V8l2.5 1.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="menu-item-label"><span>대화 찾아보기</span></span>
          </button>
          <div className="menu-sep" role="separator" />
          <button
            ref={item(2)}
            type="button"
            role="menuitemcheckbox"
            className="menu-item"
            aria-checked={companionDetached === true}
            onClick={() => {
              closeMenu();
              void window.agentClient.setCompanionDetached(!(companionDetached === true));
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="1.5" y="4" width="8" height="8" rx="1.6" stroke="currentColor" strokeWidth="1.3" />
              <rect x="10" y="9" width="4.5" height="4.5" rx="1.4" stroke="currentColor" strokeWidth="1.3" />
            </svg>
            <span className="menu-item-label"><span>{companionDetached ? "컴패니언 합치기" : "컴패니언 분리"}</span><small>캐릭터를 작은 펫 창으로 띄워요</small></span>
            <span className={`menu-toggle${companionDetached === true ? " on" : ""}`} aria-hidden="true" />
          </button>
          {twinAvailable && onToggleTwin ? (
            <button
              ref={item(8)}
              type="button"
              role="menuitemcheckbox"
              className="menu-item"
              aria-checked={twinChibi === true}
              onClick={() => {
                closeMenu();
                onToggleTwin();
              }}
            >
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M8 2l1.4 3.4L13 6.8l-3.6 1.4L8 12l-1.4-3.8L3 6.8l3.6-1.4L8 2z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
              </svg>
              <span className="menu-item-label"><span>{twinChibi ? "원래 모습으로" : "치비로 변신"}</span><small>본가 Keshin2D 치비 변신 전환</small></span>
              <span className={`menu-toggle${twinChibi === true ? " on" : ""}`} aria-hidden="true" />
            </button>
          ) : null}
          <button
            ref={item(3)}
            type="button"
            role="menuitemcheckbox"
            className="menu-item"
            aria-checked={alwaysOnTop === true}
            onClick={() => void window.agentClient.setAlwaysOnTop(!(alwaysOnTop === true))}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M9.5 2.5l4 4M10 3l3 3-4.5 4.5L5 13.5 2.5 11l3.5-3.5L10 3z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
            </svg>
            <span className="menu-item-label"><span>항상 위에 표시</span></span>
            <span className={`menu-toggle${alwaysOnTop === true ? " on" : ""}`} aria-hidden="true" />
          </button>
          <button
            ref={item(4)}
            type="button"
            role="menuitemcheckbox"
            className="menu-item"
            aria-checked={clickThrough === true}
            onClick={() => {
              const next = !(clickThrough === true);
              if (next) closeMenu();
              void window.agentClient.setClickThrough(next);
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M5.5 2.5l5.5 9-2-.3-1.8 2.6L5.5 2.5z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
            </svg>
            <span className="menu-item-label"><span>클릭 통과</span><small>트레이에서 다시 끌 수 있어요</small></span>
            <span className={`menu-toggle${clickThrough === true ? " on" : ""}`} aria-hidden="true" />
          </button>
          <div className="menu-sep" role="separator" />
          <button
            ref={item(5)}
            type="button"
            role="menuitem"
            className="menu-item"
            onClick={() => {
              closeMenu();
              void window.agentClient.showManagementWindow();
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <rect x="2" y="2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
              <rect x="9" y="2" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
              <rect x="2" y="9" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
              <rect x="9" y="9" width="5" height="5" rx="1.2" stroke="currentColor" strokeWidth="1.3" />
            </svg>
            <span className="menu-item-label"><span>관리</span><small>프로필·키·도구·스킬·예약 작업</small></span>
          </button>
          <button
            ref={item(6)}
            type="button"
            role="menuitem"
            className="menu-item"
            aria-label="설정"
            onClick={() => {
              closeMenu();
              onOpenSettings();
            }}
          >
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                fill="currentColor"
                d="M9.405 1.05c-.413-1.4-2.397-1.4-2.81 0l-.1.34a1.464 1.464 0 0 1-2.105.872l-.31-.17c-1.283-.698-2.686.705-1.987 1.987l.169.311c.446.82.023 1.841-.872 2.105l-.34.1c-1.4.413-1.4 2.397 0 2.81l.34.1a1.464 1.464 0 0 1 .872 2.105l-.17.31c-.698 1.283.705 2.686 1.987 1.987l.311-.169a1.464 1.464 0 0 1 2.105.872l.1.34c.413 1.4 2.397 1.4 2.81 0l.1-.34a1.464 1.464 0 0 1 2.105-.872l.31.17c1.283.698 2.686-.705 1.987-1.987l-.169-.311a1.464 1.464 0 0 1 .872-2.105l.34-.1c1.4-.413 1.4-2.397 0-2.81l-.34-.1a1.464 1.464 0 0 1-.872-2.105l.17-.31c.698-1.283-.705-2.686-1.987-1.987l-.311.169a1.464 1.464 0 0 1-2.105-.872zM8 10.93a2.929 2.929 0 1 1 0-5.858 2.929 2.929 0 0 1 0 5.858"
              />
            </svg>
            <span className="menu-item-label"><span>설정</span></span>
          </button>
          {onCompress ? <button ref={item(7)} type="button" role="menuitem" className="menu-item"
            onClick={() => { closeMenu(); onCompress(); }}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M3 5.5h10M3 10.5h10M8 2v2.5M6.2 3.2L8 4.8l1.8-1.6M8 14v-2.5M6.2 12.8L8 11.2l1.8 1.6" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            <span className="menu-item-label"><span>대화 압축</span><small>공식 서버의 수동 컨텍스트 압축</small></span>
          </button> : null}
        </div>
      ) : null}
    </div>
  );
}
