// 揺れ物の種類 'arm': 肩から下がる腕。
// js/physics/index.js が、種類の表から呼ぶ（リファクタリング B3。js/physics.js から分けた。式は前と同じ）。
// どの種類も同じ形: def（初期値）・cell（格子の細かさ）・attach（付き方の初期値）・shift（変形）・step（1 コマ。無ければ common.js のばね）・
// init（作るときの追加。無くてよい）・force（?physPhi= / ?sway= で決まった姿勢にしたあとの追加。無くてよい）。
// C: index.js の共有の値と関数（DEG・HX・clamp・lerp・sstep・body・env・sway()・pulse・bodyVX）

// 'arm' 肩から下がる腕（書かなければ使わない）。肩（支点）のまわりに、長さを保って回る。肩口は固く、肘から先ほど少し遅れてしなる（phi → phi2）。
// 胴の側（内側）へは inMax（省略で max の 0.42 倍）で、外へは max で、やわらかく頭打ちにする（内へ振れた腕が、スカートの前へ深くかぶさらない）。
// side: -1 画面の左の腕 / 1 右の腕（省略で、支点が顔の中心線のどちらにあるかで決める）。turn: 体の向き（body.tw）に合わせて、止まる向きをずらす量
export default {
  def: { k: 55, c: 6.4, gain: 1, grav: 0.35, tip: 1.2, squash: 0, pulse: 0, max: 0.095 },
  cell: 28,
  attach: 'hat',
  shift(s, x, y, out, C) {
    const { clamp } = C;
    const side = s.side || (s.px < C.HX ? -1 : 1), inM = typeof s.inMax === 'number' ? s.inMax : s.max * 0.42;
    // 正の角は、支点より下を画面の左へ回す。画面の左の腕（side −1）は、正が外、負が内
    const soft = (a, outM, inMM) => (a * side > 0 ? side * inMM * Math.tanh((a * side) / inMM) : -side * outM * Math.tanh((-a * side) / outM));
    const dx = x - s.px, dy = y - s.py, t = clamp(dy / s.len, 0, 1);
    const aR = soft(s.phi, s.max, inM), aT = soft(s.phi2, s.max * 1.25, inM * 1.15);
    const a = aR + (aT - aR) * Math.pow(t, 1.5), c = Math.cos(a), sn = Math.sin(a);
    out[0] = s.px + dx * c - dy * sn; out[1] = s.py + dx * sn + dy * c;
  },
};
