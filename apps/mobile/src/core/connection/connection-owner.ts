import { Platform } from 'react-native';
import { JsonRpcGatewayClient } from '../../../../../vendor/hermes-shared/src/json-rpc-gateway';
import { isStableOpen, reconnectBackoffDelayMs } from '../../../../../vendor/hermes-shared/src/reconnect-backoff';
import type { ServerRequest } from '../../../../../vendor/hermes-shared/src/json-rpc-channel';
import { isGatewayReauthRequired } from '../../../../../vendor/hermes-shared/src/websocket-url';

export type LinkState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'reauth-required';

export interface TicketSource {
  readonly baseUrl: string;
  mintTicket(): Promise<string>;
}

/** Desktop RECONNECT_ESCALATE_AFTER_MS: warn without blocking the chat after five minutes of failed redials. */
const escalateAfterMs = 300_000;
const declineMessage = 'This Kawaii mobile client does not show this session.';
// Desktop server-requests.ts WINDOW_OWNED_REQUESTS: only the window showing the session answers these.
const windowOwnedRequests = new Set(['preview.act', 'preview.read', 'terminal.read', 'theme.apply', 'window.read', 'tour']);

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
  private link: LinkState = 'idle';
  private workingSessionCountProvider: () => number = () => 0;
  private readonly listeners = new Set<(link: LinkState, warning: boolean) => void>();

  constructor(private readonly auth: TicketSource) {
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
    this.client.onState(state => {
      if (state === 'open') {
        // Desktop resets the ladder and the escalation clock only after a stable open (#83134).
        this.openedAt = Date.now();
        this.publish('open');
      } else if ((state === 'closed' || state === 'error') && this.active) {
        this.scheduleReconnect();
      }
    });
  }

  get state(): LinkState { return this.link; }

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
    this.clearRetry();
    this.client.close();
    this.openedAt = null;
    this.failingSince = null;
    this.publish('idle');
  }

  private dial(): Promise<void> {
    if (this.dialing) return this.dialing;
    this.publish(this.failingSince === null ? 'connecting' : 'reconnecting');
    const attempt = (async () => {
      try {
        // Tickets are single-use with a 30s TTL: mint one immediately before every dial.
        this.ticket = await this.auth.mintTicket();
        if (!this.active) return;
        await this.client.connect(this.auth.baseUrl.replace(/^https:/, 'wss:') + '/api/ws');
      } finally {
        this.ticket = '';
      }
    })();
    // Registered before the catch below, so `dialing` is cleared by the time a retry is scheduled.
    this.dialing = attempt.finally(() => { this.dialing = undefined; });
    attempt.catch(error => {
      if (isGatewayReauthRequired(error)) {
        this.active = false;
        this.publish('reauth-required');
      } else {
        this.scheduleReconnect();
      }
    });
    return this.dialing;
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
