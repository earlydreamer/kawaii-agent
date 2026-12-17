# 내장 캐릭터 에셋 (char)

`Avatar` 컴포넌트가 아바타 팩을 선택하지 않았을 때 쓰는 내장 PNG다. 모두 같은
321×291 RGBA 캔버스에 발끝·가로 중앙이 정렬돼 있다.

## 매핑

| 파일 | 상태 키 | 원본 스프라이트 |
| --- | --- | --- |
| `idle.png` | `idle` | `04_confident` |
| `thinking.png` | `thinking` | `05_question` |
| `speaking.png` | `speaking` | `02_delighted` |
| `working.png` | `working` | `06_focused` |
| `awaiting.png` | `awaiting-action` | `12_surprised` |
| `error.png` | `error` | `16_worried` |
| `tool-error.png` | `tool-error` | `13_flustered` |
| `done.png` | `done` | `20_lets_go` |
| `ok.png` | `ok` | `15_ok` |
| `greeting.png` | `greeting` | `01_wave` |
| `sleepy.png` | `sleepy` | `07_sleepy` |

## 재생성

원본 시트(`source-spritesheet.png`, 4×5)는 Hermes 프로필 에셋에 있고 수정하지
않는다. 덩어리 단위 재분할·배경 제거·기준선 정렬은 스크립트가 수행한다.

```bash
python -m pip install -r scripts/requirements.txt  # Pillow · NumPy
python scripts/split-emotes.py \
  --sheet "<HERMES>/runtime/profiles/charlotte/assets/emotes/charlotte/source-spritesheet.png" \
  --out-dir <임시 출력> \
  --app-dir src/renderer/assets/char
```

`--out-dir`에는 20종 전체와 `comparison.png`(전종 비교 이미지)가 나오고,
`--app-dir`에는 위 표의 11종만 복사된다.

## 라이선스

이 디렉터리의 캐릭터 일러스트와 표정 이미지는 MIT 라이선스 적용 대상이 아니며, 루트의 [`ASSET_LICENSE.md`](../../../../ASSET_LICENSE.md)를 따릅니다.
