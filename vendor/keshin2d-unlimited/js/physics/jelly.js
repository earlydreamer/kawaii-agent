// 揺れ物の種類 'jelly': ぷるんと弾む。支点より上は伸び縮みしながら遅れて揺れ、支点より下（ふち）はさらに遅れて波打つ。
// js/physics/index.js が、種類の表から呼ぶ（リファクタリング B3。js/physics.js から分けた。式は前と同じ）。
// どの種類も同じ形: def（初期値）・cell（格子の細かさ）・attach（付き方の初期値）・shift（変形）・step（1 コマ。無ければ common.js のばね）・
// init（作るときの追加。無くてよい）・force（?physPhi= / ?sway= で決まった姿勢にしたあとの追加。無くてよい）。
// C: index.js の共有の値と関数（DEG・HX・clamp・lerp・sstep・body・env・sway()・pulse・bodyVX）

export default {
  def: { k: 120, c: 6, gain: 1, grav: 0, tip: 1.6, squash: 1, pulse: 0, max: 0.35 },
  cell: 40,
  attach: 'hat',
  shift(s, x, y, out, C) {
    const sq = s.by * s.squash - 0.010 * s.pulse * C.pulse, u = (x - s.px) / s.hw;
    const baseScale = 1 - 0.20 * sq + 0.012 * s.pulse * C.pulse;
    if (y <= s.py) {
      const t = Math.min((s.py - y) / s.up, 1.2);
      out[0] = s.px + (x - s.px) * (baseScale - 0.25 * sq * t - 0.012 * s.pulse * C.pulse * t)
        + s.up * (s.phi * 0.35 * Math.pow(t, 1.6) + (s.phi2 - s.phi * s.tip) * 0.10 * Math.sin(Math.PI * Math.min(t, 1)));
      out[1] = s.py - (s.py - y) * (1 + sq * 0.85);
    } else {
      const r = Math.min((y - s.py) / s.len, 1), r2 = r * r;
      out[0] = s.px + (x - s.px) * baseScale + s.len * (s.phi2 * 0.65 * r2) + s.hw * u * (0.04 * r2) * s.pulse * C.pulse;
      out[1] = y + s.len * (s.by * s.squash * 1.1 + 0.018 * s.pulse * C.pulse) * r2 * (0.6 + 0.4 * u * u);
    }
  },
};
