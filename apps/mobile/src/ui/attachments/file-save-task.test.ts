import { describe, expect, it, vi } from 'vitest';
import { SaveCleanupError, type FileAccess } from '../../core/attachments/file-preview';
import { FileSaveTask } from './file-save-task';

const access = (current: () => boolean): FileAccess => ({ current, read: vi.fn(), download: vi.fn() });

describe('파일 저장 화면 상태', () => {
  it('확인 상태가 잠시 바뀌어도 진행 중 상태와 완료 결과를 보존한다', async () => {
    let current = true;
    let finish!: (result: 'saved') => void;
    const save = vi.fn(() => new Promise<'saved'>(resolve => { finish = resolve; }));
    const task = new FileSaveTask(access(() => current), save, vi.fn());
    task.mount();
    const pending = task.start();
    current = false;
    expect(task.getSnapshot()).toMatchObject({ phase: 'saving', message: '' });
    await task.start();
    expect(save).toHaveBeenCalledOnce();
    current = true;
    finish('saved');
    await pending;
    expect(task.getSnapshot()).toEqual({ phase: 'idle', message: '파일을 저장했어요.' });
  });

  it('참조가 일시적으로 유효하지 않아도 이미 시작한 저장은 취소할 수 있다', async () => {
    let current = true;
    let signal!: AbortSignal;
    const save = vi.fn((next: AbortSignal) => new Promise<'saved'>((_resolve, reject) => {
      signal = next;
      next.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const task = new FileSaveTask(access(() => current), save, vi.fn());
    task.mount();
    const pending = task.start();
    current = false;
    task.cancel();
    expect(signal.aborted).toBe(true);
    expect(task.getSnapshot().phase).toBe('cancelling');
    await pending;
    expect(task.getSnapshot()).toEqual({ phase: 'idle', message: '저장을 취소했어요.' });
  });

  it('참조나 프로필이 무효화되면 대기 중인 스트림을 즉시 중단하고 이유를 알린다', async () => {
    let current = true;
    let signal!: AbortSignal;
    const save = vi.fn((next: AbortSignal) => new Promise<'saved'>((_resolve, reject) => {
      signal = next;
      next.addEventListener('abort', () => reject(new Error('aborted')));
    }));
    const task = new FileSaveTask(access(() => current), save, vi.fn());
    task.mount();
    const pending = task.start();
    current = false;
    task.invalidate();
    expect(signal.aborted).toBe(true);
    expect(task.getSnapshot().phase).toBe('cancelling');
    await pending;
    expect(task.getSnapshot()).toEqual({ phase: 'idle', message: '대화나 연결이 바뀌어 저장을 중단했어요.' });
  });

  it('무효화 중 시스템 선택기가 취소를 반환해도 연결 변경으로 중단됐다고 알린다', async () => {
    const save = vi.fn((signal: AbortSignal) => new Promise<'cancelled'>(resolve => {
      signal.addEventListener('abort', () => resolve('cancelled'));
    }));
    const task = new FileSaveTask(access(() => true), save, vi.fn());
    task.mount();
    const pending = task.start();
    task.invalidate();
    await pending;
    expect(task.getSnapshot()).toEqual({ phase: 'idle', message: '대화나 연결이 바뀌어 저장을 중단했어요.' });
  });

  it('무효화 뒤 부분 파일을 지우지 못했으면 시트에서 정리 실패를 알린다', async () => {
    let current = true;
    const save = vi.fn((signal: AbortSignal) => new Promise<'saved'>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(new SaveCleanupError()));
    }));
    const notify = vi.fn();
    const task = new FileSaveTask(access(() => current), save, notify);
    task.mount();
    const pending = task.start();
    current = false;
    task.invalidate();
    await pending;
    expect(task.getSnapshot().phase).toBe('idle');
    expect(task.getSnapshot().message).toContain('만든 파일을 지우지 못했어');
    expect(notify).not.toHaveBeenCalled();
  });

  it('닫힌 뒤 부분 파일 정리가 실패하면 별도 알림으로 전달한다', async () => {
    let fail!: (error: Error) => void;
    const save = vi.fn(() => new Promise<'saved'>((_resolve, reject) => { fail = reject; }));
    const notify = vi.fn();
    const task = new FileSaveTask(access(() => true), save, notify);
    const unmount = task.mount();
    const pending = task.start();
    unmount();
    fail(new SaveCleanupError());
    await pending;
    expect(notify).toHaveBeenCalledOnce();
    expect(notify).toHaveBeenCalledWith(expect.stringContaining('만든 파일을 지우지 못했어'));
  });
});
