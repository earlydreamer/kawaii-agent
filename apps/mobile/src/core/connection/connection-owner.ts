import { Platform } from 'react-native';
import { WS_CLOSE_GATEWAY_UNAVAILABLE } from '../../../../../vendor/hermes-shared/src/gateway-failure';
import { JsonRpcGatewayClient } from '../../../../../vendor/hermes-shared/src/json-rpc-gateway';
import { isStableOpen, reconnectBackoffDelayMs } from '../../../../../vendor/hermes-shared/src/reconnect-backoff';
import type { ServerRequest } from '../../../../../vendor/hermes-shared/src/json-rpc-channel';
import { isGatewayReauthRequired } from '../../../../../vendor/hermes-shared/src/websocket-url';
import { wireModeFromReady, type WireMode } from '../../../../../src/shared/canonical-protocol';

export type LinkState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'reauth-required';

export interface TicketSource {
  readonly baseUrl: string;
  mintTicket(): Promise<string>;
}

export interface ConnectionOwnerOptions {
  /** Time to wait for gateway.ready before closing the socket and reconnecting. Use 0 only in unit tests that omit gateway.ready. */
  readyTimeoutMs?: number;
}

/** Desktop RECONNECT_ESCALATE_AFTER_MS: warn without blocking the chat after five minutes of failed redials. */
const escalateAfterMs = 300_000;
const defaultReadyTimeoutMs = 15_000;
const declineMessage = 'This Kawaii mobile client does not show this session.';
// Desktop server-requests.ts WINDOW_OWNED_REQUESTS: only the window showing the session answers these.
const windowOwnedRequests = new Set(['preview.act', 'preview.read', 'preview.tab', 'terminal.read', 'theme.apply', 'window.read', 'tour']);

/** Owns the one official client for a server: a fresh ticket per dial and the reconnect loop the client leaves to its owner. */
export class ConnectionOwner {
  readonly client: JsonRpcGatewayClient;
  unhandledRequests = 0;
  /** approval·clarify를 받아 처리했으면 true. false나 미등록이면 공식 기본값(-32601)으로 둔다. */
  private requestHandler?: (request: ServerRequest) => boolean;
  private ticket = '';
  private active = false;
  private attempt = 0;
  private openedAt: number | null = null;
  private failingSince: number | null = null;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private dialing?: Promise<void>;
  private dialGeneration = 0;
  private socketGeneration = 0;
  private wireModeValue: WireMode = 'legacy';
  private changeEventsValue = false;
  private gatewayStartingValue = false;
  private readySettled = false;
  private readyPromise?: Promise<void>;
  private readyResolve?: () => void;
  private readyTimer?: ReturnType<typeof setTimeout>;
  private attachmentReady = false;
  private attachmentPromise?: { socketGen: number; promise: Promise<void> };
  private readonly readyTimeoutMs: number;
  private link: LinkState = 'idle';
  private workingSessionCountProvider: () => number = () => 0;
  private readonly listeners = new Set<(link: LinkState, warning: boolean) => void>();

  constructor(private readonly auth: TicketSource, options: ConnectionOwnerOptions = {}) {
    this.readyTimeoutMs = options.readyTimeoutMs ?? defaultReadyTimeoutMs;
    this.client = new JsonRpcGatewayClient({
      requestIdPrefix: `${Platform.OS}-mobile-${Date.now()}`,
      socketFactory: url => new WebSocket(url, ['hermes-gateway-v1', `hermes-gateway-ticket.${this.ticket}`]),
      workingSessionCount: () => this.workingSessionCountProvider(),
    });
    // Same split as Desktop: a window-owned request gets the NOT_SHOWN decline (this client hosts
    // no such pane). Vendor json-rpc-channel rejects device.* with DEVICE_NOT_THIS (4404) when
    // userDevice is not declared. Everything else falls through to the official -32601, which
    // the agent treats as withdrawn or skipped. A unanimous decline would settle approval/secret/sudo
    // with the NOT_SHOWN JSON as the answer (tui_gateway/server_requests.py _decline), so never decline those.
    this.client.onRequest(request => {
      if (windowOwnedRequests.has(request.method)) {
        this.unhandledRequests++;
        request.decline?.(declineMessage);
        return true;
      }
      if (this.requestHandler?.(request)) return true;
      this.unhandledRequests++;
      return false;
    });
    this.client.on('gateway.ready', event => {
      if (this.readySettled) return;
      const socketGen = this.socketGeneration;
      const payload = event.payload && typeof event.payload === 'object' ? event.payload as unknown as Record<string, unknown> : {};
      this.wireModeValue = wireModeFromReady(payload);
      this.changeEventsValue = payload.change_events === true;
      this.gatewayStartingValue = false;
      this.readySettled = true;
      if (this.wireModeValue === 'canonical') {
        void this.negotiateAttachments(socketGen).catch(() => undefined);
      }
      this.settleReady();
    });
    this.client.onState(state => {
      if (state === 'connecting') {
        this.socketGeneration++;
        this.resetSocketFeatures();
      } else if (state === 'open') {
        // Desktop resets the ladder and the escalation clock only after a stable open (#83134).
        this.openedAt = Date.now();
        this.gatewayStartingValue = false;
        if (!this.readySettled) this.armReady(this.socketGeneration);
        this.publish('open');
      } else if (state === 'closed' || state === 'error') {
        this.gatewayStartingValue = this.client.lastSocketClose?.code === WS_CLOSE_GATEWAY_UNAVAILABLE;
        this.resetSocketFeatures();
        this.settleReady();
        if (this.active) this.scheduleReconnect();
      }
    });
  }

  get state(): LinkState { return this.link; }
  get wireMode(): WireMode { return this.wireModeValue; }
  get changeEvents(): boolean { return this.changeEventsValue; }
  get gatewayStarting(): boolean { return this.gatewayStartingValue; }

  /** Resolves once the current socket's gateway.ready settles (or the socket closes on timeout). */
  waitForReady(): Promise<void> {
    return this.readyPromise ?? Promise.resolve();
  }

  /** Ensures runtime.describe has succeeded on the current canonical socket before any image upload. */
  async ensureExplicitAttachments(): Promise<void> {
    if (this.wireModeValue !== 'canonical' || this.attachmentReady) return;
    const socketGen = this.socketGeneration;
    if (this.client.connectionState !== 'open') throw new Error('ERR_GATEWAY_NOT_OPEN: Gateway connection is not open.');
    if (this.attachmentPromise?.socketGen === socketGen) {
      try { await this.attachmentPromise.promise; } catch { /* Retry once after the initial negotiation. */ }
      if (this.socketGeneration !== socketGen || this.client.connectionState !== 'open') {
        throw new Error('ERR_GATEWAY_CHANGED: Gateway connection changed.');
      }
      if (this.attachmentReady) return;
    }
    try { await this.negotiateAttachments(socketGen); }
    catch { throw new Error('첨부 파일 전송을 위한 Gateway 협상에 실패했어요. 다시 연결해서 시도해주세요.'); }
  }

  /** window-owned가 아닌 요청을 먼저 받을 처리기. 처리하면 true, 아니면 false(-32601). */
  setRequestHandler(handler?: (request: ServerRequest) => boolean) { this.requestHandler = handler; }

  /** Reports currently running sessions to the channel's v1.0.6 stall probe policy. */
  setWorkingSessionCount(provider?: () => number) { this.workingSessionCountProvider = provider ?? (() => 0); }

  onState(listener: (link: LinkState, warning: boolean) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private publish(link: LinkState) {
    this.link = link;
    const warning = link === 'reconnecting' && this.failingSince !== null && Date.now() - this.failingSince >= escalateAfterMs;
    for (const listener of this.listeners) listener(link, warning);
  }

  /** Foreground: dial at once, without backoff, unless already open. */
  start(): Promise<void> {
    this.active = true;
    if (this.client.connectionState === 'open') return Promise.resolve();
    this.clearRetry();
    // Desktop reconnectNow: a manual or wake reconnect starts a fresh ladder and escalation clock.
    this.attempt = 0;
    this.failingSince = null;
    return this.dial();
  }

  /** Background or logout: the app closed the socket, so nothing redials. */
  stop(): void {
    this.active = false;
    this.dialGeneration++;
    this.dialing = undefined;
    this.ticket = '';
    this.clearRetry();
    this.resetSocketFeatures();
    this.settleReady();
    this.client.close();
    this.gatewayStartingValue = false;
    this.openedAt = null;
    this.failingSince = null;
    this.publish('idle');
  }

  private dial(): Promise<void> {
    if (this.dialing) return this.dialing;
    const dialGen = ++this.dialGeneration;
    this.publish(this.failingSince === null ? 'connecting' : 'reconnecting');
    const attempt = (async () => {
      try {
        // Tickets are single-use with a 30s TTL: mint one immediately before every dial.
        const ticket = await this.auth.mintTicket();
        if (!this.active || dialGen !== this.dialGeneration) return;
        this.ticket = ticket;
        await this.client.connect(this.auth.baseUrl.replace(/^https:/, 'wss:') + '/api/ws');
      } finally {
        if (dialGen === this.dialGeneration) this.ticket = '';
      }
    })();
    // Registered before the catch below, so `dialing` is cleared by the time a retry is scheduled.
    const tracked: Promise<void> = attempt.finally(() => {
      if (this.dialing === tracked) this.dialing = undefined;
    });
    this.dialing = tracked;
    attempt.catch(error => {
      if (dialGen !== this.dialGeneration) return;
      if (isGatewayReauthRequired(error)) {
        this.active = false;
        this.publish('reauth-required');
      } else {
        this.scheduleReconnect();
      }
    });
    return tracked;
  }

  private armReady(socketGen: number) {
    this.settleReady();
    if (this.readyTimeoutMs <= 0) return;
    this.readyPromise = new Promise<void>(resolve => { this.readyResolve = resolve; });
    this.readyTimer = setTimeout(() => {
      if (this.socketGeneration !== socketGen || this.readySettled) return;
      this.readyTimer = undefined;
      this.readySettled = true;
      // Never fall back to legacy on an open socket without gateway.ready: SessionRelay buffers
      // early frames during its 10+1s upstream dial and would either reject or mark_old().
      // Invalidating triggers onState('closed') -> scheduleReconnect() and bumps registry generation.
      this.client.invalidate('Timed out waiting for gateway.ready');
      this.settleReady();
    }, this.readyTimeoutMs);
  }

  private settleReady() {
    if (this.readyTimer) clearTimeout(this.readyTimer);
    this.readyTimer = undefined;
    const resolve = this.readyResolve;
    this.readyResolve = undefined;
    this.readyPromise = undefined;
    resolve?.();
  }

  private resetSocketFeatures() {
    this.wireModeValue = 'legacy';
    this.changeEventsValue = false;
    this.attachmentReady = false;
    this.attachmentPromise = undefined;
    this.readySettled = false;
  }

  private negotiateAttachments(socketGen: number): Promise<void> {
    if (this.attachmentPromise?.socketGen === socketGen) return this.attachmentPromise.promise;
    const promise = this.client.request('runtime.describe', {}).then(() => {
      if (this.socketGeneration !== socketGen || this.client.connectionState !== 'open') {
        throw new Error('ERR_GATEWAY_CHANGED: Gateway connection changed.');
      }
      this.attachmentReady = true;
    }).finally(() => {
      if (this.attachmentPromise?.promise === promise) this.attachmentPromise = undefined;
    });
    this.attachmentPromise = { socketGen, promise };
    return promise;
  }

  private scheduleReconnect() {
    if (!this.active || this.retryTimer || this.dialing) return;
    if (isStableOpen(this.openedAt)) {
      this.attempt = 0;
      this.failingSince = null;
    }
    this.openedAt = null;
    this.failingSince ??= Date.now();
    const delay = reconnectBackoffDelayMs(this.attempt++);
    this.publish('reconnecting');
    this.retryTimer = setTimeout(() => {
      this.retryTimer = undefined;
      void this.dial().catch(() => undefined);
    }, delay);
  }

  private clearRetry() {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    this.retryTimer = undefined;
  }
}
