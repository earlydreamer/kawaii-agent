// 確かめの道具（uicheck.mjs・livecap.mjs・probe.mjs・eyeedge.py・verify_model.py）が読む窓口（リファクタリング B1。avatar.js の終わりから移した。中身は同じ）。
// avatar.js が、起動の最後に 1 回呼ぶ。env: avatar.js の値（FACE_TOP・HX・PHYS・R0・SKIN・ST・USER・VIEW・brows・byName・cur・eyes・headPose・model・mouth・nose・parts・q・surfMap・tune）
export function installTestHooks(env) {
  const { FACE_TOP, HX, PHYS, R0, SKIN, ST, USER, VIEW, brows, byName, cur, eyes, headPose, model, mouth, nose, parts, q, surfMap, tune } = env;
  window.__ready = true;
  window.__state = () => ({ mode: ST.mode, expr: ST.exprName, yaw: cur.yaw, pitch: cur.pitch, eyeR: cur.eyeR, mouthOpen: cur.mouthOpen, user: Object.assign({}, USER) });   // 確認の道具（uicheck.mjs）が読む
  // 揺れ物の今の状態（確認の道具 livecap.mjs --probe が読む。何回揺れて、何秒で止まるかを、数字で見るため）。J は、固い板（frame）の一次の変換
  // 確認用のボディトラッキング（カメラの無い PC で、体の向き・肩上げを撮る）: __setBodyTrack({yaw: 1, shL: 1}) か、URL の ?bt=yaw:1,shL:1,roll:0.1。
  // 書かなければ null（ふだんは使わない）。カメラの「体」と同じ値（js/bodypose.js の説明）を、重み w 1 で入れる
  window.__setBodyTrack = (o) => { ST.bodyTrackTest = o ? Object.assign({ w: 1, yaw: 0, shL: 0, shR: 0, roll: 0, shiftX: 0, shiftY: 0 }, o) : null; };
  ST.bodyTrackTest = null;
  if (q.has('bt')) {
    const o = {};
    for (const kv of q.get('bt').split(',')) { const [k, v] = kv.split(':'); if (k && v !== undefined && isFinite(+v)) o[k.trim()] = +v; }
    window.__setBodyTrack(o);
  }
  window.__phys = () => PHYS.map((s) => ({ id: s.id, phi: s.phi, phi2: s.phi2, by: s.by, J: s.frameObj ? Array.from(s.frameObj.J) : null, ...(typeof s.phi3 === 'number' ? { phi3: s.phi3 } : {}) }));

  // ペア配信で、見えない所を省いた計算（render.js の deformAbove）の確かめ（pair_uicheck.mjs が読む）。省いた点を、今の姿勢で全部計算し直して、
  // 画面の下の端より上に来る物を返す（bad: { レイヤーの名前: はみ出した量 }。空なら、消えた物は無い）。cut は、省いた点の割合
  window.__crop = () => {
    const o = [0, 0], bot = VIEW.cy + VIEW.half, bad = {};
    let cut = 0, tot = 0;
    for (const p of parts) {
      const m = p.mesh, k0 = (p.rows + (p.rows ? 1 : 0)) * (m.nx + 1);
      tot += m.n;
      if (p.off) { cut += m.n; continue; }   // 濃さ 0 で、描いていない物
      if (p.rows >= m.ny) continue;
      cut += m.n - k0;
      for (let k = k0; k < m.n; k++) { p.deform(m.rest[k * 2], m.rest[k * 2 + 1], o); if (o[1] < bot) bad[p.L.name] = Math.max(bad[p.L.name] || 0, Math.round(bot - o[1])); }
    }
    return { bad, cut: cut / tot };
  };
  window.__view = () => Object.assign({}, VIEW);

  // ---- 計測用（?probe=1）: 今の姿勢で、頭の輪郭・あご先・瞳が画面のどこへ行くかをページのタイトルに書き出す。
  // 顔のパーツの位置関係を、姿勢ごとに数字で比べるためのもの（読むのは partsgen/tools/ref/probe.mjs。奥の目と輪郭は eyeedge.py）
  if (q.has('probe')) {
    setTimeout(() => {
      // 輪郭・頭のてっぺん・あご先も、目・鼻・口（group.apply）と同じに、頭の全体の動き（headPose: かしげ・上下の弾み・体の動き）まで写す。
      // 前は surfMap だけで、目とは座標がずれていた（下を向くと、体が沈むぶん、目だけが 250 画素ほど下へ行き、目が輪郭の外にあるように測れた）
      const o = [0, 0], Rr = model.curves.face.R, pts = [];
      const sm2 = (x, y) => { surfMap(SKIN, x, y, o); headPose(o); };
      for (let i = 0; i < Rr.length; i += 4) {
        const y = FACE_TOP + i;
        sm2(HX - Rr[i], y); const xl = o[0], yl = o[1];
        sm2(HX + Rr[i], y);
        pts.push([xl, yl, o[0], o[1]]);
      }
      sm2(HX, FACE_TOP); const top = [o[0], o[1]];
      sm2(HX, FACE_TOP + Rr.length - 1); const chin = [o[0], o[1]];
      const e = {};
      for (const k of ['R', 'L']) { eyes[k].group.apply(eyes[k].cx, eyes[k].cy, o); e[k] = [o[0], o[1]]; }
      // 鼻と口（基準点と、口の左右の端）。目・あご先との位置関係を、数字で比べるため
      const mg = mouth.group, mc = model.curves.mouth;
      nose.apply(nose.ax, nose.ay, o); const nz = [o[0], o[1]];
      mg.apply(mg.ax, mg.ay, o); const mo = [o[0], o[1]];
      mg.apply(mc.xa, mg.ay, o); const mL = [o[0], o[1]];
      mg.apply(mc.xb, mg.ay, o); const mR = [o[0], o[1]];
      // &pgrid=1（書かなければ出さない = 前と同じ）: 目と眉のまわりの格子の点が、今の姿勢で画面のどこへ行くか。
      // 白目は目の動き（group）、まつげ・下まつげ・目尻の線は、それに目尻のはね（lashX。tune.lash）を足した動き、眉は眉の動き。
      // 確認の道具（eyeedge.py・verify_model.py）が、パーツの絵の外の端の画素を、この格子で写して、輪郭からのはみ出しを測る
      let grid = null;
      if (q.has('pgrid')) {
        const ST_ = 12, r1 = (v) => Math.round(v * 10) / 10;
        const mk = (x0, x1, y0, y1, f) => {
          const xs = [], ys = [], P = [];
          for (let x = x0; x <= x1; x += ST_) xs.push(x);
          for (let y = y0; y <= y1; y += ST_) ys.push(y);
          for (const y of ys) for (const x of xs) { f(x, y); P.push(r1(o[0]), r1(o[1])); }
          return { x0, y0, st: ST_, nx: xs.length, ny: ys.length, p: P };
        };
        grid = { eye: {}, lash: {}, brow: {}, lashTune: tune.lash || 0, eyeLineClip: !!model.eyeLineClip };
        for (const k of ['R', 'L']) {
          const E_ = eyes[k], c = model.curves['eye' + k];
          const x0 = Math.floor(c.xa - 240), x1 = Math.ceil(c.xb + 240), y0 = Math.floor(c.iris[1] - 200), y1 = Math.ceil(c.iris[1] + 180);
          grid.eye[k] = mk(x0, x1, y0, y1, (x, y) => E_.group.apply(x, y, o));
          grid.lash[k] = mk(x0, x1, y0, y1, (x, y) => E_.group.apply(E_.lashX(x), y, o));
          const bl = byName['眉毛' + k], g = brows[k];
          if (bl && g) grid.brow[k] = mk(Math.floor(bl.x - 60), Math.ceil(bl.x + bl.w + 60), Math.floor(bl.y - 60), Math.ceil(bl.y + bl.h + 60), (x, y) => g.apply(x, y, o));
        }
      }
      document.title = 'PROBE' + JSON.stringify(Object.assign({ top, chin, e, pts, nose: nz, mouth: mo, mouthL: mL, mouthR: mR, R0, HX }, grid ? { grid } : {}));
    }, 1500);
  }
}
