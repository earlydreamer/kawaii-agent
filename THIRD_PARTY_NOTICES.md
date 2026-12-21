# 서드파티 라이선스 고지 (Third-Party Notices)

이 문서는 `package-lock.json`, `apps/mobile/package-lock.json`, `vendor/hermes-shared/`를 기준으로 `npm run notices:generate`가 생성합니다. 프로젝트 소프트웨어 라이선스([`LICENSE`](LICENSE))와 캐릭터·브랜드 에셋 라이선스([`ASSET_LICENSE.md`](ASSET_LICENSE.md))와는 별도이며 기존 정책을 변경하지 않습니다.

## 1. 공식 공유 클라이언트 벤더 모듈 (`vendor/hermes-shared/`)

- 출처 저장소: https://github.com/NousResearch/hermes-agent
- 태그: `v1.0.6`
- 소스 커밋: `bfc3c81caa2837c53baa6930c3c9a458b1c0acc0`
- 매니페스트 파일 수: 20개 (원본: [`vendor/hermes-shared/LICENSE`](vendor/hermes-shared/LICENSE))

```text
MIT License

Copyright (c) 2025 Nous Research

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

---

Third-Party Credentials and Fork Notice

Open-source forks and redistributions of Hermes Agent need their own Google
Cloud OAuth client and must not reuse Nous Research's Google Cloud OAuth Client
ID. A fork's or redistribution's own OAuth client will not get Connect with
Gemini access unless it is approved by Google. The MIT License above applies to
the software source code and does not grant permission to reuse Nous Research's
registered client credentials.
```

## 2. Windows 데스크톱 배포 번들

Windows 데스크톱 앱은 `electron@43.8.1`(MIT) 런타임 위에서 실행됩니다. 배포 폴더 루트에는 Electron의 `LICENSE`와 Chromium·V8·Node.js 서드파티 고지를 담은 `LICENSES.chromium.html`이 포함되며, `resources/` 폴더에는 이 저장소의 `LICENSE`, `ASSET_LICENSE.md`, `THIRD_PARTY_NOTICES.md`가 함께 포함됩니다.

| 패키지 | 버전 | 구분 | 라이선스 |
| --- | --- | --- | --- |
| `electron` | `43.8.1` | 직접 | MIT |
| `debug` | `2.6.9` | 전이 | MIT |
| `electron-squirrel-startup` | `1.0.1` | 직접 | Apache-2.0 |
| `ms` | `2.0.0` | 전이 | MIT |
| `pretendard` | `1.3.9` | 직접 | OFL-1.1 |
| `react` | `19.2.8` | 직접 | MIT |
| `react-dom` | `19.2.8` | 직접 | MIT |
| `scheduler` | `0.27.0` | 전이 | MIT |

## 3. 모바일 배포 번들 (`apps/mobile`)

아래 표는 `apps/mobile/package.json`의 직접 `dependencies`와 `apps/mobile/package-lock.json`에 기록된 비개발(`dev`/`devOptional` 제외) 패키지 요약입니다.

### 직접 의존성

| 패키지 | 버전 | 라이선스 |
| --- | --- | --- |
| `@react-navigation/bottom-tabs` | `7.21.0` | MIT |
| `@react-navigation/native` | `7.5.1` | MIT |
| `@react-navigation/native-stack` | `7.21.0` | MIT |
| `expo` | `58.0.26` | MIT |
| `expo-crypto` | `58.0.7` | MIT |
| `expo-dev-client` | `58.0.14` | MIT |
| `expo-document-picker` | `58.0.5` | MIT |
| `expo-file-system` | `58.0.13` | MIT |
| `expo-font` | `58.0.12` | MIT |
| `expo-image-picker` | `58.0.10` | MIT |
| `expo-notifications` | `58.1.9` | MIT |
| `expo-secure-store` | `58.0.2` | MIT |
| `expo-status-bar` | `58.0.3` | MIT |
| `expo-web-browser` | `58.0.6` | MIT |
| `pretendard` | `1.3.9` | OFL-1.1 |
| `react` | `19.3.0` | MIT |
| `react-native` | `0.88.0` | MIT |
| `react-native-safe-area-context` | `5.11.1` | MIT |
| `react-native-screens` | `4.30.1` | MIT |

### 비개발 잠금 목록 라이선스 요약 (총 513개)

| 라이선스 | 패키지 수 |
| --- | ---: |
| MIT | 455 |
| ISC | 23 |
| MPL-2.0 | 12 |
| BSD-3-Clause | 5 |
| Apache-2.0 | 4 |
| (MIT OR CC0-1.0) | 2 |
| BlueOak-1.0.0 | 2 |
| BSD-2-Clause | 2 |
| Unlicense | 2 |
| (BSD-3-Clause OR GPL-2.0) | 1 |
| (MIT OR Apache-2.0) | 1 |
| 0BSD | 1 |
| CC-BY-4.0 | 1 |
| OFL-1.1 | 1 |
| Python-2.0 | 1 |

`expo`와 `react-native`가 `dependencies`에 선언되어 있어 `@babel/*`, `metro`, `@expo/cli` 같은 빌드·번들러 도구도 비개발 잠금 목록에 함께 집계됩니다. Android APK 빌드에는 React Native, Hermes JS 엔진, Expo Modules, AndroidX, Kotlin 표준 라이브러리 등 네이티브·Gradle 의존성이 함께 포함되며, Wear OS 워치 컴패니언 앱의 서드파티 고지는 워치 저장소에서 별도로 관리합니다. Android prebuild·APK 빌드 시 `assets/` 디렉터리에 `LICENSE`, `ASSET_LICENSE.md`, `THIRD_PARTY_NOTICES.md`가 함께 복사됩니다.

<details>
<summary>apps/mobile/package-lock.json 비개발 의존성 전체 목록 (513개)</summary>

| 패키지 | 버전 | 구분 | 라이선스 |
| --- | --- | --- | --- |
| `@babel/code-frame` | `7.29.20` | 전이 | MIT |
| `@babel/compat-data` | `7.29.17` | 전이 | MIT |
| `@babel/core` | `7.29.7` | 전이 | MIT |
| `@babel/generator` | `7.29.21` | 전이 | MIT |
| `@babel/helper-annotate-as-pure` | `7.29.17` | 전이 | MIT |
| `@babel/helper-compilation-targets` | `7.29.17` | 전이 | MIT |
| `@babel/helper-create-class-features-plugin` | `7.29.20` | 전이 | MIT |
| `@babel/helper-create-regexp-features-plugin` | `7.29.20` | 전이 | MIT |
| `@babel/helper-define-polyfill-provider` | `0.6.8` | 전이 | MIT |
| `@babel/helper-globals` | `7.29.17` | 전이 | MIT |
| `@babel/helper-member-expression-to-functions` | `7.29.18` | 전이 | MIT |
| `@babel/helper-module-imports` | `7.29.17` | 전이 | MIT |
| `@babel/helper-module-transforms` | `7.29.20` | 전이 | MIT |
| `@babel/helper-optimise-call-expression` | `7.29.17` | 전이 | MIT |
| `@babel/helper-plugin-utils` | `7.29.17` | 전이 | MIT |
| `@babel/helper-remap-async-to-generator` | `7.29.17` | 전이 | MIT |
| `@babel/helper-replace-supers` | `7.29.17` | 전이 | MIT |
| `@babel/helper-skip-transparent-expression-wrappers` | `7.29.17` | 전이 | MIT |
| `@babel/helper-string-parser` | `7.29.20` | 전이 | MIT |
| `@babel/helper-validator-identifier` | `7.29.20` | 전이 | MIT |
| `@babel/helper-validator-option` | `7.29.17` | 전이 | MIT |
| `@babel/helper-wrap-function` | `7.29.18` | 전이 | MIT |
| `@babel/helpers` | `7.29.10` | 전이 | MIT |
| `@babel/parser` | `7.29.21` | 전이 | MIT |
| `@babel/plugin-proposal-decorators` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-proposal-export-default-from` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-syntax-decorators` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-syntax-dynamic-import` | `7.8.3` | 전이 | MIT |
| `@babel/plugin-syntax-export-default-from` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-syntax-flow` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-syntax-jsx` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-syntax-nullish-coalescing-operator` | `7.8.3` | 전이 | MIT |
| `@babel/plugin-syntax-optional-chaining` | `7.8.3` | 전이 | MIT |
| `@babel/plugin-syntax-typescript` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-async-generator-functions` | `7.29.18` | 전이 | MIT |
| `@babel/plugin-transform-async-to-generator` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-block-scoping` | `7.29.20` | 전이 | MIT |
| `@babel/plugin-transform-class-properties` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-class-static-block` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-classes` | `7.29.20` | 전이 | MIT |
| `@babel/plugin-transform-destructuring` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-export-namespace-from` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-flow-strip-types` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-for-of` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-logical-assignment-operators` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-modules-commonjs` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-named-capturing-groups-regex` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-nullish-coalescing-operator` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-object-rest-spread` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-optional-catch-binding` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-optional-chaining` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-parameters` | `7.29.20` | 전이 | MIT |
| `@babel/plugin-transform-private-methods` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-private-property-in-object` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-react-display-name` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-react-jsx` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-react-jsx-development` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-react-pure-annotations` | `7.29.17` | 전이 | MIT |
| `@babel/plugin-transform-runtime` | `7.29.20` | 전이 | MIT |
| `@babel/plugin-transform-typescript` | `7.29.20` | 전이 | MIT |
| `@babel/plugin-transform-unicode-regex` | `7.29.17` | 전이 | MIT |
| `@babel/preset-typescript` | `7.29.17` | 전이 | MIT |
| `@babel/runtime` | `7.29.10` | 전이 | MIT |
| `@babel/template` | `7.29.17` | 전이 | MIT |
| `@babel/traverse` | `7.29.20` | 전이 | MIT |
| `@babel/types` | `7.29.20` | 전이 | MIT |
| `@expo/cli` | `58.1.26` | 전이 | MIT |
| `@expo/code-signing-certificates` | `0.0.7` | 전이 | MIT |
| `@expo/config` | `58.0.13` | 전이 | MIT |
| `@expo/config-plugins` | `58.0.14` | 전이 | MIT |
| `@expo/config-types` | `58.0.3` | 전이 | MIT |
| `@expo/devcert` | `1.2.2` | 전이 | MIT |
| `@expo/devtools` | `58.0.2` | 전이 | MIT |
| `@expo/dom-webview` | `58.0.2` | 전이 | MIT |
| `@expo/env` | `2.6.0` | 전이 | MIT |
| `@expo/fingerprint` | `0.21.10` | 전이 | MIT |
| `@expo/image-utils` | `0.12.7` | 전이 | MIT |
| `@expo/inline-modules` | `0.2.11` | 전이 | MIT |
| `@expo/json-file` | `11.2.1` | 전이 | MIT |
| `@expo/local-build-cache-provider` | `58.0.13` | 전이 | MIT |
| `@expo/log-box` | `58.0.16` | 전이 | MIT |
| `@expo/log-box-utils` | `58.0.2` | 전이 | MIT |
| `@expo/metro` | `58.0.0` | 전이 | MIT |
| `@expo/metro` | `58.1.1` | 전이 | MIT |
| `@expo/metro-config` | `58.0.28` | 전이 | MIT |
| `@expo/metro-file-map` | `58.0.10` | 전이 | MIT |
| `@expo/modules-macros-linux-arm64` | `0.33.0` | 전이 | MIT |
| `@expo/modules-macros-linux-x64` | `0.33.0` | 전이 | MIT |
| `@expo/modules-macros-win32-arm64` | `0.33.0` | 전이 | MIT |
| `@expo/modules-macros-win32-x64` | `0.33.0` | 전이 | MIT |
| `@expo/osascript` | `2.8.1` | 전이 | MIT |
| `@expo/package-manager` | `1.14.2` | 전이 | MIT |
| `@expo/platforms` | `58.0.1` | 전이 | MIT |
| `@expo/plist` | `0.10.2` | 전이 | MIT |
| `@expo/prebuild-config` | `58.0.21` | 전이 | MIT |
| `@expo/require-utils` | `58.0.6` | 전이 | MIT |
| `@expo/router-server` | `58.0.28` | 전이 | MIT |
| `@expo/schema-utils` | `58.0.3` | 전이 | MIT |
| `@expo/sdk-runtime-versions` | `1.0.1` | 전이 | MIT |
| `@expo/spawn-async` | `1.8.0` | 전이 | MIT |
| `@expo/sudo-prompt` | `9.3.2` | 전이 | MIT |
| `@expo/ws-tunnel` | `2.1.2` | 전이 | MIT |
| `@expo/xcpretty` | `4.4.7` | 전이 | MIT |
| `@isaacs/ttlcache` | `1.4.1` | 전이 | ISC |
| `@jest/schemas` | `29.6.3` | 전이 | MIT |
| `@jest/types` | `29.6.3` | 전이 | MIT |
| `@jridgewell/gen-mapping` | `0.3.13` | 전이 | MIT |
| `@jridgewell/remapping` | `2.3.5` | 전이 | MIT |
| `@jridgewell/resolve-uri` | `3.1.2` | 전이 | MIT |
| `@jridgewell/source-map` | `0.3.11` | 전이 | MIT |
| `@jridgewell/sourcemap-codec` | `1.6.0` | 전이 | MIT |
| `@jridgewell/trace-mapping` | `0.3.31` | 전이 | MIT |
| `@noxcturnal/noxcturnal-darwin-arm64` | `0.2.3` | 전이 | MIT |
| `@noxcturnal/noxcturnal-darwin-x64` | `0.2.3` | 전이 | MIT |
| `@noxcturnal/noxcturnal-linux-arm64-gnu` | `0.2.3` | 전이 | MIT |
| `@noxcturnal/noxcturnal-linux-arm64-musl` | `0.2.3` | 전이 | MIT |
| `@noxcturnal/noxcturnal-linux-x64-gnu` | `0.2.3` | 전이 | MIT |
| `@noxcturnal/noxcturnal-linux-x64-musl` | `0.2.3` | 전이 | MIT |
| `@noxcturnal/noxcturnal-win32-arm64-msvc` | `0.2.3` | 전이 | MIT |
| `@noxcturnal/noxcturnal-win32-x64-msvc` | `0.2.3` | 전이 | MIT |
| `@oxc-project/types` | `0.154.0` | 전이 | MIT |
| `@react-native/asset-utils` | `0.88.0` | 전이 | MIT |
| `@react-native/asset-utils` | `0.88.2` | 전이 | MIT |
| `@react-native/babel-plugin-codegen` | `0.88.2` | 전이 | MIT |
| `@react-native/codegen` | `0.88.0` | 전이 | MIT |
| `@react-native/codegen` | `0.88.2` | 전이 | MIT |
| `@react-native/community-cli-plugin` | `0.88.0` | 전이 | MIT |
| `@react-native/debugger-frontend` | `0.88.0` | 전이 | BSD-3-Clause |
| `@react-native/debugger-frontend` | `0.88.2` | 전이 | BSD-3-Clause |
| `@react-native/debugger-shell` | `0.88.0` | 전이 | MIT |
| `@react-native/debugger-shell` | `0.88.2` | 전이 | MIT |
| `@react-native/dev-middleware` | `0.88.0` | 전이 | MIT |
| `@react-native/dev-middleware` | `0.88.2` | 전이 | MIT |
| `@react-native/gradle-plugin` | `0.88.0` | 전이 | MIT |
| `@react-native/js-polyfills` | `0.88.2` | 전이 | MIT |
| `@react-native/normalize-colors` | `0.88.0` | 전이 | MIT |
| `@react-native/normalize-colors` | `0.88.1` | 전이 | MIT |
| `@react-native/virtualized-lists` | `0.88.0` | 전이 | MIT |
| `@react-navigation/bottom-tabs` | `7.21.0` | 직접 | MIT |
| `@react-navigation/core` | `7.24.0` | 전이 | MIT |
| `@react-navigation/elements` | `2.9.45` | 전이 | MIT |
| `@react-navigation/native` | `7.5.1` | 직접 | MIT |
| `@react-navigation/native-stack` | `7.21.0` | 직접 | MIT |
| `@react-navigation/routers` | `7.6.5` | 전이 | MIT |
| `@sinclair/typebox` | `0.27.12` | 전이 | MIT |
| `@types/babel__core` | `7.20.5` | 전이 | MIT |
| `@types/babel__generator` | `7.27.1` | 전이 | MIT |
| `@types/babel__template` | `7.4.4` | 전이 | MIT |
| `@types/babel__traverse` | `7.28.0` | 전이 | MIT |
| `@types/connect` | `3.4.38` | 전이 | MIT |
| `@types/istanbul-lib-coverage` | `2.0.6` | 전이 | MIT |
| `@types/istanbul-lib-report` | `3.0.3` | 전이 | MIT |
| `@types/istanbul-reports` | `3.0.4` | 전이 | MIT |
| `@types/node` | `26.6.5` | 전이 | MIT |
| `@types/source-map` | `0.5.2` | 전이 | MIT |
| `@types/ws` | `7.4.7` | 전이 | MIT |
| `@types/yargs` | `17.0.35` | 전이 | MIT |
| `@types/yargs-parser` | `21.0.3` | 전이 | MIT |
| `@ungap/structured-clone` | `1.4.0` | 전이 | ISC |
| `@xmldom/xmldom` | `0.8.15` | 전이 | MIT |
| `@xmldom/xmldom` | `0.9.12` | 전이 | MIT |
| `2g` | `1.0.1` | 전이 | MIT |
| `abort-controller` | `3.0.0` | 전이 | MIT |
| `accepts` | `1.3.9` | 전이 | MIT |
| `accepts` | `2.0.0` | 전이 | MIT |
| `acorn` | `8.19.0` | 전이 | MIT |
| `agent-base` | `7.1.4` | 전이 | MIT |
| `agent-cli-detector` | `0.1.8` | 전이 | MIT |
| `anser` | `1.4.10` | 전이 | MIT |
| `ansi-escapes` | `4.3.2` | 전이 | MIT |
| `ansi-regex` | `4.1.1` | 전이 | MIT |
| `ansi-regex` | `5.0.1` | 전이 | MIT |
| `ansi-styles` | `3.2.1` | 전이 | MIT |
| `ansi-styles` | `4.3.0` | 전이 | MIT |
| `ansi-styles` | `5.2.0` | 전이 | MIT |
| `arg` | `5.0.2` | 전이 | MIT |
| `argparse` | `2.0.1` | 전이 | Python-2.0 |
| `asap` | `2.0.6` | 전이 | MIT |
| `babel-plugin-polyfill-corejs2` | `0.4.17` | 전이 | MIT |
| `babel-plugin-polyfill-corejs3` | `0.13.0` | 전이 | MIT |
| `babel-plugin-polyfill-regenerator` | `0.6.8` | 전이 | MIT |
| `babel-plugin-react-compiler` | `1.0.0` | 전이 | MIT |
| `babel-plugin-react-native-web` | `0.21.4` | 전이 | MIT |
| `babel-plugin-transform-flow-enums` | `0.0.2` | 전이 | MIT |
| `babel-preset-expo` | `58.0.31` | 전이 | MIT |
| `badgin` | `1.2.3` | 전이 | MIT |
| `balanced-match` | `4.0.4` | 전이 | MIT |
| `base64-js` | `1.5.1` | 전이 | MIT |
| `baseline-browser-mapping` | `2.11.46` | 전이 | Apache-2.0 |
| `big-integer` | `1.6.52` | 전이 | Unlicense |
| `bplist-creator` | `0.1.0` | 전이 | MIT |
| `bplist-parser` | `0.3.1` | 전이 | MIT |
| `brace-expansion` | `5.1.6` | 전이 | MIT |
| `braces` | `3.0.3` | 전이 | MIT |
| `browserslist` | `4.30.0` | 전이 | MIT |
| `bser` | `2.1.2` | 전이 | MIT |
| `buffer-from` | `1.1.2` | 전이 | MIT |
| `bytes` | `3.1.2` | 전이 | MIT |
| `camelcase` | `6.3.0` | 전이 | MIT |
| `caniuse-lite` | `1.0.30001835` | 전이 | CC-BY-4.0 |
| `chalk` | `2.4.2` | 전이 | MIT |
| `chalk` | `4.1.2` | 전이 | MIT |
| `ci-info` | `3.9.0` | 전이 | MIT |
| `cli-cursor` | `2.1.0` | 전이 | MIT |
| `cli-spinners` | `2.9.2` | 전이 | MIT |
| `cliui` | `8.0.1` | 전이 | ISC |
| `clone` | `1.0.4` | 전이 | MIT |
| `color` | `4.2.3` | 전이 | MIT |
| `color-convert` | `1.9.3` | 전이 | MIT |
| `color-convert` | `2.0.1` | 전이 | MIT |
| `color-name` | `1.1.3` | 전이 | MIT |
| `color-name` | `1.1.4` | 전이 | MIT |
| `color-string` | `1.9.1` | 전이 | MIT |
| `commander` | `12.1.0` | 전이 | MIT |
| `commander` | `2.20.3` | 전이 | MIT |
| `commander` | `7.2.0` | 전이 | MIT |
| `compressible` | `2.0.18` | 전이 | MIT |
| `compression` | `1.8.2` | 전이 | MIT |
| `connect` | `3.7.0` | 전이 | MIT |
| `content-type` | `2.1.0` | 전이 | MIT |
| `convert-source-map` | `2.0.0` | 전이 | MIT |
| `core-js-compat` | `3.52.0` | 전이 | MIT |
| `cross-spawn` | `7.1.2` | 전이 | MIT |
| `debug` | `2.6.9` | 전이 | MIT |
| `debug` | `3.2.7` | 전이 | MIT |
| `debug` | `4.4.3` | 전이 | MIT |
| `defaults` | `1.0.4` | 전이 | MIT |
| `define-lazy-prop` | `2.0.0` | 전이 | MIT |
| `depd` | `2.0.0` | 전이 | MIT |
| `destroy` | `1.2.0` | 전이 | MIT |
| `detect-libc` | `2.1.2` | 전이 | Apache-2.0 |
| `dnssd-advertise` | `1.1.6` | 전이 | MIT |
| `ee-first` | `1.1.1` | 전이 | MIT |
| `electron-to-chromium` | `1.5.513` | 전이 | ISC |
| `emoji-regex` | `8.0.0` | 전이 | MIT |
| `encodeurl` | `1.0.2` | 전이 | MIT |
| `encodeurl` | `2.0.0` | 전이 | MIT |
| `error-stack-parser` | `2.1.4` | 전이 | MIT |
| `es-errors` | `1.3.0` | 전이 | MIT |
| `escalade` | `3.2.0` | 전이 | MIT |
| `escape-html` | `1.0.3` | 전이 | MIT |
| `escape-string-regexp` | `1.0.5` | 전이 | MIT |
| `escape-string-regexp` | `4.0.0` | 전이 | MIT |
| `etag` | `1.8.1` | 전이 | MIT |
| `event-target-shim` | `5.0.1` | 전이 | MIT |
| `expo` | `58.0.26` | 직접 | MIT |
| `expo-application` | `58.1.2` | 전이 | MIT |
| `expo-asset` | `58.0.21` | 전이 | MIT |
| `expo-constants` | `58.0.16` | 전이 | MIT |
| `expo-crypto` | `58.0.7` | 직접 | MIT |
| `expo-dev-client` | `58.0.14` | 직접 | MIT |
| `expo-dev-launcher` | `58.0.14` | 전이 | MIT |
| `expo-dev-menu` | `58.0.11` | 전이 | MIT |
| `expo-dev-menu-interface` | `58.0.1` | 전이 | MIT |
| `expo-document-picker` | `58.0.5` | 직접 | MIT |
| `expo-file-system` | `58.0.13` | 직접 | MIT |
| `expo-file-system` | `58.0.18` | 전이 | MIT |
| `expo-font` | `58.0.12` | 직접 | MIT |
| `expo-image-loader` | `58.0.3` | 전이 | MIT |
| `expo-image-picker` | `58.0.10` | 직접 | MIT |
| `expo-json-utils` | `58.0.1` | 전이 | MIT |
| `expo-keep-awake` | `58.0.4` | 전이 | MIT |
| `expo-manifests` | `58.0.1` | 전이 | MIT |
| `expo-modules-autolinking` | `58.1.0` | 전이 | MIT |
| `expo-modules-cli` | `0.5.0` | 전이 | MIT |
| `expo-modules-core` | `58.1.0` | 전이 | MIT |
| `expo-modules-jsi` | `58.0.24` | 전이 | MIT |
| `expo-modules-macros` | `0.33.0` | 전이 | MIT |
| `expo-notifications` | `58.1.9` | 직접 | MIT |
| `expo-secure-store` | `58.0.2` | 직접 | MIT |
| `expo-server` | `58.1.2` | 전이 | MIT |
| `expo-status-bar` | `58.0.3` | 직접 | MIT |
| `expo-updates-interface` | `58.0.1` | 전이 | MIT |
| `expo-web-browser` | `58.0.6` | 직접 | MIT |
| `exponential-backoff` | `3.1.3` | 전이 | Apache-2.0 |
| `fast-deep-equal` | `3.1.3` | 전이 | MIT |
| `fb-dotslash` | `0.5.8` | 전이 | (MIT OR Apache-2.0) |
| `fb-watchman` | `2.0.4` | 전이 | MIT |
| `fdir` | `6.5.0` | 전이 | MIT |
| `fetch-nodeshim` | `0.4.12` | 전이 | MIT |
| `fill-range` | `7.1.1` | 전이 | MIT |
| `finalhandler` | `1.1.2` | 전이 | MIT |
| `flow-enums-runtime` | `0.0.6` | 전이 | MIT |
| `flow-estree` | `0.327.0` | 전이 | MIT |
| `flow-estree` | `0.331.0` | 전이 | MIT |
| `flow-estree` | `0.340.0` | 전이 | MIT |
| `flow-parser` | `0.327.0` | 전이 | MIT |
| `flow-parser` | `0.331.0` | 전이 | MIT |
| `flow-parser` | `0.340.0` | 전이 | MIT |
| `fresh` | `0.5.2` | 전이 | MIT |
| `function-bind` | `1.1.2` | 전이 | MIT |
| `gensync` | `1.0.0-beta.2` | 전이 | MIT |
| `get-caller-file` | `2.0.5` | 전이 | ISC |
| `graceful-fs` | `4.2.11` | 전이 | ISC |
| `has-flag` | `3.0.0` | 전이 | MIT |
| `has-flag` | `4.0.0` | 전이 | MIT |
| `hasown` | `2.0.4` | 전이 | MIT |
| `hermes-compiler` | `260318099.0.4` | 전이 | MIT |
| `hosted-git-info` | `7.0.2` | 전이 | ISC |
| `http-errors` | `2.0.1` | 전이 | MIT |
| `https-proxy-agent` | `7.0.6` | 전이 | MIT |
| `ignore` | `5.3.2` | 전이 | MIT |
| `inherits` | `2.0.4` | 전이 | ISC |
| `invariant` | `2.2.4` | 전이 | MIT |
| `is-arrayish` | `0.3.4` | 전이 | MIT |
| `is-core-module` | `2.19.0` | 전이 | MIT |
| `is-docker` | `2.2.1` | 전이 | MIT |
| `is-fullwidth-code-point` | `3.0.0` | 전이 | MIT |
| `is-number` | `7.0.0` | 전이 | MIT |
| `is-wsl` | `2.2.0` | 전이 | MIT |
| `isexe` | `2.0.0` | 전이 | ISC |
| `jest-get-type` | `29.6.3` | 전이 | MIT |
| `jest-util` | `29.7.0` | 전이 | MIT |
| `jest-validate` | `29.7.0` | 전이 | MIT |
| `jest-worker` | `29.7.0` | 전이 | MIT |
| `jimp-compact` | `0.16.1` | 전이 | MIT |
| `js-tokens` | `4.0.0` | 전이 | MIT |
| `js-yaml` | `4.3.3` | 전이 | MIT |
| `jsc-safe-url` | `0.2.4` | 전이 | 0BSD |
| `jsesc` | `3.1.0` | 전이 | MIT |
| `json5` | `2.2.3` | 전이 | MIT |
| `kleur` | `3.0.3` | 전이 | MIT |
| `lan-network` | `0.2.1` | 전이 | MIT |
| `leven` | `3.1.0` | 전이 | MIT |
| `lightningcss` | `1.33.0` | 전이 | MPL-2.0 |
| `lightningcss-android-arm64` | `1.33.0` | 전이 | MPL-2.0 |
| `lightningcss-darwin-arm64` | `1.33.0` | 전이 | MPL-2.0 |
| `lightningcss-darwin-x64` | `1.33.0` | 전이 | MPL-2.0 |
| `lightningcss-freebsd-x64` | `1.33.0` | 전이 | MPL-2.0 |
| `lightningcss-linux-arm-gnueabihf` | `1.33.0` | 전이 | MPL-2.0 |
| `lightningcss-linux-arm64-gnu` | `1.33.0` | 전이 | MPL-2.0 |
| `lightningcss-linux-arm64-musl` | `1.33.0` | 전이 | MPL-2.0 |
| `lightningcss-linux-x64-gnu` | `1.33.0` | 전이 | MPL-2.0 |
| `lightningcss-linux-x64-musl` | `1.33.0` | 전이 | MPL-2.0 |
| `lightningcss-win32-arm64-msvc` | `1.33.0` | 전이 | MPL-2.0 |
| `lightningcss-win32-x64-msvc` | `1.33.0` | 전이 | MPL-2.0 |
| `lodash.debounce` | `4.0.8` | 전이 | MIT |
| `lodash.throttle` | `4.1.1` | 전이 | MIT |
| `log-symbols` | `2.2.0` | 전이 | MIT |
| `loose-envify` | `1.4.0` | 전이 | MIT |
| `lru-cache` | `10.4.3` | 전이 | ISC |
| `lru-cache` | `5.1.1` | 전이 | ISC |
| `memoize-one` | `5.2.1` | 전이 | MIT |
| `merge-stream` | `2.0.0` | 전이 | MIT |
| `metro` | `0.87.1` | 전이 | MIT |
| `metro` | `0.88.2` | 전이 | MIT |
| `metro-babel-transformer` | `0.87.1` | 전이 | MIT |
| `metro-babel-transformer` | `0.88.2` | 전이 | MIT |
| `metro-cache` | `0.87.1` | 전이 | MIT |
| `metro-cache` | `0.88.2` | 전이 | MIT |
| `metro-cache-key` | `0.87.1` | 전이 | MIT |
| `metro-cache-key` | `0.88.2` | 전이 | MIT |
| `metro-config` | `0.87.1` | 전이 | MIT |
| `metro-config` | `0.88.2` | 전이 | MIT |
| `metro-core` | `0.87.1` | 전이 | MIT |
| `metro-core` | `0.88.2` | 전이 | MIT |
| `metro-file-map` | `0.87.1` | 전이 | MIT |
| `metro-file-map` | `0.88.2` | 전이 | MIT |
| `metro-minify-terser` | `0.87.1` | 전이 | MIT |
| `metro-minify-terser` | `0.88.2` | 전이 | MIT |
| `metro-resolver` | `0.87.1` | 전이 | MIT |
| `metro-resolver` | `0.88.2` | 전이 | MIT |
| `metro-runtime` | `0.87.1` | 전이 | MIT |
| `metro-runtime` | `0.88.2` | 전이 | MIT |
| `metro-source-map` | `0.87.1` | 전이 | MIT |
| `metro-source-map` | `0.88.2` | 전이 | MIT |
| `metro-symbolicate` | `0.87.1` | 전이 | MIT |
| `metro-symbolicate` | `0.88.2` | 전이 | MIT |
| `metro-transform-plugins` | `0.87.1` | 전이 | MIT |
| `metro-transform-plugins` | `0.88.2` | 전이 | MIT |
| `metro-transform-worker` | `0.87.1` | 전이 | MIT |
| `metro-transform-worker` | `0.88.2` | 전이 | MIT |
| `micromatch` | `4.0.8` | 전이 | MIT |
| `mime` | `1.6.0` | 전이 | MIT |
| `mime-db` | `1.52.0` | 전이 | MIT |
| `mime-db` | `1.54.0` | 전이 | MIT |
| `mime-types` | `2.1.35` | 전이 | MIT |
| `mime-types` | `3.0.2` | 전이 | MIT |
| `mimic-fn` | `1.2.0` | 전이 | MIT |
| `minimatch` | `10.2.6` | 전이 | BlueOak-1.0.0 |
| `ms` | `2.0.0` | 전이 | MIT |
| `ms` | `2.1.3` | 전이 | MIT |
| `multitars` | `1.0.6` | 전이 | MIT |
| `nanoid` | `3.3.20` | 전이 | MIT |
| `negotiator` | `0.6.5` | 전이 | MIT |
| `negotiator` | `1.1.0` | 전이 | MIT |
| `node-forge` | `1.4.5` | 전이 | (BSD-3-Clause OR GPL-2.0) |
| `node-int64` | `0.4.0` | 전이 | MIT |
| `node-releases` | `2.0.70` | 전이 | MIT |
| `noxcturnal` | `0.2.3` | 전이 | MIT |
| `npm-package-arg` | `11.0.3` | 전이 | ISC |
| `nullthrows` | `1.1.1` | 전이 | MIT |
| `ob1` | `0.87.1` | 전이 | MIT |
| `ob1` | `0.88.2` | 전이 | MIT |
| `on-finished` | `2.3.0` | 전이 | MIT |
| `on-finished` | `2.4.1` | 전이 | MIT |
| `on-headers` | `1.1.0` | 전이 | MIT |
| `onetime` | `2.0.1` | 전이 | MIT |
| `open` | `8.4.2` | 전이 | MIT |
| `ora` | `3.4.0` | 전이 | MIT |
| `parse-png` | `2.1.0` | 전이 | MIT |
| `parseurl` | `1.3.3` | 전이 | MIT |
| `path-key` | `3.1.1` | 전이 | MIT |
| `path-parse` | `1.0.7` | 전이 | MIT |
| `picocolors` | `1.1.1` | 전이 | ISC |
| `picomatch` | `2.3.2` | 전이 | MIT |
| `picomatch` | `4.0.7` | 전이 | MIT |
| `plist` | `3.1.1` | 전이 | MIT |
| `pngjs` | `3.4.0` | 전이 | MIT |
| `postcss` | `8.5.35` | 전이 | MIT |
| `pretendard` | `1.3.9` | 직접 | OFL-1.1 |
| `pretty-format` | `29.7.0` | 전이 | MIT |
| `proc-log` | `4.2.0` | 전이 | ISC |
| `progress` | `2.0.3` | 전이 | MIT |
| `promise` | `8.3.0` | 전이 | MIT |
| `prompts` | `2.4.2` | 전이 | MIT |
| `range-parser` | `1.2.1` | 전이 | MIT |
| `react` | `19.3.0` | 직접 | MIT |
| `react-devtools-core` | `6.1.5` | 전이 | MIT |
| `react-freeze` | `1.0.4` | 전이 | MIT |
| `react-is` | `18.3.1` | 전이 | MIT |
| `react-is` | `19.3.1` | 전이 | MIT |
| `react-native` | `0.88.0` | 직접 | MIT |
| `react-native-safe-area-context` | `5.11.1` | 직접 | MIT |
| `react-native-screens` | `4.30.1` | 직접 | MIT |
| `react-refresh` | `0.14.2` | 전이 | MIT |
| `regenerate` | `1.5.0` | 전이 | MIT |
| `regenerate-unicode-properties` | `10.3.0` | 전이 | MIT |
| `regenerator-runtime` | `0.13.11` | 전이 | MIT |
| `regexpu-core` | `6.6.0` | 전이 | MIT |
| `regjsgen` | `0.9.0` | 전이 | MIT |
| `regjsparser` | `1.0.2` | 전이 | BSD-2-Clause |
| `require-directory` | `2.1.1` | 전이 | MIT |
| `resolve` | `1.22.14` | 전이 | MIT |
| `resolve-from` | `5.0.0` | 전이 | MIT |
| `resolve-workspace-root` | `2.0.1` | 전이 | MIT |
| `restore-cursor` | `2.0.0` | 전이 | MIT |
| `safe-buffer` | `5.2.1` | 전이 | MIT |
| `sandbox-cli-detector` | `0.2.0` | 전이 | MIT |
| `sax` | `2.0.0` | 전이 | BlueOak-1.0.0 |
| `scheduler` | `0.28.0` | 전이 | MIT |
| `semver` | `6.3.2` | 전이 | ISC |
| `semver` | `7.8.6` | 전이 | ISC |
| `send` | `0.19.2` | 전이 | MIT |
| `serialize-error` | `2.1.0` | 전이 | MIT |
| `serve-static` | `1.16.3` | 전이 | MIT |
| `setprototypeof` | `1.2.0` | 전이 | ISC |
| `sf-symbols-typescript` | `2.2.0` | 전이 | MIT |
| `shebang-command` | `2.0.0` | 전이 | MIT |
| `shebang-regex` | `3.0.0` | 전이 | MIT |
| `shell-quote` | `1.12.0` | 전이 | MIT |
| `signal-exit` | `3.0.7` | 전이 | ISC |
| `simple-plist` | `1.3.1` | 전이 | MIT |
| `simple-swizzle` | `0.2.4` | 전이 | MIT |
| `sisteransi` | `1.0.5` | 전이 | MIT |
| `slugify` | `1.6.9` | 전이 | MIT |
| `source-map` | `0.5.7` | 전이 | BSD-3-Clause |
| `source-map` | `0.6.1` | 전이 | BSD-3-Clause |
| `source-map-js` | `1.3.0` | 전이 | BSD-3-Clause |
| `source-map-support` | `0.5.21` | 전이 | MIT |
| `stackframe` | `1.3.4` | 전이 | MIT |
| `stacktrace-parser` | `0.1.11` | 전이 | MIT |
| `standard-navigation` | `0.0.8` | 전이 | MIT |
| `statuses` | `1.5.0` | 전이 | MIT |
| `statuses` | `2.0.2` | 전이 | MIT |
| `stream-buffers` | `2.2.0` | 전이 | Unlicense |
| `string-width` | `4.2.3` | 전이 | MIT |
| `strip-ansi` | `5.2.0` | 전이 | MIT |
| `strip-ansi` | `6.0.1` | 전이 | MIT |
| `structured-headers` | `0.4.1` | 전이 | MIT |
| `supports-color` | `5.5.0` | 전이 | MIT |
| `supports-color` | `7.2.0` | 전이 | MIT |
| `supports-color` | `8.1.1` | 전이 | MIT |
| `supports-hyperlinks` | `2.3.0` | 전이 | MIT |
| `supports-preserve-symlinks-flag` | `1.0.0` | 전이 | MIT |
| `terminal-link` | `2.1.1` | 전이 | MIT |
| `terser` | `5.51.4` | 전이 | BSD-2-Clause |
| `throat` | `5.0.0` | 전이 | MIT |
| `tinyglobby` | `0.2.17` | 전이 | MIT |
| `to-regex-range` | `5.0.1` | 전이 | MIT |
| `toidentifier` | `1.0.1` | 전이 | MIT |
| `toqr` | `0.1.1` | 전이 | MIT |
| `type-fest` | `0.21.3` | 전이 | (MIT OR CC0-1.0) |
| `type-fest` | `0.7.1` | 전이 | (MIT OR CC0-1.0) |
| `undici-types` | `8.9.0` | 전이 | MIT |
| `unicode-canonical-property-names-ecmascript` | `2.0.1` | 전이 | MIT |
| `unicode-match-property-ecmascript` | `2.0.0` | 전이 | MIT |
| `unicode-match-property-value-ecmascript` | `2.2.1` | 전이 | MIT |
| `unicode-property-aliases-ecmascript` | `2.2.0` | 전이 | MIT |
| `unpipe` | `1.0.0` | 전이 | MIT |
| `update-browserslist-db` | `1.4.0` | 전이 | MIT |
| `use-latest-callback` | `0.2.6` | 전이 | MIT |
| `use-sync-external-store` | `1.7.0` | 전이 | MIT |
| `utils-merge` | `1.0.1` | 전이 | MIT |
| `validate-npm-package-name` | `5.0.1` | 전이 | ISC |
| `vary` | `1.1.2` | 전이 | MIT |
| `vlq` | `1.0.1` | 전이 | MIT |
| `warn-once` | `0.1.1` | 전이 | MIT |
| `wcwidth` | `1.0.1` | 전이 | MIT |
| `whatwg-fetch` | `3.6.20` | 전이 | MIT |
| `whatwg-url-minimum` | `0.2.0` | 전이 | MIT |
| `which` | `2.0.2` | 전이 | ISC |
| `wrap-ansi` | `7.0.0` | 전이 | MIT |
| `ws` | `7.5.16` | 전이 | MIT |
| `ws` | `8.23.4` | 전이 | MIT |
| `xcode` | `4.0.0` | 전이 | Apache-2.0 |
| `xml2js` | `0.6.0` | 전이 | MIT |
| `xmlbuilder` | `11.0.1` | 전이 | MIT |
| `xmlbuilder` | `15.1.1` | 전이 | MIT |
| `y18n` | `5.0.8` | 전이 | ISC |
| `yallist` | `3.1.1` | 전이 | ISC |
| `yargs` | `17.7.3` | 전이 | MIT |
| `yargs-parser` | `21.1.1` | 전이 | ISC |

</details>

## 4. 주요 라이선스 원문 및 안내

### Pretendard (SIL Open Font License 1.1)

```text
Copyright (c) 2021, Kil Hyung-jin (https://github.com/orioncactus/pretendard),
with Reserved Font Name 'Pretendard'.

Copyright 2014-2021 Adobe (http://www.adobe.com/),
with Reserved Font Name 'Source'.
Source is a trademark of Adobe in the United States and/or other countries.

Copyright (c) 2016 The Inter Project Authors (https://github.com/rsms/inter),
with Reserved Font Name 'Inter'.

Copyright 2021 The M+ FONTS Project Authors (https://github.com/coz-m/MPLUS_FONTS),
with Reserved Font Name 'M PLUS 1'.

This Font Software is licensed under the SIL Open Font License, Version 1.1.
This license is copied below, and is also available with a FAQ at:
https://scripts.sil.org/OFL


-----------------------------------------------------------
SIL OPEN FONT LICENSE Version 1.1 - 26 February 2007
-----------------------------------------------------------

PREAMBLE
The goals of the Open Font License (OFL) are to stimulate worldwide
development of collaborative font projects, to support the font creation
efforts of academic and linguistic communities, and to provide a free and
open framework in which fonts may be shared and improved in partnership
with others.

The OFL allows the licensed fonts to be used, studied, modified and
redistributed freely as long as they are not sold by themselves. The
fonts, including any derivative works, can be bundled, embedded,
redistributed and/or sold with any software provided that any reserved
names are not used by derivative works. The fonts and derivatives,
however, cannot be released under any other type of license. The
requirement for fonts to remain under this license does not apply
to any document created using the fonts or their derivatives.

DEFINITIONS
"Font Software" refers to the set of files released by the Copyright
Holder(s) under this license and clearly marked as such. This may
include source files, build scripts and documentation.

"Reserved Font Name" refers to any names specified as such after the
copyright statement(s).

"Original Version" refers to the collection of Font Software components as
distributed by the Copyright Holder(s).

"Modified Version" refers to any derivative made by adding to, deleting,
or substituting -- in part or in whole -- any of the components of the
Original Version, by changing formats or by porting the Font Software to a
new environment.

"Author" refers to any designer, engineer, programmer, technical
writer or other person who contributed to the Font Software.

PERMISSION & CONDITIONS
Permission is hereby granted, free of charge, to any person obtaining
a copy of the Font Software, to use, study, copy, merge, publish,
distribute, sublicense, and/or sell modified and unmodified copies of the
Font Software, subject to the following conditions:

1) Neither the Font Software nor any of its individual components,
in Original or Modified Versions, may be sold by itself.

2) Original or Modified Versions of the Font Software may be bundled,
redistributed and/or sold with any software, provided that each copy
contains the above copyright notice and this license. These can be
included either as stand-alone text files, human-readable headers or
in the appropriate machine-readable metadata fields within text or
binary files as long as those fields can be easily viewed by the user.

3) No Modified Version of the Font Software may use the Reserved Font
Name(s) unless explicit written permission is granted by the corresponding
Copyright Holder. This restriction only applies to the primary font name as
presented to the users.

4) The name(s) of the Copyright Holder(s) or the Author(s) of the Font
Software shall not be used to promote, endorse or advertise any
Modified Version, except to acknowledge the contribution(s) of the
Copyright Holder(s) and the Author(s) or with their explicit written
permission.

5) The Font Software, modified or unmodified, in part or in whole,
must be distributed entirely under this license, and must not be
distributed under any other license. The requirement for fonts to
remain under this license does not apply to any document created
using the Font Software.

TERMINATION
This license becomes null and void if any of the above conditions are
not met.

DISCLAIMER
THE FONT SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO ANY WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE COPYRIGHT HOLDER BE LIABLE FOR ANY CLAIM, DAMAGES
OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE,
ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR
OTHER DEALINGS IN THE SOFTWARE.
```

### Electron (MIT License)

Chromium, V8, Node.js 등 Electron에 내장된 서드파티 구성 요소의 상세 고지는 배포 폴더 루트의 `LICENSES.chromium.html`에서 확인할 수 있습니다.

```text
Copyright (c) Electron contributors
Copyright (c) 2013-2020 GitHub Inc.

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND
NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION
OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION
WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.
```

### Apache License 2.0

`electron-squirrel-startup` 등 Apache-2.0이 적용되는 패키지는 Apache License, Version 2.0 조건을 따릅니다. 공식 전문은 https://www.apache.org/licenses/LICENSE-2.0 에서 확인할 수 있습니다.

## 5. 갱신 및 검증

의존성이나 벤더 모듈이 바뀌면 저장소 루트에서 다음 명령으로 이 문서를 갱신하고 일치 여부를 확인합니다.

```powershell
npm run notices:generate
npm run notices:check
```
