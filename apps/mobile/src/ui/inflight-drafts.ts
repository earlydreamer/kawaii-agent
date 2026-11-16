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
    // 보낸 글은 begin에서 입력칸에서 비웠고 entry.text에는 그 뒤에 쓴 글만 있다.
    // 접수·불확실이면 이번 시도의 글을 버리고 이후에 쓴 글만 남긴다. 미전송·거절이면 첨부와 함께 보낸 글은 입력이 비어 있을 때만 되돌리고,
    // 이후에 쓴 글이 있으면 덮지 않고 보낸 글을 놓는다. 첨부 없는 글은 이후 글과 합쳐 되돌린다.
    const hadAttachments = entry.sentIds.length > 0;
    const text = !keep ? entry.text
      : hadAttachments ? (entry.text.trim() ? entry.text : entry.sentText)
      : restoreDraft(entry.sentText, entry.text);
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
