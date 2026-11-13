import { HermesProvider } from './src/ui/hermes-provider';
import { AppNavigator } from './src/ui/navigation';

export default function App() {
  return <HermesProvider>
    <AppNavigator />
  </HermesProvider>;
}
