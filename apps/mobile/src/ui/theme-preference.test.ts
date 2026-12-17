import { describe, expect, it, vi } from 'vitest';
import { observeReducedMotion, parseThemeChoice, resolveTheme, ThemePreferenceOwner, type ThemePreferenceStorage } from './theme-preference';

function storage(initial: string | null = null) {
  let value = initial;
  const api: ThemePreferenceStorage = {
    load: vi.fn(async () => value),
    save: vi.fn(async next => { value = next; }),
  };
  return { api, value: () => value };
}

describe('화면 설정', () => {
  it('시스템 추종은 기기 변경을 따르고 명시한 선택은 기기 설정과 무관하다', () => {
    expect(parseThemeChoice(null)).toBe('system');
    expect(parseThemeChoice('broken')).toBe('system');
    expect(resolveTheme('system', 'light')).toBe('light');
    expect(resolveTheme('system', 'dark')).toBe('dark');
    expect(resolveTheme('system', null)).toBe('light');
    expect(resolveTheme('dark', 'light')).toBe('dark');
    expect(resolveTheme('light', 'dark')).toBe('light');
  });

  it('선택을 저장하고 새 앱 인스턴스에서 같은 선택을 불러온다', async () => {
    const shared = storage();
    const first = new ThemePreferenceOwner(shared.api);
    await first.load();
    await first.choose('dark');
    expect(first.getSnapshot()).toMatchObject({ choice: 'dark', ready: true, saving: false, error: '' });
    expect(shared.value()).toBe('dark');
    const restarted = new ThemePreferenceOwner(shared.api);
    await restarted.load();
    expect(restarted.getSnapshot().choice).toBe('dark');
    await restarted.choose('system');
    const again = new ThemePreferenceOwner(shared.api);
    await again.load();
    expect(again.getSnapshot().choice).toBe('system');
  });

  it('저장 실패는 이전 선택을 유지하고 다시 시도할 수 있다', async () => {
    const shared = storage('light');
    const owner = new ThemePreferenceOwner(shared.api);
    await owner.load();
    vi.mocked(shared.api.save).mockRejectedValueOnce(new Error('storage unavailable'));
    await owner.choose('dark');
    expect(owner.getSnapshot()).toMatchObject({ choice: 'light', saving: false });
    expect(owner.getSnapshot().error).toContain('저장하지 못했어');
    await owner.choose('dark');
    expect(owner.getSnapshot()).toMatchObject({ choice: 'dark', error: '' });
  });

  it('불러오기 실패 뒤 기본 시스템 선택도 다시 저장할 수 있다', async () => {
    const shared = storage();
    vi.mocked(shared.api.load).mockRejectedValueOnce(new Error('storage unavailable'));
    const owner = new ThemePreferenceOwner(shared.api);
    await owner.load();
    expect(owner.getSnapshot()).toMatchObject({ ready: true, choice: 'system' });
    expect(owner.getSnapshot().error).toContain('불러오지 못했어');
    await owner.choose('system');
    expect(shared.api.save).toHaveBeenCalledWith('system');
    expect(owner.getSnapshot().error).toBe('');
  });

  it('저장 중에는 두 번째 선택이 앞선 저장 결과를 덮지 않는다', async () => {
    const shared = storage();
    let finish!: () => void;
    vi.mocked(shared.api.save).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve; }));
    const owner = new ThemePreferenceOwner(shared.api);
    await owner.load();
    const pending = owner.choose('dark');
    expect(owner.getSnapshot().saving).toBe(true);
    await owner.choose('light');
    expect(shared.api.save).toHaveBeenCalledTimes(1);
    finish(); await pending;
    expect(owner.getSnapshot()).toMatchObject({ choice: 'dark', saving: false });
  });
});

describe('동작 줄이기', () => {
  it('최초 조회가 늦게 끝나도 그 뒤에 받은 기기 설정을 덮지 않는다', async () => {
    let finish!: (value: boolean) => void;
    let event!: (value: boolean) => void;
    const changed = vi.fn();
    const off = vi.fn();
    const stop = observeReducedMotion(() => new Promise(resolve => { finish = resolve; }), listener => { event = listener; return off; }, changed);
    event(true); finish(false);
    await Promise.resolve();
    expect(changed).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenCalledWith(true);
    stop();
    expect(off).toHaveBeenCalledOnce();
    event(false);
    expect(changed).toHaveBeenCalledOnce();
  });
});
