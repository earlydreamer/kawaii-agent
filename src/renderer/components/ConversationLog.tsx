import { Fragment, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import type { ConnectionSummary, FileAttachment, ImageAttachment } from "../../shared/protocol";
import { sessionFileLinks } from "../../shared/session-file-links";
import { profileDisplayName } from "../lib/format";
import type { ActivityItem, ChatMessage } from "../types";
import { MarkdownMessage } from "./MarkdownMessage";
import { MessageFile } from "./MessageFile";
import { MessageImage } from "./MessageImage";
import { RunSummary } from "./RunSummary";

export function ConversationLog({
  messages,
  connection,
  connectionEpoch,
  targetKey,
  busy,
  lastSubmitted,
  restoreDisabled,
  activities = [],
  activeRunId,
  onRestoreDraft,
  onUndo,
  onRegenerate,
  historyPending = false,
}: {
  messages: ChatMessage[];
  connection: ConnectionSummary;
  connectionEpoch: number;
  targetKey: string;
  busy: boolean;
  lastSubmitted?: { runId: string; text: string; image?: ImageAttachment | ImageAttachment[]; file?: FileAttachment | FileAttachment[] };
  restoreDisabled: boolean;
  activities?: ActivityItem[];
  activeRunId?: string;
  onRestoreDraft: () => void;
  onUndo?: () => Promise<void>;
  onRegenerate?: (rowId: number) => Promise<void>;
  historyPending?: boolean;
}) {
  const conversationRef = useRef<HTMLElement>(null);
  const followLatest = useRef(true);
  const assistantName = profileDisplayName(connection.profileId);

  useLayoutEffect(() => {
    followLatest.current = true;
  }, [targetKey]);

  // 저장 기록이나 runId가 없는 항목은 실행 요약에 묶지 않는다.
  const runActivities = useMemo(() => {
    const groups = new Map<string, ActivityItem[]>();
    for (const activity of activities) {
      if (!activity.runId || activity.stored) continue;
      const list = groups.get(activity.runId) ?? [];
      list.push(activity);
      groups.set(activity.runId, list);
    }
    return groups;
  }, [activities]);

  useLayoutEffect(() => {
    const panel = conversationRef.current;
    if (panel && followLatest.current) panel.scrollTop = panel.scrollHeight;
  }, [messages, targetKey]);

  useEffect(() => {
    const panel = conversationRef.current;
    if (!panel || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      if (followLatest.current) panel.scrollTop = panel.scrollHeight;
    });
    observer.observe(panel);
    return () => observer.disconnect();
  }, []);

  const summarizedRuns = new Set<string>();
  const lastUser = [...messages].reverse().find(message => message.role === "user");
  const lastAssistant = [...messages].reverse().find(message => message.role === "assistant" && message.text.trim());
  const canRegenerate = lastUser?.rowId !== undefined && lastAssistant !== undefined
    && messages.indexOf(lastAssistant) > messages.indexOf(lastUser)
    && (!lastUser.displayKind || lastUser.displayKind === "skill_invocation");
  const historyMessage = lastAssistant && (!lastUser || messages.indexOf(lastAssistant) > messages.indexOf(lastUser))
    ? lastAssistant : lastUser;
  return (
    <section
      className="conversation-panel"
      ref={conversationRef}
      onScroll={({ currentTarget: panel }) => {
        followLatest.current = panel.scrollHeight - panel.clientHeight - panel.scrollTop <= 32;
      }}
      role="log"
      aria-live="polite"
      aria-label="대화"
    >
      <p className="history-status">이전 대화 끝</p>
      {messages.map((message) => {
        // 조향처럼 한 실행에 사용자 메시지가 여러 번 붙어도 요약은 첫 메시지 뒤에 한 번만 둔다.
        const runItems = message.role === "user" && message.runId && !summarizedRuns.has(message.runId)
          ? runActivities.get(message.runId)
          : undefined;
        if (runItems?.length) summarizedRuns.add(message.runId!);
        const files = message.role === "assistant" ? sessionFileLinks(message.text) : [];
        return (
          <Fragment key={message.id}>
            <article className={`message message-${message.role}`} data-display-kind={message.displayKind}>
              <header className="message-heading">
                <span className="message-role">
                  {message.role === "user" ? "나" : message.role === "assistant" ? assistantName : "상태"}
                </span>
                {message === historyMessage && (onUndo || onRegenerate) ? (
                  <details className="history-actions" onKeyDown={event => {
                    if (event.key !== "Escape" || !event.currentTarget.open) return;
                    event.preventDefault();
                    event.stopPropagation();
                    event.currentTarget.open = false;
                    event.currentTarget.querySelector("summary")?.focus();
                  }}>
                    <summary aria-label="대화 기록 변경" title="대화 기록 변경">
                      <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                        <circle cx="3" cy="8" r="1.25" /><circle cx="8" cy="8" r="1.25" /><circle cx="13" cy="8" r="1.25" />
                      </svg>
                    </summary>
                    <div className="history-action-list">
                      <p>대화 기록만 바뀌며 실행된 외부 작업은 되돌리지 않아요.</p>
                      {onUndo ? <button type="button" className="quiet-button" disabled={busy || historyPending || lastUser?.rowId === undefined}
                        onClick={() => void onUndo()}>마지막 턴 되돌리기</button> : null}
                      {onRegenerate ? <button type="button" className="quiet-button" disabled={busy || historyPending || !canRegenerate}
                        onClick={() => { if (lastUser?.rowId !== undefined) void onRegenerate(lastUser.rowId); }}>마지막 답변 다시 생성</button> : null}
                    </div>
                  </details>
                ) : null}
              </header>
              {message.role === "assistant" && message.reasoning ? <details className="message-reasoning"><summary>추론 보기</summary><MarkdownMessage text={message.reasoning} /></details> : null}
              {message.role === "assistant" ? <MarkdownMessage text={message.text} fileCards={files} /> : <p>{message.text}</p>}
              {files.map((file) => (
                <MessageFile key={`${targetKey}:${connectionEpoch}:${file.path}`} file={file} target={connection} busy={busy} />
              ))}
              {message.images?.length ? <div className="message-images">{message.images.map((attachment, index) => (
                <MessageImage key={`${targetKey}:${connectionEpoch}:${attachment.path}:${index}`} image={attachment} target={connection} />
              ))}</div> : null}
            </article>
            {message.delivery ? <div className="message-delivery" role="status" data-delivery={message.delivery}>
              <span>{({ sending: "보내는 중…", queued: "대기 중", accepted: "전달됨", failed: "전달 실패", uncertain: "전달 여부 확인 필요" })[message.delivery]}</span>
              {message.delivery === "failed" && lastSubmitted?.runId === message.runId ? (
                <button type="button" className="quiet-button" disabled={restoreDisabled} onClick={onRestoreDraft}>입력 복원</button>
              ) : null}
            </div> : null}
            {runItems?.length ? <RunSummary items={runItems} live={message.runId === activeRunId} /> : null}
          </Fragment>
        );
      })}
    </section>
  );
}
