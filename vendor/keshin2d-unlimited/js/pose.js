// 体と頭の姿勢の計算のうち、画面にも状態にも触らない部分（リファクタリング B2。render.js から出した。数字は前と同じ）。
// 単体の確かめは partsgen/tools/pose_check.mjs（ブラウザは使わない）。
const DEG = Math.PI / 180;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;

// model.json の motionScale（char.json。書かなければ 1 = 前と同じ）の、髪と飾り（sway）・体（body）の倍率。
// 使う人の好み（USER.sway・USER.body。「好みに合わせる」の 100%）に掛けて使う: 好みの欄の 100% は、この倍率を掛けた動きになる。
// 前は、掛けたあとの値を返す入れ物（USER_M）を渡していた。今は、使う所で「USER.sway * MS.sway」と、はっきり掛ける（同じ数）
export function motionScale(model) {
  const f = (k) => { const v = model && model.motionScale && model.motionScale[k]; return typeof v === 'number' && v > 0 ? v : 1; };
  return { sway: f('sway'), body: f('body') };
}

// 少し行きすぎてから落ち着くばね（o[x] を target へ寄せる。o[v] は速さ）。om: 角振動数（TAU × Hz）、d: 止まりやすさ。
// dt を 8 ミリ秒以下に刻んで進める（前の、体・腰・上下・肩・まゆのはずみの、それぞれの式と同じ）
export function spring(o, x, v, target, om, d, dt) {
  const nS = Math.max(1, Math.ceil(dt / 0.008)), hS = dt / nS;
  for (let i = 0; i < nS; i++) { o[v] += (om * om * (target - o[x]) - 2 * d * om * o[v]) * hS; o[x] += o[v] * hS; }
}

// 体の横ゆれ（swayT）・傾き（rollT）・ひねり（twT。上限 twMax）の、ねらいの値。
// F: そのコマの顔・体の値（yaw・roll・bodyX）、bt・btW: ボディトラッキングの値と重み（0 なら、体を読まないときの式）、
// bm1: 体の動きの強さ（tune.bodyMove × 好み、1 まで）、idle: 待機中の動きを入れるか（true・false か、0〜1 の強さ。true は 1 と同じ）、time: ミリ秒、uBody: 好みの「体」× motionScale.body、yawMax: tune.yawMax
export function bodyTargets(F, bt, btW, bm1, idle, time, uBody, yawMax) {
  const swayF = F.bodyX * 46 + F.yaw * 0.55, rollF = F.roll * DEG * 0.12 + F.bodyX * 0.02;
  const swayT = (btW > 0 ? lerp(swayF, bt.shiftX * 58 * bm1 + F.yaw * 0.25, btW) : swayF) + (idle ? Math.sin(time * 0.0007) * 4 * uBody * idle : 0);
  const rollT = btW > 0 ? lerp(rollF, bt.roll * bm1 + F.roll * DEG * 0.06, btW) : rollF;
  // 体のひねり（顔の向きにつられる分）。動きの好み「体」は 100% までしか効かせず、その 0.75 倍にする。
  // 「体」150% をそのまま掛けていたときは、横を向ききると、胴の手前の側が 7% ほど横に広がって見えた（うさぎの胸。今は 3.6% ほど）
  const twK = 0.1 * bm1 * 0.75;
  const twF = Math.sin((F.yaw / 30) * yawMax * DEG) * twK;
  // ボディトラッキングのひねりの上限も、顔で横を向ききったときと同じ（指示書の値 0.085 では、袖と胴の境目に継ぎ目も出た）
  const twMax = Math.abs(Math.sin(yawMax * DEG) * twK);
  const twT = btW > 0 ? lerp(twF, clamp(bt.yaw * twMax + twF * 0.25, -twMax, twMax), btW) : twF;
  return { swayT, rollT, twT, twMax };
}

// 腰のゆれの、ねらいの値: マウス・顔の向きについていき、待機中は、ゆっくり左右へ（約 4.5 秒で 1 往復）。体を読むときは、重心の移動と体の向きについていく。
// legSway: tune.legSway、hipStatic: 腰の重さ（model.hipStatic）
export function hipTarget(F, bt, btW, idle, time, uBody, yawMax, legSway, hipStatic) {
  const hipF = F.bodyX * 34 + Math.sin((F.yaw / 30) * yawMax * DEG) * 70;
  return legSway * hipStatic * ((btW > 0 ? lerp(hipF, bt.shiftX * 72 + bt.yaw * 36, btW) : hipF) + (idle ? Math.sin(time * 0.0014) * 16 * uBody * idle : 0));
}

// 肩上げの、ねらいの値（体を読むときだけ。最大 46px）
export function shoulderTargets(bt, btW, bm1) {
  return { shLT: btW > 0 ? btW * bt.shL * 46 * bm1 : 0, shRT: btW > 0 ? btW * bt.shR * 46 * bm1 : 0 };
}
