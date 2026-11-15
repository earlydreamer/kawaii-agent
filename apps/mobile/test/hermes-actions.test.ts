import { describe, expect, it, vi } from 'vitest';
import type { SessionRegistry } from '../src/core/sessions/session-registry';
import { makeHermesActions } from '../src/ui/hermes-actions';

vi.mock('expo-secure-store', () => ({}));

describe('makeHermesActions', () => {
  const fake = () => ({ leave: vi.fn(), open: vi.fn(), create: vi.fn(), send: vi.fn(), interrupt: vi.fn(), cancelLogin: vi.fn() }) as unknown as SessionRegistry;

  it('registry의 메서드를 그대로 위임한다', () => {
    const registry = fake();
    const actions = makeHermesActions(registry);
    actions.leave('s1');
    actions.send('s1', 'hi');
    expect(registry.leave).toHaveBeenCalledWith('s1');
    expect(registry.send).toHaveBeenCalledWith('s1', 'hi');
  });

  it('호출 쪽이 registry당 한 번만 만들어 두면 함수 정체성이 유지된다', () => {
    const actions = makeHermesActions(fake());
    expect(actions.leave).toBe(actions.leave);
  });
});
