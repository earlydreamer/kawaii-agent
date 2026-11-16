import { describe, expect, it, vi } from 'vitest';
import { MAX_IMAGE_BYTES } from '../../../../../src/shared/protocol';
import { createImageLimiter, createImageLoader, parseHistoryImage } from './history-images';

const png = 'data:image/png;base64,iVBORw0KGgo=';
const deferred = () => { let resolve!: (value: unknown) => void; const promise = new Promise<unknown>(done => { resolve = done; }); return { promise, resolve }; };

describe('이력 이미지', () => {
  it('지원 형식과 바이트 크기·시그니처를 검증한다', () => {
    expect(parseHistoryImage({ dataUrl: png })).toEqual({ status: 'ready', dataUrl: png });
    expect(parseHistoryImage('data:image/bmp;base64,iVBORw0KGgo=')).toEqual({ status: 'failed' });
    expect(parseHistoryImage('data:image/png;base64,AAAA')).toEqual({ status: 'failed' });
    expect(parseHistoryImage('data:image/png;base64,?')).toEqual({ status: 'failed' });
    expect(parseHistoryImage(`data:image/png;base64,${'A'.repeat(Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 4)}`)).toEqual({ status: 'failed' });
  });
  it('요청은 셋까지 실행하고 같은 경로는 한 번만 읽는다', async () => {
    const tasks = [deferred(), deferred(), deferred(), deferred()];
    const read = vi.fn((path: string) => tasks[Number(path)].promise);
    const loader = createImageLoader({ read, concurrency: 3 });
    const requests = ['0', '1', '2', '3', '0'].map(path => loader.load(path));
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    tasks[0].resolve({ dataUrl: png });
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4));
    tasks.slice(1).forEach(task => task.resolve({ dataUrl: png }));
    expect((await Promise.all(requests)).every(result => result.status === 'ready')).toBe(true);
    expect(read.mock.calls.filter(([path]) => path === '0')).toHaveLength(1);
  });
  it('실패도 캐시하고 clear는 대기열과 늦은 응답을 폐기한다', async () => {
    const gate = deferred();
    const read = vi.fn((path: string) => path === 'slow' ? gate.promise : Promise.reject(new Error('network')));
    const loader = createImageLoader({ read, concurrency: 1 });
    expect(await loader.load('bad')).toEqual({ status: 'failed' });
    expect(await loader.load('bad')).toEqual({ status: 'failed' });
    expect(read).toHaveBeenCalledTimes(1);
    const slow = loader.load('slow');
    const queued = loader.load('queued');
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(2));
    loader.clear();
    gate.resolve({ dataUrl: png });
    expect(await slow).toEqual({ status: 'failed' });
    expect(await queued).toEqual({ status: 'failed' });
    expect(await loader.load('new')).toEqual({ status: 'failed' });
    expect(read).toHaveBeenCalledTimes(3);
  });
  it('스코프가 바뀌어도 이전 세 요청이 끝나기 전에는 새 요청을 시작하지 않는다', async () => {
    const tasks = [deferred(), deferred(), deferred(), deferred()];
    const read = vi.fn((path: string) => tasks[Number(path)].promise);
    const limiter = createImageLimiter(3);
    const previous = createImageLoader({ read, concurrency: 3, limiter });
    const old = ['0', '1', '2'].map(path => previous.load(path));
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(3));
    previous.clear();
    const next = createImageLoader({ read, concurrency: 3, limiter });
    const fresh = next.load('3');
    await Promise.resolve();
    expect(read).toHaveBeenCalledTimes(3);
    tasks[0].resolve({ dataUrl: png });
    await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(4));
    tasks.slice(1).forEach(task => task.resolve({ dataUrl: png }));
    expect((await Promise.all(old)).every(result => result.status === 'failed')).toBe(true);
    expect(await fresh).toEqual({ status: 'ready', dataUrl: png });
  });
});
