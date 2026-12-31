// ペア配信（2 体表示）の配置の計算。画面にもエンジンにも触らない関数だけ（確かめ: node partsgen/tools/pair_check.mjs）。
// 設計は docs/PAIR_DESIGN.md の 3 章。
//
// 2 体に共通の画面の枠 G = { cx, cy, half }（1 体のときの VIEW と同じ意味）から、キャラごとの VIEW を作る。
//   ox … 横の位置（右のキャラ +距離/2、左のキャラ −距離/2） / h … 身長（+ で上へ） / s … サイズ（目の高さを中心にした倍率）
//   eyeY … そのモデルの目の高さ（モデルの座標）
// ox = 0・h = 0・s = 1 なら VIEW = G で、1 体のときと同じになる。

export const HEAD_X = 1500;       // 顔の中心（どのモデルも、この x にそろえてある）
export const DIST_UNIT = 1400;    // 距離 100% のときの、2 体の顔の中心の間（モデルの座標）
export const CM_UNIT = 42;        // 身長 1 cm ぶんの、モデルの座標（全身の長さを、人の身長に置き換えた目安）
export const FEET_MARGIN = 40;    // 絵の下の端が、画面の下の端より、これだけ下にあるようにする

// 2 体の配置の初期値。画面の上の端が y = −460 になり、いちばん高いうさぎの耳（−426）まで入る
export const G_DEF = { cx: 1500, cy: 780, half: 1240 };
export const G_HALF = [60, 1400];   // 大きさの上下限。これより引くと、脚まで映る（上半身だけを扱う）

// 調整の値: [最小, 最大, 初期値, 刻み]。dist・mainS・subS は倍率、mainH・subH は cm、drift は 2 体の体のゆれ（呼吸など）の強さ、
// react・gaze は、サブの反応の多さと、メインを見つめる多さ（どちらも、brain.js の割合に掛ける倍率）
export const RANGES = {
  dist: [0.5, 1.8, 1, 0.01],
  mainH: [-20, 20, 0, 1], mainS: [0.6, 1.4, 1, 0.01],
  subH: [-20, 20, 0, 1], subS: [0.6, 1.4, 1, 0.01],
  drift: [0, 1, 0, 0.05], react: [0, 1.5, 1, 0.05], gaze: [0, 1.5, 1, 0.05],
};
export const CHOICES = { side: ['right', 'left'], front: ['main', 'sub'] };   // メインの位置・手前に出すキャラ（先頭が初期値）

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const num = (v) => typeof v === 'number' && isFinite(v);

// 保存してある値（壊れているかもしれない）から、使える設定を作る。足りない・おかしい項目は初期値
export function cleanSet(o) {
  const src = o && typeof o === 'object' ? o : {}, out = {};
  for (const k in RANGES) { const [a, b, d] = RANGES[k]; out[k] = num(src[k]) ? clamp(src[k], a, b) : d; }
  for (const k in CHOICES) out[k] = CHOICES[k].includes(src[k]) ? src[k] : CHOICES[k][0];
  out.light = src.light === true;
  return out;
}
// 初期値と違う項目だけ（配信用の URL を短くするため。cleanSet に通すと、元の設定に戻る）
export function diffSet(set) {
  const def = cleanSet(null), out = {};
  for (const k in def) if (set[k] !== def[k]) out[k] = typeof set[k] === 'number' ? Math.round(set[k] * 1000) / 1000 : set[k];
  return out;
}
export function cleanG(o) {
  const g = o && typeof o === 'object' && num(o.cx) && num(o.cy) && num(o.half) ? o : G_DEF;
  return { cx: g.cx, cy: g.cy, half: clamp(g.half, G_HALF[0], G_HALF[1]) };
}

// そのキャラの、横の位置・身長・サイズ
export function charPlace(set, who) {
  const right = (set.side === 'right') === (who === 'main');
  return { ox: (right ? 0.5 : -0.5) * set.dist * DIST_UNIT, h: set[who + 'H'] * CM_UNIT, s: set[who + 'S'] };
}

export function viewOf(G, { ox, h, s }, eyeY) {
  return { cx: HEAD_X + (G.cx - HEAD_X - ox) / s, cy: eyeY + (G.cy + h - eyeY) / s, half: G.half / s };
}

// 上半身に限る: 引きすぎない・絵の下の端（yMax）が画面に出ない。G を書き換える。metrics: { main: { eyeY, yMax }, sub: {…} }
export function limitG(G, set, metrics) {
  G.half = clamp(G.half, G_HALF[0], G_HALF[1]);
  for (const who of ['main', 'sub']) {
    const m = metrics[who];
    if (!m) continue;
    const { h, s } = charPlace(set, who);
    // 画面の下の端（VIEW.cy + VIEW.half）が、yMax − FEET_MARGIN を超えない G.cy
    G.cy = Math.min(G.cy, m.eyeY + s * (m.yMax - FEET_MARGIN - m.eyeY) - h - G.half);
  }
  return G;
}

// サブから見た、メインのいる方向。side: 画面の左 −1・右 +1、dy: 目の高さの差 ÷ 距離（+ なら、メインの目が上。−1〜1）
export function geoOf(set, metrics) {
  const eye = (who) => metrics[who].eyeY - set[who + 'H'] * CM_UNIT;   // 画面の枠 G の中での、目の高さ（y は下が +）
  return { side: set.side === 'right' ? 1 : -1, dy: clamp((eye('sub') - eye('main')) / (set.dist * DIST_UNIT), -1, 1) };
}
