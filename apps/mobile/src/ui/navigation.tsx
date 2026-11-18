import { DarkTheme, DefaultTheme, NavigationContainer, type NavigatorScreenParams, type Theme } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useFonts } from 'expo-font';
import { StyleSheet, View, useColorScheme } from 'react-native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { fontAssets } from './fonts';
import { useHermes } from './hermes-provider';
import { ActivityScreen } from './screens/ActivityScreen';
import { ConversationScreen } from './screens/ConversationScreen';
import { HomeScreen } from './screens/HomeScreen';
import { InboxScreen } from './screens/InboxScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { palettes, themeFor, typography, type Palette } from './theme';

export type RootStackParamList = { Tabs: NavigatorScreenParams<TabParamList> | undefined; Settings: undefined; Conversation: { storedId: string } };
export type TabParamList = { Charlotte: undefined; Inbox: undefined; Activity: undefined };

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tab = createBottomTabNavigator<TabParamList>();

function navigationTheme(palette: Palette, dark: boolean): Theme {
  const base = dark ? DarkTheme : DefaultTheme;
  return {
    ...base,
    colors: {
      ...base.colors,
      primary: palette.accentText,
      background: palette.canvas,
      card: palette.surface3,
      text: palette.ink1,
      border: palette.surface2,
      notification: palette.error,
    },
  };
}

// 탭 바 배경은 데스크톱 기준으로 라이트는 surface3, 다크는 surface1을 쓴다.
function TabNavigator({ palette, dark }: { palette: Palette; dark: boolean }) {
  const { stage } = useHermes();
  return <Tab.Navigator
    screenOptions={{
      headerShown: false,
      tabBarActiveTintColor: palette.accentText,
      tabBarInactiveTintColor: palette.ink3,
      tabBarStyle: { backgroundColor: dark ? palette.surface1 : palette.surface3, borderTopColor: palette.surface2 },
      tabBarLabelStyle: typography.caption,
    }}>
    <Tab.Screen name="Charlotte" component={HomeScreen} options={{ tabBarLabel: '샬럿', tabBarIcon: () => null }} />
    <Tab.Screen name="Inbox" component={InboxScreen} options={{ tabBarLabel: '대화함', tabBarIcon: () => null }} />
    <Tab.Screen name="Activity" component={ActivityScreen} options={{ tabBarLabel: '활동', tabBarIcon: () => null, tabBarBadge: stage.waitingCount > 0 ? stage.waitingCount : undefined }} />
  </Tab.Navigator>;
}

// 폰트가 로드되기 전에는 canvas 색의 빈 화면을 보인다. 스플래시는 유지하지 않는다.
export function AppNavigator() {
  const theme = themeFor(useColorScheme());
  const palette = palettes[theme];
  const dark = theme === 'dark';
  const [fontsLoaded, fontError] = useFonts(fontAssets);
  // 폰트 로드가 실패하면 빈 화면에 머물지 않고 시스템 폰트로 계속 그린다.
  if (!fontsLoaded && !fontError) return <View style={[styles.placeholder, { backgroundColor: palette.canvas }]} />;
  return <SafeAreaProvider>
    <NavigationContainer theme={navigationTheme(palette, dark)}>
      <Stack.Navigator screenOptions={{
        headerStyle: { backgroundColor: palette.surface3 },
        headerTintColor: palette.ink1,
        headerTitleStyle: { fontFamily: typography.title.fontFamily, fontSize: 17 },
        contentStyle: { backgroundColor: palette.canvas },
      }}>
        <Stack.Screen name="Tabs" options={{ headerShown: false }}>
          {() => <TabNavigator palette={palette} dark={dark} />}
        </Stack.Screen>
        <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: '설정' }} />
        <Stack.Screen name="Conversation" component={ConversationScreen} options={{ title: '대화' }} />
      </Stack.Navigator>
    </NavigationContainer>
  </SafeAreaProvider>;
}

const styles = StyleSheet.create({
  placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
