import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  os: 'android' as 'android' | 'ios',
  openBrowserAsync: vi.fn(async () => ({ type: 'opened' })),
  iosOpenBrowser: vi.fn(async () => undefined),
}));

vi.mock('react-native', () => ({
  Platform: {
    get OS() {
      return mocks.os;
    },
  },
}));

vi.mock('expo-web-browser', () => ({
  openBrowserAsync: mocks.openBrowserAsync,
}));

vi.mock('expo-modules-core', () => ({
  requireOptionalNativeModule: () => ({
    start: vi.fn(),
    waitForCallback: vi.fn(),
    cancel: vi.fn(),
    openBrowser: mocks.iosOpenBrowser,
  }),
}));

import { systemLoginBrowser } from './login-browser';

describe('systemLoginBrowser', () => {
  beforeEach(() => {
    mocks.openBrowserAsync.mockClear();
    mocks.iosOpenBrowser.mockClear();
  });

  it('Android에서는 같은 태스크로 Custom Tabs를 열어 복귀 시 정리되도록 한다', async () => {
    mocks.os = 'android';
    await systemLoginBrowser.open('https://hermes.example/auth/native/authorize');
    expect(mocks.openBrowserAsync).toHaveBeenCalledWith(
      'https://hermes.example/auth/native/authorize',
      { createTask: false },
    );
    expect(mocks.iosOpenBrowser).not.toHaveBeenCalled();
  });

  it('iOS에서는 네이티브 loopback openBrowser를 사용한다', async () => {
    mocks.os = 'ios';
    await systemLoginBrowser.open('https://hermes.example/auth/native/authorize');
    expect(mocks.iosOpenBrowser).toHaveBeenCalledWith('https://hermes.example/auth/native/authorize');
    expect(mocks.openBrowserAsync).not.toHaveBeenCalled();
  });
});
