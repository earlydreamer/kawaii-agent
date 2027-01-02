/**
 * 모바일 세션 레지스트리: 인증 하나와 WS 연결 하나 위에서 여러 세션을 storedId로 추적하고,
 * 이벤트를 event.session_id(runtime id)로 해당 세션에만 반영한다. 화면은 이 클래스만 소비한다.
 * 마지막 서버·프로필과 추적 세션은 `persisted.ts`에 저장하고, 같은 스코프로 로그인할 때만 다시 연다.
 */
import * as SecureStore from 'expo-secure-store';
import type { GatewayEvent, SessionCreateResult } from '../../../../../vendor/hermes-shared/src/gateway-events';
import { APPROVAL_RESPOND_TIMEOUT_MS } from '../../../../../vendor/hermes-shared/src/json-rpc-gateway';
import { GatewayReauthRequiredError } from '../../../../../vendor/hermes-shared/src/websocket-url';
import { buildCanonicalCreateParams, CanonicalFenceStore } from '../../../../../src/shared/canonical-protocol';
import { gatewayBase } from '../../protocol';
import { AuthOwner, HttpError } from '../auth/auth-owner';
import { systemLoginBrowser } from '../auth/login-browser';
import type { ServerRequest } from '../../../../../vendor/hermes-shared/src/json-rpc-channel';
import { ConnectionOwner, type LinkState } from '../connection/connection-owner';
import { ActivityLog, type ActivityEntry } from '../activity/activity-log';
import type { Attachment } from '../attachments/attachment';
import { imageJournal } from '../attachments/image-journal';
import { extractImageRefs } from '../../../../../src/shared/image-references';
import { sessionFileLinks } from '../../../../../src/shared/session-file-links';
import { parseGatewaySessionList } from '../../../../../src/shared/session-list';
import type { FileAccess } from '../attachments/file-preview';
import { type PendingRequest, RequestBook } from '../requests/request-book';
import { type ApprovalChoice, approvalResult, canonicalClarifyAnswer, clarifyResult, type ParsedRequest, parseServerRequest } from '../requests/server-request';
import { approvalCopy, normalizeApprovalInclude } from '../requests/approval-target';
import { CronAuthority } from './cron-authority';
import { clearScope, loadScope, type SessionScope, saveScope } from './persisted';
import { parseCurrentProfile } from './profile-resolve';
import { type PendingImages, type SendResult, type SessionHints, SessionState, type SessionHost, type SessionSnapshot } from './session-state';

export type { SessionSnapshot } from './session-state';

/**
 * signIn 방식. 'saved'는 앱을 열 때의 자동 연결로 저장된 로그인만 쓰고 브라우저를 열지 않는다.
 * 'login'은 사용자가 누른 로그인으로, 저장된 로그인을 먼저 쓰고 없거나 서버가 거절했을 때만 브라우저 로그인으로 넘어간다.
 */
export type SignInMode = 'saved' | 'login';

/** 대기 요청 한 건과 그 세션의 표시용 값. 세션을 찾지 못하면 storedId·title이 없다. */
export interface RequestView extends PendingRequest {
  storedId?: string;
  title?: string;
}

/** 응답 시점에 기대하는 요청 수명과 소유자. */
export interface ExpectedRequestTarget {
  seq?: number;
  owner?: string;
}

export interface RegistrySnapshot {
  auth: { phase: string; signingIn: boolean; authenticated: boolean; notice: string };
  connection: LinkState;
  warning: boolean;
  generation: number;
  /** 프로필 확인이 바뀌면 이미지 조회 실패 캐시도 새로 만든다. */
  fileProfileRevision: number;
  focused?: string;
  sessions: Record<string, SessionSnapshot>;
  /** 허용·질문 대기 요청, 오래된 것부터. */
  requests: RequestView[];
  /** 이 앱이 연결된 동안 받은 최근 활동, 최신 먼저. */
  activity: ActivityEntry[];
}

/** 알림에 필요한 식별자만 내보낸다. 명령·질문·서버 응답 본문은 전달하지 않는다. */
export type RegistryNotice = { kind: 'request'; storedId: string; wireId: string }
  | { kind: 'complete' | 'error'; storedId: string };

/** 활동 기록용 요청 문구. 승인은 명령(폴더·사이트는 대상), 질문은 첫 질문을 120자까지 쓴다. */
function requestDetail(entry: ParsedRequest): string {
  if (entry.kind === 'approval' && entry.target) return approvalCopy(entry.target).detail.slice(0, 120);
  if (entry.kind === 'approval' && (entry.approvalKind === 'schedule' || entry.approvalKind === 'schedule_edit' || entry.approvalKind === 'spend')) {
    return (entry.description || entry.command || approvalCopy(undefined, entry.approvalKind).detail).slice(0, 120);
  }
  if (entry.kind === 'approval') return entry.command ? entry.command.slice(0, 120) : approvalCopy().detail;
  const first = entry.questions[0]?.question;
  return first ? first.slice(0, 120) : '질문';
}

/** 마지막 연결 스코프 저장소. 테스트는 메모리 구현을 주입한다. */
export interface ScopeStorage {
  load(): Promise<SessionScope | null>;
  save(scope: SessionScope): Promise<void>;
  clear(): Promise<void>;
}

export interface RegistryDeps {
  auth(baseUrl: string): AuthOwner;
  link(auth: AuthOwner): ConnectionOwner;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  scope?: ScopeStorage;
}

const defaultScope: ScopeStorage = { load: loadScope, save: saveScope, clear: clearScope };

// One AuthOwner per server for the whole process, like Desktop's single coordinator.
const authOwners = new Map<string, AuthOwner>();

const defaultDeps: RegistryDeps = {
  auth: baseUrl => {
    const key = gatewayBase(baseUrl);
    let owner = authOwners.get(key);
    if (!owner) authOwners.set(key, owner = new AuthOwner(key, systemLoginBrowser));
    return owner;
  },
  link: auth => new ConnectionOwner(auth),
};

const initialAuth = { phase: '대기', signingIn: false, authenticated: false, notice: '' };
const notConnected = '연결이 열려 있지 않아요.';
const legacySelectionKey = 'kawaii-hermes-probe-session';

export class SessionRegistry {
  private auth?: AuthOwner;
  private observedCredentialOwner: string | null = null;
  get credentialOwner(): string | null {
    const owner = this.auth?.notificationOwner ?? null;
    return owner && owner === this.observedCredentialOwner ? owner : null;
  }
  get notificationOwner(): string | null { return this.authState.authenticated ? this.credentialOwner : null; }
  private link?: ConnectionOwner;
  private profile = '';
  private generation = 0;
  private signInRun = 0;
  private inForeground = true;
  private visible = true;
  private viewVersion = 0;
  private transcriptProfile = '';
  // 자동 재확인 중에도 같은 인증·대화의 기존 파일 접근 범위를 유지한다.
  private fileProfileRechecking = false;
  private fileProfileBeforeRecheck = '';
  private fileProfileRevision = 0;
  private changeEvents = false;
  private pollKey = '';
  private listPoll?: ReturnType<typeof setInterval>;
  private tailPoll?: ReturnType<typeof setInterval>;
  private authState = { ...initialAuth };
  private connection: LinkState = 'idle';
  private warning = false;
  private focused?: string;
  private watchId?: string;
  private watchCreate?: Promise<string>;
  private readonly states = new Map<string, SessionState>();
  /** 동일 앱 수명에서 endpoint·프로필별 미확인 이미지 큐를 복원한다. */
  private readonly pendingImages = new Map<string, Map<string, PendingImages>>();
  private readonly listeners = new Set<() => void>();
  private readonly noticeListeners = new Set<(notice: RegistryNotice) => void>();
  private detach: (() => void)[] = [];
  private readonly cron: CronAuthority;
  private readonly fences = new CanonicalFenceStore();
  private readonly requests: RequestBook;
  private readonly activityLog: ActivityLog;
  private readonly host: SessionHost;
  private readonly store: ScopeStorage;
  /** 저장 대상 스코프. 로그인이 끝나 복원 판정이 끝난 뒤에만 채운다. */
  private scopeKey?: { baseUrl: string; profile: string };
  private scopeReady = false;
  private savedScope = '';
  private readonly rememberedProfiles = new Map<string, Array<{ id: string; source?: string }>>();
  private suppressPublish = false;
  private switchingCandidate?: ConnectionOwner;

  constructor(private readonly changed: (snap: RegistrySnapshot) => void, private readonly deps: RegistryDeps = defaultDeps) {
    this.store = deps.scope ?? defaultScope;
    this.cron = new CronAuthority({
      detail: (id, profile) => this.rest(`/api/sessions/${encodeURIComponent(id)}?profile=${encodeURIComponent(profile)}`),
      generation: () => this.generation,
    });
    this.requests = new RequestBook({ now: () => (this.deps.now ?? Date.now)(), changed: () => this.publish() });
    this.activityLog = new ActivityLog({ now: () => (this.deps.now ?? Date.now)(), changed: () => this.publish() });
    this.host = {
      client: () => (this.authState.authenticated && this.link?.state === 'open' ? this.link.client : undefined),
      scope: () => (this.profile ? { profile: this.profile } : {}),
      generation: () => this.generation,
      rest: path => this.rest(path),
      cron: this.cron,
      now: () => (this.deps.now ?? Date.now)(),
      sleep: ms => (this.deps.sleep ?? (wait => new Promise<void>(resolve => setTimeout(resolve, wait))))(ms),
      changed: () => this.publish(),
      activity: entry => this.activityLog.add(entry),
      rebindActivityTurn: (key, turn) => this.activityLog.rebindTurn(key, turn),
      ended: state => this.onEnded(state),
      completeNotice: (state, status) => { if (state.wantsResume) this.notice({ kind: status, storedId: state.storedId }); },
      focused: () => this.focused,
      authenticated: () => this.authState.authenticated,
      visible: () => this.visible,
      viewVersion: () => this.viewVersion,
      transcriptProfile: () => this.transcriptProfile,
      retained: id => this.watchId === id,
      requests: {
        mark: () => this.requests.mark(),
        reconcile: (runtimeId, openIds, mark) => { this.logEnded(this.requests.reconcile(runtimeId, openIds, mark)); },
        reconcilePrompts: (runtimeId, prompts) => { this.logEnded(this.requests.reconcilePrompts(runtimeId, prompts, this.generation)); },
        addPrompt: parsed => {
          const owner = [...this.states.values()].find(state => state.runtimeId === parsed.runtimeSessionId);
          const tracked = !!owner?.wantsResume;
          const alreadyKnown = this.requests.list().some(item => item.wireId === parsed.wireId);
          const added = this.requests.addPrompt(parsed, this.generation);
          if (added) {
            if (owner?.retrackForRequest()) this.publish();
            if (owner && tracked && !alreadyKnown) this.notice({ kind: 'request', storedId: owner.storedId, wireId: parsed.wireId });
          }
          return added;
        },
        settlePrompt: (wireId, kind, runtimeId) => {
          const removed = this.requests.settlePrompt(wireId, kind, runtimeId);
          if (removed) this.logEnded([removed]);
        },
        has: runtimeId => this.requests.list().some(entry => entry.runtimeSessionId === runtimeId),
      },
      wireMode: () => this.link?.wireMode ?? 'legacy',
      waitReady: () => this.link?.waitForReady() ?? Promise.resolve(),
      ensureExplicitAttachments: () => this.link?.ensureExplicitAttachments() ?? Promise.reject(new Error(notConnected)),
      fences: this.fences,
      pendingImages: () => {
        const key = JSON.stringify([this.auth?.baseUrl ?? '', this.profile]);
        let scoped = this.pendingImages.get(key);
        if (!scoped) this.pendingImages.set(key, scoped = new Map());
        return scoped;
      },
      imageScope: () => ({ baseUrl: this.auth?.baseUrl ?? '', profile: this.profile }),
      imageJournal,
    };
  }

  /** 추적 중인 세션 id. 저장 스코프가 이 목록을 저장한다. 거절·읽기 전용·해제된 세션은 제외한다. */
  get tracked(): string[] {
    return [...this.states.values()].filter(state => state.wantsResume).map(state => state.storedId);
  }

  get rest(): (path: string) => Promise<unknown> {
    return path => {
      if (!this.auth) return Promise.reject(new Error('로그인이 필요해요.'));
      return this.auth.request(path);
    };
  }

  /** 설정의 REST mutation도 호출 전후 같은 인증 소유자인지 확인한다. */
  async messagingRequest(path: string, init?: RequestInit): Promise<unknown> {
    const auth = this.auth;
    const run = this.signInRun;
    if (!auth || !this.authState.authenticated) throw new Error('로그인이 필요해요.');
    const result = await auth.request(path, init);
    if (auth !== this.auth || run !== this.signInRun || !this.authState.authenticated) throw new Error('연결 범위가 바뀌었어요.');
    return result;
  }

  onNotice(listener: (notice: RegistryNotice) => void): () => void {
    this.noticeListeners.add(listener);
    return () => { this.noticeListeners.delete(listener); };
  }

  private notice(value: RegistryNotice) { for (const listener of this.noticeListeners) listener(value); }

  get ws(): (method: string, params: object) => Promise<unknown> {
    return async (method, params) => {
      const link = this.link;
      if (!link || !this.host.client()) throw new Error(notConnected);
      const generation = this.generation;
      await link.waitForReady();
      const client = this.host.client();
      if (!client || generation !== this.generation || this.link !== link) throw new Error(notConnected);
      return client.request(method, params as Record<string, unknown>);
    };
  }

  private snapshot(): RegistrySnapshot {
    const sessions: Record<string, SessionSnapshot> = {};
    for (const [id, state] of this.states) sessions[id] = state.snapshot;
    const requests = this.requests.list().map((entry): RequestView => {
      const state = [...this.states.values()].find(candidate => candidate.runtimeId === entry.runtimeSessionId);
      return { ...entry, ...(state ? { storedId: state.storedId, ...(state.snapshot.title ? { title: state.snapshot.title } : {}) } : {}) };
    });
    return { auth: { ...this.authState }, connection: this.connection, warning: this.warning,
      generation: this.generation, fileProfileRevision: this.fileProfileRevision, focused: this.focused, sessions, requests, activity: this.activityLog.list() };
  }

  /** 서버가 요청을 내려 끝난 항목을 활동에 남긴다. 대조·취소 경로에서만 부른다(dropStale는 남기지 않는다). */
  private logEnded(removed: PendingRequest[]) {
    for (const entry of removed) {
      this.activityLog.add({ key: `ended:${entry.wireId}:${this.generation}`, kind: 'request.ended',
        runtimeSessionId: entry.runtimeSessionId, detail: requestDetail(entry) });
    }
  }

  private publish() {
    if (this.suppressPublish) return;
    this.changed(this.snapshot());
    this.persistScope();
    this.syncPolling();
  }

  /** 상시 연결은 그대로 유지하면서 화면에서만 필요한 동기화를 멈춘다. */
  setVisible(visible: boolean) {
    if (this.visible === visible) return;
    this.visible = visible;
    this.viewVersion++;
    if (!visible) this.switchingCandidate?.stop();
    this.syncPolling();
    if (visible && this.authState.authenticated && this.connection === 'open') {
      for (const listener of this.listeners) listener();
    }
  }

  /** 명시 프로필 또는 공식 active profile 확인 결과를 이력·파일 REST에 쓴다. */
  setTranscriptProfile(profile: string) {
    const next = profile.trim();
    if (this.profile && next !== this.profile) return;
    const previous = this.fileProfileRechecking ? this.fileProfileBeforeRecheck : this.transcriptProfile;
    let revisionChanged = false;
    if (this.fileProfileRechecking) {
      // 실패·빈 응답도 확인 종료다. 이름이 바뀌면 이전 접근을 되살리지 않는다.
      if (next !== previous) { this.fileProfileRevision++; revisionChanged = true; }
      this.fileProfileRechecking = false;
      this.fileProfileBeforeRecheck = '';
    } else if (next !== previous) { this.fileProfileRevision++; revisionChanged = true; }
    const profileChanged = this.transcriptProfile !== next;
    if (!profileChanged) {
      if (revisionChanged) this.publish();
      return;
    }
    // REST 판정의 캐시는 이 프로필에만 유효하다. 진행 중인 조회도 reset의 revision 검사에서 폐기된다.
    this.cron.reset();
    this.transcriptProfile = next;
    this.viewVersion++;
    if (revisionChanged) this.publish();
    else this.syncPolling();
  }

  /** 빈 프로필 연결의 현재 프로필을 다시 읽는 동안 새 이력 조회는 보류한다. */
  beginTranscriptProfileRecheck() {
    if (this.profile) return;
    if (!this.fileProfileRechecking) {
      this.fileProfileRechecking = true;
      this.fileProfileBeforeRecheck = this.transcriptProfile;
    }
    if (!this.transcriptProfile) return;
    this.cron.reset();
    this.transcriptProfile = '';
    this.viewVersion++;
    this.syncPolling();
  }

  private syncPolling() {
    const state = this.focused ? this.states.get(this.focused) : undefined;
    const active = this.visible && this.authState.authenticated && this.connection === 'open';
    const telegram = active && !!state?.wantsResume && state.isTelegram
      && !!this.transcriptProfile;
    const key = JSON.stringify([active, this.generation, this.changeEvents, telegram ? this.focused : null,
      telegram ? state?.runtimeId ?? null : null, this.transcriptProfile]);
    if (key === this.pollKey) return;
    this.pollKey = key;
    if (this.listPoll) clearInterval(this.listPoll);
    if (this.tailPoll) clearInterval(this.tailPoll);
    this.listPoll = undefined;
    this.tailPoll = undefined;
    if (active && !this.changeEvents) this.listPoll = setInterval(() => {
      if (this.visible && this.connection === 'open') for (const listener of this.listeners) listener();
    }, 10_000);
    if (telegram && state) {
      state.requestTelegramTail();
      this.tailPoll = setInterval(() => state.requestTelegramTail(), this.changeEvents ? 30_000 : 5_000);
    }
  }

  /** 추적 집합이나 focused가 바뀌었을 때만 쓴다. 복원 전·로그아웃 뒤에는 쓰지 않는다. */
  private persistScope() {
    if (!this.scopeKey || !this.scopeReady) return;
    const tracked = this.tracked;
    const next: SessionScope = {
      ...this.scopeKey,
      ...(this.focused && tracked.includes(this.focused) ? { focused: this.focused } : {}),
      tracked: tracked.map(id => {
        const source = this.states.get(id)?.snapshot.source;
        return source ? { id, source } : { id };
      }),
    };
    const json = JSON.stringify(next);
    if (json === this.savedScope) return;
    this.savedScope = json;
    this.store.save(next).catch(() => { if (this.savedScope === json) this.savedScope = ''; });
  }

  /** 같은 서버·프로필이면 저장된 추적을 storedSource 힌트와 함께 연다. 다르면 이전 값을 쓰지 않고 새 스코프로 덮어쓴다. */
  private async restoreScope(run: number, baseUrl: string, profile: string): Promise<void> {
    const saved = await this.store.load().catch(() => null);
    if (run !== this.signInRun) return;
    this.scopeKey = { baseUrl, profile };
    if (saved && saved.baseUrl === baseUrl && saved.profile === profile) {
      const refs = saved.tracked.filter((ref, index, all) => all.findIndex(other => other.id === ref.id) === index);
      // 열기 실패는 그 세션의 notice로 남고 로그인은 실패시키지 않는다.
      // focused는 되살리지 않는다: 화면이 그 세션으로 가지 않으면 추적이 영영 남기 때문이다.
      await Promise.all(refs.map(ref => this.openState(ref.id, { storedSource: ref.source }).catch(() => undefined)));
      if (run !== this.signInRun) return;
    }
    this.scopeReady = true;
    this.savedScope = '';
    this.publish();
  }

  private setAuth(patch: Partial<typeof initialAuth>) {
    this.authState = { ...this.authState, ...patch };
    this.publish();
  }

  /** 연결 세대가 바뀌면 cron 판정과 진행 중 확인을 버린다. */
  private newGeneration(reset: boolean) {
    this.generation++;
    if (reset) this.cron.reset();
  }

  private teardown(preserveProfiles = false) {
    this.switchingCandidate?.stop();
    this.switchingCandidate = undefined;
    this.newGeneration(true);
    this.observedCredentialOwner = null;
    this.signInRun++;
    for (const off of this.detach) off();
    this.detach = [];
    this.link?.stop();
    this.link = undefined;
    for (const state of this.states.values()) state.detached = true;
    this.states.clear();
    this.focused = undefined;
    this.viewVersion++;
    this.transcriptProfile = '';
    this.fileProfileRechecking = false;
    this.fileProfileBeforeRecheck = '';
    this.fileProfileRevision++;
    this.changeEvents = false;
    this.watchId = undefined;
    this.watchCreate = undefined;
    this.scopeKey = undefined;
    this.scopeReady = false;
    this.savedScope = '';
    this.requests.clear();
    this.fences.clear();
    this.activityLog.clear();
    if (this.listPoll) clearInterval(this.listPoll);
    if (this.tailPoll) clearInterval(this.tailPoll);
    this.listPoll = undefined;
    this.tailPoll = undefined;
    this.pollKey = '';
    if (!preserveProfiles) this.rememberedProfiles.clear();
  }

  private observeAuth(auth: AuthOwner) {
    this.detach.push(auth.onState(state => {
      if (state === 'reauth-required') {
        this.newGeneration(false);
        this.authState = { ...this.authState, signingIn: false, phase: '다시 로그인 필요', authenticated: false, notice: '로그인이 만료됐어요. 다시 로그인해주세요.' };
        this.requests.newGeneration(this.generation);
        // REST 인증이 만료돼도 기존 WebSocket은 서버에서 자동으로 닫히지 않을 수 있다.
        this.link?.stop();
        this.publish();
      } else this.setAuth({ signingIn: state === 'signing-in' });
    }));
  }

  private workingSessionCount(): number {
    let count = 0;
    for (const state of this.states.values()) {
      if (state.snapshot.running) count++;
    }
    return count;
  }

  /** 기존 인증 소유자를 재사용해 새 연결을 시험하고, 성공한 뒤에만 현재 범위를 바꾼다. */
  async switchProfile(profile: string, commit: () => void): Promise<void> {
    const next = profile.trim();
    const auth = this.auth;
    const oldLink = this.link;
    const owner = this.credentialOwner;
    const generation = this.generation;
    const run = this.signInRun;
    const viewVersion = this.viewVersion;
    if (!auth || !oldLink || !owner || !this.authState.authenticated || oldLink.state !== 'open' || !this.visible || !this.inForeground) throw new Error('앱을 열고 서버 연결을 확인한 뒤 다시 시도해주세요.');
    if (next === this.profile) return;
    if (this.switchingCandidate) throw new Error('프로필 연결을 이미 확인하고 있어요.');
    const candidate = this.deps.link(auth);
    this.switchingCandidate = candidate;
    // 시험 연결은 아직 어느 세션도 소유하지 않는다. 후보 연결의 대기 요청에 기본 거절을 보내지 않는다.
    candidate.setRequestHandler(request => request.method === 'approval' || request.method === 'clarify');
    const valid = () => this.auth === auth && this.link === oldLink && this.signInRun === run
      && this.generation === generation && this.credentialOwner === owner && this.authState.authenticated && oldLink.state === 'open'
      && this.visible && this.inForeground && this.viewVersion === viewVersion;
    let adopted = false;
    try {
      await candidate.start();
      if (!valid() || candidate.state !== 'open') throw new Error('연결이 바뀌었어요. 다시 시도해주세요.');
      await candidate.waitForReady();
      if (!valid() || candidate.state !== 'open') throw new Error('연결이 바뀌었어요. 다시 시도해주세요.');
      parseGatewaySessionList(await candidate.client.request('session.list', { ...(next ? { profile: next } : {}), limit: 1, include_hidden: false }));
      if (!valid() || candidate.state !== 'open') throw new Error('연결이 바뀌었어요. 다시 시도해주세요.');
      const oldRefs = this.tracked.map(id => {
        const source = this.states.get(id)?.snapshot.source;
        return source ? { id, source } : { id };
      });
      const refs = this.rememberedProfiles.get(next) ?? [];
      this.suppressPublish = true;
      try {
        // 변경은 한 JS 턴에서 이뤄져 늦은 create 결과가 새 프로필의 초안에 들어갈 수 없다.
        commit();
        this.rememberedProfiles.set(this.profile, oldRefs);
        this.switchingCandidate = undefined;
        this.teardown(true);
        this.auth = auth;
        this.observedCredentialOwner = owner;
        this.profile = next;
        this.transcriptProfile = next;
        this.link = candidate;
        this.changeEvents = candidate.changeEvents;
        this.connection = 'open';
        this.warning = false;
        this.scopeKey = { baseUrl: auth.baseUrl, profile: next };
        this.scopeReady = true;
        this.savedScope = '';
        this.observeAuth(auth);
        candidate.setWorkingSessionCount?.(() => this.workingSessionCount());
        candidate.setRequestHandler(request => this.onRequest(candidate, request));
        this.detach.push(
          candidate.onState((state, warning) => this.onLink(state, warning)),
          candidate.client.onEvent(event => {
            if (this.authState.authenticated && this.link === candidate && candidate.state === 'open') this.onEvent(event);
          }),
        );
        adopted = true;
      } finally { this.suppressPublish = false; }
      this.setAuth({ phase: '준비', authenticated: true, notice: '' });
      void Promise.all(refs.map(ref => this.openState(ref.id, { storedSource: ref.source }).catch(() => undefined)));
    } finally {
      if (this.switchingCandidate === candidate) this.switchingCandidate = undefined;
      if (!adopted) candidate.stop();
    }
  }

  async signIn(baseUrl: string, profile: string, mode: SignInMode): Promise<void> {
    this.teardown();
    const run = this.signInRun;
    const checkCurrent = () => { if (run !== this.signInRun) throw new Error('이전 로그인 진행은 폐기했어요.'); };
    this.profile = profile.trim();
    this.transcriptProfile = this.profile;
    const auth = this.deps.auth(baseUrl);
    this.auth = auth;
    this.connection = 'idle';
    this.warning = false;
    // The cancel button follows the auth state, not the phase: a background trip during the browser login must not hide it.
    this.observeAuth(auth);
    this.setAuth({ phase: '저장 로그인 확인', authenticated: false, notice: '' });
    // 브라우저로 넘어가는 경우는 둘뿐이다: 이 서버에 저장된 로그인이 없거나, 서버가 저장된 토큰을 확정 거절(reauth)했다.
    // 네트워크 오류·timeout·5xx·서버 주소 오류는 그대로 던져 설정 화면이 이유를 보이게 한다.
    let needsBrowser = false;
    let notice = '';
    if (!await auth.loadSaved()) {
      if (mode === 'saved') throw new Error('이 서버에 저장된 로그인이 없어요. 먼저 로그인해주세요.');
      needsBrowser = true;
    } else {
      checkCurrent();
      this.observedCredentialOwner = auth.notificationOwner;
      try {
        await auth.request('/api/auth/me');
      } catch (error) {
        if (mode !== 'login' || !(error instanceof GatewayReauthRequiredError)) throw error;
        needsBrowser = true;
        notice = '저장된 로그인이 만료돼서 다시 로그인할게요.';
      }
    }
    checkCurrent();
    if (needsBrowser) {
      this.setAuth({ phase: '공식 브라우저 로그인', authenticated: false, notice });
      await auth.login();
      checkCurrent();
      this.observedCredentialOwner = auth.notificationOwner;
      await auth.request('/api/auth/me');
    }
    checkCurrent();
    // 단일 세션 검증판이 남긴 선택 키는 더 쓰지 않는다.
    await SecureStore.deleteItemAsync(legacySelectionKey).catch(() => undefined);
    checkCurrent();
    const link = this.deps.link(auth);
    this.link = link;
    link.setWorkingSessionCount?.(() => this.workingSessionCount());
    link.setRequestHandler(request => this.onRequest(link, request));
    this.detach.push(
      link.onState((state, warning) => this.onLink(state, warning)),
      link.client.onEvent(event => {
        if (this.authState.authenticated && this.link === link && link.state === 'open') this.onEvent(event);
      }),
    );
    this.setAuth({ authenticated: true });
    await this.restoreScope(run, gatewayBase(baseUrl), this.profile);
    // A failed first dial is not a failed sign-in: the link keeps redialing and shows its own state.
    if (this.inForeground) await link.start().catch(() => undefined);
  }

  cancelLogin() { this.auth?.cancelLogin(); }

  /** Verification builds only: drive the real refresh paths for manual refresh verification. */
  async debugAuth(action: 'refresh' | 'corrupt'): Promise<void> {
    if (!this.auth) return;
    if (action === 'refresh') {
      await this.auth.debugForceRefresh();
      this.setAuth({ notice: '[검증] 강제 refresh를 마쳤어요.' });
    } else {
      await this.auth.debugCorruptRefreshToken();
      this.setAuth({ notice: '[검증] refresh token을 무효로 바꿨어요. 다시 연결하면 재로그인이 필요해요.' });
    }
  }

  private onLink(state: LinkState, warning: boolean) {
    this.connection = state;
    if (state === 'open') {
      this.fences.clearConnectionState();
      this.changeEvents = false;
      this.warning = false;
      this.newGeneration(true);
      this.requests.newGeneration(this.generation);
      this.setAuth({ phase: '연결·복원 중', notice: '' });
      void this.restoreAll();
    } else if (state === 'reconnecting') {
      this.fences.clearConnectionState();
      this.changeEvents = false;
      this.newGeneration(false);
      this.warning = warning;
      const startingNotice = this.link?.gatewayStarting ? 'Hermes 게이트웨이를 시작하는 중이에요. 잠시만 기다려주세요.' : '';
      this.setAuth({ phase: '다시 연결 중', ...(startingNotice ? { notice: startingNotice } : {}) });
    } else if (state === 'connecting') {
      this.setAuth({ phase: '연결·복원 중' });
    } else {
      this.publish();
    }
  }

  /** After every (re)open: restore every tracked session (resume + history); each reports its own failure. */
  private async restoreAll(): Promise<void> {
    const generation = this.generation;
    const link = this.link;
    if (link) {
      await link.waitForReady();
      if (generation !== this.generation || this.link !== link) return;
      this.changeEvents = link.changeEvents;
      this.syncPolling();
    }
    await Promise.all([...this.states.values()].map(state => state.restore()));
    if (generation !== this.generation) return;
    // 추적 상태가 없는 세션의 stale 요청은 다시 전달될 길이 없으니 내린다.
    this.requests.dropStale(new Set([...this.states.values()].flatMap(state => (state.wantsResume && state.runtimeId ? [state.runtimeId] : []))));
    this.setAuth({ phase: '준비' });
  }

  /** approval·clarify만 받는다. 형태가 틀리면 -32602, 그 밖의 method는 false로 돌려 공식 기본값(-32601)에 맡긴다. */
  private onRequest(link: ConnectionOwner, request: ServerRequest): boolean {
    if (request.method !== 'approval' && request.method !== 'clarify') return false;
    // 끊어진 연결의 지연 프레임에 거절을 보내면 서버 요청 자체를 끝낼 수 있다.
    if (!this.authState.authenticated || this.link !== link || link.state !== 'open') return true;
    const parsed = parseServerRequest(request.id, request.method, request.params);
    if (!parsed) {
      request.fail(-32602, 'Unsupported or invalid server request');
      return true;
    }
    const owner = [...this.states.values()].find(state => state.runtimeId === parsed.runtimeSessionId);
    const tracked = !!owner?.wantsResume;
    const alreadyKnown = this.requests.list().some(item => item.wireId === parsed.wireId);
    if (this.requests.add(request, parsed, this.generation)) {
      if (owner?.retrackForRequest()) this.publish();
      if (owner && tracked && !alreadyKnown) this.notice({ kind: 'request', storedId: owner.storedId, wireId: parsed.wireId });
    }
    return true;
  }

  private onEvent(event: GatewayEvent) {
    if (event.type === 'gateway.ready') {
      const payload = event.payload && typeof event.payload === 'object' ? event.payload as Record<string, unknown> : {};
      this.changeEvents = payload.change_events === true;
      this.syncPolling();
      return;
    }
    if (event.type === 'sessions.changed') {
      const profile = typeof event.profile === 'string' ? event.profile.trim() : '';
      if (!this.visible || !this.authState.authenticated || this.connection !== 'open'
        || (profile && profile !== this.transcriptProfile)) return;
      for (const listener of this.listeners) listener();
      if (this.focused) this.states.get(this.focused)?.requestTelegramTail();
      return;
    }
    if (event.type === 'session.replay_gap') {
      const owner = [...this.states.values()].find(state => state.runtimeId === event.session_id);
      if (owner) owner.onReplayGap();
      return;
    }
    const payload = event.payload && typeof event.payload === 'object' ? event.payload as Record<string, unknown> : {};
    if (event.type === 'message.complete') {
      const owner = [...this.states.values()].find(state => state.runtimeId === event.session_id && state.wantsResume);
      const status = typeof payload.status === 'string' && payload.status ? payload.status : 'complete';
      if (owner?.isCurrentCompleteEvent(event) && (status === 'complete' || status === 'error')) {
        this.notice({ kind: status, storedId: owner.storedId });
      }
    }
    if (event.type === 'request.cancel' && event.session_id) {
      if (typeof payload.id === 'string' && typeof payload.method === 'string') {
        const removed = this.requests.cancel(payload.id, payload.method, event.session_id);
        if (removed) this.logEnded([removed]);
      }
    } else if (event.type === 'approval.cancelled') {
      const payloadSessionId = typeof payload.session_id === 'string' ? payload.session_id : '';
      const payloadStoredId = typeof payload.stored_session_id === 'string' ? payload.stored_session_id : '';
      const targetRuntimeId = event.session_id
        || payloadSessionId
        || (payloadStoredId ? this.states.get(payloadStoredId)?.runtimeId ?? '' : '');
      if (targetRuntimeId) {
        const ids = Array.isArray(payload.request_ids) ? payload.request_ids.filter((id): id is string => typeof id === 'string') : [];
        this.logEnded(this.requests.cancelApprovals(targetRuntimeId, ids));
      }
    }
    for (const state of this.states.values()) state.receive(event);
  }

  private onEnded(state: SessionState) {
    for (const listener of this.listeners) listener();
    if (this.focused !== state.storedId && this.watchId !== state.storedId && !state.snapshot.running && !state.sending && !state.hasRequests() && this.states.get(state.storedId) === state) {
      state.release();
      this.publish();
    }
  }

  /** App returned to the foreground: reconnect only if the socket is not already open. */
  async foreground(): Promise<void> {
    this.inForeground = true;
    if (!this.link || !this.authState.authenticated || this.link.state === 'open') return;
    await this.link.start();
  }

  /** Explicit "reconnect and restore" from the user. */
  async reconnect(): Promise<void> {
    if (!this.link || !this.authState.authenticated) return;
    if (this.link.state === 'open') return this.restoreAll();
    await this.link.start();
  }

  suspend(count = true) {
    void count;
    this.inForeground = false;
    // Before sign-in completes (a browser login in progress) leave the phase and the login alone.
    if (!this.authState.authenticated) return;
    this.newGeneration(false);
    this.link?.stop();
    this.setAuth({ phase: '백그라운드·연결 닫힘' });
  }

  async open(storedId: string, hints: SessionHints = {}): Promise<void> {
    this.focused = storedId;
    this.viewVersion++;
    await this.openState(storedId, hints);
  }

  async retrySession(storedId: string): Promise<void> {
    const state = this.states.get(storedId);
    if (!state) return;
    if (state.snapshot.readOnly || !state.wantsResume) await state.open({});
    else await state.restore();
  }

  retryTelegramTail(storedId: string) { this.states.get(storedId)?.requestTelegramTail(); }

  private async openState(storedId: string, hints: SessionHints): Promise<void> {
    let state = this.states.get(storedId);
    if (!state) {
      state = new SessionState(storedId, this.host, hints);
      this.states.set(storedId, state);
    }
    this.publish();
    await state.open(hints);
  }

  async create(): Promise<string> {
    return this.createSession(true);
  }

  /** 워치 소유 세션은 폰 화면의 선택을 바꾸지 않는다. */
  async createWatch(): Promise<string> {
    if (this.watchCreate) return this.watchCreate;
    const pending = this.createSession(false);
    this.watchCreate = pending;
    try { return await pending; } finally { if (this.watchCreate === pending) this.watchCreate = undefined; }
  }

  private async createSession(focus: boolean): Promise<string> {
    const link = this.link;
    if (!link || !this.host.client()) throw new Error(notConnected);
    const generation = this.generation;
    await link.waitForReady();
    const client = this.host.client();
    if (!client || generation !== this.generation || this.link !== link) {
      throw new Error('연결이 바뀌어 새 세션을 열지 못했어요. 다시 시도해주세요.');
    }
    const params = link.wireMode === 'canonical'
      ? buildCanonicalCreateParams({ ...this.host.scope() })
      : {
          ...this.host.scope(), source: 'gui', close_on_disconnect: false,
          idempotency_key: `kawaii-mobile-${Date.now()}-${Math.random().toString(16).slice(2)}`,
        };
    const result = await client.request<SessionCreateResult>('session.create', params);
    if (generation !== this.generation) throw new Error('연결이 바뀌어 새 세션을 열지 못했어요. 다시 시도해주세요.');
    const state = new SessionState(result.stored_session_id, this.host);
    state.adoptCreated(result);
    this.states.set(result.stored_session_id, state);
    if (focus) this.focused = result.stored_session_id;
    else this.watchId = result.stored_session_id;
    this.publish();
    return result.stored_session_id;
  }

  async retainWatch(storedId: string): Promise<void> {
    this.watchId = storedId;
    await this.openState(storedId, { storedSource: 'gui' });
  }

  releaseWatch() {
    const id = this.watchId;
    this.watchId = undefined;
    const state = id ? this.states.get(id) : undefined;
    if (state && this.focused !== id && !state.snapshot.running && !state.sending && !state.hasRequests()) state.release();
    this.publish();
  }

  watchReady(storedId: string) { return this.watchId === storedId && this.states.get(storedId)?.available === true; }

  async send(storedId: string, text: string, attachments: Attachment[] = [], admitted?: () => boolean): Promise<SendResult> {
    return await this.states.get(storedId)?.send(text, attachments, admitted) ?? 'not-sent';
  }

  /** 자동 확인 실패도 빈 결과로 확정해 이전 파일 접근을 되살리지 않는다. */
  setFileProfile(profile: string) {
    this.setTranscriptProfile(profile);
  }

  /** 현재 선택된 세션의 사용자 이력에 있는 이미지 경로만 인증 조회한다. */
  async readHistoryImage(storedId: string, path: string): Promise<unknown> {
    const state = this.states.get(storedId);
    const auth = this.auth;
    const generation = this.generation;
    const profile = this.transcriptProfile;
    const revision = this.fileProfileRevision;
    const current = () => path.length > 0 && path.length <= 4096 && !/[\x00-\x1f]/.test(path)
      && !!state && !!auth && this.auth === auth && this.generation === generation && this.fileProfileRevision === revision && this.transcriptProfile === profile
      && this.focused === storedId && this.states.get(storedId) === state && this.authState.authenticated
      && state.snapshot.messages.some(message => {
        if (message.role !== 'user') return false;
        const raw = typeof message.text === 'string' && message.text.trim() ? message.text
          : typeof message.content === 'string' ? message.content : '';
        return extractImageRefs(raw).paths.includes(path);
      });
    if (!current()) throw new Error('현재 대화의 이미지가 아니에요.');
    const query = `path=${encodeURIComponent(path)}&session_id=${encodeURIComponent(storedId)}${profile ? `&profile=${encodeURIComponent(profile)}` : ''}`;
    const value = await auth!.request(`/api/fs/read-data-url?${query}`);
    if (!current()) throw new Error('이미지를 읽는 동안 대화나 연결이 바뀌었어요.');
    return value;
  }

  /** SAF 선택기가 앱을 백그라운드로 보내도 인증 소유자·세션·참조가 같으면 유효하다. */
  sessionFileAccess(storedId: string, path: string): FileAccess {
    const state = this.states.get(storedId);
    const auth = this.auth;
    const run = this.signInRun;
    const profile = this.transcriptProfile;
    const profileRevision = this.fileProfileRevision;
    const current = () => !!state && !!auth && this.auth === auth && this.signInRun === run
      && this.fileProfileRevision === profileRevision
      && (this.fileProfileRechecking ? this.fileProfileBeforeRecheck === profile : this.transcriptProfile === profile)
      && this.focused === storedId && this.states.get(storedId) === state && this.authState.authenticated
      && state.snapshot.messages.some(message => {
        if (message.role !== 'assistant') return false;
        const raw = typeof message.text === 'string' && message.text.trim() ? message.text
          : typeof message.content === 'string' ? message.content : '';
        return sessionFileLinks(raw).some(link => link.path === path);
      });
    const requireCurrent = () => { if (!current()) throw new Error('현재 대화가 참조한 파일이 아니에요.'); };
    requireCurrent();
    const query = `path=${encodeURIComponent(path)}&session_id=${encodeURIComponent(storedId)}${profile ? `&profile=${encodeURIComponent(profile)}` : ''}`;
    return {
      current,
      read: async () => {
        requireCurrent();
        const result = await auth!.request(`/api/fs/read-text?${query}`);
        requireCurrent();
        return result;
      },
      download: async signal => {
        requireCurrent();
        let result: Response;
        try { result = await auth!.requestFile(`/api/fs/download?${query}`, signal); }
        catch (error) {
          requireCurrent();
          // 404는 파일·소유권 부재일 수도 있다. 이전 서버의 경로 부재가 OpenAPI로 확인되고
          // 같은 시작 프로필의 일반 절대 경로일 때만 옛 관리 파일 경로를 쓴다.
          if (!(error instanceof HttpError) || error.statusCode !== 404 || signal.aborted || /^\/workspace(?:\/|$)/.test(path)) throw error;
          const schema = await auth!.request('/openapi.json');
          requireCurrent();
          const doc = schema && typeof schema === 'object' ? schema as Record<string, unknown> : {};
          const paths = doc.paths && typeof doc.paths === 'object' && !Array.isArray(doc.paths) ? doc.paths as Record<string, unknown> : null;
          const legacy = paths?.['/api/files/download'];
          const legacyGet = legacy && typeof legacy === 'object' && 'get' in legacy;
          if (typeof doc.openapi !== 'string' || !paths || Object.prototype.hasOwnProperty.call(paths, '/api/fs/download') || !legacyGet) throw error;
          if (profile) {
            const active = await auth!.request('/api/profiles/active');
            requireCurrent();
            if (parseCurrentProfile(active) !== profile) throw error;
          }
          if (signal.aborted) throw error;
          result = await auth!.requestFile(`/api/files/download?path=${encodeURIComponent(path)}`, signal);
        }
        if (!current()) { await result.body?.cancel().catch(() => undefined); requireCurrent(); }
        return result;
      },
    };
  }

  async interrupt(storedId: string): Promise<void> {
    await this.states.get(storedId)?.interrupt();
  }

  /** 화면을 떠남: focused를 풀고, 실행 중이 아닌 세션은 추적을 해제한다. */
  leave(storedId: string) {
    if (this.focused === storedId) { this.focused = undefined; this.viewVersion++; }
    const state = this.states.get(storedId);
    if (state && this.watchId !== storedId && !state.snapshot.running && !state.sending && !state.hasRequests()) state.release();
    this.publish();
  }

  private currentRequestOwner(runtimeSessionId: string): string {
    const ownerState = [...this.states.values()].find(candidate => candidate.runtimeId === runtimeSessionId);
    return ownerState ? ownerState.storedId : `runtime:${runtimeSessionId}`;
  }

  private matchRequestTarget(entry: PendingRequest, expected?: ExpectedRequestTarget): boolean {
    if (!expected) return true;
    if (expected.seq !== undefined && entry.seq !== expected.seq) return false;
    if (expected.owner !== undefined && this.currentRequestOwner(entry.runtimeSessionId) !== expected.owner) return false;
    return true;
  }

  /** 허용·질문 요청에 답한다. 전송 전 검사와 거절 문구는 RequestBook이 정한다. */
  async respondApproval(wireId: string, choice: ApprovalChoice, include?: number[], expected?: ExpectedRequestTarget): Promise<void> {
    const entry = this.requests.list().find(candidate => candidate.wireId === wireId);
    if (!entry || entry.kind !== 'approval' || !this.matchRequestTarget(entry, expected)) throw new Error('이미 처리된 요청이에요.');
    if (choice !== 'deny' && entry.malformedJobs) {
      throw new Error('예약 작업 목록 형식을 확인하지 못했어요. 거부만 할 수 있어요.');
    }
    const normalizedInclude = normalizeApprovalInclude(entry.jobs, choice, include);
    const linkOpen = this.authState.authenticated && this.link?.state === 'open';
    if (entry.source === 'canonical-prompt') {
      const client = this.host.client();
      const executionGeneration = entry.executionGeneration;
      const promptId = entry.promptId;
      await this.requests.respond(wireId, {}, this.generation, linkOpen, () => {
        if (!client || executionGeneration === undefined || !promptId) return Promise.reject(new Error('이미 처리된 요청이에요.'));
        return client.request('approval.respond', {
          session_id: entry.runtimeSessionId,
          ...this.host.scope(),
          execution_generation: executionGeneration,
          prompt_id: promptId,
          choice,
          ...(normalizedInclude ? { include: normalizedInclude } : {}),
        }, APPROVAL_RESPOND_TIMEOUT_MS);
      }, expected?.seq);
      this.logAnswered(entry);
      return;
    }
    await this.requests.respond(wireId, approvalResult(choice, normalizedInclude), this.generation, linkOpen, undefined, expected?.seq);
    this.logAnswered(entry);
  }

  async respondClarify(wireId: string, answers: Record<string, string>, expected?: ExpectedRequestTarget): Promise<void> {
    const entry = this.requests.list().find(candidate => candidate.wireId === wireId);
    if (!entry || entry.kind !== 'clarify' || !this.matchRequestTarget(entry, expected)) throw new Error('이미 처리된 요청이에요.');
    const linkOpen = this.authState.authenticated && this.link?.state === 'open';
    if (entry.source === 'canonical-prompt') {
      const answer = canonicalClarifyAnswer(entry.questions, answers);
      const client = this.host.client();
      const executionGeneration = entry.executionGeneration;
      const promptId = entry.promptId;
      await this.requests.respond(wireId, {}, this.generation, linkOpen, () => {
        if (!client || executionGeneration === undefined || !promptId) return Promise.reject(new Error('이미 처리된 요청이에요.'));
        return client.request('clarify.respond', {
          session_id: entry.runtimeSessionId,
          ...this.host.scope(),
          execution_generation: executionGeneration,
          prompt_id: promptId,
          answer,
        }, APPROVAL_RESPOND_TIMEOUT_MS);
      }, expected?.seq);
      this.logAnswered(entry);
      return;
    }
    await this.requests.respond(wireId, clarifyResult(entry.questions, answers), this.generation, linkOpen, undefined, expected?.seq);
    this.logAnswered(entry);
  }

  /** 응답을 보낸 뒤에만 부른다(전송 실패는 기록하지 않는다). */
  private logAnswered(entry: PendingRequest) {
    this.activityLog.add({ key: `answered:${entry.wireId}:${this.generation}`, kind: 'request.answered',
      runtimeSessionId: entry.runtimeSessionId, detail: requestDetail(entry) });
  }

  onSessionsChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  async logout(): Promise<void> {
    this.teardown();
    try {
      await this.auth?.logout();
      await SecureStore.deleteItemAsync(legacySelectionKey);
      await this.store.clear();
    } catch (error) {
      this.connection = 'idle';
      this.authState = { ...initialAuth, notice: '저장된 로그인을 지우지 못했어요. 다음 실행 때 다시 불러올 수 있으니 로그아웃을 한 번 더 해주세요.' };
      this.publish();
      throw error;
    }
    this.connection = 'idle';
    this.warning = false;
    this.authState = { ...initialAuth, notice: '이 앱의 로컬 로그인을 지웠어요. 서버 자격 철회와는 별개예요.' };
    this.publish();
  }
}
