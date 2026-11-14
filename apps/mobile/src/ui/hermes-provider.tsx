import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AppState } from 'react-native';
import { Conversation, initialView, type ConversationView } from '../core/conversation/conversation';
import { toUserMessage } from './error-message';

export interface HermesApi {
  view: ConversationView;
  // 작업 중이면 true다. 버튼을 잠그는 데 쓴다. 로그인 취소는 예외로 항상 켜 둔다.
  busy: boolean;
  // 마지막 작업의 오류 문구다. 다음 작업을 시작하면 지운다.
  error: string;
  signIn(server: string, profile: string, saved: boolean): Promise<void>;
  cancelLogin(): void;
  logout(): Promise<void>;
  reconnect(): Promise<void>;
  debugAuth(action: 'refresh' | 'corrupt'): Promise<void>;
  // 설정 화면의 입력값이다. 화면을 떠났다 돌아와도 유지하려고 Provider가 소유한다.
  serverInput: string;
  profileInput: string;
  setServerInput(value: string): void;
  setProfileInput(value: string): void;
}

const HermesContext = createContext<HermesApi | null>(null);

// Conversation 하나를 앱 수명 동안 소유하고, 앱 상태 변화에 맞춰 연결을 깨우거나 멈춘다.
export function HermesProvider({ children }: { children: ReactNode }) {
  const [view, setView] = useState<ConversationView>(initialView);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [serverInput, setServerInput] = useState(process.env.EXPO_PUBLIC_GATEWAY_URL || '');
  const [profileInput, setProfileInput] = useState('');
  const conversation = useRef<Conversation | null>(null);
  if (!conversation.current) conversation.current = new Conversation(setView);
  const current = conversation.current;

  useEffect(() => {
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') void current.foreground().catch(() => setError('앱 복귀 후 다시 연결하지 못했어. 다시 연결해줘.'));
      else if (state === 'background') current.suspend();
    });
    return () => { subscription.remove(); current.suspend(false); };
  }, [current]);

  // 재연결이 성공하면 이전 실패의 오류 문구를 지운다. 오류는 여기서 새로 만들지 않는다.
  useEffect(() => {
    if (view.connection === 'open') setError('');
  }, [view.connection]);

  const run = useCallback(async (operation: () => Promise<void>) => {
    setBusy(true);
    setError('');
    try { await operation(); }
    catch (failure) { setError(toUserMessage(failure)); }
    finally { setBusy(false); }
  }, []);

  const api = useMemo<HermesApi>(() => ({
    view,
    busy,
    error,
    signIn: (server, profile, saved) => run(() => current.signIn(server, profile, saved)),
    cancelLogin: () => current.cancelLogin(),
    logout: () => run(() => current.logout()),
    reconnect: () => run(() => current.resume()),
    debugAuth: action => run(() => current.debugAuth(action)),
    serverInput,
    profileInput,
    setServerInput,
    setProfileInput,
  }), [view, busy, error, run, current, serverInput, profileInput]);

  return <HermesContext.Provider value={api}>{children}</HermesContext.Provider>;
}

export function useHermes(): HermesApi {
  const value = useContext(HermesContext);
  if (!value) throw new Error('useHermes는 HermesProvider 안에서만 쓸 수 있어.');
  return value;
}
