import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { GatewayReauthRequiredError } from '../../../../../vendor/hermes-shared/src/websocket-url';
import { gatewayBase, parseTokens, type Tokens } from '../../protocol';
import type { LoginBrowser } from './login-browser';
import { createNativeAccessTokenCoordinator, type NativeAccessTokenOptions, tokenNeedsRefresh } from './native-access-token';

export type AuthState = 'signed-out' | 'signing-in' | 'ready' | 'reauth-required';

export class HttpError extends Error {
  constructor(readonly statusCode: number) {
    // Never include response bodies, tokens or URLs in diagnostic errors.
    super(`공식 인증/API 요청 실패 (HTTP ${statusCode})`);
  }
}

const storageKey = 'kawaii-hermes-probe-auth';
// Keep credentials on this device: no backup migration to another device (design §5.2).
const storeOptions = { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY };
const loginDeadlineMs = 5 * 60_000;
// Desktop oauth-rest-request mintGatewayWsTicket timeout.
const ticketTimeoutMs = 8_000;

export async function requestJson<T>(url: string, init: RequestInit, timeoutMs = 20_000): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal, credentials: 'omit' });
    if (!response.ok) throw new HttpError(response.status);
    return await response.json() as T;
  } finally { clearTimeout(timer); }
}

const isStatus = (error: unknown, status: number) => error instanceof HttpError && error.statusCode === status;

/** Bearer credentials for one server. Refresh rules follow the Desktop native-token coordinator. */
export class AuthOwner {
  readonly baseUrl: string;
  private tokens: Tokens | null = null;
  private state: AuthState = 'signed-out';
  private storage: Promise<void> = Promise.resolve();
  private abortLogin?: () => void;
  private readonly listeners = new Set<(state: AuthState) => void>();
  private readonly coordinator = createNativeAccessTokenCoordinator({
    normalizeBaseUrl: url => url,
    loadTokens: () => this.tokens,
    storeTokens: (_url, tokens) => { this.tokens = tokens; this.persist(tokens); },
    clearTokens: () => { this.tokens = null; this.persist(null); },
    // Desktop main.ts: only a 401 from /auth/native/refresh ends the session; 503 and transport errors keep it.
    isRefreshAuthRejection: error => isStatus(error, 401),
    refreshTokens: async (url, tokens) => parseTokens(await requestJson(url + '/auth/native/refresh', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ refresh_token: tokens.refreshToken, provider: tokens.provider }),
    }, 10_000)),
    tokenNeedsRefresh,
  });

  constructor(baseUrl: string, private readonly browser: LoginBrowser) {
    this.baseUrl = gatewayBase(baseUrl);
  }

  get current(): AuthState { return this.state; }

  onState(listener: (state: AuthState) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private setState(state: AuthState) {
    if (state === this.state) return;
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }

  // [REVISE] Desktop stores synchronously; SecureStore is async. Writes are serialized so a
  // late write never overwrites a newer one, and callers await flush() before reporting success.
  private persist(tokens: Tokens | null) {
    this.storage = this.storage.catch(() => undefined).then(() => tokens
      ? SecureStore.setItemAsync(storageKey, JSON.stringify({ baseUrl: this.baseUrl, tokens }), storeOptions)
      : SecureStore.deleteItemAsync(storageKey));
  }

  flush(): Promise<void> { return this.storage; }

  async loadSaved(): Promise<boolean> {
    const raw = await SecureStore.getItemAsync(storageKey);
    if (!raw) return false;
    const stored = JSON.parse(raw) as { baseUrl: string; tokens: Tokens };
    if (stored.baseUrl !== this.baseUrl) return false;
    const tokens = parseTokens({ access_token: stored.tokens.accessToken, refresh_token: stored.tokens.refreshToken,
      expires_at: stored.tokens.expiresAt, provider: stored.tokens.provider });
    // Rewrite once so an item saved before the device-only option takes it now.
    this.coordinator.storeTokens(this.baseUrl, tokens);
    await this.storage;
    this.setState('ready');
    return true;
  }

  async login(): Promise<void> {
    const loopback = this.browser.loopback;
    if (!loopback) throw new Error('이 빌드에는 로그인 loopback 모듈이 없어.');
    const previous = this.state;
    const isCurrentLogin = this.coordinator.beginLogin(this.baseUrl);
    this.setState('signing-in');
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const status = await requestJson<{ auth_flows?: string[] }>(this.baseUrl + '/api/status', {});
      if (!status.auth_flows?.includes('native_pkce')) throw new Error('서버가 native_pkce를 제공하지 않아.');
      const bytes = await Crypto.getRandomBytesAsync(32);
      const verifier = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      const state = Crypto.randomUUID() + Crypto.randomUUID();
      const challenge = (await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier,
        { encoding: Crypto.CryptoEncoding.BASE64 })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      const redirect = await loopback.start(state);
      const callback = loopback.waitForCallback();
      // Attach a rejection handler before the browser opens (cancel/deadline can race it).
      void callback.catch(() => undefined);
      this.abortLogin = () => { void loopback.cancel(); };
      deadline = setTimeout(() => { void loopback.cancel(); }, loginDeadlineMs);
      const query = new URLSearchParams({ code_challenge: challenge, code_challenge_method: 'S256', redirect_uri: redirect, state });
      // Dismissing the browser is not observable on every OS: the cancel button and the deadline end the wait.
      void this.browser.open(this.baseUrl + '/auth/native/authorize?' + query.toString())
        .catch(() => { void loopback.cancel(); });
      const result = await callback;
      if (result.state !== state) throw new Error('로그인 state가 일치하지 않아.');
      const tokens = parseTokens(await requestJson(this.baseUrl + '/auth/native/token', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: result.code, code_verifier: verifier }) }));
      if (!isCurrentLogin()) throw new Error('이전 로그인 결과는 폐기했어.');
      this.coordinator.storeTokens(this.baseUrl, tokens);
      await this.storage;
      this.setState('ready');
    } catch (error) {
      if (this.state === 'signing-in') this.setState(previous === 'signing-in' ? 'signed-out' : previous);
      throw error;
    } finally {
      clearTimeout(deadline);
      this.abortLogin = undefined;
      await loopback.cancel();
    }
  }

  cancelLogin(): void { this.abortLogin?.(); }

  private reauthRequired(): GatewayReauthRequiredError {
    this.setState('reauth-required');
    return new GatewayReauthRequiredError('로그인이 만료됐어. 다시 로그인해줘.');
  }

  private async accessToken(options?: NativeAccessTokenOptions): Promise<string> {
    const token = await this.coordinator.ensure(this.baseUrl, options);
    if (!token) throw this.reauthRequired();
    return token;
  }

  /** Desktop shouldRotateNativeTokenAfterRejection: one forced refresh on a 401, never on a 403. */
  async request<T>(path: string, init: RequestInit = {}, timeoutMs?: number): Promise<T> {
    const call = (token: string) => requestJson<T>(this.baseUrl + path,
      { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } }, timeoutMs);
    const token = await this.accessToken();
    try {
      return await call(token);
    } catch (error) {
      if (isStatus(error, 403)) throw this.reauthRequired();
      if (!isStatus(error, 401)) throw error;
    }
    const rotated = await this.accessToken({ forceRefresh: true, rejectedAccessToken: token });
    try {
      return await call(rotated);
    } catch (error) {
      if (isStatus(error, 401) || isStatus(error, 403)) throw this.reauthRequired();
      throw error;
    }
  }

  async mintTicket(): Promise<string> {
    const body = await this.request<{ ticket?: unknown }>('/api/auth/ws-ticket', { method: 'POST' }, ticketTimeoutMs);
    if (typeof body.ticket !== 'string' || !body.ticket) throw new Error('서버가 WebSocket ticket을 반환하지 않았어.');
    return body.ticket;
  }

  async logout(): Promise<void> {
    this.abortLogin?.();
    this.coordinator.clearTokens(this.baseUrl);
    await this.storage;
    this.setState('signed-out');
  }
}
