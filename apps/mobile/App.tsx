import { StatusBar } from 'expo-status-bar';
import { HermesProvider } from './src/ui/hermes-provider';
import { AppNavigator } from './src/ui/navigation';

export default function App() {
  return <HermesProvider>
    <StatusBar style="auto" />
    <AppNavigator />
  </HermesProvider>;
}
