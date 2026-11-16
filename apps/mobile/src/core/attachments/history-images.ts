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

/** 화면별 메모리 캐시와 제한된 동시 요청. clear 후의 응답은 표시하지 않는다. */
export function createImageLoader(deps: { read(path: string): Promise<unknown>; concurrency: number }) {
  const limit = Math.max(1, Math.floor(deps.concurrency));
  const cache = new Map<string, Promise<HistoryImageResult>>();
  const queue: Array<() => void> = [];
  let active = 0;
  let epoch = 0;
  const pump = () => { while (active < limit && queue.length) queue.shift()!(); };
  return {
    load(path: string): Promise<HistoryImageResult> {
      const existing = cache.get(path);
      if (existing) return existing;
      const mine = epoch;
      let start!: () => void;
      const promise = new Promise<HistoryImageResult>(resolve => {
        start = () => {
          if (mine !== epoch) { resolve(failed); return; }
          active++;
          void Promise.resolve().then(() => mine === epoch ? deps.read(path) : Promise.reject()).then(value => mine !== epoch ? failed : parseHistoryImage(value), () => failed)
            .then(resolve).finally(() => { if (mine === epoch) { active--; pump(); } });
        };
      });
      cache.set(path, promise);
      queue.push(start);
      pump();
      return promise;
    },
    clear() {
      epoch++;
      active = 0;
      cache.clear();
      for (const start of queue.splice(0)) start();
    },
  };
}
export type HistoryImageLoader = ReturnType<typeof createImageLoader>;
