export interface NtfyConfig { server: string; topic: string; token: string }
export type NtfyState = 'idle' | 'connecting' | 'connected' | 'reconnecting';
export interface NtfyMessage { id: string }

/** 토픽은 ntfy의 경로 단위다. 서버 주소에 토픽·인증값·쿼리를 섞지 않는다. */
export function normalizeNtfy(input: NtfyConfig): NtfyConfig {
  let server: URL;
  try { server = new URL(input.server.trim()); } catch { throw new Error('ntfy 서버 주소를 확인해주세요.'); }
  if (!['https:', 'http:'].includes(server.protocol) || !server.hostname || server.username || server.password || server.search || server.hash) {
    throw new Error('ntfy 서버 주소를 확인해주세요.');
  }
  const topic = input.topic.trim();
  if (!/^[-_A-Za-z0-9]{1,64}$/.test(topic)) throw new Error('토픽은 영문·숫자·밑줄·하이픈으로 64자까지 입력해주세요.');
  const token = input.token.trim();
  if (/[\r\n]/.test(token)) throw new Error('ntfy 토큰을 확인해주세요.');
  if (server.protocol === 'http:' && token) throw new Error('토큰을 사용하려면 HTTPS ntfy 서버가 필요해요.');
  return { server: server.toString().replace(/\/+$/, ''), topic, token };
}

/** 폰에 저장한 토큰은 그 토큰을 입력했던 서버에만 재사용한다. */
export function selectNtfyConfig(input: NtfyConfig, saved: NtfyConfig | null, clearToken: boolean): NtfyConfig {
  const next = normalizeNtfy(input);
  if (clearToken) return { ...next, token: '' };
  if (next.token) return next;
  if (saved?.token && normalizeNtfy(saved).server !== next.server) {
    throw new Error('ntfy 서버를 바꾸려면 새 토큰을 입력하거나 저장된 토큰 지우기를 선택해주세요.');
  }
  return normalizeNtfy({ ...next, token: saved?.token ?? '' });
}

function utf8Base64(text: string): string {
  const bytes: number[] = [];
  for (const char of text) {
    const cp = char.codePointAt(0)!;
    if (cp <= 0x7f) bytes.push(cp);
    else if (cp <= 0x7ff) bytes.push(0xc0 | cp >> 6, 0x80 | cp & 63);
    else if (cp <= 0xffff) bytes.push(0xe0 | cp >> 12, 0x80 | (cp >> 6) & 63, 0x80 | cp & 63);
    else bytes.push(0xf0 | cp >> 18, 0x80 | (cp >> 12) & 63, 0x80 | (cp >> 6) & 63, 0x80 | cp & 63);
  }
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let result = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    result += alphabet[n >> 18] + alphabet[(n >> 12) & 63] + (i + 1 < bytes.length ? alphabet[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? alphabet[n & 63] : '=');
  }
  return result;
}

/** 공식 ntfy adapter와 같은 Bearer 또는 user:pass Basic 인증. */
export function ntfyAuthorization(token: string): string | undefined {
  const clean = token.trim();
  if (!clean) return undefined;
  return clean.includes(':') ? `Basic ${utf8Base64(clean)}` : `Bearer ${clean}`;
}

/** 서버가 보낸 본문·링크·actions는 보관하거나 알림 payload로 넘기지 않는다. */
export function parseNtfyFrame(raw: unknown, topic: string): NtfyMessage | undefined {
  if (typeof raw !== 'string' || raw.length > 64 * 1024) return undefined;
  try {
    const data = JSON.parse(raw) as Record<string, unknown>;
    if (!data || typeof data !== 'object' || data.event !== 'message' || data.topic !== topic
      || typeof data.id !== 'string' || !data.id || typeof data.message !== 'string'
      || !Array.isArray(data.tags) || !data.tags.includes('hermes-agent')) return undefined;
    return { id: data.id };
  } catch { return undefined; }
}

export interface NtfySocket {
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
  close(): void;
}
export interface NtfyDeps {
  socket(url: string, authorization?: string): NtfySocket;
  state(value: NtfyState): void;
  message(): void;
  timer(callback: () => void, delay: number): ReturnType<typeof setTimeout>;
  clear(timer: ReturnType<typeof setTimeout>): void;
}

/** 연결 소유자 하나. 중복 id를 기억하고 연결 교체 뒤 늦은 이벤트는 버린다. */
export class NtfySubscriber {
  private generation = 0;
  private socket?: NtfySocket;
  private retry?: ReturnType<typeof setTimeout>;
  private seen = new Set<string>();
  private attempt = 0;
  constructor(private readonly deps: NtfyDeps) {}

  start(input: NtfyConfig) {
    const config = normalizeNtfy(input);
    this.stop();
    const generation = this.generation;
    this.seen.clear();
    this.attempt = 0;
    const dial = () => {
      if (generation !== this.generation) return;
      this.deps.state(this.attempt ? 'reconnecting' : 'connecting');
      let socket: NtfySocket;
      try {
        const url = config.server.replace(/^http:/, 'ws:').replace(/^https:/, 'wss:') + `/${encodeURIComponent(config.topic)}/ws`;
        socket = this.deps.socket(url, ntfyAuthorization(config.token));
      } catch { schedule(); return; }
      this.socket = socket;
      let closed = false;
      let openedAt: number | undefined;
      socket.onopen = () => { if (generation === this.generation && this.socket === socket) { openedAt = Date.now(); this.deps.state('connected'); } };
      socket.onmessage = event => {
        if (generation !== this.generation || this.socket !== socket) return;
        const message = parseNtfyFrame(event.data, config.topic);
        if (!message || this.seen.has(message.id)) return;
        this.seen.add(message.id);
        if (this.seen.size > 1000) this.seen.delete(this.seen.values().next().value!);
        this.deps.message();
      };
      const ended = () => {
        if (closed || generation !== this.generation || this.socket !== socket) return;
        closed = true;
        // 잠깐 연결됐다 끊기는 반복에는 backoff를 유지한다.
        if (openedAt !== undefined && Date.now() - openedAt >= 60_000) this.attempt = 0;
        this.socket = undefined;
        try { socket.close(); } catch { /* 소켓은 이미 닫혔을 수 있다. */ }
        schedule();
      };
      socket.onerror = ended;
      socket.onclose = ended;
    };
    const schedule = () => {
      if (generation !== this.generation || this.retry) return;
      const delays = [2000, 5000, 10000, 30000, 60000];
      const delay = delays[Math.min(this.attempt++, delays.length - 1)];
      this.deps.state('reconnecting');
      this.retry = this.deps.timer(() => { this.retry = undefined; dial(); }, delay);
    };
    dial();
  }

  stop() {
    this.generation++;
    if (this.retry) this.deps.clear(this.retry);
    this.retry = undefined;
    const socket = this.socket;
    this.socket = undefined;
    if (socket) try { socket.close(); } catch { /* 이미 닫힌 경우다. */ }
    this.seen.clear();
    this.deps.state('idle');
  }
}
