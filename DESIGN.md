# Kawaii Agent 디자인 시스템

Hermes 에이전트를 위한 캐릭터형 데스크톱 표면의 디자인 정본.
코드와 이 문서가 충돌하면 실행 동작을 먼저 확인하고, 코드가 의도의 올바른 진화라면 이 문서를 갱신한다.

문서 버전: **v4**. v3 색·타이포·히어로·크롬 토큰은 유지한다. v4는 UX 재설계(#301)의 구현 PR이 자기 범위의 절을 하나씩 갱신한다.

## 0. 제품 정의

- 사람: 데스크톱 앞에서 Hermes(샬럿)에게 일을 시키고 지켜보는 사용자. 터미널 없이 에이전트 활동을 한눈에 보고 싶어 한다.
- 일: 말 걸기(입력·전송), 활동 보기(상태·피드), 허용/거부(승인).
- 느낌: 옆에 살아있는 동료. 캐릭터가 주인공, 크롬은 조용한 도구.

### 기능 목록 (v0.1)

| # | 기능 | 위치 |
|---|---|---|
| F1 | 캐릭터 상태 표시 (idle/thinking/speaking/working/awaiting-action/error) | 히어로 캐릭터 PNG |
| F2 | 연결 상태 표시 (연결됨/연결 중/연결 필요) | 히어로 메타 |
| F3 | 대화 스트리밍 + 최근 20개 (내부 스크롤) | 대화 패널 |
| F4 | 메시지 전송, 실행 중 입력 잠금 + 중단 | 컴포저 |
| F5 | 도구 활동 피드 (누적, 별도 창, 내부 스크롤) | activity 창 |
| F6 | 승인 요청 (별도 창, auto 표시, 내부 스크롤) | action 창 |
| F7 | 연결 설정 + 화면 모드 (라이트/다크) | 설정 모달 |
| F8 | 활동 창 열기 (카운트 + 1) | 컴포저 활동 버튼 |
| F9 | 창 닫기→트레이 숨김, 트레이 복원 | 헤더 ✕ / 트레이 |

### 화면 흐름

- 시작: 연결 안 됨 → 메타 "연결 필요", 빈 상태 CTA(설정). 연결 중 → 점 펄스. 연결됨 → profile · 주소.
- 전송 → thinking → 스트리밍 speaking → 도구 working(궤도 입자) → 승인 awaiting(앰버 링) + action 창 auto → 해결 → working → 완료 idle / 실패 error(1회 우지) + 배너.
- 설정 ⚙ → 모달(레이아웃 불변, Escape/배경 클릭 닫기). 활동 버튼 → activity 창. ✕ → 숨김(트레이 유지). 트레이 아이콘 더블클릭은 캐릭터 창(분리 중에는 대화 창)을 열고 포커스를 준다. 이미 열린 창은 숨기지 않는다. 기존 창 열기 메뉴도 유지한다.

## 1. 디자인 방향

- 샬럿 포인트 컬러 = **Very Peri 계열(#6667AB)**. 사용자 지향. 라이트 기본, 다크 옵션.
- 콘텐츠가 주인공: 캐릭터 PNG가 히어로, 크롬은 무채색 계열.
- 액센트는 인터랙티브(전송/CTA/포커스)에만. 버블 채움 금지.
- 상태는 캐릭터 PNG 표정 + 오라/링/입자로 전달.

### Signature: 살아있는 캐릭터

- 샬럿 치비 이모트 PNG(프로필 `assets/emotes/charlotte/`에서 가져옴), 상태별 표정 스왑.
- 뒤에 페리윙클 오라(blob 2개 blur) + 글로우, 12~15s 유화 호흡.
- 바닥 타원 그림자, 6s 미세 부양. working은 궤도 입자 3개, awaiting은 앰버 링 펄스.

## 2. 토큰 — APCA(WCAG 3.0) 검증값

`src/renderer.css`의 `:root`(라이트) / `:root[data-theme="dark"]`(다크)가 정본.
색 선택 이유: 어두운 단일 톤이 화면을 먹는 실패를 반복 → 라이트 기본 + APCA로 대비 보증.

### 라이트

```css
--canvas: #FAFAFD;  --surface-1: #F1F1F8;  --surface-2: #E9E9F3;  --surface-3: #FFFFFF;
--ink-1: #1A1A28;   --ink-2: #45465C;      --ink-3: #63646F;
--accent: #6667AB;  --accent-text: #4C4EA3;  --accent-fill: #5A5CB4;  --accent-tint: #ECEDF9;
--success: #26784E; --warn: #8C641E;       --error: #B23A3A;
--bubble-ai: #F2F2F8;  --bubble-user: #E7E8F6;
```

### 다크

```css
--canvas: #1A1B26;  --surface-1: #222330;  --surface-2: #2A2B3C;  --surface-3: #34354A;
--ink-1: #F2F2FA;   --ink-2: #C2C3D8;      --ink-3: #A7A9C4;
--accent: #9C9EE4;  --accent-text: #B4B6F2;  --accent-fill: #6567C4;  --accent-fill-hover: #7678D4;  --accent-tint: #2C2D46;
--on-accent: #FFFFFF;  --on-error: #10111C;  --on-warn: #10111C;
--success: #56CE8F; --warn: #E4B15E;       --error: #FFA0A4;
--bubble-ai: #242534;  --bubble-user: #2E2F45;
```

### APCA 검증 결과 (apca-w3 0.1.9, 최소 기준: 본문 75 / 보조 60 / 3차 45 / UI 30)

| 페어 | 라이트 Lc | 다크 Lc |
|---|---|---|
| 본문 / canvas | 101.2 | 98.2 |
| 보조 / canvas | 88.3 | 69.6 |
| 3차 / canvas | 76.5 | 55.6 |
| 3차 / surface-3 | — | 49.7 |
| 액센트 텍스트 / canvas | 81.8 | 64.1 |
| 액센트 텍스트 / bubble-ai | 77.2 | 62.5 |
| 버튼 라벨(`--on-accent`) / 액센트 필 | 84.0 | 79.2 |
| `--on-error` / error | 83.8 | 66.1 |
| `--on-warn` / warn | 81.6 | 65.7 |
| 본문 / surface-1 | 96.0 | 97.0 |
| 성공 / 경고 / 오류 (canvas 위) | 73.8 / 73.4 / 75.7 | 63.0 / 63.4 / 63.8 |

## 3. 폰트

- **Pretendard Variable 자체 번들** (`pretendard` npm → woff2, CSP `default-src 'self'` 허용, 오프라인 동작). 시스템 폴백 스택 유지.
- 타입 스케일은 `src/renderer.css` `:root`의 `--text-*` 토큰 여섯 단계가 정본이다. 이 밖의 font-size(9·11.5·12.5px, em 배율 등)를 새로 쓰지 않는다.

| 토큰 | 크기 | 쓰는 곳 |
|---|---|---|
| `--text-xl` | 16 | 창 제목, 무대 인사(`.stage-greet`), 마크다운 h1·h2. 650 / -0.01em |
| `--text-lg` | 14 | 대화 본문(말풍선·마크다운·컴포저 입력), 카드·패널 제목, 도킹 카드 제목 |
| `--text-md` | 13 | UI 본문: 목록 행 제목, 메뉴 항목, 설정 입력 |
| `--text-sm` | 12 | 보조: 버튼·칩 라벨, 보조 문장, 관리 창 행·입력, 코드(mono), 헤더 세션 필 |
| `--text-xs` | 11 | 캡션: 시각·용량·메타, 폼 라벨, 메시지 역할 라벨(600) |
| `--text-2xs` | 10 | 숫자 뱃지만. 글자 라벨에는 쓰지 않는다 |

- 입력·선택 상자와 반복 행의 버튼은 12px 아래로 내리지 않는다. 대화는 읽는 글자와 쓰는 글자를 같은 14px로 맞춘다.
- 영문 대문자 eyebrow를 두지 않는다. 섹션 제목은 한국어 12/650 `--ink-2`이며 `text-transform`을 쓰지 않는다.
- 숫자(카운트·시간) `font-variant-numeric: tabular-nums`, 헤딩 `text-wrap: balance`, 본문 `text-wrap: pretty`.

## 4. 캐릭터 히어로

### 상태 → PNG 매핑 (에셋: `src/renderer/assets/char/`, 프로필 이모트 팩에서 복사)

| 상태 | 파일 (원본) | 모션 |
|---|---|---|
| idle | 04_confident | 6s 부양 + 오라 호흡 |
| thinking | 05_question | 약간 기울기 |
| speaking | 02_delighted | 1.2s 상승 펄스 |
| working | 06_focused | 궤도 입자 3개 3s 회전 |
| awaiting-action | 12_surprised | 앰버 링 2s 펄스 + 앰버 오라 |
| error | 16_worried | 0.8s 우지 1회 + 알람 오라 |

구조: 오라(blob a/b) → 글로우(radial, blur) → 이미지 프레임(부양, drop-shadow) → 궤도/링 → 바닥 그림자.

## 5. 레이아웃 — 프레임/콘텐츠 엄격 구분

```
html, body: height:100%; overflow:hidden   ← 페이지 스크롤 절대 금지
┌─────────────────────────────┐
│ [미니 아바타*] 세션 필  ＋ ◔ ⋯ ✕ │ ← 유일한 drag-region (44px 스트립)
├─────────────────────────────┤
│      샬럿 PNG (무대)        │ ← 시트 뒤 배경. drag 아님
│      ● 대기 중 · 연결 메타   │
│   인사 + 시작 칩 (대화 없을 때) │
│ ╭─────────────────────────╮ │
│ │ ──── 시트 핸들 ────      │ │ ← 대화 시트 peek/half/full
│ │  대화 로그 flex:1 min-h:0│ │ ← 내부 스크롤만 (overscroll contain)
│ │ ┌─────────────────────┐ │ │
│ │ │ 메시지 입력          │ │ │ ← 컴포저 카드
│ │ │ [+] [모델 칩]    [↑] │ │ │
│ │ └─────────────────────┘ │ │
│ ╰─────────────────────────╯ │
└─────────────────────────────┘
* 시트 full일 때만 캐릭터가 헤더 미니 아바타로 줄어든다.
```

- 캐릭터 카드: `margin:6px; height:calc(100vh - 12px); border-radius:var(--radius-xl); overflow:hidden`. **실측 카드 여백은 6px**(`--window-inset`) — 창 테두리와 카드 사이의 보이는 간격이다.
- **함께 모드(B안)가 기본**이다. 캐릭터 무대가 배경을 채우고 대화 시트가 그 위에 올라온다. 시트 스냅은 `peek`(200px, 컴포저+대화 한 조각) → `half`(62%) → `full`(100%) 세 단계이며 핸들 클릭은 순환, 방향키는 양 끝에서 멈춘다(`Home`=full, `End`=peek). 마지막 스냅은 창별로 `localStorage`(`character-sheet-snap`)에 기억한다.
- 오류 배너가 뜨면 시트는 스냅과 무관하게 `full`로 연다. 현재 세션의 승인·질문이 도킹 카드로 붙어 있는 동안에도 `full`을 강제한다. 대화가 없으면 `peek`으로 두고 무대에 인사와 시작 칩(최근 세션 이어가기·스킬·첨부)을 보인다.
- 헤더는 `[세션 필] [새 세션] [사용량 칩] [더보기] [창 닫기]`다. 영문 eyebrow·프로필 ID 제목을 두지 않는다. 활동·히스토리·항상 위·클릭 통과·관리·설정은 모두 `더보기` 메뉴 안이다.
- **[REVISE] 폭 840px 이상**: 왼쪽 캐릭터 컬럼(무대+사용량 미터+최근 세션)과 오른쪽 대화 컬럼으로 도킹한다. 기존 문서는 640px였으나 실제 CSS/테스트 계약(`@media (min-width: 840px)`)에 맞춰 840px로 통일했다. 시트는 높이를 모두 쓰는 오른쪽 영역이 되고 스냅 핸들은 숨긴다.
- **[REVISE] 모든 카드 창**: `frame:false, transparent:true` + `6px`(`--window-inset`) 마진 카드로 통일 (보조·조치 창의 기존 12px 여백을 캐릭터 창과 같은 6px로 통일하고, 모달·dialog 백드롭도 `inset: var(--window-inset); border-radius: var(--radius-xl)`로 클리핑). 표면 `height:calc(100vh - 12px); overflow:hidden` + 스크롤 목록만 `flex:1; min-height:0; overflow-y:auto; overscroll-behavior:contain`.
- 보조 창 캐시: `isDestroyed()` 가드 + `closed` 핸들로 참조 해제 (네이티브 닫기로 파괴된 뒤 재사용 시 TypeError 방지).
- activity 창: 헤더+연결 메타 고정, 목록만 내부 스크롤. action 창: 복사+버튼 고정, 명령 프리뷰(flex:1)만 내부 스크롤.
- 드래그는 헤더 스트립만. 버블 접힌 모서리(4pt) 구분, 유저 `align-self:flex-end`.
- 팝오버·메뉴는 카드 밖으로 넘치지 않는다: 헤더의 메뉴는 아래로, 컴포저의 메뉴는 위로 연다. 320px 폭에서도 카드 안에 머문다.

### 설정 모달 (F7)

- backdrop dim+blur(6px), Escape/배경 클릭 닫기, `role="dialog" aria-modal`.
- 카드 `min(360px, 100%-32px)`, max-height `100vh-48px`, 내부 스크롤 + overscroll contain.
- 필드: 라벨 11/500, 입력은 주변보다 어두운 `--surface-1`, 포커스 `--accent` 링.
- 화면 모드 선택(라이트/다크) → localStorage `surface-theme`, `html[data-theme]`로 즉시 적용, 기본 라이트.

## 6. 구현 지침

- 모든 색은 토큰만 참조. 하드코딩 hex 금지(버블 폴드 셰이딩 등 미세값은 rgba 주석 병기 불필요 — 토큰 근접값 사용).
- 모션: transform/opacity만, 루프는 `prefers-reduced-motion` 게이트, duration <300ms(UI), 커스텀 ease-out(`cubic-bezier(0.23,1,0.32,1)`).
- 히트 영역 ≥36px, `:focus-visible` 액센트 링, 상태(호버/누름/비활성/포커스/빈/에러) 누락 금지.
- 검증: `npm run typecheck`, `npm test`, `npm run build:renderer`, 실행 스크린샷(라이트+다크) 확인.
- UX·디자인 리뷰 절차와 도메인별 기준은 [`.claude/skills/design-review`](.claude/skills/design-review/SKILL.md)를 따른다.

### 문구 — 캐릭터·조치 창 목소리 (v3.1 / #305)

- **[REVISE] 표면별 문구 어투**: 캐릭터·조치·활동·대화 찾아보기·펫 창은 컴패니언의 반말로 통일한다(`~요`, `~습니다` 혼용 금지). 관리 창(`ManagementSurface` 및 하위 패널)은 해요체(존댓말)로 통일한다.
- 전송 상태는 `보내는 중…` / `전달됨` / `전달 실패` / `전달 여부 확인 필요` 네 값만 쓰고, 말풍선 밖 작은 캡션(`.message-delivery`, 11px, `--ink-3`)으로 둔다. `failed`·`uncertain`은 `--error` 색이며 `failed`에는 `입력 복원` 행동을 붙인다.
- 내부 용어를 기본 표시에 노출하지 않는다: raw bytes는 `formatAttachmentSize`(KB/MB), 서버 주소는 연결 메타가 아니라 메타 툴팁과 연결 설정에, 모델 카탈로그에 표시 이름 필드가 없으므로 provider slug는 숨기고 id만 표시한다.
- 이름 경계: 프로필 ID가 곧 컴패니언 표시 이름이다(`profileDisplayName`이 profileId → model → "Hermes" 순으로 결정). 서버가 실제 적용한 프로필이 다르면 ` → <실제>` 접미사만 붙인다.
- 오류 문구는 원인과 다음 행동을 한 문장으로 한 번만 말한다. 같은 오류를 상태 필·연결 메타·빈 상태·배너에 반복하지 않는다.

## 7. v3.1 확장 표면 — 토큰과 스펙

이 절은 이후 기능 Issue(#12 세션 필, #10 사용량 미터, #18 스킬 패널, #19 첨부)가 따를 시각·접근성 계약이다.
**이 절만으로 React 컴포넌트를 구현하지 않는다.** 구현 PR은 각자 이 스펙을 소비한다.

공통 규칙:

- 새 색을 만들지 않는다. 기존 `--canvas` / `--surface-*` / `--ink-*` / `--accent*` / `--success` / `--warn` / `--error*` / `--hairline*`만 쓴다.
- 치수·상태 토큰만 `src/renderer.css` `:root`에 추가한다. 기존 변수 값을 바꾸지 않는다.
- **[REVISE] 액센트 필(`primary-button`)**: 화면/대화상자당 주 동작 위주로만 사용한다(반복 행 다중 사용 금지). 예: `CredentialsPanel`은 행별 `저장`을 `quiet-button`으로 두고 하단 `추가` 1개만 `primary-button`으로 둔다. 필·패널·미터·프리뷰를 액센트 면으로 채우지 않는다.
- 히트 영역 ≥36px, `:focus-visible` 액센트 링, `prefers-reduced-motion`에서 루프·펄스 정지.
- 제어와 상태를 섞지 않는다. 모델 선택은 컴포저의 모델 칩, 세션 전환은 헤더 필, 사용량은 헤더의 사용량 칩.

추가 토큰 (`src/renderer.css` 정본):

```css
--pill-height: 28px;
--pill-max-width: 168px;
--meter-width: 88px;
--meter-height: 4px;
--meter-track: var(--surface-2);
--meter-fill: var(--accent);
--preview-thumb: 56px;
```

### 7.1 헤더 세션 필 (F7 / #12)

위치: `.surface-header`의 `.header-actions` **왼쪽**. 헤더에 영문 eyebrow·제목 텍스트를 두지 않으므로 필이 헤더의 유일한 타이틀 역할이다. 시트가 `full`일 때 미니 아바타(20px, `Avatar size="mini"`)가 필 왼쪽에 붙어 캐릭터 존재감을 유지한다. **유일한 drag-region은 헤더 스트립**이므로 필과 메뉴는 `.no-drag`.

시각:

- 닫힌 트리거: `.state-pill`과 같은 언어. 높이 `--pill-height`, 최대 너비 `--pill-max-width`, `radius-full`, 배경은 라이트 `rgba(26,26,40,0.04)` / 다크 `rgba(255,255,255,0.05)`, 테두리 `--hairline`.
- 라벨 12/600 `--ink-1`(헤더의 유일한 제목), 현재 세션 제목은 ellipsis. 쉐브론 10px `--ink-3`. 좁은 창에서는 헤더 액션이 아니라 필이 줄어든다.
- 헤더 높이 44px를 넘기지 않는다. 시각 높이는 28px, 히트 영역은 최소 36×36.
- 열린 메뉴: `--surface-3`, `--shadow-panel`, `radius-md`, 최대 높이 240px, 목록만 내부 스크롤(`overscroll-behavior: contain`).
- 항목 높이 ≥36px, 현재 세션 `aria-current="true"` + `--accent-tint` 배경 + `--accent-text` 체크. 호버는 라이트 `rgba(26,26,40,0.06)` / 다크 `rgba(255,255,255,0.08)`.
- 로딩: 라벨 자리에 11px `--ink-3` “전환 중…”, 트리거 `aria-busy="true"`. 스켈레톤 면은 `--surface-2`.
- 실패: 이전 세션 라벨 유지, 메뉴 하단 12px `--error` 한 줄. 배너로 히어로를 밀지 않는다.

동작·접근성:

- 트리거 `button` + `aria-haspopup="listbox"` + `aria-expanded`. 메뉴 `role="listbox"`.
- `ArrowDown/Up` 이동, `Enter`/`Space` 선택, `Escape` 닫고 트리거로 복귀, `Tab`은 헤더 액션으로 나간다.
- 활성 세션 하나만 보여 준다. 모아보기(E3) 타임라인을 여기 넣지 않는다.
- 삭제·이름 변경 컨트롤을 필에 넣지 않는다.

### 7.2 컨텍스트 사용량 칩과 미터 (F2 / #10)

위치: 헤더 액션의 **사용량 칩** — `.session-pill`과 같은 언어의 버튼에 14px 링 미터와 현재 퍼센트(11px, tabular-nums)를 담고, 누르면 아래로 팝오버가 열린다. 840px+ 와이드에서는 왼쪽 캐릭터 컬럼(`.backstage-extra`)에 같은 규격의 미터가 다시 나타난다. 캐릭터 PNG·상태 필을 가리거나 설정 모달로 올리지 않는다. 프로바이더 잔여량(F3)과 혼용하지 않는다 — `accountUsage`는 팝오버 안에서 별도 행으로만 보인다.

시각:

- 트랙 너비 `--meter-width`, 높이 `--meter-height`, `radius-full`, 배경 `--meter-track`.
- 채움 `--meter-fill` (`--accent`). 70% 이상 `--warn`, 90% 이상 `--error`. 면 전체가 아니라 채움만 색이 바뀐다. 칩의 링 미터도 같은 퍼센트 규칙을 따른다.
- 캡션 11px `--ink-3`, `font-variant-numeric: tabular-nums`. 형식 `사용 12.4k / 128k`처럼 수치와 비율을 함께. 비율만 남기지 않는다.
- 칩의 팝오버는 `.surface-menu` 패턴(위로 아래로 카드 안)이다: 컨텍스트 미터+캡션, 계정 사용량 한 줄, 마지막 수신 시각, 수신 실패 시 `--error` 한 줄.

동작·접근성:

- 칩은 `button` + `aria-haspopup="true"` + `aria-expanded` + `aria-label="세션 컨텍스트 사용량"`. 팝오버 안의 미터는 `role="meter"` + `aria-valuemin`/`aria-valuemax`/`aria-valuenow`.
- 세션 전환 시 칩·미터·캡션이 그 세션 값으로 바뀐다. 값을 모르면 칩을 렌더하지 않는다.
- 임계 알림·자동 요약 트리거를 넣지 않는다.

### 7.3 /skill 패널과 + 메뉴 (F10 / #18)

위치: 컴포저 카드의 **`+` 메뉴**. `/` 토큰 자동완성은 기존처럼 컴포저 위 listbox로 열리고, 명시적 스킬 탐색은 `+` 버튼의 메뉴에서 검색 입력+목록으로 한다. 메뉴는 컴포저 위로 열리며 `.composer-bar` 높이를 상시 늘리지 않는다. 파일 첨부 항목도 같은 `+` 메뉴 첫 행에 둔다.

시각:

- `+` 메뉴는 `.surface-menu` 패턴(`--surface-3`, `--hairline`, `radius-md`, `--shadow-panel`), 최대 높이는 카드를 넘지 않게 하고 목록만 내부 스크롤. 검색 입력은 메뉴 최상단의 고정 칸이다.
- 목록 행 ≥36px, 이름 13/600 `--ink-1`, 한 줄 설명 11 `--ink-3` ellipsis.
- 활성/키보드 포커스 행: `--accent-tint` 배경, 왼쪽 2px `--accent` 바.
- [REVISE] 기존 merged 요구사항은 미리보기 스트립을 목록 아래 `--surface-1` 띠로 두고, 캡션 11/500 `--ink-2`로 스킬 이름, 인자 12 `--font-mono` `--ink-3`를 표시하며 인자가 없으면 “인자 없음”을 보여주는 것이다.
- 현재 자동완성은 `/` 토큰에 일치하는 skill name과 한 줄 description을 검색·선택한다. `+` 메뉴의 스킬 목록은 name/description의 `menuitem`이며 선택하면 `/{skill.name} `를 입력에 삽입한다. 두 surface 모두 arguments metadata를 표시하거나 slash command를 해석하지 않는다.
- 미지원(capability 꺼짐): `+` 메뉴를 열지 않는다. 트리거가 보이면 `disabled` + 툴팁 “이 Hermes 버전 미지원”.

동작·접근성:

- [REVISE] 기존 merged 요구사항은 `role="combobox"` + `aria-expanded`를 요구했지만, 현재 consumer는 multiline textbox + listbox 패턴으로 native `<textarea>`의 textbox semantics를 유지하며 `aria-autocomplete="list"` + `aria-haspopup="listbox"`를 사용한다. `role="combobox"`/`aria-expanded`는 붙이지 않는다. 팝업이 열릴 때 `aria-controls`, 활성 행이 있을 때 `aria-activedescendant`를 조건부로 붙이고, 목록은 `role="listbox"`, 행은 `role="option"` + `aria-selected`다.
- [REVISE] 기존 merged 계약은 `Enter` 선택과 `Tab` 전송 버튼 이동이었지만, 현재 #55 acceptance/consumer는 일치 항목에서 `Tab`도 선택한다. `Enter` 선택은 `Shift`·`Ctrl`이 모두 없을 때만이며, `Ctrl+Enter`는 자동완성을 건너뛰어 일반 전송, 실행 중에는 조향으로 간다. `Shift+Enter`는 줄바꿈이다.
- **일반 한글 전송 인수 기준(2026-10-17 사용자 결정):** 스킬 자동완성 선택·변환 후보 선택 상황이 아닌 일반 한글 입력은 `Enter` 한 번으로 마지막 글자를 포함한 원문 전체를 누락·중복 없이 정확히 한 번 전송한다. 마지막 음절이 조합 상태로 표시된다는 이유만으로 첫 Enter를 반드시 무시해야 한다는 제품 사양으로 해석하지 않는다.
- **IME 변환 확정 인수 기준:** 일본어 IME의 변환 후보를 확정하는 `Enter`는 변환만 확정하고 메시지를 전송하지 않는다. 일반 한글 전송과 별도 시험한다. 현재 consumer의 native `isComposing`·composition ref 가드는 유지하며, 합성 이벤트 테스트 통과와 실제 Windows IME 인수는 구분한다. [REVISE] 새 인수 기준의 실제 입력 통과 여부는 #122에서 대상 패키지와 함께 확인한다.
- [REVISE] 기존 merged 요구사항은 preview 영역에 `aria-live="polite"`를 두고 제출 전 이름·인자를 보여주는 것이다. 현재 공식 `GET /v1/skills` 응답과 `HermesSkill`은 name/description/category만 제공하고, `run:send` → `AgentController.sendMessage` consumer는 text와 optional image만 전달하므로 arguments schema/command contract와 불일치한 상태가 unresolved다. 실제 skill 이름·arguments preview는 해당 schema와 command contract가 정해진 별도 Issue에서 정의한다.
- 스킬 설치/삭제 UI를 넣지 않는다.

### 7.4 첨부 칩과 파일 선택 (F9 / #19)

위치: **컴포저 카드 안**의 입력 위 칩 스트립(`.attach-chips`). 대화 버블 안에 미리 넣지 않고, 첨부가 있을 때만 공간을 쓴다. 이미지와 일반 파일이 같은 칩 언어를 쓴다.

제약 (기능 계약, 시각에도 반영):

- 이미지: PNG / JPEG / WebP / GIF, 10MB. 일반 파일: 64MB, 비어 있으면 거부.
- 위반·로드 실패는 칩 스트립에 `role="alert"` 칩으로 남기고 전송은 막지 않는다(첨부 자체를 선택 취소하지 않으므로 재시도가 가능하다). 실행 중에는 첨부·스킬 진입이 비활성이고 첨부 상태로 전송을 시도하면 컴포저 아래에 로컬 안내를 둔다.

첨부 칩:

- 칩: `--surface-2`, `--hairline`, `radius-sm`, 36px 높이. 이미지는 `previewDataUrl`/원본 썸네일, 일반 파일은 문서 아이콘을 앞에 둔다.
- 칩 본문: 파일명 12/500 `--ink-1` ellipsis + 용량 11 `--ink-3` tabular-nums.
- 제거 버튼: 칩 안 `icon-button`, 36px 히트, `aria-label="첨부 제거 <파일명>"` — 이름 없는 공통 라벨을 두지 않는다. 전송 중에는 disabled.
- 실패 칩: `--error` 텍스트의 한 줄 알림. 실패 칸이 첨부 칸을 밀어내지 않는다.

진입점·키보드:

- 첨부 진입은 `+` 메뉴의 `파일 첨부` 항목(숨은 `<input type="file">`, `aria-label="파일 첨부"`)이다. 포커스 가능한 버튼 경로이므로 키보드만으로 전체 흐름이 가능하다.
- 컴포저 카드 드롭존(2px dashed `--accent` 링 + `--accent-soft` 면, `Escape` 해제)을 구현했다.
- 실패는 칩 스트립의 `role="alert"`로 알린다. 카메라 등 다른 소스를 이 표면에 두지 않는다.

### 7.5 승인·질문 조치 창 (F6 / #303)

헤더:

- 영문 eyebrow를 두지 않는다. 제목은 질문형 한 줄("명령 실행을 허용할까?" / "질문에 답해줄래?"), 그 아래 대상 세션을 12px `--ink-3`로 둔다.
- 닫기는 "나중에 보기"다. 창만 숨기고 서버 요청은 남는다. 명령이 있을 때 헤더에 복사 아이콘 버튼을 둔다.

선택지 위계(위험도 순서와 시각 위계 일치):

- `거부`는 `--hairline` 테두리의 `quiet-button`(안전한 선택이 가장 조용하다). `--error` 면·글자색을 거부에 쓰지 않는다.
- 주 버튼(`primary-button`, `--accent-fill`)은 `이번 한 번 허용` 하나뿐이다.
- `이 세션 동안 허용`·`항상 허용…`은 `다른 선택` 메뉴(`role="menu"`) 안에 두고 각 선택의 효과를 한 줄 설명한다. 영구 저장되는 선택을 주 버튼과 같은 위계에 두지 않는다.
- 서버가 일부 선택지만내면 받은 것만 보인다. 없는 선택의 자리를 만들지 않는다.

명령 표시와 크기:

- 명령은 서버 문자열을 글자 단위로 그대로 `pre-wrap` 프리뷰에 보인다(재정렬·요약 금지). 프리뷰만 `flex:1` 내부 스크롤이고 헤더·버튼은 고정이다.
- 창 기본 440×440, 최소 320×360. 좁은 폭(≤360px)에서는 `다른 선택` 라벨을 숨기고 아이콘만 남겨 버튼이 넘치지 않는다.
- 메뉴는 `Escape`로 닫고 트리거로 포커스를 돌린다. `ArrowDown/Up`·`Home`·`End`로 항목을 이동한다.

### 7.6 실행 요약과 도킹 승인·질문 카드 (v4 / #306)

실행 요약(`.run-steps`):

- 사용자 메시지 바로 아래에 같은 `runId`의 도구 호출을 한 줄로 묶어 보인다(`작업 N개 · 도구별 개수 · 걸린 시간`). 이력만 있는 대화와 `runId` 없는 활동은 묶지 않는다.
- 진행 중이면 스피너와 `작업 N개 진행 중 · 도구 이름 나열`, 끝나면 체크 아이콘과 도구별 개수를 쓴다.
- `<details>`로 펼치면 호출별 명령 첫 줄·시간·실패를 본다. 헤더 행은 36px 터치 높이, 화살표는 열림에서 180° 회전한다.
- 시작(`:start`)·완료(`:complete`) 한 쌍은 하나의 호출로 합친다. 완료만 도착한 호출도 빼지 않는다.

도킹 카드(`.docked-action`):

- 현재 세션의 승인·질문은 대화 로그와 컴포저 사이에 고정한다. 같은 세션의 요청이 겹치면 카드를 세로로 쌓는다.
- 선택 위계·문구·응답 경로는 §7.5 조치 창과 같다 — 본문은 `ActionCard` 하나를 공유한다.
- 도킹 카드의 주 동작 버튼은 좁은 창에서 도킹 영역 아래에 고정되며, 무대의 링·궤도는 대화 시트 아래에 그린다.
- 헤더는 경고 아이콘(`--warn`)과 질문형 제목 한 줄("이 명령을 실행해도 될까?" / "질문에 답해줄래?"), 명령이 있으면 복사 아이콘 버튼이다. 창 닫기·세션 이름은 두지 않는다(현재 세션만 도킹하므로).
- 명령 원문은 `pre` 최대 5줄 내부 스크롤. 카드 컨테이너 쿼리 ≤330px에서 `다른 선택` 라벨을 숨긴다.
- 캐릭터 창이 보이고 클릭 가능한 동안 현재 세션 요청은 도킹 카드만 뜨고 조치 창을 자동으로 열지 않는다. 창이 숨겨졌거나 click-through로 포인터를 무시하거나 다른 세션 요청이면 조치 창을 띄운다. 세션을 전환해 이전 세션의 도킹 카드가 사라질 때도 남은 요청을 조치 창으로 다시 보낸다. 트레이의 "대기 중인 조치 열기"는 항상 유지한다.

### 7.7 활동 창 — 실행 묶음과 필터 칩 (v4 / #307)

헤더와 필터:

- 제목은 `작업 활동`, 그 아래 범위 안내 한 줄("이 앱이 연결 중에 받은 도구 호출이야. 서버 전체 기록은 아니야.")을 둔다. 연결 줄은 한국어 상태(`연결됨`·`연결 중`·`재연결 중`·`연결 끊김`·`연결 오류`) + 프로필만 보이고 영문 상태 문자열은 쓰지 않는다.
- 세션 `<select>`를 두지 않는다. 필터는 칩 3개(`현재 세션`·`모든 세션`·`실패만`, `aria-pressed` 토글)와 오른쪽 끝의 `세션 히스토리` 칩이다. 현재 세션이 없으면 `현재 세션` 칩은 disabled고 목록은 모든 세션과 같다.
- `실패만`은 호출 단위로 걸러 실패 호출이 없는 실행 묶음은 통째로 숨긴다.

실행 묶음(`.activity-group`):

- 같은 `runId`의 활동은 하나의 묶음 카드로 모은다. 헤더는 상태 아이콘 + `시각 · 세션 제목 · 작업 N개` + `상태 · 걸린 시간`이다. 사용자 메시지 본문을 묶음 제목으로 저장·표시하지 않는다.
- `runId` 없는 기록은 `이전 기록` 묶음 하나로 모은다(버리거나 에러로 만들지 않는다).
- 호출 행은 시작·완료 쌍을 하나로 합친 뒤 `도구 이름`과 명령·경로·결과의 첫 줄을 직접 보인다 — 행을 열지 않아도 반복된 터미널 호출을 구분할 수 있다. 첫 줄은 detail → 인자의 `command`/`path`/`url`/`query` → 결과 첫 줄 순으로 구한다.
- 상태 글리프(✓·✕·●)를 쓰지 않는다. 진행 중은 스피너, 완료는 체크, 실패는 × 모두 SVG다.
- 행을 누르면 하단 상세 패널(`활동 상세`)에 인자·결과와 `결과 복사` 버튼을 연다. 저장 기록의 연결 표시(범위 있으면 기록된 연결, 없으면 `이전 기록(연결 미분류)`)과 저장 한계·손상 줄·저장 실패 안내는 그대로 유지한다.

### 7.8 관리 창 — 목록 · 상세 탐색 (v4 / #308)

탐색 구조:

- 관리 창은 카드 그리드가 아니라 왼쪽 목록(`m-nav`) + 오른쪽 상세(`m-main`)의 2열 셸(`m-wrap`)이다. 상단 공용 헤더를 두지 않고, 좌측 목록 상단의 `who` 블록이 연결 메타(프로필 이름 · 연결 상태 · 서버 주소)를 담당한다.
- 목록 항목(`.s-mi`)은 SVG 아이콘 + 라벨의 pill 버튼이고 선택 상태는 `aria-current="true"`로 표시한다. `닫기`는 목록 맨 아래의 항목으로 둔다.
- 선택 영역은 `localStorage`(`management-area`)에 저장돼 창을 다시 열 때 복원된다. 좁은 폭(≤720px)에서는 목록이 아이콘 레일로 줄어 라벨이 숨겨지므로 각 항목에 `aria-label`·`title`을 둔다.

자동 조회:

- 영역을 고르면 그 패널이 마운트돼 목록을 자동으로 읽는다. `불러오기` 버튼은 수동 새로고침으로 남고 라벨을 바꾸지 않는다.
- 한 번 연 영역은 다른 영역으로 이동해도 언마운트하지 않고 숨긴다(`hidden`) — 백그라운드 설치 폴링·OAuth 흐름 같은 진행 중 작업이 전환으로 끊기지 않는다.
- 대상(baseUrl·profileId·generation)이 바뀌면 이전 결과를 버리고 새 대상을 다시 조회한다 — 패널은 epoch·mounted 가드로 늦은 응답을 버리고, 표면은 대상별 `key`로 리마운트한다.
- 프로필이 없는 대상에서는 `예약 작업` 영역이 자동 조회를 건너뛴다(기존 `disabled` 계약 유지). 서버에 연결되지 않은 영역은 패널 대신 연결 안내 문구를 보인다.
- 패널 API·busy·disabled·확인 흐름은 바꾸지 않는다. 실행 중에는 목록 조회는 계속되고 변경 동작만 잠긴다.

### 7.9 내장 캐릭터 에셋 — 이모트 재분할 (v4 / #309)

- 내장 폴백 에셋은 `src/renderer/assets/char/`의 PNG 11종이다. 모두 같은 321×291 RGBA 캔버스에 발끝(콘텐츠 하단)·가로 중앙이 정렬돼 있어 상태 전환 시 캐릭터가 흔들리지 않는다.
- 원본은 Hermes 프로필의 `source-spritesheet.png`(4×5) 하나뿐이며 수정하지 않는다. 재분할은 `scripts/split-emotes.py`가 수행한다 — 테두리 flood fill로 근백색 배경만 지우고(외곽선에 둘러싸인 흰 내부 보존), 전경을 8-연결 덩어리로 나눈 뒤 각 덩어리를 중심이 속한 셀에 배정한다. 말풍선·하트·`!?`·이펙트처럼 셀 경계를 넘는 부속 요소가 원래 캐릭터에 붙은 채 유지된다.
- 상태 키와 파일 대응은 `src/renderer/assets/char/README.md` 표가 기준이다. `Avatar`는 알 수 없는 상태 키에 `idle`을 쓰는 폴백 계약을 유지하고, `tool-error`·`done`·`ok`·`greeting`·`sleepy` 5종은 UX8 반응 상태를 위해 미리 매핑돼 있다.

### 7.10 캐릭터 반응 (v4 / #310)

- 이벤트 → 표정·몸 움직임 매핑은 `useAgentEvents`가 만든다: 실행 시작 `thinking`+hop, 스트리밍 `speaking`, 도구 시작 `working`+tilt, 도구 실패 `tool-error`+shake(0.75초 뒤 복귀), 도구 성공 nod, 허용 요청 `awaiting-action`+lean, 질문 tilt, 허용 처리 `ok`+hop(0.7초), 실행 완료 `celebrating`+jump(0.9초), 실행 실패 `error`+droop, 연결됨 `greeting`+wave(1.8초).
- 연결 오류(`connection.state === "error"`)는 `connection-error` 상태로 구분하고 라벨은 `연결 확인 필요` — 실행 실패(`error`, `실행이 실패했어`)와 얼굴·라벨이 다르다.
- 연결된 채 60초 동안 포그라운드 이벤트가 없으면 `sleepy`로 내려앉고, 다음 이벤트에서 바로 깬다. 캐릭터 창 외의 표면은 졸리지 않는다.
- 잠깐 보이는 표정은 `baseFace`(직전 지속 표정)로 돌아간다. 반응 중 새 이벤트가 오면 기존 타이머를 버리고 새 반응이 이긴다.
- 몸 움직임은 `reaction`(이름+seq) prop으로 `Avatar`에 내려 CSS keyframe을 한 번 재생한다 — transform만 쓰고, `data-paused`는 `document.hidden`에 따라 모든 애니메이션을 멈춘다. `prefers-reduced-motion`에서는 표정 교체만 남는다.
- 아바타 팩 v1은 새 상태 키를 별칭(`tool-error`·`connection-error`→`error`, `celebrating`→`done`, `ok`·`greeting`·`sleepy`→`idle`)으로 해석한다. 별칭·idle 모두 없으면 내장 PNG로 폴백한다.

### 7.11 컴패니언 분리 (v4 / #311)

창 구조:

- `컴패니언 분리`를 켜면 캐릭터가 180×220 투명·무프레임·항상 위의 펫 창(`?window=pet`)으로 옮겨지고, 캐릭터 창은 380×540의 대화 전용 창이 된다. 합치기는 펫을 닫고 대화 창 크기를 분리 전으로 되돌린다. `companionDetached`와 `petWindowBounds`는 설정에 저장돼 재시작 후에도 유지된다.
- 분리 중 `clickThrough`·`alwaysOnTop`은 컴패니언(=펫)에 붙는다 — 대화 창은 일반 창이 되므로 도킹 승인 카드를 계속 누를 수 있다. 클릭 통과는 트레이 메뉴에서 언제든 해제할 수 있다.
- 펫 창 닫기·`숨기기`는 파괴가 아니라 숨김이며, 트레이의 `펫 창 열기`로 되돌린다. 위치는 `safeBounds`가 디스플레이를 맞춰 복원한다.

펫의 집계 상태(`derivePetStatus`):

- 전체 세션을 한 상태로 접는다 — 우선순위는 `승인 대기 > 오류 > 실행 중 > 완료 > 대기`다. 승인 대기가 여러 건이면 건수 뱃지를 단다.
- 말풍선: 승인 대기(`열기` → 현재 세션이면 대화 창 도킹 카드, 다른 세션이면 조치 창), 연결 끊김(`다시 연결`), 실행 실패(오류 문구), 완료(`끝났어!` — 4초 뒤 사라짐). 실행 중·대기는 버블 없이 표정만 바뀐다.
- 펫은 `useAgentEvents`를 `pet` 역할로 쓰며 모든 세션 이벤트를 포그라운드로 집계한다. 반응 표정·졸림 타이머는 전체 세션이 조용할 때만 잠든다.

입력과 조작:

- 펫 클릭은 대화 창 토글, 4px 이상 움직이면 드래그로 창을 옮긴다(`window:pet-drag`는 커서 화면 좌표 − 눌렀을 때의 창 안 지점). 우클릭 메뉴는 `대화 창 열기·다시 합치기·클릭 통과·숨기기`다.
- 파일을 펫 위에 놓으면(`여기 놓으면 첨부할게` 표시) 대화 창이 열리며 첨부 슬롯에 들어간다 — 펫은 `ComposerCard`와 같은 10MB 이미지·64MB 파일 제한과 로컬 경로/base64 분기를 쓰고, 전달은 `pet:attach` IPC 한 통로다.

전환과 상태 보존:

- 분리·합치기는 세션·대화·승인 상태를 건드리지 않는다 — 같은 renderer가 `settings.changed` 이벤트로 레이아웃만 바꾼다. 도킹 카드·실행 요약·활동 기록은 그대로다.
- 더보기 메뉴와 트레이 모두 `컴패니언 분리/합치기`를 제공하며, 트레이에는 분리 중 `펫 창 열기`가 추가된다.
