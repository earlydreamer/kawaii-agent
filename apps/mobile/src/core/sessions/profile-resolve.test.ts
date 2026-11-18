import { describe, expect, it, vi } from 'vitest';
import { parseCurrentProfile, resolveProfile } from './profile-resolve';

describe('parseCurrentProfile', () => {
  it('current의 name을 돌려준다', () => {
    expect(parseCurrentProfile({ active: 'default', current: 'charlotte' })).toBe('charlotte');
    expect(parseCurrentProfile({ active: 'coder', current: ' default ' })).toBe('default');
  });

  it('active는 읽지 않는다', () => {
    expect(parseCurrentProfile({ active: 'coder' })).toBeNull();
  });

  it('custom은 이름이 없는 홈이라 고르지 않는다', () => {
    expect(parseCurrentProfile({ active: 'default', current: 'custom' })).toBeNull();
  });

  it('형식이 어긋나면 null이다', () => {
    expect(parseCurrentProfile(null)).toBeNull();
    expect(parseCurrentProfile([])).toBeNull();
    expect(parseCurrentProfile({})).toBeNull();
    expect(parseCurrentProfile({ current: 3 })).toBeNull();
    expect(parseCurrentProfile({ current: '  ' })).toBeNull();
  });
});

describe('resolveProfile', () => {
  it('프로필을 적었으면 그대로 쓰고 서버를 부르지 않는다', async () => {
    const rest = vi.fn();
    expect(await resolveProfile(' charlotte ', rest)).toBe('charlotte');
    expect(rest).not.toHaveBeenCalled();
  });

  it('비어 있으면 공식 /api/profiles/active의 current를 쓴다', async () => {
    const rest = vi.fn().mockResolvedValue({ active: 'default', current: 'charlotte' });
    expect(await resolveProfile('', rest)).toBe('charlotte');
    expect(await resolveProfile('   ', rest)).toBe('charlotte');
    expect(rest).toHaveBeenCalledWith('/api/profiles/active');
    expect(rest).not.toHaveBeenCalledWith('/api/profiles');
  });

  it('is_default 행이 있는 프로필 목록은 보지 않는다', async () => {
    const rest = vi.fn().mockResolvedValue({ profiles: [{ name: 'default', is_default: true }, { name: 'charlotte' }] });
    expect(await resolveProfile('', rest)).toBeNull();
  });

  it('엔드포인트가 실패하면 null로 기존 경로를 유지한다', async () => {
    expect(await resolveProfile('', vi.fn().mockRejectedValue(new Error('404')))).toBeNull();
  });

  it('쓸 수 있는 값이 없으면 null이다', async () => {
    expect(await resolveProfile('', vi.fn().mockResolvedValue({ active: 'default', current: 'custom' }))).toBeNull();
    expect(await resolveProfile('', vi.fn().mockResolvedValue({}))).toBeNull();
  });
});
