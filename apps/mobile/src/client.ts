import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import { JsonRpcGatewayClient } from '../../../vendor/hermes-shared/src/json-rpc-gateway';
import type { GatewayEvent, SessionCreateResult, SessionResumeResult, SessionHistoryResult, TranscriptMessage } from '../../../vendor/hermes-shared/src/gateway-events';
import { ProbeAuth } from './auth';
import { readStableHistory } from './protocol';

export interface ProbeView {
  phase: string;
  connection: string;
  authenticated: boolean;
  session: boolean;
  messages: TranscriptMessage[];
  streaming: string;
  running: boolean;
  notice: string;
  stats: { opens: number; resumes: number; replayed: number; deltas: number; completions: number; background: number; unknownRequests: number };
}

export const initialView: ProbeView = {
  phase: '대기', connection: 'idle', authenticated: false, session: false,
  messages: [], streaming: '', running: false, notice: '',
  stats: { opens: 0, resumes: 0, replayed: 0, deltas: 0, completions: 0, background: 0, unknownRequests: 0 },
};

const selectionKey = 'kawaii-hermes-probe-session';

export class ClientProbe {
  private view: ProbeView = { ...initialView, stats: { ...initialView.stats } };
  private auth?: ProbeAuth;
  private profile = '';
  private runtimeId?: string;
  private storedId?: string;
  private ticket = '';
  private generation = 0;
  private eventRevision = 0;
  private foreground = true;
  private connecting?: Promise<void>;
  private resumeRequested = false;
  private client = new JsonRpcGatewayClient({
    requestIdPrefix: `${Platform.OS}-probe-${Date.now()}`,
    socketFactory: url => new WebSocket(url, ['hermes-gateway-v1', `hermes-gateway-ticket.${this.ticket}`]),
    onUnhandledRequest: () => {
      this.view.stats.unknownRequests++;
      this.publish({ notice: '검증 범위 밖 server request가 도착했어. 공식 client 기본 응답을 사용했으며 PC 동시 사용 인수는 별도야.' });
    },
  });

  constructor(private changed: (view: ProbeView) => void) {
    this.client.onState(connection => {
      if (connection === 'open') this.view.stats.opens++;
      this.publish({ connection });
    });
    this.client.onEvent(event => this.onEvent(event));
  }

  private publish(change: Partial<ProbeView> = {}) {
    this.view = { ...this.view, ...change, stats: { ...this.view.stats } };
    this.changed(this.view);
  }

  async signIn(baseUrl: string, profile: string, saved: boolean) {
    this.suspend(false);
    this.foreground = true;
    this.runtimeId = undefined;
    this.storedId = undefined;
    this.profile = profile.trim();
    this.auth = new ProbeAuth(baseUrl);
    this.publish({ phase: saved ? '저장 로그인 확인' : '공식 브라우저 로그인', authenticated: false,
      session: false, messages: [], streaming: '', running: false, notice: '' });
    if (saved) {
      if (!await this.auth.load()) throw new Error('이 서버에 저장된 로그인이 없어. 먼저 로그인해줘.');
    } else {
      await this.auth.login();
    }
    await this.auth.request('/api/auth/me');
    const raw = await SecureStore.getItemAsync(selectionKey);
    if (raw && saved) {
      const selected = JSON.parse(raw) as { baseUrl: string; profile: string; storedId: string };
      if (selected.baseUrl === this.auth.baseUrl && selected.profile === this.profile) this.storedId = selected.storedId;
    } else {
      await SecureStore.deleteItemAsync(selectionKey);
    }
    this.publish({ authenticated: true });
    await this.resume();
  }

  async resume(): Promise<void> {
    this.foreground = true;
    if (!this.auth || !this.view.authenticated) return;
    if (this.connecting) {
      this.resumeRequested = true;
      return this.connecting;
    }
    const generation = ++this.generation;
    const current = () => generation === this.generation && this.foreground;
    const task = (async () => {
      this.publish({ phase: '연결·복원 중', notice: '' });
      const ticket = await this.auth!.request<{ ticket: string }>('/api/auth/ws-ticket', { method: 'POST' });
      if (!current()) return;
      if (!ticket.ticket) throw new Error('서버가 WebSocket ticket을 반환하지 않았어.');
      this.ticket = ticket.ticket;
      const url = new URL(this.auth!.baseUrl.replace(/^https:/, 'wss:') + '/api/ws');
      if (this.profile) url.searchParams.set('profile', this.profile);
      await this.client.connect(url.toString());
      this.ticket = '';
      if (!current()) return;
      if (this.runtimeId && (await this.client.sessionReplayBarrier(this.runtimeId)) === false) return;
      if (this.storedId) {
        const result = await this.client.request<SessionResumeResult>('session.resume', {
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
    })();
    this.connecting = task;
    try { await task; }
    finally {
      this.ticket = '';
      this.connecting = undefined;
      if (this.resumeRequested) {
        this.resumeRequested = false;
        if (this.foreground) void this.resume().catch(() => this.publish({ phase: '복원 실패', notice: '다시 연결해줘. 메시지는 자동 재전송하지 않아.' }));
      }
    }
  }

  private scope() { return this.profile ? { profile: this.profile } : {}; }

  async createSession() {
    if (!this.auth || this.view.phase !== '준비' || this.view.running) return;
    const generation = this.generation;
    const result = await this.client.request<SessionCreateResult>('session.create', {
      ...this.scope(), source: 'gui', title: `RN ${Platform.OS === 'ios' ? 'iOS' : 'Android'} client 검증`, close_on_disconnect: false,
      idempotency_key: `rn-probe-${Date.now()}-${Math.random().toString(16).slice(2)}`,
    });
    if (generation !== this.generation) return;
    this.runtimeId = result.session_id;
    this.storedId = result.stored_session_id;
    await SecureStore.setItemAsync(selectionKey, JSON.stringify({ baseUrl: this.auth.baseUrl,
      profile: this.profile, storedId: this.storedId }));
    this.publish({ session: true, messages: result.messages, streaming: '', running: false });
  }

  async send(text: string) {
    if (!this.runtimeId || this.view.phase !== '준비' || this.view.running || !text.trim()) return;
    this.publish({ running: true, streaming: '', notice: '' });
    try {
      await this.client.request('prompt.submit', { session_id: this.runtimeId, ...this.scope(), text, surface: 'gui' });
      await this.refreshHistory(this.generation);
    } catch {
      this.publish({ notice: '전송 결과를 확인하지 못했어. 자동 재전송하지 않으니 복원 후 이력을 확인해줘.' });
      throw new Error('전송 결과 미확인');
    }
  }

  private async refreshHistory(generation: number) {
    const runtimeId = this.runtimeId;
    if (!runtimeId) return;
    const result = await readStableHistory({
      current: () => generation === this.generation && this.foreground && runtimeId === this.runtimeId,
      revision: () => this.eventRevision,
      barrier: () => this.client.sessionReplayBarrier(runtimeId),
      read: () => this.client.request<SessionHistoryResult>('session.history', { session_id: runtimeId, ...this.scope() }),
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

  suspend(count = true) {
    this.foreground = false;
    this.generation++;
    this.client.close();
    if (count && this.view.authenticated) this.view.stats.background++;
    this.publish({ phase: '백그라운드·연결 닫힘' });
  }

  async logout() {
    this.suspend(false);
    await this.auth?.logout();
    await SecureStore.deleteItemAsync(selectionKey);
    this.runtimeId = undefined;
    this.storedId = undefined;
    this.publish({ ...initialView, stats: { ...initialView.stats }, notice: '이 검증 앱의 로컬 로그인을 지웠어. 서버 자격 철회와는 별개야.' });
  }
}
