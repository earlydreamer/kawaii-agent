// 入力（マウス・Webカメラ・マイクの口パク・口パクデモ・デモのひとり芝居・自動のまばたきと視線）。avatar.js が呼ぶ。
// 役目ごとのファイル（リファクタリング B4。前は js/input.js 1 つ。式は前と同じ）: auto.js まばたき・視線 / camera.js Web カメラ / mic.js 口パク / demo.js おまかせのデモ / partner.js ペア配信のサブ（サブの窓でだけ読む）。
// このファイルは、マウスと、毎コマ、どの入力で目標の値（target）を決めるか（updateTargets）。
// env: avatar.js の値と関数（$・DEG・EXPR・EXPR_TEST・JS_V・MODEL_NAME・PARAMS・ST・TAU・URLSET・USER・YAW_TEST・body・clamp・cur・eyeTune・keyMouth・kmVow・lerp・model・q・random・smoother・sstep・status・target）、そのときの値（getter）: setExpr・setMode
export async function setupInput(env) {
  const { EXPR_TEST, JS_V, ST, TAU, YAW_TEST, clamp, lerp, model, sstep, target } = env;
  const LOC = {};   // このファイルの中だけで使う、そのときの値（前は、ほかのファイルと分け合う ST に置いていた。リファクタリング B5）
  // ---- 入力: マウス / デモ / Webカメラ / マイク / 自動まばたき ----------------
  const mouse = { x: 0, y: 0 };
  LOC.previewT0 = -1;   // 「ためしに動かす」を始めた時刻（秒。-1 = していない）
  // ためしに動かす: 手で止めているときは、前の動かし方へ戻してから。マウスのときだけ動く（カメラ・おまかせでは、もう動いている）
  // 始まりの時刻は、次のコマで、コマの時計（time）から決める（-2 = 次のコマで始める）。押した時刻（performance.now）にすると、
  // コマの時計が、押した時刻より少し前のことがあり（コマの始まりの時刻のため）、始まる前に「終わった」として取り消された（重いモデルで、毎回）
  function previewMotion() { if (ST.mode === 'manual') env.setMode(ST.lastLive); if (ST.mode === 'mouse') LOC.previewT0 = -2; }
  addEventListener('pointermove', (e) => {
    mouse.x = clamp((e.clientX / innerWidth) * 2 - 1, -1, 1);
    mouse.y = clamp((e.clientY / innerHeight) * 2 - 1, -1, 1);
  });

  // 役目ごとのファイル。作る順は、前の 1 つのファイルの中の順（まばたき・視線 → カメラ → 口パク → デモ）と同じ
  const V = '?v=' + JS_V, I = {};
  Object.assign(I, (await import('./auto.js' + V)).setupAuto(env));
  Object.assign(I, await (await import('./camera.js' + V)).setupCamera(env, I));
  Object.assign(I, await (await import('./mic.js' + V)).setupMic(env));
  Object.assign(I, (await import('./demo.js' + V)).setupDemo(env, I));
  if (ST.mode === 'partner') Object.assign(I, await (await import('./partner.js' + V)).setupPartner(env, I));
  const { autoBlink, autoGaze, saccade, wob, LS, oneHot, applyVowels, trackMic, trackTalkDemo, trackLipDemo, trackCamera, runDemo, act } = I;
  const MOUSE_ROLL = typeof model.mouseRoll === 'number' ? model.mouseRoll : 1;   // マウスの左右で、首をかしげる量の倍率（書かなければ 1）

  function updateTargets(time) {
    if (EXPR_TEST && time >= 1000 && ST.exprName !== EXPR_TEST) env.setExpr(EXPR_TEST);   // 確認用（?exprTest=笑顔）: 1 秒の所で、その表情に切り替える
    if (YAW_TEST) {   // 確認用（?yawTest=1）: 1 秒の所で、左いっぱいから右いっぱいへ振り向く。2.2 秒で正面へ戻る
      target.yaw = time < 1000 ? -30 : time < 2200 ? 30 : 0; target.roll = 0; target.pitch = 0; target.bodyX = 0;
      return;
    }
    if (ST.shapeEdit) { for (const v of LS.VOWELS) oneHot[v] = v === ST.shapeEdit ? 1 : 0; applyVowels(oneHot, 1, 1, 1); }
    else if (ST.micOn && ST.lip) trackMic();
    else if (ST.talkDemo >= 0) trackTalkDemo(time);
    else if (ST.lipDemo >= 0) trackLipDemo(time);
    if (ST.mode === 'manual') return;
    if (ST.mode === 'camera') {
      trackCamera(time);
      if (ST.track.face) return;
      // 顔を読まないとき: 正面を向いて、小さく揺れ、まばたきと視線だけ自動で動かす
      autoGaze(time);
      const tw = time / 1000;
      target.yaw = 1.5 * wob(tw, 1) + 1.0 * wob(tw * 0.23, 5);
      target.pitch = 1.1 * wob(tw, 2.7) + 0.7 * wob(tw * 0.2, 9);
      target.roll = 1.3 * wob(tw * 0.8, 4.1) + 0.8 * wob(tw * 0.17, 7);
      target.bodyX = 0; target.gazeX = saccade.x; target.gazeY = saccade.y;
    } else if (ST.mode === 'demo') runDemo(time);
    else if (ST.mode === 'partner' && I.runPartner) I.runPartner(time);
    else {
      // マウス: カーソルの方を向く。体も少しついていく
      autoGaze(time);
      const tw = time / 1000;
      target.yaw = mouse.x * 28 + 1.5 * wob(tw, 1) + 1.0 * wob(tw * 0.23, 5);
      target.pitch = -mouse.y * 20 + 1.1 * wob(tw, 2.7) + 0.7 * wob(tw * 0.2, 9);
      target.roll = mouse.x * -7 * MOUSE_ROLL + 1.3 * wob(tw * 0.8, 4.1) + 0.8 * wob(tw * 0.17, 7);
      target.bodyX = mouse.x * 0.5;
      target.gazeX = clamp(mouse.x * 0.8 + saccade.x, -1, 1);
      target.gazeY = clamp(mouse.y * 0.8 + saccade.y, -1, 1);
      if (LOC.previewT0 === -2) LOC.previewT0 = tw;
      if (LOC.previewT0 >= 0) {   // ためしの動き: 約 2.4 秒。左右に 1 往復半 → うなずき → もとの向きへ
        const u = tw - LOC.previewT0, D = 2.4;
        if (u >= D || u < 0) LOC.previewT0 = -1;
        else {
          const e = sstep(0, 0.12, u) * (1 - sstep(D - 0.45, D, u));
          target.yaw = lerp(target.yaw, 27 * Math.sin(TAU * u / 1.1) * (1 - sstep(1.3, 1.65, u)), e);
          target.pitch = lerp(target.pitch, -11 * Math.sin(Math.PI * clamp((u - 1.5) / 0.7, 0, 1)), e);
          target.roll = lerp(target.roll, 0, e); target.bodyX = lerp(target.bodyX, 0.3 * Math.sin(TAU * u / 1.1) * (1 - sstep(1.3, 1.65, u)), e);
        }
      }
    }
    // まばたきに、台本（デモ）か、ペア配信のサブの気分（眠いなど）が決めた、まぶたの開きを掛ける
    const bl = autoBlink(time), lid = ST.mode === 'demo' ? act : ST.mode === 'partner' ? I.partner : null;
    target.eyeR = Math.min(bl * (lid ? lid.eyeR : 1), 1.2); target.eyeL = Math.min(bl * (lid ? lid.eyeL : 1), 1.2);
    if (ST.mode === 'partner' && I.partner) I.partner.mixEyes();   // 離れた相方がつながっている間は、相方のまぶた（ベータ）
  }
  return { GAZE_SPRING: I.GAZE_SPRING, KM_SHAPE: I.KM_SHAPE, KM_SHAPE_INIT: I.KM_SHAPE_INIT, KM_SHAPE_KEY: I.KM_SHAPE_KEY, KM_SHAPE_KEYS: I.KM_SHAPE_KEYS, LS, P_OF: I.P_OF, act, actStop: I.actStop, blink: I.blink, gazeStep: I.gazeStep, lipNow: I.lipNow, lipSet: I.lipSet, mouse, partner: I.partner, previewMotion, restMouth: I.restMouth, startCamera: I.startCamera, startMic: I.startMic, stopMic: I.stopMic, updateTargets };
}
