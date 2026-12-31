// 揺れ物の種類 'skirt': 腰から下がる、広いスカート。
// js/physics/index.js が、種類の表から呼ぶ（リファクタリング B3。js/physics.js から分けた。式は前と同じ）。
// どの種類も同じ形: def（初期値）・cell（格子の細かさ）・attach（付き方の初期値）・shift（変形）・step（1 コマ。無ければ common.js のばね）・
// init（作るときの追加。無くてよい）・force（?physPhi= / ?sway= で決まった姿勢にしたあとの追加。無くてよい）。
// C: index.js の共有の値と関数（DEG・HX・clamp・lerp・sstep・body・env・sway()・pulse・bodyVX）

// 'skirt' 腰から下がる、広いスカート（書かなければ使わない）。腰の真下へ重力で垂れ、本体は長さを保つ弧で振れ、すそは少し遅れて波打ち、
// 振れていく側の外ふちが、空気でふわっと浮いて広がる（下へは伸びない）。cloth（同じ高さを、同じだけ横へずらす）は、すそだけが横へ引き伸ばされて見えた
export default {
  def: { k: 36, c: 4.6, gain: 1.6, grav: 0, tip: 1.3, squash: 0, pulse: 0, max: 0.35 },
  cell: 28,
  attach: 'hat',
  shift(s, x, y, out, C) {
    const { clamp, sstep } = C;
    const t = clamp((y - s.py) / s.len, 0, 1), u = clamp((x - s.px) / s.hw, -1, 1), d = Math.max(0, y - s.py);
    const frillW = sstep(0.45, 1.0, t), energy = Math.min(1, Math.abs(s.w2) * 0.5 + Math.abs(s.phi2) * 2.5);
    // phaseOffset（ラジアン）・rippleMul（書かなければ 0・1）: 波打ちの位相と大きさ（2 枚に分けたすそを、別の波で揺らす）
    const ripple = frillW * 0.04 * (typeof s.rippleMul === 'number' ? s.rippleMul : 1) * Math.sin(u * 4.2 - (s.phase || 0) + (s.phaseOffset || 0)) * energy;   // すその波打ち（左右で、少しずつ遅れる）
    const aMid = s.phi * Math.pow(t, 1.15), aTip = (s.phi2 - s.phi) * Math.pow(t, 2.3) + ripple;
    const aU = aMid + aTip * (1 + 0.16 * u * u - 0.10 * u * Math.tanh(s.w2 * 1.5));
    const angX = 0.52 * aMid + 0.38 * (aU - aMid), angY = 0.55 * aMid + 0.35 * (aU - aMid);
    const arcX = d * Math.sin(angX), arcY = -d * (1 - Math.cos(angY));                       // 長さを保つ弧（横へ振れると、少し持ち上がる）
    const lead = u * angX, outerW = 0.35 + 0.65 * u * u;                                     // 振れていく側の外ふちが浮く（太ももの上は、あまり上げない）
    const tiltY = -s.hw * (0.12 * lead + 0.07 * Math.abs(lead)) * Math.pow(t, 1.4) * outerW;
    const air = clamp(s.lift || 0, 0, 0.22);                                                 // 空気で、すそが外へ広がり、わずかに浮く（下へは伸ばさない）
    // flareMul（書かなければ 1）: すその横への広がりの倍率（小さくすると、すそのひだが、横へ引き伸ばされて見えない）
    const flareX = ((x - s.px) * (0.14 * air * Math.pow(t, 1.5)) + s.hw * (0.035 * Math.abs(angX) * u * Math.pow(t, 1.6))) * (typeof s.flareMul === 'number' ? s.flareMul : 1);
    const flareY = -s.len * (0.040 * air * Math.pow(t, 1.4)) * outerW;
    out[0] = x + arcX + flareX; out[1] = y + arcY + Math.min(0, tiltY) * 1 + Math.max(0, tiltY) * 0.4 + flareY;
  },
  step(s, C, f) {
    const { clamp } = C;
    // 重みのある 2 段のばね（本体 phi・すそ phi2）。腰が横へ動くと、空気の抵抗で、すそが後ろへたなびく（flow）。
    // すその止まりやすさを上げて（c × 0.78）、腰のゆれ（約 1.1 Hz）と共振して、すそだけが長く揺れ続けないようにする
    const sg = s.gain * C.sway() * s.ug, ex = s.expr ? (s.expr[C.env.exprName] || 0) * C.DEG : 0;
    const flow = clamp(-f.bvx * 0.00038 * sg, -0.14, 0.14);
    const rest = 0.006 * Math.sin(f.time * 0.0013 + s.seed) * (C.env.idle ? 1 : 0) + ex;
    s.w -= (f.dvB * sg) / 480;
    for (let i = 0; i < f.steps; i++) {
      s.w += (-s.k * (s.phi - (rest + flow * 0.55)) - s.c * s.w) * f.h;
      s.phi += s.w * f.h;
      const tg2 = rest + (s.phi - rest) * s.tip + flow * 0.65;
      s.w2 += (-s.k * 0.55 * (s.phi2 - tg2) - s.c * 0.78 * s.w2) * f.h;
      s.phi2 += s.w2 * f.h;
    }
    s.phi = clamp(s.phi, ex - s.max, ex + s.max);
    s.phi2 = clamp(s.phi2, ex - s.max * 1.35, ex + s.max * 1.35);
    // 空気の浮き（上がるのは速く、重力で落ちるのは、ゆっくり）と、すその波の位相
    // spec.vdown（書かなければ 0）: 体が下へ沈むときも、すそが空気をはらんで広がる
    const v2 = s.w2 * s.w2 * 0.16 + s.phi2 * s.phi2 * 1.4 + Math.max(0, Math.abs(f.bvx) - 35) * 0.00022 + (s.vdown ? Math.max(0, f.bvy - 20) * 0.00055 * s.vdown : 0);
    const liftT = clamp(v2 * Math.min(sg, 2.2), 0, 0.22);
    s.lift = (s.lift || 0) + (liftT - (s.lift || 0)) * (1 - Math.exp(-f.dt * (liftT > (s.lift || 0) ? 10.0 : 3.2)));
    s.phase = (s.phase || 0) + f.dt * (2.6 + Math.min(4.0, Math.abs(s.w2) * 3.0));
  },
  force(s) { s.lift = Math.min(0.18, Math.abs(s.phi) * 0.4); s.phase = 0; },
};
