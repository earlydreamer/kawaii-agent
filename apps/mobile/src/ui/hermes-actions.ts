import type { Attachment } from '../core/attachments/attachment';
import type { ApprovalChoice } from '../core/requests/server-request';
import type { SessionRegistry } from '../core/sessions/session-registry';
import type { SessionHints } from '../core/sessions/session-state';

// 화면이 effect 의존성에 넣는 레지스트리 메서드다. registry가 같으면 함수 정체성도 같아야 한다.
// 스냅샷이 바뀔 때마다 새로 만들면 leave 같은 cleanup effect가 매 렌더마다 돌아 세션을 놓아 버린다.
export function makeHermesActions(registry: SessionRegistry) {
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
    respondApproval: (wireId: string, choice: ApprovalChoice, include?: number[]) => registry.respondApproval(wireId, choice, include),
    respondClarify: (wireId: string, answers: Record<string, string>) => registry.respondClarify(wireId, answers),
  };
}
