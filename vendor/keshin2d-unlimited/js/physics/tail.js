// 揺れ物の種類 'tail': ふさふさした長いしっぽ（3 段のばねで S 字に波打つ）。
// js/physics/index.js が、種類の表から呼ぶ（リファクタリング B3。js/physics.js から分けた。式は前と同じ）。
// どの種類も同じ形: def（初期値）・cell（格子の細かさ）・attach（付き方の初期値）・shift（変形）・step（1 コマ。無ければ common.js のばね）・
// init（作るときの追加。無くてよい）・force（?physPhi= / ?sway= で決まった姿勢にしたあとの追加。無くてよい）。
// C: index.js の共有の値と関数（DEG・HX・clamp・lerp・sstep・body・env・sway()・pulse・bodyVX）

// 'tail' ふさふさした長いしっぽ（書かなければ使わない）。根元（phi）→ 中ほど（phi2）→ 先（phi3）の 3 段のばねで、S 字に遅れて波打つ。
// 体の動きは、付け根の動きを、しっぽ全体に平行に写す（足元へ引っ張られない。hangBody: false で、ほかの物と同じ bodyT）。
// spine: 曲がったしっぽの中心線（箱に対する割合 [[x, y], ...]。上から順）。書くと、中心線に沿って曲げる（書かなければ、支点から真下の線）。
// k3・c3・tip3: 先のばね（根元の k・c に掛ける倍率）と、中ほどに対する行きすぎ。flow: 体が横へ動くと、空気の抵抗で、後ろへたなびく。
// puff: 動いたとき、中ほどがふくらむ量。furLag: 外側の毛が、中心より遅れる量。liftY: 動いたとき、先がふわっと浮く量。
// wag: いつも、ゆっくり振る（{"deg", "period"}。表情が変わっても、振りの位置は飛ばない）。wagExpr: 表情ごとの振れ幅・速さの倍率 {"表情": {"deg", "speed"}}
export default {
  def: { k: 22, c: 2.8, gain: 1.65, grav: 0.35, k2: 0.58, c2: 0.58, tip: 1.45, k3: 0.42, c3: 0.52, tip3: 1.35, flow: 1.15, squash: 0.6, puff: 0.045, furLag: 0.08, liftY: 0.35, max: 0.48, pulse: 0 },
  cell: 20,
  attach: 'body',   // 前は、変形は「頭」、ばねは「体」として扱っていた（attach を書かないとき）。両方「体」にそろえた
  shift(s, x, y, out, C) {
    const { clamp, sstep } = C;
    const d = y - s.py;
    if (d <= 0) {   // 支点より上（付け根）は、根元の角度 phi で回すだけ（支点の高さで折れ目を作らない）
      const l = x - s.px, c = Math.cos(s.phi), sn = Math.sin(s.phi);
      out[0] = s.px + d * sn + l * c; out[1] = s.py + d * c - l * sn;
      return;
    }
    const { sx, sy, a, w } = s.tCurve, N = sx.length - 1;
    const dd = Math.min(d, s.len), t = dd / s.len, f = t * N, i = Math.min(Math.floor(f), N - 1), u = f - i;
    const cx = sx[i] + (sx[i + 1] - sx[i]) * u, cy = sy[i] + (sy[i + 1] - sy[i]) * u;
    const ang = a[i] + (a[i + 1] - a[i]) * u, wLoc = w[i] + (w[i + 1] - w[i]) * u;
    const restX = s.spineX[i] + (s.spineX[i + 1] - s.spineX[i]) * u, ca = Math.cos(ang), sa = Math.sin(ang), l = x - restX;
    // 動いたとき、中ほどが、もふっとふくらむ（根元と先は、ふくらませない）
    const puffAmt = 1 + (s.puff || 0) * (s.lift + Math.max(0, -s.by * s.squash * 0.6)) * Math.sin(Math.PI * Math.pow(t, 0.85));
    // 中心から遠い外側の毛ほど、動く向きと逆へ、少し遅れる
    const ln = clamp(l / s.hw, -1, 1), furShift = -clamp(wLoc * (s.furLag || 0), -0.22, 0.22) * s.hw * ln * ln * sstep(0.15, 0.9, t);
    const lEff = l * puffAmt + furShift, ex = d - dd;
    const floatY = -s.len * 0.022 * s.lift * (s.liftY || 0) * Math.pow(t, 1.5);   // 動いたときだけ、先がふわっと浮く
    out[0] = cx + ex * sa + lEff * ca; out[1] = cy + ex * ca - lEff * sa + floatY;
  },
  init(s, spec, base, C) {
    const { lerp } = C;
    const N = 24;
    Object.assign(s, { phi3: 0, w3: 0, lift: 0, wagPhase: s.seed, wagDegM: 1, wagSpdM: 1 });
    const sp = Array.isArray(spec.spine) && spec.spine.length >= 2 ? spec.spine.map((v) => [+v[0], +v[1]]).sort((a, b) => a[1] - b[1]) : null;
    const xAt = (fy) => {   // 箱の高さの割合 fy での、中心線の x の割合（点の間は、なめらかにつなぐ）
      if (fy <= sp[0][1]) return sp[0][0];
      for (let i = 0; i < sp.length - 1; i++) {
        if (fy <= sp[i + 1][1]) { const u = (fy - sp[i][1]) / Math.max(1e-6, sp[i + 1][1] - sp[i][1]); return lerp(sp[i][0], sp[i + 1][0], u * u * (3 - 2 * u)); }
      }
      return sp[sp.length - 1][0];
    };
    s.spineX = new Float32Array(N + 1); s.dsx = new Float32Array(N);
    for (let i = 0; i <= N; i++) s.spineX[i] = sp ? base.x + xAt((s.py + (i / N) * s.len - base.y) / base.h) * base.w : s.px;
    s.spineX[0] = s.px;
    for (let i = 0; i < N; i++) s.dsx[i] = s.spineX[i + 1] - s.spineX[i];
    s.dsy = s.len / N;
    // 外・内: side は、しっぽの先が、付け根から見て画面のどちらへ出ているか（1 右・-1 左。spec.side で決めてもよい）。
    // 体の側（内）へは inMax（書かなければ max と同じ）で頭打ちにする（脚の前・脚の間へ、先が深く入りこまないように）
    s.side = spec.side === 1 || spec.side === -1 ? spec.side : (s.spineX[N] !== s.px ? Math.sign(s.spineX[N] - s.px) : s.px < C.HX ? -1 : 1);
    s.inM = typeof spec.inMax === 'number' ? spec.inMax : s.max;
    s.tCurve = { sx: new Float32Array(N + 1), sy: new Float32Array(N + 1), a: new Float32Array(N + 1), w: new Float32Array(N + 1) };
    buildTailCurve(s, C);
  },
  force(s, C) { s.phi3 = s.phi; s.lift = Math.min(0.22, Math.abs(s.phi) * 0.45); buildTailCurve(s, C); },
  // 1 コマ: 3 段のばね（根元 → 中ほど → 先）。表情で、止まる向き（expr）と、振り方（wagExpr）が変わる
  step(s, C, f) {
  const { clamp } = C;
    const dt = f.dt, steps = f.steps, h = f.h, a = C.onB(s) ? f.dvB : f.dv, ay = C.onB(s) ? f.dvyB : f.dvy, bvy = f.bvy, roll = f.roll, time = f.time;
    const onBody = C.onB(s);
    const ex = s.expr ? (s.expr[C.env.exprName] || 0) * C.DEG : 0, sg = s.gain * C.sway() * s.ug;
    s.exNow = ex;
    const we = s.wagExpr && s.wagExpr[C.env.exprName], fe = 1 - Math.exp(-dt * 3.0);
    s.wagDegM += ((we && typeof we.deg === 'number' ? we.deg : 1) - s.wagDegM) * fe;
    s.wagSpdM += ((we && typeof we.speed === 'number' ? we.speed : 1) - s.wagSpdM) * fe;
    let wagAng = 0;
    if (s.wag) {   // 振りの位置は、速さを足していく（表情で速さが変わっても、飛ばない）
      s.wagPhase += dt * (2 * Math.PI / (s.wag.period || 2.8)) * s.wagSpdM;
      const wave = 0.78 * Math.sin(s.wagPhase) + 0.22 * Math.sin(1.63 * s.wagPhase + 1.1);
      wagAng = (typeof s.wag.deg === 'number' ? s.wag.deg : 3.8) * C.DEG * C.sway() * s.ug * s.wagDegM * wave;
    }
    let rest = (onBody ? C.body.roll : roll) * s.grav + ex + wagAng;
    if (s.turn) rest += s.turn * C.body.tw;
    const vx = onBody ? C.bodyVX : C.env.headVX, flow = s.flow ? clamp(-vx * 0.00028 * s.flow * sg, -0.18, 0.18) : 0;
    s.w -= (a * sg) / 520;
    s.wy -= (ay * sg) / 1000 + (Math.abs(a) * sg) / 8000;
    const k2 = s.k * s.k2, c2 = s.c * s.c2, k3 = s.k * s.k3, c3 = s.c * s.c3;
    for (let i = 0; i < steps; i++) {
      s.w += (-s.k * (s.phi - (rest + flow * 0.35)) - s.c * s.w) * h;
      s.phi += s.w * h;
      s.w2 += (-k2 * (s.phi2 - (rest + (s.phi - rest) * s.tip + flow * 0.85)) - c2 * s.w2) * h;
      s.phi2 += s.w2 * h;
      s.w3 += (-k3 * (s.phi3 - (rest + (s.phi2 - rest) * s.tip3 + flow * 1.35)) - c3 * s.w3) * h;
      s.phi3 += s.w3 * h;
      s.wy += (-s.k * 1.4 * s.by - s.c * 0.85 * s.wy) * h;
      s.by += s.wy * h;
    }
    const lo = s.side > 0 ? s.inM : s.max, hi = s.side > 0 ? s.max : s.inM;   // 正の角は、先を画面の右へ振る
    s.phi = clamp(s.phi, ex - lo, ex + hi);
    s.phi2 = clamp(s.phi2, ex - lo * 1.45, ex + hi * 1.45);
    s.phi3 = clamp(s.phi3, ex - lo * 3, ex + hi * 3);   // 絵に使うときは、max の 1.85 倍へ、やわらかく頭打ち（buildTailCurve）
    s.by = clamp(s.by, -0.07, 0.07);
    // 空気の浮き・ふくらみ（上がるのは速く、落ちるのは、ゆっくり）
    const energy = s.w2 * s.w2 * 0.14 + s.w3 * s.w3 * 0.10 + Math.abs(s.phi3 - s.phi) * 0.45 + Math.max(0, bvy - 15) * 0.0005;
    const liftT = clamp(energy * Math.min(sg, 2.2), 0, 1.0);
    s.lift += (liftT - s.lift) * (1 - Math.exp(-dt * (liftT > s.lift ? 9.0 : 2.8)));
    buildTailCurve(s, C);
  },
};

// しっぽ（'tail'）の背骨: 支点から下を N 等分した点ごとの、止まっているときの中心線の x（spineX）と、点から点への差（dsx・dsy）。
// 毎コマ、曲がった中心線（tCurve）を 1 回だけ作り、頂点の変形は、それを引くだけにする（配列は、ここで 1 回だけ作る）
function buildTailCurve(s, C) {
  const { clamp } = C;
  const { sx, sy, a, w } = s.tCurve, N = sx.length - 1;
  const lenScale = 1 + clamp(s.by * s.squash, -0.045, 0.045);
  // 先の角度は、上限（max の 1.85 倍）へ、やわらかく近づける（強く振ったとき、先が上限で、かくっと止まって見えないように）
  const ex = s.exNow || 0, dp = s.phi3 - ex, M3 = (dp * s.side < 0 ? s.inM : s.max) * 1.85, p3 = ex + M3 * Math.tanh(dp / M3);
  for (let i = 0; i <= N; i++) {
    // 根元（phi）→ 中ほど（phi2）→ 先（phi3）へ、なめらかにつなぐ
    const t = i / N, p1 = Math.pow(t, 1.2), p2 = Math.pow(t, 2.4);
    a[i] = s.phi + (s.phi2 - s.phi) * p1 + (p3 - s.phi2) * p2;
    w[i] = s.w + (s.w2 - s.w) * p1 + (s.w3 - s.w2) * p2;
  }
  sx[0] = s.px; sy[0] = s.py;
  for (let i = 0; i < N; i++) {
    const am = 0.5 * (a[i] + a[i + 1]), cm = Math.cos(am), sm = Math.sin(am), dx = s.dsx[i], dy = s.dsy * lenScale;
    sx[i + 1] = sx[i] + dx * cm + dy * sm;
    sy[i + 1] = sy[i] - dx * sm + dy * cm;
  }
}
