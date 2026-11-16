import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FileAccess } from '../../core/attachments/file-preview';

const mocks = vi.hoisted(() => ({ pick: vi.fn(), create: vi.fn(), open: vi.fn(), write: vi.fn(), close: vi.fn(), remove: vi.fn() }));
vi.mock('expo-file-system', () => ({
  Directory: { pickDirectoryAsync: mocks.pick },
  FileMode: { WriteOnly: 'writeOnly' },
}));
import { saveSessionFile } from './save-file';

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.pick.mockResolvedValue({ createFile: mocks.create });
  mocks.create.mockReturnValue({ open: mocks.open, delete: mocks.remove });
  mocks.open.mockReturnValue({ writeBytes: mocks.write, close: mocks.close });
});

describe('SAF 저장 어댑터', () => {
  const access = (): FileAccess => ({ current: () => true, read: vi.fn(), download: vi.fn(async () => new Response(new Uint8Array([0, 255]))) });
  it('쓰기 실패 시 핸들을 닫은 뒤 새 파일을 지운다', async () => {
    mocks.write.mockRejectedValue(new Error('write failed'));
    await expect(saveSessionFile(access(), '/server/a.bin', new AbortController().signal)).rejects.toThrow('write failed');
    expect(mocks.open).toHaveBeenCalledWith('writeOnly');
    expect(mocks.close).toHaveBeenCalledOnce();
    expect(mocks.remove).toHaveBeenCalledOnce();
    expect(mocks.close.mock.invocationCallOrder[0]).toBeLessThan(mocks.remove.mock.invocationCallOrder[0]);
  });
  it('선택 취소는 오류가 아니며 파일을 만들지 않는다', async () => {
    mocks.pick.mockRejectedValue({ code: 'ERR_PICKER_CANCELLED' });
    await expect(saveSessionFile(access(), '/server/a.bin', new AbortController().signal)).resolves.toBe('cancelled');
    expect(mocks.create).not.toHaveBeenCalled();
  });
});
