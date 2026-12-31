// キーの形（model.json の keyEye・keyMouth）で、目と口を動かす。
// 差分シートの各コマを「キーの形」（絵 + 線）として持ち、キーとキーの間を、線の変形でつなぐ。絵は入れ替えない:
//   どのキーの絵も、「今の線」へ変形してから、重みを付けて重ねる（同じ線に乗っているので、重ねても二重にならない）。
// Live2D でモデラーが手で作るキーフォームを、画像生成のシートから作ったもの。
//
//   目: キーごとに、上まつげの帯の上のふち T・下のふち B・下まぶたの線 L（白目の列ごと）。絵は、まつげだけ（瞳と白目は別のパーツ）。
//       軸は 開き o（0〜1.2）・笑い s（0〜1）・傾き（−1 困り 〜 +1 にらみ）・ジト目・ぎゅっと閉じる。
//   口: キーごとに、外形の上の線 U・下の線 Lo と、左右の口角。重みは、表情と口パクが決める。
//
// 重ね方: キーの絵を、足して 1 になる重みで「加算」した 1 枚を作ってから、画面に重ねる（makeLayer）。2 枚を半透明で順に重ねると、
// 下の肌が透けて、切り替わりの途中でまつげが薄くなる。

export function setupKeyShapes(env) {
  const { gl, model, byName, eyes, makeTexture, makeMesh, drawRaw, clamp, lerp, sstep } = env;
  const out = [0, 0];

  // ---- 目 ----------------------------------------------------------------------
  const BASE = [['closed', 0], ['o20', 0.2], ['o50', 0.5], ['o70', 0.7], ['open', 1], ['wide', 1.2]];
  const ROWS = 8;   // 上の端 / T / T と B のまん中 / B / B〜L を 3 等分する 2 本 / L / 下の端
  function makeKeyEye(key) {
    const KE = model.keyEye && model.keyEye[key];
    if (!KE) return null;
    const e = eyes[key], n = e.n, xa = e.xa;
    const K = {};
    // 実験 54（model.json の keyEyeUnderPin。書かなければ前と同じ）: 下まつげの絵（under）の、開きの線が無い列（目尻・目頭の外）を、
    // 目全体の開き具合（いちばん開いている所の、開いた目との比）で、縦に縮める（前は、帯と一緒に、形を変えずに下がった）。帯の絵は、その範囲で、帯より下を畳む。
    // 目尻から下へ回る線（帯の下のふちから、白目のふちに沿って下りる線）が、半目で、帯の下から、なめらかに短くなり、閉じると、帯の下のふちに畳まれて消える
    const PIN = !!model.keyEyeUnderPin;
    let pinA = 0, pinB = n - 1;   // 開いた目の、開きの線がある列の、両端
    if (PIN && KE.open && KE.open.L) { const k = KE.open; while (pinA < n - 1 && k.L[pinA] - k.B[pinA] < 2) pinA++; while (pinB > 0 && k.L[pinB] - k.B[pinB] < 2) pinB--; }
    const mk = (nm, L, k, fAbove, kT = k.T) => {   // kT: この絵の、上のふちの線（まつげの帯の絵は、Tb があれば Tb。ほかは T）
      const nx = Math.max(6, Math.ceil(L.w / 9)), nv = (nx + 1) * ROWS;
      const rest = new Float32Array(nv * 2), uv = new Float32Array(nv * 2), col = new Int16Array(nx + 1), idx = [], po = new Uint8Array(nx + 1);   // po: 開きの線が無い列・線の範囲の外の列（keyEyeUnderPin）
      for (let i = 0; i <= nx; i++) {
        const x = L.x + (L.w * i) / nx, j = clamp(Math.round(x - xa), 0, n - 1);
        col[i] = j;
        const outX = PIN && (x < xa + pinA - 0.5 || x > xa + pinB + 0.5);   // 開きの線の範囲の外（目尻のはね・目頭の先）
        if (outX && nm !== 'under') po[i] = 2;   // 帯の絵: 範囲の外は、帯より下を畳む（左右の目で、端の列に開きの線があっても無くても、同じに動かす）
        const pinU = PIN && nm === 'under' && (k.L[j] - k.B[j] < 2 || outX), pc = clamp(j, Math.min(pinA, pinB), Math.max(pinA, pinB));
        if (pinU) po[i] = 1;
        const T = kT[j], B = Math.max(k.B[j], T + 1), Lw = pinU ? B + Math.max(k.L[pc] - k.B[pc], 0) : po[i] === 2 ? B : Math.max(k.L[j], B);
        const top = Math.min(L.y, T - 1), bot = Math.max(L.y + L.h, Lw + 1);
        const ys = [top, T, (T + B) / 2, B, B + (Lw - B) / 3, B + (2 * (Lw - B)) / 3, Lw, bot];
        for (let r = 0; r < ROWS; r++) {
          const v = i * ROWS + r;
          rest[v * 2] = x; rest[v * 2 + 1] = ys[r];
          uv[v * 2] = i / nx; uv[v * 2 + 1] = (ys[r] - L.y) / L.h;
          if (i < nx && r < ROWS - 1) idx.push(v, v + ROWS, v + 1, v + 1, v + ROWS, v + ROWS + 1);
        }
      }
      const mesh = makeMesh(new Float32Array(nv * 2), uv, new Uint16Array(idx));
      // pj: その列の、開きを読む列（開きの線がある、いちばん近い列）
      let pj = null;
      if (PIN && nm === 'under') {
        pj = new Int16Array(nx + 1); for (let i = 0; i <= nx; i++) pj[i] = clamp(col[i], Math.min(pinA, pinB), Math.max(pinA, pinB));
      }
      return { nm, L, k, kT, nx, col, rest, mesh, tex: makeTexture(L.img), w: 0, fAbove, closed: !!k.closed, pj, po };
    };
    const arr = (v) => Float32Array.from(v);
    for (const nm in KE) {
      const L = byName['目キー_' + nm + key];
      if (!L || !KE[nm].T) continue;
      // Tb（実験 53b。keyshape.py eye の --inner-taper）: まつげの帯の絵を動かすときだけ使う、上のふち。目頭の側で、帯と先の、絵の上のふちに沿う。
      // T は、目頭の端で、白目のすぐ上に決まるので、帯の上半分と先が「T より上 = 形を変えずに運ぶ所」になり、半目で、先だけが、ずれて上へ折れた。
      // 二重の線・下まつげ・目尻の線・白目・開きの計算は、前と同じ T を使う（見た目を変えない）。Tb の無いモデルでは、前と同じ
      const k = { T: arr(KE[nm].T), B: arr(KE[nm].B), L: arr(KE[nm].L), closed: KE[nm].closed, Tb: Array.isArray(KE[nm].Tb) && KE[nm].Tb.length === KE[nm].T.length ? arr(KE[nm].Tb) : null };
      K[nm] = mk(nm, L, k, 1, k.Tb || k.T);
    }
    if (!K.open || !K.closed) return null;
    // under: 下まつげと二重の線。二重の線（帯より上）は、帯の動きの 4 割だけついていく（形は変えない）
    // corner: 目尻・目頭の線。目が細くなると、まつげの帯に隠れて消える
    const under = byName['目キー_under' + key] ? mk('under', byName['目キー_under' + key], K.open.k, 0.4) : null;
    const corner = byName['目キー_corner' + key] ? mk('corner', byName['目キー_corner' + key], K.open.k, 1) : null;
    // crease: 二重の線。半目のコマ（model.keyEyeCrease）から取った、端から端まで途切れない 1 本。まつげの下に敷いて、帯の動きの 4 割だけ動かす。
    // 開いた目では、左半分が、まつげの帯とはねの下に隠れる（描かれた絵と同じ）。目を閉じると、帯が下がって、線の全体が、まぶたに残る
    // （開いた目のコマから取ると、見えている右の 4 割しか取れず、閉じた目の上に、短い切れ端が浮いた）
    const ck = model.keyEyeCrease, cL = byName['目キー_crease' + key];
    const crease = cL && ck && K[ck] ? mk('crease', cL, K[ck].k, 0.4) : null;
    const has = (nm) => !!K[nm];
    // 途中のキー（o20・o50・o70）を置く「開きの値」は、名前の数字ではなく、その絵の実際の開き（目のまん中あたりの、上下のまぶたの間の高さ ÷ 開いた目の高さ）にする。
    // 描かせたコマは、指示どおりの開きにならない（kurage02: 「ほぼ閉じ（2 割）」のコマの開きが 35% あった）。名前の数字の位置に置くと、
    // 開きの値と見た目の開きが比例せず、閉じる速さが区間ごとに変わる（最後の 0.2 → 0 だけ、ほかの 3 倍の速さで閉じた）。
    // 面積ではなく、高さで測る（面積は、目が細くなると幅も縮むぶん、早く減る。まぶたの動く速さを、そろえたい）
    const area = (nm) => { const k = K[nm].k; let s = 0; for (let i = Math.floor(n * 0.25); i < Math.ceil(n * 0.75); i++) s += Math.max(k.L[i] - k.B[i], 0); return s; };
    let base = BASE.filter(([nm]) => has(nm)).map(([nm, v]) => [nm, v]);
    {
      const a0 = area('open'), mid = base.filter(([nm]) => nm !== 'closed' && nm !== 'open' && nm !== 'wide');
      const cal = mid.map(([nm]) => area(nm) / Math.max(a0, 1));
      if (a0 > 1 && cal.every((v, i) => v > 0.03 && v < 0.97 && (i === 0 || v > cal[i - 1] + 0.03))) mid.forEach((e, i) => { e[1] = cal[i]; });
    }
    const T = new Float32Array(n), B = new Float32Array(n), Lw = new Float32Array(n);
    const TB = Object.keys(K).some((nm) => K[nm].k.Tb) ? new Float32Array(n) : null;      // 今の、帯の絵の上のふち（Tb を、T と同じ重みで混ぜた線。Tb の無いキーは T）
    const ke = { K, under, T, B, Lw, apert: 1 };
    const add = (k, w) => { if (!w) return; const kb = k.Tb || k.T; for (let i = 0; i < n; i++) { T[i] += w * k.T[i]; B[i] += w * k.B[i]; Lw[i] += w * k.L[i]; if (TB) TB[i] += w * kb[i]; } };
    // 開き o での、ふつうの目の線と絵の重み（となりの 2 つのキーの間）
    const baseW = (o, f, wt) => {
      let a = base[0], b = base[0], t = 0;
      if (o >= base[base.length - 1][1]) a = b = base[base.length - 1];
      else for (let i = 0; i < base.length - 1; i++) if (o >= base[i][1] && o <= base[i + 1][1]) { a = base[i]; b = base[i + 1]; t = (o - a[1]) / (b[1] - a[1]); break; }
      wt[a[0]] = (wt[a[0]] || 0) + f * (1 - t); wt[b[0]] = (wt[b[0]] || 0) + f * t;
    };
    const wG = {}, wI = {};
    const REST = clamp(typeof model.keyEyeRest === 'number' ? model.keyEyeRest : 1, 0.6, 1);
    const XF = (t) => sstep(0.38, 0.62, t);                                               // 絵を入れ替える、短い間
    // そのキーで使う絵。途中のキー（o20・o50・o70）と見開き（wide）は、線だけを使い、絵は、開いた目（open）の絵を変形して使う。
    // 絵が替わるのは、閉じる直前（閉じた目のキーと、いちばん近い途中のキーの間のまん中）の 1 回だけ。
    // 途中のキーの絵も使うと、入れ替わる所が増えて、止めた値（半目 0.5 など）が、ちょうど入れ替わりの途中に当たり、2 枚が重なって見える
    const pic = (nm) => ((nm === 'o20' || nm === 'o50' || nm === 'o70' || nm === 'wide') && K.open ? 'open' : nm);
    // 実験 34: 下まぶたの細め目の 物差し = 開いた目の いちばん高い開き（画素）
    let HREF = 1; for (let i = 0; i < n; i++) HREF = Math.max(HREF, K.open.k.L[i] - K.open.k.B[i]);
    // sq: 下まぶたの細め（0〜1。0 なら 前と同じ）。sqo: { lift, curve, upper }（avatar.js の tune の sqLift・sqCurve・sqUpper）
    ke.update = (o, s, tilt, jito, shut, sq = 0, sqo = null) => {
      o = clamp(o, 0, 1.2); s = has('smileClosed') && has('smileNarrow') ? clamp(s, 0, 1) : 0;
      const o1 = Math.min(o, 1);
      // ふだんの開き（model.keyEyeRest）: 開きの値 1 を、開いた目のキーの REST 倍の開きにする（シートの開いた目が、基準画像より開いて描かれたとき）。
      // 0〜1 は 0〜REST へ、1〜1.2（見開き）は REST〜1.2 へ
      if (REST < 1) o = o <= 1 ? o * REST : REST + (o - 1) * (1.2 - REST) / 0.2;
      const sad = has('sad') ? clamp(-tilt, 0, 1) * o1 : 0, gl_ = has('glare') ? clamp(tilt, 0, 1) * o1 : 0, jt = has('jito') ? clamp(jito, 0, 1) * o1 : 0;
      const sh = has('shut') ? clamp(shut, 0, 1) : 0;
      // --- 線: ふつうの目（開き）と笑った目（開き）を s で混ぜ、傾き・ジト目は、開いた目との差を足す
      for (const k in wG) wG[k] = 0;
      baseW(o, 1 - s, wG);
      if (s > 0) { wG.smileClosed = (wG.smileClosed || 0) + s * (1 - o1); wG.smileNarrow = (wG.smileNarrow || 0) + s * o1; }
      if (sh > 0 && wG.closed) { wG.shut = (wG.shut || 0) + wG.closed * sh; wG.closed *= 1 - sh; }
      T.fill(0); B.fill(0); Lw.fill(0); if (TB) TB.fill(0);
      for (const k in wG) if (wG[k]) add(K[k].k, wG[k]);
      const md = sad + gl_ + jt;
      if (md > 0) { add(K.open.k, -md); if (sad) add(K.sad.k, sad); if (gl_) add(K.glare.k, gl_); if (jt) add(K.jito.k, jt); }
      let ap = 0, ap0 = 0, apL = 0;
      const ko = K.open.k;
      // 実験 34: 下まぶたの細め目（笑うと、頬に押されて 下まぶたが上がる）。上まつげの絵は 替えずに、下まぶたの線だけを上げる。
      // 上げる量は、その時の 目の開き（上下のまぶたの間）の割合（閉じると 0 になる。決まった画素で上げると、細めたまま まばたきしたとき、
      // 下まぶたが 上まぶたを 追い越して、閉じた目が まつげの帯ごと 上に浮く）。開きの高い まん中ほど 多く上げる（curve。下まぶたの線が まっすぐに近づく）。
      // upper: 上まぶたも 少し下げる（形 2）。sq が 0 なら、何もしない（前と同じ）
      const sqOn = sq > 1e-4 && sqo, sqL = sqOn ? sqo.lift : 0, sqC = sqOn ? sqo.curve : 0, sqU = sqOn ? sqo.upper : 0;
      for (let i = 0; i < n; i++) {
        if (Lw[i] < B[i]) { const m = (Lw[i] + B[i]) / 2; Lw[i] = B[i] = m; }
        if (T[i] > B[i] - 2) T[i] = B[i] - 2;
        if (TB && TB[i] > B[i] - 2) TB[i] = B[i] - 2;
        apL += Lw[i] - B[i];
        if (sqOn) {
          const h = Lw[i] - B[i];
          if (h > 0) {
            const w = sq * Math.pow(Math.min(h / HREF, 1), sqC);   // 見開いても、上げる割合は 増やさない
            let dl = w * sqL * h, du = sq * sqU * h;
            const lim = 0.9 * h; if (dl + du > lim) { const f = lim / (dl + du); dl *= f; du *= f; }
            Lw[i] -= dl; B[i] += du; T[i] += du; if (TB) TB[i] += du;
          }
        }
        ap += Lw[i] - B[i]; ap0 += ko.L[i] - ko.B[i];
        // 白目: 上のふちは、まつげの帯の下のふちと同じだけ、下のふちは、下まぶたの線と同じだけ動かす
        const hgt = Lw[i] - B[i];
        e.Ut[i] = B[i] - Math.min(4, hgt);            // 開きが無い列（目頭・目尻の外、閉じた目）では、もぐらせない（高さ 0 にして消す）
        e.Lt[i] = Math.max(Lw[i] + Math.min(1.5, hgt), e.Ut[i]);
      }
      ke.apert = ap / Math.max(ap0, 1);
      ke.apertLid = apL / Math.max(ap0, 1);   // 細め目を入れる前の開き（目尻の線の消え方に使う。細めが 0 なら apert と同じ）
      // --- 絵の重み（足して 1）。2 枚の絵を半々に溶かすと、帯から上へ出る毛（絵ごとに位置が違う）が、二重に薄く見える。
      // 線は、なめらかに動かしたまま、**絵は、いつも 1 枚だけ**にして、切り替わる所の短い間（XF）だけ、重ねて入れ替える。
      // 前は、区間の半分で溶かし、傾き・ジト目・笑いは、強さのぶんだけ溶かしていた: 止めた値（表情の 目の開き 1.1、傾き 0.35、笑い 0.7、
      // カメラで追った半目）で、2 枚が半透明のまま重なって、はねが二重に見えた
      for (const k in wI) wI[k] = 0;
      // (1) ふつうの目: 開き o の、となりの 2 キーの絵。o50・o70・wide は、線だけを使い、絵は、開いた目（open）の絵を変形して使う
      //     （ふだんの開き 0.6〜1.2 を、1 枚の絵だけで通す。絵が替わるのは、まばたきで通りすぎる、半目より下だけ）
      {
        let a = base[0], b = base[0], t = 0;
        if (o >= base[base.length - 1][1]) a = b = base[base.length - 1];
        else for (let i = 0; i < base.length - 1; i++) if (o >= base[i][1] && o <= base[i + 1][1]) { a = base[i]; b = base[i + 1]; t = (o - a[1]) / Math.max(b[1] - a[1], 1e-6); break; }
        const pa = pic(a[0]), pb = pic(b[0]), x = pa === pb ? 0 : XF(t);
        wI[pa] = (wI[pa] || 0) + 1 - x; wI[pb] = (wI[pb] || 0) + x;
      }
      // ぎゅっと閉じる: 閉じた目の絵のぶんを、入れ替える
      if (sh > 0 && wI.closed) { const x = XF(sh); wI.shut = (wI.shut || 0) + wI.closed * x; wI.closed *= 1 - x; }
      // (2) 笑い: 笑った目の絵（開いていれば 細めた目、閉じていれば ⌒）へ、入れ替える
      if (s > 0) {
        const x = XF(s), nr = XF(o1);
        if (x > 0) { for (const k in wI) wI[k] *= 1 - x; wI.smileNarrow = (wI.smileNarrow || 0) + x * nr; wI.smileClosed = (wI.smileClosed || 0) + x * (1 - nr); }
      }
      // (3) 傾き・ジト目: いちばん強いものの絵へ、入れ替える（2 つが同じくらい強いときだけ、分ける）
      if (md > 0) {
        const x = XF(Math.min(md, 1));
        if (x > 0) {
          const p4 = (v) => v * v * v * v, q = p4(sad) + p4(gl_) + p4(jt);
          for (const k in wI) wI[k] *= 1 - x;
          if (sad) wI.sad = (wI.sad || 0) + x * p4(sad) / q;
          if (gl_) wI.glare = (wI.glare || 0) + x * p4(gl_) / q;
          if (jt) wI.jito = (wI.jito || 0) + x * p4(jt) / q;
        }
      }
      for (const nm in K) K[nm].w = wI[nm] || 0;
    };
    const place = (q, dy = 0) => {
      const m = q.mesh, d = m.pos, r = q.rest, k = q.k, kT = q.kT, Tn = TB && kT !== k.T ? TB : T;   // 帯の絵で、Tb のあるキーは、Tb どうしで動かす
      // keyEyeUnderPin: 開きの線が無い列は、目全体の開き具合（いちばん開いている所の、開いた目との比）で、縦に縮める
      let pinS = 1;
      if (q.pj) { let a = 0, b = 0; for (let j = 0; j < n; j++) { a = Math.max(a, Lw[j] - B[j]); b = Math.max(b, k.L[j] - k.B[j]); } pinS = (b > 0 ? clamp(a / b, 0, 1.2) : 1) * (K.open ? K.open.w : 1); }   // 自分の絵を持つ形（にらみ・ジト目 …）では、畳む（その形の絵が、自分の目尻を持っている）
      for (let i = 0; i <= q.nx; i++) {
        const j = q.col[i], Tc = Tn[j], Bc = B[j];
        // このキーで、目の開きが無い列（閉じた目、目頭・目尻の外）は、今の目が開いていても、開きのぶんを引き伸ばさない
        // （帯の下のふちの 1 行が、開きいっぱいに縦へ伸びて、縞になる）。帯の下は、帯と一緒に動かす
        const v0 = i * ROWS;
        const flat = k.L[j] - k.B[j] < 2 || q.po[i] === 2, pc = q.pj ? q.pj[i] : j, pin = !!q.pj && q.po[i] === 1;
        const Lc = pin ? Bc + (r[(v0 + 6) * 2 + 1] - r[(v0 + 3) * 2 + 1]) * pinS : flat ? Bc : Lw[j];
        const x = e.lashX(r[i * ROWS * 2]);
        for (let rr = 0; rr < ROWS; rr++) {
          let y;
          // pin: 帯より上の行は、形を変えずに、帯の下のふちに付ける（帯の絵との重なりを残す）。閉じきる手前で、畳む（絵のいちばん上の行が伸びて、細い線になるのを止める）
          if (pin && rr < 3) { y = Bc - (r[(v0 + 3) * 2 + 1] - r[(v0 + rr) * 2 + 1]) * Math.min(1, pinS * 5); e.group.apply(x, y + dy, out); d[(v0 + rr) * 2] = out[0]; d[(v0 + rr) * 2 + 1] = out[1]; continue; }
          switch (rr) {
            case 0: y = r[v0 * 2 + 1] + (Tc - kT[j]) * q.fAbove; break;
            case 1: y = kT[j] + (Tc - kT[j]) * q.fAbove; break;
            case 2: y = (kT[j] + (Tc - kT[j]) * q.fAbove + Bc) / 2; break;
            case 3: y = Bc; break;
            case 4: y = Bc + (Lc - Bc) / 3; break;
            case 5: y = Bc + (2 * (Lc - Bc)) / 3; break;
            case 6: y = Lc; break;
            default: y = r[(v0 + 7) * 2 + 1] + (Lc - (pin || q.po[i] === 2 ? r[(v0 + 6) * 2 + 1] : Math.max(k.L[j], Math.max(k.B[j], kT[j] + 1))));
          }
          e.group.apply(x, y + dy, out);
          d[(v0 + rr) * 2] = out[0]; d[(v0 + rr) * 2 + 1] = out[1];
        }
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, m.pb); gl.bufferSubData(gl.ARRAY_BUFFER, 0, d);
    };
    // 下まつげ・目尻の線・二重の線（開いた目から取った 1 枚）。いつも見せる。ふつうに重ねる
    ke.drawUnder = () => {
      if (crease) { place(crease); drawRaw(crease.mesh, crease.tex, 1); }
      if (under) { place(under); drawRaw(under.mesh, under.tex, 1); }
      // 目尻の線と影は、開いた目の形のまま、まつげの帯について動かすだけなので、目が細くなると、白目との境目で、ぎざぎざにずれる。
      // 開きが 9 割を切ったら消しはじめ、6 割で消す（前は 7.5 割〜3 割。半目で、灰色の ぎざぎざ が目尻に残った）
      // 実験 34: 消え方は、上まぶたが下りたぶん（細め目を入れる前の開き）で決める。下まぶたを上げただけで 目尻の線が消えないように
      const ca = sstep(0.62, 0.92, ke.apertLid ?? ke.apert);
      if (corner && ca > 0.004) { place(corner); drawRaw(corner.mesh, corner.tex, ca); }
    };
    // まつげ（キーの絵を、重みで加算する。makeLayer の中で呼ぶ）
    ke.drawLash = (dy = 0) => { for (const nm in K) { const q = K[nm]; if (q.w > 0.004) { place(q, dy); drawRaw(q.mesh, q.tex, q.w); } } };
    return ke;
  }

  // ---- 口 ----------------------------------------------------------------------
  const NC = 24, MR = 7, PADX = 9, PADY = 7, STROKE = 6;
  const SHARP = typeof model.mouthKeySharp === 'number' ? model.mouthKeySharp : 0;
  function makeKeyMouth(group) {
    const KM = model.keyMouth;
    if (!KM) return null;
    const K = {}, names = [];
    const KM_ADJ = Object.assign({}, model.keyMouthAdjust || {});
    { const u = new URLSearchParams(location.search).get('kmAdj');   // ためし: kmAdj=round:0,-14,0.85;u:0,-30,0.9（dx,dy,s）
      if (u !== null) { for (const nm in KM_ADJ) delete KM_ADJ[nm]; for (const part of u.split(/[;~]/)) { const m = part.split(':'); if (m.length === 2) { const v = m[1].split(',').map(Number); KM_ADJ[m[0]] = { dx: v[0] || 0, dy: v[1] || 0, s: v[2] || 1 }; } } } }
    for (const nm in KM.keys) {
      const L = byName['口キー_' + nm], k = KM.keys[nm];
      if (!L) continue;
      const N = k.U.length, U = Float32Array.from(k.U), Lo = Float32Array.from(k.Lo);
      const cols = NC + 3, nv = cols * MR;   // 左の余白 + NC+1 列 + 右の余白
      const rest = new Float32Array(nv * 2), uv = new Float32Array(nv * 2), uu = new Float32Array(cols), idx = [];
      for (let c = 0; c < cols; c++) {
        const u = clamp((c - 1) / NC, 0, 1), f = u * (N - 1), i0 = Math.min(Math.floor(f), N - 2), t = f - i0;
        const x = c === 0 ? k.xa - PADX : c === cols - 1 ? k.xb + PADX : k.xa + (k.xb - k.xa) * u;
        const Uy = lerp(U[i0], U[i0 + 1], t), Ly = Math.max(lerp(Lo[i0], Lo[i0 + 1], t), Uy + 1), sw = Math.min(STROKE, (Ly - Uy) / 2);
        const ys = [Uy - PADY, Uy, Uy + sw, (Uy + Ly) / 2, Ly - sw, Ly, Ly + PADY];
        uu[c] = c === 0 ? -1 : c === cols - 1 ? 2 : u;
        for (let r = 0; r < MR; r++) {
          const v = c * MR + r;
          rest[v * 2] = x; rest[v * 2 + 1] = ys[r];
          uv[v * 2] = (x - L.x) / L.w; uv[v * 2 + 1] = (ys[r] - L.y) / L.h;
          if (c < cols - 1 && r < MR - 1) idx.push(v, v + MR, v + 1, v + 1, v + MR, v + MR + 1);
        }
      }
      // 実験 22: キーごとの 位置と大きさの直し（model.keyMouthAdjust = { 名前: { dx, dy, s } }。絵は そのまま、置く場所と 大きさだけ 変える。書かなければ 前と同じ）
      const adj = KM_ADJ[nm];
      let kxa = k.xa, kxb = k.xb;
      if (adj) {
        const s = adj.s || 1, mx = (k.xa + k.xb) / 2; let lo = Infinity, hi = -Infinity;
        for (let i = 0; i < N; i++) { lo = Math.min(lo, U[i]); hi = Math.max(hi, Lo[i]); }
        const my = (lo + hi) / 2;
        kxa = mx + (k.xa - mx) * s + (adj.dx || 0); kxb = mx + (k.xb - mx) * s + (adj.dx || 0);
        for (let i = 0; i < N; i++) { U[i] = my + (U[i] - my) * s + (adj.dy || 0); Lo[i] = my + (Lo[i] - my) * s + (adj.dy || 0); }
      }
      K[nm] = { nm, L, xa: kxa, xb: kxb, U, Lo, N, open: !!k.open, cols, uu, mesh: makeMesh(new Float32Array(nv * 2), uv, new Uint16Array(idx)), tex: makeTexture(L.img), wg: 0, wi: 0 };
      names.push(nm);
    }
    if (!K.closed) return null;
    const N = K.closed.N, cur = { xa: 0, xb: 0, U: new Float32Array(N), Lo: new Float32Array(N) };
    const W = {};                      // なめらかに追いかけた重み
    for (const nm of names) W[nm] = nm === 'closed' ? 1 : 0;
    const km = { K, names, W, cur, has: (nm) => !!K[nm], openAmt: 0 };
    // target: { キーの名前: 重み }。rate: 追いかける速さ（1/秒）
    km.step = (target, dt, rate) => {
      let s = 0;
      for (const nm of names) s += Math.max(target[nm] || 0, 0);
      const k = 1 - Math.exp(-dt * rate);
      let sw = 0;
      for (const nm of names) { const tg = s > 1e-4 ? Math.max(target[nm] || 0, 0) / s : (nm === 'closed' ? 1 : 0); W[nm] += (tg - W[nm]) * k; sw += W[nm]; }
      for (const nm of names) W[nm] /= sw || 1;
    };
    km.update = () => {
      // 形: 重みで、口角と上下の線を混ぜる
      cur.xa = cur.xb = 0; cur.U.fill(0); cur.Lo.fill(0);
      let wo = 0, wl = 0;
      for (const nm of names) {
        const w = W[nm], q = K[nm];
        if (w < 1e-4) continue;
        cur.xa += w * q.xa; cur.xb += w * q.xb;
        for (let i = 0; i < N; i++) { cur.U[i] += w * q.U[i]; cur.Lo[i] += w * q.Lo[i]; }
        if (q.open) wo += w; else wl += w;
      }
      km.openAmt = wo;
      // 母音ごとの形の足し（avatar.js の KM_SHAPE。操作パネルの「母音の口の大きさ」）: 重みで混ぜた倍率で、閉じた口のまん中の線から
      // 縦に伸び縮み（開き）、口のまん中から横に伸び縮み（幅）、上下にずらす（口の幅の 0.12 倍が 1）。絵は、この線に沿って変形する
      const SM = km.shapeMod;
      if (SM) {
        let sx = 0, sy = 0, dy = 0, ws = 0;
        for (const nm of names) { const w = W[nm]; if (w < 1e-4) continue; const m = SM[nm]; sx += w * (m ? m.width : 1); sy += w * (m ? m.open : 1); dy += w * (m ? m.y : 0); ws += w; }
        if (ws > 0) { sx /= ws; sy /= ws; dy /= ws; }
        if (Math.abs(sx - 1) > 1e-4 || Math.abs(sy - 1) > 1e-4 || Math.abs(dy) > 1e-4) {
          const c = (cur.xa + cur.xb) / 2, oy = dy * 0.12 * (cur.xb - cur.xa), KC = K.closed;
          cur.xa = c + (cur.xa - c) * sx; cur.xb = c + (cur.xb - c) * sx;
          for (let i = 0; i < N; i++) { const m = (KC.U[i] + KC.Lo[i]) / 2; cur.U[i] = m + (cur.U[i] - m) * sy + oy; cur.Lo[i] = m + (cur.Lo[i] - m) * sy + oy; }
        }
      }
      // 絵: 口の中が見えるキー（open）と、線だけのキーは、半々に溶かさない（口の中が薄く透けて見える）。
      // 開いたキーの重みが少しでも入ったら、開いたキーの絵にする（線だけの絵は、開く所ですぐ消える）
      const f = sstep(0.03, 0.2, wo);
      for (const nm of names) { const q = K[nm]; q.wi = q.open ? (wo > 1e-4 ? (W[nm] / wo) * f : 0) : (wl > 1e-4 ? (W[nm] / wl) * (1 - f) : 0); }
      if (wl <= 1e-4 && wo > 1e-4) for (const nm of names) { const q = K[nm]; if (q.open) q.wi = W[nm] / wo; }
      if (wo <= 1e-4) for (const nm of names) { const q = K[nm]; if (!q.open) q.wi = W[nm] / (wl || 1); }
      // 口の中が見えるキーどうしの絵は、重みの大きい方を優先する（model.mouthKeySharp = べき。書かなければ前と同じ = 重みのまま溶かす）。
      // 閉じた口にも歯が見える絵柄（ギザ歯など）では、閉じた口と開いた口の絵を半々に溶かすと、歯が二重に透けて見えた。形（線）は、重みのまま混ぜる
      if (SHARP > 0) {
        let so = 0, sp = 0;
        for (const nm of names) { const q = K[nm]; if (q.open && q.wi > 0) { so += q.wi; sp += Math.pow(q.wi, SHARP); } }
        if (sp > 0) for (const nm of names) { const q = K[nm]; if (q.open && q.wi > 0) q.wi = so * Math.pow(q.wi, SHARP) / sp; }
      }
    };
    // 口の横曲げ（km.skew。− 画面左 / + 画面右。avatar.js の mouthSkew）: 口を、片側へ寄せて傾ける。寄せた側の口角が上がり、反対側は少し詰まる。
    // 回す中心は、閉じた口のまん中の線の高さ。大きさは、閉じた口の幅の半分（HW0）を基準にする。model.json の mouthSkew で、キャラごとに変えられる。
    // 値 1 で、傾き 6 度・寄せ 0.18・口角の上がり 0.06・反対側の詰まり 7%（これより強いと、口が曲がりすぎて見えた。動かして見て決めた上限）。
    // 得意な側（side）: 口の絵が、もともと片側へ傾いているキャラは、その側へ曲げると自然で、逆へ曲げると、同じ量でも曲がりすぎに見える
    // （チワ: 開いた口は、どれも右の口角が 7〜11 画素 高く、牙も右）。開いた口のキーの、左右の口角の高さの差から、得意な側を決め、
    // 逆の側は weak 倍に弱める。差が小さいキャラは、左右とも同じ
    const SKW = Object.assign({ ang: 6, shift: 0.18, lift: 0.06, narrow: 0.072, weak: 0.5 }, model.mouthSkew || {});
    const HW0 = Math.max((K.closed.xb - K.closed.xa) / 2, 1);
    let MY0 = 0; for (let i = 0; i < N; i++) MY0 += (K.closed.U[i] + K.closed.Lo[i]) / 2; MY0 /= N;
    if (typeof SKW.side !== 'number') {
      let dsum = 0, dn = 0;
      for (const nm of names) {
        const q = K[nm]; if (!q.open) continue;
        const e = Math.max(1, Math.floor(q.N / 12)); let yl = 0, yr = 0;
        for (let i = 0; i < e; i++) { yl += (q.U[i] + q.Lo[i]) / 2; yr += (q.U[q.N - 1 - i] + q.Lo[q.N - 1 - i]) / 2; }
        dsum += (yl - yr) / e; dn++;
      }
      const bias = dn ? dsum / dn : 0;             // ＋なら、右の口角が高い
      SKW.side = Math.abs(bias) > 2.5 ? Math.sign(bias) : 0;
    }
    km.skewSide = SKW.side;
    const place = (q) => {
      const m = q.mesh, d = m.pos;
      const s0 = clamp(km.skew || 0, -1, 1), sg = s0 < 0 ? -1 : 1, s = s0 * (SKW.side && sg !== SKW.side ? SKW.weak : 1), as = Math.abs(s), cxm = (cur.xa + cur.xb) / 2;
      const ang = -s * SKW.ang * Math.PI / 180, ca = Math.cos(ang), sa = Math.sin(ang);
      for (let c = 0; c < q.cols; c++) {
        const u = clamp(q.uu[c], 0, 1), f = u * (N - 1), i0 = Math.min(Math.floor(f), N - 2), t = f - i0;
        const x = q.uu[c] < 0 ? cur.xa - PADX : q.uu[c] > 1 ? cur.xb + PADX : cur.xa + (cur.xb - cur.xa) * u;
        const Uy = lerp(cur.U[i0], cur.U[i0 + 1], t), Ly = Math.max(lerp(cur.Lo[i0], cur.Lo[i0 + 1], t), Uy + 1), sw = Math.min(STROKE, (Ly - Uy) / 2);
        const ys = [Uy - PADY, Uy, Uy + sw, (Uy + Ly) / 2, Ly - sw, Ly, Ly + PADY];
        const ux = (x - cxm) / HW0, near = clamp(ux * sg, 0, 1.3), far = clamp(-ux * sg, 0, 1);
        for (let r = 0; r < MR; r++) {
          if (as > 1e-4) {
            const lx = (x - cxm) * (1 - SKW.narrow * as * far), ly = ys[r] - MY0 - SKW.lift * as * HW0 * near * near;
            group.apply(cxm + lx * ca - ly * sa + s * SKW.shift * HW0, MY0 + lx * sa + ly * ca, out);
          } else
          group.apply(x, ys[r], out);
          const v = c * MR + r;
          d[v * 2] = out[0]; d[v * 2 + 1] = out[1];
        }
      }
      gl.bindBuffer(gl.ARRAY_BUFFER, m.pb); gl.bufferSubData(gl.ARRAY_BUFFER, 0, d);
    };
    km.draw = () => { for (const nm of names) { const q = K[nm]; if (q.wi > 0.004) { place(q); drawRaw(q.mesh, q.tex, q.wi); } } };
    return km;
  }

  return { makeKeyEye, makeKeyMouth };
}
