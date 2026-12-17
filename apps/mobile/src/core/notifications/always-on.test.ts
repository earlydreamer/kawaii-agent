import { describe, expect, it, vi } from 'vitest';
import { AlwaysOn, type AlwaysOnDeps, type ServiceStatus } from './always-on';

const scope = { baseUrl: 'https://hermes.test', profile: 'default', owner: 'owner-a' };
const config = { server: 'https://ntfy.test', topic: 'topic', token: '' };
function setup() {
  let foreground = true;
  let native: ServiceStatus = { running: false, headless: false, error: '' };
  const deps: AlwaysOnDeps = {
    service: { start: vi.fn(async () => { native = { running: true, headless: true, error: '' }; }),
      stop: vi.fn(async () => { native = { running: false, headless: false, error: '' }; }), status: () => native, headlessReady: vi.fn() },
    permission: vi.fn(async () => true), save: vi.fn(async () => undefined), startNtfy: vi.fn(), stopNtfy: vi.fn(),
    wake: vi.fn(async () => undefined), suspend: vi.fn(), foreground: () => foreground,
    sleep: vi.fn(async () => undefined), changed: vi.fn(),
  };
  return { owner: new AlwaysOn(deps), deps, native: (value: ServiceStatus) => { native = value; }, background: () => { foreground = false; } };
}

describe('상시 모드 생명주기', () => {
  it('워치와 ntfy를 각각 켜고 마지막 기능을 끌 때만 서비스를 중지한다', async () => {
    const ctx = setup(); await ctx.owner.setScope(scope);
    vi.mocked(ctx.deps.service.stop).mockClear();
    await ctx.owner.start(scope);
    expect(ctx.owner.status).toMatchObject({ mode: 'on', watch: true, notifications: false });
    expect(ctx.deps.startNtfy).not.toHaveBeenCalled();
    await ctx.owner.start(scope, config);
    expect(ctx.owner.status).toMatchObject({ watch: true, notifications: true });
    await ctx.owner.stopNotifications();
    expect(ctx.owner.status).toMatchObject({ mode: 'on', watch: true, notifications: false });
    expect(ctx.deps.service.stop).not.toHaveBeenCalled();
    await ctx.owner.stopWatch();
    expect(ctx.owner.status.mode).toBe('off');
    expect(ctx.deps.service.stop).toHaveBeenCalledOnce();
  });
  it('ntfy를 유지하며 워치만 끌 수 있다', async () => {
    const ctx = setup(); await ctx.owner.setScope(scope); await ctx.owner.start(scope, config);
    vi.mocked(ctx.deps.service.stop).mockClear();
    vi.mocked(ctx.deps.stopNtfy).mockClear();
    await ctx.owner.start(scope);
    await ctx.owner.stopWatch();
    expect(ctx.owner.status).toMatchObject({ mode: 'on', watch: false, notifications: true });
    expect(ctx.deps.service.stop).not.toHaveBeenCalled();
    expect(ctx.deps.stopNtfy).not.toHaveBeenCalled();
  });
  it('실제 서비스와 headless 양쪽이 준비됐을 때만 켠다', async () => {
    const ctx = setup(); await ctx.owner.setScope(scope); await ctx.owner.start(scope, config);
    expect(ctx.owner.status.mode).toBe('on');
    expect(ctx.deps.startNtfy).toHaveBeenCalledWith(config);
    ctx.background();
    await ctx.owner.stop();
    expect(ctx.deps.suspend).toHaveBeenCalledOnce();
  });
  it('권한을 거절하면 서비스를 켜지 않고 일반 모드로 돌아간다', async () => {
    const ctx = setup(); await ctx.owner.setScope(scope);
    vi.mocked(ctx.deps.permission).mockResolvedValue(false);
    await expect(ctx.owner.start(scope, config)).rejects.toThrow('알림 권한');
    expect(ctx.deps.service.start).not.toHaveBeenCalled();
    expect(ctx.owner.status).toMatchObject({ mode: 'error', permissionDenied: true });
  });
  it('서비스만 있고 headless가 없으면 성공으로 보이지 않는다', async () => {
    const ctx = setup(); await ctx.owner.setScope(scope);
    vi.mocked(ctx.deps.service.start).mockImplementation(async () => ctx.native({ running: true, headless: false, error: '' }));
    await expect(ctx.owner.start(scope, config)).rejects.toThrow('실행 상태');
    expect(ctx.deps.startNtfy).not.toHaveBeenCalled();
  });
  it('스코프 전환과 서비스 중단은 구독을 끄고 화면이 보일 때 Hermes 연결은 끊지 않는다', async () => {
    const ctx = setup(); await ctx.owner.setScope(scope); await ctx.owner.start(scope, config);
    await ctx.owner.setScope({ ...scope, profile: 'other' });
    expect(ctx.owner.status.mode).toBe('off');
    expect(ctx.deps.stopNtfy).toHaveBeenCalled();
    expect(ctx.deps.suspend).not.toHaveBeenCalled();
  });
  it('백그라운드 중지는 headless 종료와 native stop 완료를 기다리기 전에 Hermes 연결을 닫는다', async () => {
    const ctx = setup(); await ctx.owner.setScope(scope); await ctx.owner.start(scope, config);
    ctx.background();
    const order: string[] = [];
    let finishNative!: () => void;
    const nativePending = new Promise<void>(resolve => { finishNative = resolve; });
    vi.mocked(ctx.deps.suspend).mockImplementation(() => { order.push('suspend'); });
    vi.mocked(ctx.deps.service.stop).mockImplementation(async () => {
      order.push('native-stop'); await nativePending; ctx.native({ running: false, headless: false, error: '' });
    });
    const headless = ctx.owner.headlessTask().then(() => { order.push('headless-ended'); });
    const stopping = ctx.owner.stop();
    expect(order).toEqual(['suspend']);
    await vi.waitFor(() => expect(order).toContain('native-stop'));
    expect(order.indexOf('suspend')).toBeLessThan(order.indexOf('headless-ended'));
    expect(order.indexOf('suspend')).toBeLessThan(order.indexOf('native-stop'));
    finishNative(); await Promise.all([stopping, headless]);
    expect(ctx.deps.suspend).toHaveBeenCalledOnce();
  });
  it('화면이 보일 때 상시 모드를 중지하면 일반 모드의 Hermes 연결은 유지한다', async () => {
    const ctx = setup(); await ctx.owner.setScope(scope); await ctx.owner.start(scope, config);
    await ctx.owner.stop();
    expect(ctx.owner.status.mode).toBe('off');
    expect(ctx.deps.suspend).not.toHaveBeenCalled();
  });
  it('시작 중 스코프가 바뀌면 늦은 native start를 마친 뒤 stop하고 새 구독을 열지 않는다', async () => {
    const ctx = setup(); await ctx.owner.setScope(scope);
    let entered!: () => void;
    let finish!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const wait = new Promise<void>(resolve => { finish = resolve; });
    vi.mocked(ctx.deps.service.start).mockImplementation(async () => {
      entered(); await wait; ctx.native({ running: true, headless: true, error: '' });
    });
    vi.mocked(ctx.deps.service.stop).mockClear();
    const starting = ctx.owner.start(scope, config).catch(error => error);
    await started;
    const switching = ctx.owner.setScope({ ...scope, profile: 'other' });
    expect(ctx.deps.service.stop).not.toHaveBeenCalled();
    finish();
    await switching;
    expect(await starting).toBeInstanceOf(Error);
    expect(ctx.deps.service.stop).toHaveBeenCalledOnce();
    expect(ctx.owner.status.mode).toBe('off');
    expect(ctx.deps.startNtfy).not.toHaveBeenCalled();
  });
  it('권한 확인을 기다리는 중 스코프가 바뀌면 저장이나 서비스 시작을 하지 않는다', async () => {
    const ctx = setup(); await ctx.owner.setScope(scope);
    let finish!: (allowed: boolean) => void;
    vi.mocked(ctx.deps.permission).mockReturnValue(new Promise(resolve => { finish = resolve; }));
    const starting = ctx.owner.start(scope, config).catch(error => error);
    await ctx.owner.setScope({ ...scope, profile: 'other' });
    finish(true);
    expect(await starting).toBeInstanceOf(Error);
    expect(ctx.deps.save).not.toHaveBeenCalled();
    expect(ctx.deps.service.start).not.toHaveBeenCalled();
  });
  it('알림의 중지는 일반 모드로, 예기치 않은 서비스 종료는 오류로 표시한다', async () => {
    const ctx = setup(); await ctx.owner.setScope(scope); await ctx.owner.start(scope, config);
    ctx.background();
    ctx.native({ running: false, headless: false, error: 'user-stopped' });
    ctx.owner.serviceChanged({ running: false, headless: false, error: 'user-stopped' });
    await vi.waitFor(() => expect(ctx.owner.status.mode).toBe('off'));
    expect(ctx.deps.suspend).toHaveBeenCalledOnce();
    const other = setup(); await other.owner.setScope(scope); await other.owner.start(scope, config);
    other.native({ running: false, headless: false, error: '' });
    other.owner.serviceChanged({ running: false, headless: false, error: '' });
    await vi.waitFor(() => expect(other.owner.status.mode).toBe('error'));
    expect(other.owner.status.message).toContain('중지됐어');
  });
  it('Android 서비스 인스턴스가 파괴될 때까지 중지를 완료하지 않는다', async () => {
    const ctx = setup(); await ctx.owner.setScope(scope); await ctx.owner.start(scope, config);
    vi.mocked(ctx.deps.service.stop).mockImplementation(async () => ctx.native({ running: false, headless: false, alive: true, error: '' }));
    let finish!: () => void;
    vi.mocked(ctx.deps.sleep).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const stopping = ctx.owner.stop();
    await vi.waitFor(() => expect(ctx.deps.sleep).toHaveBeenCalled());
    await expect(ctx.owner.start(scope, config)).rejects.toThrow('중지');
    ctx.native({ running: false, headless: false, alive: false, error: '' }); finish();
    await stopping;
    expect(ctx.owner.status.mode).toBe('off');
  });
  it('복귀 뒤 알림 권한이 취소되면 구독을 중지하고 일반 모드로 알린다', async () => {
    const ctx = setup(); await ctx.owner.setScope(scope); await ctx.owner.start(scope, config);
    await ctx.owner.permissionRevoked();
    expect(ctx.owner.status.mode).toBe('error');
    expect(ctx.owner.status.message).toContain('알림 권한');
    expect(ctx.owner.status.permissionDenied).toBe(true);
    expect(ctx.deps.stopNtfy).toHaveBeenCalled();
    expect(ctx.deps.suspend).not.toHaveBeenCalled();
  });
});
