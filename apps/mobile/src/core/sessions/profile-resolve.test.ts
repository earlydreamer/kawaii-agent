import { describe, expect, it, vi } from 'vitest';
import { parseCurrentProfile, parseProfileNames, parseServedProfiles, resolveProfile } from './profile-resolve';

it('공식 프로필 목록에서 이름만 읽고 형식 오류는 거절한다', () => {
  expect(parseProfileNames({ profiles: [{ name: 'default', path: '/private' }, { name: 'work' }, { name: 'work' }] })).toEqual(['default', 'work']);
  expect(parseProfileNames({ profiles: [] })).toEqual([]);
  expect(() => parseProfileNames({ profiles: [{ name: '' }] })).toThrow('형식');
  expect(() => parseProfileNames({})).toThrow('형식');
});

it('제공 목록을 시작 프로필과 합치고 불완전한 상태는 미확인으로 둔다', () => {
  expect(parseServedProfiles({ gateway_shared_with: ['a', 'b'] }, { current: 'default' })).toEqual(['a', 'b', 'default']);
  expect(parseServedProfiles({ gateway_shared_with: [] }, { current: 'work' })).toEqual(['work']);
  expect(parseServedProfiles({ gateway_shared_with: null }, { current: 'work' })).toBeNull();
  expect(parseServedProfiles({ gateway_shared_with: ['a'] }, { current: 'custom' })).toBeNull();
  expect(parseServedProfiles({ auth_required: true, gateway_shared_with: [] }, { current: 'work' })).toBeNull();
});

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

  it('엔드포인트 요청 실패는 화면에서 원인을 보이고 재시도하도록 전달한다', async () => {
    await expect(resolveProfile('', vi.fn().mockRejectedValue(new Error('404')))).rejects.toThrow('404');
  });

  it('쓸 수 있는 값이 없으면 null이다', async () => {
    expect(await resolveProfile('', vi.fn().mockResolvedValue({ active: 'default', current: 'custom' }))).toBeNull();
    expect(await resolveProfile('', vi.fn().mockResolvedValue({}))).toBeNull();
  });
});
