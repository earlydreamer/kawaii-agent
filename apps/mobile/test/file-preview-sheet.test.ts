import type { ComponentProps, ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileAccess } from '../src/core/attachments/file-preview';
import { palettes } from '../src/ui/theme';
import { mount } from './render-component';

const backListeners = new Set<() => boolean>();
const saveSessionFileMock = vi.fn();

vi.mock('react-native', () => ({
  Alert: { alert: vi.fn() },
  BackHandler: {
    addEventListener: (_event: string, handler: () => boolean) => {
      backListeners.add(handler);
      return { remove: () => { backListeners.delete(handler); } };
    },
  },
  Platform: { OS: 'android', select: (options: { android: unknown }) => options.android },
  Pressable: 'Pressable',
  ScrollView: 'ScrollView',
  StyleSheet: { create: (styles: unknown) => styles, absoluteFill: {} },
  Text: 'Text',
  View: 'View',
  useWindowDimensions: () => ({ width: 360, height: 640, fontScale: 1 }),
}));
vi.mock('react-native-safe-area-context', () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock('../src/ui/theme-context', () => ({ useAppTheme: () => ({ theme: 'light', palette: palettes.light, reduceMotion: true }) }));
vi.mock('../src/ui/use-keyboard-visible', () => ({ useKeyboardVisible: () => false }));
vi.mock('../src/ui/attachments/save-file', () => ({ saveSessionFile: (...args: unknown[]) => saveSessionFileMock(...args) }));

const { FilePreviewSheet } = await import('../src/ui/components/FilePreviewSheet');
type Props = ComponentProps<typeof FilePreviewSheet>;

const settle = async () => { for (let index = 0; index < 5; index++) await Promise.resolve(); };
const makeAccess = (current: () => boolean): FileAccess => ({
  current,
  read: async () => ({ text: 'hello', byteSize: 5, truncated: false, binary: false }),
  download: vi.fn(),
});

beforeEach(() => {
  backListeners.clear();
  saveSessionFileMock.mockReset();
});

describe('FilePreviewSheet 포커스·저장 수명', () => {
  it('유효한 접근에서 저장 도중 blur가 일어나도 저장은 유지되고 BackHandler 구독만 해제된다', async () => {
    let signal!: AbortSignal;
    let finishSave!: (result: 'saved') => void;
    saveSessionFileMock.mockImplementation((_access: unknown, _path: string, next: AbortSignal) => new Promise<'saved'>(resolve => {
      signal = next;
      finishSave = resolve;
    }));
    const onClose = vi.fn();
    const access = makeAccess(() => true);
    const baseProps: Props = {
      link: { name: 'a.txt', path: '/a.txt' } as Props['link'],
      access,
      contentHeight: 600,
      active: true,
      onClose,
    };
    const sheet = mount(FilePreviewSheet as (props: Props) => ReactNode, baseProps);
    await settle();
    expect(backListeners.size).toBe(1);
    expect(sheet.find(props => props.message === '파일 미리보기 응답을 확인하지 못했어요.')).toHaveLength(0);
    expect(sheet.find(props => props.children === 'hello')).toHaveLength(1);

    const saveButton = sheet.find(props => props.label === '저장')[0].props;
    (saveButton.onPress as () => void)();
    await settle();
    expect(signal.aborted).toBe(false);

    sheet.update({ ...baseProps, active: false });
    expect(backListeners.size).toBe(0);
    expect(signal.aborted).toBe(false);
    expect(onClose).not.toHaveBeenCalled();

    finishSave('saved');
    await settle();
    sheet.update({ ...baseProps, active: true });
    expect(backListeners.size).toBe(1);
    expect(sheet.find(props => props.message === '파일을 저장했어요.')).toHaveLength(1);
    sheet.unmount();
  });

  it('저장하지 않는 유휴 미리보기 시트는 blur 시 닫힌다', async () => {
    const onClose = vi.fn();
    const baseProps: Props = {
      link: { name: 'a.txt', path: '/a.txt' } as Props['link'],
      access: makeAccess(() => true),
      contentHeight: 600,
      active: true,
      onClose,
    };
    const sheet = mount(FilePreviewSheet as (props: Props) => ReactNode, baseProps);
    await settle();
    expect(backListeners.size).toBe(1);
    expect(sheet.find(props => props.message === '파일 미리보기 응답을 확인하지 못했어요.')).toHaveLength(0);
    expect(sheet.find(props => props.children === 'hello')).toHaveLength(1);
    sheet.update({ ...baseProps, active: false });
    expect(backListeners.size).toBe(0);
    expect(onClose).toHaveBeenCalledTimes(1);
    sheet.unmount();
  });
});
