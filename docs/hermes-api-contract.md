# Agent Surface v0.1에서 사용하는 Hermes API 계약

이 클라이언트는 Hermes API 서버의 Runs API를 사용한다. v0.1에서는 TUI
Gateway WebSocket, Session Chat Stream, OpenAI Chat Completions, Responses API,
ACP, Hermes Kanban을 사용하지 않는다.

## 프로필을 인식하는 연결

로컬 연결은 기본적으로 `follow-active`를 사용한다. 해석기는 Hermes Desktop과
같은 우선순위를 따른다.

1. 유효한 경우 `<runtime-root>/desktop/user-data/active-profile.json`;
2. `<runtime-root>/active_profile`;
3. 포인터가 없을 때 로컬 클라이언트의 대체값인 `charlotte`.

선택된 프로필의 `.env`에서 `API_SERVER_HOST`와 `API_SERVER_PORT`를 읽는다.
프로필을 바꾸면 연결의 식별 정보도 바뀌므로, 클라이언트는 다른 프로필의
session ID를 재사용하지 않는다. 원격 모드는 계속 명시적인 URL 연결이며,
선택적으로 프로필 라벨을 함께 보낼 수 있다.

## 사전 확인

메인 프로세스는 다음 요청을 보낸다.

```text
GET /v1/capabilities
Authorization: Bearer <API_SERVER_KEY>
```

클라이언트는 다음 기능 플래그가 광고되어 있어야 한다.

- `run_submission`
- `run_status`
- `run_events_sse`
- `run_stop`
- `run_approval_response`
- `session_resources`

API 응답은 도구 실행이 Hermes 서버에서 이루어지는지도 표시하는 데 사용한다.
클라이언트는 로컬 런타임을 분리하는 모드를 제공하지 않는다.

## 세션 생명주기

```text
GET  /api/sessions/{session_id}
POST /api/sessions
GET  /api/sessions/{session_id}/messages
```

저장된 session ID에 대해 404가 반환되면 클라이언트는 새 세션 하나를 만든다.
Hermes 세션 API가 트랜스크립트의 정본이며, 클라이언트는 별도의 트랜스크립트
데이터베이스를 만들지 않는다.

## 실행 생명주기

정확히 한 번만 제출한다.

```http
POST /v1/runs
Authorization: Bearer <API_SERVER_KEY>
Content-Type: application/json

{"input":"...","session_id":"..."}
```

응답은 `run_id`를 제공한다. 클라이언트는 즉시 다음 스트림을 구독한다.

```text
GET /v1/runs/{run_id}/events
```

Runs API SSE 메시지는 `data:` 필드 안에 JSON을 담는다. 클라이언트는 SSE의
`event:` 필드가 채워져 있다고 가정하지 않는다. 연결 유지를 위한 주석은
무시한다.

네트워크 오류 뒤에 클라이언트가 `POST /v1/runs`를 자동으로 다시 제출해서는
안 된다. 이벤트 스트림이 끊기면 기존 `run_id`를 유지하고 관찰·상태 조회를
재시도하며, 중간 활동 이벤트가 누락될 수 있음을 명시적으로 알린다.

종료 상태는 다음과 같다.

- `completed`
- `failed`
- `cancelled`

## 실행 제어

```text
POST /v1/runs/{run_id}/stop
POST /v1/runs/{run_id}/approval
```

승인 선택지는 정확히 `once`, `session`, `always`, `deny`다. v0.1은 이 전송
경로를 통해 질의 명확화(`clarification`), 비밀값(`secret`), 권한 상승(`sudo`),
하위 에이전트(`subagent`) 또는 임의의 작업(`action`) 이벤트 유형을 지원한다고
주장하지 않는다.

## 이벤트 매핑

```text
message.delta          -> conversation.delta
tool.started           -> activity.started
tool.completed         -> activity.completed
approval.request       -> action.required
approval.responded     -> action.resolved
run.completed          -> run.completed
run.failed             -> run.failed
run.cancelled          -> run.cancelled
reasoning.available    -> diagnostic only; never user-facing text
```

현재 Runs API의 도구 생명주기 이벤트는 안정적인 도구 호출(`tool-call`) 상관관계 ID를
제공하지 않는다. 따라서 활동 UI는 동시에 실행되는 도구 호출을 완벽하게
짝지을 수 있는 것처럼 보이게 하지 않고, 누적 기록과 시간순 표시를 사용한다.
