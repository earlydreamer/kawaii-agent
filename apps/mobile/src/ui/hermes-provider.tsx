import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { SESSION_LIST_STEP, type SessionListItem } from '../../../../src/shared/session-list';
import type { Attachment } from '../core/attachments/attachment';
import type { FileAccess } from '../core/attachments/file-preview';
import type { ApprovalChoice } from '../core/requests/server-request';
import { gatewayBase } from '../protocol';
import { parseCronJobs, parseCronRuns, type CronJobRow, type CronRunRow } from '../core/sessions/cron';
import { loadScope } from '../core/sessions/persisted';
import { resolveProfile } from '../core/sessions/profile-resolve';
import { hydratePins, loadPins, mergePinsWithList, pinScope, saveHydratedPins, togglePin as togglePinStored, type PinItem, type SessionPin } from '../core/sessions/pins';
import { type RegistrySnapshot, type SignInMode } from '../core/sessions/session-registry';
import { appRuntime } from '../core/app-runtime';
import { fetchSessionList, nextLimit } from '../core/sessions/session-list-fetch';
import type { SendResult, SessionHints } from '../core/sessions/session-state';
import { toUserMessage } from './error-message';
import { makeHermesActions } from './hermes-actions';
import { InflightDrafts } from './inflight-drafts';
import type { RequestIdentity } from './request-lifecycle';
import { deriveStage } from './stage-status';

export interface ListState {
  sessions: SessionListItem[];
  loading: boolean;
  /** 마지막 조회의 오류 문구다. 기존 목록은 그대로 둔다. */
  error: string;
  /** 한 번이라도 목록을 읽었으면 true다. */
  loaded: boolean;
  /** 더 불러올 수 있으면 true다. 서버가 더 있다고 했고 상한에 닿지 않았을 때만 켠다. */
  canLoadMore: boolean;
  /** 서버 상한(REST 500)에 닿아 더 오래된 행은 이 경로로 얻을 수 없다. */
  serverCapped: boolean;
}

export interface RunsState { loading: boolean; error: string; list?: CronRunRow[] }

export interface CronState {
  /** null이면 아직 읽지 못했거나 프로필이 없어 읽을 수 없다. */
  jobs: CronJobRow[] | null;
  error: string;
  runs: Record<string, RunsState>;
  revision: number;
}

export interface Scope { baseUrl: string; profile: string }

export interface HermesApi {
  snap: RegistrySnapshot;
  /** 같은 로그인에서도 다시 열린 소켓을 구분한다. */
  connectionCycle: number;
  getConnectionCycle(): number;
  // 무대 표정과 한 줄 상태다. 완료 4초가 지나면 스스로 대기로 돌아오도록 Provider가 다시 그린다.
  stage: ReturnType<typeof deriveStage>;
  // 완료 표시가 만료될 때마다 바뀌는 값이다. 세션별 무대를 따로 계산하는 화면이 의존성에 넣는다.
  stageTick: number;
  // 작업 중이면 true다. 버튼을 잠그는 데 쓴다. 로그인 취소는 예외로 항상 켜 둔다.
  busy: boolean;
  // 마지막 작업의 오류 문구다. 다음 작업을 시작하면 지운다.
  error: string;
  signIn(server: string, profile: string, mode: SignInMode): Promise<void>;
  switchProfile(profile: string): Promise<void>;
  cancelLogin(): void;
  logout(): Promise<void>;
  reconnect(): Promise<void>;
  debugAuth(action: 'refresh' | 'corrupt'): Promise<void>;
  // 설정 화면의 입력값이다. 화면을 떠났다 돌아와도 유지하려고 Provider가 소유한다.
  serverInput: string;
  profileInput: string;
  setServerInput(value: string): void;
  setProfileInput(value: string): void;
  // 현재 연결 스코프다. 로그인을 시작한 서버·프로필이며 로그인 전이면 null이다.
  scope: Scope | null;
  // 목록 REST와 자동 실행이 쓰는 프로필이다. 적은 프로필이거나, 비웠으면 서버의 현재 프로필(읽지 못하면 빈 문자열)이다. 저장 스코프는 바꾸지 않는다.
  profile: string;
  open(storedId: string, hints?: SessionHints): Promise<void>;
  retrySession(storedId: string): Promise<void>;
  retryTelegramTail(storedId: string): void;
  create(): Promise<string>;
  send(storedId: string, text: string, attachments?: Attachment[]): Promise<SendResult>;
  readHistoryImage(storedId: string, path: string): Promise<unknown>;
  sessionFileAccess(storedId: string, path: string): FileAccess;
  inflightDrafts: InflightDrafts;
  interrupt(storedId: string): Promise<void>;
  leave(storedId: string): void;
  // 거절하면 Korean Error를 던진다. 자동 재시도는 하지 않는다.
  respondApproval(wireId: string, choice: ApprovalChoice, include?: number[], identity?: RequestIdentity): Promise<void>;
  respondClarify(wireId: string, answers: Record<string, string>, identity?: RequestIdentity): Promise<void>;
  list: ListState;
  refreshList(): Promise<void>;
  refreshData(): Promise<void>;
  loadMoreList(): Promise<void>;
  cron: CronState;
  refreshCron(): Promise<void>;
  loadRuns(jobId: string): Promise<void>;
  pins: SessionPin[];
  togglePin(item: PinItem, pinned: boolean): Promise<void>;
  // 고정 변경 같은 대화함 동작의 오류 문구다. 목록 조회 오류(list.error)와 따로 둔다.
  actionError: string;
}

const HermesContext = createContext<HermesApi | null>(null);

const emptyList: ListState = { sessions: [], loading: false, error: '', loaded: false, canLoadMore: false, serverCapped: false };
const emptyCron: CronState = { jobs: null, error: '', runs: {}, revision: 0 };
const doneWindowMs = 4000;
const enc = encodeURIComponent;
const inflightDrafts = new InflightDrafts();

// SessionRegistry 하나를 앱 수명 동안 소유하고, 앱 상태 변화에 맞춰 연결을 깨우거나 멈춘다.
// 목록·자동 실행·고정은 연결이 열릴 때마다 서버에서 다시 읽는다.
export function HermesProvider({ children }: { children: ReactNode }) {
  const [snap, setSnap] = useState<RegistrySnapshot>(appRuntime.getSnapshot);
  const connectionCycle = useRef(0);
  const [renderedConnectionCycle, setRenderedConnectionCycle] = useState(0);
  const wasOpen = useRef(false);
  const getConnectionCycle = useCallback(() => connectionCycle.current, []);
  useEffect(() => appRuntime.subscribe(next => {
    const open = next.auth.authenticated && next.connection === 'open';
    if (open && !wasOpen.current) {
      connectionCycle.current++;
      setRenderedConnectionCycle(connectionCycle.current);
    }
    wasOpen.current = open;
    setSnap(next);
  }), []);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [serverInput, setServerInput] = useState(appRuntime.loginScope?.baseUrl ?? process.env.EXPO_PUBLIC_GATEWAY_URL ?? '');
  const [profileInput, setProfileInput] = useState(appRuntime.loginScope?.profile ?? '');
  const [scope, setScope] = useState<Scope | null>(appRuntime.loginScope);
  const [activeProfile, setActiveProfile] = useState(appRuntime.effectiveProfile);
  const [list, setList] = useState<ListState>(emptyList);
  const [cron, setCron] = useState<CronState>(emptyCron);
  const [rawPins, setRawPins] = useState<SessionPin[]>([]);
  const [actionError, setActionError] = useState('');
  const [tick, setTick] = useState(0);
  const current = appRuntime.registry;
  const scopeRef = useRef<Scope | null>(appRuntime.loginScope);
  const profileRef = useRef(appRuntime.effectiveProfile);
  // 오래된 응답이 새 스코프나 새 연결의 상태를 덮지 않게 하는 세대 번호다.
  const listEpoch = useRef(0);
  const cronEpoch = useRef(0);
  const cronFetchSeq = useRef(0);
  const cronRunsSeq = useRef<Record<string, number>>({});
  const profileEpoch = useRef(0);
  const profileGeneration = useRef<number | null>(null);
  const profileConnectionCycle = useRef<number | null>(null);
  const listLimit = useRef(SESSION_LIST_STEP);
  const listVia = useRef<'rest' | 'ws'>('ws');
  // 한 번 REST 라우트가 없다고 확인된 연결은 계속 WS로 읽는다.
  const restUnavailable = useRef(false);
  const autoConnect = useRef(false);

  // 재연결이 성공하면 이전 실패의 오류 문구를 지운다. 오류는 여기서 새로 만들지 않는다.
  useEffect(() => {
    if (snap.connection === 'open') setError('');
  }, [snap.connection]);

  // 완료 표시는 4초 뒤에 스스로 사라져야 하므로 남은 시간만큼 기다렸다가 다시 그린다.
  useEffect(() => {
    const now = Date.now();
    const remaining = Object.values(snap.sessions)
      .filter(session => session.lastDoneAt !== undefined && now - session.lastDoneAt <= doneWindowMs)
      .map(session => session.lastDoneAt! + doneWindowMs - now);
    if (!remaining.length) return undefined;
    const timer = setTimeout(() => setTick(value => value + 1), Math.min(...remaining) + 20);
    return () => clearTimeout(timer);
  }, [snap.sessions, tick]);
  const stage = useMemo(() => deriveStage(snap, Date.now()), [snap, tick]);

  const run = useCallback(async (operation: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (failure) { setError(toUserMessage(failure)); }
    finally { setBusy(false); }
  }, []);

  const resetData = useCallback(() => {
    listEpoch.current++;
    cronEpoch.current++;
    profileEpoch.current++;
    profileGeneration.current = null;
    profileConnectionCycle.current = null;
    listLimit.current = SESSION_LIST_STEP;
    listVia.current = 'ws';
    restUnavailable.current = false;
    setList(emptyList);
    setCron(emptyCron);
  }, []);

  const signIn = useCallback((server: string, profile: string, mode: SignInMode) => run(async () => {
    const next: Scope = { baseUrl: gatewayBase(server), profile: profile.trim() };
    // 소유자를 다시 확인하는 동안에는 이전 계정의 초안을 표시하지 않는다.
    inflightDrafts.activate(null);
    try {
      await appRuntime.changeNotificationScope(null);
      appRuntime.loginScope = next;
      appRuntime.effectiveProfile = next.profile;
      scopeRef.current = next;
      profileRef.current = next.profile;
      setActiveProfile(next.profile);
      setScope(next);
      resetData();
      await current.signIn(server, profile, mode);
    } finally {
      const owner = current.credentialOwner;
      const actualScope = scopeRef.current;
      if (owner && actualScope && appRuntime.getSnapshot().auth.authenticated) {
        inflightDrafts.activate(JSON.stringify([actualScope.baseUrl, owner, actualScope.profile]));
      }
      if (owner) await appRuntime.pruneNotificationOwners(owner);
    }
  }), [run, current, resetData, inflightDrafts]);

  const switchProfile = useCallback((profile: string) => run(async () => {
    const previous = scopeRef.current;
    const owner = current.credentialOwner;
    if (!previous || !owner) throw new Error('서버 연결을 확인한 뒤 다시 시도해주세요.');
    const next: Scope = { baseUrl: previous.baseUrl, profile: profile.trim() };
    await current.switchProfile(next.profile, () => {
      if (scopeRef.current !== previous || current.credentialOwner !== owner) throw new Error('연결이 바뀌었어요. 다시 시도해주세요.');
      // watch는 새 범위가 공개되기 전에 중지한다. 기존 서버 세션에는 중단을 보내지 않는다.
      void appRuntime.changeNotificationScope(null).catch(() => undefined);
      appRuntime.loginScope = next;
      appRuntime.effectiveProfile = next.profile;
      scopeRef.current = next;
      profileRef.current = next.profile;
      inflightDrafts.activate(JSON.stringify([next.baseUrl, owner, next.profile]));
      setActiveProfile(next.profile);
      setProfileInput(next.profile);
      setScope(next);
      resetData();
    });
  }), [run, current, resetData, inflightDrafts]);

  // 앱을 열 때 마지막 서버·프로필을 입력칸에 채우고 저장된 로그인으로 한 번 연결해 본다. 실패해도 설정 화면에서 다시 할 수 있다.
  useEffect(() => {
    if (autoConnect.current) return;
    autoConnect.current = true;
    if (appRuntime.loginScope) return;
    void loadScope().then(saved => {
      if (!saved) return;
      setServerInput(saved.baseUrl);
      setProfileInput(saved.profile);
      return signIn(saved.baseUrl, saved.profile, 'saved');
    });
  }, [signIn]);

  // 고정은 이 기기에만 저장하고 연결 스코프마다 따로 읽는다.
  useEffect(() => {
    if (!scope) { setRawPins([]); return undefined; }
    let live = true;
    void loadPins(pinScope(scope.baseUrl, scope.profile)).then(stored => { if (live) setRawPins(stored); }).catch(() => undefined);
    return () => { live = false; };
  }, [scope]);

  const refreshList = useCallback(async (limitOverride?: number) => {
    const sc = scopeRef.current;
    if (!sc) return;
    const mine = ++listEpoch.current;
    const requested = limitOverride ?? listLimit.current;
    const profile = profileRef.current;
    setList(previous => ({ ...previous, loading: true }));
    try {
      const result = await fetchSessionList(
        { rest: path => current.rest(path), ws: (method, params) => current.ws(method, params) },
        { profile: profile || undefined, limit: requested, restUnavailable: restUnavailable.current },
      );
      if (mine !== listEpoch.current) return;
      restUnavailable.current = result.restUnavailable;
      listLimit.current = requested;
      listVia.current = result.via;
      setList({
        sessions: result.sessions, loading: false, error: '', loaded: true,
        // shown은 마지막 요청 한도다. REST는 슬라이스 둘을 합치므로 행 수로 판단하면 안 된다.
        canLoadMore: result.mayHaveMore && nextLimit(requested, result.via) !== null,
        serverCapped: result.serverCapped,
      });
      // 데스크톱처럼 목록 REST 라우트가 있을 때만 목록 밖 고정을 단건 조회로 갱신한다.
      if (profile && !result.restUnavailable) {
        const key = pinScope(sc.baseUrl, sc.profile);
        const listedIds = new Set(result.sessions.map(item => item.id));
        const sources = new Map(result.sessions.flatMap(item => (item.source ? [[item.id, item.source] as [string, string]] : [])));
        try {
          const pinsBefore = await loadPins(key);
          // 서버·프로필이 바뀌었으면 이전 스코프 키에 새 서버의 조회 결과를 쓰지 않는다.
          if (mine !== listEpoch.current) return;
          const updates = await hydratePins(pinsBefore, listedIds, id => {
            if (mine !== listEpoch.current) return Promise.reject(new Error('스코프가 바뀌었어요.'));
            return current.rest(`/api/sessions/${enc(id)}?profile=${enc(profile)}`);
          }, profile);
          if (mine !== listEpoch.current) return;
          await saveHydratedPins(key, updates, sources);
          const stored = await loadPins(key);
          if (mine === listEpoch.current) setRawPins(stored);
        } catch { /* 고정 갱신 실패는 목록을 막지 않는다. 다음 조회에서 다시 시도한다. */ }
      }
    } catch (failure) {
      if (mine !== listEpoch.current) return;
      setList(previous => ({ ...previous, loading: false, error: toUserMessage(failure) }));
    }
  }, [current]);

  const loadMoreList = useCallback(async () => {
    const next = nextLimit(listLimit.current, listVia.current);
    if (next === null) return;
    await refreshList(next);
  }, [refreshList]);

  const refreshCron = useCallback(async () => {
    const sc = scopeRef.current;
    const mine = cronEpoch.current;
    const request = ++cronFetchSeq.current;
    const profile = profileRef.current;
    // 프로필이 없으면 자동 실행 REST를 쓰지 않는다. 화면이 안내 문구로 대신한다.
    if (!sc || !profile) { setCron(emptyCron); return; }
    try {
      const jobs = parseCronJobs(await current.rest(`/api/cron/jobs?profile=${enc(profile)}`));
      if (mine === cronEpoch.current && request === cronFetchSeq.current) {
        const jobIds = new Set(jobs.map(job => job.id));
        setCron(previous => ({ jobs, error: '', revision: previous.revision + 1,
          runs: Object.fromEntries(Object.entries(previous.runs).filter(([id]) => jobIds.has(id))) }));
      }
    } catch (failure) {
      if (mine === cronEpoch.current && request === cronFetchSeq.current) setCron(previous => ({ ...previous, error: toUserMessage(failure) }));
    }
  }, [current]);

  const loadRuns = useCallback(async (jobId: string) => {
    const profile = profileRef.current;
    if (!scopeRef.current || !profile) return;
    const mine = cronEpoch.current;
    const request = (cronRunsSeq.current[jobId] ?? 0) + 1;
    cronRunsSeq.current[jobId] = request;
    setCron(previous => ({ ...previous, runs: { ...previous.runs, [jobId]: { loading: true, error: '', list: previous.runs[jobId]?.list } } }));
    try {
      const payload = await current.rest(`/api/cron/jobs/${enc(jobId)}/runs?profile=${enc(profile)}&limit=50`);
      const rows = parseCronRuns(payload, profile);
      if (mine === cronEpoch.current && cronRunsSeq.current[jobId] === request) setCron(previous => ({ ...previous, runs: { ...previous.runs, [jobId]: { loading: false, error: '', list: rows } } }));
    } catch (failure) {
      if (mine === cronEpoch.current && cronRunsSeq.current[jobId] === request) {
        setCron(previous => ({ ...previous, runs: { ...previous.runs, [jobId]: { loading: false, error: toUserMessage(failure), list: previous.runs[jobId]?.list } } }));
      }
    }
  }, [current]);

  // 연결이 열릴 때마다(앱 복귀·재연결 포함) 목록과 자동 실행을 서버에서 다시 읽는다.
  const ready = snap.auth.authenticated && snap.connection === 'open';
  const readyRef = useRef(false);
  readyRef.current = ready;
  // 재시도 때도 현재 프로필부터 다시 확인한다. 이전 연결의 확인 값을 새 연결에서 재사용하지 않는다.
  const refreshData = useCallback(async () => {
    const sc = scopeRef.current;
    const initial = appRuntime.getSnapshot();
    if (!sc || !initial.auth.authenticated || initial.connection !== 'open') return;
    const mine = ++profileEpoch.current;
    const cycle = connectionCycle.current;
    const confirmedHere = profileGeneration.current === initial.generation && profileConnectionCycle.current === cycle;
    if (!sc.profile && !confirmedHere) {
      listEpoch.current++;
      cronEpoch.current++;
      profileRef.current = '';
      setActiveProfile('');
      appRuntime.effectiveProfile = '';
      current.beginTranscriptProfileRecheck();
      setList(emptyList);
      setCron(emptyCron);
    }
    let resolved: string | null = null;
    let failure: unknown;
    let failed = false;
    try { resolved = await resolveProfile(sc.profile, path => current.rest(path)); }
    catch (error) { failed = true; failure = error; }
    const now = appRuntime.getSnapshot();
    if (mine !== profileEpoch.current || scopeRef.current !== sc || now.generation !== initial.generation || connectionCycle.current !== cycle
      || !now.auth.authenticated || now.connection !== 'open') return;
    // 같은 연결에서 잠시 확인에 실패해도 이전에 확인한 범위와 알림·워치 서비스를 유지한다.
    if (failed && confirmedHere && profileRef.current) {
      setCron(previous => ({ ...previous, error: `현재 프로필 다시 확인 실패: ${toUserMessage(failure)}` }));
      await refreshList();
      return;
    }
    const profile = resolved ?? '';
    if (profileRef.current !== profile) {
      listEpoch.current++;
      cronEpoch.current++;
      setList(emptyList);
      setCron(emptyCron);
    }
    profileRef.current = profile;
    profileGeneration.current = profile ? initial.generation : null;
    profileConnectionCycle.current = profile ? cycle : null;
    setActiveProfile(profile);
    appRuntime.effectiveProfile = profile;
    current.setTranscriptProfile(profile);
    if (profile) {
      const owner = current.notificationOwner;
      if (owner) void appRuntime.changeNotificationScope({ baseUrl: sc.baseUrl, profile, owner }).catch(() => undefined);
      await Promise.all([refreshList(), refreshCron()]);
    } else {
      cronEpoch.current++;
      setCron({ ...emptyCron, error: failed
        ? `현재 프로필 확인 실패: ${toUserMessage(failure)}`
        : '서버가 현재 프로필 이름을 알려주지 않았어요.' });
      await refreshList();
    }
  }, [current, refreshList, refreshCron]);

  useEffect(() => {
    if (ready && scope) void refreshData();
    return () => { profileEpoch.current++; };
  }, [ready, snap.generation, renderedConnectionCycle, scope, refreshData]);

  // 로그아웃·재로그인 필요로 인증이 풀리면 이전 계정의 목록을 남기지 않는다.
  useEffect(() => {
    if (!snap.auth.authenticated) { resetData(); inflightDrafts.activate(null); }
  }, [snap.auth.authenticated, resetData, inflightDrafts]);

  // 세션이 끝나면 목록의 시각·미리보기가 바뀌므로 다시 읽는다.
  useEffect(() => {
    let active = true;
    let running = false;
    let pending = false;
    let lastRun = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      if (!active || !readyRef.current || !appRuntime.isForeground) { pending = false; return; }
      pending = true;
      if (running || timer) return;
      const delay = Math.max(0, 10_000 - (Date.now() - lastRun));
      if (delay) { timer = setTimeout(() => { timer = undefined; schedule(); }, delay); return; }
      pending = false;
      running = true;
      lastRun = Date.now();
      void Promise.all([refreshList(), refreshCron()]).finally(() => { running = false; if (pending) schedule(); });
    };
    const unsubscribe = current.onSessionsChanged(schedule);
    return () => { active = false; if (timer) clearTimeout(timer); unsubscribe(); };
  }, [current, refreshList, refreshCron]);

  const togglePin = useCallback(async (item: PinItem, pinned: boolean) => {
    const sc = scopeRef.current;
    if (!sc) return;
    setActionError('');
    try {
      setRawPins(await togglePinStored(pinScope(sc.baseUrl, sc.profile), item, pinned));
    } catch (failure) {
      setActionError(toUserMessage(failure));
    }
  }, []);

  const pins = useMemo(() => mergePinsWithList(rawPins, list.sessions.map(item => ({ id: item.id, title: item.title ?? undefined, preview: item.preview }))), [rawPins, list.sessions]);

  // 레지스트리 메서드는 스냅샷과 무관하게 정체성을 유지한다.
  const actions = useMemo(() => makeHermesActions(current, () => scopeRef.current), [current]);

  const api = useMemo<HermesApi>(() => ({
    snap, connectionCycle: renderedConnectionCycle, getConnectionCycle, stage, stageTick: tick, busy, error,
    signIn, switchProfile,
    ...actions,
    inflightDrafts,
    logout: () => run(async () => {
      inflightDrafts.clear();
      inflightDrafts.activate(null);
      await appRuntime.changeNotificationScope(null);
      let cleanupError: unknown;
      try { await appRuntime.pruneNotificationOwners(null); } catch (error) { cleanupError = error; }
      appRuntime.loginScope = null;
      appRuntime.effectiveProfile = '';
      scopeRef.current = null;
      profileRef.current = '';
      setScope(null);
      setActiveProfile('');
      await current.logout();
      if (cleanupError) throw cleanupError;
    }),
    reconnect: () => run(() => current.reconnect()),
    debugAuth: action => run(() => current.debugAuth(action)),
    serverInput, profileInput, setServerInput, setProfileInput,
    scope, profile: activeProfile,
    list, refreshList: () => refreshList(), refreshData, loadMoreList,
    cron, refreshCron, loadRuns,
    pins, togglePin, actionError,
  }), [snap, renderedConnectionCycle, getConnectionCycle, stage, tick, busy, error, signIn, switchProfile, run, current, actions, inflightDrafts, serverInput, profileInput, scope, activeProfile, list, refreshList, refreshData, loadMoreList, cron, refreshCron, loadRuns, pins, togglePin, actionError]);

  return <HermesContext.Provider value={api}>{children}</HermesContext.Provider>;
}

export function useHermes(): HermesApi {
  const value = useContext(HermesContext);
  if (!value) throw new Error('useHermes는 HermesProvider 안에서만 쓸 수 있어요.');
  return value;
}
