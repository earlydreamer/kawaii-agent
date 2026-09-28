import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import type { ConnectionSummary, FileAttachment, HermesSkill, ImageAttachment, SupportedImageType } from "../../shared/protocol";
import { MAX_FILE_BYTES, MAX_IMAGE_BYTES, isSupportedImageType } from "../../shared/protocol";
import { formatAttachmentSize, profileDisplayName, toErrorMessage } from "../lib/format";
import { CapabilityGate } from "./CapabilityGate";
import { ModelChip } from "./ModelChip";
import { useCapabilities } from "../state/useCapabilities";
import {
  cycleAutocompleteIndex,
  filterSkills,
  getSlashTokenAtCaret,
  replaceSlashToken,
  shouldSubmitComposerKey,
} from "../lib/composer";

export type ComposerCommandBody =
  | { kind: "restore"; text: string; image?: ImageAttachment; file?: FileAttachment }
  | { kind: "attach" }
  /** 펫 창에 놓인 파일 등 — 입력 중인 텍스트를 덮지 않고 첨부 슬롯만 채운다. */
  | { kind: "attach-attachments"; image?: ImageAttachment; file?: FileAttachment };

export type ComposerCommand = { n: number } & ComposerCommandBody;

export function ComposerCard({
  connection,
  connectionEpoch,
  activeRunId,
  conversationUnavailable,
  targetKey,
  command,
  plusOpen,
  onPlusOpenChange,
  onDraftState,
  onSubmitted,
  onLocalError,
  onSend,
  onSteer,
  onStop,
}: {
  connection: ConnectionSummary;
  connectionEpoch: number;
  activeRunId?: string;
  conversationUnavailable: boolean;
  targetKey: string;
  command?: ComposerCommand;
  plusOpen: boolean;
  onPlusOpenChange: (open: boolean) => void;
  onDraftState?: (state: { hasDraft: boolean; sending: boolean }) => void;
  onSubmitted?: (receipt: { runId: string; text: string; image?: ImageAttachment; file?: FileAttachment }) => void;
  onLocalError: (message?: string) => void;
  onSend: (text: string, image?: ImageAttachment, file?: FileAttachment) => Promise<{ runId: string } | void>;
  onSteer: (text: string) => Promise<void>;
  onStop: () => void;
}) {
  const [input, setInput] = useState("");
  const [image, setImage] = useState<ImageAttachment>();
  const [imageError, setImageError] = useState<string>();
  const [file, setFile] = useState<FileAttachment>();
  const [fileError, setFileError] = useState<string>();
  const [sending, setSending] = useState(false);
  const [skills, setSkills] = useState<HermesSkill[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsError, setSkillsError] = useState<string>();
  const [skillsLoaded, setSkillsLoaded] = useState(false);
  const [autocompleteOpen, setAutocompleteOpen] = useState(false);
  const [highlightedSkillIndex, setHighlightedSkillIndex] = useState(0);
  const [caretPosition, setCaretPosition] = useState(0);
  const [skillQuery, setSkillQuery] = useState("");
  const sendingRef = useRef(false);
  const imageReadVersion = useRef(0);
  const fileReadVersion = useRef(0);
  const composerTarget = useRef("");
  const fileInputRef = useRef<HTMLInputElement>(null);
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
  const plusTriggerRef = useRef<HTMLButtonElement>(null);
  const plusItemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const connected = connection.state === "connected";
  const { isEnabled, support } = useCapabilities(connection);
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
  const menuSkills = filterSkills(skillsForCurrentTarget, skillQuery);

  composerTarget.current = targetKey;

  useEffect(() => {
    ++imageReadVersion.current;
    ++fileReadVersion.current;
    setImage(undefined);
    setImageError(undefined);
    setFile(undefined);
    setFileError(undefined);
  }, [targetKey]);

  useEffect(() => {
    onDraftState?.({ hasDraft: Boolean(input || image || file), sending });
  }, [input, image, file, sending, onDraftState]);

  useEffect(() => {
    if (!command) return;
    if (command.kind === "attach") {
      fileInputRef.current?.click();
      return;
    }
    if (command.kind === "attach-attachments") {
      if (command.image) { setImage(command.image); setImageError(undefined); }
      if (command.file) { setFile(command.file); setFileError(undefined); }
      return;
    }
    pendingCaretRef.current = command.text.length;
    setInput(command.text);
    setCaretPosition(command.text.length);
    setImage(command.image);
    setImageError(undefined);
    setFile(command.file);
    setFileError(undefined);
  }, [command]);

  async function submitMessage(event: React.FormEvent) {
    event.preventDefault();
    if (isComposingRef.current) return;
    if (conversationUnavailable) return;
    if (sendingRef.current || (!input.trim() && !image && !file)) return;
    if (activeRunId && (image || file)) { onLocalError("첨부는 실행이 끝나면 새 메시지로 보내줘."); return; }
    if (skillsSelectionPendingRef.current) {
      skillsSelectionValidationKeyRef.current = undefined;
    }
    const value = input;
    const target = composerTarget.current;
    sendingRef.current = true;
    setSending(true);
    setAutocompleteOpen(false);
    onLocalError(undefined);
    try {
      if (activeRunId) {
        if (!isEnabled("run_steer")) return;
        await onSteer(value);
      } else {
        const receipt = await onSend(value, image, file);
        if (receipt && target === composerTarget.current) onSubmitted?.({ runId: receipt.runId, text: value, image, file });
      }
      if (target === composerTarget.current) {
        setInput("");
        if (!activeRunId) { setImage(undefined); setFile(undefined); }
      }
    } catch (reason) {
      if (target === composerTarget.current) onLocalError(toErrorMessage(reason));
    } finally { sendingRef.current = false; setSending(false); }
  }

  function selectImage(picked: File | undefined) {
    if (sendingRef.current || activeRunId) return;
    const readVersion = ++imageReadVersion.current;
    setImageError(undefined);
    if (!picked) return;
    if (!isSupportedImageType(picked.type) || picked.size > MAX_IMAGE_BYTES) {
      setImage(undefined);
      setImageError("PNG, JPEG, WebP, GIF 이미지만 10MB까지 첨부할 수 있어.");
      return;
    }
    const mimeType: SupportedImageType = picked.type;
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
      const attachment = { name: picked.name, mimeType, dataUrl: reader.result, size: picked.size };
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
    reader.readAsDataURL(picked);
  }

  function selectAttachment(picked: File | undefined) {
    if (!picked) return;
    if (isSupportedImageType(picked.type)) { selectImage(picked); return; }
    selectFile(picked);
  }

  function selectFile(picked: File) {
    if (sendingRef.current || activeRunId) return;
    const readVersion = ++fileReadVersion.current;
    const target = composerTarget.current;
    setFileError(undefined);
    if (!picked.size || picked.size > MAX_FILE_BYTES) {
      setFile(undefined);
      setFileError("비어 있지 않은 파일만 64MB까지 첨부할 수 있어.");
      return;
    }
    const attachment: FileAttachment = {
      name: picked.name,
      mimeType: picked.type || "application/octet-stream",
      size: picked.size,
    };
    // 로컬 연결이 확인된 경우에만 경로를 사용한다. 원격·초기 상태는 선택한 파일의 bytes를 읽는다.
    const path = connection.mode === "local-attach" ? window.agentClient.getFilePath(picked) : undefined;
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
    reader.readAsDataURL(picked);
  }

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
    if (!autocompleteOpen && !plusOpen && !skillsSelectionPendingRef.current) {
      skillsInteractionKeyRef.current = undefined;
      skillsSelectionValidationKeyRef.current = undefined;
    }
  }, [autocompleteOpen, plusOpen]);

  useEffect(() => {
    if (!skillsEnabled || !activeSlashToken) {
      setAutocompleteOpen(false);
      return;
    }
    onPlusOpenChange(false);
    setAutocompleteOpen(true);
  }, [activeSlashToken?.end, activeSlashToken?.query, activeSlashToken?.start, caretPosition, input, skillsEnabled]);

  useEffect(() => {
    if (!skillsEnabled || (!activeSlashToken && !plusOpen) || skillsLoading || (connection.routing !== "follow-active" && skillsLoaded)) {
      return;
    }
    if (skillsInteractionKeyRef.current === skillsInteractionKey) return;
    void loadSkills();
  }, [activeSlashToken?.end, activeSlashToken?.query, activeSlashToken?.start, connection.baseUrl, connection.profileId, connection.routing, connectionEpoch, skillsEnabled, skillsLoaded, skillsLoading, plusOpen]);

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

  useEffect(() => {
    if (!plusOpen) {
      setSkillQuery("");
      return;
    }
    setAutocompleteOpen(false);
    plusItemRefs.current[0]?.focus();
  }, [plusOpen]);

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
    onPlusOpenChange(false);
  }

  function openPlusMenu() {
    setAutocompleteOpen(false);
    onPlusOpenChange(true);
    void loadSkills();
  }

  function onPlusKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (!plusOpen) {
      if (event.key === "ArrowDown" && event.target === plusTriggerRef.current) {
        event.preventDefault();
        openPlusMenu();
      }
      return;
    }
    if (event.key === "Escape") {
      event.preventDefault();
      onPlusOpenChange(false);
      plusTriggerRef.current?.focus();
      return;
    }
    const items = plusItemRefs.current.filter((item): item is HTMLButtonElement => Boolean(item));
    const index = items.indexOf(event.target as HTMLButtonElement);
    if (index < 0) {
      if (event.key === "ArrowDown" && items.length > 0 && (event.target as HTMLElement).tagName === "INPUT") {
        event.preventDefault();
        (items.length > 1 ? items[1] : items[0])?.focus();
      }
      return;
    }
    let next = index;
    if (event.key === "ArrowDown") next = (index + 1) % items.length;
    else if (event.key === "ArrowUp") next = (index - 1 + items.length) % items.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = items.length - 1;
    else return;
    event.preventDefault();
    items[next]?.focus();
  }

  const attachDisabled = Boolean(activeRunId) || sending;

  return (
    <form className="composer-card" onSubmit={submitMessage} aria-label="메시지 작성">
      {image || imageError || file || fileError ? (
        <div className="attach-chips" aria-label="첨부 미리보기">
          {image ? (
            <span className="attach-chip">
              <span className="attach-chip-thumb"><img src={image.dataUrl} alt={image.name} /></span>
              <span className="attach-chip-name"><b>{image.name}</b><small>{formatAttachmentSize(image.size)}</small></span>
              <button type="button" className="icon-button attach-chip-remove" disabled={sending}
                aria-label={`첨부 제거 ${image.name}`} onClick={() => { ++imageReadVersion.current; setImage(undefined); }}>
                <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              </button>
            </span>
          ) : null}
          {imageError ? <span className="attach-chip attach-chip-error" role="alert"><small>{imageError}</small></span> : null}
          {file ? (
            <span className="attach-chip">
              <span className="attach-chip-thumb" aria-hidden="true">
                <svg width="16" height="16" viewBox="0 0 16 16" fill="none">
                  <path d="M4 1.5h5L12.5 5v9.5h-8.5v-13z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                  <path d="M9 1.5V5h3.5" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                </svg>
              </span>
              <span className="attach-chip-name"><b>{file.name}</b><small>{formatAttachmentSize(file.size)}</small></span>
              <button type="button" className="icon-button attach-chip-remove" disabled={sending}
                aria-label={`첨부 제거 ${file.name}`} onClick={() => { ++fileReadVersion.current; setFile(undefined); }}>
                <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                  <path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                </svg>
              </button>
            </span>
          ) : null}
          {fileError ? <span className="attach-chip attach-chip-error" role="alert"><small>{fileError}</small></span> : null}
        </div>
      ) : null}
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
          placeholder={connection.state !== "connected"
            ? "연결하면 메시지를 보낼 수 있어"
            : activeRunId
              ? "추가 지시를 내면 실행 중에 반영돼"
              : `${profileDisplayName(connection.profileId, connection.model)}에게 메시지 보내기`}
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
      <div className="composer-bar">
        <div className="menu-wrap" onKeyDown={onPlusKeyDown}>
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
            ref={plusTriggerRef}
            type="button"
            className="icon-button"
            aria-label="첨부·스킬"
            title="첨부·스킬"
            aria-haspopup="menu"
            aria-expanded={plusOpen}
            onClick={() => (plusOpen ? onPlusOpenChange(false) : openPlusMenu())}
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 3v10M3 8h10" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
          {plusOpen ? (
            <div className="popover plus-menu">
              {skillsEnabled ? (
                <>
                  <div className="popover-search">
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                      <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.4" />
                      <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                    </svg>
                    <input
                      type="text"
                      value={skillQuery}
                      onChange={(event) => setSkillQuery(event.currentTarget.value)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter") event.preventDefault();
                      }}
                      placeholder="스킬 검색"
                      aria-label="스킬 검색"
                    />
                  </div>
                  {skillsLoading ? <p className="popover-note" role="status">사용 가능한 스킬을 불러오는 중…</p> : null}
                  {skillsError !== undefined ? <p className="popover-note error-text" role="alert">{skillsError}</p> : null}
                  {!skillsLoading && skillsError === undefined && menuSkills.length === 0 ? (
                    <p className="popover-note">{skillQuery ? "일치하는 스킬이 없어." : "사용 가능한 스킬이 없어."}</p>
                  ) : null}
                </>
              ) : null}
              <div role="menu" aria-label="첨부·스킬">
                <button
                  ref={(node) => { plusItemRefs.current[0] = node; }}
                  type="button"
                  role="menuitem"
                  className="menu-item"
                  disabled={attachDisabled}
                  onClick={() => {
                    onPlusOpenChange(false);
                    fileInputRef.current?.click();
                  }}
                >
                  <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                    <path d="M11.5 7.5l-4.6 4.6a2.8 2.8 0 0 1-4-4L8.6 2.4a2 2 0 0 1 2.8 2.8L6.9 9.7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
                  </svg>
                  <span className="menu-item-label"><span>파일·이미지 첨부</span><small>이미지 10MB, 파일 64MB까지</small></span>
                </button>
                {skillsEnabled && menuSkills.length > 0 ? (
                  <>
                    <div className="menu-sep" role="separator" />
                    <div className="plus-skill-list" role="group" aria-label="스킬">
                      {menuSkills.map((skill, index) => (
                        <button
                          key={skill.name}
                          ref={(node) => { plusItemRefs.current[index + 1] = node; }}
                          type="button"
                          role="menuitem"
                          className="menu-item"
                          onClick={() => void selectSkill(skill, true)}
                        >
                          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
                            <path d="M5 12.5L11 3.5" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" />
                          </svg>
                          <span className="menu-item-label"><span>/{skill.name}</span><small>{skill.description || "설명이 없는 스킬이야."}</small></span>
                        </button>
                      ))}
                    </div>
                  </>
                ) : null}
              </div>
            </div>
          ) : null}
        </div>
        <ModelChip connection={connection} busy={Boolean(activeRunId) || sending} />
        <span className="composer-bar-grow" aria-hidden="true" />
        {activeRunId ? (
          <>
            <CapabilityGate support={support("run_steer")} mode="disable">
              <button className="steer-button" type="submit" title="Ctrl+Enter로 추가 지시">전달</button>
            </CapabilityGate>
            <button className="stop-button" type="button" onClick={onStop} aria-label="실행 중단" title="실행 중단">
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <rect x="3" y="3" width="8" height="8" rx="1.5" fill="currentColor" />
              </svg>
            </button>
          </>
        ) : (
          <button className="send-button" type="submit" disabled={sending || (!input.trim() && !image && !file) || conversationUnavailable}
            aria-label={sending ? "보내는 중" : "보내기"}>
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <path d="M8 13V3.5M4.2 7.3L8 3.5l3.8 3.8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        )}
      </div>
    </form>
  );
}
