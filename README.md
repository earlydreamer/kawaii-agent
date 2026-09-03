# Agent Surface

Agent Surface는 Hermes 에이전트를 위한 가벼운 Electron 데스크톱 표면이다.
Hermes는 에이전트 루프, 메모리, 도구, 스킬, 권한, 트랜스크립트를 소유하고,
이 앱은 캐릭터 창, 대화 표시, 활동 피드, 승인 표면을 소유한다.

## 현재 v0.1 범위

- Electron + Vite + React + TypeScript
- 현재 prototype 텍스트 실행 경로는 Hermes API 서버의 Runs API를 사용
- Issue #66 판정은 `no full-mode transport`이며 production transport는 미승인
- 활성 Hermes 세션 하나와 실행 하나
- 로컬 연결 또는 원격 API 연결
- 기본적으로 활성 Hermes 프로필을 따라 로컬 연결
- 각 프로필의 `.env`를 읽는 프로필 인식 엔드포인트 해석
- 대화 스트리밍
- 누적 기록 방식의 도구 활동 피드
- 승인 작업 창
- 실행 중지와 스트림 공백 상태의 최선 노력 복구
- 기본 대체 아바타가 포함된 PNG 기반 캐릭터 상태 표면
- 투명 캐릭터 창, 활동 창, 작업 창, 트레이 제어, 클릭 통과, 항상 위 표시

다음 범위는 포함하지 않는다: Hermes 설치 또는 프로세스 관리, TUI Gateway
WebSocket, ACP, Codex, Kanban, 웹 협업, Telegram, 공통 SOUL 편집, 음성,
Live2D, 파일 첨부, 여러 실행의 동시 처리.

## 개발

```powershell
npm install
npm run typecheck
npm test
npm start
```

이 앱은 Hermes를 직접 실행하지 않는다. 로컬 연결에서는 Hermes Desktop과 같은
프로필 우선순위를 따른다. `desktop/user-data/active-profile.json`을 먼저
확인하고, 그다음 런타임 루트의 `active_profile`을 확인하며, 마지막으로 로컬
기본값인 Charlotte를 사용한다. 선택된 프로필의 `.env`에서
`API_SERVER_HOST`, `API_SERVER_PORT`, `API_SERVER_KEY`를 함께 읽으며, 모든
프로필에 Charlotte의 포트를 하드코딩하지 않는다. 로컬 key는 연결 중
메모리에서만 사용하고 앱 설정·renderer IPC·로그에 기록하지 않는다. 원격
연결은 명시적으로 설정한 URL을 사용한다.

원격 API key는 운영체제가 지원하는 경우 Electron `safeStorage`를 통해
저장한다. 개발 환경에서는 원격 연결용 `HERMES_API_KEY`를 제공할 수 있다.
Hermes provider 인증과 gateway의 `API_SERVER_KEY`는 서로 다른 경계다.

클라이언트는 `GET /v1/capabilities`를 사전 확인하고,
[docs/hermes-api-contract.md](docs/hermes-api-contract.md)에 기록된 기능 플래그를
요구한다. 기능 플래그와 endpoint 존재만으로 canonical history, tool replay,
approval, attachment lifecycle이 지원된다고 간주하지 않는다. production 전환은
[transport ADR](docs/adr/hermes-production-transport.md)의 차단 결정을 따른다.

## 검증

```powershell
npm run typecheck
npm test
npm run package
```

현재 테스트 모음은 프로필 라우팅, 활성 프로필 우선순위, Hermes 이벤트 매핑,
Bearer 인증 요청 구성, 실행 제출, SSE 파싱, 스트림 테스트 픽스처 동작을 다룬다.
이 테스트와 package 성공은 실제 Hermes runtime 또는 사용자 화면 proof를
대체하지 않는다.
