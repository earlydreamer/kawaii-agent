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
  connectedWearNodes?(): Promise<number>;
  setSystemBars(dark: boolean, color: string): void;
  addListener(name: 'onStateChanged', listener: (state: ServiceStatus) => void): { remove(): void };
  addListener(name: 'onWatchCommand', listener: (event: { origin: string; json: string }) => void): { remove(): void };
  addListener(name: 'onWatchRecovery', listener: () => void): { remove(): void };
  addListener(name: 'onWatchPublication', listener: (event: { path: string; epoch: string; id: string; success: boolean }) => void): { remove(): void };
  activateWatch(scope: string, epoch: string): void;
  deactivateWatch(explicit: boolean): void;
  publishWatch(path: string, json: string, id: string): void;
  consumeWatchRecovery(scope: string): boolean;
}

const native = Platform.OS === 'android' ? requireOptionalNativeModule<NativeService>('HermesWearService') : null;
const unavailable: ServiceStatus = { running: false, headless: false, error: 'unavailable' };
export const service = {
  available: !!native,
  start: () => native ? native.start() : Promise.reject(new Error('이 기기에서는 상시 알림을 지원하지 않아요.')),
  stop: () => native?.stop() ?? Promise.resolve(),
  status: () => native?.status() ?? unavailable,
  headlessReady: () => native?.headlessReady(),
  batteryExempt: () => native?.batteryExempt() ?? false,
  openBatterySettings: () => native?.openBatterySettings() ?? Promise.resolve(),
  connectedWearNodes: () => native?.connectedWearNodes?.() ?? Promise.reject(new Error('Wear OS 연결 상태를 확인할 수 없어요.')),
  setSystemBars: (dark: boolean, color: string) => native?.setSystemBars(dark, color),
  listen: (listener: (state: ServiceStatus) => void) => native?.addListener('onStateChanged', listener),
  listenWatch: (listener: (event: { origin: string; json: string }) => void) => native?.addListener('onWatchCommand', listener),
  listenWatchRecovery: (listener: () => void) => native?.addListener('onWatchRecovery', listener),
  listenWatchPublication: (listener: (event: { path: string; epoch: string; id: string; success: boolean }) => void) => native?.addListener('onWatchPublication', listener),
  activateWatch: (scope: string, epoch: string) => native?.activateWatch(scope, epoch),
  deactivateWatch: (explicit: boolean) => native?.deactivateWatch(explicit),
  publishWatch: (path: string, value: object, id = '') => native?.publishWatch(path, JSON.stringify(value), id),
  consumeWatchRecovery: (scope: string) => native?.consumeWatchRecovery(scope) ?? false,
};
