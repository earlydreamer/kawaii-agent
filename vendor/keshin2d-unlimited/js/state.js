// ST: いくつものファイルが読み書きする、そのときの値（動かし方・表情・待機中か・描いているコマの時刻など）の表（リファクタリング B5）。
// 前は、ファイルのいちばん外の let だった（モジュールに分けると、別のファイルから書き換えられないので、1 つの入れ物 ST にまとめた）。
// 1 つのファイルの中だけで使う値は、ST に置かず、そのファイルの LOC に置く。
// 名前: [書く所, 読む所, 意味]。書く所 = ST.名前 に代入するファイル、読む所 = それ以外で使うファイル（js/ から見た名前）。
// この表と、エンジンの中身が合っているかは、node partsgen/tools/state_check.mjs が確かめる（ST の項目を足したら、ここにも足す。
// 書く所・読む所は、node partsgen/tools/state_check.mjs --print で出せる）。
export const ST_TABLE = {
  // ---- 動かし方・表情
  mode: [['avatar.js', 'ui.js'], ['avatar.js', 'input/camera.js', 'input/index.js', 'parts.js', 'render.js', 'sway.js', 'testhooks.js', 'ui.js'], '動かし方（mouse・camera・demo・manual。ペア配信のサブの窓は partner）。ui.js の setMode だけが切り替える（avatar.js は、URL の mode= で初めの値を入れる）'],
  lastLive: [['ui.js'], ['input/index.js', 'ui.js'], '手で止める前の動かし方（「止めるのをやめる」「ためしに動かす」で戻る先）'],
  idle: [['render.js', 'ui.js'], ['avatar.js', 'hair.js', 'render.js', 'sway.js'], '呼吸などの自動の動きを入れるか（手で止めて、URL で姿勢を決めたときだけ false）'],
  exprName: [['avatar.js', 'ui.js'], ['avatar.js', 'input/index.js', 'input/partner.js', 'parts.js', 'testhooks.js', 'ui.js'], '今の表情の名前'],
  exprPrev: [['avatar.js', 'ui.js'], ['avatar.js'], '1 つ前の表情の名前（切り替えの途中を、まぜて描く）'],
  exprT0: [['avatar.js', 'ui.js'], ['avatar.js'], '表情を切り替えた時刻（ミリ秒）'],
  nowT: [['avatar.js'], ['input/demo.js', 'ui.js'], '今のコマの時刻（ミリ秒。avatar.js のコマの始まりで入れる）'],
  mirror: [['avatar.js', 'ui.js'], ['input/camera.js'], 'カメラの映像を鏡写しとして読むか'],
  // ---- カメラ
  track: [['input/camera.js'], ['input/camera.js', 'input/index.js', 'render.js', 'ui.js'], 'カメラで読み取る物 { face, body, hand }'],
  setTrack: [['input/camera.js'], ['input/camera.js', 'ui.js'], '読み取る物を切り替える関数 (kind, on)'],
  resetTrack: [['input/camera.js'], ['ui.js'], '読み取る物を、顔だけに戻す関数（「カメラ」を押したとき）'],
  recalibBody: [['input/camera.js'], ['ui.js'], '「体の正面を合わせ直す」の関数'],
  bodyTrack: [['input/camera.js'], ['input/camera.js', 'render.js'], 'カメラの「体」から出した値 { w, yaw, shL, shR, roll, shiftX, shiftY, calibrating }（bodypose.js が中身を入れる）'],
  bodyTrackTest: [['testhooks.js'], ['render.js'], '確かめ用に、体の値を決まった値にする（?bt= と __setBodyTrack。null なら使わない）'],
  drift: [['avatar.js', 'pair/host.js'], ['input/auto.js', 'render.js'], 'ペア配信での、待機中の体のゆれ（呼吸・腰の左右）の強さ 0〜1（書かなければ 1 = そのまま）'],
  pair: [['pair/host.js'], ['input/camera.js'], 'ペア配信で、2 体を映しているか（カメラを読む回数を減らす。書かなければ、していない）'],
  // ---- 口パク
  micOn: [['input/mic.js'], ['input/camera.js', 'input/demo.js', 'input/index.js', 'pair/host.js', 'render.js', 'ui.js'], 'マイクの口パクが動いているか'],
  lip: [['input/mic.js'], ['input/index.js', 'input/mic.js', 'ui.js'], 'マイクの口パク（lipsync.js の startLipSync が返す物。止めているときは null）'],
  shapeEdit: [['input/mic.js', 'ui.js'], ['input/demo.js', 'input/index.js', 'ui.js'], '形を調整中の母音（その形のまま止める。空なら調整していない。URL の vowel= でも入る）'],
  talkDemo: [['input/mic.js', 'ui.js'], ['input/index.js', 'input/mic.js', 'ui.js'], '口パクデモを始めた時刻（秒。-1 = していない）'],
  lipDemo: [['input/mic.js', 'ui.js'], ['input/index.js', 'input/mic.js'], '「あいうえお と言わせる」を始めた時刻（秒。-1 = していない）'],
  // ---- 描く
  frameT: [['render.js'], ['hair.js', 'parts.js'], 'いま描いているコマの時刻（ミリ秒。毛束のそよぎに使う）'],
  skipDraw: [['avatar.js', 'render.js'], ['render.js'], '確かめ用の早送り（sim=秒）の途中は、計算だけして描かない'],
  showHair: [['render.js'], ['render.js', 'ui.js'], '髪を描くか（?hair=0 で描かない）'],
  tiltT: [['render.js', 'rig.js'], ['hair.js', 'parts.js', 'rig.js'], '斜めのときの、顔の中心線の傾き（高さ 1 あたりの横のずれ。毎コマ、姿勢と一緒に決める）'],
  eyeRest: [['render.js', 'sway.js'], ['sway.js'], '今の表情での「開いた目」の開き（細めた表情でも、開ききったことが分かるように）'],
  headVX: [['sway.js'], ['avatar.js', 'sway.js'], '頭の横の速さ（画素/秒。揺れ物の空気の流れに使う）'],
};

// ST の入れ物を作る（中身は、それぞれのファイルが、初めの値を入れる）
export function createState() { return {}; }
