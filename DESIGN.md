# Agent Surface 디자인 시스템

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
- 설정 ⚙ → 모달(레이아웃 불변, Escape/배경 클릭 닫기). 활동 버튼 → activity 창. ✕ → 숨김(트레이 유지).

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
--ink-1: #F2F2FA;   --ink-2: #C2C3D8;      --ink-3: #9A9CB6;
--accent: #9C9EE4;  --accent-text: #B4B6F2;  --accent-fill: #7F81D6;  --accent-tint: #2C2D46;
--success: #56CE8F; --warn: #E4B15E;       --error: #FFA0A4;
--bubble-ai: #242534;  --bubble-user: #2E2F45;
```

### APCA 검증 결과 (apca-w3 0.1.9, 최소 기준: 본문 75 / 보조 60 / 3차 45 / UI 30)

| 페어 | 라이트 Lc | 다크 Lc |
|---|---|---|
| 본문 / canvas | 101.2 | 98.2 |
| 보조 / canvas | 88.3 | 69.6 |
| 3차 / canvas | 76.5 | 48.1 |
| 액센트 텍스트 / canvas | 81.8 | 64.1 |
| 버튼 라벨(흰색) / 액센트 필 | 84.0 | 67.9 |
| 본문 / surface-1 | 96.0 | 97.0 |
| 성공 / 경고 / 오류 (canvas 위) | 73.8 / 73.4 / 75.7 | 63.0 / 63.4 / 63.8 |

## 3. 폰트

- **Pretendard Variable 자체 번들** (`pretendard` npm → woff2, CSP `default-src 'self'` 허용, 오프라인 동작). 시스템 폴백 스택 유지.
- 계층: eyebrow 10/600/0.16em · 제목 16/650/-0.01em · 본문 13/400 · 보조 12 · 캡션 11 · 코드 12(mono).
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
│ ◈ AGENT SURFACE      ⚙  ✕ │ ← 유일한 drag-region (44px 스트립)
│ Hermes                     │
├─────────────────────────────┤
│      샬럿 PNG (히어로)      │ ← 초점. drag 아님
│      ● 대기 중 · 연결 메타  │
├─────────────────────────────┤
│  대화 패널 flex:1 min-h:0   │ ← 내부 스크롤만 (overscroll contain)
│  (빈 상태: 안내 + CTA)      │
├─────────────────────────────┤
│ [활동 N] [메시지 ...... ↑] │ ← 컴포저 48px
└─────────────────────────────┘
```

- 캐릭터 카드: `margin:12px; height:calc(100vh - 24px); border-radius:20px; overflow:hidden`.
- **모든 창**: `frame:false, transparent:true` + 12px 마진 카드로 통일 (보조 창의 네이티브 캡션·메뉴바는 이중 캡션/테마 색 충돌을 만들어 제거). 표면 `height:calc(100vh - 24px); overflow:hidden` + 스크롤 목록만 `flex:1; min-height:0; overflow-y:auto; overscroll-behavior:contain`.
- 보조 창 캐시: `isDestroyed()` 가드 + `closed` 핸들로 참조 해제 (네이티브 닫기로 파괴된 뒤 재사용 시 TypeError 방지).
- activity 창: 헤더+연결 메타 고정, 목록만 내부 스크롤. action 창: 복사+버튼 고정, 명령 프리뷰(flex:1)만 내부 스크롤.
- 드래그는 헤더 스트립만. 버블 접힌 모서리(4pt) 구분, 유저 `align-self:flex-end`.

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

## 7. v3.1 확장 표면 — 토큰과 스펙

이 절은 이후 기능 Issue(#12 세션 필, #10 사용량 미터, #18 스킬 패널, #19 첨부)가 따를 시각·접근성 계약이다.
**이 절만으로 React 컴포넌트를 구현하지 않는다.** 구현 PR은 각자 이 스펙을 소비한다.

공통 규칙:

- 새 색을 만들지 않는다. 기존 `--canvas` / `--surface-*` / `--ink-*` / `--accent*` / `--success` / `--warn` / `--error*` / `--hairline*`만 쓴다.
- 치수·상태 토큰만 `src/renderer.css` `:root`에 추가한다. 기존 변수 값을 바꾸지 않는다.
- 액센트 필은 전송 CTA에만 쓴다. 필·패널·미터·프리뷰를 액센트 면으로 채우지 않는다.
- 히트 영역 ≥36px, `:focus-visible` 액센트 링, `prefers-reduced-motion`에서 루프·펄스 정지.
- 제어와 상태를 섞지 않는다. 모델 선택은 설정 모달, 세션 전환은 헤더 필, 사용량은 히어로 메타.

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

위치: `.surface-header` 브랜드와 `.header-actions` 사이. **유일한 drag-region은 헤더 스트립**이므로 필과 메뉴는 `.no-drag`.

시각:

- 닫힌 트리거: `.state-pill`과 같은 언어. 높이 `--pill-height`, 최대 너비 `--pill-max-width`, `radius-full`, 배경은 라이트 `rgba(26,26,40,0.04)` / 다크 `rgba(255,255,255,0.05)`, 테두리 `--hairline`.
- 라벨 11/500 `--ink-2`, 현재 세션 제목은 ellipsis. 쉐브론 10px `--ink-3`.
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

### 7.2 컨텍스트 사용량 미니 미터 (F2 / #10)

위치: `.hero-meta` 안, `.connection-meta` **아래**. 캐릭터 PNG·상태 필을 가리거나 설정 모달로 올리지 않는다. 프로바이더 잔여량(F3)과 혼용하지 않는다.

시각:

- 트랙 너비 `--meter-width`, 높이 `--meter-height`, `radius-full`, 배경 `--meter-track`.
- 채움 `--meter-fill` (`--accent`). 70% 이상 `--warn`, 90% 이상 `--error`. 면 전체가 아니라 채움만 색이 바뀐다.
- 캡션 11px `--ink-3`, `font-variant-numeric: tabular-nums`. 형식 `사용 12.4k / 128k`처럼 수치와 비율을 함께. 비율만 남기지 않는다.
- 정렬은 히어로와 같이 가운데. 미터는 장식이 아니라 상태이므로 클릭·호버 액션을 붙이지 않는다.

동작·접근성:

- `role="meter"` + `aria-valuemin`/`aria-valuemax`/`aria-valuenow` + `aria-label="세션 컨텍스트 사용량"`.
- 세션 전환 시 트랙·캡션이 그 세션 값으로 바뀐다. 값을 모르면 미터를 숨기고 캡션만 “사용량 없음”.
- 임계 알림·자동 요약 트리거를 넣지 않는다.

### 7.3 /skill 패널 (F10 / #18)

위치: 컴포저 **위**, 대화 패널을 덮는 플로팅 카드. `.composer-footer` 높이를 상시 늘리지 않는다. `/` 입력 또는 명시적 스킬 트리거가 있을 때만 연다.

시각:

- 카드: `--surface-3`, `--hairline`, `radius-md`, `--shadow-panel`, 너비는 컴포저 입력과 정렬, 최대 높이 220px.
- 목록 행 ≥36px, 이름 13/600 `--ink-1`, 한 줄 설명 11 `--ink-3` ellipsis.
- 활성/키보드 포커스 행: `--accent-tint` 배경, 왼쪽 2px `--accent` 바.
- [REVISE] 기존 merged 요구사항은 미리보기 스트립을 목록 아래 `--surface-1` 띠로 두고, 캡션 11/500 `--ink-2`로 스킬 이름, 인자 12 `--font-mono` `--ink-3`를 표시하며 인자가 없으면 “인자 없음”을 보여주는 것이다.
- 현재 자동완성은 `/` 토큰에 일치하는 skill name과 한 줄 description을 검색·선택한다. 명시적 스킬 패널은 name/category/description과 `사용`을 통한 `/{skill.name} ` 삽입을 유지한다. 두 surface 모두 arguments metadata를 표시하거나 slash command를 해석하지 않는다.
- 미지원(capability 꺼짐): 패널을 열지 않는다. 트리거가 보이면 `disabled` + 툴팁 “이 Hermes 버전 미지원”.

동작·접근성:

- [REVISE] 기존 merged 요구사항은 `role="combobox"` + `aria-expanded`를 요구했지만, 현재 consumer는 multiline textbox + listbox 패턴으로 native `<textarea>`의 textbox semantics를 유지하며 `aria-autocomplete="list"` + `aria-haspopup="listbox"`를 사용한다. `role="combobox"`/`aria-expanded`는 붙이지 않는다. 팝업이 열릴 때 `aria-controls`, 활성 행이 있을 때 `aria-activedescendant`를 조건부로 붙이고, 목록은 `role="listbox"`, 행은 `role="option"` + `aria-selected`다.
- [REVISE] 기존 merged 계약은 `Enter` 선택과 `Tab` 전송 버튼 이동이었지만, 현재 #55 acceptance/consumer는 일치 항목에서 `Tab`도 선택한다. `Enter` 선택은 `Shift`·`Ctrl`이 모두 없을 때만이며, `Ctrl+Enter`는 자동완성을 건너뛰어 일반 전송, 실행 중에는 조향으로 간다. `Shift+Enter`는 줄바꿈, IME 조합 중에는 자동완성 선택·제출 키 처리를 하지 않는다.
- [REVISE] 기존 merged 요구사항은 preview 영역에 `aria-live="polite"`를 두고 제출 전 이름·인자를 보여주는 것이다. 현재 공식 `GET /v1/skills` 응답과 `HermesSkill`은 name/description/category만 제공하고, `run:send` → `AgentController.sendMessage` consumer는 text와 optional image만 전달하므로 arguments schema/command contract와 불일치한 상태가 unresolved다. 실제 skill 이름·arguments preview는 해당 schema와 command contract가 정해진 별도 Issue에서 정의한다.
- 스킬 설치/삭제 UI를 넣지 않는다.

### 7.4 이미지 첨부 프리뷰와 드롭존 (F9 / #19)

위치: 컴포저 입력 **위** 가로 스트립. 대화 버블 안에 미리 넣지 않는다. 첨부 중일 때만 공간을 쓴다.

제약 (기능 계약, 시각에도 반영):

- 크기 상한 10MB. 타입 화이트리스트 PNG / JPEG / WebP.
- 위반·로드 실패는 프리뷰 칸에 남기고, 전송은 막는다.

프리뷰 칸:

- 썸네일 `--preview-thumb` 정사각, `radius-sm`, 배경 `--surface-1`, 테두리 `--hairline`. 이미지는 `object-fit: cover`.
- **로딩**: 썸네일 `--accent-soft` 펄스(1600ms, reduced-motion이면 정적 틴트), 캡션 11 `--ink-3` “미리보기 준비 중”.
- **준비**: 이미지 + 파일명 11 `--ink-2` ellipsis(최대 120px) + 용량 11 `--ink-3` tabular-nums.
- **실패**: 썸네일 `--error-soft`, 아이콘 `--error`, 캡션 11 `--error` (용량 초과 / 형식이 아님 / 미리보기 실패). 칸은 유지해 재시도를 가능하게 한다.
- 제거 버튼: 칸 우상단 28px 시각 / 36px 히트, `aria-label="첨부 제거"`. 호버 `--error-soft`.

드롭존·키보드:

- 드롭 대상은 컴포저 카드 전체. 드래그 오버 때 2px dashed `--accent` 링 + `--accent-soft` 면. 본문 카피를 바꾸지 않는다.
- 첨부 컨트롤은 숨은 `<input type="file">`만이 아니라 **포커스 가능한 버튼**(또는 `role="button"`)이다. `Enter`/`Space`로 파일 선택, `Escape`로 드롭 하이라이트 해제.
- `aria-label="이미지 첨부"`, `aria-describedby`로 “PNG, JPEG, WebP, 최대 10MB”.
- 실패·완료는 `aria-live="polite"`로 한 줄 알린다. 드래그 전용 동작을 키보드 경로 없이 남기지 않는다.
- 카메라 등 다른 소스를 이 표면에 두지 않는다.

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
