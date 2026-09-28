#!/usr/bin/env python3
"""샬럿 이모트 스프라이트시트 재분할 (#309 / UX7)

원본 `source-spritesheet.png`(1122x1402, 불투명 근백색 배경)를 고정 4x5 그리드로
자른 뒤 배경을 지운 기존 팩은 옆 셀 조각이 남거나 말풍선이 잘리는 문제가 있었다.
이 스크립트는 덩어리(연결 요소) 단위로 다시 나누고 모든 이모트를 같은 캔버스에
발끝·가로 중앙 기준으로 정렬한다.

절차:
  1. 테두리에서 시작하는 flood fill로 배경을 제거한다 — 외곽선에 둘러싸인 흰 내부
     (눈·말풍선 안쪽)는 배경으로 오인하지 않는다.
  2. 전경 픽셀을 8-연결 덩어리로 나누고, 각 덩어리는 중심(centroid)이 속한 원래
     4x5 셀에 배정한다 — 덩어리가 셀 경계를 넘어도 잘리지 않는다.
  3. 셀별 덩어리 합집합 안의 구멍(배경에 닿지 않는 흰 영역)을 다시 전경으로 채운다.
  4. 전체 20종 중 가장 큰 bounding box에 맞춘 같은 캔버스에, 콘텐츠 하단을
     기준선(캔버스 아래 여백)에 맞추고 가로 중앙에 배치한다.

실행(Python 3.10+, 의존성은 scripts/requirements.txt):
  python -m pip install -r scripts/requirements.txt
  python scripts/split-emotes.py \
      --sheet "<hermes-runtime>/profiles/charlotte/assets/emotes/charlotte/source-spritesheet.png" \
      --out-dir <임시 출력 디렉터리> \
      --app-dir src/renderer/assets/char

`--app-dir`에는 앱이 쓰는 11종만 의미 이름으로 복사하고, `--out-dir`에는 20종
전체와 비교 이미지 `comparison.png`를 남긴다. 원본 시트는 수정하지 않는다.
"""
from __future__ import annotations

import argparse
import json
import sys
from collections import deque
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

# manifest.json의 4x5 그리드 경계(원본 시트 픽셀 좌표)
X_BOUNDS = [0, 280, 561, 842, 1122]
Y_BOUNDS = [0, 280, 561, 841, 1122, 1402]

BG_RGB = (250, 250, 250)
BG_TOLERANCE = 22          # 채널별 최대 허용 차 — 근백색 그라디언션 흡수
MIN_COMPONENT_PX = 24      # 이보다 작은 덩어리는 노이즈로 버린다
CELL_PAD = 6               # 셀 bounding box 바깥 여백
CANVAS_MARGIN = 12         # 캔버스 가장자리 여백
LABELS = [
    "01_wave", "02_delighted", "03_shy", "04_confident", "05_question",
    "06_focused", "07_sleepy", "08_exhausted", "09_pout", "10_cry",
    "11_annoyed", "12_surprised", "13_flustered", "14_love", "15_ok",
    "16_worried", "17_panic", "18_loading", "19_affection", "20_lets_go",
]

# 앱 번들 11종: 원본 파일 → src/renderer/assets/char/ 의 의미 이름
APP_FILES = {
    "04_confident": "idle.png",        # 대기
    "05_question": "thinking.png",     # 질문
    "02_delighted": "speaking.png",    # 응답
    "06_focused": "working.png",       # 작업
    "12_surprised": "awaiting.png",    # 허용 대기
    "16_worried": "error.png",         # 실행 실패
    "13_flustered": "tool-error.png",  # 도구 실패
    "20_lets_go": "done.png",          # 완료
    "15_ok": "ok.png",                 # OK
    "01_wave": "greeting.png",         # 연결 인사
    "07_sleepy": "sleepy.png",         # 졸림
}


def background_mask(rgb: np.ndarray) -> np.ndarray:
    """테두리에서 색 차이 허용 범위로 퍼져 나가는 배경 마스크를 만든다."""
    h, w, _ = rgb.shape
    diff = np.abs(rgb.astype(np.int16) - np.array(BG_RGB, dtype=np.int16)).max(axis=2)
    near_bg = diff <= BG_TOLERANCE
    bg = np.zeros((h, w), dtype=bool)
    queue: deque[tuple[int, int]] = deque()
    for x in range(w):
        for y in (0, h - 1):
            if near_bg[y, x] and not bg[y, x]:
                bg[y, x] = True
                queue.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if near_bg[y, x] and not bg[y, x]:
                bg[y, x] = True
                queue.append((y, x))
    while queue:
        y, x = queue.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and near_bg[ny, nx] and not bg[ny, nx]:
                bg[ny, nx] = True
                queue.append((ny, nx))
    return bg


def label_components(fg: np.ndarray) -> tuple[np.ndarray, dict[int, dict]]:
    """전경을 8-연결 덩어리로 라벨링한다(2패스 union-find)."""
    h, w = fg.shape
    labels = np.zeros((h, w), dtype=np.int32)
    parent = [0]

    def find(a: int) -> int:
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a

    def union(a: int, b: int) -> None:
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb

    ys, xs = np.nonzero(fg)
    for y, x in zip(ys.tolist(), xs.tolist()):
        neigh = []
        if x > 0 and labels[y, x - 1]:
            neigh.append(labels[y, x - 1])
        if y > 0:
            if labels[y - 1, x]:
                neigh.append(labels[y - 1, x])
            if x > 0 and labels[y - 1, x - 1]:
                neigh.append(labels[y - 1, x - 1])
            if x + 1 < w and labels[y - 1, x + 1]:
                neigh.append(labels[y - 1, x + 1])
        if not neigh:
            parent.append(len(parent))
            labels[y, x] = len(parent) - 1
        else:
            labels[y, x] = min(neigh)
            for other in neigh:
                union(labels[y, x], other)

    stats: dict[int, dict] = {}
    for y, x in zip(ys.tolist(), xs.tolist()):
        root = find(int(labels[y, x]))
        labels[y, x] = root
        st = stats.setdefault(root, {"n": 0, "sy": 0, "sx": 0, "y0": y, "y1": y, "x0": x, "x1": x})
        st["n"] += 1
        st["sy"] += y
        st["sx"] += x
        st["y0"] = min(st["y0"], y)
        st["y1"] = max(st["y1"], y)
        st["x0"] = min(st["x0"], x)
        st["x1"] = max(st["x1"], x)
    return labels, stats


def cell_of(y: float, x: float) -> int:
    col = next(i for i in range(4) if X_BOUNDS[i] <= x < X_BOUNDS[i + 1])
    row = next(i for i in range(5) if Y_BOUNDS[i] <= y < Y_BOUNDS[i + 1])
    return row * 4 + col


def fill_holes(alpha: np.ndarray) -> np.ndarray:
    """alpha 안에서 바깥에 닿지 않은 0 영역을 1로 채운다(말풍선·눈 내부 보존)."""
    h, w = alpha.shape
    outside = np.zeros((h, w), dtype=bool)
    queue: deque[tuple[int, int]] = deque()
    for x in range(w):
        for y in (0, h - 1):
            if not alpha[y, x] and not outside[y, x]:
                outside[y, x] = True
                queue.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if not alpha[y, x] and not outside[y, x]:
                outside[y, x] = True
                queue.append((y, x))
    while queue:
        y, x = queue.popleft()
        for ny, nx in ((y - 1, x), (y + 1, x), (y, x - 1), (y, x + 1)):
            if 0 <= ny < h and 0 <= nx < w and not alpha[ny, nx] and not outside[ny, nx]:
                outside[ny, nx] = True
                queue.append((ny, nx))
    return alpha | ~outside


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--sheet", required=True, help="source-spritesheet.png 경로")
    parser.add_argument("--out-dir", required=True, help="20종 전체와 비교 이미지 출력 디렉터리")
    parser.add_argument("--app-dir", help="src/renderer/assets/char — 11종만 의미 이름으로 복사")
    args = parser.parse_args()

    sheet = Image.open(args.sheet).convert("RGBA")
    rgb = np.asarray(sheet)[:, :, :3]
    fg = ~background_mask(rgb)
    labels, stats = label_components(fg)

    cells: list[list[int]] = [[] for _ in range(20)]
    for comp, st in stats.items():
        if st["n"] < MIN_COMPONENT_PX:
            continue
        cells[cell_of(st["sy"] / st["n"], st["sx"] / st["n"])].append(comp)

    # 셀별 bounding box와 최대 크기 산출
    crops: list[tuple[np.ndarray, int, int, int, int] | None] = []
    max_w = max_h = 0
    for idx, comps in enumerate(cells):
        if not comps:
            crops.append(None)
            continue
        mask = np.isin(labels, comps)
        yy, xx = np.nonzero(mask)
        y0, y1 = max(0, yy.min() - CELL_PAD), min(fg.shape[0], yy.max() + CELL_PAD + 1)
        x0, x1 = max(0, xx.min() - CELL_PAD), min(fg.shape[1], xx.max() + CELL_PAD + 1)
        alpha = fill_holes(mask[y0:y1, x0:x1])
        crops.append((alpha, y0, y1, x0, x1))
        max_w = max(max_w, x1 - x0)
        max_h = max(max_h, y1 - y0)

    canvas_w = max_w + CANVAS_MARGIN * 2
    canvas_h = max_h + CANVAS_MARGIN * 2
    baseline = canvas_h - CANVAS_MARGIN

    out_dir = Path(args.out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    rgba = np.asarray(sheet)
    sizes: dict[str, tuple[int, int]] = {}
    for idx, crop in enumerate(crops):
        name = LABELS[idx]
        if crop is None:
            print(f"[warn] {name}: 덩어리 없음", file=sys.stderr)
            continue
        alpha, y0, y1, x0, x1 = crop
        tile = np.zeros((y1 - y0, x1 - x0, 4), dtype=np.uint8)
        tile[:, :, :3] = rgba[y0:y1, x0:x1, :3]
        tile[:, :, 3] = alpha * 255
        out = Image.new("RGBA", (canvas_w, canvas_h), (0, 0, 0, 0))
        out.alpha_composite(
            Image.fromarray(tile),
            ((canvas_w - (x1 - x0)) // 2, baseline - (y1 - y0)),
        )
        out.save(out_dir / f"{name}.png")
        sizes[name] = out.size
        print(f"{name}: bbox {(x1 - x0)}x{(y1 - y0)} -> {out.size[0]}x{out.size[1]}")

    # 20종 비교 이미지 — 검은 배경 위 투명 확인용
    cols, rows = 5, 4
    thumb = 220
    montage = Image.new("RGB", (cols * thumb, rows * (thumb + 18)), (32, 32, 36))
    draw = ImageDraw.Draw(montage)
    for idx, name in enumerate(LABELS):
        src = out_dir / f"{name}.png"
        if not src.exists():
            continue
        tile = Image.open(src)
        tile.thumbnail((thumb, thumb))
        x = (idx % cols) * thumb + (thumb - tile.width) // 2
        y = (idx // cols) * (thumb + 18) + (thumb - tile.height)
        montage.paste(tile, (x, y), tile)
        draw.text(((idx % cols) * thumb + 6, (idx // cols) * (thumb + 18) + 2), name, fill=(220, 220, 220))
    montage.save(out_dir / "comparison.png")

    if args.app_dir:
        app_dir = Path(args.app_dir)
        for src_name, dst_name in APP_FILES.items():
            src = out_dir / f"{src_name}.png"
            if not src.exists():
                print(f"[error] {src_name} 누락", file=sys.stderr)
                return 1
            Image.open(src).save(app_dir / dst_name)
        (out_dir / "app-files.json").write_text(
            json.dumps({"canvas": [int(canvas_w), int(canvas_h)], "files": APP_FILES}, indent=2),
            encoding="utf-8",
        )
    return 0


if __name__ == "__main__":
    sys.exit(main())
