## 연결된 작업

- Closes #

## 변경 요약

<!-- 이 PR이 무엇을 바꾸고 왜 필요한지 적습니다. 의존 밴드 PR이면 포함 Issue를 모두 적습니다. -->

## 위험도

- [ ] `risk:low`
- [ ] `risk:med`
- [ ] `risk:high` — IPC, persistence, API 계약, build/workflow 또는 보호 규칙 변경

## 완료 조건

<!-- 연결 Issue의 완료 조건을 복사하고, 구현 에이전트가 충족 여부를 확인합니다. -->

- [ ]

## 검증

- [ ] `npm run typecheck`
- [ ] `npm test`
- [ ] `npm run package`
- [ ] 필요한 경우 사용자가 보는 UI/런타임을 확인함

## Agent review record

- Self-review: 완료 조건, 전체 diff, 보안 경계, 테스트·오류 경로를 확인함
- Adversarial verifier: 구현과 분리된 fresh context에서 현재 HEAD를 검증함
- Blocking findings: `0`
- Gate comment: 최종 원격 HEAD에 대해 `hermes-agent-gate:v1` marker를 PR comment로 남김

> 새 커밋이 생기면 위 검증 기록과 gate marker를 폐기하고, 새 HEAD에서 self-review와 adversarial verification을 다시 수행합니다.
