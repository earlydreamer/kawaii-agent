import { describe, expect, it } from 'vitest';
import { MAX_ATTACHMENT_TOTAL_BYTES } from '../../../src/shared/protocol';
import type { Attachment, FileAttachment, ImageAttachment } from '../src/core/attachments/attachment';
import { applyPick, canAttach, canSend, composerAccessoryMaxHeight, composerInputMaxHeight, compactNoticeBarHeight, compactRequestBarHeight, conversationLimits, currentHomeScope, formatSize, MIN_INLINE_REQUEST_BODY, MIN_MESSAGE_LIST, pinnedSheetBodyHeight, remainingSlots, requestSheetBodyHeight, revealRangeScrollY } from '../src/ui/composer-model';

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

describe('conversationLimits', () => {
  const buttonRow = (fontScale: number) => Math.max(44, 18 + 20 * fontScale);
  interface Case { contentHeight: number; fontScale?: number; stage?: number; docked?: boolean; footerRows?: number; hasNotice?: boolean; hasAccessory?: boolean; composerChrome?: number }
  /** 화면이 재서 넘기는 값과 같은 식으로 예산을 만들고, 목록 밖에 고정되는 높이의 합까지 돌려준다. */
  const layout = ({ contentHeight, fontScale = 1, stage = 0, docked = false, footerRows = 1, hasNotice = false, hasAccessory = false, composerChrome = 30 }: Case) => {
    // 도킹 여백 9 + 카드 여백 38 + 버튼 행 + 활동 링크. 컴포저 여백은 22 + 시스템 아래 여백이다.
    const footer = buttonRow(fontScale) * footerRows + 8 * (footerRows - 1);
    const dock = { inlineChrome: 9 + 38 + footer + Math.max(44, 20 * fontScale), compactHeight: compactRequestBarHeight(fontScale) };
    const notice = { compactHeight: compactNoticeBarHeight(fontScale) };
    const inputMin = Math.max(44, Math.ceil(20 + 22 * fontScale));
    const limits = conversationLimits({ contentHeight, stage, composerChrome, inputMin, dock: docked ? dock : undefined, notice: hasNotice ? notice : undefined, hasAccessory });
    const dockHeight = !docked ? 0 : limits.compactDock ? dock.compactHeight : dock.inlineChrome + limits.requestBody;
    const composer = composerChrome + limits.input;
    const fixed = limits.overflow ? composer : stage + composer + dockHeight + limits.accessory + limits.notice;
    return { limits, inputMin, noticeBar: notice.compactHeight, fixed, list: contentHeight - fixed };
  };

  it('280dp에서는 도킹을 접어 메시지 목록을 남긴다', () => {
    const { limits, list } = layout({ contentHeight: 280, docked: true });
    expect(limits).toMatchObject({ requestBody: 0, compactDock: true, overflow: false });
    expect(limits.input).toBeGreaterThanOrEqual(44);
    expect(list).toBeGreaterThanOrEqual(MIN_MESSAGE_LIST);
  });

  it('360dp에서는 도킹 본문을, 첨부까지 있으면 접은 도킹을 목록과 함께 보인다', () => {
    const inline = layout({ contentHeight: 360, docked: true });
    expect(inline.limits).toMatchObject({ compactDock: false, requestBody: 87, overflow: false });
    expect(inline.list).toBe(MIN_MESSAGE_LIST);
    const attached = layout({ contentHeight: 360, docked: true, hasAccessory: true });
    expect(attached.limits).toMatchObject({ compactDock: true, overflow: false });
    expect(attached.limits.accessory).toBeGreaterThanOrEqual(44);
    expect(attached.list).toBeGreaterThanOrEqual(MIN_MESSAGE_LIST);
  });

  it('자리가 모자라면 도킹, 안내 순으로 접고 마지막에 목록 안으로 옮긴다', () => {
    const all = { docked: true, hasNotice: true, hasAccessory: true };
    expect(layout({ contentHeight: 450, ...all }).limits).toMatchObject({ compactDock: false, compactNotice: false, overflow: false });
    expect(layout({ contentHeight: 320, ...all }).limits).toMatchObject({ compactDock: true, compactNotice: false, overflow: false });
    expect(layout({ contentHeight: 300, ...all }).limits).toMatchObject({ compactDock: true, compactNotice: true, overflow: false, notice: 50 });
    expect(layout({ contentHeight: 290, ...all }).limits).toMatchObject({ compactDock: true, compactNotice: true, overflow: true });
  });

  it('높이·글자 크기·아래 여백·활성 영역의 모든 조합에서 고정 영역이 화면에 들어가고 어떤 영역도 누를 수 없게 줄지 않는다', () => {
    let count = 0;
    let overflowed = 0;
    for (let contentHeight = 240; contentHeight <= 900; contentHeight += 5) {
      for (const fontScale of [1, 1.3, 1.5, 2]) for (const footerRows of [1, 2]) for (const composerChrome of [30, 46, 56, 70]) {
        // 무대 줄은 숨김, 연결 이상으로 남은 좁은 줄이다.
        for (const stage of [0, 21 + Math.ceil(16 * fontScale)]) for (const docked of [false, true]) {
          for (const hasNotice of [false, true]) for (const hasAccessory of [false, true]) {
            const value = { contentHeight, fontScale, footerRows, composerChrome, stage, docked, hasNotice, hasAccessory };
            const { limits, inputMin, noticeBar, fixed, list } = layout(value);
            count++;
            // 조합이 많아 expect 호출 대신 어긴 규칙의 이름을 모은다.
            const broken = [
              fixed > contentHeight && '고정 영역이 화면을 넘음',
              limits.input < inputMin && '입력이 한 줄보다 낮음',
              hasNotice && limits.notice < (limits.compactNotice ? noticeBar : 68) && '안내가 낮음',
              noticeBar < 48 && '안내 바가 누르기에 낮음',
              hasAccessory && limits.accessory < 44 && '첨부가 낮음',
              docked && !limits.compactDock && limits.requestBody < MIN_INLINE_REQUEST_BODY && '요청 본문이 낮음',
              !docked && (limits.compactDock || limits.requestBody !== 0) && '없는 도킹을 배치함',
              !hasNotice && (limits.compactNotice || limits.notice !== 0) && '없는 안내를 배치함',
              list < MIN_MESSAGE_LIST && '메시지 목록이 낮음',
              limits.overflow && (limits.compactDock !== docked || limits.compactNotice !== hasNotice) && '목록 안에서 접지 않음',
            ].filter(Boolean);
            if (broken.length) expect.fail(`${JSON.stringify(value)}: ${broken.join(', ')}`);
            if (limits.overflow) overflowed++;
          }
        }
      }
    }
    expect(count).toBe(133 * 4 * 2 * 4 * 2 * 8);
    expect(overflowed).toBeGreaterThan(0);
    // 폰 세로 화면에서는 목록 안으로 옮기는 배치가 나오지 않는다.
    expect(layout({ contentHeight: 480, fontScale: 2, stage: 53, composerChrome: 70, docked: true, footerRows: 2, hasNotice: true, hasAccessory: true }).limits.overflow).toBe(false);
  });

  it('넉넉한 화면에서는 원하는 상한을 모두 주고 목록 몫도 남긴다', () => {
    const { limits, fixed } = layout({ contentHeight: 780, stage: 65, docked: true });
    expect(limits).toEqual({ input: 160, requestBody: 200, compactDock: false, accessory: 0, notice: 0, compactNotice: false, overflow: false });
    expect(780 - fixed).toBeGreaterThanOrEqual(156);
  });
});

it('본문을 읽을 높이가 남을 때만 시트의 버튼 행을 고정한다', () => {
  expect(pinnedSheetBodyHeight({ contentHeight: 640, bottomInset: 8, pinned: 56 })).toBe(468);
  // 버튼 행 위 간격 12 + 버튼 행 58이 고정될 때 본문 120dp가 남는 경계다.
  expect(pinnedSheetBodyHeight({ contentHeight: 306, bottomInset: 48, pinned: 12 + 58 })).toBe(120);
  expect(pinnedSheetBodyHeight({ contentHeight: 305, bottomInset: 48, pinned: 12 + 58 })).toBeUndefined();
  // 240dp, 200% 글자, 아래 여백 48dp에서는 버튼 행을 고정하면 본문이 62dp뿐이다.
  expect(pinnedSheetBodyHeight({ contentHeight: 240, bottomInset: 48, pinned: 70 })).toBeUndefined();
});

describe('revealRangeScrollY', () => {
  it('이미 보이면 움직이지 않고, 벗어난 쪽만큼만 옮긴다', () => {
    expect(revealRangeScrollY(50, 200, 60, 100)).toBe(50);
    expect(revealRangeScrollY(0, 200, 150, 100)).toBe(50);
    expect(revealRangeScrollY(120, 200, 60, 100)).toBe(60);
    expect(revealRangeScrollY(40, 200, 0, 30)).toBe(0);
  });

  it('화면보다 크면 위쪽을 맞춘다', () => {
    expect(revealRangeScrollY(0, 132, 90, 190)).toBe(90);
    expect(revealRangeScrollY(0, 132, -4, 190)).toBe(0);
  });

  it('240dp·아래 여백 48dp에서 버튼 행이 커도 펼친 선택지가 보인다', () => {
    // 시트 안 가시 높이: 240 × 0.88 - 시트 여백 31 - 48.
    const viewport = Math.floor(240 * 0.88 - 31 - 48);
    expect(viewport).toBe(132);
    for (const footer of [44, 58, 124]) for (const links of [44, 58]) for (const height of [96, 131, 132, 190, 260]) for (const top of [40, 110, 300]) {
      const content = top + height + 13 + 12 + footer + 8 + links;
      for (const current of [0, Math.max(0, content - viewport)]) {
        const y = revealRangeScrollY(current, viewport, top, height);
        const visible = Math.min(top + height, y + viewport) - Math.max(top, y);
        expect(y).toBeLessThanOrEqual(content - viewport);
        expect(visible).toBe(Math.min(height, viewport));
        expect(y).toBeLessThanOrEqual(top);
      }
    }
  });
});

it('요청 시트는 자리가 있으면 버튼 행을 고정하고 없으면 전체를 스크롤한다', () => {
  // 800dp: 704 - 시트 여백 31 - 아래 8 - 카드 38 - 간격 8 - 버튼 44 - 링크 44.
  expect(requestSheetBodyHeight({ contentHeight: 800, bottomInset: 8, footer: 44, links: 44 })).toBe(531);
  expect(requestSheetBodyHeight({ contentHeight: 280, bottomInset: 0, footer: 44, links: 44 })).toBeUndefined();
  for (const contentHeight of [240, 280, 360, 500, 800]) for (const footer of [44, 58, 124]) for (const links of [44, 58, 114]) {
    const body = requestSheetBodyHeight({ contentHeight, bottomInset: 0, footer, links });
    const room = contentHeight * 0.88 - 31 - 38 - 8 - footer - links;
    if (body === undefined) expect(room).toBeLessThan(120);
    else {
      expect(body).toBeGreaterThanOrEqual(120);
      expect(body).toBeLessThanOrEqual(room);
    }
  }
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
