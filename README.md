# Agent Surface

Hermes 에이전트를 위한 캐릭터형 데스크톱 메신저다(Electron). Hermes가 에이전트 루프·메모리·도구·스킬·권한·대화 이력·예약 실행을 소유하고, 이 앱은 입력과 대화·활동·조치 표시, 관리 창, Hermes 연결, 창을 소유한다.

## 현재 제품

- **연결**: 로컬은 기존 Hermes 설치로 앱 전용 `hermes serve`(TUI Gateway)를 숨김 실행한다. 원격은 사용자가 지정한 Gateway 주소에 공식 로그인·WS ticket으로 연결한다.
- **대화**: 세션 생성·선택·이름 변경·포크·숨김·영구 삭제, 스트리밍과 도구 활동, 승인·질문·중단·추가 지시, 이미지·일반 파일 첨부, 대화가 참조한 파일의 미리보기·저장, 모델 선택, 사용량 표시, 재접속을 지원한다. 여러 세션의 실행을 백그라운드로 함께 유지한다.
- **관리 창**: 서버 프로필, 계정·키, 도구 구성, 프로필 스킬, Skills Hub, MCP 서버, 예약 작업을 현재 서버·프로필 기준으로 다룬다.
- **창**: 투명 캐릭터 창과 아바타 팩, 작업 활동·세션 히스토리·조치 창, 트레이, 클릭 통과, 항상 위 표시.
- **범위 밖**: Hermes 엔진·대화 이력·스케줄러 재구현, ACP·Codex·Kanban·웹 협업·Telegram·Live2D·음성, NAS 설치·인증 설정 변경. Hermes Desktop 전체 기능 동등성은 현재 기능 선정 목표가 아니며 필수 메신저 흐름을 우선한다([#254](https://github.com/earlydreamer/kawaii-agent-desktop/issues/254)).

## 실행과 검증

```powershell
npm install
npm start
```

```powershell
npm run typecheck
npm test
npm run package
```

로컬 연결에는 이 PC에 설치된 Hermes가 필요하다. 설치·프로필 탐색 순서는 아래 [연결](#연결)을 따른다. 테스트와 package 성공은 실제 Hermes 실행이나 사용자 화면 확인을 대신하지 않는다.

## 문서

- [Hermes Gateway 요청·이벤트 계약](docs/hermes-api-contract.md)
- 작업 규칙: [AGENTS.md](AGENTS.md), [workflow](docs/workflow.md). 현재 인계 상태: [HANDOFF.md](HANDOFF.md)
- 방향: [2026-09-06 백엔드 재구현 결정](docs/plans/2026-09-06-hermes-backend-reimplementation.md)(당시 기록 포함), [#254 구조 개선](https://github.com/earlydreamer/kawaii-agent-desktop/issues/254)
- 검증 기록: [docs/validation](docs/validation)
- 전환 전 HTTP prototype 설명: [역사 기록](docs/history/2026-09-http-prototype.md). 현재 실행 지시가 아니다.

## 연결

로컬은 기존 Hermes 설치의 앱 전용 `hermes serve`를 숨김 실행한다. 활성 프로필 선택 순서는 유지하고 준비 신호의 endpoint를 사용한다. `API_SERVER_HOST`·`API_SERVER_PORT`·API 키를 serve 주소·로그인으로 재해석하지 않는다. 트레이 숨김은 backend를 유지하고 완전 종료는 앱 소유 프로세스만 종료한다.

Windows에서는 명시한 `HERMES_RUNTIME_ROOT`·`HERMES_HOME`, 공식 Desktop의 userData override, 현재 사용자 환경 설정을 먼저 확인하고, 자동 탐색은 `%LOCALAPPDATA%\hermes`와 기존 `~/.hermes`를 사용한다. 명시한 경로가 잘못됐으면 다른 설치로 넘어가지 않는다. 기본 프로필만 있는 홈도 지원하며, Python은 소스의 `.venv` 다음 `venv`에서 찾는다. 별도 소스 checkout은 `HERMES_DESKTOP_HERMES_ROOT`에 현재 운영체제의 절대 경로로 지정할 수 있다.

활성 프로필은 공식 Desktop의 실제 userData에서 읽는다. Windows 기본 위치는 `%APPDATA%\Hermes`이며, `HERMES_DESKTOP_USER_DATA_DIR`을 지정하면 그 디렉터리만 사용한다. 기본 위치에 파일이 없는 경우 과거 `<runtime>/desktop/user-data`를 확인하고, 이후 `<runtime>/active_profile`과 fallback을 사용한다. named profiles가 있는 홈의 기존 fallback은 `charlotte`이고, named profiles가 없는 default-only 홈의 fallback은 `default`다. 현재 Desktop의 선택이 `null`이면 과거 Desktop 선택을 되살리지 않고 루트 포인터로 넘어간다. 현재 파일이 손상됐거나 schema가 잘못됐거나 읽을 수 없으면 오류를 표시한다.

원격은 사용자가 제공한 NAS 서버 주소와 공식 Gateway 로그인·WS ticket을 사용한다. 비밀은 main의 `safeStorage`에 두고 renderer·로그에 노출하지 않는다. NAS 설치·인증 설정 변경·서비스 재시작은 연결 범위에 포함하지 않는다.

대화·이력·도구·승인·질문·중단·추가 지시·첨부는 같은 Gateway 세션에서 처리한다. 설정·로컬 활동 기록과 [DESIGN.md](DESIGN.md)의 캐릭터·색·타이포·창·입력·트레이 요구를 유지한다. 모델·사용량·스킬·세션 관리는 공식 Desktop consumer를 따르고, 서버 관리 기능은 관리 창에서 제공한다.

현재 텍스트 대화는 `session.create/resume/history/status`와 `prompt.submit`을 사용한다. 재시작·재접속 때 저장 ID를 서버에 재개 요청하고, 없는 세션은 오류를 표시한다. 연결이 끊긴 메시지는 자동 재전송하지 않는다. 승인·질문 창은 서버의 요청 ID를 보존하며, 중단·조향 요청 접수와 실제 종료 결과를 구분한다. [대화 검증 기록](docs/validation/2026-09-08-gateway-conversation.md)을 참고한다.

[통합 검증](docs/validation/2026-09-08-gateway-integration.md)에서 로컬/NAS의 대화·도구·단절·재시작·압축·제어와 실제 앱 렌더링 근거를 구분한다. 현재 NAS 설치는 스킬 조회 일부, 자동 포크 전환, 숨김/복원을 지원하지 않는다. 승인 거절의 실제 효과와 백그라운드 세션의 승인 처리는 격리 로컬 프로필(`approvals.mode: manual`)에서 확인했다([V05 기록](docs/validation/2026-09-25-v05-approval.md)). 승인 대기 중 소켓이 끊긴 뒤 앱이 Hermes의 고아 세션 정리 유예(기본 20초) 안에 같은 로컬 서버로 자동 재연결하고, 재개 응답으로 대기 요청을 복원해 거절까지 처리하는 것도 같은 조건에서 확인했다([V06 기록](docs/validation/2026-09-25-v06-approval-gap.md)). probe로 재연결을 막은 긴 단절에서는 여러 번 실패한 뒤의 자동 복구, 끊긴 동안 끝난 도구의 결과 표시, 유예를 넘긴 승인 대기가 실행되지 않고 다시 표시되지 않는 것을 확인했다([V07 기록](docs/validation/2026-09-25-v07-long-gap.md)). 승인 응답 전송 도중의 단절(응답 유실 시 자동 재전송 없이 복원된 요청을 다시 응답), 앱 소유 `hermes serve` 종료 뒤의 자동 respawn과 새 serve의 턴 재개·재승인, 재연결 창(5분) 초과 뒤의 포기와 수동 연결 복구, 중단된 턴이 대화 기록에 `Operation interrupted.`로 남는 것은 같은 조건에서 확인했다([V08 기록](docs/validation/2026-09-25-v08-recovery.md)). 승인 선택지의 의미도 같은 조건에서 확인했다 — `이번 한 번 허용`은 해당 실행만 통과하고 같은 패턴의 다음 명령은 다시 승인을 요구하며, `이 세션 동안 허용`은 같은 세션의 같은 패턴 명령을 승인 없이 실행하지만 다른 세션에서는 다시 요구하고, `항상 허용`은 프로필 `config.yaml`의 `command_allowlist`에 감지 패턴 설명(명령 문자열이 아님)으로 저장돼 serve 재시작과 새 세션에서도 유지된다([V09 기록](docs/validation/2026-09-25-v09-approval-semantics.md)). 원격 연결 모드는 probe가 직접 띄운 인증 게이트 serve를 대상으로 확인했다 — 앱은 serve를 spawn하지 않고 `/login` 게이트·`ws-ticket`을 거쳐 연결되며, 첨부는 `data_url` 바이트로 가고, 승인 요청·거부는 로컬과 같은 경로로 동작하며, serve 실제 종료는 respawn 없이 단절로 감지되고 같은 주소의 수동 재기동에 자동 복구·같은 세션으로 재개된다([V10 기록](docs/validation/2026-09-26-v10-remote-mode.md)). Hermes 기본값 `smart`를 쓰는 격리 프로필에서는 같은 명령에 승인 요청이 오지 않았다. 원인은 보조 LLM의 자동 판정으로 추정하며, 그 판정은 측정하지 않았다. Windows IME·트레이 직접 조작, 공식 Desktop 앱과 이미지 화면 비교는 아직 미확인이다.

## 서버 프로필 선택

연결 설정에서 **서버 프로필 목록 불러오기**를 누르면 현재 연결된 Hermes 서버의 프로필을 조회한다. 목록에서 선택하면 고정 profile ID와 프로필 고정 방식을 채우고, **저장하고 연결**로 적용한다. 서버 주소나 연결 모드를 바꾸면 먼저 해당 서버에 연결해야 목록을 불러올 수 있다. 목록이 비었거나 조회를 지원하지 않는 서버에서는 profile ID를 직접 입력할 수 있다. 프로필 생성·이름 변경·삭제는 관리 창에서 하며, 서버 전역 활성 프로필은 바꾸지 않는다.

## 도구 구성

관리 창의 **도구 구성 불러오기**로 현재 서버·프로필의 도구 묶음을 읽는다. 활성화 설정과 필수 설정 충족 여부를 따로 표시하고, 항목을 펼치면 설명과 포함 도구 이름을 볼 수 있다. 도구 묶음 켜기·끄기와 provider·모델·키 설정도 관리 창에서 한다. 프로필이나 서버가 바뀌면 이전 조회 결과는 폐기한다.

이 목록은 서버가 반환한 설정 상태이며 실제 실행 성공이나 현재 대화에 제공된 도구 목록을 보장하지 않는다. [로컬/NAS 검증 기록](docs/validation/2026-09-08-gateway-toolsets.md).

## 세션 목록

세션 메뉴는 현재 서버·프로필의 저장 세션을 최근 활동순으로 보여준다. Hermes의 `session.list`에는 offset이 없어서, 목록이 요청한 개수만큼 차면 "최근 활동순 N개"임을 표시하고 **더 불러오기**로 200개씩(최대 1,000개) 다시 조회한다. 목록에서 고른 세션만 서버에 재개 요청하며, 재개 실패는 새 세션으로 대신하지 않고 그대로 알린다. 자세한 규칙은 [계약 문서](docs/hermes-api-contract.md)를 따른다.

## 세션 히스토리

트레이의 **세션 히스토리 열기** 또는 작업 활동 창의 같은 버튼으로 여러 세션의 활동을 별도 창에서 확인한다. 이 앱이 연결 중에 받은 도구 활동을 기록 시각의 최신순으로 보여주며, 세션 ID 필터·인자/결과 펼치기·새로고침을 지원한다. 서버의 대화 이력이나 전체 실행 기록은 아니다.

기록 파일은 끝부분의 최근 기록(최대 1,000건)만 읽고, 더 오래된 기록은 파일에 그대로 남는다. 손상된 줄은 건너뛴 수를, 읽기 실패와 저장 실패는 빈 기록과 구분해 알린다. 새 기록에는 기록 당시의 연결 범위를 함께 남기고, 연결 범위가 없는 이전 기록은 "이전 기록(연결 미분류)"로 표시한다. 새 기록의 인자·결과는 각각 32 KiB까지만 저장한다. [검증 기록](docs/validation/2026-09-08-session-history.md).

## 대화의 파일 미리보기와 저장

assistant 응답에 절대 경로의 Markdown 파일 링크가 있으면 파일 카드가 표시된다. **텍스트 미리보기**는 현재 연결된 Hermes 서버에서 파일을 읽어 별도 대화상자로 보여준다. 완료 응답과 다시 불러온 대화 이력의 링크를 지원하며, 실행 중에는 미리보기 버튼을 잠시 비활성화한다.

현재 대화에서 참조한 파일만 다룬다. 저장은 사용자가 누를 때만 운영체제 저장 대화상자에서 고른 경로에 내려받으며, 자동 다운로드·외부 실행은 하지 않는다. HTML도 텍스트로 표시한다. 서버가 앞부분만 보내면 일부 표시 안내를, 바이너리·파일 부재·권한·미지원에는 오류를 보여준다. [로컬/NAS 검증 기록](docs/validation/2026-09-08-session-file-preview.md).
