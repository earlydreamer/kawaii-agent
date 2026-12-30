// 髪の揺れ（ばね振り子）と、瞳のぷるん。avatar.js から分けた（Unlimited のリファクタリングの段階 1。中身は変えていない）。
// env: avatar.js の値と関数（R0・ST・USER・MSC（motionScale の倍率。USER に掛けて使う）・clamp・eyes・lerp・model・pose・q・random・tune）、そのときの値（getter）: stepPhys
export function setupSway(env) {
  const { R0, ST, USER, MSC, clamp, eyes, lerp, model, pose, q, random, tune } = env;
  const LOC = {};   // このファイルの中だけで使う、そのときの値（前は、ほかのファイルと分け合う ST に置いていた。リファクタリング B5）
  // ---- 髪の揺れ（ばね振り子） -------------------------------------------------
  // phi が根元側の振れ角、phi2 が毛先の遅れ。k ばね、c 減衰、gain 頭の動きの効き、grav 傾けたとき垂れる量
  // z は、その髪が頭の回る軸からどれだけ前（+）・後ろ（-）にあるか（顔の半幅 R0 を 1 として）。
  // 振り向くと、前の髪と後ろの髪は逆向きに動くので、取り残される向きも逆になる（ねらい: 振り向いた反対側に、後ろ髪が広がって見える）。
  // turn は、振り向きに対する効きの倍率（左右の上限が小さいので、実際の動きより強めに効かせる）、
  // drag は、振り向いている間じゅう髪が後ろへ流れる量（速さに比例。止まると、毛先が遅れて戻る）
  const SWAY = {
    bangs: { k: 210, c: 15, gain: 0.55, grav: 0.10, z: 1.0, turn: 0.8, drag: 0.3 },
    side: { k: 95, c: 9, gain: 0.9, grav: 0.30, z: 0.75, turn: 1.6, drag: 1.0 },
    back: { k: 60, c: 7, gain: 1.0, grav: 0.38, z: -0.8, turn: 1.6, drag: 1.0 },
    tail: { k: 48, c: 5.5, gain: 1.4, grav: 0.5, z: -0.9, turn: 1.6, drag: 1.2 },
    ahoge: { k: 150, c: 5, gain: 1.6, grav: 0.15, z: 0.5, turn: 1.2, drag: 0.6 },
  };
  // 房モデル専用のばね（ねらいは「バネのあるコシ・小気味よい揺れ戻り」: 高めの k + 減衰比 ζ ≈ 0.27 で 1.5〜2 回弾んでスッと収まる）
  const CLUMP_SWAY = {
    bangs: { k: 260, c: 9.5, gain: 0.46, grav: 0.08, z: 0.90, turn: 0.75, drag: 0.22, seed: 1.1 },
    side:  { k: 135, c: 6.2, gain: 0.76, grav: 0.22, z: 0.70, turn: 1.25, drag: 0.65, seed: 2.7 },
    back:  { k: 95,  c: 5.2, gain: 0.85, grav: 0.28, z: -0.75, turn: 1.30, drag: 0.75, seed: 4.3 },
  };
  // model.motionScale の bangs・side（char.json。書かなければ、全体の sway と同じ = 前と同じ）: 前髪・横髪だけの揺れの倍率。
  // 全体を 1.5 倍にすると、前髪の下の土台（頭頂ベース）の直した所が、揺れたときに目立った。前の髪だけ、前の大きさ（1）に戻せるようにした
  const MS = (model && model.motionScale) || {};
  const MS_ALL = typeof MS.sway === 'number' && MS.sway > 0 ? MS.sway : 1;
  const grpScale = (grp) => (typeof MS[grp] === 'number' && MS[grp] > 0 ? MS[grp] / MS_ALL : 1);
  for (const k in SWAY) SWAY[k].gs = grpScale(k);
  for (const k in CLUMP_SWAY) CLUMP_SWAY[k].gs = grpScale(k);
  // w2 は毛先の速さ（毛先もばねにして、行きすぎてから戻る）。by・wy は上下のはずみ
  for (const k in SWAY) Object.assign(SWAY[k], { phi: 0, w: 0, phi2: 0, w2: 0, by: 0, wy: 0, seed: random() * 10, yv: 0, ys: 0 });
  // 房（レイヤー）ごとのばね。種類ごとの値（SWAY）を元に、速さ・止まりやすさ・大きさを少しずつ変えた、別々のばねを持たせる
  // （ねらい: 左右の髪は、同じ動きをしない。少しずつ違う時間で揺れて、ばらける）。
  // 幅の広い後ろ髪は 1 枚の絵なので、左半分と右半分に別のばねを持たせ、まん中でなめらかにつなぐ（絵は崩れない）。
  // ばらつきの大きさは tune.strand（0 で、全部が種類ごとの値と同じ = 前と同じ動き）
  const SWAY_INST = [];
  // opt.strand（房ごと。model.json の hairClumps[名前].strand。書かなければ 1 = 前と同じ）: この房のばらつきを、tune.strand に掛ける倍率（0 で、種類ごとの値と同じ）
  function swayInst(grp, clump = false, opt = null) {
    const g = (clump && CLUMP_SWAY[grp]) || SWAY[grp], i = SWAY_INST.length;
    const s = { g, clump, phi: 0, w: 0, phi2: 0, w2: 0, by: 0, wy: 0, yv: 0, ys: 0,
      vk: Math.sin(i * 2.4 + 0.5), vc: Math.sin(i * 4.1 + 1.1), vg: Math.sin(i * 1.3 + 2.0), ds: i * 1.9,
      strand: opt && typeof opt.strand === 'number' ? opt.strand : 1 };
    SWAY_INST.push(s);
    return s;
  }
  // 種類ごとに 1 つだけの、房のばねの「まん中の値」のばね（model.json の hairClumps[名前].sync: true の房が、一緒に使う）。
  // 長い後ろ髪の土台（後頭部）を、両側の長い房と同じ周期・同じ減衰で揺らす（akuma）。SWAY_INST には入れない（ほかの房のばらつきの番号を変えない）
  const CLUMP_SYNC = {};
  function clumpSync(grp) {
    if (!CLUMP_SYNC[grp]) CLUMP_SYNC[grp] = { g: CLUMP_SWAY[grp] || CLUMP_SWAY.back, clump: true, phi: 0, w: 0, phi2: 0, w2: 0, by: 0, wy: 0, yv: 0, ys: 0, vk: 0, vc: 0, vg: 0, ds: 0, strand: 0 };
    return CLUMP_SYNC[grp];
  }
  const swayByLayer = {};
  LOC.lastYawS = null;
  const YAW_TEST = q.has('yawTest');
  const EXPR_TEST = q.get('exprTest');
  const forcedSway = q.num('sway');
  // 確認用: sway= で止めるとき、毛束ごとの毛先の遅れを、束ごとに違う向きへ入れる量（束どうしが離れたとき、下から何が見えるかを確かめる）
  const swaySpread = q.num('swaySpread') ?? 0;
  ST.headVX = 0; LOC.lastHeadX = null; LOC.headVY = 0; LOC.lastHeadY = null;
  // ---- 瞳のぷるん ---------------------------------------------------------------
  // まばたきで目が開ききった瞬間を合図に、瞳を「きゅっと縮む → 縦に大きくふくらむ → 縦と横で違う速さで揺れ戻る」と動かす。
  // この時間曲線と定数、うるみのゆらめき、左右の目の少しのずれは、PuruPuru PNGTuber（Apache License 2.0。出典は THIRD_PARTY_NOTICES.md。
  // https://github.com/rotejin/PuruPuruPNGTuber ）の app.js（computeBounceXY・updateHighlightPulse・tearLensWarpPoint）の考え方を、
  // このエンジンの「独立した瞳のレイヤー」向けに書き直したもの。
  const TAU = Math.PI * 2;
  const smoother = (t) => t * t * t * (t * (t * 6 - 15) + 10);
  function puruXY(dt, out) {
    out[0] = out[1] = 0;
    if (dt < 0 || dt > 0.95) return;
    const ANT = 0.04, SWELL = 0.082;                      // 縮む予備動作 40ms、ふくらむ 82ms
    if (dt < ANT) { out[0] = out[1] = -smoother(dt / ANT) * 0.16; return; }
    if (dt < ANT + SWELL) { const e = smoother((dt - ANT) / SWELL); out[0] = lerp(-0.16, 0.22, e); out[1] = lerp(-0.16, 0.42, e); return; }
    const bt = dt - (ANT + SWELL), decay = Math.exp(-bt * 4.2);
    out[0] = decay * (Math.cos(TAU * bt * 4.0) * 0.78 + Math.sin(TAU * bt * 6.9 + 0.25) * 0.22) * 0.21;
    out[1] = decay * (Math.cos(TAU * bt * 5.0 + 0.08) * 0.8 + Math.sin(TAU * bt * 8.3 + 0.65) * 0.2) * 0.39;
  }
  const forcedPuru = q.num('puruT');   // 確認用: ぷるんを、合図から決まった秒数の所で止める
  ST.eyeRest = 1;       // 今の表情での「開いた目」の開き（細めた表情でも、開ききったことが分かるように）
  const puruTmp = [0, 0];
  // model.puruCamSync（char.json。書かなければ false = 前と同じ）: カメラで動かすときだけ、ぷるんの合図を、左右の目で 1 つにする。
  // カメラの左右の目の開きは、向き・明かりで、いつも 0.1〜0.2 ほど違う。目ごとに合図を見ると、片目だけ・時間差で・しきい値の近くで続けて、ぷるんとした（akuma）。
  // 両目の平均の開きが 5 割を切ったら「閉じた」、平均が 8.8 割・狭い側も 7.2 割まで開いたら、両目を同時に（遅らせず・同じ大きさで）弾く。続けて弾くのは 0.35 秒あける
  const CAM_SYNC = !!(model && model.puruCamSync);
  const camPuru = { armed: false, lastT: -9 };
  // 位置のゆれは、視線が動いたとき・頭が動いたときに、ばねを弾く
  function stepEyeJig(dt, dv, dvy, time) {
    const steps = Math.max(1, Math.ceil(dt / 0.008)), h = dt / steps, amt = tune.sway * (USER.sway * MSC.sway) / 1.5, ts = time / 1000;
    const follow = 1 - Math.exp(-dt * 38);
    const camSync = CAM_SYNC && ST.mode === 'camera';
    if (camSync) {
      const opR = Math.min(eyes.R.open, 1), opL = Math.min(eyes.L.open, 1), opAvg = (opR + opL) * 0.5, opMin = Math.min(opR, opL);
      eyes.R.jig.armed = eyes.L.jig.armed = false;        // 目ごとの合図は使わない（マウスに戻したとき、古い合図を持ち越さない）
      if (opAvg < 0.5 * ST.eyeRest) camPuru.armed = true;
      else if (camPuru.armed && opAvg >= 0.88 * ST.eyeRest && opMin >= 0.72 * ST.eyeRest && ts - camPuru.lastT > 0.35) {
        camPuru.armed = false; camPuru.lastT = ts;
        eyes.R.jig.t0 = ts; eyes.L.jig.t0 = ts;
      }
    } else camPuru.armed = false;
    for (const key of ['R', 'L']) {
      const e = eyes[key], j = e.jig, late = !camSync && key === 'L';   // 画面右の目は 26ms 遅らせ、少し小さく揺らす（左右がそろいすぎないように。カメラで puruCamSync のときは、そろえる）
      const op = Math.min(e.open, 1);
      if (!camSync) {
        if (op < 0.4 * ST.eyeRest) j.armed = true;
        else if (j.armed && op >= 0.94 * ST.eyeRest) { j.armed = false; j.t0 = ts + (late ? 0.026 : 0); }
      }
      if (forcedPuru !== null) { puruXY(forcedPuru, puruTmp); j.px = puruTmp[0]; j.py = puruTmp[1]; j.sh = 0; }
      else {
        puruXY(ts - j.t0, puruTmp);
        j.px += (puruTmp[0] * (late ? 0.96 : 1) - j.px) * follow;
        j.py += (puruTmp[1] * (late ? 0.96 : 1) - j.py) * follow;
        const i = late ? 1 : 0;
        j.sh = ST.idle ? Math.sin(TAU * (ts * 1.45 + i * 0.17)) * 0.006 + Math.sin(TAU * (ts * 2.35 + i * 0.31)) * 0.003 : 0;
      }
      if (forcedSway !== null) { j.jx = j.jy = 0; j.pgx = e.gx; j.pgy = e.gy; continue; }
      j.vx += (-(e.gx - j.pgx) * 20 * 9 - dv * 0.004) * amt;      // 視線・頭の動きに遅れてついていく
      j.vy += (-(e.gy - j.pgy) * 13 * 9 - dvy * 0.004) * amt;
      j.pgx = e.gx; j.pgy = e.gy;
      for (let i = 0; i < steps; i++) {
        j.vx += (-260 * j.jx - 13 * j.vx) * h; j.jx += j.vx * h;
        j.vy += (-260 * j.jy - 13 * j.vy) * h; j.jy += j.vy * h;
      }
      j.jx = clamp(j.jx, -9, 9); j.jy = clamp(j.jy, -7, 7);
    }
  }
  function stepSway(dt, time) {
    const hx = pose.sinY * 150 + pose.ox - pose.sr * 420;   // 頭の横位置の目安
    const vx = LOC.lastHeadX === null ? 0 : (hx - LOC.lastHeadX) / dt;
    LOC.lastHeadX = hx;
    const dv = vx - ST.headVX;
    ST.headVX = vx;
    const hy = pose.oy + pose.sinP * 260 + Math.abs(pose.sr) * 60;   // 頭の縦位置の目安
    const vy = LOC.lastHeadY === null ? 0 : (hy - LOC.lastHeadY) / dt;
    LOC.lastHeadY = hy;
    const dvy = vy - LOC.headVY;
    LOC.headVY = vy;
    stepEyeJig(dt, dv, dvy, time);
    const roll = Math.atan2(pose.sr, pose.cr);
    env.stepPhys(dt, dv, dvy, roll, time);
    const steps = Math.max(1, Math.ceil(dt / 0.008)), h = dt / steps;
    // 振り向きの速さ（頭の回る軸から R0 だけ前にある点の、横の速さ px/秒）
    const yawS = pose.sinY * R0, yawV = LOC.lastYawS === null ? 0 : (yawS - LOC.lastYawS) / dt;
    LOC.lastYawS = yawS;
    const one1 = (s, g, K, C, G, seed) => {   // s: ばねの状態、g: 種類ごとの値、K・C・G: 速さ・止まりやすさ・大きさ
      if (forcedSway !== null) { s.phi = s.phi2 = forcedSway; s.by = q.num('swayBy') ?? 0; return; }
      // 振り向きのぶん: 前と同じ「頭の横位置の目安」に入っていた分（150px）を引いて、その髪の前後の位置に応じた分に置き換える
      const us = (USER.sway * MSC.sway) * (g.gs || 1);
      const yv = yawV * (g.z * g.turn - 150 / R0) * tune.turn * us;
      const dyv = yv - s.yv; s.yv = yv;
      s.ys += (yv - s.ys) * (1 - Math.exp(-dt * 14));                 // ならした速さ（流れる量に使う）
      const flow = clamp(s.ys * 0.00022 * g.drag * tune.sway * us / 1.5, -0.16, 0.16);
      const rest = -roll * g.grav - flow + 0.006 * Math.sin(time * 0.0011 + seed) * (ST.idle ? 1 : 0);
      s.w -= ((dv + dyv) * G * tune.sway * us) / 900;
      s.wy -= (dvy * G * tune.sway * us) / 1500;
      for (let i = 0; i < steps; i++) {
        s.w += (-K * (s.phi - rest) - C * s.w) * h;
        s.phi += s.w * h;
        if (s.clump) {
          s.w2 += (-K * 0.75 * (s.phi2 - s.phi * 1.35) - C * 0.55 * s.w2) * h;  // 房モデル: 張りのある追従と小気味よい揺れ戻り
        } else {
          s.w2 += (-K * 0.55 * (s.phi2 - s.phi * 1.7) - C * 0.45 * s.w2) * h;   // 毛先: 根元を追いかけ、行きすぎて戻る
        }
        s.phi2 += s.w2 * h;
        s.wy += (-K * 1.3 * s.by - C * 0.5 * s.wy) * h;                         // 上下のはずみ
        s.by += s.wy * h;
      }
      s.phi = clamp(s.phi, -0.4, 0.4);
      s.phi2 = clamp(s.phi2, -0.7, 0.7);
      s.by = clamp(s.by, -0.09, 0.09);
    };
    for (const key in SWAY) { const s = SWAY[key]; one1(s, s, s.k, s.c, s.gain, s.seed); }
    const sv = tune.strand;
    for (const s of SWAY_INST) {
      const g = s.g, v = sv * s.strand;
      one1(s, g, g.k * (1 + 0.16 * s.vk * v), g.c * (1 + 0.16 * s.vc * v), g.gain * (1 + 0.14 * s.vg * v), g.seed + s.ds * v);
    }
    for (const key in CLUMP_SYNC) { const s = CLUMP_SYNC[key], g = s.g; one1(s, g, g.k, g.c, g.gain, g.seed); }
  }
  return { EXPR_TEST, SWAY, SWAY_INST, TAU, YAW_TEST, clumpSync, forcedSway, smoother, stepSway, swayByLayer, swayInst, swaySpread };
}
