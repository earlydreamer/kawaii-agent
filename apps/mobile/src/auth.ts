import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import { requireOptionalNativeModule } from 'expo-modules-core';
import { Linking, Platform } from 'react-native';
import { gatewayBase, parseTokens, type Tokens } from './protocol';

interface Loopback {
  start(state: string): Promise<string>;
  waitForCallback(): Promise<{ code: string; state: string }>;
  cancel(): Promise<void>;
  openBrowser?(url: string): Promise<void>;
}
const authKey = 'kawaii-hermes-probe-auth';
const loopback = requireOptionalNativeModule<Loopback>('HermesLoopback');

async function requestJson<T>(url: string, init: RequestInit): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const response = await fetch(url, { ...init, signal: controller.signal, credentials: 'omit' });
    // Never include response bodies, tokens or URLs in diagnostic errors.
    if (!response.ok) throw new Error(`공식 인증/API 요청 실패 (HTTP ${response.status})`);
    return await response.json() as T;
  } finally { clearTimeout(timer); }
}

export class ProbeAuth {
  readonly baseUrl: string;
  private tokens?: Tokens;
  private refreshing?: Promise<void>;
  private generation = 0;
  private storage = Promise.resolve();

  constructor(baseUrl: string) { this.baseUrl = gatewayBase(baseUrl); }

  async load(): Promise<boolean> {
    const raw = await SecureStore.getItemAsync(authKey);
    if (!raw) return false;
    const stored = JSON.parse(raw) as { baseUrl: string; tokens: Tokens };
    if (stored.baseUrl !== this.baseUrl) return false;
    this.tokens = parseTokens({ access_token: stored.tokens.accessToken,
      refresh_token: stored.tokens.refreshToken, expires_at: stored.tokens.expiresAt, provider: stored.tokens.provider });
    return true;
  }

  private async save(tokens: Tokens, generation: number) {
    const write = this.storage.catch(() => undefined).then(async () => {
      if (generation !== this.generation) throw new Error('이전 로그인 결과는 폐기했어.');
      await SecureStore.setItemAsync(authKey, JSON.stringify({ baseUrl: this.baseUrl, tokens }));
      if (generation === this.generation) this.tokens = tokens;
    });
    this.storage = write;
    await write;
  }

  async login(): Promise<void> {
    if (!loopback) throw new Error('이 빌드에는 로그인 loopback 모듈이 없어.');
    const generation = this.generation;
    const status = await requestJson<{ auth_flows?: string[] }>(this.baseUrl + '/api/status', {});
    if (!status.auth_flows?.includes('native_pkce')) throw new Error('서버가 native_pkce를 제공하지 않아.');
    const bytes = await Crypto.getRandomBytesAsync(32);
    const verifier = Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
    const state = Crypto.randomUUID() + Crypto.randomUUID();
    const challenge = (await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, verifier,
      { encoding: Crypto.CryptoEncoding.BASE64 })).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
    const redirect = await loopback.start(state);
    const callback = loopback.waitForCallback();
    // Attach a rejection handler before opening the browser (cancel/timeout can race it).
    void callback.catch(() => undefined);
    try {
      const query = new URLSearchParams({ code_challenge: challenge, code_challenge_method: 'S256', redirect_uri: redirect, state });
      const authorizeUrl = this.baseUrl + '/auth/native/authorize?' + query.toString();
      if (Platform.OS === 'ios') {
        if (!loopback.openBrowser) throw new Error('이 빌드에는 iOS 로그인 브라우저가 없어.');
        await loopback.openBrowser(authorizeUrl);
      } else {
        await Linking.openURL(authorizeUrl);
      }
      const result = await callback;
      if (result.state !== state) throw new Error('로그인 state가 일치하지 않아.');
      const body = await requestJson(this.baseUrl + '/auth/native/token', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code: result.code, code_verifier: verifier }) });
      await this.save(parseTokens(body), generation);
    } finally { await loopback.cancel(); }
  }

  private async accessToken(): Promise<string> {
    if (!this.tokens) throw new Error('먼저 공식 로그인 화면에서 로그인해줘.');
    if (Date.now() / 1000 >= this.tokens.expiresAt - 60) {
      if (!this.refreshing) {
        const tokens = this.tokens;
        const generation = this.generation;
        this.refreshing = (async () => {
          const body = await requestJson(this.baseUrl + '/auth/native/refresh', { method: 'POST',
            headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: tokens.refreshToken, provider: tokens.provider }) });
          await this.save(parseTokens(body), generation);
        })().finally(() => { this.refreshing = undefined; });
      }
      await this.refreshing;
    }
    return this.tokens!.accessToken;
  }

  async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = await this.accessToken();
    return requestJson<T>(this.baseUrl + path, { ...init,
      headers: { ...init.headers, Authorization: `Bearer ${token}` } });
  }

  async logout() {
    this.generation++;
    this.tokens = undefined;
    await loopback?.cancel();
    this.storage = this.storage.catch(() => undefined).then(() => SecureStore.deleteItemAsync(authKey));
    await this.storage;
  }
}
