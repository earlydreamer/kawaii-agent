import { describe, expect, it, vi } from 'vitest';
import { parseDefaultProfile, resolveProfile } from './profile-resolve';

const row = (name: string, extra: Record<string, unknown> = {}) => ({ name, path: `/private/${name}`, ...extra });

describe('parseDefaultProfile', () => {
  it('is_default인 행 하나의 name을 돌려준다', () => {
    expect(parseDefaultProfile({ profiles: [row('charlotte'), row('default', { is_default: true })] })).toBe('default');
    expect(parseDefaultProfile({ profiles: [row(' main ', { is_default: true }), row('other', { is_default: false })] })).toBe('main');
  });

  it('표지가 없거나 둘 이상이면 고르지 않는다', () => {
    expect(parseDefaultProfile({ profiles: [row('default'), row('charlotte')] })).toBeNull();
    expect(parseDefaultProfile({ profiles: [row('only')] })).toBeNull();
    expect(parseDefaultProfile({ profiles: [row('a', { is_default: true }), row('b', { is_default: true })] })).toBeNull();
    expect(parseDefaultProfile({ profiles: [] })).toBeNull();
  });

  it('is_default가 true가 아닌 값은 표지로 보지 않는다', () => {
    expect(parseDefaultProfile({ profiles: [row('a', { is_default: 'true' }), row('b', { is_default: 1 })] })).toBeNull();
  });

  it('형식이 어긋나면 null이다', () => {
    expect(parseDefaultProfile(null)).toBeNull();
    expect(parseDefaultProfile([])).toBeNull();
    expect(parseDefaultProfile({ profiles: 'x' })).toBeNull();
    expect(parseDefaultProfile({ profiles: [{ name: 3, is_default: true }] })).toBeNull();
    expect(parseDefaultProfile({ profiles: [{ name: ' ', is_default: true }] })).toBeNull();
    expect(parseDefaultProfile({ profiles: ['bad'] })).toBeNull();
  });
});

describe('resolveProfile', () => {
  it('프로필을 적었으면 그대로 쓰고 서버를 부르지 않는다', async () => {
    const rest = vi.fn();
    expect(await resolveProfile(' charlotte ', rest)).toBe('charlotte');
    expect(rest).not.toHaveBeenCalled();
  });

  it('비어 있으면 공식 프로필 목록의 기본 프로필을 쓴다', async () => {
    const rest = vi.fn().mockResolvedValue({ profiles: [row('default', { is_default: true }), row('charlotte')] });
    expect(await resolveProfile('', rest)).toBe('default');
    expect(await resolveProfile('   ', rest)).toBe('default');
    expect(rest).toHaveBeenCalledWith('/api/profiles');
  });

  it('엔드포인트가 실패하면 null로 기존 경로를 유지한다', async () => {
    expect(await resolveProfile('', vi.fn().mockRejectedValue(new Error('404')))).toBeNull();
  });

  it('쓸 수 있는 값이 없으면 null이다', async () => {
    expect(await resolveProfile('', vi.fn().mockResolvedValue({ profiles: [row('a'), row('b')] }))).toBeNull();
    expect(await resolveProfile('', vi.fn().mockResolvedValue({}))).toBeNull();
  });
});
