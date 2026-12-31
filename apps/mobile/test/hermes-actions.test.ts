import { describe, expect, it, vi } from 'vitest';
import type { Attachment } from '../src/core/attachments/attachment';
import type { SessionRegistry } from '../src/core/sessions/session-registry';
import { makeHermesActions } from '../src/ui/hermes-actions';

vi.mock('expo-secure-store', () => ({}));

describe('makeHermesActions', () => {
  const fake = () => ({
    leave: vi.fn(),
    open: vi.fn(),
    create: vi.fn(),
    send: vi.fn(),
    interrupt: vi.fn(),
    cancelLogin: vi.fn(),
    respondApproval: vi.fn(() => Promise.resolve()),
    respondClarify: vi.fn(() => Promise.resolve()),
  }) as unknown as SessionRegistry;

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

  it('identity를 넘기면 현재 로그인 범위를 확인한 뒤 seq와 owner를 함께 위임한다', async () => {
    const registry = fake();
    const scopeA = { baseUrl: 'https://a.example', profile: 'p' };
    const scopeB = { baseUrl: 'https://b.example', profile: 'p' };
    let current: object | null = scopeA;
    const actions = makeHermesActions(registry, () => current);
    await actions.respondApproval('w1', 'once', undefined, { scope: scopeA, storedId: 's1', wireId: 'w1', seq: 3 });
    expect(registry.respondApproval).toHaveBeenCalledWith('w1', 'once', undefined, { seq: 3, owner: 's1' });
    current = scopeB;
    await expect(actions.respondClarify('w2', { q: 'A' }, { scope: scopeA, storedId: 's1', wireId: 'w2', seq: 4 }))
      .rejects.toThrow('연결이 바뀌어 답을 보내지 못했어요.');
    expect(registry.respondClarify).not.toHaveBeenCalled();
  });
});
