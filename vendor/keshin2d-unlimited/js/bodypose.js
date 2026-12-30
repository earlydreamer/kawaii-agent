// 上半身のボディトラッキング（カメラの「体」）。MediaPipe の PoseLandmarker の点から、体の向き・肩上げ・傾き・重心の 6 つの値を出す。
// 点から値を出す所（measurePose・evalBodyPose）は、ブラウザに頼らない関数にしてある（カメラの無い PC でも、
// partsgen/tools/bodypose_check.mjs で、向き・鏡映し・肩上げの切り分けを確かめられる）。
//
// 使う点（MediaPipe Pose の番号）: 11 その人の左肩・12 その人の右肩・7/8 左右の耳（無ければ 0 の鼻）。
// 鏡映し（mirror = true）では、11 が画面の左、12 が画面の右に映る。
// 出す値（どれも、基準の姿勢からの差。基準は、始めた直後の 10 コマの平均）:
//   yaw    体の左右のひねり（-1〜1。+ で画面の右を向く）
//   shL    画面の左の肩を上げた量（-0.3〜1。+ で上）  shR  画面の右の肩
//   roll   上半身の傾き（ラジアン。+ で画面の時計回り）
//   shiftX 左右の重心の移動（-1〜1。+ で画面の右）  shiftY  上下（-1〜1。+ で下 = 沈む）

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const dz = (v, d) => (Math.abs(v) <= d ? 0 : Math.sign(v) * (Math.abs(v) - d));   // まん中の d は 0（小さな揺れを拾わない）
const vis = (p, t) => !!p && (typeof p.visibility !== 'number' || p.visibility > t);

// 1 コマの点から、比べるための量を出す（使えないコマは null）
export function measurePose(lm, wlm) {
  if (!lm || !lm[11] || !lm[12] || !vis(lm[11], 0.55) || !vis(lm[12], 0.55)) return null;
  const a = lm[11], b = lm[12], sw = Math.hypot(a.x - b.x, a.y - b.y);
  if (!(sw > 0.08)) return null;
  const w = wlm && wlm[11] && wlm[12] ? wlm : lm;
  const ears = [lm[7], lm[8]].filter((p) => vis(p, 0.5));
  const headY = ears.length ? ears.reduce((s, p) => s + p.y, 0) / ears.length : lm[0] ? lm[0].y : (a.y + b.y) * 0.5 - sw * 0.6;
  return {
    midX: (a.x + b.x) * 0.5, midY: (a.y + b.y) * 0.5, sw,
    tilt: Math.atan2(b.y - a.y, Math.max(0.05, a.x - b.x)),
    yaw: Math.atan2((w[12].z || 0) - (w[11].z || 0), Math.max(0.05, Math.abs(w[11].x - w[12].x))),
    y11: a.y, y12: b.y, headY,
  };
}

// 基準（何コマかの measurePose の平均）
export function averagePose(list) {
  const o = { midX: 0, midY: 0, sw: 0, tilt: 0, yaw: 0, y11: 0, y12: 0, headY: 0 };
  for (const m of list) for (const k in o) o[k] += m[k];
  for (const k in o) o[k] /= Math.max(1, list.length);
  return o;
}

// 基準からの差を、6 つの値にする（使えないコマは null）。m は measurePose の結果（無ければ lm・wlm から作る）
export function evalBodyPose(lm, wlm, base, mirror, m = measurePose(lm, wlm)) {
  if (!m || !base) return null;
  const s = mirror ? 1 : -1, bsw = Math.max(base.sw, 1e-3);
  const dYaw = dz((m.yaw - base.yaw) * s, 0.06);
  const dTilt = dz((m.tilt - base.tilt) * s, 0.025);
  // 肩上げ: 頭（耳）に対して、肩だけが上がった分。傾けただけで片方の肩が上がる分は引く
  const iL = mirror ? 11 : 12, iR = mirror ? 12 : 11;
  const dHeadY = (base.headY - m.headY) / bsw;
  const dyL = (base['y' + iL] - m['y' + iL]) / bsw, dyR = (base['y' + iR] - m['y' + iR]) / bsw;
  // 傾けると、上がる側の肩は +tiltDy、下がる側は −tiltDy 動く。上がる側は、その分を引く。下がる側は、下がっていたときだけ戻す
  // （片方の肩だけ上げると、肩の線も傾く。下がる側にも足すと、上げていない側の肩まで上がって見えた）
  const tiltDy = 0.35 * Math.sin(dTilt);
  const comp = (v, e) => (e >= 0 ? v - e : v < 0 ? Math.min(0, v - e) : v);
  const netL = dz(comp(dyL - dHeadY * 0.7, tiltDy), 0.022), netR = dz(comp(dyR - dHeadY * 0.7, -tiltDy), 0.022);
  const dX = dz(-((m.midX - base.midX) / bsw) * s, 0.04);
  const dY = dz((m.midY - base.midY) / bsw, 0.045);
  return {
    yaw: clamp(dYaw / 0.42, -1, 1),
    roll: clamp(dTilt * 0.65, -0.18, 0.18),
    shL: clamp(netL / 0.18, -0.3, 1),
    shR: clamp(netR / 0.18, -0.3, 1),
    shiftX: clamp(dX / 0.55, -1, 1),
    shiftY: clamp(dY / 0.45, -1, 1),
  };
}

// カメラのコマごとに呼ぶ。bt（ST.bodyTrack）を、なめらかに動かす。
// 始めた直後（と recalib のあと）は、使えるコマ 10 枚の平均を基準にする（その間は w を 0 へ。急に跳ねない）。
// 見失ったら 0.25 秒は、そのまま。それより長いと、w を 0 へ下げる（正面の姿勢へ、なめらかに戻る）
export function createBodyTracker(bt) {
  const st = { acc: [], base: null, lost: 0, lastT: null };
  const KEYS = ['shL', 'shR', 'roll', 'shiftX', 'shiftY'];
  function recalib() { st.acc = []; st.base = null; st.lost = 0; bt.calibrating = true; }
  function reset() { recalib(); bt.w = 0; bt.yaw = 0; for (const k of KEYS) bt[k] = 0; bt.calibrating = false; st.lastT = null; }
  function update(lm, wlm, mirror, time) {
    const dt = st.lastT === null ? 1 / 30 : clamp((time - st.lastT) / 1000, 0, 0.25);
    st.lastT = time;
    const m = measurePose(lm, wlm);
    if (!m) {
      st.lost += dt;
      if (st.lost > 0.25) bt.w = Math.max(0, bt.w - dt * 2.5);
      return;
    }
    st.lost = 0;
    if (!st.base) {
      bt.calibrating = true;
      bt.w = Math.max(0, bt.w - dt * 3);
      st.acc.push(m);
      if (st.acc.length >= 10) { st.base = averagePose(st.acc); st.acc = []; bt.calibrating = false; }
      return;
    }
    const v = evalBodyPose(null, null, st.base, mirror, m);
    const fy = 1 - Math.exp(-dt * 5.5), f = 1 - Math.exp(-dt * 9.0);
    bt.yaw += (v.yaw - bt.yaw) * fy;
    for (const k of KEYS) bt[k] += (v[k] - bt[k]) * f;
    bt.w = Math.min(1, bt.w + dt * 3.0);
  }
  return { recalib, reset, update, get base() { return st.base; } };
}
