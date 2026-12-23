import { describe, expect, it, vi } from 'vitest';
import { MAX_IMAGE_BYTES } from '../../../../../src/shared/protocol';
import { MOBILE_FILE_MAX_BYTES } from '../../core/attachments/attachment';
import {
  COUNT_CAP_MESSAGE,
  READ_FAILED_MESSAGE,
  collectConverted,
  convertDocumentAsset,
  convertImageAsset,
  convertSequentially,
  type ConvertDeps,
} from './picker-convert';

const IMAGE_MESSAGE = '유효한 PNG, JPEG, WebP, GIF 이미지만 10MB까지 첨부할 수 있어요.';
const FILE_MESSAGE = '유효한 파일만 첨부할 수 있어요.';
const MOBILE_MESSAGE = '폰에서는 20MB까지 첨부할 수 있어요.';

const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const bytesBase64 = (head: number[], total = head.length) => {
  const bytes = new Uint8Array(total);
  bytes.set(head);
  return Buffer.from(bytes).toString('base64');
};
const PNG_BASE64 = bytesBase64(PNG_HEAD, 64);
const JPEG_BASE64 = bytesBase64([0xff, 0xd8, 0xff, 0xe0], 64);

function makeDeps(overrides: Partial<ConvertDeps> = {}) {
  let id = 0;
  const deps: ConvertDeps = {
    readBase64: vi.fn(async () => PNG_BASE64),
    sizeOf: vi.fn(() => undefined),
    remove: vi.fn(),
    newId: () => `id-${id++}`,
    ...overrides,
  };
  return deps;
}

describe('convertImageAsset', () => {
  it('유효한 PNG의 미리보기는 메모리에 두고 선택기 캐시는 지운다', async () => {
    const deps = makeDeps();
    const result = await convertImageAsset(
      { uri: 'file:///cache/a.png', fileName: 'shot.png', fileSize: 64, mimeType: 'image/png' },
      deps,
    );
    expect(result).toEqual({
      ok: true,
      attachment: {
        kind: 'image',
        id: 'id-0',
        name: 'shot.png',
        mimeType: 'image/png',
        size: 64,
        contentBase64: PNG_BASE64,
        previewUri: `data:image/png;base64,${PNG_BASE64}`,
      },
    });
    expect(deps.remove).toHaveBeenCalledWith('file:///cache/a.png');
  });

  it('MIME이 없으면 파일명 확장자로 짐작한다', async () => {
    const deps = makeDeps({ readBase64: vi.fn(async () => JPEG_BASE64) });
    const result = await convertImageAsset({ uri: 'file:///cache/x', fileName: 'IMG_1.JPG', fileSize: 64 }, deps);
    expect(result.ok && result.attachment.mimeType).toBe('image/jpeg');
  });

  it('파일명이 없으면 URI 확장자로 짐작하고, image/jpg 별칭을 jpeg로 본다', async () => {
    const deps = makeDeps({ readBase64: vi.fn(async () => JPEG_BASE64) });
    const byUri = await convertImageAsset({ uri: 'file:///cache/x.jpeg', fileSize: 64 }, deps);
    expect(byUri.ok && byUri.attachment.mimeType).toBe('image/jpeg');
    const alias = await convertImageAsset({ uri: 'file:///cache/x', fileSize: 64, mimeType: 'image/jpg' }, deps);
    expect(alias.ok && alias.attachment.mimeType).toBe('image/jpeg');
  });

  it('선택기 MIME이 있으면 확장자보다 우선한다', async () => {
    const deps = makeDeps();
    const result = await convertImageAsset(
      { uri: 'file:///cache/x.png', fileName: 'x.png', fileSize: 64, mimeType: 'image/heic' },
      deps,
    );
    expect(result).toEqual({ ok: false, message: IMAGE_MESSAGE });
    expect(deps.readBase64).not.toHaveBeenCalled();
  });

  it('HEIC·AVIF·MIME 없음은 읽지 않고 이미지 메시지로 거절한다', async () => {
    const deps = makeDeps();
    for (const asset of [
      { uri: 'file:///c/a.heic', fileSize: 64, mimeType: 'image/heic' },
      { uri: 'file:///c/a.avif', fileSize: 64, mimeType: 'image/avif' },
      { uri: 'file:///c/a', fileSize: 64 },
    ]) {
      expect(await convertImageAsset(asset, deps)).toEqual({ ok: false, message: IMAGE_MESSAGE });
    }
    expect(deps.readBase64).not.toHaveBeenCalled();
  });

  it('10MB를 넘는 이미지는 읽지 않고 거절하고, 정확히 10MB는 읽는다', async () => {
    const deps = makeDeps({ readBase64: vi.fn(async () => bytesBase64(PNG_HEAD, MAX_IMAGE_BYTES)) });
    const over = await convertImageAsset({ uri: 'file:///c/a.png', fileSize: MAX_IMAGE_BYTES + 1, mimeType: 'image/png' }, deps);
    expect(over).toEqual({ ok: false, message: IMAGE_MESSAGE });
    expect(deps.readBase64).not.toHaveBeenCalled();
    const exact = await convertImageAsset({ uri: 'file:///c/a.png', fileSize: MAX_IMAGE_BYTES, mimeType: 'image/png' }, deps);
    expect(exact.ok).toBe(true);
    expect(deps.readBase64).toHaveBeenCalledTimes(1);
  });

  it('크기가 0이면 거절한다', async () => {
    const deps = makeDeps();
    expect(await convertImageAsset({ uri: 'file:///c/a.png', fileSize: 0, mimeType: 'image/png' }, deps))
      .toEqual({ ok: false, message: IMAGE_MESSAGE });
    expect(deps.readBase64).not.toHaveBeenCalled();
  });

  it('선택기가 크기를 안 주면 sizeOf로 묻고, 그래도 모르면 읽기 실패다', async () => {
    const known = makeDeps({ sizeOf: vi.fn(() => 64) });
    const ok = await convertImageAsset({ uri: 'file:///c/a.png', mimeType: 'image/png' }, known);
    expect(ok.ok).toBe(true);
    expect(known.sizeOf).toHaveBeenCalledWith('file:///c/a.png');

    const unknown = makeDeps();
    expect(await convertImageAsset({ uri: 'file:///c/a.png', mimeType: 'image/png' }, unknown))
      .toEqual({ ok: false, message: READ_FAILED_MESSAGE });
    expect(unknown.readBase64).not.toHaveBeenCalled();

    const throwing = makeDeps({ sizeOf: () => { throw new Error('boom'); } });
    expect(await convertImageAsset({ uri: 'file:///c/a.png', mimeType: 'image/png' }, throwing))
      .toEqual({ ok: false, message: READ_FAILED_MESSAGE });
  });

  it('읽기가 던지면 읽기 실패 메시지다', async () => {
    const deps = makeDeps({ readBase64: vi.fn(async () => { throw new Error('io'); }) });
    expect(await convertImageAsset({ uri: 'file:///c/a.png', fileSize: 64, mimeType: 'image/png' }, deps))
      .toEqual({ ok: false, message: READ_FAILED_MESSAGE });
  });

  it('매직 넘버가 선언한 MIME과 다르면 거절한다', async () => {
    const deps = makeDeps({ readBase64: vi.fn(async () => JPEG_BASE64) });
    expect(await convertImageAsset({ uri: 'file:///c/a.png', fileSize: 64, mimeType: 'image/png' }, deps))
      .toEqual({ ok: false, message: IMAGE_MESSAGE });
  });

  it('보고된 크기가 작아도 실제로 읽은 바이트가 10MB를 넘으면 거절한다', async () => {
    const deps = makeDeps({ readBase64: vi.fn(async () => bytesBase64(PNG_HEAD, MAX_IMAGE_BYTES + 1)) });
    expect(await convertImageAsset({ uri: 'file:///c/a.png', fileSize: 64, mimeType: 'image/png' }, deps))
      .toEqual({ ok: false, message: IMAGE_MESSAGE });
  });

  it('첨부 크기는 실제로 읽은 바이트 수다', async () => {
    const deps = makeDeps();
    const result = await convertImageAsset({ uri: 'file:///c/a.png', fileSize: 999, mimeType: 'image/png' }, deps);
    expect(result.ok && result.attachment.size).toBe(64);
  });

  it('표시 이름이 없으면 기본 이름을, 길면 200자로 자른다', async () => {
    const deps = makeDeps();
    const unnamed = await convertImageAsset({ uri: 'file:///c/a.png', fileName: null, fileSize: 64, mimeType: 'image/png' }, deps);
    expect(unnamed.ok && unnamed.attachment.name).toBe('image');
    const long = await convertImageAsset({ uri: 'file:///c/a.png', fileName: 'a'.repeat(300), fileSize: 64, mimeType: 'image/png' }, deps);
    expect(long.ok && long.attachment.name).toHaveLength(200);
  });
});

describe('convertDocumentAsset', () => {
  const doc = (overrides = {}) => ({ uri: 'file:///cache/d.pdf', name: 'doc.pdf', size: 1024, mimeType: 'application/pdf', ...overrides });

  it('파일을 data URL 첨부로 바꾸고 캐시 복사본을 지운다', async () => {
    const deps = makeDeps({ readBase64: vi.fn(async () => 'QUJD') });
    const result = await convertDocumentAsset(doc(), deps);
    expect(result).toEqual({
      ok: true,
      attachment: { kind: 'file', id: 'id-0', name: 'doc.pdf', size: 3, dataUrl: 'data:application/pdf;base64,QUJD' },
    });
    expect(deps.remove).toHaveBeenCalledWith('file:///cache/d.pdf');
  });

  it('MIME이 없거나 data URL에 쓸 수 없으면 octet-stream이다', async () => {
    const deps = makeDeps({ readBase64: vi.fn(async () => 'QUJD') });
    for (const mimeType of [undefined, null, '', 'not a mime', 'x/y;base64,evil']) {
      const result = await convertDocumentAsset(doc({ mimeType }), deps);
      // 'x/y;base64,evil'은 `;` 앞의 x/y로 정규화돼 통과한다.
      const expected = mimeType === 'x/y;base64,evil' ? 'x/y' : 'application/octet-stream';
      expect(result.ok && result.attachment.dataUrl).toBe(`data:${expected};base64,QUJD`);
    }
  });

  it('서버가 MIME을 제한하지 않으므로 실행 파일 같은 형식도 받는다', async () => {
    const deps = makeDeps({ readBase64: vi.fn(async () => 'QUJD') });
    const result = await convertDocumentAsset(doc({ name: 'a.exe', mimeType: 'application/x-msdownload' }), deps);
    expect(result.ok).toBe(true);
  });

  it('20MB를 넘으면 읽지 않고 폰 상한 메시지로 거절하고 캐시 복사본은 지운다', async () => {
    const deps = makeDeps();
    const result = await convertDocumentAsset(doc({ size: MOBILE_FILE_MAX_BYTES + 1 }), deps);
    expect(result).toEqual({ ok: false, message: MOBILE_MESSAGE });
    expect(deps.readBase64).not.toHaveBeenCalled();
    expect(deps.remove).toHaveBeenCalledWith('file:///cache/d.pdf');
  });

  it('정확히 20MB는 읽는다', async () => {
    const deps = makeDeps({ readBase64: vi.fn(async () => 'QUJD') });
    const result = await convertDocumentAsset(doc({ size: MOBILE_FILE_MAX_BYTES }), deps);
    expect(result.ok).toBe(true);
  });

  it('빈 파일과 빈·긴 이름은 읽지 않고 파일 메시지로 거절한다', async () => {
    const deps = makeDeps();
    for (const bad of [doc({ size: 0 }), doc({ name: '  ' }), doc({ name: 'a'.repeat(513) })]) {
      expect(await convertDocumentAsset(bad, deps)).toEqual({ ok: false, message: FILE_MESSAGE });
    }
    expect(deps.readBase64).not.toHaveBeenCalled();
  });

  it('크기를 주지 않으면 sizeOf로 묻고, 모르면 읽기 실패다', async () => {
    const known = makeDeps({ sizeOf: vi.fn(() => 5), readBase64: vi.fn(async () => 'QUJD') });
    const ok = await convertDocumentAsset(doc({ size: undefined }), known);
    expect(ok.ok && ok.attachment.size).toBe(3);

    const unknown = makeDeps();
    expect(await convertDocumentAsset(doc({ size: undefined }), unknown)).toEqual({ ok: false, message: READ_FAILED_MESSAGE });
    expect(unknown.remove).toHaveBeenCalled();
  });

  it('읽기가 던지면 읽기 실패 메시지이고 캐시 복사본은 지운다', async () => {
    const deps = makeDeps({ readBase64: vi.fn(async () => { throw new Error('io'); }) });
    expect(await convertDocumentAsset(doc(), deps)).toEqual({ ok: false, message: READ_FAILED_MESSAGE });
    expect(deps.remove).toHaveBeenCalled();
  });
});

describe('collectConverted / convertSequentially', () => {
  const okResult = (id: string) => ({
    ok: true as const,
    attachment: { kind: 'file' as const, id, name: id, size: 1, dataUrl: 'data:a/b;base64,AA==' },
  });

  it('전부 유효하면 경고 없이 받는다', () => {
    expect(collectConverted([okResult('a'), okResult('b')])).toEqual({
      status: 'ok',
      attachments: [okResult('a').attachment, okResult('b').attachment],
    });
  });

  it('일부만 거절되면 유효한 것과 거절 사유를 같이 준다(같은 사유는 한 번)', () => {
    const result = collectConverted([
      okResult('a'),
      { ok: false, message: IMAGE_MESSAGE },
      { ok: false, message: IMAGE_MESSAGE },
      { ok: false, message: READ_FAILED_MESSAGE },
    ]);
    expect(result).toEqual({
      status: 'ok',
      attachments: [okResult('a').attachment],
      warning: `${IMAGE_MESSAGE}\n${READ_FAILED_MESSAGE}`,
    });
  });

  it('하나도 받지 못하면 오류이고, 항목이 없으면 읽기 실패다', () => {
    expect(collectConverted([{ ok: false, message: IMAGE_MESSAGE }])).toEqual({ status: 'error', message: IMAGE_MESSAGE });
    expect(collectConverted([])).toEqual({ status: 'error', message: READ_FAILED_MESSAGE });
  });

  it('순서를 지키며 하나씩 변환한다', async () => {
    let running = 0;
    let peak = 0;
    const order: number[] = [];
    const results = await convertSequentially([1, 2, 3], async (n) => {
      running++;
      peak = Math.max(peak, running);
      await Promise.resolve();
      order.push(n);
      running--;
      return okResult(`n${n}`);
    });
    expect(peak).toBe(1);
    expect(order).toEqual([1, 2, 3]);
    expect(results.map((r) => r.ok && r.attachment.id)).toEqual(['n1', 'n2', 'n3']);
  });

  it('개수 상한 메시지는 공유 문구다', () => {
    expect(COUNT_CAP_MESSAGE).toBe('첨부는 최대 10개까지 붙일 수 있어요.');
  });
});
