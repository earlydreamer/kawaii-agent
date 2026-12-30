// 描画（配置の変更・コマごとの姿勢の計算・描く）。avatar.js から分けた（Unlimited のリファクタリングの段階 1。中身は変えていない）。
// env: avatar.js の値と関数（$・BODY_BOTTOM・BODY_FEET・BODY_Y・DEG・EYE_L・EYE_R・FACE・HIP_STATIC・JAW_K・MODEL_NAME・NONE・PARAMS・PIV・POSE（pose.js）・ST・TAU・TILT_K・U・USER・MSC（motionScale の倍率）・VIEW・body・bodyT・brows・cheeks・clamp・cur・drawRaw・draws・ex・eyes・gl・keyMouth・keyMouthStep・lerp・makeLayer・maskFbo・maskTex・model・mouth・nose・pFace・pWhiteL・pWhiteR・parts・pin・pose・q・setBlend・setMask・stepSway・tmp・tune・uploadPos・urlView（URL の cx・cy・zoom を、この画面の配置として使うか。ペアのときは使わない）・view）
// 返す物: F・render・setPlace（配置の操作の相手を差し替える）・setCrop（見えない所の計算を省く）。あとの 2 つは、ペア配信（js/pair/host.js・サブの窓）だけが使う
export function setupRender(env) {
  const { $, BODY_BOTTOM, BODY_FEET, BODY_Y, DEG, EYE_L, EYE_R, FACE, HIP_STATIC, JAW_K, MODEL_NAME, NONE, PARAMS, PIV, POSE, ST, TAU, TILT_K, U, USER, MSC, VIEW, body, bodyT, brows, cheeks, clamp, cur, drawRaw, draws, ex, eyes, gl, keyMouth, keyMouthStep, lerp, makeLayer, maskFbo, maskTex, model, mouth, nose, pFace, pWhiteL, pWhiteR, parts, pin, pose, q, setBlend, setMask, stepSway, tmp, tune, uploadPos, urlView, view } = env;
  const LOC = { place: null, crop: false, drift: 1 };   // このファイルの中だけで使う、そのときの値
  // ---- 配置（位置と大きさ）をマウスで変える ------------------------------------
  //   ドラッグ: 位置を動かす / ホイール: カーソルの場所を中心に大きさを変える / ダブルクリック: 初期の配置に戻す
  // 配置はモデルごとにブラウザへ保存する。URL で cx・cy・zoom を指定したとき（確認用の撮影など）は、保存した配置を使わない
  // 動かす相手は place（v: 動かす枠 { cx, cy, half } / limit(): 上下限 / changed(): 動かしたあと / save(): 保存 / reset(): もとに戻す）。
  // ふだんは、この画面の VIEW。ペア配信のときは、2 体に共通の枠に差し替える（setPlace。js/pair/host.js）
  {
    const VIEW0 = { cx: VIEW.cx, cy: VIEW.cy, half: VIEW.half }, VKEY = MODEL_NAME + '.view.v1';
    const fixedView = urlView && (q.has('cx') || q.has('cy') || q.has('zoom'));
    if (!fixedView) {
      try { const v = JSON.parse(localStorage.getItem(VKEY) || 'null'); if (v && [v.cx, v.cy, v.half].every((n) => typeof n === 'number' && isFinite(n))) Object.assign(VIEW, { cx: v.cx, cy: v.cy, half: clamp(v.half, 60, 6000) }); } catch (e) { /* 保存が使えない環境では初期の配置 */ }
    }
    const saveView = () => { if (!fixedView) try { localStorage.setItem(VKEY, JSON.stringify(VIEW)); } catch (e) { /* 保存できなくても動作は続ける */ } };
    const solo = { v: VIEW, limit: () => { VIEW.half = clamp(VIEW.half, 60, 6000); }, changed: () => {}, save: saveView, reset: () => { Object.assign(VIEW, VIEW0); saveView(); } };
    LOC.setPlace = (p) => { LOC.place = p || solo; };
    LOC.setPlace(null);
    const upp = () => (2 * LOC.place.v.half) / innerHeight;          // 画面の 1 ピクセルが、モデルの座標でいくつか
    let drag = null;
    view.style.cursor = 'grab'; view.style.touchAction = 'none';
    view.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; drag = { x: e.clientX, y: e.clientY }; view.setPointerCapture(e.pointerId); view.style.cursor = 'grabbing'; });
    view.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const k = upp(), P = LOC.place;
      P.v.cx -= (e.clientX - drag.x) * k; P.v.cy -= (e.clientY - drag.y) * k;
      drag.x = e.clientX; drag.y = e.clientY;
      P.limit(); P.changed();
    });
    const end = () => { if (drag) { drag = null; view.style.cursor = 'grab'; LOC.place.save(); } };
    view.addEventListener('pointerup', end); view.addEventListener('pointercancel', end);
    view.addEventListener('wheel', (e) => {
      e.preventDefault();
      const P = LOC.place, v = P.v;
      const k0 = upp(), px = e.clientX - innerWidth / 2, py = e.clientY - innerHeight / 2;
      const wx = v.cx + px * k0, wy = v.cy + py * k0;          // カーソルの下にある、モデルの点
      v.half *= Math.exp(e.deltaY * 0.0012); P.limit();
      const k1 = upp();
      v.cx = wx - px * k1; v.cy = wy - py * k1;
      P.limit(); P.changed();
      P.save();
    }, { passive: false });
    const resetView = () => LOC.place.reset();
    view.addEventListener('dblclick', resetView);
    const rb = $('#viewreset');
    if (rb) rb.addEventListener('click', resetView);
  }
  const F = {};          // 表情プリセットを足し込んだ、最終的なパラメータ
  const smileSide = { R: 1, L: 1 };   // 笑いの目の、片目ずつの効き（台本で、ウインクの開けている方の目を細めないために使う。ふだんは 1）
  const browSp = { x: null, v: 0 };   // まゆのはずみ（tune.browBounce）のばね
  ST.idle = true;       // 呼吸などの自動の動きを入れるか
  ST.showHair = q.get('hair') !== '0';   // 髪を描くか（既定は描く。?hair=0 で髪なし = 顔の確認用）
  { // 古い index.html がブラウザに残っているとチェックボックスが無いので、無くても止まらないようにする
    const box = $('#hair');
    if (box) { box.checked = ST.showHair; box.addEventListener('change', (e) => { ST.showHair = e.target.checked; }); }
  }
  ST.skipDraw = false;  // 確認用の早送り中は、計算だけして描かない
  // 確認用（書かなければ前と同じ）: ?hideLayer=名前,名前*,… のレイヤーを描かない（* は、その名前で始まる物）。
  // verify_model.py が、前髪を揺らしたとき、下地・前髪の影が、どれだけ見えてくるかを、描いた絵と描かない絵の差で数える
  const HIDE = q.list('hideLayer')?.filter(Boolean) ?? null;

  // ---- 見えない所を、計算も描画もしない（ペア配信のときだけ。1 体のときは、前と同じに全部を計算する）
  // 重さのほとんどは、頂点を動かす計算。省くのは 2 つ:
  // 1. 濃さが 0 で、描いていないレイヤー（出していない表情の絵など）
  // 2. 画面より下。上半身だけを映すと、点の多くがここにある。格子を上の行から順に動かし、1 行まるごと画面の下（bot より CROP_ROW 下）へ
  //    出たら、残りの点を CROP_STEP 個に 1 個だけ動かしてみる。どれも bot より CROP_REST 下なら、そこで打ち切る。戻ってくる点があれば、
  //    CROP_SKIP 行進めてから、もう一度試す。
  //    止まっているときの位置 + 余白では決めない（激しく動かすと、余白 300 でも、揺れる服や腕の飾りが、画面の中で消えた）
  // 返す値: 描く行の数（0 なら、そのレイヤーは描かない）
  const CROP_ROW = 120, CROP_REST = 90, CROP_STEP = 8, CROP_SKIP = 6;
  const drawnTwice = new Set(draws.filter((d) => d.alpha).map((d) => d.p));   // 別の濃さで重ねても描く物（眉・てっぺんの線）は、1. の対象にしない
  const unseen = (p) => !drawnTwice.has(p) && p.alpha() * (p.L.hidden && !p.diff ? 0 : 1) * p.L.opacity <= 0.003;   // 下の本描画が飛ばす物と、同じ条件
  function deformAbove(p, bot, o) {
    const m = p.mesh, r = m.rest, d = m.pos, W = m.nx + 1;
    for (let j = 0, next = 0; j <= m.ny; j++) {
      let top = Infinity;
      for (let k = j * W, e = k + W; k < e; k++) { p.deform(r[k * 2], r[k * 2 + 1], o); d[k * 2] = o[0]; d[k * 2 + 1] = o[1]; if (o[1] < top) top = o[1]; }
      if (j < next || top <= bot + CROP_ROW) continue;
      let back = false;
      for (let k = (j + 1) * W; k < m.n; k += CROP_STEP) { p.deform(r[k * 2], r[k * 2 + 1], o); if (o[1] < bot + CROP_REST) { back = true; break; } }
      if (!back) return j;
      next = j + CROP_SKIP;
    }
    return m.ny;
  }
  LOC.setCrop = (on) => { LOC.crop = on; };   // 描く行の数は、毎コマ決め直すので、戻す物は無い

  ST.frameT = 0;   // いま描いているフレームの時刻（ミリ秒）。毛束のそよぎに使う
  function render(time, dt) {
    ST.frameT = time;
    // --- 最終パラメータ ---
    for (const p of PARAMS) F[p.key] = cur[p.key];
    const lookDown = 1 - 0.05 * clamp((-cur.pitch / 25) * tune.downMax / 31, 0, 1);
    F.eyeR *= ex.eyeMul * ex.eyeMulR * lookDown; F.eyeL *= ex.eyeMul * ex.eyeMulL * lookDown;
    ST.eyeRest = ex.eyeMul * lookDown;
    F.eyeSmile = clamp(F.eyeSmile + ex.eyeSmile, 0, 1);
    // まゆは、視線・まばたき・見開きについて動く（上を見ると上がり、まばたきで少し下がり、見開くと上がる）
    const eo = (cur.eyeR + cur.eyeL) / 2;
    // 目の開きについて動くぶん。tune.browBounce が 0 なら、そのまま（前と同じ）。0 より大きければ、ばねで追わせる（閉じると少し遅れて下がり、
    // 開くと行きすぎて上がってから戻る）。動きも少し大きくする
    const eyeLinkT = -0.2 * clamp(1 - eo, 0, 1) + 1.6 * Math.max(eo - 1, 0);
    let eyeLink = eyeLinkT;
    const bb = tune.browBounce;
    if (bb > 0) {
      const tg = eyeLinkT * (1 + 0.5 * Math.min(bb, 1));
      if (browSp.x === null) { browSp.x = tg; browSp.v = 0; }
      if (dt > 1e-5) {
        POSE.spring(browSp, 'x', 'v', tg, TAU * 4.6, bb <= 1 ? lerp(1, 0.42, bb) : lerp(0.42, 0.28, bb - 1), dt);
      }
      eyeLink = browSp.x;
    } else browSp.x = null;
    const browLink = tune.link * (0.22 * Math.max(-F.gazeY, 0) - 0.1 * Math.max(F.gazeY, 0) + eyeLink);
    F.browY = clamp(F.browY + ex.browY + browLink, -1.2, 1.2);
    F.browAngle = clamp(F.browAngle + ex.browAngle, -1.2, 1.2);
    // 眉頭を眉間へ寄せる量（表情の browPinch。PARAMS ではないので、毎フレーム、表情の値から作り直す。書かなければ 0 = 前と同じ）
    F.browPinch = clamp(ex.browPinch || 0, 0, 1.2);
    // model.json の browTune（クール系のキャラ。書かなければ前と同じ）: 眉の角度が minAngle よりハの字の側（−）へ倒れる分を止め、
    // その分を、眉間寄せ（× pinchOnNeg）に変える。表情・カメラ（眉の内側を上げる）・手で動かす値の、どれでもハの字にならない
    const BT = model.browTune && typeof model.browTune === 'object' ? model.browTune : null;
    if (BT && typeof BT.minAngle === 'number' && F.browAngle < BT.minAngle) {
      const over = BT.minAngle - F.browAngle;
      F.browAngle = BT.minAngle;
      if (typeof BT.pinchOnNeg === 'number' && BT.pinchOnNeg > 0) F.browPinch = clamp(F.browPinch + over * BT.pinchOnNeg, 0, 1.2);
    }
    F.browShow = clamp(F.browShow + ex.browShow, 0, 1);
    F.eyeTilt = clamp(F.eyeTilt + ex.eyeTilt, -1, 1); F.eyeJito = clamp(F.eyeJito + ex.eyeJito, 0, 1); F.eyeShut = clamp(F.eyeShut + ex.eyeShut, 0, 1);
    F.irisSize = clamp(F.irisSize + ex.irisSize, -1, 1); F.cheek = clamp(F.cheek + ex.cheek, 0, 1); F.browForm = clamp(F.browForm + ex.browForm, -1.2, 1.2);
    F.mouthOpen = clamp(F.mouthOpen + ex.mouthOpen * (ST.micOn ? 0.3 : 1), 0, 1);
    F.mouthFormBase = F.mouthForm;   // 表情を足す前の口の形（口の幅・大きさ・位置は、こちらで決める）
    F.mouthForm = clamp(F.mouthForm + ex.mouthForm, -1.2, 1.2);   // 表情の切り替わりで、少しだけ行きすぎる
    F.mouthWidth = F.mouthWidth * ex.mouthWidth;
    F.mouthWave = clamp(F.mouthWave + ex.mouthWave, 0, 1);
    F.mouthTongue = clamp(F.mouthTongue + ex.mouthTongue, 0, 1);

    // --- 体と頭の姿勢 ---（ねらいの値・ばねは pose.js。数字は前と同じ）
    const uBody = USER.body * MSC.body;   // 好みの「体」× キャラの倍率（motionScale.body）
    // 呼吸: 吸うのは速く、吐くのはゆっくり（tune.bodyMove。0 で前と同じ、同じ速さの行き来）
    const bm = tune.bodyMove * uBody, bm1 = Math.min(bm, 1), bp = time * 0.0018;
    // 待機中の体のゆれ（呼吸の上下・腰のゆっくりした左右）の強さ。ペア配信の間は、ST.drift（初期値 0）まで、なめらかに弱める。
    // 2 体が、別々の周期で、ふわふわ漂って見えたため。頭の動きにつられる体の動きには、掛けない。書いていなければ 1 = 前と同じ
    const driftT = ST.drift ?? 1;
    LOC.drift = Math.abs(driftT - LOC.drift) < 1e-3 ? driftT : LOC.drift + (driftT - LOC.drift) * (1 - Math.exp(-dt * 4));
    const drift = ST.idle ? LOC.drift : 0;
    const breath = ST.idle ? Math.sin(bp + 0.45 * bm1 * Math.sin(bp)) * drift : 0;
    body.breath = (breath * 0.5 + 0.5) * (1 + 0.25 * bm1) * uBody;
    body.sh = ST.idle ? (breath * 0.5 + 0.5) * 3.2 * bm : 0;
    body.hb = ST.idle ? Math.sin(bp - 0.5 * bm1 + 0.45 * bm1 * Math.sin(bp - 0.5 * bm1)) * uBody * drift : 0;   // 頭は、体より少し遅れて上下する
    // ボディトラッキング（カメラの「体」。input/camera.js の ST.bodyTrack。確認用の ?bt= / __setBodyTrack は ST.bodyTrackTest）。
    // 重み btW が 0 のとき（体を読んでいない・基準を合わせ中・見失った）は、前とまったく同じ式を使う
    const bt = (ST.mode === 'camera' && ST.track && ST.track.body && ST.bodyTrack) || ST.bodyTrackTest || null, btW = bt ? clamp(bt.w, 0, 1) : 0;
    // 体は、頭の動きに少し遅れてついてくる（ばね。少し行きすぎてから落ち着く）。ひねりの上限は、顔で横を向ききったときと同じ（pose.js の bodyTargets）
    const { swayT, rollT, twT } = POSE.bodyTargets(F, bt, btW, bm1, drift, time, uBody, tune.yawMax);
    if (body.sx === null || bm <= 0) { body.sx = swayT; body.rx = rollT; body.tw = twT; body.sv = body.rv = body.tv = 0; }
    else if (dt > 1e-5) {
      POSE.spring(body, 'sx', 'sv', swayT, TAU * 1.5, 0.62, dt);
      POSE.spring(body, 'rx', 'rv', rollT, TAU * 1.5, 0.62, dt);
      POSE.spring(body, 'tw', 'tv', twT, TAU * 1.5, 0.62, dt);
    }
    body.sway = lerp(swayT, body.sx, bm1);
    if (tune.legSway > 0 && BODY_BOTTOM < BODY_FEET) {
      // 腰のゆれ: マウス・顔の向きについていき、待機中は、ゆっくり左右へ（約 4.5 秒で 1 往復）。少し行きすぎてから戻るばね
      const hipT = POSE.hipTarget(F, bt, btW, drift, time, uBody, tune.yawMax, tune.legSway, HIP_STATIC);   // 体を読むときは、重心の移動と体の向きについていく
      if (dt > 1e-5 && dt < 0.5) POSE.spring(body, 'hip', 'hv', hipT, TAU * 1.1, 0.45, dt);
      else { body.hip = hipT; body.hv = 0; }
    } else { body.hip = 0; body.hv = 0; }
    if (BODY_Y && BODY_BOTTOM < BODY_FEET) {
      // 体の上下（model.bodyY。書かなければ動かさない）: 上を向くと浮き、下を向くと沈む（沈むほうを多めに）。左右へ振ると、途中で少し沈む（U 字）。
      // 待機中は、呼吸に合わせて、ふわっと上下する。少し行きすぎてから止まるばね（f・d）
      // pitchScale（既定 25）: 上下の向きが、この角度で、up・down のいっぱいになる。lrRef（既定 260）: 腰の横の速さが、この値で lrDip のいっぱいになる。
      // shakeDip（既定 0）: 頭を左右に振る速さで沈む。nodKick（既定 0）: うなずく（頭を下へ振る）速さで沈み、上へ振ると浮く（こくん → ふわん）
      const pN = clamp(F.pitch / (BODY_Y.pitchScale || 25), -1, 1), pY = pN >= 0 ? -pN * (BODY_Y.up || 0) : -pN * (BODY_Y.down || 0);
      const yv = body.lyaw === undefined || dt <= 1e-5 ? 0 : (F.yaw - body.lyaw) / dt, pv = body.lpitch === undefined || dt <= 1e-5 ? 0 : (F.pitch - body.lpitch) / dt;
      body.lyaw = F.yaw; body.lpitch = F.pitch;
      const dip = (BODY_Y.lrDip || 0) * Math.min(1, Math.abs(body.hv || 0) / (BODY_Y.lrRef || 260)), brY = ST.idle ? -(body.breath - 0.5) * (BODY_Y.breath || 0) * 2 : 0;
      const shake = BODY_Y.shakeDip ? BODY_Y.shakeDip * Math.min(1, Math.abs(yv) / 70) : 0, nod = BODY_Y.nodKick ? BODY_Y.nodKick * clamp(-pv / 70, -1, 1.3) : 0;
      const byF = (pY + Math.max(dip, shake) + nod + brY) * uBody;
      const byT = btW > 0 ? clamp(byF + btW * bt.shiftY * 65 * uBody, -160, 160) : byF;   // 体を読むときは、沈む・伸びるにもついていく
      if (dt > 1e-5 && dt < 0.5) {
        POSE.spring(body, 'by', 'byv', byT, TAU * (BODY_Y.f || 1.65), typeof BODY_Y.d === 'number' ? BODY_Y.d : 0.62, dt);
      } else { body.by = byT; body.byv = 0; }
    }
    // 肩上げ（体を読むときだけ。最大 46px）。ばねで追う。読まなくなって 0 に戻りきったら、ちょうど 0 にする（bodyT0 の肩の処理を飛ばす）
    const { shLT, shRT } = POSE.shoulderTargets(bt, btW, bm1);
    if (btW === 0 && Math.abs(body.shL) < 1e-4 && Math.abs(body.shR) < 1e-4 && Math.abs(body.shLv) < 1e-3 && Math.abs(body.shRv) < 1e-3) body.shL = body.shR = body.shLv = body.shRv = 0;
    else if (dt > 1e-5 && dt < 0.5) {
      POSE.spring(body, 'shL', 'shLv', shLT, TAU * 2.6, 0.78, dt);
      POSE.spring(body, 'shR', 'shRv', shRT, TAU * 2.6, 0.78, dt);
    } else { body.shL = shLT; body.shR = shRT; body.shLv = body.shRv = 0; }
    body.roll = lerp(rollT, body.rx, bm1);
    const yaw = (F.yaw / 30) * tune.yawMax * DEG, pitch = (F.pitch / 25) * (F.pitch > 0 ? tune.upMax : tune.downMax) * DEG,
      roll = (F.roll / 25) * tune.rollMax * DEG + body.roll;
    pose.sinY = Math.sin(yaw); pose.cosY = Math.cos(yaw);
    pose.sinP = Math.sin(pitch); pose.cosP = Math.cos(pitch);
    ST.tiltT = tune.headTilt * TILT_K * pose.sinP * pose.sinY;   // 斜めのときの、顔の中心線の傾き（surfMap・rotMap・makeGroup が使う）
    pose.sr = Math.sin(roll); pose.cr = Math.cos(roll);
    pose.down = clamp((-F.pitch / 25) * tune.downMax / 31, 0, 1);
    bodyT(PIV[0], PIV[1], tmp);
    pose.ox = tmp[0] - PIV[0];
    pose.oy = tmp[1] - PIV[1] + (ST.idle ? body.hb * 1.5 : 0);

    stepSway(dt, time);
    if (ST.skipDraw) return;
    // キーの形の口。顔の面（ほほ・輪郭）より先に決めて、口の開きを、同じコマの顎落ちに使う
    mouth.group.update(); keyMouthStep(dt); keyMouth.update();
    pose.jawDrop = keyMouth.openH * JAW_K;
    // 下まぶたは、口角が上がる・口が大きく開くと、ほおに押されて少し上がる
    eyes.R.lift = eyes.L.lift = tune.link * (0.03 * clamp(F.mouthForm, 0, 1) + 0.022 * clamp(F.mouthOpen, 0, 1));
    eyes.R.update(F.eyeR, F.eyeSmile * smileSide.R, F.gazeX, F.gazeY);
    eyes.L.update(F.eyeL, F.eyeSmile * smileSide.L, F.gazeX, F.gazeY);
    brows.R.update(); brows.L.update(); nose.update(); pin.update(); cheeks[0].update(); cheeks[1].update();
    const o = [0, 0];
    const bot = VIEW.cy + VIEW.half;   // 画面の下の端
    for (const p of parts) {
      const m = p.mesh, r = m.rest, d = m.pos;
      const canCrop = LOC.crop && p !== pFace && p !== pWhiteR && p !== pWhiteL;   // マスクを作る 3 つ（顔・白目）は省かない
      p.off = canCrop && unseen(p);
      if (p.off) continue;
      if (canCrop && p.L.y + p.L.h > bot) {
        p.rows = deformAbove(p, bot, o); m.count = p.rows * m.nx * 6;   // 三角形は、上の行から並んでいる（gl.js の gridMesh）
        if (p.rows) uploadPos(m);
        continue;
      }
      p.rows = m.ny; m.count = m.nx * m.ny * 6;
      for (let k = 0; k < m.n; k++) { p.deform(r[k * 2], r[k * 2 + 1], o); d[k * 2] = o[0]; d[k * 2 + 1] = o[1]; }
      uploadPos(m);
    }

    // --- マスク（顔=R、右の白目=G、左の白目=B、口の中=A）---
    const aspect = view.width / view.height;
    gl.viewport(0, 0, view.width, view.height);
    gl.uniform4f(U.uView, VIEW.cx, VIEW.cy, 1 / (VIEW.half * aspect), 1 / VIEW.half);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, null);
    gl.bindFramebuffer(gl.FRAMEBUFFER, maskFbo);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    gl.uniform1i(U.uMode, 2);
    gl.blendFunc(gl.ONE, gl.ONE);
    gl.blendEquation(gl.MAX);
    gl.colorMask(true, false, false, false); drawRaw(pFace.mesh, pFace.tex, 1);
    gl.colorMask(false, true, false, false); drawRaw(pWhiteR.mesh, pWhiteR.tex, pWhiteR.alpha());
    gl.colorMask(false, false, true, false); drawRaw(pWhiteL.mesh, pWhiteL.tex, pWhiteL.alpha());
    gl.colorMask(true, true, true, true);
    gl.blendEquation(gl.FUNC_ADD);
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, maskTex);

    // --- 本描画 ---
    gl.clear(gl.COLOR_BUFFER_BIT);
    for (const d of draws) {
      if (d.mouth) { setBlend(false); makeLayer(keyMouth.draw, FACE, NONE); continue; }
      if (d.keyEye) {   // キーの形の目: 下まつげ・二重の線を重ねてから、まつげ（キーの絵を重みで足した 1 枚）を重ねる
        const ke = eyes[d.keyEye].ke, free = tune.lash > 0 ? NONE : FACE;
        if (d.over) { if (ST.showHair) makeLayer(() => ke.drawLash(0), free, NONE, d.over); continue; }
        // model.json の eyeLineClip: 下まつげ・目尻の線・二重の線（肌の上の線）は、顔の輪郭の内側だけに描く（書かなければ、まつげと同じ = 前と同じ）。
        // tune.lash で、上まつげを輪郭の外へ出すモデルでは、奥の目が輪郭をまたぐと、下まぶたの赤い線だけが、輪郭の外の髪の上に浮いて見える
        setBlend(false); setMask(model.eyeLineClip ? FACE : free, NONE); ke.drawUnder();
        if (Array.isArray(model.lidShadow)) makeLayer(() => ke.drawLash(model.lidShadow[0]), d.keyEye === 'R' ? EYE_R : EYE_L, FACE, model.lidShadow[1]);   // 上まぶたの影（白目と瞳の上だけ）
        makeLayer(() => ke.drawLash(0), free, NONE);
        continue;
      }
      const p = d.p, L = p.L;
      if (p.off || p.rows === 0) continue;   // 上で省いた物（濃さ 0・全部が画面の下）
      if (!ST.showHair && /^(結び髪|後ろ髪|頭\/前髪|頭\/帽子|頭\/ピン留め|頭\/顔\/輪郭\/前髪影)/.test(L.path)) continue;
      if (HIDE && HIDE.some((h) => (h.endsWith('*') ? L.name.startsWith(h.slice(0, -1)) : L.name === h))) continue;
      const a = (d.alpha ? d.alpha() : p.alpha() * (L.hidden && !p.diff ? 0 : 1)) * L.opacity;
      if (a <= 0.003) continue;
      setBlend(L.blend === 'multiply');
      setMask(p.lashFree && tune.lash > 0 ? NONE : p.sel1, p.sel2);   // まつげは、顔の輪郭の外へ出てよい（白目と瞳は、顔の中だけ）
      if (d.tint) gl.uniform3fv(U.uTint, d.tint);
      drawRaw(p.mesh, p.tex, a);
      if (d.tint) gl.uniform3f(U.uTint, 1, 1, 1);
    }
  }
  return { F, render, setCrop: LOC.setCrop, setPlace: LOC.setPlace };
}
