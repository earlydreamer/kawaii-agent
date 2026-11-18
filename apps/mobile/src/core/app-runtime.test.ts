import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RegistryNotice, RegistrySnapshot } from './sessions/session-registry';

const fixture = vi.hoisted(() => ({
  registry: null as null | { emit(snapshot: RegistrySnapshot): void; notice(value: RegistryNotice): void; foreground: () => Promise<void>; suspend: () => void },
  appState: null as null | ((state: string) => void),
  native: { running: false, headless: false, error: '' },
  schedule: vi.fn(async (_request: unknown) => 'local-id'),
}));

vi.mock('react-native', () => ({
  Platform: { OS: 'android' },
  AppState: { currentState: 'active', addEventListener: (_type: string, listener: (state: string) => void) => {
    fixture.appState = listener; return { remove: () => undefined };
  } },
}));
vi.mock('expo-notifications', () => ({
  AndroidImportance: { DEFAULT: 3 },
  setNotificationChannelAsync: vi.fn(async () => undefined),
  getPermissionsAsync: vi.fn(async () => ({ granted: true })),
  requestPermissionsAsync: vi.fn(async () => ({ granted: true })),
  scheduleNotificationAsync: fixture.schedule,
  dismissNotificationAsync: vi.fn(async () => undefined),
}));
vi.mock('./sessions/session-registry', () => ({
  SessionRegistry: class {
    notificationOwner = 'owner-a';
    private onNotification: ((value: RegistryNotice) => void) | undefined;
    foreground = vi.fn(async () => undefined);
    suspend = vi.fn();
    constructor(private readonly changed: (snapshot: RegistrySnapshot) => void) { fixture.registry = this; }
    emit(snapshot: RegistrySnapshot) { this.changed(snapshot); }
    onNotice(listener: (value: RegistryNotice) => void) { this.onNotification = listener; return () => undefined; }
    notice(value: RegistryNotice) { this.onNotification?.(value); }
  },
}));
vi.mock('./notifications/native-service', () => ({
  service: {
    available: true,
    start: vi.fn(async () => { fixture.native = { running: true, headless: true, error: '' }; }),
    stop: vi.fn(async () => { fixture.native = { running: false, headless: false, error: '' }; }),
    status: () => fixture.native,
    headlessReady: vi.fn(),
    listen: vi.fn(),
  },
}));
vi.mock('./notifications/ntfy', () => ({
  NtfySubscriber: class { start() {} stop() {} },
  normalizeNtfy: (value: unknown) => value,
}));
vi.mock('./notifications/secure-config', () => ({
  saveNtfyConfig: vi.fn(async () => undefined),
  scopeKey: vi.fn(async () => 'a'.repeat(64)),
  pruneNtfyConfigs: vi.fn(async () => []),
}));

const snapshot = (text: string, authenticated = true): RegistrySnapshot => ({
  auth: { phase: '준비', signingIn: false, authenticated, notice: '' },
  connection: 'open', warning: false, generation: 1, fileProfileRevision: 0, requests: [], activity: [],
  sessions: { s1: { storedId: 's1', runtimeId: 'live-s1', messages: [], streaming: text,
    running: true, uploading: false, uncertain: false, readOnly: false, failed: false, notice: '' } },
});

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  fixture.registry = null;
  fixture.appState = null;
  fixture.native = { running: false, headless: false, error: '' };
});

describe('앱 수명 동안의 registry 구독', () => {
  it('구독 직전 상태와 이후 snapshot을 전달하고 해제·재구독 뒤 최신 상태를 전달한다', async () => {
    const { appRuntime } = await import('./app-runtime');
    const registry = fixture.registry!;
    const beforeRender = snapshot('render'); registry.emit(beforeRender);
    const betweenRenderAndEffect = snapshot('effect'); registry.emit(betweenRenderAndEffect);
    const receive = vi.fn();
    const unsubscribe = appRuntime.subscribe(receive);
    expect(receive).toHaveBeenCalledTimes(1);
    expect(receive).toHaveBeenLastCalledWith(betweenRenderAndEffect);
    const live = snapshot('live'); registry.emit(live);
    expect(receive).toHaveBeenLastCalledWith(live);
    unsubscribe();
    const background = snapshot('background'); registry.emit(background);
    expect(receive).toHaveBeenCalledTimes(2);
    const reopened = vi.fn(); appRuntime.subscribe(reopened);
    expect(reopened).toHaveBeenCalledOnce();
    expect(reopened).toHaveBeenCalledWith(background);
  });

  it('백그라운드 burst 뒤에도 최신 snapshot과 완료·오류·요청 알림을 따로 유지한다', async () => {
    const { appRuntime } = await import('./app-runtime');
    const registry = fixture.registry!;
    const receive = vi.fn(); appRuntime.subscribe(receive);
    registry.emit(snapshot('before'));
    const scope = { baseUrl: 'https://hermes.test', profile: 'default', owner: 'owner-a' };
    await appRuntime.changeNotificationScope(scope);
    await appRuntime.startNotifications({ server: 'https://ntfy.test', topic: 'topic', token: '' });
    fixture.appState!('background');
    for (let i = 0; i < 1000; i++) registry.emit(snapshot(`chunk-${i}`));
    registry.notice({ kind: 'complete', storedId: 's1' });
    registry.notice({ kind: 'request', storedId: 's1', wireId: 'request-1' });
    registry.notice({ kind: 'error', storedId: 's1' });
    expect(appRuntime.getSnapshot().sessions.s1.streaming).toBe('chunk-999');
    expect(receive).toHaveBeenCalledTimes(1002);
    expect(fixture.schedule).toHaveBeenCalledTimes(3);
    expect(fixture.schedule.mock.calls[0][0]).toMatchObject({ content: { body: '추적 중인 대화가 끝났어.',
      data: { kind: 'complete', storedId: 's1', scope: 'a'.repeat(64) } } });
    expect(fixture.schedule.mock.calls[1][0]).toMatchObject({ content: { data: { kind: 'request', wireId: 'request-1' } } });
    expect(fixture.schedule.mock.calls[2][0]).toMatchObject({ content: { body: '추적 중인 대화가 오류로 끝났어.',
      data: { kind: 'error', storedId: 's1' } } });
    fixture.appState!('active');
    expect(registry.foreground).toHaveBeenCalled();
  });
});
