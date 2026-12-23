import type { SessionFilePreview } from '../../../../../src/shared/session-file-links';

export const PREVIEW_LIMIT = 512 * 1024;
export const DOWNLOAD_LIMIT = 100 * 1024 * 1024;
export class SaveCleanupError extends Error {
  constructor() { super('저장에 실패했고 만든 파일을 지우지 못했어요. 선택한 폴더를 확인해주세요.'); }
}

/** UTF-8 바이트 수. RN 런타임에 Node Buffer가 없어 코드 포인트로 센다. */
function utf8Size(text: string): number {
  let size = 0;
  for (const char of text) {
    const n = char.codePointAt(0)!;
    size += n <= 0x7f ? 1 : n <= 0x7ff ? 2 : n <= 0xffff ? 3 : 4;
    if (size > PREVIEW_LIMIT + 2) break;
  }
  return size;
}

export function parseFilePreview(value: unknown): SessionFilePreview | { error: string } {
  const record = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  if (typeof record.text !== 'string' || record.text.length > PREVIEW_LIMIT
    || typeof record.binary !== 'boolean' || typeof record.truncated !== 'boolean'
    || typeof record.byteSize !== 'number' || !Number.isSafeInteger(record.byteSize) || record.byteSize < 0) {
    return { error: '파일 미리보기 응답을 확인하지 못했어요.' };
  }
  // 서버는 512KiB에서 바이트를 자른 뒤 UTF-8 errors='replace'로 해독한다.
  // 마지막 한 문자가 잘리면 U+FFFD로 바뀌어 재인코딩 길이가 최대 2바이트 늘 수 있다.
  const tailAllowance = record.truncated && record.byteSize > PREVIEW_LIMIT && record.text.endsWith('\uFFFD') ? 2 : 0;
  if (utf8Size(record.text) > PREVIEW_LIMIT + tailAllowance) return { error: '파일 미리보기 응답을 확인하지 못했어요.' };
  return { text: record.binary ? '' : record.text, byteSize: record.byteSize, truncated: record.truncated,
    ...(record.binary ? { binary: true } : {}) };
}

export interface FileAccess {
  current(): boolean;
  read(): Promise<unknown>;
  download(signal: AbortSignal): Promise<Response>;
}

export interface SaveDestination {
  write(chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
  discard(): Promise<void>;
}

/** 원본 응답을 사용자가 만든 새 파일에 제한을 지키며 쓴다. 실패하면 새 파일을 지운다. */
export async function saveOriginal(deps: {
  access: FileAccess;
  signal: AbortSignal;
  choose(): Promise<(() => Promise<SaveDestination>) | null>;
}): Promise<'saved' | 'cancelled'> {
  const current = () => !deps.signal.aborted && deps.access.current();
  if (!current()) throw new Error('현재 대화의 파일이 아니에요.');
  const create = await deps.choose();
  if (!create) return 'cancelled';
  if (!current()) throw new Error('저장 위치를 고르는 동안 대화가 바뀌었어요.');
  const response = await deps.access.download(deps.signal);
  if (!current()) { await response.body?.cancel().catch(() => undefined); throw new Error('파일을 읽는 동안 대화가 바뀌었어요.'); }
  const length = response.headers.get('content-length');
  const numericLength = length && /^\d+$/.test(length) ? Number(length) : undefined;
  if (numericLength !== undefined && numericLength > DOWNLOAD_LIMIT) {
    await response.body?.cancel().catch(() => undefined);
    throw new Error('파일이 저장 크기 제한을 넘었어요.');
  }
  // 압축 전송의 Content-Length는 디코딩된 바이트 수와 다를 수 있다.
  const encoding = response.headers.get('content-encoding')?.trim().toLowerCase();
  const expectedLength = typeof numericLength === 'number' && Number.isSafeInteger(numericLength) && (!encoding || encoding === 'identity')
    ? numericLength : undefined;
  if (!response.body) throw new Error('파일 내용을 받지 못했어요.');
  let destination: SaveDestination | undefined;
  const reader = response.body.getReader();
  try {
    destination = await create();
    let size = 0;
    for (;;) {
      if (!current()) throw new Error('파일을 저장하는 동안 대화가 바뀌었어요.');
      const next = await reader.read();
      if (!current()) throw new Error('파일을 저장하는 동안 대화가 바뀌었어요.');
      if (next.done) break;
      size += next.value.byteLength;
      if (size > DOWNLOAD_LIMIT) throw new Error('파일이 저장 크기 제한을 넘었어요.');
      await destination.write(next.value);
    }
    if (expectedLength !== undefined && size !== expectedLength) throw new Error('파일 원본을 끝까지 받지 못했어요.');
    if (!current()) throw new Error('파일을 저장하는 동안 대화가 바뀌었어요.');
    await destination.close();
    if (!current()) throw new Error('파일을 저장하는 동안 대화가 바뀌었어요.');
    return 'saved';
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    if (destination) {
      try { await destination.discard(); } catch { throw new SaveCleanupError(); }
    }
    throw error;
  } finally { reader.releaseLock(); }
}
