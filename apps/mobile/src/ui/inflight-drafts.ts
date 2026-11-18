import type { Attachment } from '../core/attachments/attachment';
import { SendFailure, type SendResult } from '../core/sessions/send-result';
import { restoreDraft, type SendOutcome } from './composer-model';

export interface InflightDraft {
  text: string;
  tray: Attachment[];
  sending: boolean;
  token: object;
  sentText: string;
  sentIds: string[];
}

/** 다른 로그인 범위나 인증 만료 화면에 이전 홈 입력을 보여주지 않는다. */
export function visibleScopedDraft(draft: { scope: object | null; text: string }, scope: object | null, authenticated: boolean): string {
  return authenticated && scope !== null && draft.scope === scope ? draft.text : '';
}

/** 화면을 떠난 전송과 그 뒤 입력·첨부를 현재 로그인 범위에 보관한다. */
export class InflightDrafts {
  private scope: object | null = null;
  private entries = new Map<string, InflightDraft>();
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  get = (id: string) => this.entries.get(id);
  private publish() { for (const listener of this.listeners) listener(); }

  activate(scope: object | null) {
    if (this.scope === scope) return;
    this.scope = scope;
    if (this.entries.size) { this.entries.clear(); this.publish(); }
  }

  begin(scope: object | null, id: string, text: string, tray: Attachment[] = []): object | null {
    if (!scope || scope !== this.scope || this.entries.get(id)?.sending) return null;
    const token = {};
    this.entries.set(id, { text: '', tray, sending: true, token, sentText: text, sentIds: tray.map(item => item.id) });
    this.publish();
    return token;
  }

  updateText(id: string, text: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.set(id, { ...entry, text });
    this.publish();
  }

  finish(id: string, token: object, outcome: SendOutcome) {
    const entry = this.entries.get(id);
    if (!entry || entry.token !== token) return;
    const keep = outcome === 'rejected' || outcome === 'not-sent';
    const text = !keep ? entry.text : entry.text ? restoreDraft(entry.sentText, entry.text) : entry.sentText;
    const tray = keep ? entry.tray : entry.tray.filter(item => !entry.sentIds.includes(item.id));
    this.entries.set(id, { ...entry, text, tray, sending: false });
    this.publish();
  }

  consume(id: string, token: object): { text: string; tray: Attachment[] } | undefined {
    const entry = this.entries.get(id);
    if (!entry || entry.sending || entry.token !== token) return undefined;
    this.entries.delete(id);
    this.publish();
    return { text: entry.text, tray: entry.tray };
  }
}

/** 화면 생명주기와 무관하게 한 전송의 결과로 해당 초안만 정리한다. */
export async function finishDraftSend(drafts: InflightDrafts, id: string, token: object, send: () => Promise<SendResult>) {
  let outcome: SendOutcome;
  try { outcome = await send(); }
  catch (error) { outcome = error instanceof SendFailure ? error.kind : 'uncertain'; }
  drafts.finish(id, token, outcome);
}
