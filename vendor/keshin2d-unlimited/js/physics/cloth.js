// 揺れ物の種類 'cloth': 布のようにしなる（支点から先へ行くほど大きく、遅れて揺れる）。
// js/physics/index.js が、種類の表から呼ぶ（リファクタリング B3。js/physics.js から分けた。式は前と同じ）。
// どの種類も同じ形: def（初期値）・cell（格子の細かさ）・attach（付き方の初期値）・shift（変形）・step（1 コマ。無ければ common.js のばね）・
// init（作るときの追加。無くてよい）・force（?physPhi= / ?sway= で決まった姿勢にしたあとの追加。無くてよい）。
// C: index.js の共有の値と関数（DEG・HX・clamp・lerp・sstep・body・env・sway()・pulse・bodyVX）

export default {
  def: { k: 110, c: 8, gain: 1, grav: 0.3, tip: 1.7, squash: 1, pulse: 0, max: 0.5 },
  cell: 24,
  attach: 'hat',
  shift(s, x, y, out, C) {
    const { clamp } = C;
    const t = clamp((y - s.py) / s.len, 0, 1);
    out[0] = x + s.len * (s.phi * 0.7 * Math.pow(t, 1.6) + s.phi2 * 0.5 * t * t * t);
    out[1] = y + s.len * s.by * s.squash * Math.pow(t, 1.3);
  },
};
