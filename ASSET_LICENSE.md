# 캐릭터 아트워크 및 브랜드 에셋 라이선스 / Character Artwork and Brand Asset License

이 문서는 **Kawaii Agent** 저장소에 포함된 캐릭터 **샬럿(Charlotte)** 의 아트워크와 프로젝트 브랜드 자산의 이용 범위를 규정합니다. 캐릭터는 작성자의 퍼스널 브랜딩을 위해 제작한 자산이므로, 소스 코드·문서·빌드 스크립트 및 설정 파일에 적용되는 [MIT License](LICENSE)와 구분하여 관리합니다.

---

## 한국어

### 1. 적용 대상

- `src/renderer/assets/char/` 아래에 있는 모든 캐릭터 일러스트 및 표정(이모트) 이미지 파일(데스크톱 앱과 모바일 앱이 공통으로 사용하는 에셋 포함)
- `assets/builtin-avatars/` 아래에 있는 내장 Keshin2D 치비 샬럿 아바타 에셋(`model.json`, `preview.png`, `parts/*.png`)
- 위 캐릭터 아트워크로 제작된 앱 아이콘 자산(`assets/icon.*`, `src/main/app-icon.ts`, `apps/mobile/assets/`)
- `Kawaii Agent`의 공식 배포판으로 오인될 수 있는 프로젝트 명칭 및 시각적 브랜드 표시

### 2. 허용되는 이용 범위

별도 허가 없이 다음 활동을 할 수 있습니다.

- 공식 Kawaii Agent 배포판 사용
- 공개 저장소의 열람, 클론 및 포크(GitHub 서비스 약관에 따른 이용 포함)
- 버그 수정, 기능 추가, UI 커스텀 등 소스 코드를 수정한 뒤 수행하는 로컬 빌드 및 개인적 사용
- 본 프로젝트 기여(이슈 제보, Pull Request 제출) 목적의 개발 및 테스트 빌드
- 공식 Kawaii Agent를 소개, 리뷰 또는 문서화하기 위한 화면 캡처·영상 게시
- **비상업적 팬아트 및 2차 창작**: 원본 에셋 파일을 그대로 추출·재배포하거나 공식 활동·배포판으로 오인하게 하지 않고, 캐릭터 이미지를 심각하게 훼손하지 않는 범위의 개인적·비상업적 팬아트와 2차 창작 활동
- `src/renderer/assets/char/` 및 `assets/builtin-avatars/` 경로의 캐릭터 에셋과 해당 캐릭터로 제작된 앱 아이콘 자산(`assets/icon.*`, `src/main/app-icon.ts`, `apps/mobile/assets/`)을 제거하거나 자체 에셋·아이콘으로 교체한 소프트웨어 포크의 빌드 및 배포(MIT 라이선스 조건을 준수하는 경우 상업적 배포 포함)

### 3. 제한되거나 사전 허가가 필요한 행위

퍼스널 브랜딩 캐릭터 보호와 공식 프로젝트 혼동 방지를 위해 다음 행위는 제한됩니다.

- **상업적 이용 금지(사전 허가 필요)**: 캐릭터 에셋이나 캐릭터 자체를 유료 제품·서비스·수익화 앱·굿즈·광고 등 제3자의 상업적 목적에 무단으로 사용할 수 없습니다.
- **원본 에셋 파일 추출·타 프로젝트 전용 금지**: `src/renderer/assets/char/` 및 `assets/builtin-avatars/`의 원본 이미지·파츠 파일과 이를 가공한 앱 아이콘 자산(`assets/icon.*`, `src/main/app-icon.ts`, `apps/mobile/assets/`)을 추출하거나 변형해 다른 소프트웨어·서비스·에셋 팩·AI 모델 학습 등 본 프로젝트 외부에서 재사용·재배포할 수 없습니다.
- **에셋 포함 비공식 빌드의 외부 배포(사전 허가 필요)**: `src/renderer/assets/char/` 또는 `assets/builtin-avatars/` 에셋, 해당 캐릭터 앱 아이콘 자산이 포함된 제3자 수정 빌드나 포크를 외부에 배포하려면 저작권자의 사전 허가가 필요합니다.
- **공식 사칭 및 악의적 사용 금지**: 비공식 빌드나 포크를 공식 Kawaii Agent 프로젝트 또는 작성자가 보증한 배포판처럼 오인시키는 명칭·브랜드 표기를 사용하거나, 캐릭터 이미지를 악의적으로 훼손하는 용도로 사용할 수 없습니다.

### 4. 요약

| 이용 행위 | 허용 여부 |
| --- | --- |
| 공식 Kawaii Agent 사용·클론·포크 | 허용 |
| 소스 코드 수정 후 로컬 빌드·개인 사용 | 허용 |
| 기여(PR) 목적의 개발 및 테스트 빌드 | 허용 |
| 공식 프로젝트 소개·리뷰용 스크린샷 게시 | 허용 |
| 비상업적 팬아트 및 2차 창작(공식 오인·원본 파일 재배포·악의적 훼손 제외) | 허용 |
| 캐릭터 에셋 제거 또는 자체 에셋 교체 포크의 배포(상업적 배포 포함) | 허용 (MIT 준수 시) |
| 캐릭터 에셋이 포함된 비공식 빌드·포크의 외부 배포 | **별도 허가 필요** |
| 제3자의 상업적 이용(상품·광고·수익화 서비스 등) | 금지 (별도 허가 필요) |
| 원본 에셋 파일 추출·변형 재배포 및 타 프로젝트 전용 | 금지 |
| 공식 프로젝트·작성자로 오인시키는 브랜드 사용 및 악의적 훼손 | 금지 |

---

## English

### 1. Scope

This license governs the character artwork for **Charlotte** and the project branding assets included in **Kawaii Agent**. Because the character represents the author's personal brand, these assets are licensed separately from the software components (source code, documentation, build scripts, and configuration files) covered by the [MIT License](LICENSE).

This license covers:

- All character illustrations and emote image files located under `src/renderer/assets/char/` (including shared assets used by both the desktop and mobile clients)
- Built-in Keshin2D chibi Charlotte avatar assets located under `assets/builtin-avatars/` (`model.json`, `preview.png`, and `parts/*.png`)
- App icon assets derived from those character illustrations (`assets/icon.*`, `src/main/app-icon.ts`, `apps/mobile/assets/`)
- Project branding and visual identifiers that may imply official endorsement by Kawaii Agent or the author

### 2. Permitted Uses

You may do the following without separate permission:

- Use official releases of Kawaii Agent.
- View, clone, and fork the repository in accordance with the GitHub Terms of Service.
- Modify the software and build or run modified versions locally for personal use (including bug fixes, new features, or UI customizations).
- Build and run modified versions for developing and testing contributions (such as Pull Requests) to this project.
- Publish screenshots or recordings that showcase, review, or document official Kawaii Agent.
- **Non-commercial Fan Art and Fan Works**: Create and share personal, non-commercial fan art and derivative fan works featuring the character, provided you do not extract and redistribute the original asset files as-is, imply official endorsement, or depict the character in an abusive or defamatory manner.
- Distribute modified forks—including for commercial purposes under the MIT License—provided that all character assets under `src/renderer/assets/char/` and `assets/builtin-avatars/`, as well as derived app icon assets (`assets/icon.*`, `src/main/app-icon.ts`, `apps/mobile/assets/`), are removed or replaced with your own assets and no misleading official branding is used.

### 3. Restrictions and Separate Permission

- **No Commercial Use Without Permission**: You may not use the character artwork or character identity for commercial purposes (including paid products, services, monetized apps, merchandise, or advertising) without explicit prior permission from the copyright holder.
- **No Extraction or Reuse in Other Projects**: You may not extract, alter, or redistribute the original image or part files under `src/renderer/assets/char/` and `assets/builtin-avatars/`, or derived app icon assets (`assets/icon.*`, `src/main/app-icon.ts`, `apps/mobile/assets/`), as standalone asset packs or reuse them in other software, services, or datasets.
- **Distribution of Unofficial Builds Containing Assets (Permission Required)**: You may not distribute modified builds or forks that still contain assets from `src/renderer/assets/char/` or `assets/builtin-avatars/`, or derived app icon assets, without explicit prior permission from the copyright holder.
- **No Impersonation or Malicious Use**: You may not use the Kawaii Agent name, character identity, or visual branding in a way that misrepresents an unofficial fork or work as official, nor use the character assets in a malicious or defamatory manner.

### 4. Governing Language

Both Korean and English texts carry the same intent. If any ambiguity arises between the two versions, the interpretation preserving the clearer personal-brand protection and distinction from the MIT-licensed software applies.

Copyright (c) 2026 Jaehyun Park (earlydreamer). All rights to the character artwork and brand assets not expressly granted above are reserved.
