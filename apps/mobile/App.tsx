import { StatusBar } from 'expo-status-bar';
import { useEffect } from 'react';
import { View } from 'react-native';
import { service } from './src/core/notifications/native-service';
import { HermesProvider } from './src/ui/hermes-provider';
import { AppNavigator } from './src/ui/navigation';
import { ThemeProvider, useAppTheme } from './src/ui/theme-context';

function ThemedApp() {
  const { theme, palette } = useAppTheme();
  useEffect(() => { service.setSystemBars(theme === 'dark', palette.canvas); }, [theme, palette.canvas]);
  return <View style={{ flex: 1, backgroundColor: palette.canvas }}>
    <StatusBar style={theme === 'dark' ? 'light' : 'dark'} />
    <HermesProvider><AppNavigator /></HermesProvider>
  </View>;
}

export default function App() {
  return <ThemeProvider><ThemedApp /></ThemeProvider>;
}
