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

const q = new URLSearchParams(location.search);
// 確認用: URL の seed=<数> で、乱数を 決まった並びにする（前／今 の録画で、まばたき・かしげる向き・跳ねる大きさを そろえて、変えた所だけを 見比べるため）。書かなければ、前と同じ
if (q.has('seed')) { let sd = (+q.get('seed') >>> 0) || 1; Math.random = () => { sd = (sd + 0x6D2B79F5) | 0; let z = Math.imul(sd ^ (sd >>> 15), 1 | sd); z = (z + Math.imul(z ^ (z >>> 7), 61 | z)) ^ z; return ((z ^ (z >>> 14)) >>> 0) / 4294967296; }; }
// あとから読み込む js（keyshape.js・lipsync.js）に付ける印。index.html が付けた ?v= と同じ値（無ければ今の時刻）。
// 印が無いと、ブラウザが前の版をしまったまま使い、強制更新でも古い keyshape.js のままになることがある
const JS_V = new URL(import.meta.url).searchParams.get('v') || String(Date.now());
const $ = (s) => document.querySelector(s);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const lerp = (a, b, t) => a + (b - a) * t;
const sstep = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const DEG = Math.PI / 180;

// ---- パラメータ ------------------------------------------------------------
// R / L は PSD の名前どおり「キャラクターから見て」。R が画面の左側に映る
const PARAMS = [
  { key: 'yaw', label: '顔の左右', min: -30, max: 30, def: 0, k: 9 },
  { key: 'pitch', label: '顔の上下', min: -25, max: 25, def: 0, k: 9 },
  { key: 'roll', label: '顔のかしげ', min: -45, max: 45, def: 0, k: 9 },   // ±25 が「かしげの上限」（tune.rollMax）。手で動かすときは、それより外まで動かせる
  { key: 'bodyX', label: '体の左右', min: -1, max: 1, def: 0, k: 5 },
  { key: 'eyeR', label: '右目（画面左）', min: 0, max: 1.2, def: 1, k: 45 },
  { key: 'eyeL', label: '左目（画面右）', min: 0, max: 1.2, def: 1, k: 45 },
  { key: 'eyeSmile', label: '笑い目', min: 0, max: 1, def: 0, k: 18 },
  // 実験 34: 下まぶたの細め目（笑うと 頬に押されて 下まぶたが上がる。左右別・0〜1。0 で前と同じ）。キーの形の目（model.json の keyEye）で効く。形は tune の sqLift・sqCurve・sqUpper
  { key: 'squintR', label: '下まぶたの細め 右目（画面左）', min: 0, max: 1, def: 0, k: 18 },
  { key: 'squintL', label: '下まぶたの細め 左目（画面右）', min: 0, max: 1, def: 0, k: 18 },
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
  // 口の形 2（model.json の mouthVector.style が 2 のモデルで効く）
  { key: 'mouthRound', label: '口のすぼめ', min: 0, max: 1, def: 0, k: 22 },
  { key: 'mouthTeeth', label: '歯を見せる', min: 0, max: 1, def: 0, k: 22 },
  { key: 'mouthWave', label: '口の線の波', min: 0, max: 1, def: 0, k: 14 },
  { key: 'mouthFang', label: '八重歯', min: 0, max: 1, def: 0, k: 14 },          // 開いた口の、上の線から下がる小さな牙（画面右側）
  { key: 'mouthTongue', label: '舌を出す', min: 0, max: 1, def: 0, k: 14 },      // 閉じた口の線の下に、舌の先を出す（てへ）
  { key: 'mouthY', label: '口の上下の位置', min: -1, max: 1, def: 0, k: 22 },
  { key: 'mouthTop', label: '口の上の線の反り', min: -1, max: 1, def: 0, k: 22 },
  { key: 'mouthPoint', label: '口の下のとがり', min: 0, max: 1, def: 0, k: 22 },
  { key: 'mouthLift', label: '口の開く向き（上へ）', min: 0, max: 1, def: 0.15, k: 22 },
  // 口を、片側へ寄せて傾ける（寄せた側の口角が上がる。キーの形の口 = model.json の keyMouth のあるモデルで効く）
  { key: 'mouthSkew', label: '口の横曲げ（− 画面左 / + 画面右）', min: -1, max: 1, def: 0, k: 14 },
];
const TUNE = [
  // 可動域。スライダーやマウス・カメラをいっぱいに振ったとき、実際に何度まで回すか。
  // 左右 41°・上 13°・下 30°まで振ると崩れるので、9 方向のボタンで見ながら決めた値を既定にしている。
  // モデルごとの値は model.json の tune で置き換える
  { key: 'yawMax', label: '左右の上限(°)', min: 5, max: 33, def: 20, step: 0.5 },
  { key: 'upMax', label: '上向きの上限(°)', min: 0, max: 16, def: 5, step: 0.5 },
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
  // 下を向いたとき、口を小さくする（上から見下ろすぶん。0 で前と同じ）。大きさ = 1 − この値 × sin(下向きの角度)。makeGroup の opt.mouthPitch
  { key: 'mouthDownSize', label: '下向きで、口を小さくする', min: 0, max: 3, def: 0 },
  // 上下を向いたとき、口を顔の丸みに沿って曲げる（0 で前と同じ）。下向きで口角が上がり（∪ が強まる）、上向きで口角が下がる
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
  // 毛束ごとに分けた髪（model.json の hairLocks）のふわふわ感。毛先の束ごとの遅れ・左右へ伝わる遅れ・上下に弾んだときの広がり・待機中のそよぎ（0 で、髪の全体が 1 つのしなりで動く）
  { key: 'fluff', label: '毛束のふわふわ', min: 0, max: 2.5, def: 1 },
  { key: 'exprLive', label: '表情の切り替わりのはずみ', min: 0, max: 2, def: 1 },  // 目 → まゆ → 口角の順に、少し行きすぎてから落ち着く
  { key: 'link', label: 'まゆ・下まぶたの連動', min: 0, max: 2, def: 1 },          // 視線・まばたき・口に、まゆと下まぶたがついて動く
  // まゆが、目の開きについて「はずんで」動く（ねらい: 目を閉じると下がり、見開くと上がる。ばねで行きすぎて戻る）。0 で前と同じ（遅れずについていくだけ）
  { key: 'browBounce', label: 'まゆのはずみ（目の開きについて）', min: 0, max: 2, def: 0 },
  { key: 'bodyMove', label: '体の動き（呼吸・遅れ・ひねり）', min: 0, max: 2, def: 1 },
  // 体のひねり（0 で前と同じ）: 顔を向けた側へ、体も少し向く（− で、逆へ）。体を回す角度 = 顔の左右の角度 × この値。止めた絵（左右いっぱい・斜め・かしげ）で、1.0 まで、崩れないことを見た
  { key: 'bodyTwist', label: '体のひねり（顔の向きに、体も少し向く。− で逆向き）', min: -1, max: 1, def: 0 },
  // 体が、顔の向きについていく速さ（ばねの速さ。Hz）。大きいほど、顔との時間の ずれが小さい（1.3 で 約 0.17 秒、2 で 0.11 秒、3 で 0.07 秒、5 で 0.04 秒おくれる）
  { key: 'bodyTwistSpeed', label: '　ひねりの速さ（大きいほど、顔とほぼ同時に向く）', min: 0.8, max: 6, def: 1.3 },
  // 肩の「受け」（0 で前と同じ）: 体の上下・かしげ・うなずきに、左右の肩が 別々に、少し遅れて ついていく（体の全部が 1 つの塊として動くのを、やわらげる）
  // 実験 18-1: マウスで 顔を向けるときの、動きの質（0 で前と同じ = 目標へ まっすぐ・動き出しが いちばん速い 追いかけ）
  { key: 'gazeAmp', label: '瞳の動く幅（1 = 前と同じ）', min: 0.5, max: 2.5, def: 1 },
  { key: 'gazeLife', label: '瞳が 自分で動く量（0 = 前と同じ。視線の小さな動きが 大きく・こまめに）', min: 0, max: 2, def: 0 },
  { key: 'mouthTalk', label: '口パクの整理（0 = 前と同じ。「う」を点にしない・丸い口を傾けない）', min: 0, max: 1, def: 0 },
  { key: 'turnQ', label: '首振りの質（大きく振ると 弧を通る・動き出しは なだらか・止まりぎわが 締まる）', min: 0, max: 2, def: 0 },
  // 実験 18-5: 表情を切り替えた瞬間は、見せる物を 1 つに（0 で前と同じ）。切り替えの直前に 始まっていた よそ見・視線の小さな動きを やめて、こちらを見て 表情を見せる
  { key: 'stage', label: '表情を替えた瞬間は、こちらを見る（よそ見・視線の小さな動きを 少しの間 止める）', min: 0, max: 1, def: 0 },
  // 実験 18-3: 口を開けると、あごが 少し 下がる（0 で前と同じ = 口の絵だけが 開く）。顔の輪郭の 口より下だけを 下へ のばす。口の位置は 動かさない
  { key: 'jaw', label: '口を開けると、あごが 少し下がる', min: 0, max: 2, def: 0 },
  { key: 'shoulder', label: '肩の受け（跳ね・かしげ・うなずきに、肩が少し遅れてついていく）', min: 0, max: 2, def: 0 },
  { key: 'lash', label: 'まつげの張り出し（横向きで、奥の目尻のまつげが輪郭の外へ出る）', min: 0, max: 1.5, def: 0 },   // 0 で無し（まつげも目と一緒に縮む）
  // 生きている感（どれも 0 で前と同じ）。選んだ表情・向きの上に、いつも掛かっている小さな動き。声と時間から決める（下の「生きている感」の章）
  { key: 'life', label: '生きている感（全体の強さ）', min: 0, max: 2, def: 0 },
  { key: 'lifeEye', label: '　目: 開きのゆらぎ・細める・左右の差', min: 0, max: 2, def: 1 },
  { key: 'lifeHead', label: '　頭: 話しながらうなずく・かしげる', min: 0, max: 2, def: 1 },
  { key: 'lifeMouth', label: '　口: 話しながら片側へ曲げる', min: 0, max: 2, def: 1 },
  { key: 'lifeBody', label: '　体: 跳ねる・沈む（話しはじめ・表情の切り替え）', min: 0, max: 2, def: 1 },
  // カートゥーン度（0 で前と同じ）。生きている感の上に、瞬間だけの誇張を足す: タメ（先に沈む）・伸び縮み・目や口が一瞬大きくなる・震え・漫符
  { key: 'toon', label: 'カートゥーン度（表情を切り替えた瞬間の、タメ・伸び縮み・誇張）', min: 0, max: 2, def: 0 },
  { key: 'toonFx', label: '　漫符（汗・怒りマーク・！？・きらきら）', min: 0, max: 2, def: 1 },
  // 実験 33: 見え方の口パク（マイクのとき。0 で前と同じ）。母音を当てるより、見ている人が自然に見える口に: 1 拍に 1 つの形・話す人の声に 自動で 慣れる（声を覚えさせなくてよい）・
  // 同じ形が 続きすぎない。js/liplook.js。見えない値は URL の ll_adapt=・ll_lag=・ll_depth=・ll_gap=・ll_fillGap=・ll_seed=・ll_ns=0（Chrome の 雑音消しを 切る）
  { key: 'lipLook', label: '見え方の口パク（マイク。0 = 前と同じ。1 = 1 拍に 1 つの形・声に 自動で 慣れる）', min: 0, max: 1, def: 0, step: 1 },
  { key: 'llVary', label: '　形の変わりやすさ（同じ形を 続けにくく）', min: 0, max: 1, def: 0 },   // 実験 33b: 作者が 選んだ 2 番 = 無理に替えない（0）
  { key: 'llPrior', label: '　形の割合を ふだんの日本語に 寄せる（多すぎる形を 控える）', min: 0, max: 1, def: 0 },
  { key: 'llStrong', label: '　強い拍は 大きい形（あ・お）、弱い拍は 小さい形（い・う）に', min: 0, max: 1, def: 0.3 },
  // 実験 33b: 形の移り変わりに かける 秒（0 = すぐ替わる）。作者: 「口を大きく開ける部分の変化が自然に感じない」
  { key: 'llSmooth', label: '　形の移り変わりの なめらかさ（秒。0 = すぐ替わる）', min: 0, max: 0.2, def: 0.06, step: 0.01 },   // 2 番 = 0.06 秒
  // 実験 33d: 口の開きの 反応の速さ（0 = 前と同じ）。作者: 4 段の ずれから「2 番（口が 声より 0.05 秒 遅れ）が 一番 自然」→ 今の 0.10 秒を 縮める。
  // 10 ミリ秒ごとの 声の大きさで、速く 追う（口の開きに だけ 使う。生きている感・差し替えの口が 読む 声の大きさは 前のまま）
  { key: 'llFast', label: '　口の反応の速さ（0 = 前と同じ。声と口の ずれを 縮める）', min: 0, max: 1, def: 1 },
  // 実験 33e（ためし。0 = 今と同じ）: 作者: 「口を開くタイミングが前のめり（口の開閉の方が声より早く感じる）」
  { key: 'llDelay', label: '　口を 少し 遅らせる（秒）', min: 0, max: 0.1, def: 0, step: 0.005 },   // 1 = 見比べの動画で 口の遅れ 0.095 → 0.06 秒
  // 実験 33b: マイクの口パクの 口の開き（1 = 前と同じ。見え方の口パクを 切っていても 効く）。作者: 「『あ』の口とか 大きく開きすぎに 感じる」
  { key: 'llOpen', label: '口パクの 口の開き（マイク。1 = 前と同じ。小さくすると「あ」なども 控えめに）', min: 0.5, max: 1, def: 1 },
  // 実験 34: 下まぶたの細め目の 形（「手で動かす」の 下まぶたの細め 右目・左目 が 0 なら、どれも効かない = 前と同じ）。値は 見比べで 決める（仮）
  { key: 'sqLift', label: '細め目: 下まぶたの上がる量（細め 1 で、目の開きの 何割）', min: 0, max: 0.7, def: 0.42 },
  { key: 'sqCurve', label: '　細め目: まん中ほど 多く上げる（下まぶたの線が まっすぐに近づく）', min: 0, max: 1.5, def: 0.6 },
  { key: 'sqUpper', label: '　細め目: 上まぶたも 少し下げる（細め 1 で、目の開きの 何割。0 = 下まぶただけ）', min: 0, max: 0.3, def: 0 },
  // 実験 34c: 生きている感が ほほえむとき（話し終わりの にこっ・ほほえみの句・楽しそうな目）、下まぶたも 細める（0 で前と同じ。1 = 作者が 選んだ 0.3）
  { key: 'lifeSquint', label: '細め目: ほほえむとき、下まぶたも 細める（0 = 前と同じ。1 = 細め 0.3）', min: 0, max: 2, def: 0 },
  // 実験 34d: ほほえむときの 細め目の 左右の差（どれも 0 で 左右同じ）
  { key: 'sqAsym', label: '　細め目の 左右の差: 片目を 少し強く（口を曲げた側。0 = 左右同じ）', min: 0, max: 1, def: 0 },
  { key: 'sqLag', label: '　細め目の 左右の差: もう片方が 少し遅れる（秒）', min: 0, max: 0.3, def: 0, step: 0.01 },
  { key: 'sqWob', label: '　細め目の 左右の差: 左右 別々に ゆっくり揺らぐ', min: 0, max: 1, def: 0 },
  // 実験 36: 上を見ると 下まぶたも 少し上がる（0 で前と同じ。1 = いちばん上を見て 細め 0.25）
  { key: 'sqGaze', label: '細め目: 上を見ると、下まぶたも 少し上がる（0 = 前と同じ）', min: 0, max: 2, def: 0 },
  // 実験 37: 黙っている間、ときどき 口元が 動く（きゅっと結ぶ・ゆるめる・もにょっ。0 で前と同じ。1 = 選んだ量）
  { key: 'idleMouth', label: '黙っている間の 口元（きゅっと・ゆるめる・もにょっ。0 = 前と同じ）', min: 0, max: 2, def: 0 },
  // 実験 38: 瞳の立体感（瞳の中の凹凸）。目線で 瞳が 動いた 画素の 割合で、瞳孔の かたまりを 遅らせ（奥）、光（クリーム色の丸と 点）を 先へ（手前）。
  // どちらも 0 で 前と同じ（瞳ベース 1 枚を 描く）。絵（瞳3D地・瞳3D光。ref/iris3d_split.py --export）が 無い モデルでは 効かない。チワは 作者が 選んだ 0.15・0.25
  { key: 'iris3dIn', label: '瞳の立体感: 目線で 瞳孔が 少し遅れる（動いた量の割合。0 = 前と同じ）', min: 0, max: 0.6, def: 0, step: 0.01 },
  { key: 'iris3dHl', label: '　瞳の立体感: 目線で 光が 少し先へ進む（動いた量の割合）', min: 0, max: 0.8, def: 0, step: 0.01 },
  { key: 'iris3dUp', label: '　上を見たときの 光の控え（0 = そのまま・1 = 上目でも光が隠れない量）', min: 0, max: 1.5, def: 0, step: 0.05 },
  { key: 'iris3dFade', label: '　演技・手の始まりの 戻り時間（秒。0 = すぐ戻る）', min: 0, max: 0.8, def: 0, step: 0.02 },
  // 実験 39: 手のギミックの手が、体（ひねり・はずみ・かしげ・呼吸・肩の受け）と 顔（マイクなど、顔に付ける手だけ）に ついていく（0 で前と同じ = 画面に 貼りついたまま）
  { key: 'handFollow', label: '手が 体と顔に ついていく（0 = 前と同じ = 画面に 貼りついたまま）', min: 0, max: 1, def: 0, step: 0.05 },
];
// 瞳の動き。まばたきのあとのぷるん・うるみ（ゆらめき）・視線のはずみの強さ（0 で無し、1 が標準）
const EYE_TUNE = [
  { key: 'puru', label: '瞳のぷるん', min: 0, max: 2, def: 1 },
  { key: 'lens', label: '瞳の中のふくらみ', min: 0, max: 2, def: 1 },
  { key: 'shimmer', label: '瞳のうるみ', min: 0, max: 2, def: 1 },
  { key: 'gazeBounce', label: '視線のはずみ', min: 0, max: 2, def: 1 },
  // 実験 35: まばたきで、瞳が まぶたに 押されて つぶれる（0 で 無し = 前と同じ）。形は SQSH（URL の sqsh_a=・sqsh_b=・sqsh_p=）
  { key: 'lidSquash', label: '瞳のつぶれ（まばたきで まぶたに 押される。0 = 無し）', min: 0, max: 2, def: 0 },
];
const target = {}, cur = {}, tune = {}, eyeTune = {};
const SQO = { lift: 0, curve: 0, upper: 0 };
// 実験 37: 黙っている間の 口元。[口のキー, 量, 長さの 最小, 最大（秒）]（作者が 選んだ 3・5・7）。間は g0〜g1 秒（URL の im_g0=・im_g1=）
const IM = { keys: [['pout', 0.35, 0.5, 1.0], ['he', 0.35, 1.0, 2.5], ['wavy', 0.4, 0.6, 1.4]], g0: 4, g1: 10 };
for (const k of ['g0', 'g1']) if (new URLSearchParams(location.search).has('im_' + k)) IM[k] = +new URLSearchParams(location.search).get('im_' + k);
const SQG = +(new URLSearchParams(location.search).get('sqg_k') || 0.25);   // 実験 36: いちばん上を見たときの 下まぶたの細め（tune.sqGaze 1 のとき）   // 実験 34: 下まぶたの細め目の形（render が 毎コマ tune から 入れる。js/keyshape.js の ke.update に渡す）
for (const t of EYE_TUNE) eyeTune[t.key] = t.def;
for (const p of PARAMS) target[p.key] = cur[p.key] = p.def;
for (const t of TUNE) tune[t.key] = t.def;
// 使う人の好み（操作パネルの「好みに合わせる」）。キャラの初期値（髪の揺れ・揺れ物の大きさ・体の動き・瞳の動き）に掛ける倍率。
// 1 なら、キャラを作った人が決めた動きのまま（キャラの初期値とは別に、モデルごとにブラウザへ保存する）
const USER_ITEMS = [
  { key: 'sway', label: '髪と飾りの揺れ', min: 0, max: 1.5, def: 1, step: 0.05 },
  { key: 'body', label: '体の動き（呼吸・ゆれ）', min: 0, max: 1.5, def: 1, step: 0.05 },
  { key: 'puru', label: '瞳のぷるん', min: 0, max: 1.5, def: 1, step: 0.05 },
];
const USER = {}; for (const u of USER_ITEMS) USER[u.key] = u.def;
// URL の set=（JSON）で、調整の値をまとめて渡せる（「OBS 用の URL をコピー」が作る。ブラウザに保存した値より優先）
const URLSET = (() => { try { return JSON.parse(q.get('set') || 'null') || {}; } catch (e) { return {}; } })();
const urlNum = (group, key, cur, min, max) => { const v = (URLSET[group] || {})[key]; return typeof v === 'number' && isFinite(v) ? Math.min(max, Math.max(min, v)) : cur; };

// 表情プリセット。eyeMul は目の開きに掛ける倍率、ほかは足し込み
// 口は、口角の上がり下がり（mouthForm）だけで表す。口の開き・幅・位置は、通常のまま変えない
// （前は表情ごとに口を開けたり幅を詰めたりしていて、口の位置と大きさが通常からずれて見えた）
const EXPR = {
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
const EX_KEYS = ['eyeSmile', 'eyeNarrow', 'browY', 'browAngle', 'browShow', 'mouthOpen', 'mouthForm', 'mouthWave', 'mouthTongue', 'eyeTilt', 'eyeJito', 'eyeShut', 'irisSize', 'cheek', 'browForm', 'mouthSkew', 'irisK', 'eyeBig', 'lookX', 'lookY', 'talkRound', 'irisSpread', 'mouthDy', 'mouthBig'];   // mouthDy・mouthBig: 差し替えの口の 位置（画素。+ で下）と 大きさ（+0.2 で 1.2 倍）   // irisSpread: 左右の瞳を 外へ 開く（+）・内へ 寄せる（−）。瞳を 大きくすると 寄り目に 見えるのを 直す   // 実験 24: irisK 瞳の大きさ（−0.9 で 点・+ で 大きく）・eyeBig 目の大きさ（+0.3 で 1.3 倍）・lookX/lookY 視線（±2 で 白目の端まで）
const ex = { eyeMul: 1, mouthWidth: 1, eyeMulR: 1, eyeMulL: 1 };
for (const k of EX_KEYS) ex[k] = 0;
const diffW = {};   // 差分レイヤーの濃さ（なめらかに追従した値）
const PLATES = [];   // 実験 23: 差し替えの目・口（顔目_*・顔口_* のレイヤー）。出ている間、ふだんの 目・口は 描かない。眉・鼻・肌は ふだんのまま
let exprName = '通常';
// 表情の切り替わり。全部を同じ速さで動かすと機械的に見えるので、目 → まゆ → 口角 の順に少しずつ遅らせ、
// まゆと口角は、ばねで少し行きすぎてから落ち着かせる（t 遅れ(秒)、f 速さ(Hz)、d 止まりやすさ）。強さは tune.exprLive（0 で前と同じ）
const EX_DYN = {
  eyeSmile: { t: 0, f: 5, d: 0.9 }, browShow: { t: 0, f: 5, d: 1 }, mouthOpen: { t: 0.06, f: 4, d: 0.8 },
  browY: { t: 0.035, f: 4.2, d: 0.5 }, browAngle: { t: 0.035, f: 4.2, d: 0.55 }, mouthForm: { t: 0.09, f: 3.6, d: 0.5 },
  mouthSkew: { t: 0.09, f: 3.4, d: 0.55 },
};
// 実験 26: faceExprs に "fast": 1 と 書いた表情へ 替わるときだけ、目・瞳・眉・差し替えの口の値を すばやく 替える（演技の ツメ。書かなければ 前と同じ）
const EX_FAST = { t: 0, f: 9, d: 0.7 }, EX_FAST_KEYS = { irisK: 1, eyeBig: 1, mouthBig: 1, mouthDy: 1, browY: 1, browAngle: 1 };
const exV = {}, exFrom = {};
let exprT0 = -1e9, exprPrev = '通常', nowT = 0;
const IRIS_DIFF = /ハート|しいたけ|ぐるぐる|うるうる|怒り瞳|闇|黒/;

let mode = q.get('mode') || 'mouse';
let mirror = true;
const status = (t) => { $('#status').textContent = t; };

// ---- 読み込み --------------------------------------------------------------
// モデルの名前。URL の ?model=名前 で切り替える（models/<名前>/ を読む。既定は kurage02）
const MODEL_NAME = (q.get('model') || 'kurage02').replace(/[^A-Za-z0-9_\-]/g, '');
const MODEL_DIR = 'models/' + MODEL_NAME;
// 実験 51: チビキャラに 変身（js/twin.js）。この ページが、親の 上に 重ねた チビの 側（URL の twin=child）なら、入力は 親の 値（parent.__twin）を 読む。ふつうに 開いた ページでは null = 何もしない
const TWP = q.get('twin') === 'child' ? (() => { try { return (parent !== window && parent.__twin) || null; } catch (e) { return null; } })() : null;
const model = await (await fetch(MODEL_DIR + '/model.json')).json();
// モデルごとの調整の初期値（model.json の tune）。あれば既定値を置き換える。「調整を初期値に戻す」もこの値へ戻る
// モデルごとの「表情・向き」の初期値（model.json の params。口の形・口の幅など）
if (model.params) for (const p of PARAMS) if (typeof model.params[p.key] === 'number') { p.def = Math.min(p.max, Math.max(p.min, model.params[p.key])); target[p.key] = cur[p.key] = p.def; }
if (model.eyeTune) for (const t of EYE_TUNE) if (typeof model.eyeTune[t.key] === 'number') { t.def = Math.min(t.max, Math.max(t.min, model.eyeTune[t.key])); eyeTune[t.key] = t.def; }
if (model.tune) for (const t of TUNE) if (typeof model.tune[t.key] === 'number') { t.def = Math.min(t.max, Math.max(t.min, model.tune[t.key])); tune[t.key] = t.def; }
if (model.keyEye || model.keyMouth) {
  // 目: eyeSmile 笑い（開いたままなら細めた目、閉じると ⌒）、eyeTilt 傾き（− 困り / + にらみ）、eyeJito ジト目、eyeShut ぎゅっと閉じる、eyeMul 開き（1.2 で見開き）、
  //     eyeMulR・eyeMulL 片目ずつ（R が画面左）、irisSize 瞳の大きさ。眉: browY・browAngle（+ 怒り / − 困り）・browForm。cheek ほほの赤み。mouth 口のキーの重み
  Object.assign(EXPR, {
    'にこ': { eyeSmile: 1, cheek: 0.35, browY: 0.15, mouth: { closed: 1 } },
    '笑顔': { eyeSmile: 1, eyeMul: 0, cheek: 0.5, browY: 0.3, browForm: 0.3, mouth: { laugh: 1 } },
    'わーい': { eyeMul: 1.15, browY: 0.55, cheek: 0.45, mouth: { tri: 1 } },
    'にしし': { eyeSmile: 1, eyeMul: 0, cheek: 0.5, browY: 0.2, mouth: { grin: 1 } },
    'にやり': { eyeMul: 0.62, eyeTilt: 0.35, browAngle: 0.35, browY: -0.15, cheek: 0.3, mouthSkew: 1, mouth: { smug: 1 } },   // 実験版: 口を片側へ曲げる（向きは、キャラの得意な側。下の lifeSkewSide）
    'ウインク': { eyeMulR: 0, eyeSmile: 1, cheek: 0.4, browY: 0.2, mouth: { grin: 1 } },
    '閉じ目': { eyeMul: 0, react: 'rest' },
    'びっくり': { eyeMul: 1.2, irisSize: -0.6, browY: 0.8, mouth: { round: 1 } },
    'ぽかん': { eyeMul: 1.1, browY: 0.35, mouth: { u: 1 }, react: 'ask' },
    'ジト目': { eyeJito: 1, browY: -0.3, browAngle: 0.2, mouth: { pout: 1 } },
    '怒り': { eyeTilt: 1, browAngle: 1, browY: -0.45, mouth: { he: 1 } },
    '困り': { eyeTilt: -1, browAngle: -0.9, browY: 0.1, cheek: 0.2, mouth: { wavy: 1 } },
    'ω': { cheek: 0.2, mouth: { omega: 1 } },
    // 実験版: カートゥーンらしい顔（ぎゅっと閉じた目のキー shut を使う。口は、波・笑い・四角・とがらせ）
    'ぎゅっ': { eyeShut: 1, eyeMul: 0, browAngle: -0.5, browY: -0.15, cheek: 0.5, mouth: { wavy: 1 }, react: 'shy' },
    'やったー': { eyeShut: 1, eyeMul: 0, browY: 0.45, cheek: 0.55, mouth: { laugh: 1 }, react: 'up' },
    'がーん': { diffs: ['青ざめ'], eyeMul: 1.2, irisSize: -1, browAngle: -0.6, browY: 0.35, mouth: { square: 1 }, react: 'shock' },
    'ぷんぷん': { eyeTilt: 1, browAngle: 1, browY: -0.5, cheek: 0.4, mouth: { pout: 1 }, react: 'down' },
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
  // 実験 48: わんこの手の 間の顔（わーい の 目・眉・ほほ のまま、口だけ ω = もじもじ と 同じ口）。わーい の 開いた 三角の口は、喋ると 口パクが 重なって 閉じきらない（作者「話している時に 口が 開いたままに なって 変」）。ボタンには 出さない
  if (EXPR['わーい']) EXPR['わーい_ω'] = Object.assign({}, EXPR['わーい'], { mouth: { omega: 1 }, hide: true });
  // 実験 50: ひょこっ＋動画 の 最後の 顔（作者「最後の 表情は 通常の ひょこっ と 同じ ではなく、表情の ウインクを ベースに、少し 控えめに」）。
  // ウインクの 閉じた 片目は そのまま、笑い目・ほほ・眉・口の 笑いを 弱める。段は URL の hv_lv=1〜3（1 = 少し控えめ・2 = 控えめ・3 = もっと控えめ）。
  // 笑い目は 絵の 入れ替わる 途中（0.38〜0.62）で 止めない。ボタンには 出さない
  if (EXPR['ウインク']) {
    const LVS = { 1: { es: 0.75, k: 0.7 }, 2: { es: 0.75, k: 0.4 }, 3: { es: 0.34, k: 0 } }, lk = q.get('hv_lv') || '2';
    const W = EXPR['ウインク'], LV = Object.prototype.hasOwnProperty.call(LVS, lk) ? LVS[lk] : LVS[2];   // constructor などの 名前で こわれない（コードの 見直し）
    EXPR['ウインク_控えめ'] = { eyeMulR: 0, eyeSmile: LV.es, cheek: (W.cheek || 0) * (0.3 + 0.7 * LV.k), browY: (W.browY || 0) * (0.25 + 0.75 * LV.k),
      mouth: LV.k > 0 ? { grin: LV.k, closed: 1 - LV.k } : { closed: 1 }, hide: true };
  }
}
const LAYERS = model.layers;
const byName = {};
for (const L of LAYERS) byName[L.name] = L;
status('画像を読み込み中…');
// 読み込みの進み具合（n 枚 / 全部）。パネルに出し、チビへの変身（js/twin.js）が、重ねた側のページの進み具合を読むのにも使う
window.__loading = { n: 0, total: LAYERS.length, err: '' };
await Promise.all(LAYERS.map((L) => new Promise((resolve, reject) => {
  const im = new Image();
  im.onload = () => { L.img = im; status('画像を読み込み中… ' + (++window.__loading.n) + ' / ' + LAYERS.length); resolve(); };
  im.onerror = () => { window.__loading.err = L.src; reject(new Error('画像を読み込めません: ' + L.src)); };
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

// ---- WebGL -----------------------------------------------------------------
const view = $('#view');
const gl = view.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: true });
if (!gl) { status('WebGL2 が使えません'); throw new Error('no webgl2'); }
const prog = (() => {
  const sh = (type, src) => {
    const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s));
    return s;
  };
  const p = gl.createProgram();
  gl.attachShader(p, sh(gl.VERTEX_SHADER, `#version 300 es
    in vec2 aPos; in vec2 aUV; out vec2 vUV; out vec2 vScr; uniform vec4 uView; // 中心x, 中心y, 1/半幅x, 1/半幅y
    void main(){ vec2 p = vec2((aPos.x - uView.x) * uView.z, -(aPos.y - uView.y) * uView.w);
      vUV = aUV; vScr = p * 0.5 + 0.5; gl_Position = vec4(p, 0.0, 1.0); }`));
  gl.attachShader(p, sh(gl.FRAGMENT_SHADER, `#version 300 es
    precision highp float; in vec2 vUV; in vec2 vScr; out vec4 o;
    uniform sampler2D uTex; uniform sampler2D uMask; uniform float uAlpha; uniform int uMode; // 0 通常 1 乗算 2 マスク描き込み
    uniform vec4 uSel1; uniform vec4 uSel2; uniform vec3 uTint;
    uniform vec4 uRed;
    uniform vec4 uKey; // 緑一色の 背景を 抜く（実験 50。演技「ひょこっ＋動画」の 動画だけ）: 効き(0 で 何もしない), 抜きはじめ, 抜ききる（緑の強さ = 緑 − 赤と青の 大きい方）, ふちの 緑かぶりを 抑える 割合
    uniform vec4 uHairC; uniform vec4 uHairT; uniform float uHairHi; // 髪の色（実験 27）: uHairC = 効き(0 で何もしない), 色合いのずれ(0〜1 = 1 周), あざやかさの倍率, 明るさの倍率 / uHairT = 線の明るさ(下, 上), ハイライトの明るさ(下, 上) / uHairHi = ハイライトも一緒に変える割合
    vec3 rgb2hsv(vec3 c){ vec4 K = vec4(0.0, -1.0/3.0, 2.0/3.0, -1.0); vec4 p = mix(vec4(c.bg, K.wz), vec4(c.gb, K.xy), step(c.b, c.g)); vec4 q = mix(vec4(p.xyw, c.r), vec4(c.r, p.yzx), step(p.x, c.r));
      float d = q.x - min(q.w, q.y); return vec3(abs(q.z + (q.w - q.y) / (6.0 * d + 1.0e-10)), d / (q.x + 1.0e-10), q.x); }
    vec3 hsv2rgb(vec3 c){ vec3 p = abs(fract(c.xxx + vec3(1.0, 2.0/3.0, 1.0/3.0)) * 6.0 - 3.0); return c.z * mix(vec3(1.0), clamp(p - 1.0, 0.0, 1.0), c.y); }
    void main(){
      vec4 c = texture(uTex, vUV);
      if (uKey.x > 0.0 && c.a > 0.004) {
        vec3 s = c.rgb / c.a; float gd = s.g - max(s.r, s.b);
        float k = 1.0 - smoothstep(uKey.y, uKey.z, gd);
        s.g = mix(s.g, min(s.g, max(s.r, s.b)), uKey.w * smoothstep(uKey.y * 0.5, uKey.y, gd));
        c = vec4(s, 1.0) * (c.a * k);
      }
      if (uHairC.x > 0.0 && c.a > 0.004) {   // 髪の色: 線（とても暗い所）と ハイライト（明るい所）を 避けて、地の色と 影だけ 変える。もとの色の 明るさで 見分ける
        vec3 s = c.rgb / c.a; float l = dot(s, vec3(0.299, 0.587, 0.114));
        float w = uHairC.x * smoothstep(uHairT.x, uHairT.y, l) * (1.0 - (1.0 - uHairHi) * smoothstep(uHairT.z, uHairT.w, l));
        vec3 h = rgb2hsv(s); h.x = fract(h.x + uHairC.y); h.y = clamp(h.y * uHairC.z, 0.0, 1.0); h.z = clamp(h.z * uHairC.w, 0.0, 1.0);
        c.rgb = mix(s, hsv2rgb(h), w) * c.a;
      }
      if (uRed.z > 0.0) {   // 顔が 下から 赤く 染まる（実験 28。演技「激怒」）: その絵の 上下（vUV.y）で、uRed.x より 下を 赤くする。uRed = 境目, なだらかさ, 濃さ
        float f = uRed.z * smoothstep(uRed.x - uRed.y, uRed.x + uRed.y, vUV.y);
        c.rgb = mix(c.rgb, c.rgb * vec3(1.0, 0.56, 0.52), f);
      }
      c.rgb *= uTint;
      if (uMode == 2) { o = vec4(c.a * uAlpha); return; }
      float f = 1.0;
      vec4 m = texture(uMask, vScr);
      if (dot(uSel1, vec4(1.0)) > 0.5) f *= dot(m, uSel1);
      if (dot(uSel2, vec4(1.0)) > 0.5) f *= dot(m, uSel2);
      c *= uAlpha * f;
      if (uMode == 1) o = vec4(vec3(1.0 - c.a) + c.rgb, 1.0); else o = c;
    }`));
  gl.bindAttribLocation(p, 0, 'aPos');
  gl.bindAttribLocation(p, 1, 'aUV');
  gl.linkProgram(p);
  if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p));
  return p;
})();
gl.useProgram(prog);
const U = {};
for (const n of ['uView', 'uTex', 'uMask', 'uAlpha', 'uMode', 'uSel1', 'uSel2', 'uTint', 'uHairC', 'uHairT', 'uHairHi', 'uRed', 'uKey']) U[n] = gl.getUniformLocation(prog, n);
gl.uniform3f(U.uTint, 1, 1, 1);
gl.uniform4f(U.uKey, 0, 0, 0, 0);   // 緑を 抜く（実験 50）: ふだんは 効き 0（何もしない = 前と同じ絵）。動画を 描く 間だけ 入れる
gl.uniform4f(U.uHairC, 0, 0, 1, 1);   // 髪の色: ふだんは 効き 0（何もしない = 前と同じ絵）。髪のレイヤーを 描くときだけ 入れる（下の HAIRC）
gl.uniform1i(U.uTex, 0);
gl.uniform1i(U.uMask, 1);
gl.enable(gl.BLEND);
gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

function makeTexture(source) {
  const t = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, t);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  gl.generateMipmap(gl.TEXTURE_2D);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
  return t;
}
const WHITE = (() => { const c = document.createElement('canvas'); c.width = c.height = 2; const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 2, 2); return makeTexture(c); })();

// 頂点を毎フレーム書き換えるメッシュ
function makeMesh(pos, uv, idx) {
  const vao = gl.createVertexArray();
  gl.bindVertexArray(vao);
  const pb = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, pb);
  gl.bufferData(gl.ARRAY_BUFFER, pos, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  const ub = gl.createBuffer();
  gl.bindBuffer(gl.ARRAY_BUFFER, ub);
  gl.bufferData(gl.ARRAY_BUFFER, uv, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(1);
  gl.vertexAttribPointer(1, 2, gl.FLOAT, false, 0, 0);
  const ib = gl.createBuffer();
  gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, ib);
  gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, idx, gl.DYNAMIC_DRAW);
  return { vao, pb, ub, ib, pos, uv, count: idx.length };
}
function uploadPos(m) { gl.bindBuffer(gl.ARRAY_BUFFER, m.pb); gl.bufferSubData(gl.ARRAY_BUFFER, 0, m.pos); }
function gridMesh(L, cell) {
  const nx = Math.max(2, Math.ceil(L.w / cell)), ny = Math.max(2, Math.ceil(L.h / cell));
  const n = (nx + 1) * (ny + 1);
  const rest = new Float32Array(n * 2), uv = new Float32Array(n * 2), idx = [];
  for (let j = 0, k = 0; j <= ny; j++) {
    for (let i = 0; i <= nx; i++, k++) {
      rest[k * 2] = L.x + (L.w * i) / nx; rest[k * 2 + 1] = L.y + (L.h * j) / ny;
      uv[k * 2] = i / nx; uv[k * 2 + 1] = j / ny;
      if (i < nx && j < ny) idx.push(k, k + 1, k + nx + 1, k + 1, k + nx + 2, k + nx + 1);
    }
  }
  const m = makeMesh(new Float32Array(n * 2), uv, new Uint16Array(idx));
  m.rest = rest; m.n = n;
  return m;
}
// 短冊や四角を毎フレーム作り直す用（口）
function stripMesh(maxVerts) {
  const m = makeMesh(new Float32Array(maxVerts * 2), new Float32Array(maxVerts * 2), new Uint16Array(maxVerts * 3));
  m.idx = new Uint16Array(maxVerts * 3);
  return m;
}
function uploadAll(m, nv, ni) {
  gl.bindBuffer(gl.ARRAY_BUFFER, m.pb); gl.bufferSubData(gl.ARRAY_BUFFER, 0, m.pos, 0, nv * 2);
  gl.bindBuffer(gl.ARRAY_BUFFER, m.ub); gl.bufferSubData(gl.ARRAY_BUFFER, 0, m.uv, 0, nv * 2);
  gl.bindVertexArray(m.vao);
  gl.bufferSubData(gl.ELEMENT_ARRAY_BUFFER, 0, m.idx, 0, ni);
  m.count = ni;
}

// ---- 頭の立体と姿勢 --------------------------------------------------------
// 顔の各点に奥行き z（画面手前が +）を持たせ、首の軸まわりに
// 本当に 3D 回転させてから正面へ投影する:  x' = x cosθ + z sinθ
// 奥行きの目安は（顔の半幅を R として）目 0.75R・眉 0.94R・鼻 1.2R・口 0.88R・あご先 0.74R。
// 奥行きが違うので、鼻＞眉＞目≒口＞あご の順に大きく動く。
const HX = model.curves.face.cx;       // 顔の中心線（回転軸の x）
const PY = 820;                        // 上下の回転軸の高さ = 目・耳の高さ（ここを軸にすると、上でも下でも顔が縮む）
const FACE_TOP = model.curves.face.y0, FACE_H = model.curves.face.R.length;
const PIV = [1500, 1140];              // かしげの回転中心
// model.json の headDrop（モデルの画素。書かなければ 0 = 前と同じ。URL の headDrop= で試せる）: 頭（顔・髪・耳・髪飾り）の全体を、体に対して 下げる量。
// えりの無い服にして、首が長く見えるときなどに、首の見える長さを詰める。首の絵の上のほうは、頭に 5 割ほど ついていく（下の端は、体のまま）
const HEAD_DROP = q.has('headDrop') ? +q.get('headDrop') : +model.headDrop || 0;
const pose = { sinY: 0, cosY: 1, sinP: 0, cosP: 1, sr: 0, cr: 1, ox: 0, oy: 0, down: 0, hsx: 1, hsy: 1 };
const body = { breath: 0, sway: 0, roll: 0, act: 0, tw: 0, sh: 0, sv: 0, sx: null, rv: 0, rx: null, tv: 0, hb: 0, turn: 0, tnx: null, tnv: 0, shL: 0, shR: 0, shs: null };
const FACE_ROWS = model.curves.face, R0 = Math.max(...FACE_ROWS.R);
const knots = (pts) => (y) => {         // なめらかな折れ線
  if (y <= pts[0][0]) return pts[0][1];
  for (let i = 1; i < pts.length; i++) if (y <= pts[i][0]) return lerp(pts[i - 1][1], pts[i][1], sstep(pts[i - 1][0], pts[i][0], y));
  return pts[pts.length - 1][1];
};
// 顔の面の変形。Live2D のワープデフォーマと同じ考え方で、面全体を「なめらかな 1 つの変形」として動かす。
// ある高さ y の断面を「半幅 R、中心の奥行き Zc、端の奥行き Z0」で表し、横向きのずれを次の和にする:
//   (1) 奥行きによるずれ   z(u)·sinθ      z(u) = Z0 + (Zc - Z0)·(1 - |u|^1.5)   u = (x - 中心)/R
//   (2) 手前側の端の引っ込み  R·(1 - cosθ)   手前の端で最大、奥の端で 0
// 奥の端はほぼ動かず、中央が大きく動くので、奥半分は一様に詰まり、手前半分は伸びる。
// 元の輪郭をなめらかな式で写すだけなので、輪郭の形は崩れない（前の版は行ごとに稜線を解いていて、こぶができた）。
// 顔の端から EDGE_BAND px の帯は伸び縮みさせず端と一緒に動かす（輪郭線の太さを保ち、線と肌のふちをずらさない）
const EDGE_BAND = 44;
// tune.faceDown の調整値（?fdA= などで試せる）。a・b: ほお骨の高さ（745）と、ほほの下（880）の、端の奥行き（R0 の倍率）。
// k: 斜め下で、奥の端を、向きに応じて深くする量（奥の輪郭は、ほほの前の面でできる。R0·sin(左右) の倍率）。g: 斜め下での、奥のほほのふくらみの足し
// s: 左右の向きに対する、k・g の立ち上がりの速さ（小さいほど、少し横を向いただけで効く。目は、少し横を向いただけで、奥の輪郭へ寄るので、
// 向きの sin に比例させると、左右 10〜20°のときに、いちばん余裕が小さくなった）
const FD = { a: q.has('fdA') ? +q.get('fdA') : 0.5, b: q.has('fdB') ? +q.get('fdB') : 0.72, k: q.has('fdK') ? +q.get('fdK') : 0.8, g: q.has('fdG') ? +q.get('fdG') : 0.14, s: q.has('fdS') ? +q.get('fdS') : 0.25 };
let z0pFn = null;
const PCF = q.has('pcf') ? +q.get('pcf') : (+model.pitchChinFlat || 0);   // 実験 51d
const SKIN = {
  R: (y) => { const f = clamp(y - FACE_ROWS.y0, 0, FACE_ROWS.R.length - 1), i = Math.min(Math.floor(f), FACE_ROWS.R.length - 2); return Math.max(lerp(FACE_ROWS.R[i], FACE_ROWS.R[i + 1], f - i) - EDGE_BAND, 6); },
  Zc: knots([[111, 0], [300, 0.8 * R0], [582, 1.02 * R0], [820, 0.98 * R0], [945, 1.15 * R0], [1020, 1.0 * R0], [1167, 0.8 * R0]]),
  Z0: (y) => 0.8 * R0 * Math.pow(clamp((y - 880) / 287, 0, 1), 1.3),   // 頬の高さから下は、あご先へ向かって前に出る（横を向くと、幅を保ったまま向いた側へずれる）
  Z0P: (y) => (z0pFn || (z0pFn = knots([[586, 0], [745, -0.6 * R0], [871, -0.75 * R0], [1019, 0], [1167, PITCH.chinUp * R0]])))(y),
  Z0D: knots([[745, 0], [880, 0.1 * R0], [980, 0.85 * R0], [1167, 0.95 * R0]]),
  // tune.faceDown のときの、下向きの端の奥行き: こめかみから下を、なだらかに深くする（ほお骨のあたりで 0.4〜0.6·R0）。
  // 上の Z0D は、ほお（745〜880）がほとんど動かず、その下（880〜980）だけが 2 倍に伸びるので、下を向くと、顔のいちばん広い所が上に残り、
  // 目（150 画素 下がる）が、あごへ向かって細くなる所まで来て、白目の外の端が、輪郭の外へ出た
  Z0D2: knots([[600, 0], [745, FD.a * R0], [880, FD.b * R0], [980, 0.85 * R0], [1167, 0.95 * R0]]),
  crown: true,
  band: EDGE_BAND, k: 1,
  bulge: (y) => 0.17 + 0.1 * Math.exp(-(((y - 960) / 170) ** 2)),
};
// 髪の殻。前髪は顔と同じように動き、顔の横（もみあげ）へ行くほど奥行きが小さい。
// 後ろ髪は頭の後ろ側（奥行きがマイナス）なので、顔と逆向きに動く。
// 半幅を高さによらず一定にしてあるので、縦に垂れた房は上から下まで同じだけ動く（途中で曲がらない）
const crown = (r) => (y) => (y < 300 ? r * Math.sqrt(Math.max(0.04, 1 - ((300 - y) / 262) ** 2)) : r);
// model.json の hatDome（書かなければ、無し = 前と同じ。true か、値を書いた {}。?hatDome=1 で試せる）: 帽子を、丸いドームとして動かす
// （てっぺんほど、頭の回る軸に近く、前のふちほど、手前にある）。前は、帽子の全部が、同じ奥行きの 1 枚の板だった:
//   下を向くと、てっぺんが大きく下がって、前のふちは少ししか下がらず、ドームが平たくつぶれて、ふちの下に、髪が長くのぞいた（上から見えるはずの、帽子の上の面が、見えてこない）。
//   上を向くと、前髪が、ふちの下へ潜った。左右を向くと、前のふちが、その下の前髪より遅れて動いた（帽子が、髪より奥にあるように見えた）。
//   top・brim      下を向いたときの奥行き（R0 の倍率）: 帽子のてっぺん / 前のふち。ふちは、その下の前髪より、少し余分に下がる（帽子が、額にかぶさる）
//   upTop・upBrim  上を向いたときの奥行き。差を小さくしてある（下から見ると、ドームは平たく見えるが、帽子の裏は描けないので、つぶしすぎない）
//   yawTop・yawBrim  左右を向いたときの奥行き。前のふちは、その下の前髪と、ほぼ同じだけ動く
//   at             前のふちの高さ（帽子の絵の高さに対する割合。上の端が 0）。p: てっぺんからふちへの、奥行きの立ち上がり（大きいほど、てっぺんの近くで急に深くなる）
// model.json の hatParts（書かなければ、無し = 前と同じ）: 帽子の絵を、重ね順の違う何枚かに分けたモデル（ヘッドホンのバンドは髪の上・カップは横の房の奥、など）。
// どれも同じ面（SHELL.hat）で動かすので、分けた所のつなぎ目は、ずれない。ドームの高さ（y0・h）は、分けた全部を合わせた範囲で決める
// （分けないモデルは、前と同じく、最初の 1 枚の範囲）
const HAT_L = (() => {
  const a = LAYERS.filter((L) => L.path === '頭/帽子');
  if (!Array.isArray(model.hatParts) || a.length < 2) return a[0];
  const b = a.filter((L) => L.name === '帽子' || model.hatParts.includes(L.name));
  if (b.length < 2) return a[0];
  const y0 = Math.min(...b.map((L) => L.y)), y1 = Math.max(...b.map((L) => L.y + L.h));
  return { y: y0, h: y1 - y0 };
})();
const HD = (() => {
  const d = q.has('hatDome') ? (+q.get('hatDome') ? {} : null) : model.hatDome === true ? {} : (model.hatDome || null);
  if (!d || !HAT_L) return null;
  const num = (k, def) => (q.has('hd_' + k) ? +q.get('hd_' + k) : typeof d[k] === 'number' ? d[k] : def);
  const o = { top: num('top', 0.12), brim: num('brim', 1.0), upTop: num('upTop', 0.6), upBrim: num('upBrim', 0.95), yawTop: num('yawTop', 0.3), yawBrim: num('yawBrim', 0.78), p: num('p', 1.8) };
  o.y0 = HAT_L.y; o.h = Math.max(1, HAT_L.h * num('at', 0.75));
  o.f = (y) => 1 - Math.pow(1 - clamp((y - o.y0) / o.h, 0, 1), o.p);   // 0（てっぺん）〜 1（前のふちから下）
  return o;
})();
const zero = () => 0;
const shell = (r, zc, k) => ({ R: crown(r), Zc: (y) => zc * R0 * sstep(40, 420, y), Z0: zero, band: 0, k, bulge: () => 0.1 });
const SHELL = {
  bangs: shell(440, 1.1, 1), side: shell(508, 1.1, 0.2), cap: shell(508, -0.1, 1),
  back1: shell(508, -0.3, 1), back2: shell(508, -0.5, 1), bun: shell(508, -0.25, 1),
  // 房モデル用: 半幅を広く取り、頭頂から前髪・横髪にかけて奥行きが急変しないようにする（横向き時の途中ゆがみを防ぐ）
  // 前の髪（前髪・横髪・前髪下地）は同じ殻を使い、横向きで房どうしがずれてすき間が開かないようにする
  clumpFront: { R: () => 640, Zc: (y) => lerp(0.55, 0.90, sstep(40, 620, y)) * R0, Z0: zero, band: 0, k: 1, bulge: () => 0.08 },
  clumpBack:  { R: () => 680, Zc: (y) => lerp(-0.22, -0.46, sstep(40, 620, y)) * R0, Z0: zero, band: 0, k: 1, bulge: () => 0.08 },
  // 帽子: 上から下まで同じ奥行き・広い半幅（クラゲの傘・垂れの端まで歪まず一体で頭と一緒に動く）
  hat: HD ? { R: () => 960, Zc: (y) => lerp(HD.yawTop, HD.yawBrim, HD.f(y)) * R0, Z0: zero, band: 0, k: 1, bulge: () => 0.05,
    // 上向きと下向きで、奥行きが違う。正面を通るとき、動く速さが急に変わらないように、正面の近く（上下 約 4°）で、なめらかに切り替える
    ZP: (y) => { const f = HD.f(y); return lerp(lerp(HD.top, HD.brim, f), lerp(HD.upTop, HD.upBrim, f), sstep(-0.07, 0.07, pose.sinP)) * R0; } }
    : { R: () => 960, Zc: () => 0.50 * R0, Z0: zero, band: 0, k: 1, bulge: () => 0.05 },
};
// 上下の向きの調整値（?pTop= などで試せる）
//   top: 下向きで頭頂を下げる量（0 にすると頭頂が残り、頭が縦に伸びて見える = 頭のてっぺんが見えてくる）
//   upK / downK: 目・眉・鼻・口が頭の中で上下に滑る量の倍率
//   chinUp: 上向きであご先が上がる量（奥行き、R0 の倍率）
const PITCH = { top: q.has('pTop') ? +q.get('pTop') : 0.0, upK: q.has('pUpK') ? +q.get('pUpK') : 1.3, downK: q.has('pDownK') ? +q.get('pDownK') : 1.35, chinUp: q.has('pChin') ? +q.get('pChin') : 0.35 };
// 斜めを向いたときの、顔の中心線の傾き（tune.headTilt）。
// 前は、左右の位置が、上下の向きによらなかった（左右へ回してから、画面の横軸で上下に回す順）。斜め下では、目・口・あご先が、正面と同じ縦の並びのまま横へ動き、
// 目より、あごと口が先へ出て、あごのしゃくれた顔に見える。
// ねらい（目安の値）: あご先に対する両目の中点は、真横で 0、下を向くと +0.20E 先へ（E = 両目の間隔）、上を向くと −0.12E。
// 頭を、先に上下へ回してから左右へ回す（頭を立体として回す）と、高さ y の点は、奥行きが (y − 支点)·sinP だけ変わり、横へ (y − 支点)·sinP·sinY ずれる。
// 支点は、あご先（あご先は、上下を向いても、ほぼ動かさない。首とのつなぎ目も変わらない）。強さ TILT_K は、目安の大きさに合わせた（剛体の 0.6 倍）
const TILT_K = q.has('tiltK') ? +q.get('tiltK') : 0.6, TILT_Y0 = FACE_TOP + FACE_H - 1;
let tiltT = 0;                           // 今の姿勢の傾き（高さ 1 あたりの、横のずれ）。毎フレーム、姿勢と一緒に決める
const sm = [0, 0];
function surfMap(S, x, y, out) {
  const R = S.R(y), dx = x - HX;
  const u = clamp(dx / R, -1, 1), over = dx - u * R;
  const sY = pose.sinY, as = Math.abs(sY), sg = sY < 0 ? -1 : 1, us = u * sg;   // us: -1 手前の端 … +1 奥の端
  const z0 = S.Z0(y) * S.k * tune.depth;
  let A = (S.Zc(y) - S.Z0(y)) * S.k * tune.depth;
  // 面が折り返さない上限。幅が狭いところ（頭のてっぺん・あご先）では奥行きの差も小さくする。
  // これがないと、てっぺんで中央だけが飛び出して切れ込みになる
  const lim = Math.min((0.8 * R) / (1.5 * Math.max(as, 1e-4)), 1.2 * R);
  if (A > lim) A = lim; else if (A < -lim) A = -lim;
  const bell = 1 - Math.pow(Math.abs(u), 1.5);
  const z = z0 + A * bell;
  const near = Math.pow((1 - us) / 2, 1.5), far = ((1 + us) / 2) ** 2;
  // 上下用の奥行き（輪郭の端だけ別の値。中央は同じ）
  let zP = z, fdG = 0;
  if (S.Z0P) {
    let e = pose.down > 0 && S.Z0D ? S.Z0D(y) : S.Z0P(y);
    if (tune.faceDown > 0 && pose.down > 0 && S.Z0D && S.Z0D2) {   // 下向きで、ほほの輪郭を、目と一緒に下げる（斜め下では、奥のほほを、さらに下げてふくらませる）
      const fw = sstep(600, 760, y) * (1 - sstep(980, 1120, y)) * far, asF = 0.5 * Math.tanh(as / FD.s) / Math.tanh(0.5 / FD.s);
      e = lerp(e, S.Z0D2(y), Math.min(tune.faceDown, 1)) + tune.faceDown * FD.k * R0 * asF * fw;
      fdG = tune.faceDown * FD.g * -pose.sinP * fw * asF;
    }
    e *= tune.depth;
    if (PCF && S === SKIN && R < PCF) {   // 実験 51d: 平らな あご（model.json の pitchChinFlat = 幅の 下限。書かなければ 前と同じ）。あご先で 顔の幅が 急に 0 に なる 絵では、上下用の 奥行きが 数十画素で 落ちて、あごの線だけが 縦に 伸びる
      const Ap = clamp(S.Zc(y) * tune.depth - e, -1.2 * PCF, Math.max(1.2 * PCF, A)); zP = e + Ap * (1 - Math.pow(Math.abs(clamp(dx / PCF, -1, 1)), 1.5));
    } else {
      const Ap = clamp(S.Zc(y) * tune.depth - e, -1.2 * R, Math.max(1.2 * R, A)); zP = e + Ap * bell;
    }
  }
  if (S.ZP) zP = S.ZP(y) * S.k * tune.depth * bell;   // 上下だけ、別の奥行き（帽子のドーム。model.json の hatDome）
  const topW = S.crown ? 1 - sstep(FACE_TOP + 0.06 * FACE_H, FACE_TOP + 0.41 * FACE_H, y) : 0;
  const crownX = sg * as * R0 * topW * 0.2;
  // (3) 奥側の端のふくらみ: 奥を向いた側は頬の丸みが輪郭になるので、少し外へ出る（最大 +0.11R）
  out[0] = HX + u * R + over + z * sY + sg * (R + S.band) * ((1 - pose.cosY) * near + S.bulge(y) * as * far * (1 - topW) + fdG * (1 - topW)) + crownX + tiltT * (y - TILT_Y0);
  out[1] = pitchY(y, zP * pose.cosY);
  if (jawOpen > 0.002 && S === SKIN) out[1] += JAW.px * tune.jaw * jawOpen * sstep(JAW.y0, JAW.y1, y);   // 実験 18-3: あごが下がる（口より下だけ。あご先で いちばん大きい）
}
// ---- 実験 18-3: 口を開けると、あごが 少し 下がる（tune.jaw）----
// jawOpen（0〜1）= いま 口が どれだけ 縦に開いているか（口のキーの重みから。あ = 1・お = 0.85・え = 0.6・い・う = 0.3 ほど）。なめらかに追う。
// 値は URL の jaw_px=（あご先が 下がる画素。口を 開けきったとき）・jaw_y0=（下がりはじめる高さ。顔の高さに対する割合）で試せる
const JAW = { px: q.has('jaw_px') ? +q.get('jaw_px') : 12, y0: FACE_TOP + FACE_H * (q.has('jaw_y0') ? +q.get('jaw_y0') : 0.875), y1: FACE_TOP + FACE_H };
const JAW_W = { a: 1, laugh: 1, o: 0.85, tri: 0.8, square: 0.8, round: 0.7, e: 0.6, small: 0.35, u: 0.32, i: 0.3, grin: 0.2, smug: 0.15 };
let jawOpen = 0;
const MF_SH = q.has('mf_sh') ? +q.get('mf_sh') : 0.4;   // mouthFlat の口: 横を向いたときの、たての線の 傾きを 残す割合（1 = 顔の面のまま・0 = 傾けない）
const GY = { T: +(q.get('gy_t') || 0.4), E: +(q.get('gy_e') || 2.6), wob: +(q.get('gy_wob') || 40), turn: q.has('gy_turn') ? +q.get('gy_turn') : 0.15 };   // turn: 叫んでいる間の、顔の 左右の 可動域（ふだんの 何割か。作者が 4 通りから 選んだ = 1 割半）   // 仰天（実験 26）: 仰天する時刻・叫び終わる時刻・口の わなわなの 速さ（rad/秒）
const GD = { A: +(q.get('gd_a') || 0.3), B: +(q.get('gd_b') || 1.6), E: +(q.get('gd_e') || 3.0), head: +(q.get('gd_head') || 0.6), body: +(q.get('gd_body') || 0.06), turn: q.has('gd_turn') ? +q.get('gd_turn') : 0.15 };   // 激怒（実験 28）: 溜めはじめ・爆発・怒鳴り終わりの秒／頭の 大きくなる量（0.6 = 1.6 倍）・体の 大きくなる量／演技の間の 左右の 可動域
const plateTalk = { k: 0, open: 0 };   // 差し替えの口: k = 喋っている最中か（0〜1）、open = 今の 開き（声の大きさ）
function plateTalkStep(dt) {
  const cry = gkAdd.cry || 0, yell = gkAdd.yell || 0, tS = nowT / 1000, hear = 1 - (gkAdd.mute || 0);   // 演技で 泣いている・叫んでいる間は、声が 無くても 口を 動かす（わーん / わなわな）。hear: 声を 口に 反映する割合（演技の mute で 0 に。ふだんは 1）
  const v = Math.max(clamp(kmVow.vol * 1.25, 0, 1) * hear, cry * (0.62 + 0.38 * Math.sin(tS * 8.5)), yell * (0.8 + 0.12 * Math.sin(tS * GY.wob) + 0.06 * Math.sin(tS * GY.wob * 0.37 + 1))), talking = v > 0.03 || (life.on && life.talk > 0.5);
  plateTalk.k += ((talking ? 1 : 0) - plateTalk.k) * (1 - Math.exp(-dt * (talking ? 18 : 4)));
  // 開き: 声の大きさ × 音ごとの口の開き（あ 1・お 0.8・え 0.6・い 0.3・う 0.22）。声の大きさだけだと、喋っている間 ずっと 開いたままになる
  const vs = kmVow.a + kmVow.i + kmVow.u + kmVow.e + kmVow.o;
  const sh0 = vs > 0.01 ? (kmVow.a + kmVow.o * 0.8 + kmVow.e * 0.6 + kmVow.i * 0.3 + kmVow.u * 0.22) / vs : 1, sh = 1 + (sh0 - 1) * hear;   // 声を 反映しない間は、音ごとの口の開きも 掛けない
  plateTalk.open += (clamp(v * 1.15, 0, 1) * sh - plateTalk.open) * (1 - Math.exp(-dt * 26));
}
function jawStep(dt) {
  let tg = 0;
  if (tune.jaw > 0) {
    if (keyMouth) { for (const nm in JAW_W) tg += (kmT[nm] || 0) * JAW_W[nm]; }
    else tg = cur.mouthOpen;
  }
  tg = clamp(tg, 0, 1);
  jawOpen = dt > 1e-5 ? jawOpen + (tg - jawOpen) * (1 - Math.exp(-dt * 20)) : tg;
}
// 上下の回転。軸は目の高さ。上を向くと手前（奥行き +）は上がり、後ろ（耳）は下がる
function pitchY(y, z1) {
  if (pose.down > 0 && z1 < 0) z1 = 0;                      // 下向きでは、後ろ側は下がったままにしない（耳は動かない）
  const topDrop = pose.down * PITCH.top * FACE_H * (1 - sstep(FACE_TOP, FACE_TOP + 0.3 * FACE_H, y));
  return PY + (y - PY) * pose.cosP - z1 * pose.sinP + topDrop;
}
// 奥行き z が決まっている点の回転
function rotMap(x, y, z, out) {
  const dx = x - HX;
  out[0] = HX + dx * pose.cosY + z * pose.sinY + tiltT * (y - TILT_Y0);
  out[1] = pitchY(y, z * pose.cosY * (pose.sinP > 0 ? PITCH.upK : PITCH.downK));
}
// かしげの回転と、体に乗っている分の移動
function headPose(out) {
  const rx = (out[0] - PIV[0]) * pose.hsx, ry = (out[1] - PIV[1]) * pose.hsy;   // hsx・hsy: 頭の伸び縮み（カートゥーン度。ふだんは 1）
  out[0] = PIV[0] + rx * pose.cr - ry * pose.sr + pose.ox;
  out[1] = PIV[1] + rx * pose.sr + ry * pose.cr + pose.oy;
}
// 体。下端（腰）を支点に、絵を歪ませず穏やかな剛体回転と呼吸の上下だけで自然に動かす
const BODY_BOTTOM = model.yMax;
// ---- 体のひねり（tune.bodyTwist。0 で前と同じ）----
// 体を、首を通る たての軸のまわりに、少し回す（body.turn。ラジアン。＋ で、画面の右を向く）。絵を 斜めにずらすのではなく、
// 体の前の面を「丸い胴」と見て、点ごとに奥行き z を決めて、回す:
//   胸のまん中が いちばん手前（zc）。左右の端（rx）は、軸と同じ奥行き。えりの高さ（y0）では浅く（z0）、胸（y1）へ下りるほど深い
//   えりの高さでは、**首を囲む輪**として、首のそば（軸から rn まで）だけが手前。その外（えりの左右・肩の上）は、軸と同じ奥行き。
//   （えりの高さも、胸と同じ広い面にすると、えりが、首ごと 横へ平行に動く。首の付け根だけが引っぱられて、首が斜めにねじれ、
//     あごの横から、首の端が のぞいた。ひねり 0.8 = 24 度で、作者に言われた）
//   → 回すと、胸のまん中（ファスナー）が 向いた側へ寄り、向いた側の半分は詰まり、反対の側は広がる
//   → 手前へ出た肩は 少し大きく・低く、奥へ行った肩は 小さく・高く（遠近。persp。py の高さを中心に）
//   → 腰に近いほど、回る量が小さい（fade。上だけが回るので、ひねって見える）
// 面より手前にある物（ヘッドホン・ファスナーの引き手）は、dz だけ余分に動く（パーツごとの奥行きの差）。
// 頭の支点（zk = head）と、首（上 neck → 付け根 nb。ny0 → ny1 で移る）は、軸の上にある物として、ほとんど動かさない。
// **首の絵は、えりの下まで、同じ太さの柱になっていること**（えりが、首の上を横へ動く。チワは partsgen/tools/bodypatch.py の neck で作り直した）。
// えりの裏（首の後ろ。zk = back）も、軸の上。えりの内側のふちが、首の端より外へ出たとき、そのすき間から見える（char.json の neck_back_wide で、左右へ広げておく）。
// nb・nw は、首の絵を作り直せないキャラ用（付け根を、えりに少しついていかせる・ひねっている間だけ えりの下で広げる。0 で無し）
// 面の形は、放物線（1 − u²）。だ円（√(1 − u²)）にすると、端で傾きが限りなく大きくなり、奥の端の網が 折り返す
// nky・nkx0・nkx1（書かなければ、無し = 前と同じ）: えりの無い服で、首の付け根（肩へ広がる所の肌と、その輪郭線）が、体の絵に入っているとき。
// 首のそば（軸から nkx0 まで）では、胸の広い面へ移りはじめる高さを、y0 から nky（丸首の えりぐりの下）まで下げる（nkx1 より外は、y0 のまま）。
// 下げないと、付け根の輪郭線が、えりぐりより上でも、胸の面のぶん 横へ動いて、首の柱の輪郭線と、つなぎ目で ずれる（線が切れて見える）。
// rn も、首の半分の幅ほどにする（首の端で、輪の奥行きが 0 になる）。cell: 体の絵を動かす網の目（画素。既定 60）。rn を狭くしたら、細かくする
// （網の目が粗いと、首のそばの 奥行きの急な変化を、まっすぐな線で つないでしまい、首の端の輪郭線が、7 画素ほど 横へ ずれた）
const BTW = Object.assign({ cx: 1500, rx: 900, zc: 300, z0: 110, rn: 190, y0: 1250, y1: 1750, persp: 0.25, py: 1150, head: 0, neck: 0, nb: 0.12, nw: 0, ny0: 1130, ny1: 1215, back: 0, rear: -0.5, fade: 0.55, nky: 0, nkx0: 170, nkx1: 260, cell: 60 }, model.bodyTwist || {});
for (const k of Object.keys(BTW)) if (q.has('bt_' + k)) BTW[k] = +q.get('bt_' + k);   // 確認用: URL の bt_zc=… などで、書き出さずに試す
let bodyPz = 1;   // いま計算した点の、遠近の倍率（体に付く固い物が使う）
// 肩の「受け」（tune.shoulder。0 で、無し = 前と同じ）。体は 1 つの塊として動く（上下・かしげ）。肩は、その動きに、左右 別々の ばねで、
// 少し遅れて ついていく（行き着く姿勢は、同じ。動きの途中だけ、肩が遅れる = 重さがあるように見える）。
//   跳ねる → 肩は 少し遅れて上がり、下りるときも 少し遅れる（hop）／ うなずく → 肩が わずかに上がる（nod）／ かしげる → 上がる側の肩が 遅れて上がる（roll）
//   ほかに、かしげた側の肩を 少し上げる（tilt。画素/度。これだけは、止めた姿勢も変わる。− で、逆の肩）・息を吸うと 肩が上がる（breath）
// 効くのは、首から離れた所だけ（軸から x0 までは 0、x1 より外は 全部。高さ y0 より上は 全部、y1 より下は 0）。
// 首・ファスナー・ヘッドホンのカップのまん中（軸から 約 255）は、動かさない（カップは、自分のまん中の動きだけを写すので、ぐらつかない）
const SHO = Object.assign({ x0: 330, x1: 700, y0: 1600, y1: 2200, hop: 0.3, nod: 0.5, roll: 0.8, r: 550, f: 2.4, d: 1, lag: 6, tilt: 0.3, max: 4, breath: 1.2 }, model.shoulder || {});
for (const k of Object.keys(SHO)) if (q.has('sho_' + k)) SHO[k] = +q.get('sho_' + k);   // 確認用: URL の sho_tilt=… などで、書き出さずに試す
function bodyT(x, y, out, dz = 0, zk = 1) {
  bodyPz = 1;
  const x0 = x, y0 = y;
  if (body.turn) {
    const a = body.turn * lerp(BTW.fade, 1, clamp((BODY_BOTTOM - y) / (BODY_BOTTOM - BTW.y0), 0, 1)), sn = Math.sin(a), cs = Math.cos(a);
    const dx0 = x - BTW.cx, u = clamp(dx0 / BTW.rx, -1, 1);
    const v = Math.min(Math.abs(dx0) / BTW.rn, 1), ring = (1 - v * v) * (1 - v * v);   // 首を囲む輪（端で、なめらかに 0 になる）
    const yb = BTW.nky ? lerp(BTW.nky, BTW.y0, sstep(BTW.nkx0, BTW.nkx1, Math.abs(dx0))) : BTW.y0;   // 胸の面へ移りはじめる高さ（首のそばだけ、下げる）
    const z = lerp(BTW.z0 * ring, BTW.zc * (1 - u * u), sstep(yb, BTW.y1, y)) * zk + dz;
    const pz = 1 + BTW.persp * (z * cs - dx0 * sn - z) / 1000;   // 回して 手前へ来たぶん、大きく
    bodyPz = pz;
    x = BTW.cx + (dx0 * cs + z * sn) * pz;
    y = BTW.py + (y - BTW.py) * pz;
  }
  const k = clamp((BODY_BOTTOM - y) / 1200, 0, 1.3);
  const dx = x - 1500, dy = y - BODY_BOTTOM;
  const cr = Math.cos(body.roll), sr = Math.sin(body.roll);
  // 体の左右ひねり歪み（tw）や強い斜めシアーは入れず、ごく軽い平行追従＋剛体回転＋呼吸の上下のみ
  // ※ body.sway 自体は stepPhys のアクセサリー揺れ駆動のため維持する
  const sx = body.sway * 0.18 * Math.min(k, 1);
  out[0] = 1500 + dx * (1 + (body.sqx || 0) * Math.min(k, 1)) * cr - dy * sr + sx + dx * 0.003 * body.breath * k;   // sqx: 体の幅の伸び縮み（カートゥーン度。ふだんは 0）
  out[1] = BODY_BOTTOM + dx * sr + dy * cr - body.breath * 6 * k - (body.act + (body.life || 0)) * Math.min(k, 1) - body.sh * Math.min(Math.abs(dx) / 600, 1.0) * Math.min(k, 1) * 0.5;
  if (body.shL || body.shR) {   // 肩の受け: 首から離れた所（肩）だけ、左右 別々に 上下する
    const w = sstep(SHO.x0, SHO.x1, Math.abs(x0 - BTW.cx)) * (1 - sstep(SHO.y0, SHO.y1, y0));
    if (w > 0) out[1] -= (x0 < BTW.cx ? body.shL : body.shR) * w;
  }
}

// 目・眉・口・鼻などの「パーツ」。絵は曲げない。基準点を 3D 回転で動かし、形には、向きに応じた縮みだけを掛ける。
//   z    基準点の奥行き。数値なら固定、面 S を渡すとその面の上の位置になる
//   zx   横向きのときの幅の変わり方。幅の倍率 = cosθ ∓ zx·sinθ（奥側で縮み、手前側で広がる）
// 目安（約 41°）: 目 手前 ×1.05・奥 ×0.59 → zx 0.35 / 眉 ×1.19・×0.55 → zx 0.5 / 口 ×0.7 → zx 0
//   opt.lead  横向きで、基準点を余分にずらす割合（奥行きを lead 倍ぶん深く見せる。tune.solid が掛かる）
//   opt.asym  横向きで、基準点より奥の側を詰め、手前の側を伸ばす強さ。opt.aw は、その切り替わりの幅(px)
//             （丸い面に乗った物は、向いた側の半分が詰まって見える。左右の上限が小さくても立体に見えるよう、実際より強めに掛ける）
//   opt.fit   [上向き, 下向き] の「上下の動きだけの奥行き」。tune.faceFit の割合で、z の代わりに使う（鼻と口。目の zPitch と同じ式）。
//             z のままだと、鼻（1.25）と口（0.92）は、目（0.75）より深いうえに倍率（upK・downK）も掛かり、目の 1.6〜2.2 倍 上下に滑る。
//             上限が 5°のころは「立体に見える」味付けだったが、上 16°・下 28°まで広げると、上向きで鼻が目の高さへ上がり、下向きで鼻が口に重なる。
//             斜めでは、左右のずれ（鼻は、奥の目の下まで行く）と重なって、鼻が目や口にぶつかる（顔が崩れて見える）。
//             目安: 下 26〜30°で、目〜口の間隔は 0.87〜0.89 倍（= 向きの cos。目と一緒に動く）、目〜鼻は 0.54〜0.6 倍。
//             鼻も口も、目より下へは滑らない。ここでは、目と同じ奥行き（間隔が cos で詰まるだけ）にする
const FIT_Z = 0.75 * R0;                 // 目の「上下の動き」の奥行き（makeEye の zPitch と同じ値）
//   opt.round 口の乗っている面の、左右の丸みの半径(px)。tune.mouthFit の割合で、asym の代わりに使う（口）。
//             asym は、基準点を境に、手前の側を伸ばし、奥の側を詰める。左右の上限が 14°のころに「立体に見える」よう、実際より強くした味付けで、
//             30°では、手前の半分が奥の半分の 3 倍になる（口角は、どちらも手前へずれ、口のまん中だけが残る）。笑った口は、底が奥へ寄って
//             奥の口角だけが跳ね上がり、開いた口は、底が向いた側へ突き出て、あごがしゃくれた人の口に見える。
//             丸い面に乗った物の、実際のずれは sinθ × (基準点からの距離)² ÷ (2 × 丸みの半径)。口の幅では、30°でも、手前の半分は奥の半分の 1.2 倍ほど。
//             ねらい: 左右 20°前後でも、口は、ほぼ左右対称のまま、位置が動いて幅が詰まるだけ
const MOUTH_ROUND = (q.has('mRound') ? +q.get('mRound') : 0.75) * R0;
//   opt.xz    目と眉を、左右にだけ余分に動かす奥行き(px)。tune.eyeFit の割合で足す。
//   opt.leadFit  口を余分にずらす割合（lead）の、目安に合わせた値。tune.mouthFit の割合で、lead から切り替わる。
//             目安の値（左右いっぱい。正面からのずれ ÷ 両目の間隔 E。向いた側が +）:
//               両目の中点 +0.506、あご先 +0.507（差 0）、口 +0.610（目より +0.104 先）、鼻 +0.821（+0.315 先）。目のずれを 1 とすると、口 1.20・鼻 1.62・あご先 1.00。
//             前のモデル（kurage02。30°）は、口 1.65・鼻 2.11・あご先 1.24: あご・口・鼻が、目より先へ出すぎ（= 目が遅れている）。
//             頭の輪郭を基準にすると、鼻とあご先は目安どおりで、目と眉が 0.074R（29 画素）遅れ、口が 0.033R（13 画素）出すぎ。
//             そこで、目と眉を xz ぶん先へ動かして、あご先の真上に置き、口は lead を小さくして、あご先より 0.078E（30°のとき）だけ先に置く
const EYE_XZ = (q.has('eyeXz') ? +q.get('eyeXz') : 0.154) * R0, MOUTH_LEAD_FIT = q.has('mLead') ? +q.get('mLead') : 0.077;
function makeGroup(ax, ay, z, zx, zPitch, opt) {
  const g = { ax, ay, p: [0, 0], sx: 1, sy: 1, sh: 0, A: 0, Q: 0, qk: 0, ql: 0, aw: (opt && opt.aw) || 1, px: opt && typeof opt.px === 'number' ? opt.px : ax };
  const side = ax < HX - 20 ? -1 : ax > HX + 20 ? 1 : 0;
  g.update = () => {
    if (typeof z === 'number') {
      rotMap(ax, ay, z * tune.depth, g.p);
      // 余分なずれは左右だけ（上下の動きは変えない）。口は、tune.mouthFit で、目安の位置（opt.leadFit）へ寄せる
      if (opt && opt.lead) g.p[0] += z * tune.depth * (typeof opt.leadFit === 'number' ? lerp(opt.lead, opt.leadFit, clamp(tune.mouthFit, 0, 1)) : opt.lead) * tune.solid * pose.sinY;
      if (opt && opt.xz && tune.eyeFit > 0) g.p[0] += opt.xz * tune.eyeFit * tune.depth * pose.sinY;   // 目と眉を、あご先に合わせて、左右にだけ余分に動かす
    }
    else surfMap(z, ax, ay, g.p);
    if (zPitch) g.p[1] = pitchY(ay, zPitch * tune.depth * pose.cosY * (pose.sinP > 0 ? 1 : PITCH.downK));   // 上下だけ別の奥行きで動かす
    if (opt && opt.fit && tune.faceFit > 0) g.p[1] = lerp(g.p[1], pitchY(ay, opt.fit[pose.sinP > 0 ? 0 : 1] * tune.depth * pose.cosY * (pose.sinP > 0 ? 1 : PITCH.downK)), Math.min(tune.faceFit, 1));
    g.sx = Math.max(0.35, pose.cosY - zx * side * pose.sinY);
    g.sy = pose.cosP;
    if (opt && opt.mouthPitch) {   // 口: 下向きで小さく（tune.mouthDownSize）、上下の向きで曲げる（tune.mouthPitchBend。口の半幅 opt.hw の割合）
      const ms = Math.max(0.5, 1 - tune.mouthDownSize * Math.max(0, -pose.sinP));
      g.sx *= ms; g.sy *= ms;
      g.mb = tune.mouthPitchBend * pose.sinP * opt.mouthPitch;
    }
    g.sh = 0.25 * pose.sinY * pose.sinP;   // 斜めを向いたとき、パーツの並びがほんの少し傾く
    g.A = opt && opt.asym ? clamp(opt.asym * tune.solid * pose.sinY, -0.7 * g.sx, 0.7 * g.sx) : 0;
    if (opt && typeof opt.pxR === 'number') g.px = pose.sinY > 0 ? opt.pxR : opt.px;   // 右を向くときだけ、別の軸（鼻の model.noseAxis = [左, 右]）
    // 顔の丸みのぶんのずれ（opt.round）。ql より外は、傾きを変えずにまっすぐ延ばす（面が折り返さない）
    g.qk = opt && opt.round ? clamp(tune.mouthFit, 0, 1) : 0;
    g.Q = g.qk > 0 ? tune.solid * pose.sinY / (2 * opt.round) : 0;
    g.ql = 0.3 * g.sx / Math.max(Math.abs(g.Q), 1e-9);
  };
  g.apply = (x, y, out) => {
    const lx = x - ax, ly = y - ay;
    let bx = 0;
    if (g.A) { const la = x - g.px; bx = g.A * la * la / Math.sqrt(la * la + g.aw * g.aw); }
    if (g.qk > 0) { const la = Math.abs(x - g.px), l2 = Math.min(la, g.ql); bx = lerp(bx, g.Q * l2 * (2 * la - l2), g.qk); }
    const ps = g.pop || 1;   // 一瞬だけ大きくする（カートゥーン度。ふだんは 1）
    out[0] = g.p[0] + g.sx * ps * lx - bx + tiltT * ly;   // パーツの中も、頭の全体と同じだけ傾ける（基準点だけ動かすと、目や口が、まわりの肌とずれる）
    out[1] = g.p[1] + g.sh * lx + g.sy * ps * ly;
    if (g.mb) { const u = lx / opt.mouthPitch; out[1] += g.mb * u * u; }   // 口角ほど上下へ（下向き: sinP < 0 で上へ。g.mb は、口の半幅を掛けた画素）
    headPose(out);
  };
  return g;
}

// ---- 目 --------------------------------------------------------------------
// 目パチの絵を切り替える開き: [開いた目のパーツ, 目コマ2, 目コマ3, 目コマ4, 閉じ目]
const EYE_KEYS = [0.86, 0.68, 0.48, 0.22, 0];
function makeEye(c) {
  const n = c.U.length;
  const e = { xa: c.xa, xb: c.xb, n, U: Float32Array.from(c.U), L: Float32Array.from(c.L),
    Ut: new Float32Array(n), Lt: new Float32Array(n), Cc: new Float32Array(n), Cs: new Float32Array(n),
    open: 1, smile: 0, gx: 0, gy: 0 };
  const yT = Math.min(...c.U), yB = Math.max(...c.L), H = yB - yT;
  const y0 = (c.U[0] + c.L[0]) / 2, y1 = (c.U[n - 1] + c.L[n - 1]) / 2;
  // 閉じたときの線。u は目頭〜目尻を -1..1 とした位置（外側へ少しはみ出してもよい）
  // 清書した閉じ目（閉じ目R/L・笑い目R/L）があるモデルは、その絵の帯の位置を、閉じたときの線にする（開いた目のまつげが、その絵へ向かって下りる）
  const isR = c === model.curves.eyeR, bc = byName[isR ? '閉じ目R' : '閉じ目L'], bs = byName[isR ? '笑い目R' : '笑い目L'];
  const closedY = (u, smile) => {
    const base = lerp(y0, y1, (u + 1) / 2), arch = 1 - u * u;
    if (bc) {
      const yc = bc.y + bc.h * (0.36 + 0.3 * arch);   // 帯そのもの（端 0.15・まん中 0.75）より平らにする。途中で両端が立って見えないように
      const ys = bs ? bs.y + bs.h * (0.95 - 0.8 * arch) : base + H * (0.28 - 0.26 * arch);
      return lerp(yc, ys, smile);
    }
    return base + H * lerp(0.30 + 0.10 * arch,    // 閉じ目: 下まぶたの近くで浅くたるむ弧（∪）。目安の位置に合わせた
      0.28 - 0.26 * arch, smile);                 // 笑い目: 上へふくらむ弧（∩）
  };
  for (let i = 0; i < n; i++) { const u = (i / (n - 1)) * 2 - 1; e.Cc[i] = closedY(u, 0); e.Cs[i] = closedY(u, 1); }
  const lash = c.lash, xm = (c.xa + c.xb) / 2, xh = (c.xb - c.xa) / 2;
  // アイライン・まつげ用のずれ。線の下のふちが、閉じたときの線にぴったり乗るように動かす
  e.lineDy = (x) => {
    // 清書した閉じ目があるモデル: まつげを、上まぶたのなめらかな曲線（白目の上のふち）と同じだけ下ろす。目の幅の外（目尻のはね・目頭へ下がるまつげ）は、
    // 端の列と同じだけ動かす。まつげの下のふちは、はねや切り口でガタつくので、それを基準にすると、列ごとにずれ方が変わって塊になる
    if (bc) { const j = clamp(Math.round(x - e.xa), 0, n - 1); return e.Ut[j] - e.U[j]; }
    const i = clamp(Math.round(x - lash.xa), 0, lash.Y.length - 1);
    return (closedY(clamp((x - xm) / xh, -1.45, 1.45), e.smile) - lash.Y[i]) * (1 - e.open);
  };
  e.H = H;
  e.hasClosed = !!byName[c === model.curves.eyeR ? '閉じ目R' : '閉じ目L'];
  e.hasSmile = !!byName[c === model.curves.eyeR ? '笑い目R' : '笑い目L'];
  e.hasFrames = e.hasClosed && [2, 3, 4].every((k) => !!byName['目コマ' + k + (c === model.curves.eyeR ? 'R' : 'L')]);
  e.fw = new Float32Array(EYE_KEYS.length); e.ob = 1; e.nw = 0;
  e.hasNarrow = e.hasFrames && !!byName['目コマ6' + (c === model.curves.eyeR ? 'R' : 'L')];
  // 差分シートのあるモデルは、「にこ」と「笑顔」を別の顔にする（どちらも同じ「笑って閉じた目 + 口角」だと、同じ表情に見える）。
  // にこ = 笑って細めた目（開いたまま）+ 閉じた口。笑顔 = 笑って閉じた目 + 開いた口（口のコマがあるモデル）
  if (e.hasNarrow) EXPR['にこ'] = { eyeNarrow: 1, mouthForm: 0.2 };
  if (e.hasFrames && byName['口コマ2']) EXPR['笑顔'] = { eyeSmile: 1, eyeMul: 0, mouthOpen: 0.62, browY: 0.25 };
  e.cb = 0;
  e.group = makeGroup(c.iris[0], c.iris[1], 0.65 * R0, 0.55, 0.75 * R0, { xz: EYE_XZ });
  e.cx = c.iris[0]; e.cy = c.iris[1];
  // まつげの張り出し: 横を向くと、奥側の目は幅が縮む（顔の面に貼り付いた絵として縮む）。まつげは顔の面から立っている毛なので、
  // 目尻より外のまつげ（はね）は縮めず、もとの長さのまま外へ出す。顔の輪郭の線を越えて、外へはみ出して見える（手描きの絵と同じ）。
  // 白目と瞳には使わない（輪郭の外へ出ると変）。強さは tune.lash（0 で無し）
  e.side = c.iris[0] < HX ? -1 : 1;
  e.lashX = (x) => {
    if (!tune.lash) return x;
    const far = clamp(e.side * pose.sinY, 0, 1);
    if (far <= 0) return x;
    const corner = e.side < 0 ? e.xa + 0.12 * n : e.xa + 0.88 * n, d = (x - corner) * e.side;   // 目尻の少し内側から外
    if (d <= 0) return x;
    const k = lerp(1, 1 / Math.max(e.group.sx, 0.35), Math.min(tune.lash, 1.5) * sstep(0, 0.25, far));
    return corner + e.side * d * k;
  };
  // 瞳のぷるん。jx・jy は位置のゆれ(px。ばね)。px・py はまばたきのあとの伸び縮み（横・縦。0 が元の大きさ）、sh はうるみのゆらめき
  e.jig = { jx: 0, jy: 0, vx: 0, vy: 0, pgx: 0, pgy: 0, armed: false, t0: -9, px: 0, py: 0, sh: 0 };
  // 瞳の中のふくらみ（レンズ）の範囲。瞳の絵より少し広い だ円
  { const b = byName[c === model.curves.eyeR ? '瞳ベースR' : '瞳ベースL']; e.lrx = (b ? b.w / 2 : 78) * 1.12; e.lry = (b ? b.h / 2 : 78) * 1.12; }
  e.update = (open, smile, gx, gy) => {
    e.open = open; e.smile = smile; e.gx = gx; e.gy = gy;
    // 下まぶたは閉じきる直前まで動かさない（半目で瞳が下から削れないように）。笑い目のときは頬に押されて早めに上がる
    const o1 = Math.min(1, open * 3);
    e.lowOpen = o1;
    e.close = 1 - Math.min(open, 1);
    // 清書した閉じ目（閉じ目R/L・笑い目R/L）があるモデルは、閉じきる直前に、開いた目のパーツをそれと入れ替える。
    // 開いた目のまつげを変形するだけでは、目頭へ下がる長いまつげが塊になり、はねが太いまま残る（ねらいの、1 本の帯にならない）
    e.cb = e.hasClosed ? 1 - sstep(0.04, 0.12, open) : 0;
    // 差分シートの途中のコマ（目コマ2〜4。開きの 7 割・半分・2 割の絵）があるモデルは、まばたきを、アニメの目パチのように、
    // 描かれた絵を順に見せて作る（開いた目 → コマ 2 → 3 → 4 → 閉じた目）。となりの絵へは、短く重ねて切り替える
    // （片方が消えきる前に、もう片方を出しきる。両方を半透明にすると、下の肌が透ける。重ねる区間は短くして、止めたときは、ほぼいつも 1 枚の絵にする）。
    if (e.hasFrames) {
      const K = EYE_KEYS, o = Math.min(open, 1), W = e.fw;
      W.fill(0);
      if (o >= K[0]) W[0] = 1;
      else if (o <= 0) W[K.length - 1] = 1;
      else for (let i = 0; i < K.length - 1; i++) if (o <= K[i] && o >= K[i + 1]) {
        const t = (K[i] - o) / (K[i] - K[i + 1]);
        W[i] = 1 - sstep(0.5, 0.62, t); W[i + 1] = sstep(0.38, 0.5, t); break;   // 区間のまん中の 2 割ほどで切り替える。ほかは 1 枚の絵だけ
      }
      // 笑って細めた目（目コマ6。表情の eyeNarrow）: 目を開けているあいだだけ見せる。まばたきで閉じるときは、ふつうのコマへ戻る
      e.nw = e.hasNarrow ? clamp(ex.eyeNarrow || 0, 0, 1) * sstep(0.4, 0.6, o) : 0;
      if (e.nw > 0) { const r = 1 - sstep(0.5, 1, e.nw); for (let i = 0; i < W.length; i++) W[i] *= r; }
      e.ob = W[0]; e.cb = W[K.length - 1];
    } else e.ob = 1 - e.cb;
    for (let i = 0; i < n; i++) {
      const u = (i / (n - 1)) * 2 - 1;
      const C = lerp(e.Cc[i], e.Cs[i], smile);
      e.Ut[i] = C + (e.U[i] - C) * open;                       // 1 を超えると見開く
      const raised = e.L[i] - (smile * 0.05 + (e.lift || 0)) * H * (1 - u * u);  // 笑うと下まぶたが少し上がる
      e.Lt[i] = C + (raised - C) * o1;
    }
    // キーの形で動く目（model.json の keyEye）: まぶたの線を、キーから作る（上の式の線は使わない）
    if (e.ke) { e.ke.update(open, smile, F.eyeTilt || 0, F.eyeJito || 0, F.eyeShut || 0, e.sq || 0, SQO); e.ob = 1; e.cb = 0; }
    e.group.update();
  };
  // まぶたに合わせた上下のずれ。上まぶたより上は上まぶたと一緒に、下まぶたより下は下まぶたと一緒に動く
  e.lidDy = (x, y) => {
    const i = clamp(Math.round(x - e.xa), 0, n - 1);
    const Uy = e.U[i], Ly = e.L[i];
    const t = e.ke ? clamp((y - Uy) / Math.max(Ly - Uy, 1), 0, 1) : sstep(0, 1, (y - Uy) / Math.max(Ly - Uy, 24));
    return lerp(e.Ut[i] - Uy, e.Lt[i] - Ly, t);
  };
  return e;
}
const eyes = { R: makeEye(model.curves.eyeR), L: makeEye(model.curves.eyeL) };
const brows = { R: makeGroup(model.curves.browR[0], model.curves.browR[1], 0.94 * R0, 0.5, 0, { xz: EYE_XZ }), L: makeGroup(model.curves.browL[0], model.curves.browL[1], 0.94 * R0, 0.5, 0, { xz: EYE_XZ }) };

// ---- 髪の揺れ（ばね振り子） -------------------------------------------------
// phi が根元側の振れ角、phi2 が毛先の遅れ。k ばね、c 減衰、gain 頭の動きの効き、grav 傾けたとき垂れる量
// z は、その髪が頭の回る軸からどれだけ前（+）・後ろ（-）にあるか（顔の半幅 R0 を 1 として）。
// 振り向くと、前の髪と後ろの髪は逆向きに動くので、取り残される向きも逆になる（ねらい: 振り向いた反対側に、後ろ髪が広がって見える）。
// turn は、振り向きに対する効きの倍率（左右の上限が小さいので、実際の動きより強めに効かせる）、
// drag は、振り向いている間じゅう髪が後ろへ流れる量（速さに比例。止まると、毛先が遅れて戻る）
const SWAY = {
  bangs: { k: 210, c: 15, gain: 0.55, grav: 0.10, z: 1.0, turn: 0.8, drag: 0.3 },
  side: { k: 95, c: 9, gain: 0.9, grav: 0.30, z: 0.75, turn: 1.6, drag: 1.0 },
  back: { k: 60, c: 7, gain: 1.0, grav: 0.38, z: -0.8, turn: 1.6, drag: 1.0 },
  tail: { k: 48, c: 5.5, gain: 1.4, grav: 0.5, z: -0.9, turn: 1.6, drag: 1.2 },
  ahoge: { k: 150, c: 5, gain: 1.6, grav: 0.15, z: 0.5, turn: 1.2, drag: 0.6 },
  ribbon: { k: 130, c: 10, gain: 0.7, grav: 0.2, z: -0.6, turn: 1.2, drag: 0.6 },
};
// 房モデル専用のばね（ねらいは「バネのあるコシ・小気味よい揺れ戻り」: 高めの k + 減衰比 ζ ≈ 0.27 で 1.5〜2 回弾んでスッと収まる）
const CLUMP_SWAY = {
  bangs: { k: 260, c: 9.5, gain: 0.46, grav: 0.08, z: 0.90, turn: 0.75, drag: 0.22, seed: 1.1 },
  side:  { k: 135, c: 6.2, gain: 0.76, grav: 0.22, z: 0.70, turn: 1.25, drag: 0.65, seed: 2.7 },
  back:  { k: 95,  c: 5.2, gain: 0.85, grav: 0.28, z: -0.75, turn: 1.30, drag: 0.75, seed: 4.3 },
};
// w2 は毛先の速さ（毛先もばねにして、行きすぎてから戻る）。by・wy は上下のはずみ
for (const k in SWAY) Object.assign(SWAY[k], { phi: 0, w: 0, phi2: 0, w2: 0, by: 0, wy: 0, seed: Math.random() * 10, yv: 0, ys: 0 });
// 房（レイヤー）ごとのばね。種類ごとの値（SWAY）を元に、速さ・止まりやすさ・大きさを少しずつ変えた、別々のばねを持たせる
// （ねらい: 左右の髪は、同じ動きをしない。少しずつ違う時間で揺れて、ばらける）。
// 幅の広い後ろ髪は 1 枚の絵なので、左半分と右半分に別のばねを持たせ、まん中でなめらかにつなぐ（絵は崩れない）。
// ばらつきの大きさは tune.strand（0 で、全部が種類ごとの値と同じ = 前と同じ動き）
const SWAY_INST = [];
function swayInst(grp, clump = false) {
  const g = (clump && CLUMP_SWAY[grp]) || SWAY[grp], i = SWAY_INST.length;
  const s = { g, clump, phi: 0, w: 0, phi2: 0, w2: 0, by: 0, wy: 0, yv: 0, ys: 0,
    vk: Math.sin(i * 2.4 + 0.5), vc: Math.sin(i * 4.1 + 1.1), vg: Math.sin(i * 1.3 + 2.0), ds: i * 1.9 };
  SWAY_INST.push(s);
  return s;
}
const swayByLayer = {};
let lastYawS = null;
const YAW_TEST = q.has('yawTest');
const EXPR_TEST = q.get('exprTest');
const forcedSway = q.has('sway') ? +q.get('sway') : null;
// 確認用: sway= で止めるとき、毛束ごとの毛先の遅れを、束ごとに違う向きへ入れる量（束どうしが離れたとき、下から何が見えるかを確かめる）
const swaySpread = q.has('swaySpread') ? +q.get('swaySpread') : 0;
let headVX = 0, lastHeadX = null, headVY = 0, lastHeadY = null;
// ---- 瞳のぷるん ---------------------------------------------------------------
// まばたきで目が開ききった瞬間を合図に、瞳を「きゅっと縮む → 縦に大きくふくらむ → 縦と横で違う速さで揺れ戻る」と動かす。
// この時間曲線と定数、うるみのゆらめき、左右の目の少しのずれは、PuruPuru PNGTuber（Apache License 2.0。出典は THIRD_PARTY_NOTICES.md。
// https://github.com/rotejin/PuruPuruPNGTuber ）の app.js（computeBounceXY・updateHighlightPulse・tearLensWarpPoint）の考え方を、
// このエンジンの「独立した瞳のレイヤー」向けに書き直したもの。
const TAU = Math.PI * 2;
const smoother = (t) => t * t * t * (t * (t * 6 - 15) + 10);
function puruXY(dt, out) {
  out[0] = out[1] = 0;
  if (dt < 0 || dt > 0.95) return;
  const ANT = 0.04, SWELL = 0.082;                      // 縮む予備動作 40ms、ふくらむ 82ms
  if (dt < ANT) { out[0] = out[1] = -smoother(dt / ANT) * 0.16; return; }
  if (dt < ANT + SWELL) { const e = smoother((dt - ANT) / SWELL); out[0] = lerp(-0.16, 0.22, e); out[1] = lerp(-0.16, 0.42, e); return; }
  const bt = dt - (ANT + SWELL), decay = Math.exp(-bt * 4.2);
  out[0] = decay * (Math.cos(TAU * bt * 4.0) * 0.78 + Math.sin(TAU * bt * 6.9 + 0.25) * 0.22) * 0.21;
  out[1] = decay * (Math.cos(TAU * bt * 5.0 + 0.08) * 0.8 + Math.sin(TAU * bt * 8.3 + 0.65) * 0.2) * 0.39;
}
const forcedPuru = q.has('puruT') ? +q.get('puruT') : null;   // 確認用: ぷるんを、合図から決まった秒数の所で止める
let eyeRest = 1;       // 今の表情での「開いた目」の開き（細めた表情でも、開ききったことが分かるように）
const puruTmp = [0, 0];
// カメラ追従のときの、ぷるんの合図（実験 53c。ほかの 動かし方は、下の stepEyeJig の 目ごとの 合図の まま = 前と同じ）。
// カメラが 読む 目の開きは、左右で 少し 違い、ふだんから 開ききらない 人も いる。目ごとに「4 割より 閉じた → 94% まで 開いた」で 見ると、
//   片目だけ 弾く（片方の 読みが 浅い）・左右が ずれて 弾く（片方の 読みが 遅れる）・一度も 弾かない（ふだんの 開きが 94% に 届かない）が 起きた。
//   ・開きは、その目の「このところの 開いた 高さ」（hi。上がるのは 速く・下がるのは ゆっくり・閉じている間は 止める）で 割って 見る。
//   ・どちらかの目が 4 割より 閉じたとき、もう片方も 8 割より 閉じていれば、まばたき（両目）。開いたままなら、ウインク（その目だけ）。
//     （8 割 = まぶたを 描き足した 顔の 動画を、同梱の MediaPipe に 読ませると、同じだけ 閉じても、片方の 読みは 開き 0.43〜0.68 までしか 下がらなかった。
//      7 割だと、0.68 の ときに 片目だけ 弾いた。ウインクで もう片方が 2 割より 細まる 人は、両目とも 弾く = そちらは 目を つぶる）
//   ・まばたきは、両目の 平均が 9 割まで 戻った所で、両目 一緒に 弾く（画面右の目の 0.026 秒の 遅れは、ほかの 動かし方と 同じ = 左右が そろいすぎないように）。
//   ・閉じ終わってから 1 秒 たっても 戻らなければ、弾かずに 待つのを やめる（細めたまま に なったとき、ずっと あとで 急に 弾かないように）。
// 確かめ方: 作業フォルダの _ref/tools/camblink_test.mjs（カメラの 入口に、決めた まばたきの値を 流す）。本物のカメラ・人の顔では、まだ 見ていない
const CAMP = { on: false, hi: { R: 1, L: 1 }, n: { R: 1, L: 1 }, st: '', tLow: -9 };
function camPuru(dt, ts) {
  const er = Math.max(eyeRest, 0.05), n = CAMP.n;
  for (const k of ['R', 'L']) {
    const r = Math.min(eyes[k].open, 1) / er;
    if (!CAMP.on) CAMP.hi[k] = r;
    else if (r > CAMP.hi[k]) CAMP.hi[k] += (r - CAMP.hi[k]) * (1 - Math.exp(-dt * 4));
    else if (!CAMP.st) CAMP.hi[k] += (r - CAMP.hi[k]) * (1 - Math.exp(-dt * 0.5));
    CAMP.hi[k] = clamp(CAMP.hi[k], 0.25, 1.2);
    n[k] = r / CAMP.hi[k];
    eyes[k].jig.armed = false;   // ほかの 動かし方へ 戻ったとき、古い 合図待ちが 残らないように
  }
  if (!CAMP.on) { CAMP.on = true; CAMP.st = ''; }
  const mn = Math.min(n.R, n.L), mx = Math.max(n.R, n.L);
  if (mn < 0.4 && mx < 0.8) { CAMP.st = 'both'; CAMP.tLow = ts; }
  else if (mn < 0.4 && CAMP.st !== 'both') { CAMP.st = n.R < n.L ? 'R' : 'L'; CAMP.tLow = ts; }
  else if (CAMP.st) {
    if (ts - CAMP.tLow > 1) CAMP.st = '';
    else if (CAMP.st === 'both' ? (n.R + n.L) / 2 >= 0.9 : n[CAMP.st] >= 0.9) {
      if (CAMP.st !== 'L') eyes.R.jig.t0 = ts;
      if (CAMP.st !== 'R') eyes.L.jig.t0 = ts + 0.026;
      CAMP.st = '';
    }
  }
}
// 位置のゆれは、視線が動いたとき・頭が動いたときに、ばねを弾く
function stepEyeJig(dt, dv, dvy, time) {
  const steps = Math.max(1, Math.ceil(dt / 0.008)), h = dt / steps, amt = tune.sway * USER.sway / 1.5, ts = time / 1000;
  const follow = 1 - Math.exp(-dt * 38);
  const camP = mode === 'camera';
  if (camP) camPuru(dt, ts); else CAMP.on = false;
  for (const key of ['R', 'L']) {
    const e = eyes[key], j = e.jig, late = key === 'L';   // 画面右の目は 26ms 遅らせ、少し小さく揺らす（左右がそろいすぎないように）
    const op = Math.min(e.open, 1);
    if (camP) { /* 合図は、上の camPuru が 両目 まとめて 出す */ }
    else if (op < 0.4 * eyeRest) j.armed = true;
    else if (j.armed && op >= 0.94 * eyeRest) { j.armed = false; j.t0 = ts + (late ? 0.026 : 0); }
    if (forcedPuru !== null) { puruXY(forcedPuru, puruTmp); j.px = puruTmp[0]; j.py = puruTmp[1]; j.sh = 0; }
    else {
      puruXY(ts - j.t0, puruTmp);
      j.px += (puruTmp[0] * (late ? 0.96 : 1) - j.px) * follow;
      j.py += (puruTmp[1] * (late ? 0.96 : 1) - j.py) * follow;
      const i = late ? 1 : 0;
      j.sh = idle ? Math.sin(TAU * (ts * 1.45 + i * 0.17)) * 0.006 + Math.sin(TAU * (ts * 2.35 + i * 0.31)) * 0.003 : 0;
    }
    if (forcedSway !== null) { j.jx = j.jy = 0; j.pgx = e.gx; j.pgy = e.gy; continue; }
    j.vx += (-(e.gx - j.pgx) * 20 * tune.gazeAmp * 9 - dv * 0.004) * amt;      // 視線・頭の動きに遅れてついていく
    j.vy += (-(e.gy - j.pgy) * 13 * tune.gazeAmp * 9 - dvy * 0.004) * amt;
    j.pgx = e.gx; j.pgy = e.gy;
    for (let i = 0; i < steps; i++) {
      j.vx += (-260 * j.jx - 13 * j.vx) * h; j.jx += j.vx * h;
      j.vy += (-260 * j.jy - 13 * j.vy) * h; j.jy += j.vy * h;
    }
    j.jx = clamp(j.jx, -9, 9); j.jy = clamp(j.jy, -7, 7);
  }
}
function stepSway(dt, time) {
  const hx = pose.sinY * 150 + pose.ox - pose.sr * 420;   // 頭の横位置の目安
  const vx = lastHeadX === null ? 0 : (hx - lastHeadX) / dt;
  lastHeadX = hx;
  const dv = vx - headVX;
  headVX = vx;
  const hy = pose.oy + pose.sinP * 260 + Math.abs(pose.sr) * 60;   // 頭の縦位置の目安
  const vy = lastHeadY === null ? 0 : (hy - lastHeadY) / dt;
  lastHeadY = hy;
  const dvy = vy - headVY;
  headVY = vy;
  stepEyeJig(dt, dv, dvy, time);
  const roll = Math.atan2(pose.sr, pose.cr);
  stepPhys(dt, dv, dvy, roll, time);
  const steps = Math.max(1, Math.ceil(dt / 0.008)), h = dt / steps;
  // 振り向きの速さ（頭の回る軸から R0 だけ前にある点の、横の速さ px/秒）
  const yawS = pose.sinY * R0, yawV = lastYawS === null ? 0 : (yawS - lastYawS) / dt;
  lastYawS = yawS;
  const one1 = (s, g, K, C, G, seed) => {   // s: ばねの状態、g: 種類ごとの値、K・C・G: 速さ・止まりやすさ・大きさ
    if (forcedSway !== null) { s.phi = s.phi2 = forcedSway; s.by = q.has('swayBy') ? +q.get('swayBy') : 0; return; }
    // 振り向きのぶん: 前と同じ「頭の横位置の目安」に入っていた分（150px）を引いて、その髪の前後の位置に応じた分に置き換える
    const yv = yawV * (g.z * g.turn - 150 / R0) * tune.turn * USER.sway;
    const dyv = yv - s.yv; s.yv = yv;
    s.ys += (yv - s.ys) * (1 - Math.exp(-dt * 14));                 // ならした速さ（流れる量に使う）
    const flow = clamp(s.ys * 0.00022 * g.drag * tune.sway * USER.sway / 1.5, -0.16, 0.16);
    const rest = -roll * g.grav - flow + 0.006 * Math.sin(time * 0.0011 + seed) * (idle ? 1 : 0);
    s.w -= ((dv + dyv) * G * tune.sway * USER.sway) / 900;
    s.wy -= (dvy * G * tune.sway * USER.sway) / 1500;
    for (let i = 0; i < steps; i++) {
      s.w += (-K * (s.phi - rest) - C * s.w) * h;
      s.phi += s.w * h;
      if (s.clump) {
        s.w2 += (-K * 0.75 * (s.phi2 - s.phi * 1.35) - C * 0.55 * s.w2) * h;  // 房モデル: 張りのある追従と小気味よい揺れ戻り
      } else {
        s.w2 += (-K * 0.55 * (s.phi2 - s.phi * 1.7) - C * 0.45 * s.w2) * h;   // 毛先: 根元を追いかけ、行きすぎて戻る
      }
      s.phi2 += s.w2 * h;
      s.wy += (-K * 1.3 * s.by - C * 0.5 * s.wy) * h;                         // 上下のはずみ
      s.by += s.wy * h;
    }
    s.phi = clamp(s.phi, -0.4, 0.4);
    s.phi2 = clamp(s.phi2, -0.7, 0.7);
    s.by = clamp(s.by, -0.09, 0.09);
  };
  for (const key in SWAY) { const s = SWAY[key]; one1(s, s, s.k, s.c, s.gain, s.seed); }
  const sv = tune.strand;
  for (const s of SWAY_INST) {
    const g = s.g, v = s.field ? sv * 0.5 : sv;          // 毛束の「流れ」のばね（左・まん中・右）は、違いを小さくする
    // 毛束の流れは、止まりやすさを 0.78 倍にして、揺れ戻りを少し残す（ねらい: 顔の横の髪は、約 0.6 秒の周期で 1.5〜2 回揺れて止まる）
    one1(s, g, g.k * (1 + 0.16 * s.vk * v), g.c * (s.field ? 0.78 : 1) * (1 + 0.16 * s.vc * v), g.gain * (1 + 0.14 * s.vg * v), g.seed + s.ds * sv);
  }
  stepLockChildren(dt);
}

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
function hairPart(L, grp, S, root, len, amp = 1) {   // amp: 揺れの大きさの倍率（帽子のふちなど、少しだけ揺らすもの）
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
    cell: 40,
    deform: (x, y, out) => {
      const t = clamp((y - root) / len, 0, 1);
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
// ---- 毛束（model.json の hairLocks・hairField・hairBases）----------------------
// 髪を「毛束 1 つ = レイヤー 1 枚」に分けたモデル用。動きは 2 段になっている。
//  (1) 流れ: 髪の全体で、なめらかにつながった 1 つのしなり（場所の関数）。種類（前髪・横髪・後ろ髪）ごとに、左・まん中・右の 3 つのばねを持ち、
//      横位置でなめらかに混ぜる。となりの束は、ほとんど同じに動く（束どうしが逆に動いて、すき間が開くことがない）。
//      下地（毛束に分ける前の髪の絵の全体。hairBases）も、同じ流れで動かすので、束のすき間からは、いつも同じ髪の絵が見える。
//  (2) 毛先: 束ごとの小さなばね。流れの毛先を、束ごとに少し違う速さで追いかける。その差のぶんだけ、束の軸に直角な向きへ、毛先だけを余計にしならせる
//      （さらっとした、束ごとの遅れ。止まっているときは 0）。
// 束ごとに奥行きを変えること（視差）は、やめた。振り向いたとき、束どうしがずれて、すき間と切り口が見えた。
//   hairLocks[名前] = { g: 種類（'bangs'・'side'・'back'）, root・tip: 根元と毛先 }
//   hairField = { front: { top, bangsLen, sideLen, sideX0, sideX1 }, back: { top, len } }   流れの、根元の高さと長さ（モデルの座標）
//   hairBases[名前] = 'front' か 'back'
// tune.fluff（毛束のふわふわ）: 毛先の束ごとの遅れの大きさ、左右へ伝わる遅れ、上下に弾んだときの広がり、待機中のそよぎ
const LOCKS = model.hairLocks || {}, HFIELD = model.hairField || null, HBASES = model.hairBases || {};
const FIELD_S = {};
function fieldSprings(grp) {
  if (!FIELD_S[grp]) FIELD_S[grp] = [-1, 0, 1].map((u) => { const s = swayInst(grp); s.field = true; s.vk = 0.5 * u; s.vc = -0.4 * u; s.vg = 0.3 * u; s.ds = 0.6 * u; return s; });
  return FIELD_S[grp];
}
const mixA = { phi: 0, w: 0, phi2: 0, w2: 0, by: 0 }, mixB = { phi: 0, w: 0, phi2: 0, w2: 0, by: 0 };
function fieldAt(S3, u, o) {            // u: -1（画面左の端）… 0 … +1（右の端）
  const a = u < 0 ? S3[0] : S3[2], c = S3[1], t = sstep(0, 1, Math.abs(u));
  o.phi = lerp(c.phi, a.phi, t); o.w = lerp(c.w, a.w, t); o.phi2 = lerp(c.phi2, a.phi2, t); o.w2 = lerp(c.w2, a.w2, t); o.by = lerp(c.by, a.by, t);
  return o;
}
// その場所での流れ（前の髪は、前髪と横髪を、顔の中心からの距離でなめらかに混ぜる）。返り値は mixA、長さは fieldLen
let fieldLen = 0;
function fieldMix(part, x) {
  const F = HFIELD[part], u = clamp((x - HX) / (1.15 * R0), -1, 1);
  if (part === 'back') { fieldLen = F.len; return fieldAt(fieldSprings('back'), u, mixA); }
  // 前の髪は、前髪も横髪も、同じ 1 つの流れで動かす（長さは、横髪の毛先まで。前髪は、その途中までなので、小さく動く）。
  // 前髪と横髪で、ばねと長さを横位置で切り替えたら、境目で束が押し合って、振り向いたとき、顔の横の髪がぐしゃぐしゃになった
  fieldLen = F.sideLen;
  return fieldAt(fieldSprings('side'), u, mixA);
}
const fs = [0, 0, 0];
function fieldShift(part, x, y, o) {   // o[0]: しなったあとの x、o[1]: 流れの中での位置 t、o[2]: 上下のはずみ
  const m = fieldMix(part, x), len = fieldLen, F = HFIELD[part], u = clamp((x - HX) / (1.15 * R0), -1, 1), f = tune.fluff;
  const t = clamp((y - F.top) / len, 0, 1.25);
  const lag = 0.028 * u * (1 + 0.6 * f);                                                      // 揺れが、まん中から左右へ、少し遅れて伝わる
  const wind = forcedSway !== null ? 0 : f * (idle ? 1 : 0.35) * 0.014 * Math.sin(frameT * 0.00115 + u * 2.2);   // 待機中のそよぎ（髪を横切る、ゆっくりした波）
  const phiE = m.phi - m.w * lag + wind;
  const phi2E = m.phi2 - m.w2 * lag * 1.5 + wind * 1.6 + (m.phi2 - 1.7 * m.phi) * 0.25 * t;
  o[0] = x + len * (phiE * 0.7 * Math.pow(t, 1.6) + phi2E * 0.5 * t * t * t + m.by * u * 1.2 * f * Math.pow(t, 1.5));   // 最後の項: 上下に弾むと、外へ広がって戻る
  o[1] = t;
  o[2] = len * m.by * Math.pow(t, 1.3);
}
// 毛先のばね（束ごと）
const LOCK_CH = [];
function stepLockChildren(dt) {
  if (!LOCK_CH.length) return;
  const steps = Math.max(1, Math.ceil(dt / 0.008)), h = dt / steps;
  for (const c of LOCK_CH) {
    if (forcedSway !== null) { c.d = clamp(forcedSway * swaySpread * 0.8 * c.vk, -0.15, 0.15); continue; }
    const m = fieldMix(c.part, c.x), g = SWAY[c.g], K = g.k * 0.55 * (1 + 0.35 * c.vk), C = g.c * 0.42 * (1 + 0.3 * c.vc), tgt = 1.7 * m.phi;
    for (let i = 0; i < steps; i++) { c.wp += (-K * (c.psi - tgt) - C * c.wp) * h; c.psi += c.wp * h; }
    c.psi = clamp(c.psi, -0.75, 0.75);
    c.d = clamp(c.psi - m.phi2, -0.15, 0.15);
  }
}
function lockPart(L, k) {
  const back = L.path === '後ろ髪', part = back ? 'back' : 'front', S = back ? SHELL.back2 : SHELL.bangs;
  const rx = k.root[0], ry = k.root[1], dx0 = k.tip[0] - rx, dy0 = k.tip[1] - ry, len = Math.max(40, Math.hypot(dx0, dy0)), ux = dx0 / len, uy = dy0 / len;
  const i = LOCK_CH.length;
  const c = { part, g: SWAY[k.g] ? k.g : 'bangs', x: (rx + k.tip[0]) / 2, psi: 0, wp: 0, d: 0, vk: Math.sin(i * 2.4 + 0.5), vc: Math.sin(i * 4.1 + 1.1) };
  LOCK_CH.push(c);
  return {
    cell: 28,
    deform: (x, y, out) => {
      fieldShift(part, x, y, fs);
      // 毛先の遅れ: 束の軸に直角な向きへ、毛先だけ（下へ垂れた束なら横へ、横へはねた束なら縦へ）
      const t = clamp(((x - rx) * ux + (y - ry) * uy) / len, 0, 1.2);
      // 大きさは控えめに（長い束でも、毛先で 30px ほど）。大きいと、束どうしと下地の線が交差して、ぐしゃぐしゃに見える
      const b = Math.min(len, 700) * c.d * 0.3 * tune.fluff * t * t * Math.sqrt(t);
      const sx = fs[0] + b * uy, sy = y - b * ux * 0.85, by = fs[2];
      surfMap(S, sx, sy, out);
      hairPose(sx, sy, out);
      out[1] += by;
    },
  };
}
// 下地（毛束に分ける前の髪の絵の全体）。流れだけで動かす
function basePart(L, part) {
  const S = part === 'back' ? SHELL.back2 : SHELL.bangs;
  return {
    cell: 32,
    deform: (x, y, out) => {
      fieldShift(part, x, y, fs);
      const sx = fs[0], by = fs[2];
      surfMap(S, sx, y, out);
      hairPose(sx, y, out);
      out[1] += by;
    },
  };
}
// ---- 房（model.json の hairClumps）----------------------------------------------
// 毛束を「房」（前髪 5・横髪 4・後ろ髪 8 くらい）にまとめたモデル用。Live2D の髪の作り方（房ごとのパーツ + 振り子）と同じ考え方。
//  - 房 1 つ = レイヤー 1 枚 = ばね 1 つ（根元の振れ角 phi と、毛先の遅れ phi2 の 2 段の振り子）。房の中の毛束どうしは、ずれない。
//  - 房は、根元から毛先への軸に沿って、「長さを変えずに」曲げる（軸の上の各点での向きを決め、それを根元から足し合わせて位置を出す）。
//    横へずらすだけの変形（前の版）は、大きく揺れると毛先が最大 1.7 倍に伸びて、ゴムのように見えた。
//  - 根元から t0 までは、頭に付いたまま動かさない（頭の丸みに乗っている部分）。そこから先が、しなる。
//  - 房どうしは、少しずつ違う速さ・大きさで揺れる（tune.strand）。房のすき間からは、下にある物（顔・後ろの房・後頭部）が見える。
//   hairClumps[名前] = { g: 種類（'bangs'・'side'・'back'）, root・tip: 根元と毛先（モデルの座標） }
// ?hairBend= で、曲がる大きさの倍率を試せる
const CLUMPS = model.hairClumps || null;
const HAIR_BEND = q.has('hairBend') ? +q.get('hairBend') : 1;
// model.json の hairWrap（0〜1。書かなければ 0 = 前と同じ。?hairWrap= で試せる）: 後ろの房を、形を保ったまま、頭のまわりを回る塊として動かす。
// 房ごとに、奥行きを 1 つ決める（房の左右のまん中が、頭の中心線から遠いほど浅い。まうしろで 0.5·R0、半幅 1.75·R0 の楕円）。
// 横を向くと、房の全体が、(まん中の横位置)·(cos − 1) + 奥行き·sin だけ、横へ動く（幅は変えない）:
//   奥の側の房は、顔の後ろへ大きく回り込み（見える所が小さくなる）、手前の側の房は、少し寄るだけで、幅を保つ。
// 前（殻に、点ごとに沿わせる）は、頭の横に大きく張り出した房で、手前の房が狭く・奥の房が広くなった（立体として逆）
const HAIR_WRAP = clamp(q.has('hairWrap') ? +q.get('hairWrap') : (typeof model.hairWrap === 'number' ? model.hairWrap : 0), 0, 1);
const CL_N = 24;
function clumpPose(x, y, out) {
  const h = sstep(1260, 1750, y) * 0.7;   // 肩より上の横髪は途中で折れず頭に自然についていく
  const a = lerp(Math.atan2(pose.sr, pose.cr), body.roll, h), ca = Math.cos(a), sa = Math.sin(a);
  const rx = out[0] - PIV[0], ry = out[1] - PIV[1];
  bodyT(x, y, tmp);
  out[0] = PIV[0] + rx * ca - ry * sa + lerp(pose.ox, tmp[0] - x, h);
  out[1] = PIV[1] + rx * sa + ry * ca + lerp(pose.oy, tmp[1] - y, h);
}
function clumpPart(L, k) {
  const back = k.g === 'back', S = back ? SHELL.clumpBack : SHELL.clumpFront;
  const rx = k.root[0], ry = k.root[1], dx0 = k.tip[0] - rx, dy0 = k.tip[1] - ry, len = Math.max(40, Math.hypot(dx0, dy0));
  const ux = dx0 / len, uy = dy0 / len, wx = uy, wy = -ux;          // u: 軸の向き、w: 軸に直角（垂れた房なら、画面の右）
  // shared: 下地（房のすき間から見える、内側の髪）。種類ごとのばね（房のばねの、まん中の値）で動かす
  const grp = SWAY[k.g] ? k.g : 'bangs';
  const s = k.shared ? SWAY[grp] : swayInst(grp, true);
  const u = clamp((k.tip[0] - HX) / (1.15 * R0), -1, 1), t0 = back ? 0.08 : 0.20, ph = SWAY_INST.length * 1.3;
  const span = len * 1.35, step = span / CL_N;
  // 振れ角の上限（ラジアン）。前髪はコンパクトに、横髪・後ろ髪も形を壊さない範囲でコシのある揺れに
  const AMAX = k.g === 'bangs' ? 0.26 : k.g === 'side' ? 0.42 : 0.46, IN_MAX = 0.09, sgIn = k.g === 'side' ? (u < 0 ? -1 : 1) : 0;
  const tab = new Float32Array((CL_N + 1) * 3);                     // 軸の上の点ごとの（軸方向の位置、直角方向の位置、向き）
  // hairWrap 用: 房の左右のまん中（頭の中心線から）と、その奥行き
  const wcx = L.x + L.w / 2 - HX, wz = -0.5 * R0 * Math.sqrt(Math.max(0, 1 - (wcx / (1.75 * R0)) ** 2));
  const wrap = back && !k.shared ? HAIR_WRAP : 0;
  let stamp = -1;
  const update = () => {
    stamp = frameT;
    const f = tune.fluff, sp = forcedSway !== null ? 1 + swaySpread * (s.vk || 0) : 1;
    const lag = 0.022 * u * (1 + 0.5 * f);                                                         // 揺れが、まん中から左右へ、少し遅れて伝わる
    const wind = forcedSway !== null ? 0 : f * (idle ? 1 : 0.35) * 0.009 * Math.sin(frameT * 0.00125 + u * 2.2 + ph);   // 待機中のそよぎ
    const phi = (s.phi - s.w * lag) * sp + wind, phi2 = (s.phi2 - s.w2 * lag * 1.4) * sp + wind * 1.5, by = s.by * u * 1.3;
    let X = 0, Y = 0, a0 = 0;
    tab[0] = 0; tab[1] = 0; tab[2] = 0;
    for (let i = 1; i <= CL_N; i++) {
      const tt = clamp((i * step / len - t0) / (1 - t0), 0, 1.3);
      // 向き: tt=0 で傾き 0 から滑らかに立ち上がる片持ち梁の曲線（途中でカクッと折れない）
      let a = HAIR_BEND * (phi * Math.pow(tt, 1.55) + phi2 * 0.72 * Math.pow(tt, 2.3) + by * tt * tt);
      a = AMAX * Math.tanh(a / AMAX);                                        // 振れ角の上限（なめらかに頭打ち）
      if (sgIn && a * sgIn < 0) a = -sgIn * IN_MAX * Math.tanh(-a * sgIn / IN_MAX);   // 顔の横の房は、顔の側へは少ししか入らない（顔に当たる）
      const am = (a + a0) / 2;
      X += Math.cos(am) * step; Y += Math.sin(am) * step; a0 = a;
      tab[i * 3] = X; tab[i * 3 + 1] = Y; tab[i * 3 + 2] = a;
    }
  };
  const part = {
    cell: 24,
    deform: (x, y, out) => {
      if (stamp !== frameT) update();
      const a = (x - rx) * ux + (y - ry) * uy, n = (x - rx) * wx + (y - ry) * wy;
      let sx = x, sy = y;
      if (a > 0) {
        const fi = Math.min(a / step, CL_N - 1e-3), i = Math.floor(fi), fr = fi - i, j = i * 3;
        const th = tab[j + 2] + (tab[j + 5] - tab[j + 2]) * fr, c = Math.cos(th), sn = Math.sin(th);
        const ex = a - Math.min(a, span);                                    // 表の先は、先の向きのまま、まっすぐ
        const X = tab[j] + (tab[j + 3] - tab[j]) * fr + ex * c - n * sn, Y = tab[j + 1] + (tab[j + 4] - tab[j + 1]) * fr + ex * sn + n * c;
        sx = rx + ux * X + wx * Y; sy = ry + uy * X + wy * Y;
      }
      surfMap(S, sx, sy, out);
      if (wrap > 0) {
        const z = wz * tune.depth;
        out[0] = lerp(out[0], sx + wcx * (pose.cosY - 1) + z * pose.sinY + tiltT * (sy - TILT_Y0), wrap);
        out[1] = lerp(out[1], pitchY(sy, z * pose.cosY), wrap);
      }
      clumpPose(sx, sy, out);
    },
  };
  CLUMP_DEF[L.name] = part.deform;   // 硬い小物（ヘアピンなど）が、留めている房と同じ動きを、付いている点で使う（makeFrame）
  return part;
}
const CLUMP_DEF = {};
const HAIR_SHELL = {
  '後頭部': SHELL.cap, '後ろ髪2': SHELL.back2, '後ろ髪1R': SHELL.back1, '後ろ髪1L': SHELL.back1,
  '横髪R': SHELL.side, '横髪L': SHELL.side, '下髪': SHELL.bun, 'お団子': SHELL.bun, 'アホ毛': SHELL.bun,
};
const HAT_SWAY = q.has('hatSway') ? +q.get('hatSway') : (model.hat && typeof model.hat.sway === 'number' ? model.hat.sway : 0.25);   // 帽子のふちの揺れ（前髪の揺れに対する倍率）
const bangsGroup = (name) => (/前髪[67]|エアインテーク/.test(name) ? 'side' : 'bangs');

// ---- 揺れ物（model.json の physics）------------------------------------------
// 髪のほかに揺らしたい物（帽子、髪飾りの鎖、胸のリボンなど）を、キャラごとの設定で指定する。エンジンはキャラを知らない。
//   id・label   操作パネル（「飾りごとに決める」「揺れ物」）と書き出しで使う名前。label は、使う人が読んで分かる言葉にする
//   layers      動かすレイヤーの名前（複数可。最初の 1 枚の箱を、支点と長さの基準にする）
//   attach      何に付いているか。'hat' 頭（帽子と同じ動き）/ 'pin' 頭（髪飾りと同じ。向きで曲げない）/ 'body' 体
//   type        'jelly'    ぷるんと弾む。支点より上は伸び縮みしながら遅れて揺れ、支点より下（ふち）はさらに遅れて波打つ
//               'cloth'    布のようにしなる（支点から先へ行くほど大きく、遅れて揺れる）
//               'pendulum' 長さを保って吊り下がる（絵を伸ばさず、弧を描いて曲がる。かしげると真下へ垂れる）
//               'sprout'   根元（支点）から上へ伸びる毛（アホ毛・立った毛束）。根元は動かさず、根元のまわりに、重さのある毛束として揺れる:
//                          根元で phi、根元から遠い所ほど phi2（少し遅れて、少し行きすぎる）だけ回す。輪・巻いた毛の形は、つぶさない。
//                          上下に動くと、少し縮んで太り、伸びて細る（squash）。frame（"follow": "auto"）と組にして、根元を、生えている所の房に乗せる
//   pivot       支点。基準の箱の中での割合 [x, y]（左上が 0,0）。len: 支点から先の長さ（箱の高さに対する割合。省略で箱の下端まで）
//   parent      別の揺れ物の id。その揺れ物の変形に乗る（傘のふちに付いた垂れ、など）
//   gain 大きさ / k 速さ（ばね）/ c 止まりやすさ（減衰）/ grav かしげたとき垂れる量 / tip 先の行きすぎ / squash 伸び縮み / pulse 待機中の脈動
//   z           体に付く物（attach: "body"）が、体の面より 手前にある量（モデルの画素。書かなければ 0）。体のひねり（tune.bodyTwist）で、そのぶん余分に動く
//   solid       体に付く、固い物（true。書かなければ前と同じ）: 支点の動きと、体の傾きだけを写す。体の面の丸みに沿って ゆがめない（ヘッドホンのカップ）
//               "each" と書くと、レイヤー 1 枚ごとに、その絵のまん中の動きを写す（左右のカップ: 体をひねると、体と一緒に、奥のカップは内へ寄る。
//               1 つの支点で 2 個を平行に動かすと、ひねりが大きいとき、体の上を滑る）。揺れ（はずみ）は、2 枚とも同じ
//   bob         固い物（rigid）の、上下の はずみ（モデルの画素 ÷ はずみの量。書かなければ 0 = 前と同じ）: 体が跳ねると、少し遅れて、1 回だけ小さく弾む
//   expr        表情ごとの向き {"表情の名前": 角度（度。＋で、画面で時計回り）}（書かなければ前と同じ）。その表情の間、止まる向きを、この角度だけずらす
//               （ケモ耳: 困ると外へ寝かせ、驚くと立てる）。切り替わりは、ばねが運ぶので、ぴょこんと弾んで向きが変わる
//   twitch      ときどき、ぴくっと動く {"every": [最短, 最長]（秒）, "kick": 速さ（ラジアン毎秒。＋で時計回り）, "n": 回数（省略 1）, "gap": 間（秒。省略 0.13）}
//               （書かなければ前と同じ）。待機中（手で止めていないとき）だけ。速さを足すだけで、あとは、ばねが戻す
const PHYS_DEF = {
  jelly: { k: 120, c: 6, gain: 1, grav: 0, tip: 1.6, squash: 1, pulse: 0, max: 0.35 },
  cloth: { k: 110, c: 8, gain: 1, grav: 0.3, tip: 1.7, squash: 1, pulse: 0, max: 0.5 },
  pendulum: { k: 75, c: 3.2, gain: 1, grav: 1, tip: 1.3, squash: 0, pulse: 0, max: 1.0 },
  // 'rigid' 固い物（アンテナなど）。曲げず、支点のまわりに回るだけ（はずみ）。max は回る角度の上限（ラジアン）
  rigid: { k: 160, c: 9, gain: 0.5, grav: 0, tip: 1, squash: 0, pulse: 0, max: 0.08 },
  // 'sprout' 根元から上へ伸びる毛。ねらいは「重さとこしのある毛束」: 1 秒に約 1.5 往復の速さで、1 回だけ行きすぎて、0.7〜0.9 秒で止まる
  // （止まりやすさの比 ζ = c / (2√k) ≈ 0.35）。grav は小さく（かしげても、少し倒れるだけ）。
  // 前の値（k 150・c 5・先の行きすぎ 1.6、先のばねは布と同じ式）は、先だけが最大 ±29°で、1 秒たっても ±14°で揺れ続け（根元は ±7〜12°）、薄い紙がぺらぺら動くように見えた
  sprout: { k: 90, c: 6.6, gain: 1.3, grav: 0.15, tip: 1.25, squash: 2.5, pulse: 0, max: 0.32 },
};
// 揺れ物の付き方を「固い板」にする（spec.frame。書かなければ前と同じ attach の動き）: 付いている点（frame.anchor。省略で支点）の動きだけを、
// 揺れ物の全体に一次の変換として掛ける（makeFrame）。点ごとに頭の面へ沿わせないので、硬い物（ヘッドホン・アンテナ・ピアス）の形が曲がらない。
// 振り子の spec.stiff: true は、弧に曲げず、まっすぐのまま振れる（鎖・ピアス）
const PHYS_SLIDERS = [
  { key: 'gain', label: '大きさ', min: 0, max: 3 },
  { key: 'k', label: '速さ', min: 15, max: 300 },
  { key: 'c', label: '止まりやすさ', min: 0.5, max: 25 },
];
const PHYS = [], PHYS_BY_ID = {}, PHYS_BY_LAYER = {};
for (const spec of model.physics || []) {
  const base = byName[(spec.layers || [])[0]];
  if (!base || !PHYS_DEF[spec.type]) continue;
  const s = Object.assign({}, PHYS_DEF[spec.type], spec, { phi: 0, w: 0, phi2: 0, w2: 0, by: 0, wy: 0, seed: PHYS.length * 1.7, ug: 1 });   // ug: 使う人の好みの倍率（「好みに合わせる」の、飾りごとの揺れ）
  const pv = spec.pivot || [0.5, 0];
  s.px = base.x + pv[0] * base.w; s.py = base.y + pv[1] * base.h;
  s.len = Math.max(8, (typeof spec.len === 'number' ? spec.len : 1 - pv[1]) * base.h);   // 支点から先（下）の長さ
  s.up = Math.max(8, s.py - base.y);                                                    // 支点から上の高さ（jelly）
  s.hw = Math.max(8, base.w / 2);
  s.rad = Math.max(s.up, 0.9 * Math.max(s.px - base.x, base.x + base.w - s.px));           // 支点から、いちばん遠い所までの目安（sprout）
  s.def = {}; for (const sl of PHYS_SLIDERS) s.def[sl.key] = s[sl.key];
  PHYS.push(s); PHYS_BY_ID[s.id] = s;
  for (const n of spec.layers) PHYS_BY_LAYER[n] = s;
}
const forcedPhys = q.has('physPhi') ? +q.get('physPhi') : null, forcedPhysBy = q.has('physBy') ? +q.get('physBy') : 0;   // 確認用: 揺れを決まった量で止める
let physPulse = 0;
// 揺れ物の変形（モデルの座標の中で動かす。このあと attach の動きを掛ける）
function physShift(s, x, y, out) {
  if (s.type === 'rigid') {   // 固い物: 支点のまわりに回るだけ（曲げない・伸ばさない）
    const c = Math.cos(s.phi), sn = Math.sin(s.phi), dx = x - s.px, dy = y - s.py;
    out[0] = s.px + dx * c - dy * sn; out[1] = s.py + dx * sn + dy * c + (s.bob ? s.by * s.bob : 0);
    return;
  }
  if (s.type === 'pendulum') {
    const d = y - s.py, l = x - s.px;
    if (d <= 0) { out[0] = x; out[1] = y; return; }
    // 支点での角度 phi、先での角度 phi2。その間は一定の割合で曲がる（弧）。長さは変えない
    const dd = Math.min(d, s.len), kap = (s.phi2 - s.phi) / s.len, a = s.phi + kap * dd;
    let X, Y;
    if (Math.abs(kap * dd) < 1e-4) { X = dd * Math.sin(s.phi); Y = dd * Math.cos(s.phi); }
    else { X = (Math.cos(s.phi) - Math.cos(a)) / kap; Y = (Math.sin(a) - Math.sin(s.phi)) / kap; }
    const ex = d - dd, ca = Math.cos(a), sa = Math.sin(a);                     // 長さより先は、先の向きのまままっすぐ
    out[0] = s.px + X + ex * sa + l * ca; out[1] = s.py + Y + ex * ca - l * sa;
    return;
  }
  if (s.type === 'sprout') {
    // 根元（支点）のまわりに回す。回す角度は、根元で phi、根元から遠い所ほど phi2 へ近づく（根元からの距離で決める。距離は変えない）。
    // 高さ（行）ごとに角度を変えて曲げる式だと、輪になった毛・巻いた毛は、同じ輪の上と下で角度が違い、輪が斜めにつぶれた
    // （毛の道すじは、輪をひと回りしているので、高さは「根元からの遠さ」にならない）。距離で決めれば、輪はほぼ同じ角度で回り、形を保つ。
    // by（上下のはずみ）: 伸びたぶん細く、縮んだぶん太くする（厚みのある物に見せる）
    const dx = x - s.px, dy = y - s.py, q = 0.07 * Math.tanh(s.by * s.squash / 0.07);   // 伸び縮みは、7% で頭打ち（ゴムのように伸ばさない）
    const a = s.phi + (s.phi2 - s.phi) * Math.min(Math.hypot(dx, dy) / s.rad, 1), ca = Math.cos(a), sa = Math.sin(a);
    const X = dx * (1 - 0.5 * q), Y = dy * (1 + q);
    out[0] = s.px + X * ca - Y * sa; out[1] = s.py + X * sa + Y * ca;
    return;
  }
  if (s.type === 'cloth') {
    const t = clamp((y - s.py) / s.len, 0, 1);
    out[0] = x + s.len * (s.phi * 0.7 * Math.pow(t, 1.6) + s.phi2 * 0.5 * t * t * t);
    out[1] = y + s.len * s.by * s.squash * Math.pow(t, 1.3);
    return;
  }
  // jelly（支点の上下で幅・傾きが連続になるようにし、傘のドームやふちが折れずにぷるんと柔らかく弾む）
  const sq = s.by * s.squash - 0.010 * s.pulse * physPulse, u = (x - s.px) / s.hw;
  const baseScale = 1 - 0.20 * sq + 0.012 * s.pulse * physPulse;
  if (y <= s.py) {
    const t = Math.min((s.py - y) / s.up, 1.2);
    out[0] = s.px + (x - s.px) * (baseScale - 0.25 * sq * t - 0.012 * s.pulse * physPulse * t)
      + s.up * (s.phi * 0.35 * Math.pow(t, 1.6) + (s.phi2 - s.phi * s.tip) * 0.10 * Math.sin(Math.PI * Math.min(t, 1)));
    out[1] = s.py - (s.py - y) * (1 + sq * 0.85);
  } else {
    const r = Math.min((y - s.py) / s.len, 1), r2 = r * r;
    out[0] = s.px + (x - s.px) * baseScale + s.len * (s.phi2 * 0.65 * r2) + s.hw * u * (0.04 * r2) * s.pulse * physPulse;
    out[1] = y + s.len * (s.by * s.squash * 1.1 + 0.018 * s.pulse * physPulse) * r2 * (0.6 + 0.4 * u * u);
  }
}
const tmpP = [0, 0];
function physPart(L, s) {
  const chain = [s];
  for (let p = PHYS_BY_ID[s.parent]; p && chain.length < 4; p = PHYS_BY_ID[p.parent]) chain.push(p);
  const att = s.attach || 'hat';
  // 固い板（spec.frame）: いちばん根元の揺れ物（親をたどった先）の frame を使う。鎖は、アンテナの板に乗る
  let fo = null;
  for (const c of chain) if (c.frame) fo = c;
  // frame.pin: 髪飾りの板（model.json の rigidPins。花など、揺れ物でないレイヤー）に乗る。その飾りと、同じ板を使う
  const fr = fo ? (fo.frameObj || (fo.frameObj = (fo.frame.pin && pinFrame(fo.frame.pin)) || makeFrame(fo.frame, fo.px, fo.py, fo.type === 'sprout'))) : null;
  // hang: true（書かなければ前と同じ）: 板には、支点だけで乗る。形には、板の伸び縮みを写さず、頭のかしげだけを写す（飾りから下がっている鎖・しずく。
  // 飾りは、髪の面に寝ているので、奥へ向くと幅が縮むが、そこから下がっている真珠は、丸いまま）
  const hang = !!(s.hang && fr);
  return {
    cell: s.cell || (s.type === 'pendulum' || s.type === 'sprout' ? 14 : s.type === 'cloth' ? 24 : 40), phys: s,
    deform: (x, y, out) => {
      if (hang) {
        physShift(s, x, y, tmpP);
        const lx = tmpP[0] - s.px, ly = tmpP[1] - s.py;
        let qx = s.px, qy = s.py;
        for (let i = 1; i < chain.length; i++) { physShift(chain[i], qx, qy, tmpP); qx = tmpP[0]; qy = tmpP[1]; }
        fr.apply(qx, qy, out);
        const a = Math.atan2(pose.sr, pose.cr), ca = Math.cos(a), sa = Math.sin(a);
        out[0] += lx * ca - ly * sa; out[1] += lx * sa + ly * ca;
        return;
      }
      tmpP[0] = x; tmpP[1] = y;
      for (const c of chain) physShift(c, tmpP[0], tmpP[1], tmpP);
      const sx = tmpP[0], sy = tmpP[1];
      if (fr) fr.apply(sx, sy, out);
      else if (att === 'body' && s.solid) {   // 固い物: 支点の動きと、体の傾き・遠近だけを写す（形は変えない）
        const ax = s.solid === 'each' ? L.x + L.w / 2 : s.px, ay = s.solid === 'each' ? L.y + L.h / 2 : s.py;
        bodyT(ax, ay, out, s.z || 0);
        const cr = Math.cos(body.roll), sr = Math.sin(body.roll), dx = (sx - ax) * bodyPz, dy = (sy - ay) * bodyPz;
        out[0] += dx * cr - dy * sr; out[1] += dx * sr + dy * cr;
      }
      else if (att === 'body') bodyT(sx, sy, out, s.z || 0);   // z: 体の面より 手前にある量（体のひねりで、そのぶん余分に動く。書かなければ 0）
      else if (att === 'skin') { surfMap(SKIN, sx, sy, out); headPose(out); }   // 頭の面に沿う（耳と同じ。頭の横の結び目など。頭の端の外の物は、端と一緒に動く）
      else if (att === 'pin') pin.apply(sx, sy, out);
      else { surfMap(SHELL.hat, sx, sy, out); hairPose(sx, sy, out); }
    },
  };
}
let bodyVX = 0, lastBodyX = null, bodyVY = 0, lastBodyY = null;
function stepPhys(dt, dv, dvy, roll, time) {
  if (!PHYS.length) return;
  // 体に付く揺れ物を動かす力: 体の左右の動き + 体のひねり（胸の面が、横へ動く）。上下は、呼吸 + 生きている感の 跳ねる・沈む
  const bx = body.sway + (body.turn ? 0.6 * BTW.zc * Math.sin(body.turn) : 0), bvx = lastBodyX === null ? 0 : (bx - lastBodyX) / dt;
  lastBodyX = bx;
  const dvB = bvx - bodyVX; bodyVX = bvx;
  const byy = -body.breath * 7 - (body.life || 0), bvy = lastBodyY === null ? 0 : (byy - lastBodyY) / dt;
  lastBodyY = byy;
  const dvyB = bvy - bodyVY; bodyVY = bvy;
  physPulse = idle ? Math.sin(time * 0.0023) : 0;
  const steps = Math.max(1, Math.ceil(dt / 0.008)), h = dt / steps;
  for (const s of PHYS) {
    if (forcedPhys !== null || forcedSway !== null) { s.phi = s.phi2 = forcedPhys !== null ? forcedPhys : forcedSway; s.by = forcedPhysBy; continue; }
    const onBody = s.attach === 'body';
    const a = onBody ? dvB : dv, ay = onBody ? dvyB : dvy;
    // 振り子は、頭（体）の傾きと同じ向きに振ると真下へ垂れる（headPose・bodyT は、roll が正で時計回り）。
    // 前は、振り子も布と同じ −roll で、傾きの 2 倍、横へ倒れていた（鎖・ピアスなど）。布の向きは、目で合わせてあるので変えない
    // 上へ伸びる毛（sprout）も、振り子と同じ向き（傾けた側へ、先が少し倒れる）
    const ex = s.expr ? (s.expr[exprName] || 0) * DEG : 0;   // 表情ごとの向き（spec.expr）
    const rest = -(onBody ? body.roll : roll) * s.grav * (s.type === 'pendulum' || s.type === 'sprout' ? -1 : 1) + 0.004 * Math.sin(time * 0.0013 + s.seed) * (idle ? 1 : 0) + ex;
    const sg = s.gain * USER.sway * s.ug;   // 大きさ = キャラの初期値 × 使う人の好み（全体 × 飾りごと）
    s.w -= (a * sg) / 550;
    if (s.twitch && idle) {   // ときどきの「ぴくっ」（spec.twitch）。間は、揺れ物ごとに決まった並び（撮り直しても同じ）
      const tw = s.twitch, ev = tw.every || [4, 9], rnd = (i) => { const v = Math.sin((s.seed + 1) * 12.9898 + i * 78.233) * 43758.5453; return v - Math.floor(v); };
      if (s.twT === undefined) { s.twI = 0; s.twL = 0; s.twT = ev[0] + (ev[1] - ev[0]) * rnd(0); }
      s.twT -= dt;
      if (s.twT <= 0) {
        s.w += tw.kick; s.w2 += tw.kick * 1.3;
        if (++s.twL < (tw.n || 1)) s.twT = tw.gap || 0.13;
        else { s.twL = 0; s.twT = ev[0] + (ev[1] - ev[0]) * rnd(++s.twI); }
      }
    }
    s.wy -= (ay * sg) / 1100 + (Math.abs(a) * sg) / 9000;      // 横に動いたときも、少し縦に弾む
    const sprout = s.type === 'sprout';
    for (let i = 0; i < steps; i++) {
      s.w += (-s.k * (s.phi - rest) - s.c * s.w) * h;
      s.phi += s.w * h;
      if (sprout) {
        // 上へ伸びる毛: 先は、根元のすぐあとを追い、行きすぎは小さく、根元と同じくらい早く止まる（ばねを固く、止まりやすく）。
        // 上下のはずみも、1 回で止める。布と同じ式（下）では、先と、上下のはずみだけが、長く揺れ続けた
        s.w2 += (-s.k * 1.8 * (s.phi2 - (rest + (s.phi - rest) * s.tip)) - s.c * 1.3 * s.w2) * h;
        s.phi2 += s.w2 * h;
        s.wy += (-s.k * 1.3 * s.by - s.c * 1.2 * s.wy) * h;
      } else {
        s.w2 += (-s.k * 0.55 * (s.phi2 - (rest + (s.phi - rest) * s.tip)) - s.c * 0.45 * s.w2) * h;
        s.phi2 += s.w2 * h;
        // 上下の はずみ。bob のある固い物は、1 回だけ小さく弾んで止まる（止まりやすさの比 0.6）。布・ゼリーは、前と同じ
        s.wy += (-s.k * 1.3 * s.by - (s.bob ? 1.2 * Math.sqrt(1.3 * s.k) : s.c * 0.5) * s.wy) * h;
      }
      s.by += s.wy * h;
    }
    s.phi = clamp(s.phi, ex - s.max, ex + s.max);
    s.phi2 = clamp(s.phi2, ex - s.max * 1.6, ex + s.max * 1.6);
    s.by = clamp(s.by, -0.09, 0.09);
    if (s.stiff) { s.phi2 = s.phi; s.w2 = s.w; }   // まっすぐのまま振れる（先の遅れを持たない）
  }
}

// 実験 19: 瞳の動く幅（tune.gazeAmp。1 で前と同じ）。小さい・中くらいの視線は そのまま 倍にし、端のほうは 上限（M 画素）へ なだらかに 寄せる
// （倍にしただけだと、横を向いて 同じ側を見たときに、目頭で 瞳が 切れて見え、まばたきの途中で 瞳が のぞく）
// 実験 38: 倍率は 基準の 目線（g0 = P_OF.*.def。チワは gazeY 0.15）からの 差にだけ 掛ける（正面の 瞳が ずれない。
// 前は g × 倍率 で、1 以外に すると 正面の 瞳が 下へ ずれた）。確定した 演技・手のギミックの間・それを 止めた絵は 1 倍へ 戻す（I3D.ga。消すのは すばやく）
function gazePx(g, base, T, M, g0 = 0) {
  const r1 = g * base;
  if (tune.gazeAmp === 1) return r1;
  const r0 = g0 * base, raw = r0 + (g - g0) * base * tune.gazeAmp;
  const a = Math.abs(raw), t0 = Math.max(T, Math.abs(r0)), m0 = Math.max(M, t0 + (M - T));
  const rA = a <= t0 ? raw : Math.sign(raw) * (t0 + (m0 - t0) * Math.tanh((a - t0) / (m0 - t0)));
  return r1 + (rA - r1) * I3D.ga;   // I3D は 毎コマの 計算（ページを 読み込んだ あと）でだけ 使う
}
// 実験 35: まばたきの つぶれの 形。閉じた量 c（0〜1）の c^p に、つまみ（eyeTune.lidSquash）を掛けた s で、縦 × (1 − a·s)・横 × (1 + b·s)。
// 上の まぶたに 押されるので、瞳の 下のふちは 動かさない。今の ぷるん・レンズ・表情の 瞳の大きさには、上から 重ねる（置き換えない）
const SQSH = { a: 0.3, b: 0.1, p: 1.5 };
for (const k of Object.keys(SQSH)) if (q.has('sqsh_' + k)) SQSH[k] = +q.get('sqsh_' + k);
// 実験 38: 瞳の立体感。I3D.g = 合図（確定した 演技・手のギミックの間〔手は 終わって 0.6 秒まで〕・それを 止めた絵・差し替え瞳の 間は 0。
// 生きている感が 止まっていても 計算する）。I3D.use = この コマで 2 層（瞳3D地・瞳3D光）を 描くか（つまみ 0・合図 0・目線が 基準の まま なら 瞳ベース 1 枚 = 前と同じ）。
// 地は 瞳孔の かたまり（フチの R 倍の だ円の P の内）を 遅らせ、フチ（R 倍の 外）は 動かさない。間は なめらかに（瞳孔は 曲げない）。
// 相対の ずれは T 画素まで 比例、そこから M 画素へ なだらかに（表情の 横目で 光が 離れすぎない）。まばたきで 下がる ぶんには 掛けない
const I3D = { g: 1, ga: 1, use: false, has: false, P: 0.5, R: 0.9, T: 8, M: 11, upI: 1, upH: 1, fade: 0, rg: { tg: 1, v0: 1, t: 1 }, rga: { tg: 1, v0: 1, t: 1 } };   // ga: 瞳の動く幅（gazeAmp）の 合図
for (const [k, u] of [['P', 'p'], ['R', 'r'], ['T', 't'], ['M', 'm'], ['upI', 'upi'], ['upH', 'uph'], ['fade', 'fade']]) if (q.has('i3d_' + u)) I3D[k] = +q.get('i3d_' + u);
const I3D_STILL = q.has('gkPose') || q.has('handPose');   // 演技・手を 止めた絵（確定した 顔を 変えない）
const I3D_DIFFS = ['ハート', 'しいたけ', 'ぐるぐる', 'うるうる', '怒り瞳', '闇', '黒'];
function i3dRamp(r, cur, tg, dt, downSec) {
  if (downSec <= 0) return cur + (tg - cur) * (1 - Math.exp(-dt * (tg > cur ? 8 : 30)));
  if (tg > cur) { r.tg = tg; r.v0 = cur; r.t = 0; return cur + (tg - cur) * (1 - Math.exp(-dt * 8)); }
  if (r.tg !== tg) { r.tg = tg; r.v0 = cur; r.t = 0; }
  r.t = Math.min(r.t + dt, downSec);
  const x = r.t / downSec;
  return r.v0 + (tg - r.v0) * x * x * (3 - 2 * x);
}
function i3dW(e, dx, dy) {   // 地の ずらしの 重み（1 = 瞳孔の かたまり・0 = フチ）
  const rx = (e.lrx / 1.12) * I3D.R, ry = (e.lry / 1.12) * I3D.R;
  const t = clamp((Math.sqrt((dx / rx) ** 2 + (dy / ry) ** 2) - I3D.P) / (1 - I3D.P), 0, 1);
  return 1 - t * t * (3 - 2 * t);
}
function i3dStep(dt) {
  const on = I3D.has && (tune.iris3dIn > 0 || tune.iris3dHl > 0), t = nowT / 1000;
  const fadeSec = q.has('i3d_fade') ? I3D.fade : (tune.iris3dFade || 0);
  const hold = I3D_STILL || gkRun.on || t < life.noSqUntil || !!(HANDS && HANDS.active()) || I3D_DIFFS.some((k) => (diffW[k] || 0) > 0.003);
  const tg = on && !hold ? 1 : 0;
  if (I3D_STILL || !on) { I3D.g = tg; I3D.rg.tg = tg; I3D.rg.v0 = tg; }
  else I3D.g = i3dRamp(I3D.rg, I3D.g, tg, dt, fadeSec);
  const holdA = I3D_STILL || gkRun.on || t < life.noSqUntil || !!(HANDS && HANDS.active()), ta = holdA ? 0 : 1;   // 瞳の動く幅: 確定した 演技・手の間は 1 倍
  if (I3D_STILL) { I3D.ga = 0; I3D.rga.tg = 0; I3D.rga.v0 = 0; }
  else I3D.ga = i3dRamp(I3D.rga, I3D.ga, ta, dt, fadeSec);
  let moved = false;
  const kI = tune.iris3dIn, kH = tune.iris3dHl, ks = kI + kH, kUp = tune.iris3dUp || 0;
  const soft = (v) => { const a = Math.abs(ks * v); if (a <= I3D.T) return 1; return (I3D.T + (I3D.M - I3D.T) * Math.tanh((a - I3D.T) / (I3D.M - I3D.T))) / a; };
  for (const e of [eyes.R, eyes.L]) {
    if (!e.i3d) e.i3d = [0, 0, 0, 0];
    if (!on || I3D.g <= 0.001) { e.i3d.fill(0); continue; }
    const gb = e.gb || [P_OF.gazeX.def, P_OF.gazeY.def];
    const gx = gazePx(e.gx, 20, 14, 22, gb[0]) - (e.g0x ?? P_OF.gazeX.def) * 20;   // 目線で 動いた 画素（実際に 描く 位置 − 正面の 位置。瞳を 開く 値 irisSpread は 基準に 含める）
    const gy = gazePx(e.gy, 13, 10, 18, gb[1]) - P_OF.gazeY.def * 13;
    const uI = gy < 0 ? (q.has('i3d_upi') ? I3D.upI : Math.max(0, 1 - 0.5 * kUp)) : 1;
    const uH = gy < 0 ? (q.has('i3d_uph') ? I3D.upH : Math.max(0, 1 - 0.7 * kUp)) : 1;
    const fx = soft(gx), fy = soft(gy), g = I3D.g;
    e.i3d[0] = g * kI * gx * fx; e.i3d[1] = g * kI * uI * gy * fy; e.i3d[2] = g * kH * gx * fx; e.i3d[3] = g * kH * uH * gy * fy;
    if (Math.abs(gx) + Math.abs(gy) > 0.02) moved = true;
  }
  I3D.use = on && I3D.g > 0.001 && moved;
}
function eyePart(L, key) {
  const e = eyes[key], sel = key === 'R' ? EYE_R : EYE_L, n = L.name;
  const isIris = /瞳ベース|瞳孔|^ハイライト|ハート|しいたけ|ぐるぐる|うるうる|怒り瞳|闇|^瞳3D/.test(n);   // 瞳3D: 実験 38
  const p = { cell: 12, sel1: FACE, sel2: NONE };
  if (isIris) {
    p.sel2 = sel;
    const hl = /^ハイライト/.test(n) ? 0.8 : 1;   // ハイライトは少しだけ遅れて動く（瞳に奥行きが出る）
    // 瞳の中心まわりに伸び縮みさせる。全体を少し（ふちごと）、まん中ほど大きく（レンズ。ふちは動かさず、中の模様と光だけがふくらむ）
    p.cell = 8;
    const isHl = /^ハイライト/.test(n), isWavy = /^うるうる/.test(n);   // 実験 24: うるうるの瞳は ふちが 波打つ
    const i3d = n.startsWith('瞳3D地') ? 1 : n.startsWith('瞳3D光') ? 2 : 0;   // 実験 38: 瞳の立体感の 地（1）・光（2）
    p.deform = (x, y, out) => {
      const j = e.jig, k = isHl ? 1.4 : 1;   // ハイライトは少し大きくゆれる
      let dx = x - e.cx, dy = y - e.cy;
      if (i3d && I3D.use && e.i3d) {   // 実験 38: ぷるん・レンズ・瞳の大きさより 前に ずらす（瞳が 小さくなると、ずれも 小さく）
        if (i3d === 1) { const w = i3dW(e, dx, dy); dx -= e.i3d[0] * w; dy -= e.i3d[1] * w; }
        else { dx += e.i3d[2]; dy += e.i3d[3]; }
      }
      const r2 = (dx * dx) / (e.lrx * e.lrx) + (dy * dy) / (e.lry * e.lry);
      const m = r2 < 1 ? Math.pow(1 - r2, 2.2) : 0;
      const P = eyeTune.puru * USER.puru, Lm = eyeTune.lens * USER.puru * m * 4;
      const sx = 1 + P * j.px * (0.15 + Lm * 0.32) + eyeTune.shimmer * USER.puru * 4 * m * j.sh;
      const sy = 1 + P * j.py * (0.15 + Lm * 0.28) - eyeTune.shimmer * USER.puru * 4 * m * j.sh * 0.45;
      const ik = (1 + 0.2 * (F.irisSize || 0)) * toonIris * Math.max(0.08, 1 + ex.irisK);   // 表情の「瞳の大きさ」（見開きで小さく）。toonIris: びっくりの瞬間に、点になる（ふだんは 1）
      let wv = 1;
      if (isWavy) { const th = Math.atan2(dy, dx), t = nowT / 1000, A = 0.035 + 0.03 * plateTalk.k; wv = 1 + A * Math.sin(6 * th - t * 6.5) + A * 0.5 * Math.sin(4 * th + t * 4.1); }
      const ls = eyeTune.lidSquash > 0 ? Math.min(eyeTune.lidSquash * Math.pow(e.blk || 0, SQSH.p), 2) : 0;   // 実験 35: まばたきの つぶれ（0 なら 前と同じ）
      const qy = ls > 0 ? Math.max(1 - SQSH.a * ls, 0.3) : 1, qx = ls > 0 ? 1 + SQSH.b * ls : 1;
      const px = e.cx + dx * sx * ik * wv * qx + j.jx * k, py = e.cy + dy * sy * ik * wv * qy + (1 - qy) * (e.lry / 1.12) * ik + j.jy * k;
      const gb = e.gb || [P_OF.gazeX.def, P_OF.gazeY.def];   // 実験 38e: 瞳の動く幅の 倍率は、ここからの 差にだけ（表情の 横目・瞳を 開く 値には 掛けない）
      e.group.apply(px + gazePx(e.gx, 20, 14, 22, gb[0]) * hl, py + gazePx(e.gy, 13, 10, 18, gb[1]) * hl + (1 - Math.min(e.open, 1)) * 10, out);
    };
    if (n.startsWith('瞳孔')) p.alpha = () => 1 - Math.max(diffW['ハート'] || 0, diffW['しいたけ'] || 0, diffW['ぐるぐる'] || 0, diffW['うるうる'] || 0, diffW['怒り瞳'] || 0);
    if (n.startsWith('瞳ベース')) p.alpha = () => (I3D.use ? 0 : 1);   // 実験 38: 2 層を 描く コマは 描かない（半透明で 混ぜない = 透けない）
  } else if (n.startsWith('目コマ')) {
    // 差分シートの途中のコマ（白目・瞳ごと描いてある絵）。位置は動かさない。顔の輪郭の内側だけに描く
    const k = +n.charAt(3) - 1;
    p.deform = (x, y, out) => e.group.apply(x, y, out);
    p.alpha = k === 5 ? () => e.nw : () => e.fw[k] || 0;   // 目コマ6 は、笑って細めた目
  } else if (/^(閉じ目|笑い目)/.test(n)) {
    p.lashFree = true;
    // 清書した閉じ目。位置は動かさない（閉じる途中のわずかな間だけ、上から下りてくる）
    const sm = n.startsWith('笑い目');
    p.deform = (x, y, out) => e.group.apply(e.lashX(x), y - Math.min(e.open, 0.3) * e.H * 0.5, out);
    p.alpha = () => e.cb * (e.hasSmile ? (sm ? e.smile : 1 - e.smile) : 1);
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
    // 実験 54c（model.json の keyEyeWhiteFade: [消えきる開き, 見えきる開き]。書かなければ 0.05〜0.16 = 前と同じ。ためし: URL の kwf=0.02,0.06）:
    // 閉じる直前に、白目と瞳を薄くする幅。広いと、細く開いた目の中身が、半透明に透けて見える
    if (n.startsWith('白目')) { const a0 = p.alpha || one; p.alpha = () => a0() * (e.ke ? sstep(KWF[0], KWF[1], e.ke.apert) : sstep(0.01, 0.08, e.open)); }
    if (e.hasClosed) { const a1 = p.alpha || one; p.alpha = () => a1() * e.ob; }   // 清書した閉じ目（と、途中のコマ）と入れ替わる
  }
  return p;
}
const KWF = (() => { const u = new URLSearchParams(location.search).get('kwf'), v = u ? u.split(',').map(Number) : model.keyEyeWhiteFade;
  return Array.isArray(v) && v.length === 2 && v[1] > v[0] ? v : [0.05, 0.16]; })();
const BROW_AMP = typeof model.browAmp === 'number' ? model.browAmp : 16;
const browAdd = { R: 0, L: 0 };   // 片方の眉だけの上下（生きている感が入れる。ふだんは 0）
let toonIris = 1;                   // 瞳の大きさの倍率（カートゥーン度が、瞬間だけ小さくする。ふだんは 1）
function browPart(L, key) {
  const g = brows[key], side = key === 'R' ? 1 : -1;
  return {
    cell: 14,
    deform: (x, y, out) => {
      const a = F.browAngle * side * 0.3, lx = x - g.ax, ly = y - g.ay;
      const ca = Math.cos(a), sa = Math.sin(a);
      const bend = F.browForm ? -F.browForm * 11 * (1 - Math.min(1, (lx / (0.5 * L.w)) ** 2)) : 0;   // まん中が上がる（+）・下がる（−）
      g.apply(g.ax + lx * ca - ly * sa, g.ay + lx * sa + ly * ca - (F.browY + browAdd[key]) * BROW_AMP + bend, out);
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
  const n = L.name;
  if (/^リボン[12]/.test(n) || n === 'リボン1 影R' || n === 'リボン1 影L') {
    const s = SWAY.ribbon, root = 1500, len = 260, isTail = /リボン2/.test(n);
    return { cell: 40, deform: (x, y, out) => {
      const t = clamp((y - root) / len, 0, 1);
      bodyT(x + (isTail ? len * s.phi * 0.5 * t * t : 0), y, out);
    } };
  }
  if (n === 'えり裏') return { cell: BTW.cell, deform: (x, y, out) => bodyT(x, y, out, 0, BTW.back) };   // えりの裏（首の後ろ）は、ひねりの軸より奥
  // えりの後ろのふち・首の後ろを回るバンド（体の絵から分けて、首の下に重ねたレイヤー）: 首のそばでは、軸より奥（前のえりと、逆へ動く。輪が回って見える）
  // 首の裏の髪: 首の裏に敷く 1 色の塗り（後ろの髪より下の層。下を向く・かしげる・ひねるときの すき間から、背景が見えないように）。首の後ろの物と 同じ奥行きで動かす
  if (n === 'えり後ろ' || n === '首の裏の髪') return { cell: BTW.cell, deform: (x, y, out) => bodyT(x, y, out, 0, BTW.rear) };
  return { cell: BTW.cell, deform: (x, y, out) => bodyT(x, y, out) };
}

// 耳（ピアスの板も、付け根で同じ動きを使う）
function earDeform(x, y, out) {
  const sgn = x < HX ? -1 : 1, Rf = SKIN.R(y) + EDGE_BAND, xe = HX + sgn * Rf;
  surfMap(SKIN, xe, y, tmp2);                       // その高さでの顔の端の行き先
  const tl = tiltT * (y - TILT_Y0);                 // 斜めのときの傾きのぶんは、耳の全体に、そのまま足す（先だけ残さない）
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
//            surf: 'hair'（頭の髪の面。既定）| 'skin'（顔の面）| 'ear'（耳）| 'side'（頭の横から外へ出た物）| 'hat'（帽子・傘の面）, z, zx（'side' だけ） }
//   'side': 奥行き z（顔の半幅の割合）の点として回し、横を向くと、向いた側へは細く、反対側へは広く見せる（zx。makeGroup と同じ）
//   stand: true（上へ伸びる毛 sprout は、書かなければ true。ほかは false = 前と同じ）: 面から立っている物。位置は、付いている点と同じに動かし、
//          向きは、頭のかしげだけを写す（面の縮みは写さない）。面に寝ている物（ヘアピン）は、面と一緒に縮むが、面から立つ毛は、縮まない。
//          写すと、右を向いたときだけ幅が 1 割 狭くなり（左では狭くならない）、下を向くと高さが 6% 縮んだ
const FRAME_H = 12;
function makeFrame(spec, ax0, ay0, standDef = false) {
  const ax = spec.anchor ? spec.anchor[0] : ax0, ay = spec.anchor ? spec.anchor[1] : ay0;
  const stand = typeof spec.stand === 'boolean' ? spec.stand : standDef;
  const f = { ax, ay, stamp: -1, p: [0, 0], J: [1, 0, 0, 1] }, o0 = [0, 0], o1 = [0, 0], o2 = [0, 0];
  let F = null, g = null;
  const resolve = () => {
    if (spec.follow && CLUMP_DEF[spec.follow]) F = CLUMP_DEF[spec.follow];
    else if (spec.surf === 'skin') F = (x, y, o) => { surfMap(SKIN, x, y, o); headPose(o); };
    else if (spec.surf === 'ear') F = earDeform;
    else if (spec.surf === 'hat') F = (x, y, o) => { surfMap(SHELL.hat, x, y, o); hairPose(x, y, o); };   // 帽子・傘の面（attach: 'hat' と同じ計算）。傘から下がる固い鎖を、hang と組にして使う
    else if (spec.surf === 'side') { g = makeGroup(ax, ay, (typeof spec.z === 'number' ? spec.z : 0.3) * R0, typeof spec.zx === 'number' ? spec.zx : 1, 0); F = (x, y, o) => g.apply(x, y, o); }
    else if (CLUMPS) F = (x, y, o) => { surfMap(SHELL.clumpFront, x, y, o); clumpPose(x, y, o); };
    else F = (x, y, o) => { surfMap(SHELL.bangs, x, y, o); hairPose(x, y, o); };
  };
  f.update = () => {
    if (f.stamp === frameT) return;
    f.stamp = frameT;
    if (!F) resolve();
    if (g) g.update();
    if (stand) {
      F(ax, ay, o0);
      f.p[0] = o0[0]; f.p[1] = o0[1];
      const a = Math.atan2(pose.sr, pose.cr), ca = Math.cos(a), sa = Math.sin(a);
      f.J[0] = ca; f.J[1] = -sa; f.J[2] = sa; f.J[3] = ca;
      return;
    }
    F(ax, ay, o0); F(ax + FRAME_H, ay, o1); F(ax, ay + FRAME_H, o2);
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
function classify(L) {
  const n = L.name, path = L.path;
  if (PHYS_BY_LAYER[n]) return physPart(L, PHYS_BY_LAYER[n]);
  // model.json の eyeAttach（レイヤーの名前の一覧。書かなければ、無し = 前と同じ）: 肌の絵から分けた、目のすぐ下の印（ほほの斜線・点）。
  // 肌の絵に入れたままだと、下を向くと、目が印の上へ滑って隠れ、上を向くと、印が口の横まで取り残される。顔の輪郭の内側だけに描く
  if ((model.eyeAttach || []).includes(n)) return eyeFollowPart(FACE);
  // ピンごとに分けた髪飾り（model.json の rigidPins。組み立ての道具の pin_split）: 1 本ずつ、留めている房に付いた固い板として動かす
  if (model.rigidPins && model.rigidPins[n]) { const f = pinFrame(n); return { cell: 40, deform: (x, y, out) => f.apply(x, y, out) }; }
  if (CLUMPS && CLUMPS[n]) return clumpPart(L, CLUMPS[n]);
  if (HFIELD && LOCKS[n]) return lockPart(L, LOCKS[n]);
  if (HFIELD && HBASES[n]) return basePart(L, HBASES[n]);
  if (path === '結び髪') {
    const grp = n === '下髪' ? 'tail' : n === 'アホ毛' ? 'ahoge' : null;
    return hairPart(L, grp, HAIR_SHELL[n], L.y + (n === 'アホ毛' ? L.h : 0), n === 'アホ毛' ? -L.h : L.h);
  }
  if (path === '後ろ髪') {
    // 後頭部と、model.json の hairRigid に名前のあるレイヤー（後ろ髪の下地など）は、頭に付けたまま動かす（ばねで揺らさない）
    // 房のモデルでは、房のほかの後ろ髪（後頭部・下地）は、頭に付けたまま
    const rigid = n === '後頭部' || !!CLUMPS || (model.hairRigid || []).includes(n);
    // 毛束のモデルでは、後頭部も、毛束・下地と同じ奥行きにする（振り向いたとき、後頭部だけずれないように）
    return hairPart(L, rigid ? null : 'back', (CLUMPS && n === '後頭部' ? SHELL.clumpBack : HFIELD && n === '後頭部' ? SHELL.back2 : HAIR_SHELL[n]) || SHELL.back2, 560, L.y + L.h - 560);
  }
  if (n === '首') {
    return { cell: 40, deform: (x0, y, out) => {
      // あごの裏に隠れている上の端は、内側へすぼめておく（あごが動いたとき、切り口の角がのぞかないように）
      // 首を上まで描いてあるモデル（model.json の neck.complete）では、すぼめない・顔と一緒に動かさない。
      // すぼめると顔を上げたとき細く見え、顔と一緒に動かすと横を向いたとき首の上だけずれる
      const x = NECK_COMPLETE ? x0 : 1500 + (x0 - 1500) * lerp(0.3, 1, sstep(985, 1130, y));
      // 首は、ひねりの軸の上にある。付け根だけ、えりに少しついていく（nb）。ひねっている間は、付け根を、えりの下で少し広げる（nw）:
      // えりの内側のふちは、首のそばで 20 画素ほど動くので、首の端が、えりの下に 十分 入っていないと、すき間が開く
      const nk = sstep(BTW.ny0, BTW.ny1, y), nwid = 1 + BTW.nw * Math.min(Math.abs(body.turn) / 0.25, 1) * sstep(BTW.ny0 + 40, BTW.ny1 + 60, y);
      bodyT(BTW.cx + (x - BTW.cx) * nwid, y, out, 0, lerp(BTW.neck, BTW.nb, nk));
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
  if (path === '頭/前髪') return hairPart(L, (model.hairRigid || []).includes(n) ? null : bangsGroup(n), CLUMPS ? SHELL.clumpFront : SHELL.bangs, L.y, L.h);
  // model.json の pinAttach が "skin" なら、髪飾りを、頭の面に沿って点ごとに動かす（頭の左右の上に 2 つある結び目のリボンなど。
  // 前髪の上のヘアピン用の pin は、奥行きが前髪と同じで、1 つの塊として動くので、頭の横の飾りは、横を向くと内側へ動きすぎる）。書かなければ前と同じ
  if (path === '頭/ピン留め') return model.pinAttach === 'skin' ? { cell: 30, deform: (x, y, out) => { surfMap(SKIN, x, y, out); headPose(out); } } : groupPart(pin, 30);
  if (path === '頭/帽子') return hairPart(L, 'bangs', SHELL.hat, L.y, L.h, HAT_SWAY);
  if (path.startsWith('表情差分')) {
    const key = n.replace(/[RL]$/, '');
    let p;
    if (/ハート|しいたけ|ぐるぐる|うるうる|怒り瞳|闇|^瞳3D/.test(n)) p = eyePart(L, L.x + L.w / 2 < HX ? 'R' : 'L');   // 瞳3D: 実験 38
    else if ((model.diffAttach || {})[key] === 'eye') {
      // model.json の diffAttach: {"涙": "eye"} のように書いた差分は、目と同じ動きにする（書かなければ、肌の面に貼る = 前と同じ）。
      // 目のすぐ下に描いた涙・汗の粒を、肌の面に貼ったままにすると、斜め下で、粒が瞳の上に重なる（eyeFollowPart）
      p = eyeFollowPart(NONE);
    }
    else if (/^涙玉/.test(n)) p = eyeFollowPart(NONE);   // 実験 24: 涙の玉は、目と 同じ動き（肌の面に 貼ると、顔を向けたとき 目から ずれる）
    else p = skinPart(/汗|涙/.test(n) ? NONE : FACE);
    if (/^涙玉/.test(n)) {   // 実験 24: 丸い 涙の玉。まわりの点ごとに 少しずつ ずれた 小さな ゆれ（ぷるぷる）
      const d0 = p.deform; p.cell = 12;
      p.deform = (x, y, out) => { const t = nowT / 1000, ph = x * 0.013; d0(x + 1.6 * Math.sin(t * 6.3 + ph * 5), y + 2.2 * Math.sin(t * 5.1 + ph * 7) + 1.2 * Math.sin(t * 11 + ph * 3), out); };
    }
    if (/^涙流/.test(n)) {   // 実験 24: 流れる涙。たまった所は 小さく 波打ち、ほほの筋は 波が 下へ 流れる（左右に ゆれながら）
      const d0 = p.deform, ty = L.y, th = L.h; p.cell = 10;
      p.deform = (x, y, out) => {
        const t = nowT / 1000, fl = sstep(0.14, 0.5, (y - ty) / th);
        d0(x + (1.5 + 6.5 * fl) * Math.sin(y * 0.042 - t * 7.5), y + 2.4 * (1 - fl) * Math.sin(x * 0.05 - t * 5) + 3 * fl * Math.sin(y * 0.03 - t * 9), out);
      };
    }
    const a0 = p.alpha || one;
    p.alpha = key === '赤面' ? () => a0() * Math.max(diffW[key] || 0, F.cheek || 0) : () => a0() * (diffW[key] || 0);
    if (/^瞳3D/.test(n)) p.alpha = () => (I3D.use ? 1 : 0);   // 実験 38: 表情の 重みでは なく、つまみと 合図で
    p.diff = key;
    if (/^顔(目|口)_/.test(n)) {
      p.plate = n.charAt(1) === '目' ? 'eye' : 'mouth'; p.sel1 = NONE; PLATES.push(p);
      if (p.plate === 'mouth') {
        // 実験 24: 差し替えの口で 喋る。ふつうは、声が 小さい間は 縦に 縮め（閉じぎみ）、大きいと もとの形まで 開く。
        // faceExprs の mouthTalk: "wave" の口は、開け閉めの代わりに、波が 横へ 流れる（上のふちと 下のふちが 逆に 動く）。黙っている間も 小さく 震え、喋ると 大きく 速くなる
        const nmP = n.slice(3), d0 = p.deform, mx = L.x + L.w / 2, ay = L.y + L.h * 0.28, my = L.y + L.h / 2, ayB = L.y + L.h * 0.86;   // ayB: 演技で 叫んでいる間の 支点（下のふちを 動かさない = あごの線が 口の下から ちらつかない）
        const wave = Object.values(model.faceExprs || {}).some((fe) => fe.mouth === nmP && fe.mouthTalk === 'wave');
        p.cell = 10;
        // 実験 26: faceExprs に "mouthFlat": 1 と 書いた口（あごから 大きく はみ出す 叫び口）は、口の所（上くちびるの あたり）の 顔の面の 動きを、1 枚の板として 写す。
        //   点ごとに 顔の面へ 貼ると、あごの外では 面の幅が 無くて ゆがみ、横を向いたとき、口が 斜めに 流れた（舌を 垂らしたように 見えた）。書かなければ 前と同じ
        const flat = Object.values(model.faceExprs || {}).some((fe) => fe.mouth === nmP && fe.mouthFlat), fE = 30, fC = [0, 0], fA = [0, 0], fB = [0, 0];
        const dF = !flat ? d0 : (X, Y, out) => {
          d0(mx + fE, ay, fA); d0(mx - fE, ay, fB); const jxx = (fA[0] - fB[0]) / (2 * fE), jxy = (fA[1] - fB[1]) / (2 * fE);
          d0(mx, ay + fE, fA); d0(mx, ay - fE, fB); let jyx = (fA[0] - fB[0]) / (2 * fE), jyy = (fA[1] - fB[1]) / (2 * fE);
          if (MF_SH !== 1) { const l2 = jxx * jxx + jxy * jxy || 1, sh = (jyx * jxx + jyy * jxy) / l2 * (MF_SH - 1); jyx += jxx * sh; jyy += jxy * sh; }   // 横を向いたときの 斜めの流れ（たての線の 傾き）を 弱める（URL の mf_sh= で 試せる。1 = そのまま・0 = 傾けない）
          d0(mx, ay, fC);
          out[0] = fC[0] + jxx * (X - mx) + jyx * (Y - ay); out[1] = fC[1] + jxy * (X - mx) + jyy * (Y - ay);
        };
        const pos = (x, y, out) => { const k = 1 + ex.mouthBig; dF(mx + (x - mx) * k, my + (y - my) * k + ex.mouthDy, out); };   // 表情の mouthBig・mouthDy
        p.deform = wave
          ? (x, y, out) => {
            const k = plateTalk.k, A = L.h * (0.03 + 0.08 * k * (0.35 + 0.65 * plateTalk.open)), ph = (x - L.x) / L.w * TAU * 1.5 - (nowT / 1000) * (4 + 9 * k), sd = clamp((y - my) / (L.h * 0.5), -1, 1);
            pos(x + A * 0.3 * Math.cos(ph) * sd, my + (y - my) * (1 - 0.2 * k * (1 - plateTalk.open)) + A * Math.sin(ph) * sd, out);
          }
          : (x, y, out) => { const k = plateTalk.k * (1 - plateTalk.open), a = ay + (ayB - ay) * (gkAdd.yell || 0); pos(mx + (x - mx) * (1 + 0.07 * k), a + (y - a) * (1 - 0.58 * k), out); };
      }
    }   // 差し替えの目・口。まつげ・大きな口は、顔の輪郭の外へ 出てよい
    return p;
  }
  return null;
}

// ---- 口 --------------------------------------------------------------------
const mouth = (() => {
  const c = model.curves.mouth, lineL = byName['下唇線'], lipL = byName['リップ'], inL = byName['口内'], tongueL = byName['舌'];
  const cx = (c.xa + c.xb) / 2, hw0 = (c.xb - c.xa) / 2, n = c.Y.length;
  const yc0 = (c.Y[0] + c.Y[n - 1]) / 2;
  const restY = (x) => { const f = clamp(x - c.xa, 0, n - 1), i = Math.min(Math.floor(f), n - 2); return lerp(c.Y[i], c.Y[i + 1], f - i); };
  const sag0 = (u) => restY(cx + u * hw0) - yc0;      // 元絵の口の線のたるみ
  const restLow = Math.max(...c.Y);
  // ベクターの口用: たるみを左右対称にならして、中央の小さな折れを消す
  const sagC = (u) => sag0(clamp(u, -1, 1));
  const sagS = (u) => (sagC(u - 0.2) + sagC(u) + sagC(u + 0.2) + sagC(-u - 0.2) + sagC(-u) + sagC(-u + 0.2)) / 6;
  const group = makeGroup(cx, yc0, 0.92 * R0, 0, 0, { lead: 0.2, leadFit: MOUTH_LEAD_FIT, asym: 1.0, aw: hw0 * 0.5, fit: [FIT_Z, FIT_Z], round: MOUTH_ROUND, mouthPitch: hw0 });
  const QN = 12;                                      // 口の絵（1 枚の四角）を横に分ける数。横向きで左右を別々に伸び縮みさせるので、細かく分ける
  const N = 44, HT = 9;                               // 線の分割数、線画像の半分の太さ
  const up = new Float32Array((N + 1) * 2), lo = new Float32Array((N + 1) * 2);
  const m = {
    group, fill: stripMesh((N + 1) * 2), lineU: stripMesh((N + 1) * 2), lineD: stripMesh((N + 1) * 2),
    inside: stripMesh(4), tongue: stripMesh(4), lip: stripMesh(2 * (QN + 1)),
    tex: { line: makeTexture(lineL.img), lip: makeTexture(lipL.img), inside: makeTexture(inL.img), tongue: makeTexture(tongueL.img) },
    open: 0,
  };
  // ベクターの口（model.json の mouthVector があるとき）。毎フレーム、口の形を 2D キャンバスに曲線で描いて 1 枚の絵として貼る。
  // 画像を引き伸ばさないので、開閉してもふちがなめらか
  const vec = model.mouthVector || null;
  let vcv = null, vctx = null, vsc = 1, vx0 = 0, vy0 = 0, vx1 = 0, vy1 = 0;
  if (vec) {
    vx0 = cx - hw0 * 2.0; vx1 = cx + hw0 * 2.0; vy0 = yc0 - hw0 * 1.0; vy1 = yc0 + hw0 * (vec.style === 2 ? 2.4 : 1.8);
    const vw = vec.style === 2 ? 896 : 640;
    vsc = vw / (vx1 - vx0);
    vcv = document.createElement('canvas'); vcv.width = vw; vcv.height = Math.ceil((vy1 - vy0) * vsc);
    vctx = vcv.getContext('2d');
    m.vecQ = stripMesh(2 * (QN + 1));
    m.tex.vec = makeTexture(vcv);
  }
  // 点列をなめらかな曲線でつなぐ（中点を通る 2 次ベジェ）
  function smoothPath(ctx, pts, n, move) {
    const X = (i) => (pts[i * 2] - vx0) * vsc, Y = (i) => (pts[i * 2 + 1] - vy0) * vsc;
    if (move) ctx.moveTo(X(0), Y(0)); else ctx.lineTo(X(0), Y(0));
    for (let i = 1; i < n; i++) ctx.quadraticCurveTo(X(i), Y(i), (X(i) + X(i + 1)) / 2, (Y(i) + Y(i + 1)) / 2);
    ctx.lineTo(X(n), Y(n));
  }
  // 太さが両端で細くなる線（描いた線のような入り抜き）を、塗りつぶした形として描く
  function taperLine(ctx, pts, w0, color, alpha) {
    if (alpha <= 0.01) return;
    const L = [], Rr = [];
    for (let i = 0; i <= N; i++) {
      const a = Math.max(i - 1, 0), b = Math.min(i + 1, N);
      let tx = pts[b * 2] - pts[a * 2], ty = pts[b * 2 + 1] - pts[a * 2 + 1];
      const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
      const u = -1 + (2 * i) / N, w = w0 * (0.18 + 0.82 * Math.pow(Math.max(0, 1 - u * u), 0.45)) / 2;
      L.push(pts[i * 2] - ty * w, pts[i * 2 + 1] + tx * w); Rr.push(pts[i * 2] + ty * w, pts[i * 2 + 1] - tx * w);
    }
    const rev = []; for (let i = N; i >= 0; i--) rev.push(Rr[i * 2], Rr[i * 2 + 1]);
    ctx.beginPath(); smoothPath(ctx, L, N, true); smoothPath(ctx, rev, N, false); ctx.closePath();
    ctx.globalAlpha = alpha; ctx.fillStyle = color; ctx.fill(); ctx.globalAlpha = 1;
  }
  function drawVector(O, hw, Hm, lowMax, upMin) {
    const ctx = vctx, X = (x) => (x - vx0) * vsc, Y = (y) => (y - vy0) * vsc;
    ctx.clearRect(0, 0, vcv.width, vcv.height);
    const lw = (vec.lineWidth ?? 5) * (1 + 0.25 * sstep(0, 0.4, O));
    if (O > 0.015) {
      const rev = []; for (let i = N; i >= 0; i--) rev.push(lo[i * 2], lo[i * 2 + 1]);
      ctx.save();
      ctx.beginPath(); smoothPath(ctx, up, N, true); smoothPath(ctx, rev, N, false); ctx.closePath();
      const g = ctx.createLinearGradient(0, Y(upMin), 0, Y(lowMax));
      g.addColorStop(0, vec.inside[0]); g.addColorStop(1, vec.inside[1]);
      ctx.fillStyle = g; ctx.fill();
      ctx.clip();
      // 舌: 下からせり上がる丸い形
      const tr = O * Hm * 0.5, tcy = lowMax + tr * 0.25;
      ctx.beginPath(); ctx.ellipse(X(cx), Y(tcy), hw * 0.66 * vsc, Math.max(1, tr) * vsc, 0, 0, Math.PI * 2);
      ctx.fillStyle = vec.tongue; ctx.globalAlpha = sstep(0.12, 0.4, O); ctx.fill(); ctx.globalAlpha = 1;
      // 上の歯: 上の線に沿った白い帯
      const th = Math.min(O * Hm * 0.24, (vec.teethMax ?? 13));
      if (th > 0.6) {
        const band = []; for (let i = N; i >= 0; i--) { const u = -1 + (2 * i) / N; band.push(up[i * 2], up[i * 2 + 1] + th * (0.55 + 0.45 * (1 - u * u))); }
        ctx.beginPath(); smoothPath(ctx, up, N, true); smoothPath(ctx, band, N, false); ctx.closePath();
        ctx.fillStyle = vec.teeth; ctx.fill();
      }
      ctx.restore();
      taperLine(ctx, up, lw, vec.line, sstep(0.02, 0.12, O));
    }
    taperLine(ctx, lo, lw, vec.line, 1);
    gl.bindTexture(gl.TEXTURE_2D, m.tex.vec);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, vcv);
    gl.generateMipmap(gl.TEXTURE_2D);
    quad(m.vecQ, vx0, vy0, vx1, vy1);
  }
  // ---- 口の形 2（mouthVector.style = 2）--------------------------------------
  // 描き方:
  //   ・口角は丸い（上の線が口角を回り込んで、下へ行くほど細くなる）。線は黒でなく、濃いローズ色
  //   ・開いた形は、上がほぼ平らで下がすぼまる「盾」形。すぼめると丸く、笑うと上が弓なり、への字だと山形
  //   ・口の中は、上に暗い帯、下に大きな舌（明るい色から濃い色へのグラデーション）。上の歯は、上の線の下の白いレンズ形
  //   ・歯を見せる口（い・え）は、上下の歯で口の中をふさぐ
  //   ・閉じた線は、端が少し太く丸い。波（ω）を足せる
  const V2 = !!(vec && vec.style === 2);
  const hex = (h) => { const v = parseInt(h.slice(1), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; };
  const mix = (a, b, t) => { const A = hex(a), B = hex(b); return 'rgb(' + A.map((v, i) => Math.round(v + (B[i] - v) * t)).join(',') + ')'; };
  const v2 = { O: 0, Hc: 0, hw: 0, yTop: 0, yBot: 0, Rd: 0, Tt: 0, closed: 1 };
  function shape2() {
    const O = clamp(F.mouthOpen, 0, 1), form = F.mouthForm, Fp = Math.max(form, 0), Fn = Math.max(-form, 0), Wd = F.mouthWidth;
    const Rd = clamp(F.mouthRound, 0, 1), Tt = clamp(F.mouthTeeth, 0, 1), Wv = clamp(F.mouthWave, 0, 1);
    const Tp = clamp(F.mouthTop, -1, 1), Pt = clamp(F.mouthPoint, 0, 1);
    // 表情のぶんの口の形は、口角の上がり下がりだけに効かせる。幅・開きの大きさ・まん中の高さは、表情を足す前の形（fb）で決める
    const fb = F.mouthFormBase ?? form, Bp = Math.max(fb, 0), Bn = Math.max(-fb, 0), kfB = fb >= 0 ? 1 + 0.6 * Bp : 1 - 1.9 * Bn;
    const hw = hw0 * Wd * (1 + 0.14 * Bp - 0.08 * Bn);
    const Hc = O * hw0 * (vec.openMax ?? 1.45) * (1 - 0.25 * Bn) * (0.75 + 0.25 * Math.min(Wd, 1.1) + 0.2 * Rd);   // 中央の開き
    const yk = yc0 - 6 * Fp + 7 * Fn - 0.06 * Hc;                           // 口角の高さ
    const kf = form >= 0 ? 1 + 0.6 * Fp : 1 - 1.9 * Fn;                     // 閉じた線のたるみ（マイナスでへの字）
    const q = lerp(4.5, 2, Rd), aUp = Hc * (0.08 + 0.3 * Rd + 0.3 * Fn + 0.3 * Math.max(Tp, 0)), aSm = Hc * (0.16 * Fp + 0.25 * Math.max(-Tp, 0));
    const pw = lerp(lerp(lerp(lerp(2.1, 2.6, Fp), 3, Fn), 2, Rd), 1.35, Pt), pe = lerp(lerp(0.58, 0.5, Rd), 0.8, Pt);
    const cr = Math.max(Rd, Tt, vec.cornerRound ?? 0.12);                   // 口角の丸さ（すぼめた口・歯を見せる口は丸い。ほかは、とがる）
    const closed = 1 - sstep(0, 0.22, O);
    let lowMax = -1e9, upMin = 1e9;
    for (let i = 0; i <= N; i++) {
      const u = -Math.cos((Math.PI * i) / N), au = Math.abs(u);            // 口角の近くを細かく取る
      const cs = 1 - Math.sqrt(Math.max(0, 1 - Math.pow(au, q)));          // 中央 0 → 口角 1（口角で縦に立つ）
      const wave = -Wv * hw * 0.11 * (Math.cos(2 * Math.PI * u) - 0.25) * (1 - u * u) * closed;
      const rc = Hc * 0.13 * cr * (1 - Math.sqrt(Math.max(0, 1 - Math.pow(au, 9))));   // 口角のすぐ手前で下へ回り込ませる（開いた口の口角を丸くする）
      const yu = yk + sagS(u) * kf * (1 - 0.85 * sstep(0, 0.5, O)) * (1 - 0.85 * Rd * sstep(0, 0.2, O)) + wave - aUp * (1 - cs) + aSm * (1 - 0.8 * Rd) * (1 - u * u) + rc;
      const yl = yu + Hc * Math.pow(Math.max(0, 1 - Math.pow(au, pw)), pe);
      up[i * 2] = lo[i * 2] = cx + u * hw;
      up[i * 2 + 1] = yu; lo[i * 2 + 1] = yl;
      lowMax = Math.max(lowMax, yl); upMin = Math.min(upMin, yu);
    }
    const mid = N >> 1;
    // 上下の位置: 開いた口は、閉じた線の高さを基準に、開きの mouthLift ぶんだけ上へ、残りは下へ広がる
    // （前は口角の高さが基準で、上の線が山なりの口（「お」など）は、上へだけ広がって見えた）
    const restC = yc0 + sagS(0) * kfB, wOpen = sstep(0, 0.25, O);
    // 閉じた口: 線のまん中の高さを、表情を足す前と同じにする（口角だけが上下する）
    const keep = (yc0 - 6 * Bp + 7 * Bn + sagS(0) * kfB) - (yc0 - 6 * Fp + 7 * Fn + sagS(0) * kf);
    const dyAll = ((restC - clamp(F.mouthLift, 0, 1) * Hc) - up[mid * 2 + 1]) * wOpen + keep * (1 - wOpen) + F.mouthY * hw0 * 0.5;
    for (let i = 0; i <= N; i++) { up[i * 2 + 1] += dyAll; lo[i * 2 + 1] += dyAll; }
    lowMax += dyAll; upMin += dyAll;
    Object.assign(v2, { O, Hc, hw, yTop: up[mid * 2 + 1], yBot: lo[mid * 2 + 1], Rd, Tt, closed, lowMax, upMin });
  }
  // 太さを場所ごとに決められる線。wf(u) は太さ（u は -1〜1）
  function varLine(ctx, pts, wf, color, alpha) {
    if (alpha <= 0.01) return;
    const L = [], Rr = [];
    for (let i = 0; i <= N; i++) {
      const a = Math.max(i - 1, 0), b = Math.min(i + 1, N);
      let tx = pts[b * 2] - pts[a * 2], ty = pts[b * 2 + 1] - pts[a * 2 + 1];
      const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
      const w = wf(-Math.cos((Math.PI * i) / N)) / 2;
      L.push(pts[i * 2] - ty * w, pts[i * 2 + 1] + tx * w); Rr.push(pts[i * 2] + ty * w, pts[i * 2 + 1] - tx * w);
    }
    const rev = []; for (let i = N; i >= 0; i--) rev.push(Rr[i * 2], Rr[i * 2 + 1]);
    ctx.beginPath(); smoothPath(ctx, L, N, true); smoothPath(ctx, rev, N, false); ctx.closePath();
    ctx.globalAlpha = alpha; ctx.fillStyle = color; ctx.fill(); ctx.globalAlpha = 1;
  }
  // ---- 口の差分シート（口コマ1〜9: 閉じ・あ・い・う・え・お・小さく開いた口・笑っている口・への字）があるモデルは、
  // 式で描く口の代わりに、描かれた口の絵を切り替えて見せる（アニメの口パクと同じ。キャラごとの口の形になる）。
  // 絵は、ベクターの口と同じキャンバスへ描くので、顔の向きの変形・顔の輪郭での切り抜きは、今までと同じ
  const sheetL = {}; for (let k = 1; k <= 9; k++) { const L = byName['口コマ' + k]; if (L && L.img) sheetL[k] = L; }
  const hasSheet = !!(vec && sheetL[1] && sheetL[2]);
  const sheetW = new Float32Array(10);
  const SHEET_NOM = { 2: 0.6, 3: 0.26, 4: 0.4, 5: 0.45, 6: 0.62, 7: 0.28, 8: 0.92 };   // その絵が、いちばん合う開き
  function drawSheet() {
    const ctx = vctx, X = (x) => (x - vx0) * vsc, Y = (y) => (y - vy0) * vsc;
    ctx.clearRect(0, 0, vcv.width, vcv.height);
    const O = clamp(F.mouthOpen, 0, 1), form = F.mouthForm, Rd = clamp(F.mouthRound, 0, 1), Tt = clamp(F.mouthTeeth, 0, 1);
    const v = (typeof lipNow !== 'undefined' && lipNow.top) || '';   // 口パクで、いま いちばん強い母音
    let k;
    if (O < 0.07) k = form < -0.3 ? 9 : 1;
    else if (v === 'i' || (!v && Tt > 0.55 && O < 0.45)) k = 3;
    else if (v === 'u' || (!v && Rd > 0.6 && O < 0.5)) k = 4;
    else if (v === 'o' || (!v && Rd > 0.6)) k = 6;
    else if (v === 'e') k = O < 0.22 ? 7 : 5;
    else k = O < 0.3 ? 7 : O < 0.84 ? 2 : 8;
    if (!sheetL[k]) k = O < 0.07 ? 1 : 2;
    let k1 = 0, k2 = 0;
    for (let i = 1; i <= 9; i++) {
      sheetW[i] += ((i === k ? 1 : 0) - sheetW[i]) * 0.5;         // 1〜2 コマで切り替える
      if (!k1 || sheetW[i] > sheetW[k1]) { k2 = k1; k1 = i; } else if (!k2 || sheetW[i] > sheetW[k2]) k2 = i;
    }
    const put = (i, a) => {
      const L = sheetL[i]; if (!L || a < 0.03) return;
      // 開きに合わせて、上のふちを動かさずに、縦に少しだけ伸び縮みさせる（絵と絵のあいだを、なめらかにつなぐ）
      const nom = SHEET_NOM[i], sy = nom ? clamp(lerp(1, O / nom, 0.45), 0.82, 1.15) : 1;
      ctx.globalAlpha = Math.min(1, a);
      ctx.drawImage(L.img, X(L.x), Y(L.y), L.w * vsc, L.h * vsc * sy);
    };
    put(k1, 1);
    if (k2 && k2 !== k1) put(k2, sheetW[k2] / Math.max(sheetW[k1], 1e-3));
    ctx.globalAlpha = 1;
    gl.bindTexture(gl.TEXTURE_2D, m.tex.vec);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, vcv);
    gl.generateMipmap(gl.TEXTURE_2D);
    quad(m.vecQ, vx0, vy0, vx1, vy1);
  }
  function drawVector2() {
    if (hasSheet) return drawSheet();
    const ctx = vctx, X = (x) => (x - vx0) * vsc, Y = (y) => (y - vy0) * vsc;
    const { O, Hc, hw, yTop, yBot, Rd, Tt, closed } = v2;
    ctx.clearRect(0, 0, vcv.width, vcv.height);
    const lw = (vec.lineWidth ?? 5) * (1 + 0.15 * sstep(0, 0.4, O));
    const openA = 1 - closed;
    const gl0 = vec.gloss ?? 0.6;
    if (gl0 > 0.01) {
      const gy = Y(v2.lowMax + lw * 0.5 + hw0 * 0.1), gr = hw0 * 0.62 * vsc, gx = X(cx);
      const gg = ctx.createRadialGradient(gx, gy, 0, gx, gy, gr);
      gg.addColorStop(0, vec.glossColor || 'rgba(255,150,165,0.42)'); gg.addColorStop(1, 'rgba(255,150,165,0)');
      ctx.save(); ctx.globalAlpha = gl0; ctx.translate(0, gy); ctx.scale(1, 0.55); ctx.translate(0, -gy);
      ctx.fillStyle = gg; ctx.fillRect(gx - gr, gy - gr, gr * 2, gr * 2); ctx.restore();
      ctx.globalAlpha = gl0; ctx.fillStyle = '#ffffff';
      ctx.beginPath(); ctx.ellipse(gx, Y(v2.lowMax + lw * 0.5 + hw0 * 0.11), hw0 * 0.075 * vsc, hw0 * 0.04 * vsc, 0, 0, Math.PI * 2); ctx.fill();
      ctx.globalAlpha = 1;
    }
    const tongueLight = vec.tongueLight || mix(vec.tongue, '#ffe3d2', 0.5), lowLine = vec.lowLine || mix(vec.line, vec.tongue, 0.35);
    if (O > 0.012) {
      const rev = []; for (let i = N; i >= 0; i--) rev.push(lo[i * 2], lo[i * 2 + 1]);
      ctx.save();
      ctx.beginPath(); smoothPath(ctx, up, N, true); smoothPath(ctx, rev, N, false); ctx.closePath();
      const g = ctx.createLinearGradient(0, Y(yTop), 0, Y(yBot));
      g.addColorStop(0, vec.inside[0]); g.addColorStop(1, vec.inside[1]);
      ctx.fillStyle = g; ctx.fill();
      ctx.clip();
      // 舌: 口の下側を大きく占める。小さく開いた口は、ほぼ全部が舌の色
      const band = Hc * lerp(0.2, 0.44, sstep(0.2, 0.7, O));
      const tTop = yTop + band, ry = Math.max(2, yBot - tTop) * 1.1, rx = hw * 1.04;
      const tg = ctx.createLinearGradient(0, Y(tTop), 0, Y(yBot));
      tg.addColorStop(0, tongueLight); tg.addColorStop(1, vec.tongue);
      ctx.beginPath(); ctx.ellipse(X(cx), Y(tTop + ry), rx * vsc, ry * vsc, 0, 0, Math.PI * 2);
      ctx.fillStyle = tg; ctx.fill();
      const hr = hw * 0.55 * vsc, hx = X(cx - hw * 0.12), hy = Y(tTop + (yBot - tTop) * 0.42);
      const hg = ctx.createRadialGradient(hx, hy, 0, hx, hy, hr);
      hg.addColorStop(0, 'rgba(255,255,255,0.20)'); hg.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = hg; ctx.fillRect(hx - hr, hy - hr, hr * 2, hr * 2);
      // 上の歯: 上の線のすぐ下の、白いレンズ形
      // 下の歯（両わきの小さな白）: 大きく開いた、すぼめていない口だけ
      const sa = sstep(0.5, 0.75, O) * (1 - Rd) * (1 - Tt) * sstep(0.85, 1.0, hw / hw0);
      if (sa > 0.01) {
        ctx.globalAlpha = sa; ctx.fillStyle = vec.teeth;
        for (const sg of [-1, 1]) { ctx.beginPath(); ctx.ellipse(X(cx + sg * hw * 0.66), Y(tTop + (yBot - tTop) * 0.2), hw * 0.055 * vsc, hw * 0.085 * vsc, sg * 0.5, 0, Math.PI * 2); ctx.fill(); }
        ctx.globalAlpha = 1;
      }
      // 上の歯: 上の線に沿った、白い三日月
      const ta = sstep(0.16, 0.4, O) * (1 - Tt);
      if (ta > 0.01) {
        const th = Math.min(Hc * 0.15, vec.teethMax ?? 16), cres = [];
        for (let i = N; i >= 0; i--) { const u = -Math.cos((Math.PI * i) / N); cres.push(up[i * 2], up[i * 2 + 1] + th * Math.pow(Math.max(0, 1 - Math.pow(u / 0.86, 2)), 0.7)); }
        ctx.globalAlpha = ta; ctx.fillStyle = vec.teeth;
        ctx.beginPath(); smoothPath(ctx, up, N, true); smoothPath(ctx, cres, N, false); ctx.closePath(); ctx.fill();
        ctx.globalAlpha = 1;
      }
      // 八重歯: 上の線から下がる、小さな三角（画面右側）。口を開けたときだけ見える
      const Fg = clamp(F.mouthFang, 0, 1) * sstep(0.1, 0.3, O) * (1 - Tt);
      if (Fg > 0.02) {
        const yUp = (u) => { const f = clamp((N * Math.acos(clamp(-u, -1, 1))) / Math.PI, 0, N - 1e-6), i = Math.floor(f); return lerp(up[i * 2 + 1], up[i * 2 + 3], f - i); };
        const u0 = 0.36, u1 = 0.64, fh = Math.min(Hc * 0.46, hw * 0.34);
        ctx.globalAlpha = Fg; ctx.fillStyle = vec.teeth;
        ctx.beginPath();
        ctx.moveTo(X(cx + u0 * hw), Y(yUp(u0) - 1));
        ctx.lineTo(X(cx + u1 * hw), Y(yUp(u1) - 1));
        ctx.quadraticCurveTo(X(cx + (u0 * 0.35 + u1 * 0.65) * hw), Y(yUp(0.5) + fh * 0.55), X(cx + (u0 * 0.55 + u1 * 0.45) * hw), Y(yUp(0.5) + fh));
        ctx.quadraticCurveTo(X(cx + (u0 * 0.8 + u1 * 0.2) * hw), Y(yUp(0.5) + fh * 0.45), X(cx + u0 * hw), Y(yUp(u0) - 1));
        ctx.closePath(); ctx.fill(); ctx.globalAlpha = 1;
      }
      // 歯を見せる口: 上下の歯で口の中をふさぐ
      if (Tt > 0.02) {
        const bu = [], bl = [];
        for (let i = N; i >= 0; i--) { const u = -Math.cos((Math.PI * i) / N), k = 0.75 + 0.25 * (1 - u * u); bu.push(up[i * 2], up[i * 2 + 1] + Tt * Hc * 0.56 * k); bl.push(lo[i * 2], lo[i * 2 + 1] - sstep(0.5, 0.9, Tt) * Hc * 0.5 * k); }
        ctx.fillStyle = vec.teeth;
        ctx.beginPath(); smoothPath(ctx, up, N, true); smoothPath(ctx, bu, N, false); ctx.closePath(); ctx.fill();
        ctx.beginPath(); smoothPath(ctx, lo, N, true); smoothPath(ctx, bl, N, false); ctx.closePath(); ctx.fill();
        // かみ合わせの線（薄く）
        const mid = []; for (let i = 0; i <= N; i++) mid.push(up[i * 2], up[i * 2 + 1] + Tt * Hc * 0.56 * (0.75 + 0.25 * (1 - Math.pow(Math.cos((Math.PI * i) / N), 2))));
        varLine(ctx, mid, () => lw * 0.3, mix(vec.line, vec.teeth, 0.55), sstep(0.5, 0.9, Tt) * 0.8);
      }
      ctx.restore();
      // 輪郭: 下の線は、口角で太く、下へ行くほど細く薄い。上の線は太いまま口角を回り込む
      const lowW = vec.lowWidth ?? 0.72;
      varLine(ctx, lo, (u) => lw * (lowW + (1 - lowW) * Math.pow(Math.abs(u), 2.2)), vec.line, openA);
      varLine(ctx, up, () => lw, vec.line, openA);
      // 口角: 上下の線の端を、丸でつなぐ（端が角ばって飛び出さないように）
      ctx.globalAlpha = openA; ctx.fillStyle = vec.line;
      for (const i of [0, N]) { ctx.beginPath(); ctx.arc(X(up[i * 2]), Y(up[i * 2 + 1]), lw * 0.5 * vsc, 0, Math.PI * 2); ctx.fill(); }
      ctx.globalAlpha = 1;
    }
    const Tg = clamp(F.mouthTongue, 0, 1) * closed;
    if (Tg > 0.02) {
      // 舌を出す: 閉じた線のまん中より少し画面右の下に、舌の先（半分の だ円）。線は上から重ねて描く
      const ut = 0.18, f = clamp((N * Math.acos(-ut)) / Math.PI, 0, N - 1e-6), it = Math.floor(f);
      const ty = lerp(lo[it * 2 + 1], lo[it * 2 + 3], f - it), tx = cx + ut * hw, rx = hw * 0.27, ry = hw * 0.36 * Tg;
      const tg2 = ctx.createLinearGradient(0, Y(ty), 0, Y(ty + ry));
      tg2.addColorStop(0, vec.tongue); tg2.addColorStop(1, tongueLight);
      ctx.globalAlpha = Math.min(1, Tg * 3);
      ctx.beginPath(); ctx.ellipse(X(tx), Y(ty), rx * vsc, ry * vsc, 0, 0, Math.PI); ctx.closePath();
      ctx.fillStyle = tg2; ctx.fill();
      ctx.lineWidth = lw * 0.7 * vsc; ctx.strokeStyle = lowLine; ctx.lineJoin = 'round';
      ctx.beginPath(); ctx.ellipse(X(tx), Y(ty), rx * vsc, ry * vsc, 0, 0, Math.PI); ctx.stroke();
      ctx.lineWidth = lw * 0.35 * vsc; ctx.lineCap = 'round';
      ctx.beginPath(); ctx.moveTo(X(tx), Y(ty + ry * 0.2)); ctx.lineTo(X(tx), Y(ty + ry * 0.62)); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    if (closed > 0.01) {
      // 閉じた線: 端が少し太く、丸く止まる
      varLine(ctx, lo, (u) => lw * (0.78 + 0.3 * Math.pow(Math.abs(u), 4)), vec.line, closed);
      ctx.globalAlpha = closed; ctx.fillStyle = vec.line;
      for (const i of [0, N]) { ctx.beginPath(); ctx.arc(X(lo[i * 2]), Y(lo[i * 2 + 1]), lw * (0.5 + 0.22 * (vec.cornerDot ?? 0.6)) * vsc, 0, Math.PI * 2); ctx.fill(); }
      ctx.globalAlpha = 1;
    }
    gl.bindTexture(gl.TEXTURE_2D, m.tex.vec);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, vcv);
    gl.generateMipmap(gl.TEXTURE_2D);
    quad(m.vecQ, vx0, vy0, vx1, vy1);
  }
  const out = [0, 0];
  function quad(mesh, x0, y0, x1, y1) {
    if (mesh.pos.length >= 4 * (QN + 1)) {   // 横に細かく分けた四角
      for (let i = 0; i <= QN; i++) for (let s = 0; s < 2; s++) {
        const k = i * 2 + s, u = i / QN;
        group.apply(lerp(x0, x1, u), s ? y1 : y0, out);
        mesh.pos[k * 2] = out[0]; mesh.pos[k * 2 + 1] = out[1];
        mesh.uv[k * 2] = u; mesh.uv[k * 2 + 1] = s;
      }
      for (let i = 0; i < QN; i++) { const a = i * 2; mesh.idx.set([a, a + 2, a + 1, a + 2, a + 3, a + 1], i * 6); }
      uploadAll(mesh, 2 * (QN + 1), QN * 6);
      return;
    }
    const P = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]];
    for (let i = 0; i < 4; i++) {
      group.apply(P[i][0], P[i][1], out);
      mesh.pos[i * 2] = out[0]; mesh.pos[i * 2 + 1] = out[1];
      mesh.uv[i * 2] = i % 2; mesh.uv[i * 2 + 1] = i < 2 ? 0 : 1;
    }
    mesh.idx.set([0, 1, 2, 1, 3, 2]);
    uploadAll(mesh, 4, 6);
  }
  // 曲線 pts に沿って線の画像を貼る。開くほど画像の両端（細くなる部分）を使わない
  function line(mesh, pts, thick, trim) {
    for (let i = 0; i <= N; i++) {
      const a = Math.max(i - 1, 0), b = Math.min(i + 1, N);
      let tx = pts[b * 2] - pts[a * 2], ty = pts[b * 2 + 1] - pts[a * 2 + 1];
      const l = Math.hypot(tx, ty) || 1; tx /= l; ty /= l;
      const texX = lerp(c.xa, c.xb, lerp(trim, 1 - trim, i / N)), texY = restY(texX);
      for (let s = 0; s < 2; s++) {
        const d = (s ? 1 : -1) * HT, k = i * 2 + s;
        group.apply(pts[i * 2] - ty * d * thick, pts[i * 2 + 1] + tx * d * thick, out);
        mesh.pos[k * 2] = out[0]; mesh.pos[k * 2 + 1] = out[1];
        mesh.uv[k * 2] = (texX - lineL.x) / lineL.w; mesh.uv[k * 2 + 1] = (texY + d - lineL.y) / lineL.h;
      }
    }
    let ni = 0;
    for (let i = 0; i < N; i++) { const k = i * 2; mesh.idx.set([k, k + 1, k + 2, k + 1, k + 3, k + 2], ni); ni += 6; }
    uploadAll(mesh, (N + 1) * 2, ni);
  }
  m.update = () => {
    const O = F.mouthOpen, Fp = Math.max(F.mouthForm, 0), Fn = Math.max(-F.mouthForm, 0), Wd = F.mouthWidth;
    m.open = O;
    group.update();
    if (V2) {
      shape2();
      const f2 = m.fill;
      for (let i = 0; i <= N; i++) {
        group.apply(up[i * 2], up[i * 2 + 1], out); f2.pos[i * 4] = out[0]; f2.pos[i * 4 + 1] = out[1];
        group.apply(lo[i * 2], lo[i * 2 + 1], out); f2.pos[i * 4 + 2] = out[0]; f2.pos[i * 4 + 3] = out[1];
      }
      let n2 = 0;
      for (let i = 0; i < N; i++) { const k = i * 2; f2.idx.set([k, k + 1, k + 2, k + 1, k + 3, k + 2], n2); n2 += 6; }
      uploadAll(f2, (N + 1) * 2, n2);
      const sx2 = v2.hw / hw0, dy2 = v2.lowMax - restLow;
      quad(m.lip, cx + (lipL.x - cx) * sx2, lipL.y + dy2, cx + (lipL.x + lipL.w - cx) * sx2, lipL.y + lipL.h + dy2);
      drawVector2(); return;
    }
    const hw = hw0 * Wd * (1 + 0.14 * Fp + 0.12 * O * Fp - 0.1 * Fn);
    const yc = yc0 - 5 * Fp + 6 * Fn - 3 * O;                         // 口角の高さ
    const kf = F.mouthForm >= 0 ? 1 + 0.6 * Fp : 1 - 1.9 * Fn;        // 閉じた線のたるみ（マイナスでへの字）
    const Hm = 72 * (1 - 0.4 * Fn) * (0.7 + 0.3 * Math.min(Wd, 1.1)); // いちばん開いたときの高さ
    const narrow = clamp((1 - Wd) / 0.5, 0, 1);                       // すぼめた口（「お」「う」）
    const pw = lerp(lerp(2.3, 2.8, Fp), 2, narrow), pe = lerp(lerp(0.62, 0.55, Fp), 0.5, narrow);   // 笑うほど下側が丸い D 形になる
    let lowMax = -1e9, upMin = 1e9;
    for (let i = 0; i <= N; i++) {
      const u = -1 + (2 * i) / N, arch = 1 - u * u;
      const yu = yc + (vec ? sagS(u) : sag0(u)) * kf * (1 - 0.85 * O) - O * (2 + 14 * Fn + 34 * narrow) * arch;
      const yl = yu + O * Hm * Math.pow(Math.max(0, 1 - Math.pow(Math.abs(u), pw)), pe);
      up[i * 2] = lo[i * 2] = cx + u * hw;
      up[i * 2 + 1] = yu; lo[i * 2 + 1] = yl;
      lowMax = Math.max(lowMax, yl); upMin = Math.min(upMin, yu);
    }
    // 口の中のマスク（上下の線に挟まれた形）
    const f = m.fill;
    for (let i = 0; i <= N; i++) {
      group.apply(up[i * 2], up[i * 2 + 1], out); f.pos[i * 4] = out[0]; f.pos[i * 4 + 1] = out[1];
      group.apply(lo[i * 2], lo[i * 2 + 1], out); f.pos[i * 4 + 2] = out[0]; f.pos[i * 4 + 3] = out[1];
    }
    let ni = 0;
    for (let i = 0; i < N; i++) { const k = i * 2; f.idx.set([k, k + 1, k + 2, k + 1, k + 3, k + 2], ni); ni += 6; }
    uploadAll(f, (N + 1) * 2, ni);
    if (vec) {
      // ベクターの口でも、唇の塗り（リップ）があれば口と一緒に動かす（無いモデルは透明のダミーなので何も出ない）
      const sxv = hw / hw0, dyv = lowMax - restLow;
      quad(m.lip, cx + (lipL.x - cx) * sxv, lipL.y + dyv, cx + (lipL.x + lipL.w - cx) * sxv, lipL.y + lipL.h + dyv);
      drawVector(O, hw, Hm, lowMax, upMin); return;
    }
    quad(m.inside, cx - hw - 10, upMin - 10, cx + hw + 10, lowMax + 10);
    const tw = hw * 1.15, th = tw * 0.52, ttop = lowMax - Math.min(th * 0.8, O * Hm * 0.42);
    quad(m.tongue, cx - tw, ttop, cx + tw, ttop + th * 2 * 0.52);
    const sx = hw / hw0, dy = lowMax - restLow;
    quad(m.lip, cx + (lipL.x - cx) * sx, lipL.y + dy, cx + (lipL.x + lipL.w - cx) * sx, lipL.y + lipL.h + dy);
    const thick = 1 + 0.3 * sstep(0, 0.4, O), trim = 0.22 * sstep(0, 0.35, O);
    line(m.lineD, lo, thick, trim);
    line(m.lineU, up, thick, trim);
  };
  m.drawMask = () => { drawRaw(m.fill, WHITE, 1); };
  m.draw = () => {
    const O = m.open;
    if (vec) { setMask(FACE, NONE); drawRaw(m.lip, m.tex.lip, byName['リップ'].opacity * (1 - sstep(0, 0.35, O))); drawRaw(m.vecQ, m.tex.vec, 1); return; }
    if (O > 0.01) {
      setMask(MOUTH, FACE);
      drawRaw(m.inside, m.tex.inside, 1);
      drawRaw(m.tongue, m.tex.tongue, sstep(0.3, 0.65, O));
    }
    setMask(FACE, NONE);
    drawRaw(m.lip, m.tex.lip, byName['リップ'].opacity * (1 - sstep(0, 0.35, O)));
    drawRaw(m.lineD, m.tex.line, 1);
    drawRaw(m.lineU, m.tex.line, sstep(0.02, 0.12, O));
  };
  return m;
})();

// ---- キーの形で動く目・口（model.json の keyEye・keyMouth。js/keyshape.js）------------
const KS = (model.keyEye || model.keyMouth) ? (await import('./keyshape.js?v=' + JS_V)).setupKeyShapes({ gl, model, byName, eyes, makeTexture, makeMesh, drawRaw: (m, t, a) => drawRaw(m, t, a), clamp, lerp, sstep }) : null;
if (KS && model.keyEye) for (const k of ['R', 'L']) eyes[k].ke = KS.makeKeyEye(k);
const keyMouth = KS && model.keyMouth ? KS.makeKeyMouth(mouth.group) : null;
// 漫符（js/toon.js）。置く所は、モデルの座標。頭の向き（z は奥行き）・かしげ・伸び縮みについていく
const TOON = (await import('./toon.js?v=' + JS_V)).setupToonFx({ makeTexture, makeMesh, uploadPos, drawRaw: (m, t, a) => drawRaw(m, t, a), line: model.toonLine,
  place: (x, y, z, out) => { rotMap(x, y, z * tune.depth, out); headPose(out); } });
// 手のギミック（js/hands.js。実験 7）: キャラの手前に、「そで + 手」の切り抜きを重ねて、手をふる・バイバイ などを出す。
// 絵と置き方は hands/<モデルの名前>/hands.json。無ければ null = 何もしない（前と同じ）。URL の hands=0 でも、読み込まない
// 読みに行くのは、モデルの設定に hands: true（動画は clips: true）と 書いた モデルだけ（書いていない モデルで、無いファイルを 読みに行って 404 を 出さない）
// 出し方: キーの W（手をふる）・B（バイバイ）・G（両手）・P（ピース）／ window.__hand('wave')（録画の台本から）／ URL の handPose=wave:1.2（その瞬間で止める。止めた絵の確認用）
// 実験 39: 手が 体と顔に ついていく（tune.handFollow）。js/hands.js が、手首の所の点で 毎コマ 呼ぶ。
// 体 = bodyT（ひねり・はずみ・かしげ・呼吸・肩の受け）で 動かした ずれと 向きの変わり（体の面より HF.dz 手前に ある物として。ひねりで、少しだけ 体より大きく動く）。
// 顔 = 顔の基準点 fp（[x, y, 奥行き]。書かなければ あご先の前）を、頭の向き・かしげ・位置で 動かした ずれと 向きの変わり（頭を下げた量 headDrop は 除く）。
// 大きさ（ひねりの遠近）は 掛けない（手の大きさは 決まり）。URL の hf_dz=（体の面より 手前の量）で 試せる
const HF = { dz: q.has('hf_dz') ? +q.get('hf_dz') : 120, up: 300 };
const HF_FP = [HX, FACE_TOP + FACE_H * 0.97, 0.74 * R0];
// 実験 43: マイクの頭（fp = 'mic'）。横の動きは、顔より 手前（1.5 R）の点として（向いた方へ 口より 多く動く = 横を向いても 口に かからない）。
// 上下は、あご先と 同じ 奥行きで（上を向いても マイクが 口へ 上がらない）。4 つめの値 = 上下の 奥行き
const HF_MIC = [HX - 0.2 * R0, FACE_TOP + FACE_H * 0.93, 1.5 * R0, 0.74 * R0];
// 実験 45: 顔に 触れる手の 基準点（口元 = 口の高さ・口の奥行き 0.88 R／目元 = 目の高さ・目の奥行き 0.75 R）。手は 顔の面に 付いて動く
const HF_NAMED = { mic: HF_MIC, mouth: [HX, FACE_TOP + FACE_H * 0.84, 0.88 * R0], eyes: [HX, PY, 0.75 * R0] };
const hfA = [0, 0], hfB = [0, 0], hfC = [0, 0];
// 実験 49: 演技の 最中か（手の決まりが 聞く。演技の 表 gkRun は あとで 作るので、そこで 差し替える）
let actBusy = () => false;
// 実験 52: チビの間は、手・演技・マイクを、チビの 側（重ねた ページ）に 回す。twinKid() = チビが 出ていて 変身の 途中で ないときの、子の window（ほかは null）
const twinKid = () => { if (!TWIN) return null; const st = TWIN.state(); return st.chibi && !st.moving ? TWIN.kid() : null; };
const kidCall = (fn, a, b) => { const k = twinKid(); try { return k && typeof k[fn] === 'function' ? k[fn](a, b) : false; } catch (e) { return false; } };
let TWIN = null;   // 実験 51: チビキャラに 変身（下の「変身」で 入れる。model.json の twin が 無ければ null の まま = 前と同じ）
function handFollowAt(x, y, fp, out) {
  bodyT(x, y, hfA, HF.dz); bodyT(x, y - HF.up, hfB, HF.dz);
  out.bx = hfA[0] - x; out.by = hfA[1] - y; out.ba = Math.atan2(hfB[0] - hfA[0], hfA[1] - hfB[1]);
  const p = (typeof fp === 'string' ? HF_NAMED[fp] : fp) || HF_FP;
  rotMap(p[0], p[1], p[2] * tune.depth, hfA); headPose(hfA);
  rotMap(p[0], p[1] - HF.up, p[2] * tune.depth, hfB); headPose(hfB);
  if (p.length > 3) { rotMap(p[0], p[1], p[3] * tune.depth, hfC); headPose(hfC); hfB[1] += hfC[1] - hfA[1]; hfA[1] = hfC[1]; }   // 上下だけ 別の奥行き
  out.fx = hfA[0] - p[0]; out.fy = hfA[1] - p[1] - HEAD_DROP; out.fa = Math.atan2(hfB[0] - hfA[0], hfA[1] - hfB[1]);
}
const HANDS = q.get('hands') === '0' || !(model.hands || q.has('handset')) ? null : await import('./hands.js?v=' + JS_V).then((m) => m.setupHands({ dir: 'hands/' + MODEL_NAME + (q.get('handset') ? '_' + q.get('handset').replace(/[^A-Za-z0-9_\-]/g, '') : ''), q,
  shadow: (on, color) => { setBlend(!!on); setMask(NONE, NONE); gl.uniform3fv(U.uTint, on ? color : [1, 1, 1]); }, makeTexture,   // 確認用: URL の handset=b で、hands/<名前>_b の絵を使う（手の絵の 見比べ）
   makeMesh, uploadPos, drawRaw: (m, t, a) => drawRaw(m, t, a), follow: handFollowAt, followK: () => tune.handFollow, blocked: () => actBusy(),
   progress: (n, total) => { const h = document.getElementById('handsh'); if (h) h.textContent = n < total ? '手（読み込み中… ' + n + ' / ' + total + '）' : '手'; } })).catch((e) => { console.warn('手の絵を 読めませんでした（手なしで 続けます）:', e); return null; });   // 実験 47b
if (HANDS && q.has('handPose')) { await HANDS.loaded; HANDS.freeze(q.get('handPose')); }   // 止めた絵（handPose）は、手の絵がそろってから
// ---- 演技「ひょこっ＋動画」（実験 50）の 動画（js/clip.js）。clips/<モデル>/clips.json が 無ければ、何もしない = 前と同じ。URL の clip=0 で なし。
// 置き場所の 初期値（clips.json に 書いていない とき）は、モデルの 映し方の 基準（model.json の view）の 画面いっぱい。
// 緑を 抜く 値は URL の clip_kl=（抜きはじめ）・clip_kh=（抜ききる）・clip_sp=（ふちの 緑かぶりを 抑える 割合）
const CLIP_KEY = (() => {   // 数字でない・逆さ（抜きはじめ ≥ 抜ききる）でも こわれない（コードの 見直し）
  const f = (k, d) => (q.has(k) && Number.isFinite(+q.get(k)) ? +q.get(k) : d), lo = Math.min(Math.max(f('clip_kl', 0.08), 0), 0.95);
  return { lo, hi: Math.max(f('clip_kh', 0.25), lo + 0.01), sp: Math.min(Math.max(f('clip_sp', 1), 0), 1) };
})();
const CLIP = q.get('clip') === '0' || !(model.clips || q.has('clip_file')) ? null : await import('./clip.js?v=' + JS_V).then((m) => m.setupClip({ dir: 'clips/' + MODEL_NAME, q, gl, makeMesh, uploadPos,
  def: { x: (model.view || {}).cx || 1500, y: (model.view || {}).cy || 1010, h: 2120 / ((model.view || {}).zoom || 1) },
  draw: (mesh, tex, a, green) => { if (green) gl.uniform4f(U.uKey, 1, CLIP_KEY.lo, CLIP_KEY.hi, CLIP_KEY.sp); drawRaw(mesh, tex, a); if (green) gl.uniform4f(U.uKey, 0, 0, 0, 0); } }))
  .catch((e) => { console.warn('動画の 用意が できませんでした（動画なしで 続けます）:', e); return null; });
// 手を出すとき、キャラも 少し応える（手だけが動くと、別の絵が 上に乗って見える）: ふる側へ 少し かしげる・小さく はずむ・少し近づく・目を 軽く細める
// 手のギミックの間だけ、表情を変える（{ name, at, until, prev, on }）。録画でも 同じ時刻になるように、フレームの時刻で進める
let handExpr = null;
// 実験 40: 手のギミックの間の、決まった時刻の 小さな反応（[時刻, 関数]。フレームの時刻で進めるので、録画でも 同じ）
const handEvs = [];
// やれやれ（実験 40）: 両肩を すっと上げて、少し止めて、ため息で 落とす（手は出さない）。h = 上げる画素（URL の shrug_h=）・hd = 頭が 肩に 沈む割合
// 実験 46（見直し）: 上げる前に ごく小さく 沈む（タメ）・止めている間に 少しずつ 力が 抜ける（ぴたりと 止めない）・落とす所は 上げるより 少し 速く・
// 落ちた後 1 回だけ 少し 沈んで ゆっくり 戻る（重さと 余韻）。URL の shrug_ant=（タメの 沈み。割合）・shrug_sag=（力が 抜ける 割合）・shrug_un=（落ちた後の 沈み）。0 で 前の形に 近い
const SHRUG = { h: +(q.get('shrug_h') || 55), hd: +(q.get('shrug_hd') || 0.3), t0: -1e9,   // 24 では 見えにくかった（55・65 を 拡大で見比べて、絵が崩れないことを 確かめた）
  ant: q.has('shrug_ant') ? +q.get('shrug_ant') : 0.07, sag: q.has('shrug_sag') ? +q.get('shrug_sag') : 0.12, un: q.has('shrug_un') ? +q.get('shrug_un') : 0.09 };
function shrugAt(t) {
  const fz = HANDS && HANDS.frozenAt ? HANDS.frozenAt() : null, u = fz && fz.name === 'yare' ? fz.u : t - SHRUG.t0;
  if (!(u > 0 && u < 2.3)) return 0;
  const ant = gss(0, 0.1, u) * (1 - gss(0.1, 0.2, u));   // タメ: 上げる前に ごく小さく 沈む
  const up = gback((u - 0.1) / 0.3, 1.0);
  const sag = 1 - SHRUG.sag * gss(0.45, 1.15, u);   // 止めている間に 少しずつ 力が 抜ける
  const down = gss(1.15, 1.42, u);   // 落とす所は 上げるより 少し 速く
  const under = gss(1.28, 1.48, u) * (1 - gss(1.48, 2.05, u));   // 落ちた後 1 回だけ 少し 沈んで ゆっくり 戻る
  return SHRUG.h * (up * sag * (1 - down) - SHRUG.ant * ant - SHRUG.un * under);
}
function handExprStep() {
  const t0 = nowT / 1000;
  const due = handEvs.filter((e) => t0 >= e[0]).sort((a, b) => a[0] - b[0]);   // 実験 47b: 同じ コマに 入った 反応は、時刻の 順に（前は 逆順だった）
  for (const e of due) handEvs.splice(handEvs.indexOf(e), 1);
  for (const e of due) e[1]();
  const h = handExpr, t = nowT / 1000;
  if (!h) return;
  if (!h.on && t >= h.at) { h.prev = exprName; h.on = true; if (EXPR[h.name]) setExpr(h.name); }
  if (h.on && t >= h.until) { if (exprName === h.name && h.prev) setExpr(h.prev); handExpr = null; }
}
function handPlay(spec) {
  if (TWIN && TWIN.locked()) return false;   // 実験 51・52: チビの間と 変身の途中は、手を 出さない（チビの 手は 試して 外した。作者「手の位置など変」）
  if (!HANDS || !HANDS.play(spec)) return false;
  const name = String(spec).split(':')[0];   // 'janken:choki' のように、出す物を 選べる ギミック（実験 41）
  if (name === 'yare') SHRUG.t0 = nowT / 1000;   // やれやれ: 肩を すくめる（生きている感が 切れていても 出す）
  if (life.on) {
    const t = nowT / 1000, g = HANDS.last(), side = g.sides.length === 1 ? (g.sides[0] === 'R' ? 1 : -1) : 0;
    // ギミックごとの違い: はーい = 少し伸び上がる／わーい = 大きめに はずんで、目を はっきり細める
    // 実験 40: いえいえ = 照れて 首を 小さく振る／もじもじ = 少し沈んで 身を引き、照れて 目を 横下へ そらす／ちょいちょい = にこっ／やれやれ = 困った顔で かしげて、ため息で 沈む
    const R = { hai: { by: 2.4, lean: 1.2, expr: 'わーい' }, pata: { by: 2.2, lean: 1.6, soft: 0, expr: '笑顔', hop2: 1 }, peace2: { by: 1.8, lean: 1.4, soft: 0, expr: 'ウインク' },
      moji: { by: -0.45, lean: -0.5, soft: 0, expr: '照れ', roll: -3.5, look: [0.55, 0.32] },
      choi: { by: 0.7, lean: 0.6, expr: 'にこ' }, yare: { by: 0, lean: 0, soft: 0, expr: '困り', roll: 4.5, sigh: 1 },
      // 実験 41: いいね = ウインク
      thumb: { by: 0.5, lean: 0.8, expr: 'ウインク', exprAt: 0.46, evs: [[0.5, () => lifePulse(nowT / 1000, 0.3, { by: 3.5, pitch: -1.5 })]] },   // 実験 46: ウインクと うなずきを 手の「ぐっ」に 合わせる
      // 実験 42: わんこの手・指ハート（両手ハートは 実験 46 で 外した）
      // 実験 46: わんこの手 = 手の「わん」に 合わせて はずむ（だんだん 小さく）・首を 左右へ かしげ直す（犬が 首を かしげる感じ）
      wan: { by: 0.5, lean: 0.4, soft: 0, expr: EXPR['わーい_ω'] ? 'わーい_ω' : 'わーい', exprAt: 0.3, roll: -3, evs: [[0.6, () => { lifePulse(nowT / 1000, 0.3, { by: 7 }); life.postRoll = -3.5; }],
        [1.14, () => { lifePulse(nowT / 1000, 0.32, { by: 9 }); life.postRoll = 3; }], [1.62, () => { lifePulse(nowT / 1000, 0.28, { by: 3 }); life.postRoll = -1.5; }]] },
      // 実験 46: 指ハート = 「ちょん」で 小さく はずむ・ハートを 傾ける所で 首も 手の方へ もう少し かしげる
      fheart: { by: 0.6, lean: 0.6, expr: 'てへ', evs: [[0.48, () => lifePulse(nowT / 1000, 0.3, { by: 4 })], [1.0, () => { life.postRoll = (side || 1) * 5; }]] },
      }[name] || {};   // 実験 46: いえいえ・指さし・両手ハート・しーっ・ふふっ・顔を隠す・じゃんけん・ガッツポーズは 外した
    if (R.expr && EXPR[R.expr] && !handExpr) handExpr = { name: R.expr, at: t + (R.exprAt ?? 0.18), until: t + g.dur - 0.55, prev: null, on: false };   // その間だけ、表情を変える
    if (R.evs) for (const [dt, f] of R.evs) handEvs.push([t + dt, f]);   // 決まった時刻の 小さな反応
    if (R.hop2) lifePulse(t + 0.5, 0.45, { by: rnd(9, 13) });   // もう 1 回 はずむ（わーい）
    lifePulse(t, 0.5, { by: rnd(6, 9) * (R.by ?? 1), pitch: rnd(1, 2) }); lifePulse(t + 0.05, 0.9, { lean: rnd(0.006, 0.01) * (R.lean ?? 1) });
    if (R.roll !== undefined) { life.postRoll = R.roll; life.postYaw = 0; }
    else if (side) { life.postRoll = side * rnd(3, 4.5); life.postYaw = side * rnd(1, 2); life.dir = side; }
    if (R.look) lifeLook(t + 0.25, R.look[0] * (side || -1), R.look[1], g.dur - 0.9, 0);   // 目を そらす（首は かしげだけ）
    if (R.sigh) handEvs.push([t + 1.12, () => {   // 肩を 落とす所で、ため息（沈む・うつむく・目を閉じる）
      lifePulse(nowT / 1000, 0.8, { by: -7, pitch: -3 });
      if (handExpr && handExpr.on && handExpr.name === '困り' && EXPR['閉じ目']) { handExpr.name = '閉じ目'; setExpr('閉じ目'); }
    }]);
    // 実験 47b: やれやれ（手を使わない）は 手の動きの 途中にも 出せるので、目の 細めを 止める 時間を 短い方で 上書きしない。表情は 先に 始まった方の まま（handExpr の 守り）
    if ((R.soft ?? 0.34) > 0) { life.softUntil = Math.max(life.softUntil || 0, t + g.dur * 0.75); life.softAmt = R.soft ?? 0.34; }
    life.noSqUntil = Math.max(life.noSqUntil || 0, t + g.dur + 0.6);   // 実験 34c: 手のギミックの間（と、目が戻るまで）は、下まぶたの細めを 入れない（確定した ギミックの顔を 変えない）
    life.nextIdle = Math.max(life.nextIdle, t + g.dur + 0.5);
  }
  return true;
}
window.__hand = handPlay;
window.__handCan = (n) => (HANDS ? (n === 'mic' ? HANDS.canHold('mic') : HANDS.canPlay(n)) : false);   // 実験 47: 今 出せるか（試験用）
window.__modelFaceExprs = model.faceExprs || null;   // 検査用（uicheck.mjs が、演技のボタンの そろい方を 見る）
// ---- 実験 43: マイクを持って歌う（歌モード）。キーの S・パネルの「マイクで歌う」・URL の sing=1・window.__sing('on' | 'off' | 'toggle') ----
// マイクを あごの前に 構えて（js/hands.js の mic。顔に ついていく）、体を 曲の拍に 合わせて ゆっくり 左右に 揺らす（4 拍で 1 往復。sway = 体の かしげの ラジアン）。
// 拍ごとに 小さく うなずく。話しはじめの ぴょこっ・強い拍の うなずき は 出さない（歌の拍と 合わない）。
// 口パク（見え方の口パク）は、形を 長めに 保ち（拍の間の最小 gap 秒）、移り変わりを ゆっくり（smooth 秒）。母音の口の形は 変えない。
// のばす音（声が hold 秒 続く）では、目を 少し 細めて、顔を 少し 上げる。テンポは URL の bpm=（既定 90）・歌っている間の スペースキー（タップ。続けて 4 回の 平均）
const SING = { on: false, bpm: +(q.get('bpm') || 90), t0: 0, taps: [], vStart: -1, k: 0, up: 0, beatN: -1,
  sway: q.has('sing_sway') ? +q.get('sing_sway') : 0.022, gap: 0.16, smooth: 0.12, hold: 0.9 };
function singSet(v) {
  if (TWIN && TWIN.locked()) return false;   // 実験 51・52: チビの間と 変身の途中は、マイクを 出さない
  if (!HANDS || !HANDS.holds.includes('mic')) return false;
  const on = v === undefined || v === 'toggle' ? !SING.on : v === true || v === 'on' || v === '1';
  if (on !== SING.on) {
    SING.on = !!HANDS.hold('mic', on);
    if (SING.on) { SING.t0 = nowT / 1000; SING.beatN = -1; }
  }
  for (const b of document.querySelectorAll('button[data-sing]')) b.classList.toggle('on', SING.on);
  return SING.on;
}
function singTap() {   // 拍を たたいて テンポを 合わせる（いま叩いた所を 拍の頭に）
  const t = nowT / 1000;
  SING.taps = SING.taps.filter((x) => t - x < 2.5); SING.taps.push(t);
  if (SING.taps.length >= 2) { const n = SING.taps.length - 1, iv = (SING.taps[n] - SING.taps[0]) / n; if (iv > 0.25 && iv < 1.5) SING.bpm = Math.round(60 / iv); }
  SING.t0 = t; SING.beatN = -1;
}
window.__sing = singSet; window.__singTap = singTap;
// 歌っている間の 体の揺れ（ラジアン）と、拍ごとの うなずき。render が 毎コマ 呼ぶ
function singStep(t, dt) {
  SING.k += ((SING.on ? 1 : 0) - SING.k) * (1 - Math.exp(-dt * 1.6));
  if (!(SING.k > 0.001)) return 0;
  const beats = (t - SING.t0) * SING.bpm / 60, bn = Math.floor(beats);
  if (SING.on && life.on && bn !== SING.beatN && bn >= 0) { SING.beatN = bn; lifePulse(t, 0.34, { by: 2.5 + 3 * clamp(life.env * 2, 0, 1), pitch: -1.1 }); }
  return SING.k * SING.sway * Math.sin(TAU * beats / 4);
}
// パネルの「手」のボタン（index.html の #hands。無い index.html・手の絵が無いモデルでは、出さない）。キーは、ボタンに書いてある 1 文字
const HAND_KEYS = { w: 'wave', b: 'bye', g: 'both', p: 'peace', y: 'hai', u: 'peace2', j: 'pata', m: 'moji', c: 'choi', r: 'yare', t: 'thumb', z: 'wan', x: 'fheart' };   // 実験 40: I・M・C・R／実験 41: O・T・F・Q／実験 42: V・Z・X
{
  const root = document.getElementById('hands'), head = document.getElementById('handsh');
  if (root && HANDS) {
    const keyOf = Object.fromEntries(Object.entries(HAND_KEYS).map(([k, v]) => [v, k.toUpperCase()]));
    // 実験 47: 使う手で 分けて 並べる（両手・左手・右手・手を使わない。左右は キャラから見た向き = HANDS.sideOf）。見出しは 行いっぱいの 小さな文字
    const GROUPS = [['both', '両手'], ['left', '左手'], ['right', '右手'], ['none', '手を使わない']];
    const mk = (name) => {
      const b = document.createElement('button');
      b.dataset.hand = name; b.textContent = HANDS.labels[name] || name;
      if (keyOf[name]) { const kb = document.createElement('kbd'); kb.textContent = keyOf[name]; b.appendChild(kb); b.title = 'キーの ' + keyOf[name] + ' でも 出せます'; }
      b.addEventListener('click', () => handPlay(name));
      return b;
    };
    for (const [g, label] of GROUPS) {
      const names = HANDS.list.filter((n) => HANDS.sideOf(n) === g), mic = HANDS.holds.includes('mic') && HANDS.sideOf('mic') === g;
      if (!names.length && !mic) continue;
      const h = document.createElement('div'); h.className = 'handgrp'; h.textContent = label; root.appendChild(h);
      for (const name of names) root.appendChild(mk(name));
      if (mic) {   // 実験 43: 歌モードの 切り替え（押すと 色が付く）。マイクは 右手で 持つ
        const b = document.createElement('button'), kb = document.createElement('kbd');
        b.dataset.sing = '1'; b.textContent = 'マイクで歌う'; kb.textContent = 'S'; b.appendChild(kb); b.title = 'キーの S でも 入り切りできます（歌っている間の スペースキーで、拍を 合わせる）';
        b.addEventListener('click', () => singSet('toggle'));
        root.appendChild(b);
      }
    }
    // 実験 47: 今 出せない ボタンを 薄くする（手が ふさがっている間。押しても 何も 起きない）。0.1 秒ごとに 見直す
    const btns = [...root.querySelectorAll('button')];
    setInterval(() => { for (const b of btns) b.classList.toggle('busy', TWIN && TWIN.locked() ? true : b.dataset.sing ? !SING.on && !HANDS.canHold('mic') : !HANDS.canPlay(b.dataset.hand)); }, 100);
    root.hidden = false; if (head) head.hidden = false;
    // 手の絵は、キャラを出したあとも読み込みが続く（その間、見出しに進み具合が出て、ボタンは薄い）。腕の絵が読めなかったら、手の欄は出さない
    HANDS.loaded.then((ok) => { if (head) head.textContent = '手'; if (!ok) { root.hidden = true; if (head) head.hidden = true; } });
  }
}
// パネルの「演技」のボタン（index.html の #acts。無い index.html では、出さない）: 画面ごと動かす 見せ場（ガチ恋距離・決め演技）。手の絵が 無いモデルでも 出る
{
  let root = document.getElementById('acts'), head = document.getElementById('actsh');
  if (!root) {   // 古い index.html が 開いたままでも 出るように、無ければ「手」の行の 下に 作る
    const after = document.getElementById('hands');
    if (after && after.parentNode) {
      head = document.createElement('h2'); head.id = 'actsh'; head.textContent = '演技';
      root = document.createElement('div'); root.className = 'row'; root.id = 'acts';
      after.parentNode.insertBefore(root, after.nextSibling); after.parentNode.insertBefore(head, root);
    }
  }
  if (root) {
    for (const [kind, label, key] of [['yami', 'ガチ恋距離', 'L'], ['doya', 'ドヤ', 'D'], ['hyoko', 'ひょこっ', 'K'], ['hyokov', 'ひょこっ＋動画', 'V'], ['naki', '大泣き', 'N'], ['gyoten', '仰天', 'E'], ['gekido', '激怒', 'A']]) {
      if (kind === 'gekido' && !((model.faceExprs || {})['激怒_怒鳴る'])) continue;   // 激怒の顔が 無いモデルでは 出さない
      if (kind === 'hyokov' && !CLIP) continue;   // 実験 50: 動画（clips/<モデル>/clips.json）が 無いモデルでは 出さない
      if (kind === 'gyoten' && !((model.faceExprs || {})['仰天'] || {}).irisK) continue;   // 仰天の顔が 無い・目が 古い作り（絵を貼った目）の モデルでは 出さない
      if (kind === 'naki' && !(model.faceExprs || {})['大泣き']) continue;   // 大泣きの顔（目・涙・口の絵）が 無いモデルでは 出さない（ここは、表情の表に 足す所より 前に 走るので、モデルの設定で 見る）
      const b = document.createElement('button'), kb = document.createElement('kbd');
      b.dataset.act = kind; b.textContent = label; kb.textContent = key; b.appendChild(kb); b.title = 'キーの ' + key + ' でも 出せます';
      b.addEventListener('click', () => gkPlay(kind));
      root.appendChild(b);
    }
    root.hidden = false; if (head) head.hidden = false;
  }
}
// 口のキーの重みの決め方（表情 → 口パク → 手動の「口の開き」の順に重ねる）
const kmT = {}, exMouth = {};                    // 目標の重み / 表情のぶん（なめらかに追いかけた値）
let kmDirect = null;                             // 台本（決まった動きの再生）が、口のキーの重みを直接決めるとき。null なら、表情と母音から決める
if (q.has('kmTest')) { kmDirect = {}; for (const part of String(q.get('kmTest')).split(/[,~]/)) { const [k, v] = part.split(':'); if (k) kmDirect[k] = +v || 0; } }   // 実験 37: 確かめ用（URL の kmTest=closed:0.8,small:0.2。口のキーの重みを 決めて 止めた絵を 撮る）
const kmVow = { a: 0, i: 0, u: 0, e: 0, o: 0, vol: 0, mo: -1, rate: 30 };   // mo: 口の開きだけの 声の大きさ（実験 33d。−1 = vol を使う = 前と同じ）・rate: 口のキーの 追いかけの 速さ
function keyMouthStep(dt) {
  const km = keyMouth, names = km.names;
  if (kmDirect) { km.step(kmDirect, dt, 60); return; }
  // 表情のぶん
  const em = (EXPR[exprName] && EXPR[exprName].mouth) || { closed: 1 };
  const k = dt > 1e-5 ? 1 - Math.exp(-dt * 13) : 1;
  let se = 0;
  for (const nm of names) { const c0 = exMouth[nm] ?? (nm === 'closed' ? 1 : 0); exMouth[nm] = c0 + ((em[nm] || 0) - c0) * k; se += exMouth[nm]; }
  for (const nm of names) kmT[nm] = exMouth[nm] / (se || 1);
  // 口角が下がる値（mouthForm がマイナス）は、への字へ
  const neg = km.has('he') ? sstep(0.25, 0.8, -(cur.mouthForm - (P_OF.mouthForm ? P_OF.mouthForm.def : 0))) : 0;
  if (neg > 0) { for (const nm of names) kmT[nm] *= 1 - neg; kmT.he = (kmT.he || 0) + neg; }
  // 生きている感: 気分が「すん」の間は、口の線が少しゆるむ（への字の形へ、2 割まで）
  if (life.on && life.flat > 0.005 && km.has('he')) { for (const nm of names) kmT[nm] *= 1 - life.flat; kmT.he = (kmT.he || 0) + life.flat; }
  if (life.on && life.mq > 0.005 && km.has(life.mqKey)) { const w = Math.min(life.mq, 0.8); for (const nm of names) kmT[nm] *= 1 - w; kmT[life.mqKey] = (kmT[life.mqKey] || 0) + w; }   // 実験 37: 黙っている間の 口元
  if (life.on && life.grin > 0.005 && km.has('grin')) { for (const nm of names) kmT[nm] *= 1 - life.grin; kmT.grin = (kmT.grin || 0) + life.grin; }   // 目を閉じて笑うときの、歯を見せた口
  // 口パク（母音）と、手動の「口の開き」
  const v = clamp((kmVow.mo >= 0 ? kmVow.mo : kmVow.vol) * 1.2, 0, 1) * (1 - (gkAdd.mute || 0)) * (micOn ? tune.llOpen : 1), vs = kmVow.a + kmVow.i + kmVow.u + kmVow.e + kmVow.o;   // tune.llOpen: マイクの口パクの 口の開き（実験 33b。1 = 前と同じ）   // gkAdd.mute: 演技の間、声（リップシンク）を 口に 反映しない（実験 26。仰天）
  if (v > 0.01 && vs > 0.01) {
    for (const nm of names) kmT[nm] *= 1 - v;
    for (const c of ['a', 'i', 'u', 'e', 'o']) if (km.has(c)) kmT[c] = (kmT[c] || 0) + v * kmVow[c] / vs;
    if (tune.mouthTalk > 0) {   // 実験 22: 口パクの整理。「う」の 点の口を 小さく開いた口へ 寄せる
      const m = tune.mouthTalk, wu = v * kmVow.u / vs * 0.5 * m;   // 「い」は そのまま（作者: 歯が見えている方が かわいい）
      if (km.has('u') && km.has('small')) { kmT.u -= wu; kmT.small = (kmT.small || 0) + wu; }
    }
    if (ex.talkRound > 0.01) {   // 実験 24: 表情の talkRound。喋るときの口を すぼめる（あ・え → お、い → う）。口は ふだんの口のまま = 口パクも まばたきも そのまま動く
      const tr = clamp(ex.talkRound, 0, 1);
      for (const [from, to] of [['a', 'o'], ['e', 'o'], ['i', 'u']]) if (km.has(from) && km.has(to)) { const w = v * kmVow[from] / vs * tr; kmT[from] -= w; kmT[to] = (kmT[to] || 0) + w; }
    }
  } else if (cur.mouthOpen * (1 - (gkAdd.mute || 0)) > 0.01 && !Object.keys(em).some((n) => n !== 'closed' && km.K[n] && km.K[n].open)) {
    // 閉じた口（closed）は、歯が見える絵柄（ギザ歯など）でも、口の開きで開ける（中が見えるキーとして数えると、開きが効かなかった）
    const O = clamp(cur.mouthOpen * (1 - (gkAdd.mute || 0)), 0, 1), a = km.has('small') ? 'small' : 'a', hl = km.has('laugh');
    const wS = O < 0.4 ? O / 0.4 : O < 0.75 ? 1 - (O - 0.4) / 0.35 : 0;
    const wA = O < 0.4 ? 0 : O < 0.75 ? (O - 0.4) / 0.35 : hl ? 1 - (O - 0.75) / 0.25 : 1;
    const wL = O > 0.75 && hl ? (O - 0.75) / 0.25 : 0;
    const tot = Math.min(wS + wA + wL, 1);
    for (const nm of names) kmT[nm] *= 1 - tot;
    kmT[a] = (kmT[a] || 0) + wS; kmT.a = (kmT.a || 0) + wA; if (wL) kmT.laugh = (kmT.laugh || 0) + wL;
  }
  km.step(kmT, dt, dt > 1e-5 ? kmVow.rate : 1e9);
}
// キーの絵を重ねる用の描画先（画面と同じ大きさ）。足して 1 になる重みで加算してから、画面へ重ねる
const layerTex = gl.createTexture(), layerFbo = gl.createFramebuffer();
const fsQuad = makeMesh(new Float32Array([-1, 1, 1, 1, -1, -1, 1, -1]), new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), new Uint16Array([0, 1, 2, 1, 3, 2]));
// 生きている感: キャラ全体の、前後の動き（近づく・引く）。腰（体の下端のまん中）を支点に、画面への映し方を、わずかに拡大・縮小する。
// leanS が 1 なら、そのまま（前と同じ）。render が、毎フレーム決める
let leanS = 1;
// 実験 15: ぐっと近づく寄り（URL の gk=0〜1。書かなければ 0 = 前と同じ）。層ごとに、大きさを変えて映す（手前の物ほど 大きく = 遠近）。
// viewK = { s, tx, ty }: いま描く層の点 p を、p * s + (tx, ty) へ映す。null なら、そのまま
const GK = { g: q.has('gk') ? +q.get('gk') : 0, dark: 0, dark0: 0, darkK: 1, shHair: 150, pan: 0.85, roll: 15, pitch: 6, gazeY: -0.3, peak: 0.85, face: 0.9, body: 0.45, drop: 120, fy: 40, back: 0.94, front: 1.03, top: 1.05, hp: 1.06, flat: q.get('gk_flat') === '1' };
for (const k of ['pan', 'dark', 'darkK', 'shHair', 'roll', 'pitch', 'gazeY', 'peak', 'face', 'body', 'drop', 'fy', 'back', 'front', 'top', 'hp']) if (q.has('gk_' + k)) GK[k] = +q.get('gk_' + k);
GK.dark0 = GK.dark;
const GK_BASE = { face: GK.face, body: GK.body, drop: GK.drop, fy: GK.fy };   // 実験 28: 演技の view（層ごとの 映し方の 上書き。激怒の「頭だけ 大きく」）を 使ったあと、ここへ 戻す
let viewK = null;
const GK_N = [1500, 1200], GK_C = [1500, 800];   // 首の付け根・顔のまん中（モデルの座標）
function gkView(cls) {   // cls: 'body'・'hp'（ヘッドホン）・'back'（後ろの髪）・'face'・'front'（前髪）・'top'（アホ毛・髪飾り）・null（そのまま）
  const g = GK.g;
  if (!g || !cls) { viewK = null; setView(); return; }
  const sF = 1 + GK.face * g, sB = GK.flat ? sF : 1 + GK.body * g, drop = GK.flat ? 0 : GK.drop * g;
  const ny = GK_C[1] + GK.fy * g + (GK_N[1] - GK_C[1]) * sF - drop;   // 寄ったあとの、首の付け根の高さ（顔のまん中が、画面の ほぼ同じ所に 来るように）
  if (cls === 'body' || cls === 'hp') {
    const k = cls === 'hp' && !GK.flat ? 1 + (GK.hp - 1) * g : 1, sb = sB * k;
    viewK = { s: sb, tx: GK_N[0] * (1 - sb), ty: ny - GK_N[1] * sB - (1340 * (sb - sB)) };   // ヘッドホンは、えりの高さ（1340）を中心に、少し大きく
  } else {
    const rc = GK.flat ? 1 : 1 + ((cls === 'back' ? GK.back : cls === 'front' ? GK.front : cls === 'top' ? GK.top : 1) - 1) * g, sc = sF * rc;
    viewK = { s: sc, tx: GK_N[0] + (GK_C[0] * (1 - rc) - GK_N[0]) * sF, ty: ny + drop + (GK_C[1] * (1 - rc) - GK_N[1]) * sF };
  }
  if (gkAdd.roll) viewK.tx -= (GK_N[1] - GK_C[1]) * Math.sin(gkAdd.roll * Math.PI / 180) * sF * GK.pan;   // 首を かしげたぶん、顔が 横へ逃げるのを、映す所を ずらして 追いかける
  setView();
}
const gkClass = (L) => (L.path.startsWith('後ろ髪') ? 'back' : L.path.startsWith('上半身') || L.path.startsWith('カーディガン') ? (L.name.startsWith('ヘッドホン') ? 'hp' : 'body')
  : L.path.startsWith('頭/前髪') ? 'front' : L.path.startsWith('結び髪') || L.path.startsWith('頭/ピン留め') ? 'top' : 'face');
// ---- ぐっと近づく寄り「ガチ恋距離」（実験 15・16）: キーの L・パネルの「ガチ恋距離」・window.__gk()（'yami' = ホラー。'tere' = 照れ）----
// 寄りの大きさ・顔の影・頭の向きは、はじめてからの秒 u の式で決める（GK_KINDS。なめらかな式なので、録るたびに 同じ動き）。
//   yami（実験 16。作者: タメを入れる・顔に影・表情は「闇」・角度を付ける・恐怖な感じ）:
//     タメ（0.7 秒。少し引いて、うつむく。顔に 影が差しはじめ、表情が「闇」に）→ 一気に寄る（0.3 秒。少し行きすぎて止まる）
//     → 首を 大きく かしげて、うつむいたまま 見上げる。まばたきをしない。じわじわ 寄り続ける。途中で 1 回、首が かくっと もう少し傾く → 戻る
//   tere（実験 15b）: 寄る → 照れて 目をそらす → ちらっと見る → 戻る
// 止めた絵: URL の gkPose=<秒>（'yami:2.0' のように 種類も書ける。寄りの大きさ・影・頭の向きを、その瞬間で止める。表情は exp= で 別に書く）
const gss = (a, b, v) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const gback = (x, k) => { x = clamp(x, 0, 1); return 1 + (k + 1) * Math.pow(x - 1, 3) + k * Math.pow(x - 1, 2); };
// ひょこっ の ためし（URL）: hy_z=<寄りの量>（のぞいている間の 大きさ。ガチ恋距離・ドヤと同じ 層ごとの寄り）・hy_pkz=<画素>（のぞく高さ。大きいほど 下）
// のぞく高さ（PKZ）の 初期値は、モデルの 目の高さと 映す範囲の 下の端から 決める（実験 55。目の線が、画面の 下の端から 同じ 高さに 来る。チワの 値 = 930 を 基準に した 式なので、チワは 前と同じ）。
//   モデルの設定の acts.hyokoPeek に 書けば その値・URL の hy_pkz= が いちばん 強い
const HY_PEEK = (() => {
  if (model.acts && Number.isFinite(+model.acts.hyokoPeek)) return +model.acts.hyokoPeek;
  const ir = (model.layers || []).filter((L) => /^瞳ベース[RL]$/.test(L.name || '') && Number.isFinite(L.y + L.h));
  if (!ir.length) return 930;
  const eye = ir.reduce((t, L) => t + L.y + L.h / 2, 0) / ir.length + HEAD_DROP, mv = model.view || {};
  const bottom = (+mv.cy || 1010) + 1060 / (+mv.zoom || 1);
  return Math.round(930 + (bottom - (928 + 1060 / 0.96)) - (1 + 0.9 * 0.5) * (eye - (779 + 75)));
})();
const HY = { Z: +(q.get('hy_z') || 0.5), PKZ: +(q.get('hy_pkz') || HY_PEEK), T2: 0.64, T3: 1.3, T4: 3.0, T5: 3.4 };   // T2（実験 49 で ここへ）: 1 回めに 画面の下へ 隠れきる秒（手を 描かない 間の はじめ）
const hyZoom = (u) => gss(0.8, 1.0, u) * (1 - gss(HY.T4 + 0.16, HY.T4 + 0.3, u));   // 寄りは、画面の下に 消えている間に 入れて・抜く（見えている間は 大きいまま）
const NK = { T: +(q.get('nk_t') || 0.72), E: +(q.get('nk_e') || 4.1) };   // 大泣き: 決壊の時刻・泣き終わる時刻
// 実験 50: ひょこっ＋動画 の 進み（どれも 演技の はじめからの 秒）。on = 動画を 流している・te = 動画が 終わった 秒（null = まだ）・max = これより 長くは 待たない 秒
const CR = { on: false, te: null, max: 0, skip: false };   // skip: 動画の 最中に もう 一度 押した（動画を 切って 飛び出す）
const hvMax = () => { const d = CLIP ? CLIP.dur() : 0; return d > 0 ? d + 2 : 120; };   // 動画を 待つ 上限（長さ + 2 秒。長さが 分からない 動画は 2 分 = 終わったのを 見て 飛び出す。コードの 見直し）
// 実験 50: 動画の 位置合わせ（止めた コマを、キャラに 薄く 重ねて 見る）。URL の clipPose=<秒>（止めた絵で 位置を 見る。gkPose と 一緒には 使わない）・パネルの「動画の位置」
const CLIP_ALIGN = { on: q.has('clipPose') && !!CLIP && !q.has('gkPose'), t: +(q.get('clipPose') || 0), a: q.has('clip_a') ? +q.get('clip_a') : 0.6 };
const HV_FACE = (() => { const n = q.get('hv_face'); return n && has0(EXPR, n) ? n : 'ウインク_控えめ'; })();   // 飛び出した 後の 顔（作者: ひょこっ の てへ ではなく、ウインクを ベースに 少し 控えめに。段は hv_lv）
const hyvU = (u) => (u < HY.T2 ? u : CR.te === null || u < CR.te ? HY.T5 - 1e-3 : HY.T5 + (u - CR.te));   // ひょこっ の 秒に 直す（動画の 間は、飛び出す 直前の 隠れた 形で 待つ）
const GK_KINDS = {
  tere: { dur: 5.0, peak: 0.85, expr: '照れ', ex0: 0.9, ex1: 4.3,
    g: (u) => gback(u / 0.6, 0.9) * (1 - gss(3.95, 4.9, u)), dark: () => 0, pose: () => null,
    ev: (t, dir) => [
      [0, () => { life.gzX = life.gzY = 0; life.gzUntil = -1; life.postRoll *= 0.3; life.postYaw *= 0.3; lifePulse(t, 0.5, { by: rnd(5, 8), brow: 0.3 }); }],
      [1.0, () => { const tt = nowT / 1000; lifeLook(tt, dir * 0.8, 0.3, 1.45, 6); life.postRoll = dir * -5; lifePulse(tt, 0.5, { pitch: -3 }); }],
      [2.95, () => { lifeLook(nowT / 1000, dir * 0.75, 0.35, 1.25, 6); }],
      [4.05, () => { life.postRoll *= 0.3; life.postYaw *= 0.3; }],
    ] },
  yami: { dur: 5.6, peak: 1.0, expr: '闇', ex0: 0.3, ex1: 4.75,
    g: (u) => (-0.10 * gss(0, 0.45, u) * (1 - gss(0.68, 0.8, u)) + gback((u - 0.7) / 0.32, 1.1) * (1 + 0.09 * gss(1.0, 4.3, u))) * (1 - gss(4.3, 5.3, u)),
    dark: (u) => (0.45 * gss(0.1, 0.6, u) + 0.55 * gss(0.7, 0.95, u)) * (1 - gss(4.3, 5.1, u)),
    pose: (u, dir) => { const k = 1 - gss(4.3, 5.1, u); return {
      roll: dir * (GK.roll * gback((u - 0.7) / 0.4, 0.8) + 3 * gss(1.1, 4.0, u) + 4 * gss(2.6, 2.7, u)) * k,
      pitch: (-12 * gss(0.05, 0.5, u) + (12 + GK.pitch) * gss(0.7, 0.95, u)) * k,
      yaw: dir * 4 * gss(0.7, 1.0, u) * k }; },
    ev: (t) => [
      [0, () => { life.gzX = life.gzY = 0; life.gzUntil = -1; life.postRoll *= 0.2; life.postYaw *= 0.2; lifeHoldBlink(5200); }],
      [0.7, () => { lifeLook(nowT / 1000, 0, GK.gazeY, 3.7, 0); }],   // うつむいたまま、目だけ こちらへ（見上げる）
    ] },
  // ---- 実験 17（ためし）: 決め演技。どれも「タメ → ツメ（一気に）→ 止め（止めきらない）→ 戻る」。キーの D（ドヤ）・K（ひょこっ）と、パネルの「手」の行 ----
  // ドヤ顔で ずいっ: 少し引いて あごを引く（タメ 0.3 秒）→ 0.2 秒で ずいっと寄る・あごを上げて 首を かしげる → 止め（じわっと寄る・途中で 1 回「ふふん」）→ 戻る
  doya: { dur: 3.5, peak: 0.38, expr: 'にしし', ex0: 0.2, ex1: 2.75,
    g: (u) => (-0.16 * gss(0, 0.26, u) * (1 - gss(0.28, 0.36, u)) + gback((u - 0.3) / 0.22, 1.4) * (1 + 0.07 * gss(0.6, 2.4, u))) * (1 - gss(2.5, 3.3, u)),
    dark: () => 0,
    pose: (u, dir) => { const k = 1 - gss(2.5, 3.3, u), hit = gback((u - 0.3) / 0.24, 1.2), hm = gss(1.45, 1.55, u) * (1 - gss(1.6, 1.9, u)); return {
      pitch: (-6 * gss(0, 0.24, u) + 13 * hit + 2.5 * hm) * k, roll: dir * (8 * hit + 2 * gss(0.7, 2.3, u)) * k, yaw: dir * 3 * hit * k, dy: (12 * gss(0, 0.24, u) * (1 - gss(0.3, 0.45, u)) - 6 * hm) * k }; },
    ev: () => [
      [0, () => { life.gzX = life.gzY = 0; life.gzUntil = -1; life.postRoll *= 0.2; life.postYaw *= 0.2; }],
      [0.32, () => { lifeKick(1.0); }],
    ] },
  // ひょこっ（実験 17b。作者: もっとタメて・もっと速く下へ・つぶし伸ばしで ヒュンと・頭だけの所は 左右に ひょこひょこ・出るときも カートゥーン的に・表情は かわいく）:
  //   ゆっくり 伸び上がる（タメ 0.5 秒）→ 0.14 秒で 縦に伸びながら ヒュンと 下へ → 間 → 目だけ ぴょこっと のぞく → 左右に ひょこひょこ（横へ動くたびに 少し 跳ねる）
  //   → ぐっと 沈んで つぶれる（タメ）→ 縦に伸びて 飛び出す → 少し行きすぎて、つぶれて 止まる（つぶし伸ばしは、落ちる・のぞく・出る の それぞれで 1 回ずつ）
  // withHands（実験 49）: 手の動き・マイクの 途中にも 出せる 演技（今は ひょこっ だけ。書かない・0 = 出せない）。値は、手の動きの 顔を 終える秒（キャラが 画面の下へ 隠れきる T2 の すぐ あと）
  // handsShow（実験 49）: 手を 描く秒。キャラが 画面の下に 隠れている間（T2 〜 飛び出しはじめの T5）は 描かない（顔だけ 大きく 寄るので、顔の横の 高さの 手が 先に 画面の下の端に のぞいた）。
  //   切り替わりは どちらも キャラが 画面の 外に いる 瞬間なので 見えない。手は 描かないだけで 動き続ける
  hyoko: { dur: 5.3, peak: 1, expr: q.get('hy_face') || 'てへ', ex0: 3.2, ex1: 4.8, withHands: HY.T2 + 0.02, handsShow: (u) => u < HY.T2 || u >= HY.T5,
    g: (u) => HY.Z * hyZoom(u) * (1 + 0.1 * gss(HY.T3 + 0.3, HY.T4, u)), dark: () => 0,
    // 実験 17h（作者: のぞく所で もう 大きくなっていて・そのあと ヒュンと同じように 下へ消えて・飛び出す）。
    //   タメ（少し沈む）→ ヒュンと 下へ → 間（この間に 大きくなる）→ 大きいまま 目だけ のぞいて、じーっと 見る（まばたきなし・じわじわ 寄る）
    //   → ヒュンと 下へ → 間（もとの大きさへ）→ 飛び出す。変形（縦に伸びる）は、速く動いている間だけ（落ちる 2 回・飛び出す）。止まっている所・着いた所は 1 倍
    pose: (u, dir) => {
      const D = 2330, DZ = 3200, PKZ = HY.PKZ, T1 = 0.5, T2 = HY.T2, T3 = HY.T3, T4 = HY.T4, T4B = HY.T4 + 0.14, T5 = HY.T5, RISE = 0.24;   // DZ: 大きくなっている間、画面の下に 隠れきる深さ
      let dy = 0, sy = 1, roll = 0, pitch = 0;
      if (u < T1) { const a = gss(0, 0.3, u); dy = 26 * a; pitch = -4 * a; }   // タメ: 少し 沈んで、あごを引く（形は 変えない）
      else if (u < T2) { const x = (u - T1) / (T2 - T1); dy = 26 + (D - 26) * x * x; sy = 1 + 0.48 * Math.sin(Math.PI * clamp((x - 0.12) / 0.6, 0, 1)); pitch = -4 * (1 - x); }
      else if (u < T3) { dy = DZ; pitch = -5; }
      else if (u < T4) { dy = DZ - (DZ - PKZ) * gback((u - T3) / 0.24, 1.2); pitch = -5; }
      else if (u < T4B) { const x = (u - T4) / (T4B - T4); dy = PKZ + (DZ - PKZ) * x * x; sy = 1 + 0.48 * Math.sin(Math.PI * clamp((x - 0.3) / 0.65, 0, 1)); pitch = -5; }   // 伸びは、少し 落ちてから（すぐ 伸ばすと、頭が いったん 上へ 出る）
      else if (u < T5) { dy = DZ; pitch = -5; }
      else {
        const x = clamp((u - T5) / RISE, 0, 1), up = gback(x, 1.0);
        dy = D * (1 - up); pitch = -5 * (1 - gss(T5, T5 + 0.2, u));
        sy = 1 + 0.42 * Math.sin(Math.PI * clamp(x / 0.45, 0, 1));
        roll = dir * 5 * gss(T5 + 0.15, T5 + 0.5, u) * (1 - gss(4.5, 5.1, u));
      }
      return { roll, pitch, yaw: 0, dy, dx: 0, sy, sx: Math.pow(sy, -0.6) }; },
    ev: (t, dir) => [
      [0, () => { life.gzX = life.gzY = 0; life.gzUntil = -1; life.postRoll *= 0.2; life.postYaw *= 0.2; }],
      [1.3, () => { lifeHoldBlink(1900); }],
      [3.44, () => { lifeKick(1.6); }],
    ] },
  // 実験 50: ひょこっ＋動画（作者「ひょこっ で 下に 消えた あとに、走り回る・飛び跳ねる 動画を 差し込んで 視聴者を 驚かせたい。動画が 終わったら、
  //   ひょこっ の 外から 戻ってくる 動きで 2D アバターに 切り替わる」）。今の ひょこっ は 変えない（別の 演技。作者が 選んだ）。
  //   タメ → ヒュンと 下へ（ひょこっ の 0〜HY.T2 と 同じ）→ 動画（キャラは 隠れたまま。clips/<モデル>/ の 動画を キャラの 層の あと・手の 前に 重ねる）
  //   → 動画が 終わったら 飛び出す → てへ（ひょこっ の HY.T5 から あと と 同じ）。目だけ のぞく 所は 飛ばす（作者が 選んだ）。
  //   手の 途中でも 出せる（ひょこっ と 同じ withHands。作者が 選んだ）。動画の 流し始め・終わりは clipStep（動画の 長さが 変わっても 合う）
  hyokov: { peak: 1, withHands: HY.T2 + 0.02,
    get dur() { return CR.te === null ? Math.max(CR.max, HY.T2 + 0.05) : CR.te + (GK_KINDS.hyoko.dur - HY.T5); },
    handsShow: (u) => { const w = hyvU(u); return w < HY.T2 || w >= HY.T5; },
    g: (u) => GK_KINDS.hyoko.g(hyvU(u)), dark: () => 0,
    pose: (u, dir) => GK_KINDS.hyoko.pose(hyvU(u), dir),
    start: () => { if (CLIP) CLIP.stop(); CR.on = false; CR.te = null; CR.skip = false; CR.max = HY.T2 + hvMax(); },   // 位置合わせの 止めた コマは 消す（コードの 見直し）。動画が 止まっても、長さ + 2 秒で 飛び出す
    ev: () => [
      [0, () => { life.gzX = life.gzY = 0; life.gzUntil = -1; life.postRoll *= 0.2; life.postYaw *= 0.2; }],
    ] },
  // 大泣き（実験 25。作者: 大泣きは ふだんの表情としては 大きすぎる → アクションを付けて 演技に）:
  //   こらえる（0.72 秒。うつむいて 困り顔・小さく 震える = タメ）→ 決壊（0.2 秒。ぱっと 顔を上げて 大泣きの顔・少し 寄る。縦に伸びるのは 上げている間だけ）
  //   → 泣く（3.2 秒。少し 上を向いて、いやいや と 頭を 左右に振る・しゃくりあげて 小さく 上下。口は 声が無くても 波打つ）→ しゃくりあげて 2 回 跳ねる（困り顔）→ 戻る
  naki: { dur: 5.4, peak: +(q.get('nk_peak') || 0.42), expr: '困り', ex0: 0.04, ex1: NK.T + 0.5,   // 寄りは ドヤ（0.38）と 同じくらい（作者: 0.2 では impact が 無い）
    g: (u) => (-0.16 * gss(0, 0.5, u) * (1 - gss(NK.T, NK.T + 0.08, u)) + gback((u - NK.T) / 0.2, 1.5) * (1 + 0.08 * gss(1.2, 3.6, u))) * (1 - gss(NK.E, NK.E + 0.45, u)),
    dark: () => 0,
    pose: (u, dir) => {
      const T = NK.T, E = NK.E, hold = gss(0, 0.4, u), x = clamp((u - T) / 0.2, 0, 1), up = u < T ? 0 : gback(x, 1.5), fast = u > T && x < 1 ? Math.sin(Math.PI * x) : 0;
      const cry = up * (1 - gss(E, E + 0.25, u)), cu = u - T;                       // 泣いている間（0〜1）
      const shake = gss(0.2, 0.55, u) * (1 - up), hic = (c) => { const v = clamp((u - c) / 0.26, 0, 1); return Math.sin(Math.PI * v); };   // こらえる間の 震え / しゃくりあげ
      const end = hic(E + 0.3) + 0.75 * hic(E + 0.72);
      return {
        yaw: dir * cry * 6 * Math.sin(TAU * 0.85 * cu), roll: dir * (-2 * hold * (1 - up) + cry * 3.2 * Math.sin(TAU * 0.85 * cu + 0.9)),
        pitch: -7 * hold * (1 - up) + cry * (8 + 1.5 * Math.sin(TAU * 0.5 * cu)) - 3 * gss(E, E + 0.3, u) * (1 - gss(E + 0.9, E + 1.2, u)),
        dy: 10 * hold * (1 - up) - cry * (16 + 5 * Math.abs(Math.sin(TAU * 1.3 * cu))) - 14 * fast - 13 * end,
        dx: 2.4 * shake * Math.sin(TAU * 13 * u), sy: 1 + 0.09 * fast, sx: Math.pow(1 + 0.09 * fast, -0.6), cry };
    },
    ev: (t, dir) => [
      [NK.T - 0.02, () => {   // 決壊: こらえる顔（困り）から、間に ふだんの顔を はさまずに、大泣きへ
        const pv = handExpr && handExpr.on ? handExpr.prev : exprName;
        if (EXPR['大泣き']) { setExpr('大泣き'); handExpr = { name: '大泣き', at: 0, until: t + NK.E, prev: pv, on: true }; }
        lifeKick(1.5);
      }],
      [NK.E - 0.02, () => {   // 落ち着く: 困り顔で しゃくりあげてから、もとの顔へ
        const pv = handExpr && handExpr.on ? handExpr.prev : exprName;
        setExpr('困り'); handExpr = { name: '困り', at: 0, until: t + NK.E + 1.05, prev: pv, on: true };
      }],
    ] },
  // 仰天（実験 26。作者: 流れは そのまま・目は 点が 中くらい・演技の行に）。最初から 最後まで こちらを 見たまま（横は 向かない）:
  //   固まる（0.4 秒。視線と まばたきを 止めて、目が 少し 見開く・少し 引く = タメ。待機の ゆれは 止めない）
  //   → 仰天（0.2 秒。一気に 寄って、点の瞳 + 叫び口に 替わる。あごを 少し 上げて、体が 小さく 浮く。縦に 伸びるのは 動いている間だけ。頭を 奥へ 小さくする のけぞりは 使わない）
  //   → 叫ぶ（約 2 秒。口が わなわな・小さく 震える・寄ったまま じわっと）→ 戻る（0.8 秒。ぱちぱち まばたきの 1 回目に 隠して、もとの顔へ）
  gyoten: { dur: 3.5, peak: +(q.get('gy_peak') || 0.42), expr: '仰天', ex0: GY.T - 0.03, ex1: GY.E - 0.01,
    g: (u) => (-0.12 * gss(0, 0.3, u) * (1 - gss(GY.T, GY.T + 0.06, u)) + gback((u - GY.T) / 0.2, 1.5) * (1 + 0.06 * gss(0.8, GY.E - 0.2, u))) * (1 - gss(GY.E, GY.E + 0.6, u)),
    dark: () => 0,
    pose: (u, dir) => {
      const T = GY.T, E = GY.E, hold = gss(0, 0.22, u), x = clamp((u - T) / 0.2, 0, 1), up = u < T ? 0 : gback(x, 1.5), fast = u > T && x < 1 ? Math.sin(Math.PI * x) : 0;
      const yell = up * (1 - gss(E - 0.1, E + 0.12, u)), cu = u - T;   // 叫んでいる間（0〜1）
      const trem = yell * (2.6 + 4.4 * (1 - gss(0.15, 1.0, cu)));       // 震え: はじめ 大きく、あとは 小さく
      return {
        yaw: 0, roll: dir * 1.5 * yell, pitch: -2.5 * hold * (1 - up) + yell * 7,
        dy: 6 * hold * (1 - up) - yell * 10 - 16 * fast,
        dx: trem * Math.sin(TAU * 14 * u), sy: 1 + 0.1 * fast, sx: Math.pow(1 + 0.1 * fast, -0.6), yell,
        mute: gss(0, 0.1, u) * (1 - gss(E + 0.05, E + 0.5, u)),   // 声（リップシンク）は、演技の はじめから 叫び終わりまで 口に 反映しない（作者）。戻る間に、なだらかに 戻す
        turn: 1 - (1 - GY.turn) * gss(T - 0.04, T + 0.18, u) * (1 - gss(E, E + 0.6, u)) };   // 左右の 可動域は、寄る 0.2 秒の間に せばめて（速く動いている間に 変える）、戻るときに 広げる
    },
    ev: (t) => [
      [0, () => { life.postRoll *= 0.2; life.postYaw *= 0.2; lifeLook(nowT / 1000, 0, 0, GY.E + 0.2, 0); lifeHoldBlink(GY.E * 1000); lifePulse(nowT / 1000, 0.62, { wide: 0.15, brow: 0.4 }); }],
      [GY.T, () => { lifeKick(1.6); }],
      [GY.E - 0.08, () => { life.forceBlink = { at: nowT, n: 2 }; }],
    ] },
  // 激怒（実験 28。作者: ほかと 違う感じの カートゥーン的な 実験・「完全に お任せ」）。溜めて → 爆発 → しぼむ（今までの「すぐ 寄って 止める」と 山の形が 逆）:
  //   むっ（0.3 秒。にらむ・歯を 食いしばる・少し うつむく）→ 溜める（1.3 秒。顔が 下から 赤く 染まる・震えが だんだん 大きく・じわじわ 縮こまる。形は 変えない）
  //   → 爆発（0.2 秒。一気に 伸び上がって、頭だけ 大きくなって 迫る・口を 開けて 怒鳴る。縦に 伸びるのは 動いている間だけ）→ 怒鳴る（1.2 秒。頭が 大きいまま ぶるぶる）
  //   → しぼむ（ぷしゅーっと 頭が もとへ・赤みが 上から 引く・歯を 食いしばった顔に 戻って、ふんっ と あごを 上げる）→ もとの顔
  gekido: { dur: 4.35, peak: +(q.get('gd_peak') || 1), expr: '激怒', ex0: 0.06, ex1: GD.B + 0.5, view: { face: GD.head, body: GD.body, drop: 30, fy: 0 },
    g: (u) => gback((u - GD.B) / 0.2, 1.6) * (1 - gss(GD.E, GD.E + 0.55, u)),
    dark: () => 0,
    pose: (u, dir) => {
      const A = GD.A, B = GD.B, E = GD.E, on = gss(0, A, u), build = gss(A, B - 0.05, u);
      const x = clamp((u - B) / 0.2, 0, 1), up = u < B ? 0 : gback(x, 1.5), fast = u > B && x < 1 ? Math.sin(Math.PI * x) : 0;
      const yell = up * (1 - gss(E - 0.1, E + 0.12, u)), hm = gss(E + 0.5, E + 0.64, u) * (1 - gss(E + 1.0, E + 1.22, u));   // 怒鳴っている間 / ふんっ
      const trem = (0.5 + 6.5 * build * build) * (1 - up) + yell * (4 + 6 * (1 - gss(0.1, 0.9, u - B)));   // 震え: 溜めの間 だんだん 大きく → 爆発で いちばん 大きく → 少し 小さく
      return {
        yaw: dir * 2.4 * yell * Math.sin(TAU * 2.7 * (u - B)), roll: dir * (1.5 * build * (1 - up) - 2 * yell + 5 * hm),
        pitch: (-4 * on - 5 * build) * (1 - gss(B, B + 0.24, u)) + gss(B, B + 0.24, u) * (1 - gss(E - 0.1, E + 0.12, u)) * 5 + 10 * hm,   // 顔を 上げるのは なだらかに（行きすぎる式だと、1 コマの 変化が 大きすぎた）
        dy: (4 * on + 20 * build) * (1 - up) - yell * 14 - 22 * fast - 8 * hm,
        dx: trem * Math.sin(TAU * (11 * u + 2.5 * build * u)), sy: 1 + 0.12 * fast, sx: Math.pow(1 + 0.12 * fast, -0.6), yell,
        red: gss(A + 0.05, B - 0.1, u) * (1 - gss(E + 0.05, E + 0.6, u)),
        mute: gss(0, 0.1, u) * (1 - gss(E + 0.6, E + 1.1, u)),
        turn: 1 - (1 - GD.turn) * gss(B - 0.08, B + 0.24, u) * (1 - gss(E, E + 0.6, u)) };
    },
    ev: (t) => {
      const sw = (name, until) => { const pv = handExpr && handExpr.on ? handExpr.prev : exprName; if (EXPR[name]) { setExpr(name); handExpr = { name, at: 0, until: t + until, prev: pv, on: true }; } };   // 間に ふだんの顔を はさまずに、次の顔へ
      return [
        [0, () => { life.postRoll *= 0.2; life.postYaw *= 0.2; lifeLook(nowT / 1000, 0, 0, GD.E + 0.4, 0); lifeHoldBlink((GD.E + 0.4) * 1000); }],
        [GD.B - 0.02, () => { sw('激怒_怒鳴る', GD.E + 0.3); lifeKick(2.0); }],
        [GD.E - 0.02, () => { sw('激怒', GD.E + 0.8); }],
        [GD.E + 0.5, () => { sw('ふんっ', GD.E + 1.08); }],
      ];
    } },
};
const gkRun = { t0: -1e9, on: false, ev: [], g0: GK.g, kind: 'yami', dir: 1 }, gkAdd = { roll: 0, pitch: 0, yaw: 0, dy: 0, dx: 0, sx: 1, sy: 1, cry: 0, yell: 0, turn: 1, mute: 0, red: 0 };   // turn: 演技の間、顔の 左右の向き（マウス・カメラ）を この割合に せばめる（1 = そのまま）。mute: 演技の間、声（リップシンク）を 口に 反映しない割合（0 = ふだんどおり）
let gkHands = true;   // 実験 49: 今 手を 描くか（演技の handsShow。止めた絵 gkPose でも 同じ）
function gkAt(kind, u, dir) {   // その瞬間の、寄りの大きさ・影・頭の向き
  const K = GK_KINDS[kind];
  gkHands = u < 0 || u >= K.dur || !K.handsShow || K.handsShow(u);
  if (u < 0 || u >= K.dur) { GK.g = gkRun.g0; GK.dark = GK.dark0; gkAdd.roll = gkAdd.pitch = gkAdd.yaw = gkAdd.dy = gkAdd.dx = gkAdd.cry = gkAdd.yell = gkAdd.mute = gkAdd.red = 0; gkAdd.sx = gkAdd.sy = gkAdd.turn = 1; Object.assign(GK, GK_BASE); return; }
  Object.assign(GK, GK_BASE, K.view || null);
  GK.g = gkRun.g0 + (q.has('gk_peak') ? GK.peak : K.peak) * K.g(u); GK.dark = K.dark(u) * GK.darkK;
  const ps = K.pose(u, dir);
  gkAdd.roll = ps ? ps.roll : 0; gkAdd.pitch = ps ? ps.pitch : 0; gkAdd.yaw = ps ? ps.yaw : 0; gkAdd.dy = ps ? ps.dy || 0 : 0; gkAdd.dx = ps ? ps.dx || 0 : 0; gkAdd.sx = ps ? ps.sx || 1 : 1; gkAdd.sy = ps ? ps.sy || 1 : 1; gkAdd.cry = ps ? ps.cry || 0 : 0; gkAdd.yell = ps ? ps.yell || 0 : 0; gkAdd.turn = ps && ps.turn !== undefined ? ps.turn : 1; gkAdd.mute = ps ? ps.mute || 0 : 0; gkAdd.red = ps ? ps.red || 0 : 0;
}
// ---- 実験 49: 演技と 手の 決まり（作者「ハンドモーション中や マイクを 持っている時は、演技は ひょこっ 以外は 出来ないように。顔が 大きくなったり するので、手が 残っていたりすると 変」）----
// ① 手を 使っている間（手の動き・やれやれ・マイクを 持つ・下ろす途中）に 出せる 演技は、withHands の ある物（ひょこっ）だけ。
// ② 演技の 最中は、どの 演技でも、手の動き・やれやれ・マイクを 入れるのは 出さない（js/hands.js の blocked。マイクを 切るのは いつでも）。
// ③ 演技は 1 つずつ（前から）。キー・パネル・合図の入口・録画の台本（window.__gk）の どれも gkPlay を 通るので、同じ 決まり。パネルの 演技の ボタンも、出せない間は 薄く
const ACT_OK = { naki: () => !!EXPR['大泣き'], gyoten: () => !!(EXPR['仰天'] && EXPR['仰天'].irisK), gekido: () => !!EXPR['激怒_怒鳴る'],
  hyokov: () => !!(CLIP && CLIP.ready()) };   // 実験 50: 動画を 読み終わるまでは 出さない   // その演技の顔が 無いモデルでは 出さない（実験 44 から。合図の入口に あった物を ここへ）
function actCan(kind) {
  const K = has0(GK_KINDS, kind) ? GK_KINDS[kind] : null;
  if (!K || gkRun.on) return false;
  if (TWIN && TWIN.locked()) return !!kidCall('__can', 'act', kind);   // 実験 51・52: 変身の途中は 出さない。チビの間は、チビに 聞く
  if (ACT_OK[kind] && !ACT_OK[kind]()) return false;
  if (!K.withHands && HANDS && HANDS.inUse()) return false;   // ①
  return true;
}
function has0(o, k) { return Object.prototype.hasOwnProperty.call(o, k); }   // constructor・toString などを 弾く
actBusy = () => gkRun.on;   // ②
// 手を 使っている 途中に ひょこっ を 出したとき: 手の動きの 顔と 目の 細めは、キャラが 画面の下へ 隠れきった所（withHands 秒）で 終える。
// 手の 決まった時刻の 反応（handEvs。はずみ・かしげ・ため息）は、押した 瞬間に 止める（ひょこっ の はじめが かしげを 戻す）。
// のぞく・飛び出す所は、手なしの ひょこっ と 同じ顔。手は 隠れたまま 動き終わる。前は 手の顔が 残って、ひょこっ の「てへ」が 出なかった
function actOverHands(t, K) {
  const end = t + K.withHands;
  handEvs.length = 0;
  if (handExpr) { if (handExpr.on) handExpr.until = Math.min(handExpr.until, end); else handExpr = null; }
  if (life.softUntil > end) life.softUntil = end;
  if (EXPR[K.expr] && handExpr) {   // 手の顔が 終わってから、演技の顔を 入れる（ev は 秒の 順に 並べる）
    const e = [K.ex0, () => { if (!handExpr) handExpr = { name: K.expr, at: 0, until: t + K.ex1, prev: null, on: false }; }];
    const i = gkRun.ev.findIndex((x) => x[0] > K.ex0);
    gkRun.ev.splice(i < 0 ? gkRun.ev.length : i, 0, e);
  }
}
function gkPlay(kind) {
  kind = has0(GK_KINDS, kind) ? kind : 'yami';
  if (kind === 'hyokov' && hvCanSkip()) { CR.skip = true; return true; }   // 実験 50: 動画の 最中に もう 一度（キー・ボタン・合図）= 動画を 切って 飛び出す（作者が 足すと 決めた）
  if (TWIN && TWIN.locked()) return !!kidCall('__cue', 'act:' + kind);   // 実験 52: チビの間は、チビが 演じる
  if (!actCan(kind)) return false;
  const t = nowT / 1000, K = GK_KINDS[kind];
  Object.assign(gkRun, { t0: t, on: true, kind, dir: life.dir >= 0 ? 1 : -1 });
  if (K.start) K.start(t);   // 実験 50: その演技の 進みを 戻す（ひょこっ＋動画）。ほかの 演技には 無い
  gkRun.ev = K.ev(t, gkRun.dir);
  if (K.withHands && HANDS && HANDS.inUse()) actOverHands(t, K);   // 生きている感を 切っていても（手の顔は 生きている感と 関係なく 戻る。コードの 見直し）
  if (life.on) {
    if (EXPR[K.expr] && !handExpr) handExpr = { name: K.expr, at: t + K.ex0, until: t + K.ex1, prev: null, on: false };
    life.nextIdle = Math.max(life.nextIdle, t + K.dur + 0.5);
  }
  return true;
}
window.__actCan = actCan;   // 実験 49: 今 出せるか（試験用）
function hvCanSkip() { return gkRun.on && gkRun.kind === 'hyokov' && CR.on && CR.te === null && !CR.skip; }   // 実験 50: 今 押すと 動画を 切って 飛び出せるか
const actPress = (k) => actCan(k) || (k === 'hyokov' && hvCanSkip());   // ボタンを 濃くするか（出せる・動画を 切れる）
window.__actPress = actPress;
window.__clipInfo = () => (CLIP ? { ready: CLIP.ready(), showing: CLIP.showing(), paused: CLIP.video.paused, muted: CLIP.video.muted, t: CLIP.video.currentTime, dur: CLIP.dur(), te: CR.te } : null);   // 実験 50: ひょこっ＋動画 の 動画の 状態（試験用。読むだけ）
{   // 実験 49: パネルの「演技」の ボタンも、今 出せない間は 薄くする（手の ボタンと 同じ。手を 使っている間・ほかの 演技の 途中）。0.1 秒ごとに 見直す
  const ab = [...document.querySelectorAll('#acts button[data-act]')];
  if (ab.length) setInterval(() => { for (const b of ab) b.classList.toggle('busy', !actPress(b.dataset.act)); }, 100);   // 実験 50: ひょこっ＋動画 は 動画の 最中も 濃い（押すと 動画を 切る）
}
function gkStep() {
  if (!gkRun.on) return;
  const u = nowT / 1000 - gkRun.t0;
  while (gkRun.ev.length && u >= gkRun.ev[0][0]) { const f = gkRun.ev.shift()[1]; if (life.on) f(); }
  gkAt(gkRun.kind, u, gkRun.dir);
  if (u >= GK_KINDS[gkRun.kind].dur) gkRun.on = false;
}
// 実験 50: ひょこっ＋動画 の 動画を 流す・止める（フレームの 時刻で 進める。生きている感を 切っていても 流す）。
// キャラが 下へ 隠れきった 所（HY.T2）で 頭から 流し、終わったら（止まっても 長さ + 2 秒で）飛び出しへ。飛び出した後の 反応と「てへ」は ひょこっ と 同じ 時刻の 並び
function clipStep() {
  if (!CLIP) return;
  if (!(gkRun.on && gkRun.kind === 'hyokov')) {
    if (CR.on) { CLIP.stop(); CR.on = false; }
    if (handExpr && handExpr.until === Infinity) handExpr.until = nowT / 1000;   // 隠れている 間に 入れた 顔が 残らない（ふつうは 飛び出す 所で 長さを 決める）
    if (CLIP_ALIGN.on && !CLIP.showing() && CLIP.ready()) CLIP.still(CLIP_ALIGN.t);   // 位置合わせの 間は、止めた コマを 出しておく
    return;
  }
  const u = nowT / 1000 - gkRun.t0, t = nowT / 1000, H = GK_KINDS.hyoko, nm = EXPR[HV_FACE] ? HV_FACE : H.expr;
  if (CR.te !== null || u < HY.T2) return;   // まだ 沈んでいる 途中・もう 飛び出した
  if (!CR.on) { CR.on = CLIP.play(); if (CR.on) { CR.max = u + hvMax(); return; } }   // 隠れきった 所で 頭から 流す（流せなかったら、すぐ 飛び出す）。待つ 上限は 流しはじめから（コードの 見直し）
  else {
    // 最後の 顔は、隠れている 間に 入れておく（ひょこっ が 飛び出す 前に「てへ」に するのと 同じ 出方。作者が 選んだ）。手の 顔が 終わってから。長さは 飛び出す 所で 決める
    if (life.on && !handExpr && EXPR[nm]) handExpr = { name: nm, at: t, until: Infinity, prev: null, on: false };
    if (!CR.skip && !CLIP.ended() && u < CR.max) return;   // 流している 間（もう 一度 押されたら 切る）
  }
  {
    CLIP.stop(); CR.on = false; CR.te = u;
    gkRun.ev.push([u + (3.44 - HY.T5), () => { lifeKick(1.6); }]);   // ひょこっ の 飛び出しの 反応（3.44 秒）と 同じ 間合い
    if (handExpr && handExpr.name === nm && handExpr.until === Infinity) handExpr.until = t + (H.ex1 - HY.T5);   // 飛び出してから ひょこっ と 同じ 長さ
    else if (life.on && EXPR[nm] && !handExpr) handExpr = { name: nm, at: t + (H.ex0 - HY.T5), until: t + (H.ex1 - HY.T5), prev: null, on: false };   // 短い 動画で 間に 合わなかった とき
    if (life.on) life.nextIdle = Math.max(life.nextIdle, t + (H.dur - HY.T5) + 0.5);
  }
}
function clipWait() { return Promise.race([CLIP.ok.catch(() => {}), new Promise((r) => setTimeout(r, 15000))]); }   // 実験 50: 止めた絵の 前に 動画を 読み終わるのを 待つ（15 秒で あきらめる = 読み込み完了には なる。コードの 見直し）
const GK_STILL = q.has('gkPose');   // 実験 36: 演技を 止めた絵（gkPose）の間も、演技の最中と 同じに 扱う（下まぶたの細め・瞳のつぶれを 入れない）
if (q.has('gkPose')) {
  const m = String(q.get('gkPose')).split(':'), kind = has0(GK_KINDS, m[0]) ? m[0] : 'yami', u = +m[m.length - 1] || 0;
  if (kind === 'hyokov' && CLIP) {   // 実験 50: ひょこっ＋動画 を 止めた絵: 動画の 間（HY.T2 から 動画の 長さ）は その秒の 動画の コマ、そのあとは 飛び出す 所
    await clipWait();
    const d = CLIP.dur(); CR.max = HY.T2 + d + 2; CR.te = HY.T2 + d;
    if (u >= HY.T2 && u < HY.T2 + d) await CLIP.still(u - HY.T2);
  }
  gkAt(kind, u, q.get('gk_dir') === '-1' ? -1 : 1); gkRun.g0 = 0;   // 実験 49: constructor などの 名前で 止まらない（has0）
}
if (CLIP_ALIGN.on) { await clipWait(); await CLIP.still(CLIP_ALIGN.t); }   // 位置合わせの 止めた絵（clipPose）
// 顔の影（GK.dark 0〜1）: 層ごとに 色を掛けて 暗くする（目は 明るいまま = 影の中で 目だけが 浮く）。前髪が 顔に落とす影も、長く・濃くする（drawShadow）
const GK_TINT = { face: [0.78, 0.70, 0.83], front: [0.72, 0.66, 0.79], top: [0.74, 0.69, 0.80], back: [0.58, 0.53, 0.68], body: [0.64, 0.60, 0.74], hp: [0.66, 0.62, 0.76], eye: [1, 0.97, 0.97], nose: [0.60, 0.50, 0.60] };   // nose: 鼻の絵の 赤みのある影は、暗い顔の上では 明るく浮くので、強めに 沈める
const gkTintBuf = [1, 1, 1];
let curTint = null;
function gkTint(cls) {
  const d = GK.dark, c = cls && GK_TINT[cls];
  if (!d || !c) { if (curTint) { gl.uniform3f(U.uTint, 1, 1, 1); curTint = null; } return; }
  for (let i = 0; i < 3; i++) gkTintBuf[i] = 1 + (c[i] - 1) * d;
  gl.uniform3fv(U.uTint, gkTintBuf); curTint = gkTintBuf;
}
window.__gk = gkPlay;
function setView() {
  let cx = VIEW.cx - gkAdd.dx, cy = VIEW.cy - gkAdd.dy, half = VIEW.half;   // gkAdd.dx・dy: 決め演技の、キャラ全体の 左右・上下（右・下が +）
  if (leanS !== 1) { const px = 1500, py = BODY_BOTTOM; cx = px - (px - VIEW.cx) / leanS - gkAdd.dx; cy = py - (py - VIEW.cy) / leanS - gkAdd.dy; half = VIEW.half / leanS; }
  const sqx = gkAdd.sx, sqy = gkAdd.sy;
  if (sqx !== 1 || sqy !== 1) {   // 決め演技の つぶし・伸ばし（キャラ全体。首の付け根のあたりを 中心に）。層ごとの寄り（viewK）より 前に 掛ける（あとに 掛けると、層ごとに 中心が ずれて、顔と体が 離れる）
    cx = GK_N[0] + gkAdd.dx - (GK_N[0] + gkAdd.dx - cx) / sqx; cy = GK_N[1] + gkAdd.dy - (GK_N[1] + gkAdd.dy - cy) / sqy;
  }
  if (viewK) { cx = (cx - viewK.tx) / viewK.s; cy = (cy - viewK.ty) / viewK.s; half /= viewK.s; }
  const zx = sqx / (half * (view.width / view.height)), zy = sqy / half;
  gl.uniform4f(U.uView, cx, cy, zx, zy);
}
function makeLayer(drawFn, sel1, sel2, alpha = 1) {
  gl.bindFramebuffer(gl.FRAMEBUFFER, layerFbo);
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.uniform1i(U.uMode, 0); gl.blendFunc(gl.ONE, gl.ONE);
  setMask(NONE, NONE);
  drawFn();
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  setBlend(false); setMask(sel1, sel2);
  gl.uniform4f(U.uView, 0, 0, 1, 1);
  if (curTint) gl.uniform3f(U.uTint, 1, 1, 1);
  drawRaw(fsQuad, layerTex, alpha);
  if (curTint) gl.uniform3fv(U.uTint, curTint);
  setView();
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
  const irisDiff = (key) => diffs.filter((p) => p.sel2 !== NONE && !p.L.name.startsWith('瞳3D') && (key === 'R' ? p.sel2 === EYE_R : p.sel2 === EYE_L));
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
    if (L.name === '瞳ベースR' || L.name === '瞳ベースL') for (const nm of ['瞳3D地', '瞳3D光']) { const d = diffs.find((pp) => pp.L.name === nm + L.name.slice(-1)); if (d) draws.push({ p: d }); }   // 実験 38
    if (L.name === 'ハイライト1R') for (const d of irisDiff('R')) draws.push({ p: d });
    if (L.name === 'ハイライト1L') for (const d of irisDiff('L')) draws.push({ p: d });
    if (L.path === '頭/顔/眉毛') browParts.push(p);
  }
  // まつげを、髪の上にも重ねる（キーの形の目だけ。model.json の lashOver）
  const lashOver = q.has('lashOver') ? +q.get('lashOver') : model.lashOver;   // ?lashOver= で試せる
  if (lashOver > 0) for (const k of ['R', 'L']) if (eyes[k].ke) draws.push({ keyEye: k, over: lashOver });
  // 眉は髪の上にも重ねて描ける（怒り・蔑むで、眉の角度が、髪に隠れずに見えるように）
  for (const p of browParts) draws.push({ p, alpha: () => F.browShow * 0.92, tint: Array.isArray(model.browTint) ? model.browTint : null });
  // 実験 51f: 髪ごしの眉より 上に 描く物（model.json の browUnder = レイヤーの名前。髪の上に 乗っている 髪飾りが、眉の そばに ある モデル用。書かなければ 前と同じ）
  if (Array.isArray(model.browUnder)) for (const nm of model.browUnder) { const pp = parts.find((x) => x.L.name === nm); if (pp) draws.push({ p: pp }); }
  I3D.has = ['瞳3D地R', '瞳3D光R', '瞳3D地L', '瞳3D光L'].every((nm) => diffs.some((pp) => pp.L.name === nm));   // 実験 38: 絵の そろった モデルだけ
}
const pFace = parts.find((p) => p.L.name === '輪郭ベース');
// 顔が 下から 赤く 染まる（実験 28）: 染まりはじめの高さ（首の絵の 下の端より 下）→ 染まりきった高さ（顔の絵の 上の端より 上）。モデルの y
const RED_Y = (() => { const nk = LAYERS.find((L) => L.name === '首'), fb = pFace ? pFace.L : null; return [(nk ? nk.y + nk.h : fb ? fb.y + fb.h : 1200) + 40, (fb ? fb.y : 100) - 70]; })();
const pWhiteR = parts.find((p) => p.L.name === '白目R'), pWhiteL = parts.find((p) => p.L.name === '白目L');

// ---- 落ち影（model.json の castShadow。書かなければ、無し = 前と同じ）------------------
// 手前の物（cast）の、いまの形（向き・かしげ・髪の揺れのあとの形）を、少しずらして（dx・dy。モデルの画素。画面の右・下が +）、
// 奥の物（on）の上にだけ、1 色を掛けて描く（乗算。境目のはっきりした、セル塗りの影）。毎フレーム、手前の物の形から作るので、
// 顔を動かすと、あごの下の影が ついてくる。髪が揺れると、顔に落ちた髪の影も揺れる（絵に描き込んだ影は、動かない）
//   castShadow: [{ id: 'neck', cast: ['輪郭ベース'], on: '首', after: '首', dy: 60, color: [0.89, 0.68, 0.62] },
//                { id: 'hair', castPath: '頭/前髪', on: 'face', after: '目の下の印', dy: 24, color: [0.89, 0.68, 0.62] }]
//   cast: 影を落とす物（レイヤーの名前の一覧）。castPath: パスが これで始まるレイヤーの全部（髪の房など）
//   on: 影が落ちる先（レイヤーの名前。'face' は、顔の輪郭の内側）。名前の一覧でもよい。onPath: パスが これで始まるレイヤーの全部
//   after: このレイヤーの すぐあとに描く（そのあとに描く物 = 目・眉・口・服は、影の上に重なる）。
//     落ちる先が何枚かあって、after を書かなければ、落ちる先の 1 枚ごとに、その すぐあとに描く（服 → 小物 の順に重なった物の、
//     どれにも落ちる影。間に描く物 = 首には、落ちない）。after を書けば、落ちる先を まとめた形へ、そこで 1 回だけ描く
//   color: 掛ける色（0〜1。明るい肌の色に掛けると、影の色になる値）
//   pitch: 上下の向きで、ずらす量を変える割合（下を向くと長く・上を向くと短く。書かなければ 0）
// URL の sh_<id>=<dy>（0 で、その影なし）・sh_<id>x=<dx>・sh_<id>p=<pitch> で、書き出さずに試せる
const SHADOWS = [];
for (const s of (Array.isArray(model.castShadow) ? model.castShadow : [])) {
  const id = String(s.id || SHADOWS.length);
  const cast = parts.filter((p) => (Array.isArray(s.cast) && s.cast.includes(p.L.name)) || (s.castPath && p.L.path.startsWith(s.castPath)));
  const isFace = s.on === 'face', onL = Array.isArray(s.on) ? s.on : [s.on];
  const recvs = isFace ? [] : parts.filter((p) => onL.includes(p.L.name) || (s.onPath && p.L.path.startsWith(s.onPath)));
  const idxOf = (name) => draws.findIndex((d) => d.p && !d.alpha && d.p.L.name === name);
  if (!cast.length || (!isFace && !recvs.length)) { console.warn('castShadow: レイヤーが見つかりません', id); continue; }
  const num = (k, v) => (q.has(k) ? +q.get(k) : +v || 0);
  const base = { id, cast, dx: num('sh_' + id + 'x', s.dx), dy: num('sh_' + id, s.dy), pitch: num('sh_' + id + 'p', s.pitch),
    color: Array.isArray(s.color) && s.color.length === 3 ? s.color.map(Number) : [0.89, 0.68, 0.62] };
  const put = (at, recv) => { const sh = Object.assign({ recv }, base); draws.splice(at + 1, 0, { shadow: sh }); SHADOWS.push(sh); };
  if (isFace || s.after) {   // 1 回だけ描く（落ちる先を まとめた形へ）
    const at = idxOf(s.after);
    if (at < 0) { console.warn('castShadow: レイヤーが見つかりません', id); continue; }
    put(at, isFace ? null : recvs);
  } else for (const r of recvs) { const at = idxOf(r.L.name); if (at >= 0) put(at, [r]); }   // 落ちる先の 1 枚ごとに
}

// ---- マスク用の描画先 ------------------------------------------------------
const maskTex = gl.createTexture();
const maskFbo = gl.createFramebuffer();
const recvTex = SHADOWS.some((s) => s.recv) ? gl.createTexture() : null, recvFbo = recvTex ? gl.createFramebuffer() : null;   // 落ち影: 影が落ちる先の形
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
  if (recvTex) {
    gl.bindTexture(gl.TEXTURE_2D, recvTex);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.bindFramebuffer(gl.FRAMEBUFFER, recvFbo);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, recvTex, 0);
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
}
addEventListener('resize', resize);
resize();
// 落ち影を 1 つ描く（render の、描く順の中から呼ぶ）
function drawShadow(sh) {
  const gd = GK.dark && sh.id === 'hair' ? GK.dark : 0;
  const dy = (sh.dy + gd * GK.shHair) * (1 - sh.pitch * pose.sinP), dx = sh.dx;
  if (!dy && !dx) return;
  if (curTint) { gl.uniform3f(U.uTint, 1, 1, 1); curTint = null; }
  gl.uniform1i(U.uMode, 2); gl.blendFunc(gl.ONE, gl.ONE); setMask(NONE, NONE);
  if (sh.recv) {   // 影が落ちる先の形
    gl.bindFramebuffer(gl.FRAMEBUFFER, recvFbo);
    gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
    if (sh.recv.length === 1) { if (GK.g) gkView(gkClass(sh.recv[0].L)); drawRaw(sh.recv[0].mesh, sh.recv[0].tex, 1); }
    else {
      gl.blendEquation(gl.MAX);
      for (const r of sh.recv) {
        if (!showHair && HAIR_PATHS.test(r.L.path)) continue;
        if (GK.g) gkView(gkClass(r.L));
        drawRaw(r.mesh, r.tex, r.alpha() * (r.L.hidden && !r.diff ? 0 : 1) * r.L.opacity);
      }
      gl.blendEquation(gl.FUNC_ADD);
    }
  }
  gl.bindFramebuffer(gl.FRAMEBUFFER, layerFbo);   // 影を落とす物の形（重なった所は、濃いほう）
  gl.clearColor(0, 0, 0, 0); gl.clear(gl.COLOR_BUFFER_BIT);
  gl.blendEquation(gl.MAX);
  let n = 0;
  for (const p of sh.cast) {
    if (!showHair && HAIR_PATHS.test(p.L.path)) continue;
    const a = p.alpha() * (p.L.hidden && !p.diff ? 0 : 1) * p.L.opacity;
    if (a > 0.003) { if (GK.g) gkView(gkClass(p.L)); drawRaw(p.mesh, p.tex, a); n++; }
  }
  gl.blendEquation(gl.FUNC_ADD);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  if (n) {   // ずらして、影が落ちる先の上にだけ、色を掛ける
    const kv = leanS * (viewK ? viewK.s : 1) / VIEW.half;   // モデルの 1 画素が、画面の縦の半分を 1 とした長さで いくつか
    setBlend(true); setMask(FACE, NONE);
    if (sh.recv) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, recvTex); }
    gl.uniform4f(U.uView, -dx * kv / (view.width / view.height), -dy * kv, 1, 1);
    if (gd) gl.uniform3f(U.uTint, sh.color[0] + (0.60 - sh.color[0]) * gd, sh.color[1] + (0.44 - sh.color[1]) * gd, sh.color[2] + (0.55 - sh.color[2]) * gd); else gl.uniform3fv(U.uTint, sh.color);
    drawRaw(fsQuad, layerTex, 1);
    gl.uniform3f(U.uTint, 1, 1, 1);
    if (sh.recv) { gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, maskTex); }
  }
  setBlend(false);
  setView();
}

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
const VIEW = { cx: +(q.get('cx') || MV.cx || 1500), cy: +(q.get('cy') || MV.cy || 1010), half: 1060 / +(q.get('zoom') || MV.zoom || 1) };
const VIEW_BASE = { cx: VIEW.cx, cy: VIEW.cy, half: VIEW.half };   // モデルの 初期の 配置（実験 51 で、チビの 側が 親の 動かした ぶんを 写すのにも 使う）
// ---- 配置（位置と大きさ）をマウスで変える ------------------------------------
//   ドラッグ: 位置を動かす / ホイール: カーソルの場所を中心に大きさを変える / ダブルクリック: 初期の配置に戻す
// 配置はモデルごとにブラウザへ保存する。URL で cx・cy・zoom を指定したとき（確認用の撮影など）は、保存した配置を使わない
{
  const VIEW0 = VIEW_BASE, VKEY = MODEL_NAME + '.view.v1';
  const fixedView = !!TWP || q.has('cx') || q.has('cy') || q.has('zoom');   // 実験 51: チビの 側は、親の 配置に 合わせる（自分の 保存は 使わない）
  if (!fixedView) {
    try { const v = JSON.parse(localStorage.getItem(VKEY) || 'null'); if (v && [v.cx, v.cy, v.half].every((n) => typeof n === 'number' && isFinite(n))) Object.assign(VIEW, { cx: v.cx, cy: v.cy, half: clamp(v.half, 60, 6000) }); } catch (e) { /* 保存が使えない環境では初期の配置 */ }
  }
  const saveView = () => { if (!fixedView) try { localStorage.setItem(VKEY, JSON.stringify(VIEW)); } catch (e) { /* 保存できなくても動作は続ける */ } };
  const upp = () => (2 * VIEW.half) / innerHeight;          // 画面の 1 ピクセルが、モデルの座標でいくつか
  let drag = null;
  view.style.cursor = 'grab'; view.style.touchAction = 'none';
  view.addEventListener('pointerdown', (e) => { if (e.button !== 0) return; drag = { x: e.clientX, y: e.clientY }; view.setPointerCapture(e.pointerId); view.style.cursor = 'grabbing'; });
  view.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const k = upp();
    VIEW.cx -= (e.clientX - drag.x) * k; VIEW.cy -= (e.clientY - drag.y) * k;
    drag.x = e.clientX; drag.y = e.clientY;
  });
  const end = () => { if (drag) { drag = null; view.style.cursor = 'grab'; saveView(); } };
  view.addEventListener('pointerup', end); view.addEventListener('pointercancel', end);
  view.addEventListener('wheel', (e) => {
    e.preventDefault();
    const k0 = upp(), px = e.clientX - innerWidth / 2, py = e.clientY - innerHeight / 2;
    const wx = VIEW.cx + px * k0, wy = VIEW.cy + py * k0;          // カーソルの下にある、モデルの点
    VIEW.half = clamp(VIEW.half * Math.exp(e.deltaY * 0.0012), 60, 6000);
    const k1 = upp();
    VIEW.cx = wx - px * k1; VIEW.cy = wy - py * k1;
    saveView();
  }, { passive: false });
  const resetView = () => { Object.assign(VIEW, VIEW0); saveView(); };
  view.addEventListener('dblclick', resetView);
  const rb = $('#viewreset');
  if (rb) rb.addEventListener('click', resetView);
}
// 実験 20: 基準の顔。動かし方（マウス・カメラ・おまかせ）が そのつど決める値にも、model.params の初期値を 基準として足す（目の開きは 掛ける）。初期値のままなら +0・×1 で 前と同じ
const baseOf = (k) => P_OF[k].def;
const F = {};          // 表情プリセットを足し込んだ、最終的なパラメータ
const smileSide = { R: 1, L: 1 };   // 笑いの目の、片目ずつの効き（台本で、ウインクの開けている方の目を細めないために使う。ふだんは 1）
const browSp = { x: null, v: 0 };   // まゆのはずみ（tune.browBounce）のばね
let idle = true;       // 呼吸などの自動の動きを入れるか
let showHair = q.get('hair') !== '0';   // 髪を描くか（既定は描く。?hair=0 で髪なし = 顔の確認用）
const HAIR_PATHS = /^(結び髪|後ろ髪|頭\/前髪|頭\/帽子|頭\/ピン留め|頭\/顔\/輪郭\/前髪影)/;   // 「髪を描く」を切ったとき、描かないレイヤー
// ---- 実験 27: 髪の色を 変える（model.json の hairColor・URL の hairHue=度・hairSat=・hairVal=・hairHi=・hairBrow=。書かなければ 何もしない = 前と同じ絵）----
// 髪のレイヤー（後ろの髪・前髪・アホ毛・首の裏の塗り・眉）を 描くときだけ、シェーダーで 色合い・あざやかさ・明るさを 変える（絵は 作り直さない）。
// 線（もとの色が とても暗い所）は 変えない。ハイライト（もとの色が 明るい所）は、hi = 0 で そのまま・1 で 一緒に 変える。
// 線・ハイライトの 見分けは、もとの色の 明るさ（line・light = [下, 上]。その間で なだらかに）。値は キャラの絵で 決める（チワ: 線 0.03〜0.08・影 0.36・地 0.62・ハイライト 0.75）
// 髪の絵から、地の色（いちばん 多い色）・影の明るさ・ハイライトの明るさを 測る（線・ハイライトの 見分けと、色見本の ボタンに 使う。起動のとき 1 回）。
// 線 = 影の明るさの 0.35〜0.8 倍より 暗い所。ハイライト = 地の色と ハイライトの 間の 3 割〜8 割半より 明るい所（ハイライトの 無い絵では、見分けない）
function hairStat() {
  const N = 96, cv = document.createElement('canvas'); cv.width = cv.height = N;
  const cx = cv.getContext('2d', { willReadFrequently: true }), bins = new Map(), lumH = new Float64Array(40), lumS = new Float64Array(40), lumOf = (r, g, b) => (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  let tot = 0;
  for (const L of LAYERS) {
    if (!L.img || !/^(後ろ髪|頭\/前髪|結び髪)/.test(L.path)) continue;
    cx.clearRect(0, 0, N, N); cx.drawImage(L.img, 0, 0, N, N);
    const d = cx.getImageData(0, 0, N, N).data, wgt = 1;   // どの絵も 同じ重みで 数える（広さで 重みを 付けると、ほとんど 隠れている 後ろの髪の 暗めの色が 地の色に なった）
    for (let i = 0; i < d.length; i += 4) {
      if (d[i + 3] < 250) continue;
      const k = (d[i] >> 4) << 8 | (d[i + 1] >> 4) << 4 | (d[i + 2] >> 4), b = bins.get(k) || [0, 0, 0, 0], l = lumOf(d[i], d[i + 1], d[i + 2]), li = Math.min(39, Math.floor(l * 40));
      b[0] += wgt; b[1] += d[i] * wgt; b[2] += d[i + 1] * wgt; b[3] += d[i + 2] * wgt; bins.set(k, b); lumH[li] += wgt; lumS[li] += l * wgt; tot += wgt;
    }
  }
  if (!tot) return null;
  let best = null;
  for (const b of bins.values()) { const l = lumOf(b[1] / b[0], b[2] / b[0], b[3] / b[0]); if (l >= 0.06 && (!best || b[0] > best[0])) best = b; }   // 線（とても暗い所）は 除く
  if (!best) return null;
  const base = [best[1] / best[0], best[2] / best[0], best[3] / best[0]], Lb = lumOf(base[0], base[1], base[2]);
  const peak = (lo, hi, minShare) => { let bi = -1; for (let i = Math.max(0, Math.floor(lo * 40)); i <= Math.min(39, Math.floor(hi * 40)); i++) if (lumH[i] > tot * minShare && (bi < 0 || lumH[i] > lumH[bi])) bi = i; return bi < 0 ? null : lumS[bi] / lumH[bi]; };
  const Ls = peak(0.3 * Lb, 0.8 * Lb, 0.02) || 0.6 * Lb, Lh = peak(Math.min(0.97, 1.1 * Lb), 1, 0.015);
  return { base, line: [0.35 * Ls, 0.8 * Ls], light: Lh ? [Lb + 0.3 * (Lh - Lb), Lb + 0.85 * (Lh - Lb)] : [2, 3] };
}
const HAIRC = Object.assign({ hue: 0, sat: 1, val: 1, hi: 1, brow: 1 }, hairStat() || { base: null, line: [0.12, 0.28], light: [2, 3] }, model.hairColor || {});
const HAIRC_DEF = { hue: HAIRC.hue, sat: HAIRC.sat, val: HAIRC.val, hi: HAIRC.hi };   // キャラの初期の 髪の色（model.json の hairColor。書かなければ 絵のまま）
const HAIRC_URL = {};   // URL で 決めた値（ブラウザに 保存した値より 優先）
for (const [k, key] of [['hue', 'hairHue'], ['sat', 'hairSat'], ['val', 'hairVal'], ['hi', 'hairHi'], ['brow', 'hairBrow']]) if (q.has(key)) HAIRC[k] = HAIRC_URL[k] = +q.get(key);
const hairColOn = () => Math.abs(HAIRC.hue) > 0.01 || Math.abs(HAIRC.sat - 1) > 0.001 || Math.abs(HAIRC.val - 1) > 0.001;
const isHairLayer = (L) => /^(後ろ髪|頭\/前髪|結び髪)/.test(L.path) || L.name === '首の裏の髪' || (HAIRC.brow > 0 && L.path === '頭/顔/眉毛');
function hairCol(on) {   // 髪のレイヤーを 描く前に on = true、描いたら false
  if (!on) { gl.uniform4f(U.uHairC, 0, 0, 1, 1); return; }
  gl.uniform4f(U.uHairC, 1, ((HAIRC.hue / 360) % 1 + 1) % 1, HAIRC.sat, HAIRC.val);
  gl.uniform4f(U.uHairT, HAIRC.line[0], HAIRC.line[1], HAIRC.light[0], HAIRC.light[1]); gl.uniform1f(U.uHairHi, HAIRC.hi);
}
{ // 古い index.html がブラウザに残っているとチェックボックスが無いので、無くても止まらないようにする
  const box = $('#hair');
  if (box) { box.checked = showHair; box.addEventListener('change', (e) => { showHair = e.target.checked; }); }
}
let skipDraw = false;  // 確認用の早送り中は、計算だけして描かない

let frameT = 0;   // いま描いているフレームの時刻（ミリ秒）。毛束のそよぎに使う
function render(time, dt) {
  frameT = time;
  // --- 最終パラメータ ---
  for (const p of PARAMS) F[p.key] = cur[p.key];
  if (gkAdd.turn !== 1) F.yaw *= gkAdd.turn;   // 実験 26: 演技の間だけ、顔の 左右の 可動域を せばめる（作者: 仰天の間は あまり 横を向くと 変）。体のひねりも、この値に ついてくる。待機の 小さな動きは、このあと 足すので そのまま
  if (life.on) {   // 生きている感: 頭の小さな動きを足す（うなずき・かしげ）
    F.yaw = clamp(F.yaw + life.yaw, P_OF.yaw.min, P_OF.yaw.max); F.pitch = clamp(F.pitch + life.pitch, P_OF.pitch.min, P_OF.pitch.max);
    F.roll = clamp(F.roll + life.roll, P_OF.roll.min, P_OF.roll.max);
    F.gazeX = clamp(F.gazeX + life.gx, -1, 1); F.gazeY = clamp(F.gazeY + life.gy, -1, 1);   // 目をそらす・見直す
  }
  if (gkAdd.roll || gkAdd.pitch || gkAdd.yaw) {   // ガチ恋距離: 首を かしげる・うつむく
    F.yaw = clamp(F.yaw + gkAdd.yaw, P_OF.yaw.min, P_OF.yaw.max); F.pitch = clamp(F.pitch + gkAdd.pitch, P_OF.pitch.min, P_OF.pitch.max); F.roll = clamp(F.roll + gkAdd.roll, P_OF.roll.min, P_OF.roll.max);
  }
  if (tq.arc) F.pitch = clamp(F.pitch + tq.arc, P_OF.pitch.min, P_OF.pitch.max);
  browAdd.R = life.on ? life.browR : 0; browAdd.L = life.on ? life.browL : 0;   // 片方の眉だけ上げる
  body.life = life.on ? life.by : 0;
  leanS = life.on ? clamp(1 + life.lean, 0.94, 1.06) : 1;   // 前後の動き
  handExprStep(); clipStep(); gkStep(); jawStep(dt); plateTalkStep(dt);
  // カートゥーン度: 頭と体の伸び縮み（縦に伸びると、横は細る）・目と口の ぽんっ・瞳の点
  { const sq = life.on ? life.tsq : 0;
    pose.hsy = 1 + 0.75 * sq; pose.hsx = 1 - 0.42 * sq; body.sqx = -0.3 * sq;   // sq は −0.12〜+0.13（頭の高さで 0.91〜1.10 倍）
    eyes.R.group.pop = eyes.L.group.pop = (life.on ? 1 + life.tEye : 1) * (1 + ex.eyeBig); mouth.group.pop = life.on ? 1 + life.tMouth : 1;
    toonIris = life.on ? clamp(1 + life.tIris, 0.45, 1.2) : 1; }
  const lookDown = 1 - 0.05 * clamp((-cur.pitch / 25) * tune.downMax / 31, 0, 1);
  F.eyeR *= ex.eyeMul * ex.eyeMulR * lookDown * life.eyeR; F.eyeL *= ex.eyeMul * ex.eyeMulL * lookDown * life.eyeL;
  eyeRest = ex.eyeMul * lookDown * Math.min(life.eyeR, life.eyeL);
  F.eyeSmile = clamp(F.eyeSmile + ex.eyeSmile + life.smile, 0, 1);
  if (life.on && (life.squintR > 0 || life.squintL > 0)) { F.squintR = clamp(F.squintR + life.squintR, 0, 1); F.squintL = clamp(F.squintL + life.squintL, 0, 1); }   // 実験 34c・34d（左右別）
  F.mouthSkew = clamp(F.mouthSkew + ex.mouthSkew * ((keyMouth && keyMouth.skewSide) || 1) + life.skew, -1, 1);   // 表情の横曲げは、キャラの得意な側へ
  if (life.on) {   // 口を曲げた側の目は、ほほに押されて、少し細まる（L = 画面右の目）
    const sk = F.mouthSkew * Math.min(tune.life * tune.lifeEye, 1.5) * 0.08;
    if (sk > 0) F.eyeL *= 1 - sk; else F.eyeR *= 1 + sk;
  }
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
      const om = TAU * 4.6, d = bb <= 1 ? lerp(1, 0.42, bb) : lerp(0.42, 0.28, bb - 1), nS = Math.max(1, Math.ceil(dt / 0.008)), hS = dt / nS;
      for (let i = 0; i < nS; i++) { browSp.v += (om * om * (tg - browSp.x) - 2 * d * om * browSp.v) * hS; browSp.x += browSp.v * hS; }
    }
    eyeLink = browSp.x;
  } else browSp.x = null;
  const browLink = tune.link * (0.22 * Math.max(-F.gazeY, 0) - 0.1 * Math.max(F.gazeY, 0) + eyeLink);
  F.browY = clamp(F.browY + ex.browY + browLink + life.brow, -1.2, 1.2);
  F.browAngle = clamp(F.browAngle + ex.browAngle + life.browAng, -1.2, 1.2);
  F.browShow = clamp(F.browShow + ex.browShow, 0, 1);
  F.eyeTilt = clamp(F.eyeTilt + ex.eyeTilt + life.tilt, -1, 1); F.eyeJito = clamp(F.eyeJito + ex.eyeJito, 0, 1); F.eyeShut = clamp(F.eyeShut + ex.eyeShut, 0, 1);
  F.irisSize = clamp(F.irisSize + ex.irisSize + life.iris, -1, 1); F.cheek = clamp(F.cheek + ex.cheek + life.cheek, 0, 1); F.browForm = clamp(F.browForm + ex.browForm, -1.2, 1.2);
  F.mouthOpen = clamp(F.mouthOpen + ex.mouthOpen * (micOn ? 0.3 : 1), 0, 1);
  F.mouthFormBase = F.mouthForm;   // 表情を足す前の口の形（口の幅・大きさ・位置は、こちらで決める）
  F.mouthForm = clamp(F.mouthForm + ex.mouthForm, -1.2, 1.2);   // 表情の切り替わりで、少しだけ行きすぎる
  F.mouthWidth = F.mouthWidth * ex.mouthWidth;
  F.mouthWave = clamp(F.mouthWave + ex.mouthWave, 0, 1);
  F.mouthTongue = clamp(F.mouthTongue + ex.mouthTongue, 0, 1);

  // --- 体と頭の姿勢 ---
  // 呼吸: 吸うのは速く、吐くのはゆっくり（tune.bodyMove。0 で前と同じ、同じ速さの行き来）
  // 生きている感が入っているときは、呼吸の速さ（life.brPh）と深さ（life.brAmp）が、少しずつ変わる。入っていなければ、決まった速さ・深さ（前と同じ）
  const bm = tune.bodyMove * USER.body, bm1 = Math.min(bm, 1), bp = life.on ? life.brPh : time * 0.0018, bA = life.on ? life.brAmp : 1;
  const breath = idle ? Math.sin(bp + 0.45 * bm1 * Math.sin(bp)) : 0;
  life.breath = breath * 0.5 + 0.5;   // 吸いきった所が 1
  body.breath = (breath * 0.5 + 0.5) * (1 + 0.25 * bm1) * USER.body * bA;
  body.sh = idle ? (breath * 0.5 + 0.5) * 3.2 * bm * bA : 0;
  body.hb = idle ? Math.sin(bp - 0.5 * bm1 + 0.45 * bm1 * Math.sin(bp - 0.5 * bm1)) * USER.body * bA : 0;   // 頭は、体より少し遅れて上下する
  // 体は、頭の動きに少し遅れてついてくる（ばね。少し行きすぎてから落ち着く）
  const singR = singStep(time / 1000, dt);   // 実験 43: 歌っている間の 体の揺れ（0 = 歌っていない）
  const swayT = F.bodyX * 46 + F.yaw * 0.55 + (idle ? Math.sin(time * 0.0007) * 4 * USER.body : 0), rollT = F.roll * DEG * 0.12 + F.bodyX * 0.02 + singR;
  const twT = Math.sin((F.yaw / 30) * tune.yawMax * DEG) * 0.1 * bm;
  if (body.sx === null || bm <= 0) { body.sx = swayT; body.rx = rollT; body.tw = twT; body.sv = body.rv = body.tv = 0; }
  else if (dt > 1e-5) {
    const om = TAU * 1.5, d = 0.62, nS = Math.max(1, Math.ceil(dt / 0.008)), hS = dt / nS;
    for (let i = 0; i < nS; i++) {
      body.sv += (om * om * (swayT - body.sx) - 2 * d * om * body.sv) * hS; body.sx += body.sv * hS;
      body.rv += (om * om * (rollT - body.rx) - 2 * d * om * body.rv) * hS; body.rx += body.rv * hS;
      body.tv += (om * om * (twT - body.tw) - 2 * d * om * body.tv) * hS; body.tw += body.tv * hS;
    }
  }
  body.sway = lerp(swayT, body.sx, bm1);
  body.roll = lerp(rollT, body.rx, bm1);
  // 体のひねり: 顔の左右の向きに、少し遅れてついていく（tune.bodyTwist が − なら、逆へ）。ばねで、1 回だけ小さく行きすぎる
  const tnT = tune.bodyTwist ? (F.yaw / 30) * tune.yawMax * DEG * tune.bodyTwist : 0;
  if (body.tnx === null || bm <= 0 || !tune.bodyTwist) { body.tnx = tnT; body.tnv = 0; }
  else if (dt > 1e-5) {
    const om = TAU * clamp(tune.bodyTwistSpeed, 0.5, 8), d = 0.7, nS = Math.max(1, Math.ceil(dt / 0.008)), hS = dt / nS;
    for (let i = 0; i < nS; i++) { body.tnv += (om * om * (tnT - body.tnx) - 2 * d * om * body.tnv) * hS; body.tnx += body.tnv * hS; }
  }
  body.turn = body.tnx;
  // 肩の「受け」: 体の かたい動き（上下・かしげ）が、肩の高さを どれだけ変えるかを出し、それを ばねで追った値との差を、肩に足す
  const shK = tune.shoulder * bm1;
  const shr = HANDS ? shrugAt(time / 1000) : 0;   // やれやれ（実験 40）: 両肩を すくめる（画素）
  const hL = (HANDS ? HANDS.lift('L') * 7 * bm1 : 0) + shr, hR = (HANDS ? HANDS.lift('R') * 7 * bm1 : 0) + shr * 0.92;   // 手のギミック: 上げている側の肩（画素）。すくめる量は、左右で 少し変える
  if (!(shK > 0)) { body.shL = hL; body.shR = hR; body.shs = null; }
  else {
    const rollDeg = (F.roll / 25) * tune.rollMax, pitchDeg = (F.pitch / 25) * (F.pitch > 0 ? tune.upMax : tune.downMax);
    const up = SHO.hop * (body.act + (body.life || 0)) + SHO.nod * pitchDeg, rl = SHO.roll * SHO.r * Math.sin(body.roll);
    const uL = up + rl, uR = up - rl, tT = clamp(SHO.tilt * rollDeg, -SHO.max, SHO.max);
    const S = body.shs || (body.shs = { L: { x: uL, v: 0 }, R: { x: uR, v: 0 }, T: { x: tT, v: 0 } });
    if (dt > 1e-5) {
      const nS = Math.max(1, Math.ceil(dt / 0.008)), hS = dt / nS;
      const stepS = (sp, tg, f, d) => { const om = TAU * f; for (let i = 0; i < nS; i++) { sp.v += (om * om * (tg - sp.x) - 2 * d * om * sp.v) * hS; sp.x += sp.v * hS; } };
      stepS(S.L, uL, SHO.f * 0.93, SHO.d); stepS(S.R, uR, SHO.f * 1.08, SHO.d); stepS(S.T, tT, 1.6, 0.7);   // 左右で、速さを少し変える（鏡写しに動かさない）
    }
    const br = idle ? SHO.breath * (breath * 0.5 + 0.5) * bA : 0;
    body.shL = shK * (clamp(S.L.x - uL, -SHO.lag, SHO.lag) - S.T.x + br) + hL;
    body.shR = shK * (clamp(S.R.x - uR, -SHO.lag, SHO.lag) + S.T.x + br) + hR;
  }
  const yaw = (F.yaw / 30) * tune.yawMax * DEG, pitch = (F.pitch / 25) * (F.pitch > 0 ? tune.upMax : tune.downMax) * DEG,
    roll = (F.roll / 25) * tune.rollMax * DEG + body.roll;
  pose.sinY = Math.sin(yaw); pose.cosY = Math.cos(yaw);
  pose.sinP = Math.sin(pitch); pose.cosP = Math.cos(pitch);
  tiltT = tune.headTilt * TILT_K * pose.sinP * pose.sinY;   // 斜めのときの、顔の中心線の傾き（surfMap・rotMap・makeGroup が使う）
  pose.sr = Math.sin(roll); pose.cr = Math.cos(roll);
  pose.down = clamp((-F.pitch / 25) * tune.downMax / 31, 0, 1);
  bodyT(PIV[0], PIV[1], tmp, 0, BTW.head);
  pose.ox = tmp[0] - PIV[0];
  pose.oy = tmp[1] - PIV[1] + (idle ? body.hb * 1.5 : 0) + HEAD_DROP + shr * SHRUG.hd;   // やれやれ: 頭が 肩に 少し沈む

  stepSway(dt, time);
  if (skipDraw) return;
  // 下まぶたは、口角が上がる・口が大きく開くと、ほおに押されて少し上がる
  eyes.R.lift = eyes.L.lift = tune.link * (0.03 * clamp(F.mouthForm, 0, 1) + 0.022 * clamp(F.mouthOpen, 0, 1));
  if (ex.lookX || ex.lookY) { F.gazeX = clamp(F.gazeX + ex.lookX, -2.2, 2.2); F.gazeY = clamp(F.gazeY + ex.lookY, -2.2, 2.2); }   // 実験 24: 表情の 視線（横目）
  // 実験 34: 下まぶたの細め目（R = 画面左の目）。形は tune から（毎コマ 読む = パネルで 動かすと すぐ効く）
  // 実験 36: 上を見ると、下まぶたも 少し上がる（人の まぶたは 視線に ついていく。今は 上まぶただけで、上を見ると 瞳の下に 白目が 広く出て、驚いた目に 寄る）。
  // 視線の 基準（params.gazeY）からの 上向きの差で、下まぶたの細めを 足す（0〜0.25 × tune.sqGaze）。下を見るときは 今のまま。手のギミック・演技の間は 入れない
  if (tune.sqGaze > 0) {
    const g0 = P_OF.gazeY.def, up = clamp((g0 - F.gazeY) / (1 + g0), 0, 1), v = (GK_STILL ? 0 : life.on ? life.sqOk : 1) * tune.sqGaze * SQG * up;
    if (v > 0) { F.squintR = clamp((F.squintR || 0) + v, 0, 1); F.squintL = clamp((F.squintL || 0) + v, 0, 1); }
  }
  eyes.R.sq = clamp(F.squintR || 0, 0, 1); eyes.L.sq = clamp(F.squintL || 0, 0, 1);
  // 実験 35: まばたきで 閉じた量（ふだんの開きに 対して）。手のギミック・演技の間は 入れない（確定した顔を 変えない。life.sqOk は 34c と 同じ 合図）
  { const ok = GK_STILL ? 0 : life.on ? life.sqOk : 1, d0 = Math.max(P_OF.eyeR.def, 0.1), d1 = Math.max(P_OF.eyeL.def, 0.1);
    eyes.R.blk = ok * clamp(1 - cur.eyeR / d0, 0, 1); eyes.L.blk = ok * clamp(1 - cur.eyeL / d1, 0, 1); }
  SQO.lift = tune.sqLift; SQO.curve = tune.sqCurve; SQO.upper = tune.sqUpper;
  const spEx = q.has('ex_sp') ? +q.get('ex_sp') : (ex.irisSpread || 0);
  eyes.R.update(F.eyeR, F.eyeSmile * smileSide.R, F.gazeX - spEx, F.gazeY);
  eyes.L.update(F.eyeL, F.eyeSmile * smileSide.L, F.gazeX + spEx, F.gazeY);
  { const bx = P_OF.gazeX.def + (ex.lookX || 0), by = P_OF.gazeY.def + (ex.lookY || 0);   // 実験 38e: 瞳の動く幅の 倍率を 掛けない 表情の 作りの 値
    eyes.R.gb = [bx - spEx, by]; eyes.L.gb = [bx + spEx, by]; eyes.R.g0x = P_OF.gazeX.def - spEx; eyes.L.g0x = P_OF.gazeX.def + spEx; }
  i3dStep(dt);   // 実験 38: 瞳の立体感（目線で 動いた 画素から ずらす 量・合図）
  brows.R.update(); brows.L.update(); nose.update(); pin.update(); cheeks[0].update(); cheeks[1].update();
  const o = [0, 0];
  for (const p of parts) {
    const m = p.mesh, r = m.rest, d = m.pos;
    for (let k = 0; k < m.n; k++) { p.deform(r[k * 2], r[k * 2 + 1], o); d[k * 2] = o[0]; d[k * 2 + 1] = o[1]; }
    uploadPos(m);
  }
  if (keyMouth) { mouth.group.update(); keyMouthStep(dt); keyMouth.skew = F.mouthSkew * (1 - 0.85 * tune.mouthTalk * clamp((kmT.o || 0) + (kmT.u || 0) + (kmT.round || 0), 0, 1)); keyMouth.update(); }   // キーの形の口（式の口は、作らない）
  else mouth.update();

  // --- マスク（顔=R、右の白目=G、左の白目=B、口の中=A）---
  const aspect = view.width / view.height;
  gl.viewport(0, 0, view.width, view.height);
  if (GK.g) gkView('face'); else setView();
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
  gl.colorMask(false, false, false, true); if (!keyMouth) mouth.drawMask();
  gl.colorMask(true, true, true, true);
  gl.blendEquation(gl.FUNC_ADD);
  gl.bindFramebuffer(gl.FRAMEBUFFER, null);
  gl.activeTexture(gl.TEXTURE1); gl.bindTexture(gl.TEXTURE_2D, maskTex);

  // --- 本描画 ---
  gl.clear(gl.COLOR_BUFFER_BIT);
  // 実験 23: 差し替えの目・口。ふだんの 目・口を 描く番で、代わりに 描く（1 コマで 切り替え）
  let eyeW = 0, mouthW = 0, eyePlateDone = false;
  for (const pp of PLATES) { const w = diffW[pp.diff] || 0; if (pp.plate === 'eye') eyeW = Math.max(eyeW, w); else mouthW = Math.max(mouthW, w); }
  const drawPlates = (kind) => {
    for (const pp of PLATES) { if (pp.plate !== kind) continue; const a = (diffW[pp.diff] || 0) * pp.L.opacity; if (a <= 0.003) continue; if (GK.g) gkView('face'); if (GK.dark || curTint) gkTint(kind === 'eye' ? 'eye' : 'face'); setBlend(false); setMask(pp.sel1, pp.sel2); drawRaw(pp.mesh, pp.tex, a); }
  };
  let shLate = null;   // 顔の影（GK.dark）の間は、前髪の影を、鼻のあとに描く（鼻の絵の 明るい影が、濃い影の上に 浮いて見えた）
  for (const d of draws) {
    if (d.shadow && GK.dark && d.shadow.id === 'hair') { shLate = d.shadow; continue; }
    if (shLate && (d.mouth || d.keyEye || (d.p && !d.p.L.path.startsWith('頭/顔/輪郭') && d.p.L.name !== '鼻'))) { drawShadow(shLate); shLate = null; }
    if (d.shadow) { drawShadow(d.shadow); continue; }
    if (d.p && d.p.plate) continue;   // 自分の番では 描かない（下の、目・口の番で 描く）
    if (d.keyEye && eyeW > 0.5) { if (!eyePlateDone) { eyePlateDone = true; drawPlates('eye'); } continue; }
    if (d.mouth && mouthW > 0.5) { drawPlates('mouth'); continue; }
    if (GK.g) gkView(d.p ? gkClass(d.p.L) : 'face');
    if (GK.dark || curTint) gkTint(d.keyEye || (d.p && (d.p.L.path.startsWith('頭/顔/瞳') || (d.p.diff && d.p.sel2 !== NONE))) ? 'eye' : d.p ? (d.p.L.name === '鼻' ? 'nose' : gkClass(d.p.L)) : 'face');
    if (d.mouth) { setBlend(false); if (keyMouth) makeLayer(keyMouth.draw, FACE, NONE); else mouth.draw(); continue; }
    if (d.keyEye) {   // キーの形の目: 下まつげ・二重の線を重ねてから、まつげ（キーの絵を重みで足した 1 枚）を重ねる
      const ke = eyes[d.keyEye].ke, free = tune.lash > 0 ? NONE : FACE;
      if (d.over) { if (showHair) makeLayer(() => ke.drawLash(0), free, NONE, d.over); continue; }
      // model.json の eyeLineClip: 下まつげ・目尻の線・二重の線（肌の上の線）は、顔の輪郭の内側だけに描く（書かなければ、まつげと同じ = 前と同じ）。
      // tune.lash で、上まつげを輪郭の外へ出すモデルでは、奥の目が輪郭をまたぐと、下まぶたの赤い線だけが、輪郭の外の髪の上に浮いて見える
      setBlend(false); setMask(model.eyeLineClip ? FACE : free, NONE); ke.drawUnder();
      if (Array.isArray(model.lidShadow)) makeLayer(() => ke.drawLash(model.lidShadow[0]), d.keyEye === 'R' ? EYE_R : EYE_L, FACE, model.lidShadow[1]);   // 上まぶたの影（白目と瞳の上だけ）
      makeLayer(() => ke.drawLash(0), free, NONE);
      continue;
    }
    const p = d.p, L = p.L;
    if (!showHair && HAIR_PATHS.test(L.path)) continue;
    let a = (d.alpha ? d.alpha() : p.alpha() * (L.hidden && !p.diff ? 0 : 1)) * L.opacity;
    if (eyeW > 0.003 && (L.path.startsWith('頭/顔/瞳') || L.name.startsWith('瞳3D'))) a *= 1 - eyeW;   // 瞳3D: 実験 38
    if (mouthW > 0.003 && L.path.startsWith('頭/顔/口')) a *= 1 - mouthW;
    if (a <= 0.003) continue;
    setBlend(L.blend === 'multiply');
    setMask(p.lashFree && tune.lash > 0 ? NONE : p.sel1, p.sel2);   // まつげは、顔の輪郭の外へ出てよい（白目と瞳は、顔の中だけ）
    if (d.tint) gl.uniform3fv(U.uTint, d.tint);
    const hc = hairColOn() && (p.hairC === undefined ? (p.hairC = isHairLayer(L)) : p.hairC);   // 髪の色（実験 27）: 髪のレイヤーだけ
    if (hc) hairCol(true);
    const rd = gkAdd.red > 0.001 && (p.redK === undefined ? (p.redK = L.name === '輪郭ベース' || L.name === '首' || /^耳[RL]?$/.test(L.name)) : p.redK);   // 顔が 下から 赤く 染まる（実験 28）: 肌の絵（顔・首・耳）だけ
    if (rd) { const yl = RED_Y[0] + (RED_Y[1] - RED_Y[0]) * gkAdd.red; gl.uniform4f(U.uRed, (yl - L.y) / L.h, 34 / L.h, Math.min(1, gkAdd.red * 8), 0); }
    drawRaw(p.mesh, p.tex, a);
    if (rd) gl.uniform4f(U.uRed, 0, 1, 0, 0);
    if (hc) hairCol(false);
    if (d.tint) { gl.uniform3f(U.uTint, 1, 1, 1); curTint = null; }
  }
  if (GK.g) gkView(null);
  if (curTint) gkTint(null);
  // 実験 50: ひょこっ＋動画 の 動画（キャラの 層の あと・手の 前）。演技で キャラが ずれていても、動画は ふだんの 映し方（VIEW）で 置く。
  // 位置合わせの 間（演技の 外）は、止めた コマを 薄く 重ねる（CLIP_ALIGN.a）
  if (CLIP && CLIP.showing()) {
    setBlend(false); setMask(NONE, NONE);
    gl.uniform4f(U.uView, VIEW.cx, VIEW.cy, 1 / (VIEW.half * (view.width / view.height)), 1 / VIEW.half);
    CLIP.draw(CLIP_ALIGN.on && !(gkRun.on && gkRun.kind === 'hyokov') && !GK_STILL ? CLIP_ALIGN.a : 1);
    setView();   // 戻す（ここまでの 描画の 終わりと 同じ 値 = gkView(null)・makeLayer・影の 後も setView。毎コマ GPU から 読まない。コードの 見直し）
  }
  // 手のギミック（キャラの手前）。実験 49: gkHands = ひょこっ で キャラが 画面の下に 隠れている間は 描かない（前は のぞいている間・下へ 消える 瞬間に、
  // ふっている 指先が 画面の下の端に 見えた）。演技と 手が 重なるのは ひょこっ だけで、ひょこっ が 寄るのは 隠れている間だけ（手を 描く間は 寄っていない）。
  // 描く前の 重ね方・マスクの 戻しは、マイクだけを 持つ 間も（前は active() = 保つ物を 含まない で 判断していた。コードの 見直し）
  if (HANDS) { if (HANDS.inUse()) { setBlend(false); setMask(NONE, NONE); } HANDS.draw(time / 1000, gkHands); }
  if (TOON.count()) { setBlend(false); setMask(NONE, NONE); TOON.draw(time / 1000, 1); }   // 漫符（いちばん上）
}

// ---- 入力: マウス / デモ / Webカメラ / マイク / 自動まばたき ----------------
const mouse = { x: 0, y: 0 };
let previewT0 = -1;   // 「ためしに動かす」を始めた時刻（秒。-1 = していない）
// ためしに動かす: 手で止めているときは、前の動かし方へ戻してから。マウスのときだけ動く（カメラ・おまかせでは、もう動いている）
// 始まりの時刻は、押した時刻ではなく、次に描くコマの時計で決める（実験 53d）。描く関数が受け取る時刻は、そのコマが実際に走る時刻より、少し前（数ミリ秒〜十数ミリ秒）。
// 押した時刻（performance.now()）を そのまま 入れると、次のコマの 時計より あとに なることが あり、「まだ 始まっていない」と 見て、動く前に 打ち切っていた
// （撮影用の Chrome で 40 回 押して、29 回 始まらなかった。確かめ方は 作業フォルダの _ref/tools/preview_test.mjs）
const PREVIEW_ARM = -2;   // 押された（始まりの時刻は、まだ 決めていない）
function previewMotion() { if (mode === 'manual') setMode(lastLive); if (mode === 'mouse') previewT0 = PREVIEW_ARM; }
addEventListener('pointermove', (e) => {
  mouse.x = clamp((e.clientX / innerWidth) * 2 - 1, -1, 1);
  mouse.y = clamp((e.clientY / innerHeight) * 2 - 1, -1, 1);
});

// 自動まばたき。閉じるのは加速しながら速く、開くのは減速しながら少しゆっくり。開いた直後に一瞬だけ見開く。
// 種類は 3 つ（ふつう・二度・長め）で、時間は毎回少し変える（時間と割合は PuruPuruPNGTuber の blinkEventSteps に合わせた）
const rnd = (a, b) => a + Math.random() * (b - a);
const blink = { next: 1200, steps: null, i: 0, t0: 0 };
function blinkSteps() {
  const r = Math.random();   // [閉じる, 閉じたまま, 開く, 次までの間] ms
  if (r < 0.18) return [[rnd(62, 86), rnd(32, 56), rnd(108, 146), rnd(86, 142)], [rnd(58, 82), rnd(30, 52), rnd(118, 158), 0]];
  if (r < 0.27) return [[rnd(72, 98), rnd(120, 210), rnd(150, 210), 0]];
  return [[rnd(62, 90), rnd(32, 66), rnd(122, 178), 0]];
}
const BLINK_ANT = 18, BLINK_POP = 95;   // 閉じる前の小さな見開き、開いた直後の見開き（ms）
function autoBlink(time) {
  if (!blink.steps) {
    if (life.forceBlink && life.on && tune.lifeEye > 0 && time >= life.forceBlink.at) blink.next = time;   // 生きている感: 決まった時刻の まばたき
    if (time < blink.next) return 1;
    blink.steps = tune.life > 0 && tune.lifeEye > 0 && mode !== 'manual' ? lifeBlinkSteps() : blinkSteps(); blink.i = 0; blink.t0 = time;
  }
  const s = blink.steps[blink.i], last = blink.i === blink.steps.length - 1, dep = s[4] || 0;   // dep: 閉じる深さ（途中まで閉じる まばたき。ふつうは 0）
  let t = time - blink.t0;
  if (t < s[0]) {
    if (t < BLINK_ANT) return 1 + 0.05 * Math.sin(Math.PI * t / BLINK_ANT);
    const u = (t - BLINK_ANT) / Math.max(1, s[0] - BLINK_ANT);
    return 1 - (1 - dep) * u * u * u;
  }
  t -= s[0];
  if (t < s[1]) return dep;
  t -= s[1];
  if (t < s[2]) return dep + (1 - dep) * (1 - Math.pow(1 - t / s[2], 3)) * 1.04;
  t -= s[2];
  const tail = last ? BLINK_POP : s[3];
  if (t < tail) return 1 + 0.04 * (1 - smoother(clamp(t / BLINK_POP, 0, 1)));
  if (last) { blink.steps = null; blink.next = time + (life.on && tune.lifeEye > 0 ? lifeBlinkGap() : Math.random() < 0.2 ? rnd(850, 1500) : rnd(1900, 4600)); return 1; }
  blink.i++; blink.t0 = time;
  return 1;
}
// ときどき視線を小さく動かす
const saccade = { next: 2000, x: 0, y: 0 };
function autoGaze(time) {
  if (time > saccade.next) {
    const gl = tune.gazeLife;   // 実験 19: 瞳が 自分で動く量（0 で前と同じ）
    saccade.x = (Math.random() - 0.5) * 0.35 * (1 + 1.6 * gl); saccade.y = (Math.random() - 0.5) * 0.2 * (1 + 1.2 * gl);
    saccade.next = time + rnd(1200, 4000) / (1 + 0.8 * gl);
  }
}
// 視線は、ばねで追う（少し行きすぎてから戻る）。f 速さ(Hz)、d 止まりやすさ、r 目標の動きへの先回り
const GAZE_SPRING = { gazeX: { f: 6.2, d: 0.82, r: 0.2, v: 0, pt: null }, gazeY: { f: 5.8, d: 0.84, r: 0.16, v: 0, pt: null } };
function gazeStep(g, key, dt) {
  const tg = target[key];
  if (g.pt === null) g.pt = tg;
  const b = eyeTune.gazeBounce * USER.puru, d = b <= 1 ? lerp(1, g.d, b) : lerp(g.d, 0.5, b - 1), r = g.r * Math.min(b, 1);
  const n = Math.max(1, Math.ceil(dt / (1 / 120))), h = dt / n, tv = (tg - g.pt) / dt, om = TAU * g.f;
  for (let i = 0; i < n; i++) {
    g.v += (om * om * (tg - cur[key]) + 2 * d * om * (r * tv - g.v)) * h;
    cur[key] += g.v * h;
  }
  cur[key] = clamp(cur[key], -1.2, 1.2);
  g.pt = tg;
}

// Webカメラ（MediaPipe Face Landmarker）。同梱の vendor/mediapipe/ から、押したときに 1 回だけ読み込む（ネットは使わない。
// 版を替えるときは、vendor/mediapipe/ の中身と SHASUMS256.txt、THIRD_PARTY_NOTICES.md も替える）
const MP_VER = '0.10.14';
const MP_DIR = new URL(`../vendor/mediapipe/tasks-vision/${MP_VER}/`, import.meta.url).href.replace(/\?.*$/, '');
const MP_MODEL = new URL('../vendor/mediapipe/face_landmarker/float16/1/face_landmarker.task', import.meta.url).href.replace(/\?.*$/, '');
let landmarker = null, camReady = false, camStarting = false, lastVideoTime = -1;
async function startCamera() {
  if (camReady) { status('カメラで追従中'); return; }
  status('カメラとモデルを準備中…');
  // 準備の最中に、もう 1 回呼ばれても、2 重に始めない。2 重に始めると、先の再生が打ち切られて（AbortError）、
  // 動かし方がマウスへ戻るのに、あとの準備が終わって「カメラで追従中」と出る（URL の mode=camera で起きた。起動時に setMode が 2 回呼ばれる）
  if (camStarting) return;
  camStarting = true;
  try {
    const cam = $('#cam');
    cam.srcObject = await navigator.mediaDevices.getUserMedia({ video: { width: 640, height: 480 }, audio: false });
    await cam.play();
    const mp = await import(MP_DIR + 'vision_bundle.mjs');
    const files = await mp.FilesetResolver.forVisionTasks(MP_DIR + 'wasm');
    landmarker = await mp.FaceLandmarker.createFromOptions(files, {
      baseOptions: {
        modelAssetPath: MP_MODEL,
        delegate: 'GPU',
      },
      runningMode: 'VIDEO', numFaces: 1, outputFaceBlendshapes: true, outputFacialTransformationMatrixes: true,
    });
    camReady = true;
    // 準備の間に、ほかの動かし方へ切り替えられていたら、小窓と表示は出さない（次に Web カメラを押したとき、すぐ始まる）
    if (mode === 'camera') { cam.style.display = 'block'; status('カメラで追従中'); }
  } catch (err) {
    console.error(err);
    if (mode === 'camera') setMode('mouse');
    status('カメラを開始できませんでした: ' + err.message);
  } finally {
    camStarting = false;
  }
}
function trackCamera(time) {
  const cam = $('#cam');
  if (!camReady || cam.currentTime === lastVideoTime) return;
  lastVideoTime = cam.currentTime;
  const res = landmarker.detectForVideo(cam, time);
  if (!res.faceBlendshapes || !res.faceBlendshapes.length) return;
  const b = {};
  for (const c of res.faceBlendshapes[0].categories) b[c.categoryName] = c.score;
  const m = res.facialTransformationMatrixes[0].data; // 列優先の 4x4
  // 向きの符号（実験 53 で 確かめた）: 顔の写った動画を 偽のカメラに 流して、出てくる向きを 読んだ（作業フォルダの _ref/tools/camface_test.mjs）。
  //   左右（yaw）は 合っていた（鏡写し = 鏡と同じ側を 向く・鏡写しを 外す = 映像と 同じ側を 向く）。
  //   かしげ（roll）だけ 逆だった: 映像で 時計回りに 15 度 傾けた顔で、鏡写しなのに 画面でも 時計回りに 15 度 傾いた（鏡なら 反時計回り）。
  //   左右を 返すと、かしげの 回る向きも 返る。yaw に −s を 掛けるなら、roll は +s（前は どちらも −s だった）。
  //   本物のカメラ・人の顔の 動きでは、まだ 見ていない（偽のカメラに 流したのは、止めた写真を 回した絵）
  const s = mirror ? 1 : -1;
  target.yaw = clamp((Math.atan2(m[8], m[10]) / DEG) * -s, -30, 30);
  target.pitch = clamp((Math.asin(clamp(-m[9], -1, 1)) / DEG) * -1, -25, 25);
  target.roll = clamp((Math.atan2(m[1], m[5]) / DEG) * s, -25, 25);
  target.bodyX = clamp(target.yaw / 60, -1, 1);
  const eye = (v) => 1 - clamp((v - 0.12) / 0.45, 0, 1);
  const smile = ((b.mouthSmileLeft || 0) + (b.mouthSmileRight || 0)) / 2;
  const A = mirror ? 'Left' : 'Right', B = mirror ? 'Right' : 'Left';
  target.eyeR = eye(b['eyeBlink' + A] || 0) * baseOf('eyeR');   // 画面左に映る目
  target.eyeL = eye(b['eyeBlink' + B] || 0) * baseOf('eyeL');
  if (tune.life > 0) {
    // 実験版: 本人の顔の、細かい動きも拾う（tune.life が 0 なら、前と同じ）
    // TODO: 要確認 - 本物のカメラで確かめていない（向きの符号・効きの強さ）。偽のカメラ（確認の道具）では、値が出ない
    target.eyeR = Math.min(target.eyeR + 0.5 * clamp((b['eyeWide' + A] || 0) - 0.15, 0, 0.4), 1.2);
    target.eyeL = Math.min(target.eyeL + 0.5 * clamp((b['eyeWide' + B] || 0) - 0.15, 0, 0.4), 1.2);
    const mx = ((b.mouthRight || 0) - (b.mouthLeft || 0)) * 2.2 + ((b.mouthSmileRight || 0) - (b.mouthSmileLeft || 0)) * 1.2;
    target.mouthSkew = clamp(baseOf('mouthSkew') + mx * s * Math.min(tune.life * tune.lifeMouth, 1.5), -1, 1);
  }
  target.eyeSmile = clamp(baseOf('eyeSmile') + clamp((smile - 0.35) / 0.4, 0, 1), 0, 1);
  target.gazeX = clamp((((b.eyeLookInLeft || 0) - (b.eyeLookOutLeft || 0)) + ((b.eyeLookOutRight || 0) - (b.eyeLookInRight || 0))) * 0.8 * s + baseOf('gazeX'), -1, 1);
  target.gazeY = clamp((((b.eyeLookDownLeft || 0) + (b.eyeLookDownRight || 0)) - ((b.eyeLookUpLeft || 0) + (b.eyeLookUpRight || 0))) * 0.7 + baseOf('gazeY'), -1, 1);
  target.browY = clamp(baseOf('browY') + (b.browInnerUp || 0) * 1.4 - ((b.browDownLeft || 0) + (b.browDownRight || 0)) * 0.8, -1, 1);
  target.browAngle = clamp(baseOf('browAngle') + ((b.browDownLeft || 0) + (b.browDownRight || 0)) * 0.9 - (b.browInnerUp || 0) * 0.8, -1, 1);
  if (!micOn) target.mouthOpen = clamp((b.jawOpen || 0) * 1.6, 0, 1);
  target.mouthForm = clamp(smile * 1.3 - ((b.mouthFrownLeft || 0) + (b.mouthFrownRight || 0)) * 0.7, -1, 1);
  target.mouthWidth = clamp(1 - (b.mouthPucker || 0) * 0.6 + smile * 0.15, 0.4, 1.3);
}

// マイクの音量で口を開ける
let micOn = false, analyser = null, micBuf = null;
// ---- 口パク（マイクの音 → 母音 → 口の形）------------------------------------
// js/lipsync.js が、マイクの音から「あ・い・う・え・お」の重みと声の大きさを出す。
// ここでは、それを口の形（開き・幅・すぼめ・歯）に直す。口角の上がり下がり（mouthForm）は表情の側が持つので、
// 同じ「あ」でも、笑顔なら弓なりに、怒りなら山形になる
const LS = await import('./lipsync.js?v=' + JS_V);
const LLK = await import('./liplook.js?v=' + JS_V);   // 実験 33: 見え方の口パク（tune.lipLook）
const lipSet = LS.loadSettings();
let lip = null, llook = null;
// 見え方の口パクの 見えない値（URL の ll_<名前>=）。声の高さ（lipSet.scale）は、慣れる前の 出だしにだけ 効く
const llOpt = () => { const o = { scale: lipSet.scale, seed: q.has('ll_seed') ? +q.get('ll_seed') : q.has('seed') ? +q.get('seed') : 1 }; for (const k of Object.keys(LLK.LL_DEF)) if (k !== 'seed' && q.has('ll_' + k)) o[k] = +q.get('ll_' + k); return o; };
//                 開き  幅    すぼめ 歯
// 母音ごとの口の形。初期値は model.json の mouthShapes（キャラの設定）。操作パネルの「母音の口の大きさ」で変えられ、ブラウザに保存する
const SHAPE_KEYS = [
  { key: 'open', label: '開き（高さ）', min: 0, max: 1, to: 'mouthOpen' },
  { key: 'width', label: '幅', min: 0.4, max: 1.3, to: 'mouthWidth' },
  { key: 'y', label: '上下の位置', min: -1, max: 1, to: 'mouthY' },
  { key: 'lift', label: '開く向き（上へ）', min: 0, max: 1, to: 'mouthLift' },
  { key: 'round', label: '丸さ（すぼめ）', min: 0, max: 1, to: 'mouthRound' },
  { key: 'top', label: '上の線の反り', min: -1, max: 1, to: 'mouthTop' },
  { key: 'point', label: '下のとがり', min: 0, max: 1, to: 'mouthPoint' },
  { key: 'teeth', label: '歯を見せる', min: 0, max: 1, to: 'mouthTeeth' },
];
const SHAPE_DEF = {
  a: { open: 0.85, width: 1.05, y: 0, lift: 0.15, round: 0, top: 0, point: 0, teeth: 0 },
  i: { open: 0.3, width: 1.2, y: 0, lift: 0.3, round: 0, top: 0, point: 0, teeth: 1 },
  u: { open: 0.32, width: 0.5, y: 0, lift: 0.3, round: 1, top: 0, point: 0, teeth: 0 },
  e: { open: 0.4, width: 1.2, y: 0, lift: 0.2, round: 0, top: 0, point: 0, teeth: 0 },
  o: { open: 0.75, width: 0.62, y: 0, lift: 0.2, round: 1, top: 0, point: 0, teeth: 0 },
};
const VOWEL_SHAPE = {}, SHAPE_KEY = MODEL_NAME + '.mouthShapes.v1';
for (const v of LS.VOWELS) VOWEL_SHAPE[v] = Object.assign({}, SHAPE_DEF[v], (model.mouthShapes || {})[v] || {});
const SHAPE_INIT = JSON.parse(JSON.stringify(VOWEL_SHAPE));
try { const sv = JSON.parse(localStorage.getItem(SHAPE_KEY) || '{}'); for (const v of LS.VOWELS) for (const k of SHAPE_KEYS) if (typeof (sv[v] || {})[k.key] === 'number') VOWEL_SHAPE[v][k.key] = clamp(sv[v][k.key], k.min, k.max); } catch (e) { /* 保存が使えない環境では初期値 */ }
// キーの形の口（描かせた絵を切り替える口）の、母音ごとの形の足し。上の VOWEL_SHAPE はベクターの口の値で、キーの形の口には効かない
// （開き・幅を動かしても、形が変わらなかった）。絵の線を、閉じた口のまん中の線から縦に伸び縮み・横に伸び縮み・上下にずらす。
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
  const sv = (URLSET.vowels || {})[v] || {}, T = keyMouth ? KM_SHAPE : VOWEL_SHAPE;
  for (const k of (keyMouth ? KM_SHAPE_KEYS : SHAPE_KEYS)) if (typeof sv[k.key] === 'number' && isFinite(sv[k.key])) T[v][k.key] = clamp(sv[k.key], k.min, k.max);
}
if (keyMouth) keyMouth.shapeMod = KM_SHAPE;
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
function restMouth() { kmVow.vol = 0; kmVow.mo = -1; kmVow.rate = 30; target.mouthOpen = 0; for (const k of SHAPE_KEYS) if (k.key !== 'open') target[k.to] = P_OF[k.to].def; }
let shapeEdit = q.get('vowel') || '';      // 形を調整中の母音（その形のまま止める）。URL の vowel=a などでも指定できる
async function startMic() {
  try {
    lip = await LS.startLipSync(lipSet, { ns: q.get('ll_ns') !== '0' });
    llook = null;   // 見え方の口パク: マイクを入れるたびに、話す人への慣れを 出だしから
    micOn = true;
  } catch (err) {
    status('マイクを開始できませんでした: ' + err.message);
    $('#mic').checked = false;
  }
}
function stopMic() {
  micOn = false;
  if (lip) { lip.stop(); lip = null; }
  restMouth();
  lipNow.vol = 0; lipNow.top = '';
}
function trackMic() {
  const r = lip.read();
  if (tune.lipLook > 0.5) {   // 実験 33: 見え方の口パク。形だけを 変える（開きは、今までの 声の大きさの まま = 生きている感・差し替えの口も 前と同じに動く）
    if (!llook) { llook = LLK.createLipLook(llOpt()); llook.gap0 = llook.params.gap; }
    llook.params.gap = SING.on ? Math.max(llook.gap0, SING.gap) : llook.gap0;   // 実験 43: 歌っている間は 形を 長めに 保つ
    const o = llook.step(r, { vary: tune.llVary, prior: tune.llPrior, strong: tune.llStrong, smooth: SING.on ? Math.max(tune.llSmooth, SING.smooth) : tune.llSmooth, fast: tune.llFast, delay: tune.llDelay });
    applyVowels(o.w, r.vol, r.voiced);
    kmVow.mo = tune.llFast > 0 || tune.llDelay > 0 ? Math.pow(Math.max(o.vol, 0), 0.55) * lerp(0.55, 1, o.voiced) : -1;   // 口の開きだけ、速い 声の大きさで（kmVow.vol は 前のまま）
    kmVow.rate = 30 + 30 * clamp(tune.llFast, 0, 1);                                                       // 口のキーの 追いかけ（前は 1 秒に 30）
  } else { applyVowels(r.w, r.vol, r.voiced); kmVow.mo = -1; kmVow.rate = 30; }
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
let talkDemo = q.has('talkdemo') ? 0 : -1;
function trackTalkDemo(time) {
  const t = (time / 1000 - talkDemo) % talkLine.len;
  const m = talkLine.T.find((x) => t >= x.t0 && t < x.t1);
  if (!m) { applyVowels(oneHot, 0, 1); return; }
  for (const v of LS.VOWELS) oneHot[v] = v === m.v ? 1 : 0;
  const x = (t - m.t0) / (m.t1 - m.t0);
  let e = m.long ? 1 : 0.55 + 0.45 * Math.sin(Math.PI * x);        // 拍の間は少しだけ閉じる
  if (m.close) e *= sstep(0.15, 0.5, x);                           // ま行・ば行・ぱ行は、いったん閉じてから開く
  applyVowels(oneHot, m.vol * e, 1);
}
// 確認用: マイクなしで「あ・い・う・え・お」を順に言わせる（?lipdemo=1、または操作パネルの「あいうえお と言わせる」）
let lipDemo = q.has('lipdemo') ? 0 : -1;
const oneHot = { a: 0, i: 0, u: 0, e: 0, o: 0 };
function trackLipDemo(time) {
  const T = 0.5, t = (time / 1000 - lipDemo) / T, k = Math.floor(t);
  if (k >= 10) { lipDemo = q.has('lipdemo') ? time / 1000 : -1; applyVowels(oneHot, 0, 1); return; }
  for (const v of LS.VOWELS) oneHot[v] = 0;
  oneHot[LS.VOWELS[k % 5]] = 1;
  applyVowels(oneHot, Math.pow(Math.sin(Math.PI * clamp((t - k) / 0.85, 0, 1)), 0.6), 1);
}

// ---- デモ（ひとり芝居）------------------------------------------------------
// 人が話しているときの動きを、決まった台本（ACT）と、いつも掛かっている小さな動きの重ね合わせで作る。
//   ・目が先、頭があと: 見る先（look）が変わると、まず視線が飛び、頭は 0.1 秒ほど遅れて、ゆっくり追いかける。
//     頭が追いつくにつれて、目は顔の正面へ戻る（視線は、見る先に止まったまま）
//   ・頭の動きは、動き出しが速く、止まりぎわがゆっくり（mj）。まっすぐでなく、少し沈む弧を通る。横を向くと、少しかしげる
//   ・大きく視線を動かすときは、まばたきをはさむ
//   ・話すときは、声の強さに合わせて頭が小さく動き、句の頭で小さくうなずく
//   ・止まっているときも、ゆっくりした ゆらぎ が掛かっている（同じ周期のくり返しに見えないよう、周期の違う波を重ねる）
// 台本の 1 行: d 前の行からの秒 / a 前のせりふが終わってからの秒
//   look [x, y] 見る先（-1〜1。x 右が +、y 上が +）、follow 頭がどれだけそちらを向くか、head [x, y] 頭の向きを直接指定（上目づかい・横目）
//   dur 頭の動きにかける秒、lag 目から頭までの遅れ、tilt かしげ(°)、lean 体の左右
//   sink 頭と体を沈める(px。居眠り)
//   expr 表情、smile 目を開けたままのほほえみ、eye 目の開き、eyeRate その速さ、wink 片目を閉じる、blink 1 まばたきを入れる / 0 入れない
//   say せりふ（ひらがな。口が母音どおりに動く。画面の下にも出す）
//   nod うなずき・shake 首を横に振る { n 回数, amp 大きさ(°), per 1 回の秒 }、hop 小さくはねる、laugh 笑って体がゆれる(秒)、spin 目が回る(秒)
// ダイジェスト版デモ台本（約 14 秒で 1 周。振り向き・かしげの揺れ、口パク、主要表情をテンポよく見せる）
const ACT = [
  // 1. 気づく → あいさつ（にこ＋うなずき）
  { d: 0, look: [0.45, -0.1], follow: 0.5, dur: 0.01, lag: 0, expr: '通常', eye: 1, smile: 0, tilt: 3, wink: 0, lean: 0, sink: 0, blink: 0 },
  { d: 0.45, look: [0, 0], follow: 0.95, dur: 0.38, expr: 'にこ', say: 'こんにちはー！', nod: { n: 1, amp: 14, per: 0.45 }, tilt: 6 },
  // 2. 左右に振って髪・傘の揺れを見せる → キラキラ
  { a: 0.15, expr: '通常', smile: 0.4, look: [0.85, 0.08], follow: 0.95, dur: 0.42, tilt: -8 },
  { d: 0.95, look: [-0.85, 0.05], follow: 0.95, dur: 0.46, tilt: 9 },
  { d: 1.05, look: [0, 0.05], follow: 0.95, dur: 0.36, expr: 'キラキラ', eye: 1.08, hop: 0.85, tilt: -3, smile: 0.3, say: 'みてみて！' },
  // 3. 照れ → てへ（片目ウインク）
  { a: 0.2, expr: '照れ', eye: 1, look: [-0.45, -0.3], follow: 0.6, dur: 0.42, tilt: -9, smile: 0.2, say: 'えへへ…' },
  { a: 0.15, expr: 'てへ', wink: 1, look: [0, 0], head: [-0.1, -0.04], dur: 0.35, tilt: 10 },
  // 4. びっくり（青ざめ）→ すねる（怒り）
  { d: 1.25, expr: '青ざめ', wink: 0, look: [-0.85, 0.1], follow: 0.8, dur: 0.28, lag: 0.08, eye: 1.12, hop: 0.6, tilt: -4, say: 'わっ！', blink: 0 },
  { a: 0.25, expr: '怒り', eye: 1, look: [0.75, 0.12], follow: 0.85, dur: 0.38, tilt: 7, say: 'もー！' },
  // 5. 笑顔 → ハート → ω
  { a: 0.25, expr: '笑顔', look: [0, 0.04], head: [0.05, 0.06], dur: 0.36, tilt: -5, laugh: 1.1, say: 'あはは！' },
  { a: 0.2, expr: 'ハート', look: [0, 0], head: [0, -0.06], dur: 0.42, tilt: 8, smile: 0.3 },
  { d: 1.2, expr: 'ω', head: [0, 0.03], dur: 0.35, tilt: -6, nod: { n: 1, amp: 10, per: 0.38 } },
  // 6. ぐるぐる → 首振り → おわりのあいさつ（にこ）
  { d: 1.15, expr: 'ぐるぐる', tilt: 0, spin: 1.6 },
  { d: 1.65, expr: '閉じ目', shake: { n: 2, amp: 12, per: 0.24 } },
  { d: 0.6, expr: 'にこ', eye: 1, look: [0, 0], head: [0, 0], dur: 0.38, tilt: 6, say: 'またねー！', nod: { n: 1, amp: 13, per: 0.42 } },
  { a: 0.35, expr: '通常', smile: 0.3, tilt: 0 },
  { d: 0.65 },
];
{ // 台本の各行の時刻を決める
  let t = 0, sayEnd = 0;
  for (const c of ACT) {
    t = 'a' in c ? Math.max(t, sayEnd) + c.a : t + (c.d || 0);
    c.t = t;
    if (c.say) { c.line = buildLine(c.say); sayEnd = t + c.line.end; }
  }
}
const ACT_LEN = ACT[ACT.length - 1].t;
const act = { t0: null, i: 0, last: 0, L: [0, 0], hF: [0, 0], hT: [0, 0], hT0: 0, hDur: 0.5, amp: 0, follow: 0.6,
  tilt: 0, tiltNow: 0, lean: 0, leanNow: 0, smile: 0, smileNow: 0, eye: 1, eyeNow: 1, eyeRate: 9, wink: 0, winkNow: 0, sink: 0, sinkNow: 0,
  line: null, lineT0: 0, env: 0, g: {}, eyeR: 1, eyeL: 1, on: false };
const mj = (x) => { x = Math.pow(clamp(x, 0, 1), 0.82); return x * x * x * (10 - 15 * x + 6 * x * x); };   // 動き出しが速く、止まりぎわがゆっくり
const wob = (t, s) => 0.5 * Math.sin(t * 0.61 + s) + 0.3 * Math.sin(t * 1.37 + s * 2.1) + 0.2 * Math.sin(t * 2.9 + s * 3.3);   // ゆらぎ（-1〜1）
const actHead = (t, o) => { const k = mj((t - act.hT0) / act.hDur); o[0] = lerp(act.hF[0], act.hT[0], k); o[1] = lerp(act.hF[1], act.hT[1], k); return o; };
const hv = [0, 0];
function actReset(ts) {
  Object.assign(act, { t0: ts, i: 0, last: 0, line: null, env: 0, g: {}, hT0: -9, hDur: 0.01 });
  act.hF = [0, 0]; act.hT = [0, 0]; act.L = [0, 0];
}
function actStop() {   // デモをやめたとき、デモが動かしていた値を元へ戻す
  act.on = false; act.t0 = null; act.eyeR = act.eyeL = 1; body.act = 0;
  for (const k of ['mouthForm', 'browY', 'browAngle']) target[k] = P_OF[k].def;
  if (!micOn) restMouth();
}
function actFire(c) {
  const tc = c.t;
  if (c.look || c.head || 'follow' in c) {
    actHead(tc, hv); act.hF = [hv[0], hv[1]];
    const oL = act.L;
    if (c.look) act.L = c.look;
    if ('follow' in c) act.follow = c.follow;
    act.hT = c.head ? c.head : [act.L[0] * act.follow, act.L[1] * act.follow];
    act.amp = Math.hypot(act.hT[0] - act.hF[0], act.hT[1] - act.hF[1]);
    act.hT0 = tc + (c.lag ?? 0.1);
    act.hDur = c.dur ?? clamp(0.42 + 0.5 * act.amp, 0.42, 1.0);
    // 大きく視線を動かすときは、まばたきをはさむ
    if (c.blink !== 0 && Math.hypot(act.L[0] - oL[0], act.L[1] - oL[1]) > 0.45 && !blink.steps) blink.next = nowT + 20;
  }
  if (c.blink === 1 && !blink.steps) blink.next = nowT;
  if (c.expr) setExpr(c.expr);
  for (const k of ['tilt', 'lean', 'smile', 'eye', 'wink', 'sink']) if (k in c) act[k] = c[k];
  act.eyeRate = c.eyeRate || 9;
  if (c.line) { act.line = c.line; act.lineT0 = tc; status(c.say); }
  for (const k of ['nod', 'shake', 'hop', 'laugh', 'spin']) if (c[k]) act.g[k] = { t0: tc, v: c[k] };
}
function runDemo(time) {
  const ts = time / 1000;
  if (act.t0 === null) actReset(ts);
  let t = ts - act.t0;
  if (t >= ACT_LEN) { actReset(ts); t = 0; }
  act.on = true;
  while (act.i < ACT.length && ACT[act.i].t <= t) actFire(ACT[act.i++]);
  const dt = clamp(t - act.last, 0, 0.1); act.last = t;
  const ease = (k, r) => { act[k + 'Now'] += (act[k] - act[k + 'Now']) * (1 - Math.exp(-dt * r)); };
  ease('tilt', 5); ease('lean', 3); ease('smile', 6); ease('eye', act.eyeRate); ease('wink', 16); ease('sink', 2.5);
  // --- 頭: 見る先へ、遅れて、弧を通って向く
  actHead(t, hv);
  const pr = clamp((t - act.hT0) / act.hDur, 0, 1);
  let yaw = 28 * hv[0], pitch = 25 * hv[1] - 4 * Math.sin(Math.PI * pr) * Math.min(1, act.amp * 1.6);   // 上下は、値いっぱいでも上限の角度が小さいので、大きめに取る
  let roll = act.tiltNow - 0.22 * yaw, by = -act.sinkNow, gx = 0, gy = 0;
  // --- いつも掛かっている、ゆっくりした ゆらぎ
  yaw += 1.5 * wob(t, 1) + 1.2 * wob(t * 0.23, 5); pitch += 2.4 * wob(t, 2.7) + 1.6 * wob(t * 0.2, 9); roll += 1.3 * wob(t * 0.8, 4.1) + 0.8 * wob(t * 0.17, 7);
  // --- せりふ: 口と、声に合わせた頭の動き
  let envT = 0, brow = 0;
  if (!micOn && !shapeEdit) {   // 母音の形を調整中（母音を選んでいる間）は、せりふの口で上書きしない（前は、選んだ母音がすぐ消え、スライダーが効かなかった）
    const L = act.line, lt = t - act.lineT0, m = L && L.T.find((x) => lt >= x.t0 && lt < x.t1);
    if (m) {
      for (const v of LS.VOWELS) oneHot[v] = v === m.v ? 1 : 0;
      const x = (lt - m.t0) / (m.t1 - m.t0);
      let e = m.long ? 1 : 0.55 + 0.45 * Math.sin(Math.PI * x);
      if (m.close) e *= sstep(0.15, 0.5, x);
      applyVowels(oneHot, m.vol * e, 1); envT = m.vol * e;
    } else { applyVowels(oneHot, 0, 1); if (L && lt > L.end + 0.5) { act.line = null; status(''); } }
    if (L) for (const a0 of L.acc) { const x = (lt - a0) / 0.34; if (x > 0 && x < 1) { const k = Math.sin(Math.PI * x) ** 2; pitch -= 6 * k; by -= 1.5 * k; brow += 0.35 * k; } }
  }
  act.env += (envT - act.env) * (1 - Math.exp(-dt * 12));
  pitch -= 4 * act.env; yaw += 0.7 * act.env * Math.sin(t * 5.1);
  // --- しぐさ
  const G = act.g;
  if (G.nod) { const g = G.nod.v, x = (t - G.nod.t0) / g.per; if (x < g.n) { const k = (0.5 - 0.5 * Math.cos(TAU * x)) * Math.pow(0.7, Math.floor(x)); pitch -= g.amp * k; by -= 0.3 * g.amp * k; } }
  if (G.shake) { const g = G.shake.v, x = (t - G.shake.t0) / g.per; if (x < g.n) yaw += g.amp * Math.sin(TAU * x) * (1 - x / g.n); }
  if (G.hop) { const x = (t - G.hop.t0) / 0.3, a = G.hop.v; if (x < 1) { by += 16 * a * Math.sin(Math.PI * x); pitch += 8 * a * Math.sin(Math.PI * x); } else if (x < 1.7) by += 5 * a * Math.sin(Math.PI * (x - 1) / 0.7); }
  if (G.laugh) { const d = G.laugh.v, x = (t - G.laugh.t0) / d; if (x < 1) { const e = sstep(0, 0.12, x) * (1 - sstep(0.6, 1, x)), w = Math.sin(TAU * 4.4 * (t - G.laugh.t0)); by += 6 * e * Math.abs(w); pitch += e * (10 + 4 * w); roll += 1.5 * e * Math.sin(TAU * 1.1 * (t - G.laugh.t0)); } }
  if (G.spin) { const d = G.spin.v, u = t - G.spin.t0; if (u < d) { const e = sstep(0, 0.4, u) * (1 - sstep(d - 0.5, d, u)), ph = TAU * 0.85 * u; yaw += 11 * e * Math.sin(ph); pitch += 12 * e * Math.cos(ph); roll += 8 * e * Math.sin(ph + 1.1); gx = -0.35 * e * Math.sin(ph * 1.7); gy = 0.3 * e * Math.cos(ph * 1.7); } }
  for (const k of ['yaw', 'pitch', 'roll']) { const v = k === 'yaw' ? yaw : k === 'pitch' ? pitch : roll, P = P_OF[k]; target[k] = cur[k] = clamp(v, P.min, P.max); }
  target.bodyX = clamp(hv[0] * 0.45 + act.leanNow, -1, 1);
  body.act = by;
  // --- 目: 見る先から、頭が向いたぶんを引く（頭が追いつくと、目は正面へ戻る）
  autoGaze(time);
  target.gazeX = clamp((act.L[0] - hv[0]) * 1.5 + saccade.x * 0.5 + gx + baseOf('gazeX'), -1, 1);
  target.gazeY = clamp(-(act.L[1] - hv[1]) * 1.5 + saccade.y * 0.5 + gy + baseOf('gazeY'), -1, 1);
  act.eyeR = act.eyeNow; act.eyeL = act.eyeNow * (1 - act.winkNow);
  target.mouthForm = clamp(P_OF.mouthForm.def + act.smileNow * 0.42, -1, 1);
  target.browY = clamp(brow + baseOf('browY'), -1, 1);
}

const FX_TEST = q.get('fxTest') || '';   // 確認用: 止めた絵で、漫符を出したままにする（?fxTest=excl,anger のように。all で全部）
// ---- 生きている感（実験版）------------------------------------------
// 選んだ表情・向きの上に、いつも掛かっている小さな動き。声（マイク・口パクデモ・台本のせりふ）と、時間から決める。
// ねらい: 同じ状態のまま、止まらないこと。話していても、黙っていても、顔と体が、少しずつ変わり続ける。
//   声   : 大きさの山から、話しはじめ・強い拍・話し終わりを拾う
//   頭・体: 話しはじめに ぴょこっと上がって うなずく。強い拍で小さくうなずく。句ごとに、かしげる向きが変わる。表情を切り替えると、体ごと反応する
//   目   : 開きの ゆらぎ・声の強さ・強い拍。句ごとの「色」（ほほえみ・はっきり・やさしい・きりっ）。楽しい所で、笑った目になる。
//          話しはじめに、目をそらして戻す。話している間は、小さく見直す。左右で少し違い、口を曲げた側の目は、少し細まる
//   眉   : 強い拍で上がる。口を曲げた側・見た側の眉だけ、上がることがある
//   口   : 話している間、片側へ曲がる（句の頭と強い拍で強く出て、ゆるむ）。黙っている間、気分で、口の線が少しゆるむ
//   呼吸 : 速さと深さが、少しずつ変わる。はずんだあとは速い。ときどき、深く吸って、ふう、と吐く
//   気分 : 黙っている間、20〜90 秒の波で、にこにこ ↔ すん、の間を、ゆっくり行き来する
// 強さは tune.life（0 で無し = 前と同じ）と、目・頭・口・体ごとの倍率。手で止めているとき（manual）は、掛けない。
// カメラのときは、頭と視線には掛けない（本人の動き）。おまかせ（台本）のときは、頭・体・視線は控えめ（台本が持っている）
const life = { on: false, env: 0, slow: 0, talk: 0, quiet: 9, wasTalk: false, lastAcc: -9, dir: 1, pulses: [], sp: {},
  postRoll: 0, postYaw: 0, postSkew: 0, skewUntil: 0, skewK: 0, skewOn: true,
  color: '', colK: { smile: 0, bright: 0, gentle: 0, keen: 0 },
  softUntil: -1, softAmt: 0, softK: 0, happyUntil: -1, happyK: 0, lastHappy: -9, laughUntil: -1, laughK: 0,
  squint: 0, sqOk: 1, noSqUntil: -1,   // 実験 34c: ほほえむときの 下まぶたの細め（tune.lifeSquint）
  squintR: 0, squintL: 0, sqPrev: 0, sqN: 0, sqSide: 1,   // 実験 34d: 左右別の 細め・強い側（+ = L = 画面右）
  mq: 0, mqKey: '', mqAmt: 0, mqUntil: -1, mqNext: 4, mqLast: '',   // 実験 37: 黙っている間の 口元（tune.idleMouth）
  gzX: 0, gzY: 0, gzUntil: -1, fixX: 0, fixY: 0, fixNext: 0, browSide: 0, browSideUntil: -1, browK: 0,
  warm: 1, nextIdle: 2.5, reactUntil: -1, speaking: false, lastStart: -9, grinOn: false, grin: 0, mX: 0, mY: 0, mMove: 0, lastMoveBlink: -9, forceBlink: null,
  brPh: 0, brAmp: 1, sighAt: 26, sighUntil: -1, sighK: 0, sighDone: true, excite: 0, breath: 0.5,
  lagEye: '', blq: [], blPrev: 1,
  eyeR: 1, eyeL: 1, yaw: 0, pitch: 0, roll: 0, by: 0, brow: 0, browR: 0, browL: 0, browAng: 0, smile: 0, cheek: 0, skew: 0,
  gx: 0, gy: 0, tilt: 0, iris: 0, flat: 0, lean: 0,
  // カートゥーン度
  tsq: 0, tEye: 0, tIris: 0, tMouth: 0, emit: null, emitNext: 0, emitN: 0, forceKick: null, tWin: 0, tWinUntil: -1 };
function lifeSpring(key, tg, f, d, dt) {   // 2 次のばね（少し行きすぎてから落ち着く）。f 速さ(Hz)、d 止まりやすさ
  const s = life.sp[key] || (life.sp[key] = { x: tg, v: 0 });
  if (dt > 1e-5) {
    const om = TAU * f, n = Math.max(1, Math.ceil(dt / 0.008)), h = dt / n;
    for (let i = 0; i < n; i++) { s.v += (om * om * (tg - s.x) - 2 * d * om * s.v) * h; s.x += s.v * h; }
  }
  return s.x;
}
// 小さな動き 1 つ（うなずき・跳ね・眉・見開き）。すばやく入って、ゆっくり戻る
const lifePulse = (t, dur, o) => life.pulses.push(Object.assign({ t0: t, dur, pitch: 0, by: 0, brow: 0, wide: 0, lean: 0, eye: 0, iris: 0, mouth: 0, sq: 0 }, o));
// ---- カートゥーン度（tune.toon）: 生きている感の上に、表情を切り替えた瞬間だけの誇張を足す ----
//   タメ   : 跳ねる前に、いったん沈む（先に逆へ動いてから、本番の動き）
//   伸び縮み: 沈む所で つぶれ、跳ねる所で 縦に伸びて、戻る（頭は、首を支点に。体は、幅で）
//   ぽんっ : 目・口が、一瞬だけ大きくなって、戻る。びっくりの瞬間は、瞳が点になる
//   漫符   : 汗・怒りマーク・！？・きらきら・ハート・湯気（js/toon.js）
// 決まり: **1 つの反応で、揺れるのは 1 回だけ**（行って・戻って・小さく落ち着く）。何度も伸び縮みする・震えると、ゼリーのように見える。
//         話している間・黙っている間には、掛けない（カートゥーン度 0 のときと同じ動き）。数え方は partsgen/tools/ref/ringstat.py
const toonK = () => (life.on ? Math.min(tune.toon, 2) : 0);
// 跳ねる（表情を切り替えたとき）。カートゥーン度が入っていると、先に沈んで（タメ）、そのぶん大きく跳ねる。
// 沈む所で つぶれ（sq < 0）、跳ねる所で 伸びる（sq > 0）。本番までの遅れ（秒）を返す
function lifeHop(t, A, o) {
  const tk = Math.min(tune.toon, 1.5);
  if (tk <= 0) { lifePulse(t, 0.36, Object.assign({ by: A }, o)); return 0; }
  const d = 0.11 * Math.min(tk, 1);
  lifePulse(t, 0.2, { by: -0.5 * A * tk, sq: -0.035 });
  lifePulse(t + d, 0.36, Object.assign({ by: A * (1 + 0.35 * tk), sq: 0.06 }, o));
  return d;
}
// 根元から生えた毛束（アホ毛）を、ぴょこんと はじく。ぶら下がった物（ピアス）は、はじかない（顔のそばで、何度も揺れる）
const lifeKick = (k) => { for (const sp of PHYS) if (sp.type === 'sprout') { sp.w += k; sp.w2 += k * 1.3; } };
// 漫符を出す。置く所は、顔の大きさを基準にした、モデルの座標（U = 顔の高さ ÷ 1056。model.json の toonFx = { scale, dx, dy } で、キャラごとに直せる）
const FXC = Object.assign({ scale: 1, dx: 0, dy: 0 }, model.toonFx || {});
const FXU = (FACE_H / 1056) * FXC.scale, fxX = (v) => HX + v * FXU + FXC.dx, fxY = (v) => FACE_TOP + v * FXU + FXC.dy;
// 置く所の考え方: 髪の外の、空いた所（頭の左上・右上）へ出す。髪飾りには重ねない。顔には掛けない（星だけは、ウインクした目から飛ぶ）。
// still（止めた絵の確認用）のときは、動き・ゆれを止めて、出したままにする
const FX_SPAWN = {
  excl: (t, k, tag) => { const st = tag === 'test';
    TOON.spawn('excl', { x: fxX(650), y: fxY(-70), size: 340 * k * FXU, t0: t + 0.1, dur: st ? 0 : 1.05, wob: st ? 0 : 0.07, tag });
    TOON.spawn('burst', { x: fxX(-600), y: fxY(30), size: 290 * k * FXU, t0: t + 0.14, dur: st ? 0 : 0.62, tag }); },
  ques: (t, k, tag) => { const st = tag === 'test'; TOON.spawn('ques', { x: fxX(650), y: fxY(-50), size: 320 * k * FXU, t0: t + 0.25, dur: st ? 0 : 1.7, wob: st ? 0 : 0.1, tag }); },
  anger: (t, k, tag) => { const st = tag === 'test'; TOON.spawn('anger', { x: fxX(500), y: fxY(-10), size: 250 * k * FXU, t0: t + 0.12, dur: 0, throb: st ? 0 : 0.17, z: 160, tag }); },
  steam: (t, k, tag) => { const st = tag === 'test'; for (const [sx, d] of [[1, 0.28], [-1, 0.6], [1, 0.95]]) TOON.spawn('puff', { x: fxX(sx * 340 - (st && d > 0.9 ? 9999 : 0)), y: fxY(-190), vx: st ? 0 : sx * 110, vy: st ? 0 : -190, size: 180 * k * FXU, grow: 0.4, dur: st ? 0 : 0.85, t0: t + d, flip: sx < 0, tag }); },
  sweat: (t, k, tag) => { const st = tag === 'test'; TOON.spawn('sweat', { x: fxX(520), y: fxY(430), size: 175 * k * FXU, t0: t + 0.3, dur: st ? 0 : 1.6, vy: st ? 0 : 70, z: 200, tag }); },
  drops: (t, k, tag) => { const st = tag === 'test'; for (const d of (st ? [0.15] : [0.15, 0.62])) TOON.spawn('drops', { x: fxX(-570), y: fxY(110), size: 310 * k * FXU, t0: t + d, dur: st ? 0 : 0.5, vx: st ? 0 : -85, vy: st ? 0 : -95, tag }); },
  sparkles: (t, k, tag) => { const st = tag === 'test'; for (const [x, y, sz, d] of [[-600, 240, 220, 0.12], [620, 110, 270, 0.24], [600, 700, 160, 0.38], [-580, 730, 140, 0.5]]) TOON.spawn('spark', { x: fxX(x), y: fxY(y), size: sz * k * FXU, t0: t + d, dur: st ? 0 : 1.25, spin: st ? 0 : 0.5, twinkle: st ? 0 : 0.35, tag }); },
  twinkles: (t, k, tag) => { const st = tag === 'test'; for (const [x, y, sz, d] of [[-600, 240, 200, 0.12], [620, 110, 250, 0.3], [600, 700, 150, 0.5]]) TOON.spawn('spark', { x: fxX(x), y: fxY(y), size: sz * k * FXU, t0: t + d, dur: 0, spin: st ? 0 : 0.35, twinkle: st ? 0 : 0.55, tag }); },
  sparkle1: (t, k, tag) => { const st = tag === 'test'; TOON.spawn('spark', { x: fxX(620), y: fxY(120), size: 240 * k * FXU, t0: t + 0.18, dur: st ? 0 : 1.0, spin: st ? 0 : 0.6, twinkle: st ? 0 : 0.35, tag }); },
  star: (t, k, tag) => { const st = tag === 'test'; TOON.spawn('star', { x: fxX(st ? -420 : -300), y: fxY(st ? 470 : 590), vx: st ? 0 : -150, vy: st ? 0 : -270, ay: st ? 0 : 320, size: 205 * k * FXU, rot: st ? -0.3 : 0, spin: st ? 0 : 5.5, dur: st ? 0 : 0.85, t0: t + 0.16, z: 300, tag }); },
  dots: (t, k, tag) => { const st = tag === 'test'; for (let i = 0; i < 3; i++) TOON.spawn('dot', { x: fxX(470 + i * 92), y: fxY(-60), size: 62 * k * FXU, t0: t + 0.3 + i * 0.26, dur: st ? 0 : 2.4 - i * 0.26, tag }); },
  note: (t, k, tag) => { const st = tag === 'test'; TOON.spawn('note', { x: fxX(630), y: fxY(40), vx: st ? 0 : 60, vy: st ? 0 : -130, size: 230 * k * FXU, wob: st ? 0 : 0.16, dur: st ? 0 : 1.25, t0: t + 0.2, tag }); },
  hearts: (t, k, tag) => { if (tag === 'test') { TOON.spawn('heart', { x: fxX(610), y: fxY(150), size: 190 * k * FXU, rot: 0.2, t0: t, dur: 0, tag }); TOON.spawn('heart', { x: fxX(-590), y: fxY(330), size: 140 * k * FXU, rot: -0.25, t0: t, dur: 0, tag }); } else life.emit = { kind: 'heart', every: 0.75, k }; },
};
// 表情ごとの漫符（表情に fx: [...] を書けば、それを使う。無ければ、ここ）
const FX_EXPR = { 'びっくり': ['excl'], 'ぽかん': ['ques'], 'わーい': ['sparkles'], 'やったー': ['sparkles'], 'キラキラ': ['twinkles'], '笑顔': ['note'], 'にしし': ['sparkle1'],
  'ウインク': ['star'], 'てへ': ['star'], '怒り': ['anger', 'steam'], 'ぷんぷん': ['anger', 'steam'], 'ジト目': ['dots'], '蔑む': ['dots'], '困り': ['drops'], 'ぎゅっ': ['drops'],
  '青ざめ': ['sweat'], 'がーん': ['sweat'], 'ぐるぐる': ['drops'], 'ハート': ['hearts'] };
function lifeFx(name, t) {
  TOON.clear('expr', t); life.emit = null;     // 前の表情の漫符は、消す
  if (tune.toon <= 0 || tune.toonFx <= 0) return;
  const k = Math.min(tune.toonFx, 1.6) * (0.85 + 0.15 * Math.min(tune.toon, 1.5));
  for (const f of ((EXPR[name] || {}).fx || FX_EXPR[name] || [])) if (FX_SPAWN[f]) FX_SPAWN[f](t, k, 'expr');
}
const lifeBlink = (ms) => { if (mode !== 'demo' && !blink.steps && blink.next > nowT + ms) blink.next = nowT + ms; };   // おまかせの間は、台本が まばたきを入れる
const lifeHoldBlink = (ms) => { if (!blink.steps) blink.next = Math.max(blink.next, nowT + ms); };   // しばらく、まばたきを入れない
// 口を曲げる向き。キャラの得意な側（keyshape.js が、口の絵の左右の違いから決める。チワは、牙のある右）へ、8 割。
// 左右対称には、こだわらない（人の顔も、少しゆがんでいて、笑うときに上がりやすい口角がある）。得意な側が無いキャラは、顔の向いている側へ寄りやすい
const lifeSkewDir = () => {
  const pref = keyMouth ? keyMouth.skewSide : 0, face = cur.yaw / 30;
  if (pref) return Math.random() < 0.82 ? pref : -pref;
  return Math.abs(face) > 0.15 && Math.random() < 0.7 ? Math.sign(face) : (Math.random() < 0.5 ? -1 : 1);
};
// 目をそらす（x 右が +、y 下が +）。sec 秒たったら、戻す。頭も、少しついていく
const lifeLook = (t, x, y, sec, head) => { life.gzX = x; life.gzY = y; life.gzUntil = t + sec; if (head) life.postYaw = Math.sign(x) * head; };
function lifePhraseStart(t) {
  // 句の頭: 体が ぴょこっと上がり、下りる所で うなずく。かしげる向きと、口の寄る向きを、決め直す（前と逆へ行きやすい）
  lifePulse(t, 0.36, { by: rnd(12, 18) });
  lifePulse(t + 0.1, 0.42, { pitch: -rnd(4.5, 7), brow: 0.28 });
  lifePulse(t, 0.6, { lean: rnd(0.008, 0.016) });   // 少し身を乗り出す
  life.dir = Math.random() < 0.72 ? -life.dir : life.dir;
  life.postRoll = life.dir * rnd(2.5, 6); life.postYaw = -life.dir * rnd(0.8, 3);
  life.postSkew = lifeSkewDir() * rnd(0.5, 1);
  life.skewOn = Math.random() < 0.68; life.skewK = life.skewOn ? 1 : 0.2;   // 口を曲げない句もある（いつも曲がっていると、くせに見える）
  // 句ごとの「色」: ほほえみながら（目を細める）/ はっきり（少し見開いて、眉が上がる）/ やさしい（目尻が下がる）/ きりっ（目尻が上がる）/ そのまま
  const r = Math.random();
  life.color = r < 0.3 ? 'smile' : r < 0.48 ? 'bright' : r < 0.62 ? 'gentle' : r < 0.72 ? 'keen' : '';
  if (life.softUntil > t) life.softUntil = Math.min(life.softUntil, t + 0.25);   // 細めていた目は、話しはじめてから少しの間、残す
  life.laughUntil = Math.min(life.laughUntil, t);
  // 話しはじめに、目をそらして（思い出すように。上か横が多い）、すぐ戻す
  const rg = Math.random();
  if (life.laughK > 0.2 || life.softK > 0.5) lifeHoldBlink(700);   // 笑った目のすぐあとは、まばたきも 目そらしも入れない（閉じる・開く・閉じる、と ちらつく）
  else if (rg < 0.36) lifeLook(t, (Math.random() < 0.5 ? -1 : 1) * rnd(0.3, 0.55), Math.random() < 0.75 ? -rnd(0.1, 0.3) : rnd(0.1, 0.22), rnd(0.3, 0.7), 0);
  else if (Math.random() < 0.4) lifeBlink(60);
  // 口を曲げる句では、その側の眉だけ上がることがある
  if (life.skewOn && Math.random() < 0.45) { life.browSide = Math.sign(life.postSkew); life.browSideUntil = t + rnd(0.6, 1.2); }
}
function lifeAccent(t, s) {   // 強い拍: 小さくうなずき、眉が上がり、目が一瞬ひらく。楽しい句では、笑った目になることがある
  const happy = t - life.lastHappy > 1.2 && Math.random() < (life.color === 'smile' ? 0.55 : life.color === 'keen' ? 0 : 0.14);
  lifePulse(t, 0.3, { pitch: -rnd(2, 3.6) * s, by: -rnd(2.5, 4.5) * s, brow: 0.22 * s, wide: happy ? 0 : 0.1 * s });
  if (happy) { life.happyUntil = t + rnd(0.3, 0.5); life.lastHappy = t; }
  if (life.skewOn) life.skewK = Math.max(life.skewK, 0.85);   // 強い拍で、口の曲げが強く出る
}
function lifePhraseEnd(t) {
  // 句の終わり: 姿勢をゆるめる。にこっ（笑った目。ときどき、目を閉じて笑う）/ 軽く細める / まばたき、のどれか
  life.postRoll *= 0.45; life.postYaw *= 0.4; life.postSkew *= Math.random() < 0.3 ? 0.5 : 0.15;
  const r = Math.random(), sm = life.color === 'smile';
  if (r < (sm ? 0.3 : 0.12)) { life.softUntil = t + rnd(0.9, 1.5); life.softAmt = 1; life.laughUntil = t + rnd(0.32, 0.55); life.grinOn = Math.random() < 0.5; lifePulse(t, 0.5, { by: rnd(5, 9), lean: rnd(0.01, 0.016) }); lifeHoldBlink(1300); }   // 目を閉じて、にこーっ
  else if (r < (sm ? 0.75 : 0.42)) { life.softUntil = t + rnd(0.7, 1.5); life.softAmt = rnd(0.72, 1); }
  else if (r < 0.7) { life.softUntil = t + rnd(0.7, 1.3); life.softAmt = 0.34; }
  else lifeBlink(140);
  life.color = ''; life.excite = Math.max(life.excite, 0.3);
}
function lifeIdle(t) {
  // 黙っている間: ときどき、小さく動く（毎回ちがう）
  const r = Math.random();
  if (r < 0.2) { lifePulse(t, 0.6, { pitch: -rnd(1.4, 2.6), by: -rnd(2, 4) }); lifeBlink(180); }      // 小さくうなずいて、まばたき
  else if (r < 0.38) { life.dir = -life.dir; life.postRoll = life.dir * rnd(1.2, 3.4); life.postYaw = -life.dir * rnd(0, 1.6); }   // かしげ直す
  else if (r < 0.54) { life.softUntil = t + rnd(0.8, 1.6); life.softAmt = Math.random() < 0.4 ? rnd(0.72, 0.9) : 0.34; }   // ふっと目を細める
  else if (r < 0.66) { lifePulse(t, 0.7, { wide: 0.06, brow: 0.2 }); }                            // 何かに気づいたように、少し見開く
  else if (r < 0.9) {   // 横を見る（頭も少し向く）。見た側の眉だけ上がることがある。戻るときに、まばたき
    const sx = Math.random() < 0.5 ? -1 : 1, sec = rnd(0.7, 1.5);
    lifeLook(t, sx * rnd(0.35, 0.6), rnd(-0.15, 0.15), sec, rnd(1.5, 3));
    if (Math.random() < 0.4) { life.browSide = sx; life.browSideUntil = t + sec; }
  }
  else { life.postSkew = lifeSkewDir() * rnd(0.3, 0.6); life.skewUntil = t + rnd(0.9, 1.8); }   // 口元を、少し片側へ
}
// 表情を切り替えたときの、体ごとの反応。顔のパーツだけが入れ替わると、お面を替えたように見える。
// うれしい・楽しい → ぴょんと跳ねて、かしげる / びっくり → 体が上がって、頭が少し後ろへ / 怒り・あきれ → 沈んで、あごを引く /
// 照れ・困り → 少し沈んで、大きくかしげて、顔をそらす / 通常へ戻る → 小さく沈んで、姿勢をゆるめる。
// どれにするかは、表情の中身（目の開き・傾き・差分）から決める。表情に react を書けば、それを使う（'up'・'shock'・'down'・'shy'・'rest'・'none'）
function lifeReact(name) {
  if (!life.on) return;
  const e = EXPR[name] || {}, t = nowT / 1000, d = (e.diffs || []).join();
  // 見開いた目でも、瞳が小さくならない表情（わーい・キラキラ）は、びっくりではなく、うれしい
  const kind = e.react || (name === '通常' ? 'rest' : /青ざめ/.test(d) || ((e.eyeMul ?? 1) > 1.05 && e.irisSize < 0) ? 'shock'
    : e.eyeTilt > 0 || e.eyeJito || /蔑む|闇|黒/.test(d) ? 'down' : e.eyeTilt < 0 || /赤面|汗|ぐるぐる/.test(d) ? 'shy' : 'up');
  if (kind === 'none') return;
  if (tune.stage > 0) {   // 実験 18-5: 見せ場の整理。よそ見の途中なら こちらへ戻し（照れ・困りは、このあと 自分で 目をそらす）、0.7 秒ほど、視線の小さな動き・片眉・ふっと細める目を 入れない
    life.gzX = life.gzY = 0; life.gzUntil = -1; life.fixX = life.fixY = 0; life.fixNext = t + 0.7;
    saccade.x *= 0.25; saccade.y *= 0.25; saccade.next = Math.max(saccade.next, nowT + 700);
    life.browSideUntil = Math.min(life.browSideUntil, t); life.softUntil = Math.min(life.softUntil, t + 0.1);
  }
  life.dir = -life.dir;
  const tk = Math.min(tune.toon, 1.5);
  if (kind === 'up') {            // うれしい: 沈んで溜めて → 大きく跳ねて、下りる（1 回）。口と目が ぽんっ
    const A = rnd(24, 34), d = lifeHop(t, A, { pitch: rnd(2, 4) });
    lifePulse(t + d, 0.7, { lean: rnd(0.022, 0.034) }); lifePulse(t + d + 0.3, 0.4, { pitch: -rnd(3, 5) });
    if (tk > 0) { lifePulse(t + d, 0.3, { mouth: 0.2, eye: 0.06, brow: 0.3 }); life.forceKick = { at: t + d + 0.04, k: (life.dir > 0 ? 1 : -1) * 1.2 * tk }; }
    life.postRoll = life.dir * rnd(4, 8); life.postYaw = -life.dir * rnd(1, 3); life.excite = 1;
  } else if (kind === 'shock') {  // びっくり: ちぢこまって → 跳び上がる（1 回）。目が ぽんっと大きく、瞳が点に。少しして、ぱちぱち
    const d = tk > 0 ? 0.09 : 0;
    if (tk > 0) lifePulse(t, 0.16, { by: -11 * tk, sq: -0.04, pitch: -2 * tk });
    lifePulse(t + d, 0.3, { by: rnd(20, 28) * (1 + 0.35 * tk), pitch: rnd(4, 6), wide: 0.05, sq: 0.07 }); lifePulse(t + d, 0.8, { lean: -rnd(0.024, 0.034) });
    if (tk > 0) { lifePulse(t + d, 0.5, { eye: 0.17, mouth: 0.16, brow: 0.45 }); lifePulse(t + d, 0.55, { iris: -0.42 }); life.forceKick = { at: t + d + 0.03, k: 1.6 * tk }; }
    life.postRoll = life.dir * rnd(0, 2.5); life.postYaw = 0; life.excite = 1; life.forceBlink = { at: nowT + 420 + d * 1000 + (tk > 0 ? 250 : 0), n: 2 };   // 少しして、ぱちぱち
  } else if (kind === 'down') {   // 怒り・あきれ: ぐっと沈んで（少し つぶれて）、身を乗り出す。しばらく まばたきをしない（じっと見る）
    lifePulse(t, 0.7, { by: -rnd(6, 10) * (1 + 0.3 * tk), pitch: -rnd(2.5, 4), sq: -0.03 }); lifePulse(t, 1.1, { lean: rnd(0.012, 0.02) * (1 + 0.5 * tk) });
    life.postRoll = life.dir * rnd(2, 5); life.postYaw = life.dir * rnd(1, 3); lifeHoldBlink(1600);
  } else if (kind === 'shy') {    // 照れ・困り: 少し沈んで、大きくかしげて、目をそらす
    lifePulse(t, 0.6, { by: -rnd(4, 7), pitch: -rnd(2, 3.5), sq: -0.02 }); lifePulse(t, 0.9, { lean: -rnd(0.008, 0.014) });
    life.postRoll = life.dir * rnd(5, 9); life.postYaw = -life.dir * rnd(2, 4); lifeLook(t, -life.dir * rnd(0.3, 0.5), rnd(0.1, 0.3), rnd(0.8, 1.4), 0);
  } else if (kind === 'ask') {    // ぽかん・はて？: 首を、大きめにかしげる。少し引いて、ぱち、と 1 回まばたき
    lifePulse(t, 0.5, { by: rnd(3, 6), pitch: rnd(1, 2.5) }); lifePulse(t, 0.9, { lean: -rnd(0.006, 0.012) });
    life.postRoll = life.dir * rnd(6, 10) * (1 + 0.25 * tk); life.postYaw = -life.dir * rnd(0.5, 2); life.forceBlink = { at: nowT + 520, n: 1 };
  } else { lifePulse(t, 0.5, { by: -rnd(2, 4) }); life.postRoll *= 0.3; life.postYaw *= 0.3; }
  lifeFx(name, t);
  life.tWinUntil = t + 1.1;   // この間だけ、体のばねを、大きな動きに合わせて、止まりやすくする
  life.reactUntil = t + 2.2; life.nextIdle = Math.max(life.nextIdle, t + rnd(2.5, 4.5));
}
let toonWarm = false;
function lifeStep(time, dt) {
  if (!toonWarm && tune.toon > 0) toonWarm = TOON.warmStep();   // 漫符の絵を、1 フレームに 1 枚ずつ、先に作っておく
  const Lk = tune.life;
  life.on = Lk > 0 && mode !== 'manual' && idle;
  if (!life.on) {
    if (life.pulses.length || life.sp.pitch) { life.pulses.length = 0; life.sp = {}; }
    life.eyeR = life.eyeL = 1;
    life.lean = life.yaw = life.pitch = life.roll = life.by = life.brow = life.browR = life.browL = life.browAng = life.smile = life.cheek = life.skew = life.gx = life.gy = life.tilt = life.iris = life.flat = 0;
    life.softK = life.happyK = life.laughK = life.browK = life.sighK = life.grin = life.tsq = life.tEye = life.tIris = life.tMouth = life.tWin = 0; life.emit = null; life.forceKick = null;
    if (TOON.count() && !FX_TEST) TOON.clear('', time / 1000);
    life.speaking = false; life.forceBlink = null; life.warm = 1; life.softUntil = life.happyUntil = life.laughUntil = life.gzUntil = -1; life.color = '';
    for (const k in life.colK) life.colK[k] = 0;
    life.gzX = life.gzY = life.fixX = life.fixY = 0; life.brAmp = 1;
    return;
  }
  const t = time / 1000, cam = mode === 'camera', demo = mode === 'demo';
  const ease = (key, tg, up, down) => { life[key] += (tg - life[key]) * (1 - Math.exp(-dt * (tg > life[key] ? up : (down || up)))); return life[key]; };
  // --- 声: 大きさの山を追い、話しはじめ・強い拍・話し終わりを拾う
  const v = clamp(kmVow.vol, 0, 1);
  life.env += (v - life.env) * (1 - Math.exp(-dt * (v > life.env ? 30 : 7)));
  life.slow += (life.env - life.slow) * (1 - Math.exp(-dt * 5));
  life.speaking = life.speaking ? life.env > 0.08 : life.env > 0.15;   // 入りと切れを、別のしきい値に（小さな音・雑音で、話しはじめが何度も起きないように）
  const speaking = life.speaking;
  if (speaking) {
    if (life.quiet > 0.3 && t - life.lastStart > 0.9) { if (!SING.on) lifePhraseStart(t); life.lastAcc = life.lastStart = t; }   // 歌っている間は 出さない（実験 43）
    else if (life.env - life.slow > 0.16 && t - life.lastAcc > 0.3) { if (!SING.on) lifeAccent(t, clamp((life.env - life.slow) / 0.35, 0.4, 1)); life.lastAcc = t; }
    life.quiet = 0; life.wasTalk = true;
  } else {
    life.quiet += dt;
    if (life.wasTalk && life.quiet > 0.38) { life.wasTalk = false; lifePhraseEnd(t); life.nextIdle = t + rnd(2.5, 5); }
  }
  life.talk += ((speaking || life.quiet < 0.45 ? 1 : 0) - life.talk) * (1 - Math.exp(-dt * (speaking ? 9 : 2.2)));
  // 実験 43: 歌っている間の のばす音（声が SING.hold 秒 続く）: 目を 少し 細めて、顔を 少し 上げる
  if (SING.on && speaking) { if (SING.vStart < 0) SING.vStart = t; } else SING.vStart = -1;
  const longNote = SING.on && SING.vStart >= 0 && t - SING.vStart > SING.hold;
  if (longNote) { life.softUntil = t + 0.25; life.softAmt = Math.max(life.softAmt, 0.8); }   // 0.6 では、目の絵が 入れ替わる途中（0.42〜0.58）に 長く とどまった（lifesanity.py）
  SING.up += ((longNote ? 1 : 0) - SING.up) * (1 - Math.exp(-dt * (longNote ? 2 : 3)));
  if (!life.wasTalk && life.quiet > 1.2 && t > life.nextIdle) { lifeIdle(t); life.nextIdle = t + rnd(3.2, 7.5); }
  if (life.skewUntil && t > life.skewUntil) { life.skewUntil = 0; if (!life.wasTalk) life.postSkew = 0; }
  const calm = 1 - life.talk;   // 黙っている度合い
  // --- 気分: 黙っている間、ゆっくりした波で、にこにこ（content）↔ すん（pens）を行き来する。話している間は、句ごとの色が決める
  const val = wob(t * 0.09, 2.2);
  const content = clamp((val - 0.15) / 0.6, 0, 1) * calm, pens = clamp((-val - 0.2) / 0.6, 0, 1) * calm;
  // --- 呼吸: 速さと深さが、少しずつ変わる。はずんだあと・話し終わりは、少し速い。ときどき、深く吸って、ふう、と吐く
  life.excite *= Math.exp(-dt / 3.5);
  if (life.quiet > 4 && t > life.sighAt && !life.wasTalk) { life.sighUntil = t + 5.2; life.sighAt = t + rnd(35, 80); life.sighDone = false; }
  const sighing = t < life.sighUntil;
  ease('sighK', sighing ? 1 : 0, 1.6, 0.9);
  if (sighing && !life.sighDone && t > life.sighUntil - 3.2) {   // 吐きはじめ: 目がゆるみ、頭が少し下がる
    life.sighDone = true; life.softUntil = t + rnd(1.0, 1.6); life.softAmt = 0.34; lifePulse(t, 1.4, { pitch: -rnd(1.5, 2.5), by: -rnd(2, 4) }); lifeBlink(250);
  }
  life.brPh += dt * 1.8 * (0.92 + 0.1 * wob(t * 0.05, 1.7)) * (1 + 0.25 * life.excite) * (1 - 0.36 * life.sighK);   // 3.4〜4.2 秒に 1 回。はずんだあとは 2 割ほど速い
  life.brAmp = (1.3 + 0.2 * wob(t * 0.07, 4.2)) * (1 + 1.2 * life.sighK) * Math.min(Lk * tune.lifeBody, 1.6);
  // --- 小さな動きの足し合わせ（すばやく入って、ゆっくり戻る形）
  let pP = 0, pBy = 0, pBrow = 0, pWide = 0, pLean = 0, pEye = 0, pIris = 0, pMouth = 0, pSq = 0;
  for (let i = life.pulses.length - 1; i >= 0; i--) {
    const p = life.pulses[i], x = (t - p.t0) / p.dur;
    if (x >= 1) { life.pulses.splice(i, 1); continue; }
    if (x < 0) continue;   // 少しあとから始まる動き
    const k = x < 0.32 ? Math.sin((Math.PI / 2) * x / 0.32) ** 2 : Math.cos((Math.PI / 2) * (x - 0.32) / 0.68) ** 2;
    pP += p.pitch * k; pBy += p.by * k; pBrow += p.brow * k; pWide += p.wide * k; pLean += p.lean * k; pEye += p.eye * k; pIris += p.iris * k; pMouth += p.mouth * k; pSq += p.sq * k;
  }
  // --- 頭
  const hk = Lk * tune.lifeHead * (cam ? 0 : demo ? 0.4 : 1);
  life.pitch = hk * lifeSpring('pitch', pP - 2.4 * life.env * life.talk * (1 - SING.k) + 0.9 * (life.breath - 0.5) * calm + 3 * SING.up, 3.4, 0.55, dt);   // 息を吸うと、頭が少し上がる。歌の のばす音で、顔を 少し上げる（実験 43）
  // 体の上下: ばねを ゆるくして、下りたあとに、もう一度小さく弾む（跳ねる感じ）。声が大きい間は、少し伸び上がる
  const bk = Lk * tune.lifeBody * (cam ? 0.6 : demo ? 0.5 : 1);
  // カートゥーン度: 表情を切り替えた直後だけ、ばねを、すばやく・止まりやすくする（タメのぶん 動きが大きいので、そのままだと 何度も弾む）
  const tk = toonK(), tk1 = Math.min(tk, 1);
  ease('tWin', tk > 0 && t < life.tWinUntil ? 1 : 0, 40, 2.2);
  life.by = bk * lifeSpring('by', pBy + 4 * life.env * life.talk, 3.0 + 0.5 * tk1 * life.tWin, 0.4 + 0.18 * tk1 * life.tWin, dt);
  // 前後: 話しはじめ・うれしいとき・声が大きいときに、少し近づく。びっくり・照れで、少し引く。黙っている間も、ごくゆっくり揺らぐ（1 = 100%）
  life.lean = Math.min(bk, 1.6) * lifeSpring('lean', pLean + 0.006 * life.env * life.talk + 0.004 * wob(t * 0.3, 1.1) * calm, 2.2, 0.5, dt);
  life.roll = hk * lifeSpring('roll', life.postRoll, 1.5, 0.6, dt);
  life.yaw = hk * lifeSpring('yaw', life.postYaw + 0.6 * life.env * Math.sin(t * 5.3), 1.7, 0.7, dt);
  // --- 視線: そらした目は、時間が来たら戻す（戻るときに、まばたきが入ることがある）。話している間は、0.5〜1 秒おきに、小さく見直す
  if (life.gzUntil > 0 && t > life.gzUntil) { life.gzX = life.gzY = 0; life.gzUntil = -1; if (Math.random() < 0.45) lifeBlink(20); }
  if (life.talk > 0.5) { if (t > life.fixNext) { life.fixX = rnd(-0.07, 0.07); life.fixY = rnd(-0.04, 0.04); life.fixNext = t + rnd(0.45, 1.1); } }
  else life.fixX = life.fixY = 0;
  const gk = Math.min(Lk * tune.lifeEye, 1.4) * (cam ? 0 : demo ? 0.4 : 1);
  life.gx = gk * lifeSpring('gx', life.gzX + life.fixX, 9, 0.85, dt);
  life.gy = gk * lifeSpring('gy', life.gzY + life.fixY + 0.07 * pens, 9, 0.85, dt);
  // --- 目
  const ek = Lk * tune.lifeEye * (cam ? 0.35 : 1), e1 = Math.min(ek, 1);
  // 目を細めるのは、まぶたを下げるのではなく、「笑った目」の形へ寄せて行う（まぶただけを 2〜3 割下げると、ジト目・眠い目に見える）。
  // 寄せる量は、0.34 まで（軽く。絵は替わらない）か、0.72 以上（はっきり。細めた目の絵に替わる）。その間（絵が入れ替わる途中）では、止めない。
  // 怒り・困り・ジト目・びっくりなど、笑わない表情の間は、細めない（warm）
  const E = EXPR[exprName] || {};
  const cold = E.eyeTilt || E.eyeJito || E.eyeShut || (E.eyeMul ?? 1) > 1.05 || (E.diffs || []).some((x) => /青ざめ|蔑む|ぐるぐる|闇|黒/.test(x));
  ease('warm', cold ? 0 : 1, 6);
  const softT = t < life.softUntil ? life.softAmt : 0;
  life.softK += (softT - life.softK) * (1 - Math.exp(-dt * (softT > life.softK ? 7 : life.softK > 0.36 ? 6 : 3)));   // 戻りも、絵が入れ替わる所（0.38〜0.62）は すばやく通る
  ease('happyK', t < life.happyUntil ? 1 : 0, 10, 6);                       // 話している最中の、楽しそうな目（0.3〜0.5 秒）
  ease('laughK', t < life.laughUntil ? 1 : 0, 16, 9);                       // 目を閉じて笑う（にこーっ）
  for (const k in life.colK) life.colK[k] += ((life.color === k ? 1 : 0) - life.colK[k]) * (1 - Math.exp(-dt * 4));
  const C = life.colK;
  const smile = Math.max(life.softK, 0.9 * life.happyK, 0.34 * C.smile, 0.26 * content) * life.warm, strong = sstep(0.5, 0.9, smile);
  const drift = 0.035 + 0.035 * wob(t * 0.35, 3.3);                         // ゆっくりした ゆらぎ（0〜7% 細い）
  const gyAll = cur.gazeY + life.gy, gd = Math.max(gyAll, 0), gu = Math.max(-gyAll, 0);   // 下を見ると まぶたが下がり、上を見ると少し上がる
  let ap = 1 - ek * (drift + 0.12 * life.env * life.talk + 0.06 * Math.min(smile / 0.34, 1) + 0.1 * gd + 0.05 * pens)
    + ek * (pWide + 0.05 * C.bright + 0.04 * gu + 0.025 * (life.breath - 0.5) * calm);
  ap = Math.max(ap, 0.76);                                                  // まぶたを下げすぎない（開き 0.7 より下は、にらんだ目・眠い目に見える）
  ap *= 1 - 0.97 * life.laughK * life.warm;
  const asym = ek * 0.025 * wob(t * 0.21, 8.1);
  life.eyeR = clamp(ap * (1 + asym), 0.02, 1.15); life.eyeL = clamp(ap * (1 - asym), 0.02, 1.15);
  life.smile = e1 * smile;
  // 実験 34c: ほほえむ（笑った目へ 寄せる）ときは、下まぶたも 少し上がる（頬に 押される）。量は 作者が 選んだ 0.3（まっすぐ寄りの形）× tune.lifeSquint。
  // 軽い ほほえみ（0.34）で もう いっぱい。手のギミック・演技の間は 入れない（確定した顔を 変えない）。笑わない表情の間は smile が 0（warm）
  ease('sqOk', t < life.noSqUntil || gkRun.on ? 0 : 1, 8, 30);   // 消すのは すばやく（0.1 秒ほど）
  // 元は「話し終わりの にこっ・細める（softK）」「話している最中の 楽しそうな目（happyK）」「ほほえみの句（C.smile）」だけ。ゆっくりした 気分の波（content）では 細めない
  // （気分の波も入れると、喋っている間の 6 割ほど 細めたままに なった）
  const smEv = Math.max(life.softK, 0.9 * life.happyK, 0.34 * C.smile) * life.warm;
  life.squint = Math.min(tune.lifeSquint, 1.5) * e1 * 0.3 * sstep(0, 0.34, smEv) * life.sqOk;
  // 実験 34d: 左右の差（作者: 「右目と左目の動きを完全に同じにしてるから少し機械っぽさがある」。どれも 0 で 左右同じ = 34c と同じ）。
  //   強い側: ほほえみが 始まるたびに 決める。口を 曲げている側（頬が 上がる側）、曲げていなければ 前と 逆の側（乱数は 使わない = 前／今 の 録画が そろう）。
  //   sqAsym = 強い側を (1 + a) 倍・弱い側を (1 − a) 倍／sqLag = 弱い側が 遅れて ついていく（秒）／sqWob = 左右 別々に ゆっくり 揺らぐ（± の割合）
  { const sq0 = life.squint;
    if (sq0 > 0.005 && life.sqPrev <= 0.005) { life.sqN++; life.sqSide = Math.abs(life.skew) > 0.1 ? Math.sign(life.skew) : (life.sqN % 2 ? 1 : -1); }
    life.sqPrev = sq0;
    const a = clamp(tune.sqAsym, 0, 1) * life.sqSide, w = clamp(tune.sqWob, 0, 1) * 0.5;
    const tR = sq0 * (1 - a) * (1 + w * wob(t * 0.45, 2.3)), tL = sq0 * (1 + a) * (1 + w * wob(t * 0.45, 7.9));   // + の側 = L（画面右）
    const lag = Math.max(tune.sqLag, 0), kl = lag > 1e-4 && dt > 0 ? 1 - Math.exp(-dt / lag) : 1;
    if (life.sqSide > 0) { life.squintL = tL; life.squintR += (tR - life.squintR) * kl; } else { life.squintR = tR; life.squintL += (tL - life.squintL) * kl; } }
  life.cheek = e1 * (0.3 * strong + 0.1 * content);                         // にこっ のとき、ほほが少し赤くなる
  life.iris = e1 * (0.35 * strong + 0.14 * C.smile + 0.1 * content - 0.14 * C.bright - 0.6 * pWide);   // 楽しいと 瞳が大きく、見開くと小さく
  life.tilt = e1 * (-0.2 * C.gentle + 0.2 * C.keen) * life.warm;            // やさしい目（目尻が下がる）・きりっとした目（絵が替わらない範囲）
  // --- 眉: 強い拍で上がる。色で、角度が少し変わる。片方だけ上がる（口を曲げた側・見た側）
  ease('browK', t < life.browSideUntil ? 1 : 0, 9, 4);
  life.brow = Lk * pBrow + ek * (0.12 * strong + 0.14 * C.bright + 0.07 * content - 0.05 * pens - 0.06 * C.keen) + 0.04 * e1 * wob(t * 0.4, 6.2);
  life.browAng = e1 * (-0.22 * C.gentle + 0.16 * C.keen) * life.warm;
  life.browR = e1 * 0.32 * life.browK * (life.browSide < 0 ? 1 : 0); life.browL = e1 * 0.32 * life.browK * (life.browSide > 0 ? 1 : 0);   // R = 画面左、L = 画面右
  // 実験 37: 黙っている間の 口元（作者が 選んだ 3 つ: きゅっと結ぶ・ゆるめる・もにょっ）。4〜10 秒おきに 1 つ（同じ物は 続けない）。
  // 喋っている間・口を 開いた表情・手のギミック・演技・カメラの間は 出さない。tune.idleMouth が 0 なら 何もしない（乱数も 使わない = 前と同じ）
  if (tune.idleMouth > 0) {
    const em = EXPR[exprName] && EXPR[exprName].mouth;
    const calm = !life.wasTalk && life.quiet > 1.0 && !cam && !handExpr && !gkRun.on && t >= life.noSqUntil && (!em || Object.keys(em).every((k) => k === 'closed'));
    if (!calm) { life.mqUntil = Math.min(life.mqUntil, t); life.mqNext = Math.max(life.mqNext, t + 1.5); }
    else if (t >= life.mqNext && t >= life.mqUntil) {
      // 選び方・長さ・間は、回数から 決まる 式（乱数を 使わない = 前／今の 録画で ほかの 動きが ずれない）
      const h = (n) => { const x = Math.sin(n * 12.9898 + 4.1) * 43758.5453; return x - Math.floor(x); };
      life.mqN = (life.mqN || 0) + 1;
      const opts = IM.keys.filter((k) => k[0] !== life.mqLast), k = opts[Math.floor(h(life.mqN) * opts.length)] || IM.keys[0];
      life.mqKey = k[0]; life.mqLast = k[0]; life.mqAmt = k[1]; life.mqUntil = t + lerp(k[2], k[3], h(life.mqN + 0.37)); life.mqNext = life.mqUntil + lerp(IM.g0, IM.g1, h(life.mqN + 0.71));
    }
    ease('mq', calm && t < life.mqUntil ? Math.min(tune.idleMouth, 2) * life.mqAmt : 0, 7, 3.5);   // すっと入って（0.15 秒ほど）、ゆっくり戻る（0.3 秒ほど）
  } else life.mq = 0;
  // --- 口: 片側へ寄せて傾ける。話している間は、句ごとの向きへ。句の頭と強い拍で強く出て、0.9 秒ほどで ゆるむ
  const mk = Lk * tune.lifeMouth;
  life.skewK = Math.max(life.skewK * Math.exp(-dt * 1.15), 0);
  const skT = life.wasTalk || life.talk > 0.05 ? life.postSkew * life.talk * (0.22 + 0.78 * life.skewK) * (0.7 + 0.3 * life.env) : life.postSkew;
  life.skew = mk * lifeSpring('skew', skT, 2.6, 0.75, dt);
  life.flat = Math.min(mk, 1) * 0.2 * pens * life.warm;                     // すん、の間は、口の線が少しゆるむ（への字の形へ 2 割まで）
  life.grin = Math.min(mk, 1) * (life.grinOn ? 0.8 : 0) * life.laughK * life.warm;   // 目を閉じて笑うとき、歯を見せることがある（にしし、の口）
  // --- カートゥーン度: 伸び縮み・目と口の ぽんっ・瞳の点・揺れ物の はじき・漫符。どれも、表情を切り替えたときの反応（lifeReact）が出す。
  // 伸び縮みは、決めた形（つぶれる → 伸びる → 戻る）を、ばねに通す。体の弾みの速さからは、決めない
  // （弾むたびに 伸びて・つぶれて、1 回の反応で 顔の形が 10 回以上変わり、ゼリーのように見えた）
  life.tsq = clamp(lifeSpring('tsq', tk * clamp(pSq, -0.09, 0.1), 5.5, 0.6, dt), -0.12, 0.13);   // カートゥーン度 2 でも、ここまで
  life.tEye = clamp(tk * lifeSpring('tEye', pEye, 7, 0.7, dt), -0.06, 0.3);       // 目は 1.3 倍まで
  life.tMouth = clamp(tk * lifeSpring('tMouth', pMouth, 8, 0.7, dt), -0.08, 0.38);   // 口は 1.38 倍まで
  life.tIris = Math.min(tk, 1.2) * lifeSpring('tIris', pIris, 9, 0.8, dt);
  if (life.forceKick && t >= life.forceKick.at) { if (tk > 0) lifeKick(life.forceKick.k); life.forceKick = null; }
  if (life.emit && tk > 0 && tune.toonFx > 0 && t >= life.emitNext) {   // 表情の間じゅう、出つづける漫符（ハート）
    const sx = life.emitN++ % 2 ? -1 : 1, k = life.emit.k;
    TOON.spawn(life.emit.kind, { x: fxX(sx * rnd(540, 620)), y: fxY(rnd(330, 480)), vx: sx * rnd(20, 60), vy: -rnd(170, 230), size: rnd(130, 185) * k * FXU, rot: sx * rnd(0.05, 0.3), wob: 0.14, dur: rnd(1.2, 1.6), t0: t, grow: 0.15, tag: 'expr' });
    life.emitNext = t + life.emit.every * rnd(0.75, 1.3);
  }
  // --- マウスで、視線が大きく すばやく動いたとき、まばたきが入る（人は、大きく目を動かすとき、まばたきをはさむ）
  if (mode === 'mouse' && dt > 1e-5) {
    const d = Math.hypot(mouse.x - life.mX, mouse.y - life.mY);
    life.mMove = d / dt > 1.6 ? life.mMove + d : Math.max(life.mMove - dt * 0.8, 0);
    life.mX = mouse.x; life.mY = mouse.y;
    if (life.mMove > 0.55 && t - life.lastMoveBlink > 0.9) { life.mMove = 0; life.lastMoveBlink = t; if (Math.random() < 0.6) lifeBlink(30); }
  }
}
// まばたきで、片目がわずかに遅れる（約 0.03 秒。どちらの目かは、まばたきごとに変わる。遅れないこともある）
function lifeBlinkLag(bl, time) {
  const q = life.blq;
  q.push(time, bl);
  while (q.length > 2 && q[0] < time - 120) q.splice(0, 2);
  if (bl < 0.985 && life.blPrev >= 0.985) { const r = Math.random(); life.lagEye = r < 0.36 ? 'R' : r < 0.72 ? 'L' : ''; }
  life.blPrev = bl;
  const want = time - 30 * Math.min(tune.life * tune.lifeEye, 1.5);
  let out = q[1];
  for (let i = 0; i < q.length; i += 2) if (q[i] <= want) out = q[i + 1];
  return out;
}
// まばたきの種類（生きている感が入っているとき）: ぱち（6 割）・ぱちぱち（2 割。2 回目は浅いことがある）・途中まで閉じて すぐ開く（1 割）・
// ゆっくり（1 割弱）・ぱちぱちぱち（まれ）。1 行 = [閉じる, 閉じたまま, 開く, 次までの間, 閉じる深さ（0 = 全部閉じる）] ms
function lifeBlinkSteps() {
  if (life.forceBlink) {   // 回数を決めた まばたき（びっくりのあとの ぱちぱち）
    const n = life.forceBlink.n; life.forceBlink = null;
    return Array.from({ length: n }, (_, i) => [rnd(52, 70), rnd(22, 38), rnd(88, 120), i < n - 1 ? rnd(60, 100) : 0]);
  }
  const r = Math.random();
  if (r < 0.2) return [[rnd(58, 80), rnd(28, 50), rnd(96, 132), rnd(70, 130)], [rnd(56, 78), rnd(26, 48), rnd(118, 160), 0, Math.random() < 0.35 ? rnd(0.55, 0.7) : 0]];
  if (r < 0.3) return [[rnd(46, 64), rnd(10, 26), rnd(84, 120), 0, rnd(0.6, 0.74)]];   // 途中まで: 浅く・短く（開き 0.3〜0.6 で止まると、にらんだ目に見える）
  if (r < 0.385) return [[rnd(78, 108), rnd(130, 240), rnd(170, 240), 0]];
  if (r < 0.415) return [[rnd(56, 76), rnd(24, 40), rnd(90, 120), rnd(60, 100)], [rnd(54, 74), rnd(22, 38), rnd(92, 124), rnd(70, 110)], [rnd(58, 80), rnd(28, 46), rnd(124, 166), 0]];
  return [[rnd(60, 90), rnd(30, 66), rnd(118, 176), 0]];
}
// 次のまばたきまで（ms）。話している間は、少し多い。すぐ次が来ることも、じっと見たまま長くあくこともある
function lifeBlinkGap() {
  const r = Math.random();
  if (r < 0.14) return rnd(600, 1200);
  if (r < 0.26) return rnd(4800, 7200);
  return life.talk > 0.5 ? rnd(1500, 3600) : rnd(2000, 4800);
}

if (FX_TEST) for (const f of (FX_TEST === 'all' ? Object.keys(FX_SPAWN) : FX_TEST.split(','))) if (FX_SPAWN[f]) FX_SPAWN[f](-10, +(q.get('fxK') || 1), 'test');

// 実験 51: チビの 側（twin=child）が、親の 入力を 写す。マウス・表情・声の口・映し方・髪の色。マウス 以外の 動かし方（カメラ・おまかせ・手で止める）では、親が 決めた 向き・目も 写す（true を 返す）
const TW_MOUTH = new Set(['mouthOpen']);
let twinExprSeen = null;
function twinPull() {
  const F = TWP;
  mouse.x = F.mouse.x; mouse.y = F.mouse.y;
  if (F.expr !== twinExprSeen) { twinExprSeen = F.expr; const want = EXPR[F.expr] && !EXPR[F.expr].hide ? F.expr : '通常'; if (want !== exprName) setExpr(want); }   // 実験 52: 親の 表情が 変わったときだけ 写す（チビが 自分の 手・演技で 替えた顔を、毎コマ 上書きしない）   // チビに 無い 表情（演技用の顔など）は 通常
  for (const k of ['a', 'i', 'u', 'e', 'o', 'vol', 'mo', 'rate']) kmVow[k] = F.kmVow[k];
  lipNow.vol = F.lipNow.vol; lipNow.top = F.lipNow.top;
  target.mouthOpen = F.target.mouthOpen;
  for (const k of SHAPE_KEYS) if (k.key !== 'open') { TW_MOUTH.add(k.to); target[k.to] = clamp(P_OF[k.to].def + (F.target[k.to] - F.P_OF[k.to].def), P_OF[k.to].min, P_OF[k.to].max); }
  const pv = F.VIEW, p0 = F.VIEW_BASE;
  // 左右は、体の 中心線（モデルの x = 1500）を 親と 同じ 画面の 位置に 合わせる（親の 初期の 配置が まん中で ない モデルでも、ずれない）。上下と 大きさは、初期の 配置からの 差を 写す
  VIEW.half = VIEW_BASE.half * (pv.half / p0.half); VIEW.cx = 1500 - (1500 - pv.cx) / pv.half * VIEW.half; VIEW.cy = VIEW_BASE.cy + (pv.cy - p0.cy) / pv.half * VIEW.half;
  for (const k of ['hue', 'sat', 'val', 'hi', 'brow']) HAIRC[k] = F.HAIRC[k];
  if (F.mode === 'mouse') return false;
  for (const p of PARAMS) if (!TW_MOUTH.has(p.key) && typeof F.target[p.key] === 'number') target[p.key] = clamp(F.target[p.key], p.min, p.max);
  return true;
}
function updateTargets(time) {
  if (TWP && twinPull()) return;
  if (EXPR_TEST && time >= 1000 && exprName !== EXPR_TEST) setExpr(EXPR_TEST);   // 確認用（?exprTest=笑顔）: 1 秒の所で、その表情に切り替える
  if (YAW_TEST) {   // 確認用（?yawTest=1）: 1 秒の所で、左いっぱいから右いっぱいへ振り向く。2.2 秒で正面へ戻る
    target.yaw = time < 1000 ? -30 : time < 2200 ? 30 : 0; target.roll = 0; target.pitch = 0; target.bodyX = 0;
    return;
  }
  if (shapeEdit) { for (const v of LS.VOWELS) oneHot[v] = v === shapeEdit ? 1 : 0; applyVowels(oneHot, 1, 1, 1); }
  else if (micOn && lip) trackMic();
  else if (talkDemo >= 0) trackTalkDemo(time);
  else if (lipDemo >= 0) trackLipDemo(time);
  if (mode === 'manual') return;
  if (mode === 'camera') { trackCamera(time); return; }
  if (mode === 'demo') runDemo(time);
  else {
    // マウス: カーソルの方を向く。体も少しついていく
    autoGaze(time);
    const tw = time / 1000;
    target.yaw = mouse.x * 28 + 1.5 * wob(tw, 1) + 1.0 * wob(tw * 0.23, 5);
    target.pitch = -mouse.y * 20 + 1.1 * wob(tw, 2.7) + 0.7 * wob(tw * 0.2, 9);
    target.roll = mouse.x * -7 + 1.3 * wob(tw * 0.8, 4.1) + 0.8 * wob(tw * 0.17, 7);
    target.bodyX = mouse.x * 0.5;
    target.gazeX = clamp(mouse.x * 0.8 + saccade.x + baseOf('gazeX'), -1, 1);
    target.gazeY = clamp(mouse.y * 0.8 + saccade.y + baseOf('gazeY'), -1, 1);
    if (previewT0 === PREVIEW_ARM) previewT0 = tw;
    if (previewT0 >= 0) {   // ためしの動き: 約 2.4 秒。左右に 1 往復半 → うなずき → もとの向きへ
      const u = tw - previewT0, D = 2.4;
      if (u >= D || u < 0) previewT0 = -1;
      else {
        const e = sstep(0, 0.12, u) * (1 - sstep(D - 0.45, D, u));
        target.yaw = lerp(target.yaw, 27 * Math.sin(TAU * u / 1.1) * (1 - sstep(1.3, 1.65, u)), e);
        target.pitch = lerp(target.pitch, -11 * Math.sin(Math.PI * clamp((u - 1.5) / 0.7, 0, 1)), e);
        target.roll = lerp(target.roll, 0, e); target.bodyX = lerp(target.bodyX, 0.3 * Math.sin(TAU * u / 1.1) * (1 - sstep(1.3, 1.65, u)), e);
      }
    }
  }
  const bl = autoBlink(time), ed = mode === 'demo';
  let blR = bl, blL = bl;
  if (tune.life > 0 && tune.lifeEye > 0) { const lag = lifeBlinkLag(bl, time); if (life.lagEye === 'R') blR = lag; else if (life.lagEye === 'L') blL = lag; }
  target.eyeR = Math.min(blR * (ed ? act.eyeR : 1) * baseOf('eyeR'), 1.2); target.eyeL = Math.min(blL * (ed ? act.eyeL : 1) * baseOf('eyeL'), 1.2);
}

// ---- UI --------------------------------------------------------------------
let exprEditSync = null;   // 実験 24: 「表情を作る・直す」のスライダーを、選んだ表情の値に 合わせる
function setExpr(name) {
  if (!EXPR[name]) return;
  if (name !== exprName) {
    for (const k of EX_KEYS) exFrom[k] = EXPR[exprName][k] || 0;
    exprPrev = exprName; exprT0 = nowT;
    lifeReact(name);   // 生きている感: 体ごとの反応（tune.life が 0・手で止めている間は、何もしない）
    // 瞳の絵が替わる表情は、まばたきの間に替える（開いたまま絵が溶けて替わるのを見せない）
    const irisSet = (e) => (e.diffs || []).filter((d) => IRIS_DIFF.test(d)).join();
    if (tune.exprLive > 0 && mode !== 'manual' && irisSet(EXPR[name]) !== irisSet(EXPR[exprName]) && !blink.steps) blink.next = nowT;
  }
  exprName = name;
  for (const b of document.querySelectorAll('#exprs button')) b.classList.toggle('on', b.dataset.name === name);
  if (exprEditSync) exprEditSync();
}
let lastLive = 'mouse';   // 手で止める前の動かし方（「止めるのをやめる」で戻る先）
function setMode(m) {
  if (mode === 'demo' && m !== 'demo') setExpr('通常');   // おまかせ（ひとり芝居）が出していた表情を、残さない
  mode = m;
  if (m !== 'mouse') previewT0 = -1;   // ためしの動きは、マウスのときだけ。押したあとで ほかへ 切り替えたら、あとで 戻ったときに 始まらないように
  if (m !== 'manual') lastLive = m;
  for (const o of document.querySelectorAll('#dirs button')) o.classList.remove('on');
  idle = !(m === 'manual' && fixed);
  for (const b of document.querySelectorAll('#modes button')) b.classList.toggle('on', b.dataset.mode === m);
  document.body.classList.toggle('mode-camera', m === 'camera');   // 鏡写しの切り替えは、カメラのときだけ出す
  document.body.classList.toggle('mode-manual', m === 'manual');   // 「止めるのをやめる」は、手で止めているときだけ出す
  if (m === 'camera') startCamera();
  else {
    $('#cam').style.display = 'none';
    status({ mouse: 'マウスカーソルの方を向きます', demo: 'ひとり芝居を、くり返し再生します（声は出ません）', manual: '向きや表情を、手で止めています（上の「動かし方」を押すと、戻ります）' }[m] || '');
  }
  if (m === 'camera' && camReady) $('#cam').style.display = 'block';
  if (m !== 'demo' && act.on) actStop();
  if (m === 'demo') act.t0 = null;
}
// 操作パネルの 1 行（名前・入力・値の表示）を作る。名前や値は、model.json やブラウザの保存から来ることがあるので、
// HTML として読ませない（前は innerHTML に埋め込んでいて、細工した model.json の名前や値で、スクリプトが動いた）
function panelRow(labelText, attrs) {
  const l = document.createElement('label');
  l.className = 'sl';
  const name = document.createElement('span');
  name.textContent = String(labelText);
  const inp = document.createElement('input');
  for (const [k, v] of Object.entries(attrs)) inp.setAttribute(k, String(v));
  l.append(name, inp, document.createElement('span'));
  return l;
}
function buildSliders(root, list, store, onInput) {
  for (const p of list) {
    const step = p.step || (p.max - p.min) / 200;
    const l = panelRow(p.label, { type: 'range', min: p.min, max: p.max, step, value: store[p.key] });
    const inp = l.children[1], val = l.children[2];
    const show = () => { val.textContent = p.fmt ? p.fmt(+inp.value) : (+inp.value).toFixed(p.max > 5 ? 0 : 2); };
    inp.addEventListener('input', () => { store[p.key] = +inp.value; show(); if (onInput) onInput(); });
    show();
    p.input = inp; p.show = show;
    root.appendChild(l);
  }
}
const pct = (v) => Math.round(v * 100) + '%';
// ---- 操作パネルの「折りたたみの項目」（好みに合わせる・キャラを作る人向けと、その中の項目）。ふだんは閉じておき、開閉はブラウザに覚えさせる
const SEC_KEY = 'keshin2d.ui.sections.v1';
let secOpen = {};
try { secOpen = JSON.parse(localStorage.getItem(SEC_KEY) || '{}'); } catch (e) { /* 保存が使えない環境では全部閉じたまま */ }
// （<details> は使わない。全部を閉じた状態で、ヘッドレス Chrome での撮影が固まった）
function wireSection(d) {
  const set = (on) => d.classList.toggle('open', on);
  const byUrl = (q.get('open') || '').split(',').includes(d.dataset.sec);   // URL の open=prefs,export でも開ける（確認用）
  set(!!secOpen[d.dataset.sec] || byUrl);
  if (byUrl) for (let p = d.parentElement.closest('.sec'); p; p = p.parentElement.closest('.sec')) p.classList.add('open');   // 中の項目を開くときは、外側も開く
  d.querySelector('.sechead').addEventListener('click', () => {
    set(!d.classList.contains('open'));
    secOpen[d.dataset.sec] = d.classList.contains('open');
    try { localStorage.setItem(SEC_KEY, JSON.stringify(secOpen)); } catch (e) { /* 保存できなくても動作は続ける */ }
  });
}
for (const d of document.querySelectorAll('.sec')) wireSection(d);
function uiSection(id, title) {
  const d = document.createElement('div'); d.className = 'sec'; d.dataset.sec = id;
  const hd = document.createElement('button'); hd.className = 'sechead'; hd.textContent = title; d.appendChild(hd);
  const body = document.createElement('div'); body.className = 'secbody'; d.appendChild(body);
  ($('#sections') || $('#ui')).appendChild(d);
  wireSection(d);
  return body;
}
const secManual = document.querySelector('.sec[data-sec="manual"]');
buildSliders($('#sliders'), PARAMS, target, () => { if (mode !== 'manual') setMode('manual'); });
// 調整値はブラウザに保存する（次に開いたときも同じ値で動く）
const TUNE_KEY = MODEL_NAME + '.tune.v1';
try { const saved = JSON.parse(localStorage.getItem(TUNE_KEY) || '{}'); for (const t of TUNE) if (typeof saved[t.key] === 'number') tune[t.key] = clamp(saved[t.key], t.min, t.max); } catch (e) { /* 保存が使えない環境では既定値のまま */ }
for (const t of TUNE) tune[t.key] = urlNum('tune', t.key, tune[t.key], t.min, t.max);   // URL の set=（OBS 用の URL）
const saveTune = () => { try { localStorage.setItem(TUNE_KEY, JSON.stringify(tune)); } catch (e) { /* 保存できなくても動作は続ける */ } };
const PREF_RESETS = [];   // 「好みを全部もとに戻す」が呼ぶ、項目ごとの戻し方
// ---- 好みに合わせる: 動きの好み（揺れ・体・瞳）。キャラの初期の動きに対する割合で決める。値はモデルごとにブラウザへ保存する
const USER_KEY = MODEL_NAME + '.user.v1';
try {
  const saved = JSON.parse(localStorage.getItem(USER_KEY) || '{}');
  for (const u of USER_ITEMS) if (typeof saved[u.key] === 'number') USER[u.key] = clamp(saved[u.key], u.min, u.max);
  for (const p of PHYS) if (typeof (saved.phys || {})[p.id] === 'number') p.ug = clamp(saved.phys[p.id], 0, 2);
} catch (e) { /* 保存が使えない環境では 100% のまま */ }
for (const u of USER_ITEMS) USER[u.key] = urlNum('user', u.key, USER[u.key], u.min, u.max);
for (const p of PHYS) p.ug = urlNum('uphys', p.id, p.ug, 0, 2);
const saveUser = () => { try { const o = Object.assign({ phys: {} }, USER); for (const p of PHYS) o.phys[p.id] = p.ug; localStorage.setItem(USER_KEY, JSON.stringify(o)); } catch (e) { /* 保存できなくても動作は続ける */ } };
{
  const root = $('#p_feel');
  root.insertAdjacentHTML('beforeend', '<h3>動きの好み</h3>');
  const PRESETS = [['おちついた', { sway: 0.5, body: 0.6, puru: 0.6 }], ['ふつう', { sway: 1, body: 1, puru: 1 }], ['元気', { sway: 1.5, body: 1.4, puru: 1.4 }]];
  const row = document.createElement('div'); row.className = 'row'; row.id = 'presets'; row.style.marginBottom = '6px'; root.appendChild(row);
  const mark = () => { for (const b of row.querySelectorAll('button[data-i]')) b.classList.toggle('on', USER_ITEMS.every((u) => Math.abs(USER[u.key] - PRESETS[+b.dataset.i][1][u.key]) < 0.005)); };
  const setAll = (o) => { for (const u of USER_ITEMS) { USER[u.key] = o[u.key]; u.input.value = o[u.key]; u.show(); } saveUser(); mark(); };
  // 揺れ方の違いは、キャラが動いたときにしか見えない。まとめボタンを押したとき・つまみを離したときに、ためしの動き（左右に振って、うなずく）を入れる
  PRESETS.forEach(([name], i) => { const b = document.createElement('button'); b.textContent = name; b.dataset.i = i; b.addEventListener('click', () => { setAll(PRESETS[i][1]); previewMotion(); }); row.appendChild(b); });
  const pv = document.createElement('button'); pv.id = 'feelpreview'; pv.className = 'ghost'; pv.textContent = '▶ ためしに動かす';
  pv.title = '顔を左右に振って、うなずきます（揺れ方の違いを見るため。動かし方が「マウス」のとき）';
  pv.addEventListener('click', previewMotion); row.appendChild(pv);
  for (const u of USER_ITEMS) u.fmt = pct;
  buildSliders(root, USER_ITEMS, USER, () => { saveUser(); mark(); });
  for (const u of USER_ITEMS) u.input.addEventListener('change', previewMotion);   // つまみを離したとき
  const note = document.createElement('div'); note.className = 'hint'; note.textContent = '100% が、このキャラの初期の動きです。値を変えると、ためしに顔を振って見せます（揺れ方の違いは、動いたときに見えます）。';
  root.appendChild(note);
  mark();
  PREF_RESETS.push(() => setAll(PRESETS[1][1]));
  // このキャラの飾り（model.json の physics。キャラごとに、数も名前も違う）を、1 つずつ決められる。無いキャラには、この欄そのものを出さない
  if (PHYS.length) {
    const tg = document.createElement('button'); tg.id = 'physuser'; tg.className = 'ghost'; tg.style.marginTop = '4px';
    const box = document.createElement('div'); box.id = 'physuserbox'; box.style.display = 'none';
    const lists = PHYS.map((p) => ({ p, it: { key: 'ug', label: p.label || p.id, min: 0, max: 2, def: 1, step: 0.05, fmt: pct } }));
    for (const { p, it } of lists) { buildSliders(box, [it], p, saveUser); it.input.addEventListener('change', previewMotion); }
    let open = false;
    const show = () => { box.style.display = open ? '' : 'none'; tg.textContent = (open ? '▾ ' : '▸ ') + '飾りごとに決める（' + PHYS.length + ' 個）'; };
    tg.addEventListener('click', () => { open = !open; show(); });
    root.appendChild(tg); root.appendChild(box); show();
    PREF_RESETS.push(() => { for (const { p, it } of lists) { p.ug = 1; it.input.value = 1; it.show(); } saveUser(); });
  }
}
// ---- 好みに合わせる: 髪の色（実験 27）。色見本のボタンか、スライダー（色合い・あざやかさ・明るさ）で、髪だけ 色を 変える。値は モデルごとに ブラウザへ 保存する。
// 線は 変えない。ハイライト（明るい つや）は、スライダーで「一緒に 変える 〜 そのまま」を 選べる
const HAIR_KEY = MODEL_NAME + '.hair.v1';
const HAIR_ITEMS = [
  { key: 'hue', label: '色合い（もとの色から ずらす）', min: -180, max: 180, def: HAIRC_DEF.hue, step: 1, fmt: (v) => (v > 0 ? '+' : '') + Math.round(v) + '°' },
  { key: 'sat', label: 'あざやかさ', min: 0, max: 2, def: HAIRC_DEF.sat, step: 0.01, fmt: pct },
  { key: 'val', label: '明るさ', min: 0.2, max: 1.6, def: HAIRC_DEF.val, step: 0.01, fmt: pct },
  { key: 'hi', label: 'ハイライトも 一緒に 変える', min: 0, max: 1, def: HAIRC_DEF.hi, step: 0.05, fmt: pct },
];
try { const saved = JSON.parse(localStorage.getItem(HAIR_KEY) || '{}'); for (const u of HAIR_ITEMS) if (typeof saved[u.key] === 'number' && !(u.key in HAIRC_URL)) HAIRC[u.key] = clamp(saved[u.key], u.min, u.max); } catch (e) { /* 保存が使えない環境では キャラの初期の色のまま */ }
for (const u of HAIR_ITEMS) if (!(u.key in HAIRC_URL)) HAIRC[u.key] = urlNum('hair', u.key, HAIRC[u.key], u.min, u.max);   // URL の set=（OBS 用の URL）
const saveHair = () => { try { const o = {}; for (const u of HAIR_ITEMS) o[u.key] = HAIRC[u.key]; localStorage.setItem(HAIR_KEY, JSON.stringify(o)); } catch (e) { /* 保存できなくても動作は続ける */ } };
{
  let root = $('#p_hair');
  if (!root) { const lim = $('#p_limits'); if (lim) { root = document.createElement('div'); root.className = 'blk'; root.id = 'p_hair'; lim.parentNode.insertBefore(root, lim); } }   // 古い index.html が 開いたままでも 出るように
  if (root) {
    root.insertAdjacentHTML('beforeend', '<h3>髪の色</h3>');
    const setAll = (o) => { for (const u of HAIR_ITEMS) if (o[u.key] !== undefined) { HAIRC[u.key] = clamp(o[u.key], u.min, u.max); u.input.value = HAIRC[u.key]; u.show(); } saveHair(); };
    // 色見本: 髪の 地の色（絵から 測った色）が、その色に なるように、色合い・あざやかさ・明るさを 決める（影と ハイライトは、同じ割合で ついてくる）
    const hsv = (r, g, b) => { const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn; let h = 0; if (d > 1e-6) h = mx === r ? ((g - b) / d + 6) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4; return [h * 60, mx > 0 ? d / mx : 0, mx / 255]; };
    const toColor = (hex) => {
      const t = hsv(parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)), b = hsv(HAIRC.base[0], HAIRC.base[1], HAIRC.base[2]);
      const dh = ((t[0] - b[0] + 540) % 360) - 180;
      return { hue: t[1] < 0.03 ? 0 : dh, sat: b[1] > 0.02 ? t[1] / b[1] : 1, val: b[2] > 0.02 ? t[2] / b[2] : 1 };
    };
    if (HAIRC.base) {
      const row = document.createElement('div'); row.className = 'row'; row.id = 'haircolors'; row.style.marginBottom = '6px';
      const SW = [['黒', '#2e2a30'], ['茶', '#7c4a2a'], ['金', '#f0cc66'], ['銀', '#d6dae4'], ['赤', '#d9463c'], ['ピンク', '#f48ab4'], ['紫', '#8e6ad6'], ['青', '#3f72d8'], ['水色', '#7ac6ee'], ['緑', '#58b868']];
      const ob = document.createElement('button'); ob.dataset.hair = 'orig'; ob.textContent = 'もとの色'; ob.addEventListener('click', () => setAll(HAIRC_DEF)); row.appendChild(ob);
      for (const [name, hex] of SW) {
        const sb = document.createElement('button'); sb.dataset.hair = hex; sb.title = name; sb.setAttribute('aria-label', '髪を ' + name + ' に');
        sb.style.cssText = 'width:26px;height:26px;padding:0;border-radius:50%;background:' + hex + ';border:2px solid #474a58';
        sb.addEventListener('click', () => setAll(toColor(hex))); row.appendChild(sb);
      }
      const pick = document.createElement('input'); pick.type = 'color'; pick.id = 'hairpick'; pick.title = '好きな色を 選ぶ'; pick.value = '#' + HAIRC.base.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
      pick.style.cssText = 'width:34px;height:28px;padding:0;border:1px solid #474a58;border-radius:6px;background:none';
      pick.addEventListener('input', () => setAll(toColor(pick.value))); row.appendChild(pick);
      root.appendChild(row);
    }
    buildSliders(root, HAIR_ITEMS, HAIRC, saveHair);
    const note = document.createElement('div'); note.className = 'hint'; note.textContent = '髪（と 眉）の色だけが 変わります。線の色は 変わりません。丸い色見本か、右端の 色えらびで 色を 決めて、スライダーで 整えます。';
    root.appendChild(note);
    PREF_RESETS.push(() => setAll(HAIRC_DEF));
  }
}
// 9 方向ボタン。押すと、顔をその向きの「上限いっぱい」で止める（マウス追従などは止まる）。
// 止めたまま下の上限スライダーを動かすと、その場で顔が変わるので、崩れない所まで下げて決められる
{
  const root = $('#p_limits');
  root.insertAdjacentHTML('beforeend', '<h3>向きの上限</h3>');
  const note = document.createElement('div');
  note.textContent = '向きのボタンを押すと、その向きの上限いっぱいで顔が止まります。止めたまま、下の上限を動かして、崩れない所・好みの所に決めてください。';
  note.className = 'hint'; note.style.cssText = 'margin:0 0 6px';
  root.appendChild(note);
  const grid = document.createElement('div');
  grid.id = 'dirs';
  grid.style.cssText = 'display:grid;grid-template-columns:repeat(3,52px);gap:4px;margin-bottom:8px';
  const DIRS = [['左上', -1, 1], ['上', 0, 1], ['右上', 1, 1], ['左', -1, 0], ['正面', 0, 0], ['右', 1, 0], ['左下', -1, -1], ['下', 0, -1], ['右下', 1, -1]];
  for (const [label, dx, dy] of DIRS) {
    const b = document.createElement('button');
    b.textContent = label;
    b.title = (dy > 0 ? '上' : dy < 0 ? '下' : '') + (dx < 0 ? '左' : dx > 0 ? '右' : '') || '正面';
    b.style.cssText = 'padding:6px 0;text-align:center';
    b.addEventListener('click', () => {
      setMode('manual');
      const set = { yaw: dx * 30, pitch: dy * 25, roll: 0, bodyX: 0 };
      for (const pr of PARAMS) if (pr.key in set) { target[pr.key] = set[pr.key]; pr.input.value = set[pr.key]; pr.show(); }
      for (const o of grid.children) o.classList.toggle('on', o === b);
    });
    grid.appendChild(b);
  }
  root.appendChild(grid);
  const LIMITS = TUNE.slice(0, 4);   // 左右・上・下・かしげの上限
  buildSliders(root, LIMITS, tune, saveTune);
  const back = document.createElement('button');
  back.id = 'dirback'; back.textContent = '止めるのをやめる'; back.style.marginTop = '6px';
  back.title = '向きを止める前の動かし方（マウスなど）へ戻します';
  back.addEventListener('click', () => setMode(lastLive));
  root.appendChild(back);
  PREF_RESETS.push(() => { for (const t of LIMITS) { tune[t.key] = t.def; t.input.value = t.def; t.show(); } saveTune(); });
}
buildSliders($('#tune'), TUNE.slice(4), tune, saveTune);   // 残りは「キャラを作る人向け」
{
  const b = document.createElement('button');
  b.textContent = '顔の動き・髪の揺れを初期値に戻す（向きの上限も）';
  b.style.marginTop = '6px';
  b.addEventListener('click', () => { for (const t of TUNE) { tune[t.key] = t.def; t.input.value = t.def; t.show(); } saveTune(); });
  $('#tune').appendChild(b);
}
// ---- 口の色と線の太さ（ベクターの口を使うモデルだけ）。値はモデルごとにブラウザへ保存する
if (model.mouthVector && !keyMouth) {   // キーの形の口（描いた絵の口）のモデルでは、効かないので出さない
  const mv = model.mouthVector;
  const mdef = JSON.parse(JSON.stringify(mv));
  // 保存の名前に、モデルの初期値の要約を入れる。モデルの初期値が変わったら、前に保存した色は使わない
  // （前は、ブラウザに残った古い色が、新しい初期値を隠していた）
  let mh = 0; for (const ch of JSON.stringify(mdef)) mh = (mh * 31 + ch.charCodeAt(0)) >>> 0;
  const MKEY = MODEL_NAME + '.mouth.v2.' + mh.toString(36);
  const mouthItems = [
    { label: '線の色', get: () => mv.line, set: (v) => { mv.line = v; } },
    { label: '口の中（上）', get: () => mv.inside[0], set: (v) => { mv.inside[0] = v; } },
    { label: '口の中（下）', get: () => mv.inside[1], set: (v) => { mv.inside[1] = v; } },
    { label: '舌の色', get: () => mv.tongue, set: (v) => { mv.tongue = v; } },
    { label: '歯の色', get: () => mv.teeth, set: (v) => { mv.teeth = v; } },
  ];
  const applySaved = (o) => {
    if (!o) return;
    for (const k of ['line', 'tongue', 'teeth']) if (typeof o[k] === 'string') mv[k] = o[k];
    if (Array.isArray(o.inside) && o.inside.length === 2) mv.inside = [o.inside[0], o.inside[1]];
    for (const k of ['lineWidth', 'teethMax']) if (typeof o[k] === 'number') mv[k] = o[k];
  };
  try { applySaved(JSON.parse(localStorage.getItem(MKEY) || 'null')); } catch (e) { /* 保存が使えない環境では初期値のまま */ }
  const saveMouth = () => { try { localStorage.setItem(MKEY, JSON.stringify(mv)); } catch (e) { /* 同上 */ } };
  const root = uiSection('mouthColor', '口の色と線');
  const inputs = [];
  for (const it of mouthItems) {
    const l = panelRow(it.label, { type: 'color', value: it.get() });
    const inp = l.children[1], val = l.children[2];
    const show = () => { val.textContent = inp.value; };
    inp.addEventListener('input', () => { it.set(inp.value); show(); saveMouth(); });
    show(); inputs.push(() => { inp.value = it.get(); show(); });
    root.appendChild(l);
  }
  for (const sl of [{ key: 'lineWidth', label: '線の太さ', min: 1, max: 12 }, { key: 'teethMax', label: '歯の見える幅', min: 0, max: 30 }]) {
    const l = panelRow(sl.label, { type: 'range', min: sl.min, max: sl.max, step: 0.1, value: mv[sl.key] });
    const inp = l.children[1], val = l.children[2];
    const show = () => { val.textContent = (+inp.value).toFixed(1); };
    inp.addEventListener('input', () => { mv[sl.key] = +inp.value; show(); saveMouth(); });
    show(); inputs.push(() => { inp.value = mv[sl.key]; show(); });
    root.appendChild(l);
  }
  const b = document.createElement('button');
  b.textContent = '口の色と線を初期値に戻す'; b.style.marginTop = '6px';
  b.addEventListener('click', () => { applySaved(mdef); for (const f of inputs) f(); saveMouth(); });
  root.appendChild(b);
}
// ---- 揺れ物（model.json の physics があるモデルだけ）。値はモデルごとにブラウザへ保存する（モデルの初期値が変わったら、前に保存した値は使わない。瞳の動きと同じ）。
// 前は、初期値が変わっても、ブラウザに残った前の値が優先され、モデルを作り直しても、その人の画面では動きが変わらなかった
let physHash = 0; for (const ch of JSON.stringify(PHYS.map((s) => [s.id, s.type, s.def]))) physHash = (physHash * 31 + ch.charCodeAt(0)) >>> 0;
const PHYS_KEY = MODEL_NAME + '.phys.v1.' + physHash.toString(36);
if (PHYS.length) {
  try {
    const saved = JSON.parse(localStorage.getItem(PHYS_KEY) || '{}');
    for (const s of PHYS) for (const sl of PHYS_SLIDERS) { const v = (saved[s.id] || {})[sl.key]; if (typeof v === 'number') s[sl.key] = clamp(v, sl.min, sl.max); }
  } catch (e) { /* 保存が使えない環境では初期値のまま */ }
  for (const s of PHYS) for (const sl of PHYS_SLIDERS) { const v = ((URLSET.phys || {})[s.id] || {})[sl.key]; if (typeof v === 'number' && isFinite(v)) s[sl.key] = clamp(v, sl.min, sl.max); }   // URL の set=
  const physOut = () => { const o = {}; for (const s of PHYS) { o[s.id] = {}; for (const sl of PHYS_SLIDERS) o[s.id][sl.key] = Math.round(s[sl.key] * 100) / 100; } return o; };
  const savePhys = () => { try { localStorage.setItem(PHYS_KEY, JSON.stringify(physOut())); } catch (e) { /* 同上 */ } };
  model.physicsOut = physOut;
  const root = uiSection('physics', `揺れ物（${PHYS.length} 個）`);   // 1 つずつの名前（model.json の physics の label）は、下の各行に出す
  const lists = [];
  for (const s of PHYS) {
    const t = document.createElement('div'); t.textContent = s.label || s.id; t.style.cssText = 'margin-top:6px;color:#cfd3e0';
    root.appendChild(t);
    const list = PHYS_SLIDERS.map((sl) => Object.assign({}, sl));
    buildSliders(root, list, s, savePhys);
    lists.push([s, list]);
  }
  const b = document.createElement('button');
  b.textContent = '揺れ物を初期値に戻す'; b.style.marginTop = '6px';
  b.addEventListener('click', () => { for (const [s, list] of lists) for (const sl of list) { s[sl.key] = s.def[sl.key]; sl.input.value = s[sl.key]; sl.show(); } savePhys(); });
  root.appendChild(b);
}
// ---- 瞳の動き。値はモデルごとにブラウザへ保存する（モデルの初期値が変わったら、前に保存した値は使わない）
{
  let hsh = 0; for (const ch of JSON.stringify(EYE_TUNE.map((t) => t.def))) hsh = (hsh * 31 + ch.charCodeAt(0)) >>> 0;
  const EKEY = MODEL_NAME + '.eye.v1.' + hsh.toString(36);
  try { const saved = JSON.parse(localStorage.getItem(EKEY) || '{}'); for (const t of EYE_TUNE) if (typeof saved[t.key] === 'number') eyeTune[t.key] = clamp(saved[t.key], t.min, t.max); } catch (e) { /* 保存が使えない環境では初期値のまま */ }
  for (const t of EYE_TUNE) if (q.has(t.key)) eyeTune[t.key] = +q.get(t.key);
  for (const t of EYE_TUNE) eyeTune[t.key] = urlNum('eye', t.key, eyeTune[t.key], t.min, t.max);   // URL の set=
  const saveEye = () => { try { localStorage.setItem(EKEY, JSON.stringify(eyeTune)); } catch (e) { /* 同上 */ } };
  const root = uiSection('eye', '瞳の動き（ぷるん・うるみ）');
  const note = document.createElement('div');
  note.textContent = 'まばたきのあと、瞳がぷるんと揺れます。「まばたきさせる」を押すと、すぐに見られます。0 にすると、その動きは無くなります。';
  note.style.cssText = 'color:#9aa0b0;margin-bottom:6px';
  root.appendChild(note);
  const bb = document.createElement('button'); bb.id = 'blinkNow'; bb.textContent = 'まばたきさせる'; bb.style.marginBottom = '6px';
  bb.addEventListener('click', () => { if (mode === 'manual' || mode === 'camera') setMode('mouse'); if (!blink.steps) blink.next = 0; });
  root.appendChild(bb);
  buildSliders(root, EYE_TUNE, eyeTune, saveEye);
  const b = document.createElement('button');
  b.textContent = '瞳の動きを初期値に戻す'; b.style.marginTop = '6px';
  b.addEventListener('click', () => { for (const t of EYE_TUNE) { eyeTune[t.key] = t.def; t.input.value = t.def; t.show(); } saveEye(); });
  root.appendChild(b);
}
// ---- 母音の口の大きさ（好みに合わせる）。母音を選ぶと、その形のまま口が止まり、スライダーで形を決められる
let vowelsOut = null;   // 「OBS 用の URL」に入れる、母音の形（初期値と違う物だけ）
if (model.mouthVector && model.mouthVector.style === 2) {
  const root = $('#vowels');
  root.insertAdjacentHTML('beforeend', '<h3>母音の口の大きさ</h3>');
  const note = document.createElement('div'); note.className = 'hint'; note.style.cssText = 'margin:0 0 6px';
  note.textContent = '母音を押すと、その口の形で止まります。下のスライダーで、声を出したときの、いちばん大きく開いた形を決めてください。もう一度押すと、止めるのをやめます。';
  root.appendChild(note);
  const JA = { a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お' };
  const row = document.createElement('div'); row.className = 'row'; row.id = 'vowelrow'; root.appendChild(row);
  const box = document.createElement('div'); box.style.marginTop = '6px'; root.appendChild(box);
  // キーの形の口では、絵に掛ける足し（KM_SHAPE）のスライダーにする。ベクターの口では、今までどおり VOWEL_SHAPE
  const S_KEYS = keyMouth ? KM_SHAPE_KEYS : SHAPE_KEYS, S_VAL = keyMouth ? KM_SHAPE : VOWEL_SHAPE, S_INIT = keyMouth ? KM_SHAPE_INIT : SHAPE_INIT, S_STORE = keyMouth ? KM_SHAPE_KEY : SHAPE_KEY;
  // ここに出すのは、開き・幅・上下の位置の 3 つ。式で描く口（前の作り方）の残りの項目は、「キャラを作る人向け」に出す
  const P_KEYS = S_KEYS.slice(0, 3), A_KEYS = S_KEYS.slice(3);
  const abox = A_KEYS.length ? uiSection('vowels', '母音の口の形（くわしく）') : null;
  if (abox) { const n2 = document.createElement('div'); n2.className = 'hint'; n2.style.marginTop = '0'; n2.textContent = '「好みに合わせる」の「母音の口の大きさ」で母音を選ぶと、その母音の、残りの項目がここに出ます。'; abox.appendChild(n2); }
  const saveShapes = () => { try { localStorage.setItem(S_STORE, JSON.stringify(S_VAL)); } catch (e) { /* 保存できなくても動作は続ける */ } };
  const shapesOut = () => { const o = {}; for (const v of LS.VOWELS) { o[v] = {}; for (const k of S_KEYS) o[v][k.key] = Math.round(S_VAL[v][k.key] * 100) / 100; } return o; };
  if (keyMouth) model.keyMouthShapesOut = shapesOut; else model.mouthShapesOut = shapesOut;
  vowelsOut = () => { const o = {}; for (const v of LS.VOWELS) for (const k of S_KEYS) if (Math.abs(S_VAL[v][k.key] - S_INIT[v][k.key]) > 1e-6) (o[v] = o[v] || {})[k.key] = Math.round(S_VAL[v][k.key] * 1000) / 1000; return o; };
  const groups = {}, btns = {};
  const pick = (v) => {
    shapeEdit = shapeEdit === v ? '' : v;
    if (!shapeEdit && !micOn) restMouth();
    for (const k of LS.VOWELS) { const on = k === shapeEdit; btns[k].classList.toggle('on', on); groups[k].el.style.display = on ? '' : 'none'; if (groups[k].ael) groups[k].ael.style.display = on ? '' : 'none'; }
  };
  for (const v of LS.VOWELS) {
    const b = document.createElement('button'); b.textContent = JA[v]; b.addEventListener('click', () => pick(v)); row.appendChild(b); btns[v] = b;
    const el = document.createElement('div'); el.style.display = 'none'; box.appendChild(el);
    const list = P_KEYS.map((k) => Object.assign({}, k, keyMouth && k.key !== 'y' ? { fmt: pct } : {}));
    buildSliders(el, list, S_VAL[v], saveShapes);
    let ael = null, alist = [];
    if (abox) { ael = document.createElement('div'); ael.style.display = 'none'; abox.appendChild(ael); alist = A_KEYS.map((k) => Object.assign({}, k)); buildSliders(ael, alist, S_VAL[v], saveShapes); }
    const resetOne = () => { for (const k of list.concat(alist)) { S_VAL[v][k.key] = S_INIT[v][k.key]; k.input.value = S_VAL[v][k.key]; k.show(); } };
    const r = document.createElement('button'); r.textContent = '「' + JA[v] + '」を初期値に戻す'; r.style.marginTop = '4px';
    r.addEventListener('click', () => { resetOne(); saveShapes(); });
    el.appendChild(r);
    groups[v] = { el, ael, resetOne };
  }
  PREF_RESETS.push(() => { for (const v of LS.VOWELS) groups[v].resetOne(); saveShapes(); });
  if (shapeEdit) { const v = shapeEdit; shapeEdit = ''; if (btns[v]) pick(v); }
} else $('#vowels').style.display = 'none';
// ---- マイクの口パク（好みに合わせる）。値はブラウザに保存する（キャラではなく、話す人とマイクに付く値）
{
  const root = $('#p_lip');
  root.insertAdjacentHTML('beforeend', '<h3>マイクの口パク</h3>');
  const LIP_ITEMS = [
    { key: 'gain', label: '口パクの大きさ', min: 0.3, max: 3, def: 1, fmt: pct },
    { key: 'gate', label: '小さい音を無視', min: 0.002, max: 0.06, def: 0.012, fmt: (v) => v.toFixed(3) },
    { key: 'scale', label: '声の高さ', min: 0.85, max: 1.5, def: 1.15 },
  ];
  buildSliders(root, LIP_ITEMS, lipSet, () => LS.saveSettings(lipSet));
  PREF_RESETS.push(() => { for (const k of LIP_ITEMS) { lipSet[k.key] = k.def; k.input.value = k.def; k.show(); } LS.saveSettings(lipSet); });
  { // 実験 33f: マイクの感度（「声と口」の「マイクで口パク」の すぐ下に出す。作者: 「マイクに声を掛けても口の開きが小さい」）。
    // マイクの音そのものを 大きくしてから 計算に回す（1 倍 = 前と同じ）。ブラウザに 保存（話す人とマイクに付く値。上の 3 本と同じ）
    const mrow = $('#mic').closest('.row'), box = document.createElement('div'); box.id = 'micsens'; mrow.after(box);
    const SENS = [{ key: 'sens', label: 'マイクの感度', min: 0.5, max: 8, def: 1, step: 0.1, fmt: (v) => '×' + v.toFixed(1) }];
    if (typeof lipSet.sens !== 'number') lipSet.sens = 1;
    buildSliders(box, SENS, lipSet, () => LS.saveSettings(lipSet));
    const sh = document.createElement('div'); sh.className = 'hint'; sh.textContent = '喋っても 口の開きが小さいときは 上げる（喋ったときに、上の棒が いっぱいまで 伸びるくらいが 目安）'; box.appendChild(sh);
    PREF_RESETS.push(() => { lipSet.sens = 1; SENS[0].input.value = 1; SENS[0].show(); LS.saveSettings(lipSet); });
  }
  const note = document.createElement('div'); note.className = 'hint';
  note.textContent = '口の形が声と合わないときは、「声を覚えさせる」を押して、案内のとおりに「あー」「いー」…と 1 つずつ、のばして言ってください。';
  root.appendChild(note);
  const JA = { a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お' };
  const row = document.createElement('div'); row.className = 'row'; row.style.marginTop = '6px';
  const info = document.createElement('div'); info.id = 'lipinfo'; info.className = 'hint'; info.style.minHeight = '1.5em';
  const showCal = () => { const c = lipSet.centers || {}; info.textContent = '覚えた声: ' + (LS.VOWELS.filter((v) => c[v]).map((v) => JA[v]).join(' ') || 'なし（一般的な値 ×「声の高さ」を使っています）'); };
  // 声を覚えさせる: あ → お を、1 つずつ案内する（押してから言い始めるまでの間を取る）
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  let busy = false;
  const learn = async (list, btn) => {
    if (busy) return;
    busy = true; btn.classList.add('on');
    try {
      if (!lip) { $('#mic').checked = true; await startMic(); }
      if (!lip) { info.textContent = 'マイクを使えませんでした。ブラウザの、マイクの許可を確かめてください。'; return; }
      for (let i = 0; i < list.length; i++) {
        const v = list[i], cnt = list.length > 1 ? '（' + (i + 1) + ' / ' + list.length + '）' : '';
        let r = null;
        for (let k = 0; k < 2 && !r && lip; k++) {
          info.textContent = (k ? '聞き取れませんでした。もう一度、' : '') + '「' + JA[v] + 'ー」と、のばして言ってください…' + cnt;
          await wait(700);
          if (lip) r = await lip.calibrate(v, 1300);
        }
        if (!r) { info.textContent = '「' + JA[v] + '」が聞き取れませんでした。静かな所で、もう一度押してください。'; return; }
      }
      showCal();
    } finally { busy = false; btn.classList.remove('on'); }
  };
  const wiz = document.createElement('button'); wiz.id = 'lipwiz'; wiz.textContent = '声を覚えさせる';
  wiz.title = '「あ」から「お」まで、順に 1 秒ずつ、あなたの声を覚えます';
  wiz.addEventListener('click', () => learn(LS.VOWELS, wiz));
  row.appendChild(wiz);
  const row2 = document.createElement('div'); row2.className = 'row hint'; row2.style.gap = '2px';
  row2.appendChild(document.createTextNode('1 つだけ覚え直す:'));
  for (const v of LS.VOWELS) {
    const b = document.createElement('button'); b.textContent = JA[v]; b.className = 'ghost mini';
    b.title = '「' + JA[v] + '」だけ、覚え直す';
    b.addEventListener('click', () => learn([v], b));
    row2.appendChild(b);
  }
  const clr = document.createElement('button'); clr.textContent = '忘れる'; clr.className = 'ghost';
  clr.addEventListener('click', () => { lipSet.centers = null; LS.saveSettings(lipSet); showCal(); });
  row.appendChild(clr);
  root.appendChild(row); root.appendChild(row2); root.appendChild(info); showCal();
  // 口のデモ（音は出さない）: 「口パクデモ」は、ふだんの画面に置く。「あいうえお」は、母音の口の大きさの所に置く
  const demos = $('#demos');
  const talk = document.createElement('button'); talk.id = 'talkdemo'; talk.textContent = '口パクデモ';
  talk.title = 'せりふの母音どおりに口を動かします（音は出ません）。もう一度押すと止まります';
  const showTalk = () => talk.classList.toggle('on', talkDemo >= 0);
  talk.addEventListener('click', () => { if (talkDemo >= 0) { talkDemo = -1; if (!micOn) restMouth(); } else talkDemo = performance.now() / 1000; showTalk(); });
  demos.appendChild(talk); showTalk();
  const demo = document.createElement('button'); demo.id = 'aiueo'; demo.textContent = 'あいうえお と言わせる';
  demo.title = '「あ・い・う・え・お」を順に 2 回言わせます（音は出ません）';
  demo.addEventListener('click', () => { talkDemo = -1; showTalk(); lipDemo = performance.now() / 1000; });
  const vr = $('#vowelrow');
  if (vr) { demo.className = 'ghost'; vr.appendChild(demo); } else demos.appendChild(demo);
}
// ---- 「好みを全部もとに戻す」（動きの好み・向きの上限・マイクの口パクの 3 本・母音の口の大きさ。覚えた声は、消さない）
{
  const b = document.createElement('button'); b.id = 'prefreset'; b.className = 'wide'; b.textContent = '好みを全部もとに戻す';
  b.title = '動きの好み・向きの上限・マイクの口パク・母音の口の大きさを、このキャラの初期値に戻します（覚えた声は、消しません）';
  b.style.marginTop = '14px';
  b.addEventListener('click', () => { for (const f of PREF_RESETS) f(); });
  $('#p_reset').appendChild(b);
}
// ---- 調整した値を、キャラの設定ファイル（partsgen/chars/<キャラ名>/char.json）へ入れる形で書き出す
// ---- 実験 24: 表情を作る・直す。今 選んでいる表情の、目・瞳・眉の「混ぜ方」を スライダーで 動かして、その値を 書き出す（char.json の faceExprs に 貼る）
{
  const EE = [
    { key: 'eyeMul', label: '目の開き（1 = ふつう・1.2 = 見開く・0 = 閉じる）', min: 0, max: 1.3, def: 1 },
    { key: 'eyeBig', label: '目の大きさ（+0.3 で 1.3 倍）', min: -0.3, max: 0.5, def: 0 },
    { key: 'irisK', label: '瞳の大きさ（−0.9 で 点・+ で 大きく）', min: -0.92, max: 0.6, def: 0 },
    { key: 'lookX', label: '視線 左右（− 画面左 / + 画面右。±2 で 白目の端）', min: -2, max: 2, def: 0 },
    { key: 'lookY', label: '視線 上下（− 上 / + 下）', min: -2, max: 2, def: 0 },
    { key: 'irisSpread', label: '左右の瞳の間（+ 外へ開く / − 寄せる。寄り目・離れ目の直し）', min: -1.5, max: 1.5, def: 0 },
    { key: 'eyeSmile', label: '笑い目', min: 0, max: 1, def: 0 },
    { key: 'eyeTilt', label: '目の傾き（困り − / にらみ +）', min: -1, max: 1, def: 0 },
    { key: 'eyeJito', label: 'ジト目', min: 0, max: 1, def: 0 },
    { key: 'eyeShut', label: 'ぎゅっと閉じる', min: 0, max: 1, def: 0 },
    { key: 'browY', label: '眉の上下', min: -1, max: 1, def: 0 },
    { key: 'browAngle', label: '眉の角度（困り − / 怒り +）', min: -1, max: 1, def: 0 },
    { key: 'browForm', label: '眉の形（山なり +）', min: -1, max: 1, def: 0 },
    { key: 'cheek', label: 'ほほの赤み', min: 0, max: 1, def: 0 },
    { key: 'talkRound', label: '喋るときの口を すぼめる（あ・え → お、い → う）', min: 0, max: 1, def: 0 },
    { key: 'mouthDy', label: '差し替えの口の 上下の位置（+ で下。画素）', min: -80, max: 120, def: 0, step: 1 },
    { key: 'mouthBig', label: '差し替えの口の 大きさ（+0.2 で 1.2 倍）', min: -0.4, max: 0.6, def: 0 },
  ];
  const root = uiSection('exprEdit', '表情を作る・直す（目・瞳・眉の混ぜ方）');
  const note = document.createElement('div');
  note.style.cssText = 'color:#9aa0b0;margin-bottom:6px';
  note.textContent = '表情のボタンを 1 つ選んでから、スライダーを動かすと、その表情の 目・瞳・眉が すぐ変わります（「通常」は 変えられません）。決まったら「この表情の値を書き出す」で 出た文字を 貼ってください。ページを開き直すと、もとの値に戻ります。';
  root.appendChild(note);
  const cur = document.createElement('div'); cur.style.cssText = 'margin-bottom:6px;font-weight:bold'; root.appendChild(cur);
  {   // 実験 26: 演技で 使う顔（表情のボタンには 出していない）も、ここで 選んで 直せるようにする。押すと、その顔のまま 止まる（戻すときは、表情のボタンを 押す）
    const faces = ['大泣き', '仰天', '激怒', '激怒_怒鳴る'].filter((n) => (model.faceExprs || {})[n] && !model.faceExprs[n].eyes);   // ここは、表情の表に 足す所より 前に 走るので、モデルの設定で 見る。目が 古い作り（絵を貼った目）の物は 出さない
    if (faces.length) {
      const row = document.createElement('div'); row.className = 'row'; row.id = 'exprEditFaces'; row.style.marginBottom = '6px';
      const lb = document.createElement('span'); lb.textContent = '演技の顔を 選ぶ: '; lb.style.cssText = 'color:#9aa0b0;align-self:center'; row.appendChild(lb);
      for (const n of faces) { const fb = document.createElement('button'); fb.dataset.face = n; fb.textContent = n; fb.addEventListener('click', () => setExpr(n)); row.appendChild(fb); }
      root.appendChild(row);
    }
  }
  const val = {}; for (const t of EE) val[t.key] = t.def;
  buildSliders(root, EE, val, () => {
    const e = EXPR[exprName]; if (!e || exprName === '通常') return;
    for (const t of EE) if (t.key in e || Math.abs(val[t.key] - t.def) > 1e-6) e[t.key] = val[t.key];
  });
  exprEditSync = () => {
    const e = EXPR[exprName] || {};
    for (const t of EE) { val[t.key] = typeof e[t.key] === 'number' ? e[t.key] : t.def; if (t.input) { t.input.value = val[t.key]; if (t.show) t.show(); } }
    cur.textContent = '今の表情: ' + exprName;
  };
  const b = document.createElement('button'); b.id = 'exprEditOut'; b.textContent = 'この表情の値を書き出す'; b.style.marginTop = '6px';
  let ta = null;
  b.addEventListener('click', () => {
    const e = EXPR[exprName] || {}, fe = (model.faceExprs || {})[exprName] || {}, o = {}, r2 = (v) => Math.round(v * 100) / 100;
    if (fe.eyes) o.eyes = fe.eyes; if (fe.mouth) o.mouth = fe.mouth; if (fe.mouthKeys) o.mouthKeys = fe.mouthKeys; if (fe.mouthTalk) o.mouthTalk = fe.mouthTalk; if (fe.diffs) o.diffs = fe.diffs;
    for (const t of EE) if (typeof e[t.key] === 'number' && Math.abs(e[t.key] - t.def) > 1e-6) o[t.key] = r2(e[t.key]);
    if (e.react) o.react = e.react;
    if (fe.mouthFlat) o.mouthFlat = fe.mouthFlat; if (fe.fast) o.fast = fe.fast; if (fe.hide) o.hide = true;   // 口を 板として写す印・すばやく替える印・ボタンに 出さない印も、そのまま 写す（貼り戻したとき 消えないように）
    if (!ta) { ta = document.createElement('textarea'); ta.readOnly = true; ta.rows = 6; ta.spellcheck = false; ta.style.cssText = 'width:100%;box-sizing:border-box;margin-top:6px;font:11px/1.4 Consolas,monospace;background:#1b1c22;color:#e8e8ea;border:1px solid #474a58;border-radius:6px'; root.appendChild(ta); }
    ta.value = JSON.stringify({ [exprName]: o }, null, 1); ta.select();
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).catch(() => {});
  });
  root.appendChild(b);
}
{
  const root = uiSection('export', '今の調整値を書き出す（初期値にする）');
  const EXPORT_SKIP = new Set(['yaw', 'pitch', 'roll', 'bodyX', 'mouthOpen']);
  const b = document.createElement('button');
  b.textContent = '今の調整値を書き出す';
  // 文字の欄は、押されたときに初めて作る（最初から置くと、ヘッドレス Chrome での撮影が時々固まった）
  let ta = null;
  const makeTa = () => {
    ta = document.createElement('textarea');
    ta.readOnly = true; ta.rows = 9; ta.spellcheck = false; ta.style.cssText = 'width:100%;box-sizing:border-box;margin-top:6px;font:11px/1.4 Consolas,monospace;background:#1b1c22;color:#e8e8ea;border:1px solid #474a58;border-radius:6px';
    root.insertBefore(ta, msg);
  };
  const msg = document.createElement('div'); msg.style.cssText = 'color:#9aa0b0;margin-top:4px';
  b.addEventListener('click', () => {
    const r2 = (v) => Math.round(v * 100) / 100;
    // 口の形・口の幅は、「手で動かす」で決めた値。ほかの動かし方（おまかせ・カメラ）では、動いている最中の値（ほほえみの途中など）を拾わず、今の初期値を出す
    const pv = (k) => r2(mode === 'manual' ? target[k] : P_OF[k].def);
    // 実験 20: 「手で動かす」の値は、顔の向き・体の左右・口の開き（動かし方が そのつど決める物）のほか、全部 書き出す
    const o = { tune: {}, params: {} };
    for (const p of PARAMS) if (!EXPORT_SKIP.has(p.key)) o.params[p.key] = pv(p.key);
    o.view = { cx: Math.round(VIEW.cx), cy: Math.round(VIEW.cy), zoom: r2(1060 / VIEW.half) };
    for (const t of TUNE) o.tune[t.key] = r2(tune[t.key]);
    if (model.mouthVector) o.mouthVector = model.mouthVector;
    if (hairColOn() || model.hairColor) o.hairColor = Object.assign({}, model.hairColor || {}, { hue: Math.round(HAIRC.hue), sat: r2(HAIRC.sat), val: r2(HAIRC.val), hi: r2(HAIRC.hi) });   // 髪の色（実験 27）: 絵のままなら 書かない
    if (LAYERS.some((L) => L.path === '頭/帽子') && !PHYS_BY_LAYER['帽子']) o.hat = { sway: r2(HAT_SWAY) };
    if (model.physicsOut) o.physics_tune = model.physicsOut();
    if (model.mouthShapesOut) o.mouthShapes = model.mouthShapesOut();
    if (model.keyMouthShapesOut) o.keyMouthShapes = model.keyMouthShapesOut();
    o.eyeTune = {}; for (const t of EYE_TUNE) o.eyeTune[t.key] = r2(eyeTune[t.key]);
    if (!ta) makeTa();
    ta.value = JSON.stringify(o, null, 1); ta.select();
    const done = (ok) => { msg.textContent = (ok ? 'コピーしました。' : '下の文字を選んでコピーしてください。') + 'char.json の同じ名前の項目（tune・params・view・mouthVector・hat・physics_tune・mouthShapes・keyMouthShapes・eyeTune）と置き換えて、モデルを書き出し直すと初期値になります。params（目・視線・眉・瞳・ほほ・口の値）は、「手で動かす」で動かしているときは、そのスライダーの今の値、それ以外のときは、今の初期値です（顔の向き・体の左右・口の開きは 入りません）。view は、今の映す範囲です。「動きの好み」の % は、使う人の好みなので、入りません。'; };
    done(false);   // 先に案内を出す（コピーの結果が返ってこない環境がある）
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).then(() => done(true), () => done(false));
  });
  root.appendChild(b); root.appendChild(msg);
}
// ---- 実験 50: 動画の位置（ひょこっ＋動画）。止めた コマを キャラに 薄く 重ねて 見ながら、左右・上下・大きさ・音の 大きさを 合わせる（作者「動画も 位置調整機能が あると 助かる」）。
// 値は ブラウザに 保存（動画の ファイルごと = 動画を 替えたら、古い 保存は 効かない）。配信（OBS）で 効かせるには、「位置を書き出す」で 出た 値を clips/<モデル>/clips.json に 書く
// （OBS の ブラウザソースは、保存の 場所が 別。URL の clip_x=・clip_y=・clip_h=・clip_vol= でも 決められる）
if (CLIP) {
  const root = uiSection('clip', '動画の位置（ひょこっ＋動画）');
  const CKEY = MODEL_NAME + '.clip.v1.' + CLIP.file, B = CLIP.base;
  const sameBase = (b) => !!b && ['x', 'y', 'h', 'vol'].every((k) => b[k] === B[k]);   // 保存した ときの clips.json の 値（直したら、古い 保存は 効かない。コードの 見直し）
  try { const sv = JSON.parse(localStorage.getItem(CKEY) || '{}'); if (sameBase(sv.base)) for (const k of ['x', 'y', 'h', 'vol']) if (typeof (sv.pos || {})[k] === 'number' && !CLIP.url[k]) CLIP.pos[k] = sv.pos[k]; } catch (e) { /* 保存が使えない環境では clips.json の 値のまま */ }
  const saveClip = () => { try { const o = {}; for (const k of ['x', 'y', 'h', 'vol']) if (!CLIP.url[k]) o[k] = CLIP.pos[k]; localStorage.setItem(CKEY, JSON.stringify({ pos: o, base: B })); } catch (e) { /* 保存できなくても 動作は 続ける */ } };   // URL で 決めた 項目は 保存しない
  const hvRun = () => gkRun.on && gkRun.kind === 'hyokov';   // 動画を 流している 演技の 最中は、止めた コマを 出さない（出すと 動画が 止まって 飛び出す。コードの 見直し）。終わったら clipStep が 出す
  const note = document.createElement('div'); note.style.cssText = 'color:#9aa0b0;margin:0 0 6px;font-size:12px';
  note.textContent = '動画: ' + CLIP.file + '（' + (CLIP.key === 'green' ? '緑の背景を抜く' : '背景が透明') + '）。読み込み中…';
  root.appendChild(note);
  const al = document.createElement('label'); al.className = 'chk';
  al.innerHTML = '<input type="checkbox"> 止めて 重ねて 見る（位置合わせ）';
  const ac = al.firstChild; ac.checked = CLIP_ALIGN.on;
  ac.addEventListener('change', () => { CLIP_ALIGN.on = ac.checked; if (hvRun()) return; if (ac.checked) CLIP.still(CLIP_ALIGN.t); else CLIP.stop(); });
  root.appendChild(al);
  const sl = document.createElement('div'); sl.style.marginTop = '4px'; root.appendChild(sl);
  const FR = [{ key: 't', label: '見るコマ（秒）', min: 0, max: 10, step: 0.05, fmt: (v) => v.toFixed(2) }];
  buildSliders(sl, FR, CLIP_ALIGN, () => { if (CLIP_ALIGN.on && !hvRun()) CLIP.still(CLIP_ALIGN.t); });
  const ITEMS = [
    { key: 'x', label: '左右（まん中）', min: Math.round(B.x - 1600), max: Math.round(B.x + 1600), step: 1 },
    { key: 'y', label: '上下（まん中）', min: Math.round(B.y - 1600), max: Math.round(B.y + 1600), step: 1 },
    { key: 'h', label: '大きさ', min: Math.round(B.h * 0.3), max: Math.round(B.h * 3), step: 1, fmt: (v) => Math.round(v / B.h * 100) + '%' },
    { key: 'vol', label: '音の大きさ', min: 0, max: 1, step: 0.01, fmt: pct },
  ];
  buildSliders(sl, ITEMS, CLIP.pos, () => { CLIP.setVol(); saveClip(); });
  CLIP.ok.then(() => {
    const d = CLIP.dur(), inp = FR[0].input;
    inp.max = String(d > 0 ? Math.max(d - 0.02, 0) : 30); FR[0].show();   // 長さが 分からない 動画は 30 秒まで
    note.textContent = '動画: ' + CLIP.file + '（' + (d > 0 ? d.toFixed(1) + ' 秒' : '長さ不明') + '・' + CLIP.video.videoWidth + '×' + CLIP.video.videoHeight + '・' + (CLIP.key === 'green' ? '緑の背景を抜く' : '背景が透明') + '）';
  }, () => { note.textContent = '動画を 読めませんでした: ' + CLIP.file; });
  const row = document.createElement('div'); row.className = 'row'; row.style.marginTop = '6px'; root.appendChild(row);
  const btn = (label, f) => { const b = document.createElement('button'); b.textContent = label; b.addEventListener('click', f); row.appendChild(b); return b; };
  btn('流して見る（演技を出す）', () => gkPlay('hyokov'));
  btn('初期値に戻す', () => { for (const k of ['x', 'y', 'h', 'vol']) CLIP.pos[k] = B[k]; for (const p of ITEMS) { p.input.value = String(CLIP.pos[p.key]); p.show(); } CLIP.setVol(); try { localStorage.removeItem(CKEY); } catch (e) { /* 同上 */ } });
  let ta = null;
  const msg = document.createElement('div'); msg.style.cssText = 'color:#9aa0b0;margin-top:4px';
  btn('位置を書き出す', () => {
    const o = { hyokov: { file: CLIP.file, key: CLIP.key, x: Math.round(CLIP.pos.x), y: Math.round(CLIP.pos.y), h: Math.round(CLIP.pos.h), vol: Math.round(CLIP.pos.vol * 100) / 100, ...(CLIP.end > 0 ? { end: CLIP.end } : {}) } };   // 止める 秒（end）も 一緒に（実験 50d）
    if (!ta) { ta = document.createElement('textarea'); ta.readOnly = true; ta.rows = 3; ta.spellcheck = false; ta.style.cssText = 'width:100%;box-sizing:border-box;margin-top:6px;font:11px/1.4 Consolas,monospace;background:#1b1c22;color:#e8e8ea;border:1px solid #474a58;border-radius:6px'; root.appendChild(ta); root.appendChild(msg); }
    ta.value = JSON.stringify(o); ta.select();
    const done = (ok) => { msg.textContent = (ok ? 'コピーしました。' : '上の文字を選んでコピーしてください。') + 'clips/' + MODEL_NAME + '/clips.json の hyokov に 書くと、配信（OBS）でも この位置になります。'; };
    done(false);
    if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).then(() => done(true), () => done(false));
  });
}
// ---- 表情のボタン。よく使う物を上に並べ、残りは「ほかの表情」に入れる。上の物は、数字キー（1〜9・0）でも切り替えられる
{
  // そのモデルに、要る絵がある表情だけを出す（キャラによって、瞳の差分（ハート・キラキラ・ぐるぐる）などが無いことがある。
  // 差分を使う表情は、その差分が 1 つも無ければ出さない。瞳を描き替える表情は、その瞳の絵が無ければ出さない）
  const haveDiff = new Set(parts.filter((p) => p.diff).map((p) => p.diff));
  const usable = (n) => { const d = EXPR[n].diffs || []; return !d.length || (d.some((x) => haveDiff.has(x)) && d.every((x) => !/ハート|しいたけ|ぐるぐる|うるうる|怒り瞳/.test(x) || haveDiff.has(x))); };
  // 実験 23: 差し替えの目・口を使う表情（model.json の faceExprs = { 名前: { eyes: 目の名前, mouth: 口の名前, browY…, react } }）。
  // 目だけ・口だけも 書ける（目だけなら、口は ふだんの口 = 口パクが 効く）。眉は ふだんの眉を、browY・browAngle・browForm で 合わせる
  for (const nm in (model.faceExprs || {})) {
    const fe = model.faceExprs[nm], d = [];
    if (fe.eyes && byName['顔目_' + fe.eyes]) d.push('顔目_' + fe.eyes);
    if (fe.mouth && byName['顔口_' + fe.mouth]) d.push('顔口_' + fe.mouth);
    for (const x of fe.diffs || []) d.push(x);
    const e = { react: fe.react || 'shock' };
    if (d.length) e.diffs = d;
    for (const k in fe) if (typeof fe[k] === 'number') e[k] = fe[k];
    if (fe.mouthKeys) e.mouth = fe.mouthKeys;
    if (fe.hide) e.hide = true;   // まだ 作者の OK が 出ていない表情は、ボタンに 出さない（URL の exp= では 出せる = 確かめ用）
    EXPR[nm] = e;
  }
  const names = Object.keys(EXPR).filter(usable).filter((n) => !EXPR[n].hide);
  const want = ['通常', 'にこ', '笑顔', '照れ', '怒り', 'びっくり', '困り', 'ウインク'].filter((n) => names.includes(n));
  const favs = want.length >= 5 ? want : names.slice(0, 8);   // その表情が無いモデル（前の作り方）では、先頭から 8 個
  const xr = $('#exprs'), fr = xr.querySelector('.favs'), mr = xr.querySelector('.more');
  const add = (name, root, key) => {
    const b = document.createElement('button');
    b.dataset.name = name; b.textContent = name;
    if (key !== undefined) { const k = document.createElement('kbd'); k.textContent = key; b.appendChild(k); b.title = '数字キー ' + key + ' でも切り替え'; }
    b.addEventListener('click', () => setExpr(name));
    root.appendChild(b);
  };
  favs.forEach((n, i) => add(n, fr, i < 10 ? String((i + 1) % 10) : undefined));
  const rest = names.filter((n) => !favs.includes(n));
  for (const n of rest) add(n, mr);
  const tg = $('#exprtoggle'), OPEN_KEY = 'keshin2d.ui.exprs.v1';
  let open = false;
  try { open = localStorage.getItem(OPEN_KEY) === '1'; } catch (e) { /* 保存が使えない環境では閉じたまま */ }
  const show = () => { xr.classList.toggle('open', open); tg.textContent = open ? '▾ ほかの表情を閉じる' : '▸ ほかの表情（' + rest.length + '）'; };
  tg.addEventListener('click', () => { open = !open; try { localStorage.setItem(OPEN_KEY, open ? '1' : '0'); } catch (e) { /* 同上 */ } show(); });
  if (!rest.length) tg.parentElement.style.display = 'none';
  show();
}
{ const nm = $('#modelname'); if (nm) nm.textContent = MODEL_NAME; }
// モデルを選ぶ欄。models/index.json（{"models": [{"name": フォルダ名, "label": 表示名}, …]}）に 2 体以上あれば、名前の表示の代わりに出す。
// tools/serve.py は、この一覧に、models/ の中にあるほかのモデル（自分で作った物）を足して返す。一覧が無い・読めないときは、名前の表示だけ。
fetch('models/index.json').then((r) => (r.ok ? r.json() : null)).then((j) => {
  const sel = $('#modelsel'), nm = $('#modelname');
  const list = (j && Array.isArray(j.models) ? j.models : []).filter((m) => m && /^[A-Za-z0-9_\-]+$/.test(m.name || ''));
  if (!sel || !list.length) return;
  if (!list.some((m) => m.name === MODEL_NAME)) list.push({ name: MODEL_NAME });   // 一覧に無いモデルを開いているときも、選ばれた状態で出す
  if (list.length < 2) return;
  for (const m of list) { const o = document.createElement('option'); o.value = m.name; o.textContent = m.label || m.name; o.title = m.name; sel.appendChild(o); }
  sel.value = MODEL_NAME; sel.hidden = false; if (nm) nm.hidden = true;
  // 選んだら、そのモデルで開き直す。配置・表情・調整の指定は、モデルごとの物なので引き継がない（髪の表示と背景だけ引き継ぐ）
  sel.addEventListener('change', () => { const p = new URLSearchParams(); p.set('model', sel.value); for (const k of ['hair', 'bg']) if (q.has(k)) p.set(k, q.get(k)); location.search = p.toString(); });
}).catch(() => { /* 一覧が無ければ、名前の表示だけ */ });
// 「マウス」を押したら、表情も通常に戻す（いつでも、最初の状態へ戻れるように）
for (const b of document.querySelectorAll('#modes button')) b.addEventListener('click', () => { if (b.dataset.mode === 'mouse') setExpr('通常'); setMode(b.dataset.mode); });
$('#mic').addEventListener('change', (e) => { if (e.target.checked) startMic(); else stopMic(); });
{ // マイクの音の大きさと、いま聞こえている母音（ふだんの画面）
  const bar = $('#micmeter i'), vw = $('#micvowel'), JA = { a: 'あ', i: 'い', u: 'う', e: 'え', o: 'お' };
  let last = '';
  setInterval(() => {
    const w = micOn ? Math.round(100 * clamp(Math.sqrt(lipNow.vol) * 1.8, 0, 1)) + '%' : '0';
    if (w !== last) { bar.style.width = w; last = w; }
    const t = micOn ? (JA[lipNow.top] || '') : '';
    if (vw.textContent !== t) vw.textContent = t;
  }, 80);
}
$('#mirror').addEventListener('change', (e) => { mirror = e.target.checked; });
const BGS = ['room', 'dark', 'white', 'green', 'transparent'];
const setBg = (v) => {
  if (!BGS.includes(v)) return;
  document.body.className = document.body.className.replace(/bg-\w+/, 'bg-' + v);
  for (const b of document.querySelectorAll('#bgs button')) b.classList.toggle('on', b.dataset.bg === v);
};
for (const b of document.querySelectorAll('#bgs button')) b.addEventListener('click', () => setBg(b.dataset.bg));
setBg('room');
// パネルを隠す・出す。隠したあとは、マウスを動かすと、隅に「出す」ボタンが出る（URL の ui=0 で開いたときは、出さない = 配信の画面に写らない）
const toggleUi = () => document.body.classList.toggle('noui');
$('#hide').addEventListener('click', toggleUi);
$('#showui').addEventListener('click', toggleUi);
{
  let t = 0;
  addEventListener('mousemove', () => {
    if (!document.body.classList.contains('noui')) return;
    document.body.classList.add('peek'); clearTimeout(t);
    t = setTimeout(() => document.body.classList.remove('peek'), 2500);
  });
}
// ---- 実験 44: 合図の入口（URL の cue=1。tools/serve.py の /events を 聞き続ける。送る側は /cue?c=<合図>・操作用のページ remote.html）----
// 合図: hand:<名前>・act:<名前>（yami・tere・doya・hyoko・hyokov・naki・gyoten・gekido。hyokov を 動画の 最中に もう 一度 = 動画を 切って 飛び出す）・expr:<表情の名前>・sing:on|off|toggle・tap・bpm:<40〜240>
// キー・ボタンと 同じ関数を 呼ぶ（その演技の顔が 無いモデルでは 出さない・手と 演技の 決まり = キーと同じ。実験 49 で ACT_OK は gkPlay の 決まり actCan へ 移した）。window.__cue('hand:wave') でも 試せる
function runCue(c) {
  const i = c.indexOf(':'), kind = i < 0 ? c : c.slice(0, i), arg = i < 0 ? '' : c.slice(i + 1);
  if (kind === 'hand') return handPlay(arg);
  if (kind === 'act') return has0(GK_KINDS, arg) ? gkPlay(arg) : false;   // 実験 49: 出なかったときは false（前は 演技の 途中でも true を 返していた）
  if (kind === 'expr') { if (!EXPR[arg]) return false; setExpr(arg); return true; }
  if (kind === 'chibi') return TWIN ? (arg === 'on' || arg === '1' ? TWIN.set(true) : arg === 'off' || arg === '0' ? TWIN.set(false) : TWIN.toggle()) : false;   // 実験 51
  if (kind === 'sing') return singSet(arg || 'toggle');
  if (kind === 'tap') { singTap(); return true; }
  if (kind === 'bpm') { const v = +arg; if (v >= 40 && v <= 240) { SING.bpm = v; return true; } return false; }
  return false;
}
window.__cue = runCue;
// 実験 52: 親（変身の もとの ページ）が 聞く。今 出せるか・手や 演技の 最中か・歌っているか
window.__can = (kind, name) => (kind === 'act' ? actPress(name) : kind === 'hand' ? (HANDS ? (name === 'mic' ? SING.on || HANDS.canHold('mic') : HANDS.canPlay(name)) : false) : false);
window.__busy = () => gkRun.on || SING.on || !!(HANDS && HANDS.inUse());
window.__singing = () => SING.on;
if (q.get('cue') === '1' && typeof EventSource !== 'undefined') {
  const es = new EventSource('events');   // つながらないときは、ブラウザが 2 秒ごとに つなぎ直す（サーバーが retry を送る）
  es.onmessage = (e) => { try { runCue(String(e.data || '')); } catch (err) { console.warn('合図を 出せませんでした:', e.data, err); } };
}
addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.altKey || e.metaKey) return;
  const el = e.target || {}, tag = el.tagName || '';
  if (tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && el.type !== 'range' && el.type !== 'checkbox')) return;   // 文字を打つ欄では、効かせない
  if (e.key === 'h' || e.key === 'H') { toggleUi(); return; }
  if (TWIN && (e.key === 'o' || e.key === 'O')) { if (!e.repeat) TWIN.toggle(); return; }   // 実験 51: チビキャラに 変身・もとに戻る
  if (e.key === 'l' || e.key === 'L') { gkPlay('yami'); return; }   // ガチ恋距離
  if (e.key === 'd' || e.key === 'D') { gkPlay('doya'); return; }   // 決め演技: ドヤ
  if (e.key === 'k' || e.key === 'K') { gkPlay('hyoko'); return; }  // 決め演技: ひょこっ
  if ((e.key === 'v' || e.key === 'V') && CLIP) { if (!e.repeat) gkPlay('hyokov'); return; }  // 演技: ひょこっ＋動画（実験 50）。押しっぱなしの くり返しでは、動画を 切らない
  if ((e.key === 'n' || e.key === 'N') && EXPR['大泣き']) { gkPlay('naki'); return; }  // 演技: 大泣き
  if ((e.key === 'e' || e.key === 'E') && EXPR['仰天'] && EXPR['仰天'].irisK) { gkPlay('gyoten'); return; }  // 演技: 仰天（えーっ!?）
  if ((e.key === 'a' || e.key === 'A') && EXPR['激怒_怒鳴る']) { gkPlay('gekido'); return; }  // 演技: 激怒
  if (HANDS && (e.key === 's' || e.key === 'S')) { if (!e.repeat) singSet('toggle'); return; }   // 実験 47b: 押しっぱなしの くり返しでは 切り替えない   // 実験 43: マイクで歌う
  if (SING.on && e.key === ' ') { e.preventDefault(); singTap(); return; }   // 歌っている間: 拍を 合わせる
  if (HANDS) { const hk = HAND_KEYS[e.key.toLowerCase()]; if (hk) { handPlay(hk); return; } }   // 手のギミック（キーは HAND_KEYS）
  if (/^[0-9]$/.test(e.key)) { const b = document.querySelectorAll('#exprs .favs button')[(+e.key + 9) % 10]; if (b) setExpr(b.dataset.name); }   // 1〜9・0 = 上に並んだ表情
});
// ---- OBS 用の URL: 今の配置・動かし方と、調整した値（キャラの初期値と違う物だけ）を入れた URL を作る。
// 調整した値はブラウザに覚えるだけなので、OBS のブラウザソース（別の保存場所）には、そのままでは引き継がれない
$('#obsurl').addEventListener('click', () => {
  const r3 = (v) => Math.round(v * 1000) / 1000;
  const set = {};
  const put = (g, k, v) => { (set[g] = set[g] || {})[k] = r3(v); };
  for (const u of USER_ITEMS) if (Math.abs(USER[u.key] - u.def) > 1e-6) put('user', u.key, USER[u.key]);
  for (const t of TUNE) if (Math.abs(tune[t.key] - t.def) > 1e-6) put('tune', t.key, tune[t.key]);
  for (const t of EYE_TUNE) if (Math.abs(eyeTune[t.key] - t.def) > 1e-6) put('eye', t.key, eyeTune[t.key]);
  for (const s of PHYS) for (const sl of PHYS_SLIDERS) if (Math.abs(s[sl.key] - s.def[sl.key]) > 1e-6) { set.phys = set.phys || {}; (set.phys[s.id] = set.phys[s.id] || {})[sl.key] = r3(s[sl.key]); }
  for (const ph of PHYS) if (Math.abs(ph.ug - 1) > 1e-6) put('uphys', ph.id, ph.ug);
  for (const u of HAIR_ITEMS) if (Math.abs(HAIRC[u.key] - u.def) > 1e-6) put('hair', u.key, HAIRC[u.key]);   // 髪の色（実験 27）
  if (vowelsOut) { const vo = vowelsOut(); if (Object.keys(vo).length) set.vowels = vo; }
  const p = new URLSearchParams();
  p.set('model', MODEL_NAME); p.set('ui', '0'); p.set('bg', 'transparent');
  if (!showHair) p.set('hair', '0');
  if (mode === 'camera' || mode === 'demo') p.set('mode', mode);
  p.set('cx', Math.round(VIEW.cx)); p.set('cy', Math.round(VIEW.cy)); p.set('zoom', r3(1060 / VIEW.half));
  if (q.get('cue') === '1') p.set('cue', '1');   // 実験 44: 合図の入口（今の画面が 聞いていれば、OBS の画面も 聞く）
  if (Object.keys(set).length) p.set('set', JSON.stringify(set));
  const url = location.origin + location.pathname + '?' + p.toString();
  const msg = $('#obsmsg');
  let box = $('#obsbox');
  if (!box) {   // 文字の欄は、押されたときに初めて作る（最初から置くと、ヘッドレス Chrome での撮影が時々固まった）
    box = document.createElement('input'); box.id = 'obsbox'; box.type = 'text'; box.readOnly = true; box.spellcheck = false;
    box.style.cssText = 'width:100%;box-sizing:border-box;margin-top:6px;font:11px/1.4 Consolas,monospace;background:#1b1c22;color:#e8e8ea;border:1px solid #474a58;border-radius:6px;padding:4px 6px';
    msg.parentElement.insertBefore(box, msg);
  }
  box.value = url; box.select();
  const tail = 'OBS の「ブラウザ」ソースの URL に貼ってください。起動した黒い窓（サーバー）は、開いたままにします。調整を変えたら、もう一度コピーして貼り直します（マイクの声の覚えは、URL には入りません）。';
  const done = (ok) => { msg.textContent = (ok ? 'コピーしました。' : '上の文字を選んでコピーしてください。') + tail; };
  done(false);   // 先に案内を出す（コピーの結果が返ってこない環境がある）
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(() => done(true), () => done(false));
});

// URL で初期状態を指定できる。例: ?bg=transparent&ui=0&mode=camera / ?yaw=20&eyeR=0.3&exp=笑顔
if (q.get('bg')) setBg(q.get('bg'));
if (q.get('ui') === '0') document.body.classList.add('noui', 'pure');
let fixed = false;
for (const p of PARAMS) {
  if (q.has(p.key)) { target[p.key] = cur[p.key] = clamp(+q.get(p.key), p.min, p.max); fixed = true; }
}
for (const t of TUNE) if (q.has(t.key)) tune[t.key] = +q.get(t.key);
if (q.has('exp')) { fixed = true; }
setMode(fixed ? 'manual' : mode);
setExpr(q.get('exp') || '通常');
if (fixed) {   // 固定表示のときは、表情を最初から掛けきった状態にする（確認用の撮影で使う）
  const e = EXPR[exprName];
  for (const k of EX_KEYS) ex[k] = e[k] || 0;
  ex.eyeMul = e.eyeMul ?? 1; ex.mouthWidth = e.mouthWidth ?? 1; ex.eyeMulR = e.eyeMulR ?? 1; ex.eyeMulL = e.eyeMulL ?? 1;
  for (const d of e.diffs || []) diffW[d] = 1;
}

// ---- 実験 18-1: 顔を向ける動きの質（tune.turnQ。マウスのときだけ。カメラ・おまかせ・手動には 掛けない）----
// 左右・上下・かしげを、ばねで追う（動き出しは 速さ 0 から = なだらか。止まりぎわは 少しだけ行きすぎて 1 回で落ち着く）。
// 大きく・速く 左右へ振る間だけ、頭が 少し沈む（弧を通る。小さな動きでは 沈まない）。値は URL の tq_f=・tq_d=・tq_arc= で試せる
const TQ = { f: 2.5, d: 0.8, arc: 3.4, v0: 45, v1: 230, tau: 0.07 };
for (const k of Object.keys(TQ)) if (q.has('tq_' + k)) TQ[k] = +q.get('tq_' + k);
const tq = { v: { yaw: 0, pitch: 0, roll: 0 }, arc: 0 };
function tqStep(key, dt, lo, hi) {
  const K = Math.min(tune.turnQ, 1), om = TAU * TQ.f, d = 1 - (1 - TQ.d) * K;
  const n = Math.max(1, Math.ceil(dt / 0.008)), h = dt / n;
  let x = cur[key], v = tq.v[key];
  for (let i = 0; i < n; i++) { v += (om * om * (target[key] - x) - 2 * d * om * v) * h; x += v * h; }
  if (x < lo) { x = lo; v = Math.max(v, 0); } else if (x > hi) { x = hi; v = Math.min(v, 0); }
  cur[key] = x; tq.v[key] = v;
}
// ---- メインループ ----------------------------------------------------------
function step(time, dt) {
  updateTargets(time);
  const tqOn = tune.turnQ > 0 && mode === 'mouse' && dt > 1e-5;
  if (tqOn) tq.arc += (-TQ.arc * tune.turnQ * sstep(TQ.v0, TQ.v1, Math.abs(tq.v.yaw)) - tq.arc) * (1 - Math.exp(-dt / TQ.tau));
  else { tq.v.yaw = tq.v.pitch = tq.v.roll = 0; tq.arc = 0; }
  for (const p of PARAMS) {
    if (GAZE_SPRING[p.key]) gazeStep(GAZE_SPRING[p.key], p.key, dt);
    else if (tqOn && tq.v[p.key] !== undefined) tqStep(p.key, dt, p.min, p.max);
    else cur[p.key] += (target[p.key] - cur[p.key]) * (1 - Math.exp(-dt * p.k));
    if (mode !== 'manual' && p.input && (!secManual || secManual.classList.contains('open'))) { p.input.value = cur[p.key]; p.show(); }   // 閉じている間は、スライダーを書き換えない
  }
  // 表情はなめらかに切り替える
  nowT = time;
  lifeStep(time, dt);   // 生きている感（tune.life。0 なら何もしない）
  const e = EXPR[exprName], kx = 1 - Math.exp(-dt * 11), xl = tune.exprLive,
    tEx = (time - exprT0) / 1000;
  if (xl <= 0) for (const k of EX_KEYS) ex[k] += ((e[k] || 0) - ex[k]) * kx;
  else {
    const nS = Math.max(1, Math.ceil(dt / 0.008)), hS = dt / nS, x1 = Math.min(xl, 1);
    for (const k of EX_KEYS) {
      const D = e.fast && EX_FAST_KEYS[k] ? EX_FAST : EX_DYN[k] || EX_DYN.mouthOpen, tg = tEx < D.t * x1 ? (exFrom[k] ?? (e[k] || 0)) : (e[k] || 0);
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
  const hideSwap = xl > 0 && mode !== 'manual' && tEx < 0.4 && !!blink.steps;
  const on = new Set(((hideSwap && tEx < 0.075 ? EXPR[exprPrev] : e).diffs) || []);
  const kd = hideSwap ? 1 - Math.exp(-dt * 40) : kx;
  const kPlate = 1;   // 差し替えの顔は、1 コマで ぱっと 替える（混ぜると、2 つの顔が 重なった絵が 1 コマ 見える）
  for (const p of parts) if (p.diff) diffW[p.diff] = (diffW[p.diff] || 0) + ((on.has(p.diff) ? 1 : 0) - (diffW[p.diff] || 0)) * (p.plate ? kPlate : kd);
  resize();
  render(time, dt);
}
// ---- 実験 51: チビキャラに 変身（モード）。model.json の twin = { "model": "<名前>" } が あるときだけ（無ければ 何もしない = 前と同じ）。URL の twin=0 で なし・chibi=1 で チビから 始める
// 親は、子（重ねた ページ）が 読む 値を window.__twin に 置く。子は、着いた ときに アホ毛などを 1 回 はずませる（__twinKick）
if (TWP) window.__twinKick = () => { lifeKick(2.2); };
else if (model.twin && model.twin.model && q.get('twin') !== '0') {
  const feed = window.__twin = { mouse, target, kmVow, lipNow, VIEW, VIEW_BASE, HAIRC, P_OF, show: false, get mode() { return mode; }, get expr() { return exprName; } };
  TWIN = (await import('./twin.js?v=' + JS_V)).setupTwin({
    name: String(model.twin.model).replace(/[^A-Za-z0-9_\-]/g, ''), q, view, feed,
    busy: () => gkRun.on || SING.on || !!(HANDS && HANDS.inUse()) || !!kidCall('__busy'),   // 実験 52: チビが 手・演技の 最中も、変身しない
    setSkip: (v) => { skipDraw = v; }, anchor: document.getElementById('acts') || document.getElementById('hands'),
    onArrive: () => { lifeKick(1.6); },
    after: HANDS ? HANDS.loaded : null,
  });
  window.__twinCtl = TWIN;
}
let last = performance.now();
function frame(time) {
  if (TWP && !TWP.show) { last = time; requestAnimationFrame(frame); return; }   // 実験 51: チビの 側は、見えていない 間は 何もしない
  const dt = clamp((time - last) / 1000, 0.001, 0.1);
  last = time;
  step(time, dt);
  requestAnimationFrame(frame);
}
status('');
setMode(fixed ? 'manual' : mode);
// 確認用: ?dir=0〜8 で方向ボタンを押した状態から始める
if (q.has('dir')) { const d = document.querySelectorAll('#dirs button')[+q.get('dir')]; if (d) d.click(); }
if (q.has('sim')) {
  // 確認用: ?mode=demo&sim=7.5 のように指定すると、その秒数ぶんを一気に進めた瞬間の絵で止まる
  // （mx / my でマウス位置も指定できる）
  if (q.has('mx')) mouse.x = +q.get('mx');
  if (q.has('my')) mouse.y = +q.get('my');
  const n = Math.round(+q.get('sim') * 60);
  const hold = () => { render(n * 1000 / 60, 1e-6); requestAnimationFrame(hold); };
  requestAnimationFrame(() => { for (let i = 1; i <= n; i++) { skipDraw = i < n; step(i * 1000 / 60, 1 / 60); } hold(); });
} else requestAnimationFrame(frame);
// 確認の道具（撮影・検査）が見る合図は、手の絵までそろってから立てる（キャラの表示と操作は、それを待たずに始まっている）
if (HANDS) HANDS.loaded.then(() => { window.__ready = true; }); else window.__ready = true;
window.__state = () => ({ mode, expr: exprName, yaw: cur.yaw, pitch: cur.pitch, user: Object.assign({}, USER), handsShown: gkHands,   // 確認の道具（uicheck.mjs）が読む。handsShown（実験 49）: 今 手を 描くか（ひょこっ で 隠れている間は false）
  hair: { hue: HAIRC.hue, sat: HAIRC.sat, val: HAIRC.val, hi: HAIRC.hi, base: HAIRC.base, line: HAIRC.line, light: HAIRC.light },   // 髪の色（実験 27）と、絵から 測った 地の色・線とハイライトの 見分けの 明るさ
  // 生きている感の確かめ用（livecap.mjs --probe → lifestat.py）: 実際に描いた、頭の向き・目の開き・口の横曲げと、声の大きさ
  life: { on: life.on, yaw: F.yaw, pitch: F.pitch, roll: F.roll, eyeR: F.eyeR, eyeL: F.eyeL, skew: F.mouthSkew, smile: F.eyeSmile, brow: F.browY, env: life.env, vol: kmVow.vol, pk: plateTalk.k, po: plateTalk.open, by: life.by,
    gx: F.gazeX, gy: F.gazeY, iris: F.irisSize, tilt: F.eyeTilt, breath: body.breath, browR: browAdd.R, browL: browAdd.L, color: life.color, flat: life.flat, lean: leanS, turn: body.turn / DEG, shL: body.shL, shR: body.shR, sq: pose.hsy, eyePop: eyes.R.group.pop || 1, mouthPop: mouth.group.pop || 1, irisK: toonIris, fx: TOON.count(),
    lt: lipNow.top, mo: keyMouth ? keyMouth.openAmt : 0, kw: keyMouth ? Object.fromEntries(['a', 'i', 'u', 'e', 'o'].map((v) => [v, keyMouth.W[v] || 0])) : null, sqR: eyes.R.sq || 0, sqL: eyes.L.sq || 0, mq: life.mq, mqk: life.mqKey,
    i3dG: I3D.g, i3dU: I3D.use ? 1 : 0, gaG: I3D.ga, i3dIn: eyes.R.i3d ? eyes.R.i3d[0] : 0, i3dHl: eyes.R.i3d ? eyes.R.i3d[2] : 0,
    pt0R: eyes.R.jig.t0, pt0L: eyes.L.jig.t0, puR: eyes.R.jig.py, puL: eyes.L.jig.py } });   // 実験 53c: 瞳のぷるんの 合図の時刻（秒）と、今の 縦の ふくらみ（確かめ用）   // 実験 38   // 実験 33: 口パクの確かめ用（いま いちばん強い母音・口の開き・母音のキーの重み）
// 揺れ物の今の状態（確認の道具 livecap.mjs --probe が読む。何回揺れて、何秒で止まるかを、数字で見るため）。J は、固い板（frame）の一次の変換
window.__param = (k, v) => { if (P_OF[k]) target[k] = clamp(+v, P_OF[k].min, P_OF[k].max); };   // 実験 34: 確認の道具（livecap.mjs の台本の eval）から「手で動かす」の値を 1 つ入れる（例: __param('squintR', 0.3)）。ふだんは 使わない
window.__hands = () => (HANDS ? HANDS.state() : null);   // 手のギミックの今の状態（確認の道具が読む）
const swayName = (g) => Object.keys(CLUMP_SWAY).find((k) => CLUMP_SWAY[k] === g) || Object.keys(SWAY).find((k) => SWAY[k] === g) || '?';
window.__phys = () => PHYS.map((s) => ({ id: s.id, phi: s.phi, phi2: s.phi2, by: s.by, J: s.frameObj ? Array.from(s.frameObj.J) : null }))
  .concat(q.get('probeHair') === '1' ? SWAY_INST.map((s, i) => ({ id: 'hair_' + swayName(s.g) + '_' + i, phi: s.phi, phi2: s.phi2, by: s.by, J: null })) : []);   // probeHair=1: 髪のばねも出す（遅れの階段を測る用）

// ---- 計測用（?probe=1）: 今の姿勢で、頭の輪郭・あご先・瞳が画面のどこへ行くかをページのタイトルに書き出す。
// 顔のパーツの位置関係を、姿勢ごとに数字で比べるためのもの（読むのは partsgen/tools/ref/probe.mjs。奥の目と輪郭は eyeedge.py）
if (q.has('probe')) {
  setTimeout(() => {
    const o = [0, 0], Rr = model.curves.face.R, pts = [];
    for (let i = 0; i < Rr.length; i += 4) {
      const y = FACE_TOP + i;
      surfMap(SKIN, HX - Rr[i], y, o); const xl = o[0], yl = o[1];
      surfMap(SKIN, HX + Rr[i], y, o);
      pts.push([xl, yl, o[0], o[1]]);
    }
    surfMap(SKIN, HX, FACE_TOP, o); const top = [o[0], o[1]];
    surfMap(SKIN, HX, FACE_TOP + Rr.length - 1, o); const chin = [o[0], o[1]];
    const e = {};
    for (const k of ['R', 'L']) { eyes[k].group.apply(eyes[k].cx, eyes[k].cy, o); e[k] = [o[0], o[1]]; }
    // 鼻と口（基準点と、口の左右の端）。目・あご先との位置関係を、数字で比べるため
    const mg = mouth.group, mc = model.curves.mouth;
    nose.apply(nose.ax, nose.ay, o); const nz = [o[0], o[1]];
    mg.apply(mg.ax, mg.ay, o); const mo = [o[0], o[1]];
    mg.apply(mc.xa, mg.ay, o); const mL = [o[0], o[1]];
    mg.apply(mc.xb, mg.ay, o); const mR = [o[0], o[1]];
    document.title = 'PROBE' + JSON.stringify({ top, chin, e, pts, nose: nz, mouth: mo, mouthL: mL, mouthR: mR, R0, HX });
  }, 1500);
}
