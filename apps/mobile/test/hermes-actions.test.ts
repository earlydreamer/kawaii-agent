import { describe, expect, it, vi } from 'vitest';
import type { Attachment } from '../src/core/attachments/attachment';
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
    expect(registry.send).toHaveBeenCalledWith('s1', 'hi', undefined);
  });

  it('send는 첨부 배열을 그대로 registry.send에 넘기고, 첨부 없이 부르면 undefined를 넘긴다', () => {
    const registry = fake();
    const actions = makeHermesActions(registry);
    const file: Attachment = { kind: 'file', id: 'f1', name: 'a.txt', size: 1, dataUrl: 'data:text/plain;base64,YQ==' };
    actions.send('s1', 'with file', [file]);
    expect(registry.send).toHaveBeenLastCalledWith('s1', 'with file', [file]);
    actions.send('s1', 'no attachments');
    expect(registry.send).toHaveBeenLastCalledWith('s1', 'no attachments', undefined);
  });
});
