import type { RegistrySnapshot, RequestView } from '../sessions/session-registry';
import { visibleMessages } from '../../ui/inbox-model';
import { deriveStage } from '../../ui/stage-status';
import { approvalCopy } from '../requests/approval-target';
import type { ApprovalChoice } from '../requests/server-request';

/** JSON 직렬화 뒤 UTF-8 크기를 계산한다. DataItem 상한보다 충분히 작은 64 KiB를 쓴다. */
export function speechPayloadFits(hints: string, dictionary: string[]): boolean {
  const json = JSON.stringify({ contractVersion: 1, bridgeEpoch: '00000000-0000-0000-0000-000000000000',
    updatedAt: 9999999999999999, hints, dictionary });
  let bytes = 0;
  for (const ch of json) {
    const code = ch.codePointAt(0)!;
    bytes += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
  }
  return bytes <= 64 * 1024;
}

export interface WatchCommand {
  contractVersion: 1;
  type: 'send' | 'approve' | 'interrupt' | 'reconnect' | 'requestState';
  seq: string;
  bridgeEpoch?: string;
  requestId?: string;
  choice?: string;
  text?: string;
  interruptId?: string;
}

export function parseWatchCommand(text: string): WatchCommand | undefined {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return undefined; }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const row = raw as Record<string, unknown>;
  if (row.contractVersion !== 1 || typeof row.seq !== 'string' || !row.seq || row.seq.length > 512
    || !['send', 'approve', 'interrupt', 'reconnect', 'requestState'].includes(String(row.type))) return undefined;
  if (['send', 'approve', 'interrupt'].includes(String(row.type)) && (typeof row.bridgeEpoch !== 'string' || !row.bridgeEpoch)) return undefined;
  if (row.type === 'send' && (typeof row.text !== 'string' || !row.text.trim() || row.text.length > 10000)) return undefined;
  if (row.type === 'approve' && (typeof row.requestId !== 'string' || !row.requestId || typeof row.choice !== 'string')) return undefined;
  if (row.type === 'interrupt' && (typeof row.interruptId !== 'string' || !row.interruptId)) return undefined;
  return row as unknown as WatchCommand;
}

/** Choices allowed on the watch; schedule and spend cards omit session/always because the watch cannot explain or confirm them. */
export function watchApprovalChoices(row: Pick<RequestView, 'approvalKind' | 'choices'>): ApprovalChoice[] {
  if (row.approvalKind === 'schedule' || row.approvalKind === 'schedule_edit' || row.approvalKind === 'spend') {
    return row.choices.filter((choice) => choice === 'once' || choice === 'deny');
  }
  return row.choices;
}

export function watchApproval(snapshot: RegistrySnapshot, storedId: string): RequestView | undefined {
  const runtime = snapshot.sessions[storedId]?.runtimeId;
  if (!runtime || snapshot.connection !== 'open' || !snapshot.auth.authenticated) return undefined;
  return snapshot.requests.find(row => row.kind === 'approval' && row.storedId === storedId
    && row.runtimeSessionId === runtime && row.generation === snapshot.generation && !row.stale && !row.sending
    && !(row.jobs && row.jobs.length > 0)
    && watchApprovalChoices(row).length > 0);
}

export function watchState(snapshot: RegistrySnapshot, storedId: string, ready: boolean, epoch: string, interruptId = '') {
  const session = snapshot.sessions[storedId];
  const connected = ready && snapshot.auth.authenticated && snapshot.connection === 'open' && !!session?.runtimeId;
  if (!connected) return { contractVersion: 1, bridgeEpoch: epoch, face: 'SLEEPY', status: '연결 중', connected: false, fresh: false };
  const approval = watchApproval(snapshot, storedId);
  const runtime = session.runtimeId;
  const hasBatchApproval = !approval && snapshot.requests.some(row => row.kind === 'approval' && row.storedId === storedId
    && row.runtimeSessionId === runtime && row.generation === snapshot.generation && !row.stale && !row.sending
    && Boolean(row.jobs && row.jobs.length > 0));
  const isDescriptionApproval = approval?.approvalKind === 'schedule' || approval?.approvalKind === 'schedule_edit' || approval?.approvalKind === 'spend';
  const hideCommand = isDescriptionApproval && Boolean(approval?.description);
  const requests = approval ? [approval] : [];
  const stage = deriveStage({ ...snapshot, sessions: { [storedId]: session }, requests }, Date.now());
  const phase = session.running && !approval && !hasBatchApproval && !session.failed ? session.watchPhase : undefined;
  const status = hasBatchApproval ? '휴대폰에서 예약 확인'
    : phase === 'thinking' ? '생각 중…' : phase === 'speaking' ? '말하는 중…'
    : phase === 'tool-error' ? '도구 실패' : phase === 'working' ? '작업 중…' : stage.line;
  const messages = visibleMessages(session.messages);
  const lastUser = messages.map(row => row.role).lastIndexOf('user');
  const lastAssistant = messages.slice(lastUser + 1).filter(row => row.role === 'assistant').at(-1)?.text;
  const bubble = (session.streaming || (!session.running || phase === 'speaking' ? lastAssistant : '') || '').trim();
  return {
    contractVersion: 1, bridgeEpoch: epoch, face: hasBatchApproval ? 'AWAITING' : (phase || stage.face).replace('-', '_').toUpperCase(), status,
    connected: true, fresh: false,
    ...(session.running && interruptId ? { interruptId } : {}),
    ...(bubble ? { bubble: bubble.slice(0, 2000) } : {}),
    ...(approval ? { approval: { requestId: approval.requestId,
      text: approval.target ? approvalCopy(approval.target).detail : approval.description || approvalCopy(undefined, approval.approvalKind).detail,
      ...(!hideCommand && approval.command ? { command: approval.command } : {}), choices: watchApprovalChoices(approval) } } : {}),
  };
}
