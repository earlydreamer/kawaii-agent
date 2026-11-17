import { SendFailure, type SendResult } from '../core/sessions/send-result';

export type SendOutcome = 'sent' | 'not-sent' | 'rejected' | 'uncertain';

export interface InflightDraft {
  text: string;
  sending: boolean;
  token: object;
  sentText: string;
}

/** 다른 로그인 범위나 인증 만료 화면에 이전 홈 입력을 보여주지 않는다. */
export function visibleScopedDraft(draft: { scope: object | null; text: string }, scope: object | null, authenticated: boolean): string {
  return authenticated && scope !== null && draft.scope === scope ? draft.text : '';
}

/** 화면을 떠난 전송과 그 뒤 입력을 현재 로그인 범위에서 보관한다. */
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

  begin(scope: object | null, id: string, text: string): object | null {
    if (!scope || scope !== this.scope || this.entries.get(id)?.sending) return null;
    const token = {};
    this.entries.set(id, { text: '', sending: true, token, sentText: text });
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
    const text = !keep ? entry.text : entry.text ? `${entry.sentText}\n\n${entry.text}` : entry.sentText;
    this.entries.set(id, { ...entry, text, sending: false });
    this.publish();
  }

  consume(id: string, token: object): string | undefined {
    const entry = this.entries.get(id);
    if (!entry || entry.sending || entry.token !== token) return undefined;
    this.entries.delete(id);
    this.publish();
    return entry.text;
  }
}

/** 화면 생명주기와 무관하게 한 전송의 결과로 해당 초안만 정리한다. */
export async function finishDraftSend(drafts: InflightDrafts, id: string, token: object, send: () => Promise<SendResult>) {
  let outcome: SendOutcome;
  try { outcome = await send(); }
  catch (error) { outcome = error instanceof SendFailure ? error.kind : 'uncertain'; }
  drafts.finish(id, token, outcome);
}
