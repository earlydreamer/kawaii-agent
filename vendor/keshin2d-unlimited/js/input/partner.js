// 入力のうち、ペア配信のサブ（自動で動くキャラ）。js/input/index.js が、サブの窓（URL の role=sub）のときだけ読み込む。
// 離れた相方がつながっている間（ベータ）は、届いた動き（js/pair/remote.js）を、自動の動きと入れ替える。
// 何をするか（気分・見る先・頷き）は js/pair/brain.js が決める。ここでは、それを、顔の向き・視線・まぶた・口角の値に直す。
// 設計は docs/PAIR_DESIGN.md の 4 章。
// 返す物: runPartner（毎コマ）・partner { eyeR・eyeL（まばたきに掛けるまぶたの開き）, setCue・setGeo・setOpts・setRemote・remoteState（メインの窓が呼ぶ）, mixEyes（まばたきを掛けたあとに呼ぶ）, brain }

// なめらかに、決めた秒数で目標へ着く動き。途中で目標が変わっても、そのときの速さと加速から続ける（5 次式。位置・速さ・加速が、とぎれない）
export function glide() {
  const G = { v: 0, d: 0, a: 0, c: null, t: 0, T: 1, end: 0 };   // v 値・d 速さ・a 加速
  G.to = (x, T) => {
    const h = x - G.v, v = G.d * T, a = G.a * T * T;   // 時間を 0〜1 にそろえた、速さと加速
    G.c = [G.v, v, a / 2, 10 * h - 6 * v - 1.5 * a, -15 * h + 8 * v + 1.5 * a, 6 * h - 3 * v - 0.5 * a];
    G.t = 0; G.T = T; G.end = x;
  };
  G.step = (dt) => {
    if (!G.c) return G.v;
    G.t += dt;
    const u = G.t / G.T, c = G.c;
    if (u >= 1) { G.v = G.end; G.d = G.a = 0; G.c = null; return G.v; }
    G.v = c[0] + u * (c[1] + u * (c[2] + u * (c[3] + u * (c[4] + u * c[5]))));
    G.d = (c[1] + u * (2 * c[2] + u * (3 * c[3] + u * (4 * c[4] + u * 5 * c[5])))) / G.T;
    G.a = (2 * c[2] + u * (6 * c[3] + u * (12 * c[4] + u * 20 * c[5]))) / (G.T * G.T);
    return G.v;
  };
  return G;
}

export async function setupPartner(env, I) {
  const { EXPR, JS_V, ST, TAU, body, clamp, cur, lerp, model, random, target } = env, { P_OF, autoGaze, blink, saccade, wob } = I;
  const { createBrain } = await import('../pair/brain.js?v=' + JS_V);
  const { createRemote, KEYS } = await import('../pair/remote.js?v=' + JS_V);
  const brain = createBrain({ random, cool: model.style === 'cool' });
  const cue = { mouth: 0, vol: 0, mic: false, yaw: 0, smile: 0 }, geo = { side: 1, dy: 0 }, opt = { react: 1, gaze: 1 };
  const X = glide(), Y = glide(), TILT = glide(), LEAN = glide();   // 頭の左右・上下（−1〜1）・かしげ（度）・体の左右
  const partner = {
    eyeR: 1, eyeL: 1, brain,
    setCue: (c) => { Object.assign(cue, c); },
    setGeo: (g) => { if (g.side !== geo.side && brain.out.look.kind === 'main') brain.state.lookEnd = 0; Object.assign(geo, g); },   // 左右が入れ替わったら、見直す
    setOpts: (o) => { opt.react = o.react; opt.gaze = o.gaze; },
    // 離れた相方から届いた物（js/pair/room.js）: { t: 'gf', v, n } 動き・{ t: 'ge', x } 表情・{ t: 'delay', ms } さらに遅らせる長さ
    setRemote: (m) => {
      if (m.t === 'gf') remote.push(m.v, m.n, performance.now());
      else if (m.t === 'ge') { if (Object.hasOwn(EXPR, m.x)) face = m.x; } else if (m.t === 'delay') remote.delay = clamp(+m.ms || 0, 0, 1000);
    },
    remoteState: () => ({ live: remote.live(performance.now()), wait: remote.wait }),
    mixEyes: () => { if (mixW > 0) for (const k of ['eyeR', 'eyeL']) target[k] = lerp(target[k], remote.now[k], mixW); },
  };
  // ---- 離れた相方の動きを混ぜる。mixW: 混ぜる割合（0 = 自動だけ）、head: 相方の頭（ふつうのカメラと同じ速さで追わせた値）、face: 相方の表情、own: つながる前の表情
  const remote = createRemote(P_OF), HEAD = ['yaw', 'pitch', 'roll'], REST = KEYS.filter((k) => !HEAD.includes(k) && k !== 'eyeR' && k !== 'eyeL');
  const head = { yaw: 0, pitch: 0, roll: 0 }; let mixW = 0, face = '', own = null;
  function mixRemote(dt) {
    mixW = remote.step(dt, performance.now());
    const live = remote.live(performance.now());
    if (live && face) { if (own === null) own = ST.exprName; if (ST.exprName !== face) env.setExpr(face); } else if (!live && own !== null) { env.setExpr(own); own = null; }
    if (mixW <= 0) { for (const k of HEAD) head[k] = remote.now[k]; return; }
    const f = 1 - Math.exp(-dt * P_OF.yaw.k);
    for (const k of HEAD) { head[k] += (remote.now[k] - head[k]) * f; target[k] = cur[k] = lerp(cur[k], head[k], mixW); }
    for (const k of REST) target[k] = lerp(target[k], remote.now[k], mixW);   // ほかの値は、エンジンが、カメラのときと同じ速さで追う
    body.act *= 1 - mixW;
  }
  let last = null, t = 0, lookN = 0, poseN = 0, nodN = 0, move = null, nodT = 0, nod = null;

  function runPartner(time) {
    const dt = last === null ? 0 : clamp((time - last) / 1000, 0, 0.1); last = time; t += dt;
    const o = brain.step(dt, cue, geo, opt), L = o.look;
    // 目が先、頭があと: 見る先が変わると、瞳がすぐ飛び、頭は lag だけ遅れて動き出す
    if (L.n !== lookN) {
      lookN = L.n; move = { at: t + L.lag, x: L.hx, y: L.hy, dur: L.dur };
      if (L.blink && !blink.steps) blink.next = Math.min(blink.next, time + 20);
    }
    if (move && t >= move.at) { X.to(move.x, move.dur); Y.to(move.y, move.dur); move = null; }
    if (o.pose.n !== poseN) { poseN = o.pose.n; TILT.to(o.pose.tilt, o.pose.dur); LEAN.to(o.pose.lean, o.pose.dur); }
    if (o.nod.n !== nodN) { nodN = o.nod.n; nodT = 0; nod = Object.assign({}, o.nod); }
    const x = X.step(dt), y = Y.step(dt), tilt = TILT.step(dt), lean = LEAN.step(dt);

    let yaw = 28 * x, pitch = 25 * y - o.sink, by = 0;
    const vy = 28 * X.d; pitch -= 3 * vy * vy / (vy * vy + 1600);   // 左右へ振る途中で、少し沈む弧を通る
    if (nod) {
      nodT += dt; const u = nodT / nod.per;
      if (u >= nod.times) nod = null;
      else { const k = (0.5 - 0.5 * Math.cos(TAU * u)) * Math.pow(0.7, Math.floor(u)); pitch -= nod.amp * k; by = -0.3 * nod.amp * k; }
    }
    let roll = tilt - 0.2 * yaw;   // 横を向くと、少しかしげる
    const w = o.wob;
    yaw += w * (1.5 * wob(t, 1) + 1.0 * wob(t * 0.23, 5)); pitch += w * (1.1 * wob(t, 2.7) + 0.7 * wob(t * 0.2, 9)); roll += w * (1.3 * wob(t * 0.8, 4.1) + 0.8 * wob(t * 0.17, 7));
    // 頭の動きは、上の式がもう遅れとなめらかさを持っているので、target と cur の両方へ入れる（モデルの headSpring を重ねると、二重に遅れる）
    const put = (k, v) => { target[k] = cur[k] = clamp(v, P_OF[k].min, P_OF[k].max); };
    put('yaw', yaw); put('pitch', pitch); put('roll', roll);
    target.bodyX = clamp(x * 0.4 + lean, -1, 1); body.act = by;

    // 瞳: 見る先から、頭が向いたぶんを引く（頭が着くと、正面を見る瞳へ戻る。メインを見るときは、寄せたまま）
    autoGaze(time);
    target.gazeX = clamp(L.gx + (L.hx - x) * 1.4 + saccade.x * 0.5 * w, -1, 1);
    target.gazeY = clamp(-(L.gy + (L.hy - y) * 1.4) + saccade.y * 0.5 * w, -1, 1);   // gazeY は、下が +
    blink.k = o.blinkK;
    partner.eyeR = partner.eyeL = o.lid;
    target.eyeSmile = 0.35 * o.smile; target.cheek = 0.2 * o.smile;
    target.mouthForm = clamp(P_OF.mouthForm.def + 0.3 * o.smile, -1, 1);
    // 自動では決めない値は、初期値へ戻しておく（相方が動かしたあと、眉や口が残らないように）
    for (const k of ['browY', 'browAngle', 'mouthOpen', 'mouthWidth']) target[k] = P_OF[k].def;
    mixRemote(dt);
  }
  return { runPartner, partner };
}
