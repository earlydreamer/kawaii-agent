import { createNavigationContainerRef, DarkTheme, DefaultTheme, NavigationContainer, StackActions, type NavigatorScreenParams, type Theme } from '@react-navigation/native';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { useFonts } from 'expo-font';
import * as Notifications from 'expo-notifications';
import { useEffect, useState } from 'react';
import { Platform, StyleSheet, View, useWindowDimensions } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { fontAssets } from './fonts';
import type { AlertTarget } from '../core/app-runtime';
import { appRuntime } from '../core/app-runtime';
import { scopeKey } from '../core/notifications/secure-config';
import { useHermes } from './hermes-provider';
import { alertTarget } from './notification-routing';
import { ActivityScreen } from './screens/ActivityScreen';
import { ConversationScreen } from './screens/ConversationScreen';
import { HomeScreen } from './screens/HomeScreen';
import { InboxScreen } from './screens/InboxScreen';
import { SettingsScreen } from './screens/SettingsScreen';
import { typography, type Palette } from './theme';
import { useAppTheme } from './theme-context';

export type RootStackParamList = { Tabs: NavigatorScreenParams<TabParamList> | undefined; Settings: undefined; Conversation: { storedId: string } };
export type TabParamList = { Charlotte: undefined; Inbox: { initialFilter?: 'cron'; noticeId?: string } | undefined; Activity: { wireId?: string; storedId?: string } | undefined };

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tab = createBottomTabNavigator<TabParamList>();
const navigationRef = createNavigationContainerRef<RootStackParamList>();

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
  const insets = useSafeAreaInsets();
  const { fontScale } = useWindowDimensions();
  return <Tab.Navigator
    screenOptions={{
      headerShown: false,
      tabBarActiveTintColor: palette.accentText,
      tabBarInactiveTintColor: palette.ink3,
      tabBarStyle: { height: Math.max(56, 20 * fontScale + 20) + insets.bottom, backgroundColor: dark ? palette.surface1 : palette.surface3, borderTopColor: palette.surface2 },
      tabBarHideOnKeyboard: true,
      tabBarIcon: () => null,
      tabBarIconStyle: { display: 'none' },
      tabBarItemStyle: { minHeight: 44, justifyContent: 'center', overflow: 'hidden' },
      tabBarLabelStyle: { ...typography.secondary, marginTop: 'auto', marginBottom: 'auto' },
    }}>
    <Tab.Screen name="Charlotte" component={HomeScreen} options={{ tabBarLabel: '샬럿' }} />
    <Tab.Screen name="Inbox" component={InboxScreen} options={{ tabBarLabel: '대화함' }} />
    <Tab.Screen name="Activity" component={ActivityScreen} options={{
      tabBarLabel: stage.waitingCount > 0 ? `활동 · ${stage.waitingCount}` : '활동',
      tabBarAccessibilityLabel: stage.waitingCount > 0 ? `활동, 대기 중인 요청 ${stage.waitingCount}건` : '활동',
    }} />
  </Tab.Navigator>;
}

// 폰트가 로드되기 전에는 canvas 색의 빈 화면을 보인다. 스플래시는 유지하지 않는다.
export function AppNavigator() {
  const { snap, scope, profile, open } = useHermes();
  const [navReady, setNavReady] = useState(false);
  const [pending, setPending] = useState<{ target: AlertTarget; id: string }>();
  const { theme, palette, reduceMotion } = useAppTheme();
  const dark = theme === 'dark';
  const [fontsLoaded, fontError] = useFonts(fontAssets);
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    const receive = (response: Notifications.NotificationResponse | null) => {
      if (!response || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
      const target = alertTarget(response.notification.request.content.data);
      if (target) setPending({ target, id: response.notification.request.identifier });
    };
    const subscription = Notifications.addNotificationResponseReceivedListener(receive);
    void Notifications.getLastNotificationResponseAsync().then(receive).catch(() => undefined);
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    const owner = appRuntime.registry.notificationOwner;
    if (!pending || !navReady || !scope || !profile || !snap.auth.authenticated || !owner) return undefined;
    let live = true;
    void scopeKey({ baseUrl: scope.baseUrl, profile, owner }).then(key => {
      if (!live || !navigationRef.isReady()) return;
      setPending(undefined);
      Notifications.clearLastNotificationResponse();
      if (key !== pending.target.scope) return;
      if (pending.target.kind === 'ntfy') {
        navigationRef.dispatch(StackActions.popTo('Tabs', { screen: 'Inbox', params: { initialFilter: 'cron', noticeId: pending.id } }));
      } else if (pending.target.kind === 'request') {
        const target = pending.target;
        navigationRef.dispatch(StackActions.popTo('Tabs', { screen: 'Activity', params: { wireId: target.wireId, storedId: target.storedId } }));
      } else if (pending.target.storedId) {
        void open(pending.target.storedId).catch(() => undefined);
        navigationRef.navigate('Conversation', { storedId: pending.target.storedId });
      }
    }).catch(() => undefined);
    return () => { live = false; };
  }, [pending, navReady, scope, profile, snap.auth.authenticated, snap.connection, snap.generation, snap.requests, open]);
  // 폰트 로드가 실패하면 빈 화면에 머물지 않고 시스템 폰트로 계속 그린다.
  if (!fontsLoaded && !fontError) return <View style={[styles.placeholder, { backgroundColor: palette.canvas }]} />;
  return <SafeAreaProvider>
    <NavigationContainer ref={navigationRef} onReady={() => setNavReady(true)} theme={navigationTheme(palette, dark)}>
      <Stack.Navigator screenOptions={{
        animation: reduceMotion ? 'none' : 'default',
        headerStyle: { backgroundColor: palette.surface3 },
        headerTintColor: palette.ink1,
        headerTitleStyle: { fontFamily: typography.title.fontFamily, fontSize: 17 },
        contentStyle: { backgroundColor: palette.canvas },
      }}>
        <Stack.Screen name="Tabs" options={{ headerShown: false }}>
          {() => <TabNavigator palette={palette} dark={dark} />}
        </Stack.Screen>
        <Stack.Screen name="Settings" component={SettingsScreen} options={{ title: '설정' }} />
        <Stack.Screen name="Conversation" component={ConversationScreen} getId={({ params }) => params.storedId} options={{ title: '대화' }} />
      </Stack.Navigator>
    </NavigationContainer>
  </SafeAreaProvider>;
}

const styles = StyleSheet.create({
  placeholder: { flex: 1, alignItems: 'center', justifyContent: 'center' },
});
