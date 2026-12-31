// 髪飾りの目（model.pinEyes）。avatar.js から分けた（Unlimited のリファクタリングの段階 1。中身は変えていない）。
// ---- ピンの飾りの目（model.pinEyes。書かなければ、何もしない）----------------------------------------------
// env: model・q・clamp・lerp・sstep・DEG・TAU・pinFrame（板）と、そのときの mode・exprName・mouse・cur（getter）
export function setupPinEyes(env) {
  const { model, q, clamp, lerp, sstep, DEG, TAU, pinFrame } = env;
  // 髪留め（rigidPins の板）の白いうさぎに、自分で動く目を持たせる（組み立ての道具の pin_eyes が、目を別のレイヤーに分ける）。
  // きょろきょろ（ときどき、見る先を変える。見る人（マウス）をちらっと見る・相方を見る・正面でぼーっとする）、まばたき（ときどき 2 回）、
  // ときどき 2 匹で見つめ合って、そろってまばたき、本体の表情に少し合わせる、見る先を大きく変えたときに、ピンが小さく「ぴくっ」と傾く。
  // 乱数は、うさぎごとの決まった並び（撮り直しても同じ）。手で止めたとき（mode manual）は、正面・開いた目・傾き 0。
  // 確認用: ?pinLook=x,y（−1〜1。見る先を決める）・?pinBlink=0〜1（目の閉じ具合を決める）
  const PIN_EYES = model.pinEyes && Array.isArray(model.pinEyes.items) ? model.pinEyes : null;
  const PIN_EYE_BY_LAYER = {}, PIN_EYE_BY_PIN = {}, PIN_EYE_ST = [];
  if (PIN_EYES) PIN_EYES.items.forEach((it, i) => {
    const st = { it, cx: it.center[0], cy: it.center[1], tilt: it.tilt || 0, hg: it.halfGap || 20, rx: it.rx || 14, ry: it.ry || 8, side: it.side || (i ? 1 : -1),
      gx: 0, gy: 0, tgx: 0, tgy: 0, sx: 1, sy: 1, b: 0, rot: 0, rotV: 0, nextLook: 1 + i * 0.7, lookUntil: 0, lookMode: 0,
      nextBlink: 1.5 + i * 1.3, blinkT: -1, blink2: false, seed: (0x9E3779B9 * (i + 1)) >>> 0 };
    PIN_EYE_ST.push(st); PIN_EYE_BY_LAYER[it.layer] = st; PIN_EYE_BY_PIN[it.pin] = st;
  });
  const pinRnd = (st) => { let x = st.seed; x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; st.seed = x || 1; return (st.seed >>> 0) / 4294967296; };
  const PIN_LOOK_Q = q.list('pinLook')?.map(Number) ?? null, PIN_BLINK_Q = q.has('pinBlink') ? clamp(+q.get('pinBlink'), 0, 1) : null;
  let pinMeetNext = 14, pinMeetUntil = -1, pinExprPrev = '通常';
  // 表情ごとの、うさぎの反応（目の大きさの倍率・見る先の上乗せ）
  const PIN_EXPR = {
    照れ: { sx: 1.15, sy: 0.58, gy: 0.3 }, 笑顔: { sx: 1.15, sy: 0.58, gy: 0.3 }, にこ: { sx: 1.15, sy: 0.58, gy: 0.3 },
    にやり: { sx: 1.1, sy: 0.65 }, にしし: { sx: 1.1, sy: 0.65 }, 怒り: { sy: 0.72, gxOut: 0.45 }, むぅ: { sy: 0.72, gxOut: 0.45 },
    困り: { sy: 0.85, gy: 0.55 }, ハート: { sx: 1.18, sy: 1.22, center: true, hop: 1 }, キラキラ: { sx: 1.2, sy: 1.25, gy: -0.35, hop: 1 },
    ぐるぐる: { spin: true }, びっくり: { sx: 1.25, sy: 1.28 }, ぽかん: { sx: 1.1, sy: 1.12 },
  };
  // ピンの板の変形のあとに、付いている点（板が写した点）のまわりに、小さく回す
  function pinTwitch(st, f, out) {
    if (!st.rot) return;
    const c = Math.cos(st.rot), sn = Math.sin(st.rot), dx = out[0] - f.p[0], dy = out[1] - f.p[1];
    out[0] = f.p[0] + dx * c - dy * sn; out[1] = f.p[1] + dx * sn + dy * c;
  }
  // 目のレイヤー: 目の並び（2 つの目を結ぶ向き）の座標で、目ごとに、その中心のまわりで縮め（まばたき・表情）、見る先へずらしてから、ピンの板へ
  function pinEyePart(st) {
    const f = pinFrame(st.it.pin), cT = Math.cos(st.tilt), sT = Math.sin(st.tilt);
    return { cell: 4, deform: (x, y, out) => {
      const dx = x - st.cx, dy = y - st.cy;
      const u = dx * cT + dy * sT, v = -dx * sT + dy * cT;
      const sg = u < 0 ? -1 : 1, u2 = sg * st.hg + (u - sg * st.hg) * st.sx + st.gx * st.rx, v2 = v * st.sy + st.gy * st.ry;
      const mx = st.cx + u2 * cT - v2 * sT, my = st.cy + u2 * sT + v2 * cT;
      if (f) { f.apply(mx, my, out); pinTwitch(st, f, out); } else { out[0] = mx; out[1] = my; }
    } };
  }
  function pinKick(st, v) { st.rotV += v * DEG; }
  function stepPinEyes(time, dt) {
    if (!PIN_EYES || dt <= 0) return;
    const t = time / 1000, h = Math.min(dt, 0.1);
    const manual = env.mode === 'manual';
    const ex = (PIN_EYES.exprLink !== false && PIN_EXPR[env.exprName]) || null;
    if (env.exprName !== pinExprPrev) { pinExprPrev = env.exprName; for (const st of PIN_EYE_ST) pinKick(st, (pinRnd(st) < 0.5 ? -1 : 1) * 18); }
    // 2 匹の見つめ合い（12〜22 秒に 1 回、2 秒ほど。そろって、少しずれてまばたき）
    const meet = PIN_EYES.lookEachOther !== false && PIN_EYE_ST.length >= 2 && !manual;
    if (meet && t >= pinMeetNext && pinMeetUntil < 0) {
      const r = pinRnd(PIN_EYE_ST[0]);
      pinMeetUntil = t + 1.8 + 0.7 * r; pinMeetNext = pinMeetUntil + 12 + 10 * pinRnd(PIN_EYE_ST[1]);
      PIN_EYE_ST.forEach((st, i) => { st.nextBlink = t + 0.6 + i * 0.08; st.blink2 = false; pinKick(st, -st.side * 15); });
    }
    if (pinMeetUntil >= 0 && t > pinMeetUntil) pinMeetUntil = -1;
    for (const st of PIN_EYE_ST) {
      if (PIN_LOOK_Q || PIN_BLINK_Q !== null || env.mode === 'manual') {
        st.gx = PIN_LOOK_Q ? clamp(PIN_LOOK_Q[0] || 0, -1, 1) : 0; st.gy = PIN_LOOK_Q ? clamp(PIN_LOOK_Q[1] || 0, -1, 1) : 0;
        st.b = PIN_BLINK_Q !== null ? PIN_BLINK_Q : 0; st.rot = 0; st.rotV = 0;
        st.sx = lerp(1, 1.18, st.b); st.sy = lerp(1, 0.16, st.b);
        continue;
      }
      // 見る先
      if (pinMeetUntil >= 0) { st.tgx = st.side * -0.85; st.tgy = -0.05; }
      else if (t >= st.nextLook) {
        const r = pinRnd(st), ox = st.tgx, oy = st.tgy;
        if (r < 0.45) { const a = pinRnd(st) * TAU, m = 0.45 + 0.55 * pinRnd(st); st.tgx = Math.cos(a) * m; st.tgy = Math.sin(a) * m; st.lookMode = 0; st.nextLook = t + 1.8 + 2.7 * pinRnd(st); }
        else if (r < 0.70 && PIN_EYES.glanceMouse !== false) { st.lookMode = 1; st.nextLook = t + 1.5 + 1.5 * pinRnd(st); }
        else if (r < 0.85) { st.tgx = st.side * -0.85; st.tgy = 0; st.lookMode = 0; st.nextLook = t + 1.2 + 1.5 * pinRnd(st); }
        else { st.tgx = 0; st.tgy = 0; st.lookMode = 0; st.nextLook = t + 1.8 + 2.7 * pinRnd(st); }
        if (Math.hypot(st.tgx - ox, st.tgy - oy) > 0.9) pinKick(st, (st.tgx > ox ? 1 : -1) * 15);
      }
      if (pinMeetUntil < 0 && st.lookMode === 1) {
        const lx = env.mode === 'mouse' ? env.mouse.x : (env.cur.gazeX || 0) * 0.6, ly = env.mode === 'mouse' ? env.mouse.y : (env.cur.gazeY || 0) * 0.6;
        st.tgx = clamp(lx * 1.1, -1, 1); st.tgy = clamp(ly * 0.9, -1, 1);
      }
      let tx = st.tgx, ty = st.tgy, sxm = 1, sym = 1;
      if (ex) {
        if (ex.spin) { const ph = st.side < 0 ? 0 : Math.PI; tx = Math.cos(t * 9 + ph) * 0.55; ty = Math.sin(t * 9 + ph) * 0.65; }
        if (ex.center) { tx = 0; ty = 0; }
        if (ex.gxOut) tx = lerp(tx, st.side * 1, ex.gxOut);
        if (ex.gy) ty = clamp(ty * 0.5 + ex.gy, -1, 1);
        if (ex.hop) ty += 0.25 * Math.sin(t * 7 + st.side);
        sxm = ex.sx || 1; sym = ex.sy || 1;
      }
      const kL = 1 - Math.exp(-h * 18);
      st.gx += (tx - st.gx) * kL; st.gy += (ty - st.gy) * kL;
      // まばたき: 閉じる 0.06 秒 → 閉じたまま 0.04 秒 → 開く 0.09 秒。ときどき 2 回
      if (st.blinkT < 0 && t >= st.nextBlink) {
        st.blinkT = 0;
        if (!st.blink2 && pinRnd(st) < 0.25) { st.blink2 = true; pinKick(st, (pinRnd(st) < 0.5 ? -1 : 1) * 12); } else st.blink2 = false;
      }
      let b = 0;
      if (st.blinkT >= 0) {
        st.blinkT += h; const u = st.blinkT;
        b = u < 0.06 ? sstep(0, 0.06, u) : u < 0.10 ? 1 : 1 - sstep(0.10, 0.19, u);
        if (u >= 0.19) { st.blinkT = -1; st.nextBlink = st.blink2 ? t + 0.15 : t + 2.2 + 3.3 * pinRnd(st); if (st.blink2 && st.nextBlink === t + 0.15) st.blink2 = false; }
      }
      st.b = b;
      const kE = 1 - Math.exp(-h * 10);
      st.sx += (lerp(1, 1.18, b) * sxm - st.sx) * (b > 0 ? 1 : kE); st.sy += (lerp(1, 0.16, b) * (b > 0 ? 1 : sym) - st.sy) * (b > 0 ? 1 : kE);
      if (b > 0) { st.sx = lerp(sxm, 1.18, b); st.sy = lerp(sym, 0.16, b); }
      // ぴくっ（2 次のばね。±twitchDeg）
      const om = TAU * 5.5, dd = 0.45, mx = (PIN_EYES.twitchDeg || 2) * DEG, n = Math.max(1, Math.ceil(h / 0.008)), hs = h / n;
      const tgR = ex && ex.hop ? 0.4 * mx * Math.sin(t * 7 + st.side) : 0;
      for (let i = 0; i < n; i++) { st.rotV += (om * om * (tgR - st.rot) - 2 * dd * om * st.rotV) * hs; st.rot += st.rotV * hs; }
      st.rot = clamp(st.rot, -mx, mx);
    }
  }
  return { PIN_EYE_BY_LAYER, PIN_EYE_BY_PIN, pinTwitch, pinEyePart, stepPinEyes };
}
