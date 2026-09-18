# Gateway REST와 에이전트 런타임의 설정 해석 불일치

이슈: [#174](https://github.com/earlydreamer/kawaii-agent-desktop/issues/174) (parent #125)
기록 기준: 설치된 공식 Hermes source `057dcdf` 정적 확인, 이슈 등록 2026-09-09 · 문서화 2026-09-18

이 문서는 앱의 **알려진 경계**다. Gateway REST가 보고하는 설정 상태와 에이전트 런타임이
실제 적용하는 상태가 갈리는 지점을 모은다. 서버 쪽 해석 차이는 이 앱 저장소의 수정만으로
해결되지 않으며, 사적 Hermes patch·upstream 게시·서버 코드 수정은 범위 밖이다.

## 공통 취급 규칙

- UI는 값을 "서버 설정 상태"로 단정하지 않는다. **Gateway REST가 보고하는 값이며 에이전트가
  적용하는 상태와 다를 수 있다**는 취지로 표시한다. 실제 문구 수정은 별도 Issue에서 한다.
- REST 응답에서 원본 형태가 사라진 값은 응답만으로 복원할 수 없다. `tools`처럼 형태가
  응답에 남는 경우의 검증·안내는 앱에서 개선할 수 있다.

## 확인된 불일치

### 1. MCP `enabled`의 문자열 형태

- REST: `hermes_cli/web_server.py:13648` — `"enabled": cfg.get("enabled", True) is not False`.
  불리언 `False` 싱글턴만 꺼짐으로 본다.
- 런타임: `tools/mcp_tool.py:7518`, `:7589` — `_parse_boolish(cfg.get("enabled", True),
  default=True)`. `_parse_boolish`(`:6622`)는 `"false"`, `"0"`, `"no"`, `"off"` 문자열도
  꺼짐으로 본다.
- 결과: `enabled: "false"`인 서버는 에이전트가 띄우지 않는데 `GET /api/mcp/servers`는
  `enabled: true`로 보고한다. 앱은 "켜짐"으로 표시한다.
- 이 형태가 실존한다는 근거: `hermes_cli/mcp_config.py:734-737`의 `hermes mcp list`가
  문자열 `enabled`를 명시적으로 파싱한다.

### 2. 스킬 `skills.disabled`의 문자열 형태

- REST: `hermes_cli/skills_config.py:27` `_normalize_skill_names` — 문자열이면 `[values]`로
  감싼다. 즉 `'["a","b"]'`를 **이름 하나**로 본다.
- 런타임: `agent/skill_utils.py:475` `parse_config_string_list` — `[`로 시작하면
  `ast.literal_eval`로 **리스트로 파싱**한다.
- 그 함수 docstring이 직접 밝힌다: `hermes config set`과 JSON 모드 편집기 저장이 리스트를
  따옴표 JSON 문자열로 저장하며, 이를 이름 하나로 취급하면 "a curated disabled list
  silently filter nothing (#86661)".
- `skills_config.py:27`의 docstring은 `agent.skill_utils._normalize_string_set`를
  미러한다고 적었으나 사실이 아니다.
- 결과: 이 형태에서 에이전트가 로드하지 않는 스킬을 앱이 "켜짐"으로 표시한다.

### 3. 스킬 토글이 위 상태를 덮어씀

- `hermes_cli/skills_config.py`의 `save_disabled_skills`는 `config["skills"]["disabled"]
  = sorted(disabled)`로 재기록한다.
- 위 2의 상태에서 아무 스킬이나 토글하면 JSON 블롭이 이름 하나짜리 리스트 항목으로 저장되고,
  런타임은 그것을 쓰레기 이름 하나로 읽는다. **원래 꺼져 있던 스킬들이 런타임에서
  활성화된다.**

### 4. `platform_disabled`를 REST가 보지 않음

- REST: `hermes_cli/web_routers/skills.py:443`, `:473` — `get_disabled_skills(config)`를
  platform 인자 없이 호출한다. `skills_config.py`의 해당 함수는 `platform is None`이면
  글로벌 목록만 돌려준다.
- 런타임: `agent/skill_utils.py:437` `get_disabled_skill_names` —
  `HERMES_PLATFORM`·`HERMES_SESSION_PLATFORM`에서 platform을 해석해 platform 목록을
  합친다.
- 결과: `platform_disabled`로 꺼진 스킬을 앱이 "켜짐"으로 표시하며, 토글은 글로벌 목록만
  건드리므로 **UI로는 실제 상태에 도달할 수 없다**.

### 5. `GET /api/mcp/servers`의 per-item 방어 부재

- `hermes_cli/web_routers/mcp.py:61-75` — `_mcp_server_summary`를 리스트 컴프리헨션으로
  돌리며 항목별 예외 처리가 없다. 엔트리 하나가 dict가 아니면 `cfg.get(...)`이
  AttributeError를 내고 **목록 전체가 500**이 된다. 같은 파일의 PUT 경로(`:394-395`)는
  이 경우를 400으로 명시 처리한다.

### 6. `PUT /api/mcp/servers`가 `tools` 형태를 검사하지 않음

- `hermes_cli/web_models.py`의 `MCPServersReplace.servers`는 `Dict[str, Dict[str, Any]]`다.
- `hermes_cli/mcp_config.py:120-150` `_replace_mcp_servers`는 엔트리가 dict인지만 확인하고
  `validate_mcp_server_entry`에 넘긴다.
- `hermes_cli/mcp_security.py:121` `validate_mcp_server_entry`는 command/args/env의 IOC만
  본다. `tools` 키를 읽지 않는다.
- 결과: 공식 Desktop의 mcp.json 편집기로 `tools: ["a","b"]`(매핑이 아닌 배열)를 저장할 수
  있고, 런타임 `tools/mcp_tool.py:6805-6806`은 list에 `.get`을 호출해 AttributeError를
  낸다. `_discover_all`의 `return_exceptions=True`가 삼켜 **그 서버는 도구를 0개
  등록한다**.

## 노출도 기록

2026-09-09 기준 로컬 프로필 8개를 형태만 검사한 결과 `mcp_servers.*.enabled` 문자열 0건,
`skills.disabled` 문자열 0건, `skills.platform_disabled` 0건이다. 이 수치는 당시 형태 검사
기록이며 현재 프로필의 노출도는 재확인하지 않았다. 해당 형태는 `hermes config set`이나
대시보드 JSON 편집기 사용 시 실제가 된다.

## 후속 범위

- 앱 UI의 "서버 설정 상태" 단정 문구를 위 취급 규칙으로 바꾸는 수정은 별도 Issue에서 한다.
- 서버 쪽 해석 통일(REST와 런타임의 파서 일치)은 Hermes upstream 범위다 — 이 저장소에서
  추진하지 않는다.
