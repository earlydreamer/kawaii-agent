# 버전 네이밍 규칙 (v1)

날짜 베이스 빌드 + 단계 승격. 목적: **빌드별 변경 히스토리 유실 방지 + 릴리즈 페이지 클러터 방지**.

## 구조

| 구분 | 형식 | 비고 |
|------|------|------|
| 빌드 태그 | `YYYYMMDD-vN` | vN = 당일 빌드 카운트 (1부터). **불변** — 생성 후 이동/재작성 금지 |
| 승격 마커 태그 | `YYYYMMDD-vN-alpha-{pre\|release}` | 승격 시 **같은 커밋에 추가** (빌드 태그는 유지) |
| 릴리즈 상태 | `alpha-dev` → `alpha-pre` → `alpha-release` | GitHub draft → prerelease → latest 매핑 |
| 전체 표기 | `YYYYMMDD-vN-alpha-{dev\|pre\|release}` | 릴리즈 이름·산출물 이름에 사용 |

## 규칙

1. **빌드 = annotated 빌드 태그** (`git tag -a YYYYMMDD-vN -m "변경 요약"`). CI가 빌드 산출물을 보존한다.
2. **dev 빌드는 릴리즈 없음** — 빌드 태그 + 산출물만. (릴리즈 페이지 클러터 방지)
3. **pre 승격** (인간 판단) 시에만 **draft 릴리즈 생성** + 산출물 첨부 + **승격 마커 태그 추가** (`...-alpha-pre`).
4. **release 승격** = draft → prerelease → latest (인간 확인) + **승격 마커 태그 추가** (`...-alpha-release`).
5. docs-only 커밋은 태그 없음. 다음 명시적 빌드 때 `vN+1` (날짜 바뀌면 `YYYYMMDD-v1`).
6. `package.json` version은 `0.1.0` 유지 (semver). 표시용 버전은 태그+상태에서 파생.
7. 빌드 태그 메시지 = 변경 요약의 정본. 릴리즈 노트는 요약만.
8. **태그로 릴리즈 구별**: `git tag` 목록에서 `-alpha-release` 마커가 붙은 빌드 = 정식 릴리즈. (승격은 태그 이동이 아니라 추가만)

## 적용 예

```
20260825-v1                          ← 베이스라인 빌드 태그 (1b86028)
20260825-v2                          ← 다음 빌드 (dev, 릴리즈 없음)
20260825-v2-alpha-pre                ← pre 승격 시 추가 태그 + draft 릴리즈
20260825-v2-alpha-release            ← 인간 승인 → latest + 마커 태그 추가
```

## 승격 흐름 (파이프라인 자동화 + 인간 게이트)

```
빌드 결정 (인간) → 태그 생성 → CI 빌드+산출물
  → (pre 후보 선정, 인간) → draft 릴리즈 생성 (자동화) → 인간 확인 → prerelease
  → 인간 확인 → latest
```