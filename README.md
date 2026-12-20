<p align="center">
  <img src="src/renderer/assets/char/greeting.png" width="168" alt="Kawaii Agent의 캐릭터가 손을 흔드는 모습" />
</p>

<h1 align="center">Kawaii Agent</h1>

<p align="center">에이전트를 바탕화면의 캐릭터로.</p>

<p align="center">
  <a href="https://github.com/earlydreamer/kawaii-agent/releases/tag/pc/v0.2.1"><img src="https://img.shields.io/badge/Desktop_(Windows_x64)-pc%2Fv0.2.1-0078D4?style=flat-square" alt="Windows x64 릴리스 pc/v0.2.1" /></a>
  <a href="https://github.com/earlydreamer/kawaii-agent/releases/tag/android/v0.1.1"><img src="https://img.shields.io/badge/Android-android%2Fv0.1.1-0F9D58?style=flat-square" alt="Android 릴리스 android/v0.1.1" /></a>
  <a href="https://github.com/earlydreamer/kawaii-agent/releases/tag/android/v0.1.1"><img src="https://img.shields.io/badge/Wear_OS-android%2Fv0.1.1-4285F4?style=flat-square" alt="Wear OS 릴리스 android/v0.1.1" /></a>
</p>

<p align="center">
  <a href="#소개">소개</a> ·
  <a href="#다운로드">다운로드</a> ·
  <a href="#두-가지-사용-모드">사용 모드</a> ·
  <a href="#주요-기능">주요 기능</a> ·
  <a href="#시작하기">시작하기</a> ·
  <a href="https://github.com/earlydreamer/kawaii-agent/issues">피드백</a>
</p>

## 소개

Kawaii Agent는 [Hermes](https://hermes-agent.nousresearch.com/docs/)를 캐릭터와 대화하듯 사용할 수 있는 Windows 데스크톱 앱과 Android·Wear OS 컴패니언 앱입니다.

터미널을 계속 들여다보지 않고도 에이전트에게 말을 걸고, 무슨 일을 하는지 살펴보고, 필요한 작업을 승인할 수 있도록 만들었습니다. 화면의 중심에는 캐릭터를 두고 대화, 작업 내역, 설정을 용도에 맞게 나눴습니다. 옆에 동료를 두고 함께 일하는 느낌을 담고자 합니다.

대화에 집중할 때는 캐릭터와 메시지를 한 창에서 보고, 다른 일을 할 때는 캐릭터만 작은 창으로 바탕화면에 남겨둘 수 있습니다.

## 다운로드

플랫폼별로 독립된 릴리스 태그(`pc/v*`, `android/v*`)를 사용합니다. GitHub의 단일 `Latest` 배지는 가장 최근에 게시한 플랫폼 하나만 가리키므로, 아래 표나 [전체 Releases 목록](https://github.com/earlydreamer/kawaii-agent/releases)에서 각 플랫폼의 배포 파일을 받아 주세요.

| 플랫폼 | 릴리스 | 설치 파일 바로 받기 | 무결성·빌드 정보 |
| --- | --- | --- | --- |
| **Desktop** (Windows x64) | [`pc/v0.2.1`](https://github.com/earlydreamer/kawaii-agent/releases/tag/pc/v0.2.1) | [`Setup.exe`](https://github.com/earlydreamer/kawaii-agent/releases/download/pc/v0.2.1/Kawaii-Agent-0.2.1-win-x64-Setup.exe) (설치형) · [`portable.zip`](https://github.com/earlydreamer/kawaii-agent/releases/download/pc/v0.2.1/Kawaii-Agent-0.2.1-win-x64-portable.zip) (무설치) | [`SHA256SUMS.txt`](https://github.com/earlydreamer/kawaii-agent/releases/download/pc/v0.2.1/SHA256SUMS.txt) · [`build-info.json`](https://github.com/earlydreamer/kawaii-agent/releases/download/pc/v0.2.1/build-info.json) |
| **Android** (스마트폰·에뮬레이터) | [`android/v0.1.1`](https://github.com/earlydreamer/kawaii-agent/releases/tag/android/v0.1.1) | [`kawaii-hermes-phone.apk`](https://github.com/earlydreamer/kawaii-agent/releases/download/android/v0.1.1/kawaii-hermes-phone.apk) (`arm64-v8a`, `x86_64`) | [`SHA256SUMS.txt`](https://github.com/earlydreamer/kawaii-agent/releases/download/android/v0.1.1/SHA256SUMS.txt) · [`build-info.json`](https://github.com/earlydreamer/kawaii-agent/releases/download/android/v0.1.1/build-info.json) |
| **Wear OS** (워치 컴패니언) | [`android/v0.1.1`](https://github.com/earlydreamer/kawaii-agent/releases/tag/android/v0.1.1) | [`kawaii-hermes-watch.apk`](https://github.com/earlydreamer/kawaii-agent/releases/download/android/v0.1.1/kawaii-hermes-watch.apk) (Wear OS, `minSdk 30`) | [`SHA256SUMS.txt`](https://github.com/earlydreamer/kawaii-agent/releases/download/android/v0.1.1/SHA256SUMS.txt) · [`build-info.json`](https://github.com/earlydreamer/kawaii-agent/releases/download/android/v0.1.1/build-info.json) |

- 배포 파일에는 공식 Hermes 백엔드가 포함되어 있지 않으며, PC에 설치된 로컬 Hermes 또는 원격 Hermes Gateway에 연결해 사용합니다.
- Android 폰과 Wear OS 워치를 연동할 때는 같은 릴리스의 두 APK를 설치합니다. 이전에 디버그 또는 내부 QA 서명 빌드를 설치한 기기에서는 서명 인증서가 다르므로 기존 앱을 먼저 삭제한 뒤 설치해야 합니다.
- 모바일 앱과 워치 컴패니언의 기능·알림·연동 안내는 [`apps/mobile/README.md`](apps/mobile/README.md), 플랫폼별 태그와 버전 운영 기준은 [`docs/versioning.md`](docs/versioning.md)에서 확인할 수 있습니다.

## 두 가지 사용 모드

### 함께 모드

캐릭터와 대화가 한 창에 있습니다. 캐릭터 아래의 대화 영역을 펼치면 긴 답변을 읽고 메시지를 이어갈 수 있고, 접으면 캐릭터와 상태가 더 잘 보입니다.

대화 영역에는 메시지, 실행 요약, 승인 요청이 모입니다. 입력란에서 파일을 첨부하거나 스킬을 고르고 모델을 바꿀 수 있습니다.

### 컴패니언 분리 모드

캐릭터를 작은 펫 창으로 분리해 바탕화면에 둡니다. 캐릭터를 클릭하면 대화 창을 열거나 숨길 수 있고, 드래그해 원하는 위치로 옮길 수 있습니다. 파일을 캐릭터 위에 놓으면 대화에 첨부됩니다.

캐릭터의 표정과 말풍선으로 작업 상태를 확인하고, 승인이 필요할 때 해당 요청을 열 수 있습니다. 메뉴의 `컴패니언 분리`로 전환하며 `컴패니언 합치기`로 한 창에 돌아옵니다.

### 상태에 따라 달라지는 표정

생각하거나 작업할 때, 답변을 기다리거나 일을 마쳤을 때 캐릭터가 표정과 움직임으로 반응합니다. 아래는 앱에 사용하는 내장 캐릭터의 표정입니다.

<table>
  <tr>
    <th align="center">생각 중</th>
    <th align="center">작업 중</th>
    <th align="center">응답 대기</th>
    <th align="center">완료</th>
  </tr>
  <tr>
    <td align="center"><img src="src/renderer/assets/char/thinking.png" width="120" alt="생각 중인 캐릭터" /></td>
    <td align="center"><img src="src/renderer/assets/char/working.png" width="120" alt="작업 중인 캐릭터" /></td>
    <td align="center"><img src="src/renderer/assets/char/awaiting.png" width="120" alt="응답을 기다리는 캐릭터" /></td>
    <td align="center"><img src="src/renderer/assets/char/done.png" width="120" alt="작업을 마친 캐릭터" /></td>
  </tr>
</table>

## 주요 기능

| 기능 | 할 수 있는 일 |
| --- | --- |
| 여러 대화 | 주제별로 대화를 만들고 이전 대화를 이어갑니다. 여러 대화에서 작업을 동시에 실행할 수 있습니다. |
| 파일 교환 | 이미지와 일반 파일을 첨부합니다. 답변의 파일 카드에서 텍스트를 미리 보거나 파일을 저장합니다. |
| 실행 제어 | 진행 중인 작업에 추가 지시를 보내거나 중단을 요청합니다. |
| 승인과 질문 | 현재 대화 안에서 승인 요청과 질문에 응답합니다. 다른 대화의 요청은 별도 조치 창에서도 확인합니다. |
| 모델과 스킬 | 입력란에서 모델을 선택하고 사용할 스킬을 찾습니다. 대화의 사용량도 확인할 수 있습니다. |
| 화면 설정 | 캐릭터 팩, 라이트·다크 모드, 항상 위 표시, 클릭 통과를 설정합니다. |
| 로컬·원격 연결 | 내 PC에 설치된 Hermes 또는 원격에서 실행 중인 Hermes에 연결합니다. |

### 작업 활동 창

대화에 표시되는 실행 요약에서 더 자세한 내용을 확인하고 싶을 때 엽니다. 도구 활동을 실행별로 묶어 보여주며, 현재 대화·모든 대화·실패한 작업으로 나눠 볼 수 있습니다. 각 항목을 펼쳐 입력과 결과를 확인합니다.

### 관리 창

대화와 별도로 프로필, 계정, 도구, 스킬, MCP 서버, 예약 작업을 관리합니다. 왼쪽에서 항목을 선택하고 오른쪽에서 목록과 설정을 살펴봅니다. 사용할 수 있는 모델과 기능은 연결한 Hermes의 설정에 따라 달라집니다.

## 시작하기

[다운로드](#다운로드)에서 플랫폼별 배포 파일을 받아 설치하거나, 아래 순서로 Windows 데스크톱 앱을 소스에서 실행할 수 있습니다. 사용하려면 이 PC에 설치했거나 원격에서 실행 중인 Hermes가 필요합니다. Hermes 준비는 [공식 안내](https://hermes-agent.nousresearch.com/docs/)를 참고하세요.

<details>
<summary>소스에서 실행하기</summary>

Git, Node.js 22 계열의 최신 버전과 npm을 준비한 뒤 PowerShell에서 실행합니다.

```powershell
git clone https://github.com/earlydreamer/kawaii-agent.git
cd kawaii-agent
npm ci
npm start
```

</details>

**Windows 데스크톱**

1. 연결 설정에서 로컬 또는 원격 Hermes를 선택하고 `저장하고 연결`을 누릅니다.
2. 새 대화를 시작하거나 세션 목록에서 이전 대화를 선택합니다.
3. 메시지를 보냅니다. 파일 첨부와 스킬 선택은 입력란의 `+` 메뉴에서 할 수 있습니다.

창을 닫아도 작업을 이어가려면 설정의 `창 닫기`에서 `트레이에서 계속 실행`을 선택하세요. 트레이에서 창을 다시 열거나 앱을 종료할 수 있습니다.

**Android 및 Wear OS**

1. 폰 앱의 설정 화면에서 Hermes 서버 주소를 입력하고 `로그인`을 누릅니다.
2. 페어링된 워치까지 함께 사용할 때는 워치 APK를 설치한 뒤 폰 설정에서 `워치 연결 켜기`를 누릅니다.
3. 자세한 모바일 로그인·알림·워치 연동 절차는 [`apps/mobile/README.md`](apps/mobile/README.md)를 참고하세요.

## 피드백과 기여

사용 중 생긴 문제나 제안은 [GitHub Issues](https://github.com/earlydreamer/kawaii-agent/issues)에 남겨 주세요. 문제를 재현한 순서와 기대한 동작을 알려주면 확인하는 데 도움이 됩니다.

코드와 문서 수정은 Pull Request로 제안할 수 있습니다. 큰 변경은 먼저 이슈에서 방향을 이야기해 주세요.

## 관련 프로젝트

[Hermes Agent](https://github.com/NousResearch/hermes-agent)는 이 앱이 연결하는 에이전트입니다. Kawaii Agent는 Hermes를 위한 별도의 캐릭터 데스크톱·모바일 컴패니언 앱으로 개발하고 있습니다.

## 라이선스

Kawaii Agent는 소프트웨어와 시각 에셋에 서로 다른 라이선스를 적용합니다.

- **소프트웨어**: 소스 코드, 문서, 빌드 스크립트 및 설정 파일에는 [MIT License](LICENSE)([한국어 참고 번역](docs/LICENSE.ko.md))가 적용됩니다.
- **캐릭터 아트워크 및 브랜드 에셋**: `src/renderer/assets/char/` 경로의 캐릭터 일러스트·표정 이미지와 이를 바탕으로 제작한 앱 아이콘 자산(`assets/icon.*`, `src/main/app-icon.ts`, `apps/mobile/assets/`)에는 별도의 [에셋 라이선스](ASSET_LICENSE.md)가 적용되며 MIT 라이선스의 적용 대상이 아닙니다. 로컬 수정 빌드, 기여 테스트 및 비상업적 팬아트·2차 창작은 허용하지만, 제3자의 상업적 무단 이용과 원본 에셋 파일의 타 프로젝트 전용은 금지되며 에셋이 포함된 비공식 빌드의 외부 배포에는 별도 허가가 필요합니다.
- **서드파티 구성 요소**: [`vendor/hermes-shared/`](vendor/hermes-shared/LICENSE) 등 외부 소프트웨어와 에셋에는 각각의 라이선스가 적용됩니다.

해당 라이선스 조건을 준수하는 한(외부 배포 포크에서는 `src/renderer/assets/char/` 에셋 및 파생 앱 아이콘 자산을 제거하거나 자체 에셋으로 교체), MIT 라이선스가 적용된 소프트웨어를 상업적 목적으로도 자유롭게 사용, 수정 및 재배포할 수 있습니다.
