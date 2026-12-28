import * as Crypto from 'expo-crypto';
import * as SecureStore from 'expo-secure-store';
import type { NotificationScope } from '../notifications/secure-config';
import { scopeKey } from '../notifications/secure-config';
import { service } from '../notifications/native-service';
import type { ApprovalChoice } from '../requests/server-request';
import type { RegistrySnapshot, SessionRegistry } from '../sessions/session-registry';
import { parseWatchCommand, speechPayloadFits, watchApproval, watchApprovalChoices, watchState } from './projection';
import { saveWatchSettings } from './storage';

export interface WatchSettings { sessionId?: string; hints: string; dictionary: string[] }
const empty = (): WatchSettings => ({ hints: '', dictionary: [] });
const same = (a: NotificationScope | null, b: NotificationScope | null) => !!a && !!b
  && a.baseUrl === b.baseUrl && a.profile === b.profile && a.owner === b.owner;

/** 앱의 단일 Registry를 사용한다. Data Layer는 Hermes 인증과 별도 연결을 갖지 않는다. */
export class WatchBridge {
  private scope: NotificationScope | null = null;
  private scopeHash = '';
  private scopeRun = 0;
  private settingsValue = empty();
  private sessionPersisted = false;
  private writeQueue: Promise<void> = Promise.resolve();
  private startPending?: Promise<void>;
  private active = false;
  private epoch = '';
  private generation = -1;
  private previous = '';
  private replyTo = '';
  private interruptId = '';
  private interruptRunning = false;
  private interruptMarker?: number;
  private deliveryValue: 'off' | 'pending' | 'accepted' | 'failed' = 'off';
  private configSerial = 0;
  private configId = '';
  private doneTimer?: ReturnType<typeof setTimeout>;
  private doneDeadline = 0;
  private published?: { wireId: string; requestId: string; runtimeId: string; generation: number; seq: number };

  constructor(private readonly registry: SessionRegistry, private readonly snapshot: () => RegistrySnapshot,
    private readonly enabled: () => boolean, private readonly changed: () => void) {}
  get settings() { return this.settingsValue; }
  get delivery() { return this.deliveryValue; }
  hasScope(scope: NotificationScope) { return same(scope, this.scope) && !!this.scopeHash; }

  async setScope(scope: NotificationScope | null) {
    if ((!scope && !this.scope) || (same(scope, this.scope) && !!this.scopeHash)) return;
    const run = ++this.scopeRun;
    this.stop(true);
    this.scope = scope;
    this.scopeHash = '';
    this.settingsValue = empty();
    this.sessionPersisted = false;
    this.changed();
    if (!scope) return;
    const hash = await scopeKey(scope);
    const raw = await SecureStore.getItemAsync(`watch-${hash}`);
    if (run !== this.scopeRun || !same(scope, this.scope)) return;
    let parsed: Partial<WatchSettings> = {};
    try {
      const value: unknown = raw ? JSON.parse(raw) : {};
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
      parsed = value as Partial<WatchSettings>;
      if ((parsed.sessionId !== undefined && (typeof parsed.sessionId !== 'string' || !parsed.sessionId || parsed.sessionId.length > 512))
        || (parsed.hints !== undefined && typeof parsed.hints !== 'string')
        || (parsed.dictionary !== undefined && (!Array.isArray(parsed.dictionary) || !parsed.dictionary.every(row => typeof row === 'string')))) throw new Error();
    } catch { throw new Error('저장된 워치 설정을 읽지 못했어요.'); }
    this.scopeHash = hash;
    this.settingsValue = {
      ...(typeof parsed.sessionId === 'string' && parsed.sessionId ? { sessionId: parsed.sessionId } : {}),
      hints: typeof parsed.hints === 'string' ? parsed.hints : '',
      dictionary: Array.isArray(parsed.dictionary) ? parsed.dictionary.filter((row): row is string => typeof row === 'string') : [],
    };
    this.sessionPersisted = !!this.settingsValue.sessionId;
    this.changed();
  }

  private write(scope: NotificationScope, patch: Partial<WatchSettings>): Promise<void> {
    const run = this.scopeRun;
    const operation = this.writeQueue.then(async () => {
      if (run !== this.scopeRun || !same(scope, this.scope) || !this.scopeHash) throw new Error('연결 범위가 바뀌었어요.');
      const next = { ...this.settingsValue, ...patch };
      await saveWatchSettings(scope.owner, this.scopeHash, next);
      if (run !== this.scopeRun || !same(scope, this.scope)) throw new Error('연결 범위가 바뀌었어요.');
      this.settingsValue = next;
      this.sessionPersisted = !!next.sessionId;
      this.changed();
    });
    this.writeQueue = operation.catch(() => undefined);
    return operation;
  }

  async saveSpeech(scope: NotificationScope, hints: string, dictionary: string[]) {
    if (hints.length > 4000 || dictionary.length > 300 || dictionary.some(word => word.length > 200)) throw new Error('음성 힌트나 사전이 너무 길어요.');
    const cleanHints = hints.trim();
    const cleanDictionary = dictionary.map(word => word.trim()).filter(Boolean);
    if (!speechPayloadFits(cleanHints, cleanDictionary)) throw new Error('워치로 보낼 음성 설정이 너무 커요.');
    await this.write(scope, { hints: cleanHints, dictionary: cleanDictionary });
    if (this.active) this.publishConfig();
  }

  start(scope: NotificationScope): Promise<void> {
    if (this.startPending) return this.startPending;
    const pending = this.startOnce(scope).catch(error => {
      if (same(scope, this.scope) && this.registry.notificationOwner === scope.owner) this.registry.releaseWatch();
      throw error;
    });
    this.startPending = pending;
    void pending.finally(() => { if (this.startPending === pending) this.startPending = undefined; }).catch(() => undefined);
    return pending;
  }

  private async startOnce(scope: NotificationScope) {
    const run = this.scopeRun;
    const current = () => run === this.scopeRun && same(scope, this.scope) && !!this.scopeHash
      && this.enabled() && this.registry.notificationOwner === scope.owner && this.snapshot().auth.authenticated;
    if (!current() || this.snapshot().connection !== 'open') throw new Error('서버 연결을 확인한 뒤 다시 시도해주세요.');
    let id = this.settingsValue.sessionId;
    if (!id) {
      id = await this.registry.createWatch();
      // 세션이 생성된 뒤 중지를 눌렀더라도 같은 로그인 범위라면 ID를 보존해 중복 생성을 막는다.
      if (run === this.scopeRun && same(scope, this.scope) && this.registry.notificationOwner === scope.owner) {
        this.settingsValue = { ...this.settingsValue, sessionId: id };
        this.changed();
        await this.write(scope, { sessionId: id });
      }
      if (!current()) { this.registry.releaseWatch(); throw new Error('워치 연결이 중지됐어요.'); }
    } else {
      if (!this.sessionPersisted) await this.write(scope, { sessionId: id });
      await this.registry.retainWatch(id);
      if (!current()) { this.registry.releaseWatch(); throw new Error('워치 연결이 중지됐어요.'); }
    }
    if (!this.registry.watchReady(id)) { this.registry.releaseWatch(); throw new Error('워치 대화를 복원하지 못했어요. 다시 시도해주세요.'); }
    this.active = true;
    this.generation = this.snapshot().generation;
    this.epoch = Crypto.randomUUID();
    this.previous = '';
    this.replyTo = '';
    this.resetInterrupt();
    this.clearDoneTimer();
    service.activateWatch(this.scopeHash, this.epoch);
    this.publish();
    this.publishConfig();
  }

  stop(explicit: boolean) {
    const wasActive = this.active;
    this.active = false;
    this.epoch = '';
    this.previous = '';
    this.replyTo = '';
    this.resetInterrupt();
    this.clearDoneTimer();
    this.published = undefined;
    this.configId = '';
    this.setDelivery('off');
    if (wasActive || (explicit && this.scope)) {
      service.deactivateWatch(explicit);
    }
    if (wasActive) {
      this.registry.releaseWatch();
    }
  }

  onSnapshot(snapshot: RegistrySnapshot) {
    if (!this.active) return;
    if (!this.scope || this.registry.notificationOwner !== this.scope.owner || !snapshot.auth.authenticated || !this.enabled()) {
      this.stop(true);
      return;
    }
    if (snapshot.generation !== this.generation) {
      this.generation = snapshot.generation;
      this.epoch = Crypto.randomUUID();
      this.previous = '';
      this.replyTo = '';
      this.resetInterrupt();
      this.clearDoneTimer();
      this.published = undefined;
      try { service.activateWatch(this.scopeHash, this.epoch); }
      catch { this.stop(false); return; }
      this.publishConfig();
    }
    this.publish();
  }

  private publish(force = false) {
    const id = this.settingsValue.sessionId;
    if (!this.active || !id) return;
    const snapshot = this.snapshot();
    const ready = this.registry.watchReady(id);
    const session = snapshot.sessions[id];
    const deadline = !session?.running && session?.lastDoneAt ? session.lastDoneAt + 4001 : 0;
    if (deadline !== this.doneDeadline) {
      this.clearDoneTimer();
      if (deadline > Date.now()) {
        this.doneDeadline = deadline;
        this.doneTimer = setTimeout(() => { this.doneTimer = undefined; this.doneDeadline = 0; this.publish(); }, deadline - Date.now());
      }
    }
    if (!ready || snapshot.connection !== 'open' || !session?.running) this.resetInterrupt();
    else if (!this.interruptRunning || this.interruptMarker !== session.turnMarker) {
      this.interruptRunning = true;
      this.interruptMarker = session.turnMarker;
      this.interruptId = Crypto.randomUUID();
    }
    const state = watchState(snapshot, id, ready, this.epoch, this.interruptId);
    const serialized = JSON.stringify(state);
    if (!force && serialized === this.previous) return;
    this.previous = serialized;
    const approval = ready ? watchApproval(snapshot, id) : undefined;
    this.published = approval ? { wireId: approval.wireId, requestId: approval.requestId, runtimeId: approval.runtimeSessionId,
      generation: approval.generation, seq: approval.seq } : undefined;
    service.publishWatch('/hermes/state', this.replyTo ? { ...state, fresh: true, replyTo: this.replyTo } : state);
  }

  private resetInterrupt() { this.interruptId = ''; this.interruptRunning = false; this.interruptMarker = undefined; }
  private clearDoneTimer() { if (this.doneTimer) clearTimeout(this.doneTimer); this.doneTimer = undefined; this.doneDeadline = 0; }

  private publishConfig() {
    if (!this.active) return;
    this.configId = String(++this.configSerial);
    this.setDelivery('pending');
    service.publishWatch('/hermes/stt-config', { contractVersion: 1, bridgeEpoch: this.epoch,
      hints: this.settingsValue.hints, dictionary: this.settingsValue.dictionary }, this.configId);
  }

  publication(event: { path: string; epoch: string; id: string; success: boolean }) {
    if (this.active && event.path === '/hermes/stt-config' && event.epoch === this.epoch && event.id === this.configId) {
      this.setDelivery(event.success ? 'accepted' : 'failed');
    }
  }

  private setDelivery(value: typeof this.deliveryValue) {
    if (this.deliveryValue !== value) { this.deliveryValue = value; this.changed(); }
  }

  async command(json: string) {
    const command = parseWatchCommand(json);
    const id = this.settingsValue.sessionId;
    const scope = this.scope;
    if (!command || !id || !scope || !this.active || !this.enabled() || this.registry.notificationOwner !== scope.owner) return;
    if (command.type === 'requestState') { this.replyTo = command.seq; this.publish(true); this.publishConfig(); return; }
    if (command.type === 'reconnect') { await this.registry.reconnect(); return; }
    const epoch = this.epoch;
    const generation = this.generation;
    const admitted = () => this.active && this.enabled() && same(scope, this.scope) && this.registry.notificationOwner === scope.owner
      && command.bridgeEpoch === epoch && this.epoch === epoch && this.generation === generation
      && this.snapshot().generation === generation && this.snapshot().connection === 'open' && this.snapshot().auth.authenticated
      && this.settingsValue.sessionId === id && this.registry.watchReady(id);
    if (!admitted()) { this.publish(true); return; }
    if (command.type === 'send') { await this.registry.send(id, command.text!, [], admitted); return; }
    if (command.type === 'interrupt') {
      if (!this.interruptId || command.interruptId !== this.interruptId || !this.snapshot().sessions[id]?.running || !admitted()) {
        this.publish(true); return;
      }
      await this.registry.interrupt(id); return;
    }
    const row = watchApproval(this.snapshot(), id);
    const shown = this.published;
    if (!row || !shown || shown.requestId !== command.requestId || shown.wireId !== row.wireId
      || shown.requestId !== row.requestId || shown.runtimeId !== row.runtimeSessionId || shown.generation !== row.generation
      || shown.seq !== row.seq || !watchApprovalChoices(row).includes(command.choice as ApprovalChoice) || !admitted()) {
      this.publish(true);
      return;
    }
    await this.registry.respondApproval(row.wireId, command.choice as ApprovalChoice);
  }
}
