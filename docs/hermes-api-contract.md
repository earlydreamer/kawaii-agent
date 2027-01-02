# Kawaii Agent의 Hermes Gateway 계약

2027-01-02 정정: 공식 최신 안정판 `v1.1.3`(`2973acab88a1580343b65a9811748f0c3e14840f`, 2027-01-01 발행)을 직전 안정판 `v1.1.2`(`d8778557d325ba4ad5c7da02ec9717c7e7b72e66`)와 source로 대조했습니다. 앱이 소비하는 JSON-RPC 메서드, 알림 이벤트, 서버 요청, 기존 관리 REST 가운데 제거된 항목은 없습니다. 이번 반영에서는 세 가지를 변경했습니다. 첫째, 모바일 `vendor/hermes-shared`를 `v1.1.3`(22개 파일, 공식 신규 테스트 `gateway-liveness-proof.test.ts`와 `json-rpc-gateway-live-catch-up.test.ts` 포함)로 동기화하고 `WS_CLOSE_GATEWAY_UNAVAILABLE`(`4513`) export가 `json-rpc-gateway.ts`에서 `gateway-failure.ts`로 이동한 변경에 맞춰 모바일 `ConnectionOwner`의 import 경로를 갱신했습니다. 둘째, 공식 `approval/spend_card.py`와 Desktop `apps/desktop/src/components/assistant-ui/tool/approval.tsx`에 추가된 단건 유료 작업 승인(`ApprovalKind = "spend"`)을 공통 프로토콜, 데스크톱, 모바일, 워치에 반영해 자리표시자 `command`와 명령 복사 버튼 대신 비용과 대상 설명이 담긴 `description` 본문을 표시하고(`description`이 비어 있을 때만 `command`로 폴백), 비정상 프레임에 `session`이나 `always`가 섞여도 선택지를 `"허용"`(`once`)과 `"거부"`(`deny`)로만 제한했습니다. 셋째, OpenRPC `x-server-requests`에 추가된 window-owned 요청 `preview.tab`을 모바일 `ConnectionOwner`의 `windowOwnedRequests`에 추가해 `4404 NOT_SHOWN`으로 응답하도록 보강했습니다. 기존 소비 경로와 대조한 결과 `approval.settled`의 선택 필드 `reason`(`timeout` 등), `GET /api/profiles/sessions`의 `hide_internal_sources`(앱은 명시적 `exclude_sources=cron,kanban,tool,oneshot` 전달을 유지), `/api/files/download`와 `/api/fs/*`, `GET /api/cron/delivery-targets`의 `inbox` 항목은 현재 동작과 충돌하지 않습니다. OpenRPC 신규 메서드(`connection.sign_in`, `groups.workspace.set`, `hermes_mail.control`, `hermes_mail.status`, `clarify.activity`, `prompt.send_queued_next`), 신규 알림(`plugins.changed`, `reasoning.started`, `turn.finishing`), Marketplace Agents(`/api/profiles/catalog*`), Library(`/api/library*`), Hub 스킬 단건 업데이트(`POST /api/skills/hub/update-one`), Voice/TinyASR, 인앱 Browser 탭은 제품 범위 밖으로 두어 보류합니다. 이번 정정은 source 대조, 단위 및 계약 테스트, `vendor` 해시 검증, 데스크톱 패키징(`app.asar`) 검증 기준이며, 2027-01-03 후속 검증에서 공식 `v1.1.3`(`2973acab88a1580343b65a9811748f0c3e14840f`) 격리 checkout 실서버 통합 검증 8종과 `PendingControls` 및 `spend_card` 직접 import 계약 검증을 통과해 현재 격리 실행 검증 기준 안정판을 `v1.1.3`(`2973acab88a1580343b65a9811748f0c3e14840f`)으로 갱신했습니다.

2027-01-01 정정: Hermes `v1.1.1+`의 미반영 확장 두 축을 데스크톱과 모바일에 추가했습니다. 스킬 관리는 `GET /api/skills` 응답의 `path`·`revoked`를 보존하고 `(name, path)` 기준으로 동명 복수 폴더 스킬을 유지하며, 조회·편집·토글 요청에 디렉터리 `path`를 전달합니다(편집기 표시 경로는 응답의 `SKILL.md` 경로로 분리). 철회 스킬 토글과 동명·슬래시 포함 스킬 아카이브 삭제는 비활성화하고, 스킬·Hub 경로의 `400`/`409` 서버 `detail`을 정제해 안내합니다. 승인 카드는 데스크톱·모바일 공통으로 `runs_on`, `boundary`(`device` → `"사용자 컴퓨터"` 라벨, `listed` 빈 배열·미보고 구분), `effect`(`reversible: null`·빈 수신자·유사 공백 escape 포함) 확장 맥락을 표시하고, 전부 손상된 비어 있지 않은 `jobs` 배열이 온 요청의 허용 응답을 차단(거부만 허용)합니다. `[REVISE]` 공식 `PendingControls.register`는 `approval_kind: "access" | "network"` 프롬프트에 `path`·`host`를 싣지 않는 서버 계약 공백이 있어, 앱은 대상 없는 canonical 권한 요청을 카드로 만들지 않고 `run.connection-gap` 진단 안내만 남깁니다(유휴 스냅샷의 `runId`를 열지 않음). 이번 정정은 단위·계약 테스트 및 패키징 검증 기준이며 공식 실서버 통합 8종 재실행 결과는 아닙니다.

2026-12-28 정정: 공식 최신 안정판 `v1.1.2`(`d8778557d325ba4ad5c7da02ec9717c7e7b72e66`, 2026-12-28 발행, `v1.1.1`의 모바일 로그인 응답 헤더 `X-Hermes-Login-Id` 수정 포함)를 `v1.0.8`(`a6a705983d77be85fa50121eb5f7768f4f6c321d`)과 source로 대조했습니다. 앱이 소비하는 RPC 메서드와 스키마 중 제거된 항목은 없습니다. OpenRPC에는 `approval.save_rule`, `groups.peer.reachable`, `groups.peer.seat`, `provider.auth.refresh`, `provider.auth.status`가 추가되었고(canonical 추가: `rollback.file_history`, `rollback.file_restore`, `groups.peer.*`; notification 추가: `provider.auth.changed`; 변경: `message.start`, `model.options`, `prompt.steer_queued`), `gateway/session_pending_controls.py`에 예약 승인(`schedule` 배치 작업 목록 `jobs`·`include` 포함 가능, `schedule_edit` 단건 기존 예약 변경 `once`/`deny`), `why`, `optional`, `file_diff`가 확장되었습니다. 이번 통합에서는 `schedule` 배치 승인 카드(`jobs` 체크박스 선택·원자적 단일 작업 토글 `toggleApprovalJob`과 단조 증가 `selectionVersion` 기반 창 간/재마운트/동일 대상(`connectionScope`, 로컬 포트 변경 포함) 재연결 선택 공유·승인 전송 중(`sending`)과 접수 불확실(`uncertain`) 상태의 토글 거절·지연 구버전 echo 차단·연속 토글 혼합 실패 시 오류 안내 보존·재마운트 직후 구버전 props(미완료 토글 진행 중 재마운트 포함)에서 모듈 저장소의 `confirmedJobs` 기준 실패 복구 및 오류 보존·main CAS 선택 불일치 거절·실행 종료 시 잔존 선택 정리, `include` 조건부 검증·전달, `why`, `optional`), 공식 전역 `approval.cancelled`(`event.session_id: ""`, `payload.session_id`/`payload.stored_session_id`)의 데스크톱(legacy·server-request) 및 모바일 `SessionRegistry` 소비와 호환(`server-request`) 경로 응답 후 재연결 `open_requests` 재전달 시 선택 유지·미포함/취소 시 정리, `schedule`/`schedule_edit` 전용 허용 범위 안내 및 `always` 확인 절차(초기 노출·포커스 이동·카드 내부/문서 루트 한정 Escape 닫기 및 `aria-modal="true"` 모달이 열린 동안 배경 확인 카드 Escape 소비 방지·`aria-describedby`·창 숨김/외부 변경 초기화 및 선택 0개 해제 시 모달/타 컨트롤 포커스를 침범하지 않는 체크박스 포커스 복귀·긴 작업명 `overflow-wrap: anywhere`), 조치 창 `.approval-body` 스크롤·버튼 고정, `useAgentEvents`의 `useEffect` 외부 저장소 정리, `approval_kind` 정규화 및 1회 display escape(정상 줄바꿈·탭·이모지 결합자 보존), 워치 브리지의 배치 예약 승인 차단(`휴대폰에서 예약 확인` 상태 안내)·단일 예약 `once`/`deny` 제한·자리표시자 명령 숨김, 모바일 `RequestBook` 전송 실패(`respond() === false`) 복구·권위 있는 `replayed` 재전달 허용(`reconcile` 비재전달 선택 정리 시 `cancelled` 미표기)과 빈 `reconcile` 및 세대 교체를 거친 뒤에도 후속 `approval.cancelled`의 선택 정리·`replayed` 재등록 차단 유지(`dropStale` 선택 정리 포함), 모바일 `vendor/hermes-shared` `v1.1.2` 동기화를 반영했습니다. `approval.save_rule`, `provider.auth.*`, `file_diff`, 데스크톱 `replay_paging`, `observe_computer`, `Video`/`Plugin SDK`/`Computer Use`/`Voice`는 보류·범위 밖으로 유지합니다. 격리 실행 통합 검증 8종, canonical `PendingControls` 직접 import 계약 검증, 정적 마크업과 실제 `src/renderer.css`를 로드한 Electron 조치 창 레이아웃 실측(440×440·320×360, 12케이스: 영구 허용 확인 `scrollTop=0` 초기 노출 및 120자 무공백 작업명 가로 넘침 0 포함)을 통과하여 현재 격리 실행 검증 기준 안정판을 `v1.1.2`(`d8778557d325ba4ad5c7da02ec9717c7e7b72e66`)로 갱신했습니다.

2026-12-23 정정: 공식 최신 안정판 `v1.0.8`(`a6a705983d77be85fa50121eb5f7768f4f6c321d`, 2026-12-20 발행)을 `v1.0.6`(`bfc3c81caa2837c53baa6930c3c9a458b1c0acc0`)과 source로 대조했습니다. 앱이 소비하는 RPC 메서드, 이벤트, 기존 관리 REST 라우트 중 제거된 항목은 없습니다. 이번 통합에서는 `provider_reauth_required`, `model_resolution_failed`, `stale_epoch` 거절 사유(선택 `detail`, `field` 추출 포함)와 데스크톱 모델 전환 안내 및 데스크톱·모바일 만료 정리를 반영하고, `CanonicalPendingPrompt`의 재시작 복원 선택 메타데이터(`created_at`, `deadline_at`, `remaining_s`, `restored`)를 보존하도록 맞췄습니다. 모바일 `vendor/hermes-shared`도 `v1.0.8`로 동기화합니다. `PendingStopBuffer`/`hold_queue`(`hold_stored`), `detached_hold`/`prompt.recheck_detached_hold`, `prompt.suggestion`, `session.steer`/`slash.exec` 첨부는 보류하며, `projects.set_agents`, `worker.adopt`, `bot_relay`, Cloud 프로필 복사(`/api/ops/transfer/profiles`), `user-device` 첫 사용 질문 정책은 범위 밖으로 유지합니다. 격리 실행 통합 검증 8종을 통과하여 현재 격리 실행 검증 기준 안정판을 `v1.0.8`(`a6a705983d77be85fa50121eb5f7768f4f6c321d`)으로 갱신했습니다.

2026-12-19 정정: Hermes v1.0.6(`bfc3c81`)의 `gateway.ready.session_authority === true`는 SessionRelay와 AuthorityConnection의 canonical 경로를 선택하며, 그 밖에는 legacy 경로를 유지합니다. canonical 생성은 `source: "gui"`와 `request_id`, 재개는 `source: "gui"`를 사용하고 닫기는 `session.detach`입니다. `prompt.submit`은 `submission_id`와 `started`, `queued`, `unknown`, `terminal` 접수 상태를 사용하며 interrupt와 steer에는 `execution_generation`이 필요합니다. `prompt.submit`의 선택 필드 `surface`는 서버 허용 집합(`desktop`, `cli`, `tui`, `hud`, `voice-live`)만 받으며 `"gui"` 같은 세션 생성용 `source` 값을 넣으면 `4001 invalid_params`로 거절되므로 일반 전송에서는 생략합니다(`gateway/session_surface.py`, `persistence/authority/vocabulary.py`). `session.mutate`는 rename, sidebar, delete, branch, compress, rewind, regenerate의 rewind, model, reasoning에 대응합니다. 프롬프트 스냅샷과 이벤트 커서로 대기 상태를 복원하고 `approval.respond`와 `clarify.respond`로 응답합니다. `profile`은 서버 계약이 이 키를 받는 메서드에만 붙입니다. 서버가 자기 홈에서 걷어내고 다른 프로필로는 라우팅하는 엄격한 세션 메서드(`_PROFILE_IMPLICIT`)와, 매개변수가 `ProfileParams`·`SessionParams`를 따르는 `session.steer`, `session.history`, `image.attach_bytes`입니다. 매개변수는 모르는 키를 거절하므로 계약을 확인하지 못한 메서드에는 붙이지 않습니다. 펜스보다 오래된 `execution_generation`이 찍힌 이벤트는 펜스와 프롬프트 카드 갱신에는 쓰지 않지만 대화 표시에는 반영합니다. 서버는 변이로 세대가 오른 뒤에도 유휴 이벤트에 마지막 실행의 세대를 찍기 때문입니다. `session.replay_gap`을 받으면 같은 세션을 다시 재개해 스냅샷을 새로 받습니다. 재개는 epoch를 바꾸므로 진행 중인 전송, 되감기, 압축이 끝난 뒤에 하고, 그 사이 새 스냅샷을 받았다면 생략합니다. 초기 연결은 최대 8회, 3초 간격, 전체 90초 상한으로 재시도합니다. v0.23.4 이하와 `dashboard.sessions: legacy` 호환 경로도 유지합니다. 근거는 `tui_gateway/ws.py`, `gateway/session_controls.py`, `gateway/session_mutations.py`, `apps/desktop/src/api/canonical-protocol.ts`입니다. 격리 라이브 통합 검증(#7)을 통과하여 현재 실행 기준 안정판은 v1.0.6(`bfc3c81caa2837c53baa6930c3c9a458b1c0acc0`)입니다.

2026-12-19 정정: 아래 표의 개발판 canonical 계약에 관한 제한은 당시의 판단으로 보존합니다. v1.0.6에서는 canonical이 기본 안정판 경로입니다.

2026-12-19 정정: canonical 소켓은 첫 이미지 업로드 전에 `runtime.describe`로 명시적 첨부 모드를 협상합니다. 업로드 결과는 `{path, mime}`으로 `prompt.submit.attachments`에 전달하며 첨부가 없으면 필드를 생략합니다. 빈 배열은 4001로 거절됩니다. canonical에서는 `image.detach`로 해제하지 않습니다. 근거는 `gateway/session_controls.py`, `gateway/session_images.py`, `gateway/session_ingress_media.py`입니다.

2026-12-19 정정: `GatewayProcess.stop()`은 앱이 시작한 `hermes serve` 트리만 종료합니다. SessionRelay가 시작한 detached `gateway run --idle-exit` 데몬은 앱이 종료하지 않으며 공식 유휴 타이머의 기본 600초 또는 `gateway.unmanaged_idle_exit_seconds`에 따라 자체 종료합니다. `hermes_cli/web_server_session_relay.py`와 `gateway/run_idle_exit.py`의 동작이며, #7 격리 실행에서 유휴 타이머 경과 뒤 데몬과 하위 프로세스가 자체 종료하는 것을 확인했습니다.

## v0.22.2 기준 확인

2027-01-03 정정: 수정하지 않은 공식 `v1.1.3`(`2973acab88a1580343b65a9811748f0c3e14840f`, `pyproject.toml` 버전 표기는 `1.0.6`) 격리 checkout(`uv sync --frozen --no-dev --extra web`, CPython 3.14.7)과 합성 LLM provider(단건 유료 승인 검증용 격리 사용자 플러그인 사용, 공식 checkout 무수정)에 데스크톱 패키지(`app.asar` SHA-256 `7443c8c92c667a66660cffe2066cbcf958433f86d48d3c4ae14b033f38958076`, `pc/v0.7.0` 동일 산출물)와 모바일 `SessionRegistry`(`vendor/hermes-shared` `v1.1.3`)를 연결해 격리 실행 통합 검증 8종을 통과했습니다. 현재 격리 실행 검증 기준 안정판은 `v1.1.3`입니다. 데스크톱 기본 `SessionRelay`(`session_authority: true`) 3종에서는 기본 9단계와 `spend-roundtrip`(`approvalKind: "spend"`, `choices: ["once", "deny"]`, 비용 `description` 노출, `once` 허용 시 `SPEND_APPROVED`와 `deny` 거절 시 `SPEND_DENIED` 왕복, `app-serve-0` 정상 종료와 잔존 프로세스 0개 확인), `owner-queue`(실행 중 중복 전송 가드, `prompt.submit` 0건 유지, 턴 완료 뒤 `queued` 1회 제출 및 완료), `owner-steer`(`execution_generation` 포함 `session.steer` `status: "queued"` 수락, 중복 `prompt.submit` 0건)를 통과했습니다. 다만 `model` 단계에서 유효 모델 `selectModel` 전환은 통과했으나, 존재하지 않는 모델의 직접 `session.mutate` 거절 보조 확인은 프로브 요청 키를 `operation` 대신 `mutation`으로 잘못 전달해 `4001 invalid_params`만 반환되었으므로 `model_resolution_failed` 실서버 거절은 이번 실행에서 재실측하지 않았습니다. 데스크톱 호환 `dashboard.sessions: legacy` 4종에서는 기본 9단계, `owner-queue`, `owner-steer`, `unconfirmed`(`4090 SESSION_OWNER_UNCONFIRMED`, 재제출 0건)를 통과했습니다. 모바일 코어 `SessionRegistry` 1종(`SessionRelay`)에서는 `ready-gating-and-describe`(선행 세션 RPC 0건, `runtime.describe`), `session-create`, `text-stream`(`surface: null`), `attachments`(`imageDetach: 0`), `clarify-respond`, `approval-reconnect-deny`(`resumedPrompts: 1`, `sentinelPreserved: true`), `spend-roundtrip-watch`(워치 투영 선택지 `["once", "deny"]`, 자리표시자 명령 숨김, `SPEND_APPROVED`와 `SPEND_DENIED` 왕복), `session-interrupt`(`executionGeneration: 7`), `session-detach`를 통과했습니다. 별도로 공식 `v1.1.3` `gateway.session_pending_controls.PendingControls`와 `approval.spend_card.ask_spend` 직접 import 계약 검증에서 `spend` `once_only=True` 등록 시 `approval_kind: "spend"`와 `choices: ["once", "deny"]`, `session`/`always`의 `AuthorityRefusal('invalid_params')` 거절, `once`/`deny`의 `resolved`, 배치 `schedule`의 `include: [1, 3]` 수락 및 누락·`[]`·범위 밖·`bool` 거절을 확인했습니다. 모든 실행 전후 공식 checkout clean 상태와 잔존 프로브 프로세스 0개를 확인했습니다. 실제 외부 모델 provider 호출, 사람이 직접 데스크톱 창·로그인 창·모바일 화면을 조작하는 UI 인수, sandbox 플러그인 폴더(`access`)·사이트(`network`) 및 실제 배치 예약(`schedule`) 승인 요청의 백엔드 실발생과 턴 종료 뒤 카드 유지는 이번 격리 합성 검증 범위에 포함하지 않습니다.

2026-12-28 정정: 수정하지 않은 공식 `v1.1.2`(`d8778557d325ba4ad5c7da02ec9717c7e7b72e66`, `pyproject.toml` 버전 표기는 `1.0.6`) 격리 checkout(`uv sync --frozen --no-dev --extra web`, CPython 3.14.8)과 합성 LLM provider에 통합 앱 패키지(`app.asar` SHA-256 `015aff738daff6469031d2b36cb1de8dcaa542b924c9ef311b4a9b5fb74e6cd6`)와 모바일 `SessionRegistry`(`vendor/hermes-shared` `v1.1.2`)를 연결해 격리 실행 통합 검증 8종을 통과했습니다. 현재 격리 실행 검증 기준 안정판은 `v1.1.2`입니다. 데스크톱 기본 `SessionRelay`(`session_authority: true`) 3종에서는 기본 9단계(`connect` 초기 `4513` 재시도 후 연결, `text-stream`, `attachments` `runtime.describe` 협상·명시적 이미지 `{path, mime}` 전달·`image.detach` 0회, `tool`, `clarify`, `approval-reconnect-deny` 스냅샷 `prompts[]` 복원·거절 뒤 sentinel 보존, `model` `session.mutate` 성공 및 존재하지 않는 모델 `model_resolution_failed` `4001` 거절 실측, `interrupt` `executionGeneration: 7`, `remote-login` 익명 티켓 거절·로그인 뒤 티켓/쿠키 재연결·`safeStorage` 암호문 저장), `owner-queue`(실행 중 중복 전송 가드·턴 완료 뒤 `queued` 제출 및 완료), `owner-steer`(`executionGeneration: 1` 포함 `session.steer` `status: "queued"` 수락·중복 `prompt.submit` 0건)를 통과했습니다. 데스크톱 호환 `dashboard.sessions: legacy` 4종에서는 기본 9단계, `owner-queue`(`queued`·`forwarded: true`·재제출 0건), `owner-steer`(`rejected` 뒤 다음 턴 대기열 1회 제출), `unconfirmed`(소유자 일시정지 시 `4090 SESSION_OWNER_UNCONFIRMED` 불확실 처리·재제출 0건)를 통과했습니다. 모바일 코어 `SessionRegistry` 1종(`SessionRelay`, 요약 JSON은 최상위 `status` 키 없이 단계 기록을 남기며 Vitest `1 passed (1)`)에서는 `ready-gating-and-describe`, `session-create`, `text-stream`(`surface: null`), `attachments`(`imageDetach: 0`), `clarify-respond`, `approval-reconnect-deny`(`resumedPrompts: 1`, `sentinelPreserved: true`), `session-interrupt`(`executionGeneration: 5`), `session-detach` 8단계를 통과했습니다. 별도로 공식 `v1.1.2` `gateway.session_pending_controls.PendingControls` 직접 import 계약 검증(canonical `approval.respond` 범위)에서 `include: [1, 3]` 수락, `choice: "deny"`만 보내고 `include`를 생략하는 거절 응답 수락(내부 extra 인자 `{}`), `include` 누락·`[]`·범위 밖 인덱스·`bool`·비배치 카드 `include`의 `AuthorityRefusal('invalid_params')` 거절을 확인했습니다. legacy `approval.respond`와 JSON-RPC 서버 요청 응답은 `choice: "deny", all: false`로 보내고 `include`는 생략하며, 허용 시 세 경로 모두 `normalizeApprovalInclude`를 거치고 데스크톱 main은 원자적 단일 작업 토글(`toggleApprovalJob`, `sending`/`uncertain` 상태 거절)과 단조 증가 `selectionVersion`으로 관리되는 저장된 최신 `scheduleSelections`와 `include` 일치 여부도 대조합니다. 또한 정적 마크업과 실제 `src/renderer.css`를 로드한 Electron `BrowserWindow`(440×440·320×360) 레이아웃 실측 12케이스(`jobs-1`/`jobs-2`/`jobs-5`/`jobs-5-confirm`/`jobs-longname-confirm`/`command-long`)에서 모든 하단 버튼이 뷰포트 내에 가려짐 없이 노출되고 스크롤 가능한 본문에서 마지막 체크박스에 도달하며, 영구 허용 확인(`jobs-5-confirm`)은 두 창 크기 모두 `scrollTop=0` 초기 상태에서 안내 박스가 가려짐 없이 완전히 노출되고, 120자 무공백 작업명 확인 요약(`jobs-longname-confirm`)도 두 창 크기 모두 가로 넘침 없이 줄바꿈됨(`440×440`: `387/387`, `320×360`: `259/259`; `320×360` 세로 높이 초과로 스크롤 발생)을 확인했습니다(실제 `ActionCard` 메뉴 조작·확인 상태 전환 UI 통합 실행은 미포함). 모든 실행에서 공식 checkout 전후 clean 상태를 확인했고, 잔존 `hermes-v112-live` 관련 프로세스 0개를 확인했습니다. 2026-12-28 후속 보강에서는 전역 `approval.cancelled` 라우팅·소비, server-request 재전달 선택 유지, 미완료 토글 재마운트 `confirmedJobs` 복구, `aria-modal="true"` 모달 공존 시 Escape·포커스 보존, 모바일 빈 `reconcile`·세대 교체 뒤 취소 재등록 차단을 단위·회귀 테스트로 추가 검증했습니다(격리 실서버 통합 검증 8종 재실행 전). 실제 외부 모델 provider 호출, 사람이 직접 데스크톱 창·로그인 창·모바일 화면을 조작하는 UI 인수, sandbox 플러그인 폴더(`access`)·사이트(`network`) 및 실제 배치 예약(`schedule`) 승인 요청의 백엔드 실발생과 턴 종료 뒤 카드 유지는 이번 격리 합성 검증 범위에 포함하지 않습니다.

2026-12-23 정정: 수정하지 않은 공식 `v1.0.8`(`a6a705983d77be85fa50121eb5f7768f4f6c321d`, `pyproject.toml` 버전 표기는 `1.0.6`) 격리 checkout(`uv sync --frozen --no-dev --extra web`, CPython 3.14.8)과 합성 LLM provider에 통합 앱 패키지(`app.asar` SHA-256 `03859baf5052e693144bc6beca9ba008812ed7127c3ad3ed304b5a90861c6173`)와 모바일 `SessionRegistry`(`vendor/hermes-shared` `v1.0.8`)를 연결해 격리 실행 통합 검증 8종을 통과했습니다. 현재 격리 실행 검증 기준 안정판은 `v1.0.8`입니다. 데스크톱 기본 `SessionRelay`(`session_authority: true`) 3종에서는 기본 9단계(`connect` 초기 `4513` 재시도 후 연결, `text-stream`, `attachments` `runtime.describe` 협상·명시적 이미지 `{path, mime}` 전달·`file.attach`·`image.detach` 0회, `tool`, `clarify`, `approval-reconnect-deny` 스냅샷 `prompts[]` 복원·거절 뒤 파일 보존, `model` `session.mutate` 성공 및 존재하지 않는 모델 `model_resolution_failed` `4001` 거절 실측, `interrupt` `execution_generation` 펜스, `remote-login` 익명 티켓 `401` 거절·로그인 뒤 티켓/쿠키 재연결·`safeStorage` 암호문 저장), `owner-queue`(실행 중 중복 전송 가드·턴 완료 뒤 정상 제출 및 완료·자동 재제출 0건), `owner-steer`(`execution_generation` 포함 `session.steer` `status: "queued"` 수락·중복 `prompt.submit` 0건)를 확인했고, 앱 종료 뒤 `gateway.unmanaged_idle_exit_seconds: 5` 조건에서 detached gateway 프로세스가 자체 종료해 잔존 0개인 것을 확인했습니다. 데스크톱 호환 `dashboard.sessions: legacy` 4종에서는 기본 9단계, `owner-queue`(`queued`·`forwarded: true`·재제출 0건), `owner-steer`(`rejected` 뒤 다음 턴 대기열 1회 제출), `unconfirmed`(소유자 일시정지 시 `4090 SESSION_OWNER_UNCONFIRMED` 불확실 처리·재제출 0건)를 확인했습니다. 모바일 코어 `SessionRegistry` 1종(`SessionRelay`)에서는 `gateway.ready` 게이팅(선행 세션 RPC 0건), `runtime.describe`, `session.create`, 텍스트 스트림(`surface: "gui"` 제외), 이미지·파일 첨부(`image.detach` 0회), `clarify.respond`, 강제 단절 뒤 스냅샷 `prompts[]` 복원·`approval.respond` 거절·sentinel 보존, `session.interrupt`(`execution_generation`), `session.detach`를 통과했습니다. 모든 실행 전후 공식 checkout clean 상태와 실행기 프로세스 전체 종료(잔존 0개)를 확인했습니다. 실제 외부 모델 provider 호출, 사람이 직접 데스크톱 창·로그인 창·모바일 화면을 조작하는 UI 인수, sandbox 플러그인 폴더(`access`)·사이트(`network`) 승인 요청 실발생과 턴 종료 뒤 승인 카드 유지는 이번 격리 합성 검증 범위에 포함하지 않습니다.

2026-12-19 정정: 수정하지 않은 공식 v1.0.6(`bfc3c81caa2837c53baa6930c3c9a458b1c0acc0`) 격리 checkout(`uv sync --frozen --no-dev --extra web`)과 합성 LLM provider에 현재 앱 패키지(`app.asar`)와 모바일 `SessionRegistry`를 연결해 #7 통합 검증을 통과했습니다. 현재 실행 기준 안정판은 v1.0.6입니다. 데스크톱 기본 `SessionRelay`(`session_authority: true`)에서는 기본 9단계(`connect` 초기 `4513` 재시도 후 연결, `text-stream`, `attachments` `runtime.describe` 협상·`{path, mime}` 제출·`image.detach` 미호출, `tool`, `clarify`, `approval-reconnect-deny` 스냅샷 `prompts[]` 복원 및 거절 뒤 파일 보존, `model` `session.mutate`, `interrupt` `execution_generation` 펜스, `remote-login` 익명 티켓 `401` 거절·로그인 뒤 티켓/쿠키 재연결·`safeStorage` 암호문 저장), `owner-queue`(owner `AuthorityConnection` 직결에 따른 실행 중 중복 전송 가드와 턴 완료 뒤 전송), `owner-steer`(`execution_generation` 펜스를 포함한 `session.steer`가 live turn steer 슬롯에 `status: "queued"`로 수락되어 중복 `prompt.submit`을 보내지 않으며, 도구 호출 경계가 없는 단일 응답 턴에서는 다음 턴으로 자동 실행되지 않는 공식 `gateway/run_busy.py` 동작 확인), 앱 종료 뒤 유휴 타이머 경과에 따른 detached gateway 자체 종료를 확인했습니다. 데스크톱 호환 `dashboard.sessions: legacy`에서는 기본 9단계, `owner-queue`(`queued`·`forwarded: true`·재제출 0건), `owner-steer`(`rejected` 뒤 다음 턴 대기열 1회 제출), `unconfirmed`(소유자 일시정지 시 `4090 SESSION_OWNER_UNCONFIRMED` 불확실 처리 및 재제출 0건)를 확인했습니다. 모바일 코어 `SessionRegistry`는 `SessionRelay` 대상으로 `gateway.ready` 게이팅, `runtime.describe`, `session.create`, 텍스트 스트림(`prompt.submit`에서 비허용 `surface: "gui"` 제외), 이미지·파일 첨부, `clarify.respond`, 강제 단절 뒤 스냅샷 `prompts[]` 복원 및 `approval.respond` 거절, `session.interrupt`, `session.detach`를 통과했습니다. 실행 전후 공식 checkout clean 상태와 실행기 프로세스 전체 종료를 확인했습니다. 실제 외부 모델 provider 호출, 사람이 직접 데스크톱 창·로그인 창·모바일 화면을 조작하는 UI 인수, sandbox 플러그인의 폴더(`access`)·사이트(`network`) 승인 요청 실발생과 턴 종료 뒤 승인 카드 유지는 이번 격리 합성 검증 범위에 포함하지 않습니다.

2026-12-18 정정: 공식 최신 안정판 `v1.0.6`(`bfc3c81caa2837c53baa6930c3c9a458b1c0acc0`, 2026-12-16 발행)을 `v0.23.4`(`8fc0374447313e276f6b9a2764bfc750190c966a`)와 source로 대조했습니다. 앱이 소비하는 RPC, 이벤트, 서버 요청 중 제거된 항목은 없습니다. REST는 `POST /api/mcp/servers/{name:path}/auth` 경로 매개변수가 확장되었고, 내장 MCP 카탈로그는 제거되어 `GET /api/mcp/catalog`는 빈 배열을 반환하며 `POST /api/mcp/catalog/install`은 `410 Gone`을 응답합니다. #5에서는 공용 메신저 출처 10종(`teams`, `whatsapp_cloud`, `irc`, `line`, `simplex`, `buzz`, `ntfy`, `raft`, `googlechat`, `google_chat`) 분류와 라벨, `model.options`의 `reasoning_efforts`·`persistent_reasoning`·`context_window` 및 `persistent` 추론 강도, MCP 카탈로그 `410` 거절 및 빈 목록 안내, `message.complete`의 `unsaved`·`warning` 세션 알림(`progress.notices`) 및 진단 이벤트 전달을 반영했습니다(`unsaved` 턴은 직후 이력 재조회로 화면 답변을 덮어쓰지 않습니다). Device bridge(`device.*`), Cloud machines, Plugin UI(`plugin.request`, `plugin.card`), Voice/Live, Group Chat 확장, `media.attach`는 범위 밖으로 두고 미지원 서버 요청은 `-32601` 거절을 유지하며, 턴 종료 뒤 폴더·사이트 승인 카드 유지도 계속 보류합니다. v1.0.6 격리 실행 통합 검증은 #7에서 완료하여 실행 기준 안정판을 `v1.0.6`으로 갱신했습니다.

2026-11-26 정정: 공식 최신 안정판 `v0.23.4`(`8fc0374447313e276f6b9a2764bfc750190c966a`, 2026-11-24 발행)를 v0.22.7과 source로 대조했다. 앱 소비 RPC·이벤트·REST의 제거는 없고 스키마 변경은 선택 필드 추가뿐이다. `approval` 서버 요청에 `kind`(`access` 폴더·`network` 사이트)가 생겨, 대상과 위험 문구를 카드에 보여 주고 대상 없는 요청은 `-32602`로 거절하도록 반영했다. 턴 종료 뒤 카드 유지와 거절 사유는 보류했다. v0.23.4 격리 실행(기본 9단계, `owner-queue`, `owner-steer`, `unconfirmed`)이 통과해 현재 안정판 실행 기준은 v0.23.4다.

2026-11-05 정정: 직전 안정판 기준은 공식 `v0.22.7`(`b200f5bc60e31588ba2cb60e288029c4a54ba5fa`, 2026-11-03 발행)이다. v0.22.5 대비 앱 소비 RPC·REST의 제거는 없다. 응답 조각에 붙은 `turn_id`·`segment`·`offset`으로 재전송 조각을 거르는 처리는 legacy#404에서 공식 Desktop 규칙대로 반영했다. v0.22.7 격리 실행(기본 9단계, `owner-queue`, `owner-steer`, `unconfirmed`)은 통과했다.

2026-10-31 정정: 직전 안정판 source 비교 기준은 공식 `v0.22.5`(`56b6a31fededdf7364e1a0a79548d144e7fd81a3`, 2026-10-22 발행)다. v0.22.2 대비 앱 소비 RPC의 제거는 없지만 `prompt.submit`의 소유자 FIFO 응답과 4090 접수 불확실 의미가 바뀌었다. 이 절의 나머지 기록과 live 인수는 아직 v0.22.2 기준이다. 이전 기준은 공식 `v0.22.2`의 `d923a5eb487a17c0a68801bba9ef0f56c81040a8`이다. 아래의 `057dcdf` 등 과거 설치 source와 과거 live 기록은 당시 증거로 보존하며, 모든 설명이 이번 안정판에서 다시 인수됐다는 뜻은 아니다.

| 경계 | 같은 안정판의 공식 producer·consumer | 앱의 소비 원칙 |
|---|---|---|
| 시작·인증 | [web_server.py](https://github.com/NousResearch/hermes-agent/blob/d923a5eb487a17c0a68801bba9ef0f56c81040a8/hermes_cli/web_server.py), [공식 auth routes](https://github.com/NousResearch/hermes-agent/blob/d923a5eb487a17c0a68801bba9ef0f56c81040a8/hermes_cli/dashboard_auth/routes.py) | local은 앱 소유 serve의 준비 endpoint와 메모리 token, remote는 `/api/status`의 gate·공식 로그인 cookie·새 WS ticket을 사용한다. API 키를 Gateway 로그인으로 바꾸지 않는다. |
| 세션·실행 | [methods_session.py](https://github.com/NousResearch/hermes-agent/blob/d923a5eb487a17c0a68801bba9ef0f56c81040a8/tui_gateway/methods_session.py), [methods_prompt.py](https://github.com/NousResearch/hermes-agent/blob/d923a5eb487a17c0a68801bba9ef0f56c81040a8/tui_gateway/methods_prompt.py) | 기존 create/resume/history·prompt.submit·interrupt를 유지한다. 저장 ID, live session ID와 앱 run ID를 구분하고 재접속에서는 복원된 action reference를 사용한다. |
| 첨부 | 같은 `methods_prompt.py`, [prompt_attachments.py](https://github.com/NousResearch/hermes-agent/blob/d923a5eb487a17c0a68801bba9ef0f56c81040a8/tui_gateway/prompt_attachments.py) | `image.attach_bytes`, `file.attach`의 응답과 ref를 확인한 뒤 제출한다. 로컬 파일 path는 서버에서 실제 해석 가능해야 하며 환경·파일 거절을 RPC 미지원으로 저장하지 않는다. |
| 모델·표시·명령 | [동일 버전 Desktop](https://github.com/NousResearch/hermes-agent/tree/d923a5eb487a17c0a68801bba9ef0f56c81040a8/apps/desktop/src)과 위 backend | 현재 소비되는 기본 모델 선택과 대화 경로의 호환성을 먼저 확인한다. capability·reasoning/fast·전용 undo/compress·내장 명령 등 계획의 빈 부분은 공식 경로별로 채운다. 개발판의 canonical protocol/session.mutate를 안정판 계약으로 끌어오지 않는다. |

이 절은 새 wire API나 fallback을 정의하지 않는다. 서버가 history·에이전트 실행·권한·설정 의미를 소유하고 앱은 공식 응답을 투영한다. 합성 모델을 사용한 실제 Gateway/IPC 실행, 소스 대조, unit test와 사용자가 보는 UI 인수의 증거는 구분한다.

### 예약 실행 이력과 쓰기 경계

`GET /api/cron/jobs/{id}/runs?profile=`의 `source=cron_output`은 출력 기록이며 backing session이 없다. 앱은 preview·시각을 표시하고 대화 재개·목차·일반 고정을 연결하지 않는다. 일반 cron 세션은 공식 Desktop처럼 `ended_at`과 `scheduler_owned`를 우선하며, 소유 필드가 없는 이전 서버에서만 activity fallback을 사용한다. 이어가기와 저장 세션의 전송·조향 직전에 같은 프로필의 `GET /api/sessions/{id}?profile=`로 다시 판단한다. 처음 보는 읽기 실패는 차단하고, 같은 연결 세대의 기존 판정만 제한적으로 유지한다. 새 runs 응답은 이미 확인한 판정을 갱신하며 인증 거절·대상 오류·연결 변경은 허용으로 대신하지 않는다. 읽기 전용 실행은 기존 작업 이력으로 조회하며, 조회 자체는 resume·submit을 만들지 않는다.

### 예약 작업 고급 설정

현재 연결의 인증된 `GET /openapi.json`에서 CronJobCreate 필드를 확인한 뒤 model/provider, skills, workdir, repeat, enabled_toolsets, context_from을 노출한다. 모델은 같은 연결의 공식 model.options, 스킬·도구 구성·문맥 작업은 같은 프로필의 기존 조회를 사용한다. 모델·제공자를 쌍으로 바꾸고 skills-only 입력을 허용한다. 수정은 변경 필드만 PUT하여 script·미표시 필드·완료 횟수를 보존한다. workdir는 서버 경로이며 앱이 로컬 경로를 선택하지 않는다.

유한 횟수 생성은 공식 paused 원자 생성 → 현재 프로필 목록에서 실제 고급 값·횟수 확인 → 공식 resume 순서다. 고급 값 재조회 실패·불일치와 활성화 확인 실패는 저장된 jobId와 jobSaved를 반환하며 자동 재생성하지 않는다. 일정과 반복 정책·완료 횟수는 서버가 소유한다. 정정: 안정판 REST의 `_cron_string_list`는 빈 도구 허용 목록을 None으로 바꾸므로 새 빈 목록 저장은 거절한다. 기존 빈 목록은 손대지 않는 부분 갱신으로 유지한다.

### 세션 모델 옵션

`model.options`의 provider-level capabilities[modelId]와 alias를 소비하며 현재 모델 이름으로 reasoning/fast를 추측하지 않는다. `config.get/set`에 현재 live session_id를 보내 세션 reasoning과 fast만 변경한다. 설정 조회값과 `session.info`의 reasoning_effort/reasoning_effort_wire/service_tier/fast를 구분하고 미보고·변경 확인 대기에는 이전 wire나 profile default를 적용 완료로 대신하지 않는다. fast parameter가 없고 카탈로그에 실제 sibling이 있으면 공식 Desktop처럼 모델 선택으로 전환한다. 모델의 추가 확인은 같은 대상의 명시적 확인을 한 번만 전송하고 deferred는 다음 턴 예약으로 표시한다.

## 현재 전환 결정과 증거 경계

legacy#164 도구 구성은 공식 Desktop `apps/desktop/src/api/toolsets.ts`의 `getToolsets`와 설치 source `057dcdf`의 `hermes_cli/web_routers/tools.py`를 따른다. 현재 연결의 인증으로 `GET /api/tools/toolsets?profile=<현재 프로필>`을 읽으며, 프로필이 명시되지 않은 연결만 query 없이 서버 기본 범위를 사용한다. 요청 전후 Gateway·주소·프로필을 확인하고 `name`, `label`, `description`, `enabled`, `configured`, `tools`, 선택적 `platform`만 renderer로 전달한다. `enabled`와 `configured`는 서버 설정 상태이며 실행 성공이나 현재 세션의 도구 주입을 뜻하지 않는다. 설정 초안의 서버·프로필이 다르면 패널을 폐기하고 재연결 뒤 다시 조회한다.

legacy#166은 같은 공식 router의 `PUT /api/tools/toolsets/{name}?profile=<현재 프로필>`에 `{ enabled: boolean }`을 인증 JSON body로 보낸다. 실행 중·불확실한 상태와 설정/모델/세션 등 동시 mutation을 막고, 응답의 `ok`, 이름, 활성화 상태, 선택적 플랫폼·설치 시작 신호를 확인한다. 같은 프로필을 다시 GET한 결과로 checkbox를 표시하며 불확실한 실패를 자동 재전송하지 않는다. `post_setup_started`는 서버가 설치 후처리를 시작했다는 신호이며 완료 증거가 아니다. provider·환경변수·키·설치 후처리 직접 실행은 추가하지 않았다.

legacy#170 MCP 서버는 공식 Desktop `apps/desktop/src/api/mcp.ts`의 `listMcpServers`·`setMcpServerEnabled`와 설치 source `057dcdf`의 `hermes_cli/web_routers/mcp.py`를 따른다. 현재 연결의 인증으로 `GET /api/mcp/servers?profile=<현재 프로필>`의 `{ servers: [...] }`를 읽는다. `web_server.py`의 `_mcp_server_summary`는 `url`·`command`·`args`·`env`·`auth`·`tools`를 함께 담고 `env`만 `_redact_mcp_env`로 가린다(`headers`는 `auth: "header"` 판정에만 쓰이고 응답에는 없다). `args`와 `url`에는 토큰이 섞일 수 있으므로 앱은 목록·활성화에 필요한 `name`, `transport`, `enabled`와 선택적 `auth`, 도구 필터만 renderer로 전달하고 연결 설정값은 IPC 경계를 넘기지 않는다. `tools`는 문자열 배열이 아니라 `{ include?, exclude? }` 매핑이다. `_mcp_server_summary`의 관련 주석은 stale하며 `mcp_config.py` 쓰기 경로, `tools/mcp_tool.py` 런타임 등록, 공식 Desktop `mcp-tool-filter.ts`가 모두 매핑을 쓴다. 항목은 이름 또는 fnmatch glob이고 `include`가 `exclude`보다 우선한다. 두 이름 필터가 비면 이름으로 제외하지 않는다는 뜻이며 실제 연결·도구 등록 성공을 보장하지 않는다. 앱은 문자열 스칼라를 패턴 하나로 받고 배열 항목을 JavaScript `String()`으로 바꿔 중복을 제거한다. 서버의 Python `str()`과 표기·중복 제거 결과가 다를 수 있어, 표시되는 목록의 비문자열 항목에는 숫자를 포함해 변환 안내를 붙인다(legacy#172). 빈 문자열과 따옴표는 JSON 문자열 표기로 구분한다. 앱이 더 엄격히 걸러 비우면 도구를 제한한 서버가 필터 없음으로 반대 표시된다. 이 이름 필터는 서버가 노출하는 도구에만 적용되고 리소스·프롬프트 유틸리티 도구는 `tools.resources`·`tools.prompts` 설정과 서버가 광고한 capability를 함께 확인하므로 include를 배타적 목록으로 표시하지 않는다. 이름이나 활성화 상태를 읽지 못한 항목만 건너뛰고 그 수를 표시하며, 성공 응답에 `servers` 배열이 없으면 목록을 거부한다. HTTP 실패도 오류로 처리하며, 서버가 목록 생성 중 예외를 내는 경우를 앱의 항목 건너뛰기로 복구할 수는 없다. 변경은 같은 프로필 query와 `{ enabled }` body로 `PUT /api/mcp/servers/{name}/enabled`에 보내고 응답의 `ok`·이름·활성화 상태를 확인한 뒤 같은 프로필을 다시 GET한 결과로 checkbox를 표시한다. 서버 docstring대로 이 변경은 다음 세션·Gateway부터 적용되므로 현재 대화 반영을 주장하지 않는다. 서버 추가·삭제·일괄 교체, 연결 테스트, OAuth 인증 흐름, 카탈로그 설치는 추가하지 않았다.

legacy#168 스킬 설정은 공식 Desktop `apps/desktop/src/api/skills.ts`의 `getSkills`·`setSkillEnabled`와 설치 source `057dcdf`의 `hermes_cli/web_routers/skills.py`를 따른다. 현재 연결의 인증으로 `GET /api/skills?profile=<현재 프로필>`을 읽고, 서버가 비활성 스킬도 포함하도록 조회한 결과에서 `name`, `description`, `enabled`, 선택적 `category`, `provenance`만 renderer로 전달한다. `usage`는 전달하지 않는다. 이 목록 응답에는 파일 경로 필드가 없으며 `/api/skills/content`는 별도 경로다. `name`은 frontmatter 또는 디렉터리 이름에서, `description`은 frontmatter 또는 본문에서 유도될 수 있으므로 항목 단위로 판단한다. 이름이나 활성화 상태를 읽지 못한 항목만 건너뛰고 그 수를 표시하며, 설명·분류가 문자열이 아니면 행은 남기고 해당 값만 비운다. 성공 응답 자체가 배열이 아니면 목록을 거부한다. HTTP 오류는 별도의 조회 실패다. 변경은 같은 프로필 query와 `{ name, enabled }` body로 `PUT /api/skills/toggle`에 보내고 응답의 `ok`·이름·활성화 상태를 확인한 뒤 같은 프로필을 다시 GET한 결과로 checkbox를 표시한다. 실행 중·불확실한 상태와 설정/모델/세션/도구 등 동시 mutation을 막고 불확실한 실패를 자동 재전송하지 않는다. `enabled`는 Gateway REST의 판정값이며 에이전트 런타임의 최종 활성 상태나 현재 대화의 스킬 주입·실행 성공을 보장하지 않는다. 목록 생성 과정의 디렉터리·platform·환경 필터, 이름 중복 제거와 읽기·파싱 실패 때문에 설치된 모든 스킬을 나열한다고 보장하지 않는다. 스킬 생성·편집·내용 조회와 Hub 검색·설치는 추가하지 않았다. 기존 대화의 스킬 목록·자동완성·호출은 legacy#131의 Gateway RPC 경로를 그대로 사용한다. `[REVISE]` `v1.1.1+` 스킬 경로·철회·본문 편집·Hub 연동 확장은 상단 정정 기록을 따른다.

legacy#162 서버 프로필 선택은 공식 Desktop `apps/desktop/src/api/profiles.ts`와 설치 source `057dcdf`의 `hermes_cli/web_routers/profiles.py`에 맞춰 인증된 `GET /api/profiles`의 `{ profiles: [{ name, ... }] }`를 소비한다. main은 현재 Gateway·주소·프로필을 요청 전후 확인하고 이름만 renderer로 전달한다. 선택은 설정 초안의 `routing: pinned`와 `profileId`만 변경하며 기존 저장·연결 경로로 적용한다. 401/403은 권한 오류, 404/405는 목록 미지원으로 표시하고 직접 입력을 유지한다. 프로필 관리 mutation은 없다.

legacy#160 텍스트 파일 미리보기는 현재 대화의 assistant Markdown 절대 경로 참조만 허용한다. main에서 요청 전후 현재 Gateway·세션·주소·프로필과 참조를 확인하고, 기존 인증 컨텍스트로 `GET /api/fs/read-text?path=...`를 요청한다. 공식 Desktop `desktop-fs.ts`와 설치 source `057dcdf`의 `web_server.py`가 소비·제공하는 `binary`, `text`, `byteSize`, `truncated`를 확인한다. 서버 미리보기 한도는 512KiB이며 binary는 텍스트로 표시하지 않는다. HTML도 일반 텍스트로만 렌더한다. 이 기능은 파일 쓰기·다운로드·외부 실행을 포함하지 않는다.

확인 기준: 새 backend는 공식 Desktop의 `hermes serve` + TUI Gateway JSON-RPC/WebSocket을 사용한다. 인증·파일 조회의 공식 HTTP 경로는 허용한다.

소스 기준: 앱 연결·대화·실행 제어·세션 관리·모델 선택·사용량·스킬·이미지 업로드는 Gateway를 소비한다. 과거 이미지 원본은 공식 인증 파일 조회를 사용한다. legacy#151에서 이전 Runs/Session Chat/SSE 실행 모듈과 controller의 복구·pagination·API 모델 잠금 분기, profile API endpoint/key 해석과 전용 매핑을 제거했다. 기존 설정의 모델 선호/잠금 데이터 타입은 파일 보존용이며 실행에 소비하지 않는다. source·로컬/원격 live·사용자 화면 증거는 각 검증 문서에서 구분한다.

이미지는 기존 PNG/JPEG/WebP/GIF 각 10MB 입력을 유지하며 `image.attach_bytes({session_id, content_base64, filename})`의 attached/path를 확인한 뒤 같은 runtime ID의 `prompt.submit`으로 보낸다. 파일 선택·이미지 붙여넣기·입력칸 파일 드롭은 여러 첨부를 누적하며 개별 제거한다. IPC는 단일 첨부 또는 배열을 받고 main에서 모든 항목을 검증한다. 각 이미지 업로드·일반 파일 `file.attach`의 ref_text를 모두 준비한 뒤 prompt는 한 번만 제출한다. 한 이미지의 명시적 거절 또는 파일/제출 거절 시 앞서 스테이징한 모든 이미지를 해제하며, 해제 여부가 불확실하면 재전송을 막는다. client 경로를 서버 경로로 사용하지 않는다. main에서 형식·크기를 검증하고 GIF/WebP 미리보기는 Chromium에서 생성해 main에서 검증한다. 현재 턴과 canonical history의 `@image:` 또는 원격 서버 `[Image attached at: ...]` 참조를 작은 썸네일에 연결한다. 서버 이미지 data URL/base64 source가 도구 결과에 반복돼도 활동 로그와 history 표시 이벤트에서는 생략한다.

명시적 전송 거절 뒤 `image.detach`로 미소비 첨부를 해제한다. 접수가 불확실하면 재전송을 막고, 동일 앱 수명 내 재연결은 endpoint/profile별 미확인 큐를 정리한 뒤 resume한다. 업로드 응답을 잃어 path가 없으면 해당 runtime만 공식 close하며, path가 있으면 detach한다. 이 상태는 메모리이므로 비정상 종료 중 미완료 업로드의 정확히 한 번 전송/재생은 보장하지 않는다. 자체 media DB/원본 파일 보존 계층은 없다.

원본 보기 IPC는 현재 endpoint/profile/저장 세션과 공식 history·현재 첨부의 경로를 확인한 뒤 `/api/fs/read-data-url?path=...`를 main 인증으로 요청한다. 로컬 앱 소유 token은 메모리의 헤더에만 사용하고 원격은 기존 scoped 인증을 유지한다. 전환 중/늦은 응답·미지원 형식·10MB 초과는 거부한다. 원본은 요청한 dialog에만 표시하며 닫기/세션 변경 시 해제하고, 없거나 만료·권한이 없으면 오류와 placeholder를 유지한다. 원격 경로를 PC 파일로 열지 않는다.

발신 IPC는 main의 입력 검증·실행 예약 뒤 화면용 `runId`를 반환한다. `conversation.user`는 준비/업로드 전에 한 번 표시하고 `conversation.delivery`로 전송 중·서버 접수·실패·접수 여부 불명을 갱신한다. 공식 `streaming/queued` 응답이나 같은 실행의 `message.start/complete`는 접수 근거이며 모델 실행 성공과는 별개다. 입력창은 로컬 접수 때 비우고 마지막 발신의 텍스트·이미지 원문 한 건을 메모리에만 보관한다. 명시적 준비/전송 실패는 빈 입력창으로 복원할 수 있고 새 초안을 덮어쓰지 않는다. 접수 불명은 서버 기록을 다시 확인하며 자동 재전송하지 않는다. 접수 확인/세션 전환/창 종료 시 복원 원문을 해제하고 canonical history는 Hermes projection으로 교체한다. 재시작 후 임시 발신 복원이나 exactly-once 전송을 보장하는 DB는 없다.

세션 메뉴는 현재 endpoint·profile의 세션 목록 조회 결과를 교체해서 표시한다. 숨김 제외 조회는 프로필이 명시된 연결에서 `GET /api/profiles/sessions?profile=<profile>&source=cron`(실행 슬라이스)과 `exclude_sources=cron,kanban,tool,oneshot`(대화 슬라이스) 두 호출로 나눠 조회한다. 혼합 최근 목록을 먼저 받아 화면에서 걸러내면 조회 한도 밖으로 밀려난 주제 대화가 복구되지 않으므로 출처 분리는 조회 경계에서 한다. 각 슬라이스는 자체 limit을 갖고 병합 목록은 최근 활동순으로 정렬하며, 응답의 `total`로 더 불러오기 여부를 판단한다. REST 행은 `source`, `session_key`, `chat_id`·`chat_type`·`thread_id` 등이 담긴 `origin_json`, `transport_profile`, `pinned`·`hidden`·`archived`, `started_at`·`last_active`를 포함해 화면 분류에 필요한 메타데이터만 골라 renderer로 보낸다. `errors`가 비어 있지 않은 200은 부분 실패로 보고 목록 오류로 표시한다. REST 라우트가 없는 서버(404)와 숨김 포함 조회는 `session.list({profile, limit, include_hidden})` WS 경로를 유지하며, 인증·일시 오류는 폴백으로 감추지 않는다. WS 행은 서버의 압축 tip projection을 따르며 `resolved_id`가 있으면 그것을 선택 ID로 쓴다. 제목과 preview를 표시하고 빈 새 대화는 첫 제출 전에 목록에 합성하지 않는다. 연결·새 세션·전환·실행 종료·수동 새로고침 뒤 갱신한다. 실패는 기존 목록과 함께 별도로 표시하고, 이전 연결/이전 요청 응답은 버린다. 선택 IPC는 현재 연결과 목록 소속을 확인한 뒤 저장 ID를 `session.resume`에 전달한다. 목록 소속은 현재 연결에서 고른 선택인지 보는 일관성 검사이고, 접근 가능 여부는 `session.resume`이 판단하며 그 실패는 새 세션 생성으로 대신하지 않는다. 설치 Hermes `057dcdf`의 `session.list`는 `limit`·`include_hidden`·`profile`·정확한 제목 조회(`title`)만 받고 offset·cursor·검색은 없어 페이지를 만들지 않는다. "더 불러오기"는 limit을 200씩 늘려 목록 전체를 다시 조회해 교체한다. REST 경로는 서버가 프로필당 500행·페이지 500행까지만 과조회하므로 앱 상한을 500으로 두고, WS 경로는 앱 상한 1000을 유지한다. 확대한 limit은 같은 연결의 새로고침·전환·숨김 포함 전환에 유지되고 연결이 바뀌면 200으로 돌아간다. 상한에 닿으면 최대치까지만 보여준다는 제한만 표시하고(더 오래된 세션이 있다고 단정하지 않는다), 확대 요청보다 적게 오면 서버가 돌려준 개수만 표시한다.

'대화 찾아보기' 창(legacy#329)은 위 목록의 REST 행을 출처로 나눠 탐색한다 — 내 대화(cli·tui·desktop·gui·gateway·local·codex), Telegram(source `telegram` 또는 origin `platform`), API 요청(api·api_server·webhook), 그 외 메신저·확인되지 않은 source·source 없는 행은 기타 출처로 둔다. 공식 Desktop의 `lib/session-source.ts` LOCAL/MESSAGING 분류를 기준으로 한다. Telegram은 `transport_profile`(봇) → `chat_id`(방) → `thread_id`(토픽)로 묶고 `chat_name`·`chat_topic`은 표시 라벨로만 쓴다. 봇·토픽 정보가 없는 기록은 '봇 미확인'·'토픽 없음'으로 두고 추측하지 않는다. 자동 실행 영역은 `GET /api/cron/jobs`의 잡당 한 줄이며 실행 이력은 잡을 펼칠 때만 `GET /api/cron/jobs/{id}/runs`로 지연 조회한다. 잡 매핑 없이 목록에 남은 cron 행은 '최근 실행 세션'으로 접어 접근성을 유지한다. 이 앱의 로컬 도구 기록(activity.jsonl)은 서버 대화 이력이 아니므로 '이전 기기 기록'으로 분리한다. 세션 고정은 서버 `pinned`가 아닌 로컬 `settings.json`의 `pinnedSessions`에 연결 스코프(localTargetId 또는 [baseUrl, profileId])별로 저장한다. 목록 윈도우 밖으로 밀린 고정은 REST 목록이 가능한 서버에서만 `GET /api/sessions/{id}?profile=`로 제목·미리보기를 보강하고, 404·410은 missing 표시로 두며 항목을 지우지 않는다. 읽기 탐색은 resume을 호출하지 않고, 세션 전환은 '이어가기' IPC(`session:open-stored`)만 한다 — 목록 소속 검사 없이 명시적 선택을 `session.resume`에 전달하고 실패는 그대로 표시한다. 2026-11-16 정정: `gui` 출처는 공식 백엔드와 공식 Desktop 목록 분류가 다르게 다룬다. 백엔드 `gateway/session_policy.py`는 `SURFACES`(85행)에서 `gui`를 `desktop` 표면에 대응시키고 `SURFACE_GROUPS`(113행)에서 둘을 한 묶음으로 둔다. `agent/session_source.py`의 `create_surface`는 요청된 `desktop`을 `gui`로 바꾼다(그 파일의 `UI_TRANSPORT_SOURCES`에는 `gui`가 없다). 공식 Desktop도 `apps/desktop/src/api/canonical-protocol.ts` 553행에서 `source: 'gui'`를 붙여 `session.create`를 보내므로 `gui`는 공식 Desktop이 만드는 기본 출처이기도 하다. 백엔드는 `session_policy.py` 91~93행 주석대로 `tool`·`oneshot`을 뺀 생성 라벨을 peer 새로고침 때 `source='local'`로 다시 쓰므로(`STORED_AS_LOCAL`, `gui` 포함), 같은 세션이 새로고침 전에는 `gui`, 뒤에는 `local`로 돌아올 수 있다. 그런데 Desktop `lib/session-source.ts`의 `LOCAL_SESSION_SOURCE_IDS`에는 gui가 없다(별칭 표에는 `desktop: ['app','gui']`가 있다). 이 앱이 `session.create`로 만든 세션도 gui로 돌아오므로 `gui`를 로컬 대화로 분류하고 라벨은 '앱'으로 둔다. 근거는 v0.22.7(b200f5bc)의 위 파일들이다.

'작업 이력'(legacy#330)은 세션의 요청 단위 이력이다. `GET /api/sessions/{id}/timeline?profile=&limit=&after_row_id=`가 서버에 보존된 사용자 요청의 목차를 `{entries:[{row_id, preview, timestamp}], pagination:{limit, after_row_id, returned, total, has_more, next_cursor}}`로 돌려준다. 정렬은 과거→최근, `timestamp`는 epoch 초(소수 가능)라 ms로 정규화한다. 커서는 `after_row_id`이며 응답의 `next_cursor`를 그대로 다음 호출에 넘긴다 — `cursor` 등 다른 파라미터명은 서버가 조용히 무시하고 첫 페이지를 돌려준다(실기기 probe 확인). 요청을 고르면 `GET /api/sessions/{id}/messages/around?profile=&row_id=&limit=`가 그 행부터 앞으로 limit개의 메시지를 돌려준다 — `before`/`after`/`window` 파라미터는 미지원으로 무시되므로 요청 범위 끝은 다음 요청 행(목차의 다음 `row_id` 또는 응답 안의 다음 실제 `role=user`·`display_kind` 없는 메시지)으로 자른다. `has_newer`가 true인데 범위 끝이 안 보이면 범위 미확정으로 표시하고, 답변이 있어도 '일부'로만 단다. 라우트가 없는 서버는 404(`detail:"Not Found"`)나 405로 응답하므로 세션 없음 404(`"Session not found"`)와 구분해 '요청 목차 지원 안 됨'으로 표시하고 `GET /api/sessions/{id}/messages?order=latest` 읽기를 폴백으로 제공한다. 메시지 행의 `tool_calls`(call_id·function.name)·`tool_call_labels`(call_id→표시 이름)·`tool_call_id`로 도구 호출을 짝짓고, `display_kind`(`internal_notification`·`hidden` 등)가 있는 행은 요청 경계로 쓰지 않는다. 오류·중단은 명시 표지(`display_kind=error`, `finish_reason=error`, `display_metadata.error`, `is_error` 결과 필드, interrupted 계열 표지)가 있을 때만 단다 — 도구 종료 코드나 오류 부재로 전체 성공을 추정하지 않는다. 모든 호출은 읽기 전용이고 연결·프로필은 `capture` 패턴으로 고정한다.

스킬 목록은 `commands.catalog`의 `skills`와 `pairs`를 사용하고 일반 명령·별칭·quick command와 충돌하는 항목은 제외한다. 전송 시 현재 목록을 확인한 뒤 `command.dispatch`의 `type: skill` 입력만 같은 runtime session의 `prompt.submit`으로 보낸다. 화면에는 사용자가 입력한 호출만 표시하며 스킬 본문은 main의 전송 값으로만 사용한다. 목록에 인자 schema가 없어 별도 schema preview를 만들지 않는다. 목록/dispatch는 서버 프로세스 프로필을 사용하므로 명시적 원격 프로필은 `config.get(profile)`의 home과 `profiles.list`의 path가 일치해야 한다. 필요한 RPC가 없으면 미지원 안내를 표시하며 로컬 목록으로 대체하지 않는다.

공식 [Programmatic Integration](https://hermes-agent.nousresearch.com/docs/developer-guide/programmatic-integration)과 [Desktop 문서](https://hermes-agent.nousresearch.com/docs/user-guide/desktop)를 재확인했다. clean 로컬 조사 기준 `057dcdf236f8a6a26721c10fcc6ccb72726e272a`에 아래 source가 있다. 최소 지원 버전·최신 버전 확정이 아니며 구현 PR은 실제 버전의 payload를 대조한다.

| 책임 | 공식 source / 계약 |
|---|---|
| 앱 소유 시작 | `apps/desktop/electron/backend-command.ts`: `--profile <name> serve --host 127.0.0.1 --port 0` |
| 로그인·WS 인증 | `hermes_cli/web_server.py`, `/api/ws`; 기존 API 키와 분리 |
| RPC client | `apps/shared/src/json-rpc-gateway.ts`; 요청 ID별 응답과 Gateway 이벤트 |
| 저장 세션 | `tui_gateway/methods_session.py`: `session.create/list/resume/history/status` |
| 실행·제어 | `methods_prompt.py`, `methods_session.py`: `prompt.submit`, `session.interrupt/steer` |
| 상호작용 | `approval.respond`, `clarify.respond`; 실제 request ID 보존 |
| 첨부 | `methods_prompt.py`: `image.attach_bytes` 후 동일 session prompt |
| 표시 이벤트 | `message.delta/complete`, `tool.start/progress/complete`, `approval.request`, `clarify.request` 등 |

저장 세션 ID·프로세스 내 실행 세션 ID·RPC 요청 ID·화면 임시 ID를 구분한다. 재개·압축 후 ID와 history는 Hermes 응답을 따른다. 없는 세션은 명시적으로 실패한다. 접수와 완료, 중단/조향 접수와 실제 효과를 구분하며 단절 뒤 상태를 재조회한다. 접수 불확실 제출은 자동 재전송하지 않는다. 모델 입력 history·별도 media DB는 만들지 않는다.

모델·사용량·스킬·명령·세션 숨김은 같은 버전 Desktop consumer 의미를 따른다. HTTP endpoint 부재를 재개 조건으로 삼지 않는다. 첨부 보존·재생 한계는 동일 버전 Desktop과 비교하고 정상 텍스트 대화까지 전체 Hold하지 않는다.

## MCP·스킬 설정의 확인된 경계 (legacy#174 / legacy#175)

아래는 설치 source `057dcdf236f8a6a26721c10fcc6ccb72726e272a`와 앱 consumer를 대조한 결과다. 원격 서버의 버전·프로필에 같은 조건이 존재하는지는 별도 확인이 필요하다. 앱은 REST 응답을 표시하고, 서버 수정과 새 관리 기능은 이 문서 정정에 포함하지 않는다.

| 조건 | 서버와 앱에서 확인한 동작 | 근거 |
|---|---|---|
| `tools`가 비어 있지 않은 배열·문자열 | 공식 JSON 교체 경로에서 저장될 수 있다. 런타임이 매핑의 `.get`을 호출하는 곳에서 실패할 수 있으나 앱은 매핑 외 값을 `toolFilter` 없음으로 표시한다. 이 표시는 유효한 서버 설정이나 무제한 사용을 증명하지 않는다. | `hermes_cli/web_routers/mcp.py`의 `replace_mcp_servers`, `hermes_cli/mcp_config.py`의 `_replace_mcp_servers`, `hermes_cli/mcp_security.py`의 `validate_mcp_server_entry`; [런타임](https://github.com/NousResearch/hermes-agent/blob/057dcdf236f8a6a26721c10fcc6ccb72726e272a/tools/mcp_tool.py#L6805-L6818), 앱 `readMcpToolFilter` |
| `tools`가 `[]`·빈 문자열·null 등 Python falsy 값 | 런타임의 `config.get("tools") or {}`가 빈 매핑으로 바꾼다. 비어 있지 않은 비매핑의 오류와 구분한다. | 같은 런타임 `tools_filter` 분기 |
| MCP `enabled`가 문자열 `"false"` | REST는 boolean `False`만 꺼짐으로 판정하지만 런타임은 boolish 문자열도 해석한다. 앱의 켜짐 표시는 REST 응답이다. | [REST summary](https://github.com/NousResearch/hermes-agent/blob/057dcdf236f8a6a26721c10fcc6ccb72726e272a/hermes_cli/web_server.py#L13632-L13650), `tools/mcp_tool.py`의 `_parse_boolish` 및 enabled 호출부 |
| `skills.disabled`가 JSON 목록 모양의 문자열 | REST는 이름 하나로 읽고 런타임은 목록으로 파싱한다. REST 토글이 다시 저장하면 기존 런타임 비활성 목록의 의미가 달라질 수 있다. | [REST 설정 함수](https://github.com/NousResearch/hermes-agent/blob/057dcdf236f8a6a26721c10fcc6ccb72726e272a/hermes_cli/skills_config.py#L27), `save_disabled_skills`; `agent/skill_utils.py`의 `parse_config_string_list` |
| `skills.platform_disabled` | REST 목록·토글은 platform 인자 없이 글로벌 비활성 목록을 사용한다. 런타임은 platform별 목록도 합칠 수 있다. | [REST 목록·토글](https://github.com/NousResearch/hermes-agent/blob/057dcdf236f8a6a26721c10fcc6ccb72726e272a/hermes_cli/web_routers/skills.py#L430-L481), `agent/skill_utils.py`의 `get_disabled_skill_names` |
| MCP 서버 엔트리 자체가 비매핑 | 서버 목록 생성이 실패할 수 있다. 응답을 받은 뒤의 앱 항목 검증과 다른 실패 경로다. | `hermes_cli/web_routers/mcp.py`의 `list_mcp_servers`, `_mcp_server_summary` |

유틸리티 도구의 설정·capability 조건은 [선택 함수](https://github.com/NousResearch/hermes-agent/blob/057dcdf236f8a6a26721c10fcc6ccb72726e272a/tools/mcp_tool.py#L6696-L6733), 스킬 목록의 필터·중복 제거·실패 처리는 [목록 생성](https://github.com/NousResearch/hermes-agent/blob/057dcdf236f8a6a26721c10fcc6ccb72726e272a/tools/skills_tool.py#L741-L789)을 따른다. `include: [123]`은 문자열 패턴 `123`이며 일치하는 이름의 존재 여부와 유틸리티 조건 없이 전체 등록 개수를 단정할 수 없다.

설정의 원본 형태가 REST에서 사라진 경우 앱은 응답만으로 그 형태를 복원할 수 없다. 반면 `tools` 형태처럼 응답에 남는 정보의 표시 개선은 앱 후속 작업으로 가능하다. 서버 쪽 해석 차이의 수정과 앱에서의 안내·검증 개선을 구분한다. legacy#174는 이 경계를 추적하며 현재 프로필에 실제 노출됐다는 증거로 사용하지 않는다.

## legacy#115 연결 모듈 구현 경계

모델 선택은 `model.options`와 세션 범위 `config.set --session`을 소비한다. 현재 연결/저장 ID를 IPC에서 확인하고 실행 ID로 요청한다. 컴포저와 설정창은 서버 응답을 함께 표시하며 전역 기본 모델은 수정하지 않는다.

사용량은 `session.info.usage`, `session.usage` 이벤트와 `message.complete.usage`를 소비한다. 현재 컨텍스트의 `context_used/context_max`가 없으면 누적 `total`로 점유율을 만들지 않는다. `usage.bars`는 연결된 서버의 Nous 계정 잔여액이며 Codex 계정 한도가 아니다. 설치 기준 Desktop의 `/usage → slash.exec → _format_live_usage_output`도 세션 사용량만 제공한다. 원격 서버의 `usage.bars` 미지원(-32601)은 확인 불가로 표시한다. 기존 `api_server` HTTP endpoint 부재를 현재 Gateway 기능의 blocker로 쓰지 않는다.

`src/main/transport/gateway-process.ts`는 기존 소스의 `.venv`, `venv` 순서로 Python 파일을 찾아 `serve --isolated --host 127.0.0.1 --port 0`를 실행한다. `HERMES_DESKTOP_HERMES_ROOT`가 명시되면 소스 위치로 사용하고, 없으면 `<runtime>/hermes-agent`를 사용한다. 명시한 경로는 현재 운영체제의 절대 경로여야 하며 잘못된 홈·소스를 다른 설치로 대체하지 않는다. 실행 불가능한 Python은 선택한 경로를 포함한 오류를 반환하며 다른 가상환경으로 자동 전환하지 않는다. 자식의 `PYTHONHOME`·`PYTHONSTARTUP`·`PYTHONUSERBASE`·`__PYVENV_LAUNCHER__`는 제거하고, 선택한 venv로 `VIRTUAL_ENV`와 PATH 앞부분을 맞춘다. 부모 환경과 기존 도구 PATH는 보존한다.

`--isolated`는 머신 공용 서버에 붙지 않기 위한 공식 옵션이다. `HERMES_DESKTOP=1`로 예약 작업 scheduler까지 활성화하지 않는다. 자체 설치·dashboard fallback·`serve --stop`·RPC `process.stop`을 사용하지 않는다. Windows 종료는 공식 Desktop처럼 이 객체가 시작한 child의 process tree에만 적용한다.

2026-09-12 정정: 과거 `<hermes-runtime>`, `.venv` 단일 배치와 `<runtime>/desktop/user-data`만으로 공식 Desktop 전체 설치 배치를 설명할 수 없었다. 현재 홈 탐색은 명시한 `HERMES_RUNTIME_ROOT`, `HERMES_HOME`(프로필 하위 경로는 루트로 정규화), Desktop userData override 아래 `hermes-home`, Windows 현재 사용자 `HERMES_HOME`, 운영체제 기본 설치 후보 순이다. Windows 자동 후보는 `%LOCALAPPDATA%\hermes` 다음 `~/.hermes`, 다른 운영체제는 `~/.hermes`다. 기본 프로필은 홈 자체이며 named profiles 디렉터리를 요구하지 않는다. 프로필 선택은 공식 Desktop userData의 현재 파일을 먼저 확인하고, 아래 과거 경로는 호환 후보로만 유지한다.

`gateway-rpc.ts`는 gateway.ready, 요청별 응답/실패/timeout, 실제 request_id가 포함된 이벤트, advertised heartbeat와 close 정리를 처리한다. 자동 reconnect/replay는 하지 않으며 상위 세션 제어가 단절 뒤 상태를 재조회해야 한다.

`gateway-auth.ts`는 endpoint/profile별 비영속 Electron session과 safeStorage 암호문을 사용한다. 공식 `/login`은 인증이 필요한(401/403) 원격 연결 시도에서 연다 — 명시적 연결뿐 아니라 시작 자동 연결과 소켓 재연결도 포함한다. 창이 결과 없이 닫히면(취소·시간 초과·페이지 실패) 이후 자동 재시도는 다시 열지 않고 배너 상태로 남으며, 사용자의 명시적 연결·연결 대상 변경·로그인 성공이 억제를 해제한다. OAuth 연결마다 `/api/auth/ws-ticket`으로 새 ticket을 받는다. legacy Gateway token은 명시적으로 제공한 값만 사용하며 기존 API key 파일을 읽지 않는다. 원격 서비스 시작/정지는 이 모듈의 기능이 아니다.

`gateway-connection.ts`는 소켓 세대와 앱 소유 child 수명을 분리한다. 같은 로컬 대상의 소켓 단절·연결 실패에서는 살아 있는 child와 ready endpoint를 유지한다. child가 종료된 경우에만 새 child를 시작하고 새 ready endpoint/token을 사용한다. 수동 연결 해제·대상 변경·앱 종료는 소켓과 소유 child를 함께 정리한다. 이전 소켓의 늦은 이벤트·close와 이전 child의 exit는 현재 연결에 적용하지 않는다. controller의 기존 재연결 간격·중단 조건은 유지하며 재개 후 메타데이터 조회 중 다시 끊겨도 다음 재시도 예약을 지우지 않는다.

legacy#257 로컬 저장 세션의 대상은 정규화한 runtime root·source root·profile home·profile ID의 SHA-256 식별자다. 임시 포트는 포함하지 않으며, 같은 대상으로 새 포트를 받으면 마지막 선택 세션과 메모리에 추적한 백그라운드 세션을 모두 재개한다. 홈·설치·프로필이 달라지면 이전 세션을 자동으로 붙이지 않는다. 원격 세션은 정규화한 URL/profile을 기준으로 유지한다. 소켓 세대는 요청·응답의 유효성만 판단하며, 인증 token·cookie·ticket과 미확인 이미지 live ID는 실제 endpoint/profile 범위를 계속 사용한다. 안정적인 대상 식별자를 인증 범위로 사용하지 않는다.

설정의 `connection.sessionTargetId`는 로컬 선택 세션의 대상 식별자만 저장한다. 기존 키·선택 설정·Hermes 기록을 변환하거나 삭제하지 않는다. 이 marker가 없는 이전 로컬 설정은 어떤 설치에서 저장했는지 증명할 수 없어 마지막 세션을 자동 재개하지 않으며, 현재 서버의 기록 목록에서 한 번 선택하면 대상 marker를 함께 저장한다. 접수 여부가 불명확한 메시지·실행 요청은 재전송하지 않는다.

원격 설정의 `connection.transport: gateway`는 설정창에서 주소를 명시적으로 저장했음을 기록한다. marker가 없는 기존 원격 설정은 자동/수동 연결을 보류하고 설정창에 이전 주소와 빈 입력칸을 보여준다. 실제 Gateway를 사용하던 이전 버전 설정도 marker가 없다면 주소를 한 번 확인해야 한다. 기존 API key 파일을 읽거나 Gateway 인증으로 옮기지 않는다. 주소 확인 시 기존 실행 세션 포인터를 해제하고 공식 Gateway 로그인/기존 scoped 인증을 사용한다. 로컬은 marker 없이도 기존 profile 우선순위의 앱 소유 Gateway로 연결한다.

설정 파일은 같은 디렉터리의 임시 파일을 완성한 뒤 rename으로 교체한다. 실패 시 기존 파일과 메모리 연결을 유지하며 재시도를 허용한다. 설정 저장 중 identity 갱신은 해당 저장/연결 전환 완료를 기다리고 generation을 다시 확인하므로 옛 endpoint의 snapshot을 뒤에 저장하지 않는다. 활동 JSONL·기존 credential 파일·테마 저장소는 이 전환에서 수정하지 않는다.

## legacy#116 대화와 실행 제어

포크는 현재 선택을 IPC에서 확인하고 부모 runtime ID로 `session.branch`를 한 번 요청한다. 반환된 새 runtime/stored ID·history·info를 적용한 뒤 목록과 모델을 갱신한다. 실행/전환 중에는 포크·추가 제출을 막는다. 오류나 저장 실패는 이전 선택과 기록을 유지하고, 서버가 일부 정보만 반환하면 목록에서 생성 여부를 확인하도록 안내한다. 구버전 원격 서버의 branch 응답은 stored ID/history/info가 없어 자동 전환을 완료할 수 없다.

`gateway-conversation.ts`는 선택한 세션 하나를 다룬다. `session.create`의 `session_id`는 현재 프로세스 RPC 대상이고, `stored_session_id`는 저장 ID다. `session.resume`의 `info.stored_session_id`·`stored_session_id`·`session_key`·`resumed`를 읽고, 압축 후 `session.info.stored_session_id`도 반영한다. 저장 ID는 연결 대상·프로필과 함께 보관한다. 빈 새 세션은 최초 제출 전까지 저장 재개 대상으로 기록하지 않는다. 재개 오류에 새 세션을 만드는 fallback은 없다.

`session.status` 응답은 사람이 읽는 `output`이며 busy 판정에 문자열 파싱을 쓰지 않는다. 구조화된 실행 상태·진행 중 응답·대기 승인/질문은 `session.resume`의 `running`, `inflight`, `pending_approval`, `pending_clarify`에서 복원한다. 표시 history는 resume와 `session.history`의 서버 projection을 사용하며 모델 입력 history를 만들지 않는다. 서버가 전체 목록을 제공하므로 HTTP offset 페이지를 재해석하지 않는다.

`prompt.submit`에는 실행 세션 ID와 `text`만 전송한다. 화면 `runId`는 임시 표시 ID이며 RPC idempotency 키나 영구 turn ID가 아니다. `streaming/queued` 응답은 접수다. `message.delta/interim/complete`와 `tool.start/complete`를 표시하고, `message.complete.status`의 `complete/interrupted/error`를 구분한다. 서버 요청 거절과 timeout/단절의 접수 불확실 상태도 구분하고 자동 재전송하지 않는다. 재접속은 저장 ID로 상태를 다시 조회한다.

2026-10-17 정정: 원격 서버에서 기존 앱 계약과 live consumer의 차이를 확인했다. 기존 계약은 `approval.request` 이벤트 → `approval.respond(session_id, request_id, choice, all:false)` RPC의 `resolved` 결과이며, 질문은 `clarify.request` → `clarify.respond`였다. 이 기록과 이전 검증 결과는 구형 Gateway에 대한 호환 경로로 보존한다.

원격 서버의 `tui_gateway/server_requests.py`·`contracts/server_requests.py`에 맞춰 각 소켓에서 세션을 열기 전에 `client.capabilities {server_requests:true}`를 선언한다. 서버→클라이언트 `approval`·`clarify` 요청의 JSON-RPC 문자열 `id`는 승인 queue의 `request_id`와 별개다. 승인·질문은 기존 UI를 재사용하며, 응답은 서버 요청의 `id`로 `{choice, all:false}` 또는 `{answers}` JSON-RPC result를 보낸다. 지원하지 않는 요청은 고정된 오류로 거절하며 비밀 입력·GUI 제어 같은 새 기능을 지원한다고 해석하지 않는다. 2026-11-26 정정: v0.23.4의 `approval.kind`가 `access`·`network`이면 `path`·`access` 또는 `host`·`label`과 `risk`를 카드에 보여 주고, 대상이 없으면 `-32602`로 거절한다. `kind`가 없거나 알 수 없으면 명령 카드다. 이 두 종류의 카드는 공식처럼 턴 종료 뒤에 남기지 않고 아직 실행과 함께 정리한다.

서버 응답 프레임에는 별도 ACK가 없으므로 로컬 전송만으로 완료 처리하지 않는다. `session.events.since`의 `open_requests`에서 해당 요청이 끝났는지 확인하고, 단절·확인 실패는 접수 불확실로 유지하며 자동 재전송하지 않는다. `request.cancel`은 같은 세션의 같은 서버 요청 ID만 제거하고 실행 완료로 바꾸지 않는다. 재연결 시 지원을 다시 선언하고 `session.resume.open_requests`의 모든 승인·질문을 복원한다. 이 배열은 최신 서버의 권위 있는 대기 목록이며, 배열이 없는 구형 서버에서만 기존 `pending_approval`·`pending_clarify` 복원을 사용한다. 지원 선언을 모르는 구형 서버의 오류는 기존 흐름을 막지 않는다.

재연결된 질문의 `params.answers`는 다른 클라이언트 등에서 이미 확정한 답변이며 `null`은 건너뜀이다. 해당 값은 읽기 전용으로 표시하고 아직 답변하지 않은 질문만 입력·검증·전송한다. 서버는 마지막 응답의 나머지 답변을 기존 확정값과 합친다. 이미 확정된 값을 재입력하거나 덮어쓰지 않는다.

`session.interrupt`와 `session.steer`의 접수 응답은 실제 취소·모델 반영을 뜻하지 않는다. source·회귀 테스트와 원격 서버 인수를 구분하며.

## 역사 기록: 기존 HTTP prototype 계약

아래 원문 전체는 이전 구현의 조사·회귀 참고 자료다. HTTP-only·구현 금지·production 차단·대기 문구는 새 Gateway 구현에 적용하지 않는다. 과거 결과를 삭제하거나 Gateway 성공 증거로 재해석하지 않는다. 기존 실행 코드는 legacy#151에서 제거했고 아래 HTTP 계약은 현재 앱 consumer가 아니다.

# 전환 전 Agent Surface에서 사용하는 Hermes API 계약

이 클라이언트는 Hermes API 서버의 HTTP 표면만 사용한다. TUI Gateway
WebSocket, OpenAI Chat Completions, Responses API, ACP, Hermes Kanban,
browser-control, jobs/cron 관리 API는 사용하지 않는다.

## 검증 기준

- 대상 구현: 오피셜 `NousResearch/hermes-agent`
- 커밋: `057dcdf236` (2026-08-24, 로드맵 v4와 동일)
- 정본 파일: `gateway/platforms/api_server.py`
- 검증일: 2026-08-27 (`legacy#4`), 2026-09-04 (`legacy#77` source 재확인)
- 커스텀 stash 패치는 계약에 넣지 않는다.

## Production transport 판정

소스 정적 확인: 세 HTTP 후보를 여섯 축으로 비교한 결과, 위 Hermes
commit에는 full-mode production transport가 없다. 세부 판정은 아래 표와 source 근거에 정리한다.

과거 런타임 기록: 2026-08-30~31의 인증된 로컬 probe 결과는
병합하지 않은 과거 프로토타입 검증(legacy#71)
exact HEAD `d205d371049f742ddd408a596f89953307aba492`에 보존한다.

미확인: legacy#77 문서 HEAD에서는 live Hermes probe를 다시 실행하지 않았다.
현재 앱의 텍스트 경로는 계속 `input`, `session_id`, 선택적 `model`만
`POST /v1/runs`에 보내므로 prototype이지 canonical continuity가 검증된
production 경로가 아니다. frontend transcript 재구성, Hermes private patch,
approval 없는 silent fallback을 사용하지 않으며 legacy#67은 차단한다.

로드맵 §1 표면은 이 커밋에서 아래와 같이 실측됐다.

| 항목 | 오피셜 상태 | 이 클라이언트 |
|------|------------|----------------|
| `POST /v1/runs/{run_id}/steer` | 존재. `features.run_steer: true` | P7(F11). v0.1 미사용 |
| `image_url` / `input_image` content parts | `POST /api/sessions/{id}/chat`에서 지원 | P6(F9). `/v1/runs` 입력은 텍스트 중심 |
| `model_options` | `GET /api/model/options`, `features.model_options: true` | P2(F1) |
| `session_model_lock` | `POST /api/sessions/{id}/model` | P2(F1) |
| `session_fork` | `POST /api/sessions/{id}/fork` | P3(F7) |
| `session_chat` | 존재. 동기 에이전트 턴 (`features.session_chat: true`) | 평가 후보. streaming/control/approval 부재로 full-mode 탈락 |
| `session_chat_streaming` | 존재. 자체 SSE와 `run_id` (`features.session_chat_streaming: true`) | 평가 후보. API approval mapping 부재로 full-mode 탈락 |
| `GET /v1/skills` | 존재. `features.skills_api: true` | P5(F10) |
| 계정 사용량/크레딧 HTTP API | **없음** (`api_server` 라우트 0건) | F3 구현 금지 |

## 프로필을 인식하는 연결

로컬 연결은 기본적으로 `follow-active`를 사용한다. 해석기는 Hermes Desktop과
같은 우선순위를 따른다.

1. 공식 Desktop userData의 `active-profile.json`: 명시한 `HERMES_DESKTOP_USER_DATA_DIR` 또는 운영체제 기본 위치(Windows `%APPDATA%\Hermes`, macOS `~/Library/Application Support/Hermes`, Linux `${XDG_CONFIG_HOME:-~/.config}/Hermes`). 명시 override가 없고 현재 파일이 없을 때만 `<runtime-root>/desktop/user-data/active-profile.json`을 확인한다. 현재 파일의 선택이 `null`이면 과거 파일을 읽지 않고 2번으로 넘어간다;
2. `<runtime-root>/active_profile`;
3. 포인터가 없을 때 named profiles가 있는 홈은 로컬 클라이언트의 기존 대체값인 `charlotte`, named profiles가 없는 default-only 홈은 `default`.

선택된 프로필의 `.env`에서 `API_SERVER_HOST`, `API_SERVER_PORT`,
`API_SERVER_KEY`를 읽는다. host/port와 gateway key는 같은 profile에서
해석하며, key는 연결 요청 동안 메모리에서만 사용하고 renderer IPC, 앱 설정,
로그에 기록하지 않는다. 프로필을 바꾸면 다른 프로필의 session ID나 key를
재사용하지 않는다. 원격 모드는 명시적인 URL과 `safeStorage` 또는
`HERMES_API_KEY`를 사용한다.

인증은 `Authorization: Bearer <API_SERVER_KEY>`다. 이 gateway key는 Hermes
provider의 `auth.json`/OAuth 인증과 별개다. `features`의
`session_continuity_header` / `session_key_header` 값은 문자열이므로
boolean capability로 취급하지 않는다.

## 사전 확인

```text
GET /v1/capabilities
Authorization: Bearer <API_SERVER_KEY>
```

응답 `object`는 `hermes.api_server.capabilities`다. `runtime.tool_execution`은
`server`이고 `runtime.split_runtime`은 `false`다. 클라이언트는 로컬 런타임을
분리하는 모드를 제공하지 않는다.

v0.1 연결에 필수인 boolean 플래그:

- `run_submission`
- `run_status`
- `run_events_sse`
- `run_stop`
- `run_approval_response`
- `session_resources`

이후 기능은 같은 `features` 맵의 **optional** 키로 게이트한다. 키가 없거나
`true`가 아니면 UI를 숨기거나 비활성화한다. 새 IPC 채널을 만들지 않는다.

| 기능 | capability 키 | 엔드포인트 |
|------|----------------|------------|
| F1 모델 목록 | `model_options` | `GET /api/model/options` |
| F1 세션 모델 고정 | `session_model_lock` | `POST /api/sessions/{session_id}/model` |
| F7 세션 포크 | `session_fork` | `POST /api/sessions/{session_id}/fork` |
| F9 세션 첨부 | `session_chat` | `POST /api/sessions/{session_id}/chat` |
| F10 스킬 목록 | `skills_api` | `GET /v1/skills` |
| F11 스티어링 | `run_steer` | `POST /v1/runs/{run_id}/steer` |
| transport 평가 | `session_chat_streaming` | `POST /api/sessions/{session_id}/chat/stream` |

`features` 값은 boolean만 있는 것이 아니다. `session_continuity_header`처럼
문자열이거나 `browser_extension_control`처럼 객체일 수 있다. optional 게이트는
해당 키가 정확히 `true`일 때만 켠다.

## 세션 생명주기

```text
GET    /api/sessions
POST   /api/sessions
GET    /api/sessions/{session_id}
PATCH  /api/sessions/{session_id}
DELETE /api/sessions/{session_id}
GET    /api/sessions/{session_id}/messages
POST   /api/sessions/{session_id}/fork
POST   /api/sessions/{session_id}/chat
POST   /api/sessions/{session_id}/model
```

Hermes 세션 API가 트랜스크립트의 정본이며, 클라이언트는 별도의 트랜스크립트
데이터베이스를 만들지 않는다. 저장된 session ID에 대해 404가 반환되면
클라이언트는 새 세션 하나를 만든다.

### 세션 객체

래퍼는 `{"object":"hermes.session","session":{...}}`다. `session`의 안전한 필드:

`id`, `source`, `user_id`, `model`, `title`, `started_at`, `ended_at`,
`end_reason`, `message_count`, `tool_call_count`, `input_tokens`,
`output_tokens`, `cache_read_tokens`, `cache_write_tokens`,
`reasoning_tokens`, `estimated_cost_usd`, `actual_cost_usd`,
`api_call_count`, `parent_session_id`, `last_active`, `preview`,
`_lineage_root_id`, `pinned`, `archived`, `hidden`,
`has_system_prompt`, `has_model_config`

`input_tokens` / `output_tokens`는 **누적 사용량(accounting)** 이다.
멀티턴에서 이전 프롬프트가 다시 집계되고, truncation이 이 합계를
줄이지 않는다. 계정 잔여 크레딧도, 현재 컨텍스트 occupancy도 아니다.
F2 히어로 미터는 누적 사용량으로 표시하거나, occupancy %는 별도
current-context 지표가 있을 때만 쓴다. 클라이언트 세션 payload에는
`last_prompt_tokens`가 없다.

### 목록 · 생성 · 메시지

`GET /api/sessions`

- query: `limit`(기본 50, 최대 200), `offset`, `source`,
  `include_children`, `title`, `include_hidden`(title 필터와 함께만)
- 응답: `{object:"list", data, limit, offset, has_more}`

`POST /api/sessions` — 201

```json
{"id":"...","title":"...","model":"...","provider":"...","system_prompt":"..."}
```

본문은 생략 가능하다. v0.1은 빈 객체로 생성한다.

`GET /api/sessions/{session_id}/messages`

- query: `limit`(생략 시 기본 500, 최대 500), `offset`(기본 0),
  `order`=`oldest`|`latest`
- 기본(limit 생략)은 `latest` 페이지다.
- 응답: `{object:"list", session_id, data, pagination:{limit,offset,order,returned}}`
- 메시지 필드: `id`, `session_id`, `role`, `content`, `tool_call_id`,
  `tool_calls`, `tool_name`, `timestamp`, `token_count`, `finish_reason`,
  `reasoning`, `reasoning_content`, `display_kind`

F4 로드모어는 이 pagination을 사용한다.

`PATCH /api/sessions/{session_id}` 허용 필드: `title`, `end_reason`,
`pinned`, `archived`, `hidden`, `unread`.

### 포크 · 모델 고정 · 세션 챗

`POST /api/sessions/{session_id}/fork` — 201

```json
{"id":"...","title":"..."}
```

원본 세션은 `end_reason=branched`로 종료되고, 자식은 `parent_session_id`를
가진다. 트랜스크립트를 복사한다.

`POST /api/sessions/{session_id}/model`

```json
{"model":"...","provider":"...","model_options":{}}
```

서버는 `require_model_lock`을 강제한다. 라우팅할 수 없으면 409
`model_lock_unavailable`. 성공 시
`{"object":"hermes.session.model_lock","session_id","runtime"}`.

`POST /api/sessions/{session_id}/chat` — 동기 에이전트 턴 (F9)

```json
{"message": "... 또는 content parts ..."}
```

`message` 또는 `input`을 받는다. 이미지 파트 타입은 `image_url`과
`input_image`다. URL은 `http(s)` 또는 `data:image/...`만 허용한다.
`file` / `input_file`은 400 `unsupported_content_type`이다.

성공 응답은 `hermes.session.chat.completion`이다. 접수한 메시지로
**에이전트 한 턴을 실행**하며, append-only 메시지 API가 아니다.

동기 `/chat` 응답에는 `run_id`가 없으므로 같은 사용자 메시지를
`/v1/runs`에 다시 제출하면 안 된다. 동기 경로 자체는 run-scoped SSE,
stop/steer, API approval response를 제공하지 않는다.

`/chat`과 `/chat/stream`은
`get_messages_as_conversation(session_id)`를 기본 옵션으로 호출한다.
active exact-session rows는 읽지만 canonical gateway resume처럼 compression
tip, ancestor lineage, alternation repair를 요청하지 않는다. history read
오류가 빈 history로 바뀔 수 있으므로 이 경로를 CLI/Desktop resume와
동등하다고 간주하지 않는다.

F9 멀티모달 턴은 둘 중 하나다.

- 해당 턴의 실행 경로를 `/chat`로만 쓴다 (Runs 스트리밍·승인 UI 없음)
- `/v1/runs`가 이미지 parts를 받을 때까지 F9를 미룬다

`POST /api/sessions/{session_id}/chat/stream` (`session_chat_streaming`)는
`_run_agent` SSE 래퍼다. 자체 `run_id`와 SSE를 만들고 agent 생성 뒤
`_active_run_agents`에 등록하므로 Runs stop/steer route가 같은 agent를 찾을
수 있다. 등록 전 race가 있으며 이 stream의 queue는 Runs API의
`_run_streams`와 별개다.

이 handler에는 Runs submit의 `_run_approval_sessions` 설정과
`register_gateway_notify` 호출이 없다. approval-required 도구를 조용히
degrade하는 full-mode 기본값으로 사용하지 않는다. client disconnect는 live
run을 interrupt하므로 reconnect 가능한 Runs event buffer로도 간주하지 않는다.

stable media reference, restart 원본 readback, follow-up vision,
archive/fork/delete를 포함한 attachment lifecycle은 legacy#68의
`not_verified/deferred` 계약이다. `image_url`을 한 번 받는 것만으로 이 gate를
통과하지 않는다.

## 실행 생명주기

정확히 한 번만 제출한다.

```http
POST /v1/runs
Authorization: Bearer <API_SERVER_KEY>
Content-Type: application/json

{"input":"...","session_id":"...","model":"..."}
```

- 필수: `input` (비어 있으면 400)
- 선택: `session_id`, `model`, `instructions`, `conversation_history`,
  `previous_response_id`
- `input`이 문자열이면 그대로 사용자 메시지다. 배열이면 마지막 원소의
  `content`를 사용자 메시지로 쓴다. **이미지 parts는 이 경로의 계약이 아니다.**
- `session_id`만 지정해도 SessionDB history를 자동으로 읽지 않는다.
  `conversation_history`, `previous_response_id`, 또는 multi-message input을
  명시해야 history가 생긴다.
- 내부 durable-turn lease 재로드가 개입하는 조건부 예외는 외부 client가
  의존할 수 있는 일반 resume 계약이 아니다.
- 성공: **HTTP 202** `{"run_id":"run_...","status":"started"}`
- 응답의 `status: "started"`는 접수 확인이다. 이후 폴링 상태와 값이 다르다.

클라이언트는 즉시 이벤트 스트림을 구독하고, 필요하면 상태를 폴링한다.

```text
GET /v1/runs/{run_id}/events
GET /v1/runs/{run_id}
```

`GET /v1/runs/{run_id}` 본문:

```json
{
  "object": "hermes.run",
  "run_id": "run_...",
  "status": "queued|running|waiting_for_approval|stopping|completed|failed|cancelled",
  "created_at": 0,
  "updated_at": 0,
  "session_id": "...",
  "model": "...",
  "last_event": "...",
  "output": "...",
  "error": "...",
  "usage": {"input_tokens": 0, "output_tokens": 0, "total_tokens": 0}
}
```

없는 run은 404 `run_not_found`.

Runs API SSE 메시지는 `data:` 필드 안에 JSON을 담는다. `_sse_frame`은
기본적으로 `event:` 줄을 붙이지 않는다. 클라이언트는 SSE의 `event:` 필드가
채워져 있다고 가정하지 않는다. 30초 무이벤트 시 `: keepalive` 주석이 오며
무시한다. 스트림 종료 시 `: stream closed` 주석 후 연결이 닫힌다.

네트워크 오류 뒤에 클라이언트가 `POST /v1/runs`를 자동으로 다시 제출해서는
안 된다. 이벤트 스트림이 끊기면 기존 `run_id`를 유지하고 관찰·상태 조회를
재시도하며, 중간 활동 이벤트가 누락될 수 있음을 명시적으로 알린다.

종료 상태는 다음과 같다.

- `completed` — `output`, `usage`. 미전달 steer가 있으면 `pending_steer`
- `failed` — `error`
- `cancelled`

## 실행 제어

```text
POST /v1/runs/{run_id}/stop
POST /v1/runs/{run_id}/approval
POST /v1/runs/{run_id}/steer
```

중단: 본문은 빈 객체여도 된다. 응답 `{"run_id","status":"stopping"}`.
이는 접수 상태다. cooperative interrupt 결과는 `cancelled`, `completed`,
`failed` 중 하나일 수 있으므로 SSE terminal event와 poll status를 함께
읽는다. 과거 legacy#66 control probe는 session chat stream만 측정했고 독립 effect를
관찰하지 못했다. Runs 자체 stop/steer live effect는 아직 확인하지 못했다.

승인:

```json
{"choice":"once|session|always|deny","all":false}
```

서버는 `approve`/`allow`를 `once`로 별칭한다. 클라이언트가 보내는 값은
정확히 `once`, `session`, `always`, `deny`다. `all` 또는 `resolve_all`은
대기 중 승인을 한꺼번에 처리한다. 대기 승인이 없으면 409.

스티어링 (F11, `run_steer`):

```json
{"input":"..."}
```

`input` / `message` / `text` 중 하나. run 상태가 `running`이 아니면 409
`run_not_accepting_steer`. 성공:
`{"object":"hermes.run.steer","run_id","accepted":true}`.
SSE에 `run.steered`가 실린다.

v0.1은 질의 명확화(`clarification`), 비밀값(`secret`), 권한 상승(`sudo`),
하위 에이전트 UI, 임의의 작업(`action`) 유형을 지원한다고 주장하지 않는다.
서버가 `subagent.start` / `subagent.complete`를 내보내더라도 활동 로그 외의
전용 UI는 P4 이전에는 다루지 않는다.

## 모델 목록 · 스킬

`GET /api/model/options` (F1)

- query: `refresh=true`이면 카탈로그를 다시 가져온다.
- 응답: `{providers: [...], model, provider}`
- `providers` 행은 slug, models, 인증/가격/capability 힌트를 포함할 수 있다.
- 가상 별칭(`hermes-agent` 등 `/v1/models`의 기본 id)을 세션 모델로 고정하면
  서버가 이를 실제 모델 id로 취급하지 않는다.

`GET /v1/skills` (F10)

```json
{"object":"list","data":[{"name":"...","description":"...","category":"..."}]}
```

비활성 스킬은 빠진다. 스킬 호출 자체는 채팅 입력의 슬래시 명령으로 보내며
별도 invoke HTTP API는 없다.

`GET /v1/toolsets`는 오피셜에 있다. 현재 로드맵 기능은 사용하지 않는다.

## 이벤트 매핑

JSON `event` 필드 기준이다.

```text
message.delta          -> conversation.delta
tool.started           -> activity.started          (tool, preview)
tool.completed         -> activity.completed        (tool, duration, error)
approval.request       -> action.required           (choices, command은 서버 측 적색)
approval.responded     -> action.resolved           (choice, resolved)
run.completed          -> run.completed             (output, usage, pending_steer?)
run.failed             -> run.failed
run.cancelled          -> run.cancelled
run.steered            -> diagnostic / 활동 기록     (F11)
reasoning.available    -> diagnostic only; never user-facing text
subagent.start|complete -> 활동 로그 후보 (채팅 인라인 아님)
```

`/api/sessions/{session_id}/chat/stream`은 위 Runs event contract와 별개로
`run.started`, `message.started`, `assistant.delta`, `assistant.completed`,
`tool.progress`, `tool.started`, `tool.completed`, `tool.failed`,
`run.completed`, `error`, `done`을 낼 수 있다. `done`은 outcome이 없는
stream sentinel이다. success는 `run.completed`와 poll `completed`를 함께
남기지만 cancel/failure는 각각 poll `cancelled`/`failed`와 `done`으로
끝나므로 결과는 poll status로 확인한다. cancel/failure의 live reconciliation은
아직 확인하지 못했다. 이 endpoint의 `run_id`는 control registry 식별자이며 Runs
event queue 공유를 뜻하지 않는다.

현재 Runs API의 도구 생명주기 이벤트는 안정적인 도구 호출(`tool-call`) 상관관계 ID를
제공하지 않는다. 따라서 활동 UI는 동시에 실행되는 도구 호출을 완벽하게
짝지을 수 있는 것처럼 보이게 하지 않고, 누적 기록과 시간순 표시를 사용한다.

클라이언트가 모르는 `event` 값은 버려도 되지만 스트림을 끊지 않는다.

## 변경 이력 (`legacy#4`)

이전 계약 대비 오피셜 `057dcdf236`에서 확인한 불일치와 보완:

1. `POST /v1/runs` 성공 코드는 200이 아니라 **202**이며, 본문 `status`는
   `"started"`다. 폴링 `status` (`queued`/`running`/…)와 혼동하지 않는다.
2. `GET /v1/runs/{run_id}`와 `GET /api/sessions` 목록이 빠져 있었다.
3. 세션 토큰 필드·메시지 pagination·fork/model lock/session chat가 빠져 있었다.
4. 로드맵 §1 표면(`run_steer`, `model_options`, `session_model_lock`,
   `session_fork`, `skills_api`, 이미지 parts)은 오피셜에 존재한다. 계정
   사용량 HTTP API는 없다.
5. `/v1/runs`의 `input`은 텍스트 중심이다. `POST /api/sessions/{id}/chat`는
   이미지 parts를 받는 **실행 경로**다. 같은 턴을 `/chat` 다음에
   `/v1/runs`로 다시 제출하지 않는다.
6. SSE는 `run.steered`, `subagent.start`, `subagent.complete`를 추가로 낼 수
   있다. v0.1 매핑 표에는 없었지만 수신 시 무시해도 된다.
7. `features`는 boolean-only가 아니다. capability 협상(`legacy#5`)은 `=== true`
   검사로 optional 키를 게이트해야 한다.
8. 세션 `input_tokens` / `output_tokens`는 누적 사용량이다. F2 occupancy
   미터의 근거가 아니다.
9. `/api/sessions/{session_id}/chat/stream`은 자체 `run_id`와 control
   registry를 갖지만 Runs approval callback/mapping은 없다. Issue legacy#66 판정은
   `no full-mode transport`이며 legacy#67을 차단한다.

현재 Gateway 이름 변경은 session.title에 선택한 runtime session_id와 trim된 1~120자 title을 보내고 pending:false 확인 뒤 세션 목록·현재 표시를 갱신한다. pending/실패는 완료로 표시하지 않으며 연결·선택 전환 뒤 늦은 결과는 폐기한다.

현재 Gateway 숨김·복원은 session.set_hidden에 선택한 runtime session_id와 hidden을 보내 hidden/session_key를 확인한다. 숨김 성공 뒤 새 draft로 전환한다. session.list(include_hidden:true)는 숨긴 세션과 일반 세션을 함께 반환하며 개별 hidden 필드가 없으므로 UI도 "숨긴 세션 포함"으로 표시한다. 구버전 원격 서버는 set_hidden에 -32601을 반환하며 미지원 안내를 유지한다.

현재 Gateway 영구 삭제는 확인된 현재 저장 세션만 대상으로 한다. session.delete는 live registry에 등록된 세션을 4023으로 거부하므로 먼저 session.close(runtime ID)를 호출한 뒤 session.delete(stored ID, profile)의 deleted ID를 확인한다. 삭제 전 재시작 포인터 저장 실패는 중단하고, 삭제 실패는 원래 세션 재개를 시도하며 성공 뒤 기본 목록의 첫 세션 또는 새 draft로 전환한다. 앱은 transcript/첨부 경로를 직접 정리하지 않는다.

## 알려진 경계: REST 보고값과 런타임 적용의 불일치

MCP `enabled` 문자열 형태, 스킬 `skills.disabled` 문자열 형태와 토글 덮어쓰기,
`platform_disabled` 미조회, `/api/mcp/servers`의 per-item 방어 부재와 `tools` 형태 미검사
등 Gateway REST가 보고하는 값과 에이전트 런타임이 실제 적용하는 상태가 갈리는 지점은
[gateway-rest-runtime-divergence](gateway-rest-runtime-divergence.md)(legacy#174)에 기록한다.
UI는 이 값들을 "서버 설정 상태"로 단정하지 않고 Gateway REST의 보고값으로 취급한다.


## 관리 요청의 상태 경계

관리 응답은 Gateway 객체·주소·프로필뿐 아니라 연결 세대를 확인한다. 같은 객체와 URL로 재연결한 뒤 도착한 이전 응답은 현재 화면에 적용하지 않는다. renderer 관리 패널도 세대가 바뀌면 폐기한다. 관리 대상 profileId와 서버가 세션 정보로 보고한 serverProfile을 구분하고 두 프로필 모두 이름 변경·삭제에서 보호한다.

main이 전달하는 managementBlockReason은 백그라운드 실행, 재개 실패·불확실 상태와 진행 중인 설정 변경을 포함한다. 기본 목록 조회는 실행 중에도 가능하며, 프로필 공유 효과가 불명확한 설정 변경은 보수적으로 제한한다. 세션 stop·승인·clarify와 로그인 취소에는 이 관리 잠금을 적용하지 않는다. 예약 작업은 확인된 관리 profileId를 필수로 전달하고 세션 실행과 별도로 처리한다.

model.options의 성공은 supported, -32601은 unsupported, 확인되지 않은 상태는 unknown이다. 시간 초과·인증·일시 서버 오류는 호출 오류로 남기고 지원 상태를 false로 바꾸지 않는다. model:refresh IPC로 현재 세션의 목록을 명시적으로 다시 조회할 수 있다. 이 경로는 모델 변경이나 실패한 mutation 재전송이 아니다.

예약 실행의 HTTP 409는 claim 충돌뿐 아니라 일부 provider의 paused 작업 강제 실행 미지원일 수도 있다. conflict로 전달하며 실행 중·완료로 단정하지 않는다. 연결 세대가 바뀐 뒤 도착한 409와 응답 미수신은 outcomeUnknown으로 처리하고 자동 재실행하지 않는다. 목록 조회 404도 API 미지원 확정이 아니다. 일정 등록·수동 실행 결과·scheduler 가동 여부의 구분과 기존 장기 trigger timeout을 유지한다.

## 공식 이벤트 표시

v0.22.2의 reasoning.delta/available는 답변과 분리된 기본 접힘 추론으로 표시하며 공식 history의 표시 override·읽을 수 있는 추론 필드를 복원한다. 일반 thinking.delta spinner는 transcript에 넣지 않고 같은 버전 Desktop이 인식하는 provider 대기 설명만 상태 줄에 표시한다. status·tool.generating은 공식 종료 또는 후속 응답/도구 경계에서 해제한다.

정정: 이 안정판의 _status_update(sid, "ready") 실제 출력은 kind=status/text=ready다. Desktop consumer의 kind=ready 기대와 다르므로 앱은 정확한 실제 조합과 명시적 ready/compacted를 종료로 소비한다.

subagent 이벤트는 공식 ID·부모·위임·terminal 상태를 기존 surface snapshot에 투영한다. 부모 턴 종료는 자식 성공으로 바꾸지 않으며 뒤늦은 자식 완료를 수신한다. session:progress-refresh IPC는 현재 저장 ID/주소/프로필/연결 세대에 묶인 subagent.list 읽기 전용 조회다. 변경된 자식을 오래된 roster로 덮지 않으며 새 자식 제어·지속 event store는 만들지 않는다. notification.show/clear는 key 교체·수명·서버/세션 범위를 보존한다.

## 공식 되돌리기·마지막 답변 재생성

`session:undo`는 현재 선택 대상과 세대에 묶인 `session.undo(intent:undo)`를 호출하고 공식 history를 다시 읽는다. 접수 뒤 readback 실패는 결과 불확실이며 자동 undo 재전송을 하지 않는다. 실행된 외부 작업의 취소가 아니다.

`session:regenerate-last`는 fresh history의 마지막 user durable row ID와 원문을 확인하고 native 확인 후 재대조한다. 확인 가능한 이미지 참조는 공식 image.attach로 준비하고 파일·skill_invocation 참조는 공식 원문 경로를 따른다. prompt.submit에 truncate_before_row_id·명시적 확인·survivor row IDs를 한 번 보내고 반환 user_row_id/remap 및 후속 history로 표시를 맞춘다. 자체 ordinal·excerpt로 대상을 추정하지 않는다. 접수 전에 도착한 stream을 보존한다.

4018은 history 조회 복구 후 새 확인을 요구하며 자동 재제출하지 않는다. opaque 첨부·steer·대상이 확인되지 않는 이력은 원본 유지로 거절한다. 연결 세대/선택/소유권 변경과 불확실 접수는 재전송을 막는다. 깊은 이력 편집과 CLI retry는 이 경로의 의미가 아니다.

## 공식 수동 압축

session:compress IPC는 현재 선택 대상과 세대에 묶인 session.compress/focus_topic을 한 번 호출한다. 이 RPC에만 공식 Desktop의 660,000ms timeout을 적용한다. 중복 요청과 같은 세션의 전송·이력 변경을 막고 기존 소유권 검사를 재사용한다. 공식 info/messages와 summary를 소비하며 더 새 실시간 info·압축 뒤 시작된 새 턴을 늦은 반환값으로 덮지 않는다.

pending은 종료 신호와 공식 history 조회를 기다리며 상세 결과가 없는 종료를 성공 요약으로 만들지 않는다. timeout·응답 유실·끊김은 자동 재압축하지 않는다. 잠금·중단·no-op·접수 불확실을 구분한다. 정정: 최상위 compressed/aborted=false여도 summary.refused_would_grow=true면 공식 원본 보존 거절로 표시한다. 실제 종료의 status/ready 조합은 공식 이벤트 표시 helper를 재사용한다. 서버 압축 정책·요약은 앱이 구현하지 않는다.

압축의 ready/status-ready/compacted 종료는 이번 압축의 시작 또는 신선한 알려진 압축 재개 snapshot과 연관된 경우에만 수락한다. 후속 턴 종료의 압축 이력 확인은 하나의 공식 history 조회로 처리한다. 재연결 표식은 기존 connectionScope 안의 메모리에만 유지한다. 앱 종료 확인도 진행 중/결과 미확인 압축의 세션과 identity를 받기 전 복원 표식을 집계하며 답변 runId를 합성하지 않는다. 압축 결과 확인이 남아 있으면 재연결 중에도 외부 활성 프로필 변경으로 연결을 교체하거나 포크하지 않는다. 같은 대상 재접속은 허용하며 재개 거절만으로 압축 종료를 추정하지 않는다.

## 채택한 세션 명령

`session:command`는 선택 세션·주소·프로필·연결 세대가 일치하는 reasoning, fast, undo, retry, compress/compact만 처리한다. `/reasoning` 조회·강도 변경과 `/fast` 변경은 공식 config.get/set을 사용한다. 빈 `/fast`의 toggle·on/off/ultra·auto/cold 판단은 서버가 한다. 명령 변경 응답·config.get 조회값·session.info 실행 보고는 별도 증거로 보존한다.

`/undo [N]`·`/retry`는 공식 Desktop의 slash.exec 경로를 한 번 사용한다. 이 안정판 backend는 두 pending-input 명령을 worker 없이 command.dispatch로 직접 전달한다. undo의 prefill은 원문을 입력창에 복원하고 자동 전송하지 않는다. retry의 send는 공식 되감기 결과로 반환한 입력만 한 번 제출한다. exec는 출력으로만 표시하며 command.dispatch fallback·자체 undo+resend·Desktop 재생성 버튼으로 치환하지 않는다. 명령 이후 공식 history를 읽고 응답 유실·접수 후 readback 실패는 불확실 상태로 유지하며 자동 반복하지 않는다. 첨부 재구성 거절 4018도 우회하지 않는다.

압축 명령은 수동 압축 전용 RPC·timeout·상태 투영을 재사용한다. 전역 옵션, 채택하지 않은 명령, 미완성 입력, 실행 중 명령과 명령에 섞인 작성 중 첨부는 입력을 보존하고 제한을 안내한다. 스킬은 기존 catalog 검증·command.dispatch를 유지한다. 세션/연결 전환은 작성창의 명령 대기를 분리하며 늦은 결과·prefill·finally가 새 대상을 덮거나 잠금을 해제하지 않는다.

정정: v0.22.2 `_set_reasoning`의 표시 단어는 scope 확인 전에 공유 display 설정을 쓰므로 이번 세션 범위에서는 거절한다. `_cfg_get_fast`는 auto/cold를 normal로 반환하지만 변경 응답과 session.info는 실제 tier를 보고한다. `/fast status`는 공식 `_set_fast`의 변경 없는 status 분기로 읽고, 서로 다른 반환값을 임의로 합치지 않는다.
