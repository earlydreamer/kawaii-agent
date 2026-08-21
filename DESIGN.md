# Agent Surface 디자인 시스템

캐릭터형 AI 데스크톱 표면(Agent Surface)의 디자인 정본. 이 문서는 리서치된
레퍼런스를 합성해 방향, 토큰, 컴포넌트 스펙, 모션, 그리고 Electron 창 표면의
구현 지침을 정의한다. 코드와 이 문서가 충돌하면 실제 동작을 먼저 확인하고,
코드가 의도의 올바른 진화라면 이 문서를 함께 갱신한다.

---

## 1. 디자인 방향

### 1.1 포지셔닝 — "웜 로즈 컴패니언"

AI 컴패니언 카테고리(Replika, Talkie 등)는 **보라 글로우 사이버** 또는
**카와이 파스텔**로 몰린다. 사용자가 지금 디자인을 "못생겼다"고 평가한 핵심
요소가 바로 이 제네릭 보라 계열이다. 차별화를 위해 다음 원칙을 따른다.

- **따뜻한 톤의 차분한 다크 캔버스.** 순수 검정/차가운 근흑 대신 로즈 언더톤의
  근흑을 쓴다. Claude가 "순수 흰색 대신 따뜻한 크림"을 쓰는 것과 같은 원리.
- **색은 아바타에 집중.** UI 크롬(활동 피드, 승인 창)은 차분한 무채색으로
  유지하고, 감정과 개성은 캐릭터 오브 아바타가 담당한다. 배지로 상태를
  붙이지 않는다.
- **액센트는 한 개만, 아껴서.** 웜 로즈는 전송/CTA/링크/활성 탭에만 쓴다.
  절대 메시지 버블 채움으로 쓰지 않는다(Character.AI 원칙).
- **상태는 아바타가 전달.** 체크마크/배지가 아니라 얼굴·오브의 표정과 모션이
  상태(idle/thinking/speaking/working/awaiting-action/error)를 말한다.

### 1.2 레퍼런스

| 방향 | 레퍼런스 | 채택 근거 |
|---|---|---|
| 다크 토큰·버블·타이포 | Character.AI DESIGN.md (iOS/SwiftUI) | 완전한 다크 토큰, 접힌 모서리 버블, 메타 타이포 |
| 글래스·섀도우·컴패니언 상태머신 | MouseClaw DESIGN.md | 상단 글래스 하이라이트, 액센트 컬러 섀도우, "Calm, not boring" |
| 네이티브 리퀴드 글래스 2창 구조 | Gaia assistant-popup | 투명+항상위+skipTaskbar 창 |
| 다크 글래스 함정 방지 | Claudexor DESIGN_SYSTEM.md | 순수 검정/균일 흰 아웃라인 금지, 탑-릿 그라디언트 헤어라인 |
| 오브 상태 표현 | AgentCall orb, thinking-orbs, SmoothUI | 상태별 색/글로우/펄스, 표정이 상태를 전달 |
| Electron 프레임리스/투명 창 | Omi (bar/toast), airi, AionUi | 클릭-스루+인터랙티브 아일랜드, park-off-screen, 아크릴 폴백 |
| 한국어+라틴 폰트 | Pretendard Variable | 한국어 UI 사실상 표준, Inter 기반 |

---

## 2. 토큰

### 2.1 색

CSS 커스텀 프로퍼티로 정의하며, `:root`의 다크 테마 기준값이다.

```css
:root {
  /* 캔버스 — 로즈 언더톤 근흑 (순수 검정 금지) */
  --canvas:            #161014;
  --surface-1:         #1E161B;
  --surface-2:         #261C22;
  --surface-elevated:  #2E222A;

  /* 버블 — 색이 아니라 접힌 모서리로 스피커 구분 */
  --bubble-ai:         #221A20;
  --bubble-user:       #2C2229;

  /* 헤어라인 — 균일 흰 아웃라인 금지, 탑-릿 그라디언트 */
  --hairline:          rgba(255, 255, 255, 0.08);
  --hairline-strong:   rgba(255, 255, 255, 0.14);
  --hairline-top:      linear-gradient(180deg, rgba(255,255,255,0.14), rgba(255,255,255,0.02));

  /* 텍스트 — 따뜻한 화이트 계열 */
  --text-1:            #F4EDEF;
  --text-2:            #B09FA7;
  --text-3:            #77686F;

  /* 액센트 — 웜 로즈 (전송/CTA/링크/활성탭에만) */
  --accent:            #E86A8A;
  --accent-press:      #C94E70;
  --accent-soft:       rgba(232, 106, 138, 0.14);
  --accent-glow:       rgba(232, 106, 138, 0.28);

  /* 상태 색 — 대기/성공/오류 */
  --amber:             #E8A35C;
  --success:           #5CD6A0;
  --error:             #FF6B6B;
  --error-soft:        rgba(255, 107, 107, 0.14);
}
```

**사용 원칙**
- `--accent`는 인터랙티브 의도에만. 활성 상태 표시는 `--accent-soft` 배경 +
  `--accent` 전경.
- 아바타 오브는 상태별로 이 토큰을 그라디언트에 녹인다(§4).
- 대비 검증: `--text-2`(#B09FA7)는 `--surface-1` 위에서 WCAG AA(4.5:1)를
  만족하도록 조정하며, 실제 창에서 렌더링을 확인한다.

### 2.2 타이포그래피

단일 패밀리 **Pretendard Variable** + 시스템 폴백. 특징이 강한 지오메트릭
라틴(Sora 등)은 한글 골격과 어긋나므로 별도 도입하지 않는다. 계층은 굵기와
크기 대비로 만든다.

```css
:root {
  --font-ui: "Pretendard Variable", Pretendard, -apple-system, BlinkMacSystemFont,
             "Segoe UI", "Apple SD Gothic Neo", "Noto Sans KR", "Malgun Gothic", sans-serif;
  --font-mono: ui-monospace, SFMono-Regular, "Cascadia Code", Consolas, monospace;
}
```

| 역할 | 크기 | 굵기 | 자간 | 용례 |
|---|---|---|---|---|
| 디스플레이 | 18px | 700 | -0.01em | 창 제목(h1) |
| 본문 | 13px | 400 | 0 | 메시지 본문 |
| 보조 | 12px | 400 | 0 | 메타, 설명 |
| 캡션 | 11px | 500 | 0 | 상태 라벨, 카운트 |
| 메타(eyebrow) | 10px | 700 | 0.18em | "AGENT SURFACE", "ACTIVITY" |
| 코드 | 12px | 400 | 0 | 승인 명령 프리뷰 |

텍스트 렌더링: `-webkit-font-smoothing: antialiased`(macOS),
`text-rendering: optimizeLegibility`(제목), 크롬/정적 텍스트는
`user-select: none`.

### 2.3 간격·라운드·그림자

```css
:root {
  --space-1: 4px;  --space-2: 8px;  --space-3: 12px;
  --space-4: 16px; --space-5: 20px; --space-6: 28px;

  --radius-sm: 8px;    /* 입력, 버튼 */
  --radius-md: 12px;   /* 카드, 버블 */
  --radius-lg: 16px;   /* 패널 */
  --radius-full: 999px; /* 필, 오브 */

  --shadow-card: 0 1px 0 var(--hairline) inset, 0 12px 32px rgba(0,0,0,0.35);
  --shadow-panel: 0 24px 64px rgba(0,0,0,0.45);
  --shadow-accent: 0 8px 24px var(--accent-glow);
}
```

**핵심**: 모든 라이트 서피스 카드에 `inset 0 1px 0` 상단 글래스 하이라이트가
필수다. 이것이 "값싼 다크 카드"(평평한 숯판 + 균일한 흰 테두리) 함정을
피하게 한다.

### 2.4 모션

```css
:root {
  --dur-fast: 120ms;
  --dur-base: 200ms;
  --dur-slow: 320ms;
  --ease-out: cubic-bezier(0.2, 0.8, 0.2, 1);
  --ease-spring: cubic-bezier(0.34, 1.56, 0.64, 1);
}
```

- **마이크로인터랙션**: 150–300ms, 의도에 묶임. 호버/포커스/눌림.
- **엔트런스**: fade + translate/scale, 1회, ~300ms, ease-out.
- **앰비언트/루프**: 매우 느리고(2s+), 방해되지 않게. 오브 브리딩, 궤도 입자.
- **게이트**: 모든 루프/앰비언트 모션은 `@media (prefers-reduced-motion: reduce)`
  에서 중단.
- transform/opacity만 애니메이션해 60fps 유지.

---

## 3. Electron 창 표면

### 3.1 창별 투명성 모델 (Windows 핵심 제약)

`transparent: true`와 `backgroundMaterial`(아크릴/마이카)은 **양립 불가**다
(아크릴이 WebContents 아래에 렌더링되지 않음, electron#38532). 또한 투명
창에서 `backdrop-filter`는 **창 내부 콘텐츠만** 흐릴 뿐 데스크톱 뒤를 흐리지
못한다. 따라서 창별로 모델을 선택한다.

| 창 | 모델 | 이유 |
|---|---|---|
| **character** | `transparent: true` + CSS 글래스 | 둥근 카드 + CSS 섀도우를 직접 그려야 하고, 클릭-스루 아일랜드 필요. |
| **activity** | `transparent: false` + `setBackgroundMaterial('acrylic')` → CSS 폴백 | 실제 blur-behind를 얻는 네이티브 경로. 드래그-오프스크린에서 검정으로 깨지는 알려진 버그(electron#48031) 대비 폴백 필수. |
| **action** | `transparent: false` + CSS 글래스(단색 배경) | 승인은 명확성 최우선, 아크릴은 선택. |

### 3.2 창 옵션 지침

- **character**: `frame:false, transparent:true, alwaysOnTop, skipTaskbar:true,
  backgroundColor:'#00000000'`. Windows 11에서 OS가 둥근 모서리를 또 그리면
  이중 반경이 생기므로 `roundedCorners:false`를 검증(electron#46468 회귀).
  `thickFrame`은 투명 창에서 내부적으로 비활성화되므로 크기 조절은 CSS/자체
  핸들로.
- **activity/action**: `focusable:true` + `showInactive()` — 창이 포커스를
  훔치지 않으면서 닫기/호버 인터랙션이 살아있게(Chromium이 마우스를 라우팅).
- **OS show-fade 방지**: `hide()`/`show()`를 반복하면 Windows가 페이드인해
  "웹 제네릭"처럼 보인다. **park-off-screen** 패턴을 쓴다 — 시작 시 1회
  off-screen(`setBounds` -32000,-32000)에 보인 뒤, hide는 off-screen 이동,
  reveal은 on-screen 이동. 순수 setBounds는 무애니메이션.

### 3.3 드래그/클릭

- **drag 스트립, 전체 카드 드래그 금지.** drag 영역은 포인터 이벤트를 모두
  무시하므로(버튼 호버가 죽음) 상단 헤더 스트립만 `-webkit-app-region: drag`로
  하고 모든 인터랙티브 자식은 `no-drag`로 표시.
- drag 스트립은 `-webkit-user-select: none`.
- **클릭-스루 기본 + 인터랙티브 아일랜드**(character): `setIgnoreMouseEvents(true,
  { forward: true })`로 시작, 커서가 실제 오브/카드 위일 때만 솔리드. 렌더러
  `mouseleave`만 믿지 말고 메인 쪽 커서 워치독으로 재무장(AionUi 패턴).
- 투명 창의 둥근 모서리는 알파 채널 기준으로 자동 클릭-스루 — 별도 히트 처리
  불필요.

### 3.4 CSS 글래스 레시피 (투명 창용 페이크 글래스)

```css
.glass-surface {
  background:
    linear-gradient(180deg, rgba(255,255,255,0.10), rgba(255,255,255,0.02) 60%, rgba(0,0,0,0.04)),
    url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='120' height='120'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.8' numOctaves='4' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)' opacity='0.04'/%3E%3C/svg%3E");
  border: 1px solid var(--hairline);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
}
```

- 레이어드 반투명 그라디언트 + `feTurbulence` 노이즈(4% 이하) + 반투명 보더 +
  상단 인셋 쉰이 "재질감"을 만든다.
- 헤어라인은 균일 흰 아웃라인이 아니라 **탑-릿 그라디언트**(위에서 빛이
  떨어지는 느낌).

---

## 4. 캐릭터 오브 아바타

### 4.1 구조 (CSS만, 무거운 에셋 없음)

```
오브 (radius-full)
├── 글로우        : 코어 주변 radial-gradient, 알파 0.28 → 0
├── 코어          : radial-gradient(밝은 중심 → 상태색 55% → 어두운 끝)
├── 얼굴 요소     : 두 개의 눈 + 입 (상태 표현)
└── 상태 링       : awaiting-action 시 앰버 링 (옵션)
```

오브는 화면의 유일한 따뜻한 초점이다. UI 크롬은 중립, 아바타에만 색이 집중된다.

### 4.2 상태 → 시각 표현 매핑

| 상태 | 코어 그라디언트 | 표현 | 애니메이션 |
|---|---|---|---|
| `idle` | `--accent` 계열, 낮은 밝기 | 평온한 눈, 미소 | 4s 브리딩(scale 1.0↔1.03) |
| `thinking` | `--accent` 중간 밝기 | 시선 옆으로, 살짝 찡그림 | 2.5s 사카드(단속적 시선) |
| `speaking` | `--accent` 밝기 상승 | 입 열림 | 코어 확장 + 펄스 |
| `working` | `--accent` 보통 | 집중 | 궤도 입자 2-3개 3s 회전 |
| `awaiting-action` | `--amber` 링 추가 | 기대 눈빛 | 2s 앰버 링 이지 펄스 |
| `error` | `--error` 계열 | 걱정 표정 | 1회 우지(wobble), 자가 회복 |

### 4.3 상태 라벨

상태는 오브가 전달하므로 라벨은 **보조**다. `--text-2`, 11px, 500. 오브
아래에 캡션으로만.

---

## 5. 컴포넌트 스펙

### 5.1 character 창

- **헤더(drag 스트립)**: eyebrow("AGENT SURFACE") + h1(연결 상태 타이틀).
  우측 인터랙티브(설정 ⚙, 닫기 ×)는 `no-drag`.
- **아바타 오브**: §4. 상태 라벨 캡션.
- **프로필 라인**: `--text-3`, 11px, 가운데.
- **대화 패널**: 세로 스크롤, 최근 20개.
  - 버블: AI `--bubble-ai` / 유저 `--bubble-user`. 스피커 구분은 **4pt 접힌
    모서리**(AI 좌상단, 유저 우상단), 나머지 `--radius-md`.
  - 유저 버블 `align-self: flex-end`. 시스템/상태는 전체 폭 + `--error-soft`/보더.
  - 롤 라벨(`나`/`Hermes`)은 `--text-3`, 10px, 700.
  - 빈 상태: `--text-3`, 가운데.
- **설정 카드**: `--surface-elevated` + `--hairline`, `--radius-lg`.
  레이블 `--text-2` 11px, 입력 `--radius-sm`.
- **컴포저**: 활동 버튼(카운트 필) + 입력(`--surface-1`, `--radius-full`) +
  전송(`--accent` 배경, `--shadow-accent`) / 중단(`--error`).
- **에러 배너**: `--error-soft` 배경 + `--error` 전경, `role="alert"`.

### 5.2 activity 창

- 무채색 차분한 서피스 — 감정은 캐릭터 창에만.
- 헤더: eyebrow("ACTIVITY") + h1("작업 활동") + 닫기(no-drag).
- 연결 라인: `--text-3`, 12px.
- 활동 목록: `--surface-1` 행 + `--hairline`, `--radius-md`.
  - 마크: 시작 `--accent`, 완료 `--success`, 실패 `--error`.
  - 도구명 bold, 상세 `--text-2`, 지속시간 `--text-3` 우측.

### 5.3 action 창

- 명확성 최우선. 단색 배경(`--surface-1`) + CSS 글래스.
- eyebrow("ACTION REQUIRED") + h1 + 닫기(no-drag).
- 안내 문구 `--text-2`.
- 명령 프리뷰: `--font-mono`, 12px, `--surface-2` + `--hairline`, 최대 높이 스크롤.
- 액션 버튼: once/session/always는 `--accent`, deny는 `--error`. 눌리는 동안
  `busy` 비활성.

---

## 6. 구현 지침

- 토큰은 `renderer.css`의 `:root`에 정의하고 컴포넌트는 토큰만 참조한다.
- 상태(characterState)에 따라 오브에 `avatar-<state>` 클래스를 붙여
  그라디언트/애니메이션을 전환한다.
- 모든 앰비언트 모션은 `prefers-reduced-motion` 게이트.
- 검증: `npm run typecheck`, `npm test`, `npm run package`. UI 변경은 실제 창
  생명주기와 IPC 계약을 함께 확인한다(화면만 맞고 백엔드 상태가 어긋나지 않게).
- 창 옵션 변경은 `src/main/windows.ts`에서 하고, 렌더러 CSS와 맞춰 검증한다.
