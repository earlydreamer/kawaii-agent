import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

// 이 파일은 apps/mobile/test에 있으므로 앱 루트는 한 단계 위다.
const mobileRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const appJson = JSON.parse(readFileSync(resolve(mobileRoot, 'app.json'), 'utf8')) as {
  expo: { name: string; scheme: string; android: { package: string } };
};
const kotlinSource = readFileSync(
  resolve(
    mobileRoot,
    'modules/hermes-loopback/android/src/main/java/dev/earlydreamer/hermesloopback/HermesLoopbackModule.kt',
  ),
  'utf8',
);
const loginServiceSource = readFileSync(
  resolve(
    mobileRoot,
    'modules/hermes-loopback/android/src/main/java/dev/earlydreamer/hermesloopback/HermesLoginForegroundService.kt',
  ),
  'utf8',
);
const loopbackManifest = readFileSync(
  resolve(mobileRoot, 'modules/hermes-loopback/android/src/main/AndroidManifest.xml'),
  'utf8',
);
const wearServiceSource = readFileSync(
  resolve(
    mobileRoot,
    'modules/hermes-wear-service/android/src/main/java/dev/earlydreamer/hermeswearservice/HermesForegroundService.kt',
  ),
  'utf8',
);

describe('앱 identity', () => {
  it('Android 제품 ID와 scheme이 설계 값이다', () => {
    expect(appJson.expo.name).toBe('Kawaii Agent');
    expect(appJson.expo.android.package).toBe('dev.earlydreamer.kawaiihermes');
    expect(appJson.expo.scheme).toBe('kawaiihermes');
  });

  it('로그인 완료 페이지가 app.json scheme으로 돌아온다', () => {
    const links = [...kotlinSource.matchAll(/[a-z]+:\/\/login-complete/g)].map((m) => m[0]);
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) {
      expect(link).toBe(`${appJson.expo.scheme}://login-complete`);
    }
  });

  it('Android 로그인 포그라운드 서비스 계약과 소켓 backlog를 지킨다', () => {
    expect(loopbackManifest).toContain('android.permission.FOREGROUND_SERVICE');
    expect(loopbackManifest).toContain('android.permission.FOREGROUND_SERVICE_SPECIAL_USE');
    expect(loopbackManifest).toContain('dev.earlydreamer.hermesloopback.HermesLoginForegroundService');
    expect(loopbackManifest).toContain('android:exported="false"');
    expect(loopbackManifest).toContain('android:foregroundServiceType="specialUse"');
    expect(loopbackManifest).toContain('android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE');

    const loginNotifId = loginServiceSource.match(/NOTIFICATION_ID\s*=\s*(\d+)/)?.[1];
    const wearNotifId = wearServiceSource.match(/NOTIFICATION_ID\s*=\s*(\d+)/)?.[1];
    expect(loginNotifId).toBeDefined();
    expect(wearNotifId).toBeDefined();
    expect(loginNotifId).not.toBe(wearNotifId);

    const backlog = Number(kotlinSource.match(/BACKLOG\s*=\s*(\d+)/)?.[1]);
    expect(backlog).toBeGreaterThanOrEqual(8);
  });
});
