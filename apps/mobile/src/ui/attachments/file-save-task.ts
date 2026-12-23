import { SaveCleanupError, type FileAccess } from '../../core/attachments/file-preview';

export interface FileSaveState {
  phase: 'idle' | 'saving' | 'cancelling';
  message: string;
}

/** 선택기와 다운로드가 화면 복귀를 거쳐도 한 저장 작업으로 남도록 상태를 소유한다. */
export class FileSaveTask {
  private value: FileSaveState = { phase: 'idle', message: '' };
  private listeners = new Set<() => void>();
  private controller?: AbortController;
  private mounted = false;
  private abortReason: 'user' | 'invalidated' | null = null;

  constructor(private readonly access: FileAccess,
    private readonly save: (signal: AbortSignal) => Promise<'saved' | 'cancelled'>,
    private readonly cleanupFailedAfterClose: (message: string) => void) {}

  getSnapshot = () => this.value;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  private set(value: FileSaveState) { this.value = value; for (const listener of this.listeners) listener(); }

  mount() {
    this.mounted = true;
    return () => { this.mounted = false; this.controller?.abort(); };
  }

  async start(): Promise<void> {
    if (!this.mounted || this.controller || !this.access.current()) return;
    const controller = new AbortController();
    this.controller = controller;
    this.abortReason = null;
    this.set({ phase: 'saving', message: '' });
    try {
      const result = await this.save(controller.signal);
      if (this.mounted) this.set({ phase: 'saving', message: result === 'saved' ? '파일을 저장했어요.'
        : this.abortReason === 'invalidated' ? '대화나 연결이 바뀌어 저장을 중단했어요.' : '저장을 취소했어요. 파일은 만들지 않았어요.' });
    } catch (error) {
      if (error instanceof SaveCleanupError && !this.mounted) this.cleanupFailedAfterClose(error.message);
      else if (this.mounted) this.set({ phase: 'saving', message: error instanceof SaveCleanupError ? error.message
        : this.abortReason === 'invalidated' ? '대화나 연결이 바뀌어 저장을 중단했어요.'
          : controller.signal.aborted ? '저장을 취소했어요.' : '파일을 저장하지 못했어요. 다시 시도해주세요.' });
    } finally {
      if (this.controller === controller) this.controller = undefined;
      if (this.mounted) this.set({ ...this.value, phase: 'idle' });
    }
  }

  private abort(reason: 'user' | 'invalidated') {
    if (!this.controller || this.abortReason) return;
    this.abortReason = reason;
    this.set({ ...this.value, phase: 'cancelling' });
    this.controller.abort();
  }

  cancel() { this.abort('user'); }
  invalidate() { this.abort('invalidated'); }
}
