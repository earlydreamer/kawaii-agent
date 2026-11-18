import * as Notifications from 'expo-notifications';
import { AppState, Platform } from 'react-native';
import { SessionRegistry, type RegistryNotice, type RegistrySnapshot } from './sessions/session-registry';
import { AlwaysOn, type AlwaysOnStatus } from './notifications/always-on';
import { NtfySubscriber, normalizeNtfy, type NtfyConfig, type NtfySocket } from './notifications/ntfy';
import { service } from './notifications/native-service';
import { pruneNtfyConfigs, saveNtfyConfig, scopeKey, type NotificationScope } from './notifications/secure-config';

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
  loginScope: LoginScope | null = null;
  effectiveProfile = '';
  readonly registry = new SessionRegistry(snapshot => {
    this.snapshotValue = snapshot;
    for (const listener of this.listeners) listener(snapshot);
    if (!snapshot.auth.authenticated && ['on', 'starting'].includes(this.alwaysOn?.status.mode)) void this.changeNotificationScope(null);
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
    changed: () => { for (const listener of this.modeListeners) listener(); },
  });

  constructor() {
    this.registry.onNotice(notice => { void this.onRegistryNotice(notice); });
    service.listen(state => this.alwaysOn.serviceChanged(state));
    AppState.addEventListener('change', state => {
      this.foregroundValue = state === 'active';
      if (state === 'active') {
        void this.registry.foreground().catch(() => undefined);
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
  subscribeMode = (listener: () => void) => { this.modeListeners.add(listener); return () => this.modeListeners.delete(listener); };
  getMode = (): AlwaysOnStatus => this.alwaysOn.status;
  getScope = () => this.noticeScope;

  async changeNotificationScope(scope: NotificationScope | null) {
    if ((!scope && !this.noticeScope) || same(scope, this.noticeScope)) return;
    this.noticeScope = scope;
    this.noticeScopeKey = '';
    await this.alwaysOn.setScope(scope);
  }

  async startNotifications(config: NtfyConfig) {
    const scope = this.noticeScope;
    if (!scope || !this.snapshotValue.auth.authenticated || scope.owner !== this.registry.notificationOwner) throw new Error('먼저 서버와 프로필을 확인해줘.');
    const key = await scopeKey(scope);
    if (!same(scope, this.noticeScope)) throw new Error('연결 범위가 바뀌었어.');
    this.noticeScopeKey = key;
    await this.alwaysOn.start(scope, normalizeNtfy(config));
  }
  stopNotifications() { return this.alwaysOn.stop(); }
  headlessTask() { return this.alwaysOn.headlessTask(); }

  async pruneNotificationOwners(keepOwner: string | null) {
    const keep = new Set(await pruneNtfyConfigs(keepOwner));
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
    if (Platform.OS !== 'android' || this.foregroundValue || this.alwaysOn.status.mode !== 'on'
      || !this.snapshotValue.auth.authenticated || !target.scope || target.scope !== this.noticeScopeKey) return;
    const body = target.kind === 'ntfy' ? 'Hermes에서 새 소식이 왔어.'
      : target.kind === 'request' ? '확인이 필요한 요청이 있어.'
        : target.kind === 'error' ? '추적 중인 대화가 오류로 끝났어.' : '추적 중인 대화가 끝났어.';
    const id = await Notifications.scheduleNotificationAsync({ content: { title: 'Hermes', body, data: target }, trigger: { channelId: 'hermes_updates' } }).catch(() => undefined);
    if (id && (target.scope !== this.noticeScopeKey || this.alwaysOn.status.mode !== 'on' || !this.snapshotValue.auth.authenticated)) {
      await Notifications.dismissNotificationAsync(id).catch(() => undefined);
    }
  }
}

export const appRuntime = new AppRuntime();
