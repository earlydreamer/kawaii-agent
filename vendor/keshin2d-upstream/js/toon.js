// 漫符（まんぷ）: 汗・怒りマーク・「！」「？」・きらきら・ハート・湯気・驚きの線・星・「…」。
// 絵は、起動してから、線と塗りで描く（画像ファイルは要らない。どの大きさでも にじまない）。線の色は、キャラの絵の輪郭の色に合わせる。
// 1 つ 1 つは、モデルの座標に置いた四角い板。頭の動き（向き・かしげ・伸び縮み）についていく。出るときは、ぽんっと大きくなってから落ち着き、消えるときは薄れる。
//
//   const fx = setupToonFx({ gl, makeTexture, makeMesh, uploadPos, drawRaw, place, line });
//   fx.spawn('anger', { x, y, size, t0, dur, … });   // 1 つ出す（下の spawn の説明）
//   fx.clear(tag);                                   // その札（tag）の付いた物を、消しはじめる
//   fx.draw(t, alpha);                               // 毎フレーム。t は秒
export function setupToonFx(env) {
  const { makeTexture, makeMesh, uploadPos, drawRaw, place } = env;
  const LINE = env.line || '#1e0f0b';
  const S = 256, C = S / 2;

  // ---- 絵 --------------------------------------------------------------------
  const lin = (g, x0, y0, x1, y1, stops) => { const gr = g.createLinearGradient(x0, y0, x1, y1); stops.forEach(([p, c]) => gr.addColorStop(p, c)); return gr; };
  const rad = (g, x, y, r0, r1, stops) => { const gr = g.createRadialGradient(x, y, r0, x, y, r1); stops.forEach(([p, c]) => gr.addColorStop(p, c)); return gr; };
  const outline = (g, w, fill) => { g.lineWidth = w; g.strokeStyle = LINE; g.stroke(); g.fillStyle = fill; g.fill(); };
  // しずく 1 つ（先が (x, y − r·k) にある。ang でかたむける）
  function dropPath(g, x, y, r, k = 2.1) {
    g.beginPath();
    g.moveTo(x, y - r * k);
    g.bezierCurveTo(x + r * 0.3, y - r * 1.25, x + r, y - r * 0.55, x + r, y);
    g.arc(x, y, r, 0, Math.PI, false);
    g.bezierCurveTo(x - r, y - r * 0.55, x - r * 0.3, y - r * 1.25, x, y - r * k);
    g.closePath();
  }
  function drop(g, x, y, r, ang, lw) {
    g.save(); g.translate(x, y); g.rotate(ang);
    dropPath(g, 0, 0, r);
    outline(g, lw, lin(g, 0, -r * 2, 0, r, [[0, '#ffffff'], [0.55, '#e3f4ff'], [1, '#9fd4f5']]));
    g.beginPath(); g.ellipse(-r * 0.36, -r * 0.05, r * 0.2, r * 0.36, 0.35, 0, Math.PI * 2); g.fillStyle = 'rgba(255,255,255,0.95)'; g.fill();
    g.restore();
  }
  function starPath(g, x, y, R, r, n, rot = -Math.PI / 2) {
    g.beginPath();
    for (let i = 0; i < n * 2; i++) { const a = rot + (i * Math.PI) / n, q = i % 2 ? r : R; g[i ? 'lineTo' : 'moveTo'](x + q * Math.cos(a), y + q * Math.sin(a)); }
    g.closePath();
  }
  // きらきら（とがった 4 つの先。先と先の間は、内側へ そる）
  function sparkPath(g, x, y, R, w) {
    g.beginPath();
    const P = [[0, -R], [R * 0.82, 0], [0, R], [-R * 0.82, 0]];
    g.moveTo(x + P[0][0], y + P[0][1]);
    for (let i = 1; i <= 4; i++) { const p = P[i % 4]; g.quadraticCurveTo(x + Math.sign(P[i - 1][0] + p[0]) * w, y + Math.sign(P[i - 1][1] + p[1]) * w, x + p[0], y + p[1]); }
    g.closePath();
  }
  const DRAW = {
    // 怒りマーク: 角を まん中へ向けた、丸い「く」の字が 4 つ
    anger(g) {
      const arm = () => { g.beginPath(); for (let i = 0; i < 4; i++) { const a = (i * Math.PI) / 2, c = Math.cos(a), s = Math.sin(a), R = (x, y) => [C + x * c - y * s, C + x * s + y * c]; const p0 = R(30, -98), p1 = R(30, -30), p2 = R(98, -30); g.moveTo(p0[0], p0[1]); g.quadraticCurveTo(p1[0], p1[1], p2[0], p2[1]); } };
      arm(); g.lineWidth = 50; g.strokeStyle = LINE; g.stroke();
      arm(); g.lineWidth = 29; g.strokeStyle = '#ff2f4a'; g.stroke();
      g.save(); g.translate(-5, -5); arm(); g.lineWidth = 8; g.strokeStyle = 'rgba(255,170,180,0.9)'; g.stroke(); g.restore();
    },
    // 汗（大きな 1 しずく）
    sweat(g) { drop(g, C, 158, 68, 0, 13); },
    // 飛ぶ汗（小さな 3 しずく。外へ向かって飛ぶ）
    drops(g) { drop(g, 70, 168, 30, -0.95, 10); drop(g, 132, 96, 36, -0.35, 10); drop(g, 206, 150, 27, 0.5, 10); },
    // 「！」
    excl(g) {
      g.save(); g.translate(C, C); g.rotate(0.16); g.translate(-C, -C);
      const fill = lin(g, 0, 20, 0, 236, [[0, '#fff27a'], [0.55, '#ffc92e'], [1, '#ff8f1a']]);
      g.beginPath(); g.moveTo(92, 34); g.quadraticCurveTo(128, 8, 164, 34); g.lineTo(146, 152); g.quadraticCurveTo(128, 168, 110, 152); g.closePath(); outline(g, 15, fill);
      g.beginPath(); g.arc(C, 208, 25, 0, Math.PI * 2); outline(g, 15, fill);
      g.beginPath(); g.moveTo(108, 44); g.lineTo(118, 132); g.lineWidth = 9; g.strokeStyle = 'rgba(255,255,255,0.85)'; g.stroke();
      g.restore();
    },
    // 「？」
    ques(g) {
      g.save(); g.translate(C, C); g.rotate(0.14); g.translate(-C, -C);
      const hook = () => { g.beginPath(); g.moveTo(78, 88); g.bezierCurveTo(74, 22, 186, 18, 184, 86); g.bezierCurveTo(182, 132, 128, 124, 128, 166); };
      hook(); g.lineWidth = 46; g.strokeStyle = LINE; g.stroke();
      hook(); g.lineWidth = 24; g.strokeStyle = lin(g, 0, 20, 0, 180, [[0, '#dff3ff'], [1, '#8ccdf6']]); g.stroke();
      g.beginPath(); g.arc(128, 214, 22, 0, Math.PI * 2); outline(g, 13, '#9ad5f8');
      g.save(); g.translate(-5, -4); hook(); g.lineWidth = 6; g.strokeStyle = 'rgba(255,255,255,0.9)'; g.stroke(); g.restore();
      g.restore();
    },
    // きらきら（大 1・小 1）
    spark(g) {
      sparkPath(g, 118, 132, 104, 15); g.lineWidth = 12; g.strokeStyle = '#f29a00'; g.stroke(); g.fillStyle = rad(g, 118, 132, 4, 104, [[0, '#ffffff'], [0.42, '#fffbd0'], [1, '#ffd94a']]); g.fill();
      sparkPath(g, 208, 52, 40, 6); g.lineWidth = 8; g.strokeStyle = '#f29a00'; g.stroke(); g.fillStyle = '#fff6b8'; g.fill();
    },
    // ハート
    heart(g) {
      g.beginPath(); g.moveTo(C, 226); g.bezierCurveTo(34, 164, 12, 92, 58, 56); g.bezierCurveTo(94, 28, 128, 52, 128, 86); g.bezierCurveTo(128, 52, 162, 28, 198, 56); g.bezierCurveTo(244, 92, 222, 164, C, 226); g.closePath();
      g.lineWidth = 13; g.strokeStyle = '#a80f48'; g.stroke(); g.fillStyle = lin(g, 0, 40, 0, 226, [[0, '#ff9bbd'], [0.6, '#ff4f8a'], [1, '#f02d70']]); g.fill();
      g.beginPath(); g.ellipse(80, 92, 20, 30, -0.6, 0, Math.PI * 2); g.fillStyle = 'rgba(255,255,255,0.8)'; g.fill();
    },
    // 湯気（ぷんすか）: 3 つの丸のかたまり
    puff(g) {
      const blob = () => { g.beginPath(); g.arc(88, 150, 56, 0, Math.PI * 2); g.arc(150, 118, 66, 0, Math.PI * 2); g.arc(176, 172, 46, 0, Math.PI * 2); g.arc(124, 186, 44, 0, Math.PI * 2); };
      blob(); g.lineWidth = 24; g.strokeStyle = LINE; g.stroke();
      blob(); g.fillStyle = '#ffffff'; g.fill();
      g.beginPath(); g.arc(168, 178, 34, 0.1, Math.PI * 0.9); g.arc(110, 192, 30, 0.2, Math.PI * 0.95); g.lineWidth = 7; g.strokeStyle = 'rgba(150,160,185,0.55)'; g.stroke();
    },
    // 驚きの線（3 本。右下から、左上へ ひろがる）
    burst(g) {
      const ray = (a, r0, r1, w) => { const c = Math.cos(a), s = Math.sin(a), nx = -s, ny = c, x0 = 236 + c * r0, y0 = 236 + s * r0, x1 = 236 + c * r1, y1 = 236 + s * r1; g.beginPath(); g.moveTo(x0 + nx * w, y0 + ny * w); g.lineTo(x1, y1); g.lineTo(x0 - nx * w, y0 - ny * w); g.closePath(); g.fillStyle = LINE; g.fill(); g.lineWidth = 6; g.strokeStyle = LINE; g.stroke(); };
      ray(Math.PI * 1.08, 70, 232, 13); ray(Math.PI * 1.25, 84, 250, 15); ray(Math.PI * 1.42, 70, 232, 13);
    },
    // 星（ウインクから飛ぶ）
    star(g) { starPath(g, C, 134, 112, 50, 5); g.lineJoin = 'round'; g.lineWidth = 15; g.strokeStyle = LINE; g.stroke(); g.fillStyle = lin(g, 0, 20, 0, 240, [[0, '#fff58a'], [1, '#ffbf2a']]); g.fill(); g.beginPath(); g.ellipse(100, 108, 12, 20, -0.7, 0, Math.PI * 2); g.fillStyle = 'rgba(255,255,255,0.85)'; g.fill(); },
    // 「…」の 1 つの点
    dot(g) { g.beginPath(); g.arc(C, C, 84, 0, Math.PI * 2); g.fillStyle = LINE; g.fill(); g.beginPath(); g.ellipse(100, 98, 20, 28, -0.7, 0, Math.PI * 2); g.fillStyle = 'rgba(255,255,255,0.28)'; g.fill(); },
    // 音符
    note(g) {
      g.save(); g.translate(C, C); g.rotate(-0.12); g.translate(-C, -C);
      const body = () => { g.beginPath(); g.ellipse(96, 192, 42, 31, -0.42, 0, Math.PI * 2); g.moveTo(132, 184); g.lineTo(132, 36); g.bezierCurveTo(150, 74, 204, 68, 196, 128); g.bezierCurveTo(190, 98, 158, 96, 132, 84); };
      body(); g.lineWidth = 30; g.strokeStyle = LINE; g.stroke();
      body(); g.lineWidth = 13; g.strokeStyle = '#ff6a9c'; g.stroke(); g.beginPath(); g.ellipse(96, 192, 40, 29, -0.42, 0, Math.PI * 2); g.fillStyle = '#ff6a9c'; g.fill();
      g.restore();
    },
  };
  const tex = {};
  function texOf(kind) {
    if (!tex[kind]) {
      const c = document.createElement('canvas'); c.width = c.height = S;
      const g = c.getContext('2d'); g.lineJoin = 'round'; g.lineCap = 'round';
      DRAW[kind](g);
      tex[kind] = makeTexture(c);
    }
    return tex[kind];
  }

  // ---- 出す・動かす・描く ------------------------------------------------------
  // spawn(kind, { x, y: 置く所（モデルの座標。頭の動きの前）, size: 大きさ（画素）, t0: 出る時刻（秒）, dur: 出ている秒（0 以下 = clear するまで）,
  //   vx, vy: 流れる速さ（画素/秒）, ay: 上下の加速, rot: 傾き（ラジアン）, spin: 回る速さ, wob: ゆれ（ラジアン）, throb: どくどく（大きさの割合）,
  //   twinkle: またたき（大きさの割合）, grow: 出ている間に大きくなる割合, flip: 左右を返す, z: 奥行き（横を向いたときの ずれ）, tag: 札 })
  const list = [];
  const spawn = (kind, o) => { if (DRAW[kind]) list.push(Object.assign({ kind, x: 0, y: 0, size: 120, t0: 0, dur: 1, vx: 0, vy: 0, ay: 0, rot: 0, spin: 0, wob: 0, throb: 0, twinkle: 0, grow: 0, flip: false, z: 0, tag: '', end: 0 }, o)); };
  const clear = (tag, t) => { for (const f of list) if ((!tag || f.tag === tag) && !f.end) f.end = t; };
  const backOut = (x) => { const c1 = 2.2, c3 = c1 + 1; return 1 + c3 * Math.pow(x - 1, 3) + c1 * Math.pow(x - 1, 2); };   // 行きすぎてから戻る（ぽんっ）
  const quad = makeMesh(new Float32Array(8), new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), new Uint16Array([0, 1, 2, 1, 3, 2]));
  const o0 = [0, 0], o1 = [0, 0], o2 = [0, 0];
  function draw(t, alpha = 1) {
    for (let i = list.length - 1; i >= 0; i--) {
      const f = list[i], a = t - f.t0;
      if (a < 0) continue;
      const FADE = 0.2, dur = f.dur > 0 ? f.dur : 1e9, endAt = f.end ? Math.min(f.end + FADE - f.t0, dur) : dur;
      if (a >= endAt) { list.splice(i, 1); continue; }
      const out = Math.min((endAt - a) / FADE, 1);                       // 消えぎわ（1 → 0）
      let sc = a < 0.2 ? backOut(a / 0.2) : 1;
      sc *= (0.86 + 0.14 * out) * (1 + f.grow * Math.min(a / Math.max(dur, 0.01), 1));
      if (f.throb) sc *= 1 + f.throb * Math.pow(Math.max(Math.sin(Math.PI * 2 * 1.9 * a), 0), 2);
      if (f.twinkle) sc *= 1 - f.twinkle * (0.5 - 0.5 * Math.cos(Math.PI * 2 * 1.6 * a));
      const x = f.x + f.vx * a, y = f.y + f.vy * a + 0.5 * f.ay * a * a;
      // 頭の動きについていく: 置く所と、その右・下の点を、頭の動きに通して、向きと大きさを決める
      place(x, y, f.z, o0); place(x + 10, y, f.z, o1); place(x, y + 10, f.z, o2);
      const ux = (o1[0] - o0[0]) / 10, uy = (o1[1] - o0[1]) / 10, vx = (o2[0] - o0[0]) / 10, vy = (o2[1] - o0[1]) / 10;
      const ang = f.rot + f.spin * a + f.wob * Math.sin(Math.PI * 2 * 3.1 * a), ca = Math.cos(ang), sa = Math.sin(ang), h = (f.size * sc) / 2, fl = f.flip ? -1 : 1;
      const d = quad.pos, P = [[-1, -1], [1, -1], [-1, 1], [1, 1]];
      // 向きは、頭のかしげ（ux, uy）に合わせる。大きさは、頭の左右の縮み（横向き）に合わせすぎない（板が つぶれて見える）
      const un = Math.hypot(ux, uy) || 1, ex = ux / un, ey = uy / un, k = 0.5 + 0.5 * Math.min(un, 1.2), vn = Math.hypot(vx, vy) || 1;
      for (let j = 0; j < 4; j++) {
        const lx = P[j][0] * h * fl, ly = P[j][1] * h, rx = lx * ca - ly * sa, ry = lx * sa + ly * ca;
        d[j * 2] = o0[0] + (rx * ex - ry * ey) * k; d[j * 2 + 1] = o0[1] + (rx * ey + ry * ex) * Math.min(vn, 1.15);
      }
      uploadPos(quad);
      drawRaw(quad, texOf(f.kind), alpha * out * Math.min(a / 0.05, 1));
    }
  }
  // 絵を、先に作っておく（初めて出す その場で作ると、いちばん大事な瞬間に、画面が一瞬止まる）。1 回呼ぶごとに 1 枚。全部できたら true
  const KINDS = Object.keys(DRAW);
  const warmStep = () => { for (const k of KINDS) if (!tex[k]) { texOf(k); return false; } return true; };
  return { spawn, clear, draw, warmStep, count: () => list.length, kinds: KINDS };
}
