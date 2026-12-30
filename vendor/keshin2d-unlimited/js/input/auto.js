// 入力のうち、自動のまばたき・視線のばね・ゆらぎ（wob）。js/input/index.js が呼ぶ（リファクタリング B4。js/input.js から分けた。式は前と同じ）。
// 返す物: blink・autoBlink・saccade・autoGaze・GAZE_SPRING・gazeStep・wob
export function setupAuto(env) {
  const { ST, TAU, USER, clamp, cur, eyeTune, lerp, random, smoother, target } = env;
  // 自動まばたき。閉じるのは加速しながら速く、開くのは減速しながら少しゆっくり。開いた直後に一瞬だけ見開く。
  // 種類は 3 つ（ふつう・二度・長め）で、時間は毎回少し変える（時間と割合は PuruPuruPNGTuber の blinkEventSteps に合わせた）
  const rnd = (a, b) => a + random() * (b - a);
  const blink = { next: 1200, steps: null, i: 0, t0: 0, k: 1 };   // k: 次のまばたきまでの間に掛ける倍率（ペア配信のサブが、ぼーっとしているときに延ばす）
  function blinkSteps() {
    const r = random();   // [閉じる, 閉じたまま, 開く, 次までの間] ms
    if (r < 0.18) return [[rnd(62, 86), rnd(32, 56), rnd(108, 146), rnd(86, 142)], [rnd(58, 82), rnd(30, 52), rnd(118, 158), 0]];
    if (r < 0.27) return [[rnd(72, 98), rnd(120, 210), rnd(150, 210), 0]];
    return [[rnd(62, 90), rnd(32, 66), rnd(122, 178), 0]];
  }
  const BLINK_ANT = 18, BLINK_POP = 95;   // 閉じる前の小さな見開き、開いた直後の見開き（ms）
  function autoBlink(time) {
    if (!blink.steps) {
      if (time < blink.next) return 1;
      blink.steps = blinkSteps(); blink.i = 0; blink.t0 = time;
    }
    const s = blink.steps[blink.i], last = blink.i === blink.steps.length - 1;
    let t = time - blink.t0;
    if (t < s[0]) {
      if (t < BLINK_ANT) return 1 + 0.05 * Math.sin(Math.PI * t / BLINK_ANT);
      const u = (t - BLINK_ANT) / Math.max(1, s[0] - BLINK_ANT);
      return 1 - u * u * u;
    }
    t -= s[0];
    if (t < s[1]) return 0;
    t -= s[1];
    if (t < s[2]) return (1 - Math.pow(1 - t / s[2], 3)) * 1.04;
    t -= s[2];
    const tail = last ? BLINK_POP : s[3];
    if (t < tail) return 1 + 0.04 * (1 - smoother(clamp(t / BLINK_POP, 0, 1)));
    if (last) { blink.steps = null; blink.next = time + (random() < 0.2 ? rnd(850, 1500) : rnd(1900, 4600)) * blink.k; return 1; }
    blink.i++; blink.t0 = time;
    return 1;
  }
  // ときどき視線を小さく動かす
  const saccade = { next: 2000, x: 0, y: 0 };
  function autoGaze(time) {
    if (time > saccade.next) {
      saccade.x = (random() - 0.5) * 0.35; saccade.y = (random() - 0.5) * 0.2;
      saccade.next = time + rnd(1200, 4000);
    }
  }
  // 視線は、ばねで追う（少し行きすぎてから戻る）。f 速さ(Hz)、d 止まりやすさ、r 目標の動きへの先回り
  const GAZE_SPRING = { gazeX: { f: 6.2, d: 0.82, r: 0.2, v: 0, pt: null }, gazeY: { f: 5.8, d: 0.84, r: 0.16, v: 0, pt: null } };
  function gazeStep(g, key, dt) {
    const tg = target[key];
    if (g.pt === null) g.pt = tg;
    const b = eyeTune.gazeBounce * USER.puru, d = b <= 1 ? lerp(1, g.d, b) : lerp(g.d, 0.5, b - 1), r = g.r * Math.min(b, 1);
    const n = Math.max(1, Math.ceil(dt / (1 / 120))), h = dt / n, tv = (tg - g.pt) / dt, om = TAU * g.f;
    for (let i = 0; i < n; i++) {
      g.v += (om * om * (tg - cur[key]) + 2 * d * om * (r * tv - g.v)) * h;
      cur[key] += g.v * h;
    }
    cur[key] = clamp(cur[key], -1.2, 1.2);
    g.pt = tg;
  }
  // 頭のゆらぎ（-1〜1）。ペア配信で体のゆれ（ST.drift）を弱めている間は、頭のゆらぎも 3 割まで弱める（頭の上下は、体の上下に伝わる。書いていなければ 1 倍）
  const wob = (t, s) => (0.5 * Math.sin(t * 0.61 + s) + 0.3 * Math.sin(t * 1.37 + s * 2.1) + 0.2 * Math.sin(t * 2.9 + s * 3.3)) * (0.3 + 0.7 * (ST.drift ?? 1));
  return { blink, autoBlink, saccade, autoGaze, GAZE_SPRING, gazeStep, wob };
}
