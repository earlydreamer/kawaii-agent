// Keshin2D のエンジン。パーツに分けたキャラクターの絵を、ブラウザ（WebGL2）で動かす。
// models/<名前>/model.json と models/<名前>/parts/*.png を読み（partsgen/tools/pipeline.py が書き出す）、
// レイヤー 1 枚ごとに格子メッシュを張って、毎フレーム頂点を動かして描く。
// 座標は、横 3000 の絵の座標（顔の中心 x=1500、頭頂 y=111、あご先 y=1167。build2.py が、どのキャラもこの位置に合わせる）。
// コメントの中の「目安」「ねらい」は、この動きを作るときに、動かして見ながら決めた、ねらいの値。
// 「PSD」は、この仕組みを作り始めたときの、人が手でパーツ分けした絵のモデル（このリポジトリには入っていない。レイヤーの名前と座標は、そこから来ている）。
//
//   顔の向き : 頭の立体（疑似奥行き）に沿って各パーツをずらす。目・眉・口は歪ませず、
//              その場所での「ずれ・縮み・傾き」だけを掛ける
//   目       : 白目の上端・下端をまぶたの線として、閉じ目（∪）・笑い目（∩）の線へ寄せる
//   口       : 上下の唇の曲線を式で作り、線の画像をその曲線に沿わせる。口の中はマスクで切り抜く
//   髪       : ばね振り子で揺らす。頭の動きと傾きが入力
//   切り抜き : 顔・左右の白目・口の中の 4 つを 1 枚のマスク画像（RGBA の各チャンネル）に描いて使う

// モジュールの分け方（Unlimited のリファクタリングの段階 1。中身は変えずに分けた）: 各ファイルは setupX(env) を 1 つ出し、avatar.js が、
// もとの場所で、使う値と関数を env で渡して呼ぶ（keyshape.js と同じ形）。そのときに変わる値は、getter で渡すか、共有の入れ物 ST に置く。
// presets（表）→ gl → rig → eyes → sway → hair → physics → parts（pin_eyes・rig_leg を読む）→ mouth → render → input → ui の順に読む
// あとから読み込む js（keyshape.js・lipsync.js）に付ける印。index.html が付けた ?v= と同じ値（無ければ今の時刻）。
// 印が無いと、ブラウザが前の版をしまったまま使い、強制更新でも古い keyshape.js のままになることがある
const JS_V = new URL(import.meta.url).searchParams.get('v') || String(Date.now());
// URL の指定（?名前=値）。読み方と、指定の一覧は urlopts.js（q.has・q.get・q.num・q.list）
const q = (await import('./urlopts.js?v=' + JS_V)).makeUrlOpts(location.search);
// 確かめの道具が読む窓口（起動の最後に、同じ流れの中で入れる。読み込みを先に済ませておく）
const { installTestHooks } = await import('./testhooks.js?v=' + JS_V);
const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const DEG = Math.PI / 180;
// いくつもの部分（モジュール）が読み書きする、そのときの値（動かし方・表情・待機中か・描いているコマの時刻など）。
// どの項目を、どのファイルが書き・読むかの表は state.js（1 つのファイルの中だけで使う値は、そのファイルの LOC に置く）
const ST = (await import('./state.js?v=' + JS_V)).createState();

// ---- パラメータ ------------------------------------------------------------
// R / L は PSD の名前どおり「キャラクターから見て」。R が画面の左側に映る
// パラメータの表（顔・体の動きの値・調整のつまみ・好み・表情）は presets.js
const { PARAMS, TUNE, EYE_TUNE, USER_ITEMS, EXPR } = await import('./presets.js?v=' + JS_V);
const target = {}, cur = {}, tune = {}, eyeTune = {};
for (const t of EYE_TUNE) eyeTune[t.key] = t.def;
for (const p of PARAMS) target[p.key] = cur[p.key] = p.def;
for (const t of TUNE) tune[t.key] = t.def;
const USER = {}; for (const u of USER_ITEMS) USER[u.key] = u.def;
// URL の set=（JSON）で、調整の値をまとめて渡せる（「OBS 用の URL をコピー」が作る。ブラウザに保存した値より優先）
const URLSET = (() => { try { return JSON.parse(q.get('set') || 'null') || {}; } catch (e) { return {}; } })();
const urlNum = (group, key, cur, min, max) => { const v = (URLSET[group] || {})[key]; return typeof v === 'number' && isFinite(v) ? Math.min(max, Math.max(min, v)) : cur; };

const EX_KEYS = ['eyeSmile', 'eyeNarrow', 'browY', 'browAngle', 'browShow', 'mouthOpen', 'mouthForm', 'mouthWave', 'mouthTongue', 'eyeTilt', 'eyeJito', 'eyeShut', 'irisSize', 'cheek', 'browForm', 'browPinch'];
const ex = { eyeMul: 1, mouthWidth: 1, eyeMulR: 1, eyeMulL: 1 };
for (const k of EX_KEYS) ex[k] = 0;
const diffW = {};   // 差分レイヤーの濃さ（なめらかに追従した値）
ST.exprName = '通常';
// 表情の切り替わり。全部を同じ速さで動かすと機械的に見えるので、目 → まゆ → 口角 の順に少しずつ遅らせ、
// まゆと口角は、ばねで少し行きすぎてから落ち着かせる（t 遅れ(秒)、f 速さ(Hz)、d 止まりやすさ）。強さは tune.exprLive（0 で前と同じ）
const EX_DYN = {
  eyeSmile: { t: 0, f: 5, d: 0.9 }, browShow: { t: 0, f: 5, d: 1 }, mouthOpen: { t: 0.06, f: 4, d: 0.8 },
  browY: { t: 0.035, f: 4.2, d: 0.5 }, browAngle: { t: 0.035, f: 4.2, d: 0.55 }, mouthForm: { t: 0.09, f: 3.6, d: 0.5 },
  browPinch: { t: 0.035, f: 4.2, d: 0.6 },
};
const exV = {}, exFrom = {};
ST.exprT0 = -1e9; ST.exprPrev = '通常'; ST.nowT = 0;
const IRIS_DIFF = /ハート|しいたけ|ぐるぐる|闇|黒/;

// ペア配信（docs/PAIR_DESIGN.md）: SUB = この窓は、もう 1 つの窓（メイン）が透過の iframe で開いた、サブのキャラ（URL の role=sub）。
// サブは自動で動き（mode は partner）、操作もカメラもマイクも受けない。サブの中では pair= を無視する（サブの中に、サブを作らない）
const SUB = q.get('role') === 'sub', PAIR_URL = SUB ? '' : (q.get('pair') || '').replace(/[^A-Za-z0-9_\-]/g, '');
ST.mode = SUB ? 'partner' : q.get('mode') || 'mouse';
ST.mirror = true;
const status = (t) => { $('#status').textContent = t; };

// ---- 読み込み --------------------------------------------------------------
// モデルの名前。URL の ?model=名前 で切り替える（models/<名前>/ を読む。既定は usagi）
const MODEL_NAME = (q.get('model') || 'usagi').replace(/[^A-Za-z0-9_\-]/g, '');
const MODEL_DIR = 'models/' + MODEL_NAME;
const modelRes = await fetch(MODEL_DIR + '/model.json');
if (!modelRes.ok) { status('モデル「' + MODEL_NAME + '」が見つかりません（' + MODEL_DIR + '/model.json）'); throw new Error(MODEL_DIR + ' がありません'); }
const model = await modelRes.json();
// model.json の motionScale（書かなければ 1 = 前と同じ）: キャラの揺れの大きさの倍率 {"sway": 髪と飾り, "body": 体の動き}。
// 使う人の好み（USER。「好みに合わせる」の 100%）に掛ける。好みの欄の 100% は、この倍率をかけた動きになる
// 体と頭の姿勢の計算のうち、画面にも状態にも触らない部分（倍率・ばね・体のねらいの値）は pose.js。
// 倍率は、使う所で「USER.sway * MSC.sway」「USER.body * MSC.body」と掛ける（前は、掛けたあとの値を返す入れ物 USER_M を渡していた。同じ数）
const POSE = await import('./pose.js?v=' + JS_V);
const MSC = POSE.motionScale(model);
// 目と口は、キーの形（keyEye・keyMouth）で動かす。無いモデル（もとの Keshin2D の、清書した閉じ目・式で描く口のモデル）は、段階 4 から開けない
if (!model.keyEye || !model.keyMouth) {
  status('このモデルは、目と口のキーの形（keyEye・keyMouth）が無いので、開けません。Keshin2D Unlimited の道具（partsgen/tools/pipeline.py model）で書き出し直してください');
  throw new Error('model.json に keyEye・keyMouth がありません');
}
// モデルごとの調整の初期値（model.json の tune）。あれば既定値を置き換える。「調整を初期値に戻す」もこの値へ戻る
// モデルごとの「表情・向き」の初期値（model.json の params。口の形・口の幅など）
if (model.params) for (const p of PARAMS) if (typeof model.params[p.key] === 'number') { p.def = Math.min(p.max, Math.max(p.min, model.params[p.key])); target[p.key] = cur[p.key] = p.def; }
if (model.eyeTune) for (const t of EYE_TUNE) if (typeof model.eyeTune[t.key] === 'number') { t.def = Math.min(t.max, Math.max(t.min, model.eyeTune[t.key])); eyeTune[t.key] = t.def; }
if (model.tune) for (const t of TUNE) if (typeof model.tune[t.key] === 'number') { t.def = Math.min(t.max, Math.max(t.min, model.tune[t.key])); tune[t.key] = t.def; }
if (model.keyEye || model.keyMouth) {
  // 目: eyeSmile 笑い（開いたままなら細めた目、閉じると ⌒）、eyeTilt 傾き（− 困り / + にらみ）、eyeJito ジト目、eyeShut ぎゅっと閉じる、eyeMul 開き（1.2 で見開き）、
  //     eyeMulR・eyeMulL 片目ずつ（R が画面左）、irisSize 瞳の大きさ。眉: browY・browAngle（+ 怒り / − 困り）・browForm・browPinch（眉頭を眉間へ寄せる。0〜1.2）。cheek ほほの赤み。mouth 口のキーの重み
  Object.assign(EXPR, {
    'にこ': { eyeSmile: 1, cheek: 0.35, browY: 0.15, mouth: { closed: 1 } },
    '笑顔': { eyeSmile: 1, eyeMul: 0, cheek: 0.5, browY: 0.3, browForm: 0.3, mouth: { laugh: 1 } },
    'わーい': { eyeMul: 1.15, browY: 0.55, cheek: 0.45, mouth: { tri: 1 } },
    'にしし': { eyeSmile: 1, eyeMul: 0, cheek: 0.5, browY: 0.2, mouth: { grin: 1 } },
    'にやり': { eyeMul: 0.62, eyeTilt: 0.35, browAngle: 0.35, browY: -0.15, cheek: 0.3, mouth: { smug: 1 } },
    'ウインク': { eyeMulR: 0, eyeSmile: 1, cheek: 0.4, browY: 0.2, mouth: { grin: 1 } },
    '閉じ目': { eyeMul: 0 },
    'びっくり': { eyeMul: 1.2, irisSize: -0.6, browY: 0.8, mouth: { round: 1 } },
    'ぽかん': { eyeMul: 1.1, browY: 0.35, mouth: { u: 1 } },
    'ジト目': { eyeJito: 1, browY: -0.3, browAngle: 0.2, mouth: { pout: 1 } },
    '怒り': { eyeTilt: 1, browAngle: 1, browY: -0.45, mouth: { he: 1 } },
    '困り': { eyeTilt: -1, browAngle: -0.9, browY: 0.1, cheek: 0.2, mouth: { wavy: 1 } },
    'ω': { cheek: 0.2, mouth: { omega: 1 } },
    '照れ': { diffs: ['赤面'], eyeSmile: 0.7, browAngle: -0.3, mouth: { omega: 1 } },
    '蔑む': { diffs: ['蔑む', '闇'], eyeJito: 0.8, browAngle: 0.35, browY: -0.3, mouth: { he: 1 } },
    '青ざめ': { diffs: ['青ざめ', '涙'], eyeTilt: -0.8, browAngle: -0.8, mouth: { wavy: 1 } },
    'ハート': { diffs: ['赤面', 'ハート'], mouth: { small: 1 } },
    'キラキラ': { diffs: ['しいたけ'], eyeMul: 1.1, browY: 0.4, mouth: { a: 1 } },
    'ぐるぐる': { diffs: ['ぐるぐる', '汗'], browAngle: -0.8, mouth: { square: 1 } },
    '闇': { diffs: ['黒', '闇'], eyeMul: 0.9, mouth: { closed: 1 } },
  });
  EXPR['てへ'] = { diffs: ['赤面'], eyeMulR: 0, eyeSmile: 1, browAngle: -0.3, mouth: { smug: 1 } };
  if (model.expr) Object.assign(EXPR, model.expr);   // キャラごとの足し・上書き（char.json の expr）
  if (Array.isArray(model.exprHide)) for (const n of model.exprHide) if (n !== '通常') delete EXPR[n];   // キャラに合わない表情を、一覧から外す（char.json の exprHide）
}
const LAYERS = model.layers;
const byName = {};
for (const L of LAYERS) byName[L.name] = L;
status('画像を読み込み中…');
await Promise.all(LAYERS.map((L) => new Promise((resolve, reject) => {
  const im = new Image();
  im.onload = () => { L.img = im; resolve(); };
  im.onerror = () => reject(new Error('画像を読み込めません: ' + L.src));
  im.src = MODEL_DIR + '/parts/' + L.src;
})));
// PSD のクリッピング（服の影はシャツの形で切る）は、動きが同じなので読み込み時に焼き込む
function bakeClip(L, base) {
  if (!L || !base) return;   // そのレイヤーが無いモデル（体のレイヤーを、別の名前の絵に置き換えたキャラなど）では、何もしない
  const c = document.createElement('canvas');
  c.width = L.w; c.height = L.h;
  const x = c.getContext('2d');
  x.drawImage(L.img, 0, 0);
  x.globalCompositeOperation = 'destination-in';
  x.drawImage(base.img, base.x - L.x, base.y - L.y);
  L.img = c;
}
bakeClip(byName['カーディガン影R'], byName['シャツ']);
bakeClip(byName['カーディガン影L'], byName['シャツ']);

// ---- WebGL は gl.js
const { U, WHITE, gl, gridMesh, makeMesh, makeTexture, stripMesh, uploadAll, uploadPos, view } = (await import('./gl.js?v=' + JS_V)).setupGL({
  $, status,
});
// ---- 頭の立体と姿勢 は rig.js
const { BODY_BOTTOM, BODY_FEET, BODY_Y, EDGE_BAND, EYE_XZ, FACE_TOP, FIT_Z, HIP_STATIC, HX, JAW_K, MOUTH_LEAD_FIT, MOUTH_ROUND, PIV, R0, SHELL, SKIN, TILT_K, TILT_Y0, body, bodyT, headPose, makeGroup, pitchY, pose, sm, surfMap, crownZ, headDome } = (await import('./rig.js?v=' + JS_V)).setupRig({
  LAYERS, ST, clamp, lerp, model, q, sstep, tune,
});
// ---- 目 は eyes.js
const { brows, eyes } = (await import('./eyes.js?v=' + JS_V)).setupEyes({
  EXPR, EYE_XZ, HX, R0, byName, clamp, ex, lerp, makeGroup, model, pose, sstep, tune, get F() { return F; },
});
// ---- 髪の揺れ（ばね振り子） は sway.js
// 乱数は 1 か所から（URL の seed=数 で、決まった並びになる。js/rng.js）
const { random } = (await import('./rng.js?v=' + JS_V)).setupRng(q);
const { EXPR_TEST, SWAY, SWAY_INST, TAU, YAW_TEST, clumpSync, forcedSway, smoother, stepSway, swayByLayer, swayInst, swaySpread } = (await import('./sway.js?v=' + JS_V)).setupSway({
  R0, ST, USER, MSC, clamp, eyes, lerp, model, pose, q, random, tune, get stepPhys() { return stepPhys; },
});
// ---- レイヤーごとの動かし方を決める ----------------------------------------
const NECK_COMPLETE = !!(model.neck && model.neck.complete);
const FACE = [1, 0, 0, 0], EYE_R = [0, 1, 0, 0], EYE_L = [0, 0, 1, 0], MOUTH = [0, 0, 0, 1], NONE = [0, 0, 0, 0];
const tmp = [0, 0];
const one = () => 1;
const hang = (y) => sstep(1050, 1600, y) * 0.8;   // 肩より下の髪は、頭より体について動く

// 髪。横・上下の向きは房の上から下まで同じだけ動かす。
// かしげだけは、肩より下の毛先が頭についていかずに垂れるよう、下へ行くほど回転を弱める
function hairPose(x, y, out) {
  const h = hang(y);
  const a = lerp(Math.atan2(pose.sr, pose.cr), body.roll, h), ca = Math.cos(a), sa = Math.sin(a);
  const rx = out[0] - PIV[0], ry = out[1] - PIV[1];
  bodyT(x, y, tmp);
  out[0] = PIV[0] + rx * ca - ry * sa + lerp(pose.ox, tmp[0] - x, h);
  out[1] = PIV[1] + rx * sa + ry * ca + lerp(pose.oy, tmp[1] - y, h);
}
function hairPart(L, grp, S, root, len, amp0 = 1, hold = null) {   // amp0: 揺れの大きさの倍率（帽子のふちなど、少しだけ揺らすもの）。hold: [x0, x1] の x0 の側では揺らさない（headRound の capHold）
  // bangs（前髪・髪の下地・帽子）は、重なって 1 つに見える物なので、同じばねを使う。ずれると、下地が前髪のふちからのぞく
  let s = !SWAY[grp] ? null : grp === 'bangs' ? (swayByLayer['#bangs'] || (swayByLayer['#bangs'] = swayInst(grp))) : swayInst(grp);
  if (s && L.w > 900 && (grp === 'back' || grp === 'tail')) {
    // 幅の広い後ろ髪: 左半分と右半分で別のばね。まん中の 600px でなめらかにつなぐ
    const a = s, b = swayInst(grp), m = { phi: 0, w: 0, phi2: 0, w2: 0, by: 0 };
    s = { at(x) { const t = sstep(HX - 300, HX + 300, x); for (const k in m) m[k] = lerp(a[k], b[k], t); return m; } };
  }
  if (s) swayByLayer[L.name] = s;
  // レイヤー（房）ごとに、遅れと振れ幅を少し変える。同じ種類の髪が一斉に同じ動きをしないようにする。
  // レイヤーの中では同じ値なので、絵は崩れない
  const cxL = (L.x + L.w / 2 - HX) / R0;
  const lagL = 0.035 * Math.sin(cxL * 2.3 + L.y * 0.004) + 0.02 * cxL;
  const ampL = 1 + 0.18 * Math.sin(cxL * 3.1 + 1.3);
  return {
    cell: S.zAt ? 20 : 40,   // headRound のときは、頭のふちの線がなめらかに曲がるよう、細かくする
    deform: (x, y, out) => {
      const t = clamp((y - root) / len, 0, 1), amp = hold ? amp0 * sstep(hold[0], hold[1], x) : amp0;
      // 房ごとに動きをずらす（ねらい: さらさら + 弾力）。
      // 横位置 x で決まる「遅れ」と「振れ幅」を持たせ、隣り合う房が少しずつ違うタイミングで動くようにする。
      // 遅れは、ばねの速さ w を使って「少し前の振れ角」を近似する。毛先は行きすぎたぶんだけ余計にしなる
      let sx = x;
      const s0 = s; { const s = s0 && s0.at ? s0.at(x) : s0;
      if (s) {
        // 横位置ごとに遅れを変える方式は、1 枚の絵の中で房が押し合って崩れたのでやめた。
        // 房ごとに動かすには、房を別レイヤーに分ける必要がある
        const phiE = (s.phi - s.w * lagL) * ampL;
        const phi2E = (s.phi2 - s.w2 * lagL * 1.5) * ampL + (s.phi2 - 1.7 * s.phi) * 0.25 * t;
        sx = x + amp * len * (phiE * 0.7 * Math.pow(t, 1.6) + phi2E * 0.5 * t * t * t);
      }
      surfMap(S, sx, y, out);
      hairPose(sx, y, out);
      if (s) out[1] += amp * len * s.by * Math.pow(t, 1.3);   // 上下のはずみ（毛先ほど大きい）
      }
    },
  };
}
// ---- 髪の房（model.json の hairClumps） は hair.js
const { CLUMPS, CLUMP_DEF, HAIR_SHELL, HAT_SWAY, bangsGroup, clumpPart, clumpPose } = (await import('./hair.js?v=' + JS_V)).setupHair({
  HX, PIV, R0, SHELL, ST, SWAY, SWAY_INST, TILT_Y0, body, bodyT, clamp, clumpSync, ex, forcedSway, hairPose, lerp, model, pitchY, pose, q, sstep, step,
  surfMap, swayInst, swaySpread, tmp, tune,
});
// ---- 揺れ物（model.json の physics） は physics/index.js（種類ごとの式は physics/<種類>.js）
const { PHYS, PHYS_BY_LAYER, PHYS_SLIDERS, physPart, stepPhys } = (await import('./physics/index.js?v=' + JS_V)).setupPhysics({
  DEG, HX, SHELL, SKIN, USER, MSC, body, bodyT, byName, clamp, forcedSway, hairPose, headPose, lerp, makeFrame: (...a) => makeFrame(...a), model,
  pinFrame: (n) => pinFrame(n), pose, q, sstep, surfMap, get exprName() { return ST.exprName; }, get headVX() { return ST.headVX; },
  get idle() { return ST.idle; }, get pin() { return pin; },
});
// ---- レイヤーごとの動かし方（目・眉・肌・体の部品、硬い小物の板、髪飾りの目と脚の屈伸の読み込み、classify） は parts.js
const { cheeks, classify, makeFrame, nose, pin, pinFrame, stepPinEyes } = await (await import('./parts.js?v=' + JS_V)).setupParts({
  CLUMPS, CLUMP_DEF, DEG, EDGE_BAND, EYE_L, EYE_R, FACE, FIT_Z, HAIR_SHELL, HAT_SWAY, HX, JS_V, LAYERS, NECK_COMPLETE,
  NONE, PHYS_BY_LAYER, PIV, R0, SHELL, SKIN, ST, SWAY, TAU, TILT_Y0, USER, bangsGroup, body, bodyT, brows, byName, clamp, clumpPart,
  clumpPose, crownZ, cur, diffW, eyeTune, eyes, hairPart, hairPose, headDome, headPose, lerp, makeGroup, model, one, physPart, pitchY, pose, q, sstep,
  surfMap, swayByLayer, tmp, get F() { return F; }, get mouse() { return mouse; },
});
// ---- 口 は mouth.js
const { mouth } = (await import('./mouth.js?v=' + JS_V)).setupMouth({
  FIT_Z, MOUTH_LEAD_FIT, MOUTH_ROUND, R0, makeGroup, model,
});
// ---- キーの形で動く目・口（model.json の keyEye・keyMouth。js/keyshape.js）------------
const KS = (model.keyEye || model.keyMouth) ? (await import('./keyshape.js?v=' + JS_V)).setupKeyShapes({ gl, model, byName, eyes, makeTexture, makeMesh, drawRaw: (m, t, a) => drawRaw(m, t, a), clamp, lerp, sstep }) : null;
if (KS && model.keyEye) for (const k of ['R', 'L']) eyes[k].ke = KS.makeKeyEye(k);
const keyMouth = KS && model.keyMouth ? KS.makeKeyMouth(mouth.group) : null;
// 口のキーの重みの決め方（表情 → 口パク → 手動の「口の開き」の順に重ねる）
const kmT = {}, exMouth = {};                    // 目標の重み / 表情のぶん（なめらかに追いかけた値）
const kmVow = { a: 0, i: 0, u: 0, e: 0, o: 0, vol: 0 };
function keyMouthStep(dt) {
  const km = keyMouth, names = km.names;
  // 表情のぶん
  const em = (EXPR[ST.exprName] && EXPR[ST.exprName].mouth) || { closed: 1 };
  const k = dt > 1e-5 ? 1 - Math.exp(-dt * 13) : 1;
  let se = 0;
  for (const nm of names) { const c0 = exMouth[nm] ?? (nm === 'closed' ? 1 : 0); exMouth[nm] = c0 + ((em[nm] || 0) - c0) * k; se += exMouth[nm]; }
  for (const nm of names) kmT[nm] = exMouth[nm] / (se || 1);
  // 口角が下がる値（mouthForm がマイナス）は、への字へ
  const neg = km.has('he') ? sstep(0.25, 0.8, -(cur.mouthForm - (P_OF.mouthForm ? P_OF.mouthForm.def : 0))) : 0;
  if (neg > 0) { for (const nm of names) kmT[nm] *= 1 - neg; kmT.he = (kmT.he || 0) + neg; }
  const exOpen = Object.keys(em).some((n) => n !== 'closed' && km.K[n] && km.K[n].open);
  // 口角が上がる値（mouthForm がプラス。カメラの笑い・手動の「口の形」・デモの笑顔）は、笑った口のキーへ
  //（model.keyMouthSmile = {"key": キーの名前, "start": ここから, "end": ここで全部}。書かなければ、しない = 前と同じ）。
  // カメラで笑っても、口が真顔のままだった（kuro）。口の開いた表情のときは、表情の口のまま
  const KSm = model.keyMouthSmile && typeof model.keyMouthSmile === 'object' ? model.keyMouthSmile : null;
  if (KSm && !exOpen && km.has(KSm.key || 'smile')) {
    const pos = sstep(typeof KSm.start === 'number' ? KSm.start : 0.18, typeof KSm.end === 'number' ? KSm.end : 0.6, cur.mouthForm - (P_OF.mouthForm ? P_OF.mouthForm.def : 0));
    const sk = KSm.key || 'smile';
    if (pos > 0) { for (const nm of names) kmT[nm] *= 1 - pos; kmT[sk] = (kmT[sk] || 0) + pos; }
  }
  // 口パク（母音）と、手動の「口の開き」
  const v = clamp(kmVow.vol * 1.2, 0, 1), vs = kmVow.a + kmVow.i + kmVow.u + kmVow.e + kmVow.o;
  // 口の開いた表情（にやり・怒りなど）のあいだ、口の開きは効かない。model.camMouth.overrideOpen = 数（口の開きの値）にすると、
  // 開きがそれを超えた所から、表情の口から、開いた口へ移る（書かなければ前と同じ）。カメラで口を開けても、口が動かなかった（kuro）
  const ovT = model.camMouth && typeof model.camMouth.overrideOpen === 'number' ? model.camMouth.overrideOpen : null;
  const ovK = !exOpen ? 1 : ovT === null ? 0 : sstep(ovT, ovT + 0.2, cur.mouthOpen);
  if (v > 0.01 && vs > 0.01) {
    for (const nm of names) kmT[nm] *= 1 - v;
    for (const c of ['a', 'i', 'u', 'e', 'o']) if (km.has(c)) kmT[c] = (kmT[c] || 0) + v * kmVow[c] / vs;
  } else if (cur.mouthOpen > 0.01 && ovK > 0) {
    // 閉じた口（closed）は、歯が見える絵柄（ギザ歯など）でも、口の開きで開ける（中が見えるキーとして数えると、開きが効かなかった）
    const O = clamp(cur.mouthOpen, 0, 1), a = km.has('small') ? 'small' : 'a', hl = km.has('laugh');
    let wS = O < 0.4 ? O / 0.4 : O < 0.75 ? 1 - (O - 0.4) / 0.35 : 0;
    let wA = O < 0.4 ? 0 : O < 0.75 ? (O - 0.4) / 0.35 : hl ? 1 - (O - 0.75) / 0.25 : 1;
    let wL = O > 0.75 && hl ? (O - 0.75) / 0.25 : 0;
    if (ovK < 1) { wS *= ovK; wA *= ovK; wL *= ovK; }
    const tot = Math.min(wS + wA + wL, 1);
    for (const nm of names) kmT[nm] *= 1 - tot;
    kmT[a] = (kmT[a] || 0) + wS; kmT.a = (kmT.a || 0) + wA; if (wL) kmT.laugh = (kmT.laugh || 0) + wL;
  }
  km.step(kmT, dt, dt > 1e-5 ? 30 : 1e9);
}
// キーの絵を重ねる用の描画先（画面と同じ大きさ）。足して 1 になる重みで加算してから、画面へ重ねる
const layerTex = gl.createTexture(), layerFbo = gl.createFramebuffer();
const fsQuad = makeMesh(new Float32Array([-1, 1, 1, 1, -1, -1, 1, -1]), new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), new Uint16Array([0, 1, 2, 1, 3, 2]));
function makeLayer(drawFn, sel1, sel2, alpha = 1) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, layerFbo);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform1i(U.uMode, 0); gl.blendFunc(gl.ONE, gl.ONE);
  setMask(NONE, NONE);
  drawFn();
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  setBlend(false); setMask(sel1, sel2);
  gl.uniform4f(U.uView, 0, 0, 1, 1);
  drawRaw(fsQuad, layerTex, alpha);
  gl.uniform4f(U.uView, VIEW.cx, VIEW.cy, 1 / (VIEW.half * (view.width / view.height)), 1 / VIEW.half);
}

// ---- 描画リストを組む ------------------------------------------------------
const draws = [];      // 描く順
const parts = [];      // 毎フレーム頂点を更新するもの
function addPart(L) {
  const p = classify(L);
  if (!p) return null;
  p.L = L;
  p.mesh = gridMesh(L, p.cell);
  p.tex = makeTexture(L.img);
  p.alpha = p.alpha || one;
  p.sel1 = p.sel1 || NONE; p.sel2 = p.sel2 || NONE;
  parts.push(p);
  return p;
}
{
  const diffs = LAYERS.filter((L) => L.path.startsWith('表情差分')).map(addPart);
  const irisDiff = (key) => diffs.filter((p) => p.sel2 !== NONE && (key === 'R' ? p.sel2 === EYE_R : p.sel2 === EYE_L));
  const faceDiff = diffs.filter((p) => p.sel2 === NONE);
  let mouthDone = false, diffDone = false;
  const browParts = [];
  const keyDone = {};
  for (const L of LAYERS) {
    if (L.path.startsWith('表情差分')) continue;
    if (L.name.startsWith('目キー_')) {   // キーの形の目の絵。左右それぞれ、最初の 1 枚の位置で、まとめて描く
      const k = L.name.endsWith('R') ? 'R' : 'L';
      if (eyes[k].ke && !keyDone[k]) { keyDone[k] = true; draws.push({ keyEye: k }); }
      continue;
    }
    if (L.path.startsWith('頭/顔/口')) { if (!mouthDone) { draws.push({ mouth: true }); mouthDone = true; } continue; }
    if (L.path === '頭/前髪' && !diffDone) { diffDone = true; for (const p of faceDiff) draws.push({ p }); }   // 差分は眉の上・前髪（いちばん下のレイヤー）の下
    const p = addPart(L);
    if (!p) continue;
    draws.push({ p });
    if (L.name === 'ハイライト1R') for (const d of irisDiff('R')) draws.push({ p: d });
    if (L.name === 'ハイライト1L') for (const d of irisDiff('L')) draws.push({ p: d });
    if (L.path === '頭/顔/眉毛') browParts.push(p);
  }
  // てっぺんの線（headRound の line）は、後頭部の丸みのすぐ奥にも描く。後頭部が出てきた所だけ、線が隠れる
  if (headDome && headDome.line) {
    const i = draws.findIndex((d) => d.p && d.p.L.name === headDome.dome), ln = draws.find((d) => d.p && d.p.L.name === headDome.line);
    if (i >= 0 && ln) draws.splice(i, 0, { p: ln.p, alpha: one });
  }
  // まつげを、髪の上にも重ねる（キーの形の目だけ。model.json の lashOver）
  const lashOver = q.num('lashOver') ?? model.lashOver;   // ?lashOver= で試せる
  if (lashOver > 0) for (const k of ['R', 'L']) if (eyes[k].ke) draws.push({ keyEye: k, over: lashOver });
  // 眉は髪の上にも重ねて描ける（怒り・蔑むで、眉の角度が、髪に隠れずに見えるように）
  for (const p of browParts) draws.push({ p, alpha: () => F.browShow * 0.92, tint: Array.isArray(model.browTint) ? model.browTint : null });
}
const pFace = parts.find((p) => p.L.name === '輪郭ベース');
const pWhiteR = parts.find((p) => p.L.name === '白目R'), pWhiteL = parts.find((p) => p.L.name === '白目L');

// ---- マスク用の描画先 ------------------------------------------------------
const maskTex = gl.createTexture();
const maskFbo = gl.createFramebuffer();
function resize() {
  const dpr = Math.min(devicePixelRatio || 1, 2);
  const w = Math.max(2, Math.round(innerWidth * dpr)), h = Math.max(2, Math.round(innerHeight * dpr));
  if (view.width === w && view.height === h) return;
  view.width = w; view.height = h;
  gl.bindTexture(gl.TEXTURE_2D, maskTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, maskFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, maskTex, 0);
  gl.bindTexture(gl.TEXTURE_2D, layerTex);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  gl.bindFramebuffer(gl.FRAMEBUFFER, layerFbo);
  gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, layerTex, 0);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}
addEventListener('resize', resize);
resize();

function setMask(s1, s2) { gl.uniform4fv(U.uSel1, s1); gl.uniform4fv(U.uSel2, s2); }
function drawRaw(mesh, tex, alpha) {
  if (alpha <= 0.003) return;
  gl.uniform1f(U.uAlpha, alpha);
  gl.activeTexture(gl.TEXTURE0);
  gl.bindTexture(gl.TEXTURE_2D, tex);
  gl.bindVertexArray(mesh.vao);
  gl.drawElements(gl.TRIANGLES, mesh.count, gl.UNSIGNED_SHORT, 0);
}
function setBlend(multiply) {
  gl.uniform1i(U.uMode, multiply ? 1 : 0);
  if (multiply) gl.blendFuncSeparate(gl.DST_COLOR, gl.ZERO, gl.ZERO, gl.ONE);
  else gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
}

// 表示範囲（PSD 座標）。縦を基準にして、横は画面の縦横比ぶん広げる
// model.json の view（cx・cy・zoom）があれば、それを初期値にする（頭頂より上に帽子があるキャラなど）。URL の指定が優先
const MV = model.view || {};
// ペアで始めるとき（URL の pair=）の cx・cy・zoom は、2 体に共通の枠の指定なので、ここでは使わない（pair/host.js が読む）
const urlView = !PAIR_URL, uv = (k) => (urlView ? q.get(k) : null);
const VIEW = { cx: +(uv('cx') || MV.cx || 1500), cy: +(uv('cy') || MV.cy || 1010), half: 1060 / +(uv('zoom') || MV.zoom || 1) };
// ---- 配置（位置と大きさ）をマウスで変える は render.js
const { F, render, setCrop, setPlace } = (await import('./render.js?v=' + JS_V)).setupRender({
  $, BODY_BOTTOM, BODY_FEET, BODY_Y, DEG, EYE_L, EYE_R, FACE, HIP_STATIC, JAW_K, MODEL_NAME, NONE, PARAMS, PIV, POSE, ST, TAU, TILT_K, U, USER, MSC, VIEW, body,
  bodyT, brows, cheeks, clamp, cur, drawRaw, draws, ex, eyes, gl, keyMouth, keyMouthStep, lerp, makeLayer, maskFbo, maskTex, model, mouth,
  nose, pFace, pWhiteL, pWhiteR, parts, pin, pose, q, setBlend, setMask, stepSway, tmp, tune, uploadPos, urlView, view,
});
// ---- 入力: マウス / デモ / Webカメラ / マイク / 自動まばたき は input/index.js（役目ごとのファイルは input/<役目>.js）
const { GAZE_SPRING, KM_SHAPE, KM_SHAPE_INIT, KM_SHAPE_KEY, KM_SHAPE_KEYS, LS, P_OF, act, actStop, blink, gazeStep, lipNow, lipSet, mouse, partner, previewMotion, restMouth, startCamera, startMic, stopMic, updateTargets } = await (await import('./input/index.js?v=' + JS_V)).setupInput({
  $, DEG, EXPR, EXPR_TEST, JS_V, MODEL_NAME, PARAMS, ST, TAU, URLSET, USER, YAW_TEST, body, clamp, cur, eyeTune, keyMouth, kmVow, lerp, model,
  q, random, smoother, sstep, status, target, get setExpr() { return setExpr; }, get setMode() { return setMode; },
});
// ---- ペア配信のメインの側（サブを選ぶと、初めて pair/host.js を読み込む。使わなければ、読まない）
const PAIR = {
  host: null, wait: null, want: '',   // want: 選んだサブ（初めて選んだときの、host.js を読み込んでいる間も、名前が分かるように）
  get name() { return PAIR.host ? PAIR.host.name : PAIR.want; },
  async set(name) {
    PAIR.want = name;
    if (!name && !PAIR.wait) return;
    PAIR.wait ??= import('./pair/host.js?v=' + JS_V).then((m) => m.createPairHost({ $, F, JS_V, PAIR_URL, ST, URLSET, VIEW, buildSliders, lipNow, model, q, setCrop, setPlace, setTick: (f) => { LOOP.tick = f; }, view }));
    PAIR.host = await PAIR.wait;
    PAIR.host.set(name);
  },
};
// ---- UI は ui.js
const { buildSliders, secManual, setExpr, setMode, tuneSet } = (await import('./ui.js?v=' + JS_V)).setupUI({
  $, EX_KEYS, HAT_SWAY, IRIS_DIFF, KM_SHAPE, KM_SHAPE_INIT, KM_SHAPE_KEY, KM_SHAPE_KEYS, LAYERS, LS, MODEL_NAME, PAIR, PAIR_URL, P_OF,
  ST, SUB, URLSET, USER, VIEW, act, actStop, blink, body, clamp, cur, diffW, ex, exFrom, eyeTune, keyMouth, lipNow, lipSet,
  model, parts, previewMotion, q, restMouth, startCamera, startMic, status, step, stopMic, target, tune, urlNum, get EXPR() { return EXPR; },
  get EYE_TUNE() { return EYE_TUNE; }, get PARAMS() { return PARAMS; }, get PHYS() { return PHYS; },
  get PHYS_BY_LAYER() { return PHYS_BY_LAYER; }, get PHYS_SLIDERS() { return PHYS_SLIDERS; }, get TUNE() { return TUNE; },
  get USER_ITEMS() { return USER_ITEMS; },
});
// ---- メインループ ----------------------------------------------------------
// model.headSpring（書かなければ前と同じ）: {"f": 速さ(Hz), "d": 止まりやすさ}。マウスとデモのときだけ、頭の向き（yaw・pitch・roll）を、2 次のばねで追わせる。
// 前の追い方（1 次の遅れ）は、マウスが動いた瞬間から最も速く動き出し、あとはだらだら止まる。ばねだと、動き出しは 0 からなめらかに速くなるので、
// 視線（6.2 Hz のばね）が先に動いて、頭が、ひと呼吸おいて重さをもって追いかける（d は 0.86 以上。小さいと、小刻みに振ったとき、頭が揺れ続ける）
const HEAD_SPRING = model.headSpring && typeof model.headSpring.f === 'number' ? model.headSpring : null, HEAD_V = { yaw: 0, pitch: 0, roll: 0 };
function step(time, dt) {
  updateTargets(time);
  stepPinEyes(time, dt);
  const hs = HEAD_SPRING && (ST.mode === 'mouse' || ST.mode === 'demo') && dt > 0 && dt < 0.5;
  for (const p of PARAMS) {
    if (GAZE_SPRING[p.key]) gazeStep(GAZE_SPRING[p.key], p.key, dt);
    else if (hs && p.key in HEAD_V) {
      const om = TAU * HEAD_SPRING.f, d = typeof HEAD_SPRING.d === 'number' ? HEAD_SPRING.d : 0.9, n = Math.max(1, Math.ceil(dt / 0.008)), h = dt / n;
      for (let i = 0; i < n; i++) { HEAD_V[p.key] += (om * om * (target[p.key] - cur[p.key]) - 2 * d * om * HEAD_V[p.key]) * h; cur[p.key] += HEAD_V[p.key] * h; }
    }
    else {
      cur[p.key] += (target[p.key] - cur[p.key]) * (1 - Math.exp(-dt * p.k));
      if (HEAD_SPRING && p.key in HEAD_V) HEAD_V[p.key] = 0;
    }
    if (ST.mode !== 'manual' && p.input && (!secManual || secManual.classList.contains('open'))) { p.input.value = cur[p.key]; p.show(); }   // 閉じている間は、スライダーを書き換えない
  }
  // 表情はなめらかに切り替える
  ST.nowT = time;
  const e = EXPR[ST.exprName], kx = 1 - Math.exp(-dt * 11), xl = tune.exprLive, tEx = (time - ST.exprT0) / 1000;
  if (xl <= 0) for (const k of EX_KEYS) ex[k] += ((e[k] || 0) - ex[k]) * kx;
  else {
    const nS = Math.max(1, Math.ceil(dt / 0.008)), hS = dt / nS, x1 = Math.min(xl, 1);
    for (const k of EX_KEYS) {
      const D = EX_DYN[k] || EX_DYN.mouthOpen, tg = tEx < D.t * x1 ? (exFrom[k] ?? (e[k] || 0)) : (e[k] || 0);
      const om = TAU * D.f, d = xl <= 1 ? lerp(1, D.d, xl) : lerp(D.d, D.d * 0.6, xl - 1);
      let v = exV[k] || 0;
      for (let i = 0; i < nS; i++) { v += (om * om * (tg - ex[k]) - 2 * d * om * v) * hS; ex[k] += v * hS; }
      exV[k] = v;
    }
  }
  ex.eyeMul += ((e.eyeMul ?? 1) - ex.eyeMul) * (1 - Math.exp(-dt * 22));
  ex.eyeMulR += ((e.eyeMulR ?? 1) - ex.eyeMulR) * (1 - Math.exp(-dt * 22)); ex.eyeMulL += ((e.eyeMulL ?? 1) - ex.eyeMulL) * (1 - Math.exp(-dt * 22));
  ex.mouthWidth += ((e.mouthWidth ?? 1) - ex.mouthWidth) * kx;
  // 差分の絵（瞳・赤面など）: まばたきで隠して替えるときは、目が閉じるまで待ってから、すばやく替える
  const hideSwap = xl > 0 && ST.mode !== 'manual' && tEx < 0.4 && !!blink.steps;
  const on = new Set(((hideSwap && tEx < 0.075 ? EXPR[ST.exprPrev] : e).diffs) || []);
  const kd = hideSwap ? 1 - Math.exp(-dt * 40) : kx;
  for (const p of parts) if (p.diff) diffW[p.diff] = (diffW[p.diff] || 0) + ((on.has(p.diff) ? 1 : 0) - (diffW[p.diff] || 0)) * kd;
  resize();
  render(time, dt);
}
let last = performance.now();
// ペア配信だけが使う。サブの窓: gap = 前に描いてから、これだけ（ミリ秒）たつまで描かない（0 = 毎コマ描く）、stop = もう描かない、drawn = 次に描いたあとに 1 回呼ぶ。
// メインの窓: tick = 毎コマ、描いたあとに呼ぶ（メインの様子を、サブへ伝える。pair/host.js）
const LOOP = { gap: 0, stop: false, drawn: null, tick: null };
function frame(time) {
  if (LOOP.stop) return;
  if (!LOOP.gap || time - last >= LOOP.gap) {
    const dt = clamp((time - last) / 1000, 0.001, 0.1);
    last = time;
    step(time, dt);
    if (LOOP.drawn) { const f = LOOP.drawn; LOOP.drawn = null; f(); }
    if (LOOP.tick) LOOP.tick();
  }
  requestAnimationFrame(frame);
}
// 動かし方は、ui.js の初めの所（setupUi の終わり）で、1 回だけ決める（前は、ここでもう 1 回 setMode を呼んでいた。
// mode=camera で、カメラの準備を 2 回始めかけていた。最後の状態は同じ）
// 確認用: ?dir=0〜8 で方向ボタンを押した状態から始める
if (q.has('dir')) { const d = document.querySelectorAll('#dirs button')[+q.get('dir')]; if (d) d.click(); }
if (q.has('sim')) {
  // 確認用: ?mode=demo&sim=7.5 のように指定すると、その秒数ぶんを一気に進めた瞬間の絵で止まる
  // （mx / my でマウス位置も指定できる）
  if (q.has('mx')) mouse.x = +q.get('mx');
  if (q.has('my')) mouse.y = +q.get('my');
  const n = Math.round(+q.get('sim') * 60);
  const hold = () => { render(n * 1000 / 60, 1e-6); requestAnimationFrame(hold); };
  requestAnimationFrame(() => { for (let i = 1; i <= n; i++) { ST.skipDraw = i < n; step(i * 1000 / 60, 1 / 60); } hold(); });
} else requestAnimationFrame(frame);
// 確かめの道具が読む窓口（window.__ready・__state・__setBodyTrack・__phys）と、計測用の ?probe=1 は testhooks.js
installTestHooks({
  FACE_TOP, HX, PHYS, R0, SKIN, ST, USER, VIEW, brows, byName, cur, eyes, headPose, model, mouth, nose, parts, q, surfMap, tune,
});
if (SUB) {
  // メインの窓（pair/host.js）が呼ぶ窓口。サブの窓にだけ作る
  setCrop(true);
  window.__pair = {
    metrics: { eyeY: (model.curves.eyeR.iris[1] + model.curves.eyeL.iris[1]) / 2, yMax: model.yMax },   // 目の高さと、絵の下の端
    setView: (v) => { Object.assign(VIEW, v); },
    // light 軽い = 1 秒に 30 回（33 ちょうどで比べると、60 Hz の画面のわずかな揺れで、20 回に落ちる）、drift 体のゆれ、react・gaze 反応の多さ・メインを見つめる多さ
    setOpts: (o) => { LOOP.gap = o.light ? 30 : 0; ST.drift = o.drift; partner.setOpts(o); },
    setGeo: partner.setGeo, setCue: partner.setCue,   // メインのいる側と目の高さの差（配置が変わったとき）・メインの様子（毎コマ）
    getSet: () => { const s = tuneSet(); delete s.vowels; return s; },   // サブの調整した値（配信用の URL に入れる）。サブは口パクをしないので、母音の口の形は入れない
    setRemote: partner.setRemote, remoteState: partner.remoteState,   // 離れた相方の動き（ベータ。pair/room.js）
    face: { exprs: Object.keys(EXPR), cam: model.camMouth || null },   // 相方の画面に渡す物: 選べる表情の名前と、カメラの口の合わせ方
    brain: partner.brain,   // 確かめの道具が、気分を選んだり、今の気分を読んだりする
    whenDrawn: (f) => { LOOP.drawn = f; },
    dispose: () => { LOOP.stop = true; gl.getExtension('WEBGL_lose_context')?.loseContext(); },   // GPU のメモリを、すぐ手放す
  };
} else if (PAIR_URL) {
  // 配信用の URL（ui=0）では、2 体がそろうまで、メインも出さない（1 体だけがまん中に映り、横へ跳ぶのを見せない）。出すのは pair/host.js（サブを読み込めなかったときも出す）
  if (q.get('ui') === '0') view.style.visibility = 'hidden';
  PAIR.set(PAIR_URL).catch((e) => { view.style.visibility = ''; throw e; });
}
