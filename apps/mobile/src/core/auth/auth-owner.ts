import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { GatewayReauthRequiredError } from '../../../../../vendor/hermes-shared/src/websocket-url';
import { gatewayBase, parseStoredTokens, parseTokens, type Tokens } from '../../protocol';
import type { LoginBrowser } from './login-browser';
import { createNativeAccessTokenCoordinator, NativeAuthChangedError, type NativeAccessTokenOptions, tokenNeedsRefresh } from './native-access-token';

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
  // 토큰 자체가 아닌 임의 ID: 동일 로그인 안의 token refresh와 앱 재시작에서는 바뀌지 않는다.
  private notificationOwnerId: string | null = null;
  private state: AuthState = 'signed-out';
  private storage: Promise<void> = Promise.resolve();
  // Fences a refresh that finishes after a login or logout replaced the credentials.
  private authEpoch = 0;
  private clearedEpoch = 0;
  // Blocks new refresh attempts while an explicit replacement is awaiting SecureStore.
  private pendingReplacements = 0;
  private replacementChain: Promise<void> = Promise.resolve();
  private clearingForLogout = false;
  private abortLogin?: () => void;
  private readonly listeners = new Set<(state: AuthState) => void>();
  private readonly coordinator = createNativeAccessTokenCoordinator({
    normalizeBaseUrl: url => url,
    loadTokens: () => this.tokens,
    // [REVISE] Desktop's store is synchronous. SecureStore is not, so every write is awaited
    // before this in-memory swap: a failed write keeps the old credentials and surfaces the error.
    storeTokens: (_url, tokens) => { this.tokens = tokens; },
    clearTokens: () => {
      this.tokens = null;
      this.notificationOwnerId = null;
      // logout() bumps clearedEpoch and awaits its own final delete so callers observe SecureStore failures.
      if (this.clearingForLogout) return;
      this.clearedEpoch = ++this.authEpoch;
      void this.writeDelete().catch(() => undefined);
    },
    // Desktop main.ts: only a 401 from /auth/native/refresh ends the session; 503 and transport errors keep it.
    isRefreshAuthRejection: error => isStatus(error, 401),
    refreshTokens: async (url, tokens) => {
      const epoch = this.authEpoch;
      const notificationOwner = this.notificationOwnerId;
      let rotated: Tokens;
      try {
        rotated = parseTokens(await requestJson(url + '/auth/native/refresh', {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ refresh_token: tokens.refreshToken, provider: tokens.provider }),
        }, 10_000));
      } catch (error) {
        // A refresh superseded by replacement or logout must not let coordinator clearTokens delete the newer/previous session.
        if (epoch !== this.authEpoch) throw new NativeAuthChangedError();
        throw error;
      }
      if (epoch !== this.authEpoch) throw new NativeAuthChangedError();
      await this.writeTokens(rotated, notificationOwner, epoch, () => {
        this.notificationOwnerId = notificationOwner;
        this.tokens = rotated;
      });
      if (epoch !== this.authEpoch) throw new NativeAuthChangedError();
      return rotated;
    },
    tokenNeedsRefresh,
  });

  constructor(baseUrl: string, private readonly browser: LoginBrowser) {
    this.baseUrl = gatewayBase(baseUrl);
  }

  get current(): AuthState { return this.state; }
  get notificationOwner(): string | null { return this.notificationOwnerId; }

  onState(listener: (state: AuthState) => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private setState(state: AuthState) {
    if (state === this.state) return;
    this.state = state;
    for (const listener of this.listeners) listener(state);
  }

  /**
   * Serialized so SecureStore mutations never reorder. Once setItemAsync starts, SecureStore cannot cancel it;
   * committing in-memory credentials as soon as that write resolves (unless a later clear/logout already wiped
   * memory, whose queued deleteItemAsync runs next) keeps memory and storage identical if a later write fails.
   */
  private writeTokens(
    tokens: Tokens,
    notificationOwner: string | null,
    expectedEpoch: number,
    commitMemory: () => void,
  ): Promise<void> {
    const next = this.storage.then(async () => {
      if (expectedEpoch !== this.authEpoch) throw new NativeAuthChangedError();
      await SecureStore.setItemAsync(
        storageKey,
        JSON.stringify({ baseUrl: this.baseUrl, tokens, notificationOwner }),
        storeOptions,
      );
      if (expectedEpoch <= this.clearedEpoch) throw new NativeAuthChangedError();
      commitMemory();
    });
    this.storage = next.catch(() => undefined);
    return next;
  }

  private writeDelete(): Promise<void> {
    const next = this.storage.then(() => SecureStore.deleteItemAsync(storageKey));
    this.storage = next.catch(() => undefined);
    return next;
  }

  // Persist to SecureStore before updating in-memory credentials so a failed replacement never leaves
  // unsaved tokens in memory, while bumping authEpoch immediately to fence in-flight refreshes.
  private replaceTokens(tokens: Tokens, notificationOwner = this.notificationOwnerId ?? Crypto.randomUUID()): Promise<void> {
    const epoch = ++this.authEpoch;
    this.pendingReplacements++;
    const run = this.replacementChain
      .then(() => this.writeTokens(tokens, notificationOwner, epoch, () => {
        this.notificationOwnerId = notificationOwner;
        this.coordinator.storeTokens(this.baseUrl, tokens);
      }))
      .finally(() => {
        this.pendingReplacements--;
      });
    this.replacementChain = run.catch(() => undefined);
    return run;
  }

  /**
   * 이 서버에 저장된 로그인을 읽는다. 저장값이 결정적으로 해석되지 않으면(깨진 JSON, 형태 오류, access token 없음)
   * 저장된 로그인이 없는 것으로 보고 false를 돌려준다. 그래야 브라우저 로그인이 그 항목을 덮어써 복구된다.
   * SecureStore 읽기·쓰기 실패는 일시적일 수 있으므로 그대로 던진다.
   */
  async loadSaved(): Promise<boolean> {
    const raw = await SecureStore.getItemAsync(storageKey);
    if (!raw) return false;
    let saved: Tokens;
    let notificationOwner: string;
    try {
      const stored = JSON.parse(raw) as { baseUrl?: unknown; tokens?: unknown; notificationOwner?: unknown } | null;
      if (!stored || typeof stored !== 'object' || stored.baseUrl !== this.baseUrl) return false;
      saved = parseStoredTokens(stored.tokens);
      notificationOwner = typeof stored.notificationOwner === 'string' && stored.notificationOwner.length > 0 && stored.notificationOwner.length <= 128
        ? stored.notificationOwner : Crypto.randomUUID();
    } catch {
      return false;
    }
    // Rewrite once so an item saved before the device-only option takes it now.
    await this.replaceTokens(saved, notificationOwner);
    this.setState('ready');
    return true;
  }

  async login(): Promise<void> {
    const loopback = this.browser.loopback;
    if (!loopback) throw new Error('이 빌드에는 로그인 loopback 모듈이 없어.');
    const previous = this.state;
    const isCurrentLogin = this.coordinator.beginLogin(this.baseUrl);
    let cancelled = false;
    let timedOut = false;
    this.abortLogin = () => { cancelled = true; void loopback.cancel(); };
    const checkCancelled = () => { if (cancelled) throw new Error('로그인을 취소했어.'); };
    this.setState('signing-in');
    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      const status = await requestJson<{ auth_flows?: string[] }>(this.baseUrl + '/api/status', {});
      checkCancelled();
      if (!status.auth_flows?.includes('native_pkce')) throw new Error('서버가 native_pkce를 제공하지 않아.');
      const bytes = await Crypto.getRandomBytesAsync(32);
      const verifier = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
      const state = Crypto.randomUUID() + Crypto.randomUUID();
      const challenge = (await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier,
        { encoding: Crypto.CryptoEncoding.BASE64 })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
      checkCancelled();
      const redirect = await loopback.start(state);
      checkCancelled();
      const callback = loopback.waitForCallback();
      // Attach a rejection handler before the browser opens (cancel/deadline can race it).
      void callback.catch(() => undefined);
      deadline = setTimeout(() => { timedOut = true; void loopback.cancel(); }, loginDeadlineMs);
      const query = new URLSearchParams({ code_challenge: challenge, code_challenge_method: 'S256', redirect_uri: redirect, state });
      // Dismissing the browser is not observable on every OS: the cancel button and the deadline end the wait.
      void this.browser.open(this.baseUrl + '/auth/native/authorize?' + query.toString())
        .catch(() => { void loopback.cancel(); });
      const result = await callback;
      if (result.state !== state) throw new Error('로그인 state가 일치하지 않아.');
      const tokens = parseTokens(await requestJson(this.baseUrl + '/auth/native/token', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: result.code, code_verifier: verifier }) }));
      if (!isCurrentLogin()) throw new Error('이전 로그인 결과는 폐기했어.');
      await this.replaceTokens(tokens, Crypto.randomUUID());
      this.setState('ready');
    } catch (error) {
      if (this.state === 'signing-in') this.setState(previous === 'signing-in' ? 'signed-out' : previous);
      // 네이티브 loopback 취소 문구는 사용자 취소와 기한 초과를 구분하지 못하므로 여기서 바꾼다.
      if (cancelled) throw new Error('로그인을 취소했어.');
      if (timedOut) throw new Error('로그인 시간(5분)이 지나 취소했어. 다시 로그인해줘.');
      throw error;
    } finally {
      clearTimeout(deadline);
      this.abortLogin = undefined;
      await loopback.cancel();
    }
  }

  cancelLogin(): void { this.abortLogin?.(); }

  /** Verification builds only (EXPO_PUBLIC_DEBUG_AUTH=1): run the real refresh path now (acceptance C04). */
  async debugForceRefresh(): Promise<void> {
    await this.accessToken({ forceRefresh: true });
  }

  /** Verification builds only: keep an invalid refresh token so the next refresh gets the server's 401 (C05). */
  async debugCorruptRefreshToken(): Promise<void> {
    if (!this.tokens) throw this.reauthRequired();
    await this.replaceTokens({ ...this.tokens, refreshToken: 'invalid-refresh-token', expiresAt: 0 });
  }

  private reauthRequired(): GatewayReauthRequiredError {
    this.setState('reauth-required');
    return new GatewayReauthRequiredError('로그인이 만료됐어. 다시 로그인해줘.');
  }

  private async accessToken(options?: NativeAccessTokenOptions): Promise<string> {
    // Wait until any in-flight explicit replacement settles so a refresh never races or wipes a failed write.
    while (this.pendingReplacements > 0) {
      await this.replacementChain;
    }
    const token = await this.coordinator.ensure(this.baseUrl, options);
    if (!token) throw this.reauthRequired();
    return token;
  }

  /**
   * Desktop shouldRotateNativeTokenAfterRejection: one forced refresh on a 401, never on a 403.
   * A 403 is a policy refusal that a new login does not change, so it stays an HttpError here.
   */
  async request<T>(path: string, init: RequestInit = {}, timeoutMs?: number): Promise<T> {
    const call = (token: string) => requestJson<T>(this.baseUrl + path,
      { ...init, headers: { ...init.headers, Authorization: `Bearer ${token}` } }, timeoutMs);
    return this.authorized(call);
  }

  /** 원본 다운로드는 인증 재시도 규칙을 공유하되 JSON 변환 없이 스트림으로 돌려준다. */
  async requestFile(path: string, signal?: AbortSignal): Promise<Response> {
    const call = async (token: string): Promise<Response> => {
      const { fetch: nativeFetch } = await import('expo/fetch');
      const response = await nativeFetch(this.baseUrl + path, {
        method: 'GET', redirect: 'error', credentials: 'omit', signal,
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => undefined);
        throw new HttpError(response.status);
      }
      return response;
    };
    return this.authorized(call);
  }

  private async authorized<T>(call: (token: string) => Promise<T>): Promise<T> {
    const token = await this.accessToken();
    try {
      return await call(token);
    } catch (error) {
      if (!isStatus(error, 401)) throw error;
    }
    const rotated = await this.accessToken({ forceRefresh: true, rejectedAccessToken: token });
    try {
      return await call(rotated);
    } catch (error) {
      if (isStatus(error, 401)) throw this.reauthRequired();
      throw error;
    }
  }

  /** Desktop gatewayTicketFailure: a rejected ticket mint (401 after the forced refresh, or 403) is a confirmed reauth. */
  async mintTicket(): Promise<string> {
    let body: { ticket?: unknown };
    try {
      body = await this.request<{ ticket?: unknown }>('/api/auth/ws-ticket', { method: 'POST' }, ticketTimeoutMs);
    } catch (error) {
      if (isStatus(error, 403)) throw this.reauthRequired();
      throw error;
    }
    if (typeof body.ticket !== 'string' || !body.ticket) throw new Error('서버가 WebSocket ticket을 반환하지 않았어.');
    return body.ticket;
  }

  async logout(): Promise<void> {
    this.abortLogin?.();
    this.clearedEpoch = ++this.authEpoch;
    this.clearingForLogout = true;
    try {
      this.coordinator.clearTokens(this.baseUrl);
    } finally {
      this.clearingForLogout = false;
    }
    this.setState('signed-out');
    // The coordinator's clear is best-effort; an explicit logout must not report success
    // while the credential is still stored, so this delete's failure reaches the caller.
    await this.writeDelete();
  }
}
