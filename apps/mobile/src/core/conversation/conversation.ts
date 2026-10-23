import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import type { GatewayEvent, SessionCreateResult, SessionHistoryResult, SessionResumeResult, TranscriptMessage } from '../../../../../vendor/hermes-shared/src/gateway-events';
import { gatewayBase, readStableHistory } from '../../protocol';
import { AuthOwner } from '../auth/auth-owner';
import { systemLoginBrowser } from '../auth/login-browser';
import { ConnectionOwner, type LinkState } from '../connection/connection-owner';

export interface ConversationView {
  phase: string;
  connection: LinkState;
  warning: boolean;
  signingIn: boolean;
  authenticated: boolean;
  session: boolean;
  messages: TranscriptMessage[];
  streaming: string;
  running: boolean;
  notice: string;
  stats: { opens: number; resumes: number; replayed: number; deltas: number; completions: number; background: number; unknownRequests: number };
}

export const initialView: ConversationView = {
  phase: '대기', connection: 'idle', warning: false, signingIn: false, authenticated: false, session: false,
  messages: [], streaming: '', running: false, notice: '',
  stats: { opens: 0, resumes: 0, replayed: 0, deltas: 0, completions: 0, background: 0, unknownRequests: 0 },
};

/** Desktop PROMPT_SUBMIT_REQUEST_TIMEOUT_MS: the ACK of a long turn can take minutes. */
const promptSubmitTimeoutMs = 1_800_000;
const selectionKey = 'kawaii-hermes-probe-session';

export interface ConversationDeps {
  auth(baseUrl: string): AuthOwner;
  link(auth: AuthOwner): ConnectionOwner;
}

// One AuthOwner per server for the whole process, like Desktop's single coordinator: a refresh
// from an earlier sign-in must share the same epochs and storage chain as the current one.
const authOwners = new Map<string, AuthOwner>();

const defaultDeps: ConversationDeps = {
  auth: baseUrl => {
    const key = gatewayBase(baseUrl);
    let owner = authOwners.get(key);
    if (!owner) authOwners.set(key, owner = new AuthOwner(key, systemLoginBrowser));
    return owner;
  },
  link: auth => new ConnectionOwner(auth),
};

/** One selected conversation over the auth and connection owners. Never re-submits a prompt whose ACK was lost. */
export class Conversation {
  private view: ConversationView = { ...initialView, stats: { ...initialView.stats } };
  private auth?: AuthOwner;
  private link?: ConnectionOwner;
  private profile = '';
  private runtimeId?: string;
  private storedId?: string;
  private generation = 0;
  private eventRevision = 0;
  private signInRun = 0;
  private inForeground = true;
  private detach: (() => void)[] = [];

  constructor(private readonly changed: (view: ConversationView) => void, private readonly deps: ConversationDeps = defaultDeps) {}

  private publish(change: Partial<ConversationView> = {}) {
    this.view = { ...this.view, ...change, stats: { ...this.view.stats, unknownRequests: this.link?.unhandledRequests ?? 0 } };
    this.changed(this.view);
  }

  private scope() { return this.profile ? { profile: this.profile } : {}; }

  private teardown() {
    this.generation++;
    this.signInRun++;
    this.link?.stop();
    for (const off of this.detach) off();
    this.detach = [];
    this.link = undefined;
    this.runtimeId = undefined;
    this.storedId = undefined;
  }

  async signIn(baseUrl: string, profile: string, saved: boolean) {
    this.teardown();
    const run = this.signInRun;
    // A newer sign-in or a logout makes this one stale after any await.
    const checkCurrent = () => { if (run !== this.signInRun) throw new Error('이전 로그인 진행은 폐기했어.'); };
    this.profile = profile.trim();
    const auth = this.deps.auth(baseUrl);
    this.auth = auth;
    // The cancel button follows the auth state, not the phase: a background trip during the
    // browser login (Android Custom Tabs, an OTP app on iOS) must not hide it.
    this.detach.push(auth.onState(state => {
      this.publish({ signingIn: state === 'signing-in' });
      if (state === 'reauth-required') {
        this.generation++;
        this.publish({ phase: '다시 로그인 필요', authenticated: false, running: false, notice: '로그인이 만료됐어. 다시 로그인해줘.' });
      }
    }));
    this.publish({ phase: saved ? '저장 로그인 확인' : '공식 브라우저 로그인', authenticated: false,
      session: false, messages: [], streaming: '', running: false, notice: '', warning: false });
    if (saved) {
      if (!await auth.loadSaved()) throw new Error('이 서버에 저장된 로그인이 없어. 먼저 로그인해줘.');
    } else {
      await auth.login();
    }
    checkCurrent();
    await auth.request('/api/auth/me');
    checkCurrent();
    const raw = await SecureStore.getItemAsync(selectionKey);
    if (raw && saved) {
      const selected = JSON.parse(raw) as { baseUrl: string; profile: string; storedId: string };
      if (selected.baseUrl === auth.baseUrl && selected.profile === this.profile) this.storedId = selected.storedId;
    } else {
      await SecureStore.deleteItemAsync(selectionKey);
    }
    checkCurrent();
    const link = this.deps.link(auth);
    this.link = link;
    this.detach.push(
      link.onState((state, warning) => this.onLink(state, warning)),
      link.client.onEvent(event => this.onEvent(event)),
    );
    this.publish({ authenticated: true });
    // A failed first dial is not a failed sign-in: the link keeps redialing and shows its own state.
    if (this.inForeground) await link.start().catch(() => undefined);
  }

  cancelLogin() { this.auth?.cancelLogin(); }

  /** Verification builds only: drive the real refresh paths for acceptance C04 and C05. */
  async debugAuth(action: 'refresh' | 'corrupt') {
    if (!this.auth) return;
    if (action === 'refresh') {
      await this.auth.debugForceRefresh();
      this.publish({ notice: '[검증] 강제 refresh를 마쳤어.' });
    } else {
      await this.auth.debugCorruptRefreshToken();
      this.publish({ notice: '[검증] refresh token을 무효로 바꿨어. 다시 연결하면 재로그인이 필요해야 해.' });
    }
  }

  private onLink(state: LinkState, warning: boolean) {
    if (state === 'open') {
      this.view.stats.opens++;
      this.publish({ connection: state, warning: false });
      void this.restore();
    } else if (state === 'reconnecting') {
      this.generation++;
      this.publish({ connection: state, warning, phase: '다시 연결 중' });
    } else if (state === 'connecting') {
      this.publish({ connection: state, phase: '연결·복원 중' });
    } else {
      this.publish({ connection: state });
    }
  }

  /** After every (re)open: let the replay land, then re-read the canonical session. */
  private async restore(): Promise<void> {
    const link = this.link;
    if (!link) return;
    const generation = ++this.generation;
    const current = () => generation === this.generation && link === this.link && link.state === 'open';
    try {
      this.publish({ phase: '연결·복원 중', notice: '' });
      if (this.runtimeId && (await link.client.sessionReplayBarrier(this.runtimeId)) === false) return;
      if (this.storedId) {
        const result = await link.client.request<SessionResumeResult>('session.resume', {
          session_id: this.storedId, ...this.scope(), source: 'gui', close_on_disconnect: false,
        });
        if (!current()) return;
        this.runtimeId = result.session_id;
        this.storedId = result.stored_session_id || this.storedId;
        this.view.stats.resumes++;
        this.publish({ session: true, running: result.running === true || result.inflight?.streaming === true,
          streaming: typeof result.inflight?.assistant === 'string' ? result.inflight.assistant : '' });
        await this.refreshHistory(generation);
      }
      if (current()) this.publish({ phase: '준비' });
    } catch {
      if (current()) this.publish({ phase: '복원 실패', notice: '복원하지 못했어. 다시 연결해줘. 메시지는 자동 재전송하지 않아.' });
    }
  }

  /** App returned to the foreground: reconnect only if the socket is not already open. */
  async foreground(): Promise<void> {
    this.inForeground = true;
    if (!this.link || !this.view.authenticated || this.link.state === 'open') return;
    await this.link.start();
  }

  /** Explicit "reconnect and restore" from the user. */
  async resume(): Promise<void> {
    if (!this.link || !this.view.authenticated) return;
    if (this.link.state === 'open') return this.restore();
    await this.link.start();
  }

  suspend(count = true) {
    this.inForeground = false;
    // Before sign-in completes (a browser login in progress) leave the phase and the login alone.
    if (!this.view.authenticated) return;
    this.generation++;
    this.link?.stop();
    if (count) this.view.stats.background++;
    this.publish({ phase: '백그라운드·연결 닫힘' });
  }

  async createSession() {
    const link = this.link;
    // Also allowed after a failed restore (e.g. the stored session no longer exists), so the user is not stuck.
    if (!this.auth || !link || link.state !== 'open' || !['준비', '복원 실패'].includes(this.view.phase) || this.view.running) return;
    const generation = this.generation;
    const result = await link.client.request<SessionCreateResult>('session.create', {
      ...this.scope(), source: 'gui', title: `RN ${Platform.OS === 'ios' ? 'iOS' : 'Android'} client 검증`, close_on_disconnect: false,
      idempotency_key: `rn-probe-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    });
    if (generation !== this.generation) return;
    this.runtimeId = result.session_id;
    this.storedId = result.stored_session_id;
    await SecureStore.setItemAsync(selectionKey, JSON.stringify({ baseUrl: this.auth.baseUrl,
      profile: this.profile, storedId: this.storedId }));
    this.publish({ session: true, messages: result.messages, streaming: '', running: false, phase: '준비', notice: '' });
  }

  async send(text: string) {
    const link = this.link;
    if (!link || !this.runtimeId || link.state !== 'open' || this.view.phase !== '준비' || this.view.running || !text.trim()) return;
    this.publish({ running: true, streaming: '', notice: '' });
    try {
      await link.client.request('prompt.submit', { session_id: this.runtimeId, ...this.scope(), text, surface: 'gui' }, promptSubmitTimeoutMs);
    } catch {
      // The ACK may have been lost after the server accepted it: never re-submit; restore shows the truth.
      this.publish({ running: false, notice: '전송 결과를 확인하지 못했어. 자동 재전송하지 않으니 복원 후 이력을 확인해줘.' });
      throw new Error('전송 결과 미확인');
    }
    await this.refreshHistory(this.generation)
      .catch(() => this.publish({ notice: '전송은 됐지만 이력을 다시 읽지 못했어. 다시 연결·복원으로 확인해줘.' }));
  }

  private async refreshHistory(generation: number) {
    const link = this.link;
    const runtimeId = this.runtimeId;
    if (!link || !runtimeId) return;
    const result = await readStableHistory({
      current: () => generation === this.generation && link === this.link && runtimeId === this.runtimeId,
      revision: () => this.eventRevision,
      barrier: () => link.client.sessionReplayBarrier(runtimeId),
      read: () => link.client.request<SessionHistoryResult>('session.history', { session_id: runtimeId, ...this.scope() }),
    });
    if (result) this.publish({ messages: result.messages, ...(!this.view.running ? { streaming: '' } : {}) });
  }

  private onEvent(event: GatewayEvent) {
    if (!this.runtimeId || event.session_id !== this.runtimeId) return;
    this.eventRevision++;
    if (event.replayed) this.view.stats.replayed++;
    if (event.type === 'message.start') this.publish({ running: true, streaming: '' });
    if (event.type === 'message.delta') {
      this.view.stats.deltas++;
      const text = (event.payload as { text?: string } | undefined)?.text;
      this.publish({ streaming: this.view.streaming + (typeof text === 'string' ? text : ''), running: true });
    }
    if (event.type === 'message.complete') {
      this.view.stats.completions++;
      this.publish({ running: false });
      void this.refreshHistory(this.generation).catch(() => this.publish({ notice: '완료 이벤트 이후 이력 재조회가 필요해.' }));
    }
    if (event.type === 'error') this.publish({ notice: '서버 오류 이벤트를 받았어. 상태를 확인해줘.' });
  }

  async logout() {
    this.teardown();
    try {
      await this.auth?.logout();
      await SecureStore.deleteItemAsync(selectionKey);
    } catch (error) {
      // The auth owner is already signed out in memory; only a stored copy (credentials or the
      // selected session) may remain. Show the signed-out screen so the user can sign in or
      // retry, without the success notice.
      this.publish({ ...initialView, stats: { ...initialView.stats },
        notice: '저장된 로그인을 지우지 못했어. 다음 실행 때 다시 불러올 수 있으니 로그아웃을 한 번 더 해줘.' });
      throw error;
    }
    this.publish({ ...initialView, stats: { ...initialView.stats }, notice: '이 앱의 로컬 로그인을 지웠어. 서버 자격 철회와는 별개야.' });
  }
}
