import { describe, expect, it, vi } from 'vitest';
import { DOWNLOAD_LIMIT, PREVIEW_LIMIT, parseFilePreview, saveOriginal, type FileAccess, type SaveDestination } from './file-preview';

describe('파일 미리보기', () => {
  it('서버의 원본 크기가 512KiB보다 커도 잘린 앞부분을 보인다', () => {
    expect(parseFilePreview({ text: '앞부분', byteSize: 700000, binary: false, truncated: true }))
      .toEqual({ text: '앞부분', byteSize: 700000, truncated: true });
  });
  it.each(['가', '🙂'])('한도에서 %s의 UTF-8이 잘려 끝이 대체 문자가 되어도 앞부분을 보인다', char => {
    const source = Buffer.concat([Buffer.alloc(PREVIEW_LIMIT - 1, 0x61), Buffer.from(char)]);
    const text = new TextDecoder().decode(source.subarray(0, PREVIEW_LIMIT));
    expect(text.endsWith('\uFFFD')).toBe(true);
    expect(Buffer.byteLength(text)).toBe(PREVIEW_LIMIT + 2);
    expect(parseFilePreview({ text, byteSize: source.length, binary: false, truncated: true }))
      .toEqual({ text, byteSize: source.length, truncated: true });
  });
  it('잘린 끝의 대체 문자가 아닌 초과와 2바이트를 넘는 초과는 거절한다', () => {
    const truncated = { byteSize: PREVIEW_LIMIT + 5, binary: false, truncated: true };
    const tail = 'a'.repeat(PREVIEW_LIMIT - 1) + '\uFFFD';
    expect(parseFilePreview({ ...truncated, text: 'a'.repeat(PREVIEW_LIMIT + 1) })).toHaveProperty('error');
    expect(parseFilePreview({ ...truncated, text: 'a'.repeat(PREVIEW_LIMIT) + '\uFFFD' })).toHaveProperty('error');
    expect(parseFilePreview({ ...truncated, text: tail, truncated: false })).toHaveProperty('error');
    expect(parseFilePreview({ ...truncated, text: tail, byteSize: PREVIEW_LIMIT })).toHaveProperty('error');
  });
  it('바이너리 내용은 버리고 잘못된 응답과 512KiB 초과 텍스트는 거절한다', () => {
    expect(parseFilePreview({ text: '비밀', byteSize: 4, binary: true, truncated: false }))
      .toEqual({ text: '', byteSize: 4, truncated: false, binary: true });
    for (const value of [null, {}, { text: '', byteSize: -1, binary: false, truncated: false },
      { text: '한'.repeat(Math.floor(PREVIEW_LIMIT / 3) + 1), byteSize: 1, binary: false, truncated: false }]) {
      expect(parseFilePreview(value)).toHaveProperty('error');
    }
  });
});

describe('원본 저장', () => {
  const setup = (response: Response) => {
    let current = true;
    const access: FileAccess = { current: () => current, read: vi.fn(), download: vi.fn(async () => response) };
    const chunks: number[] = [];
    const destination: SaveDestination = {
      write: vi.fn(async bytes => { chunks.push(...bytes); }), close: vi.fn(async () => undefined), discard: vi.fn(async () => undefined),
    };
    const create = vi.fn(async () => destination);
    const choose = vi.fn(async () => create);
    return { access, create, choose, destination, chunks, stale: () => { current = false; } };
  };
  it('미리보기와 무관하게 원본 바이트를 새 파일에 쓴다', async () => {
    const bytes = new Uint8Array([0, 255, 4, 128]);
    const ctx = setup(new Response(bytes));
    await expect(saveOriginal({ access: ctx.access, choose: ctx.choose, signal: new AbortController().signal })).resolves.toBe('saved');
    expect(ctx.chunks).toEqual([...bytes]);
    expect(ctx.destination.close).toHaveBeenCalledOnce();
    expect(ctx.destination.discard).not.toHaveBeenCalled();
  });
  it.each([0, 2, 5])('Content-Length보다 받은 바이트가 다르면(%s바이트) 부분 파일을 폐기한다', async size => {
    const ctx = setup(new Response(new Uint8Array(size), { headers: { 'content-length': '4' } }));
    await expect(saveOriginal({ access: ctx.access, choose: ctx.choose, signal: new AbortController().signal })).rejects.toThrow('끝까지 받지 못했어');
    expect(ctx.destination.close).not.toHaveBeenCalled();
    expect(ctx.destination.discard).toHaveBeenCalledOnce();
  });
  it('identity 응답은 길이가 같아야 하고 압축 응답의 길이는 디코딩 결과와 비교하지 않는다', async () => {
    const identity = setup(new Response(new Uint8Array([1, 2]), { headers: { 'content-length': '2', 'content-encoding': 'Identity' } }));
    await expect(saveOriginal({ access: identity.access, choose: identity.choose, signal: new AbortController().signal })).resolves.toBe('saved');
    const compressed = setup(new Response(new Uint8Array([1, 2]), { headers: { 'content-length': '1', 'content-encoding': 'gzip' } }));
    await expect(saveOriginal({ access: compressed.access, choose: compressed.choose, signal: new AbortController().signal })).resolves.toBe('saved');
  });
  it('선택 취소는 다운로드 없이 끝난다', async () => {
    const ctx = setup(new Response('x'));
    await expect(saveOriginal({ access: ctx.access, choose: async () => null, signal: new AbortController().signal })).resolves.toBe('cancelled');
    expect(ctx.access.download).not.toHaveBeenCalled();
  });
  it('크기 헤더가 상한을 넘으면 파일을 만들지 않는다', async () => {
    const ctx = setup(new Response('x', { headers: { 'content-length': String(DOWNLOAD_LIMIT + 1) } }));
    await expect(saveOriginal({ access: ctx.access, choose: ctx.choose, signal: new AbortController().signal })).rejects.toThrow('크기 제한');
    expect(ctx.create).not.toHaveBeenCalled();
  });
  it('내용이 상한을 넘거나 대화가 바뀌면 작성한 부분 파일을 폐기한다', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let sent = 0;
    const stream = new ReadableStream<Uint8Array>({ pull(controller) { if (sent++ < 101) controller.enqueue(chunk); else controller.close(); } });
    const ctx = setup(new Response(stream));
    ctx.destination.write = vi.fn(async () => undefined);
    await expect(saveOriginal({ access: ctx.access, choose: ctx.choose, signal: new AbortController().signal })).rejects.toThrow('크기 제한');
    expect(ctx.destination.discard).toHaveBeenCalledOnce();
    const other = setup(new Response(new Uint8Array([1, 2])));
    other.destination.write = vi.fn(async () => { other.stale(); });
    await expect(saveOriginal({ access: other.access, choose: other.choose, signal: new AbortController().signal })).rejects.toThrow('대화가 바뀌었어');
    expect(other.destination.discard).toHaveBeenCalledOnce();
  });
  it('부분 파일 삭제에 실패하면 사용자가 폴더를 확인할 수 있게 알린다', async () => {
    const ctx = setup(new Response(new Uint8Array([1])));
    ctx.destination.write = vi.fn(async () => { throw new Error('write failed'); });
    ctx.destination.discard = vi.fn(async () => { throw new Error('delete failed'); });
    await expect(saveOriginal({ access: ctx.access, choose: ctx.choose, signal: new AbortController().signal })).rejects.toThrow('만든 파일을 지우지 못했어');
  });
});
