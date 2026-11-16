import type { Attachment } from '../core/attachments/attachment';
import type { SendOutcome } from './composer-model';
import { restoreDraft } from './composer-model';

export interface InflightDraft {
  text: string;
  tray: Attachment[];
  sending: boolean;
  token: object;
  sentText: string;
  sentIds: string[];
}

/** 화면 이탈 중인 전송과 그 결과만 보관한다. 로그인 교체 시 clear한다. */
export class InflightDrafts {
  private entries = new Map<string, InflightDraft>();
  private listeners = new Set<() => void>();
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => this.listeners.delete(listener); };
  get = (id: string) => this.entries.get(id);
  private publish() { for (const listener of this.listeners) listener(); }

  begin(id: string, text: string, tray: Attachment[]): object {
    const token = {};
    this.entries.set(id, { text: tray.length ? text : '', tray, sending: true, token, sentText: text, sentIds: tray.map(item => item.id) });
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
    const hadAttachments = entry.sentIds.length > 0;
    const text = keep
      ? (hadAttachments ? entry.text : restoreDraft(entry.sentText, entry.text))
      : (hadAttachments && entry.text === entry.sentText ? '' : entry.text);
    const tray = keep ? entry.tray : entry.tray.filter(item => !entry.sentIds.includes(item.id));
    this.entries.set(id, { ...entry, text, tray, sending: false });
    this.publish();
  }

  consume(id: string, token: object) {
    const entry = this.entries.get(id);
    if (entry && !entry.sending && entry.token === token) { this.entries.delete(id); this.publish(); }
  }

  clear() { if (this.entries.size) { this.entries.clear(); this.publish(); } }
}
