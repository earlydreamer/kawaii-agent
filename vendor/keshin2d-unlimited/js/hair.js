// 髪の房（model.json の hairClumps。重ねる層の髪）。avatar.js から分けた（Unlimited のリファクタリングの段階 1）。
// 毛束 1 つ = レイヤー 1 枚で動かす髪（hairLocks・hairField・hairBases。前の作り方）は、段階 4 で外した
// env: avatar.js の値と関数（HX・PIV・R0・SHELL・ST・SWAY・SWAY_INST・TILT_Y0・body・bodyT・clamp・clumpSync・ex・forcedSway・hairPose・lerp・model・pitchY・pose・q・sstep・step・surfMap・swayInst・swaySpread・tmp・tune）
export function setupHair(env) {
  const { HX, PIV, R0, SHELL, ST, SWAY, SWAY_INST, TILT_Y0, body, bodyT, clamp, clumpSync, ex, forcedSway, hairPose, lerp, model, pitchY, pose, q, sstep, step, surfMap, swayInst, swaySpread, tmp, tune } = env;
  // ---- 房（model.json の hairClumps）----------------------------------------------
  // 毛束を「房」（前髪 5・横髪 4・後ろ髪 8 くらい）にまとめたモデル用。Live2D の髪の作り方（房ごとのパーツ + 振り子）と同じ考え方。
  //  - 房 1 つ = レイヤー 1 枚 = ばね 1 つ（根元の振れ角 phi と、毛先の遅れ phi2 の 2 段の振り子）。房の中の毛束どうしは、ずれない。
  //  - 房は、根元から毛先への軸に沿って、「長さを変えずに」曲げる（軸の上の各点での向きを決め、それを根元から足し合わせて位置を出す）。
  //    横へずらすだけの変形（前の版）は、大きく揺れると毛先が最大 1.7 倍に伸びて、ゴムのように見えた。
  //  - 根元から t0 までは、頭に付いたまま動かさない（頭の丸みに乗っている部分）。そこから先が、しなる。
  //  - 房どうしは、少しずつ違う速さ・大きさで揺れる（tune.strand）。房のすき間からは、下にある物（顔・後ろの房・後頭部）が見える。
  //   hairClumps[名前] = { g: 種類（'bangs'・'side'・'back'）, root・tip: 根元と毛先（モデルの座標） }
  //   書いたときだけ効く項目（組み立ての道具が、char.json の hair_clump_tune から入れる。書かなければ前と同じ）:
  //     amp: 曲がる大きさの倍率・strand: この房のばらつきの倍率（0〜1）・sync: true で、種類ごとに 1 つの「まん中の値」のばねを一緒に使う
  //   長い後ろ髪の土台（後頭部）も、ここに書けば、頭に付けたままにせず、両側の長い房と同じばねで揺れる（parts.js は、後ろ髪の固定より先に房を見る）
  // ?hairBend= で、曲がる大きさの倍率を試せる
  const CLUMPS = model.hairClumps || null;
  const HAIR_BEND = q.num('hairBend') ?? 1;
  // model.json の hairWrap（0〜1。書かなければ 0 = 前と同じ。?hairWrap= で試せる）: 後ろの房を、形を保ったまま、頭のまわりを回る塊として動かす。
  // 房ごとに、奥行きを 1 つ決める（房の左右のまん中が、頭の中心線から遠いほど浅い。まうしろで 0.5·R0、半幅 1.75·R0 の楕円）。
  // 横を向くと、房の全体が、(まん中の横位置)·(cos − 1) + 奥行き·sin だけ、横へ動く（幅は変えない）:
  //   奥の側の房は、顔の後ろへ大きく回り込み（見える所が小さくなる）、手前の側の房は、少し寄るだけで、幅を保つ。
  // 前（殻に、点ごとに沿わせる）は、頭の横に大きく張り出した房で、手前の房が狭く・奥の房が広くなった（立体として逆）
  const HAIR_WRAP = clamp(q.num('hairWrap') ?? (typeof model.hairWrap === 'number' ? model.hairWrap : 0), 0, 1);
  const CL_N = 24;
  function clumpPose(x, y, out) {
    const h = sstep(1260, 1750, y) * 0.7;   // 肩より上の横髪は途中で折れず頭に自然についていく
    const a = lerp(Math.atan2(pose.sr, pose.cr), body.roll, h), ca = Math.cos(a), sa = Math.sin(a);
    const rx = out[0] - PIV[0], ry = out[1] - PIV[1];
    bodyT(x, y, tmp);
    out[0] = PIV[0] + rx * ca - ry * sa + lerp(pose.ox, tmp[0] - x, h);
    out[1] = PIV[1] + rx * sa + ry * ca + lerp(pose.oy, tmp[1] - y, h);
  }
  function clumpPart(L, k) {
    const back = k.g === 'back', S = back ? SHELL.clumpBack : SHELL.clumpFront;
    const rx = k.root[0], ry = k.root[1], dx0 = k.tip[0] - rx, dy0 = k.tip[1] - ry, len = Math.max(40, Math.hypot(dx0, dy0));
    const ux = dx0 / len, uy = dy0 / len, wx = uy, wy = -ux;          // u: 軸の向き、w: 軸に直角（垂れた房なら、画面の右）
    // shared: 下地（房のすき間から見える、内側の髪）。種類ごとのばね（房のばねの、まん中の値）で動かす
    const grp = SWAY[k.g] ? k.g : 'bangs';
    const s = k.shared ? SWAY[grp] : k.sync ? clumpSync(grp) : swayInst(grp, true, typeof k.strand === 'number' ? { strand: k.strand } : null);
    const AMP = typeof k.amp === 'number' ? k.amp : 1;
    const u = clamp((k.tip[0] - HX) / (1.15 * R0), -1, 1), t0 = back ? 0.08 : 0.20, ph = SWAY_INST.length * 1.3;
    const span = len * 1.35, step = span / CL_N;
    // 振れ角の上限（ラジアン）。前髪はコンパクトに、横髪・後ろ髪も形を壊さない範囲でコシのある揺れに
    const AMAX = k.g === 'bangs' ? 0.26 : k.g === 'side' ? 0.42 : 0.46, IN_MAX = 0.09, sgIn = k.g === 'side' ? (u < 0 ? -1 : 1) : 0;
    const tab = new Float32Array((CL_N + 1) * 3);                     // 軸の上の点ごとの（軸方向の位置、直角方向の位置、向き）
    // hairWrap 用: 房の左右のまん中（頭の中心線から）と、その奥行き
    const wcx = L.x + L.w / 2 - HX, wz = -0.5 * R0 * Math.sqrt(Math.max(0, 1 - (wcx / (1.75 * R0)) ** 2));
    // hairClumps[名前].wrap（書かなければ、モデルの hairWrap）: 房ごとに、頭のまわりを回る強さを変える（髪留めから下がる房は、髪留めと同じ奥行きで動かす）
    const wrap = back && !k.shared ? (typeof k.wrap === 'number' ? clamp(k.wrap, 0, 1) : HAIR_WRAP) : 0;
    let stamp = -1;
    const update = () => {
      stamp = ST.frameT;
      const f = tune.fluff, sp = forcedSway !== null ? 1 + swaySpread * (s.vk || 0) : 1;
      const lag = 0.022 * u * (1 + 0.5 * f);                                                         // 揺れが、まん中から左右へ、少し遅れて伝わる
      const wind = forcedSway !== null ? 0 : f * (ST.idle ? 1 : 0.35) * 0.009 * Math.sin(ST.frameT * 0.00125 + u * 2.2 + ph);   // 待機中のそよぎ
      const phi = (s.phi - s.w * lag) * sp + wind, phi2 = (s.phi2 - s.w2 * lag * 1.4) * sp + wind * 1.5, by = s.by * u * 1.3;
      let X = 0, Y = 0, a0 = 0;
      tab[0] = 0; tab[1] = 0; tab[2] = 0;
      for (let i = 1; i <= CL_N; i++) {
        const tt = clamp((i * step / len - t0) / (1 - t0), 0, 1.3);
        // 向き: tt=0 で傾き 0 から滑らかに立ち上がる片持ち梁の曲線（途中でカクッと折れない）
        let a = HAIR_BEND * AMP * (phi * Math.pow(tt, 1.55) + phi2 * 0.72 * Math.pow(tt, 2.3) + by * tt * tt);
        a = AMAX * Math.tanh(a / AMAX);                                        // 振れ角の上限（なめらかに頭打ち）
        if (sgIn && a * sgIn < 0) a = -sgIn * IN_MAX * Math.tanh(-a * sgIn / IN_MAX);   // 顔の横の房は、顔の側へは少ししか入らない（顔に当たる）
        const am = (a + a0) / 2;
        X += Math.cos(am) * step; Y += Math.sin(am) * step; a0 = a;
        tab[i * 3] = X; tab[i * 3 + 1] = Y; tab[i * 3 + 2] = a;
      }
    };
    const part = {
      cell: 24,
      deform: (x, y, out) => {
        if (stamp !== ST.frameT) update();
        const a = (x - rx) * ux + (y - ry) * uy, n = (x - rx) * wx + (y - ry) * wy;
        let sx = x, sy = y;
        if (a > 0) {
          const fi = Math.min(a / step, CL_N - 1e-3), i = Math.floor(fi), fr = fi - i, j = i * 3;
          const th = tab[j + 2] + (tab[j + 5] - tab[j + 2]) * fr, c = Math.cos(th), sn = Math.sin(th);
          const ex = a - Math.min(a, span);                                    // 表の先は、先の向きのまま、まっすぐ
          const X = tab[j] + (tab[j + 3] - tab[j]) * fr + ex * c - n * sn, Y = tab[j + 1] + (tab[j + 4] - tab[j + 1]) * fr + ex * sn + n * c;
          sx = rx + ux * X + wx * Y; sy = ry + uy * X + wy * Y;
        }
        surfMap(S, sx, sy, out);
        if (wrap > 0) {
          const z = wz * tune.depth;
          out[0] = lerp(out[0], sx + wcx * (pose.cosY - 1) + z * pose.sinY + ST.tiltT * (sy - TILT_Y0), wrap);
          out[1] = lerp(out[1], pitchY(sy, z * pose.cosY), wrap);
        }
        clumpPose(sx, sy, out);
      },
    };
    CLUMP_DEF[L.name] = part.deform;   // 硬い小物（ヘアピンなど）が、留めている房と同じ動きを、付いている点で使う（makeFrame）
    return part;
  }
  const CLUMP_DEF = {};
  const HAIR_SHELL = {
    '後頭部': SHELL.cap, '後ろ髪2': SHELL.back2, '後ろ髪1R': SHELL.back1, '後ろ髪1L': SHELL.back1,
    '横髪R': SHELL.side, '横髪L': SHELL.side, '下髪': SHELL.bun, 'お団子': SHELL.bun, 'アホ毛': SHELL.bun,
  };
  const HAT_SWAY = q.num('hatSway') ?? (model.hat && typeof model.hat.sway === 'number' ? model.hat.sway : 0.25);   // 帽子のふちの揺れ（前髪の揺れに対する倍率）
  const bangsGroup = (name) => (/前髪[67]|エアインテーク/.test(name) ? 'side' : 'bangs');
  return { CLUMPS, CLUMP_DEF, HAIR_SHELL, HAT_SWAY, bangsGroup, clumpPart, clumpPose };
}
