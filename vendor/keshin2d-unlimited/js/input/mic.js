// 入力のうち、口パク（マイクの音・口パクデモ・あいうえお）。js/input/index.js が呼ぶ（リファクタリング B4。js/input.js から分けた。式は前と同じ）。
// 返す物: LS・lipSet・KM_SHAPE・KM_SHAPE_INIT・KM_SHAPE_KEY・KM_SHAPE_KEYS・P_OF・lipNow・oneHot・applyVowels・restMouth・buildLine・startMic・stopMic・trackMic・trackTalkDemo・trackLipDemo
export async function setupMic(env) {
  const { $, JS_V, MODEL_NAME, PARAMS, ST, URLSET, clamp, keyMouth, kmVow, lerp, model, q, sstep, status, target } = env;
  // マイクの音量で口を開ける
  ST.micOn = false;
  // ---- 口パク（マイクの音 → 母音 → 口の形）------------------------------------
  // js/lipsync.js が、マイクの音から「あ・い・う・え・お」の重みと声の大きさを出す。
  // ここでは、それを口の形（開き・幅・すぼめ・歯）に直す。口角の上がり下がり（mouthForm）は表情の側が持つので、
  // 同じ「あ」でも、笑顔なら弓なりに、怒りなら山形になる
  const LS = await import('../lipsync.js?v=' + JS_V);
  const lipSet = LS.loadSettings();
  ST.lip = null;
  // 母音ごとの、口の開き（mouthOpen）と幅（mouthWidth）。初期値は model.json の mouthShapes（キャラの設定。開き・幅のほかの項目は、
  // 式で描く口（前の作り方。外した）の値で、使わない）。口パクで、どのキーをどれだけ開くかに使う
  const SHAPE_KEYS = [
    { key: 'open', min: 0, max: 1, to: 'mouthOpen' },
    { key: 'width', min: 0.4, max: 1.3, to: 'mouthWidth' },
  ];
  const SHAPE_DEF = {
    a: { open: 0.85, width: 1.05 }, i: { open: 0.3, width: 1.2 }, u: { open: 0.32, width: 0.5 }, e: { open: 0.4, width: 1.2 }, o: { open: 0.75, width: 0.62 },
  };
  const VOWEL_SHAPE = {};
  for (const v of LS.VOWELS) VOWEL_SHAPE[v] = Object.assign({}, SHAPE_DEF[v], (model.mouthShapes || {})[v] || {});
  // キーの形の口の、母音ごとの形の足し（操作パネルの「母音の口の大きさ」。ブラウザに保存する）。
  // 絵の線を、閉じた口のまん中の線から縦に伸び縮み・横に伸び縮み・上下にずらす。
  // 初期値は model.json の keyMouthShapes（char.json の同じ名前）。書かなければ、倍率 1・ずれ 0 = 前と同じ形
  const KM_SHAPE_KEYS = [
    { key: 'open', label: '開き（倍率）', min: 0.4, max: 1.6 },
    { key: 'width', label: '幅（倍率）', min: 0.6, max: 1.4 },
    { key: 'y', label: '上下の位置', min: -1, max: 1 },
  ];
  const KM_SHAPE = {}, KM_SHAPE_KEY = MODEL_NAME + '.keyMouthShapes.v1';
  for (const v of LS.VOWELS) KM_SHAPE[v] = Object.assign({ open: 1, width: 1, y: 0 }, (model.keyMouthShapes || {})[v] || {});
  const KM_SHAPE_INIT = JSON.parse(JSON.stringify(KM_SHAPE));
  try { const sv = JSON.parse(localStorage.getItem(KM_SHAPE_KEY) || '{}'); for (const v of LS.VOWELS) for (const k of KM_SHAPE_KEYS) if (typeof (sv[v] || {})[k.key] === 'number') KM_SHAPE[v][k.key] = clamp(sv[v][k.key], k.min, k.max); } catch (e) { /* 保存が使えない環境では初期値 */ }
  for (const v of LS.VOWELS) {   // URL の set=（OBS 用の URL）
    const sv = (URLSET.vowels || {})[v] || {};
    for (const k of KM_SHAPE_KEYS) if (typeof sv[k.key] === 'number' && isFinite(sv[k.key])) KM_SHAPE[v][k.key] = clamp(sv[k.key], k.min, k.max);
  }
  keyMouth.shapeMod = KM_SHAPE;
  const P_OF = {}; for (const pr of PARAMS) P_OF[pr.key] = pr;
  const P_WIDTH = P_OF.mouthWidth;
  const lipNow = { vol: 0, top: '' };       // 画面の表示用
  // w: 母音の重み、vol: 声の大きさ 0〜1、voiced: 声（母音）らしさ 0〜1。loud を渡すと、声の大きさによらずその開きにする（形の確認用）
  function applyVowels(w, vol, voiced, loud) {
    kmVow.a = w.a || 0; kmVow.i = w.i || 0; kmVow.u = w.u || 0; kmVow.e = w.e || 0; kmVow.o = w.o || 0;   // キーの形の口（keyMouth）用
    kmVow.vol = loud !== undefined ? loud : Math.pow(Math.max(vol, 0), 0.55) * lerp(0.55, 1, voiced);
    let sum = 0, top = '', tv = 0;
    const acc = {}; for (const k of SHAPE_KEYS) acc[k.key] = 0;
    for (const v of LS.VOWELS) { const kw = w[v]; sum += kw; for (const k of SHAPE_KEYS) acc[k.key] += kw * VOWEL_SHAPE[v][k.key]; if (kw > tv) { tv = kw; top = v; } }
    const talk = loud !== undefined ? 1 : sstep(0.02, 0.22, vol);
    if (sum < 1e-3) { sum = 1; for (const k of SHAPE_KEYS) acc[k.key] = k.key === 'open' ? 0.6 : P_OF[k.to].def; }
    for (const k of SHAPE_KEYS) {
      const val = acc[k.key] / sum;
      if (k.key === 'open') target.mouthOpen = clamp(val * (loud !== undefined ? loud : Math.pow(vol, 0.55) * 1.15 * lerp(0.55, 1, voiced)), 0, 1);   // 息だけの音（さ行など）は小さく開く
      else target[k.to] = lerp(P_OF[k.to].def, val, talk);
    }
    lipNow.vol = vol; lipNow.top = talk > 0.3 ? top : '';
  }
  function restMouth() { kmVow.vol = 0; target.mouthOpen = 0; for (const k of SHAPE_KEYS) if (k.key !== 'open') target[k.to] = P_OF[k.to].def; }
  ST.shapeEdit = q.get('vowel') || '';      // 形を調整中の母音（その形のまま止める）。URL の vowel=a などでも指定できる
  async function startMic() {
    try {
      ST.lip = await LS.startLipSync(lipSet);
      ST.micOn = true;
    } catch (err) {
      status('マイクを開始できませんでした: ' + err.message);
      $('#mic').checked = false;
    }
  }
  function stopMic() {
    ST.micOn = false;
    if (ST.lip) { ST.lip.stop(); ST.lip = null; }
    restMouth();
    lipNow.vol = 0; lipNow.top = '';
  }
  function trackMic() {
    const r = ST.lip.read();
    applyVowels(r.w, r.vol, r.voiced);
  }
  // 口パクデモ: 音は出さず、せりふ（ひらがな）の母音どおりに口を動かす。操作パネルのボタン、または ?talkdemo=1
  //   1 文字（1 拍）ごとに母音の形にし、拍の間は少しだけ閉じる。ま行・ば行・ぱ行は、いったん唇を閉じる。
  //   「ん」は小さく開いたまま、「っ」と「、」「。」は閉じて間を取る。「ー」は前の母音をのばす
  const TALK_TEXT = model.talkDemo || 'こんにちは、くらげちゃんです。きょうも いちにち、よろしくおねがいします。えへへ、うまく しゃべれてるかな。みてくれて、ありがとー。';
  const KANA_V = { a: 'あかさたなはまやらわがざだばぱゃぁ', i: 'いきしちにひみりぎじぢびぴぃ', u: 'うくすつぬふむゆるぐずづぶぷゅぅ', e: 'えけせてねへめれげぜでべぺぇ', o: 'おこそとのほもよろをごぞどぼぽょぉ' };
  const KANA_CLOSE = 'まみむめもばびぶべぼぱぴぷぺぽ';
  function buildLine(TEXT) {
    const T = [], acc = [0]; let t = 0, prev = 'a', n = 0;   // acc: 句の頭の時刻（頭の小さなうなずきに使う）
    for (const ch of TEXT) {
      n++;
      const rnd = (k) => { const x = Math.sin(n * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };   // 決まった乱れ（毎回同じ動き）
      let v = null;
      for (const k in KANA_V) if (KANA_V[k].includes(ch)) v = k;
      if (v) { const d = 0.125 + 0.035 * rnd(1); T.push({ t0: t, t1: t + d, v, vol: 0.62 + 0.38 * rnd(2), close: KANA_CLOSE.includes(ch) }); t += d; prev = v; }
      else if (ch === 'ー' || ch === '〜') { T.push({ t0: t, t1: t + 0.2, v: prev, vol: 0.7, long: true }); t += 0.2; }
      else if (ch === 'ん') { T.push({ t0: t, t1: t + 0.12, v: 'u', vol: 0.12, long: true }); t += 0.12; }
      else if (ch === 'っ') t += 0.09;
      else if (ch === '、' || ch === ' ' || ch === '　') { t += ch === '、' ? 0.28 : 0.1; acc.push(t); }
      else if (ch === '…') t += 0.3;
      else if (ch === '！' || ch === '？') t += 0.2;
      else if (ch === '。') t += 0.75;
    }
    return { T, len: t + 0.4, end: T.length ? T[T.length - 1].t1 : t, acc };
  }
  const talkLine = buildLine(TALK_TEXT);
  ST.talkDemo = q.has('talkdemo') ? 0 : -1;
  function trackTalkDemo(time) {
    const t = (time / 1000 - ST.talkDemo) % talkLine.len;
    const m = talkLine.T.find((x) => t >= x.t0 && t < x.t1);
    if (!m) { applyVowels(oneHot, 0, 1); return; }
    for (const v of LS.VOWELS) oneHot[v] = v === m.v ? 1 : 0;
    const x = (t - m.t0) / (m.t1 - m.t0);
    let e = m.long ? 1 : 0.55 + 0.45 * Math.sin(Math.PI * x);        // 拍の間は少しだけ閉じる
    if (m.close) e *= sstep(0.15, 0.5, x);                           // ま行・ば行・ぱ行は、いったん閉じてから開く
    applyVowels(oneHot, m.vol * e, 1);
  }
  // 確認用: マイクなしで「あ・い・う・え・お」を順に言わせる（?lipdemo=1、または操作パネルの「あいうえお と言わせる」）
  ST.lipDemo = q.has('lipdemo') ? 0 : -1;
  const oneHot = { a: 0, i: 0, u: 0, e: 0, o: 0 };
  function trackLipDemo(time) {
    const T = 0.5, t = (time / 1000 - ST.lipDemo) / T, k = Math.floor(t);
    if (k >= 10) { ST.lipDemo = q.has('lipdemo') ? time / 1000 : -1; applyVowels(oneHot, 0, 1); return; }
    for (const v of LS.VOWELS) oneHot[v] = 0;
    oneHot[LS.VOWELS[k % 5]] = 1;
    applyVowels(oneHot, Math.pow(Math.sin(Math.PI * clamp((t - k) / 0.85, 0, 1)), 0.6), 1);
  }
  return { LS, lipSet, KM_SHAPE, KM_SHAPE_INIT, KM_SHAPE_KEY, KM_SHAPE_KEYS, P_OF, lipNow, oneHot, applyVowels, restMouth, buildLine, startMic, stopMic, trackMic, trackTalkDemo, trackLipDemo };
}
