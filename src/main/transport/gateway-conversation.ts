import { buildCanonicalCreateParams, buildCanonicalResumeParams, buildCanonicalSubmitParams, classifyCanonicalAdmission, isUnnamedCanonicalTargetPrompt, parseCanonicalRefusal, normalizeCanonicalPrompt, synthesizeSnapshotPrompts } from "../../shared/canonical-protocol";
import { adoptCanonicalFence, canonicalMutate, withProfileEnvelope, type DesktopCanonicalContext } from "./gateway-canonical";
import type { ConversationDisplay, PendingAction } from "../../shared/surface-state";
import { applyDisplayEvent } from "../../shared/display-messages";
import { randomUUID } from "node:crypto";
import type { DeliveryStatus, HarnessEvent } from "../../shared/events";
import type { SteerResult } from "../../shared/ipc";
import { admitSegmentDelta, admitSegmentSeal, segmentStamp, suffixPrefixOverlap, type SegmentCursor } from "../../shared/stream-segments";
import type { ApprovalChoice, HermesMessage, MessageImage } from "../../shared/protocol";
import type { GatewayImage } from "./gateway-image";
import type { GatewayFile } from "./gateway-file";
import { GatewayRpcError, serverRequestEvent, type GatewayEvent } from "./gateway-rpc";
import { approvalContext, approvalNamesNothing, approvalTarget, escapeMultilineWireText, hasMalformedApprovalJobs, normalizeApprovalInclude, parseApprovalJobs, parseApprovalKind } from "../../shared/approval-target";
import { sessionFileLinks } from "../../shared/session-file-links";
import { userMessageDisplayText } from "../../shared/user-message-text";
import { durableRowId, lastReplyTarget, rebindSurvivors, type LastReplyTarget } from "../../shared/session-rewrite";
import { compressionIsBusy, emptySessionProgress, isCompressionTerminalStatus, SUBAGENT_EVENTS, updateNotices, updateSubagents, reconcileSubagents, type SessionProgress } from "../../shared/session-progress";

type Row = Record<string, unknown>;
export type GatewayRequest = <T = unknown>(method: string, params?: Row, timeoutMs?: number) => Promise<T>;
/** v0.22.2 Desktop slash.ts: compute-host ceiling 여유를 포함하며 이 RPC에만 적용한다. */
export const SESSION_COMPRESS_TIMEOUT_MS = 660_000;
export interface ConversationIdentity {
  liveId: string;
  storedId: string;
  info: Row;
  retain: boolean;
}
/** 앱이 이미 관찰한 압축의 같은 연결 스코프 내 재연결 표식. 디스크·서버 권한이 아니다. */
export interface CompressionResume { storedId: string; terminal: boolean; started: boolean; }
export interface PreparedLastReply {
  epoch: number;
  revision: number;
  liveId: string;
  storedId: string;
  signature: string;
  rows: HermesMessage[];
  target: LastReplyTarget;
}

/** One selected Gateway session. History and execution state belong to Hermes. */
export class GatewayConversation {
  identity?: ConversationIdentity;
  runId?: string;
  uncertain = false;
  private opening = false;
  private disposed = false;
  private epoch = 0;
  private revision = 0;
  private turnRevision = 0;
  private buffered: GatewayEvent[] = [];
  private promptCursor?: { generation: number; epoch: string; sequence: number };
  private readonly actions = new Map<string, {
    kind: "approval" | "clarify"; payload: Row; order: number; fromEvent: boolean;
    submission?: "sending" | "uncertain"; answered: Set<string>;
    serverRequestId?: string;
    source?: "canonical-prompt" | "server-request";
    promptId?: string;
    executionGeneration?: number;
  }>();
  private readonly resolvedActions = new Set<string>();
  private readonly cancelledServerRequests = new Set<string>();
  private readonly unnamedTargetNotified = new Set<string>();
  private display?: ConversationDisplay;
  private progress: SessionProgress = emptySessionProgress();
  private rewritingNow = false;
  private replayGapPending = false;
  private resyncing = false;
  private sending = 0;
  private compressRequesting = false;
  private get rewriting(): boolean { return this.rewritingNow; }
  private set rewriting(value: boolean) {
    this.rewritingNow = value;
    if (!value) this.scheduleReplayGapResync();
  }
  private rewriteRunId?: string;
  private rewriteTurnObserved = false;
  private compressionTerminal = false;
  private compressionStarted = false;
  private compressionIssued = false;
  private compressionRead = 0;
  private compressionReading?: { epoch: number; turn: number; storedId: string };
  private compressionOwnsUncertainty = false;
  private infoVersion = 0;
  private compressionRestore?: CompressionResume;
  private subagentRead = 0;
  private preparingRunId?: string;
  private uploading = false;
  private currentImages: MessageImage[] = [];
  private delivery?: { runId: string; status: DeliveryStatus };
  private readonly imagePaths = new Set<string>();
  private readonly filePaths = new Set<string>();
  /** `${storedId}:${userRowId}` → 앱 실행 ID. */
  private readonly runByUserRow = new Map<string, string>();
  // v0.22.7 응답 식별자: 이미 반영한 조각과 이미 시작한 턴의 재전송을 거른다(shared/stream-segments.ts).
  private segmentCursor?: SegmentCursor;
  private streamTurnId?: string;

  constructor(private readonly rpc: GatewayRequest,
    private readonly publish: (event: HarnessEvent) => void,
    private readonly onIdentity: (identity: ConversationIdentity, predecessor?: string) => Promise<void>,
    private readonly profile?: string,
    private readonly pendingImages = new Map<string, string[] | undefined>(),
    private readonly isLiveIdClaimed?: (liveId: string) => boolean,
    private readonly nextActionOrder: () => number = () => this.revision,
    private readonly answerServerRequest?: (id: string, sessionId: string, result: Row) => Promise<void>,
    private readonly beforeSubmit?: (identity: ConversationIdentity) => Promise<void>,
    private readonly canonical?: DesktopCanonicalContext) {}

  private get isCanonical(): boolean { return this.canonical?.wireMode() === "canonical"; }

  private async request<T = unknown>(method: string, params?: Row, timeoutMs?: number): Promise<T> {
    if (this.isCanonical) params = withProfileEnvelope(method, params, this.profile);
    try {
      const result = timeoutMs === undefined ? await this.rpc<T>(method, params) : await this.rpc<T>(method, params, timeoutMs);
      if (this.isCanonical) {
        const data = record(result), id = string(data.session_id) || string(params?.session_id);
        if (id) adoptCanonicalFence(this.canonical!, this.profile, id, data);
      }
      return result;
    } catch (error) {
      if (this.isCanonical && error instanceof GatewayRpcError) {
        const refusal = parseCanonicalRefusal(error.code, error.data), id = string(params?.session_id);
        if (refusal && id) this.canonical!.fences.adopt(this.profile, id, { revision: refusal.revision, executionGeneration: refusal.executionGeneration });
      }
      throw error;
    }
  }

  private async closeSession(liveId: string): Promise<boolean> {
    if (!this.isCanonical) return (await this.request<Row>("session.close", { session_id: liveId })).closed === true;
    const subscriptionId = this.canonical!.fences.get(this.profile, liveId)?.subscriptionId;
    if (!subscriptionId) return true;
    return (await this.request<Row>("session.detach", { session_id: liveId, subscription_id: subscriptionId })).detached === true;
  }

  private executionFence(liveId: string): Row {
    if (!this.isCanonical) return {};
    const generation = this.canonical!.fences.get(this.profile, liveId)?.executionGeneration;
    if (generation === undefined) throw new Error("실행 상태를 확인할 수 없어요. 세션을 다시 연결해주세요.");
    return { execution_generation: generation };
  }

  getDisplay(): ConversationDisplay | undefined { return this.display; }
  getProgress(): SessionProgress { return this.progress; }
  getCompressionResume(): CompressionResume | undefined {
    return this.identity && this.compressionIssued && compressionIsBusy(this.progress)
      ? { storedId: this.identity.storedId, terminal: this.compressionTerminal, started: this.compressionStarted } : this.compressionRestore;
  }
  restoreCompression(value: CompressionResume): void {
    if (this.identity || this.opening || this.disposed) throw new Error("압축 재연결 표식의 대상을 확인해주세요.");
    this.compressionRestore = { ...value };
  }

  async refreshProgress(): Promise<void> {
    if (this.disposed || this.opening || !this.identity) throw new Error("연결된 세션의 상태를 다시 확인해주세요.");
    const epoch = this.epoch, liveId = this.identity.liveId, request = ++this.subagentRead;
    const before = this.progress.subagents;
    const current = () => !this.disposed && epoch === this.epoch && liveId === this.identity?.liveId && request === this.subagentRead;
    try {
      const result = await this.request<Row>("subagent.list", { session_id: liveId });
      if (!current()) return;
      if (!Array.isArray(result.subagents)) throw new Error("하위 작업 목록 응답을 확인하지 못했어요.");
      let subagents = reconcileSubagents(this.progress.subagents, before, result.subagents.map(record));
      for (const row of Array.isArray(result.delegations) ? result.delegations.map(record) : []) {
        const delegation = string(row.delegation_id);
        if (!delegation || typeof row.task_index !== "number") continue;
        const id = `delegation:${delegation}:${row.task_index}`;
        if (subagents.some(child => child.id === id || (child.delegationId === delegation && child.taskIndex === row.task_index))) continue;
        subagents = [...subagents, { id, delegationId: delegation, taskIndex: row.task_index, goal: string(row.goal) || "하위 작업",
          status: string(row.status) || undefined, terminal: true, summary: string(row.error) || undefined }];
      }
      this.progress = { ...this.progress, subagents, subagentError: undefined };
    } catch (error) {
      if (!current()) return;
      this.progress = { ...this.progress, subagentError: error instanceof GatewayRpcError && error.code === -32601
        ? "이 서버는 하위 작업 상태 조회를 지원하지 않아요. 수신한 이벤트만 표시해요." : "하위 작업의 최신 상태를 읽지 못했어요. 다시 조회해주세요." };
    }
    if (current()) this.emit({ type: "conversation.progress" });
  }

  getServerRequestId(requestId: string, kind: "approval" | "clarify"): string | undefined {
    return this.actions.get(actionId(kind, requestId))?.serverRequestId;
  }

  getPendingActions(): Array<Omit<PendingAction, "generation"> & { order: number }> {
    if (this.disposed || !this.identity || !this.runId) return [];
    return [...this.actions.values()].map((action) => ({
      sessionId: this.identity!.storedId, runId: this.runId!,
      actionId: string(action.payload.request_id), kind: action.kind, order: action.order,
      submission: action.submission,
      ...(action.kind === "approval" ? {
        command: string(action.payload.command),
        choices: approvalChoices(action.payload.choices),
        ...withTarget(action.payload),
        ...withApprovalExtras(action.payload),
      }
        : { questions: clarifyQuestions(action.payload), choices: [] }),
    }));
  }

  private emit(event: HarnessEvent): void {
    if (this.identity) {
      const display = this.display?.sessionId === this.identity.storedId ? this.display : { sessionId: this.identity.storedId, messages: [] };
      this.display = { ...display, messages: applyDisplayEvent(display.messages, event),
        error: event.type === "run.failed" || event.type === "run.connection-gap" ? event.message
          : ["session.ready", "run.started", "run.completed", "run.cancelled"].includes(event.type) ? undefined : display.error };
    }
    this.publish(event);
  }

  get busy(): boolean { return this.opening || this.rewriting || compressionIsBusy(this.progress) || Boolean(this.runId); }
  get isOpening(): boolean { return this.opening; }
  get hasPendingAction(): boolean { return this.actions.size > 0; }
  hasImage(path: string): boolean { return !this.disposed && !this.opening && this.imagePaths.has(path); }
  hasFile(path: string): boolean { return !this.disposed && !this.opening && Boolean(this.identity) && this.filePaths.has(path); }

  private compression(phase: NonNullable<SessionProgress["compression"]>["phase"], text: string): void {
    this.progress = { ...this.progress, compression: { phase, text } };
    this.emit({ type: "conversation.progress" });
  }

  async compressSession(focusTopic: string): Promise<void> {
    this.compressRequesting = true;
    try { await this.compressSessionNow(focusTopic); }
    finally { this.compressRequesting = false; this.scheduleReplayGapResync(); }
  }

  private async compressSessionNow(focusTopic: string): Promise<void> {
    if (typeof focusTopic !== "string") throw new Error("압축 주제를 텍스트로 입력해주세요.");
    if (this.busy || this.uncertain || this.disposed || !this.identity) throw new Error("현재 실행과 연결 상태를 먼저 확인해주세요.");
    const epoch = this.epoch, liveId = this.identity.liveId, version = this.infoVersion, turnRevision = this.turnRevision, revision = ++this.revision;
    const current = () => !this.disposed && epoch === this.epoch && this.identity?.liveId === liveId;
    this.compressionTerminal = false; this.compressionStarted = false; this.compressionIssued = false; this.compressionOwnsUncertainty = false;
    this.compression("requesting", "공식 서버에 수동 압축을 요청하는 중이에요…");
    let issued = false, rpcAnswered = false;
    try {
      await this.beforeSubmit?.(this.identity);
      if (!current() || this.runId || revision !== this.revision) throw new Error("압축 전에 세션 상태가 바뀌었어요.");
      issued = true;
      this.compressionIssued = true;
      let result: Row;
      if (this.isCanonical) {
        result = await canonicalMutate(this.canonical!, this.rpc, { profile: this.profile, sessionId: liveId, operation: "compress",
          payload: focusTopic.trim() ? { focus: focusTopic.trim() } : {}, withGeneration: true, timeoutMs: SESSION_COMPRESS_TIMEOUT_MS });
        rpcAnswered = true;
        const resumed = await this.request<Row>("session.resume", buildCanonicalResumeParams({ session_id: liveId, profile: this.profile }), SESSION_COMPRESS_TIMEOUT_MS);
        result = { ...result, messages: resumed.messages, info: resumed.info, status: result.status === "noop" ? "aborted" : "compressed" };
      } else {
        result = await this.request<Row>("session.compress", { session_id: liveId, ...(focusTopic.trim() ? { focus_topic: focusTopic.trim() } : {}) }, SESSION_COMPRESS_TIMEOUT_MS);
        rpcAnswered = true;
      }
      if (!current()) throw new Error("압축 중 연결이 바뀌었어요. 다시 연결해 기록을 확인해주세요.");
      if (result.status === "pending") {
        this.compression("pending", "서버가 백그라운드에서 계속 압축 중이에요. 완료 신호와 최신 기록을 기다리고 있어요.");
        if (this.compressionTerminal) void this.settleDeferredCompression();
        return;
      }
      if (result.compressed === false && result.lock_held === true) {
        this.compression("locked", string(result.message) || "다른 압축 작업이 잠금을 갖고 있어요. 이번 요청은 압축하지 않았어요.");
        return;
      }
      if (result.status !== "compressed" && result.status !== "aborted") throw new Error("공식 압축 결과를 확인하지 못했어요.");
      // 실시간 info는 반환 info보다 최신일 수 있다. stored ID와 running을 과거 값으로 되돌리지 않는다.
      if (this.infoVersion === version && result.info && typeof result.info === "object") await this.applyInfo(record(result.info));
      if (!current()) throw new Error("압축 결과를 읽는 동안 연결이 바뀌었어요.");
      // 압축 뒤 queue에서 새 턴이 시작되면 그 턴의 stream/history가 우선이다.
      if (!this.runId && !this.hasUnsavedReply()) {
        const readRevision = this.revision;
        const history = this.turnRevision === turnRevision && Array.isArray(result.messages)
          ? result : await this.request<Row>("session.history", { session_id: liveId });
        if (!current()) throw new Error("압축 기록을 읽는 동안 연결이 바뀌었어요.");
        if (!this.runId && !this.hasUnsavedReply() && readRevision === this.revision) {
          if (!Array.isArray(history.messages)) throw new Error("압축 뒤 기록을 확인하지 못했어요.");
          this.emitHistory(history.messages);
        } else if (!this.runId && !this.hasUnsavedReply()) throw new Error("압축 뒤 최신 기록의 상태가 바뀌었어요.");
      }
      const summary = record(result.summary);
      const aborted = result.status === "aborted" || summary.aborted === true || summary.refused_would_grow === true;
      const lines = [string(summary.headline), string(summary.token_line), string(summary.note)].filter(Boolean);
      this.compression(aborted ? "aborted" : "completed", lines.join("\n") || (aborted ? "서버가 압축을 중단했어요. 최신 기록을 확인해주세요." : "서버가 수동 압축 요청 처리를 마쳤어요."));
    } catch (error) {
      // 요청 RPC의 명시적 실패와 접수 뒤 readback/persistence 실패는 다르다.
      // 5xxx도 서버가 보고한 실패이며 '원본 무변경'을 단정하지 않는다.
      const rpcFailure = issued && !rpcAnswered && error instanceof GatewayRpcError ? error : undefined;
      if (!issued || rpcFailure) {
        const message = !issued ? `${error instanceof Error ? error.message : "압축 전 상태를 확인하지 못했어요."} 압축을 제출하지 않았어요.`
          : rpcFailure?.code === -32601 ? "이 서버는 수동 압축을 지원하지 않아요."
            : rpcFailure?.code === 4009 ? "서버의 다른 실행이나 압축이 진행 중이어서 이번 압축 요청을 거절했어요."
              : `서버가 압축 실패를 보고했어요 (오류 ${rpcFailure?.code ?? "미확인"}). 자동으로 다시 요청하지 않았어요.`;
        if (current()) {
          this.compression("failed", message);
          // 일부 단계 이후의 서버 실패일 수 있으므로 원본 유지 대신 공식 이력을 조회한다.
          if (rpcFailure && ![-32601, -32602, 4001, 4002, 4009].includes(rpcFailure.code!) && !this.hasUnsavedReply()) {
            void this.refreshHistory().catch(() => { if (current()) this.emit({ type: "diagnostic", message: "서버가 압축 실패를 보고한 뒤 최신 이력은 읽지 못했어요. 다시 연결해 확인해주세요." }); });
          }
        }
        throw new Error(message);
      }
      if (current()) {
        this.uncertain = true; this.compressionOwnsUncertainty = true;
        this.compression("unknown", "압축 결과를 확인하지 못했어요. 자동 재압축하지 않았어요. 종료 신호를 기다리거나 다시 연결해 공식 기록을 확인해주세요.");
        if (this.compressionTerminal) void this.settleDeferredCompression();
      }
      throw new Error("압축 결과를 확인하지 못했어요. 자동으로 다시 요청하지 않았어요.");
    }
  }

  private async settleDeferredCompression(): Promise<void> {
    if (!this.compressionTerminal || !["pending", "unknown", "refreshing"].includes(this.progress.compression?.phase || "") || !this.identity || this.disposed) return;
    if (this.compressionReading?.epoch === this.epoch && this.compressionReading.turn === this.turnRevision
      && this.compressionReading.storedId === this.identity.storedId) return;
    const epoch = this.epoch, liveId = this.identity.liveId, storedId = this.identity.storedId, turn = this.turnRevision, read = ++this.compressionRead;
    const current = () => !this.disposed && epoch === this.epoch && this.identity?.liveId === liveId
      && this.identity.storedId === storedId && read === this.compressionRead;
    if (this.runId) {
      this.compression("pending", "압축 종료 신호를 받았어요. 이어진 실행이 끝난 뒤 공식 기록을 확인할 때까지 기다리고 있어요.");
      return;
    }
    if (this.preserveUnsavedOverCompression()) return;
    const reading = { epoch, turn, storedId };
    this.compressionReading = reading;
    this.compression("refreshing", "압축 종료 신호를 받았어요. 공식 기록을 다시 읽고 있어요…");
    try {
      const history = await this.request<Row>("session.history", { session_id: liveId });
      if (!current()) return;
      if (this.turnRevision !== turn || this.runId) {
        this.compression("pending", "서버 상태가 바뀌었어요. 압축 종료 후 최신 기록 확인을 기다리고 있어요.");
        return;
      }
      if (this.preserveUnsavedOverCompression()) return;
      if (!Array.isArray(history.messages)) throw new Error("history unavailable");
      this.emitHistory(history.messages);
      if (this.compressionOwnsUncertainty) this.uncertain = false;
      this.compressionOwnsUncertainty = false;
      this.compression("settled", "압축 종료 신호를 받고 최신 기록을 읽었어요. 상세 압축 결과는 서버가 제공하지 않았어요.");
    } catch {
      if (current()) {
        this.uncertain = true; this.compressionOwnsUncertainty = true;
        this.compression("unknown", "압축 종료 신호는 받았지만 최신 기록을 읽지 못했어요. 다시 연결해 확인해주세요. 자동 재압축하지 않았어요.");
      }
    } finally { if (this.compressionReading === reading) this.compressionReading = undefined; }
  }

  private async applyInfo(payload: Row): Promise<void> {
    if (!this.identity) return;
    ++this.infoVersion;
    const predecessor = this.identity.storedId;
    const storedId = string(payload.stored_session_id) || this.identity.storedId;
    this.identity = { ...this.identity, storedId, info: { ...this.identity.info, ...payload } };
    if (this.display) this.display = { ...this.display, sessionId: storedId };
    await this.onIdentity(this.identity, predecessor);
  }

  async prepareLastReply(rowId: number): Promise<PreparedLastReply> {
    if (this.busy || this.uncertain || this.disposed || !this.identity) throw new Error("현재 실행과 연결 상태를 먼저 확인해주세요.");
    const epoch = this.epoch, { liveId, storedId } = this.identity, revision = this.revision;
    const result = await this.request<Row>("session.history", { session_id: liveId });
    this.assertCurrent(epoch);
    if (this.busy || this.uncertain || this.revision !== revision || this.identity?.liveId !== liveId || this.identity.storedId !== storedId) {
      throw new Error("기록을 읽는 동안 세션 상태가 바뀌었어요. 마지막 답변을 다시 확인해주세요.");
    }
    if (!Array.isArray(result.messages)) throw new Error("서버의 원래 기록을 읽지 못했어요.");
    const rows = messages(result.messages), target = lastReplyTarget(rows, rowId);
    return { epoch, revision, liveId, storedId, rows, target, signature: JSON.stringify(rows) };
  }

  async undoLastTurn(): Promise<void> {
    if (this.busy || this.uncertain || this.disposed || !this.identity) throw new Error("현재 실행과 연결 상태를 먼저 확인해주세요.");
    const epoch = this.epoch, startRevision = ++this.revision, { liveId, storedId } = this.identity;
    this.rewriting = true;
    let issued = false, acknowledged = false;
    const current = () => !this.disposed && epoch === this.epoch && this.identity?.liveId === liveId && this.identity.storedId === storedId;
    try {
      await this.beforeSubmit?.(this.identity);
      if (!current() || this.runId || this.revision !== startRevision) throw new Error("되돌리기 전에 세션 상태가 바뀌었어요.");
      let result: Row;
      if (this.isCanonical) {
        const before = await this.request<Row>("session.history", { session_id: liveId });
        if (!current() || this.runId || this.revision !== startRevision || !Array.isArray(before.messages)) throw new Error("되돌릴 서버 기록을 확인하지 못했어요.");
        const user = [...messages(before.messages)].reverse().find(row => row.role === "user" && row.display_kind !== "hidden");
        const rowId = user && durableRowId(user);
        if (rowId === undefined) throw new Error("되돌릴 마지막 질문의 서버 기록 ID를 확인하지 못했어요.");
        issued = true;
        result = await canonicalMutate(this.canonical!, this.rpc, { profile: this.profile, sessionId: liveId, operation: "rewind", payload: { target_message_id: rowId }, withGeneration: true });
      } else {
        issued = true;
        result = await this.request<Row>("session.undo", { session_id: liveId, intent: "undo" });
      }
      if (!current()) throw new Error("되돌리기 중 연결이나 세션이 바뀌었어요. 다시 연결해서 기록을 확인해주세요.");
      if (!this.isCanonical && (typeof result.removed !== "number" || !Number.isSafeInteger(result.removed) || result.removed < 0)) throw new Error("서버의 되돌리기 결과를 확인하지 못했어요.");
      acknowledged = true;
      const revision = this.revision;
      const history = await this.request<Row>("session.history", { session_id: liveId });
      if (!current() || this.runId || revision !== this.revision || !Array.isArray(history.messages)) throw new Error("되돌리기 이후 기록을 확인하지 못했어요.");
      this.emitHistory(history.messages);
    } catch (error) {
      if (current() && issued && (acknowledged || !isRewriteRefusal(error))) {
        this.uncertain = true;
        this.emit({ type: "conversation.progress" });
      }
      throw new Error(acknowledged ? "서버가 되돌리기를 접수했지만 최신 기록을 확인하지 못했어요. 다시 연결해 확인해주세요. 자동으로 다시 되돌리지 않았어요."
        : issued && !isRewriteRefusal(error) ? "되돌리기 결과가 불확실해요. 다시 연결해 기록을 확인해주세요. 자동으로 재전송하지 않았어요."
          : error instanceof Error ? error.message : "되돌리기를 진행하지 못했어요.");
    } finally { this.rewriting = false; }
  }

  /** Desktop slash.exec → 공식 pending-input dispatcher. 버튼의 session.undo와는 의미가 다르다. */
  async executeHistoryCommand(name: "undo" | "retry", arg: string): Promise<
    { type: "prefill" | "send"; message: string; notice?: string } | { type: "exec"; output: string }> {
    if (this.isCanonical) return this.executeCanonicalHistoryCommand(name, arg);
    if (this.busy || this.uncertain || this.disposed || !this.identity) throw new Error("현재 실행과 연결 상태를 먼저 확인해주세요.");
    const epoch = this.epoch, startRevision = ++this.revision, { liveId, storedId } = this.identity;
    const current = () => !this.disposed && epoch === this.epoch && this.identity?.liveId === liveId && this.identity.storedId === storedId;
    this.rewriting = true;
    let issued = false, acknowledged = false;
    try {
      await this.beforeSubmit?.(this.identity);
      if (!current() || this.runId || this.revision !== startRevision) throw new Error("명령 전에 세션 상태가 바뀌었어요.");
      issued = true;
      const result = await this.request<Row>("slash.exec", { session_id: liveId, command: `${name}${arg ? ` ${arg}` : ""}` });
      acknowledged = true;
      if (!current()) throw new Error("명령 처리 중 연결이 바뀌었어요.");
      if (!((name === "undo" && result.type === "prefill" && typeof result.message === "string")
        || (name === "retry" && result.type === "send" && typeof result.message === "string" && result.message.trim())
        || (result.type === "exec" && typeof result.output === "string"))) throw new Error("공식 명령 결과 형식을 확인하지 못했어요.");
      const revision = this.revision;
      const history = await this.request<Row>("session.history", { session_id: liveId });
      if (!current() || this.runId || this.revision !== revision || !Array.isArray(history.messages)) throw new Error("명령 뒤 공식 기록을 읽지 못했어요.");
      this.emitHistory(history.messages);
      return result.type === "exec" ? { type: "exec", output: result.output as string }
        : { type: result.type as "prefill" | "send", message: result.message as string, ...(typeof result.notice === "string" ? { notice: result.notice } : {}) };
    } catch (error) {
      const unknown = issued && (acknowledged || !isRewriteRefusal(error));
      if (current() && unknown) { this.uncertain = true; this.emit({ type: "conversation.progress" }); }
      throw new Error(unknown ? "명령 결과나 변경 뒤 기록을 확인하지 못했어요. 다시 연결해 공식 기록을 확인해주세요. 명령과 입력을 자동으로 재전송하지 않았어요."
        : error instanceof Error ? error.message : "명령을 진행하지 못했어요.");
    } finally { this.rewriting = false; }
  }

  private async executeCanonicalHistoryCommand(name: "undo" | "retry", arg: string): Promise<{ type: "prefill" | "send"; message: string; notice?: string }> {
    if (this.busy || this.uncertain || this.disposed || !this.identity) throw new Error("현재 실행과 연결 상태를 먼저 확인해주세요.");
    const count = arg.trim() ? Number(arg.trim()) : 1;
    if (!Number.isSafeInteger(count) || count < 1) throw new Error("되돌릴 턴 수를 확인해주세요.");
    const epoch = this.epoch, revision = ++this.revision, liveId = this.identity.liveId;
    let issued = false;
    this.rewriting = true;
    try {
      await this.beforeSubmit?.(this.identity);
      const history = await this.request<Row>("session.history", { session_id: liveId });
      this.assertCurrent(epoch);
      if (this.revision !== revision || this.runId || this.identity?.liveId !== liveId || !Array.isArray(history.messages)) throw new Error("명령 전에 서버 기록을 확인하지 못했어요.");
      const users = messages(history.messages).filter(row => row.role === "user" && row.display_kind !== "hidden");
      const target = users[users.length - count], id = target && durableRowId(target);
      if (id === undefined || typeof target.text !== "string" || (name === "retry" && (!target.text.trim() || /@image:|\[Image attached/i.test(target.text)))) throw new Error("되돌릴 질문의 서버 기록을 확인하지 못했어요.");
      issued = true;
      await canonicalMutate(this.canonical!, this.rpc, { profile: this.profile, sessionId: liveId, operation: "rewind", payload: { target_message_id: id }, withGeneration: true });
      const after = await this.request<Row>("session.history", { session_id: liveId });
      this.assertCurrent(epoch);
      if (!Array.isArray(after.messages) || this.runId || this.revision !== revision) throw new Error("명령 뒤 기록을 확인하지 못했어요.");
      this.emitHistory(after.messages);
      return { type: name === "undo" ? "prefill" : "send", message: target.text };
    } catch (error) {
      if (issued && !isRewriteRefusal(error)) {
        this.uncertain = true;
        throw new Error("명령 결과를 확인하지 못했어요. 다시 연결해 기록을 확인해주세요. 자동으로 재전송하지 않았어요.");
      }
      throw error;
    } finally { this.rewriting = false; }
  }

  async regenerateLastReply(prepared: PreparedLastReply): Promise<{ runId: string }> {
    if (this.isCanonical) return this.regenerateCanonical(prepared);
    const fresh = await this.prepareLastReply(prepared.target.rowId);
    if (fresh.epoch !== prepared.epoch || fresh.revision !== prepared.revision || fresh.liveId !== prepared.liveId || fresh.storedId !== prepared.storedId || fresh.signature !== prepared.signature) {
      throw new Error("확인하는 동안 마지막 답변이 바뀌었어요. 원본 기록을 유지했어요.");
    }
    const { epoch, liveId, storedId, target, rows } = fresh;
    this.rewriting = true;
    let issued = false;
    let attachmentUncertain = false;
    const attachedPaths: string[] = [];
    let runId: string | undefined;
    try {
      await this.beforeSubmit?.(this.identity!);
      this.assertCurrent(epoch);
      if (this.runId || this.revision !== fresh.revision || this.identity?.liveId !== liveId || this.identity.storedId !== storedId) throw new Error("재생성 전에 실행이나 세션이 바뀌었어요.");
      this.beginTurn(); runId = this.runId!;
      this.rewriteRunId = runId; this.rewriteTurnObserved = false;
      for (const path of target.imagePaths) {
        this.pendingImages.set(liveId, undefined);
        let attachment: Row;
        try { attachment = await this.request<Row>("image.attach", { session_id: liveId, path }); }
        catch (error) { attachmentUncertain = !(error instanceof GatewayRpcError); throw error; }
        this.assertCurrent(epoch);
        if (attachment.attached !== true || !string(attachment.path)) { attachmentUncertain = true; throw new Error("이미지 참조 접수를 확인하지 못했어요."); }
        attachedPaths.push(string(attachment.path));
        this.pendingImages.set(liveId, [...attachedPaths]);
        if (string(attachment.path) !== path) throw new Error("서버가 다른 이미지 참조를 반환해 재생성하지 않았어요.");
      }
      await this.beforeSubmit?.(this.identity!);
      this.assertCurrent(epoch);
      if (this.runId !== runId || this.rewriteTurnObserved || this.identity?.liveId !== liveId || this.identity.storedId !== storedId) throw new Error("첨부 준비 중 실행이나 세션이 바뀌었어요.");
      issued = true;
      const result = await this.request<Row>("prompt.submit", { session_id: liveId, text: target.text,
        truncate_before_row_id: target.rowId, confirm_truncate: true, confirm_empty_truncate: true,
        rebind_survivor_row_ids: target.survivors });
      this.assertCurrent(epoch);
      if (result.status !== "streaming") throw new Error("서버의 재생성 접수를 확인하지 못했어요.");
      this.pendingImages.delete(liveId);
      this.rebindRunRows(storedId, result.survivor_row_id_map);
      // 접수 응답보다 완료와 기록 재조회가 먼저 끝났으면, 옮긴 연결로 기록을 다시 그린다.
      if (this.runId !== runId && this.identity?.storedId === storedId && !this.hasUnsavedReply()) {
        void this.refreshHistory().catch(() => this.emit({ type: "diagnostic", message: "최신 대화 기록을 불러오지 못했어요. 다시 연결해 확인해주세요." }));
      }
      if (this.runId === runId && this.identity?.liveId === liveId) {
        const prefix = rebindSurvivors(rows.slice(0, target.userIndex), result.survivor_row_id_map);
        const userId = typeof result.user_row_id === "number" && Number.isSafeInteger(result.user_row_id) && result.user_row_id > 0 ? result.user_row_id : undefined;
        const user = { ...rows[target.userIndex], row_id: userId, _row_id: undefined, id: undefined };
        this.emit({ type: "conversation.rewound", runId, messages: this.displayHistoryRows([...prefix, user]) });
      }
      return { runId };
    } catch (error) {
      if (!this.disposed && epoch === this.epoch && runId && this.runId === runId) {
        if (!attachmentUncertain && (!issued || isRewriteRefusal(error))) {
          await this.clearStagedImages(liveId, attachedPaths, epoch, runId);
          if (this.disposed || epoch !== this.epoch || this.runId !== runId) throw error;
        }
        if (!issued && !attachmentUncertain) {
          if (!this.rewriteTurnObserved) this.finish("error", { error: "준비를 마치지 못해서 재생성을 제출하지 않았어요. 원본 기록을 유지했어요." });
          throw error;
        }
        if (isRewriteRefusal(error)) {
          if (!this.rewriteTurnObserved) this.finish("error", { error: "Hermes가 재생성을 거절했어요. 원본 기록을 유지했어요." });
        } else {
          this.uncertain = true;
          this.emit({ type: "run.connection-gap", runId, message: "재생성 결과가 불확실해요. 다시 연결해 공식 기록을 확인해주세요. 자동으로 재전송하지 않았어요." });
        }
      }
      if (!issued && attachmentUncertain) throw new Error("이미지 참조 준비 결과가 불확실해요. 재생성은 제출하지 않았어요. 다시 연결해 첨부 상태를 확인해주세요.");
      if (!issued) throw error;
      if (isRewriteRefusal(error)) throw error;
      throw new Error("재생성 요청 결과를 확인하지 못했어요. 다시 연결해 공식 기록을 확인해주세요. 자동으로 재전송하지 않았어요.");
    } finally { this.rewriting = false; this.rewriteRunId = undefined; this.rewriteTurnObserved = false; }
  }

  private async regenerateCanonical(prepared: PreparedLastReply): Promise<{ runId: string }> {
    const fresh = await this.prepareLastReply(prepared.target.rowId);
    if (fresh.epoch !== prepared.epoch || fresh.revision !== prepared.revision || fresh.liveId !== prepared.liveId || fresh.storedId !== prepared.storedId || fresh.signature !== prepared.signature) {
      throw new Error("확인하는 동안 마지막 답변이 바뀌었어요. 원본 기록을 유지했어요.");
    }
    const { epoch, liveId, storedId, target } = fresh;
    const attachments: Array<{ path: string; mime: string }> = [];
    let rewound = false, issued = false, refused = false, runId: string | undefined;
    this.rewriting = true;
    try {
      await this.beforeSubmit?.(this.identity!);
      if (target.imagePaths.length) {
        if (!this.canonical!.readImage) throw new Error("이미지 읽기를 사용할 수 없어요. 원본 기록을 유지했어요.");
        await this.canonical!.ensureExplicitAttachments();
        for (const path of target.imagePaths) {
          const data = record(await this.canonical!.readImage(path));
          const match = /^data:(image\/[a-zA-Z0-9.+-]+);base64,([a-zA-Z0-9+/=]+)$/.exec(string(data.dataUrl));
          if (!match) throw new Error("이미지 데이터를 읽지 못했어요. 원본 기록을 유지했어요.");
          const attached = await this.request<Row>("image.attach_bytes", { session_id: liveId, content_base64: match[2], filename: path.split(/[\\/]/).pop() || "image" });
          if (attached.attached !== true || !string(attached.path)) throw new Error("이미지를 다시 준비하지 못했어요. 원본 기록을 유지했어요.");
          attachments.push({ path: string(attached.path), mime: match[1] });
        }
      }
      this.assertCurrent(epoch);
      if (this.runId || this.revision !== fresh.revision || this.identity?.liveId !== liveId || this.identity.storedId !== storedId) throw new Error("재생성 전에 세션 상태가 바뀌었어요.");
      issued = true;
      await canonicalMutate(this.canonical!, this.rpc, { profile: this.profile, sessionId: liveId, operation: "rewind", payload: { target_message_id: target.rowId }, withGeneration: true });
      rewound = true;
      this.assertCurrent(epoch);
      this.beginTurn(); runId = this.runId!;
      const result = await this.request<Row>("prompt.submit", buildCanonicalSubmitParams({ session_id: liveId, profile: this.profile, text: target.text, attachments }));
      // A queued reply waits behind another viewer's turn: it is admitted, like a queued send.
      const admission = classifyCanonicalAdmission(result.status);
      if (admission === "terminal") { refused = true; throw new Error("Hermes가 재생성 제출을 종료했어요."); }
      if (admission === "unknown") throw new Error("재생성 접수를 확인하지 못했어요.");
      this.assertCurrent(epoch);
      const history = await this.request<Row>("session.history", { session_id: liveId });
      if (Array.isArray(history.messages) && this.runId === runId) this.emitHistory(history.messages);
      return { runId };
    } catch (error) {
      if (rewound) {
        if (runId && this.runId === runId) this.finish("error", { error: "되감기는 완료됐지만 재생성을 확인하지 못했어요. 서버 기록을 다시 읽을게요." });
        if (!(error instanceof GatewayRpcError) && !refused) this.uncertain = true;
        try { await this.refreshHistory(); } catch { this.uncertain = true; }
        throw new Error("되감기는 완료됐지만 재생성을 확인하지 못했어요. 자동으로 다시 되감거나 제출하지 않았어요. 최신 기록을 확인해주세요.");
      }
      if (issued && !isRewriteRefusal(error)) { this.uncertain = true; throw new Error("되감기 결과를 확인하지 못했어요. 다시 연결해 기록을 확인해주세요."); }
      if (target.imagePaths.length && !issued) throw new Error("이미지를 다시 준비하지 못했어요. 원본 기록을 유지했어요.");
      throw error;
    } finally { this.rewriting = false; }
  }

  async open(storedId?: string): Promise<void> {
    await this.select(storedId ? "session.resume" : "session.create", {
      ...(storedId ? { session_id: storedId } : { source: "desktop" }),
      ...(this.profile ? { profile: this.profile } : {}),
    }, Boolean(storedId));
  }

  async closeForDeletion(): Promise<void> {
    if (!this.identity || this.busy || this.uncertain || this.disposed) throw new Error("현재 세션 작업이 끝난 뒤 삭제해주세요.");
    const liveId = this.identity.liveId;
    const epoch = ++this.epoch;
    this.opening = true;
    // A lost close reply must not leave an obsolete runtime ID usable.
    this.identity = undefined;
    this.actions.clear();
    try {
      const closed = await this.closeSession(liveId);
      this.assertCurrent(epoch);
      if (!closed) throw new Error("서버의 세션 닫기를 확인하지 못했어요.");
      this.pendingImages.delete(liveId);
    } finally { this.opening = false; this.buffered = []; }
  }

  async fork(): Promise<void> {
    if (compressionIsBusy(this.progress)) throw new Error("압축과 공식 기록 확인이 끝난 뒤 포크해주세요.");
    if (!this.identity || this.uncertain) throw new Error("현재 세션 상태를 확인한 뒤 포크해주세요.");
    if (this.isCanonical) {
      if (this.busy || this.disposed) throw new Error("현재 실행과 연결 상태를 먼저 확인해주세요.");
      const parent = this.identity.liveId, epoch = this.epoch;
      this.rewriting = true;
      let id: string, issued = false;
      try {
        await this.beforeSubmit?.(this.identity);
        this.assertCurrent(epoch);
        if (this.identity?.liveId !== parent || this.runId) throw new Error("포크 전에 세션 상태가 바뀌었어요.");
        issued = true;
        const result = await canonicalMutate(this.canonical!, this.rpc, { profile: this.profile, sessionId: parent, operation: "branch", payload: {}, withGeneration: true });
        const branch = { ...result, session_id: result.branched_session_id, stored_session_id: result.branched_session_id,
          parent_session_id: parent, message_count: result.copied_messages };
        id = string(branch.session_id);
        if (!id) throw new Error("서버가 포크의 대화 식별자를 보내지 않았어요. 목록에서 생성 여부를 확인해주세요.");
        this.assertCurrent(epoch);
      } catch (error) {
        if (issued && !isRewriteRefusal(error)) {
          this.uncertain = true;
          throw new Error("포크 결과를 확인하지 못했어요. 목록을 확인해주세요. 자동으로 다시 요청하지 않았어요.");
        }
        throw error;
      } finally { this.rewriting = false; }
      await this.select("session.resume", { session_id: id }, true);
    } else await this.select("session.branch", { session_id: this.identity.liveId }, true);
  }

  private async select(method: string, params: Row, retain: boolean): Promise<void> {
    if (this.disposed || this.opening) throw new Error("세션 연결을 먼저 기다려주세요.");
    // Re-attaching to the same live session is always allowed: it is how the
    // controller reconciles a session whose run survived a transport drop.
    const reattach = method === "session.resume" && params.session_id === this.identity?.storedId;
    const restore = this.compressionRestore;
    const pendingCompression = reattach && compressionIsBusy(this.progress) ? {
      state: this.progress.compression!, terminal: this.compressionTerminal, started: this.compressionStarted, uncertain: this.compressionOwnsUncertainty,
    } : restore && method === "session.resume" && params.session_id === restore.storedId ? {
      state: { phase: "unknown" as const, text: "압축 재연결 상태 확인 중" }, terminal: restore.terminal, started: restore.started, uncertain: true,
    } : undefined;
    if (this.runId && !this.uncertain && !reattach) throw new Error("실행 중에는 세션을 바꿀 수 없어요.");
    const epoch = ++this.epoch;
    this.opening = true;
    this.buffered = [];
    // A response already in flight belongs to the previous epoch. Its late
    // result cannot unlock this request; only a fresh pending snapshot can.
    for (const [key, action] of this.actions) {
      if (action.submission === "sending") {
        action.submission = "uncertain";
        this.emitAction(key);
      }
    }
    try {
      // A resume may reuse the live record, including its unconsumed image queue.
      // Upload queues owned by another live conversation are left untouched.
      for (const [liveId, path] of this.pendingImages) {
        if (liveId !== this.identity?.liveId && this.isLiveIdClaimed?.(liveId)) continue;
        if (path) { for (const item of path) await this.detachImage(liveId, item); }
        else {
          const closed = this.isCanonical ? await this.closeSession(liveId)
            : typeof (await this.request<Row>("session.close", { session_id: liveId })).closed === "boolean";
          if (!closed) throw new Error("이전 이미지 업로드 상태를 정리하지 못했어요. 다시 연결해주세요.");
        }
        this.pendingImages.delete(liveId);
        this.assertCurrent(epoch);
      }
      const wireParams = this.isCanonical && method === "session.create" ? buildCanonicalCreateParams(params)
        : this.isCanonical && (method === "session.resume" || method === "session.activate")
          ? buildCanonicalResumeParams({ session_id: string(params.session_id), profile: this.profile }) : params;
      const wireMethod = this.isCanonical && method === "session.activate" ? "session.resume" : method;
      const result = await this.request<Row>(wireMethod, wireParams);
      this.assertCurrent(epoch);
      this.replayGapPending = false;
      if (this.isCanonical) {
        // Only prompts of a superseded execution are dropped; other stale-stamped events replay.
        this.buffered = this.buffered.filter(event => {
          if (event.serverRequestId || (event.type !== "approval.request" && event.type !== "clarify.request")) return true;
          const frame = event as unknown as Row;
          const generation = frame.execution_generation ?? record(event.payload).execution_generation;
          return !event.session_id || !this.canonical!.fences.isStaleGeneration(this.profile, event.session_id, generation);
        });
      }
      const snapshotBoundary = this.buffered.length;
      const info = record(result.info);
      const liveId = string(result.session_id);
      const canonicalId = string(info.stored_session_id) || string(result.stored_session_id)
        || string(result.session_key) || string(result.resumed) || (this.isCanonical ? liveId : "");
      if (!liveId || !canonicalId || result.hydrating === true || result.messages_omitted === true) {
        if (method === "session.branch") throw new Error("서버가 포크의 대화 정보를 보내지 않았어요. 목록에서 생성 여부를 확인해주세요.");
        throw new Error("Hermes 세션의 식별자와 기록을 확인하지 못했어요. 다시 연결해주세요.");
      }
      const identity = { liveId, storedId: canonicalId, info, retain };
      await this.onIdentity(identity, method === "session.resume" ? string(params.session_id) : undefined);
      this.assertCurrent(epoch);
      const sameLive = this.identity?.liveId === identity.liveId;
      this.promptCursor = this.isCanonical && typeof result.execution_generation === "number" && typeof result.replay_epoch === "string" && typeof result.last_sequence === "number"
        ? { generation: result.execution_generation, epoch: result.replay_epoch, sequence: result.last_sequence } : undefined;
      if (!sameLive) { this.resolvedActions.clear(); this.cancelledServerRequests.clear(); this.unnamedTargetNotified.clear(); }
      this.identity = identity;
      this.currentImages = [];
      this.imagePaths.clear();
      this.uncertain = false;
      const inflight = record(result.inflight);
      const openRequests = Array.isArray(result.open_requests)
        ? result.open_requests.map(serverRequestEvent).filter((event): event is GatewayEvent => Boolean(event && event.session_id === liveId))
        : undefined;
      // Omitted fields do not prove that the observed requests have all ended.
      const confirmedIdle = result.running === false && info.running !== true && inflight.streaming !== true
        && result.pending_approval === null && result.pending_clarify === null && !openRequests?.length;
      if (!sameLive) this.actions.clear();
      const staged: string[] = [];
      const bufferedServerActions = new Set<string>();
      // Requests received before this reply are observations, even while opening.
      // Stage them in arrival order before the snapshot closes earlier requests.
      // Events received during identity persistence belong after this boundary.
      for (const event of this.buffered.slice(0, snapshotBoundary)) {
        if (event.session_id !== liveId || (event.type !== "approval.request" && event.type !== "clarify.request")) continue;
        if (this.isCanonical && !event.serverRequestId) continue;
        const kind = event.type === "approval.request" ? "approval" : "clarify";
        const payload = record(event.payload), id = string(payload.request_id), key = actionId(kind, id);
        // This frame may postdate the server's snapshot, even though it arrived
        // before the resume reply. Absence in that snapshot cannot retire it.
        if (id && event.serverRequestId) bufferedServerActions.add(key);
        if (!id || this.actions.has(key) || this.resolvedActions.has(key) || namesNothing(kind, payload)
          || (event.serverRequestId && this.cancelledServerRequests.has(event.serverRequestId))) continue;
        ++this.revision;
        this.actions.set(key, { kind, payload, serverRequestId: event.serverRequestId, source: event.serverRequestId ? "server-request" : undefined,
          order: this.nextActionOrder(), fromEvent: true, answered: new Set() });
        staged.push(key);
      }
      if (confirmedIdle) {
        for (const key of this.actions.keys()) {
          if (bufferedServerActions.has(key)) continue;
          this.resolvedActions.add(key);
          this.actions.delete(key);
        }
      }
      // Each snapshot reports the oldest unresolved request of its kind. Only
      // an event-observed request has an order that can close earlier requests;
      // a request first learned from a snapshot has no proven relative order.
      for (const [kind, payload] of [["approval", result.pending_approval], ["clarify", result.pending_clarify]] as const) {
        if (openRequests) continue; // Modern snapshots enumerate ALL requests; the legacy fields report only the oldest.
        const value = record(payload), id = string(value.request_id), key = actionId(kind, id);
        if (!id || this.resolvedActions.has(key) || namesNothing(kind, value)) continue;
        const existing = this.actions.get(key);
        if (existing) {
          for (const [previousKey, previous] of this.actions) {
            if (existing.fromEvent && previous.kind === kind && previous.order < existing.order) {
              this.actions.delete(previousKey);
              this.resolvedActions.add(previousKey);
            }
          }
          existing.submission = undefined;
        }
        else {
          this.actions.set(key, { kind, payload: value, order: this.nextActionOrder(), fromEvent: false, answered: new Set() });
          staged.push(key);
        }
      }
      if (openRequests) {
        const currentKeys = new Set(openRequests.map((event) => actionId(
          event.type === "approval.request" ? "approval" : "clarify", string(record(event.payload).request_id))));
        for (const key of this.actions.keys()) {
          if ((!this.isCanonical || this.actions.get(key)?.source !== "canonical-prompt") && !currentKeys.has(key) && !bufferedServerActions.has(key)) {
            this.actions.delete(key);
            this.resolvedActions.add(key);
          }
        }
        for (const event of openRequests) {
          const kind = event.type === "approval.request" ? "approval" : "clarify";
          const value = record(event.payload), id = string(value.request_id), key = actionId(kind, id);
          if (this.resolvedActions.has(key) || this.cancelledServerRequests.has(event.serverRequestId!)) continue;
          const existing = this.actions.get(key);
          this.actions.set(key, { kind, payload: value, serverRequestId: event.serverRequestId, source: "server-request",
            order: existing?.order ?? this.nextActionOrder(), fromEvent: existing?.fromEvent ?? false, answered: new Set() });
          if (!staged.includes(key)) staged.push(key);
        }
      }
      const unnamedPromptIds: string[] = [];
      if (this.isCanonical && Array.isArray(result.prompts)) {
        const prompts = synthesizeSnapshotPrompts(liveId, result);
        const keys = new Set(prompts.map(prompt => actionId(prompt.kind, prompt.prompt_id)));
        for (const [key, action] of this.actions) {
          if (action.source === "canonical-prompt" && !keys.has(key)) this.actions.delete(key);
        }
        for (const raw of result.prompts) {
          const item = record(raw);
          if (!isUnnamedCanonicalTargetPrompt(item.kind, item)) continue;
          if (this.canonical!.fences.isStaleGeneration(this.profile, liveId, item.execution_generation)) continue;
          const promptId = string(item.prompt_id) || "unnamed";
          unnamedPromptIds.push(promptId);
        }
        for (const prompt of prompts) {
          const key = actionId(prompt.kind, prompt.prompt_id);
          if (this.canonical!.fences.isStaleGeneration(this.profile, liveId, prompt.execution_generation)) continue;
          const existing = this.actions.get(key);
          this.resolvedActions.delete(key);
          this.actions.set(key, { kind: prompt.kind, payload: { ...prompt.params, request_id: prompt.prompt_id },
            source: "canonical-prompt", promptId: prompt.prompt_id, executionGeneration: prompt.execution_generation,
            order: existing?.order ?? this.nextActionOrder(), fromEvent: false, answered: new Set() });
          if (!staged.includes(key)) staged.push(key);
        }
      }
      const running = result.running === true || info.running === true || inflight.streaming === true || this.actions.size > 0;
      // 알려진 압축의 running은 assistant 턴이 아니다. 실제 streaming/action이 있을 때만 턴을 복원한다.
      const compressionOnly = pendingCompression && running && inflight.streaming !== true && !this.actions.size && !string(inflight.error);
      this.runId = !compressionOnly && (running || string(inflight.error)) ? randomUUID() : undefined;
      ++this.revision;
      this.progress = emptySessionProgress();
      this.compressionTerminal = false; this.compressionStarted = false; this.compressionOwnsUncertainty = false; ++this.compressionRead;
      this.compressionIssued = Boolean(pendingCompression);
      if (pendingCompression) {
        this.compressionTerminal = pendingCompression.terminal;
        // 재개 snapshot의 running/no-inflight도 알려진 이 압축의 진행 확인이다.
        this.compressionStarted = pendingCompression.started || Boolean(compressionOnly);
        this.compressionOwnsUncertainty = running && (pendingCompression.uncertain || pendingCompression.state.phase === "requesting");
        this.uncertain = this.compressionOwnsUncertainty;
        this.progress = { ...this.progress, compression: running
          ? { phase: this.compressionOwnsUncertainty ? "unknown" : "pending", text: "이 세션의 압축 결과와 종료 후 공식 기록 확인을 기다리고 있어요. 자동으로 다시 요청하지 않았어요." }
          : { phase: "settled", text: "다시 연 세션의 최신 기록과 실행 종료 상태를 확인했어요. 상세 압축 결과는 서버가 제공하지 않았어요." } };
      }
      this.compressionRestore = undefined;
      this.emit({ type: "session.ready", sessionId: canonicalId });
      this.emitHistory(result.messages);
      if (this.runId) {
        this.emit({ type: "run.started", runId: this.runId, sessionId: canonicalId });
        if (running) {
          const user = string(inflight.user);
          const rows = messages(result.messages);
          const lastUser = [...rows].reverse().find((row) => row.role === "user");
          if (user && lastUser?.content !== user) this.emit({ type: "conversation.user", runId: this.runId, text: user,
            ...(typeof inflight.display_kind === "string" ? { displayKind: inflight.display_kind } : {}),
            ...(inflight.display_metadata !== undefined ? { displayMetadata: inflight.display_metadata } : {}) });
          if (string(inflight.assistant)) this.emit({ type: "conversation.delta", runId: this.runId, text: string(inflight.assistant) });
          for (const key of staged) this.emitAction(key);
        } else this.finish("error", { error: inflight.error });
      }
      // Emit after session.ready so display.error retains the diagnostic notice.
      for (const promptId of unnamedPromptIds) this.notifyUnnamedCanonicalTarget(promptId);
      this.opening = false;
      const buffered = this.buffered;
      this.buffered = [];
      const snapshotText = string(inflight.assistant);
      const beforeSnapshot = buffered.slice(0, snapshotBoundary);
      const pendingText = beforeSnapshot.filter((event) => event.session_id === liveId && event.type === "message.delta")
        .map((event) => string(record(event.payload).text)).join("");
      let represented = suffixPrefixOverlap(snapshotText, pendingText);
      for (const [index, event] of buffered.entries()) {
        if (index < snapshotBoundary && represented && event.session_id === liveId && event.type === "message.delta") {
          const text = string(record(event.payload).text);
          const skip = Math.min(represented, text.length);
          represented -= skip;
          if (skip === text.length) continue;
          // 잘라낸 만큼 offset도 옮겨야 커서가 실제 반영 끝을 가리킨다.
          const offset = record(event.payload).offset;
          this.handle({ ...event, payload: { ...record(event.payload), text: text.slice(skip),
            ...(typeof offset === "number" && Number.isInteger(offset) && offset >= 0 ? { offset: offset + skip } : {}) } });
        } else this.handle(event);
      }
      if (this.compressionTerminal) void this.settleDeferredCompression();
    } finally {
      this.opening = false;
      this.buffered = [];
      this.scheduleReplayGapResync();
    }
  }

  async submit(text: string, prepare?: (identity: ConversationIdentity) => Promise<string>, image?: GatewayImage | GatewayImage[], file?: GatewayFile | GatewayFile[]): Promise<void> {
    await this.start(text, prepare, image, file).completion;
  }

  startSubmission(text: string, prepare?: (identity: ConversationIdentity) => Promise<string>, image?: GatewayImage | GatewayImage[], file?: GatewayFile | GatewayFile[]): { runId: string } {
    const { runId, completion } = this.start(text, prepare, image, file);
    // Local IPC receipt; subsequent server acceptance/failure is delivered by events.
    void completion.catch(() => undefined);
    return { runId };
  }

  private start(text: string, prepare?: (identity: ConversationIdentity) => Promise<string>, image?: GatewayImage | GatewayImage[], file?: GatewayFile | GatewayFile[]) {
    if (!this.identity || this.disposed) throw new Error("Hermes 세션에 연결되지 않았어요.");
    if (this.uncertain) throw new Error("기록 변경이나 실행 결과가 불확실해요. 다시 연결해서 공식 기록을 먼저 확인해주세요.");
    if (this.busy) throw new Error("현재 실행 상태를 확인한 뒤 새 메시지를 보내주세요.");
    this.beginTurn();
    const runId = this.runId!;
    this.preparingRunId = runId;
    this.delivery = { runId, status: "sending" };
    this.emit({ type: "conversation.user", runId, text, delivery: "sending",
      ...(image ? { images: (Array.isArray(image) ? image : [image]).map((item) => ({ path: "", name: item.name, previewUrl: item.previewUrl })) } : {}) });
    return { runId, completion: this.send(runId, this.epoch, text, prepare, image, file) };
  }

  private async send(runId: string, epoch: number, text: string, prepare?: (identity: ConversationIdentity) => Promise<string>, image?: GatewayImage | GatewayImage[], file?: GatewayFile | GatewayFile[]): Promise<void> {
    this.sending++;
    try { await this.sendNow(runId, epoch, text, prepare, image, file); }
    finally { this.sending--; this.scheduleReplayGapResync(); }
  }

  private async sendNow(runId: string, epoch: number, text: string, prepare?: (identity: ConversationIdentity) => Promise<string>, image?: GatewayImage | GatewayImage[], file?: GatewayFile | GatewayFile[]): Promise<void> {
    try {
      this.identity!.retain = true;
      await this.onIdentity(this.identity!);
      this.assertCurrent(epoch);
      if (this.runId !== runId) throw new Error("전송 준비를 중단했어요.");
    } catch (error) {
      if (!this.disposed && epoch === this.epoch && this.runId === runId) {
        this.reportDelivery(runId, "failed");
        this.finish("error", { error: "세션 저장에 실패해서 메시지를 전송하지 않았어요." });
      }
      throw error;
    }
    let prompt = text;
    if (prepare) {
      try {
        prompt = await prepare(this.identity!);
        this.assertCurrent(epoch);
        if (this.runId !== runId) throw new Error("스킬 전송 준비를 중단했어요.");
      } catch (error) {
        if (!this.disposed && epoch === this.epoch && this.runId === runId) {
          this.reportDelivery(runId, "failed");
          this.finish("error", { error: "스킬 입력을 준비하지 못해서 메시지를 전송하지 않았어요." });
        }
        throw error;
      }
    }
    const liveId = this.identity!.liveId;
    const attachedPaths: string[] = [];
    const attachments: Array<{ path: string; mime: string }> = [];
    this.currentImages = [];
    const list = image ? Array.isArray(image) ? image : [image] : [];
    // 아직 업로드하지 않은 이미지도 말풍선에 남기려고 전체 미리보기를 먼저 만든다.
    const previews = list.map((item) => ({ path: "", name: item.name, previewUrl: item.previewUrl }));
    if (list.length && this.isCanonical) {
      try {
        await this.canonical!.ensureExplicitAttachments();
        this.assertCurrent(epoch);
        if (this.runId !== runId) throw new Error("전송 준비를 중단했어요.");
      } catch {
        if (!this.disposed && epoch === this.epoch && this.runId === runId) {
          this.reportDelivery(runId, "failed");
          this.finish("error", { error: "이미지 첨부 협상에 실패해서 메시지를 전송하지 않았어요. 다시 연결해주세요." });
        }
        throw new Error("이미지 첨부 협상에 실패해서 메시지를 전송하지 않았어요. 다시 연결해주세요.");
      }
    }
    for (const item of list) {
      const image = item;
      this.uploading = true;
      if (!this.isCanonical) this.pendingImages.set(liveId, undefined);
      try {
        const result = await this.request<Row>("image.attach_bytes", { session_id: liveId, content_base64: image.contentBase64, filename: image.filename });
        this.assertCurrent(epoch);
        if (result.attached !== true || !string(result.path)) throw new Error("첨부 접수 상태를 확인하지 못했어요.");
        const attachedPath = string(result.path);
        attachedPaths.push(attachedPath);
        if (this.isCanonical) {
          const ext = image.filename.split(".").pop()?.toLowerCase();
          const mime = string(result.mime) || (ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`);
          attachments.push({ path: attachedPath, mime });
        }
        if (!this.isCanonical) this.pendingImages.set(liveId, [...attachedPaths]);
        this.currentImages.push({ path: attachedPath, name: image.name, previewUrl: image.previewUrl });
        this.imagePaths.add(attachedPath);
        this.reportDelivery(runId, "sending", [...this.currentImages, ...previews.slice(this.currentImages.length)]);
      } catch (error) {
        if (this.disposed || epoch !== this.epoch) throw new Error("이미지 업로드 중 연결이 바뀌었어요. 서버 기록을 확인해주세요.");
        const message = error instanceof GatewayRpcError
          ? error.code === -32601 ? "이 서버는 이미지 업로드를 지원하지 않아요." : "Hermes가 이미지 업로드를 거절했어요. 이미지와 서버 상태를 확인해주세요."
          : "이미지 첨부 여부가 불확실해요. 다시 연결해서 서버 상태를 확인해주세요. 자동으로 재전송하지 않았어요.";
        if (error instanceof GatewayRpcError) { await this.clearStagedImages(liveId, attachedPaths, epoch, runId); this.reportDelivery(runId, "failed"); this.finish("error", { error: message }); }
        else { this.uncertain = true; this.reportDelivery(runId, "uncertain"); this.emit({ type: "run.connection-gap", runId, message }); }
        throw new Error(message);
      } finally { this.uploading = false; }
    }
    const fileRefs: string[] = [];
    const originalPrompt = prompt;
    for (const item of file ? Array.isArray(file) ? file : [file] : []) {
      const file = item;
      this.uploading = true;
      try {
        const result = await this.request<Row>("file.attach", {
          session_id: liveId, name: file.name,
          ...(file.dataUrl ? { data_url: file.dataUrl } : { path: file.path }),
        });
        this.assertCurrent(epoch);
        const refText = string(result.ref_text);
        // file.detach는 없다 — 스테이징된 파일은 서버 attachments/에 남고,
        // 제출되지 않은 ref는 아무 영향이 없다.
        if (result.attached !== true || !refText) throw new Error("첨부 참조를 확인하지 못했어요.");
        fileRefs.push(refText);
        prompt = [...fileRefs, originalPrompt].filter(Boolean).join("\n\n");
        this.reportDelivery(runId, "sending", undefined, prompt);
      } catch (error) {
        if (this.disposed || epoch !== this.epoch) throw new Error("파일 업로드 중 연결이 바뀌었어요. 서버 기록을 확인해주세요.");
        const message = error instanceof GatewayRpcError
          ? error.code === -32601 ? "이 서버는 파일 첨부를 지원하지 않아요." : "Hermes가 파일 첨부를 거절했어요. 파일과 서버 상태를 확인해주세요."
          : "파일 첨부 여부가 불확실해요. 다시 연결해서 서버 상태를 확인해주세요. 자동으로 재전송하지 않았어요.";
        if (error instanceof GatewayRpcError) { await this.clearStagedImages(liveId, attachedPaths, epoch, runId); this.reportDelivery(runId, "failed"); this.finish("error", { error: message }); }
        else { this.uncertain = true; this.reportDelivery(runId, "uncertain"); this.emit({ type: "run.connection-gap", runId, message }); }
        throw new Error(message);
      } finally { this.uploading = false; }
    }
    try {
      await this.beforeSubmit?.(this.identity!);
      this.assertCurrent(epoch);
      if (this.runId !== runId || this.identity?.liveId !== liveId) throw new Error("전송 준비 중 세션이 바뀌었어요.");
    } catch (error) {
      // No submit was issued: an authority refusal is a known local failure.
      if (!this.disposed && epoch === this.epoch && this.runId === runId) {
        await this.clearStagedImages(liveId, attachedPaths, epoch, runId);
        if (this.disposed || epoch !== this.epoch || this.runId !== runId) throw error;
        this.reportDelivery(runId, "failed");
        this.finish("error", { error: error instanceof Error ? error.message : "전송 권한을 확인하지 못했어요." });
      }
      throw error;
    }
    this.preparingRunId = undefined;
    try {
      const response = await this.request<Row>("prompt.submit", this.isCanonical
        ? buildCanonicalSubmitParams({ session_id: liveId, text: prompt, attachments }) : { session_id: liveId, text: prompt });
      this.assertCurrent(epoch);
      const admission = this.isCanonical ? classifyCanonicalAdmission(response.status) : undefined;
      if (admission === "terminal") {
        this.pendingImages.delete(liveId);
        this.reportDelivery(runId, "failed");
        this.finish("error", { error: "Hermes가 메시지 제출을 종료했어요. 대화 상태를 확인해주세요." });
        throw new Error("Hermes가 메시지 제출을 종료했어요.");
      }
      if (admission === "unknown" || (!this.isCanonical && !["streaming", "queued", "steered", "redirected"].includes(string(response.status)))) {
        throw new Error("Hermes의 메시지 접수 상태를 확인하지 못했어요.");
      }
      this.pendingImages.delete(liveId);
      // queued는 FIFO 접수일 뿐 턴 시작이 아니다. message.start(또는 완료)에서 accepted가 된다.
      this.reportDelivery(runId, string(response.status) === "queued" ? "queued" : "accepted");
      // Acceptance does not complete a turn. Events can arrive before this reply.
    } catch (error) {
      if (this.disposed || epoch !== this.epoch || this.runId !== runId) return;
      if (this.delivery?.runId === runId && this.delivery.status === "accepted") return;
      // 소유자가 접수를 확인하지 못한 4090은 큐에 들어갔을 수 있어 실패가 아니라 불확실이다.
      const ownerUnconfirmed = error instanceof GatewayRpcError && error.code === 4090 && error.reason === "SESSION_OWNER_UNCONFIRMED";
      if (error instanceof GatewayRpcError && !ownerUnconfirmed) {
        await this.clearStagedImages(liveId, attachedPaths, epoch, runId);
        this.reportDelivery(runId, "failed");
        // 4090은 동시 실행 상한 — 서버의 안내 문구를 그대로 표면화한다.
        this.finish("error", { error: error.code === 4090
          ? (error.serverMessage || "동시에 실행할 수 있는 세션 수를 채웠어요. 다른 세션의 실행이 끝난 뒤 다시 시도해주세요.")
          : "Hermes가 메시지 요청을 거절했어요. 입력을 확인하고 다시 시도해주세요." });
      } else {
        this.uncertain = true;
        this.reportDelivery(runId, "uncertain");
        this.emit({ type: "run.connection-gap", runId,
          message: ownerUnconfirmed
            ? "소유자가 메시지 접수를 확인하지 못했어요. 이미 큐에 들어갔을 수 있으니 대화 기록을 먼저 확인해주세요. 자동으로 재전송하지 않았어요."
            : "메시지 접수 여부가 불확실해요. 다시 연결해서 서버 기록을 확인해주세요. 자동으로 재전송하지 않았어요." });
      }
      throw error;
    }
  }

  async interrupt(): Promise<void> {
    if (this.uploading) throw new Error("첨부 업로드가 끝난 뒤 중단해주세요.");
    const identity = this.requireRunning();
    const runId = this.runId!;
    if (this.preparingRunId === runId) {
      this.reportDelivery(runId, "failed");
      this.finish("interrupted", {});
      return;
    }
    await this.request("session.interrupt", { session_id: identity.liveId, ...this.executionFence(identity.liveId) });
    if (this.runId === runId && !this.disposed) this.emit({ type: "run.connection-gap", runId, message: "중단 요청을 접수했어요. 실제 종료를 기다리는 중이에요." });
  }

  private async clearStagedImages(liveId: string, paths: string[], epoch: number, runId: string): Promise<void> {
    try {
      for (const path of paths) {
        await this.detachImage(liveId, path);
        this.assertCurrent(epoch);
      }
      this.pendingImages.delete(liveId);
    } catch {
      if (!this.disposed && epoch === this.epoch && this.runId === runId) {
        this.uncertain = true;
        this.reportDelivery(runId, "uncertain");
        this.emit({ type: "run.connection-gap", runId, message: "전송 실패 후 이미지 첨부 해제를 확인하지 못했어요. 다시 연결해서 확인해주세요." });
      }
      throw new Error("전송 실패 후 이미지 첨부 해제를 확인하지 못했어요. 다시 연결해주세요.");
    }
  }

  private async detachImage(liveId: string, path: string): Promise<void> {
    if (this.isCanonical) return;
    try {
      const result = await this.request<Row>("image.detach", { session_id: liveId, path });
      if (typeof result.detached !== "boolean") throw new Error("첨부 해제 확인 실패");
    } catch (error) {
      if (!(error instanceof GatewayRpcError && error.code === 4001)) throw error;
    }
  }

  async steer(text: string): Promise<SteerResult> {
    if (this.preparingRunId) throw new Error("메시지 전송 준비가 끝난 뒤 조향해주세요.");
    const identity = this.requireRunning();
    const runId = this.runId!;
    if (!text.trim()) throw new Error("조향할 내용을 입력해주세요.");
    const result = await this.request<Row>("session.steer", { session_id: identity.liveId, text: text.trim(), ...this.executionFence(identity.liveId) });
    // rejected는 serve에 실행 중인 턴이 없다는 뜻이다(턴 종료 직후, 소유자 FIFO 대기). 공식 Desktop처럼 호출자가 입력을 다음 턴으로 보관한다.
    if (result.status === "rejected") return "rejected";
    if (result.status !== "queued") throw new Error("Hermes가 조향 요청을 받아들이지 않았어요.");
    if (this.runId === runId && !this.disposed) this.emit({ type: "run.connection-gap", runId, message: "조향 요청이 대기열에 들어갔어요. 실제 반영은 다음 도구·응답에서 확인할 수 있어요." });
    return "queued";
  }

  async respondApproval(requestId: string, choice: ApprovalChoice, include?: number[]): Promise<void> {
    const action = this.requireAction(requestId, "approval");
    if (!approvalChoices(action.payload.choices).includes(choice)) throw new Error("허용되지 않은 승인 선택이에요.");
    if (choice !== "deny" && hasMalformedApprovalJobs(action.payload.jobs)) {
      throw new Error("예약 작업 목록 형식을 확인하지 못했어요. 거부만 할 수 있어요.");
    }
    const normalizedInclude = normalizeApprovalInclude(parseApprovalJobs(action.payload.jobs), choice, include);
    await this.respond(requestId, "approval", async (liveId, current) => {
      if (action.serverRequestId) {
        if (!this.answerServerRequest) throw new Error("서버 요청 응답 경로가 없어요. 다시 연결해주세요.");
        await this.answerServerRequest(action.serverRequestId, liveId, { choice, all: false, ...(normalizedInclude ? { include: normalizedInclude } : {}) });
        return;
      }
      if (action.source === "canonical-prompt") {
        await this.request("approval.respond", { session_id: liveId, execution_generation: action.executionGeneration,
          prompt_id: action.promptId, choice, ...(normalizedInclude ? { include: normalizedInclude } : {}) });
        return;
      }
      const result = await this.request<Row>("approval.respond", {
        session_id: liveId, request_id: requestId, choice, all: false,
        ...(normalizedInclude ? { include: normalizedInclude } : {}),
      });
      current();
      if (result.resolved !== true && !(typeof result.resolved === "number" && result.resolved > 0)) {
        throw new GatewayRpcError(4001, "승인 요청을 처리하지 못했어요. 이미 만료되었는지 다시 연결해 확인해주세요.");
      }
    });
  }

  async respondClarify(requestId: string, answers: Record<string, string>): Promise<void> {
    const action = this.requireAction(requestId, "clarify");
    const questions = clarifyQuestions(action.payload).filter((question) => question.answer === undefined);
    if (questions.some((q) => typeof answers[q.id] !== "string" || !answers[q.id].trim())) {
      throw new Error("각 질문의 답을 입력해주세요.");
    }
    await this.respond(requestId, "clarify", async (liveId, current) => {
      if (action.serverRequestId) {
        if (!this.answerServerRequest) throw new Error("서버 요청 응답 경로가 없어요. 다시 연결해주세요.");
        await this.answerServerRequest(action.serverRequestId, liveId, { answers: Object.fromEntries(questions.map((question) => [
          question.id, question.multiSelect ? JSON.stringify(answers[question.id].split("\n").filter(Boolean)) : answers[question.id],
        ])) });
        return;
      }
      if (action.source === "canonical-prompt") {
        if (questions.length !== 1) throw new GatewayRpcError(4001, "이 질문 형식은 응답할 수 없어요. 다시 연결해 확인해주세요.");
        const question = questions[0];
        await this.request("clarify.respond", { session_id: liveId, execution_generation: action.executionGeneration,
          prompt_id: action.promptId, answer: question.multiSelect ? JSON.stringify(answers[question.id].split("\n").filter(Boolean)) : answers[question.id] });
        return;
      }
      for (const question of questions) {
        current();
        if (action.answered.has(question.id)) continue;
        const result = await this.request<Row>("clarify.respond", {
          session_id: liveId, request_id: requestId,
          ...(question.id !== "single" ? { question_id: question.id } : {}),
          answer: question.multiSelect ? JSON.stringify(answers[question.id].split("\n").filter(Boolean)) : answers[question.id],
        });
        current();
        if (result.status !== "ok") throw new GatewayRpcError(4001, "질문이 만료되어 답을 전달하지 못했어요.");
        action.answered.add(question.id);
      }
    });
  }

  private async respond(requestId: string, kind: "approval" | "clarify", send: (liveId: string, current: () => void) => Promise<void>): Promise<void> {
    const action = this.requireAction(requestId, kind);
    if (action.submission) throw new Error(action.submission === "sending" ? "응답을 전송 중이에요." : "응답 접수 여부가 불확실해요. 다시 연결해서 확인해주세요.");
    const key = actionId(kind, requestId), epoch = this.epoch, runId = this.runId!, liveId = this.identity!.liveId;
    const current = () => {
      if (this.disposed || this.opening || epoch !== this.epoch || this.identity?.liveId !== liveId
        || this.runId !== runId || this.actions.get(key) !== action) throw new Error("대기 요청이 바뀌었어요. 현재 상태를 확인해주세요.");
    };
    action.submission = "sending";
    this.emitAction(key);
    try {
      await send(liveId, current);
      // The server may withdraw this exact card or finish the turn before the
      // settlement readback arrives. Do not resurrect it or resolve a new run.
      if (!this.disposed && epoch === this.epoch && this.identity?.liveId === liveId
        && !this.actions.has(key) && this.resolvedActions.has(key)) return;
      current();
      this.actions.delete(key);
      this.resolvedActions.add(key);
      this.emit({ type: "action.resolved", runId, actionId: requestId, kind });
    } catch (error) {
      const refusal = action.source === "canonical-prompt" && error instanceof GatewayRpcError
        ? parseCanonicalRefusal(error.code, error.data) : undefined;
      if (refusal && ["approval_not_pending", "stale_generation", "stale_epoch", "unknown_execution", "not_found"].includes(refusal.reason)
        && this.actions.get(key) === action) {
        this.actions.delete(key);
        this.resolvedActions.add(key);
        this.emit({ type: "action.resolved", runId, actionId: requestId, kind });
      }
      if (!this.disposed && epoch === this.epoch && this.identity?.liveId === liveId
        && this.runId === runId && this.actions.get(key) === action) {
        action.submission = error instanceof GatewayRpcError ? undefined : "uncertain";
        this.emitAction(key);
      }
      if (refusal?.reason === "stale_epoch") {
        throw new Error("서버가 다시 시작되어 이전 승인 요청이 만료됐어요. 현재 세션 상태를 확인해주세요.");
      }
      if (refusal) throw new Error(`요청 응답을 처리하지 못했어요 (${refusal.reason}). 현재 세션 상태를 확인해주세요.`);
      throw error;
    }
  }

  event(event: GatewayEvent): void {
    if (this.disposed) return;
    if (event.type === "session.replay_gap") {
      // The owner's replay window no longer covers this viewer: re-snapshot authoritatively.
      // A snapshot already being taken (opening) supersedes the gap.
      if (this.isCanonical && !this.opening && this.identity && event.session_id === this.identity.liveId) {
        this.replayGapPending = true;
        this.scheduleReplayGapResync();
      }
      return;
    }
    if (this.opening) { this.buffered.push(event); return; }
    this.handle(event);
  }

  /**
   * A re-snapshot replaces the epoch, so it must never interrupt a local flow (send, rewrite,
   * compression, fork) that is still awaiting its own replies. It runs on a later task once
   * none is in progress; each flow re-schedules it when it ends, and any fresh snapshot
   * (`select`) clears it. Deferring also lets a flow that continues straight into its own
   * snapshot, like fork, start that snapshot first.
   */
  private scheduleReplayGapResync(): void {
    if (this.replayGapPending) setTimeout(() => this.resyncAfterReplayGap(), 0);
  }

  private resyncAfterReplayGap(): void {
    const storedId = this.identity?.storedId;
    if (!this.replayGapPending || this.disposed || this.opening || this.resyncing || this.rewriting
      || this.sending > 0 || this.compressRequesting || !storedId || !this.isCanonical) return;
    this.replayGapPending = false;
    this.resyncing = true;
    void this.open(storedId).catch(() => {
      if (this.disposed) return;
      this.uncertain = true;
      this.emit({ type: "conversation.progress" });
    }).finally(() => { this.resyncing = false; this.scheduleReplayGapResync(); });
  }

  private handle(event: GatewayEvent): void {
    if (!this.identity) return;
    const payload = record(event.payload);
    // Official v1.1.2 broadcasts approval.cancelled globally with empty outer session_id.
    if (event.type === "approval.cancelled" && !event.session_id) {
      if (string(payload.session_id) !== this.identity.liveId && string(payload.stored_session_id) !== this.identity.storedId) return;
      ++this.revision;
      const ids = Array.isArray(payload.request_ids)
        ? payload.request_ids.filter((id): id is string => typeof id === "string" && id.length > 0)
        : [];
      for (const id of ids) {
        const key = actionId("approval", id);
        const existing = this.actions.get(key);
        if (existing?.serverRequestId) this.cancelledServerRequests.add(existing.serverRequestId);
        this.resolvedActions.add(key);
        if (this.actions.delete(key) && this.runId) {
          this.emit({ type: "action.resolved", runId: this.runId, actionId: id, kind: "approval" });
        }
      }
      return;
    }
    if (event.session_id !== this.identity.liveId) return;
    if (this.isCanonical) {
      const frame = event as unknown as Row;
      const generation = frame.execution_generation ?? payload.execution_generation;
      // The server keeps stamping idle events with the last execution after a mutation has
      // advanced the generation, so a stale stamp only skips the fence and prompt bookkeeping
      // (as the official client does); the event itself still reaches the conversation.
      const stale = this.canonical!.fences.isStaleGeneration(this.profile, event.session_id, generation);
      if (stale && !event.serverRequestId && (event.type === "approval.request" || event.type === "clarify.request")) return;
      if (!event.serverRequestId && ["approval.request", "clarify.request", "approval.settled", "clarify.settled"].includes(event.type)
        && this.promptCursor && typeof generation === "number") {
        const cursor = this.promptCursor;
        if (generation < cursor.generation || (generation === cursor.generation && frame.replay_epoch === cursor.epoch
          && typeof frame.seq === "number" && frame.seq <= cursor.sequence)) return;
      }
      if (!stale) {
        adoptCanonicalFence(this.canonical!, this.profile, event.session_id, {
          execution_generation: generation,
          ...(["session.info", "session.updated"].includes(event.type) ? { revision: frame.revision ?? payload.revision } : {}),
        });
      }
    }
    // 제목은 대화 내용이 아니다. 늦은 제목 이벤트가 최종 history 조회를 버리지 않게 한다.
    if (event.type === "session.title") return;
    const kind = string(payload.kind);
    if (event.type === "status.update") {
      const closing = isCompressionTerminalStatus(kind, string(payload.text));
      if (kind === "compressing" && this.compressionIssued && compressionIsBusy(this.progress)) this.compressionStarted = true;
      this.progress = { ...this.progress, status: closing ? undefined : { kind, text: string(payload.text) } };
      this.emit({ type: "conversation.progress" });
      if (closing && compressionIsBusy(this.progress) && (this.compressionStarted || this.compressionTerminal)) {
        this.compressionTerminal = true; void this.settleDeferredCompression();
      }
      return;
    }
    if (event.type === "notification.show" || event.type === "notification.clear") {
      this.progress = { ...this.progress, notices: updateNotices(this.progress.notices, event.type, payload,
        string(payload.key) || string(payload.id) || randomUUID()) };
      this.emit({ type: "conversation.progress" });
      return;
    }
    if (SUBAGENT_EVENTS.has(event.type)) {
      this.progress = { ...this.progress, subagents: updateSubagents(this.progress.subagents, event.type, payload),
        ...(!string(payload.subagent_id) ? { untrackedSubagent: `${string(payload.goal) || "하위 작업"} · ${event.type === "subagent.thinking" ? "추론 이벤트 수신" : string(payload.summary) || string(payload.text) || string(payload.status) || event.type} (식별자 없음)` } : {}) };
      this.emit({ type: "conversation.progress" });
      return;
    }
    if (["message.start", "message.delta", "message.interim", "reasoning.delta", "reasoning.available", "tool.start", "tool.complete", "message.complete", "error"].includes(event.type)) {
      if (this.progress.status) { this.progress = { ...this.progress, status: undefined }; this.emit({ type: "conversation.progress" }); }
    }
    if (event.type === "tool.generating") {
      if (!this.runId) return;
      this.progress = { ...this.progress, status: { kind: "tool.generating", text: string(payload.name) ? `${string(payload.name)} 호출 준비 중` : "도구 호출 준비 중" } };
      this.emit({ type: "conversation.progress" }); return;
    }
    if (event.type === "thinking.delta") {
      // Desktop store/provider-wait.ts: 실제 provider 대기 설명만 상태 줄에 둔다.
      const body = string(payload.text).trim();
      const wait = /^(?:⏳|⚠|↻|⚙)\s*(?:(?:still\s+)?waiting on|loading|processing prompt|no (?:output|response)|model returned|rate limited|provider (?:overloaded|temporarily unavailable))/i.test(body);
      if ((wait && this.runId) || this.progress.status) {
        this.progress = { ...this.progress, status: wait && this.runId ? { kind: "provider.wait", text: body } : undefined };
        this.emit({ type: "conversation.progress" });
      }
      return; // spinner 문구는 답변·추론 transcript에 넣지 않는다.
    }
    if (event.type === "session.usage" || (event.type === "message.complete" && payload.usage)) {
      // v0.22.5 session.usage는 usage 없이 최상위 카운터만 실을 수 있다. 기존 사용량을 빈 값으로 덮지 않는다.
      const usage = payload.usage;
      if (usage && typeof usage === "object" && !Array.isArray(usage)) {
        this.identity.info = { ...this.identity.info, usage: record(usage) };
        void this.onIdentity(this.identity).catch(() => this.emit({ type: "diagnostic", message: "세션 상태 저장을 확인하지 못했어요." }));
      }
      if (event.type === "session.usage") return;
    }
    ++this.revision;
    if (event.type === "request.cancel") {
      const wireId = string(payload.id), kind = string(payload.method);
      if (!wireId || (kind !== "approval" && kind !== "clarify")) return;
      this.cancelledServerRequests.add(wireId);
      for (const [key, action] of this.actions) {
        if (action.kind !== kind || action.serverRequestId !== wireId) continue;
        this.actions.delete(key);
        this.resolvedActions.add(key);
        if (this.runId) this.emit({ type: "action.resolved", runId: this.runId,
          actionId: string(action.payload.request_id), kind });
      }
      return;
    }
    if (event.type === "session.info") {
      void this.applyInfo(payload).catch(() => this.emit({ type: "diagnostic", message: "세션 식별자 저장에 실패했어요. 앱을 종료하기 전에 설정 저장 상태를 확인해주세요." }));
      if (this.compressionTerminal) void this.settleDeferredCompression();
      return;
    }
    if (event.type === "message.start") {
      // 이미 받은 턴의 start가 다시 오면(재접속 재생, 대체된 시도) 새 턴이 아니다.
      const turnId = string(payload.turn_id);
      if (turnId && turnId === this.streamTurnId) return;
      if (turnId) this.streamTurnId = turnId;
      if (!this.runId) this.beginTurn();
      if (this.rewriteRunId === this.runId) this.rewriteTurnObserved = true;
      this.reportDelivery(this.runId!, "accepted"); return;
    }
    if (event.type === "approval.request" || event.type === "clarify.request") {
      if (this.isCanonical && !event.serverRequestId) {
        const kind = event.type === "approval.request" ? "approval" : "clarify";
        const prompt = normalizeCanonicalPrompt(kind, event.session_id, payload);
        if (!prompt) {
          if (isUnnamedCanonicalTargetPrompt(kind, payload)) {
            this.notifyUnnamedCanonicalTarget(string(payload.prompt_id) || "unnamed");
          }
          return;
        }
        const key = actionId(kind, prompt.prompt_id);
        if (this.actions.has(key) || this.resolvedActions.has(key)) return;
        if (!this.runId) this.beginTurn();
        this.actions.set(key, { kind, payload: { ...prompt.params, request_id: prompt.prompt_id }, source: "canonical-prompt",
          promptId: prompt.prompt_id, executionGeneration: prompt.execution_generation,
          order: this.nextActionOrder(), fromEvent: true, answered: new Set() });
        this.emitAction(key);
        return;
      }
      const id = string(payload.request_id);
      if (!id) return;
      const kind = event.type === "approval.request" ? "approval" : "clarify";
      const key = actionId(kind, id);
      if (this.resolvedActions.has(key) || namesNothing(kind, payload)
        || (event.serverRequestId && this.cancelledServerRequests.has(event.serverRequestId))) return;
      const existing = this.actions.get(key);
      if (existing && (!event.serverRequestId || existing.serverRequestId === event.serverRequestId)) return;
      if (!this.runId) this.beginTurn();
      this.actions.set(key, { kind, payload, serverRequestId: event.serverRequestId, source: event.serverRequestId ? "server-request" : undefined,
        order: existing?.order ?? this.nextActionOrder(), fromEvent: true, answered: new Set() });
      this.emitAction(key);
      return;
    }
    if (this.isCanonical && (event.type === "approval.settled" || event.type === "clarify.settled")) {
      const id = string(payload.prompt_id), kind = event.type === "approval.settled" ? "approval" : "clarify";
      const key = actionId(kind, id), action = this.actions.get(key);
      if (!id || (action && action.source !== "canonical-prompt")) return;
      this.resolvedActions.add(key);
      if (!action) return;
      this.actions.delete(key);
      if (this.runId) this.emit({ type: "action.resolved", runId: this.runId, actionId: id, kind });
      return;
    }
    if (event.type === "clarify.expire" || event.type === "approval.expire") {
      const id = string(payload.request_id);
      if (!id) return;
      const kind = event.type === "approval.expire" ? "approval" : "clarify";
      const key = actionId(kind, id);
      this.resolvedActions.add(key);
      if (this.actions.delete(key) && this.runId) {
        this.emit({ type: "action.resolved", runId: this.runId, actionId: id, kind });
      }
      return;
    }
    if (event.type === "approval.cancelled") {
      const ids = Array.isArray(payload.request_ids)
        ? payload.request_ids.filter((id): id is string => typeof id === "string" && id.length > 0)
        : [];
      for (const id of ids) {
        const key = actionId("approval", id);
        const existing = this.actions.get(key);
        if (existing?.serverRequestId) this.cancelledServerRequests.add(existing.serverRequestId);
        this.resolvedActions.add(key);
        if (this.actions.delete(key) && this.runId) {
          this.emit({ type: "action.resolved", runId: this.runId, actionId: id, kind: "approval" });
        }
      }
      return;
    }
    if (!this.runId) return;
    const runId = this.runId;
    if (event.type === "reasoning.delta" || event.type === "reasoning.available") {
      this.emit({ type: "conversation.reasoning", runId, text: string(payload.text), replace: event.type === "reasoning.available" });
    } else if (event.type === "message.delta") {
      let text = string(payload.text);
      if (!text) return;
      const stamp = segmentStamp(payload);
      if (stamp) {
        const admitted = admitSegmentDelta(this.segmentCursor, stamp, text);
        this.segmentCursor = admitted.cursor;
        text = admitted.text;
        if (!text) return;
      }
      this.emit({ type: "conversation.delta", runId, text });
    } else if (event.type === "message.interim") {
      const stamp = segmentStamp(payload);
      if (stamp) {
        const admitted = admitSegmentSeal(this.segmentCursor, stamp);
        this.segmentCursor = admitted.cursor;
        if (!admitted.fresh) return; // 이미 봉인한 segment의 재전송: 말풍선이 이미 있다.
      }
      this.rememberFiles(string(payload.text));
      this.emit({ type: "conversation.interim", runId, text: string(payload.text) });
    } else if (event.type === "message.complete") {
      this.bindRunRows(runId, payload.persisted_turn);
      this.reportDelivery(runId, "accepted");
      const warning = string(payload.warning).trim();
      const unsaved = string(payload.unsaved).trim();
      // 공식 계약에서 status는 생략할 수 있다. 소유자를 놓친 relay는 {text: ""}만 보내며 공식 Desktop은 이를
      // 실패로 보지 않는다(turnFailure는 "error"만). 실제 결과는 이어지는 기록 재조회가 보여 준다.
      this.finish(string(payload.status) || "complete", payload);
      if (unsaved || warning) {
        const noticeId = unsaved ? "turn-unsaved" : "turn-warning";
        const message = warning || "이 답변이 서버 세션 저장소에 저장되지 않았어요. 다시 연결하거나 대화를 다시 열면 남지 않을 수 있어요.";
        this.progress = { ...this.progress, notices: updateNotices(this.progress.notices, "notification.show", { text: message, level: "warn", kind: "sticky" }, noticeId) };
        this.emit({ type: "conversation.progress" });
        this.emit({ type: "diagnostic", message });
      }
      if (unsaved) {
        // Keep the unpersisted reply on screen instead of overwriting it with an immediate history reread.
        if (this.compressionTerminal && ["pending", "unknown", "refreshing"].includes(this.progress.compression?.phase || "")) {
          void this.settleDeferredCompression();
        }
      } else {
        this.refreshAfterTurn();
      }
    } else if (event.type === "tool.start" || event.type === "tool.complete") {
      const id = string(payload.tool_id);
      if (!id) return;
      if (event.type === "tool.start") this.emit({ type: "activity.started", runId,
        id: `${runId}:${id}:start`, tool: string(payload.name), preview: string(payload.context), args: displayMedia(payload.args) });
      else this.emit({ type: "activity.completed", runId, id: `${runId}:${id}:complete`,
        tool: string(payload.name), duration: typeof payload.duration_s === "number" ? payload.duration_s : undefined,
        result: displayMedia(payload.result), error: toolCompleteError(payload) });
    } else if (event.type === "error") {
      this.finish("error", { error: string(payload.message) || "Hermes 실행 오류가 발생했어요." });
      this.refreshAfterTurn();
    }
  }

  private refreshAfterTurn(): void {
    if (this.compressionTerminal && ["pending", "unknown", "refreshing"].includes(this.progress.compression?.phase || "")) {
      void this.settleDeferredCompression();
    } else void this.refreshHistory().catch(() => this.emit({ type: "diagnostic", message: "최신 대화 기록을 불러오지 못했어요. 다시 연결해 확인해주세요." }));
  }

  async refreshHistory(): Promise<void> {
    if (!this.identity || this.runId || this.disposed) return;
    const epoch = this.epoch, revision = this.revision;
    const result = await this.request<Row>("session.history", { session_id: this.identity.liveId });
    if (this.disposed || epoch !== this.epoch || revision !== this.revision || this.runId) return;
    this.emitHistory(result.messages);
  }

  detach(): void {
    if (compressionIsBusy(this.progress)) this.compression("unknown", "연결이 끊겨 압축 결과를 확인할 수 없어요. 다시 연결해 공식 기록을 확인해주세요. 자동 재압축하지 않았어요.");
    if (this.runId && this.delivery?.status === "sending") {
      this.reportDelivery(this.runId, this.preparingRunId && !this.uploading ? "failed" : "uncertain");
    }
    this.disposed = true;
    ++this.epoch;
    const runId = this.runId;
    this.runId = undefined;
    this.progress = { ...this.progress, status: undefined,
      subagents: this.progress.subagents.map(child => child.terminal ? child : { ...child, parentEnded: true }) };
    this.actions.clear();
    this.buffered = [];
    if (runId) this.emit({ type: "run.connection-gap", runId,
      message: "연결이 끊겨 실행 결과를 확인할 수 없어요. 다시 연결하면 서버 상태를 조회해요." });
  }

  private beginTurn(): void {
    ++this.turnRevision;
    ++this.revision; // An older history request cannot replace this local submission, even if it fails before server events.
    this.runId = randomUUID(); // Display-only; never sent as a durable turn/idempotency ID.
    if (this.progress.notices.some((notice) => notice.id === "turn-warning")) {
      this.progress = { ...this.progress, notices: updateNotices(this.progress.notices, "notification.clear", { key: "turn-warning" }, "") };
    }
    this.emit({ type: "run.started", runId: this.runId, sessionId: this.identity!.storedId });
  }

  private reportDelivery(runId: string, status: DeliveryStatus, images?: MessageImage[], text?: string): void {
    if (this.disposed || this.delivery?.runId !== runId || this.delivery.status === "accepted") return;
    this.delivery.status = status;
    if (status === "accepted" && this.identity) this.pendingImages.delete(this.identity.liveId);
    this.emit({ type: "conversation.delivery", runId, status,
      ...(images ? { images } : {}), ...(text !== undefined ? { text } : {}) });
  }

  private finish(status: string, payload: Row): void {
    if (!this.runId) return;
    const runId = this.runId;
    if (status === "complete") this.rememberFiles(string(payload.text));
    this.runId = undefined;
    this.progress = { ...this.progress, status: undefined,
      subagents: this.progress.subagents.map(child => child.terminal ? child : { ...child, parentEnded: true }) };
    this.uncertain = this.compressionOwnsUncertainty;
    this.preparingRunId = undefined;
    for (const key of this.actions.keys()) this.resolvedActions.add(key);
    this.actions.clear();
    if (status === "complete") this.emit({ type: "run.completed", runId, output: string(payload.text) });
    else if (status === "interrupted") this.emit({ type: "run.cancelled", runId });
    else this.emit({ type: "run.failed", runId, message: string(payload.error) || "Hermes 실행 결과를 확인하지 못했어요." });
  }

  private hasUnsavedReply(): boolean {
    return this.progress.notices.some((notice) => notice.id === "turn-unsaved");
  }

  private preserveUnsavedOverCompression(): boolean {
    if (!this.hasUnsavedReply()) return false;
    this.uncertain = true;
    this.compressionOwnsUncertainty = true;
    this.compression("unknown", "압축 종료 신호는 받았지만 미저장 답변을 보존하려고 기록을 자동으로 덮어쓰지 않았어요. 답변을 확인한 뒤 다시 연결해 공식 기록을 확인해주세요.");
    return true;
  }

  private emitHistory(value: unknown): void {
    if (this.hasUnsavedReply()) {
      this.progress = { ...this.progress, notices: updateNotices(this.progress.notices, "notification.clear", { key: "turn-unsaved" }, "") };
    }
    this.emit({ type: "session.history", sessionId: this.identity!.storedId, messages: this.displayHistoryRows(value) });
  }

  /** 공식 persisted_turn이 알려 준 저장 사용자 행을 이 실행에 묶는다(Desktop bindReceiptUserRows). */
  private bindRunRows(runId: string, persisted: unknown): void {
    const turn = record(persisted);
    const rows = Array.isArray(turn.user_row_ids) ? turn.user_row_ids : [turn.user_row_id];
    for (const row of rows) {
      if (typeof row === "number" && Number.isSafeInteger(row) && row > 0) this.runByUserRow.set(`${this.identity!.storedId}:${row}`, runId);
    }
  }

  /** 재생성이 공식 survivor 매핑으로 행 번호를 바꾸면 실행 연결도 같은 규칙(rebindSurvivors)으로 옮긴다. */
  private rebindRunRows(storedId: string, raw: unknown): void {
    const prefix = `${storedId}:`;
    const map = raw && typeof raw === "object" && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined;
    const moved: Array<[string, string]> = [];
    for (const [key, runId] of this.runByUserRow) {
      if (!key.startsWith(prefix)) continue;
      const row = key.slice(prefix.length);
      if (map && !Object.hasOwn(map, row)) continue;
      this.runByUserRow.delete(key);
      const next = map?.[row];
      if (typeof next === "number" && Number.isSafeInteger(next) && next > 0) moved.push([`${prefix}${next}`, runId]);
    }
    for (const [key, runId] of moved) this.runByUserRow.set(key, runId);
  }

  private displayHistoryRows(value: unknown): HermesMessage[] {
    this.imagePaths.clear();
    this.filePaths.clear();
    return messages(value).map((raw) => {
      // 기록 재조회 뒤에도 실행 요약이 같은 사용자 행 아래에 남도록 앱 실행 ID를 다시 붙인다.
      const row = raw.role === "user" ? durableRowId(raw) : undefined;
      const appRunId = row !== undefined ? this.runByUserRow.get(`${this.identity!.storedId}:${row}`) : undefined;
      const message = appRunId ? { ...raw, appRunId } : raw;
      if (message.role === "assistant" && typeof message.content === "string") this.rememberFiles(message.content);
      if (message.role !== "user" || typeof message.content !== "string") return message;
      const images: MessageImage[] = [];
      const content = userMessageDisplayText(message.content).replace(/(?:^|\n)@image:(?:"([^"\n]+)"|'([^'\n]+)'|([^\n]+))|\[Image attached at: ([^\]\n]+)\](?:\s*\[screenshot\])?/g, (_match, double, single, plain, legacy) => {
        const path = String(double || single || plain || legacy).trim();
        this.imagePaths.add(path);
        images.push(this.currentImages.find((image) => image.path === path) ?? { path, name: path.split(/[\\/]/).at(-1) || "이미지" });
        return "";
      }).trim();
      return { ...message, content, ...(images.length ? { images } : {}) };
    });
  }

  private rememberFiles(text: string): void {
    for (const link of sessionFileLinks(text)) this.filePaths.add(link.path);
  }

  private notifyUnnamedCanonicalTarget(promptId: string): void {
    if (this.unnamedTargetNotified.has(promptId) || this.disposed) return;
    this.unnamedTargetNotified.add(promptId);
    // Keep this.runId untouched so an idle session is not locked into busy state.
    this.emit({
      type: "run.connection-gap",
      runId: this.runId ?? randomUUID(),
      message: "서버가 대상 경로·호스트 없는 권한 승인 요청을 보내 카드를 표시하지 못했어요.",
    });
  }

  private emitAction(key: string): void {
    const action = this.actions.get(key);
    if (!action || !this.runId) return;
    const actionId = string(action.payload.request_id);
    if (action.kind === "approval") this.emit({ type: "action.required", runId: this.runId, actionId,
      kind: "approval", command: string(action.payload.command), choices: approvalChoices(action.payload.choices) });
    else this.emit({ type: "clarify.required", runId: this.runId, actionId, questions: clarifyQuestions(action.payload) });
  }

  private requireRunning(): ConversationIdentity {
    if (!this.identity || !this.runId || this.disposed || this.opening || (this.uncertain && !this.compressionOwnsUncertainty)) throw new Error("현재 실행 상태를 다시 연결해서 확인해주세요.");
    return this.identity;
  }
  private requireAction(id: string, kind: "approval" | "clarify") {
    this.requireRunning();
    const action = this.actions.get(actionId(kind, id));
    if (!action || action.kind !== kind) throw new Error("현재 세션의 대기 요청이 아니에요.");
    return action;
  }
  private assertCurrent(epoch: number): void {
    if (this.disposed || epoch !== this.epoch) throw new Error("세션 연결이 변경됐어요.");
  }
}

function actionId(kind: "approval" | "clarify", id: string): string { return JSON.stringify([kind, id]); }

function record(value: unknown): Row { return value && typeof value === "object" ? value as Row : {}; }
function toolCompleteError(payload: Row): boolean {
  // Official SessionRelay emits `is_error` boolean alongside a JSON-encoded result string.
  if (typeof payload.is_error === "boolean") return payload.is_error;
  const direct = record(payload.result);
  if (direct.error === true || Boolean(direct.error)) return true;
  if (typeof payload.result === "string" && payload.result.trim().startsWith("{")) {
    try {
      const parsed = record(JSON.parse(payload.result));
      return parsed.error === true || Boolean(parsed.error);
    } catch {
      return false;
    }
  }
  return false;
}
function string(value: unknown): string { return typeof value === "string" ? value : ""; }
/** 절단/undo 전에 거절된 것으로 공식 handler에서 확인되는 코드만 확정 거절로 취급한다. */
function isRewriteRefusal(error: unknown): boolean {
  return error instanceof GatewayRpcError && error.code !== undefined
    && [-32601, -32602, 4001, 4002, 4004, 4009, 4018, 4029, 4030, 4033, 4090].includes(error.code);
}
function messages(value: unknown): HermesMessage[] {
  return Array.isArray(value) ? value.map((row) => ({ ...record(displayMedia(row)), content: displayMedia(record(row).text) })) : [];
}
// Multimodal tool replies/history can echo the uploaded original. Keep their
// text useful without persisting source image bytes in the activity log.
function displayMedia(value: unknown): unknown {
  if (typeof value === "string") return value.replace(/data:image\/[a-z0-9.+-]+;base64,[a-z0-9+/=]+/gi, "[이미지 데이터 생략]");
  if (Array.isArray(value)) return value.map(displayMedia);
  if (value && typeof value === "object") {
    const row = record(value);
    if (row.type === "base64" && typeof row.media_type === "string" && row.media_type.startsWith("image/")) return { ...row, data: "[이미지 데이터 생략]" };
    return Object.fromEntries(Object.entries(row).map(([key, item]) => [key, displayMedia(item)]));
  }
  return value;
}
/** A folder or site request with nothing to name is never parked (official Desktop `approvalNamesNothing`). */
function namesNothing(kind: "approval" | "clarify", payload: Row): boolean {
  return kind === "approval" && approvalNamesNothing(payload);
}
function withTarget(payload: Row) {
  const target = approvalTarget(payload);
  return target ? { target } : {};
}
function withApprovalExtras(payload: Row) {
  const approvalKind = parseApprovalKind(payload.approval_kind) ?? parseApprovalKind(payload.kind);
  const description = escapeMultilineWireText(payload.description);
  const jobs = parseApprovalJobs(payload.jobs);
  const why = escapeMultilineWireText(payload.why);
  const optional = payload.optional === true;
  const { runsOn, boundary, effect } = approvalContext(payload);
  return {
    ...(approvalKind ? { approvalKind } : {}),
    ...(description ? { description } : {}),
    ...(jobs ? { jobs } : {}),
    ...(why ? { why } : {}),
    ...(optional ? { optional: true } : {}),
    ...(runsOn ? { runsOn } : {}),
    ...(boundary ? { boundary } : {}),
    ...(effect ? { effect } : {}),
  };
}
function approvalChoices(value: unknown): ApprovalChoice[] {
  return Array.isArray(value) ? value.filter((choice): choice is ApprovalChoice => ["once", "session", "always", "deny"].includes(choice)) : ["once", "deny"];
}
function clarifyQuestions(payload: Row) {
  const rows = Array.isArray(payload.questions) ? payload.questions.map(record) : [{ ...payload, qid: "single" }];
  const answers = record(payload.answers);
  return rows.map((row) => ({ id: string(row.qid), question: string(row.question),
    choices: Array.isArray(row.choices) ? row.choices.filter((choice): choice is string => typeof choice === "string") : [],
    multiSelect: row.multi_select === true,
    ...(Object.hasOwn(answers, string(row.qid)) && (typeof answers[string(row.qid)] === "string" || answers[string(row.qid)] === null)
      ? { answer: answers[string(row.qid)] as string | null } : {}),
  }));
}
