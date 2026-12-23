import * as SecureStore from 'expo-secure-store';
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AccessibilityInfo, View, useColorScheme } from 'react-native';
import { palettes, type Palette, type ThemeName } from './theme';
import { observeReducedMotion, resolveTheme, ThemePreferenceOwner, type ThemeChoice, type ThemePreferenceState } from './theme-preference';

const themeKey = 'kawaii-hermes-theme';
const owner = new ThemePreferenceOwner({
  load: () => SecureStore.getItemAsync(themeKey),
  save: choice => SecureStore.setItemAsync(themeKey, choice, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY }),
});

interface ThemeContextValue extends ThemePreferenceState {
  theme: ThemeName;
  palette: Palette;
  reduceMotion: boolean;
  choose(choice: ThemeChoice): Promise<void>;
}
const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: ReactNode }) {
  const state = useSyncExternalStore(owner.subscribe, owner.getSnapshot);
  const system = useColorScheme();
  const [reduceMotion, setReduceMotion] = useState(true);
  const theme = resolveTheme(state.choice, system);
  useEffect(() => { void owner.load(); }, []);
  useEffect(() => observeReducedMotion(() => AccessibilityInfo.isReduceMotionEnabled(), listener => {
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', listener);
    return () => subscription.remove();
  }, setReduceMotion), []);
  const value = useMemo<ThemeContextValue>(() => ({ ...state, theme, palette: palettes[theme], reduceMotion,
    choose: choice => owner.choose(choice) }), [state, theme, reduceMotion]);
  if (!state.ready) return <View style={{ flex: 1, backgroundColor: palettes[theme].canvas }} />;
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function useAppTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error('ThemeProvider가 필요해요.');
  return context;
}
