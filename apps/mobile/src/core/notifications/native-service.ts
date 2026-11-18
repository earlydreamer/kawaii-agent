import { requireOptionalNativeModule } from 'expo-modules-core';
import { Platform } from 'react-native';
import type { ServiceStatus } from './always-on';

interface NativeService {
  start(): Promise<void>;
  stop(): Promise<void>;
  status(): ServiceStatus;
  headlessReady(): void;
  batteryExempt(): boolean;
  openBatterySettings(): Promise<void>;
  addListener(name: 'onStateChanged', listener: (state: ServiceStatus) => void): { remove(): void };
}

const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeService>('HermesWearService') : null;
const unavailable: ServiceStatus = { running: false, headless: false, error: 'unavailable' };
export const service = {
  available: !!native,
  start: () => native ? native.start() : Promise.reject(new Error('이 기기에서는 상시 알림을 지원하지 않아.')),
  stop: () => native?.stop() ?? Promise.resolve(),
  status: () => native?.status() ?? unavailable,
  headlessReady: () => native?.headlessReady(),
  batteryExempt: () => native?.batteryExempt() ?? false,
  openBatterySettings: () => native?.openBatterySettings() ?? Promise.resolve(),
  listen: (listener: (state: ServiceStatus) => void) => native?.addListener('onStateChanged', listener),
};
