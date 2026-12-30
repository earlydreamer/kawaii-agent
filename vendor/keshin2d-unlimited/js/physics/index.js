// 揺れ物（model.json の physics）。種類ごとの式は js/physics/<種類>.js、ふつうのばねは common.js（リファクタリング B3。前は js/physics.js 1 つで、種類を if で分けていた）。
// env: avatar.js の値と関数（DEG・HX・SHELL・SKIN・USER・MSC（motionScale の倍率）・body・bodyT・byName・clamp・forcedSway・hairPose・headPose・lerp・makeFrame・model・pinFrame・pose・q・sstep・surfMap）、そのときの値（getter）: exprName・headVX・idle・pin
// 種類のファイルは、このファイルと同じ印（?v=）を付けて読む（印が無いと、ブラウザが前の版をしまったまま使うことがある）
const V_ = new URL(import.meta.url).searchParams.get('v') || '';
const TYPES = {};
for (const t of ['jelly', 'cloth', 'pendulum', 'rigid', 'sprout', 'skirt', 'arm', 'tail']) TYPES[t] = (await import('./' + t + '.js?v=' + V_)).default;
const { stepSpring } = await import('./common.js?v=' + V_);
export { TYPES };   // 単体の確かめ（partsgen/tools/physics_check.mjs）が読む
export function setupPhysics(env) {
  const { DEG, HX, SHELL, SKIN, USER, MSC, body, bodyT, byName, clamp, forcedSway, hairPose, headPose, lerp, makeFrame, model, pinFrame, pose, q, sstep, surfMap } = env;
  // ---- 揺れ物（model.json の physics）------------------------------------------
  // 髪のほかに揺らしたい物（帽子、髪飾りの鎖、胸のリボンなど）を、キャラごとの設定で指定する。エンジンはキャラを知らない。
  //   id・label   操作パネル（「飾りごとに決める」「揺れ物」）と書き出しで使う名前。label は、使う人が読んで分かる言葉にする
  //   layers      動かすレイヤーの名前（複数可。最初の 1 枚の箱を、支点と長さの基準にする）
  //   attach      何に付いているか。'hat' 頭（帽子と同じ動き）/ 'pin' 頭（髪飾りと同じ。向きで曲げない）/ 'body' 体
  //   type        'tail'     ふさふさした長いしっぽ（3 段のばねで S 字に波打つ。physics/tail.js の説明）
  //               'jelly'    ぷるんと弾む。支点より上は伸び縮みしながら遅れて揺れ、支点より下（ふち）はさらに遅れて波打つ
  //               'cloth'    布のようにしなる（支点から先へ行くほど大きく、遅れて揺れる）
  //               'pendulum' 長さを保って吊り下がる（絵を伸ばさず、弧を描いて曲がる。かしげると真下へ垂れる）
  //               'sprout'   根元（支点）から上へ伸びる毛（アホ毛・立った毛束）。根元は動かさず、根元のまわりに、重さのある毛束として揺れる:
  //                          根元で phi、根元から遠い所ほど phi2（少し遅れて、少し行きすぎる）だけ回す。輪・巻いた毛の形は、つぶさない。
  //                          上下に動くと、少し縮んで太り、伸びて細る（squash）。frame（"follow": "auto"）と組にして、根元を、生えている所の房に乗せる
  //   pivot       支点。基準の箱の中での割合 [x, y]（左上が 0,0）。len: 支点から先の長さ（箱の高さに対する割合。省略で箱の下端まで）
  //   parent      別の揺れ物の id。その揺れ物の変形に乗る（傘のふちに付いた垂れ、など）
  //   gain 大きさ / k 速さ（ばね）/ c 止まりやすさ（減衰）/ grav かしげたとき垂れる量 / tip 先の行きすぎ / squash 伸び縮み / pulse 待機中の脈動
  //   expr        表情ごとの向き {"表情の名前": 角度（度。＋で、画面で時計回り）}（書かなければ前と同じ）。その表情の間、止まる向きを、この角度だけずらす
  //               （ケモ耳: 困ると外へ寝かせ、驚くと立てる）。切り替わりは、ばねが運ぶので、ぴょこんと弾んで向きが変わる
  //   k2・c2      先（phi2）のばねの速さ・止まりやすさ。根元の k・c に掛ける倍率（書かなければ前と同じ: sprout 1.8・1.3、ほか 0.55・0.45）
  //   twitch      ときどき、ぴくっと動く {"every": [最短, 最長]（秒）, "kick": 速さ（ラジアン毎秒。＋で時計回り）, "n": 回数（省略 1）, "gap": 間（秒。省略 0.13）}
  //               （書かなければ前と同じ）。待機中（手で止めていないとき）だけ。速さを足すだけで、あとは、ばねが戻す
  //   wag         いつも、ゆっくり左右に振る {"deg": 振れ幅（度。止まる向きを振る量）, "period": 1 往復の秒（省略 1.8）}（書かなければ前と同じ）。
  //               犬のしっぽ。止まる向きを波で動かすだけなので、根元はばねで少し遅れ、先（phi2）は、さらに遅れて、ふわっと大きく追う。
  //               速さの違う 2 つの波を重ねて、同じ振り方のくり返しに見えないようにする。大きさは、使う人の「揺れ」の好みに合わせる
  // 種類ごとの初期値（前の PHYS_DEF）は、種類のファイルの def
  const PHYS_DEF = {};
  for (const t in TYPES) PHYS_DEF[t] = TYPES[t].def;
  // 種類のファイルに渡す、共有の値と関数（sway(): 好みの「揺れ」× キャラの倍率。pulse・bodyVX は、毎コマ、下の stepPhys が入れる）
  const C = { DEG, HX, clamp, lerp, sstep, body, env, sway: () => USER.sway * MSC.sway, pulse: 0, bodyVX: 0, onB: (s) => (s.attach || TYPES[s.type].attach) === 'body' };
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
    // spec.anchorY・lenPx（モデルの座標。書かなければ pivot・len）: スカートから分けた下の部分（ペチコート）を、スカートと同じ腰の支点・同じ長さで振る
    if (typeof spec.anchorY === 'number') s.py = spec.anchorY;
    if (typeof spec.lenPx === 'number') s.len = Math.max(8, spec.lenPx);
    if (Array.isArray(spec.at)) {   // spec.at: [x, y]（モデルの座標。書かなければ pivot の割合）。関節で分けたレイヤー（前腕）の支点を、肘の位置で書く
      s.px = +spec.at[0]; s.py = +spec.at[1];
      if (typeof spec.len !== 'number') s.len = Math.max(8, base.y + base.h - s.py);
    }
    s.up = Math.max(8, s.py - base.y);                                                    // 支点から上の高さ（jelly）
    s.hw = Math.max(8, base.w / 2);
    s.rad = Math.max(s.up, 0.9 * Math.max(s.px - base.x, base.x + base.w - s.px));           // 支点から、いちばん遠い所までの目安（sprout）
    s.def = {}; for (const sl of PHYS_SLIDERS) s.def[sl.key] = s[sl.key];
    if (TYPES[s.type].init) TYPES[s.type].init(s, spec, base, C);
    PHYS.push(s); PHYS_BY_ID[s.id] = s;
    for (const n of spec.layers) PHYS_BY_LAYER[n] = s;
  }
  const forcedPhys = q.num('physPhi'), forcedPhysBy = q.num('physBy') ?? 0;   // 確認用: 揺れを決まった量で止める
  // 揺れ物の変形（モデルの座標の中で動かす。このあと attach の動きを掛ける）。式は、種類のファイルの shift
  function physShift(s, x, y, out) { TYPES[s.type].shift(s, x, y, out, C); }
  const tmpP = [0, 0];
  function physPart(L, s) {
    const chain = [s];
    for (let p = PHYS_BY_ID[s.parent]; p && chain.length < 4; p = PHYS_BY_ID[p.parent]) chain.push(p);
    const att = s.attach || TYPES[s.type].attach, rootS = chain[chain.length - 1];
    // 固い板（spec.frame）: いちばん根元の揺れ物（親をたどった先）の frame を使う。鎖は、アンテナの板に乗る
    let fo = null;
    for (const c of chain) if (c.frame) fo = c;
    // frame.pin: 髪飾りの板（model.json の rigidPins。花など、揺れ物でないレイヤー）に乗る。その飾りと、同じ板を使う
    const fr = fo ? (fo.frameObj || (fo.frameObj = (fo.frame.pin && pinFrame(fo.frame.pin)) || makeFrame(fo.frame, fo.px, fo.py, fo.type === 'sprout'))) : null;
    // hang: true（書かなければ前と同じ）: 板には、支点だけで乗る。形には、板の伸び縮みを写さず、頭のかしげだけを写す（飾りから下がっている鎖・しずく。
    // 飾りは、髪の面に寝ているので、奥へ向くと幅が縮むが、そこから下がっている真珠は、丸いまま）
    const hang = !!(s.hang && fr);
    return {
      cell: s.cell || TYPES[s.type].cell, phys: s,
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
        else if (att === 'body' && rootS.type === 'skirt') {
          // 腰の真下へ垂らす: 腰の継ぎ目（t 0〜0.14）だけ体の動き（bodyT）に合わせ、そこから下は、腰の高さでの動きを、そのまま平行に写す
          //（bodyT は、腰から下を、足元へ向けて弱める。そのまま掛けると、すそが足首の側へ引っ張られて、斜めの板に見えた）。
          // スカートに乗った物（parent をたどった先がスカート）も、同じ垂らし方にする（前は、飾りの下半分だけが足首の側へ引っ張られ、スカートからずれた）
          bodyT(sx, sy, out); const bx = out[0], by = out[1];
          bodyT(sx, rootS.py, out); const wx = out[0], wy = out[1] + (sy - rootS.py);
          const gw = sstep(0, 0.14, (y - rootS.py) / rootS.len);
          out[0] = lerp(bx, wx, gw); out[1] = lerp(by, wy, gw);
        }
        else if (att === 'body' && ((rootS.type === 'tail' && rootS.hangBody !== false) || rootS.hangBody)) {
          // しっぽ（hangBody）: 付け根での体の動きを、そのまま平行に写す（bodyT は、足元へ向けて弱めるので、先がブーツの横に留まって見えた）
          bodyT(sx, sy, out); const bx = out[0], by = out[1];
          bodyT(rootS.px, rootS.py, out);
          const wx = sx + (out[0] - rootS.px), wy = sy + (out[1] - rootS.py), gw = sstep(0, 0.10, (y - rootS.py) / rootS.len);
          out[0] = lerp(bx, wx, gw); out[1] = lerp(by, wy, gw);
        }
        else if (att === 'body') bodyT(sx, sy, out);
        else if (att === 'skin') { surfMap(SKIN, sx, sy, out); headPose(out); }   // 頭の面に沿う（耳と同じ。頭の横の結び目など。頭の端の外の物は、端と一緒に動く）
        else if (att === 'pin') env.pin.apply(sx, sy, out);
        else { surfMap(SHELL.hat, sx, sy, out); hairPose(sx, sy, out); }
      },
    };
  }
  let bodyVX = 0, lastBodyX = null, bodyVY = 0, lastBodyY = null;
  function stepPhys(dt, dv, dvy, roll, time) {
    if (!PHYS.length) return;
    const bx = body.sway + body.hip * 1.4, bvx = lastBodyX === null ? 0 : (bx - lastBodyX) / dt;
    lastBodyX = bx;
    const dvB = bvx - bodyVX; bodyVX = bvx;
    const byy = -body.breath * 7 + body.by, bvy = lastBodyY === null ? 0 : (byy - lastBodyY) / dt;
    lastBodyY = byy;
    const dvyB = bvy - bodyVY; bodyVY = bvy;
    C.pulse = env.idle ? Math.sin(time * 0.0023) : 0;
    C.bodyVX = bodyVX;
    const steps = Math.max(1, Math.ceil(dt / 0.008)), h = dt / steps;
    const f = { dt, steps, h, dv, dvy, dvB, dvyB, bvx, bvy, roll, time };   // そのコマの値（種類のファイルの step へ渡す）
    for (const s of PHYS) {
      if (forcedPhys !== null || forcedSway !== null) {
        s.phi = s.phi2 = forcedPhys !== null ? forcedPhys : forcedSway; s.by = forcedPhysBy;
        if (TYPES[s.type].force) TYPES[s.type].force(s, C);
        continue;
      }
      (TYPES[s.type].step || stepSpring)(s, C, f);
    }
  }
  return { PHYS, PHYS_BY_LAYER, PHYS_SLIDERS, physPart, stepPhys };
}
