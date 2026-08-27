import { useEffect, useRef, useState } from "react";
import type { ConnectionSummary } from "../../shared/protocol";
import { isHermesFeatureEnabled } from "../../shared/protocol";
import { CapabilityGate } from "./CapabilityGate";

export function SessionPill({ connection }: { connection: ConnectionSummary }) {
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const sessions = connection.sessions ?? [];
  const current = sessions.find((session) => session.id === connection.sessionId);
  const parent = sessions.find((session) => session.id === current?.parentSessionId);
  const switching = connection.message === "전환 중…";
  const error = connection.message && connection.message !== "전환 중…" ? connection.message : undefined;
  const canFork = isHermesFeatureEnabled(connection.capabilities, "session_fork");

  useEffect(() => {
    if (!open) {
      return;
    }
    const selected = Math.max(0, sessions.findIndex((session) => session.id === connection.sessionId));
    setActiveIndex(selected);
    optionRefs.current[selected]?.focus();

    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        return;
      }
      if (event.key === "ArrowDown") {
        event.preventDefault();
        setActiveIndex((value) => {
          const next = (value + 1) % sessions.length;
          optionRefs.current[next]?.focus();
          return next;
        });
        return;
      }
      if (event.key === "ArrowUp") {
        event.preventDefault();
        setActiveIndex((value) => {
          const next = (value - 1 + sessions.length) % sessions.length;
          optionRefs.current[next]?.focus();
          return next;
        });
        return;
      }
      if (event.key === "Home") {
        event.preventDefault();
        setActiveIndex(0);
        optionRefs.current[0]?.focus();
        return;
      }
      if (event.key === "End") {
        event.preventDefault();
        const last = sessions.length - 1;
        setActiveIndex(last);
        optionRefs.current[last]?.focus();
        return;
      }
      if (event.key === "Enter" && sessions[activeIndex]) {
        event.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
        void window.agentClient.switchSession(sessions[activeIndex].id);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, sessions, connection.sessionId, activeIndex]);

  if (connection.state !== "connected" || sessions.length === 0) {
    return null;
  }

  const label = switching
    ? "전환 중…"
    : current?.title?.trim() || current?.id || "세션";
  const origin = current?.parentSessionId
    ? parent?.title?.trim() || parent?.id || current.parentSessionId
    : undefined;

  return (
    <div className="session-pill no-drag">
      <button
        ref={triggerRef}
        type="button"
        className="session-pill-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-busy={switching || undefined}
        onClick={() => setOpen((value) => !value)}
      >
        {label}
      </button>
      {origin ? <p className="session-pill-origin">원본: {origin}</p> : null}
      {open ? (
        <ul className="session-pill-menu" role="listbox" aria-label="세션">
          {sessions.map((session, index) => {
            const selected = session.id === connection.sessionId;
            return (
              <li key={session.id}>
                <button
                  ref={(node) => {
                    optionRefs.current[index] = node;
                  }}
                  type="button"
                  role="option"
                  aria-current={selected ? "true" : undefined}
                  aria-selected={selected || index === activeIndex}
                  disabled={switching}
                  onClick={() => {
                    setOpen(false);
                    triggerRef.current?.focus();
                    void window.agentClient.switchSession(session.id);
                  }}
                >
                  {session.title?.trim() || session.id}
                </button>
              </li>
            );
          })}
          <li>
            <CapabilityGate enabled={canFork}>
              <button
                type="button"
                disabled={switching}
                onClick={() => {
                  setOpen(false);
                  triggerRef.current?.focus();
                  void window.agentClient.forkSession();
                }}
              >
                이 세션 포크
              </button>
            </CapabilityGate>
          </li>
          {error ? <li className="session-pill-error">{error}</li> : null}
        </ul>
      ) : null}
    </div>
  );
}
