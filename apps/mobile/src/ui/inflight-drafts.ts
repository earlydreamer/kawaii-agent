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

export type DraftScope = string | object;

/** 다른 로그인 범위나 인증 만료 화면에 이전 홈 입력을 보여주지 않는다. */
export function visibleScopedDraft(draft: { scope: object | null; text: string }, scope: object | null, authenticated: boolean): string {
  return authenticated && scope !== null && draft.scope === scope ? draft.text : '';
}

/** 인증 소유자가 확인된 연결 범위별 입력과 전송을 메모리에 보관한다. */
export class InflightDrafts {
  private scopes = new Map<DraftScope, Map<string, InflightDraft>>();
  private homes = new Map<DraftScope, string>();
  private scope: DraftScope | null = null;
  private listeners = new Set<() => void>();

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  private get entries() { return this.scope === null ? undefined : this.scopes.get(this.scope); }
  get = (id: string) => this.entries?.get(id);
  getHome = () => (this.scope === null ? '' : this.homes.get(this.scope) ?? '');

  setHome(text: string) {
    if (this.scope === null || this.getHome() === text) return;
    this.homes.set(this.scope, text);
    this.publish();
  }

  activate(scope: DraftScope | null) {
    if (this.scope === scope) return;
    this.scope = scope;
    if (scope !== null && !this.scopes.has(scope)) this.scopes.set(scope, new Map());
    this.publish();
  }

  private publish() { for (const listener of this.listeners) listener(); }

  begin(id: string, text: string, tray?: Attachment[]): object;
  begin(scope: DraftScope | null, id: string, text: string, tray?: Attachment[]): object | null;
  begin(
    first: DraftScope | null,
    second: string,
    third?: string | Attachment[],
    fourth?: Attachment[],
  ): object | null {
    const scopedCall = fourth !== undefined || first === null || typeof first === 'object' || typeof third === 'string';
    if (scopedCall) {
      const targetScope = first;
      const id = second;
      const text = typeof third === 'string' ? third : '';
      const tray = fourth ?? [];
      if (targetScope === null || targetScope !== this.scope || !this.entries || this.entries.get(id)?.sending) return null;
      const token = {};
      this.entries.set(id, { text: '', tray, sending: true, token, sentText: text, sentIds: tray.map(item => item.id) });
      this.publish();
      return token;
    }
    const id = first;
    const text = second;
    const tray = Array.isArray(third) ? third : [];
    if (!this.entries) throw new Error('연결 범위를 확인하지 못했어요.');
    const token = {};
    this.entries.set(id, { text: '', tray, sending: true, token, sentText: text, sentIds: tray.map(item => item.id) });
    this.publish();
    return token;
  }

  updateText(id: string, text: string) {
    const entry = this.entries?.get(id);
    if (!entry) return;
    this.entries!.set(id, { ...entry, text });
    this.publish();
  }

  updateTray(id: string, update: Attachment[] | ((current: Attachment[]) => Attachment[])) {
    const entry = this.entries?.get(id);
    if (!entry || entry.sending) return;
    const tray = typeof update === 'function' ? update(entry.tray) : update;
    this.entries!.set(id, { ...entry, tray });
    this.publish();
  }

  save(id: string, text: string, tray: Attachment[]) {
    // 이미 store가 소유한 초안이나 전송 결과는 화면의 오래된 cleanup으로 덮지 않는다.
    if (!this.entries || this.entries.has(id)) return;
    if (!text && !tray.length) {
      if (this.entries.delete(id)) this.publish();
      return;
    }
    this.entries.set(id, { text, tray, sending: false, token: {}, sentText: '', sentIds: [] });
    this.publish();
  }

  finish(id: string, token: object, outcome: SendOutcome) {
    const entries = [...this.scopes.values()].find(bucket => bucket.get(id)?.token === token);
    const entry = entries?.get(id);
    if (!entry || !entries) return;
    const keep = outcome === 'rejected' || outcome === 'not-sent';
    const text = !keep ? entry.text : entry.text ? restoreDraft(entry.sentText, entry.text) : entry.sentText;
    const tray = keep ? entry.tray : entry.tray.filter(item => !entry.sentIds.includes(item.id));
    entries.set(id, { ...entry, text, tray, sending: false, sentText: '', sentIds: [] });
    this.publish();
  }

  consume(id: string, token: object): { text: string; tray: Attachment[] } | undefined {
    const entry = this.entries?.get(id);
    if (!entry || entry.sending || entry.token !== token) return undefined;
    this.entries!.delete(id);
    this.publish();
    return { text: entry.text, tray: entry.tray };
  }

  clear() {
    if (this.scopes.size || this.homes.size) {
      this.scopes.clear();
      this.homes.clear();
      if (this.scope !== null) this.scopes.set(this.scope, new Map());
      this.publish();
    }
  }
}

/** 화면 생명주기와 무관하게 한 전송의 결과로 해당 초안만 정리한다. */
export async function finishDraftSend(drafts: InflightDrafts, id: string, token: object, send: () => Promise<SendResult>) {
  let outcome: SendOutcome;
  try { outcome = await send(); }
  catch (error) { outcome = error instanceof SendFailure ? error.kind : 'uncertain'; }
  drafts.finish(id, token, outcome);
}
