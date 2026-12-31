// キャラに依らない、エンジンのパラメータの表（avatar.js から分けた。Unlimited のリファクタリングの段階 1。中身は変えていない）。
// avatar.js が読み込んで使う。表の中の物（PARAMS の input・show など）は、avatar.js があとから足す

export const PARAMS = [
  { key: 'yaw', label: '顔の左右', min: -30, max: 30, def: 0, k: 9 },
  { key: 'pitch', label: '顔の上下', min: -25, max: 25, def: 0, k: 9 },
  { key: 'roll', label: '顔のかしげ', min: -45, max: 45, def: 0, k: 9 },   // ±25 が「かしげの上限」（tune.rollMax）。手で動かすときは、それより外まで動かせる
  { key: 'bodyX', label: '体の左右', min: -1, max: 1, def: 0, k: 5 },
  { key: 'eyeR', label: '右目（画面左）', min: 0, max: 1.2, def: 1, k: 45 },
  { key: 'eyeL', label: '左目（画面右）', min: 0, max: 1.2, def: 1, k: 45 },
  { key: 'eyeSmile', label: '笑い目', min: 0, max: 1, def: 0, k: 18 },
  { key: 'gazeX', label: '視線 左右', min: -1, max: 1, def: 0, k: 24 },
  { key: 'gazeY', label: '視線 上下', min: -1, max: 1, def: 0, k: 24 },
  { key: 'browY', label: '眉の上下', min: -1, max: 1, def: 0, k: 16 },
  { key: 'browAngle', label: '眉の角度', min: -1, max: 1, def: 0, k: 16 },
  { key: 'browShow', label: '眉を髪の上に', min: 0, max: 1, def: 0, k: 12 },
  // キーの形で動く目（model.json の keyEye）・顔の全部を動かす表情で使う値（無いモデルでは、眉の形とほほの赤み・瞳の大きさだけ効く）
  { key: 'eyeTilt', label: '目の傾き（困り − / にらみ +）', min: -1, max: 1, def: 0, k: 18 },
  { key: 'eyeJito', label: 'ジト目', min: 0, max: 1, def: 0, k: 18 },
  { key: 'eyeShut', label: 'ぎゅっと閉じる', min: 0, max: 1, def: 0, k: 18 },
  { key: 'irisSize', label: '瞳の大きさ', min: -1, max: 1, def: 0, k: 18 },
  { key: 'cheek', label: 'ほほの赤み', min: 0, max: 1, def: 0, k: 10 },
  { key: 'browForm', label: '眉の形（山なり +）', min: -1, max: 1, def: 0, k: 16 },
  { key: 'mouthOpen', label: '口の開き', min: 0, max: 1, def: 0, k: 32 },
  { key: 'mouthForm', label: '口の形', min: -1, max: 1, def: 0, k: 16 },
  { key: 'mouthWidth', label: '口の幅', min: 0.4, max: 1.3, def: 1, k: 20 },
  { key: 'mouthWave', label: '口の線の波', min: 0, max: 1, def: 0, k: 14 },
  { key: 'mouthTongue', label: '舌を出す', min: 0, max: 1, def: 0, k: 14 },      // 閉じた口の線の下に、舌の先を出す（てへ）
  // 式で描く口（前の作り方）の値（すぼめ・歯・八重歯・上下の位置・上の線の反り・下のとがり・開く向き）は、外した。口の形は、キーの形の絵
];

export const TUNE = [
  // 可動域。スライダーやマウス・カメラをいっぱいに振ったとき、実際に何度まで回すか。
  // 左右 41°・上 13°・下 30°まで振ると崩れるので、9 方向のボタンで見ながら決めた値を既定にしている。
  // モデルごとの値は model.json の tune で置き換える
  { key: 'yawMax', label: '左右の上限(°)', min: 5, max: 33, def: 20, step: 0.5 },
  { key: 'upMax', label: '上向きの上限(°)', min: 0, max: 24, def: 5, step: 0.5 },
  { key: 'downMax', label: '下向きの上限(°)', min: 0, max: 31, def: 5, step: 0.5 },
  { key: 'rollMax', label: 'かしげの上限(°)', min: 0, max: 25, def: 18, step: 0.5 },
  { key: 'depth', label: '顔の奥行き', min: 0.5, max: 1.3, def: 1 },
  { key: 'sway', label: '髪の揺れやすさ', min: 0, max: 2.5, def: 1.5 },
  // 横を向いたとき、鼻と口を「立体の上にある物」らしく動かす強さ（0 で前と同じ。位置を余分にずらし、奥の側を詰めて手前の側を伸ばす）
  { key: 'solid', label: '鼻と口の立体感', min: 0, max: 2, def: 1 },
  // 上下を向いたとき、鼻と口を、目と同じ奥行きで動かす（0 で前と同じ = 鼻と口だけ、目より大きく上下に滑る）。
  // 上下の上限を大きくしたモデル（上 16°・下 28°など）で、斜めを向くと鼻が奥の目や口にぶつかるのを防ぐ。makeGroup の opt.fit
  { key: 'faceFit', label: '上下の向きで、鼻と口を目と一緒に動かす', min: 0, max: 1, def: 0 },
  // 横を向いたとき、口の左右の伸び縮みを、顔の丸みのぶんだけにする（0 で前と同じ = 手前の側を大きく伸ばし、奥の側を大きく詰める）。
  // 左右の上限を大きくしたモデル（30°など）で、口の底が向いた側へ突き出て、あごがしゃくれたように見えるのを防ぐ。makeGroup の opt.round
  { key: 'mouthFit', label: '横向きで、口の形を左右に崩さない', min: 0, max: 1, def: 0 },
  // 下を向いたとき、口を、標準（0.18）より、さらに小さくする（上から見下ろすぶん。0 で標準のまま）。大きさ = 1 −（0.18 + この値）× sin(下向きの角度)。makeGroup の opt.mouthPitch
  { key: 'mouthDownSize', label: '下向きで、口を小さくする', min: 0, max: 3, def: 0 },
  // 上下を向いたとき、口を、標準（0.45）より、さらに顔の丸みに沿って曲げる（0 で標準のまま）。下向きで口角が上がり（∪ が強まる）、上向きで口角が下がる
  { key: 'mouthPitchBend', label: '上下の向きで、口を顔の丸みに沿って曲げる', min: 0, max: 2, def: 0 },
  // 横を向いたとき、目と眉を、あご先と同じだけ動かす（0 で前と同じ = 目が、あご・口・鼻より遅れて、顔の下半分が前へ突き出て見える）。
  // ねらい: 左右いっぱいでも、あご先が、両目のまん中の真下にある。makeGroup の opt.xz
  { key: 'eyeFit', label: '横向きで、目と眉を、あご先に合わせて動かす', min: 0, max: 1.3, def: 0 },
  // 斜めを向いたとき、顔の中心線を傾ける（0 で前と同じ = 上下を向いても、左右の位置が変わらない）。
  // 下を向くと目が先へ、上を向くとあご先が先へ出る（頭を、立体として回したときの動き）。あご先の高さを支点に、頭の全体（髪・帽子も）を横へずらす。tiltT
  { key: 'headTilt', label: '斜めで、顔の中心線を傾ける', min: 0, max: 1.6, def: 0 },
  // 下を向いたとき、ほほの輪郭を、目と一緒に下げる（0 で前と同じ = 輪郭のいちばん広い所は動かず、目だけが、あごへ向かって細くなる所まで滑り下りる。
  // 目の大きいキャラでは、白目の外の端が、輪郭の外へ出る）。斜め下では、奥のほほの輪郭を、向きに応じて、さらに下げて、少しふくらませる
  // （奥の輪郭は、頭の横ではなく、ほほの前の面でできる）。あご先と、頭のてっぺんは、動かさない。surfMap の Z0D2
  { key: 'faceDown', label: '下向きで、ほほの輪郭を、目と一緒に下げる', min: 0, max: 1.5, def: 0 },
  // 振り向いたとき、髪が取り残されて流れる強さ（0 で前と同じ。前の髪と後ろ髪は逆向きに流れる）
  { key: 'turn', label: '振り向きの髪の流れ', min: 0, max: 2, def: 1 },
  // 動きの味付け（どれも 0 で前と同じ）
  { key: 'strand', label: '髪の房ごとのばらつき', min: 0, max: 2, def: 1 },       // 左右の横髪・後ろ髪の左右が、少しずつ違う速さ・大きさで揺れる
  // 毛束ごとに分けた髪（model.json の hairClumps）のふわふわ感。毛先の束ごとの遅れ・左右へ伝わる遅れ・上下に弾んだときの広がり・待機中のそよぎ（0 で、髪の全体が 1 つのしなりで動く）
  { key: 'fluff', label: '毛束のふわふわ', min: 0, max: 2.5, def: 1 },
  { key: 'exprLive', label: '表情の切り替わりのはずみ', min: 0, max: 2, def: 1 },  // 目 → まゆ → 口角の順に、少し行きすぎてから落ち着く
  { key: 'link', label: 'まゆ・下まぶたの連動', min: 0, max: 2, def: 1 },          // 視線・まばたき・口に、まゆと下まぶたがついて動く
  // まゆが、目の開きについて「はずんで」動く（ねらい: 目を閉じると下がり、見開くと上がる。ばねで行きすぎて戻る）。0 で前と同じ（遅れずについていくだけ）
  { key: 'browBounce', label: 'まゆのはずみ（目の開きについて）', min: 0, max: 2, def: 0 },
  { key: 'bodyMove', label: '体の動き（呼吸・遅れ・ひねり）', min: 0, max: 2, def: 1 },
  // 顔を左右に向けると、体も少しその向きへ向く（胴の中ほどが、ふちより多く横へ寄る = 筒が回って見える）。0 で前と同じ（体は向かない）
  { key: 'bodyTurn', label: '体も一緒に向く（顔を左右に向けたとき）', min: 0, max: 2, def: 0 },
  // 全身のモデル（model.bodyPivot）だけ: 体の全体が、足元を支点に左右へゆれる（脚が傾き、腰・胸・頭が横へ寄る。待機中も、ゆっくりゆれる）。0 で前と同じ（腰から下は動かない）
  { key: 'legSway', label: '足元からのゆれ（全身のモデル）', min: 0, max: 2, def: 0 },
  { key: 'lash', label: 'まつげの張り出し（横向きで、奥の目尻のまつげが輪郭の外へ出る）', min: 0, max: 1.5, def: 0 },   // 0 で無し（まつげも目と一緒に縮む）
];

// 瞳の動き。まばたきのあとのぷるん・うるみ（ゆらめき）・視線のはずみの強さ（0 で無し、1 が標準）
export const EYE_TUNE = [
  { key: 'puru', label: '瞳のぷるん', min: 0, max: 2, def: 1 },
  { key: 'lens', label: '瞳の中のふくらみ', min: 0, max: 2, def: 1 },
  { key: 'shimmer', label: '瞳のうるみ', min: 0, max: 2, def: 1 },
  { key: 'gazeBounce', label: '視線のはずみ', min: 0, max: 2, def: 1 },
];

// 使う人の好み（操作パネルの「好みに合わせる」）。キャラの初期値（髪の揺れ・揺れ物の大きさ・体の動き・瞳の動き）に掛ける倍率。
// 1 なら、キャラを作った人が決めた動きのまま（キャラの初期値とは別に、モデルごとにブラウザへ保存する）
export const USER_ITEMS = [
  { key: 'sway', label: '髪と飾りの揺れ', min: 0, max: 1.5, def: 1, step: 0.05 },
  { key: 'body', label: '体の動き（呼吸・ゆれ）', min: 0, max: 1.5, def: 1, step: 0.05 },
  { key: 'puru', label: '瞳のぷるん', min: 0, max: 1.5, def: 1, step: 0.05 },
];

// 表情プリセット。eyeMul は目の開きに掛ける倍率、ほかは足し込み
// 口は、口角の上がり下がり（mouthForm）だけで表す。口の開き・幅・位置は、通常のまま変えない
// （前は表情ごとに口を開けたり幅を詰めたりしていて、口の位置と大きさが通常からずれて見えた）
export const EXPR = {
  '通常': {},
  'にこ': { eyeSmile: 1, eyeMul: 0, mouthForm: 0.42 },
  '笑顔': { eyeSmile: 1, eyeMul: 0, mouthForm: 0.55, browY: 0.25 },
  '閉じ目': { eyeMul: 0 },
  '怒り': { browAngle: 1, browY: -0.4, browShow: 1, mouthForm: -0.65, eyeMul: 0.86 },
  '蔑む': { diffs: ['蔑む', '闇'], eyeMul: 0.82, browShow: 1, browAngle: 0.35, browY: -0.3, mouthForm: -0.4 },
  '青ざめ': { diffs: ['青ざめ', '涙'], mouthForm: -0.25, browAngle: -0.8, browShow: 0.6 },
  '照れ': { diffs: ['赤面'], mouthForm: 0.22, browAngle: -0.3 },
  'ハート': { diffs: ['赤面', 'ハート'], mouthForm: 0.30 },
  'キラキラ': { diffs: ['しいたけ'], mouthForm: 0.48, browY: 0.4 },
  'ぐるぐる': { diffs: ['ぐるぐる', '汗'], mouthForm: -0.55, browAngle: -0.8, browShow: 0.6 },
  '闇': { diffs: ['黒', '闇'], mouthForm: 0.28, eyeMul: 0.9 },
  // 口の線の形だけを変える表情（口の位置・幅は通常のまま）
  'ω': { mouthWave: 1, mouthForm: 0.12 },
  'てへ': { diffs: ['赤面'], mouthTongue: 1, mouthForm: 0.28, browAngle: -0.3 },
};
