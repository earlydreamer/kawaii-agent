import { Platform } from 'react-native';
import { JsonRpcGatewayClient } from '../../../../../vendor/hermes-shared/src/json-rpc-gateway';
import { isStableOpen, reconnectBackoffDelayMs } from '../../../../../vendor/hermes-shared/src/reconnect-backoff';
import { isGatewayReauthRequired } from '../../../../../vendor/hermes-shared/src/websocket-url';

export type LinkState = 'idle' | 'connecting' | 'open' | 'reconnecting' | 'reauth-required';

export interface TicketSource {
  readonly baseUrl: string;
  mintTicket(): Promise<string>;
}

/** Desktop RECONNECT_ESCALATE_AFTER_MS: warn without blocking the chat after five minutes of failed redials. */
const escalateAfterMs = 300_000;
const declineMessage = 'This Kawaii mobile client does not show this request.';

/** Owns the one official client for a server: a fresh ticket per dial and the reconnect loop the client leaves to its owner. */
export class ConnectionOwner {
  readonly client: JsonRpcGatewayClient;
  declined = 0;
  private ticket = '';
  private active = false;
  private attempt = 0;
  private openedAt: number | null = null;
  private failingSince: number | null = null;
  private retryTimer?: ReturnType<typeof setTimeout>;
  private dialing?: Promise<void>;
  private link: LinkState = 'idle';
  private readonly listeners = new Set<(link: LinkState, warning: boolean) => void>();

  constructor(private readonly auth: TicketSource) {
    this.client = new JsonRpcGatewayClient({
      requestIdPrefix: `${Platform.OS}-mobile-${Date.now()}`,
      socketFactory: url => new WebSocket(url, ['hermes-gateway-v1', `hermes-gateway-ticket.${this.ticket}`]),
    });
    // [REVISE] Desktop declines only window-owned requests. This client shows no approval or
    // clarify UI yet, so it abstains with the official NOT_SHOWN decline instead of the default
    // -32601: a PC showing the session can still answer, and the backend settles once every
    // attached client declined (tui_gateway/server_requests.py _decline).
    this.client.onRequest(request => {
      this.declined++;
      request.decline?.(declineMessage);
      return true;
    });
    this.client.onState(state => {
      if (state === 'open') {
        this.openedAt = Date.now();
        this.failingSince = null;
        this.publish('open');
      } else if ((state === 'closed' || state === 'error') && this.active) {
        this.scheduleReconnect();
      }
    });
  }

  get state(): LinkState { return this.link; }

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
    this.attempt = 0;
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
    if (isStableOpen(this.openedAt)) this.attempt = 0;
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
