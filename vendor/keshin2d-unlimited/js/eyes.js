// 目と眉（まぶたの線）。avatar.js から分けた（Unlimited のリファクタリングの段階 1）。
// 目の開き閉じ・表情は、キーの形（model.json の keyEye。js/keyshape.js）で動かす。ここの線（目の枠の絵 31 の白目の上下のふち）は、
// 瞳・白目・下まつげなどを、まぶたについて動かすのに使う。清書した閉じ目・途中のコマの絵で動かす目（前の作り方）は、段階 4 で外した
// env: avatar.js の値と関数（EYE_XZ・HX・R0・byName・clamp・lerp・makeGroup・model・pose・sstep・tune）、そのときの値（getter）: F
export function setupEyes(env) {
  const { EYE_XZ, HX, R0, byName, clamp, lerp, makeGroup, model, pose, sstep, tune } = env;
  // ---- 目 --------------------------------------------------------------------
  function makeEye(c) {
    const n = c.U.length;
    const e = { xa: c.xa, xb: c.xb, n, U: Float32Array.from(c.U), L: Float32Array.from(c.L),
      Ut: new Float32Array(n), Lt: new Float32Array(n), Cc: new Float32Array(n), Cs: new Float32Array(n),
      open: 1, smile: 0, gx: 0, gy: 0 };
    const yT = Math.min(...c.U), yB = Math.max(...c.L), H = yB - yT;
    const y0 = (c.U[0] + c.L[0]) / 2, y1 = (c.U[n - 1] + c.L[n - 1]) / 2;
    // 閉じたときの線。u は目頭〜目尻を -1..1 とした位置（外側へ少しはみ出してもよい）
    const closedY = (u, smile) => {
      const base = lerp(y0, y1, (u + 1) / 2), arch = 1 - u * u;
      return base + H * lerp(0.30 + 0.10 * arch,    // 閉じ目: 下まぶたの近くで浅くたるむ弧（∪）。目安の位置に合わせた
        0.28 - 0.26 * arch, smile);                 // 笑い目: 上へふくらむ弧（∩）
    };
    for (let i = 0; i < n; i++) { const u = (i / (n - 1)) * 2 - 1; e.Cc[i] = closedY(u, 0); e.Cs[i] = closedY(u, 1); }
    const lash = c.lash, xm = (c.xa + c.xb) / 2, xh = (c.xb - c.xa) / 2;
    // アイライン・まつげ用のずれ。線の下のふちが、閉じたときの線にぴったり乗るように動かす
    e.lineDy = (x) => {
      const i = clamp(Math.round(x - lash.xa), 0, lash.Y.length - 1);
      return (closedY(clamp((x - xm) / xh, -1.45, 1.45), e.smile) - lash.Y[i]) * (1 - e.open);
    };
    e.H = H;
    e.group = makeGroup(c.iris[0], c.iris[1], 0.65 * R0, 0.55, 0.75 * R0, { xz: EYE_XZ, persp: true });
    e.cx = c.iris[0]; e.cy = c.iris[1];
    // まつげの張り出し: 横を向くと、奥側の目は幅が縮む（顔の面に貼り付いた絵として縮む）。まつげは顔の面から立っている毛なので、
    // 目尻より外のまつげ（はね）は縮めず、もとの長さのまま外へ出す。顔の輪郭の線を越えて、外へはみ出して見える（手描きの絵と同じ）。
    // 白目と瞳には使わない（輪郭の外へ出ると変）。強さは tune.lash（0 で無し）
    e.side = c.iris[0] < HX ? -1 : 1;
    e.lashX = (x) => {
      if (!tune.lash) return x;
      const far = clamp(e.side * pose.sinY, 0, 1);
      if (far <= 0) return x;
      const corner = e.side < 0 ? e.xa + 0.12 * n : e.xa + 0.88 * n, d = (x - corner) * e.side;   // 目尻の少し内側から外
      if (d <= 0) return x;
      const k = lerp(1, 1 / Math.max(e.group.sx, 0.35), Math.min(tune.lash, 1.5) * sstep(0, 0.25, far));
      return corner + e.side * d * k;
    };
    // 瞳のぷるん。jx・jy は位置のゆれ(px。ばね)。px・py はまばたきのあとの伸び縮み（横・縦。0 が元の大きさ）、sh はうるみのゆらめき
    e.jig = { jx: 0, jy: 0, vx: 0, vy: 0, pgx: 0, pgy: 0, armed: false, t0: -9, px: 0, py: 0, sh: 0 };
    // 瞳の中のふくらみ（レンズ）の範囲。瞳の絵より少し広い だ円
    { const b = byName[c === model.curves.eyeR ? '瞳ベースR' : '瞳ベースL']; e.lrx = (b ? b.w / 2 : 78) * 1.12; e.lry = (b ? b.h / 2 : 78) * 1.12; }
    e.update = (open, smile, gx, gy) => {
      e.open = open; e.smile = smile; e.gx = gx; e.gy = gy;
      // 下まぶたは閉じきる直前まで動かさない（半目で瞳が下から削れないように）。笑い目のときは頬に押されて早めに上がる
      const o1 = Math.min(1, open * 3);
      e.lowOpen = o1;
      e.close = 1 - Math.min(open, 1);
      for (let i = 0; i < n; i++) {
        const u = (i / (n - 1)) * 2 - 1;
        const C = lerp(e.Cc[i], e.Cs[i], smile);
        e.Ut[i] = C + (e.U[i] - C) * open;                       // 1 を超えると見開く
        const raised = e.L[i] - (smile * 0.05 + (e.lift || 0)) * H * (1 - u * u);  // 笑うと下まぶたが少し上がる
        e.Lt[i] = C + (raised - C) * o1;
      }
      // キーの形で動く目（model.json の keyEye）: まぶたの線を、キーから作る（上の式の線は使わない）
      if (e.ke) e.ke.update(open, smile, env.F.eyeTilt || 0, env.F.eyeJito || 0, env.F.eyeShut || 0);
      e.group.update();
    };
    // まぶたに合わせた上下のずれ。上まぶたより上は上まぶたと一緒に、下まぶたより下は下まぶたと一緒に動く
    e.lidDy = (x, y) => {
      const i = clamp(Math.round(x - e.xa), 0, n - 1);
      const Uy = e.U[i], Ly = e.L[i];
      const t = e.ke ? clamp((y - Uy) / Math.max(Ly - Uy, 1), 0, 1) : sstep(0, 1, (y - Uy) / Math.max(Ly - Uy, 24));
      return lerp(e.Ut[i] - Uy, e.Lt[i] - Ly, t);
    };
    return e;
  }
  const eyes = { R: makeEye(model.curves.eyeR), L: makeEye(model.curves.eyeL) };
  const brows = { R: makeGroup(model.curves.browR[0], model.curves.browR[1], 0.94 * R0, 0.5, 0, { xz: EYE_XZ, persp: true }), L: makeGroup(model.curves.browL[0], model.curves.browL[1], 0.94 * R0, 0.5, 0, { xz: EYE_XZ, persp: true }) };
  return { brows, eyes };
}
