# Agent Surface 디자인 시스템

Hermes 에이전트를 위한 캐릭터형 데스크톱 표면의 디자인 정본.
코드와 이 문서가 충돌하면 실행 동작을 먼저 확인하고, 코드가 의도의 올바른 진화라면 이 문서를 갱신한다.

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
