// レイヤーごとの動かし方（目・眉・肌・体の部品、硬い小物の板、髪飾りの目と脚の屈伸の読み込み、classify）。avatar.js から分けた（Unlimited のリファクタリングの段階 1。中身は変えていない）。
// env: avatar.js の値と関数（CLUMPS・CLUMP_DEF・DEG・EDGE_BAND・EYE_L・EYE_R・FACE・FIT_Z・HAIR_SHELL・HAT_SWAY・HX・JS_V・LAYERS・NECK_COMPLETE・NONE・PHYS_BY_LAYER・PIV・R0・SHELL・SKIN・ST・SWAY・TAU・TILT_Y0・USER・bangsGroup・body・bodyT・brows・byName・clamp・clumpPart・clumpPose・crownZ・cur・diffW・eyeTune・eyes・hairPart・hairPose・headDome・headPose・lerp・makeGroup・model・one・physPart・pitchY・pose・q・sstep・surfMap・swayByLayer・tmp）、そのときの値（getter）: F・mouse
export async function setupParts(env) {
  const { CLUMPS, CLUMP_DEF, DEG, EDGE_BAND, EYE_L, EYE_R, FACE, FIT_Z, HAIR_SHELL, HAT_SWAY, HX, JS_V, LAYERS, NECK_COMPLETE, NONE, PHYS_BY_LAYER, PIV, R0, SHELL, SKIN, ST, SWAY, TAU, TILT_Y0, USER, bangsGroup, body, bodyT, brows, byName, clamp, clumpPart, clumpPose, crownZ, cur, diffW, eyeTune, eyes, hairPart, hairPose, headDome, headPose, lerp, makeGroup, model, one, physPart, pitchY, pose, q, sstep, surfMap, swayByLayer, tmp } = env;
  function eyePart(L, key) {
    const e = eyes[key], sel = key === 'R' ? EYE_R : EYE_L, n = L.name;
    const isIris = /瞳ベース|瞳孔|^ハイライト|ハート|しいたけ|ぐるぐる|闇/.test(n);
    const p = { cell: 12, sel1: FACE, sel2: NONE };
    if (isIris) {
      p.sel2 = sel;
      const hl = /^ハイライト/.test(n) ? 0.8 : 1;   // ハイライトは少しだけ遅れて動く（瞳に奥行きが出る）
      // 瞳の中心まわりに伸び縮みさせる。全体を少し（ふちごと）、まん中ほど大きく（レンズ。ふちは動かさず、中の模様と光だけがふくらむ）
      p.cell = 8;
      const isHl = /^ハイライト/.test(n);
      // model.hlFollow（瞳の光を、瞳の絵から別のレイヤーに取り出したモデル。build2.py の iris_hl_split）: 光の上の端が、
      // 今の上まぶたの線（白目の上のふち e.Ut）より上に来たら、そのぶん光を下へ押し下げる。にこ（笑って細めた目）・ウインクで、
      // 光がまぶたに隠れて目が怖く見えないように。書かなければ 0 = 前と同じ
      const hf = isHl && typeof model.hlFollow === 'number' ? model.hlFollow : 0;
      const hTop = L.y, hX = L.x + L.w / 2;
      p.deform = (x, y, out) => {
        const j = e.jig, k = isHl ? 1.4 : 1;   // ハイライトは少し大きくゆれる
        const dx = x - e.cx, dy = y - e.cy;
        const r2 = (dx * dx) / (e.lrx * e.lrx) + (dy * dy) / (e.lry * e.lry);
        const m = r2 < 1 ? Math.pow(1 - r2, 2.2) : 0;
        const P = eyeTune.puru * USER.puru, Lm = eyeTune.lens * USER.puru * m * 4;
        const sx = 1 + P * j.px * (0.15 + Lm * 0.32) + eyeTune.shimmer * USER.puru * 4 * m * j.sh;
        const sy = 1 + P * j.py * (0.15 + Lm * 0.28) - eyeTune.shimmer * USER.puru * 4 * m * j.sh * 0.45;
        const ik = 1 + 0.2 * (env.F.irisSize || 0);   // 表情の「瞳の大きさ」（見開きで小さく）
        const px = e.cx + dx * sx * ik + j.jx * k, py = e.cy + dy * sy * ik + j.jy * k;
        let push = 0;
        if (hf > 0) {
          const d0 = j.jy * k + e.gy * 13 * hl + (1 - Math.min(e.open, 1)) * 10;   // 光の上の端の、今のずれ（瞳と一緒に動く分）
          const i = clamp(Math.round(hX - e.xa), 0, e.n - 1);
          push = hf * Math.max(0, e.Ut[i] + 3 - (hTop + d0));
        }
        e.group.apply(px + e.gx * 20 * hl, py + e.gy * 13 * hl + (1 - Math.min(e.open, 1)) * 10 + push, out);
      };
      if (n.startsWith('瞳孔')) p.alpha = () => 1 - Math.max(diffW['ハート'] || 0, diffW['しいたけ'] || 0, diffW['ぐるぐる'] || 0);
    } else {
      if (/^(アイライン線|アイラインハイライト|まつげ|二重)/.test(n)) {
        if (!n.startsWith('二重')) p.lashFree = true;
        const follow = n.startsWith('二重') ? 0.62 : 1;
        p.deform = (x, y, out) => e.group.apply(e.lashX(x), y + e.lineDy(x) * follow, out);
      } else p.deform = (x, y, out) => e.group.apply(x, y + e.lidDy(x, y), out);
      if (n.startsWith('白目影')) p.sel2 = sel;
      if (n.startsWith('アイラインハイライト')) p.alpha = () => sstep(0.55, 0.9, e.open);
      if (/下まつげ|くま/.test(n)) p.alpha = () => sstep(0.3, 1, e.lowOpen) * (1 - e.smile * 0.6);
      // 奥を向いた側の目は幅が詰まるので、閉じたときは目尻のはね（外側のまつげ）を薄くする。重なって黒い塊に見えるのを防ぐ
      if (/^まつげ2|^アイライン下/.test(n)) {
        const side = key === 'R' ? -1 : 1;
        p.alpha = () => 1 - sstep(0.25, 0.5, pose.sinY * side) * sstep(0.3, 0.8, e.close);
      }
      if (n.startsWith('白目')) { const a0 = p.alpha || one; p.alpha = () => a0() * (e.ke ? sstep(0.05, 0.16, e.ke.apert) : sstep(0.01, 0.08, e.open)); }
    }
    return p;
  }
  const BROW_AMP = typeof model.browAmp === 'number' ? model.browAmp : 16;
  // 眉間寄せ（F.browPinch）の大きさ: model.json の browTune.pinchX（横、画素）・pinchY（眉頭の先の沈み、画素）。書かなければ 14・7
  const BROW_TUNE = model.browTune && typeof model.browTune === 'object' ? model.browTune : {};
  const PINCH_X = typeof BROW_TUNE.pinchX === 'number' ? BROW_TUNE.pinchX : 14, PINCH_Y = typeof BROW_TUNE.pinchY === 'number' ? BROW_TUNE.pinchY : 7;
  function browPart(L, key) {
    const g = brows[key], side = key === 'R' ? 1 : -1;
    return {
      cell: 14,
      deform: (x, y, out) => {
        const a = env.F.browAngle * side * 0.3, lx = x - g.ax, ly = y - g.ay;
        const ca = Math.cos(a), sa = Math.sin(a);
        const bend = env.F.browForm ? -env.F.browForm * 11 * (1 - Math.min(1, (lx / (0.5 * L.w)) ** 2)) : 0;   // まん中が上がる（+）・下がる（−）
        // 眉間寄せ（F.browPinch が 0 なら、しない = 前と同じ）: 眉頭の側ほど眉間へ寄せ、眉頭の先だけ少し沈める（眉尻の側は横棒のまま）。
        // R は画面左の眉で、眉頭は右（lx > 0）。L は画面右の眉で、眉頭は左（lx < 0）。lx * side > 0 が眉頭の側
        let px = 0, py = 0;
        if (env.F.browPinch) {
          const tIn = Math.max(0, Math.min(1, (lx * side) / (0.5 * L.w)));   // 0: まん中〜眉尻、1: 眉頭の先
          px = env.F.browPinch * side * PINCH_X * (0.35 + 0.65 * tIn);
          py = env.F.browPinch * PINCH_Y * Math.pow(tIn, 1.5);
        }
        g.apply(g.ax + lx * ca - ly * sa + px, g.ay + lx * sa + ly * ca - env.F.browY * BROW_AMP + bend + py, out);
      },
    };
  }
  // 肌に貼りついているもの（頬の赤み・影など）。輪郭そのもの（輪郭ベース・輪郭線）は SKIN、塗りは SHADE を使う
  const SHADE = Object.assign({}, SKIN, { Z0P: (y) => 0.85 * SKIN.Zc(y), Z0D: null });
  function skinPart(sel) {
    const S = sel === FACE ? SHADE : SKIN;
    return { cell: 28, sel1: sel || NONE, deform: (x, y, out) => { surfMap(S, x, y, out); headPose(out); } };
  }
  function groupPart(g, cell) {
    return { cell, group: g, deform: (x, y, out) => g.apply(x, y, out) };
  }
  // 鼻: 基準は鼻の絵の左右のまん中（鼻すじ）。横を向くと、向いた側の半分（鼻の向こう側の面）が詰まり、手前の面が広がる
  const noseL = LAYERS.find((L) => L.path === '頭/顔/鼻');
  // model.noseAxis: 鼻すじの x。数 1 つか、[左を向くとき, 右を向くとき]。書かなければ、顔のまん中の線を鼻の絵の中へ寄せた所
  // （鼻の絵が、まん中の線より右にあると、絵の左の端になる。そういう絵で右を向くと、鼻の全部が「向いた側の半分」として詰まり、線になって消えた）
  const NA_ = model.noseAxis, noseAx0 = noseL ? clamp(HX, noseL.x, noseL.x + noseL.w) : HX;
  const nose = makeGroup(1500, 940, 1.25 * R0, 0, 0, { lead: 0.1, asym: 1.85, aw: 8, fit: [FIT_Z, FIT_Z],
    px: Array.isArray(NA_) ? NA_[0] : typeof NA_ === 'number' ? NA_ : noseAx0, pxR: Array.isArray(NA_) ? NA_[1] : undefined });
  const cheeks = [makeGroup(1325, 952, SKIN, 0.4), makeGroup(1675, 952, SKIN, 0.4)];
  const pin = makeGroup(1840, 535, SHELL.bangs, 0.5);
  const tmp2 = [0, 0];
  function bodyPart(L) {
    // 体のパーツは、体の動きのまま（揺らす物は extras.physics に書く。前は、kurage02 の胸の「リボン1・リボン2」を名前で見つけて揺らしていた）
    return { cell: 60, deform: bodyT };
  }

  // 耳（ピアスの板も、付け根で同じ動きを使う）
  function earDeform(x, y, out) {
    const sgn = x < HX ? -1 : 1, Rf = SKIN.R(y) + EDGE_BAND, xe = HX + sgn * Rf;
    surfMap(SKIN, xe, y, tmp2);                       // その高さでの顔の端の行き先
    const tl = ST.tiltT * (y - TILT_Y0);                 // 斜めのときの傾きのぶんは、耳の全体に、そのまま足す（先だけ残さない）
    const D = tmp2[0] - xe - tl, as = Math.abs(pose.sinY);
    if (sgn * pose.sinY > 0) out[0] = x + D - sgn * 150 * clamp(as / 0.42, 0, 1) + tl;            // 奥側: 顔の裏へ
    else out[0] = x + D * lerp(1, 0.25, clamp((Math.abs(x - HX) - Rf) / 80, 0, 1)) + tl;         // 手前側: 付け根はついていき、先は残る
    out[1] = pitchY(y, -0.79 * R0 * pose.cosY);      // 耳は軸より後ろ。上を向くと下がり、下を向いても動かない
    headPose(out);
  }
  // ---- 硬い小物（ヘアピン・ヘッドホン・アンテナ・ピアスなど）: 1 枚の「固い板」として動かす --------------------
  // 付いている点（anchor）で、下にある物（留めている髪の房・頭の髪の面・耳・頭の横）と同じ計算をして、その点の位置と、
  // まわりの小さな動き（回り・縮み。12 画素ずらした 2 点の行き先から取る）を出し、小物の全体には、その一次の変換だけを掛ける。
  // 点ごとに面へ沿わせないので、形は曲がらない（直線は直線のまま）。前は、ヘアピンの全部を、別の場所（kurage02 の髪飾りの位置）の
  // 1 つの基準点で動かしていて、左右のピンが髪とずれた。ヘッドホンは顔の面に点ごとに沿わせていて、形がゆがんだ
  //   spec = { anchor: [x, y]（モデルの座標）, follow: 房の名前（その房が揺れると、一緒に動く。組み立ての道具が、付いている点を覆う房を選ぶ）,
  //            surf: 'hair'（頭の髪の面。既定）| 'skin'（顔の面）| 'ear'（耳）| 'side'（頭の横から外へ出た物）, z, zx（'side' だけ） }
  //   'crown': 'side' と同じ。上下を向いたときだけ、頭のてっぺんのふちと一緒に動く（model.headRound のモデルの、頭の上の耳。headRound が無ければ 'side' と同じ）
  //   'dome': 後頭部の丸み（headRound の dome）。奥行き z の点として、上下にも、そのまま回す（下を向くと、上へ出る）
  //   'side': 奥行き z（顔の半幅の割合）の点として回し、横を向くと、向いた側へは細く、反対側へは広く見せる（zx。makeGroup と同じ）
  //   stand: true（上へ伸びる毛 sprout は、書かなければ true。ほかは false = 前と同じ）: 面から立っている物。位置は、付いている点と同じに動かし、
  //          向きは、頭のかしげだけを写す（面の縮みは写さない）。面に寝ている物（ヘアピン）は、面と一緒に縮むが、面から立つ毛は、縮まない。
  //          写すと、右を向いたときだけ幅が 1 割 狭くなり（左では狭くならない）、下を向くと高さが 6% 縮んだ
  const FRAME_H = 12;
  function makeFrame(spec, ax0, ay0, standDef = false) {
    const ax = spec.anchor ? spec.anchor[0] : ax0, ay = spec.anchor ? spec.anchor[1] : ay0;
    const stand = typeof spec.stand === 'boolean' ? spec.stand : standDef;
    const f = { ax, ay, stamp: -1, p: [0, 0], J: [1, 0, 0, 1] }, o0 = [0, 0], o1 = [0, 0], o2 = [0, 0];
    let Fd = null, g = null;
    const resolve = () => {
      if (spec.follow && CLUMP_DEF[spec.follow]) Fd = CLUMP_DEF[spec.follow];
      else if (spec.surf === 'skin') Fd = (x, y, o) => { surfMap(SKIN, x, y, o); headPose(o); };
      else if (spec.surf === 'ear') Fd = earDeform;
      else if (spec.surf === 'side' || spec.surf === 'crown' || spec.surf === 'dome') { g = makeGroup(ax, ay, (typeof spec.z === 'number' ? spec.z : 0.3) * R0, typeof spec.zx === 'number' ? spec.zx : 1, 0, spec.surf === 'dome' ? { pitchZ: () => spec.z * R0 } : spec.surf === 'crown' && crownZ ? { pitchZ: () => crownZ(ay) } : undefined); Fd = (x, y, o) => g.apply(x, y, o); }
      else if (CLUMPS) Fd = (x, y, o) => { surfMap(SHELL.clumpFront, x, y, o); clumpPose(x, y, o); };
      else Fd = (x, y, o) => { surfMap(SHELL.bangs, x, y, o); hairPose(x, y, o); };
    };
    f.update = () => {
      if (f.stamp === ST.frameT) return;
      f.stamp = ST.frameT;
      if (!Fd) resolve();
      if (g) g.update();
      if (stand) {
        Fd(ax, ay, o0);
        f.p[0] = o0[0]; f.p[1] = o0[1];
        const a = Math.atan2(pose.sr, pose.cr), ca = Math.cos(a), sa = Math.sin(a);
        f.J[0] = ca; f.J[1] = -sa; f.J[2] = sa; f.J[3] = ca;
        return;
      }
      Fd(ax, ay, o0); Fd(ax + FRAME_H, ay, o1); Fd(ax, ay + FRAME_H, o2);
      f.p[0] = o0[0]; f.p[1] = o0[1];
      f.J[0] = (o1[0] - o0[0]) / FRAME_H; f.J[1] = (o2[0] - o0[0]) / FRAME_H;
      f.J[2] = (o1[1] - o0[1]) / FRAME_H; f.J[3] = (o2[1] - o0[1]) / FRAME_H;
    };
    f.apply = (x, y, out) => {
      f.update();
      const lx = x - ax, ly = y - ay;
      out[0] = f.p[0] + f.J[0] * lx + f.J[1] * ly; out[1] = f.p[1] + f.J[2] * lx + f.J[3] * ly;
    };
    return f;
  }

  // 髪飾りの板（model.json の rigidPins[レイヤーの名前]）。同じ飾りに付いた揺れ物（リボン・鎖）は、spec.frame.pin で、この板に乗る
  // （花と、リボン・鎖が、別々の基準点で動くと、留めている髪が揺れたとき・横を向いたとき、つなぎ目がずれる）
  const PIN_FRAMES = {};
  // ---- ピンの飾りの目（model.pinEyes。書かなければ、何もしない）は pin_eyes.js
  const { PIN_EYE_BY_LAYER, PIN_EYE_BY_PIN, pinTwitch, pinEyePart, stepPinEyes } = (await import('./pin_eyes.js?v=' + JS_V)).setupPinEyes({
    model, q, clamp, lerp, sstep, DEG, TAU, pinFrame: (n) => pinFrame(n),
    get mode() { return ST.mode; }, get exprName() { return ST.exprName; }, get mouse() { return env.mouse; }, get cur() { return cur; },
  });

  function pinFrame(n) {
    const sp = model.rigidPins && model.rigidPins[n], L = byName[n];
    if (!sp || !L) return null;
    return PIN_FRAMES[n] || (PIN_FRAMES[n] = makeFrame(sp, L.x + L.w / 2, L.y + L.h / 2));
  }

  // 目と同じ動きにするレイヤー（目のすぐ下の、涙・汗の粒や、ほほの斜線）。目は、顔の中で、肌の面とは別に動く
  // （下を向くと下へ滑る・横を向くと、あご先に合わせて余分に動く）。1 枚に左右の目のぶんが入っているので、顔のまん中で、左右の目の動きを切り替える
  function eyeFollowPart(sel) {
    const gR = eyes.R.group, gL = eyes.L.group, oa = [0, 0], ob = [0, 0];
    return { cell: 20, sel1: sel, deform: (x, y, out) => {
      const w = sstep(HX - 50, HX + 50, x);
      gR.apply(x, y, oa); gL.apply(x, y, ob);
      out[0] = lerp(oa[0], ob[0], w); out[1] = lerp(oa[1], ob[1], w);
    } };
  }
  // 脚の屈伸（model.legIK。書かなければ、脚は体の動き bodyT のまま）は rig_leg.js
  const { LEG_PART, legPart } = (await import('./rig_leg.js?v=' + JS_V)).setupLegIK({
    model, clamp, lerp, bodyT: (x, y, o) => bodyT(x, y, o), get frameT() { return ST.frameT; }, get body() { return body; },
  });
  function classify(L) {
    const n = L.name, path = L.path;
    if (LEG_PART[n]) return legPart(L, LEG_PART[n]);
    if (PHYS_BY_LAYER[n]) return physPart(L, PHYS_BY_LAYER[n]);
    // model.json の eyeAttach（レイヤーの名前の一覧。書かなければ、無し = 前と同じ）: 肌の絵から分けた、目のすぐ下の印（ほほの斜線・点）。
    // 肌の絵に入れたままだと、下を向くと、目が印の上へ滑って隠れ、上を向くと、印が口の横まで取り残される。顔の輪郭の内側だけに描く
    if ((model.eyeAttach || []).includes(n)) return eyeFollowPart(FACE);
    // ピンごとに分けた髪飾り（model.json の rigidPins。組み立ての道具の pin_split）: 1 本ずつ、留めている房に付いた固い板として動かす
    if (PIN_EYE_BY_LAYER[n]) return pinEyePart(PIN_EYE_BY_LAYER[n]);
    if (model.rigidPins && model.rigidPins[n]) {
      const f = pinFrame(n), pe = PIN_EYE_BY_PIN[n];
      if (pe) return { cell: 40, deform: (x, y, out) => { f.apply(x, y, out); pinTwitch(pe, f, out); } };   // ピンの飾りの目（model.pinEyes）: 小さな「ぴくっ」
      return { cell: 40, deform: (x, y, out) => f.apply(x, y, out) };
    }
    // 描いてある後ろ髪の、上の部分だけを、後頭部の丸みとして動かす（headRound の domeMix）。下は、もとの後ろ髪の動きのまま
    if (headDome && headDome.mix && n === headDome.dome) {
      const p = CLUMPS && CLUMPS[n] ? clumpPart(L, CLUMPS[n]) : hairPart(L, null, HAIR_SHELL[n] || SHELL.back2, 560, L.y + L.h - 560);
      const f = makeFrame({ surf: 'dome', z: headDome.z, anchor: [HX, headDome.cy], stand: true }), base = p.deform, [y0, y1] = headDome.mix, o = [0, 0];
      return Object.assign(p, { deform: (x, y, out) => {
        base(x, y, out);
        const w = 1 - sstep(y0, y1, y);
        if (w > 0) { f.apply(x, y, o); out[0] = lerp(out[0], o[0], w); out[1] = lerp(out[1], o[1], w); }
      } });
    }
    if (CLUMPS && CLUMPS[n]) return clumpPart(L, CLUMPS[n]);
    if (headDome && n === headDome.dome) { const f = makeFrame({ surf: 'dome', z: headDome.z, anchor: [HX, headDome.cy], stand: true }); return { cell: 80, deform: (x, y, out) => f.apply(x, y, out) }; }
    // てっぺんの線: もとの髪（cap）から分けた物なので、もとの髪と同じ場所・同じ揺れで動かす
    if (headDome && n === headDome.line) { const C = byName[headDome.cap] || L; return Object.assign(hairPart(C, bangsGroup(C.name), CLUMPS ? SHELL.clumpFront : SHELL.bangs, C.y, C.h, 1, headDome.hold), { alpha: headDome.lineA }); }
    if (path === '結び髪') {
      const grp = n === '下髪' ? 'tail' : n === 'アホ毛' ? 'ahoge' : null;
      return hairPart(L, grp, HAIR_SHELL[n], L.y + (n === 'アホ毛' ? L.h : 0), n === 'アホ毛' ? -L.h : L.h);
    }
    if (path === '後ろ髪') {
      // 後頭部と、model.json の hairRigid に名前のあるレイヤー（後ろ髪の下地など）は、頭に付けたまま動かす（ばねで揺らさない）
      // 房のモデルでは、房のほかの後ろ髪（後頭部・下地）は、頭に付けたまま
      const rigid = n === '後頭部' || !!CLUMPS || (model.hairRigid || []).includes(n);
      // 毛束のモデルでは、後頭部も、毛束・下地と同じ奥行きにする（振り向いたとき、後頭部だけずれないように）
      return hairPart(L, rigid ? null : 'back', (CLUMPS && n === '後頭部' ? SHELL.clumpBack : HAIR_SHELL[n]) || SHELL.back2, 560, L.y + L.h - 560);
    }
    if (n === '首') {
      return { cell: 40, deform: (x0, y, out) => {
        // あごの裏に隠れている上の端は、内側へすぼめておく（あごが動いたとき、切り口の角がのぞかないように）
        // 首を上まで描いてあるモデル（model.json の neck.complete）では、すぼめない・顔と一緒に動かさない。
        // すぼめると顔を上げたとき細く見え、顔と一緒に動かすと横を向いたとき首の上だけずれる
        const x = NECK_COMPLETE ? x0 : 1500 + (x0 - 1500) * lerp(0.3, 1, sstep(985, 1130, y));
        bodyT(x, y, out);
        const w = (1 - sstep(1060, 1300, y)) * 0.55;
        if (w > 0) {
          const rx = x - PIV[0], ry = y - PIV[1];
          tmp[0] = PIV[0] + rx * pose.cr - ry * pose.sr + pose.ox;
          tmp[1] = PIV[1] + rx * pose.sr + ry * pose.cr + pose.oy;
          out[0] = lerp(out[0], tmp[0], w); out[1] = lerp(out[1], tmp[1], w);
        }
        // いちばん上（あごの裏に隠れている部分）は顔と一緒に動かす。あごが動いたとき、首の上の切り口がのぞかないように
        const hide = NECK_COMPLETE ? 0 : 1 - sstep(985, 1045, y);
        if (hide > 0) { surfMap(SKIN, x, y, tmp2); headPose(tmp2); out[0] = lerp(out[0], tmp2[0], hide); out[1] = lerp(out[1], tmp2[1], hide); }
      } };
    }
    if (path.startsWith('カーディガン') || path.startsWith('上半身')) return bodyPart(L);
    if (path === '頭/耳') return { cell: 24, deform: earDeform };
    if (path === '頭/顔/輪郭/前髪影' && n.startsWith('前髪影_')) {
      // 房ごとに分けた前髪の影（前髪影_<房の名前>。char.json の bang_shadow の split）: 影を落としている房と、同じ曲げ方で動かす。
      // 房が離れても、影は、その房の下にだけ付いていく（1 枚の影は、1 つのばねで板のように動き、房のすき間から肌に出てきた）
      const cn = n.slice(4);
      return { cell: 24, sel1: FACE, deform: (x, y, out) => {
        const d = CLUMP_DEF[cn];
        if (d) d(x, y, out); else { surfMap(SHELL.bangs, x, y, out); headPose(out); }
      } };
    }
    if (path === '頭/顔/輪郭/前髪影') {
      // 前髪の影は、落ちている先は肌だが、動きは前髪についていく
      const src = byName[n.replace('影', '')] || L, root = src.y, len = src.h;
      let s = SWAY[bangsGroup(n)];
      return { cell: 40, sel1: FACE, deform: (x, y, out) => {
        s = swayByLayer[src.name] || s;   // 影は、元の前髪と同じばねで動かす
        const t = clamp((y - root) / len, 0, 1);
        const sx = x + len * (s.phi * 0.7 * Math.pow(t, 1.6) + s.phi2 * 0.5 * t * t * t);
        surfMap(SHELL.bangs, sx, y, out); headPose(out);
      } };
    }
    if (path === '頭/顔/輪郭') {
      const isLine = n === '輪郭線';
      const p = skinPart(n === '輪郭ベース' || isLine ? NONE : FACE);
      p.cell = isLine ? 20 : 24;
      const S = n === '頬' ? SHADE : SKIN;   // 顔影は輪郭の形に沿った影なので輪郭と同じ動き。頬の赤みだけ平らに上下させる
      p.deform = (x, y, out) => {
        surfMap(S, x, y, out);
        headPose(out);
      };
      return p;
    }
    if (path === '頭/顔/鼻') return groupPart(nose, 6);
    if (n === 'ほくろ') { const p = groupPart(eyes.L.group, 20); p.sel1 = FACE; return p; }
    if (n === '頬斜線') return { cell: 24, sel1: FACE, deform: (x, y, out) => cheeks[x < HX ? 0 : 1].apply(x, y, out) };
    if (path === '頭/顔') return skinPart(NONE);
    if (path.startsWith('頭/顔/瞳R')) return eyePart(L, 'R');
    if (path.startsWith('頭/顔/瞳L')) return eyePart(L, 'L');
    if (path === '頭/顔/眉毛') return browPart(L, n.endsWith('R') ? 'R' : 'L');
    // model.json の hairRigid に名前のあるレイヤー（編み込みなど）は、頭に付けたまま動かす（ばねで揺らさない）
    if (path === '頭/前髪') return hairPart(L, (model.hairRigid || []).includes(n) ? null : bangsGroup(n), CLUMPS ? SHELL.clumpFront : SHELL.bangs, L.y, L.h, 1, headDome && n === headDome.cap ? headDome.hold : null);
    // model.json の pinAttach が "skin" なら、髪飾りを、頭の面に沿って点ごとに動かす（頭の左右の上に 2 つある結び目のリボンなど。
    // 前髪の上のヘアピン用の pin は、奥行きが前髪と同じで、1 つの塊として動くので、頭の横の飾りは、横を向くと内側へ動きすぎる）。書かなければ前と同じ
    if (path === '頭/ピン留め') return model.pinAttach === 'skin' ? { cell: 30, deform: (x, y, out) => { surfMap(SKIN, x, y, out); headPose(out); } } : groupPart(pin, 30);
    if (path === '頭/帽子') return hairPart(L, 'bangs', SHELL.hat, L.y, L.h, HAT_SWAY);
    if (path.startsWith('表情差分')) {
      const key = n.replace(/[RL]$/, '');
      let p;
      if (/ハート|しいたけ|ぐるぐる|闇/.test(n)) p = eyePart(L, L.x + L.w / 2 < HX ? 'R' : 'L');
      else if ((model.diffAttach || {})[key] === 'eye') {
        // model.json の diffAttach: {"涙": "eye"} のように書いた差分は、目と同じ動きにする（書かなければ、肌の面に貼る = 前と同じ）。
        // 目のすぐ下に描いた涙・汗の粒を、肌の面に貼ったままにすると、斜め下で、粒が瞳の上に重なる（eyeFollowPart）
        p = eyeFollowPart(NONE);
      }
      else p = skinPart(/汗|涙/.test(n) ? NONE : FACE);
      const a0 = p.alpha || one;
      p.alpha = key === '赤面' ? () => a0() * Math.max(diffW[key] || 0, env.F.cheek || 0) : () => a0() * (diffW[key] || 0);
      p.diff = key;
      return p;
    }
    return null;
  }
  return { cheeks, classify, makeFrame, nose, pin, pinFrame, stepPinEyes };
}
