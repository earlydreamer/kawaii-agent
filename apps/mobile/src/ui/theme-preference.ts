import type { ThemeName } from './theme';

export type ThemeChoice = 'system' | ThemeName;
export interface ThemePreferenceState { choice: ThemeChoice; ready: boolean; saving: boolean; error: string }
export interface ThemePreferenceStorage { load(): Promise<string | null>; save(choice: ThemeChoice): Promise<void> }

export function parseThemeChoice(value: string | null): ThemeChoice {
  return value === 'light' || value === 'dark' ? value : 'system';
}

export function resolveTheme(choice: ThemeChoice, system: 'light' | 'dark' | null | undefined): ThemeName {
  return choice === 'system' ? (system === 'dark' ? 'dark' : 'light') : choice;
}

/** 비동기 최초 조회보다 뒤에 온 기기 변경 이벤트가 우선한다. */
export function observeReducedMotion(read: () => Promise<boolean>, subscribe: (listener: (value: boolean) => void) => () => void,
  changed: (value: boolean) => void): () => void {
  let live = true;
  let revision = 0;
  const off = subscribe(value => { revision++; if (live) changed(value); });
  const initial = revision;
  void read().then(value => { if (live && revision === initial) changed(value); }).catch(() => undefined);
  return () => { live = false; off(); };
}

/** 로그인과 무관한 기기 화면 설정. 저장이 실패하면 기존 선택을 유지한다. */
export class ThemePreferenceOwner {
  private value: ThemePreferenceState = { choice: 'system', ready: false, saving: false, error: '' };
  private listeners = new Set<() => void>();
  private loading?: Promise<void>;
  constructor(private readonly storage: ThemePreferenceStorage) {}
  getSnapshot = () => this.value;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(patch: Partial<ThemePreferenceState>) {
    this.value = { ...this.value, ...patch };
    for (const listener of this.listeners) listener();
  }
  load(): Promise<void> {
    if (this.value.ready) return Promise.resolve();
    if (this.loading) return this.loading;
    this.loading = (async () => {
      try { this.set({ choice: parseThemeChoice(await this.storage.load()), ready: true, error: '' }); }
      catch { this.set({ choice: 'system', ready: true, error: '화면 설정을 불러오지 못했어요. 다시 선택해주세요.' }); }
    })();
    return this.loading;
  }
  async choose(choice: ThemeChoice): Promise<void> {
    if (!this.value.ready || this.value.saving || (choice === this.value.choice && !this.value.error)) return;
    this.set({ saving: true, error: '' });
    try { await this.storage.save(choice); this.set({ choice }); }
    catch { this.set({ error: '화면 설정을 저장하지 못했어요. 다시 시도해주세요.' }); }
    finally { this.set({ saving: false }); }
  }
}
