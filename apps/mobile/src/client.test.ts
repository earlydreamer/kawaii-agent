import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ClientProbe, type ProbeView } from './client';

const storage = vi.hoisted(() => new Map<string, string>());
vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
vi.mock('expo-secure-store', () => ({
  getItemAsync: async (key: string) => storage.get(key) ?? null,
  setItemAsync: async (key: string, value: string) => { storage.set(key, value); },
  deleteItemAsync: async (key: string) => { storage.delete(key); },
}));
vi.mock('./auth', () => ({ ProbeAuth: class {
  constructor(public baseUrl: string) {}
  async load() { return true; }
  async login() {}
  async logout() {}
  async request(path: string) { return path.endsWith('ws-ticket') ? { ticket: 'fixture-ticket' } : {}; }
} }));

const calls: { method: string; params: Record<string, unknown> }[] = [];
class Socket extends EventTarget {
  static OPEN = 1;
  readyState = 0;
  constructor(_url: string, _protocols: string[]) {
    super();
    queueMicrotask(() => { this.readyState = 1; this.dispatchEvent(new Event('open')); });
  }
  send(raw: string) {
    const call = JSON.parse(raw);
    calls.push(call);
    const result = call.method === 'session.create'
      ? { session_id: 'live-1', stored_session_id: 'stored-1', messages: [], info: {}, message_count: 0 }
      : call.method === 'session.resume'
        ? { session_id: 'live-2', stored_session_id: 'stored-1', messages: [], info: {}, running: false }
        : call.method === 'session.history' ? { count: 0, messages: [] } : { status: 'streaming' };
    queueMicrotask(() => this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ jsonrpc: '2.0', id: call.id, result }) })));
  }
  close() { this.readyState = 3; this.dispatchEvent(new Event('close')); }
}

beforeEach(() => { calls.length = 0; storage.clear(); vi.stubGlobal('WebSocket', Socket); });

describe('mobile connection owner with the unchanged official client', () => {
  it('restores by stored id, switches to the returned runtime id, and never re-submits a prompt', async () => {
    let view: ProbeView | undefined;
    const probe = new ClientProbe(next => { view = next; });
    await probe.signIn('https://example.test', '', true);
    await probe.createSession();
    await probe.send('synthetic request');
    probe.suspend();
    await probe.resume();
    expect(calls.filter(call => call.method === 'prompt.submit')).toHaveLength(1);
    expect(calls.find(call => call.method === 'session.resume')?.params.session_id).toBe('stored-1');
    expect(calls.filter(call => call.method === 'session.history').at(-1)?.params.session_id).toBe('live-2');
    expect(view?.stats.resumes).toBe(1);
    expect(view?.phase).toBe('준비');
    await probe.logout();
  });
  it('does not attach a selected session from another endpoint', async () => {
    storage.set('kawaii-hermes-probe-session', JSON.stringify({ baseUrl: 'https://other.test', profile: '', storedId: 'private-other' }));
    const probe = new ClientProbe(() => undefined);
    await probe.signIn('https://example.test', '', true);
    expect(calls.some(call => call.method === 'session.resume')).toBe(false);
    await probe.logout();
  });
  it('does not attach a selected session from another profile', async () => {
    storage.set('kawaii-hermes-probe-session', JSON.stringify({ baseUrl: 'https://example.test', profile: 'other', storedId: 'private-other' }));
    const probe = new ClientProbe(() => undefined);
    await probe.signIn('https://example.test', 'selected', true);
    expect(calls.some(call => call.method === 'session.resume')).toBe(false);
    await probe.logout();
  });
});
