// 揺れ物の種類 'sprout': 根元（支点）から上へ伸びる毛（アホ毛・立った毛束・ケモ耳）。
// js/physics/index.js が、種類の表から呼ぶ（リファクタリング B3。js/physics.js から分けた。式は前と同じ）。
// どの種類も同じ形: def（初期値）・cell（格子の細かさ）・attach（付き方の初期値）・shift（変形）・step（1 コマ。無ければ common.js のばね）・
// init（作るときの追加。無くてよい）・force（?physPhi= / ?sway= で決まった姿勢にしたあとの追加。無くてよい）。
// C: index.js の共有の値と関数（DEG・HX・clamp・lerp・sstep・body・env・sway()・pulse・bodyVX）

// 'sprout' 根元から上へ伸びる毛。ねらいは「重さとこしのある毛束」: 1 秒に約 1.5 往復の速さで、1 回だけ行きすぎて、0.7〜0.9 秒で止まる
// （止まりやすさの比 ζ = c / (2√k) ≈ 0.35）。grav は小さく（かしげても、少し倒れるだけ）。
// 前の値（k 150・c 5・先の行きすぎ 1.6、先のばねは布と同じ式）は、先だけが最大 ±29°で、1 秒たっても ±14°で揺れ続け（根元は ±7〜12°）、薄い紙がぺらぺら動くように見えた
export default {
  def: { k: 90, c: 6.6, gain: 1.3, grav: 0.15, tip: 1.25, squash: 2.5, pulse: 0, max: 0.32 },
  cell: 14,
  attach: 'hat',
  shift(s, x, y, out, C) {
    // 根元（支点）のまわりに回す。回す角度は、根元で phi、根元から遠い所ほど phi2 へ近づく（根元からの距離で決める。距離は変えない）。
    // 高さ（行）ごとに角度を変えて曲げる式だと、輪になった毛・巻いた毛は、同じ輪の上と下で角度が違い、輪が斜めにつぶれた
    // （毛の道すじは、輪をひと回りしているので、高さは「根元からの遠さ」にならない）。距離で決めれば、輪はほぼ同じ角度で回り、形を保つ。
    // by（上下のはずみ）: 伸びたぶん細く、縮んだぶん太くする（厚みのある物に見せる）
    const dx = x - s.px, dy = y - s.py, q = 0.07 * Math.tanh(s.by * s.squash / 0.07);   // 伸び縮みは、7% で頭打ち（ゴムのように伸ばさない）
    // bendPow（書かなければ 1 = 前と同じ）: 1 より大きいと、根元の側は頭について動かず、先の側（垂れ耳の、折れ目から先）ほど大きくしなる
    const rr = Math.min(Math.hypot(dx, dy) / s.rad, 1), a = s.phi + (s.phi2 - s.phi) * (s.bendPow ? Math.pow(rr, s.bendPow) : rr), ca = Math.cos(a), sa = Math.sin(a);
    const X = dx * (1 - 0.5 * q), Y = dy * (1 + q);
    out[0] = s.px + X * ca - Y * sa; out[1] = s.py + X * sa + Y * ca;
  },
};
