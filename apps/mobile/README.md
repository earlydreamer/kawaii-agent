# Kawaii Hermes 모바일 (A1 대화함·대화, A2 활동·허용 요청, A3 첨부, A4 알림, A5 워치)

Hermes 에이전트에 연결하는 캐릭터형 모바일 앱이다. 하단 탭은 샬럿·대화함·활동이고, 설정 화면에서 서버 주소를 넣고 공식 로그인을 한다.

- 대화함: PC·Telegram·자동 실행 세션을 출처별 묶음으로 보여 준다. 출처 칩으로 거르고, 길게 눌러 고정한다.
- 대화 화면: 여러 세션을 동시에 이어 가며 스트리밍과 중단을 지원한다. 서버가 쓰기 불가로 판정한 예약 실행은 읽기만 한다. 서버가 허용·질문을 요청하면 입력칸 위 도킹 카드에서 바로 답한다.
- 활동: 대기 중인 요청, 자동 실행 잡, 최근 활동(앱이 연결된 동안 받은 기록)을 보여 준다. 요청 카드는 대화 화면과 같은 카드다.
- 허용 요청: 승인과 질문(clarify) 요청을 카드로 보여 준다. 답을 보내면 "보냄"만 기록하고, 접수 여부는 서버가 다음 상태로 알려 줄 때 확인한다. sudo·비밀값 요청은 카드로 나타나지 않는다.
- 홈: 무대가 여러 세션의 실행·완료·실패, 허용 대기와 연결 상태를 보여 주고, 최근 대화 카드와 새 대화 입력칸이 있다. 대화함 행과 탭 배지에도 허용 대기가 표시된다.
- 앱은 마지막 서버·프로필과 추적 중인 세션을 기억하고, 시작할 때 저장된 로그인으로 다시 연결한다.

Android 대화에서 `+`를 눌러 갤러리 사진, 카메라 사진, 일반 파일을 첨부할 수 있습니다. PNG·JPEG·WebP·GIF는 한 장에 10MB, 일반 파일은 한 개에 20MB까지 보낼 수 있습니다. 한 번에 최대 10개를 첨부할 수 있습니다. 이력의 이미지는 썸네일로 표시합니다. 어시스턴트가 링크한 파일은 텍스트 미리보기를 열거나 시스템 선택기로 고른 폴더에 원본을 저장할 수 있습니다.

사진과 파일은 Android 시스템 선택기로 고릅니다. 첨부 기능에서 요청하는 Android 권한은 촬영할 때의 카메라 권한입니다. 파일을 저장할 때는 시스템 폴더 선택기로 폴더를 고르며, 앱은 그 폴더 트리에 대한 영구 읽기·쓰기 접근을 받고 해제하지 않습니다. Android는 앱별 영구 접근 개수에 상한을 두므로(문서화된 플랫폼 한도로 API 29는 128개, API 30 이상은 512개이며 이 앱에서 측정하지 않았습니다) 저장 위치는 고정된 폴더 하나를 고르는 것을 권장합니다.

Android 실기 검증은 이 앱의 공식 client 재사용 경계를 확인하는 데서 시작했다. 한 OS의 결과를 다른 OS의 성공으로 해석하지 않는다. 실기 인수 체크리스트와 결과 칸은 [Android A0 검증 기록](../../docs/validation/2026-11-13-android-a0-foundation.md), [Android A1 검증 기록](../../docs/validation/2026-11-15-android-a1-conversations.md), [Android A2 검증 기록](../../docs/validation/2026-11-15-android-a2-activity.md), [Android A3 검증 기록](../../docs/validation/2026-11-16-android-a3-attachments.md)에 있다. 결과가 채워지기 전까지 해당 단계를 완료로 보지 않는다.

## 확인할 경계

1. 공식 `v0.22.7 / b200f5bc60e31588ba2cb60e288029c4a54ba5fa`의 `JsonRpcGatewayClient`와 `JsonRpcRequestChannel`을 수정 없이 RN에서 실행한다.
2. 공식 HTTPS native PKCE 로그인 → 기기 loopback redirect → bearer → WS ticket과 인증된 RPC를 확인한다.
3. 앱이 background에 들어가면 연결을 닫고 foreground 복귀 시 같은 client의 replay 상태와 공식 `session.resume`·`session.history`로 대화를 복원한다. 전송 결과가 불확실한 prompt는 자동 재전송하지 않는다.

공식 source와 테스트의 원본 바이트·라이선스·해시는 `../../vendor/hermes-shared/`에 있다. 수정이 필요하면 vendor를 패치하지 않고 제약과 adapter 범위를 기록한다. Metro의 `.js`→TS 해석만 앱 설정에서 처리한다.

## Android 알림

Hermes의 메시징 Gateway가 사용하는 ntfy 서버 주소와 인증은 Hermes 설정에서 관리합니다. 앱의 설정에서 `Hermes에 ntfy 저장`으로 공식 채널을 켜거나 수신 토픽을 지정하고, `서버 상태 확인`으로 Gateway의 상태를 읽을 수 있습니다. 일반 Gateway는 설정을 저장한 뒤 재시작해야 적용됩니다.

폰의 알림 설정에는 사용할 ntfy 주소와 **Hermes가 발행하는 토픽**, 필요한 경우 폰의 ntfy 토큰을 입력합니다. Hermes에서 대화를 받을 입력 토픽과 폰이 구독할 발행 토픽은 각각 선택할 수 있습니다. 자동 실행 목록의 배달 대상이 별도 토픽 또는 다른 채널로 설정됐다면 해당 작업의 결과는 그 대상으로 갑니다.

`상시 알림 켜기`로 Android 서비스를 시작합니다. 알림 권한을 거부하면 일반 모드가 유지됩니다. 상주 알림에서 `중지`를 누르면 상시 연결을 끝냅니다. 앱을 열어 둔 동안에는 같은 내용을 시스템 알림으로 띄우지 않습니다. ntfy 알림을 누르면 자동 실행 목록이 열리고, Hermes의 허용·질문 알림을 누르면 활동에서 현재 요청을 확인합니다. 실기 항목과 검증 결과는 [Android A4 검증 기록](../../docs/validation/2026-11-16-android-a4-notifications.md)에 있습니다.

## Galaxy Watch

페어링된 Android 폰과 Wear OS 워치에 같은 패키지 이름과 서명으로 빌드한 Kawaii Hermes APK를 설치합니다. 폰에서 Hermes에 로그인하고 설정의 `워치 연결 켜기`를 누릅니다. 워치와 알림은 각각 켤 수 있고, 상주 알림의 `중지`로 두 기능을 함께 끕니다.

워치는 전용 대화 한 개를 사용합니다. 폰의 대화함에서 `워치`가 표시된 대화를 열 수 있습니다. 폰 설정에서 음성 인식 힌트와 사전을 편집합니다. 워치에서 사용하는 음성 서비스 키는 워치에 입력합니다.

폰 서비스가 사라지면 워치에 연결 안내가 표시됩니다. 폰에서 복구 알림을 누르면 현재 로그인으로 연결을 다시 시작할 수 있습니다. 빌드와 검증 범위는 [Android A5 검증 기록](../../docs/validation/2026-11-16-android-a5-watch.md)에 있습니다.

## 로컬 준비

이 폴더에서 Windows-native Node/npm, Android SDK, 해당 Gradle이 지원하는 JDK로 실행한다. Java와 SDK 경로는 이 작업의 프로세스 환경에만 지정한다.

```powershell
npm ci
npm run verify:vendor
npm run typecheck
npm test
npx expo prebuild --platform android --no-install
```

서버 주소는 앱에서 입력하거나 Git에서 무시하는 `.env.local`의 `EXPO_PUBLIC_GATEWAY_URL`로 지정한다. 이 변수는 앱 번들에 포함되므로 비밀값·자격 정보를 넣지 않는다. 이 값은 검증 빌드의 UI 테스트 편의용이며, 제품 빌드에서는 지정하지 않고 서버 주소를 실행 중에만 입력받는다. 비밀번호는 공식 브라우저 로그인 화면에서만 입력하고, 앱의 bearer/refresh 자격은 `expo-secure-store`에 보관한다. 기존 PC 앱의 자격을 복사해 로그인 검증을 대체하지 않는다.

생성된 `android/`·`ios/`, `.env.local`, `node_modules/`, `.cache/`는 커밋하지 않는다. native 프로젝트의 수정이 필요하면 앱 설정·config plugin 또는 `modules/`의 자체 모듈로 재현한다. 별도 Expo 계정이나 EAS 클라우드 빌드는 사용하지 않는다.

## Android 실행

Windows에서 native 빌드를 하려면 아래 두 가지를 먼저 갖춘다. 둘 다 이 저장소 밖의 사용자 설정이다.

- 긴 경로 허용(관리자 권한, 사용자가 직접 실행): `LongPathsEnabled`를 켠다.

  ```powershell
  New-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -Name "LongPathsEnabled" -Value 1 -PropertyType DWORD -Force
  ```

- Android SDK의 CMake 3.31.6: `sdkmanager --install cmake/3.31.6`로 설치한다. 새 Android CLI도 슬래시 형식을 받는다.

이유: `react-native-safe-area-context`의 codegen 객체 경로가 260자를 넘고, ninja 1.12 이상만 긴 경로를 처리한다. 3.22.1에 번들된 ninja 1.10.2는 실패한다. 앱 모듈의 CMake 버전은 `plugins/with-android-cmake-version.js`가 `app.json` 설정을 따라 3.31.6으로 고정한다.

`npx expo run:android`는 로컬 개발 빌드를 만듭니다. 원격 기기에 전달할 내부 검증용 APK는 생성한 Android 프로젝트에서 다음과 같이 빌드합니다. `kawaiiQaSigning=true`를 지정할 때만 디버그 키로 서명하며, 이 APK는 제품 배포용이 아닙니다.

```powershell
.\android\gradlew.bat -p android :app:assembleRelease -PkawaiiQaSigning=true -PreactNativeArchitectures=arm64-v8a --max-workers=2 --console=plain
```

해당 명령 전에 `JAVA_HOME`, `ANDROID_HOME`과 SDK 경로를 준비해야 합니다. 생성한 `android/local.properties`로 SDK 경로를 지정할 수도 있습니다. QA APK는 `android/app/build/outputs/apk/release/app-release.apk`에 생깁니다. 속성을 생략하면 release는 기본적으로 미서명이며 `app-release-unsigned.apk`가 생성됩니다. 원격 전송 전후 SHA-256, 설치·실행·화면·서버 동작을 각각 확인합니다. 현재 빌드는 `EXPO_PUBLIC_PROBE_SOURCE`를 읽지 않으므로 빌드한 source SHA는 검증 기록에 따로 적습니다.

### 폰과 워치 제품 APK 서명

폰과 워치 각각의 소스 커밋 SHA를 기록하고, 새 빌드 사본에서 기본 미서명 release를 빌드합니다. 제품 빌드에 검증용 `EXPO_PUBLIC_*` 값과 시험 CA를 넣지 않습니다. 같은 사용자 소유 키로 서명해야 두 앱이 같은 서명을 사용합니다. 예상 지문은 사전에 신뢰한 사용자 소유 인증서에서 얻어 입력합니다. 서명 도구는 서로 다른 폰·워치 APK의 패키지 이름, 역할, 양의 versionCode, 디버그 가능 여부와 기존 서명 여부를 확인합니다. 서명한 두 APK의 역할·버전·정렬과 서명자 한 명의 공개 인증서 SHA-256도 다시 확인합니다. 앱 ID와 버전은 바꾸지 않습니다.

Windows PowerShell 7에서 `apps/mobile` 폴더를 기준으로 다음 명령을 실행합니다. Android SDK build-tools 폴더에는 `zipalign`, `aapt`, `lib/apksigner.jar`가 있어야 하며 `zipalign -P 16`을 지원해야 합니다. Java 실행 파일, 저장소 밖의 키 저장소, 예상 공개 인증서 SHA-256은 직접 지정합니다. 출력 폴더의 상위 폴더는 미리 만들고 출력 폴더 자체는 만들지 않습니다. 키와 비밀번호는 저장소나 명령 기록에 적지 않습니다.

```powershell
try {
    $env:KAWAII_ANDROID_KEYSTORE = Read-Host '키 저장소 절대 경로'
    $env:KAWAII_ANDROID_KEY_ALIAS = Read-Host '키 별칭'
    $env:KAWAII_ANDROID_CERT_SHA256 = Read-Host '예상 인증서 SHA-256'
    $env:KAWAII_ANDROID_STORE_PASSWORD = Read-Host '키 저장소 비밀번호' -MaskInput
    $env:KAWAII_ANDROID_KEY_PASSWORD = Read-Host '키 비밀번호' -MaskInput
    $phoneApk = Read-Host '미서명 폰 APK 절대 경로'
    $watchApk = Read-Host '미서명 워치 APK 절대 경로'
    $buildTools = Read-Host 'Android SDK build-tools 절대 경로'
    $javaExe = Read-Host 'Java 실행 파일 절대 경로'
    $outputDir = Read-Host '새 결과 폴더 절대 경로'
    node .\scripts\sign-android-apks.mjs --phone $phoneApk --watch $watchApk --build-tools $buildTools --java $javaExe --output $outputDir
} finally {
    Remove-Item Env:KAWAII_ANDROID_KEYSTORE, Env:KAWAII_ANDROID_KEY_ALIAS, Env:KAWAII_ANDROID_CERT_SHA256, Env:KAWAII_ANDROID_STORE_PASSWORD, Env:KAWAII_ANDROID_KEY_PASSWORD -ErrorAction SilentlyContinue
}
```

인증서 지문은 64자리 16진수 또는 콜론으로 구분한 32바이트 형식입니다. 성공하면 새 폴더에 `kawaii-hermes-phone.apk`, `kawaii-hermes-watch.apk`, `SHA256SUMS.txt` 세 파일이 생기고, 콘솔에 확인한 인증서 지문이 표시됩니다. SHA 목록은 두 APK 파일의 해시입니다. 출력 폴더가 이미 존재하거나 QA용 디버그 서명 APK를 입력하면 실패합니다.

같은 출력 폴더에 대한 동시 실행은 잠금으로 막습니다. 작업이 중단되면 결과 폴더 옆에 `.kawaii-apk-stage-*` 임시 폴더나 `.kawaii-apk-lock-*` 잠금이 남을 수 있습니다. 같은 출력으로 다시 실행하면 남은 잠금의 경로가 오류 메시지에 표시됩니다. 실행 중인 작업이 없는지 확인한 후 해당 임시 폴더와 잠금 폴더를 직접 정리합니다. 16KiB 옵션은 APK 안의 공유 라이브러리 ZIP 정렬을 확인하며 라이브러리 자체의 16KiB 페이지 호환성 전체를 검증하지는 않습니다.

Windows의 긴 worktree 경로에서는 Ninja의 디렉터리 생성과 CMake manifest 재생성이 실패했다. 임시 드라이브 별칭만으로는 의존성의 실제 경로가 줄어들지 않았다. 검증 빌드는 선택한 커밋의 `apps/mobile`·`vendor/hermes-shared`·`src/shared`·`src/renderer/assets/char`·`src/renderer.css`를 `git archive`로 추출해 짧은 실제 경로에서 `npm ci`·prebuild·위 명령을 실행한다. 앱이 `src/shared`와 캐릭터 PNG를 앱 바깥 경로에서 참조하므로 이 경로들을 함께 추출한다. 원래 worktree에서 소스를 수정하고, 빌드 사본은 해당 커밋의 재현용으로 사용한다. 2026-10-20 probe 빌드는 `<short-build-dir>`에서 했다. A0 빌드는 `<short-build-dir>`에서 시도했으나 APK 생성에 실패했다(native CMake 단계의 Windows 경로 길이 제한). 경로와 실제 결과는 [Android 검증 기록](../../docs/validation/2026-10-20-rn-android-client.md)과 [A0 검증 기록](../../docs/validation/2026-11-13-android-a0-foundation.md)에 남긴다.

설정 화면에서 다음 순서로 확인한다. 실기 체크리스트 전체는 A0·A1 검증 기록에 있다.

1. 서버 주소를 입력하고 `로그인`을 누른다. 버튼은 하나다. 저장된 로그인이 있으면 브라우저 없이 연결하고, 저장된 로그인이 없거나 서버가 저장된 토큰을 거절했을 때만 브라우저 로그인을 연다. 네트워크 오류·timeout·5xx·잘못된 서버 주소는 브라우저를 열지 않고 이유를 보인다.
2. 하단 탭을 오가며 홈 무대가 `대기 중 · 연결됨`으로 바뀌는지 확인한다.
3. 기기 Home 버튼으로 나갔다 복귀하면 연결이 다시 이어지는지 확인한다.
4. 앱을 강제 종료한 뒤 다시 열면 저장된 로그인으로 자동 연결되는지 확인한다(자동 연결은 브라우저를 열지 않는다). 저장된 로그인이 없거나 거절되면 설정 화면에 안내만 남고, `로그인`을 눌러 이어간다.

## 연결·인증 계층 (MC2, #366)

`src/core/`가 프로브의 `auth.ts`·`client.ts`를 대체한다. 기준은 공식 Desktop이다.

- `auth/native-access-token.ts`: Desktop의 native token coordinator를 그대로 옮겼다(출처 SHA는 파일 머리). refresh는 서버별 한 번만 진행하고, `/auth/native/refresh`의 401만 재로그인으로 처리한다.
- `auth/auth-owner.ts`: API·ticket이 401이면 강제 refresh 1번 뒤 재시도, 403이면 재로그인. 로그인은 앱 안 취소 버튼과 5분 기한이 있다. Android는 Custom Tabs(`expo-web-browser`), iOS는 loopback 모듈의 Safari sheet를 연다. iOS Keychain은 `WHEN_UNLOCKED_THIS_DEVICE_ONLY`.
- `connection/connection-owner.ts`: 연결마다 ticket을 새로 발급한다(subprotocol). 앱이 닫지 않은 연결이 끊기면 공식 `reconnectBackoffDelayMs`로 다시 연결하고, 5분 넘게 실패하면 경고한다. server request는 Desktop과 같은 기준으로 나눈다. window-owned 요청(`preview.*`, `terminal.read`, `theme.apply`, `window.read`, `tour`)에만 `decline()`(NOT_SHOWN)으로 답하고, 나머지는 공식 기본값 `-32601`로 넘긴다. 모든 client가 decline하면 서버가 NOT_SHOWN JSON을 승인·secret·sudo의 답으로 확정하기 때문이다.
- `sessions/session-state.ts`: `prompt.submit` timeout은 Desktop과 같은 30분. ACK가 불확실한 prompt는 자동 재전송하지 않는다. profile은 RPC 파라미터로만 보낸다(`/api/ws`는 profile query를 읽지 않는다).

검증 빌드에서만 `EXPO_PUBLIC_DEBUG_AUTH=1`을 `.env.local`에 넣으면 설정 화면에 `[검증] 강제 refresh`와 `[검증] refresh token 무효화` 버튼이 나온다. A0에서 이 버튼은 검증 화면이 제거된 뒤 설정 화면으로 옮겨졌다. 실기 인수 C04(refresh 성공·저장)와 C05(refresh 거절→재로그인)를 서버 설정을 바꾸지 않고 실제 서버 경로로 확인하기 위한 것이다. 제품 빌드에서는 이 값을 넣지 않는다.

Android 로그인은 Custom Tabs로 열린다. 로그인 완료 페이지가 앱 scheme(`kawaiihermes://login-complete`)으로 바로 넘어가 앱으로 돌아오고, 이동이 막히면 페이지의 링크를 누르면 된다. loopback 수신기 기한은 시작 시각부터 5분으로 고정되며, 관련 없는 연결이 들어와도 늘어나지 않는다.

iOS 로그인 중 앱이 suspend되어 시스템이 loopback 수신기를 닫으면, 모듈이 이를 로그인 실패로 알린다. 앱은 대기를 끝내고 로그아웃 상태로 돌아가므로 다시 로그인하면 된다. redirect 포트가 바뀌기 때문에 같은 로그인을 이어서 받을 수는 없다.

## 판정의 한계

- 자체 native 코드는 OS별 PKCE loopback 수신기다. iOS는 앱 안에 시스템 `SFSafariViewController`를 표시하고 `Network` listener를 유지한다. 인증·RPC·대화·복원 TypeScript와 공식 client는 공유한다.
- 통신 client는 재사용해도 인증 owner, OS 생명주기와 대화 상태 조정은 앱이 구현한다. 공유한 source 줄 수를 절약 공수나 장애 감소율로 바꾸지 않는다.
- 범위 밖 server request에는 공식 client 기본 동작이 적용된다. 허용·질문 요청의 화면은 A2에서 들어오며, 그 전까지 PC와 폰의 동시 승인 처리는 인수하지 않았다.
- 타입 검사·원본 테스트·JS 번들·APK·실기 로그인·대화·복원은 각각 별도 증거다. 양 OS의 실기 성공만으로 SwiftUI·Kotlin 두 앱 대비 실제 비용 우위를 확정하지 않는다.

Android와 iPhone에서 로그인·대화·짧은 background 복원·프로세스 재시작 복원을 확인했다. 정확한 source·환경·관측값과 미검증 경계는 [Android 기록](../../docs/validation/2026-10-20-rn-android-client.md)과 [iOS 기록](../../docs/validation/2026-10-21-rn-ios-client.md)에 있다. 이 결과를 제품 전체 기능의 인수나 native 대비 비용 우위로 확대하지 않는다.

## iOS 원격 실기 검증

원격 Mac의 독립된 빌드 폴더에 선택한 커밋의 `apps/mobile`·`vendor/hermes-shared`를 전달한다. 기존 앱 소스나 Xcode 창은 바꾸지 않는다. 검증 서버 주소와 전체 소스 SHA는 Git에서 제외한 `.env.local`로 전달하고 자격 정보는 전달하지 않는다.

```sh
npm ci
npx expo prebuild --platform ios --no-install
cd ios
pod install
cd ..
ruby scripts/ios/prepare-ui-tests.rb "$DEVELOPMENT_TEAM"
xcodebuild build-for-testing -workspace ios/KawaiiHermes.xcworkspace \
  -scheme HermesProbeDevice -configuration Release -destination "id=$DEVICE_ID" \
  -derivedDataPath ./DerivedData -allowProvisioningUpdates \
  DEVELOPMENT_TEAM="$DEVELOPMENT_TEAM" CODE_SIGN_STYLE=Automatic -jobs 2
```

위 명령은 Mac에서 실행한다. Node·CocoaPods와 `xcodeproj` Ruby gem의 실행 경로, 로그인된 Xcode 개발 계정과 기기 등록이 필요하다. A0부터 Expo prebuild가 iOS 워크스페이스 이름을 `app.json`의 `expo.name`(`Kawaii Hermes`)에서 정하므로 워크스페이스는 `ios/KawaiiHermes.xcworkspace`다. iOS `bundleIdentifier`는 `dev.earlydreamer.kawaiihermesprobe`를 유지한다. iOS 제품 ID와 서명 정리는 #367 범위다. UI 타깃 생성기는 무시된 Expo 생성 프로젝트만 수정한다. Release 빌드에 JS를 포함하므로 실행 시 Metro 서버는 필요하지 않다.

주의: `scripts/ios/ProbeUITests.swift`는 제거된 검증 화면의 식별자(`probe-metrics`, `probe-composer`)에 의존한다. 현재 A0 빌드에서는 이 UI 테스트를 실행할 수 없으며, 식별자와 시나리오를 A0 화면에 맞추는 작업은 #367에서 한다. 아래 절차는 #367 갱신 전의 기록이다.

`scripts/ios/ProbeUITests.swift`의 검증은 순차 실행한다. `test01OpenOfficialLogin`이 시스템 로그인 화면을 연 뒤 사용자가 iPhone에서 직접 로그인한다. 그 다음 `test02ConversationAndRestore`로 전용 대화 두 번과 Home·복귀를, `test03ColdRestore`로 프로세스 종료·저장 로그인 복원을 확인한다. `xcodebuild test-without-building`에서 메서드를 각각 `-only-testing`으로 선택하며, 비밀번호 입력 중에는 테스트를 실행하지 않는다. 테스트는 서버 주소·자격·UI 전체를 로그에 출력하지 않는다. XCTest 진단 산출물에는 화면이 포함될 수 있으므로 로컬에 유지하고 공유 기록에 넣지 않는다.
