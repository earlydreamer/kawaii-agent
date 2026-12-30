# 使わせてもらっている物 / Third-Party Notices

このリポジトリのプログラムは、下に挙げた物のほかは、どれも MIT License（[LICENSE](LICENSE)）です。もとにした [Keshin2D](https://github.com/rotejin/Keshin2D)（ろてじんさん。MIT License）の著作権表示は、LICENSE に残しています。同梱のうさぎ・うさぎv2・あくま・くろ・しろの絵（`models/usagi/`・`models/akuma/`・`models/kuro/`・`models/shiro/`・`models/usagi_agy/` の絵、`partsgen/chars/usagi/src.png`・`partsgen/chars/akuma/src.png`・`partsgen/chars/kuro/src.png`・`partsgen/chars/shiro/src.png`、`docs/images/` の絵）は、Kakko の作品で、MIT とは別の条件です（README の「ライセンス」）。

The code in this repository, other than the items listed below, is under the MIT License ([LICENSE](LICENSE)). The copyright notice of the original [Keshin2D](https://github.com/rotejin/Keshin2D) (by rotejin, MIT License) is kept in LICENSE. The bundled usagi, usagi_agy, akuma, kuro and shiro artwork (the images in `models/usagi/`, `models/usagi_agy/`, `models/akuma/`, `models/kuro/` and `models/shiro/`, `partsgen/chars/usagi/src.png`, `partsgen/chars/akuma/src.png`, `partsgen/chars/kuro/src.png` and `partsgen/chars/shiro/src.png`, and the images in `docs/images/`) is Kakko's work and is under its own terms, separate from the MIT License (see "License" in the README).

## このリポジトリに入っている物 / Included in this repository

### PuruPuru PNGTuber（瞳のぷるん）

- 元: https://github.com/rotejin/PuruPuruPNGTuber （Copyright 2026 masa）
- ライセンス: Apache License 2.0（全文は [LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt)）
- 使った所:
  - `js/sway.js` の「瞳のぷるん」（まばたきのあとの伸び縮みの時間曲線、左右の目のずれ、うるみのゆらめき）。元の `app.js` の式と定数（`computeBounceXY`・`updateHighlightPulse`・`tearLensWarpPoint` の考え方）を、このエンジン向けに書き直して使っています。
  - `js/input/auto.js` の自動まばたきの時間と割合（元の `blinkEventSteps`）。
  - 画像は使っていません。

The "iris bounce" in `js/sway.js` (the post-blink squash-and-stretch curve, left/right eye offset and wet shimmer) and the automatic blink timing in `js/input/auto.js` (`blinkEventSteps`) are adapted from the formulas and constants in `app.js` of PuruPuru PNGTuber (Apache License 2.0). The code was rewritten for this engine; no images are used.

### MediaPipe Tasks Vision（Web カメラの顔・体・手の追跡）

- 提供: Google（https://github.com/google-ai-edge/mediapipe）
- ライセンス: Apache License 2.0（全文は [LICENSES/Apache-2.0.txt](LICENSES/Apache-2.0.txt)。配布物の `package.json` の `"license": "Apache-2.0"`）
- 同梱した物（`vendor/mediapipe/`。手を加えていない。チェックサムは `vendor/mediapipe/SHASUMS256.txt`）:
  - `tasks-vision/0.10.14/`: npm の `@mediapipe/tasks-vision@0.10.14` の `vision_bundle.mjs`（と `.map`）、`wasm/`
  - `face_landmarker/float16/1/face_landmarker.task`: https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task
  - `pose_landmarker_lite/float16/1/pose_landmarker_lite.task`: https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task
  - `hand_landmarker/float16/1/hand_landmarker.task`: https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task
- 画面で「Web カメラ」を押したときだけ読み込みます（体と手のモデルは、パネルで「体」「手」を入れたときだけ）。追跡はブラウザの中で行い、カメラの映像は送りません。

MediaPipe Tasks Vision 0.10.14 (Apache License 2.0, by Google) and the Face, Pose (lite) and Hand Landmarker models are bundled unmodified in `vendor/mediapipe/` (checksums in `SHASUMS256.txt`). They are loaded only when the "Web camera" mode is selected (the pose and hand models only when body or hand tracking is switched on). Tracking runs in the browser; camera frames are not uploaded.

## 商標 / Trademarks

文書の中で、説明のために、ほかの製品の名前（Live2D・Photoshop・OBS など）を出しています。それぞれ、その権利者の商標または登録商標で、このプロジェクトは、どの権利者とも関係がありません。

Product names mentioned in the documents (such as Live2D, Photoshop, and OBS) are trademarks or registered trademarks of their respective owners. This project is not affiliated with any of them.

## キャラを作る道具が使う物（同梱していません） / Used by the character tools (not bundled)

各自で入手して、それぞれのライセンス・利用規約に従って使ってください。

| もの | 用途 | 入手・ライセンス |
|---|---|---|
| Codex CLI（OpenAI） | 絵を描かせる（画像生成） | OpenAI の利用規約に従います |
| Real-ESRGAN（`realesrgan-ncnn-vulkan` とモデル `realesrgan-x4plus-anime`） | 絵を拡大する | [partsgen/UPSCALER.md](partsgen/UPSCALER.md)（`pipeline.py install-upscaler` が、使う人の PC へ、配布元から取ってくる。このリポジトリには入っていない） |
| NumPy・OpenCV（`opencv-python`）・Pillow | 絵の処理 | `pip` で入れます（それぞれ BSD・Apache 2.0・MIT-CMU 系のライセンス） |
| Node.js、Google Chrome / Microsoft Edge | 確認の撮影 | それぞれの配布元 |
