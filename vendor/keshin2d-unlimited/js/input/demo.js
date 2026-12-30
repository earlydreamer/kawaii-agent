// 入力のうち、おまかせのデモ（ひとり芝居の台本）。js/input/index.js が呼ぶ（リファクタリング B4。js/input.js から分けた。式は前と同じ）。
// I: ほかの入力のファイルが返した物（まばたき・視線・ゆらぎ・口パク）
// 返す物: act・actStop・runDemo
export function setupDemo(env, I) {
  const { EXPR, ST, TAU, body, clamp, cur, lerp, model, sstep, status, target } = env;
  const { blink, saccade, autoGaze, wob, LS, oneHot, applyVowels, buildLine, P_OF, restMouth } = I;
  // ---- デモ（ひとり芝居）------------------------------------------------------
  // 人が話しているときの動きを、決まった台本（ACT）と、いつも掛かっている小さな動きの重ね合わせで作る。
  //   ・目が先、頭があと: 見る先（look）が変わると、まず視線が飛び、頭は 0.1 秒ほど遅れて、ゆっくり追いかける。
  //     頭が追いつくにつれて、目は顔の正面へ戻る（視線は、見る先に止まったまま）
  //   ・頭の動きは、動き出しが速く、止まりぎわがゆっくり（mj）。まっすぐでなく、少し沈む弧を通る。横を向くと、少しかしげる
  //   ・大きく視線を動かすときは、まばたきをはさむ
  //   ・話すときは、声の強さに合わせて頭が小さく動き、句の頭で小さくうなずく
  //   ・止まっているときも、ゆっくりした ゆらぎ が掛かっている（同じ周期のくり返しに見えないよう、周期の違う波を重ねる）
  // 台本の 1 行: d 前の行からの秒 / a 前のせりふが終わってからの秒
  //   look [x, y] 見る先（-1〜1。x 右が +、y 上が +）、follow 頭がどれだけそちらを向くか、head [x, y] 頭の向きを直接指定（上目づかい・横目）
  //   dur 頭の動きにかける秒、lag 目から頭までの遅れ、tilt かしげ(°)、lean 体の左右
  //   sink 頭と体を沈める(px。居眠り)
  //   expr 表情、smile 目を開けたままのほほえみ、eye 目の開き、eyeRate その速さ、wink 片目を閉じる、blink 1 まばたきを入れる / 0 入れない
  //   say せりふ（ひらがな。口が母音どおりに動く。画面の下にも出す）
  //   nod うなずき・shake 首を横に振る { n 回数, amp 大きさ(°), per 1 回の秒 }、hop 小さくはねる、laugh 笑って体がゆれる(秒)、spin 目が回る(秒)
  // ダイジェスト版デモ台本（約 14 秒で 1 周。振り向き・かしげの揺れ、口パク、主要表情をテンポよく見せる）
  const ACT_CUTE = [
    // 1. 気づく → あいさつ（にこ＋うなずき）
    { d: 0, look: [0.45, -0.1], follow: 0.5, dur: 0.01, lag: 0, expr: '通常', eye: 1, smile: 0, tilt: 3, wink: 0, lean: 0, sink: 0, blink: 0 },
    { d: 0.45, look: [0, 0], follow: 0.95, dur: 0.38, expr: 'にこ', say: 'こんにちはー！', nod: { n: 1, amp: 14, per: 0.45 }, tilt: 6 },
    // 2. 左右に振って髪・傘の揺れを見せる → キラキラ
    { a: 0.15, expr: '通常', smile: 0.4, look: [0.85, 0.08], follow: 0.95, dur: 0.42, tilt: -8 },
    { d: 0.95, look: [-0.85, 0.05], follow: 0.95, dur: 0.46, tilt: 9 },
    { d: 1.05, look: [0, 0.05], follow: 0.95, dur: 0.36, expr: 'キラキラ', eye: 1.08, hop: 0.85, tilt: -3, smile: 0.3, say: 'みてみて！' },
    // 3. 照れ → てへ（片目ウインク）
    { a: 0.2, expr: '照れ', eye: 1, look: [-0.45, -0.3], follow: 0.6, dur: 0.42, tilt: -9, smile: 0.2, say: 'えへへ…' },
    { a: 0.15, expr: 'てへ', wink: 1, look: [0, 0], head: [-0.1, -0.04], dur: 0.35, tilt: 10 },
    // 4. びっくり（青ざめ）→ すねる（怒り）
    { d: 1.25, expr: '青ざめ', wink: 0, look: [-0.85, 0.1], follow: 0.8, dur: 0.28, lag: 0.08, eye: 1.12, hop: 0.6, tilt: -4, say: 'わっ！', blink: 0 },
    { a: 0.25, expr: '怒り', eye: 1, look: [0.75, 0.12], follow: 0.85, dur: 0.38, tilt: 7, say: 'もー！' },
    // 5. 笑顔 → ハート → ω
    { a: 0.25, expr: '笑顔', look: [0, 0.04], head: [0.05, 0.06], dur: 0.36, tilt: -5, laugh: 1.1, say: 'あはは！' },
    { a: 0.2, expr: 'ハート', look: [0, 0], head: [0, -0.06], dur: 0.42, tilt: 8, smile: 0.3 },
    { d: 1.2, expr: 'ω', head: [0, 0.03], dur: 0.35, tilt: -6, nod: { n: 1, amp: 10, per: 0.38 } },
    // 6. ぐるぐる → 首振り → おわりのあいさつ（にこ）
    { d: 1.15, expr: 'ぐるぐる', tilt: 0, spin: 1.6 },
    { d: 1.65, expr: '閉じ目', shake: { n: 2, amp: 12, per: 0.24 } },
    { d: 0.6, expr: 'にこ', eye: 1, look: [0, 0], head: [0, 0], dur: 0.38, tilt: 6, say: 'またねー！', nod: { n: 1, amp: 13, per: 0.42 } },
    { a: 0.35, expr: '通常', smile: 0.3, tilt: 0 },
    { d: 0.65 },
  ];
  // クール系のキャラ（model.json の style が "cool"）の台本（約 15 秒で 1 周）。はねる（hop）・目が回る（spin）は使わず、
  // ゆっくりした視線・落ち着いた首振り・軽いうなずきで見せる。表情は、cool の初期値の 12 個（format2_style_cool.json）から
  const ACT_COOL = [
    // 1. 気づく → あいさつ（微笑＋軽いうなずき）
    { d: 0, look: [0.4, -0.1], follow: 0.5, dur: 0.01, lag: 0, expr: '通常', eye: 1, smile: 0, tilt: 2, wink: 0, lean: 0, sink: 0, blink: 0 },
    { d: 0.45, look: [0, 0], follow: 0.9, dur: 0.5, expr: '微笑', say: 'よっ、きてくれたのか。', nod: { n: 1, amp: 8, per: 0.5 }, tilt: 3 },
    // 2. 横目で見る（ジト目）→ 正面へ戻って、にやり
    { a: 0.25, expr: 'ジト目', look: [0.65, 0.05], follow: 0.75, dur: 0.6, tilt: -4, say: 'なんだよ、じろじろみて。' },
    { a: 0.2, expr: 'にやり', look: [0, 0], head: [-0.06, 0.03], dur: 0.55, tilt: 5, say: 'ふっ、わるくないだろ？' },
    // 3. 怒り → 笑い（体が小さくゆれる）
    { a: 0.2, expr: '怒り', look: [-0.55, 0.05], follow: 0.7, dur: 0.45, tilt: -3, say: 'おい、ちょうしのんなよ。' },
    { a: 0.25, expr: '笑い', look: [0, 0.04], head: [0.03, 0.05], dur: 0.5, tilt: 4, laugh: 0.8, say: 'ははっ、まあいいけどな。' },
    // 4. 目をそらして照れる → ウインク
    { a: 0.2, expr: '照れ', look: [-0.6, -0.25], follow: 0.6, dur: 0.6, tilt: -6, say: '……べつに、てれてないし。' },
    { a: 0.3, expr: 'ウインク', wink: 1, look: [0, 0], head: [0.05, 0], dur: 0.45, tilt: 5 },
    // 5. おわりのあいさつ（微笑＋うなずき）
    { d: 0.85, expr: '微笑', wink: 0, look: [0, 0], head: [0, 0], dur: 0.5, tilt: 2, say: 'じゃあな、またこんど。', nod: { n: 1, amp: 9, per: 0.5 } },
    { a: 0.3, expr: '通常', smile: 0.15, tilt: 0 },
    { d: 0.6 },
  ];
  // model.json の style が "cool" のときだけ、クール系の台本（書かない・"cute" なら、前と同じ ACT_CUTE）
  const ACT = model.style === 'cool' ? ACT_COOL : ACT_CUTE;
  { // 台本の各行の時刻を決める
    let t = 0, sayEnd = 0;
    for (const c of ACT) {
      t = 'a' in c ? Math.max(t, sayEnd) + c.a : t + (c.d || 0);
      c.t = t;
      if (c.say) { c.line = buildLine(c.say); sayEnd = t + c.line.end; }
    }
  }
  const ACT_LEN = ACT[ACT.length - 1].t;
  const act = { t0: null, i: 0, last: 0, L: [0, 0], hF: [0, 0], hT: [0, 0], hT0: 0, hDur: 0.5, amp: 0, follow: 0.6,
    tilt: 0, tiltNow: 0, lean: 0, leanNow: 0, smile: 0, smileNow: 0, eye: 1, eyeNow: 1, eyeRate: 9, wink: 0, winkNow: 0, sink: 0, sinkNow: 0,
    line: null, lineT0: 0, env: 0, g: {}, eyeR: 1, eyeL: 1, on: false };
  const mj = (x) => { x = Math.pow(clamp(x, 0, 1), 0.82); return x * x * x * (10 - 15 * x + 6 * x * x); };   // 動き出しが速く、止まりぎわがゆっくり
  const actHead = (t, o) => { const k = mj((t - act.hT0) / act.hDur); o[0] = lerp(act.hF[0], act.hT[0], k); o[1] = lerp(act.hF[1], act.hT[1], k); return o; };
  const hv = [0, 0];
  function actReset(ts) {
    Object.assign(act, { t0: ts, i: 0, last: 0, line: null, env: 0, g: {}, hT0: -9, hDur: 0.01 });
    act.hF = [0, 0]; act.hT = [0, 0]; act.L = [0, 0];
  }
  function actStop() {   // デモをやめたとき、デモが動かしていた値を元へ戻す
    act.on = false; act.t0 = null; act.eyeR = act.eyeL = 1; body.act = 0;
    for (const k of ['mouthForm', 'browY', 'browAngle']) target[k] = P_OF[k].def;
    if (!ST.micOn) restMouth();
  }
  function actFire(c) {
    const tc = c.t;
    if (c.look || c.head || 'follow' in c) {
      actHead(tc, hv); act.hF = [hv[0], hv[1]];
      const oL = act.L;
      if (c.look) act.L = c.look;
      if ('follow' in c) act.follow = c.follow;
      act.hT = c.head ? c.head : [act.L[0] * act.follow, act.L[1] * act.follow];
      act.amp = Math.hypot(act.hT[0] - act.hF[0], act.hT[1] - act.hF[1]);
      act.hT0 = tc + (c.lag ?? 0.1);
      act.hDur = c.dur ?? clamp(0.42 + 0.5 * act.amp, 0.42, 1.0);
      // 大きく視線を動かすときは、まばたきをはさむ
      if (c.blink !== 0 && Math.hypot(act.L[0] - oL[0], act.L[1] - oL[1]) > 0.45 && !blink.steps) blink.next = ST.nowT + 20;
    }
    if (c.blink === 1 && !blink.steps) blink.next = ST.nowT;
    // キャラで外した表情（exprHide）は、model.exprAlt（{"外した表情": "代わりの表情"}。書かなければ無し）の代わりの表情、無ければ、ふだんの顔で代える
    if (c.expr) env.setExpr(EXPR[c.expr] ? c.expr : (model.exprAlt && EXPR[model.exprAlt[c.expr]] ? model.exprAlt[c.expr] : '通常'));
    for (const k of ['tilt', 'lean', 'smile', 'eye', 'wink', 'sink']) if (k in c) act[k] = c[k];
    act.eyeRate = c.eyeRate || 9;
    if (c.line) { act.line = c.line; act.lineT0 = tc; status(c.say); }
    for (const k of ['nod', 'shake', 'hop', 'laugh', 'spin']) if (c[k]) act.g[k] = { t0: tc, v: c[k] };
  }
  function runDemo(time) {
    const ts = time / 1000;
    if (act.t0 === null) actReset(ts);
    let t = ts - act.t0;
    if (t >= ACT_LEN) { actReset(ts); t = 0; }
    act.on = true;
    while (act.i < ACT.length && ACT[act.i].t <= t) actFire(ACT[act.i++]);
    const dt = clamp(t - act.last, 0, 0.1); act.last = t;
    const ease = (k, r) => { act[k + 'Now'] += (act[k] - act[k + 'Now']) * (1 - Math.exp(-dt * r)); };
    ease('tilt', 5); ease('lean', 3); ease('smile', 6); ease('eye', act.eyeRate); ease('wink', 16); ease('sink', 2.5);
    // --- 頭: 見る先へ、遅れて、弧を通って向く
    actHead(t, hv);
    const pr = clamp((t - act.hT0) / act.hDur, 0, 1);
    let yaw = 28 * hv[0], pitch = 25 * hv[1] - 4 * Math.sin(Math.PI * pr) * Math.min(1, act.amp * 1.6);   // 上下は、値いっぱいでも上限の角度が小さいので、大きめに取る
    let roll = act.tiltNow - 0.22 * yaw, by = -act.sinkNow, gx = 0, gy = 0;
    // --- いつも掛かっている、ゆっくりした ゆらぎ
    yaw += 1.5 * wob(t, 1) + 1.2 * wob(t * 0.23, 5); pitch += 2.4 * wob(t, 2.7) + 1.6 * wob(t * 0.2, 9); roll += 1.3 * wob(t * 0.8, 4.1) + 0.8 * wob(t * 0.17, 7);
    // --- せりふ: 口と、声に合わせた頭の動き
    let envT = 0, brow = 0;
    if (!ST.micOn && !ST.shapeEdit) {   // 母音の形を調整中（母音を選んでいる間）は、せりふの口で上書きしない（前は、選んだ母音がすぐ消え、スライダーが効かなかった）
      const L = act.line, lt = t - act.lineT0, m = L && L.T.find((x) => lt >= x.t0 && lt < x.t1);
      if (m) {
        for (const v of LS.VOWELS) oneHot[v] = v === m.v ? 1 : 0;
        const x = (lt - m.t0) / (m.t1 - m.t0);
        let e = m.long ? 1 : 0.55 + 0.45 * Math.sin(Math.PI * x);
        if (m.close) e *= sstep(0.15, 0.5, x);
        applyVowels(oneHot, m.vol * e, 1); envT = m.vol * e;
      } else { applyVowels(oneHot, 0, 1); if (L && lt > L.end + 0.5) { act.line = null; status(''); } }
      if (L) for (const a0 of L.acc) { const x = (lt - a0) / 0.34; if (x > 0 && x < 1) { const k = Math.sin(Math.PI * x) ** 2; pitch -= 6 * k; by -= 1.5 * k; brow += 0.35 * k; } }
    }
    act.env += (envT - act.env) * (1 - Math.exp(-dt * 12));
    pitch -= 4 * act.env; yaw += 0.7 * act.env * Math.sin(t * 5.1);
    // --- しぐさ
    const G = act.g;
    if (G.nod) { const g = G.nod.v, x = (t - G.nod.t0) / g.per; if (x < g.n) { const k = (0.5 - 0.5 * Math.cos(TAU * x)) * Math.pow(0.7, Math.floor(x)); pitch -= g.amp * k; by -= 0.3 * g.amp * k; } }
    if (G.shake) { const g = G.shake.v, x = (t - G.shake.t0) / g.per; if (x < g.n) yaw += g.amp * Math.sin(TAU * x) * (1 - x / g.n); }
    if (G.hop) { const x = (t - G.hop.t0) / 0.3, a = G.hop.v; if (x < 1) { by += 16 * a * Math.sin(Math.PI * x); pitch += 8 * a * Math.sin(Math.PI * x); } else if (x < 1.7) by += 5 * a * Math.sin(Math.PI * (x - 1) / 0.7); }
    if (G.laugh) { const d = G.laugh.v, x = (t - G.laugh.t0) / d; if (x < 1) { const e = sstep(0, 0.12, x) * (1 - sstep(0.6, 1, x)), w = Math.sin(TAU * 4.4 * (t - G.laugh.t0)); by += 6 * e * Math.abs(w); pitch += e * (10 + 4 * w); roll += 1.5 * e * Math.sin(TAU * 1.1 * (t - G.laugh.t0)); } }
    if (G.spin) { const d = G.spin.v, u = t - G.spin.t0; if (u < d) { const e = sstep(0, 0.4, u) * (1 - sstep(d - 0.5, d, u)), ph = TAU * 0.85 * u; yaw += 11 * e * Math.sin(ph); pitch += 12 * e * Math.cos(ph); roll += 8 * e * Math.sin(ph + 1.1); gx = -0.35 * e * Math.sin(ph * 1.7); gy = 0.3 * e * Math.cos(ph * 1.7); } }
    for (const k of ['yaw', 'pitch', 'roll']) { const v = k === 'yaw' ? yaw : k === 'pitch' ? pitch : roll, P = P_OF[k]; target[k] = cur[k] = clamp(v, P.min, P.max); }
    target.bodyX = clamp(hv[0] * 0.45 + act.leanNow, -1, 1);
    body.act = by;
    // --- 目: 見る先から、頭が向いたぶんを引く（頭が追いつくと、目は正面へ戻る）
    autoGaze(time);
    target.gazeX = clamp((act.L[0] - hv[0]) * 1.5 + saccade.x * 0.5 + gx, -1, 1);
    target.gazeY = clamp(-(act.L[1] - hv[1]) * 1.5 + saccade.y * 0.5 + gy, -1, 1);
    act.eyeR = act.eyeNow; act.eyeL = act.eyeNow * (1 - act.winkNow);
    target.mouthForm = clamp(P_OF.mouthForm.def + act.smileNow * 0.42, -1, 1);
    target.browY = brow;
  }
  return { act, actStop, runDemo };
}
