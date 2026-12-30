// 入力のうち、Web カメラ（顔・体・手の読み取りと、確認の小窓）。js/input/index.js が呼ぶ（リファクタリング B4。js/input.js から分けた。式は前と同じ）。
// I: ほかの入力のファイルが返した物（口を閉じる restMouth・パラメータの表 P_OF は、マイクのファイルが、あとで入れる。使うのは押したあと）
// 返す物: startCamera・trackCamera（ST.setTrack・ST.resetTrack・ST.recalibBody も、ここで入れる）
export async function setupCamera(env, I) {
  const { $, DEG, JS_V, ST, TAU, body, clamp, lerp, model, status, target } = env;
  const LOC = {};   // このファイルの中だけで使う、そのときの値（前は、ほかのファイルと分け合う ST に置いていた。リファクタリング B5）
  // Webカメラ（MediaPipe Face Landmarker）。同梱の vendor/mediapipe/ から、押したときに 1 回だけ読み込む（ネットは使わない。
  // 版を替えるときは、vendor/mediapipe/ の中身と SHASUMS256.txt、THIRD_PARTY_NOTICES.md も替える）
  const MP_VER = '0.10.14';
  const MP_DIR = new URL(`../../vendor/mediapipe/tasks-vision/${MP_VER}/`, import.meta.url).href.replace(/\?.*$/, '');
  const MP_MODEL = new URL('../../vendor/mediapipe/face_landmarker/float16/1/face_landmarker.task', import.meta.url).href.replace(/\?.*$/, '');
  const MP_POSE = new URL('../../vendor/mediapipe/pose_landmarker_lite/float16/1/pose_landmarker_lite.task', import.meta.url).href.replace(/\?.*$/, '');
  const MP_HAND = new URL('../../vendor/mediapipe/hand_landmarker/float16/1/hand_landmarker.task', import.meta.url).href.replace(/\?.*$/, '');
  LOC.landmarker = null; LOC.camReady = false; LOC.camStarting = false; LOC.lastVideoTime = -1;
  LOC.onFrame = null; LOC.fresh = false; LOC.readT = -1e9;   // ペア配信のときの、読む回数を減らすための値（trackCamera）
  // 読み取る物の切り替え（顔・体・手）。パネルの「トラッキング」で切り替える。
  // 「カメラ」を押すたびに、顔だけに戻す（ST.resetTrack。ui.js の setMode が呼ぶ）。体と手は、使う人が入れたときだけ読む（ブラウザには覚えない。使う人の希望）。
  // 体は、上半身の向き・肩上げ・傾き・重心の移動に使う（ST.bodyTrack。点から値を出す所は bodypose.js。体に掛けるのは render.js）。
  // 手は、今は確認の小窓に描くだけで、アバターの動きには、まだ使わない（読み取った点は LOC.hands）。
  // 体と手のモデルは、入れたときに初めて読み込む（入れていなければ、重さは前と同じ）。顔を外すと、カメラでは顔を読まず、正面でまばたきだけする
  try { localStorage.removeItem('keshin2d.ui.camTrack.v1'); } catch (e) { /* 前の版が覚えていた選び方を消す。消せなくても使わない */ }
  ST.track = { face: true, body: false, hand: false };
  LOC.pose = null; LOC.poseWorld = null; LOC.hands = null;
  // ボディトラッキングの値（w: 効かせる重み 0〜1。基準を合わせている間と、見失ったときは 0 へ）。「体」を外すと、0 に戻す
  ST.bodyTrack = { w: 0, yaw: 0, shL: 0, shR: 0, roll: 0, shiftX: 0, shiftY: 0, calibrating: false };
  const bodyTracker = (await import('../bodypose.js?v=' + JS_V)).createBodyTracker(ST.bodyTrack);
  ST.recalibBody = () => bodyTracker.recalib();   // 「体の正面を合わせ直す」: 今の姿勢を、正面・肩の高さの基準にし直す
  const trk = { mp: null, files: null, body: null, hand: null, loading: { body: false, hand: false }, ms: 0 };
  async function loadTracker(kind) {
    if (!trk.mp || trk[kind] || trk.loading[kind]) return;
    trk.loading[kind] = true;
    try {
      trk[kind] = kind === 'body'
        ? await trk.mp.PoseLandmarker.createFromOptions(trk.files, { baseOptions: { modelAssetPath: MP_POSE, delegate: 'GPU' }, runningMode: 'VIDEO', numPoses: 1 })
        : await trk.mp.HandLandmarker.createFromOptions(trk.files, { baseOptions: { modelAssetPath: MP_HAND, delegate: 'GPU' }, runningMode: 'VIDEO', numHands: 2 });
    } catch (err) {
      console.error(err);
      status((kind === 'body' ? '体' : '手') + 'の読み取りを開始できませんでした: ' + err.message);
    } finally {
      trk.loading[kind] = false;
    }
  }
  // 顔を外したとき、カメラが動かしていた表情まわりの値を、初期値へ戻す
  function faceRest() {
    if (!ST.micOn) I.restMouth();
    for (const k of ['mouthForm', 'mouthWidth', 'browY', 'browAngle', 'eyeSmile']) if (I.P_OF[k]) target[k] = I.P_OF[k].def;
  }
  ST.setTrack = (kind, on) => {
    if (!(kind in ST.track)) return;
    ST.track[kind] = !!on;
    if (kind === 'face' && !on) faceRest();
    if (kind === 'body') {
      if (on) bodyTracker.recalib();
      else { LOC.pose = null; LOC.poseWorld = null; bodyTracker.reset(); }
      document.body.classList.toggle('track-body', !!on);
    }
    if (kind === 'hand' && !on) LOC.hands = null;
    if (on && kind !== 'face') loadTracker(kind);
  };
  ST.resetTrack = () => { ST.setTrack('face', true); ST.setTrack('body', false); ST.setTrack('hand', false); };
  async function startCamera() {
    if (LOC.camReady) { status('カメラで追従中'); return; }
    status('カメラとモデルを準備中…');
    // 準備の最中に、もう 1 回呼ばれても、2 重に始めない。2 重に始めると、先の再生が打ち切られて（AbortError）、
    // 動かし方がマウスへ戻るのに、あとの準備が終わって「カメラで追従中」と出る（URL の mode=camera で起きた。起動時に setMode が 2 回呼ばれる）
    if (LOC.camStarting) return;
    LOC.camStarting = true;
    try {
      const cam = $('#cam');
      cam.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: false });
      await cam.play();
      const mp = await import(MP_DIR + 'vision_bundle.mjs');
      const files = await mp.FilesetResolver.forVisionTasks(MP_DIR + 'wasm');
      LOC.landmarker = await mp.FaceLandmarker.createFromOptions(files, {
        baseOptions: {
          modelAssetPath: MP_MODEL,
          delegate: 'GPU',
        },
        runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
      });
      // 確認の小窓に描く線（顔の輪郭・目・眉・唇・瞳）。MediaPipe の決まった組み合わせを使う
      const FL = mp.FaceLandmarker, CON = [];
      for (const k of ['FACE_OVAL', 'LEFT_EYE', 'RIGHT_EYE', 'LEFT_EYEBROW', 'RIGHT_EYEBROW', 'LIPS', 'LEFT_IRIS', 'RIGHT_IRIS']) for (const c of FL['FACE_LANDMARKS_' + k] || []) CON.push(c);
      const pts = new Set(NOSE_PTS); for (const c of CON) { pts.add(c.start); pts.add(c.end); }
      pv.con = CON; pv.pts = [...pts];
      // 体は、上半身（肩・ひじ・手首・腰）の線だけ。手は、指の線を全部
      pv.bodyCon = (mp.PoseLandmarker.POSE_CONNECTIONS || []).filter((c) => BODY_PTS.includes(c.start) && BODY_PTS.includes(c.end));
      pv.handCon = mp.HandLandmarker.HAND_CONNECTIONS || [];
      trk.mp = mp; trk.files = files;
      for (const k of ['body', 'hand']) if (ST.track[k]) loadTracker(k);   // 待たない（顔の追従は、先に始める）
      LOC.camReady = true;
      document.body.classList.add('cam-live');   // 確認の小窓は、カメラのときだけ出る（CSS の body.mode-camera.cam-live）
      // 準備の間に、ほかの動かし方へ切り替えられていたら、表示は出さない（次に Web カメラを押したとき、すぐ始まる）
      if (ST.mode === 'camera') status('カメラで追従中');
    } catch (err) {
      console.error(err);
      if (ST.mode === 'camera') env.setMode('mouse');
      status('カメラを開始できませんでした: ' + err.message);
    } finally {
      LOC.camStarting = false;
    }
  }
  // カメラの確認の小窓（右下）。映像そのものは出さず、読み取った点と線だけを描く（配信に、うっかり顔が写らないように）。
  // 顔は青・体は緑・手は赤。左右は、前の小窓（映像を鏡写しで出していた）と同じく、鏡写しで描く
  const NOSE_PTS = [168, 6, 197, 195, 5, 4, 1, 19, 94, 2, 98, 327, 64, 294, 240, 460];   // 鼻すじと小鼻（決まった組み合わせに鼻が無いので、点だけ）
  const BODY_PTS = [11, 12, 13, 14, 15, 16, 23, 24];   // 体の点の番号: 肩・ひじ・手首・腰（左右）
  const COL = { face: ['rgba(70, 130, 220, .75)', '#3f7fd9'], body: ['rgba(40, 170, 90, .8)', '#22a35a'], hand: ['rgba(220, 70, 70, .8)', '#d94040'] };
  const pv = { con: [], pts: [], bodyCon: [], handCon: [], cv: null, g: null, fps: 0, n: 0, t0: 0 };
  function drawMarks(lm, con, pts, col, r, vis) {
    const g = pv.g, W = pv.cv.width, H = pv.cv.height, X = (p) => (1 - p.x) * W, Y = (p) => p.y * H;
    // 体の点は、写っていそうな物だけ（vis）。顔と手の点にも visibility は付くが、いつも 0（MediaPipe 0.10.14。値が入るのは体だけ）なので、見ない
    // （前は全部の点で見ていて、顔と手が 1 つも描かれなかった。使う人の報告）
    const ok = (p) => p && (!vis || p.visibility > 0.5);
    g.strokeStyle = col[0]; g.lineWidth = 2; g.lineJoin = 'round';
    g.beginPath();
    for (const c of con) { const a = lm[c.start], b = lm[c.end]; if (!ok(a) || !ok(b)) continue; g.moveTo(X(a), Y(a)); g.lineTo(X(b), Y(b)); }
    g.stroke();
    g.fillStyle = col[1];
    g.beginPath();
    for (const i of pts) { const p = lm[i]; if (!ok(p)) continue; g.moveTo(X(p) + r, Y(p)); g.arc(X(p), Y(p), r, 0, TAU); }
    g.fill();
  }
  const HAND_PTS = Array.from({ length: 21 }, (_, i) => i);
  function drawPreview(face, time) {
    if (!document.body.classList.contains('mode-camera') || document.body.classList.contains('campv-off') || document.body.classList.contains('noui')) return;
    if (!pv.cv) { pv.cv = $('#campv canvas'); pv.g = pv.cv.getContext('2d'); }
    pv.n++; if (time - pv.t0 >= 1000) { pv.fps = Math.round(pv.n * 1000 / (time - pv.t0)); pv.n = 0; pv.t0 = time; }
    const g = pv.g, T = ST.track;
    g.clearRect(0, 0, pv.cv.width, pv.cv.height);
    if (T.body && LOC.pose) drawMarks(LOC.pose, pv.bodyCon, BODY_PTS, COL.body, 4, true);
    if (T.face && face) drawMarks(face, pv.con, pv.pts, COL.face, 2.6);
    if (T.hand && LOC.hands) for (const h of LOC.hands) drawMarks(h, pv.handCon, HAND_PTS, COL.hand, 3);
    // 上: 速さと、読み取りにかかった時間（重さの目安）。その下: 見つからない物・準備中の物
    g.font = '22px "Segoe UI", "Yu Gothic UI", sans-serif'; g.textBaseline = 'top';
    g.fillStyle = '#8a90a2';
    g.fillText(pv.fps + ' FPS・読み取り ' + Math.round(trk.ms) + ' ms', 14, 12);
    const msg = [];
    if (!T.face && !T.body && !T.hand) msg.push('トラッキングが選ばれていません');
    if (T.face && !face) msg.push('顔が見つかりません');
    if (T.body) msg.push(!trk.body ? '体を準備中…' : !LOC.pose ? '体が見つかりません' : ST.bodyTrack.calibrating ? '体の正面を合わせ中…' : '');
    if (T.hand) msg.push(!trk.hand ? '手を準備中…' : !LOC.hands ? '手が見つかりません' : '');
    g.fillStyle = '#c0605a';
    let y = 40; for (const m of msg) if (m) { g.fillText(m, 14, y); y += 27; }
  }
  function trackCamera(time) {
    const cam = $('#cam');
    if (!LOC.camReady || cam.currentTime === LOC.lastVideoTime) return;
    if (ST.pair) {
      // ペア配信のときは、カメラの新しいコマが来たときだけ読む。currentTime は、同じ映像のままでも画面の更新ごとに進むので、上の見分けだけだと、
      // 1 秒 30 コマの映像を、画面の更新の数（60 回以上）だけ読み直す。2 体の計算と同じ順番待ちに入るので、ここを減らす（1 体のときは、前と同じ）。
      // 新しいコマの知らせが来ない環境では、45 ミリ秒に 1 回読む
      if (!LOC.onFrame && cam.requestVideoFrameCallback) { LOC.onFrame = () => { LOC.fresh = true; cam.requestVideoFrameCallback(LOC.onFrame); }; cam.requestVideoFrameCallback(LOC.onFrame); }
      if (!LOC.fresh && time - LOC.readT < 45) return;
      LOC.fresh = false; LOC.readT = time;
    }
    LOC.lastVideoTime = cam.currentTime;
    const t0 = performance.now();
    const res = ST.track.face ? LOC.landmarker.detectForVideo(cam, time) : null;
    if (ST.track.body && trk.body) {
      const r = trk.body.detectForVideo(cam, time);
      LOC.pose = (r.landmarks && r.landmarks[0]) || null;
      LOC.poseWorld = (r.worldLandmarks && r.worldLandmarks[0]) || null;
      bodyTracker.update(LOC.pose, LOC.poseWorld, ST.mirror, time);   // 顔を読まないとき・顔が見つからないときも、体は動かす（下の return より前）
    }
    if (ST.track.hand && trk.hand) { const r = trk.hand.detectForVideo(cam, time); LOC.hands = r.landmarks && r.landmarks.length ? r.landmarks : null; }
    const ms = performance.now() - t0;
    trk.ms = trk.ms ? lerp(trk.ms, ms, 0.1) : ms;
    drawPreview(res && res.faceLandmarks && res.faceLandmarks[0], time);
    if (!res || !res.faceBlendshapes || !res.faceBlendshapes.length) return;
    const b = {};
    for (const c of res.faceBlendshapes[0].categories) b[c.categoryName] = c.score;
    const m = res.facialTransformationMatrixes[0].data; // 列優先の 4x4
    // 向きの符号: 左右（yaw）と上下（pitch）は、使う人が実機のカメラで確かめた（鏡写しで、画面と同じ向きに動く）。
    // 首のかしげ（roll）は、前は −s を掛けていて、逆向きに傾いた（使う人の報告）。カメラの行列の回転は、反時計回りが正（右手系・+Y 上）で、
    // 画面の roll は時計回りが正（+Y 下）なので、ここで 1 回だけ向きを返す（鏡写しのときは s = 1 で、そのまま）
    const s = ST.mirror ? 1 : -1;
    target.yaw = clamp((Math.atan2(m[8], m[10]) / DEG) * -s, -30, 30);
    target.pitch = clamp((Math.asin(clamp(-m[9], -1, 1)) / DEG) * -1, -25, 25);
    target.roll = clamp((Math.atan2(m[1], m[5]) / DEG) * s, -25, 25);
    target.bodyX = clamp(target.yaw / 60, -1, 1);
    const eye = (v) => 1 - clamp((v - 0.12) / 0.45, 0, 1);
    const smile = ((b.mouthSmileLeft || 0) + (b.mouthSmileRight || 0)) / 2;
    const A = ST.mirror ? 'Left' : 'Right', B = ST.mirror ? 'Right' : 'Left';
    target.eyeR = eye(b['eyeBlink' + A] || 0);   // 画面左に映る目
    target.eyeL = eye(b['eyeBlink' + B] || 0);
    // 笑った目: model.camMouth.eyeSmile = [笑いの値がここから, この幅で 1 になる]（書かなければ前と同じ [0.35, 0.4]）。
    // 0.35 からだと、軽く笑っても目の絵が笑った目に替わらなかった（kuro）
    const CMe = model.camMouth && Array.isArray(model.camMouth.eyeSmile) ? model.camMouth.eyeSmile : null;
    target.eyeSmile = CMe ? clamp((smile - CMe[0]) / Math.max(CMe[1], 1e-3), 0, 1) : clamp((smile - 0.35) / 0.4, 0, 1);
    target.gazeX = clamp((((b.eyeLookInLeft || 0) - (b.eyeLookOutLeft || 0)) + ((b.eyeLookOutRight || 0) - (b.eyeLookInRight || 0))) * 0.8 * s, -1, 1);
    target.gazeY = clamp((((b.eyeLookDownLeft || 0) + (b.eyeLookDownRight || 0)) - ((b.eyeLookUpLeft || 0) + (b.eyeLookUpRight || 0))) * 0.7, -1, 1);
    target.browY = clamp((b.browInnerUp || 0) * 1.4 - ((b.browDownLeft || 0) + (b.browDownRight || 0)) * 0.8, -1, 1);
    target.browAngle = clamp(((b.browDownLeft || 0) + (b.browDownRight || 0)) * 0.9 - (b.browInnerUp || 0) * 0.8, -1, 1);
    // model.camMouth（書かなければ前と同じ: 倍率 1.6・上限 1）: {"dead": この開きまでは閉じたまま, "gain": 倍率, "max": 上限}。
    // ふつうに話しただけで、いちばん大きく開いた口（laugh）まで開いて、かわいくなかった（usagi）。
    // "gamma": 倍率を掛けたあとの曲がり（1 より小さいと、小さな開きが大きく出る。書かなければ 1 = 前と同じ）。
    // 口の縦の開きが浅いキャラで、ふつうに話しても口が動いて見えなかった（kuro）
    if (!ST.micOn) {
      const j = b.jawOpen || 0, CM = model.camMouth && typeof model.camMouth === 'object' ? model.camMouth : null;
      if (CM) {
        let v = Math.max(0, j - (CM.dead || 0)) * (typeof CM.gain === 'number' ? CM.gain : 1.6);
        if (typeof CM.gamma === 'number' && CM.gamma > 0 && CM.gamma !== 1) v = Math.pow(Math.min(v, 1), CM.gamma);
        target.mouthOpen = clamp(v, 0, typeof CM.max === 'number' ? CM.max : 1);
      } else target.mouthOpen = clamp(j * 1.6, 0, 1);
    }
    target.mouthForm = clamp(smile * 1.3 - ((b.mouthFrownLeft || 0) + (b.mouthFrownRight || 0)) * 0.7, -1, 1);
    target.mouthWidth = clamp(1 - (b.mouthPucker || 0) * 0.6 + smile * 0.15, 0.4, 1.3);
  }
  return { startCamera, trackCamera };
}
