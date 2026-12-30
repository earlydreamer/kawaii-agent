// ペア配信のサブの「考える所」: 今の気分・見る先・頷くか・ほほえむかを決める。画面にもエンジンにも触らない関数だけ
// （確かめ: node partsgen/tools/pair_check.mjs）。決めたことを、顔の向き・視線・まぶたの値に直すのは js/input/partner.js。
// 設計は docs/PAIR_DESIGN.md の 4 章。
//
// createBrain({ random, cool }) → { out, state, step(dt, cue, geo, opt), setMood(名前) }
//   cue … メインの様子 { mouth 口の開き 0〜1, vol 声の大きさ 0〜1, mic マイクの口パク中か, yaw 顔の左右 −30〜30（右が +）, smile 笑い目 0〜1 }
//   geo … { side: メインがいる側（画面の左 −1・右 +1）, dy: 目の高さの差（+ なら、メインの目が上。−1〜1）}
//   opt … { react: 反応の多さ, gaze: メインを見つめる多さ }（倍率。1 が標準）
//   out … 決めたこと（同じ入れ物を使い回す）。look・pose・nod の n は、新しく決めるたびに 1 増える番号

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smooth = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };

// 気分: len 続く長さ（秒）、w 選ばれる割合 [ふつう, クール系]、into 入るのにかける秒、blink まばたきの間の倍率、wob ゆらぎの倍率、pose 姿勢を変える間（秒）
export const MOODS = {
  normal: { len: [20, 45], w: [50, 50], into: 3, blink: 1, wob: 1, pose: [5, 10] },     // ふだん
  around: { len: [12, 25], w: [30, 20], into: 3, blink: 1, wob: 1, pose: [5, 9] },     // ふわっと、周りを見回す
  daze: { len: [9, 18], w: [12, 20], into: 3, blink: 1.8, wob: 0.5, pose: [14, 24] },  // ぼーっと（一点を見たまま）
  sleepy: { len: [20, 40], w: [10, 10], into: 6, blink: 1.3, wob: 0.5, pose: [14, 24] },  // 眠い
};
export const SLEEPY_FIRST = 90, SLEEPY_GAP = 300;   // 「眠い」は、始めてからこの秒数は出さない・一度終わったら、この秒数あける
// 見る先: w = [正面, メイン, よそ] の重み、gap = 次に替えるまで（秒）。talk は、メインが話している間（ふだん・見回すのとき）
export const LOOKS = {
  normal: { w: [42, 32, 26], gap: [2.8, 6] },
  around: { w: [18, 22, 60], gap: [2.2, 4.5] },
  talk: { w: [35, 60, 5], gap: [3, 7] },
};
export const STARE_LEN = [2, 6], STARE_MAX = 8, STARE_REST = 2;   // メインを見る長さ・続けて見る上限・そのあと、ほかを見る長さ（秒）
export const NOD_GAP = 3;

export function createBrain({ random, cool = false }) {
  const rnd = (a, b) => a + random() * (b - a), pickR = (r) => rnd(r[0], r[1]), chance = (p) => random() < p;
  const ci = cool ? 1 : 0;
  const out = {
    look: { n: 0, kind: 'front', hx: 0, hy: 0, gx: 0, gy: 0, dur: 0.8, lag: 0, blink: false },   // hx・hy 頭の向き、gx・gy 頭が着いたあとも残る瞳の寄り（−1〜1。x は右が +、y は上が +）
    pose: { n: 0, tilt: 0, lean: 0, dur: 1.4 },   // tilt かしげ（度）、lean 体の左右（−1〜1）
    nod: { n: 0, times: 1, amp: 9, per: 0.5 },    // amp 深さ、per 1 回の秒
    lid: 1, sink: 0, smile: 0, blinkK: 1, wob: 1,   // まぶたの開き・頭の沈み（上下の値で引く量）・ほほえみ 0〜1・まばたきの間の倍率・ゆらぎの倍率
  };
  const S = { t: 0, mood: 'normal', moodEnd: rnd(14, 26), lookEnd: rnd(1.5, 3), poseAt: rnd(2, 5), moveEnd: 0, stare: 0, noStare: 0, sleepyAt: SLEEPY_FIRST,
    lookAt: 0, lookLen: 0, nodAt: 0, nodLast: -9, smileEnd: 0, longNod: 0, talking: false };

  let smileV = 0, ramp = 3;   // ほほえみ（0〜1。なめらかにする前）・気分が移るのにかける秒

  // ---- メインが話しているか。マイクの口パク中は声の大きさ、そうでないときは口の開きの変化で決める
  // （開けたまま笑っているだけなら、話しているとは見なさない）。act は、直前の変化の量（0.25 秒で薄れる）
  const H = { m: null, act: 0, on: false, run: 0, quiet: 9, utter: 0, paused: true, started: false, pause: false };
  function hear(dt, c) {
    const m = c.mouth || 0;
    if (H.m === null) H.m = m;
    H.act = Math.min((H.act + Math.abs(m - H.m)) * Math.exp(-dt / 0.25), 0.5); H.m = m;
    H.on = c.mic ? (c.vol || 0) > (H.on ? 0.05 : 0.1) : H.act > (H.on ? 0.12 : 0.22);
    H.started = H.pause = false;
    const need = c.mic ? 0.35 : 0.15;   // これより短い無音は、話し続けていると見なす（「、」や「っ」の間。口の変化で見るときは、act が薄れるぶん、短くする）
    if (H.on) {
      H.quiet = 0; H.run += dt; H.utter += dt; H.paused = false;
      if (!S.talking && H.run > 0.25) { S.talking = true; H.started = true; }
      return;
    }
    H.quiet += dt;
    if (H.quiet < need) { H.utter += dt; return; }
    H.run = 0;
    if (S.talking && !H.paused) { H.paused = true; H.pause = H.utter >= 1.2; H.utter = 0; }
    if (H.quiet > need + 0.65) { S.talking = false; H.utter = 0; }
  }

  // ---- 気分。W は、それぞれの気分の効き具合（0〜1）。いきなり替えず、into の秒数をかけて移る
  const W = { around: 0, daze: 0, sleepy: 0 }, Z = { ph: 0, next: 0, drop: -1, s: 0, d: 0, sink: 0, sinkV: 0 };
  function setMood(name, into) {
    if (S.mood === 'sleepy' && name !== 'sleepy') S.sleepyAt = S.t + SLEEPY_GAP;
    S.mood = name; S.moodEnd = S.t + pickR(MOODS[name].len); ramp = into || MOODS[name].into;
    S.lookEnd = Math.min(S.lookEnd, S.t + (into ? 1 : rnd(0, 1.5))); S.poseAt = Math.min(S.poseAt, S.t + pickR(MOODS[name].pose));
    if (name === 'daze' || name === 'sleepy') S.lookEnd = S.t;
    if (name === 'sleepy') Object.assign(Z, { ph: 0, next: S.t + rnd(9, 14), drop: -1 });
  }
  function nextMood() {
    const can = Object.keys(MOODS).filter((m) => m !== S.mood && (m !== 'sleepy' || S.t >= S.sleepyAt));
    let r = random() * can.reduce((a, m) => a + MOODS[m].w[ci], 0);
    for (const m of can) { r -= MOODS[m].w[ci]; if (r <= 0) return setMood(m); }
    setMood(can[can.length - 1]);
  }

  // ---- 見る先を決める。頭が目標へ動く秒 dur は、動く大きさで変える（見回すときは、ゆっくり）
  function go(kind, len, geo) {
    const L = out.look, ox = L.hx + L.gx * 0.6, hx0 = L.hx, hy0 = L.hy, mood = S.mood;
    L.gx = L.gy = 0;
    if (kind === 'main') {
      const glance = chance(cool ? 0.35 : 0.25);   // 横目でちらっと見る。そうでなければ、顔ごと向く。相手は真横にいるので、顔が向いたあとも、瞳は相手の側へ寄せたままにする
      // 顔は、向ける限界の半分ほどまでにする（8〜9 割まで向けると、横を向きすぎに見えた。使う人の感想）。足りない分は、瞳を寄せて補う
      L.hx = geo.side * (glance ? 0.28 : rnd(0.46, 0.56)); L.gx = geo.side * (glance ? 0.85 : 0.62);
      L.hy = geo.dy * (glance ? 0.35 : 0.8); L.gy = geo.dy * (glance ? 0.7 : 0.45);
    } else if (kind === 'away') {
      // よそ。見回しているときは大きく、ふだんは小さめに。前に見た側とは、反対を選びやすい
      const s = (hx0 > 0.1 ? -1 : hx0 < -0.1 ? 1 : chance(0.5) ? 1 : -1) * (chance(0.8) ? 1 : -1), big = mood === 'around';
      L.hx = s * (big ? rnd(0.25, 0.5) : rnd(0.16, 0.34)); L.hy = big ? rnd(-0.3, 0.5) : rnd(-0.35, 0.3);
      L.gx = s * rnd(0.15, 0.42); L.gy = clamp(L.hy, -0.3, 0.3) * 0.6;
    } else if (mood === 'daze') { L.hx = rnd(-0.2, 0.2); L.hy = (chance(0.6) ? 1 : -1) * rnd(0.12, 0.28); L.gy = L.hy * 0.8; L.gx = L.hx * 0.6; }   // 一点（正面のやや上か下）
    else if (mood === 'sleepy') { L.hx = rnd(-0.12, 0.12); L.hy = -0.08; L.gy = -0.12; }
    else { L.hx = rnd(-0.14, 0.14); L.hy = rnd(-0.1, 0.12); }   // 正面（見ている人）
    const amp = Math.hypot(L.hx - hx0, L.hy - hy0);
    L.kind = kind; L.n++; L.lag = rnd(0.07, 0.14);
    L.dur = (mood === 'around' ? rnd(1.2, 2) : mood === 'daze' || mood === 'sleepy' ? rnd(1.6, 2.4) : 0.55 + 0.65 * amp + rnd(0, 0.25)) * (cool ? 1.15 : 1);
    L.blink = Math.abs(L.hx + L.gx * 0.6 - ox) > 0.4 && chance(0.7);   // 大きく視線を動かすときは、まばたきをはさむ
    S.moveEnd = S.t + L.lag + L.dur; S.lookEnd = S.t + len;
    if (kind !== 'main') S.stare = 0;
  }
  function chooseLook(geo, opt) {
    if (S.mood === 'daze' || S.mood === 'sleepy') { go('front', Math.max(1, S.moodEnd - S.t), geo); return; }
    const T = LOOKS[S.talking ? 'talk' : S.mood], w = T.w.slice();
    w[1] = S.t < S.noStare ? 0 : w[1] * opt.gaze;
    let r = random() * (w[0] + w[1] + w[2]);
    if ((r -= w[1]) < 0) go('main', pickR(STARE_LEN), geo);
    else if ((r -= w[2]) < 0) go('away', pickR(T.gap), geo);
    else go('front', pickR(T.gap), geo);
  }

  // ---- メインへの反応。起きるかどうかは、きっかけのときに 1 回だけ決める。next は、その反応を次に出せる時刻
  const next = { start: 0, back: 0, laugh: 0 }, hold = { back: 0, laugh: 0 }, armed = { back: true, laugh: true };
  const stareAt = (delay, len) => { if (S.t + delay >= S.noStare) { S.lookAt = S.t + delay; S.lookLen = len; } };
  const smileFor = (len) => { S.smileEnd = Math.max(S.smileEnd, S.t + len); };
  function react(dt, c, geo, opt) {
    const p = (v) => Math.min(1, v * opt.react), away = S.mood === 'daze' || S.mood === 'sleepy';
    if (away) {
      // ぼーっと・眠いの間は、反応しない。話しかけられたときだけ、我に返ることがある（この割合には、反応の多さを掛けない）
      if (H.started && chance(0.6)) { setMood('normal', 1.5); stareAt(rnd(0.3, 0.7), rnd(2.5, 4.5)); next.start = S.t + 8; }
      return;
    }
    if (H.started) {
      S.longNod = S.t + rnd(6, 12);
      if (S.t >= next.start) { next.start = S.t + 8; if (chance(p(0.65))) stareAt(rnd(0.5, 1.3), rnd(2, 5)); }
    }
    const wantNod = (H.pause && chance(p(0.45))) || (S.talking && S.t >= S.longNod && chance(p(0.5)));
    if (S.talking && S.t >= S.longNod) S.longNod = S.t + rnd(6, 12);
    if (wantNod && !S.nodAt && S.t - S.nodLast >= NOD_GAP) S.nodAt = S.t + rnd(0.15, 0.45);
    // サブの方を向いた: 見返して、少しほほえむ（サブは、メインから見て −side の側にいる）
    const toward = -geo.side * (c.yaw || 0);
    hold.back = toward >= 12 ? hold.back + dt : 0; if (toward < 8) armed.back = true;
    if (armed.back && hold.back >= 0.8) { armed.back = false; if (S.t >= next.back) { next.back = S.t + 10; if (chance(p(0.7))) { stareAt(rnd(0.05, 0.3), rnd(2, 4)); smileFor(rnd(2, 3.5)); } } }
    hold.laugh = (c.smile || 0) >= 0.3 ? hold.laugh + dt : 0; if ((c.smile || 0) < 0.2) armed.laugh = true;
    if (armed.laugh && hold.laugh >= 0.4) { armed.laugh = false; if (S.t >= next.laugh) { next.laugh = S.t + 8; if (chance(p(0.5))) smileFor(rnd(1.5, 3)); } }
  }

  // ---- 眠い: まぶたが 0.75 と 0.4 の間をゆっくり上下し、頭が沈む。たまに、こくっと落ちて、はっと戻る
  function sleepy(dt) {
    let s = 0.5 - 0.5 * Math.cos(Z.ph), d = 0;
    if (Z.drop < 0) {
      Z.ph += dt * 2 * Math.PI / 8;
      if (S.mood === 'sleepy' && S.t >= Z.next && s > 0.6 && W.sleepy > 0.9) Z.drop = 0;
    } else {
      Z.drop += dt;
      if (Z.drop < 0.75) d = (Z.drop / 0.75) ** 2;
      else { s = 0; Z.ph = 0; if (Z.drop > 2.2) { Z.drop = -1; Z.next = S.t + rnd(9, 16); } }   // 戻ったあと、少しの間は、目が開いている
    }
    const k = (tau) => 1 - Math.exp(-dt / tau);
    Z.s += (s - Z.s) * k(0.3); Z.d += (d - Z.d) * k(0.09);
    const zz = smooth(W.sleepy), sink = zz * (2 + 6 * Z.s + 9 * Z.d), n = Math.max(1, Math.ceil(dt / 0.008)), h = dt / n, om = 2 * Math.PI * 1.6;
    for (let i = 0; i < n; i++) { Z.sinkV += (om * om * (sink - Z.sink) - 2 * 0.9 * om * Z.sinkV) * h; Z.sink += Z.sinkV * h; }   // 頭は重さをもって、少し遅れて戻る
    out.sink = Z.sink;
    const lid = (0.75 - 0.35 * Z.s) * (1 - 0.85 * Z.d);
    out.lid = (1 - zz + zz * lid) * (1 - 0.1 * smooth(W.daze));   // ぼーっとの間は、まぶたを少しだけ下げる
  }

  function step(dt, cue, geo, opt) {
    S.t += dt;
    hear(dt, cue);
    if (S.t >= S.moodEnd && !S.talking) nextMood();   // メインが話している間は、気分を替えない
    react(dt, cue, geo, opt);
    for (const m in W) W[m] = clamp(W[m] + (S.mood === m ? dt : -dt) / ramp, 0, 1);

    // 見る先。上から順に勝つ: 続けて見る上限 → 反応 → いつもの見る先
    if (out.look.kind === 'main') S.stare += dt;
    if (S.stare >= STARE_MAX) { S.noStare = S.t + STARE_REST; S.lookAt = 0; go(chance(0.6) ? 'front' : 'away', rnd(2.5, 5), geo); }
    else if (S.lookAt && S.t >= S.lookAt) {
      S.lookAt = 0;
      if (out.look.kind === 'main') S.lookEnd = Math.max(S.lookEnd, S.t + S.lookLen); else go('main', S.lookLen, geo);
    } else if (S.t >= S.lookEnd) chooseLook(geo, opt);

    // 頷き。頭が大きく動いている途中なら、終わるまで待つ（0.5 秒を過ぎたら、やめる）
    if (S.nodAt && S.t >= S.nodAt) {
      if (S.t >= S.moveEnd) {
        Object.assign(out.nod, { n: out.nod.n + 1, times: chance(0.7) ? 1 : 2, amp: cool ? rnd(6, 8) : rnd(8, 11), per: rnd(0.45, 0.6) });
        S.nodLast = S.t; S.nodAt = 0;
      } else if (S.t > S.nodAt + 0.5) S.nodAt = 0;
    }
    // 姿勢（かしげ・体の重心）を、ときどき変える。体を漂わせない代わりに、これで棒立ちに見えないようにする。話を聞いているときは、メインの側へ少し寄る
    if (S.t >= S.poseAt) {
      const P = out.pose, k = cool ? 0.85 : 1, s = P.tilt > 0 ? -1 : 1;
      P.tilt = s * rnd(1.5, 5.5) * k; P.lean = (S.talking ? geo.side * rnd(0.15, 0.4) : rnd(-0.35, 0.35)) * k; P.dur = rnd(1.3, 2.2); P.n++;
      S.poseAt = S.t + pickR(MOODS[S.mood].pose);
    }
    sleepy(dt);
    const M = MOODS[S.mood];
    out.blinkK = M.blink; out.wob += (M.wob - out.wob) * (1 - Math.exp(-dt / 1.2));
    smileV = clamp(smileV + (S.t < S.smileEnd ? dt / 0.4 : -dt / 0.8), 0, 1); out.smile = smooth(smileV);
    return out;
  }
  return { out, state: S, step, setMood };
}
