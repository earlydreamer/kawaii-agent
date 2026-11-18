import { MAX_IMAGE_BYTES, isSupportedImageType } from '../../../../../src/shared/protocol';
import { base64DecodedLength, hasImageSignature } from './attachment';

export type HistoryImageResult = { status: 'ready'; dataUrl: string } | { status: 'failed' };
const failed: HistoryImageResult = { status: 'failed' };

export function parseHistoryImage(payload: unknown): HistoryImageResult {
  const value = typeof payload === 'string' ? payload : payload && typeof payload === 'object' ? (payload as { dataUrl?: unknown }).dataUrl : undefined;
  if (typeof value !== 'string' || value.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4 + 64) return failed;
  const match = /^data:([^;]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
  if (!match || !isSupportedImageType(match[1])) return failed;
  const base64 = match[2];
  if (base64.length % 4 !== 0) return failed;
  const size = base64DecodedLength(base64);
  if (size < 1 || size > MAX_IMAGE_BYTES || !hasImageSignature(match[1], base64)) return failed;
  return { status: 'ready', dataUrl: value };
}

/** 화면의 모든 연결 세대가 공유한다. 옛 요청이 끝나기 전에도 동시 제한을 지킨다. */
export function createImageLimiter(concurrency: number) {
  const limit = Math.max(1, Math.floor(concurrency));
  const queue: Array<{ run(): void; cancel(): void }> = [];
  let active = 0;
  const pump = () => {
    while (active < limit && queue.length) { active++; queue.shift()!.run(); }
  };
  return {
    schedule(run: () => Promise<void>, cancel: () => void): () => void {
      const task = { run: () => { void Promise.resolve().then(run).finally(() => { active--; pump(); }); }, cancel };
      queue.push(task);
      pump();
      return () => {
        const index = queue.indexOf(task);
        if (index >= 0) { queue.splice(index, 1); task.cancel(); }
      };
    },
  };
}
export type HistoryImageLimiter = ReturnType<typeof createImageLimiter>;

/** 화면별 메모리 캐시. clear 후의 응답은 표시하지 않는다. */
export function createImageLoader(deps: { read(path: string): Promise<unknown>; concurrency: number; limiter?: HistoryImageLimiter }) {
  const limiter = deps.limiter ?? createImageLimiter(deps.concurrency);
  const cache = new Map<string, Promise<HistoryImageResult>>();
  const queued = new Set<() => void>();
  let epoch = 0;
  return {
    load(path: string): Promise<HistoryImageResult> {
      const existing = cache.get(path);
      if (existing) return existing;
      const mine = epoch;
      const promise = new Promise<HistoryImageResult>(resolve => {
        let cancel!: () => void;
        cancel = limiter.schedule(async () => {
          try {
            if (mine !== epoch) { resolve(failed); return; }
            const value = await deps.read(path);
            resolve(mine === epoch ? parseHistoryImage(value) : failed);
          } catch { resolve(failed); }
          finally { queued.delete(cancel); }
        }, () => { queued.delete(cancel); resolve(failed); });
        queued.add(cancel);
      });
      cache.set(path, promise);
      return promise;
    },
    clear() {
      epoch++;
      cache.clear();
      for (const cancel of [...queued]) cancel();
    },
  };
}
export type HistoryImageLoader = ReturnType<typeof createImageLoader>;
