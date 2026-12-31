// 見え方の口パク（実験 33）: マイクの声から「1 拍に 1 つの形」を選ぶ。
//   ねらい（作者）: 母音を正確に当てるより、見ている人が自然に見えること。声を覚えさせる手間をかけさせない。同じ形が続きすぎない。
//   ・話す人の声に、自動で慣れる（響き F1・F2 を、その人の声の平均とばらつきで ならしてから読む = 話者の正規化）
//   ・拍の合図 = 10 ミリ秒ごとの声の大きさ（300〜3000 Hz）が、いったん下がってから 2.5 dB 上がった所（その場で分かる事だけで決める）
//   ・形は、拍の 0.05 秒あと（母音の響きが出そろう頃）に決めて、次の拍まで保つ（混ぜない）
//   ・同じ形が続くほど、その形を選びにくくする。揺らぎは、拍の通し番号から決まる式（乱数を使わない = 前／今の seed をずらさない）
// ブラウザに頼らない計算だけ。js/avatar.js の trackMic と、確かめの道具 partsgen/tools/ref/lipwav.mjs が、同じ物を呼ぶ。
// 段 1（今）は形だけ。開き（どれだけ開くか）は、今までの声の大きさのまま（呼ぶ側が決める）
export const LL_VOWELS = ['a', 'i', 'u', 'e', 'o'];
// 正規化した響きの位置（z = (log F − 話す人の平均) ÷ ばらつき）。一般的な日本語の母音の F1・F2 と、ふだんの割合から出した物
const ZC = { a: [1.32, -0.53], i: [-1.15, 1.47], u: [-0.88, -0.13], e: [-0.05, 0.87], o: [-0.05, -1.13] };
// ふだんの日本語の形の割合（仮。実験 32 の文で数えた値を、少しならした物。一般的な割合は未確認）
const PRIOR = { a: 0.28, i: 0.24, u: 0.16, e: 0.1, o: 0.22 };
// 大きく開く形ほど +（強い拍で出やすく、弱い拍で出にくく）
const BIG = { a: 1, o: 0.5, e: 0, i: -0.5, u: -0.7 };
// 見えない値（URL の ll_<名前>= で試せる。js/avatar.js が渡す）
//   adapt 慣れる速さ（秒）・lag 拍から形を決めるまで（秒）・depth 拍の山の深さ（dB）・gap 拍の間の最小（秒）・fillGap 補うまでの長さ（秒）
//   seed 揺らぎの種・sMin ばらつきの下限（log）・sigma 形の確からしさの広がり（z）・still のばす音とみなす 響きの動き（z/秒）
//   f2max F2 を探す上限（Hz。今の作りは 3000。声の高い人の「い」は、それより上に出る）
//   atkFast・relFast・voFast 口の反応を 速くする（k.fast > 0）ときの、声の大きさの 上がり・下がり・声らしさの 速さ（秒。前の作りは 0.03・0.075・0.05）
export const LL_DEF = { adapt: 3, lag: 0.05, depth: 2.5, gap: 0.085, fillGap: 0.17, seed: 1, sMin: 0.12, sigma: 0.8, still: 2.5, f2max: 3000, atkFast: 0.01, relFast: 0.075, voFast: 0.02 };
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
// 決まった揺らぎ（0〜1）。同じ (種, 拍の番号, 形) なら、いつも同じ値
const hash = (a, b, c) => {
  let h = (Math.imul(a | 0, 0x27d4eb2d) ^ Math.imul(b | 0, 0x165667b1) ^ Math.imul(c | 0, 0x9e3779b1)) | 0;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b); h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35); h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
};

// opt: LL_DEF の値の上書きと scale（「声の高さ」。慣れる前の出だしにだけ効く）
export function createLipLook(opt = {}) {
  const P = Object.assign({}, LL_DEF, opt);
  const sc = (P.scale || 1.15) / 1.15;
  const s = {
    m1: Math.log(500 * sc), m2: Math.log(1500 * sc), s1: 0.35, s2: 0.3,   // 話す人の 響きの平均と ばらつき（log）。出だしは 一般的な値
    x1: 0, x2: 0, has: false, motion: 0,                                   // なめらかにした響き・響きの動き（z/秒）
    t: 0, lastBeat: -9, minDb: 0, pkSince: -200, armed: true, peakDb: -80, // 拍の合図
    pend: -1, pendStr: 0, okSince: false, quiet: 9, fv: 0, fvz: 0,          // fv・fvz: 速い 声の大きさ・声らしさ（k.fast）
    shape: 'a', run: 0, nDec: 0, beats: 0, fills: 0, decided: false, beat: false,
    cnt: Object.assign({}, PRIOR),                                         // 選んだ形の数（古い物ほど軽く。割合を寄せるのに使う）
  };
  const W = { a: 1, i: 0, u: 0, e: 0, o: 0 }, Wo = { a: 1, i: 0, u: 0, e: 0, o: 0 };   // W = 選んだ形・Wo = 口に渡す形（移り変わりを なめらかに した物）
  function beat(t, str, fill) {
    s.lastBeat = t; s.beats++; if (fill) s.fills++;
    s.pend = t + P.lag; s.pendStr = str; s.okSince = false; s.beat = true; s.fill = !!fill;
    s.pkSince = -200; s.armed = false;
  }
  function decide(k, str) {
    const z1 = (s.x1 - s.m1) / s.s1, z2 = (s.x2 - s.m2) / s.s2;
    const vary = clamp(k.vary ?? 0.5, 0, 1), prior = clamp(k.prior ?? 0.5, 0, 1), strong = clamp(k.strong ?? 0.3, 0, 1);
    const p = {}; let ps = 0;
    for (const v of LL_VOWELS) { const d1 = z1 - ZC[v][0], d2 = z2 - ZC[v][1]; p[v] = Math.exp(-(d1 * d1 + d2 * d2) / (2 * P.sigma * P.sigma)) + 1e-9; ps += p[v]; }
    let best = s.shape, bs = -Infinity, cs = 0;
    for (const v of LL_VOWELS) cs += s.cnt[v];
    LL_VOWELS.forEach((v, i) => {
      // 割合を寄せる: 最近 選んだ割合が、ふだんの割合より 多い形ほど 控える（声によって 偏っても、どの形も ほどよく出る）
      let sc2 = Math.log(p[v] / ps) - prior * 1.5 * Math.log(Math.max(s.cnt[v] / cs, 0.01) / PRIOR[v]);
      sc2 += strong * (str - 0.5) * 1.6 * BIG[v];
      if (v === s.shape) sc2 -= vary * (0.3 + 0.45 * s.run);           // 同じ形が続くほど、選びにくく
      sc2 += vary * 0.8 * (hash(P.seed, s.nDec, i) - 0.5);              // 決まった揺らぎ
      if (sc2 > bs) { bs = sc2; best = v; }
    });
    if (best === s.shape) s.run++; else { s.shape = best; s.run = 1; }
    for (const v of LL_VOWELS) s.cnt[v] *= 0.96;                       // 約 25 拍で 半分の重さ
    s.cnt[best] += 0.04;                                              // 合計は 1 のまま
    s.nDec++; s.decided = true;
    for (const v of LL_VOWELS) W[v] = v === s.shape ? 1 : 0;
  }
  // r: js/lipsync.js の read() の戻り値（vol・dt・rf1・rf2・ok・band）。k: つまみ { vary, prior, strong, smooth }
  //   smooth: 形の移り変わりに かける 秒（0 = すぐ替わる。人の口は 前後の音に 引っぱられて、なめらかに 移る。短い拍では 形が 行ききらず、控えめになる）
  //   fast: 口の反応を 速くする（0〜1。0 = 前と同じ速さ）。10 ミリ秒ごとの 声の大きさ（r.lev）を、速い 上がりで 追う。戻り値の vol・voiced（口の開きに だけ 使う）
  //   delay: 口を 遅らせる 秒（0〜0.1。実験 33e。形と 開きの 両方。作者: 「口を開くタイミングが前のめり」）
  function step(r, k = {}) {
    const dt = r.dt || 0;
    s.t += dt; s.decided = false; s.beat = false; s.fill = false;
    const talking = r.vol > 0.03;
    if (talking) s.quiet = 0; else { s.quiet += dt; if (s.quiet > 0.35) s.run = 0; }   // 黙ったら、続いた数を数え直す
    // 1) 声の響き: 取れたコマだけ。なめらかにして（25 ミリ秒）、動きを測り、話す人に慣れる
    let f2 = r.rf2;
    if (r.ok && P.f2max > 3000 && r.pk && r.pk.length) {   // F2 を 広い範囲で 探し直す（いちばん強い山。今の作りの pickF2 と同じ決め方で、上限だけ 広げる）
      let best = null; for (const q of r.pk) if (q[0] >= Math.max(r.rf1 + 250, 650) && q[0] <= P.f2max && (!best || q[1] > best[1])) best = q;
      if (best) f2 = best[0];
    }
    if (r.ok && r.rf1 > 0 && f2 > 0) {
      const y1 = Math.log(r.rf1), y2 = Math.log(f2);
      if (!s.has) { s.x1 = y1; s.x2 = y2; s.has = true; }
      const a = 1 - Math.exp(-dt / 0.025), p1 = s.x1, p2 = s.x2;
      s.x1 += (y1 - s.x1) * a; s.x2 += (y2 - s.x2) * a;
      const mv = Math.hypot((s.x1 - p1) / s.s1, (s.x2 - p2) / s.s2) / Math.max(dt, 1e-3);
      s.motion += (mv - s.motion) * (1 - Math.exp(-dt / 0.15));
      // 慣れ: 響きが動いている間ほど速く。のばす音（動かない）では弱める。ばらつきには下限
      const ka = (dt / P.adapt) * clamp(s.motion / P.still, 0.15, 1);
      s.m1 += (y1 - s.m1) * ka; s.m2 += (y2 - s.m2) * ka;
      s.s1 = Math.max(P.sMin, Math.sqrt(Math.max(0, s.s1 * s.s1 + ((y1 - s.m1) ** 2 - s.s1 * s.s1) * ka)));
      s.s2 = Math.max(P.sMin, Math.sqrt(Math.max(0, s.s2 * s.s2 + ((y2 - s.m2) ** 2 - s.s2 * s.s2) * ka)));
      s.okSince = true;
    }
    // 2) 拍の合図（10 ミリ秒ごと。古い順）: いったん下がってから、いちばん低い所より depth dB 上がった所
    const B = r.band || [], nb = B.length;
    for (let j = 0; j < nb; j++) {
      const b = B[j], tb = s.t - (nb - 1 - j) * 0.01;
      s.peakDb = Math.max(b, s.peakDb - 0.06);                      // いちばん大きい所（1 秒に 6 dB ずつ下げる）
      const floor = s.peakDb - 30;
      s.pkSince = Math.max(s.pkSince, b);
      if (!s.armed && b < s.pkSince - 1) { s.armed = true; s.minDb = b; }   // 拍のあと、山から 1 dB 下がったら、次の拍を待つ
      if (s.armed) s.minDb = Math.min(s.minDb, b);
      if (!talking || b < floor) continue;
      if (s.armed && b - s.minDb >= P.depth && tb - s.lastBeat >= P.gap) beat(tb, clamp((b - (s.peakDb - 24)) / 24, 0, 1), false);
    }
    // 3) 拍を補う: 声が続いているのに拍が来ない間（響きが動いているときだけ。のばす音では補わない）
    if (talking && s.t - s.lastBeat > P.fillGap && s.motion > P.still) beat(s.t, 0.5, true);
    // 4) 形を決める（拍の lag 秒あと）。響きが取れていなければ、前の形のまま
    if (s.pend >= 0 && s.t >= s.pend) { s.pend = -1; if (s.has && s.okSince) decide(k, s.pendStr); }
    // 速い 声の大きさ（口の開き用）: 上がりは 前の作り 0.03 秒 → fast で 0.01 秒へ。下がりは そのまま
    const fk = clamp(k.fast || 0, 0, 1), atk = 0.03 + (P.atkFast - 0.03) * fk, vo = 0.05 + (P.voFast - 0.05) * fk;
    for (const lv of r.lev || []) s.fv += (lv - s.fv) * (1 - Math.exp(-0.01 / (lv > s.fv ? atk : P.relFast)));
    s.fvz += ((r.ok ? 1 : 0) - s.fvz) * (1 - Math.exp(-dt / vo));
    let out = W;
    const sm = clamp(k.smooth || 0, 0, 0.3);
    if (sm > 0.001) { const kk = 1 - Math.exp(-dt / sm); for (const v of LL_VOWELS) Wo[v] += (W[v] - Wo[v]) * kk; out = Wo; }
    else for (const v of LL_VOWELS) Wo[v] = W[v];
    // 口を 遅らせる（形と 開き）: 少し前の 値を 返す
    const dl = clamp(k.delay || 0, 0, 0.1);
    if (dl > 0.001) {
      s.hist = s.hist || []; s.hist.push({ t: s.t, w: Object.assign({}, out), vol: s.fv, voiced: s.fvz });
      while (s.hist.length > 2 && s.hist[1].t <= s.t - dl) s.hist.shift();
      const h = s.hist[0];
      return { w: h.w, top: s.shape, beat: s.beat, fill: s.fill, decided: s.decided, vol: h.vol, voiced: h.voiced, state: s };
    }
    return { w: out, top: s.shape, beat: s.beat, fill: s.fill, decided: s.decided, vol: s.fv, voiced: s.fvz, state: s };
  }
  return { step, state: s, params: P };
}
