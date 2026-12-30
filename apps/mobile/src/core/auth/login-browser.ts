import { requireOptionalNativeModule } from 'expo-modules-core';
import * as WebBrowser from 'expo-web-browser';
import { Platform } from 'react-native';

export interface Loopback {
  start(state: string): Promise<string>;
  waitForCallback(): Promise<{ code: string; state: string }>;
  cancel(): Promise<void>;
  openBrowser?(url: string): Promise<void>;
}

export interface LoginBrowser {
  readonly loopback: Loopback | null;
  open(url: string): Promise<void>;
}

const loopback = requireOptionalNativeModule<Loopback>('HermesLoopback');

/** iOS keeps the loopback module's in-app Safari sheet; Android opens Custom Tabs instead of leaving the app. */
export const systemLoginBrowser: LoginBrowser = {
  loopback,
  async open(url) {
    if (Platform.OS === 'ios') {
      if (!loopback?.openBrowser) throw new Error('이 빌드에는 iOS 로그인 브라우저가 없어요.');
      await loopback.openBrowser(url);
      return;
    }
    // Keep the Custom Tab in the app task so the scheme redirect closes it cleanly on return.
    await WebBrowser.openBrowserAsync(url, { createTask: false });
  },
};
