import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import type { SteerResult } from "../../shared/ipc";
import type { ConnectionSummary, FileAttachment, HermesSkill, ImageAttachment, SupportedImageType } from "../../shared/protocol";
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_TOTAL_BYTES, MAX_FILE_BYTES, MAX_IMAGE_BYTES, isSupportedImageType } from "../../shared/protocol";
import { formatAttachmentSize, profileDisplayName, toErrorMessage } from "../lib/format";
import { CapabilityGate } from "./CapabilityGate";
import { ModelChip } from "./ModelChip";
import { useCapabilities } from "../state/useCapabilities";
import { usePopoverDismiss } from "../lib/usePopoverDismiss";
import { parseSessionCommand } from "../../shared/session-commands";
import {
  cycleAutocompleteIndex,
  filterSkills,
  getSlashTokenAtCaret,
  replaceSlashToken,
  shouldSubmitComposerKey,
} from "../lib/composer";

const ATTACHMENT_LIMIT_MESSAGE = "첨부는 한 번에 10개, 합계 74MB까지 보낼 수 있어요.";

// path-only 로컬 첨부는 파일을 읽지 않으므로 합계 계산에서 뺀다.
function pathOnly(item: { value?: ImageAttachment | FileAttachment }) {
  return Boolean((item.value as FileAttachment | undefined)?.path) && !item.value?.dataUrl;
}

export type ComposerCommandBody =
  | { kind: "restore"; text: string; image?: ImageAttachment | ImageAttachment[]; file?: FileAttachment | FileAttachment[] }
  | { kind: "attach" }
  /** 펫 창에 놓인 파일 등 — 입력 중인 텍스트를 덮지 않고 첨부 슬롯만 채운다. */
  | { kind: "attach-attachments"; image?: ImageAttachment | ImageAttachment[]; file?: FileAttachment | FileAttachment[] };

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
  onTypingActivity,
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
  onTypingActivity?: (signal: { active: boolean; seq: number; caretRatio: number }) => void;
  onSubmitted?: (receipt: { runId: string; text: string; image?: ImageAttachment | ImageAttachment[]; file?: FileAttachment | FileAttachment[] }) => void;
  onLocalError: (message?: string) => void;
  onSend: (text: string, image?: ImageAttachment | ImageAttachment[], file?: FileAttachment | FileAttachment[]) => Promise<{ runId: string } | void>;
  onSteer: (text: string) => Promise<SteerResult>;
  onStop: () => void;
}) {
  const [input, setInput] = useState("");
  const [storedAttachments, setAttachments] = useState<Array<{
    id: number; kind: "image" | "file"; name: string; size: number;
    value?: ImageAttachment | FileAttachment; error?: string;
  }>>([]);
  const attachmentSequence = useRef(0);
  const attachmentEpoch = useRef(0);
  // 재연결 중에는 sessionId가 잠시 사라진다. 같은 저장 대화가 확인될 때만 첨부를 다시 노출한다.
  const attachmentTarget = connection.state === "connected" && connection.sessionId
    ? JSON.stringify([connection.mode, connection.localTargetId ?? connection.baseUrl,
      connection.profileId, connection.serverProfile, connection.sessionId])
    : undefined;
  const previousAttachmentTarget = useRef(attachmentTarget);
  const attachments = attachmentTarget !== undefined && attachmentTarget === previousAttachmentTarget.current
    ? storedAttachments : [];
  const attachmentDraftPending = !attachmentTarget && storedAttachments.length > 0;
  const [attachmentPreviewId, setAttachmentPreviewId] = useState<number>();
  const attachmentPreview = attachments.find((item) => item.id === attachmentPreviewId);
  const attachmentDialog = useRef<HTMLDialogElement>(null);
  const readingAttachments = attachments.some((item) => !item.value && !item.error);
  const invalidAttachments = attachments.some((item) => item.error);
  const hasAttachments = attachments.length > 0;
  const [sending, setSending] = useState(false);
  const [dropActive, setDropActive] = useState(false);
  // 거절된 실행 중 지시를 대상별로 보관한다. 공식 Desktop처럼 턴이 끝나면 첫 항목을 새 메시지로 보내고, 중단하면 멈춘다(park).
  const [nextTurn, setNextTurn] = useState<Record<string, Array<{ id: number; text: string }>>>({});
  const [parkedTargets, setParkedTargets] = useState<Record<string, boolean>>({});
  // 응답을 기다리는 실행 중 지시 수. 그 사이 중단하면 늦게 온 거절도 멈춘 대기열에 들어가야 한다.
  const [pendingSteers, setPendingSteers] = useState<Record<string, number>>({});
  const nextTurnSequence = useRef(0);
  const [commandOutput, setCommandOutput] = useState<string>();
  const [skills, setSkills] = useState<HermesSkill[]>([]);
  const [skillsLoading, setSkillsLoading] = useState(false);
  const [skillsError, setSkillsError] = useState<string>();
  const [skillsLoaded, setSkillsLoaded] = useState(false);
  const [autocompleteOpen, setAutocompleteOpen] = useState(false);
  const [highlightedSkillIndex, setHighlightedSkillIndex] = useState(0);
  const [caretPosition, setCaretPosition] = useState(0);
  const [skillQuery, setSkillQuery] = useState("");
  const sendingRef = useRef(false);
  const submissionEpoch = useRef(0);
  const composerTarget = useRef("");
  const fileInputRef = useRef<HTMLInputElement>(null);
  const composerRef = useRef<HTMLTextAreaElement>(null);
  const activeSkillOptionRef = useRef<HTMLButtonElement>(null);
  const pendingCaretRef = useRef<number | undefined>(undefined);
  const isComposingRef = useRef(false);
  const typingTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const typingSeqRef = useRef(0);
  const onTypingActivityRef = useRef(onTypingActivity);
  onTypingActivityRef.current = onTypingActivity;

  const stopTypingSignal = () => {
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = undefined;
    }
    if (typingSeqRef.current > 0) {
      onTypingActivityRef.current?.({ active: false, seq: ++typingSeqRef.current, caretRatio: 0.5 });
    }
  };

  useEffect(() => () => {
    if (typingTimerRef.current) {
      clearTimeout(typingTimerRef.current);
      typingTimerRef.current = undefined;
      onTypingActivityRef.current?.({ active: false, seq: ++typingSeqRef.current, caretRatio: 0.5 });
    }
  }, []);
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
  const plusContainerRef = useRef<HTMLDivElement>(null);
  const plusPopoverRef = useRef<HTMLDivElement>(null);
  const plusItemRefs = useRef<Array<HTMLButtonElement | null>>([]);
  usePopoverDismiss({
    open: plusOpen,
    onClose: () => onPlusOpenChange(false),
    containerRef: plusContainerRef,
    popoverRef: plusPopoverRef,
    id: "plus-menu",
  });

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

  composerTarget.current = JSON.stringify([targetKey, connection.generation, attachmentTarget]);
  // 재연결(connectionEpoch)로 대기열을 잃지 않도록 세션 기준으로만 묶는다.
  const queueKey = JSON.stringify([connection.mode, connection.baseUrl, connection.profileId, connection.sessionId]);
  const queuedHere = nextTurn[queueKey] ?? [];
  const parkedHere = Boolean(parkedTargets[queueKey]);
  const steeringHere = (pendingSteers[queueKey] ?? 0) > 0;

  function removeNextTurn(queueKey: string, id: number) {
    setNextTurn((all) => {
      const rest = (all[queueKey] ?? []).filter((entry) => entry.id !== id);
      const next = { ...all };
      if (rest.length) next[queueKey] = rest; else delete next[queueKey];
      return next;
    });
  }

  function setParked(queueKey: string, parked: boolean) {
    setParkedTargets((all) => ({ ...all, [queueKey]: parked }));
  }

  async function drainNextTurn(queueKey: string, entry: { id: number; text: string }) {
    const target = composerTarget.current;
    const submission = ++submissionEpoch.current;
    const current = () => target === composerTarget.current && submission === submissionEpoch.current;
    sendingRef.current = true;
    setSending(true);
    onLocalError(undefined);
    try {
      const receipt = await onSend(entry.text);
      removeNextTurn(queueKey, entry.id);
      if (receipt && current()) onSubmitted?.({ runId: receipt.runId, text: entry.text });
    } catch (reason) {
      // 다시 보내지 않고 멈춘다. 접수가 불확실할 수 있으니 사용자가 기록을 보고 이어 보내거나 지운다.
      setParked(queueKey, true);
      if (current()) onLocalError(`다음 턴 메시지를 보내지 못해 대기열을 멈췄어요. ${toErrorMessage(reason)}`);
    } finally { if (current()) { sendingRef.current = false; setSending(false); } }
  }


  useLayoutEffect(() => {
    ++attachmentEpoch.current;
    const switched = attachmentTarget !== undefined && attachmentTarget !== previousAttachmentTarget.current;
    if (attachmentTarget !== undefined) previousAttachmentTarget.current = attachmentTarget;
    // 전송 중이었거나 읽기를 끝내지 못한 첨부는 이전 세대의 응답과 함께 폐기한다.
    const keepReady = !switched && !sendingRef.current;
    setAttachments((items) => {
      if (keepReady) return items.every((item) => item.value) ? items : items.filter((item) => item.value);
      return items.length ? [] : items;
    });
    return () => { ++attachmentEpoch.current; };
  }, [targetKey, connection.generation, attachmentTarget]);

  useEffect(() => {
    ++submissionEpoch.current; sendingRef.current = false; setSending(false); setCommandOutput(undefined);
  }, [targetKey, connection.generation, attachmentTarget]);

  // 비운 대기열의 멈춤은 다음 지시에 이어지지 않는다.
  useEffect(() => {
    if (parkedHere && !queuedHere.length && !steeringHere) setParked(queueKey, false);
  }, [parkedHere, queuedHere.length, steeringHere, queueKey]);

  // 대상 전환 초기화(위 effect) 뒤에 실행돼야 새 대상의 전송이 바로 무효화되지 않는다.
  useEffect(() => {
    const head = queuedHere[0];
    if (!head || activeRunId || parkedHere || sending || sendingRef.current || conversationUnavailable || connection.state !== "connected") return;
    void drainNextTurn(queueKey, head);
  }, [queuedHere, activeRunId, parkedHere, sending, conversationUnavailable, connection.state, queueKey]);

  // Chromium must not navigate/open a local file when it lands outside the input.
  useEffect(() => {
    const preventFileNavigation = (event: DragEvent) => {
      if (event.dataTransfer?.types.includes("Files")) event.preventDefault();
    };
    window.addEventListener("dragover", preventFileNavigation);
    window.addEventListener("drop", preventFileNavigation);
    return () => {
      window.removeEventListener("dragover", preventFileNavigation);
      window.removeEventListener("drop", preventFileNavigation);
    };
  }, []);

  useEffect(() => {
    if (!dropActive) return;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setDropActive(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [dropActive]);

  useEffect(() => {
    onDraftState?.({ hasDraft: Boolean(input || storedAttachments.length), sending });
  }, [input, storedAttachments.length, sending, onDraftState]);

  useEffect(() => {
    const dialog = attachmentDialog.current;
    if (!dialog) return;
    if (attachmentPreview && !dialog.open) dialog.showModal();
    if (!attachmentPreview && dialog.open) dialog.close();
  }, [attachmentPreview]);

  function readyItems(image?: ImageAttachment | ImageAttachment[], file?: FileAttachment | FileAttachment[]) {
    return [
      ...(image ? Array.isArray(image) ? image : [image] : []).map((value) => ({
        id: ++attachmentSequence.current, kind: "image" as const, name: value.name, size: value.size, value,
      })),
      ...(file ? Array.isArray(file) ? file : [file] : []).map((value) => ({
        id: ++attachmentSequence.current, kind: "file" as const, name: value.name, size: value.size, value,
      })),
    ];
  }

  useEffect(() => {
    if (!command) return;
    if (!attachmentTarget) return;
    if (command.kind === "attach") { fileInputRef.current?.click(); return; }
    if (command.kind === "attach-attachments") {
      if (sendingRef.current) onLocalError("전송 중이라 첨부를 추가하지 못했어요. 전송이 끝나면 다시 놓아주세요.");
      else {
        const incoming = readyItems(command.image, command.file);
        // 입력창 선택과 같은 개수·합계 상한을 적용한다. 넘는 항목은 오류 칩으로 남겨 제출을 막는다.
        setAttachments((items) => {
          let count = items.filter((item) => !item.error).length;
          let total = items.reduce((sum, item) => sum + (item.error || pathOnly(item) ? 0 : item.size), 0);
          const next = incoming.map((item) => {
            if (count >= MAX_ATTACHMENTS || (!pathOnly(item) && total + item.size > MAX_ATTACHMENT_TOTAL_BYTES)) {
              return { ...item, value: undefined, error: ATTACHMENT_LIMIT_MESSAGE };
            }
            count += 1;
            if (!pathOnly(item)) total += item.size;
            return item;
          });
          return [...items, ...next];
        });
      }
      return;
    }
    ++attachmentEpoch.current;
    pendingCaretRef.current = command.text.length;
    setInput(command.text);
    setCaretPosition(command.text.length);
    setAttachments(readyItems(command.image, command.file));
  }, [command]);

  async function submitMessage(event: React.FormEvent) {
    event.preventDefault();
    if (isComposingRef.current || conversationUnavailable || attachmentDraftPending || readingAttachments || invalidAttachments) return;
    if (sendingRef.current || (!input.trim() && !hasAttachments)) return;
    if (activeRunId && hasAttachments) { onLocalError("지금 실행이 끝나면 새 메시지로 첨부해 보내주세요."); return; }
    if (skillsSelectionPendingRef.current) skillsSelectionValidationKeyRef.current = undefined;
    const images = attachments.filter((item) => item.kind === "image").map((item) => item.value as ImageAttachment);
    const files = attachments.filter((item) => item.kind === "file").map((item) => item.value as FileAttachment);
    const image = images.length > 1 ? images : images[0];
    const file = files.length > 1 ? files : files[0];
    const value = input;
    const target = composerTarget.current;
    const submission = ++submissionEpoch.current;
    const current = () => target === composerTarget.current && submission === submissionEpoch.current;
    sendingRef.current = true;
    setSending(true);
    setAutocompleteOpen(false);
    stopTypingSignal();
    onLocalError(undefined);
    try {
      const builtin = parseSessionCommand(value);
      const slash = value.trim().startsWith("/");
      if (slash && activeRunId) throw new Error("명령과 스킬은 현재 실행이 끝난 뒤 보내주세요. 입력은 그대로 남겨 뒀어요.");
      if (builtin) {
        if (hasAttachments) throw new Error("명령에는 작성 중인 첨부를 함께 보내지 않아요. 첨부를 빼거나 먼저 전송해주세요. 입력은 그대로 남겨 뒀어요.");
        const result = await window.agentClient.executeSessionCommand(value, connection);
        if (!current()) return;
        setCommandOutput(result.output);
        setInput(result.prefill ?? "");
        if (result.prefill !== undefined) { pendingCaretRef.current = result.prefill.length; setCaretPosition(result.prefill.length); }
        if (result.receipt) onSubmitted?.({ ...result.receipt });
        return;
      }
      if (slash) {
        const match = /^\/([^\s/]+)(?:\s+[\s\S]*)?$/.exec(value.trim());
        if (!match || !skillsEnabled) throw new Error("지원하는 세션 명령이나 현재 서버의 스킬을 선택해주세요. 입력은 그대로 남겨 뒀어요.");
        const availableSkills = await window.agentClient.getSkills();
        if (!current()) return;
        if (!availableSkills.some(skill => skill.name === match[1])) throw new Error("현재 서버 목록에 없는 명령·스킬이에요. 입력은 그대로 남겨 뒀어요.");
      }
      if (activeRunId) {
        if (!isEnabled("run_steer")) return;
        const steerKey = queueKey;
        const countSteer = (delta: number) => setPendingSteers((all) => ({ ...all, [steerKey]: Math.max(0, (all[steerKey] ?? 0) + delta) }));
        countSteer(1);
        try {
          if (await onSteer(value) === "rejected") {
            // serve에 실행 중인 턴이 없어 전달되지 않았다. 입력을 버리지 않고 다음 턴으로 넘긴다.
            const id = ++nextTurnSequence.current;
            setNextTurn((all) => ({ ...all, [steerKey]: [...(all[steerKey] ?? []), { id, text: value }] }));
          }
        } finally { countSteer(-1); }
      } else {
        const receipt = await onSend(value, image, file);
        if (receipt && current()) onSubmitted?.({ runId: receipt.runId, text: value, image, file });
      }
      if (current()) {
        setInput("");
        if (!activeRunId) { ++attachmentEpoch.current; setAttachments([]); }
      }
    } catch (reason) {
      if (current()) onLocalError(toErrorMessage(reason));
    } finally { if (current()) { sendingRef.current = false; setSending(false); } }
  }

  function selectAttachments(picked: readonly File[]) {
    if (sendingRef.current || activeRunId || conversationUnavailable || !attachmentTarget) return;
    const epoch = attachmentEpoch.current;
    const target = composerTarget.current;
    // 오류 칩은 제출 대상이 아니므로 개수·합계에서 뺀다. path-only 로컬 첨부는 파일을 읽지 않으므로 합계에서도 뺀다.
    // 같은 호출 안의 누적은 지역 변수로 센다.
    let count = attachments.filter((item) => !item.error).length;
    let total = attachments.reduce((sum, item) => sum + (item.error || pathOnly(item) ? 0 : item.size), 0);
    for (const file of picked) {
      const id = ++attachmentSequence.current;
      const kind = isSupportedImageType(file.type) ? "image" : "file";
      const base = { name: file.name || (kind === "image" ? "clipboard.png" : "첨부 파일"), mimeType: file.type || "application/octet-stream", size: file.size };
      const sizeError = kind === "image" && (!file.size || file.size > MAX_IMAGE_BYTES)
        ? "PNG, JPEG, WebP, GIF 이미지만 10MB까지 첨부할 수 있어요."
        : !file.size || file.size > MAX_FILE_BYTES ? "비어 있지 않은 파일만 64MB까지 첨부할 수 있어요." : undefined;
      // 로컬 경로 첨부는 합계에 넣지 않고 개수 상한만 적용한다.
      const path = kind === "file" && connection.mode === "local-attach" ? window.agentClient.getFilePath(file) : undefined;
      const error = sizeError ?? (count >= MAX_ATTACHMENTS || (!path && total + file.size > MAX_ATTACHMENT_TOTAL_BYTES)
        ? ATTACHMENT_LIMIT_MESSAGE : undefined);
      setAttachments((items) => [...items, { id, kind, name: base.name, size: base.size, error }]);
      if (error) continue;
      count += 1;
      if (!path) total += file.size;
      const update = (value?: ImageAttachment | FileAttachment, error?: string) => {
        if (epoch !== attachmentEpoch.current || target !== composerTarget.current) return;
        setAttachments((items) => items.map((item) => item.id === id ? { ...item, value, error } : item));
      };
      if (path) { update({ ...base, path }); continue; }
      const reader = new FileReader();
      reader.onerror = () => update(undefined, "첨부 파일을 읽지 못했어요.");
      reader.onload = () => {
        const dataUrl = reader.result;
        if (typeof dataUrl !== "string" || !dataUrl.includes(";base64,")) { update(undefined, "첨부 파일을 읽지 못했어요."); return; }
        if (kind === "file") { update({ ...base, dataUrl }); return; }
        const image: ImageAttachment = { ...base, mimeType: file.type as SupportedImageType, dataUrl };
        if (image.mimeType === "image/gif" || image.mimeType === "image/webp") {
          const decoded = new Image();
          decoded.onerror = () => update(undefined, "이미지를 읽지 못했어요.");
          decoded.onload = () => {
            const scale = Math.min(1, 320 / Math.max(decoded.naturalWidth, decoded.naturalHeight));
            const canvas = document.createElement("canvas");
            canvas.width = Math.max(1, Math.round(decoded.naturalWidth * scale));
            canvas.height = Math.max(1, Math.round(decoded.naturalHeight * scale));
            canvas.getContext("2d")?.drawImage(decoded, 0, 0, canvas.width, canvas.height);
            update({ ...image, previewDataUrl: canvas.toDataURL("image/jpeg", 0.75) });
          };
          decoded.src = dataUrl;
        } else update(image);
      };
      reader.readAsDataURL(file);
    }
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

  const attachDisabled = Boolean(activeRunId) || sending || !attachmentTarget;

  return (
    <form className={`composer-card${dropActive ? " drop-active" : ""}`} onSubmit={submitMessage} aria-label="메시지 작성"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDropActive(true);
        }
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropActive(false);
      }}
      onDrop={(event) => {
        setDropActive(false);
        if (!event.dataTransfer.types.includes("Files") && !event.dataTransfer.files.length) return;
        event.preventDefault();
        event.stopPropagation();
        const dropped = Array.from(event.dataTransfer.files);
        // files와 같은 인덱스로 맞추려고 file 항목만 남긴다. 개수가 다르면 폴더 거르기 없이 모두 넘긴다.
        const entries = Array.from(event.dataTransfer.items ?? []).filter((item) => item.kind === "file");
        const aligned = entries.length === dropped.length;
        const picked = dropped.filter((_, index) => !(aligned && entries[index]?.webkitGetAsEntry?.()?.isDirectory));
        if (picked.length < dropped.length) onLocalError("파일만 첨부할 수 있어요. 폴더 안의 파일을 선택해주세요.");
        selectAttachments(picked);
      }}
    >
      {attachmentDraftPending ? <p className="history-status" role="status">같은 대화를 다시 열면 작성 중인 첨부를 복원할게요.</p> : null}
      {hasAttachments ? <div className="attach-chips" role="region" aria-label="첨부 미리보기" tabIndex={0}>
        {attachments.map((item) => <span className={`attach-chip${item.error ? " attach-chip-error" : ""}`} key={item.id}>
          <button type="button" className="attach-chip-open" title={item.name} aria-label={`${item.name} 첨부 상세`}
            onClick={() => setAttachmentPreviewId(item.id)}>
            {item.kind === "image" && item.value ? <span className="attach-chip-thumb">
              <img src={(item.value as ImageAttachment).previewDataUrl ?? (item.value as ImageAttachment).dataUrl} alt={item.name} />
            </span> : item.kind === "file" ? <span className="attach-chip-thumb" aria-hidden="true">
              <svg width="14" height="14" viewBox="0 0 16 16" fill="none">
                <path d="M4 2h5l3 3v9H4V2z" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
                <path d="M9 2v3h3" stroke="currentColor" strokeWidth="1.3" strokeLinejoin="round" />
              </svg>
            </span> : null}
            <span className="attach-chip-name"><b>{item.name}</b><small role={item.error ? "alert" : undefined}>{item.error || (!item.value ? "읽는 중…" : formatAttachmentSize(item.size))}</small></span>
          </button>
          <button type="button" className="icon-button attach-chip-remove" disabled={sending}
            aria-label={`첨부 제거 ${item.name}`} onClick={() => setAttachments((items) => items.filter((next) => next.id !== item.id))}>
            <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          </button>
        </span>)}
      </div> : null}
      <dialog className="file-preview attachment-preview" ref={attachmentDialog} aria-label="첨부 상세"
        onClose={() => setAttachmentPreviewId(undefined)}>
        <header>
          <strong>{attachmentPreview?.name}</strong>
          <button type="button" className="quiet-button" onClick={() => attachmentDialog.current?.close()}>닫기</button>
        </header>
        {attachmentPreview ? <p className="file-preview-size">{attachmentPreview.error || formatAttachmentSize(attachmentPreview.size)}</p> : null}
        {attachmentPreview?.kind === "image" && attachmentPreview.value?.dataUrl
          ? <img src={attachmentPreview.value.dataUrl} alt={`${attachmentPreview.name} 미리보기`} /> : null}
      </dialog>
      {queuedHere.length ? <div className="next-turn-queue" aria-label="다음 턴 대기열">
        <p className="popover-note" role="status">{parkedHere
          ? "실행을 멈춰서 다음 턴 메시지를 보류했어요."
          : "실행 중에 전달되지 못한 지시예요. 이번 턴이 끝나면 새 메시지로 보낼게요."}</p>
        {queuedHere.map((entry) => <div className="next-turn-entry" key={entry.id}>
          <span className="next-turn-text">{entry.text}</span>
          <button type="button" className="icon-button" disabled={sending} aria-label="대기 메시지 삭제"
            onClick={() => removeNextTurn(queueKey, entry.id)}>
            <svg width="12" height="12" viewBox="0 0 14 14" fill="none" aria-hidden="true"><path d="M2 2l10 10M12 2L2 12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
          </button>
        </div>)}
        {parkedHere ? <button type="button" className="quiet-button" disabled={sending || Boolean(activeRunId)}
          onClick={() => setParked(queueKey, false)}>이어 보내기</button> : null}
      </div> : null}
      {commandOutput ? <p className="popover-note" role="status" aria-label="세션 명령 결과">{commandOutput}</p> : null}
      <div className="composer-input-wrap">
        <textarea
          ref={composerRef}
          onPaste={(event) => {
            // 텍스트가 함께 든 클립보드는 기본 붙여넣기를 유지한다.
            if ((event.clipboardData.getData?.("text/plain") ?? "").trim()) return;
            const images = Array.from(event.clipboardData.files).filter((file) => isSupportedImageType(file.type));
            if (!images.length) return;
            if (sendingRef.current || activeRunId || conversationUnavailable) return;
            event.preventDefault();
            selectAttachments(images);
          }}
          value={input}
          onChange={(event) => {
            const nextValue = event.currentTarget.value;
            const nextCaret = event.currentTarget.selectionStart;
            setInput(nextValue);
            setCaretPosition(nextCaret);
            if (nextValue.length > 0 && onTypingActivityRef.current) {
              const ratio = Math.max(0, Math.min(1, nextCaret / Math.max(24, nextValue.length, 40)));
              onTypingActivityRef.current({ active: true, seq: ++typingSeqRef.current, caretRatio: ratio });
              if (typingTimerRef.current) clearTimeout(typingTimerRef.current);
              typingTimerRef.current = setTimeout(() => {
                typingTimerRef.current = undefined;
                onTypingActivityRef.current?.({ active: false, seq: ++typingSeqRef.current, caretRatio: ratio });
              }, 1400);
            } else if (nextValue.length === 0) {
              stopTypingSignal();
            }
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
            ? "연결하면 메시지를 보낼 수 있어요"
            : activeRunId
              ? "추가 지시를 입력하면 실행 중에 반영해요"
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
              <p className="muted">일치하는 스킬이 없어요.</p>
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
                <span>{skill.description || "설명이 없는 스킬이에요."}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
      <div className="composer-bar">
        <div ref={plusContainerRef} className="menu-wrap" onKeyDown={onPlusKeyDown}>
          <input
            ref={fileInputRef}
            className="image-file-input"
            type="file"
            multiple
            onChange={(event) => {
              selectAttachments(Array.from(event.target.files ?? []));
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
            <div ref={plusPopoverRef} className="popover plus-menu">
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
                    <p className="popover-note">{skillQuery ? "일치하는 스킬이 없어요." : "사용 가능한 스킬이 없어요."}</p>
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
                          <span className="menu-item-label"><span>/{skill.name}</span><small>{skill.description || "설명이 없는 스킬이에요."}</small></span>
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
            <button className="stop-button" type="button" onClick={() => { if (queuedHere.length || steeringHere) setParked(queueKey, true); onStop(); }} aria-label="실행 중단" title="실행 중단">
              <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
                <rect x="3" y="3" width="8" height="8" rx="1.5" fill="currentColor" />
              </svg>
            </button>
          </>
        ) : (
          <button className="send-button" type="submit" disabled={sending || attachmentDraftPending || readingAttachments || invalidAttachments || (!input.trim() && !hasAttachments) || conversationUnavailable}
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
