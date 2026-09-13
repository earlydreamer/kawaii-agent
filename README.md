# Agent Surface

> [CONFIRMED] 2026-09-06 확정 방향은 기존 디자인·요구사항을 유지하는 `hermes serve` + TUI Gateway 백엔드 재구현이다. [계획](docs/plans/2026-09-06-hermes-backend-reimplementation.md)과 [요구사항 대응표](docs/plans/2026-09-06-hermes-requirements-map.md), [Epic #113](https://github.com/earlydreamer/kawaii-agent-desktop/issues/113)을 따른다.
>
> [CONFIRMED source] 연결·대화·실행 제어·모델·사용량·스킬·세션 관리·이미지 업로드는 Gateway를 소비한다. 과거 이미지 원본도 인증된 공식 파일 조회로 표시한다. [이미지 검증](docs/validation/2026-09-08-gateway-image-history.md)에서 로컬/NAS 생명주기와 사용자 화면 경계를 구분하며, 아래 HTTP prototype 설명은 전환 전 기록이다.

## 새 백엔드 연결 계약

로컬은 기존 Hermes 설치의 앱 전용 `hermes serve`를 숨김 실행한다. 활성 프로필 선택 순서는 유지하고 준비 신호의 endpoint를 사용한다. `API_SERVER_HOST`·`API_SERVER_PORT`·API 키를 serve 주소·로그인으로 재해석하지 않는다. 트레이 숨김은 backend를 유지하고 완전 종료는 앱 소유 프로세스만 종료한다.

Windows에서는 명시한 `HERMES_RUNTIME_ROOT`·`HERMES_HOME`, 공식 Desktop의 userData override, 현재 사용자 환경 설정을 먼저 확인하고, 자동 탐색은 `%LOCALAPPDATA%\hermes`와 기존 `~/.hermes`를 사용한다. 명시한 경로가 잘못됐으면 다른 설치로 넘어가지 않는다. 기본 프로필만 있는 홈도 지원하며, Python은 소스의 `.venv` 다음 `venv`에서 찾는다. 별도 소스 checkout은 `HERMES_DESKTOP_HERMES_ROOT`에 현재 운영체제의 절대 경로로 지정할 수 있다.

활성 프로필은 공식 Desktop의 실제 userData에서 읽는다. Windows 기본 위치는 `%APPDATA%\Hermes`이며, `HERMES_DESKTOP_USER_DATA_DIR`을 지정하면 그 디렉터리만 사용한다. 기본 위치에 파일이 없는 경우 과거 `<runtime>/desktop/user-data`를 확인하고, 이후 `<runtime>/active_profile`과 fallback을 사용한다. named profiles가 있는 홈의 기존 fallback은 `charlotte`이고, named profiles가 없는 default-only 홈의 fallback은 `default`다. 현재 Desktop의 선택이 `null`이면 과거 Desktop 선택을 되살리지 않고 루트 포인터로 넘어간다. 현재 파일이 손상됐거나 schema가 잘못됐거나 읽을 수 없으면 오류를 표시한다.

원격은 사용자가 제공한 NAS 서버 주소와 공식 Gateway 로그인·WS ticket을 사용한다. 비밀은 main의 `safeStorage`에 두고 renderer·로그에 노출하지 않는다. NAS 설치·인증 설정 변경·서비스 재시작은 연결 범위에 포함하지 않는다.

대화·이력·도구·승인·질문·중단·추가 지시·첨부는 같은 Gateway 세션에서 처리한다. 설정·로컬 활동 기록과 [DESIGN.md](DESIGN.md)의 캐릭터·색·타이포·창·입력·트레이 요구를 유지한다. 모델·사용량·스킬·세션 관리는 공식 Desktop consumer를 따른다. 전체 Desktop 관리 기능은 후속 단계다.

현재 텍스트 대화는 `session.create/resume/history/status`와 `prompt.submit`을 사용한다. 재시작·재접속 때 저장 ID를 서버에 재개 요청하고, 없는 세션은 오류를 표시한다. 연결이 끊긴 메시지는 자동 재전송하지 않는다. 승인·질문 창은 서버의 요청 ID를 보존하며, 중단·조향 요청 접수와 실제 종료 결과를 구분한다. [대화 검증 기록](docs/validation/2026-09-08-gateway-conversation.md)을 참고한다.

[통합 검증](docs/validation/2026-09-08-gateway-integration.md)에서 로컬/NAS의 대화·도구·단절·재시작·압축·제어와 실제 앱 렌더링 근거를 구분한다. 현재 NAS 설치는 스킬 조회 일부, 자동 포크 전환, 숨김/복원을 지원하지 않는다. 승인 거절의 현재 실제 효과와 Windows IME·트레이 직접 조작, 공식 Desktop 앱과 이미지 화면 비교는 아직 미확인이다.

## 서버 프로필 선택

연결 설정에서 **서버 프로필 목록 불러오기**를 누르면 현재 연결된 Hermes 서버의 프로필을 조회한다. 목록에서 선택하면 고정 profile ID와 프로필 고정 방식을 채우고, **저장하고 연결**로 적용한다. 서버 주소나 연결 모드를 바꾸면 먼저 해당 서버에 연결해야 목록을 불러올 수 있다. 목록이 비었거나 조회를 지원하지 않는 서버에서는 profile ID를 직접 입력할 수 있다. 프로필 생성·삭제·서버 전역 활성 프로필 변경은 포함하지 않는다.

## 도구 구성 조회

연결 설정의 **도구 구성 불러오기**로 현재 서버·프로필의 도구 묶음을 읽는다. 활성화 설정과 필수 설정 충족 여부를 따로 표시하고, 항목을 펼치면 설명과 포함 도구 이름을 볼 수 있다. 프로필이나 서버 초안을 바꾸면 이전 조회 결과는 폐기한다. 다시 버튼을 누르면 최신 구성을 읽는다.

이 목록은 서버가 반환한 설정 상태이며 실제 실행 성공이나 현재 대화에 제공된 도구 목록을 보장하지 않는다. 도구 켜기·끄기, 키·MCP 설정 변경은 포함하지 않는다. [로컬/NAS 검증 기록](docs/validation/2026-09-08-gateway-toolsets.md).

## 세션 히스토리

트레이의 **세션 히스토리 열기** 또는 작업 활동 창의 같은 버튼으로 여러 세션의 활동을 별도 창에서 확인한다. 이 앱이 저장한 도구 활동을 기록 시각의 최신순으로 보여주며, 세션 ID 필터·인자/결과 펼치기·새로고침을 지원한다. 창을 다시 열어도 저장 기록을 읽는다.

여러 연결에서 이 앱이 수집한 기록이며 서버의 전체 대화 이력은 아니다. 시각이나 세션 정보가 없는 이전 기록은 미확인으로 남기고, 과거 시작 이벤트는 현재 실행 상태가 아닌 시작 기록으로 표시한다. 새로 들어온 기록은 **새로고침**으로 읽는다. [검증 기록](docs/validation/2026-09-08-session-history.md).

## 대화의 텍스트 파일 미리보기

assistant 응답에 절대 경로의 Markdown 파일 링크가 있으면 **텍스트 미리보기** 카드가 표시된다. 클릭하면 현재 연결된 Hermes 서버에서 파일을 읽어 별도 대화상자로 보여준다. 완료 응답과 다시 불러온 대화 이력의 링크를 지원하며, 실행 중에는 미리보기 버튼을 잠시 비활성화한다.

현재 대화에서 참조한 파일만 읽고 파일 쓰기·다운로드·외부 실행은 하지 않는다. HTML도 텍스트로 표시한다. 서버가 앞부분만 보내면 일부 표시 안내를, 바이너리·파일 부재·권한·미지원에는 오류를 보여준다. [로컬/NAS 검증 기록](docs/validation/2026-09-08-session-file-preview.md).

## 아래는 전환 전 HTTP prototype 설명

아래의 프로세스 관리·TUI Gateway·첨부 제외와 production 대기 조건은 새 구현에서 대체됐다. 이전 Runs/Session Chat/SSE 실행 경로는 #151에서 제거했다. Gateway의 공식 인증·이미지 파일 조회 HTTP는 유지하며, 과거 설정·활동·자격 파일은 삭제하지 않는다.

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
