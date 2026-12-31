// URL の指定（?名前=値）を読む所と、指定の一覧（リファクタリング B1）。
// エンジンの各ファイルは、avatar.js から env の q として、ここで作った物を受け取る。q.has・q.get は URLSearchParams と同じ。
// q.num(名前) は、書いてあれば +値（数にならなければ NaN）、書いてなければ null（「q.num('x') ?? 初期値」と書く。前の
// 「q.has('x') ? +q.get('x') : 初期値」と同じ結果）。q.list(名前) は、書いてあれば , で分けた配列、書いてなければ null。
// 新しい指定を足したら、下の URL_OPTS にも足す（node partsgen/tools/urlopts_check.mjs が、エンジンの中の名前と、この表をつき合わせる）。
// 顔・体の値（yaw・pitch など）・調整のつまみ・目の調整の名前は、presets.js の PARAMS・TUNE・EYE_TUNE の key（この表には書かない）。

// [名前]: [型, 初期値（書かないとき）, 意味]。型: num（数）・str（文字）・flag（書けば効く。値は見ない）・list（, で分ける）・json
export const URL_OPTS = {
  // ふだん使う指定
  model: ['str', 'usagi', 'モデルの名前（models/<名前>/）'],
  mode: ['str', 'mouse', '動かし方（mouse・camera・demo・manual）'],
  exp: ['str', '通常', '表情の名前。書くと、向きと表情を止める（manual）'],
  bg: ['str', '', '背景（transparent・色の名前など）'],
  ui: ['str', '', '0 で操作パネルを出さない'],
  hair: ['str', '', '0 で髪を描かない（顔の確認用）'],
  set: ['json', '{}', '調整の値をまとめて渡す（「OBS 用の URL をコピー」が作る。ブラウザに保存した値より優先。ペアのときの身長・距離などは、中の pair）'],
  open: ['list', '', '開いておく、折りたたみの項目（prefs・export など）'],
  cx: ['num', 'model.view.cx か 1500', '画面のまん中の x（書くと、カメラの寄せを止める）'],
  cy: ['num', 'model.view.cy か 1010', '画面のまん中の y'],
  zoom: ['num', 'model.view.zoom か 1', '拡大の倍率'],
  pair: ['str', '', 'ペア配信のサブのモデル。書くと 2 体で始まる（cx・cy・zoom は、2 体に共通の枠の指定になる）'],
  role: ['str', '', 'sub で、ペア配信のサブの窓として動く（js/pair/host.js が付ける。人が書く物ではない）'],
  // 確かめ・撮影の道具が使う指定
  seed: ['num', '（毎回ちがう）', '乱数の種。書くと、決まった並びになる（js/rng.js）'],
  sim: ['num', '', 'その秒数ぶんを一気に進めた絵で止める（撮影用）'],
  mx: ['num', '', 'sim のときの、マウスの x'],
  my: ['num', '', 'sim のときの、マウスの y'],
  dir: ['num', '', '方向ボタン（0〜8）を押した状態から始める'],
  bt: ['str', '', '確認用のボディトラッキング（yaw:1,shL:1,roll:0.1 のように）'],
  probe: ['flag', '', '頭の輪郭・あご先・瞳の位置を、ページのタイトルに書き出す（probe.mjs）'],
  pgrid: ['flag', '', 'probe と一緒に、目と眉のまわりの格子の点も書き出す（eyeedge.py・verify_model.py）'],
  hideLayer: ['list', '', '描かないレイヤーの名前'],
  vowel: ['str', '', '形を調整中の母音（その形で止める。a・i・u・e・o）'],
  talkdemo: ['flag', '', '口パクの見本を流す'],
  lipdemo: ['flag', '', '母音の見本を流す'],
  yawTest: ['flag', '', '顔を左右に振り続ける（確認用）'],
  exprTest: ['str', '', '表情を順に切り替える（確認用）'],
  sway: ['num', '', '髪の揺れを、決まった量で止める（同じ値が、調整のつまみ「髪の揺れやすさ」TUNE.sway にも入る。前からの重なり）'],
  swayBy: ['num', '0', 'sway のときの、上下の揺れ'],
  swaySpread: ['num', '0', '髪の房ごとの揺れのずれ'],
  puruT: ['num', '', '瞳のぷるんを、合図から決まった秒数で止める'],
  physPhi: ['num', '', '揺れ物を、決まった量で止める'],
  physBy: ['num', '0', 'physPhi のときの、上下の揺れ'],
  pinLook: ['list', '', '板の瞳の向き（x,y）'],
  pinBlink: ['num', '', '板の目の閉じ（0〜1）'],
  // 試しの値（モデルの値・エンジンの値を、URL で上書きして試す）
  lashOver: ['num', 'model.lashOver', 'まつげの張り出し'],
  hairBend: ['num', '1', '髪の曲がりの強さ'],
  hairWrap: ['num', 'model.hairWrap か 0', '後ろの房の回り込み（0〜1）'],
  hatSway: ['num', 'model.hat.sway か 0.25', '帽子のふちの揺れ'],
  hatDome: ['num', 'model.hatDome', '0 以外で、帽子を頭の丸みに沿わせる'],
  hd_top: ['num', '0.12', '帽子の丸み: てっぺん'], hd_brim: ['num', '1.0', '帽子の丸み: ふち'],
  hd_upTop: ['num', '0.6', '帽子の丸み: 上を向いたときのてっぺん'], hd_upBrim: ['num', '0.95', '帽子の丸み: 上を向いたときのふち'],
  hd_yawTop: ['num', '0.3', '帽子の丸み: 横を向いたときのてっぺん'], hd_yawBrim: ['num', '0.78', '帽子の丸み: 横を向いたときのふち'],
  hd_p: ['num', '1.8', '帽子の丸み: 曲がり方'], hd_at: ['num', '0.75', '帽子の丸み: 効く高さ'],
  fdA: ['num', '0.5', '顔の奥行き a'], fdB: ['num', '0.72', '顔の奥行き b'], fdK: ['num', '0.8', '顔の奥行き k'],
  fdG: ['num', '0.14', '顔の奥行き g'], fdS: ['num', '0.25', '顔の奥行き s'],
  pTop: ['num', '0.0', '上下を向いたとき: てっぺん'], pUpK: ['num', '1.3', '上下を向いたとき: 上の強さ'],
  pDownK: ['num', '1.35', '上下を向いたとき: 下の強さ'], pChin: ['num', '0.42', '上下を向いたとき: あごの上がり'],
  headRound: ['num', 'model.headRound', '0 以外で、前の髪と頭のてっぺんを、球に近い面として動かす'],
  hr_front: ['num', '1.05', '頭の丸み: 前髪のまん中の奥行き'], hr_upTop: ['num', '0', '頭の丸み: 上を向いたときのてっぺん'], hr_downTop: ['num', '-0.8（後頭部の丸みがあれば -0.25）', '頭の丸み: 下を向いたときのてっぺん'],
  hr_chinUp: ['num', '0.71', '頭の丸み: 上を向いたときのあご先'], hr_jawUp: ['num', '0.46', '頭の丸み: 上を向いたときの口の高さの輪郭'], hr_chinDown: ['num', '0.55', '頭の丸み: 下を向いたときのあご'],
  hr_upK: ['num', '0.95', '頭の丸み: 上を向いたときの、目・眉のすべり'], hr_downK: ['num', '1.0', '頭の丸み: 下を向いたときの、目・眉のすべり'], hr_earDown: ['num', '0.3（後頭部の丸みがあれば 1）', '頭の丸み: 下を向いたとき、耳が一緒に上がる割合'],
  hr_mouthK: ['num', '1.2', '頭の丸み: 上下を向いたときの、鼻と口のすべり（目に対する倍率）'], hr_eyeIn: ['num', '0.45', '頭の丸み: 横を向いたときの、奥の目と眉の寄り'], hr_yawEdge: ['num', '0.5', '頭の丸み: 左右を向いたときの、てっぺんのふちの効き方'],
  hr_domeZ: ['num', '-0.6', '頭の丸み: 後頭部の丸みの奥行き'],
  hr_w: ['num', '1.22', '頭の丸み: 頭の半幅'], hr_top: ['num', '（前髪のレイヤーから）', '頭の丸み: てっぺんの高さ'], hr_cy: ['num', '（top と w から）', '頭の丸み: いちばん広い所の高さ'],
  tiltK: ['num', '0.6', '顔の傾きの強さ'],
  mRound: ['num', '0.75', '口の丸み'],
  eyeXz: ['num', '0.154', '目の奥行き'],
  mLead: ['num', '0.077', '口の先行き'],
};

export function makeUrlOpts(search) {
  const p = new URLSearchParams(search);
  return {
    has: (k) => p.has(k),
    get: (k) => p.get(k),
    num: (k) => (p.has(k) ? +p.get(k) : null),
    list: (k) => (p.has(k) ? p.get(k).split(',') : null),
  };
}
