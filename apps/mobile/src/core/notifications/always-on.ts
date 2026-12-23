import type { NtfyConfig, NtfyState } from './ntfy';
import type { NotificationScope } from './secure-config';

export interface ServiceStatus { running: boolean; headless: boolean; error: string; alive?: boolean }
export interface AlwaysOnStatus { mode: 'off' | 'starting' | 'on' | 'stopping' | 'error'; ntfy: NtfyState; notifications: boolean; watch: boolean; message: string; permissionDenied: boolean }
export interface AlwaysOnDeps {
  service: { start(): Promise<void>; stop(): Promise<void>; status(): ServiceStatus; headlessReady(): void };
  permission(): Promise<boolean>;
  save(scope: NotificationScope, config: NtfyConfig): Promise<void>;
  startNtfy(config: NtfyConfig): void;
  stopNtfy(): void;
  wake(): Promise<void>;
  suspend(): void;
  foreground(): boolean;
  sleep(ms: number): Promise<void>;
  changed(status: AlwaysOnStatus): void;
}

const sameScope = (a: NotificationScope | null, b: NotificationScope | null) =>
  !!a && !!b && a.baseUrl === b.baseUrl && a.profile === b.profile && a.owner === b.owner;

/** 서비스와 headless task가 둘 다 살아 있을 때만 상시 모드로 표시한다. */
export class AlwaysOn {
  private scope: NotificationScope | null = null;
  private epoch = 0;
  private requested = false;
  private seenRunning = false;
  private taskDone?: () => void;
  private nativeQueue: Promise<void> = Promise.resolve();
  private stopping?: Promise<void>;
  private value: AlwaysOnStatus = { mode: 'off', ntfy: 'idle', notifications: false, watch: false, message: '', permissionDenied: false };
  constructor(private readonly deps: AlwaysOnDeps) {}
  get status() { return this.value; }
  private set(patch: Partial<AlwaysOnStatus>) { this.value = { ...this.value, ...patch }; this.deps.changed(this.value); }

  private native(operation: () => Promise<void>) {
    const result = this.nativeQueue.then(operation);
    this.nativeQueue = result.catch(() => undefined);
    return result;
  }

  async setScope(scope: NotificationScope | null) {
    if ((!scope && !this.scope) || sameScope(scope, this.scope)) return;
    this.scope = scope;
    await this.stop();
  }

  async start(scope: NotificationScope, config?: NtfyConfig) {
    if (!sameScope(scope, this.scope) || !scope.profile || !this.deps.foreground()) throw new Error('먼저 서버와 프로필을 확인해주세요.');
    if (this.value.mode === 'on') {
      if (config && !this.value.notifications) {
        const run = this.epoch;
        await this.deps.save(scope, config);
        if (run !== this.epoch || !sameScope(scope, this.scope) || !this.deps.foreground() || this.value.mode !== 'on') throw new Error('연결 범위가 바뀌었어요.');
        this.deps.startNtfy(config);
        this.set({ notifications: true });
      } else if (!config) this.set({ watch: true });
      return;
    }
    if (this.requested || this.stopping) throw new Error('상시 연결을 이미 시작하거나 중지하고 있어요.');
    if (this.deps.service.status().running || this.deps.service.status().alive) throw new Error('이전 상시 연결 서비스가 아직 종료되지 않았어요.');
    this.requested = true;
    this.seenRunning = false;
    const run = ++this.epoch;
    this.set({ mode: 'starting', ntfy: 'idle', message: '', permissionDenied: false });
    let permissionDenied = false;
    try {
      if (!await this.deps.permission()) { permissionDenied = true; throw new Error('알림 권한이 없어요. 일반 모드로 사용할게요.'); }
      if (run !== this.epoch || !sameScope(scope, this.scope) || !this.deps.foreground()) throw new Error('연결 범위가 바뀌었어요.');
      if (config) await this.deps.save(scope, config);
      if (run !== this.epoch || !sameScope(scope, this.scope) || !this.deps.foreground()) throw new Error('연결 범위가 바뀌었어요.');
      // 늦은 native start가 스코프 전환이나 중지 뒤에 서비스를 되살리지 않도록 직렬화한다.
      await this.native(async () => {
        if (run !== this.epoch || !sameScope(scope, this.scope) || !this.deps.foreground()) throw new Error('연결 범위가 바뀌었어요.');
        await this.deps.service.start();
      });
      for (let i = 0; i < 100; i++) {
        if (run !== this.epoch || !sameScope(scope, this.scope)) throw new Error('연결 범위가 바뀌었어요.');
        const status = this.deps.service.status();
        if (status.error) throw new Error('상시 연결 서비스를 시작하지 못했어요.');
        if (status.running) this.seenRunning = true;
        if (status.running && status.headless) {
          if (config) this.deps.startNtfy(config);
          this.set({ mode: 'on', notifications: !!config, watch: !config, message: '' });
          await this.deps.wake().catch(() => undefined);
          return;
        }
        await this.deps.sleep(100);
      }
      throw new Error('상시 연결 서비스의 실행 상태를 확인하지 못했어요.');
    } catch (error) {
      if (run === this.epoch) {
        await this.stop();
        this.set({ mode: 'error', message: error instanceof Error ? error.message : '상시 연결을 시작하지 못했어요.', permissionDenied });
      }
      throw error;
    }
  }

  async stopNotifications() {
    this.deps.stopNtfy();
    this.set({ notifications: false, ntfy: 'idle' });
    if (!this.value.watch) await this.stop();
  }

  async stopWatch() {
    this.set({ watch: false });
    if (!this.value.notifications) await this.stop();
  }

  async stop() {
    ++this.epoch;
    this.requested = false;
    this.seenRunning = false;
    this.deps.stopNtfy();
    if (this.stopping) return this.stopping;
    // headless task를 끝내면 백그라운드 JS 타이머가 멈출 수 있으므로 Hermes 연결부터 동기적으로 닫는다.
    const suspended = !this.deps.foreground();
    if (suspended) this.deps.suspend();
    this.taskDone?.();
    this.taskDone = undefined;
    this.set({ mode: 'stopping', ntfy: 'idle', notifications: false, watch: false, message: '', permissionDenied: false });
    const pending = (async () => {
      try {
        await this.native(() => this.deps.service.stop());
        // Android stopService는 onDestroy 이전에 반환될 수 있다. 다음 start는 실제 종료 뒤에 허용한다.
        for (let i = 0; i < 50 && (this.deps.service.status().running || this.deps.service.status().alive); i++) {
          await this.deps.sleep(100);
        }
        if (this.deps.service.status().running || this.deps.service.status().alive) throw new Error('상시 연결 서비스가 아직 실행 중이에요.');
        this.set({ mode: 'off', message: '' });
      } catch (error) {
        this.set({ mode: 'error', message: '상시 연결 서비스를 중지하지 못했어요.' });
        throw error;
      } finally { if (!suspended && !this.deps.foreground()) this.deps.suspend(); }
    })();
    this.stopping = pending;
    try { await pending; } finally { if (this.stopping === pending) this.stopping = undefined; }
  }

  serviceChanged(status: ServiceStatus) {
    if (status.running) this.seenRunning = true;
    if (((!status.running || !status.headless) && this.value.mode === 'on')
      || (!status.running && this.seenRunning && this.requested)) {
      const stoppedByUser = status.error === 'user-stopped';
      const stopping = this.epoch + 1;
      void this.stop().then(() => {
        if (!stoppedByUser && this.epoch === stopping) this.set({ mode: 'error', message: '상시 연결 서비스가 중지됐어요. 다시 켜주세요.' });
      }).catch(() => undefined);
    }
  }

  ntfyChanged(state: NtfyState) { if (this.requested) this.set({ ntfy: state }); }

  async permissionRevoked() {
    if (!this.requested) return;
    const stopping = this.epoch + 1;
    await this.stop();
    if (this.epoch === stopping) this.set({ mode: 'error', message: '알림 권한이 없어요. 일반 모드로 사용할게요.', permissionDenied: true });
  }

  /** RN의 활성 headless task를 서비스와 같은 수명으로 유지한다. */
  headlessTask(): Promise<void> {
    if (!this.deps.service.status().running) return Promise.resolve();
    return new Promise(resolve => {
      this.taskDone?.();
      this.taskDone = resolve;
      if (!this.deps.service.status().running) { this.taskDone = undefined; resolve(); return; }
      this.deps.service.headlessReady();
    });
  }
}
