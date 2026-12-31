// 手のギミック（実験 7）: キャラの手前に、「そで + 手」の切り抜きを重ねて、手をふる・バイバイ などの動きを出す。
// 絵と置き方は hands/<モデルの名前>/hands.json（無ければ、何もしない = 前と同じ）。
//
// 1 本の腕は、同じ大きさの絵（奥から back → hand → front）:
//   back  … そで の全部（そで口の穴の中は、暗い色）   hand … 手 + 腕（腕は、そで口の穴から 中へ入る）   front … そで口の穴の 手前のふちより下
//   手は、形ごとに 1 枚ずつ（hands.json の arms.<側>.hands = { open: パー, relax: 軽く閉じた手, peace: ピース }）。絵は partsgen/tools/handparts.py が作る
// 動かす所は 2 つ: ひじ（elbow。そで の下の端。腕の全部を回す）と、手首（wrist。手だけを回す）。
// 手首を、ひじより 少し遅らせて 大きめに振ると、やわらかく ふって見える（同時に同じだけ回すと、板を振ったように見える）。
//
//   const H = await setupHands({ dir, makeTexture, makeMesh, uploadPos, drawRaw });
//   H.play('wave');            // 出す（'wave' 手をふる・'bye' バイバイ・'both' 両手・'peace' ピース・'hai' はーい・'peace2' 両手ピース・'pata' わーい）
//   H.draw(t, show);           // 毎フレーム（t は秒）。描く前に、ふつうの重ね方・マスクなし にしておく。show = false は 動きを 進めるが 描かない（実験 49）
//   H.active() / H.lift(side)  // 出ているか / その側の手が どれだけ上がっているか（0〜1。肩を少し上げるのに使う）
//   H.canPlay(名前) / H.canHold('mic') / H.inUse()   // 今 出せるか（実験 47。env.blocked() が true の間 = 演技の 最中 は 出さない。実験 49）/ 手を 何かに 使っているか（実験 49）
export async function setupHands(env) {
  const { dir, makeTexture, makeMesh, uploadPos, drawRaw } = env, q = env.q || new URLSearchParams('');
  let cfg = null;
  try { const r = await fetch(dir + '/hands.json'); if (r.ok) cfg = await r.json(); } catch (e) { cfg = null; }
  if (!cfg || !cfg.arms) return null;
  // 絵は、まとめて読みはじめる（前は、1 枚ずつ順に待っていた = 枚数ぶんの往復を順に待つので、配る側が遅いと、大きく遅れた）。
  // 同じ絵を 2 度頼まれたら、読みはじめてある物を返す
  const loads = new Map();
  let loadedN = 0;
  const load = (src) => {
    if (!loads.has(src)) {
      const p = new Promise((res, rej) => { const im = new Image(); im.onload = () => { loadedN++; if (env.progress) env.progress(loadedN, loads.size); res(im); }; im.onerror = () => rej(new Error('手の絵を読み込めません: ' + src)); im.src = dir + '/' + src; });
      p.catch(() => {});   // 失敗は、使う所（下の texJobs・shapeJobs）で扱う
      loads.set(src, p);
    }
    return loads.get(src);
  };
  const DEG = Math.PI / 180, TAU = Math.PI * 2;
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const sstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  const outBack = (x, k = 1.4) => { const c3 = k + 1; x = clamp(x, 0, 1); return 1 + c3 * Math.pow(x - 1, 3) + k * Math.pow(x - 1, 2); };   // 少し行きすぎてから止まる
  const inCubic = (x) => { x = clamp(x, 0, 1); return x * x * x; };
  const num = (k, d) => { const v = +q.get(k); return q.has(k) && Number.isFinite(v) ? v : d; };   // URL で 試せる 値（書かなければ 既定値）。どの 構えの値より 先に 定義する（実験 46 で 順番を 踏んだ）
  // もじもじ（実験 40）の 構え: 高さ・ひじを内へ寄せる量・腕と手首の 内への傾き（度）。URL の mj_y=・mj_dx=・mj_a1=・mj_a2= で 試せる（3 通りを 見比べて、この値に）
  //   実験 46（作者: 手の平が見えているのは おかしい → 視聴者には 手の甲が 見える向き）: 絵を 手の甲（back）に替え、ひじを 外へ（dx が −）・腕を ハの字に。
  //   9 通りの 止めた絵から「指先を 胸の前で 少し 重ねる」に（作業フォルダの _checke46_moji_opts.png）。左右で 値を 分けた（URL の mj_y=・mj_dxl=・mj_dxr=・mj_a1l=・mj_a1r=・mj_a2l=・mj_a2r=）
  // もじもじの 指つんつん（tsun）は 実験 46 で 作って 見比べ、作者が「手の甲を重ねる」を 選んだので 外した（作りは タグ exp46-fix）
  const MJ = { y: num('mj_y', 0.1), dxL: num('mj_dxl', -200), dxR: num('mj_dxr', -140), a1L: num('mj_a1l', 40), a1R: num('mj_a1r', 41), a2L: num('mj_a2l', 28), a2R: num('mj_a2r', 27) };
  //   作者「手首の部分と服の袖の部分がぶつかって変」→ 手首の角度 50 度で、手の付け根が そで口の ふちに はみ出していた。手首は 28 度まで・内への向きは 腕（40 度）で（_check\e46_moji_q.png の 1）
  // わんこの手（実験 42）の 構え。URL の wn_y=・wn_dx=・wn_a1=・wn_a2=（両手ハートは 実験 46 で 外した）
  // マイク（実験 43）の 構え: 高さ・ひじを内へ寄せる量・腕と手首の傾き（度）・顔に ついていく割合・顔の基準点（null = あご先の前）。URL の mc_y=・mc_dx=・mc_a1=・mc_a2=・mc_fa=
  //   実験 46（作者: マイクが大き過ぎる・マイクを持っている手の向きが おかしい・腕の角度にも 違和感）: 絵を 小さいマイクを 指の背の側から 握る手（micb。マイクを 内へ 20 度 描いてある）に、
  //   長いそでで、ひじを 外へ・腕を ハの字に（マイクの頭が あごの 左下へ 向く）
  const MC = { y: num('mc_y', 0.19), dx: num('mc_dx', -170), a1: num('mc_a1', 25), a2: num('mc_a2', -10), fa: num('mc_fa', 0.85), fp: 'mic' };   // 10 通りの 止めた絵から（作業フォルダの _check\e46_mic_opts2.png の a を、口を大きく開けた顔の 6 つの向きで 口に かからない所まで 下げた = e46_mic_dirs2.png）   // fp 'mic' = js/avatar.js の HF_MIC
  // ちょいちょい（実験 46）: 1 回ごとの [はじまりの秒, 深さ, 長さ（秒）]。押すたびに 順に（乱数なし。録画が そろう）。どれも 間隔が そろわない・深さが 毎回 違う
  const CH = { k: num('ch_k', 0.3), a2: num('ch_a2', 10), ant: num('ch_ant', 0.12), lag: num('ch_lag', 0.06) };   // ant・lag（実験 46。見直し）: 折る前に 指を 少し 開く タメ・前腕が 指より 遅れる 秒
  const CHOI = { n: 0, cur: 0, pat: [
    [[0.50, 1.0, 0.42], [1.00, 0.72, 0.30], [1.29, 0.92, 0.34], [1.76, 0.55, 0.38]],
    [[0.52, 0.85, 0.34], [0.84, 1.0, 0.38], [1.40, 0.66, 0.30], [1.68, 0.82, 0.40]],
    [[0.48, 1.0, 0.46], [1.08, 0.8, 0.30], [1.36, 0.62, 0.28], [1.62, 0.88, 0.42]]] };
  if (q.has('choi_n')) CHOI.cur = ((Math.floor(+q.get('choi_n')) || 0) % CHOI.pat.length + CHOI.pat.length) % CHOI.pat.length;   // 止めた絵の確認用（範囲の外・数字でない値でも 壊れない。実験 47b）
  // いいね（実験 46。見直し）の 値
  const TB = { t: num('tb_t', 0.5), p: num('tb_p', 1), y: num('tb_y', -0.02), keep: num('tb_keep', 0.55) };
  // 1 回の「突く」: すばやく 行って（はじめの 3 割）、ゆっくり 戻る
  const jab = (x) => (x <= 0 || x >= 1 ? 0 : x < 0.3 ? Math.sin(Math.PI / 2 * x / 0.3) : Math.pow(Math.cos(Math.PI / 2 * (x - 0.3) / 0.7), 2));
  // 指ハート（実験 46）: 押した回数（2 回めの ちょんの 有り無し）
  const FH = { n: 0 };
  // 1 回の「折る」: すばやく 折って（はじめの 3 割）、なだらかに 戻す
  const beck = (x) => (x <= 0 || x >= 1 ? 0 : x < 0.3 ? 1 - Math.pow(1 - x / 0.3, 2) : 1 - sstep(0.3, 1, x));
  // ちょいちょいの 折り（実験 46。見直し）: − は 折る前に 指を 少し 開く タメ（開いている時だけ 入る = 続けて 折る間は 入らない）
  const choiFold = (u) => {
    let pos = 0, pre = 0;
    for (const [t0, A, L] of CHOI.pat[CHOI.cur]) {
      pos = Math.max(pos, A * beck((u - t0) / L));
      pre = Math.max(pre, A * sstep(t0 - 0.13, t0 - 0.01, u) * (1 - sstep(t0 - 0.01, t0 + 0.05, u)));
    }
    return (pos - CH.ant * pre * (1 - clamp(pos * 4, 0, 1))) * (1 - sstep(1.95, 2.15, u));
  };
  const WN = { y: num('wn_y', 0.15), dx: num('wn_dx', 232), a1: num('wn_a1', 15), a2: num('wn_a2', -10), k: num('wn_k', 1.2) };   // k（実験 46）: 手の絵だけの 大きさ（手首を 中心に）。作者「パーツを もう少し 大きく」→ 7 通りから 1.3 倍を 選んだが「やはり大きかった」→ 1.2 倍・すき間を保つ（dx 280 → 232。作業フォルダの _check\e46_wan_size.png の 6）

  // ---- 腕（絵と、置く所）----------------------------------------------------
  // place: ひじを置く所（モデルの座標。画面の下の端より下）。scale: 絵の 1 画素が、モデルの何画素か
  const PLACE = Object.assign({ L: { x: 930, y: 2240 }, R: { x: 2070, y: 2240 }, scale: 1.12, drop: 1100 }, cfg.place || {});
  // 確認用: URL の hand_k=0.85（手だけの大きさの倍率）・hand_lx= / hand_rx=（ひじを置く所の x）・hand_y=（y）で、絵を作り直さずに試す
  const HK = q.has('hand_k') ? +q.get('hand_k') : 1;
  const SH = q.has('hand_sh') ? +q.get('hand_sh') : +PLACE.shadow || 0, SH_COLOR = PLACE.shadowColor || [0.787, 0.693, 0.67];   // 手の影（ずらす量。モデルの画素）
  if (q.has('hand_lx')) PLACE.L = Object.assign({}, PLACE.L, { x: +q.get('hand_lx') });
  if (q.has('hand_rx')) PLACE.R = Object.assign({}, PLACE.R, { x: +q.get('hand_rx') });
  if (q.has('hand_y')) { PLACE.L = Object.assign({}, PLACE.L, { y: +q.get('hand_y') }); PLACE.R = Object.assign({}, PLACE.R, { y: +q.get('hand_y') }); }
  // 絵は、待たずに読みはじめて、そろった所で使えるようにする（下の loaded）。キャラの最初の表示を、手の絵（10 MB ほど）のぶん遅らせない。
  // そろうまでは、手の動きは出せない（usable が false = パネルのボタンは薄いまま）
  const arms = {}, texJobs = [], shapeJobs = [];
  let texOk = false;
  for (const side of Object.keys(cfg.arms)) {
    const a = cfg.arms[side], tex = { hands: {} };
    for (const k of ['back', 'front']) texJobs.push(load(a.img[k]).then((im) => { tex[k] = makeTexture(im); }));
    const shapes = a.hands || { open: a.img.hand };   // 実験 47b: 手の形の 絵は、MOVES で 使う形だけを、MOVES の あとで 読む（下の「使う形だけ 読む」）
    const quad = () => makeMesh(new Float32Array(8), new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), new Uint16Array([0, 1, 2, 1, 3, 2]));
    let long = null;   // 実験 45: 長いそで（hands.json の long。顔の高さまで 届く 前腕）
    if (a.long) { long = { w: a.long.size[0], h: a.long.size[1], elbow: a.long.elbow }; texJobs.push(load(a.long.img.back).then((im) => { tex.backLong = makeTexture(im); }), load(a.long.img.front).then((im) => { tex.frontLong = makeTexture(im); })); }
    const dims = {};   // 実験 43: 今の枠に 収まらない形（マイク）は、自分の 大きさと 手首の所を 持つ（hands.json の dims）
    for (const k of Object.keys(a.dims || {})) dims[k] = { w: a.dims[k].size[0], h: a.dims[k].size[1], wrist: a.dims[k].wrist };
    arms[side] = { side, sg: side === 'L' ? 1 : -1, w: a.size[0], h: a.size[1], elbow: a.elbow, wrist: a.wrist, tex, shapes, dims, long, sleeve: '', q: { back: quad(), hand: quad(), front: quad() },
      y: 1, a1: 0, a2: 0, s: 1, on: false, shape: 'open' };   // y: 下がっている量（1 = 画面の下に隠れている）、a1: 腕の角度、a2: 手首の角度（ラジアン）、shape: 手の形
  }

  // ---- 動き（u = はじめてからの秒。戻り値: 下がっている量 y・腕の角度 a1・手首の角度 a2。角度は、内側（顔の側）が +）--------
  // 上がる: すばやく上がって、少し行きすぎて止まる。ふる: はじめと終わりを、なだらかに（急に振りはじめない・急に止めない）。下がる: ゆっくり動きだして、すっと下がる
  const MOVES = {
    // 手をふる: ひじから 大きく、ゆったり。手首は、0.18 回ぶん 遅れて、大きめに
    wave: { dur: 3.3, f: (u) => {
      const up = outBack(u / 0.55, 1.2), down = inCubic((u - 2.75) / 0.55);
      const w = sstep(0.35, 0.8, u) * (1 - sstep(2.3, 2.8, u)), ph = TAU * 2.0 * (u - 0.5);
      return { y: (1 - up) + down, a1: (14 * (1 - up) + 10 * down + 9 * w * Math.sin(ph)) * DEG, a2: (-9 * up * (1 - down) + 17 * w * Math.sin(ph - 1.15)) * DEG };   // 手は、少し外へ傾けて構える（−9 度）
    } },
    // バイバイ: 少し低い所で、手首だけを 小さく 速く
    bye: { dur: 2.7, f: (u) => {
      const up = outBack(u / 0.45, 1.0), down = inCubic((u - 2.2) / 0.5);
      const w = sstep(0.3, 0.6, u) * (1 - sstep(1.8, 2.2, u)), ph = TAU * 3.1 * (u - 0.4);
      return { y: 0.13 + (1 - 0.13) * ((1 - up) + down), a1: (12 * (1 - up) + 8 * down + 8 + 3 * w * Math.sin(ph - 0.5)) * DEG, a2: (-2 * up * (1 - down) + 21 * w * Math.sin(ph)) * DEG };
    } },
    // ピース: 上げて、止めて見せる（止めている間も、ごく小さく ゆれる。ぴたりと止めると、貼った絵に見える）
    peace: { dur: 2.9, shape: 'peace', f: (u) => {
      const up = outBack(u / 0.5, 1.5), down = inCubic((u - 2.35) / 0.55);
      const w = sstep(0.4, 0.7, u) * (1 - sstep(2.0, 2.4, u)), ph = TAU * 1.25 * (u - 0.5);
      return { y: 0.05 + 0.95 * ((1 - up) + down), a1: (12 * (1 - up) + 8 * down + 2 + 2.2 * w * Math.sin(ph)) * DEG, a2: (-8 * (1 - up) + 5 * w * Math.sin(ph - 0.9)) * DEG };
    } },
    // 両手ピース用: ピースを 上下に ちょこちょこ はずませて、手首を 大きめに 傾ける（「いえーい」）
    peaceB: { dur: 3.0, shape: 'peace', f: (u) => {
      const up = outBack(u / 0.45, 1.3), down = inCubic((u - 2.45) / 0.55);
      const w = sstep(0.35, 0.6, u) * (1 - sstep(2.05, 2.45, u)), ph = TAU * 2.0 * (u - 0.45);
      return { y: 0.045 - 0.045 * w * Math.abs(Math.sin(ph)) + 0.955 * ((1 - up) + down), a1: (12 * (1 - up) + 8 * down + 2 + 3 * w * Math.sin(ph)) * DEG, a2: (-8 * (1 - up) + 11 * w * Math.sin(ph - 0.9)) * DEG };
    } },
    // はーい: まっすぐ 上げて、元気よく ふる。高さは「手をふる」と同じ（それより上げると、そで の下の端が 画面に出て、切れ目が見える）
    hai: { dur: 2.6, f: (u) => {
      const up = outBack(u / 0.42, 1.2), down = inCubic((u - 2.05) / 0.55);
      const w = sstep(0.35, 0.6, u) * (1 - sstep(1.75, 2.1, u)), ph = TAU * 1.1 * (u - 0.45);
      const ph2 = TAU * 2.5 * (u - 0.5);   // 上げきった所で、手を 大きめに ふる（「はーい！」と 元気よく）
      return { y: (1 - up) + down, a1: (10 * (1 - up) + 8 * down - 3 + 6 * w * Math.sin(ph2)) * DEG, a2: (2 + 13 * w * Math.sin(ph2 - 1.1)) * DEG };
    } },
    // わーい: 低めの所で、小さく 速く ぱたぱた（うれしくて 手が動く感じ。ふり幅は小さく）
    pata: { dur: 2.3, f: (u) => {
      const up = outBack(u / 0.4, 1.3), down = inCubic((u - 1.8) / 0.5);
      const w = sstep(0.25, 0.5, u) * (1 - sstep(1.45, 1.85, u)), ph = TAU * 3.6 * (u - 0.3);
      const hop = 0.05 * w * Math.abs(Math.sin(TAU * 1.8 * (u - 0.3)));   // 手も 上下に はずむ
      return { y: 0.16 - hop + 0.84 * ((1 - up) + down), a1: (12 * (1 - up) + 8 * down + 4 + 8 * w * Math.sin(ph)) * DEG, a2: (-4 + 22 * w * Math.sin(ph - 1.0)) * DEG };
    } },
    // ---- 実験 40: 今の絵（パー・軽く閉じた手）だけで できる ジェスチャー（dx = ひじを 内へ寄せる量。実験 39 の仕組み）----
    // いえいえ（iie）は 実験 46 で 外した（作者: 作り直した動きも「変なので不要」。作りは タグ exp46-fix）
    // もじもじ: 胸の前で、両手の甲を こちらへ向けて 内へ傾け、指先を 重ねる（実験 46 で 直した。作りは mkMoji）
    moji: mkMoji(0), moji2: mkMoji(1),
    // ちょいちょい（おいで）: 肩の前で、軽く閉じた手を、指先から こちらへ 折る（平たい絵なので、手を 手首の所から 縦に縮めて、折れて見せる = sy）。
    // 実験 46（作者: 動きの方向は良いが 規則的すぎる）: 折る 間隔・深さ・速さを 1 回ごとに 変える（「ちょい……ちょいちょい」）。押すたびに 3 通りを 順に（乱数なし）。
    // 折る所は すばやく、戻りは なだらかに。折るたびに 前腕も 少し 引く。止まっている間も ゆっくり 漂う。深さは URL の ch_k=（縦に縮める割合）・ch_a2=（手首を 折る角度）
    choi: { dur: 2.7, shape: 'relax', f: (u) => {   // 実験 46: 折る前の タメ・指が 先で 前腕は 少し 遅れて 引く
      const up = outBack(u / 0.42, 1.1), down = inCubic((u - 2.15) / 0.5), on = up * (1 - down);
      const fold = choiFold(u), arm = choiFold(u - CH.lag);
      const drift = Math.sin(TAU * 0.55 * u + 0.4);   // 止まっている間も ゆっくり 漂う（ぴたりと止めない）
      return { y: 0.1 + 0.9 * ((1 - up) + down) + 0.02 * Math.max(arm, 0), a1: (12 * (1 - up) + 8 * down + 5 * on + 1.1 * drift * on - 1.6 * arm) * DEG,
        a2: (2 + CH.a2 * fold + 1.4 * drift * on) * DEG, sy: 1 - CH.k * fold };
    } },
    // ---- 実験 41: 手の形の 1 枚目（グー・指さし・サムズアップ。partsgen/chars/chiwa/prompts/prompt_76.txt）----
    // ガッツポーズ（guts）は 実験 46 で 外した（作者: 不要。直した動きは コミット 381eaec に残る）
    // サムズアップ（いいね）: 肩の前で 親指を立てて、「ぐっ」と 押し出して 見せる。
    // 実験 46（見直し）: 出す → 一瞬 引く（タメ）→ すばやく 突いて 少し 行きすぎて 止まる（1 回だけ）→ そのまま 見せる → ゆっくり 力が 抜ける（元までは 戻さない）。
    // 手首は 少し 遅れて 立ち上がる。ウインクと 小さな うなずきは 手の 止まる 瞬間に（js/avatar.js の 表 R）。値は URL の tb_t=（「ぐっ」の 秒）・tb_p=（押し出す量）・tb_y=（押すときに 上がる量。− = 上へ）・tb_keep=（力が 抜けたあとの 残り）
    thumb: { dur: 2.6, shape: 'thumb', f: (u) => {
      const up = outBack(u / 0.4, 1.3), down = inCubic((u - 2.05) / 0.55), on = up * (1 - down);
      const lag = 1 - outBack((u - 0.06) / 0.42, 1.0);   // 手首は 少し 遅れて 立ち上がる
      const ant = sstep(TB.t - 0.15, TB.t - 0.02, u) * (1 - sstep(TB.t - 0.02, TB.t + 0.05, u));   // タメ: 一瞬 引く
      const hit = outBack((u - TB.t) / 0.2, 2.2);   // ぐっ: すばやく 突いて、少し 行きすぎて 止まる
      const rel = 1 - (1 - TB.keep) * sstep(TB.t + 0.5, TB.t + 1.3, u);   // 見せている間に ゆっくり 力が 抜ける
      const push = TB.p * (hit * rel - 0.35 * ant);
      const drift = Math.sin(TAU * 0.55 * u + 0.9) * sstep(TB.t + 0.3, TB.t + 0.7, u);   // 止めている間の ごく小さな 漂い
      return { y: 0.07 + TB.y * push + 0.93 * ((1 - up) + down), a1: (12 * (1 - up) + 8 * down + (5 + 2.2 * push + 0.7 * drift) * on) * DEG,
        a2: (-8 * lag + (-3 + 5 * push + 1.2 * drift) * on) * DEG };
    } },
    // 指さし（point）は 実験 46 で 外した（作者: こちらを指す に作り直した動きも「変なので不要」。作りは タグ exp46-fix）
    // じゃんけん（janken）は 実験 46 で 外した（作者: 不要。作り直した動きは コミット 381eaec に残る）
    // ---- 実験 42: 手の形の 2 枚目（ハートの片側・指ハート・丸めた手。prompts/prompt_78.txt）----
    // 両手ハート（heart2）は 実験 46 で 外した（作者: 直した動きも「変なので不要」。作りは タグ exp46-fix）
    // わんこの手: 丸めた両手を 胸の前に そろえて、「わん、わん」と 2 回 はずむ（手首から 少し 下へ 振る）
    wan: mkWan(0), wan2: mkWan(1),
    // 指ハート: 肩の前で、親指と人さし指で 小さなハート。こちらへ「ちょん」と 押し出す。
    // 実験 46（作者: もう少し 自然な動きに）: 手首が 遅れて ついてくる 上げ方・「ちょん」のあとに 小さな 2 回め（押すたびに 有り無しが 替わる）・
    // 止めている間は、ハートを ゆっくり 顔の方へ 傾けて 見せる（同じ波の くり返しに しない）
    fheart: { dur: 2.6, shape: 'fheart', f: (u) => {
      const up = outBack(u / 0.4, 1.3), down = inCubic((u - 2.05) / 0.55), on = up * (1 - down);
      const lag = 1 - outBack((u - 0.06) / 0.42, 1.0);   // 手首は 少し 遅れて 立ち上がる
      const pop = jab((u - 0.46) / 0.34) + (FH.n % 2 ? 0 : 0.45 * jab((u - 0.86) / 0.3));   // ちょん（2 回めは 押すたびに 有り無し）
      const lean = sstep(0.9, 1.7, u);   // ゆっくり 顔の方へ 傾ける
      const drift = Math.sin(TAU * 0.6 * u + 0.5) * sstep(0.8, 1.2, u);
      return { y: 0.08 - 0.025 * pop + 0.92 * ((1 - up) + down), dx: 60, a1: (12 * (1 - up) + 8 * down + (7 + 2 * pop + 1.5 * lean + 0.8 * drift) * on) * DEG,
        a2: (-12 * lag + (6 * pop - 4 + 4 * lean + 1.6 * drift) * on) * DEG };
    } },
    // ---- 実験 43: マイクを持って歌う（hold = 上げたまま保つ。HANDS.hold('mic', true/false) で 出し入れ。d = 下ろしはじめてからの秒、保っている間は −1）----
    // 画面の左の手（キャラの右手）で、マイクの頭を あごの前（口の少し下）に 構える。顔に ついていく（fa。ばねで 少し遅れる）。
    // 保っている間も 止めきらず、ごく小さく ゆれる。dur は 確かめの道具（hand_cut.mjs）と 止めた絵のための 長さ
    mic: { hold: true, dur: 2.0, shape: 'micb', sleeve: 'long', f: (u, d = -1) => {   // 実験 46: 小さいマイク・長いそで
      const up = outBack(u / 0.55, 1.1), down = d < 0 ? 0 : inCubic(d / 0.5), on = up * (1 - down);
      return { y: MC.y + (1 - MC.y) * ((1 - up) + down), dx: MC.dx * on, a1: (12 * (1 - up) + 8 * down + MC.a1 * on + 0.8 * on * Math.sin(u * 1.3)) * DEG,
        a2: (MC.a2 * on + 1.2 * on * Math.sin(u * 1.1 + 0.7)) * DEG, fa: MC.fa * on, fp: MC.fp };
    } },
    // ---- 実験 45: 顔に 当てる手（長いそで = sleeve 'long'。顔の高さまで 届く。手の甲の絵 prompts/prompt_82.txt）----
    // ふふっ（fufu）は 実験 46 で 外した（作者: 不要。直した動きは コミット 381eaec に残る）
    // 顔を隠す（kakusu）は 実験 46 で 外した（作者: 不要。作りは タグ exp45-face）
    // しーっ（shh）は 実験 46 で 外した（作者: 作り直した動きも「変なので不要」。作りは タグ exp46-fix）
  };
  // わんこの手（実験 46 で 直した。作者: もう少し 自然な動きに）: 「わ、わんっ…わん」と、左右の手が ずれて はねる（だんだん 小さく）。
  // はねるたびに 手首を 少し 折る（縦に 少し 縮める）。止まっている間も、左右 別々に ゆっくり 漂う。k = 0（画面の左の手）・1（右の手）
  function mkWan(k) {
    const beats = k ? [[0.74, 0.8], [1.13, 1.0], [1.58, 0.5]] : [[0.58, 1.0], [1.15, 0.95], [1.78, 0.4]];   // [はじまりの秒, 大きさ]
    return { dur: 2.6, shape: 'paw', f: (u) => {
      const up = outBack((u - 0.05 * k) / 0.38, 1.2), down = inCubic((u - 2.05 - 0.04 * k) / 0.5), on = up * (1 - down);
      let b = 0; for (const [t0, A] of beats) b += A * jab((u - t0) / 0.3);
      const drift = Math.sin(TAU * (0.5 + 0.13 * k) * u + 1.7 * k);
      return { y: WN.y - 0.035 * b + (1 - WN.y) * ((1 - up) + down), dx: WN.dx, a1: (10 * (1 - up) + 6 * down + (WN.a1 + 1.2 * drift) * on) * DEG,
        a2: ((WN.a2 + 1.5 * drift) * on + 9 * b) * DEG, sy: 1 - 0.07 * b, hs: WN.k };
    } };
  }
  // もじもじ（実験 46 で 直した）: 手の甲を こちらへ、胸の前で 指先を 重ねて、左右が ばらばらの 時刻に 指を すり合わせる（ためらって 止まる 間も 入れる）。
  // k = 0（画面の左の手）・1（右の手）
  function mkMoji(k) {
    const beats = k ? [[0.98, 0.8, 0.46], [1.58, 0.95, 0.52], [2.26, 0.5, 0.44]] : [[0.72, 1.0, 0.5], [1.34, 0.6, 0.38], [1.92, 0.85, 0.56], [2.52, 0.4, 0.4]];
    const dx = k ? MJ.dxR : MJ.dxL, A1 = k ? MJ.a1R : MJ.a1L, A2 = k ? MJ.a2R : MJ.a2L;
    return { dur: 3.3, shape: 'back', f: (u) => {
      const up = outBack((u - 0.07 * k) / 0.5, 0.9), down = inCubic((u - 2.75) / 0.55), on = up * (1 - down);
      let r = 0; for (const [t0, A, L] of beats) { const x = (u - t0) / L; if (x > 0 && x < 1) r += A * sstep(0, 0.42, x) * (1 - sstep(0.42, 1, x)); }   // すり合わせ 1 回: なだらかに 出て、ゆっくり 戻る（実験 46。見直し = 両端の 速さを 0 に。前は 動きだしと 止まりに 角が あった）
      const drift = Math.sin(TAU * (0.42 + 0.11 * k) * u + 2.1 * k);
      return { y: MJ.y - 0.011 * r + (1 - MJ.y) * ((1 - up) + down), dx: (dx + 8 * r) * on,
        a1: (10 * (1 - up) + 4 * down + (A1 + 1.2 * r + 0.9 * drift) * on) * DEG, a2: ((A2 + 4 * r + 1.4 * drift) * on) * DEG };
    } };
  }
  // 出し方: 名前 → [側, 動き, 遅れ（秒）]。両手は、片方を少し遅らせる（鏡写しに そろえない）。[] = 手を出さない身振り（秒は NOARM）
  const GIMMICKS = { wave: [['R', 'wave', 0]], bye: [['L', 'bye', 0]], both: [['R', 'wave', 0], ['L', 'wave', 0.13]], peace: [['R', 'peace', 0]],
    hai: [['R', 'hai', 0]], peace2: [['R', 'peaceB', 0], ['L', 'peaceB', 0.12]], pata: [['R', 'pata', 0], ['L', 'pata', 0.07]],
    moji: [['L', 'moji', 0], ['R', 'moji2', 0.06]], choi: [['R', 'choi', 0]], yare: [],
    thumb: [['R', 'thumb', 0]],
    wan: [['L', 'wan', 0], ['R', 'wan2', 0.03]], fheart: [['R', 'fheart', 0]],
    mic: [['L', 'mic', 0]] };   // マイク（保つ物。ボタンは 歌うの 切り替え = js/avatar.js）
  const has = (name) => Object.prototype.hasOwnProperty.call(GIMMICKS, name);   // 実験 47b: GIMMICKS に 有る名前か（constructor・toString などを 弾く）
  const HOLDS = new Set(Object.keys(GIMMICKS).filter((n) => GIMMICKS[n].length && GIMMICKS[n].every(([, mv]) => MOVES[mv].hold)));   // 実験 47: 手を使わない 身振り（[]）を 保つ物に 数えない（前は やれやれが 入って、パネルに ボタンが 出ていなかった）
  const NOARM = { yare: 2.3 };   // やれやれ（肩をすくめる。動きは js/avatar.js の SHRUG）
  // パネルのボタンに出す名前（並ぶ順は GIMMICKS の 順を、使う手の 見出しごとに。実験 47）
  const LABELS = { wave: '手をふる', bye: 'バイバイ', both: '両手でふる', peace: 'ピース', hai: 'はーい', peace2: '両手ピース', pata: 'わーい',
    moji: 'もじもじ', choi: 'ちょいちょい', yare: 'やれやれ', thumb: 'いいね', wan: 'わんこの手', fheart: '指ハート' };
  // 実験 47b: 手の形の 絵は、MOVES で 使う形だけを 読む（前は 外した ジェスチャーの 形も 全部 読んでいた = 左右で 40 枚。今は 16 枚）。
  // 1 枚 読めなくても 止めない（その形を 使う ボタンが usable で 出なくなるだけ。前は 1 枚 欠けると 画面ごと 起動しなかった）
  {
    const USED = new Set(Object.values(MOVES).flatMap((m) => [m.shape || 'open', ...(m.need || [])]));
    for (const side of Object.keys(arms)) {
      const arm = arms[side];
      for (const k of Object.keys(arm.shapes)) {
        if (!USED.has(k)) continue;
        shapeJobs.push(load(arm.shapes[k]).then((im) => { arm.tex.hands[k] = makeTexture(im); }, (e) => { console.warn(e.message); }));
      }
    }
  }
  // その形の絵が 無いモデルでは、出さない（ボタンも 作らない）
  // 絵が全部そろったら true（腕・そでの絵が読めなければ false = 手は使えない。前は、ここで setupHands が失敗して、手なしで続けていた）
  const loaded = Promise.all(texJobs).then(() => Promise.all(shapeJobs)).then(() => { texOk = true; return true; }, (e) => { console.warn(e.message); return false; });
  // declared: hands.json に、その動きの絵が書いてある（パネルのボタンを作るかどうか）。usable: その絵が読めていて、今使える
  const declared = (name) => has(name) && GIMMICKS[name].every(([side, mv]) => !!arms[side] && [MOVES[mv].shape || 'open', ...(MOVES[mv].need || [])].every((k) => !!arms[side].shapes[k]) && (MOVES[mv].sleeve !== 'long' || !!arms[side].long));
  const usable = (name) => texOk && has(name) && GIMMICKS[name].every(([side, mv]) => !!arms[side] && [MOVES[mv].shape || 'open', ...(MOVES[mv].need || [])].every((k) => arms[side].tex.hands[k]) && (MOVES[mv].sleeve !== 'long' || !!arms[side].long));   // 実験 47b: 腕が 無い側を 使う物は 出せない（前は「腕が無ければ 飛ばす」= 空いた手だけで 出す 作りの 名残）   // 長いそでの動きは、長いそでの絵が 要る
  const run = [];   // いま動いている物 { arm, move, t0 }
  let now = 0, last = null, busyUntil = -1;
  // ---- 実験 47: 手の重なりの 決まり（作者「連続で押すと 手が被って 発火する → 両手・左手・右手 に分けて、今 動いている方を 優先」）----
  // 手の分け方は GIMMICKS の 腕から 決まる（左右は キャラから見た向き。腕 'L' = 画面の左 = キャラの右手）: 'both' 両手・'left' 左手・'right' 右手・'none' 手を使わない（やれやれ）。
  // 決まり: ① 手の動きは 1 つずつ（動いている間は、ほかの 手の動きも、同じ動きも 出さない = 今 動いている方を 優先。前は 新しい方で 上書きして ふり直していた）。
  // ② 左右 同時は マイクの ときだけ: マイク（右手で 保つ）の 間は、空いている 左手の 動きだけ 出せる（右手・両手の 動きは 出さない）。
  // ③ マイクを 入れるのは、右手が 空いているとき（左手の 動きの 途中なら 入れられる）。下ろす途中も 右手は ふさがっている。
  // ④ 手を使わない 身振り（やれやれ）は いつでも 出せる（同じ物が 動いている間だけ 出さない）。
  const sideOf = (name) => { const g = has(name) ? GIMMICKS[name] : null; if (!g || !g.length) return 'none'; const L = g.some(([s]) => s === 'L'), R = g.some(([s]) => s === 'R'); return L && R ? 'both' : L ? 'right' : 'left'; };
  const armBusy = (arm) => run.some((r) => r.arm === arm);   // その腕で 何かが 動いている（保つ物・下ろす途中も）
  // 実験 49（作者: 演技で 顔が 大きくなるので、手が 残っていると 変）: 演技の 最中は、手の動き（やれやれ も）も マイクを 入れるのも 出さない（env.blocked() が true の間。
  // ひょこっ の 最中も 出さない = 動いている方を 優先）。マイクを 切るのは いつでも。逆の向き（手の途中に 出せる 演技は ひょこっ だけ）は js/avatar.js の actCan
  const blocked = () => !!(env.blocked && env.blocked());
  function canPlay(name) {
    if (!usable(name) || HOLDS.has(name) || frozen || blocked()) return false;   // 止めた絵（handPose）の 間は 出さない（run が 減らないので、出すと 以後 ずっと ふさがる。実験 47b）
    const g = GIMMICKS[name];
    if (!g.length) return !(now < busyUntil);   // ④
    if (run.some((r) => !r.hold)) return false;   // ①
    return g.every(([side]) => arms[side] && !armBusy(arms[side]));   // ②
  }
  function canHold(name) {   // ③（入れるとき。切るのは いつでも）
    if (!usable(name) || !HOLDS.has(name) || frozen || blocked()) return false;
    return GIMMICKS[name].every(([side]) => !armBusy(arms[side]));
  }
  function play(spec) {
    const [name] = String(spec).split(':'), g = GIMMICKS[name];
    if (!canPlay(name)) return false;
    if (name === 'choi') CHOI.cur = CHOI.n++ % CHOI.pat.length;   // 実験 46: ちょいちょいの 並びを 押すたびに 替える（出たときだけ 数える）
    if (name === 'fheart') FH.n++;
    if (!g.length) { busyUntil = now + NOARM[name]; last = { name, t0: now, dur: NOARM[name], sides: [] }; return true; }   // 手を出さない身振り
    for (const [side, mv, lag] of g) run.push({ arm: arms[side], move: mv, t0: now + lag });
    last = { name, t0: now, dur: Math.max(...g.map(([, mv, lag]) => MOVES[mv].dur + lag)), sides: g.map(([s]) => s) };
    return true;
  }
  // 保つ物（実験 43。マイク）: on = 上げる・off = 下ろす。今 保っているかを返す（実験 47: 右手が ふさがっていれば 入れない）
  function hold(name, on) {
    const g = has(name) ? GIMMICKS[name] : null;
    if (!g || !HOLDS.has(name) || !usable(name)) return false;
    if (on && !holding(name)) {
      if (!canHold(name)) return false;
      for (const [side, mv] of g) if (arms[side]) run.push({ arm: arms[side], move: mv, t0: now, hold: true, rel: null });
    } else if (!on) for (const r of run) if (r.hold && r.rel == null && g.some(([side]) => r.arm === arms[side])) r.rel = now;
    return holding(name);
  }
  const holding = (name) => has(name) && GIMMICKS[name].some(([side]) => run.some((r) => r.arm === arms[side] && r.hold && r.rel == null));
  // 確認用: 決めた瞬間で止める（'wave:1.2' = 手をふる の 1.2 秒め）
  let frozen = null;
  function freeze(spec) { const [name, u] = String(spec).split(':'); if (texOk && has(name)) frozen = { name, u: +u || 0 }; }   // 手を出さない身振り（やれやれ）は、frozenAt() を js/avatar.js が読む

  const P = [[0, 0], [1, 0], [0, 1], [1, 1]];
  function setQuad(m, arm, ox, oy, px, py, ang, sc, sy = 1, sx = 1) {   // (px, py) を中心に ang 回して、(ox, oy) に置く。sy: 絵の縦だけの倍率（ちょいちょい）・sx: 横だけの倍率（実験 46。手首を ひねって見せる）
    const c = Math.cos(ang), s = Math.sin(ang), d = m.pos;
    for (let j = 0; j < 4; j++) {
      const lx = (P[j][0] * arm.w - px) * sc * sx, ly = (P[j][1] * arm.h - py) * sc * sy;
      d[j * 2] = ox + lx * c - ly * s; d[j * 2 + 1] = oy + lx * s + ly * c;
    }
    uploadPos(m);
  }
  // 実験 39: 手が 体と顔に ついていく（env.follow が あって、つまみ env.followK() が 0 より大きいとき。0 で 前と同じ = 画面に 貼りついたまま）。
  // 手首の所の点を、体の動き（ひねり・はずみ・かしげ・呼吸・肩の受け）で 動かした ずれと 向きの変わりを、腕の全部に 足す（手首を 中心に 回す）。
  // 動きの戻り値の fa（0〜1）は、顔に ついていく 割合（マイク・頬の手 など。顔には、ばねで 少し遅れて ついていく）。fp は 顔の基準点 [x, y, 奥行き]（書かなければ あごの前）。
  // ひじは 画面の下に 隠れているので、腕ごと ずらしても、そで の下の端は 見えない（ずれは 数十画素。「手をふる」の高さでも、そで の下の端は 画面の下の端より 360 画素ほど下）
  const FOL = { f: +(q.get('hf_f') || 2.6), d: +(q.get('hf_d') || 0.75) };   // 顔に ついていく ばね（Hz・減衰）
  const fo = { bx: 0, by: 0, ba: 0, fx: 0, fy: 0, fa: 0 };
  let fdt = 0, lastT = null;
  function follow(arm, wx, wy, v) {
    const K = env.followK ? env.followK() : 0;
    if (!env.follow || !(K > 0)) return null;
    env.follow(wx, wy, v.fp || null, fo);
    let st = arm.fs;
    if (!st || !arm.prevOn) st = arm.fs = { x: fo.fx, y: fo.fy, a: fo.fa, vx: 0, vy: 0, va: 0 };   // 出はじめは、顔の今の所から
    if (fdt > 0) {
      const om = TAU * FOL.f * (v.fk || 1), n = Math.max(1, Math.ceil(fdt / 0.008)), h = fdt / n;   // fk（実験 45）: 顔に 触れている手は、ばねを 固く（遅れて すべらない）
      for (let i = 0; i < n; i++) {
        st.vx += (om * om * (fo.fx - st.x) - 2 * FOL.d * om * st.vx) * h; st.x += st.vx * h;
        st.vy += (om * om * (fo.fy - st.y) - 2 * FOL.d * om * st.vy) * h; st.y += st.vy * h;
        st.va += (om * om * (fo.fa - st.a) - 2 * FOL.d * om * st.va) * h; st.a += st.va * h;
      }
    } else { st.x = fo.fx; st.y = fo.fy; st.a = fo.fa; st.vx = st.vy = st.va = 0; }   // 止めた絵・録画の 1 コマめは、遅れなし
    const fa = clamp(v.fa || 0, 0, 1);
    return { dx: K * (fo.bx + (st.x - fo.bx) * fa), dy: K * (fo.by + (st.y - fo.by) * fa), da: K * (fo.ba + (st.a - fo.ba) * fa) };
  }
  function pose(arm, v) {
    const k = v.s || 1, sc = PLACE.scale * k, pl = PLACE[arm.side], a2 = arm.sg * v.a2;
    const LS = arm.sleeve === 'long' && arm.long ? arm.long : null, EL = LS ? LS.elbow : arm.elbow, SQ = LS || arm;   // 実験 45: 長いそで（ひじの所と 絵の大きさが 違う）
    if (v.shape && arm.tex.hands[v.shape]) arm.shape = v.shape;   // 実験 41: 動きの途中で 形を替える（じゃんけんで使った。今は使っている動きが無い）
    let a1 = arm.sg * v.a1;
    // 大きくする（近づく）ときは、手首のあたりが 動かないように、ひじを 下へ ずらす（ひじを中心に大きくすると、手が 上へ逃げる）
    const ex0 = (arm.wrist[0] - EL[0]) * PLACE.scale, ey0 = (arm.wrist[1] - EL[1]) * PLACE.scale;
    // 動きの戻り値の dx・dy（実験 39。書かなければ 0）: ひじを置く所を ずらす（dx は 内側 = 顔の側が ＋。両手を まん中で合わせる ギミック用）
    let bx = pl.x - ex0 * (k - 1) * 0.85 + arm.sg * (v.dx || 0), by = pl.y + PLACE.drop * v.y - ey0 * (k - 1) * 0.85 + (v.dy || 0);
    const wx = (arm.wrist[0] - EL[0]) * sc, wy = (arm.wrist[1] - EL[1]) * sc;
    let c = Math.cos(a1), s = Math.sin(a1);
    const f = follow(arm, bx + wx * c - wy * s, by + wx * s + wy * c, v);
    if (f) {   // 手首を、体（と顔）の動きの分 ずらして、手首を 中心に 回す
      const Wx = bx + wx * c - wy * s + f.dx, Wy = by + wx * s + wy * c + f.dy;
      a1 += f.da; c = Math.cos(a1); s = Math.sin(a1);
      bx = Wx - (wx * c - wy * s); by = Wy - (wx * s + wy * c);
    }
    setQuad(arm.q.back, SQ, bx, by, EL[0], EL[1], a1, sc);
    setQuad(arm.q.front, SQ, bx, by, EL[0], EL[1], a1, sc);
    const dm = arm.dims[arm.shape] || arm;   // 形ごとの枠（無ければ 腕の枠）
    setQuad(arm.q.hand, dm, bx + wx * c - wy * s, by + wx * s + wy * c, dm.wrist[0], dm.wrist[1], a1 + a2, sc * HK * (v.hs || 1), v.sy || 1, v.sx || 1);   // sy（実験 40）: 手を 手首から 縦に縮める（指を こちらへ 折る）・sx（実験 46）: 横に縮める（手首を ひねる）・hs（実験 46）: 手の絵だけの 大きさ（手首を 中心に。わんこの手）
    arm.y = v.y; arm.on = true;
  }
  const shapeOf = (arm, mv) => (arm.tex.hands[MOVES[mv].shape || 'open'] ? MOVES[mv].shape || 'open' : Object.keys(arm.tex.hands)[0]);
  function draw(t, show = true) {   // show（実験 49）: false = 動きは 進めるが 描かない（ひょこっ で キャラが 画面の下に 隠れている間）
    if (lastT === null && t > 0) { for (const r of run) { r.t0 += t; if (r.rel != null) r.rel += t; } if (busyUntil > 0) busyUntil += t; if (last) last.t0 += t; }   // 実験 47b: 最初の コマの 前に 出した物の 時刻を そろえる（そのままだと 一気に 進んで 消える）
    now = t;
    fdt = lastT === null ? 0 : clamp(t - lastT, 0, 0.1); lastT = t;   // 顔に ついていく ばねの 1 コマの秒（止めた絵では 0）
    for (const k in arms) { arms[k].prevOn = arms[k].on; arms[k].on = false; arms[k].y = 1; }
    if (frozen) for (const [side, mv, lag] of GIMMICKS[frozen.name]) { if (arms[side]) { arms[side].shape = shapeOf(arms[side], mv); arms[side].sleeve = MOVES[mv].sleeve || ''; pose(arms[side], MOVES[mv].f(Math.max(frozen.u - lag, 0))); } }
    else for (let i = run.length - 1; i >= 0; i--) {
      const r = run[i], u = t - r.t0;
      if (r.hold) {   // 保つ物: 下ろしはじめてから 0.6 秒で 終わり
        const d = r.rel == null ? -1 : t - r.rel;
        if (d > 0.6) { run.splice(i, 1); continue; }
        if (u >= 0) { r.arm.shape = shapeOf(r.arm, r.move); r.arm.sleeve = MOVES[r.move].sleeve || ''; pose(r.arm, MOVES[r.move].f(u, d)); }
        continue;
      }
      if (u >= MOVES[r.move].dur) { run.splice(i, 1); continue; }
      if (u >= 0) { r.arm.shape = shapeOf(r.arm, r.move); r.arm.sleeve = MOVES[r.move].sleeve || ''; pose(r.arm, MOVES[r.move].f(u)); }
    }
    if (!show) return;
    // 手の影（URL の hand_sh=<ずらす量>。0 で、なし）: 手と そで の形を、下へずらして、キャラの上にだけ 掛ける（乗算。背景には 掛からない）
    if (SH > 0 && env.shadow) {
      env.shadow(true, SH_COLOR);
      for (const k of ['L', 'R']) {
        const arm = arms[k];
        if (!arm || !arm.on) continue;
        for (const m of [arm.q.back, arm.q.hand]) { for (let j = 0; j < 4; j++) { m.pos[j * 2] += SH * 0.35 * arm.sg; m.pos[j * 2 + 1] += SH; } uploadPos(m); }
        drawRaw(arm.q.back, arm.sleeve === 'long' && arm.long ? arm.tex.backLong : arm.tex.back, 1); drawRaw(arm.q.hand, arm.tex.hands[arm.shape], 1);
        for (const m of [arm.q.back, arm.q.hand]) { for (let j = 0; j < 4; j++) { m.pos[j * 2] -= SH * 0.35 * arm.sg; m.pos[j * 2 + 1] -= SH; } uploadPos(m); }
      }
      env.shadow(false);
    }
    for (const k of ['L', 'R']) {
      const arm = arms[k];
      if (!arm || !arm.on) continue;
      const lg = arm.sleeve === 'long' && arm.long;   // 実験 45: 長いそで
      drawRaw(arm.q.back, lg ? arm.tex.backLong : arm.tex.back, 1); drawRaw(arm.q.hand, arm.tex.hands[arm.shape], 1); drawRaw(arm.q.front, lg ? arm.tex.frontLong : arm.tex.front, 1);
    }
  }
  const inUse = () => run.length > 0 || now < busyUntil || !!frozen;   // 実験 49: 手を 何かに 使っている（手の動き・遅れて 始まる 手・マイクを 持つ・下ろす途中・やれやれ・止めた絵）。この間に 出せる 演技は ひょこっ だけ
  return { play, hold, holding, canPlay, canHold, sideOf, freeze, draw, inUse, list: Object.keys(GIMMICKS).filter((n) => declared(n) && !HOLDS.has(n)), holds: [...HOLDS].filter(declared), loaded, ready: () => texOk, labels: LABELS, frozenAt: () => frozen,
    active: () => (!!frozen && !HOLDS.has(frozen.name)) || run.some((r) => !r.hold) || now < busyUntil,   // 保つ物（マイク）の間は 含めない（歌っている間は ふだんの顔の動きのまま）
    lift: (side) => (arms[side] && arms[side].on ? 1 - clamp(arms[side].y, 0, 1) : 0),
    last: () => last,
    state: () => ({ mic: holding('mic'), on: inUse(), name: last ? last.name : '', u: last ? now - last.t0 : 0, liftL: arms.L && arms.L.on ? 1 - arms.L.y : 0, liftR: arms.R && arms.R.on ? 1 - arms.R.y : 0 }) };
}
