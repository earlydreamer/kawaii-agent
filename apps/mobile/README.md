# Kawaii Agent 모바일

Hermes 에이전트에 연결하는 캐릭터형 모바일 앱입니다. 하단 탭은 샬럿, 대화함, 활동으로 나뉘며 설정 화면에서 서버 주소를 입력하고 공식 브라우저 로그인을 합니다.

- 대화함에서는 PC, Telegram, 자동 실행 세션을 출처별 묶음으로 보여 줍니다. 출처 칩으로 거르거나 길게 눌러 고정할 수 있습니다.
- 대화 화면에서는 여러 세션을 동시에 이어 가며 스트리밍과 중단을 지원합니다. 서버가 쓰기 불가로 판정한 예약 실행은 읽기만 할 수 있고, 허용이나 질문 요청이 오면 입력칸 위 카드로 바로 답합니다.
- 활동 화면에서는 대기 중인 요청, 자동 실행 잡, 앱이 연결된 동안 받은 최근 활동을 보여 줍니다. 요청 카드는 대화 화면과 같습니다.
- 허용 요청에서는 승인과 질문(clarify) 요청을 카드로 표시합니다. 여러 예약 작업을 등록하거나 변경하는 요청은 카드에서 작업을 골라 허용하거나 거부할 수 있고, 새 예약 항상 허용은 별도 확인 단계를 거쳐 응답합니다. 답을 보내면 보냄 상태로만 기록하고, 접수 여부는 서버가 다음 상태로 알려 줄 때 확인합니다. sudo나 비밀값 요청은 카드로 나타나지 않습니다.
- 홈 무대에서는 여러 세션의 실행, 완료, 실패, 허용 대기와 연결 상태를 보여 주며 최근 대화 카드와 새 대화 입력칸을 제공합니다. 대화함 행과 탭 배지에도 허용 대기가 표시됩니다.
- 앱은 마지막 서버, 프로필, 추적 중인 세션을 기억하고 시작할 때 저장된 로그인으로 다시 연결합니다.

Android 대화에서 `+`를 눌러 갤러리 사진, 카메라 사진, 일반 파일을 첨부할 수 있습니다. PNG, JPEG, WebP, GIF는 한 장에 10MB, 일반 파일은 한 개에 20MB까지 한 번에 최대 10개 첨부할 수 있습니다. 이력의 이미지는 썸네일로 표시합니다. 어시스턴트가 링크한 파일은 텍스트 미리보기를 열거나 시스템 선택기로 고른 폴더에 원본을 저장할 수 있습니다.

사진과 파일은 Android 시스템 선택기로 고릅니다. 첨부 기능에서 요청하는 Android 권한은 촬영할 때의 카메라 권한뿐입니다. 파일을 저장할 때는 시스템 폴더 선택기로 폴더를 고르며 앱은 그 폴더 트리에 대한 영구 읽기·쓰기 접근을 받고 해제하지 않습니다. Android는 앱별 영구 접근 개수에 상한을 두므로(문서화된 플랫폼 한도로 API 29는 128개, API 30 이상은 512개이며 이 앱에서 직접 측정하지 않았습니다) 저장 위치는 고정된 폴더 하나를 고르는 것을 권장합니다.

Android 로그인은 Custom Tabs로 열립니다. 로그인 대기 동안 짧은 포그라운드 서비스로 앱 프로세스 동결을 막아 `127.0.0.1` 콜백이 끊기지 않게 하며, 완료하거나 취소하면 종료합니다. 로그인 완료 페이지가 앱 scheme(`kawaiihermes://login-complete`)으로 이동해 앱으로 돌아오며, 자동 이동이 막히면 페이지의 링크를 누르면 됩니다. loopback 수신기 기한은 시작 시각부터 5분으로 고정됩니다. iOS 로그인 중 앱이 suspend되어 시스템이 수신기를 닫으면 로그인 실패로 안내하며 다시 로그인해야 합니다.

## Android 알림

Hermes 메시징 Gateway가 사용하는 ntfy 서버 주소와 인증은 Hermes 설정에서 관리합니다. 앱 설정에서 `Hermes에 ntfy 저장`으로 공식 채널을 켜거나 수신 토픽을 지정하고 `서버 상태 확인`으로 Gateway 상태를 읽을 수 있습니다. 일반 Gateway는 설정을 저장한 뒤 재시작해야 적용됩니다.

폰의 알림 설정에는 사용할 ntfy 주소와 Hermes가 발행하는 토픽, 필요한 경우 폰의 ntfy 토큰을 입력합니다. Hermes에서 대화를 받을 입력 토픽과 폰이 구독할 발행 토픽은 각각 고를 수 있습니다. 자동 실행 목록의 배달 대상이 별도 토픽이나 다른 채널로 설정되어 있으면 해당 작업의 결과는 그 대상으로 전달됩니다.

`상시 알림 켜기`로 Android 서비스를 시작합니다. 알림 권한을 거부하면 일반 모드를 유지합니다. 상주 알림에서 `중지`를 누르면 상시 연결을 끝냅니다. 앱을 열어 둔 동안에는 같은 내용을 시스템 알림으로 띄우지 않습니다. ntfy 알림을 누르면 자동 실행 목록이 열리고, Hermes 허용·질문 알림을 누르면 활동에서 현재 요청을 확인합니다.

## Wear OS 워치 연동

페어링된 Android 폰과 Wear OS 워치에 같은 릴리스의 폰 APK와 워치 APK를 설치합니다. 폰에서 Hermes에 로그인하고 설정의 `워치 연결 켜기`를 누릅니다. 워치와 알림은 각각 켤 수 있고, 상주 알림의 `중지`로 두 기능을 함께 끕니다.

워치는 전용 대화 한 개를 사용합니다. 폰의 대화함에서 `워치`가 표시된 대화를 열 수 있습니다. 폰 설정에서 음성 인식 힌트와 사전을 편집하고, 워치에서 사용하는 음성 서비스 키는 워치에 입력합니다. 여러 예약 작업을 확인하는 요청은 워치에서 `휴대폰에서 예약 확인`으로 표시되므로 폰에서 작업을 고른 뒤 응답하고, 단일 예약 요청은 워치에서 허용·거부만 선택할 수 있습니다. 폰 서비스가 사라지면 워치에 연결 안내가 표시되며, 폰에서 복구 알림을 누르면 현재 로그인으로 연결을 다시 시작할 수 있습니다.

## 로컬 개발 실행

이 폴더에서 Windows-native Node와 npm, Android SDK, 해당 Gradle이 지원하는 JDK로 실행합니다. Java와 SDK 경로는 프로세스 환경에만 지정합니다.

```powershell
npm ci
npm run verify:vendor
npm run typecheck
npm test
npx expo prebuild --platform android --no-install
npx expo run:android
```

Windows에서 native 빌드를 하려면 긴 경로 허용과 Android SDK CMake 3.31.6이 필요합니다. 둘 다 저장소 밖 사용자 설정입니다.

- 긴 경로 허용은 관리자 권한 PowerShell에서 직접 켭니다.

  ```powershell
  New-ItemProperty -Path "HKLM:\SYSTEM\CurrentControlSet\Control\FileSystem" -Name "LongPathsEnabled" -Value 1 -PropertyType DWORD -Force
  ```

- CMake 3.31.6은 `sdkmanager --install cmake/3.31.6`으로 설치합니다. `react-native-safe-area-context` codegen 경로가 260자를 넘어 ninja 1.12 이상이 필요하기 때문이며, 앱 설정의 `plugins/with-android-cmake-version.js`가 3.31.6으로 고정합니다.

Windows 작업 경로가 길어 Ninja 디렉터리 생성이나 CMake manifest 재생성이 실패하면 선택한 커밋의 `apps/mobile`, `vendor/hermes-shared`, `src/shared`, `src/renderer/assets/char`, `src/renderer.css`, `LICENSE`, `ASSET_LICENSE.md`, `THIRD_PARTY_NOTICES.md`를 `git archive`로 짧은 실제 경로에 추출해 빌드합니다.

서버 주소는 앱에서 입력하거나 Git에서 무시하는 `.env.local`의 `EXPO_PUBLIC_GATEWAY_URL`로 지정합니다. 이 변수는 앱 번들에 포함되므로 비밀값이나 자격 정보를 넣지 않습니다. 비밀번호는 공식 브라우저 로그인 화면에서만 입력하고 bearer와 refresh 자격은 `expo-secure-store`에 보관합니다.

공식 클라이언트 원본 바이트와 라이선스, 해시는 `../../vendor/hermes-shared/`에 있습니다. 수정이 필요하면 vendor를 패치하지 않고 adapter로 처리합니다. 생성된 `android/`, `ios/`, `.env.local`, `node_modules/`, `.cache/`는 커밋하지 않으며, native 프로젝트 수정이 필요하면 앱 설정, config plugin, `modules/`의 자체 모듈로 재현합니다. 별도 Expo 계정이나 EAS 클라우드 빌드는 사용하지 않습니다.

## 라이선스

모바일 앱 소프트웨어는 루트의 [`LICENSE`](../../LICENSE)(MIT)를 따릅니다. 데스크톱 앱과 공유하는 `src/renderer/assets/char/` 캐릭터 에셋과 `apps/mobile/assets/`의 파생 앱 아이콘 자산은 [`ASSET_LICENSE.md`](../../ASSET_LICENSE.md), 공식 공유 클라이언트 모듈(`vendor/hermes-shared/`)은 [`vendor/hermes-shared/LICENSE`](../../vendor/hermes-shared/LICENSE), 배포 번들에 포함된 서드파티 고지는 [`THIRD_PARTY_NOTICES.md`](../../THIRD_PARTY_NOTICES.md)를 따릅니다.
