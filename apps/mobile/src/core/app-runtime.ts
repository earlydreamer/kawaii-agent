import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';
import { SessionRegistry, type RegistryNotice, type RegistrySnapshot } from './sessions/session-registry';
import { AlwaysOn, type AlwaysOnStatus } from './notifications/always-on';
import { NtfySubscriber, normalizeNtfy, type NtfyConfig, type NtfySocket } from './notifications/ntfy';
import { service } from './notifications/native-service';
import { pruneNtfyConfigs, saveNtfyConfig, scopeKey, type NotificationScope } from './notifications/secure-config';
import { WatchBridge } from './watch/watch-bridge';
import { pruneWatchSettings } from './watch/storage';

export interface LoginScope { baseUrl: string; profile: string }
export type AlertTarget = { kind: 'ntfy' | 'request' | 'complete' | 'error'; scope: string; storedId?: string; wireId?: string };

const initialSnapshot: RegistrySnapshot = {
  auth: { phase: '대기', signingIn: false, authenticated: false, notice: '' },
  connection: 'idle', warning: false, generation: 0, fileProfileRevision: 0, sessions: {}, requests: [], activity: [],
};
const same = (a: NotificationScope | null, b: NotificationScope | null) => !!a && !!b && a.baseUrl === b.baseUrl && a.profile === b.profile && a.owner === b.owner;

/** UI와 Android headless task가 같은 인증·연결·구독 소유자를 쓴다. */
class AppRuntime {
  private snapshotValue = initialSnapshot;
  private readonly listeners = new Set<(snapshot: RegistrySnapshot) => void>();
  private readonly modeListeners = new Set<() => void>();
  private foregroundValue = AppState.currentState === 'active';
  private noticeScope: NotificationScope | null = null;
  private noticeScopeKey = '';
  private recoveringWatch = false;
  private recoverAgain = false;
  loginScope: LoginScope | null = null;
  effectiveProfile = '';
  readonly registry = new SessionRegistry(snapshot => {
    const wasOpen = this.snapshotValue.connection === 'open';
    this.snapshotValue = snapshot;
    this.watch?.onSnapshot(snapshot);
    if (!wasOpen && snapshot.connection === 'open' && this.foregroundValue) void this.recoverWatch().catch(() => undefined);
    for (const listener of this.listeners) listener(snapshot);
    if (!snapshot.auth.authenticated && this.noticeScope) void this.changeNotificationScope(null);
  });
  readonly ntfy = new NtfySubscriber({
    socket: (url, authorization) => {
      // React Native의 세 번째 인자만 사용한다. 인증값을 URL이나 쿼리에 싣지 않는다.
      const Socket = WebSocket as unknown as new (url: string, protocols: string[], options: { headers: Record<string, string> }) => WebSocket;
      return new Socket(url, [], { headers: authorization ? { Authorization: authorization } : {} }) as unknown as NtfySocket;
    },
    state: state => this.alwaysOn.ntfyChanged(state),
    message: () => { void this.post({ kind: 'ntfy', scope: this.noticeScopeKey }); },
    timer: (fn, delay) => setTimeout(fn, delay), clear: timer => clearTimeout(timer),
  });
  readonly alwaysOn = new AlwaysOn({
    service,
    permission: async () => {
      if (Platform.OS !== 'android' || !service.available) return false;
      await Notifications.setNotificationChannelAsync('hermes_updates', { name: 'Hermes 알림', importance: Notifications.AndroidImportance.DEFAULT });
      const current = await Notifications.getPermissionsAsync();
      return current.granted || (await Notifications.requestPermissionsAsync()).granted;
    },
    save: saveNtfyConfig,
    startNtfy: config => this.ntfy.start(config), stopNtfy: () => this.ntfy.stop(),
    wake: () => this.registry.foreground(), suspend: () => this.registry.suspend(),
    foreground: () => this.foregroundValue,
    sleep: ms => new Promise(resolve => setTimeout(resolve, ms)),
    changed: () => {
      if (!this.alwaysOn.status.watch) this.watch?.stop(false);
      for (const listener of this.modeListeners) listener();
    },
  });
  readonly watch = new WatchBridge(this.registry, () => this.snapshotValue, () => this.alwaysOn.status.watch && this.alwaysOn.status.mode === 'on',
    () => { for (const listener of this.modeListeners) listener(); });

  constructor() {
    this.registry.onNotice(notice => { void this.onRegistryNotice(notice); });
    this.registry.setVisible(this.foregroundValue);
    service.listen(state => this.alwaysOn.serviceChanged(state));
    service.listenWatch(event => { void this.watch.command(event.json).catch(() => undefined); });
    service.listenWatchRecovery(() => { void this.recoverWatch().catch(() => undefined); });
    service.listenWatchPublication(event => this.watch.publication(event));
    AppState.addEventListener('change', state => {
      this.foregroundValue = state === 'active';
      this.registry.setVisible(this.foregroundValue);
      if (state === 'active') {
        void this.registry.foreground().catch(() => undefined);
        void this.recoverWatch().catch(() => undefined);
        const scope = this.noticeScope;
        if (Platform.OS === 'android' && this.alwaysOn.status.mode === 'on') {
          void Notifications.getPermissionsAsync().then(permission => {
            if (!permission.granted && same(scope, this.noticeScope) && this.alwaysOn.status.mode === 'on') return this.alwaysOn.permissionRevoked();
          }).catch(() => undefined);
        }
      }
      else if (state === 'background' && this.alwaysOn.status.mode !== 'on') this.registry.suspend();
    });
  }
  subscribe = (listener: (snapshot: RegistrySnapshot) => void) => {
    this.listeners.add(listener);
    // 렌더와 effect 구독 사이에 받은 이벤트도 놓치지 않는다.
    listener(this.snapshotValue);
    return () => { this.listeners.delete(listener); };
  };
  getSnapshot = () => this.snapshotValue;
  get isForeground() { return this.foregroundValue; }
  subscribeMode = (listener: () => void) => { this.modeListeners.add(listener); return () => this.modeListeners.delete(listener); };
  getMode = (): AlwaysOnStatus => this.alwaysOn.status;
  getWatchSettings = () => this.watch.settings;
  getWatchDelivery = () => this.watch.delivery;
  getScope = () => this.noticeScope;

  async changeNotificationScope(scope: NotificationScope | null) {
    if ((!scope && !this.noticeScope) || same(scope, this.noticeScope)) return;
    this.noticeScope = scope;
    this.noticeScopeKey = '';
    const watchScope = this.watch.setScope(scope);
    await Promise.all([this.alwaysOn.setScope(scope), watchScope]);
    if (same(scope, this.noticeScope)) await this.recoverWatch();
  }

  async startNotifications(config: NtfyConfig) {
    const scope = this.noticeScope;
    if (!scope || !this.snapshotValue.auth.authenticated || scope.owner !== this.registry.notificationOwner) throw new Error('먼저 서버와 프로필을 확인해주세요.');
    const key = await scopeKey(scope);
    if (!same(scope, this.noticeScope)) throw new Error('연결 범위가 바뀌었어요.');
    this.noticeScopeKey = key;
    await this.alwaysOn.start(scope, normalizeNtfy(config));
  }
  stopNotifications() { return this.alwaysOn.stopNotifications(); }
  async startWatch() {
    const scope = this.noticeScope;
    if (!scope || !this.snapshotValue.auth.authenticated || scope.owner !== this.registry.notificationOwner || !this.foregroundValue) throw new Error('먼저 서버와 프로필을 확인해주세요.');
    await this.alwaysOn.start(scope);
    try { await this.watch.start(scope); }
    catch (error) { this.watch.stop(true); await this.alwaysOn.stopWatch(); throw error; }
  }
  async retryWatchSettings() {
    const scope = this.noticeScope;
    if (!scope || !this.snapshotValue.auth.authenticated || scope.owner !== this.registry.notificationOwner) throw new Error('먼저 서버와 프로필을 확인해주세요.');
    await this.watch.setScope(scope);
    if (!same(scope, this.noticeScope) || !this.watch.hasScope(scope)) throw new Error('연결 범위가 바뀌었어요.');
    await this.recoverWatch();
  }
  async stopWatch() { this.watch.stop(true); await this.alwaysOn.stopWatch(); }
  private async recoverWatch() {
    const scope = this.noticeScope;
    if (this.recoveringWatch) { this.recoverAgain = true; return; }
    if (!scope || !this.foregroundValue || !this.snapshotValue.auth.authenticated || this.snapshotValue.connection !== 'open'
      || scope.owner !== this.registry.notificationOwner || this.alwaysOn.status.watch || !this.watch.hasScope(scope)) return;
    this.recoveringWatch = true;
    try {
      const hash = await scopeKey(scope);
      if (!same(scope, this.noticeScope) || !this.foregroundValue || !this.snapshotValue.auth.authenticated
        || this.snapshotValue.connection !== 'open' || scope.owner !== this.registry.notificationOwner || !this.watch.hasScope(scope)) return;
      if (service.consumeWatchRecovery(hash)) await this.startWatch();
    } finally {
      this.recoveringWatch = false;
      if (this.recoverAgain) { this.recoverAgain = false; void this.recoverWatch().catch(() => undefined); }
    }
  }
  headlessTask() { return this.alwaysOn.headlessTask(); }

  async pruneNotificationOwners(keepOwner: string | null) {
    const keep = new Set(await pruneNtfyConfigs(keepOwner));
    await pruneWatchSettings(keepOwner);
    if (Platform.OS !== 'android') return;
    const obsolete = (data: Record<string, unknown> | undefined) => !!data && typeof data.scope === 'string'
      && ['ntfy', 'request', 'complete', 'error'].includes(String(data.kind)) && !keep.has(data.scope);
    const presented = await Notifications.getPresentedNotificationsAsync();
    await Promise.all(presented.filter(item => obsolete(item.request.content.data))
      .map(item => Notifications.dismissNotificationAsync(item.request.identifier)));
    const last = await Notifications.getLastNotificationResponseAsync();
    if (last && obsolete(last.notification.request.content.data)) Notifications.clearLastNotificationResponse();
  }

  private async onRegistryNotice(notice: RegistryNotice) {
    await this.post({ ...notice, scope: this.noticeScopeKey });
  }
  private async post(target: AlertTarget) {
    if (Platform.OS !== 'android' || this.foregroundValue || this.alwaysOn.status.mode !== 'on' || !this.alwaysOn.status.notifications
      || !this.snapshotValue.auth.authenticated || !target.scope || target.scope !== this.noticeScopeKey) return;
    const body = target.kind === 'ntfy' ? 'Hermes에서 새 소식이 왔어요.'
      : target.kind === 'request' ? '확인이 필요한 요청이 있어요.'
        : target.kind === 'error' ? '추적 중인 대화가 오류로 끝났어요.' : '추적 중인 대화가 끝났어요.';
    const id = await Notifications.scheduleNotificationAsync({ content: { title: 'Hermes', body, data: target }, trigger: { channelId: 'hermes_updates' } }).catch(() => undefined);
    if (id && (target.scope !== this.noticeScopeKey || this.alwaysOn.status.mode !== 'on' || !this.alwaysOn.status.notifications || !this.snapshotValue.auth.authenticated)) {
      await Notifications.dismissNotificationAsync(id).catch(() => undefined);
    }
  }
}

export const appRuntime = new AppRuntime();
