import { describe, expect, it } from 'vitest';
import { MAX_ATTACHMENT_TOTAL_BYTES } from '../../../src/shared/protocol';
import type { Attachment, FileAttachment, ImageAttachment } from '../src/core/attachments/attachment';
import { applyPick, canAttach, canSend, composerAccessoryMaxHeight, composerInputMaxHeight, currentHomeScope, formatSize, remainingSlots } from '../src/ui/composer-model';

it('접힌 화면과 키보드에서 입력에 더 많은 공간을 주되 나머지 화면도 남긴다', () => {
  // 200% 글꼴에서 두 줄을 볼 여유를 두고, 아주 짧은 화면도 전부 차지하지 않는다.
  expect(composerInputMaxHeight(350)).toBeGreaterThanOrEqual(110);
  expect(composerInputMaxHeight(350)).toBeLessThanOrEqual(175);
  expect(composerInputMaxHeight(800)).toBeLessThanOrEqual(160);
  expect(composerInputMaxHeight(150)).toBeLessThan(150);
  expect(composerInputMaxHeight(0)).toBe(44);
});

it('권한 안내와 첨부가 입력줄과 함께 남은 화면을 모두 차지하지 않는다', () => {
  for (const height of [250, 350, 800]) {
    expect(composerAccessoryMaxHeight(height) + composerInputMaxHeight(height)).toBeLessThan(height);
  }
  expect(composerAccessoryMaxHeight(0)).toBe(44);
});

it('새 대화 생성이 끝나기 전에 연결이 바뀌면 이전 초안을 새 범위에서 전송하지 않는다', () => {
  const first = { profile: 'a' };
  const second = { profile: 'b' };
  expect(currentHomeScope(first, first, true)).toBe(true);
  expect(currentHomeScope(first, second, true)).toBe(false);
  expect(currentHomeScope(first, first, false)).toBe(false);
  expect(currentHomeScope(null, null, true)).toBe(false);
});

const file = (id: string, size = 10): FileAttachment => ({ kind: 'file', id, name: `${id}.txt`, size, dataUrl: 'data:text/plain;base64,QQ==' });
const image = (id: string): ImageAttachment => ({
  kind: 'image', id, name: `${id}.png`, mimeType: 'image/png', size: 10, contentBase64: 'iVBORw0KGgo=', previewUri: `file:///cache/${id}.png`,
});
const many = (count: number): Attachment[] => Array.from({ length: count }, (_, index) => file(`f${index}`));

const ready = { readOnly: false, runtimeReady: true, running: false, uploading: false };

describe('canAttach', () => {
  it('준비된 상태에서만 켠다', () => {
    expect(canAttach(ready)).toBe(true);
    expect(canAttach({ ...ready, readOnly: true })).toBe(false);
    expect(canAttach({ ...ready, runtimeReady: false })).toBe(false);
    expect(canAttach({ ...ready, running: true })).toBe(false);
    expect(canAttach({ ...ready, uploading: true })).toBe(false);
  });
});

describe('canSend', () => {
  it('글만 있으면 보낼 수 있다', () => {
    expect(canSend({ ...ready, text: '안녕', attachmentCount: 0 })).toBe(true);
  });
  it('공백뿐인 글은 첨부가 없으면 보낼 수 없고, 첨부가 있으면 보낼 수 있다', () => {
    expect(canSend({ ...ready, text: '  \n ', attachmentCount: 0 })).toBe(false);
    expect(canSend({ ...ready, text: '', attachmentCount: 0 })).toBe(false);
    expect(canSend({ ...ready, text: '  \n ', attachmentCount: 1 })).toBe(true);
    expect(canSend({ ...ready, text: '', attachmentCount: 10 })).toBe(true);
  });
  it('읽기 전용·런타임 없음·실행 중·업로드 중에는 글과 첨부가 있어도 막는다', () => {
    const content = { text: '안녕', attachmentCount: 2 };
    expect(canSend({ ...ready, ...content, readOnly: true })).toBe(false);
    expect(canSend({ ...ready, ...content, runtimeReady: false })).toBe(false);
    expect(canSend({ ...ready, ...content, running: true })).toBe(false);
    expect(canSend({ ...ready, ...content, uploading: true })).toBe(false);
  });
});

describe('formatSize', () => {
  it('1MB 미만은 KB, 이상은 MB로 소수 첫째 자리까지 보인다', () => {
    expect(formatSize(1)).toBe('0.0KB');
    expect(formatSize(1536)).toBe('1.5KB');
    expect(formatSize(1024 * 1024 - 1)).toBe('1024.0KB');
    expect(formatSize(1024 * 1024)).toBe('1.0MB');
    expect(formatSize(10 * 1024 * 1024 + 512 * 1024)).toBe('10.5MB');
  });
});

describe('remainingSlots', () => {
  it('0개와 10개 경계, 초과해도 음수가 되지 않는다', () => {
    expect(remainingSlots([])).toBe(10);
    expect(remainingSlots(many(3))).toBe(7);
    expect(remainingSlots(many(10))).toBe(0);
    expect(remainingSlots(many(11))).toBe(0);
  });
});

describe('applyPick', () => {
  it('취소는 트레이를 바꾸지 않고 메시지도 비운다', () => {
    const tray = [file('a')];
    const result = applyPick(tray, { status: 'cancelled' });
    expect(result.tray).toBe(tray);
    expect(result).toMatchObject({ message: '', error: false });
  });
  it('선택기 오류는 오류 메시지로 전한다', () => {
    const tray = [file('a')];
    const result = applyPick(tray, { status: 'error', message: '카메라 권한이 없어. 설정에서 허용해줘.' });
    expect(result).toEqual({ tray, message: '카메라 권한이 없어. 설정에서 허용해줘.', error: true });
  });
  it('받은 첨부를 순서대로 붙이고 입력 목록은 바꾸지 않는다', () => {
    const tray = [file('a')];
    const result = applyPick(tray, { status: 'ok', attachments: [image('b'), file('c')] });
    expect(result.tray.map(item => item.id)).toEqual(['a', 'b', 'c']);
    expect(tray).toHaveLength(1);
    expect(result).toMatchObject({ message: '', error: false });
  });
  it('선택기 경고는 오류가 아닌 메시지로 싣는다', () => {
    const result = applyPick([], { status: 'ok', attachments: [file('a')], warning: '일부는 못 읽었어.' });
    expect(result.tray).toHaveLength(1);
    expect(result).toMatchObject({ message: '일부는 못 읽었어.', error: false });
  });
  it('개수 한도에서 첫 거절이 나면 거기서 멈추고 사유를 오류로 알린다', () => {
    const result = applyPick(many(9), { status: 'ok', attachments: [file('x'), file('y'), file('z')] });
    expect(result.tray.map(item => item.id)).toEqual([...many(9).map(item => item.id), 'x']);
    expect(result).toMatchObject({ message: '첨부는 최대 10개까지 붙일 수 있어요.', error: true });
  });
  it('이미 가득 찬 트레이에는 아무것도 붙이지 않는다', () => {
    const tray = many(10);
    const result = applyPick(tray, { status: 'ok', attachments: [file('x')] });
    expect(result.tray).toEqual(tray);
    expect(result.error).toBe(true);
  });
  it('중복 첨부는 거절하고 경고는 거절 사유 앞에 함께 보인다', () => {
    const result = applyPick([file('a')], { status: 'ok', attachments: [file('a')], warning: '일부는 못 읽었어.' });
    expect(result.tray).toHaveLength(1);
    expect(result).toMatchObject({ message: '일부는 못 읽었어.\n이미 붙인 첨부예요.', error: true });
  });
  it('합계 한도를 넘으면 멈춘다', () => {
    const tray = [file('a', MAX_ATTACHMENT_TOTAL_BYTES)];
    const result = applyPick(tray, { status: 'ok', attachments: [file('b', 1)] });
    expect(result.tray).toEqual(tray);
    expect(result).toMatchObject({ message: '첨부 크기가 너무 커요. 일부를 빼고 다시 시도해주세요.', error: true });
  });
});
