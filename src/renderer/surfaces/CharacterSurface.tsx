import { useEffect, useRef, useState } from "react";
import type { ActivityWindowState, AgentClientApi } from "../../shared/ipc";
import type { ConnectionSummary, FileAttachment, HermesSkill, ImageAttachment, StoredSettings, SupportedImageType } from "../../shared/protocol";
import { MessageImage } from "../components/MessageImage";
import { MessageFile } from "../components/MessageFile";
import { sessionFileLinks } from "../../shared/session-file-links";
import { MAX_FILE_BYTES, MAX_IMAGE_BYTES, isSupportedImageType } from "../../shared/protocol";
import type { ChatMessage } from "../types";
import { characterStateLabel, profileDisplayName, serverProfileSuffix, toErrorMessage } from "../lib/format";
import { Avatar } from "../components/Avatar";
import { ContextUsageMeter } from "../components/ContextUsageMeter";
import { AccountUsagePanel } from "../components/AccountUsagePanel";
import { ModelSelector } from "../components/ModelSelector";
import { MarkdownMessage } from "../components/MarkdownMessage";
import { SessionPill } from "../components/SessionPill";
import { SettingsModal } from "../components/SettingsModal";
import { CapabilityGate } from "../components/CapabilityGate";
import { useCapabilities } from "../state/useCapabilities";
import {
  cycleAutocompleteIndex,
  filterSkills,
  getSlashTokenAtCaret,
  replaceSlashToken,
  shouldSubmitComposerKey,
} from "../lib/composer";

export function CharacterSurface({
  messages,
  activities,
  connection,
  connectionEpoch = 0,
  activeRunId,
  characterState,
  settings,
  error,
  historyHasMore,
  historyLoading,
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
  historyHasMore?: boolean;
  historyLoading?: boolean;
  onSend: (text: string, image?: ImageAttachment, file?: FileAttachment) => Promise<{ runId: string } | void>;
  onStop: () => void;
  onSteer: (text: string) => Promise<void>;
}) {
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [input, setInput] = useState("");
  const [localError, setLocalError] = useState<string>();
  const [sessionCreating, setSessionCreating] = useState(false);
  const [image, setImage] = useState<ImageAttachment>();
  const [imageError, setImageError] = useState<string>();
  const [file, setFile] = useState<FileAttachment>();
  const [fileError, setFileError] = useState<string>();
  const [sending, setSending] = useState(false);
  const [lastSubmitted, setLastSubmitted] = useState<{ runId: string; text: string; image?: ImageAttachment; file?: FileAttachment }>();
  const sendingRef = useRef(false);
  const imageReadVersion = useRef(0);
  const fileReadVersion = useRef(0);
  const composerTarget = useRef("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [skillsOpen, setSkillsOpen] = useState(false);
  const [skills, setSkills] = useState<HermesSkill[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsError, setSkillsError] = useState<string>();
  const [skillsLoaded, setSkillsLoaded] = useState(false);
  const [autocompleteOpen, setAutocompleteOpen] = useState(false);
  const [highlightedSkillIndex, setHighlightedSkillIndex] = useState(0);
  const [caretPosition, setCaretPosition] = useState(0);
  const [activityWindowState, setActivityWindowState] = useState<ActivityWindowState>("closed");
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const activeSkillOptionRef = useRef<HTMLButtonElement>(null);
  const pendingCaretRef = useRef<number | undefined>(undefined);
  const isComposingRef = useRef(false);
  const skillsRequestVersionRef = useRef(0);
  const skillsInteractionKeyRef = useRef<string | undefined>(undefined);
  const skillsSelectionValidationKeyRef = useRef<string | undefined>(undefined);
  const skillsSelectionPendingRef = useRef(false);
  const skillsLoadedTargetRef = useRef<{
    baseUrl?: string;
    profileId?: string;
    connectionEpoch: number;
  } | undefined>(undefined);
  const conversationRef = useRef<HTMLElement>(null);
  const restoreFromBottomRef = useRef<number | undefined>(undefined);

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

  useEffect(() => {
    const panel = conversationRef.current;
    if (!panel) {
      return;
    }
    if (restoreFromBottomRef.current !== undefined) {
      panel.scrollTop = panel.scrollHeight - restoreFromBottomRef.current;
      restoreFromBottomRef.current = undefined;
      return;
    }
    panel.scrollTop = panel.scrollHeight;
  }, [messages]);

  const connected = connection.state === "connected";
  const conversationUnavailable = connected && connection.capabilities?.features?.run_submission === false;
  const activityWindowVisible = activityWindowState === "visible";
  const { isEnabled, support } = useCapabilities(connection);
  const connecting = connection.state === "connecting" || connection.state === "reconnecting";
  const companionName = profileDisplayName(connection.profileId, connection.model);
  const skillsEnabled = connected && isEnabled("skills_api");
  const skillsForCurrentTarget = !skillsLoading && skillsLoadedTargetRef.current?.baseUrl === connection.baseUrl &&
    skillsLoadedTargetRef.current?.profileId === connection.profileId &&
    skillsLoadedTargetRef.current?.connectionEpoch === connectionEpoch
    ? skills
    : [];
  const activeSlashToken = getSlashTokenAtCaret(input, caretPosition);
  const skillsInteractionKey = JSON.stringify([
    connection.routing,
    connection.baseUrl,
    connection.profileId,
    connectionEpoch,
  ]);
  const filteredSkills = activeSlashToken ? filterSkills(skillsForCurrentTarget, activeSlashToken.query) : [];
  const autocompleteVisible = autocompleteOpen && skillsEnabled && Boolean(activeSlashToken);
  const activeSkillIndex = filteredSkills[highlightedSkillIndex] ? highlightedSkillIndex : 0;
  const activeSkillOptionId = autocompleteVisible && filteredSkills.length > 0
    ? `skill-autocomplete-option-${activeSkillIndex}`
    : undefined;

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
  composerTarget.current = targetKey;
  useEffect(() => {
    ++imageReadVersion.current;
    ++fileReadVersion.current;
    setImage(undefined);
    setImageError(undefined);
    setFile(undefined);
    setFileError(undefined);
    setLastSubmitted(undefined);
  }, [targetKey]);

  useEffect(() => {
    if (lastSubmitted && messages.some((message) => message.runId === lastSubmitted.runId && message.delivery === "accepted")) {
      setLastSubmitted(undefined);
    }
  }, [messages, lastSubmitted]);

  async function submitMessage(event: React.FormEvent) {
    event.preventDefault();
    if (isComposingRef.current) return;
    if (conversationUnavailable) return;
    if (sendingRef.current || (!input.trim() && !image && !file)) return;
    if (activeRunId && (image || file)) { setLocalError("첨부는 현재 실행이 끝난 뒤 새 메시지로 보내줘."); return; }
    if (skillsSelectionPendingRef.current) {
      skillsSelectionValidationKeyRef.current = undefined;
    }
    const value = input;
    const target = composerTarget.current;
    sendingRef.current = true;
    setSending(true);
    setAutocompleteOpen(false);
    setLocalError(undefined);
    try {
      if (activeRunId) {
        if (!isEnabled("run_steer")) return;
        await onSteer(value);
      } else {
        const receipt = await onSend(value, image, file);
        if (receipt && target === composerTarget.current) setLastSubmitted({ runId: receipt.runId, text: value, image, file });
      }
      if (target === composerTarget.current) {
        setInput("");
        if (!activeRunId) { setImage(undefined); setFile(undefined); }
      }
    } catch (reason) {
      if (target === composerTarget.current) setLocalError(toErrorMessage(reason));
    } finally { sendingRef.current = false; setSending(false); }
  }

  function selectImage(file: File | undefined) {
    if (sendingRef.current || activeRunId) return;
    const readVersion = ++imageReadVersion.current;
    setImageError(undefined);
    if (!file) return;
    if (!isSupportedImageType(file.type) || file.size > MAX_IMAGE_BYTES) {
      setImage(undefined);
      setImageError("PNG, JPEG, WebP, GIF 이미지만 10MB까지 첨부할 수 있어.");
      return;
    }
    const mimeType: SupportedImageType = file.type;
    const reader = new FileReader();
    reader.onerror = () => {
      if (readVersion !== imageReadVersion.current) return;
      setImage(undefined);
      setImageError("이미지 미리보기를 읽지 못했어.");
    };
    reader.onload = () => {
      if (readVersion !== imageReadVersion.current) return;
      if (typeof reader.result !== "string" || !reader.result.startsWith(`data:${mimeType};base64,`)) {
        setImage(undefined);
        setImageError("이미지 미리보기를 만들지 못했어.");
        return;
      }
      const attachment = { name: file.name, mimeType, dataUrl: reader.result, size: file.size };
      if (mimeType === "image/gif" || mimeType === "image/webp") {
        const decoded = new Image();
        decoded.onerror = () => { if (readVersion === imageReadVersion.current) { setImage(undefined); setImageError("이미지를 읽지 못했어."); } };
        decoded.onload = () => {
          if (readVersion !== imageReadVersion.current) return;
          const scale = Math.min(1, 320 / Math.max(decoded.naturalWidth, decoded.naturalHeight));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(decoded.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(decoded.naturalHeight * scale));
          canvas.getContext("2d")?.drawImage(decoded, 0, 0, canvas.width, canvas.height);
          setImage({ ...attachment, previewDataUrl: canvas.toDataURL("image/jpeg", 0.75) });
        };
        decoded.src = attachment.dataUrl;
      } else setImage(attachment);
    };
    reader.readAsDataURL(file);
  }

  function selectAttachment(file: File | undefined) {
    if (!file) return;
    if (isSupportedImageType(file.type)) { selectImage(file); return; }
    selectFile(file);
  }

  function selectFile(file: File) {
    if (sendingRef.current || activeRunId) return;
    const readVersion = ++fileReadVersion.current;
    const target = composerTarget.current;
    setFileError(undefined);
    if (!file.size || file.size > MAX_FILE_BYTES) {
      setFile(undefined);
      setFileError("비어 있지 않은 파일만 64MB까지 첨부할 수 있어.");
      return;
    }
    const attachment: FileAttachment = {
      name: file.name,
      mimeType: file.type || "application/octet-stream",
      size: file.size,
    };
    // 로컬 연결이 확인된 경우에만 경로를 사용한다. 원격·초기 상태는 선택한 파일의 bytes를 읽는다.
    const path = connection.mode === "local-attach" ? window.agentClient.getFilePath(file) : undefined;
    if (path) { setFile({ ...attachment, path }); return; }
    const reader = new FileReader();
    reader.onerror = () => {
      if (readVersion !== fileReadVersion.current || target !== composerTarget.current) return;
      setFile(undefined);
      setFileError("파일을 읽지 못했어.");
    };
    reader.onload = () => {
      if (readVersion !== fileReadVersion.current || target !== composerTarget.current) return;
      if (typeof reader.result !== "string" || !reader.result.includes(";base64,")) {
        setFile(undefined);
        setFileError("파일을 읽지 못했어.");
        return;
      }
      setFile({ ...attachment, dataUrl: reader.result });
    };
    reader.readAsDataURL(file);
  }

  const banner = error ?? localError;

  async function loadSkills(selectionValidationKey?: string): Promise<HermesSkill[] | undefined> {
    if (skillsLoading || (skillsLoaded && connection.routing !== "follow-active")) return;
    skillsInteractionKeyRef.current = skillsInteractionKey;
    const requestVersion = skillsRequestVersionRef.current;
    const requestTarget = {
      baseUrl: connection.baseUrl,
      profileId: connection.profileId,
      connectionEpoch,
    };
    skillsLoadedTargetRef.current = undefined;
    setSkillsLoading(true);
    setSkillsError(undefined);
    try {
      const nextSkills = await window.agentClient.getSkills();
      if (skillsRequestVersionRef.current !== requestVersion) {
        return selectionValidationKey !== undefined
          && skillsSelectionPendingRef.current
          && skillsSelectionValidationKeyRef.current === selectionValidationKey
          ? nextSkills
          : undefined;
      }
      skillsLoadedTargetRef.current = requestTarget;
      setSkills(nextSkills);
      setSkillsLoaded(true);
      return nextSkills;
    } catch (reason) {
      if (skillsRequestVersionRef.current === requestVersion) {
        setSkillsError(toErrorMessage(reason));
      }
    } finally {
      if (skillsRequestVersionRef.current === requestVersion) {
        setSkillsLoading(false);
      }
    }
  }

  useEffect(() => {
    skillsRequestVersionRef.current += 1;
    setSkills([]);
    setSkillsLoading(false);
    setSkillsError(undefined);
    setSkillsLoaded(false);
  }, [connection.baseUrl, connection.profileId, connectionEpoch]);

  useEffect(() => {
    if (!autocompleteOpen && !skillsOpen && !skillsSelectionPendingRef.current) {
      skillsInteractionKeyRef.current = undefined;
      skillsSelectionValidationKeyRef.current = undefined;
    }
  }, [autocompleteOpen, skillsOpen]);

  useEffect(() => {
    if (!skillsEnabled || !activeSlashToken) {
      setAutocompleteOpen(false);
      return;
    }
    setSkillsOpen(false);
    setAutocompleteOpen(true);
  }, [activeSlashToken?.end, activeSlashToken?.query, activeSlashToken?.start, caretPosition, input, skillsEnabled]);

  useEffect(() => {
    if (!skillsEnabled || (!activeSlashToken && !skillsOpen) || skillsLoading || (connection.routing !== "follow-active" && skillsLoaded)) {
      return;
    }
    if (skillsInteractionKeyRef.current === skillsInteractionKey) return;
    void loadSkills();
  }, [activeSlashToken?.end, activeSlashToken?.query, activeSlashToken?.start, connection.baseUrl, connection.profileId, connection.routing, connectionEpoch, skillsEnabled, skillsLoaded, skillsLoading, skillsOpen]);

  useEffect(() => {
    setHighlightedSkillIndex(0);
  }, [activeSlashToken?.end, activeSlashToken?.query, activeSlashToken?.start, filteredSkills.length]);

  useEffect(() => {
    const position = pendingCaretRef.current;
    if (position === undefined || !composerRef.current) {
      return;
    }
    pendingCaretRef.current = undefined;
    composerRef.current.focus();
    composerRef.current.setSelectionRange(position, position);
  }, [caretPosition, input]);

  useEffect(() => {
    if (!autocompleteVisible || filteredSkills.length === 0) {
      return;
    }
    activeSkillOptionRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [activeSkillIndex, autocompleteVisible, filteredSkills.length]);

  async function selectSkill(skill: HermesSkill, explicit = false) {
    if (isComposingRef.current || (!explicit && !activeSlashToken) || skillsSelectionPendingRef.current) {
      return;
    }
    const selectionInput = composerRef.current?.value ?? input;
    const selectionCaret = composerRef.current?.selectionStart ?? caretPosition;
    let selectedSkill: HermesSkill | undefined = skill;
    if (connection.routing === "follow-active" && (explicit || skillsSelectionValidationKeyRef.current !== skillsInteractionKey)) {
      const selectionValidationKey = skillsInteractionKey;
      skillsSelectionValidationKeyRef.current = selectionValidationKey;
      skillsSelectionPendingRef.current = true;
      try {
        const currentSkills = await loadSkills(selectionValidationKey);
        if (skillsSelectionValidationKeyRef.current !== selectionValidationKey) {
          return;
        }
        selectedSkill = currentSkills?.find((candidate) => candidate.name === skill.name);
      } finally {
        skillsSelectionPendingRef.current = false;
      }
      if (!selectedSkill) {
        return;
      }
    }
    const currentInput = composerRef.current?.value ?? input;
    const currentCaret = composerRef.current?.selectionStart ?? caretPosition;
    if (explicit && (currentInput !== selectionInput || currentCaret !== selectionCaret)) {
      return;
    }
    const currentToken = getSlashTokenAtCaret(currentInput, currentCaret);
    if (!explicit && !currentToken) {
      return;
    }
    const replacement = explicit
      ? { value: `/${selectedSkill.name} `, caret: selectedSkill.name.length + 2 }
      : replaceSlashToken(currentInput, currentToken!, selectedSkill.name);
    pendingCaretRef.current = replacement.caret;
    setInput(replacement.value);
    setCaretPosition(replacement.caret);
    setAutocompleteOpen(false);
    setSkillsOpen(false);
  }

  async function toggleSkills() {
    if (skillsOpen) {
      setSkillsOpen(false);
      return;
    }
    setSkillsOpen(true);
    setAutocompleteOpen(false);
    void loadSkills();
  }

  return (
    <main className="character-surface">
      <header className="surface-header drag-region">
        <div className="surface-brand">
          <p className="eyebrow" aria-hidden="true">AGENT SURFACE</p>
          <h1 className="surface-title">{companionName}</h1>
        </div>
        <SessionPill connection={connection} busy={Boolean(activeRunId)} />
        <div className="header-actions no-drag">
          <button
            className="icon-button"
            onClick={() => {
              setSessionCreating(true); setLocalError(undefined);
              void window.agentClient.createSession().catch((reason) => setLocalError(toErrorMessage(reason)))
                .finally(() => setSessionCreating(false));
            }}
            aria-label="새 세션"
            disabled={connection.state !== "connected" || sessionCreating}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
          <button
            className="icon-button"
            onClick={() => setSettingsOpen(true)}
            aria-label="설정"
            title="설정"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path
                fill="currentColor"
                d="M9.405 1.05c-.413-1.4-2.397-1.4-2.81 0l-.1.34a1.464 1.464 0 0 1-2.105.872l-.31-.17c-1.283-.698-2.686.705-1.987 1.987l.169.311c.446.82.023 1.841-.872 2.105l-.34.1c-1.4.413-1.4 2.397 0 2.81l.34.1a1.464 1.464 0 0 1 .872 2.105l-.17.31c-.698 1.283.705 2.686 1.987 1.987l.311-.169a1.464 1.464 0 0 1 2.105.872l.1.34c.413 1.4 2.397 1.4 2.81 0l.1-.34a1.464 1.464 0 0 1 2.105-.872l.31.17c1.283.698 2.686-.705 1.987-1.987l-.169-.311a1.464 1.464 0 0 1 .872-2.105l.34-.1c1.4-.413 1.4-2.397 0-2.81l-.34-.1a1.464 1.464 0 0 1-.872-2.105l.17-.31c.698-1.283-.705-2.686-1.987-1.987l-.311.169a1.464 1.464 0 0 1-2.105-.872zM8 10.93a2.929 2.929 0 1 1 0-5.858 2.929 2.929 0 0 1 0 5.858"
              />
            </svg>
          </button>
          <button
            className="icon-button close-button"
            onClick={() => void window.agentClient.closeCurrentWindow()}
            aria-label="창 닫기"
          >
            <svg width="13" height="13" viewBox="0 0 14 14" fill="none" aria-hidden="true">
              <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </header>

      <section className="hero" aria-label="캐릭터">
        <Avatar state={characterState} pack={settings?.avatarPack} />
        <div className="hero-meta">
          <span className={`state-pill state-${characterState}`} role="status">
            <i className="state-dot" aria-hidden="true" />
            {characterStateLabel(characterState)}
          </span>
          <p className="connection-meta">{connectionMeta}</p>
          {connected ? <ContextUsageMeter usage={connection.usage} /> : null}
          {connected ? <AccountUsagePanel connection={connection} /> : null}
        </div>
      </section>

      <section
        className="conversation-panel"
        ref={conversationRef}
        role="log"
        aria-live="polite"
        aria-label="대화"
        onScroll={(event) => {
          const panel = event.currentTarget;
          if (panel.scrollTop > 24 || !historyHasMore || historyLoading) {
            return;
          }
          restoreFromBottomRef.current = panel.scrollHeight;
          void window.agentClient.loadOlderMessages();
        }}
      >
        {historyLoading ? <p className="history-status">이전 대화를 불러오는 중</p> : null}
        {!historyLoading && historyHasMore === false && messages.length > 0 ? (
          <p className="history-status">이전 대화 끝</p>
        ) : null}
        {messages.length === 0 ? (
          <div className="empty-state">
            <span className="empty-spark" aria-hidden="true">✦</span>
            <p className="empty-title">아직 대화가 없어요</p>
            <p className="empty-hint">
              아래 입력창에 메시지를 보내면
              <br />
              {connection.message ?? (connected ? `아래 입력창에 메시지를 보내면 ${companionName}에게 전달돼요.` : `먼저 Hermes에 연결하고 ${companionName}에게 말을 걸어보세요.`)}
            </p>
            {!connected && !connecting ? (
              <button className="quiet-button empty-cta" onClick={() => setSettingsOpen(true)}>
                연결 설정 열기
              </button>
            ) : null}
          </div>
        ) : (
          messages.map((message) => (
            <article className={`message message-${message.role}`} key={message.id}>
              <span className="message-role">
                {message.role === "user" ? "나" : message.role === "assistant" ? companionName : "상태"}
              </span>
              {message.role === "assistant" ? <MarkdownMessage text={message.text} /> : <p>{message.text}</p>}
              {message.role === "assistant" ? sessionFileLinks(message.text).map((file) => (
                <MessageFile key={`${targetKey}:${connectionEpoch}:${file.path}`} file={file} target={connection} busy={Boolean(activeRunId)} />
              )) : null}
              {message.images?.map((attachment) => (
                <MessageImage key={`${targetKey}:${connectionEpoch}:${attachment.path}`} image={attachment} target={connection} />
              ))}
              {message.delivery ? <div className="message-delivery" role="status">
                <span>{({ sending: "전송 중…", accepted: "서버 접수됨", failed: "전송 실패", uncertain: "접수 여부 불명 · 다시 연결해서 서버 기록을 확인해줘." })[message.delivery]}</span>
                {message.delivery === "failed" && lastSubmitted?.runId === message.runId ? (
                  <button type="button" className="quiet-button" disabled={sending || Boolean(input || image || file)} onClick={() => {
                    if (!lastSubmitted) return;
                    setInput(lastSubmitted.text); setImage(lastSubmitted.image); setFile(lastSubmitted.file); setLastSubmitted(undefined); composerRef.current?.focus();
                  }}>입력 복원</button>
                ) : null}
              </div> : null}
            </article>
          ))
        )}
      </section>

      <CapabilityGate enabled={connected && isEnabled("skills_api")}>
        <section className="skills-panel-wrap" aria-label="스킬">
          <button className="skills-toggle" type="button" onClick={() => void toggleSkills()} aria-expanded={skillsOpen}>
            <span>스킬</span>
            <span aria-hidden="true">{skillsOpen ? "⌃" : "⌄"}</span>
          </button>
          {skillsOpen ? (
            <div className="skills-panel">
              {skillsLoading ? <p className="muted">사용 가능한 스킬을 불러오는 중…</p> : null}
              {skillsError !== undefined ? <p className="error-text" role="alert">{skillsError}</p> : null}
              {!skillsLoading && skillsError === undefined && skillsForCurrentTarget.length === 0 ? (
                <p className="muted">사용 가능한 스킬이 없어.</p>
              ) : null}
              {skillsForCurrentTarget.map((skill) => (
                <article className="skill-card" key={skill.name}>
                  <div>
                    <strong>/{skill.name}</strong>
                    {skill.category ? <span className="skill-category">{skill.category}</span> : null}
                    <p>{skill.description || "설명이 없는 스킬이야."}</p>
                  </div>
                  <button
                    className="quiet-button skill-use"
                    type="button"
                    onClick={() => void selectSkill(skill, true)}
                  >
                    사용
                  </button>
                </article>
              ))}
            </div>
          ) : null}
        </section>
      </CapabilityGate>

      {banner ? (
        <div className="error-banner" role="alert">
          {banner}
        </div>
      ) : null}

      <ModelSelector connection={connection} busy={Boolean(activeRunId)} />
      <footer className="composer-footer">
        <button
          className="activity-button"
          onClick={() => void window.agentClient.toggleActivityWindow()}
          aria-label={`활동 창 ${activityWindowVisible ? "숨기기" : "열기"} (${activities}건)`}
          aria-pressed={activityWindowVisible}
        >
          활동 {activities > 0 ? <span>{activities}</span> : null}
        </button>
        <button
          className="activity-button"
          onClick={() => void window.agentClient.showManagementWindow()}
          aria-label="관리 창 열기"
        >
          관리
        </button>
        <form className="composer" onSubmit={submitMessage}>
          <input
            ref={fileInputRef}
            className="image-file-input"
            type="file"
            onChange={(event) => {
              selectAttachment(event.target.files?.[0]);
              event.currentTarget.value = "";
            }}
            aria-label="파일 첨부"
          />
          <button
            className="attach-button"
            type="button"
            onClick={() => fileInputRef.current?.click()}
            disabled={Boolean(activeRunId) || sending}
            aria-label="파일 첨부"
          >
            +
          </button>
          <div className="composer-input-wrap">
            <textarea
              ref={composerRef}
              value={input}
              onChange={(event) => {
                setInput(event.currentTarget.value);
                setCaretPosition(event.currentTarget.selectionStart);
              }}
              onSelect={(event) => setCaretPosition(event.currentTarget.selectionStart)}
              onClick={(event) => setCaretPosition(event.currentTarget.selectionStart)}
              onCompositionStart={() => {
                isComposingRef.current = true;
              }}
              onCompositionEnd={() => {
                isComposingRef.current = false;
              }}
              placeholder={activeRunId ? "추가 지시를 입력해줘" : "메시지를 입력해줘"}
              disabled={sending || (Boolean(activeRunId) && !isEnabled("run_steer"))}
              rows={1}
              aria-label="메시지 입력"
              aria-autocomplete="list"
              aria-haspopup="listbox"
              aria-controls={autocompleteVisible ? "skill-autocomplete-list" : undefined}
              aria-activedescendant={activeSkillOptionId}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || isComposingRef.current) {
                  return;
                }
                if (skillsSelectionPendingRef.current && (event.key === "Tab" || event.key === "Escape" || (event.key === "Enter" && !event.shiftKey && !event.ctrlKey))) {
                  event.preventDefault();
                  return;
                }
                if (autocompleteVisible && filteredSkills.length > 0) {
                  if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                    event.preventDefault();
                    setHighlightedSkillIndex((index) =>
                      cycleAutocompleteIndex(index, event.key === "ArrowDown" ? 1 : -1, filteredSkills.length),
                    );
                    return;
                  }
                  if ((event.key === "Enter" && !event.shiftKey && !event.ctrlKey) || event.key === "Tab") {
                    event.preventDefault();
                    void selectSkill(filteredSkills[activeSkillIndex] ?? filteredSkills[0]);
                    return;
                  }
                }
                if (autocompleteVisible && event.key === "Escape") {
                  event.preventDefault();
                  setAutocompleteOpen(false);
                  return;
                }
                if (!shouldSubmitComposerKey(event)) {
                  return;
                }
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }}
            />
            {autocompleteVisible ? (
              <div className="skill-autocomplete" id="skill-autocomplete-list" role="listbox" aria-label="스킬 자동완성">
                {skillsLoading ? <p className="muted">사용 가능한 스킬을 불러오는 중…</p> : null}
                {!skillsLoading && skillsError !== undefined ? <p className="error-text" role="alert">{skillsError}</p> : null}
                {!skillsLoading && skillsError === undefined && filteredSkills.length === 0 ? (
                  <p className="muted">일치하는 스킬이 없어.</p>
                ) : null}
                {filteredSkills.map((skill, index) => (
                  <button
                    className="skill-autocomplete-option"
                    data-highlighted={index === activeSkillIndex}
                    id={`skill-autocomplete-option-${index}`}
                    key={skill.name}
                    ref={index === activeSkillIndex ? activeSkillOptionRef : undefined}
                    type="button"
                    role="option"
                    aria-selected={index === activeSkillIndex}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => void selectSkill(skill)}
                  >
                    <strong>/{skill.name}</strong>
                    <span>{skill.description || "설명이 없는 스킬이야."}</span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          {activeRunId ? (
            <>
              <CapabilityGate support={support("run_steer")} mode="disable">
                <button className="steer-button" type="submit" title="Ctrl+Enter로 추가 지시">전달</button>
              </CapabilityGate>
              <button className="stop-button" type="button" onClick={onStop}>중단</button>
            </>
          ) : (
            <button className="send-button" type="submit" disabled={sending || (!input.trim() && !image && !file) || conversationUnavailable}
              aria-label={sending ? "전송 중" : "보내기"}>
              <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                <path d="M8 13V3.5M4.2 7.3L8 3.5l3.8 3.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </button>
          )}
        </form>
      </footer>
      {image || imageError || file || fileError ? (
        <section className="attachment-preview" aria-label="첨부 미리보기">
          {image ? (
            <>
              <img src={image.dataUrl} alt={image.name} />
              <span>{image.name}</span>
              <button type="button" className="quiet-button" disabled={sending} onClick={() => { ++imageReadVersion.current; setImage(undefined); }}>제거</button>
            </>
          ) : null}
          {imageError ? <p className="error-text" role="alert">{imageError}</p> : null}
          {file ? (
            <>
              <span aria-hidden="true">📎</span>
              <span>{file.name}</span>
              <span className="muted">{file.size.toLocaleString("ko-KR")} bytes</span>
              <button type="button" className="quiet-button" disabled={sending} onClick={() => { ++fileReadVersion.current; setFile(undefined); }}>제거</button>
            </>
          ) : null}
          {fileError ? <p className="error-text" role="alert">{fileError}</p> : null}
        </section>
      ) : null}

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
