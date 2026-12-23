import { describe, expect, it, vi } from 'vitest';
import { JsonRpcGatewayError } from '../../../../../vendor/hermes-shared/src/json-rpc-channel';
import type { FileAttachment, ImageAttachment } from './attachment';
import { detachStagedImages, uploadAttachments, type UploadDeps } from './attachment-upload';

const IMAGE_MESSAGE = '유효한 PNG, JPEG, WebP, GIF 이미지만 10MB까지 첨부할 수 있어요.';
const PNG_HEAD = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** 앞 8바이트가 PNG 서명이고 길이가 size인 base64. */
function pngBase64(size = 16, fill = 0): string {
  return Buffer.from([...PNG_HEAD, ...new Array(Math.max(0, size - PNG_HEAD.length)).fill(fill)]).toString('base64');
}

const image = (id: string, change: Partial<ImageAttachment> = {}): ImageAttachment => ({
  kind: 'image', id, name: `${id}.png`, mimeType: 'image/png', size: 16, contentBase64: pngBase64(16), previewUri: 'file:///cache/preview.jpg', ...change,
});
const file = (id: string, change: Partial<FileAttachment> = {}): FileAttachment => ({
  kind: 'file', id, name: `${id}.txt`, size: 5, dataUrl: 'data:text/plain;base64,aGVsbG8=', ...change,
});

const rpcError = (code?: number) => new JsonRpcGatewayError('x', code === undefined ? undefined : { code });

interface Call { method: string; params: Record<string, unknown> }
type Handler = (params: Record<string, unknown>, call: Call) => unknown;

function setup(handlers: Record<string, Handler> = {}, scope?: { profile?: string }, current: () => boolean = () => true) {
  const calls: Call[] = [];
  let imageCount = 0;
  let fileCount = 0;
  const defaults: Record<string, Handler> = {
    'image.attach_bytes': () => ({ attached: true, path: `/srv/staged/img-${++imageCount}.png` }),
    'file.attach': () => ({ attached: true, ref_text: `@file:ref-${++fileCount}` }),
    'image.detach': () => ({ detached: true }),
  };
  const client = {
    request: vi.fn(async (method: string, params?: unknown) => {
      const call = { method, params: params as Record<string, unknown> };
      calls.push(call);
      const handler = handlers[method] ?? defaults[method];
      if (!handler) throw new Error(`unexpected ${method}`);
      return handler(call.params, call);
    }),
  };
  const stillCurrent = vi.fn(current);
  const deps: UploadDeps = { client: client as unknown as UploadDeps['client'], runtimeId: 'live-1', stillCurrent, ...(scope ? { scope } : {}) };
  return { deps, calls, stillCurrent, methods: () => calls.map((call) => call.method) };
}

describe('uploadAttachments 성공', () => {
  it('이미지 2장과 파일 1개를 이미지→파일 순서로 올리고 ref_text를 앞에 붙인 프롬프트를 만든다', async () => {
    const { deps, calls } = setup();
    const outcome = await uploadAttachments(deps, '이거 봐줘', [file('doc'), image('a'), image('b', { contentBase64: pngBase64(16, 9) })]);
    expect(outcome).toEqual({ ok: true, prompt: '@file:ref-1\n\n이거 봐줘', stagedImagePaths: ['/srv/staged/img-1.png', '/srv/staged/img-2.png'] });
    expect(calls).toEqual([
      { method: 'image.attach_bytes', params: { session_id: 'live-1', content_base64: pngBase64(16), filename: 'attachment.png' } },
      { method: 'image.attach_bytes', params: { session_id: 'live-1', content_base64: pngBase64(16, 9), filename: 'attachment.png' } },
      { method: 'file.attach', params: { session_id: 'live-1', name: 'doc.txt', data_url: 'data:text/plain;base64,aGVsbG8=' } },
    ]);
  });

  it('파일이 여러 개면 ref_text를 올린 순서대로 빈 줄로 잇고 원문을 마지막에 둔다', async () => {
    const { deps } = setup();
    const outcome = await uploadAttachments(deps, '원문', [file('a'), file('b')]);
    expect(outcome).toMatchObject({ ok: true, prompt: '@file:ref-1\n\n@file:ref-2\n\n원문', stagedImagePaths: [] });
  });

  it('텍스트 없이 첨부만 있어도 ref_text만으로 프롬프트를 만든다', async () => {
    const { deps } = setup();
    expect(await uploadAttachments(deps, '', [file('a')])).toMatchObject({ ok: true, prompt: '@file:ref-1' });
    expect(await uploadAttachments(setup().deps, '', [image('a')])).toMatchObject({ ok: true, prompt: '' });
  });

  it('프로필 범위가 있으면 요청마다 싣고, 어느 요청에도 path는 싣지 않는다', async () => {
    const { deps, calls } = setup({}, { profile: 'prof' });
    await uploadAttachments(deps, 'x', [image('a'), file('f')]);
    expect(calls.map((call) => call.params.profile)).toEqual(['prof', 'prof']);
    for (const call of calls) expect(call.params).not.toHaveProperty('path');
  });

  it('JPEG는 attachment.jpg filename으로 올린다', async () => {
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]).toString('base64');
    const { deps, calls } = setup();
    await uploadAttachments(deps, '', [image('j', { mimeType: 'image/jpeg', size: 8, contentBase64: jpeg })]);
    expect(calls[0].params.filename).toBe('attachment.jpg');
  });
});

describe('uploadAttachments 거절', () => {
  it('두 번째 이미지가 거절되면 rejected이고 이미 올린 첫 이미지 경로를 돌려준다(제출 없음)', async () => {
    let count = 0;
    const { deps, methods } = setup({
      'image.attach_bytes': () => {
        if (++count === 2) throw rpcError(4001);
        return { attached: true, path: '/srv/staged/first.png' };
      },
    });
    const outcome = await uploadAttachments(deps, 'x', [image('a'), image('b'), file('f')]);
    expect(outcome).toEqual({ ok: false, kind: 'rejected', message: 'Hermes가 이미지 업로드를 거절했어요. 이미지와 서버 상태를 확인해주세요.', stagedImagePaths: ['/srv/staged/first.png'] });
    expect(methods()).toEqual(['image.attach_bytes', 'image.attach_bytes']);
  });

  it('파일 거절은 이미지 경로를 돌려주고 파일 문구를 쓴다', async () => {
    const { deps } = setup({ 'file.attach': () => { throw rpcError(5000); } });
    const outcome = await uploadAttachments(deps, 'x', [image('a'), file('f')]);
    expect(outcome).toEqual({ ok: false, kind: 'rejected', message: 'Hermes가 파일 첨부를 거절했어요. 파일과 서버 상태를 확인해주세요.', stagedImagePaths: ['/srv/staged/img-1.png'] });
  });

  it('-32601은 지원하지 않는 서버 문구다', async () => {
    const imageOut = await uploadAttachments(setup({ 'image.attach_bytes': () => { throw rpcError(-32601); } }).deps, '', [image('a')]);
    expect(imageOut).toMatchObject({ ok: false, kind: 'rejected', message: '이 서버는 이미지 업로드를 지원하지 않아요.' });
    const fileOut = await uploadAttachments(setup({ 'file.attach': () => { throw rpcError(-32601); } }).deps, '', [file('a')]);
    expect(fileOut).toMatchObject({ ok: false, kind: 'rejected', message: '이 서버는 파일 첨부를 지원하지 않아요.' });
  });

  it('선언한 크기와 다른 이미지는 이미지 문구로 거절하고 어떤 요청도 보내지 않는다', async () => {
    const { deps, calls } = setup();
    const outcome = await uploadAttachments(deps, 'x', [image('good'), image('bad', { size: 17 })]);
    expect(outcome).toEqual({ ok: false, kind: 'rejected', message: IMAGE_MESSAGE, stagedImagePaths: [] });
    expect(calls).toEqual([]);
  });

  it('서명이 MIME과 맞지 않는 이미지는 거절하고 어떤 요청도 보내지 않는다', async () => {
    const { deps, calls } = setup();
    const outcome = await uploadAttachments(deps, 'x', [image('bad', { mimeType: 'image/jpeg' })]);
    expect(outcome).toEqual({ ok: false, kind: 'rejected', message: IMAGE_MESSAGE, stagedImagePaths: [] });
    expect(calls).toEqual([]);
  });

  it('10MB를 넘는 이미지도 같은 문구로 거절하고 요청을 보내지 않는다', async () => {
    const { deps, calls } = setup();
    const outcome = await uploadAttachments(deps, '', [image('big', { size: 10 * 1024 * 1024 + 1 })]);
    expect(outcome).toMatchObject({ ok: false, kind: 'rejected', message: IMAGE_MESSAGE });
    expect(calls).toEqual([]);
  });
});

describe('uploadAttachments 불확실', () => {
  it('숫자 code가 없는 오류(timeout·단절)는 이미지 불확실 문구이고 해제할 경로는 이미 올린 것만 알린다', async () => {
    const { deps, methods } = setup({ 'image.attach_bytes': () => { throw new Error('timeout'); } });
    const outcome = await uploadAttachments(deps, 'x', [image('a'), file('f')]);
    expect(outcome).toEqual({ ok: false, kind: 'uncertain', message: '이미지 첨부 여부가 불확실해요. 다시 연결해서 서버 상태를 확인해주세요. 자동으로 재전송하지 않았어요.', stagedImagePaths: [] });
    expect(methods()).toEqual(['image.attach_bytes']);
  });

  it('파일의 숫자 code 없는 오류는 파일 불확실 문구다', async () => {
    const { deps } = setup({ 'file.attach': () => { throw new Error('closed'); } });
    expect(await uploadAttachments(deps, 'x', [file('f')])).toMatchObject({
      ok: false, kind: 'uncertain', message: '파일 첨부 여부가 불확실해요. 다시 연결해서 서버 상태를 확인해주세요. 자동으로 재전송하지 않았어요.',
    });
  });

  it.each([
    ['attached가 true가 아님', { attached: false, path: '/p.png' }],
    ['path 없음', { attached: true }],
    ['path가 빈 문자열', { attached: true, path: '' }],
    ['응답이 객체가 아님', null],
  ])('이미지 응답이 %s이면 불확실이다', async (_label, result) => {
    const { deps } = setup({ 'image.attach_bytes': () => result });
    expect(await uploadAttachments(deps, '', [image('a')])).toMatchObject({ ok: false, kind: 'uncertain', stagedImagePaths: [] });
  });

  it.each([
    ['attached가 true가 아님', { attached: false, ref_text: '@file:x' }],
    ['ref_text 없음', { attached: true }],
    ['ref_text가 빈 문자열', { attached: true, ref_text: '' }],
  ])('파일 응답이 %s이면 불확실이다', async (_label, result) => {
    const { deps } = setup({ 'file.attach': () => result });
    expect(await uploadAttachments(deps, '', [file('f')])).toMatchObject({ ok: false, kind: 'uncertain' });
  });
});

describe('uploadAttachments 연결 세대', () => {
  it('시작 전에 이미 바뀌었으면 요청을 하나도 보내지 않는다', async () => {
    const { deps, calls } = setup({}, undefined, () => false);
    const outcome = await uploadAttachments(deps, 'x', [image('a')]);
    expect(outcome).toEqual({ ok: false, kind: 'uncertain', message: '이미지 업로드 중 연결이 바뀌었어요. 서버 기록을 확인해주세요.', stagedImagePaths: [] });
    expect(calls).toEqual([]);
  });

  it('첫 이미지를 기다리는 동안 바뀌면 이후 요청을 보내지 않는다', async () => {
    let current = true;
    const { deps, methods } = setup({ 'image.attach_bytes': () => { current = false; return { attached: true, path: '/p1.png' }; } }, undefined, () => current);
    const outcome = await uploadAttachments(deps, 'x', [image('a'), image('b'), file('f')]);
    expect(outcome).toMatchObject({ ok: false, kind: 'uncertain', message: '이미지 업로드 중 연결이 바뀌었어요. 서버 기록을 확인해주세요.' });
    expect(methods()).toEqual(['image.attach_bytes']);
  });

  it('요청이 실패한 시점에 이미 바뀌어 있으면 거절이 아니라 연결이 바뀐 불확실로 본다', async () => {
    let current = true;
    const { deps } = setup({ 'image.attach_bytes': () => { current = false; throw rpcError(4001); } }, undefined, () => current);
    expect(await uploadAttachments(deps, '', [image('a')])).toMatchObject({ ok: false, kind: 'uncertain', message: '이미지 업로드 중 연결이 바뀌었어요. 서버 기록을 확인해주세요.' });
  });

  it('파일 단계에서 바뀌면 파일 문구로 멈춘다', async () => {
    let current = true;
    const { deps, methods } = setup({ 'file.attach': () => { current = false; return { attached: true, ref_text: '@file:x' }; } }, undefined, () => current);
    const outcome = await uploadAttachments(deps, '', [file('a'), file('b')]);
    expect(outcome).toMatchObject({ ok: false, kind: 'uncertain', message: '파일 업로드 중 연결이 바뀌었어요. 서버 기록을 확인해주세요.' });
    expect(methods()).toEqual(['file.attach']);
  });
});

describe('detachStagedImages', () => {
  const deps = (handler: Handler, scope?: { profile?: string }) => {
    const calls: Call[] = [];
    const client = { request: vi.fn(async (method: string, params?: unknown) => { calls.push({ method, params: params as Record<string, unknown> }); return handler(params as Record<string, unknown>, calls.at(-1)!); }) };
    return { calls, deps: { client: client as unknown as UploadDeps['client'], runtimeId: 'live-1', ...(scope ? { scope } : {}) } };
  };

  it('각 경로를 image.detach로 해제한다', async () => {
    const { deps: d, calls } = deps(() => ({ detached: true }));
    expect(await detachStagedImages(d, ['/a.png', '/b.png'])).toBe('detached');
    expect(calls).toEqual([
      { method: 'image.detach', params: { session_id: 'live-1', path: '/a.png' } },
      { method: 'image.detach', params: { session_id: 'live-1', path: '/b.png' } },
    ]);
  });

  it('경로가 없으면 요청 없이 해제로 본다', async () => {
    const { deps: d, calls } = deps(() => ({ detached: true }));
    expect(await detachStagedImages(d, [])).toBe('detached');
    expect(calls).toEqual([]);
  });

  it('4001(이미 없음)은 성공으로 보고 detached:false 응답도 정상 응답이다', async () => {
    const { deps: d } = deps((params) => { if (params.path === '/gone.png') throw rpcError(4001); return { detached: false }; });
    expect(await detachStagedImages(d, ['/gone.png', '/other.png'])).toBe('detached');
  });

  it('다른 code·숫자 code 없는 오류·형식이 어긋난 응답은 불확실이고 나머지 경로는 계속 해제한다', async () => {
    const { deps: d, calls } = deps((params) => { if (params.path === '/a.png') throw rpcError(5000); return { detached: true }; });
    expect(await detachStagedImages(d, ['/a.png', '/b.png'])).toBe('uncertain');
    expect(calls).toHaveLength(2);
    expect(await detachStagedImages(deps(() => { throw new Error('timeout'); }).deps, ['/a.png'])).toBe('uncertain');
    expect(await detachStagedImages(deps(() => ({})).deps, ['/a.png'])).toBe('uncertain');
  });

  it('프로필 범위를 싣는다', async () => {
    const { deps: d, calls } = deps(() => ({ detached: true }), { profile: 'prof' });
    await detachStagedImages(d, ['/a.png']);
    expect(calls[0].params).toEqual({ session_id: 'live-1', profile: 'prof', path: '/a.png' });
  });

  it('첫 해제 중 연결 범위가 바뀌면 다음 경로를 보내지 않고 미확인으로 남긴다', async () => {
    let current = true;
    const { deps: d, calls } = deps(() => { current = false; return { detached: true }; });
    expect(await detachStagedImages({ ...d, stillCurrent: () => current }, ['/a.png', '/b.png'])).toBe('uncertain');
    expect(calls.map(call => call.params.path)).toEqual(['/a.png']);
  });

  it('canonical 모드에서는 image.detach를 보내지 않고 onDetached만 호출한 뒤 detached를 반환한다', async () => {
    const { deps: d, calls } = deps(() => ({ detached: true }));
    const detached: string[] = [];
    expect(await detachStagedImages({ ...d, wireMode: 'canonical', onDetached: path => detached.push(path) }, ['/a.png', '/b.png'])).toBe('detached');
    expect(calls).toEqual([]);
    expect(detached).toEqual(['/a.png', '/b.png']);
  });
});

describe('uploadAttachments canonical 모드', () => {
  it('이미지 업로드 전 협상을 수행하고 mime을 수집하며 file.attach에서도 profile을 유지한다', async () => {
    const order: string[] = [];
    const collected: Array<{ path: string; mime: string }> = [];
    const { deps, calls } = setup({
      'image.attach_bytes': () => { order.push('image'); return { attached: true, path: '/srv/img-1.png', mime: 'image/png' }; },
      'file.attach': () => { order.push('file'); return { attached: true, ref_text: '@file:ref-1' }; },
    }, { profile: 'prof' });
    const outcome = await uploadAttachments({
      ...deps,
      wireMode: 'canonical',
      ensureExplicitAttachments: async () => { order.push('negotiate'); },
      onCanonicalImage: item => collected.push(item),
    }, '본문', [image('a'), file('f')]);

    expect(outcome).toEqual({ ok: true, prompt: '@file:ref-1\n\n본문', stagedImagePaths: ['/srv/img-1.png'] });
    expect(order).toEqual(['negotiate', 'image', 'file']);
    expect(collected).toEqual([{ path: '/srv/img-1.png', mime: 'image/png' }]);
    expect(calls[0].params.profile).toBe('prof');
    expect(calls[1].params.profile).toBe('prof');
  });

  it('협상이 내부 ERR_GATEWAY_* 오류로 실패하면 영문 코드 대신 한국어 안내로 변환한다', async () => {
    const { deps, calls } = setup();
    const outcome = await uploadAttachments({
      ...deps,
      wireMode: 'canonical',
      ensureExplicitAttachments: async () => { throw new Error('ERR_GATEWAY_CHANGED: Gateway connection changed.'); },
    }, '본문', [image('a')]);

    expect(outcome).toEqual({
      ok: false,
      kind: 'rejected',
      message: '첨부 파일 전송 중 연결이 바뀌었어요. 다시 연결해서 시도해주세요.',
      stagedImagePaths: [],
    });
    expect(calls).toEqual([]);
  });

  it('협상이 실패하면 어떤 업로드 RPC도 보내지 않고 rejected를 반환한다', async () => {
    const { deps, calls } = setup();
    const outcome = await uploadAttachments({
      ...deps,
      wireMode: 'canonical',
      ensureExplicitAttachments: async () => { throw new Error('첨부 협상 실패'); },
    }, '본문', [image('a')]);

    expect(outcome).toEqual({ ok: false, kind: 'rejected', message: '첨부 협상 실패', stagedImagePaths: [] });
    expect(calls).toEqual([]);
  });
});
