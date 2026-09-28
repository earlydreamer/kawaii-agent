import { Fragment, useEffect, useRef } from "react";
import type { ConnectionSummary, FileAttachment, ImageAttachment } from "../../shared/protocol";
import { sessionFileLinks } from "../../shared/session-file-links";
import type { ChatMessage } from "../types";
import { MarkdownMessage } from "./MarkdownMessage";
import { MessageFile } from "./MessageFile";
import { MessageImage } from "./MessageImage";

export function ConversationLog({
  messages,
  companionName,
  connection,
  connectionEpoch,
  targetKey,
  busy,
  lastSubmitted,
  restoreDisabled,
  onRestoreDraft,
}: {
  messages: ChatMessage[];
  companionName: string;
  connection: ConnectionSummary;
  connectionEpoch: number;
  targetKey: string;
  busy: boolean;
  lastSubmitted?: { runId: string; text: string; image?: ImageAttachment; file?: FileAttachment };
  restoreDisabled: boolean;
  onRestoreDraft: () => void;
}) {
  const conversationRef = useRef<HTMLElement>(null);

  useEffect(() => {
    const panel = conversationRef.current;
    if (!panel) {
      return;
    }
    panel.scrollTop = panel.scrollHeight;
  }, [messages]);

  return (
    <section
      className="conversation-panel"
      ref={conversationRef}
      role="log"
      aria-live="polite"
      aria-label="대화"
    >
      <p className="history-status">이전 대화 끝</p>
      {messages.map((message) => (
        <Fragment key={message.id}>
          <article className={`message message-${message.role}`}>
            <span className="message-role">
              {message.role === "user" ? "나" : message.role === "assistant" ? companionName : "상태"}
            </span>
            {message.role === "assistant" ? <MarkdownMessage text={message.text} /> : <p>{message.text}</p>}
            {message.role === "assistant" ? sessionFileLinks(message.text).map((file) => (
              <MessageFile key={`${targetKey}:${connectionEpoch}:${file.path}`} file={file} target={connection} busy={busy} />
            )) : null}
            {message.images?.map((attachment) => (
              <MessageImage key={`${targetKey}:${connectionEpoch}:${attachment.path}`} image={attachment} target={connection} />
            ))}
          </article>
          {message.delivery ? <div className="message-delivery" role="status" data-delivery={message.delivery}>
            <span>{({ sending: "보내는 중…", accepted: "전달됨", failed: "전달 실패", uncertain: "전달 여부 확인 필요" })[message.delivery]}</span>
            {message.delivery === "failed" && lastSubmitted?.runId === message.runId ? (
              <button type="button" className="quiet-button" disabled={restoreDisabled} onClick={onRestoreDraft}>입력 복원</button>
            ) : null}
          </div> : null}
        </Fragment>
      ))}
    </section>
  );
}
