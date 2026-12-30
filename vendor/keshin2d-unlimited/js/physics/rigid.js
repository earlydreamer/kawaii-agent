// 揺れ物の種類 'rigid': 固い物（アンテナなど）。曲げず、支点のまわりに回るだけ。
// js/physics/index.js が、種類の表から呼ぶ（リファクタリング B3。js/physics.js から分けた。式は前と同じ）。
// どの種類も同じ形: def（初期値）・cell（格子の細かさ）・attach（付き方の初期値）・shift（変形）・step（1 コマ。無ければ common.js のばね）・
// init（作るときの追加。無くてよい）・force（?physPhi= / ?sway= で決まった姿勢にしたあとの追加。無くてよい）。
// C: index.js の共有の値と関数（DEG・HX・clamp・lerp・sstep・body・env・sway()・pulse・bodyVX）

// 'rigid' 固い物（アンテナなど）。曲げず、支点のまわりに回るだけ（はずみ）。max は回る角度の上限（ラジアン）
export default {
  def: { k: 160, c: 9, gain: 0.5, grav: 0, tip: 1, squash: 0, pulse: 0, max: 0.08 },
  cell: 40,
  attach: 'hat',
  shift(s, x, y, out, C) {
    const c = Math.cos(s.phi), sn = Math.sin(s.phi), dx = x - s.px, dy = y - s.py;
    out[0] = s.px + dx * c - dy * sn; out[1] = s.py + dx * sn + dy * c;
  },
};
