import type { Attachment } from '../core/attachments/attachment';
import type { ApprovalChoice } from '../core/requests/server-request';
import type { SessionRegistry } from '../core/sessions/session-registry';
import type { SessionHints } from '../core/sessions/session-state';
import type { RequestIdentity } from './request-lifecycle';

const SCOPE_CHANGED = '연결이 바뀌어 답을 보내지 못했어요. 다시 연결되면 요청을 다시 확인해주세요.';

// 화면이 effect 의존성에 넣는 레지스트리 메서드다. registry가 같으면 함수 정체성도 같아야 한다.
// 스냅샷이 바뀔 때마다 새로 만들면 leave 같은 cleanup effect가 매 렌더마다 돌아 세션을 놓아 버린다.
export function makeHermesActions(registry: SessionRegistry, getScope?: () => object | null) {
  const expectedTarget = (identity?: RequestIdentity) => {
    if (!identity) return undefined;
    if (getScope && identity.scope !== getScope()) return 'scope-changed' as const;
    return { seq: identity.seq, owner: identity.storedId };
  };
  return {
    cancelLogin: () => registry.cancelLogin(),
    open: (storedId: string, hints?: SessionHints) => registry.open(storedId, hints),
    retrySession: (storedId: string) => registry.retrySession(storedId),
    retryTelegramTail: (storedId: string) => registry.retryTelegramTail(storedId),
    create: () => registry.create(),
    send: (storedId: string, text: string, attachments?: Attachment[]) => registry.send(storedId, text, attachments),
    readHistoryImage: (storedId: string, path: string) => registry.readHistoryImage(storedId, path),
    sessionFileAccess: (storedId: string, path: string) => registry.sessionFileAccess(storedId, path),
    interrupt: (storedId: string) => registry.interrupt(storedId),
    leave: (storedId: string) => registry.leave(storedId),
    respondApproval: (wireId: string, choice: ApprovalChoice, include?: number[], identity?: RequestIdentity) => {
      const target = expectedTarget(identity);
      if (target === 'scope-changed') return Promise.reject(new Error(SCOPE_CHANGED));
      return target ? registry.respondApproval(wireId, choice, include, target) : registry.respondApproval(wireId, choice, include);
    },
    respondClarify: (wireId: string, answers: Record<string, string>, identity?: RequestIdentity) => {
      const target = expectedTarget(identity);
      if (target === 'scope-changed') return Promise.reject(new Error(SCOPE_CHANGED));
      return target ? registry.respondClarify(wireId, answers, target) : registry.respondClarify(wireId, answers);
    },
  };
}
