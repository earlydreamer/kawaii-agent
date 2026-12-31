// 揺れ物の、ふつうのばね（jelly・cloth・pendulum・rigid・sprout・arm の 1 コマ）。js/physics/index.js が、種類に step が無いときに呼ぶ
// （リファクタリング B3。js/physics.js から分けた。式は前と同じ）。f: そのコマの値（dt・steps・h・dv・dvy・dvB・dvyB・bvy・roll・time）
export function stepSpring(s, C, f) {
  const { clamp } = C;
  const dt = f.dt, steps = f.steps, h = f.h, dvB = f.dvB, dv = f.dv, dvyB = f.dvyB, dvy = f.dvy, bvy = f.bvy, roll = f.roll, time = f.time;
  const onBody = s.attach === 'body';
  const a = onBody ? dvB : dv, ay = onBody ? dvyB : dvy;
  // 振り子は、頭（体）の傾きと同じ向きに振ると真下へ垂れる（headPose・bodyT は、roll が正で時計回り）。
  // 前は、振り子も布と同じ −roll で、傾きの 2 倍、横へ倒れていた（鎖・ピアスなど）。布の向きは、目で合わせてあるので変えない
  // 上へ伸びる毛（sprout）も、振り子と同じ向き（傾けた側へ、先が少し倒れる）
  const ex = s.expr ? (s.expr[C.env.exprName] || 0) * C.DEG : 0;   // 表情ごとの向き（spec.expr）
  let rest = -(onBody ? C.body.roll : roll) * s.grav * (s.type === 'pendulum' || s.type === 'sprout' ? -1 : 1) + 0.004 * Math.sin(time * 0.0013 + s.seed) * (C.env.idle ? 1 : 0) + ex;
  if (s.turn) rest += s.turn * C.body.tw;
  if (s.liftY && onBody) {   // spec.liftY（書かなければ 0）: 体が沈む（下へ動く）とき、腕が、空気を受けたように、外へふわっと浮く
    const sd = s.side || (s.px < C.HX ? -1 : 1);
    rest += -sd * clamp(bvy * 0.00028 * s.liftY, -0.07, 0.07);
  }   // spec.turn: 体の向きに合わせて、止まる向きをずらす（腕: 右を向くと、両腕が少し左へ = 奥の腕は胴の後ろへ、手前の腕は外へ）
  const sg = s.gain * C.sway() * s.ug;   // 大きさ = キャラの初期値 × 使う人の好み（全体 × 飾りごと）
  if (s.wag) {   // いつも、ゆっくり左右に振る（spec.wag。犬のしっぽ）
    const wph = (2 * Math.PI * time) / (1000 * (s.wag.period || 1.8)) + s.seed;
    rest += (typeof s.wag.deg === 'number' ? s.wag.deg : 3) * C.DEG * C.sway() * s.ug * (0.85 * Math.sin(wph) + 0.15 * Math.sin(2.37 * wph + 1.3));
  }
  // spec.flow（書かなければ 0 = 前と同じ）: 頭が横へ動く速さに合わせて、空気の抵抗で、先が後ろへたなびく（垂れ耳。ゆっくり動かしても、ふわっと遅れる）
  const flow = s.flow ? clamp(-(onBody ? C.bodyVX : C.env.headVX) * 0.00022 * s.flow * sg, -0.10, 0.10) : 0;
  s.w -= (a * sg) / 550;
  if (s.twitch && C.env.idle) {   // ときどきの「ぴくっ」（spec.twitch）。間は、揺れ物ごとに決まった並び（撮り直しても同じ）
    const tw = s.twitch, ev = tw.every || [4, 9], rnd = (i) => { const v = Math.sin((s.seed + 1) * 12.9898 + i * 78.233) * 43758.5453; return v - Math.floor(v); };
    if (s.twT === undefined) { s.twI = 0; s.twL = 0; s.twT = ev[0] + (ev[1] - ev[0]) * rnd(0); }
    s.twT -= dt;
    if (s.twT <= 0) {
      s.w += tw.kick; s.w2 += tw.kick * 1.3;
      if (++s.twL < (tw.n || 1)) s.twT = tw.gap || 0.13;
      else { s.twL = 0; s.twT = ev[0] + (ev[1] - ev[0]) * rnd(++s.twI); }
    }
  }
  s.wy -= (ay * sg) / 1100 + (Math.abs(a) * sg) / 9000;      // 横に動いたときも、少し縦に弾む
  const sprout = s.type === 'sprout';
  // 先のばねの速さ・止まりやすさ（根元の k・c に掛ける倍率。spec.k2・spec.c2。書かなければ前と同じ: 毛 1.8・1.3、ほか 0.55・0.45）。
  // 布の先は、根元の約 0.74 倍の速さで、止まりにくい。根元の k が 80 前後だと、先が、腰のゆれ（約 1.1 Hz）と同じ速さになって共振し、長く揺れ続けた
  const k2 = typeof s.k2 === 'number' ? s.k2 : sprout ? 1.8 : 0.55, c2 = typeof s.c2 === 'number' ? s.c2 : sprout ? 1.3 : 0.45;
  for (let i = 0; i < steps; i++) {
    s.w += (-s.k * (s.phi - rest - flow * 0.4) - s.c * s.w) * h;
    s.phi += s.w * h;
    if (sprout) {
      // 上へ伸びる毛: 先は、根元のすぐあとを追い、行きすぎは小さく、根元と同じくらい早く止まる（ばねを固く、止まりやすく）。
      // 上下のはずみも、1 回で止める。布と同じ式（下）では、先と、上下のはずみだけが、長く揺れ続けた
      s.w2 += (-s.k * k2 * (s.phi2 - (rest + (s.phi - rest) * s.tip + flow)) - s.c * c2 * s.w2) * h;
      s.phi2 += s.w2 * h;
      s.wy += (-s.k * 1.3 * s.by - s.c * 1.2 * s.wy) * h;
    } else {
      s.w2 += (-s.k * k2 * (s.phi2 - (rest + (s.phi - rest) * s.tip)) - s.c * c2 * s.w2) * h;
      s.phi2 += s.w2 * h;
      s.wy += (-s.k * 1.3 * s.by - s.c * 0.5 * s.wy) * h;
    }
    s.by += s.wy * h;
  }
  s.phi = clamp(s.phi, ex - s.max, ex + s.max);
  s.phi2 = clamp(s.phi2, ex - s.max * 1.6, ex + s.max * 1.6);
  s.by = clamp(s.by, -0.09, 0.09);
  if (s.stiff) { s.phi2 = s.phi; s.w2 = s.w; }   // まっすぐのまま振れる（先の遅れを持たない）
}
